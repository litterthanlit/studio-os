"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { useProjectDesignState } from "@/lib/canvas/use-project-design-state";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { InspectorSegmentedControl } from "./inspector/InspectorField";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import { designNodeToTSX } from "@/lib/canvas/design-node-to-tsx";
import {
  buildTailwindTokensJs,
  buildTokensCss,
} from "@/lib/canvas/design-tokens-export";
import { isDesignNodeTree } from "@/lib/canvas/compose";
import { responsiveSyncArtboardIds } from "@/lib/canvas/canvas-reducer";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import type {
  ArtboardItem,
  CanvasItem,
  FrameItem,
  TextItem,
} from "@/lib/canvas/unified-canvas-state";
import { findDesignNodeById, type DesignNode } from "@/lib/canvas/design-node";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import { runExportPreflight } from "@/lib/canvas/export-preflight";
import { buildExportZipBlob } from "@/lib/canvas/build-export-zip";

type ExportPopoverProps = {
  projectId?: string;
  open: boolean;
};

const EMPTY_ITEMS: CanvasItem[] = [];

function isArtboard(item: CanvasItem): item is ArtboardItem {
  return item.kind === "artboard";
}

export function ExportPopover({ projectId, open }: ExportPopoverProps) {
  const { state } = useCanvas();
  const { selection, components } = state;
  const variableStore = state.variables ?? null;
  const items = open ? state.items : EMPTY_ITEMS;
  const { tasteProfile, designTokens } = useProjectDesignState(open ? projectId : undefined);

  const [scope, setScope] = React.useState<"screen" | "selection">("screen");
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
  const [liveMessage, setLiveMessage] = React.useState("");
  const [errorState, setErrorState] = React.useState<{
    sourceId: string | null;
    message: string;
  } | null>(null);
  const [zipLoading, setZipLoading] = React.useState(false);
  const [publishLoading, setPublishLoading] = React.useState(false);
  const [unpublishingId, setUnpublishingId] = React.useState<string | null>(null);
  const [publishNeedsSignIn, setPublishNeedsSignIn] = React.useState(false);
  const [recentPublicIds, setRecentPublicIds] = React.useState<string[]>([]);
  const [unpublishedIds, setUnpublishedIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [olderPublishedIds, setOlderPublishedIds] = React.useState<string[]>([]);
  const [olderCursor, setOlderCursor] = React.useState<{
    createdAt: number;
    publicId: string;
  } | null>(null);

  // Keep in-flight operations mounted while restoring the default export scope on reopen.
  if (!open && scope !== "screen") setScope("screen");

  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const clearCopiedFeedback = React.useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedKey(null);
    setLiveMessage("");
  }, []);

  const setCopiedFeedback = React.useCallback(
    (key: string, announcement: string) => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      setCopiedKey(key);
      setLiveMessage(announcement);
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey(null);
        setLiveMessage("");
        copyTimerRef.current = null;
      }, 1500);
    },
    [],
  );

  const convexReady = isConvexCanvasSyncConfigured();
  const publishExport = useMutation(api.publicContent.publishExport);
  const unpublishExport = useMutation(api.publicContent.unpublishExport);
  const remoteActiveExports = useQuery(
    api.publicContent.listOwnerExports,
    open && convexReady ? { limit: 20 } : "skip",
  );
  const olderExportsPage = useQuery(
    api.publicContent.listOwnerExports,
    open && convexReady && olderCursor !== null
      ? {
          limit: 50,
          beforeCreatedAt: olderCursor.createdAt,
          beforePublicId: olderCursor.publicId,
        }
      : "skip",
  );

  const selectedItems = React.useMemo(
    () => items.filter((item) => selection.selectedItemIds.includes(item.id)),
    [items, selection.selectedItemIds],
  );
  const singleSelected: CanvasItem | null =
    selectedItems.length === 1 ? selectedItems[0] : null;

  const artboards = React.useMemo(() => items.filter(isArtboard), [items]);

  const activeArtboard: ArtboardItem | null = React.useMemo(() => {
    if (singleSelected?.kind === "artboard") return singleSelected;
    if (singleSelected?.kind === "frame" || singleSelected?.kind === "text") {
      const item = singleSelected as FrameItem | TextItem;
      const designNode = canvasItemToDesignNode(item);
      return {
        id: item.id,
        kind: "artboard" as const,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        zIndex: item.zIndex,
        locked: item.locked,
        siteId: item.id,
        breakpoint: "desktop" as const,
        name: item.name,
        pageTree: designNode,
        compiledCode: null,
      };
    }
    return null;
  }, [singleSelected]);

  const pairedDesktopArtboard = React.useMemo(() => {
    if (!activeArtboard) {
      return (
        artboards.find((a) => a.breakpoint === "desktop") ?? artboards[0] ?? null
      );
    }
    if (activeArtboard.breakpoint === "desktop") {
      return activeArtboard;
    }
    const syncIds = responsiveSyncArtboardIds(artboards, activeArtboard);
    return (
      artboards.find((a) => a.breakpoint === "desktop" && syncIds.has(a.id)) ??
      activeArtboard
    );
  }, [activeArtboard, artboards]);

  const sourceArtboard = React.useMemo(() => {
    if (activeArtboard?.breakpoint === "mobile") {
      return activeArtboard;
    }
    return pairedDesktopArtboard ?? activeArtboard;
  }, [activeArtboard, pairedDesktopArtboard]);

  const currentSourceId = sourceArtboard?.id ?? null;
  const errorMessage =
    errorState && errorState.sourceId === currentSourceId
      ? errorState.message
      : null;
  const setErrorMessage = React.useCallback(
    (message: string | null) => {
      setErrorState(
        message ? { sourceId: currentSourceId, message } : null,
      );
    },
    [currentSourceId],
  );

  const rawTree =
    sourceArtboard && isDesignNodeTree(sourceArtboard.pageTree)
      ? (sourceArtboard.pageTree as DesignNode)
      : null;

  const sourceIsMobile = sourceArtboard?.breakpoint === "mobile";
  const resolvedTree = React.useMemo(() => {
    if (!rawTree) return null;
    const stripOverrides = (n: DesignNode): DesignNode => {
      const { responsiveOverrides: _dropped, ...rest } = n;
      void _dropped;
      return {
        ...rest,
        ...(n.children ? { children: n.children.map(stripOverrides) } : {}),
      };
    };
    const tree = resolveBreakpointTree(
      resolveTree(rawTree, components),
      sourceIsMobile ? "mobile" : "desktop",
    );
    return sourceIsMobile ? stripOverrides(tree) : tree;
  }, [rawTree, components, sourceIsMobile]);

  const selectedSubNode = React.useMemo(() => {
    if (
      !resolvedTree ||
      !selection.selectedNodeId ||
      selection.selectedNodeId === resolvedTree.id
    ) {
      return null;
    }
    return findDesignNodeById(resolvedTree, selection.selectedNodeId) ?? null;
  }, [resolvedTree, selection.selectedNodeId]);

  const effectiveScope =
    scope === "selection" && selectedSubNode ? "selection" : "screen";
  const exportRoot =
    effectiveScope === "selection" && selectedSubNode
      ? selectedSubNode
      : resolvedTree;
  const copyTargetKey = `export:${JSON.stringify([currentSourceId, exportRoot?.id])}`;
  const tsxCopyKey = `${copyTargetKey}:tsx`;
  const htmlCopyKey = `${copyTargetKey}:html`;
  const showCopyAnnouncement =
    !copiedKey?.startsWith("export:") || copiedKey === tsxCopyKey || copiedKey === htmlCopyKey;

  const safeName = React.useMemo(() => {
    const componentName =
      sourceArtboard?.name?.replace(/[^a-zA-Z0-9]+/g, "") || "StudioExport";
    return /^[A-Z]/.test(componentName)
      ? componentName
      : `Studio${componentName}`;
  }, [sourceArtboard?.name]);

  const preflight = React.useMemo(
    () => runExportPreflight(exportRoot),
    [exportRoot],
  );

  const blockingIssue = React.useMemo(() => {
    if (preflight.ready) return null;
    return (
      preflight.issues.find((i) => i.severity === "error") ??
      preflight.issues[0] ??
      null
    );
  }, [preflight]);
  const warnings = preflight.issues.filter((issue) => issue.severity === "warning");

  const activePublishedIds = React.useMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of recentPublicIds) {
      if (!unpublishedIds.has(id) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    for (const row of remoteActiveExports?.items ?? []) {
      if (!unpublishedIds.has(row.publicId) && !seen.has(row.publicId)) {
        seen.add(row.publicId);
        ids.push(row.publicId);
      }
    }
    for (const id of olderPublishedIds) {
      if (!unpublishedIds.has(id) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    for (const row of olderExportsPage?.items ?? []) {
      if (!unpublishedIds.has(row.publicId) && !seen.has(row.publicId)) {
        seen.add(row.publicId);
        ids.push(row.publicId);
      }
    }
    return ids;
  }, [
    olderExportsPage,
    olderPublishedIds,
    recentPublicIds,
    remoteActiveExports,
    unpublishedIds,
  ]);

  const hasMoreExports =
    olderCursor !== null
      ? Boolean(olderExportsPage?.hasMore)
      : Boolean(remoteActiveExports?.hasMore);
  const nextExportCursor =
    olderCursor !== null
      ? (olderExportsPage?.nextCursor ?? null)
      : (remoteActiveExports?.nextCursor ?? null);

  const handleCopyTsx = React.useCallback(async () => {
    if (!exportRoot) return;
    setErrorMessage(null);
    try {
      const tsx = designNodeToTSX(exportRoot, { componentName: safeName, variableStore });
      await navigator.clipboard.writeText(tsx);
      setCopiedFeedback(tsxCopyKey, "Copied TSX to clipboard");
    } catch {
      setErrorMessage("Clipboard unavailable — use HTTPS or Download ZIP.");
    }
  }, [exportRoot, safeName, variableStore, setCopiedFeedback, setErrorMessage, tsxCopyKey]);

  const handleCopyHtml = React.useCallback(async () => {
    if (!exportRoot) return;
    setErrorMessage(null);
    try {
      const html = designNodeToHTML(exportRoot, { outputMode: "fragment", variableStore });
      await navigator.clipboard.writeText(html);
      setCopiedFeedback(htmlCopyKey, "Copied HTML to clipboard");
    } catch {
      setErrorMessage("Clipboard unavailable — use HTTPS or Download ZIP.");
    }
  }, [exportRoot, htmlCopyKey, variableStore, setCopiedFeedback, setErrorMessage]);

  const handleDownloadZip = React.useCallback(async () => {
    if (!exportRoot) return;
    setErrorMessage(null);
    setZipLoading(true);
    try {
      const htmlForZip = designNodeToHTML(exportRoot, { outputMode: "document", variableStore });
      const tsx = designNodeToTSX(exportRoot, { componentName: safeName, variableStore });
      const blob = await buildExportZipBlob({
        html: htmlForZip,
        tsx,
        tokensCss: buildTokensCss({ tokens: designTokens, tasteProfile, variableStore }),
        tailwindTokensJs: buildTailwindTokensJs({
          tokens: designTokens,
          tasteProfile,
          variableStore,
        }),
        componentFileName: "Component.tsx",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "studio-export.zip";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setErrorMessage("Could not build ZIP export.");
    } finally {
      setZipLoading(false);
    }
  }, [exportRoot, safeName, designTokens, tasteProfile, variableStore, setErrorMessage]);

  const handlePublish = React.useCallback(async () => {
    if (publishLoading) return;
    const publishHtml = exportRoot
      ? designNodeToHTML(exportRoot, { outputMode: "document", variableStore })
      : "";
    if (!publishHtml) return;
    if (!convexReady) {
      setErrorMessage(null);
      setPublishNeedsSignIn(true);
      return;
    }
    setPublishLoading(true);
    setErrorMessage(null);
    setPublishNeedsSignIn(false);
    try {
      const res = await publishExport({ html: publishHtml });
      setRecentPublicIds((prev) => [
        res.publicId,
        ...prev.filter((id) => id !== res.publicId),
      ]);
      setUnpublishedIds((prev) => {
        if (!prev.has(res.publicId)) return prev;
        const next = new Set(prev);
        next.delete(res.publicId);
        return next;
      });
      const origin =
        typeof window !== "undefined" ? window.location.origin : "";
      if (origin) {
        try {
          await navigator.clipboard.writeText(
            `${origin}/published/${res.publicId}`,
          );
          setCopiedFeedback("published-new", "Published and link copied");
        } catch {
          setLiveMessage("Published link ready");
        }
      }
    } catch (error) {
      const msg = String(error);
      if (msg.includes("UNAUTHENTICATED")) {
        setPublishNeedsSignIn(true);
      } else if (msg.includes("HTML_TOO_LARGE")) {
        setErrorMessage(
          "Export exceeds 768 KB publish limit — Download ZIP instead.",
        );
      } else if (msg.includes("RATE_LIMITED")) {
        setErrorMessage("Publish rate limit reached (20 per hour).");
      } else {
        setErrorMessage("Publish failed.");
      }
    } finally {
      setPublishLoading(false);
    }
  }, [convexReady, exportRoot, publishExport, publishLoading, variableStore, setCopiedFeedback, setErrorMessage]);

  const handleUnpublish = React.useCallback(
    async (publicId: string) => {
      if (!publicId) return;
      setUnpublishingId(publicId);
      setErrorMessage(null);
      try {
        await unpublishExport({ publicId });
        setRecentPublicIds((prev) => prev.filter((id) => id !== publicId));
        setUnpublishedIds((prev) => {
          const next = new Set(prev);
          next.add(publicId);
          return next;
        });
        setCopiedKey((prev) => (prev === `pub:${publicId}` ? null : prev));
      } catch {
        setErrorMessage("Could not unpublish link.");
      } finally {
        setUnpublishingId(null);
      }
    },
    [setErrorMessage, unpublishExport],
  );

  const handleCopyPublishUrl = React.useCallback(
    async (publicId: string, url: string) => {
      if (!url) return;
      setErrorMessage(null);
      try {
        await navigator.clipboard.writeText(url);
        setCopiedFeedback(`pub:${publicId}`, "Copied published link");
      } catch {
        setErrorMessage("Could not copy link — copy manually.");
      }
    },
    [setCopiedFeedback, setErrorMessage],
  );

  if (!open) return null;

  if (!exportRoot) {
    return (
      <div className="p-3 text-[11px] leading-[1.45] text-[var(--text-muted)]">
        Add or generate a frame on the canvas to export.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5 p-3">
      {selectedSubNode !== null && (
        <InspectorSegmentedControl
          ariaLabel="Export scope"
          value={effectiveScope}
          buttonClassName="transition-none"
          options={[
            { value: "screen", label: "Screen" },
            { value: "selection", label: "Selection" },
          ]}
          onChange={(v) => {
            clearCopiedFeedback();
            setScope(v);
          }}
        />
      )}

      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="min-w-0 truncate text-[11px] font-medium text-[var(--text-secondary)]">
          {effectiveScope === "selection" && selectedSubNode
            ? selectedSubNode.name
            : (sourceArtboard?.name || "Frame")}
        </span>
        {effectiveScope === "screen" && sourceArtboard ? (
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {Math.round(sourceArtboard.width)} × {Math.round(sourceArtboard.height)}
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => void handleCopyTsx()}
          className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] bg-[var(--button-primary-bg)] px-2 text-[11px] font-medium text-[var(--button-primary-text)] hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          {copiedKey === tsxCopyKey ? "Copied TSX" : "Copy TSX"}
        </button>

        <button
          type="button"
          onClick={() => void handleCopyHtml()}
          className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          {copiedKey === htmlCopyKey ? "Copied HTML" : "Copy HTML"}
        </button>
      </div>

      <button
        type="button"
        onClick={() => void handleDownloadZip()}
        disabled={zipLoading || publishLoading}
        className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-50"
      >
        {zipLoading ? "Building ZIP…" : "Download ZIP"}
      </button>

      {warnings.length > 0 && (
        <ul aria-label="Export warnings" className="space-y-1.5 rounded-[4px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[10.5px] leading-[1.4] text-[var(--text-secondary)]">
          {warnings.map((issue) => (
            <li key={issue.id}>
              <span className="font-medium text-[var(--text-primary)]">{issue.label}</span>
              {" — "}
              {issue.id === "external-images"
                ? "Exported pages need internet access to display these images."
                : issue.detail}
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-2 border-t border-[var(--inspector-border)] pt-2.5">
        <button
          type="button"
          onClick={() => void handlePublish()}
          disabled={
            publishLoading ||
            Boolean(unpublishingId) ||
            zipLoading ||
            !preflight.ready
          }
          className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-50"
        >
          {publishLoading
            ? "Publishing…"
            : copiedKey === "published-new"
              ? "Published — link copied"
              : "Publish link"}
        </button>

        {!preflight.ready && blockingIssue && (
          <p className="text-[10.5px] leading-[1.4] text-[var(--destructive)]">
            {blockingIssue.label} — {blockingIssue.detail}
          </p>
        )}

        {publishNeedsSignIn && (
          <p className="text-[11px] text-[var(--text-muted)]">
            <Link
              href={
                typeof window !== "undefined"
                  ? `/auth/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
                  : "/auth/login"
              }
              className="rounded-[2px] text-[var(--accent-text)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            >
              Sign in
            </Link>{" "}
            to publish a link.
          </p>
        )}

        {errorMessage && (
          <p role="alert" className="text-[11px] text-[var(--destructive)]">
            {errorMessage}
          </p>
        )}

        {activePublishedIds.length > 0 && (
          <div className="max-h-36 space-y-1.5 overflow-y-auto">
            {activePublishedIds.map((publicId) => {
              const origin =
                typeof window !== "undefined" ? window.location.origin : "";
              const url = `${origin}/published/${publicId}`;
              const isUnpublishing = unpublishingId === publicId;
              return (
                <div
                  key={publicId}
                  className="flex items-center justify-between gap-1.5 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1"
                >
                  <span
                    title={url}
                    className="min-w-0 truncate font-mono text-[10px] text-[var(--text-secondary)]"
                  >
                    /published/{publicId}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCopyPublishUrl(publicId, url)}
                      className="h-5 cursor-pointer rounded-[2px] border border-[var(--inspector-control-border)] bg-[var(--inspector-bg)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    >
                      {copiedKey === `pub:${publicId}` ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        window.open(url, "_blank", "noopener,noreferrer")
                      }
                      className="h-5 cursor-pointer rounded-[2px] px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUnpublish(publicId)}
                      disabled={isUnpublishing || publishLoading}
                      className="h-5 cursor-pointer rounded-[2px] px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--destructive)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-50"
                    >
                      {isUnpublishing ? "…" : "Unpublish"}
                    </button>
                  </div>
                </div>
              );
            })}
            {hasMoreExports && nextExportCursor !== null && (
              <button
                type="button"
                onClick={() => {
                  if (olderExportsPage?.items.length) {
                    setOlderPublishedIds((prev) => {
                      const seen = new Set(prev);
                      const next = [...prev];
                      for (const row of olderExportsPage.items) {
                        if (!seen.has(row.publicId)) {
                          seen.add(row.publicId);
                          next.push(row.publicId);
                        }
                      }
                      return next;
                    });
                  }
                  setOlderCursor(nextExportCursor);
                }}
                className="flex h-6 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-2 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                Show older links
              </button>
            )}
          </div>
        )}
      </div>

      <span className="sr-only" role="status" aria-live="polite">
        {showCopyAnnouncement ? liveMessage : ""}
      </span>
    </div>
  );
}
