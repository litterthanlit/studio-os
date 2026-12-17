"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import { Camera, Check, ExternalLink, Loader2, RefreshCw, Search } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { prioritizeCapturablePaths } from "@/lib/repo/capture-paths";
import {
  capturePageOnDemand,
  findCapturedScreenForRoute,
  normalizeUserCapturePath,
} from "@/lib/repo/on-demand-capture";
import type { RepoRouteSummary } from "@/lib/repo/repo-types";
import { normalizeCaptureRoute } from "@/lib/repo/setup-steps";

type RepoPagesProps = {
  routes: RepoRouteSummary[];
  siteBaseUrl: string | null;
  convex: ConvexReactClient | null;
  convexProjectId: Id<"projects"> | null;
  onFocusItems: (ids: string[]) => void;
};

function stripRouteGroups(rawPath: string): string {
  const segments = rawPath
    .split("/")
    .filter(Boolean)
    .filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${segments.join("/")}`;
}

export function RepoPages({
  routes,
  siteBaseUrl,
  convex,
  convexProjectId,
  onFocusItems,
}: RepoPagesProps) {
  const { state, dispatch } = useCanvas();
  const [query, setQuery] = React.useState("");
  const [customPath, setCustomPath] = React.useState("");
  const [dynamicInputs, setDynamicInputs] = React.useState<Record<string, string>>({});
  const [capturingKey, setCapturingKey] = React.useState<string | null>(null);
  const [captureError, setCaptureError] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  // Deduplicate routes by clean display path, keeping prioritized static routes first and dynamic
  // routes afterward so builders can search and capture any screen in the repo.
  const orderedRoutes = React.useMemo(() => {
    const priorityOrder = new Map(
      prioritizeCapturablePaths(routes, Math.max(routes.length, 1)).map((p, idx) => [p, idx]),
    );
    const seen = new Set<string>();
    const list: Array<{ displayPath: string; filePath: string; isDynamic: boolean; rank: number }> = [];
    for (const route of routes) {
      const displayPath = stripRouteGroups(route.path);
      if (displayPath.startsWith("/api")) continue;
      if (seen.has(displayPath)) continue;
      seen.add(displayPath);
      const isDynamic = displayPath.includes("[") || displayPath.includes(":");
      const rank = priorityOrder.get(displayPath) ?? (isDynamic ? 10_000 + list.length : 5_000 + list.length);
      list.push({ displayPath, filePath: route.filePath, isDynamic, rank });
    }
    return list.sort((a, b) => a.rank - b.rank);
  }, [routes]);

  const search = query.trim().toLowerCase();
  const matches = React.useMemo(
    () =>
      orderedRoutes.filter(
        (entry) =>
          entry.displayPath.toLowerCase().includes(search) ||
          entry.filePath.toLowerCase().includes(search),
      ),
    [orderedRoutes, search],
  );

  const runCapture = React.useCallback(
    async (rawPath: string, key: string) => {
      if (!siteBaseUrl || capturingKey) return;
      const cleanPath = normalizeUserCapturePath(rawPath);
      if (!cleanPath) {
        setCaptureError("Enter a path starting with / (for example /pricing).");
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setCapturingKey(key);
      setCaptureError(null);
      try {
        const result = await capturePageOnDemand({
          baseUrl: siteBaseUrl,
          path: cleanPath,
          convex,
          convexProjectId,
          existingItems: state.items,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setCaptureError(result.error);
          return;
        }
        const { placement, canonicalPath } = result;
        if (placement.action === "update") {
          dispatch({ type: "PUSH_HISTORY", description: `Refreshed ${canonicalPath}` });
          dispatch({ type: "UPDATE_ITEM", itemId: placement.itemId, changes: placement.changes });
          dispatch({ type: "SELECT_ITEM", itemId: placement.itemId });
          onFocusItems([placement.itemId]);
        } else {
          dispatch({ type: "PUSH_HISTORY", description: `Captured ${canonicalPath}` });
          dispatch({ type: "ADD_ITEM", item: placement.item });
          dispatch({ type: "SELECT_ITEM", itemId: placement.item.id });
          onFocusItems([placement.item.id]);
        }
        if (key === "__custom__") {
          setCustomPath("");
        }
      } catch {
        if (!controller.signal.aborted) {
          setCaptureError("Could not capture this page right now. Try again.");
        }
      } finally {
        setCapturingKey((current) => (current === key ? null : current));
      }
    },
    [capturingKey, convex, convexProjectId, dispatch, onFocusItems, siteBaseUrl, state.items],
  );

  const onCanvasCount = React.useMemo(() => {
    let count = 0;
    for (const entry of orderedRoutes) {
      if (!entry.isDynamic && findCapturedScreenForRoute(state.items, entry.displayPath, siteBaseUrl)) {
        count += 1;
      }
    }
    return count;
  }, [orderedRoutes, siteBaseUrl, state.items]);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 p-2 text-[12px] text-[var(--text-secondary)]">
      <label className="flex items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] px-2 focus-within:border-[var(--accent)]">
        <Search size={13} />
        <input
          type="search"
          placeholder="Search pages"
          aria-label="Search pages"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 min-w-0 flex-1 bg-transparent outline-none"
        />
      </label>

      {siteBaseUrl ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void runCapture(customPath, "__custom__");
          }}
        >
          <input
            type="text"
            placeholder="/path to capture"
            aria-label="Capture any route path"
            value={customPath}
            onChange={(event) => setCustomPath(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-[4px] border border-[var(--border-subtle)] bg-transparent px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!customPath.trim() || capturingKey !== null}
            className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {capturingKey === "__custom__" ? <Loader2 size={11} className="animate-spin" /> : <Camera size={11} />}
            <span>Capture</span>
          </button>
        </form>
      ) : (
        <p className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 py-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
          Link a public deployment on GitHub to capture pages on demand.
        </p>
      )}

      {captureError && (
        <p role="alert" className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--ed-group)] px-2 py-1.5 text-[11px] leading-snug text-[var(--text-primary)]">
          {captureError}
        </p>
      )}

      <p className="px-1 text-[11px]" aria-live="polite">
        {search ? `${matches.length} of ` : ""}
        {orderedRoutes.length} {orderedRoutes.length === 1 ? "route" : "routes"}
        {onCanvasCount > 0 ? ` · ${onCanvasCount} on canvas` : ""}
      </p>

      <div className="min-h-0 flex-1 overflow-y-auto" key={search}>
        {matches.map(({ displayPath, filePath, isDynamic }) => {
          const existing = isDynamic ? null : findCapturedScreenForRoute(state.items, displayPath, siteBaseUrl);
          const busy = capturingKey === displayPath;
          const draft = dynamicInputs[displayPath] ?? "";

          if (isDynamic) {
            return (
              <details key={displayPath} className="group border-b border-[var(--border-subtle)] px-1 py-2">
                <summary className="cursor-pointer truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]" title={displayPath}>
                  {displayPath}
                  <span className="ml-1.5 rounded-[4px] bg-[var(--ed-group)] px-1 py-0.5 font-sans text-[10px] font-normal text-[var(--text-muted)]">
                    dynamic
                  </span>
                </summary>
                <p className="mt-1 truncate text-[10.5px] text-[var(--text-muted)]" title={filePath}>
                  {filePath}
                </p>
                {siteBaseUrl && (
                  <form
                    className="mt-2 flex items-center gap-1"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void runCapture(draft, displayPath);
                    }}
                  >
                    <input
                      type="text"
                      placeholder={displayPath.replace(/\[[^\]]+\]/g, "example")}
                      aria-label={`Live path for ${displayPath}`}
                      value={draft}
                      onChange={(event) =>
                        setDynamicInputs((prev) => ({ ...prev, [displayPath]: event.target.value }))
                      }
                      className="h-7 min-w-0 flex-1 rounded-[4px] border border-[var(--border-subtle)] bg-transparent px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={!draft.trim() || capturingKey !== null}
                      className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {busy ? <Loader2 size={11} className="animate-spin" /> : <Camera size={11} />}
                      <span>Capture</span>
                    </button>
                  </form>
                )}
              </details>
            );
          }

          return (
            <div
              key={displayPath}
              className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-1 py-2"
            >
              <button
                type="button"
                disabled={!existing}
                onClick={() => {
                  if (!existing) return;
                  dispatch({ type: "SELECT_ITEM", itemId: existing.id });
                  onFocusItems([existing.id]);
                }}
                className="min-w-0 flex-1 cursor-pointer bg-transparent p-0 text-left disabled:cursor-default"
                title={existing ? `Focus ${displayPath} on canvas` : filePath}
              >
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                    {normalizeCaptureRoute(displayPath)}
                  </span>
                  {existing && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[var(--accent-text)]"
                      title="On canvas"
                    >
                      <Check size={10} strokeWidth={2.2} />
                    </span>
                  )}
                </div>
                <span className="mt-0.5 block truncate text-[10.5px] text-[var(--text-muted)]" dir="rtl" title={filePath}>
                  <bdi>{filePath}</bdi>
                </span>
              </button>

              {siteBaseUrl && (
                <button
                  type="button"
                  disabled={capturingKey !== null}
                  onClick={() => void runCapture(displayPath, displayPath)}
                  title={existing ? `Recapture ${displayPath}` : `Capture ${displayPath} onto canvas`}
                  aria-label={existing ? `Recapture ${displayPath}` : `Capture ${displayPath}`}
                  className="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busy ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : existing ? (
                    <RefreshCw size={11} />
                  ) : (
                    <>
                      <Camera size={11} />
                      <span>Add</span>
                    </>
                  )}
                </button>
              )}

              {existing?.sourceUrl && (
                <a
                  href={existing.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open ${displayPath} in new tab`}
                  aria-label={`Open ${displayPath} in new tab`}
                  className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          );
        })}
        {!matches.length && <p className="p-2">No matching pages</p>}
      </div>
    </section>
  );
}
