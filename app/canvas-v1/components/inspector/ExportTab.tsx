"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { InspectorSegmentedControl } from "./InspectorField";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import { designNodeToTSX } from "@/lib/canvas/design-node-to-tsx";
import {
  buildTailwindTokensJs,
  buildTokensCss,
} from "@/lib/canvas/design-tokens-export";
import { isDesignNodeTree } from "@/lib/canvas/compose";
import { responsiveSyncArtboardIds } from "@/lib/canvas/canvas-reducer";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import type { ComponentMaster, DesignNode } from "@/lib/canvas/design-node";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { TasteProfile } from "@/types/taste-profile";
import {
  DEFAULT_EXPORT_OPTIONS,
  type ExportOptions,
  countExternalImageReferences,
} from "@/lib/canvas/export-options";
import { runExportPreflight } from "@/lib/canvas/export-preflight";
import { buildExportZipBlob } from "@/lib/canvas/build-export-zip";
import { CanvasContext } from "@/lib/canvas/canvas-context";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import { OnboardingHint } from "../OnboardingHint";

type ExportTabProps = {
  artboard: ArtboardItem | null;
  /** All artboards in the project (for desktop vs active export source). */
  artboards: ArtboardItem[];
  components: ComponentMaster[];
  selectedNodeId: string | null;
  designTokens?: DesignSystemTokens | null;
  tasteProfile?: TasteProfile | null;
  variableStore?: DesignVariableStore | null;
};

export function ExportTab({
  artboard,
  artboards,
  components,
  selectedNodeId,
  designTokens = null,
  tasteProfile = null,
  variableStore,
}: ExportTabProps) {
  const canvasCtx = React.useContext(CanvasContext);
  const resolvedVariableStore = variableStore ?? canvasCtx?.state.variables ?? null;
  const [opts, setOpts] = React.useState<ExportOptions>(() => ({
    ...DEFAULT_EXPORT_OPTIONS,
    breakpointSource: artboard?.breakpoint === "mobile" ? "active" : DEFAULT_EXPORT_OPTIONS.breakpointSource,
  }));
  const [copied, setCopied] = React.useState(false);
  const [clipboardError, setClipboardError] = React.useState<string | null>(null);
  const [zipLoading, setZipLoading] = React.useState(false);
  const [publishLoading, setPublishLoading] = React.useState(false);
  const [unpublishingId, setUnpublishingId] = React.useState<string | null>(null);
  const [publishError, setPublishError] = React.useState<string | null>(null);
  const [publishNeedsSignIn, setPublishNeedsSignIn] = React.useState(false);
  const [recentPublicIds, setRecentPublicIds] = React.useState<string[]>([]);
  const [unpublishedIds, setUnpublishedIds] = React.useState<Set<string>>(() => new Set());
  const [copiedPublicId, setCopiedPublicId] = React.useState<string | null>(null);
  const [olderPublishedIds, setOlderPublishedIds] = React.useState<string[]>([]);
  const [olderCursor, setOlderCursor] = React.useState<{
    createdAt: number;
    publicId: string;
  } | null>(null);
  const publishExport = useMutation(api.publicContent.publishExport);
  const unpublishExport = useMutation(api.publicContent.unpublishExport);
  const remoteActiveExports = useQuery(api.publicContent.listOwnerExports, {
    limit: 20,
  });
  const olderExportsPage = useQuery(
    api.publicContent.listOwnerExports,
    olderCursor !== null
      ? {
          limit: 50,
          beforeCreatedAt: olderCursor.createdAt,
          beforePublicId: olderCursor.publicId,
        }
      : "skip",
  );

  React.useEffect(() => {
    if (!olderExportsPage || olderCursor === null) return;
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
  }, [olderCursor, olderExportsPage]);

  const lastArtboardIdRef = React.useRef<string | null>(artboard?.id ?? null);
  React.useEffect(() => {
    const currentId = artboard?.id ?? null;
    if (currentId === lastArtboardIdRef.current) return;
    lastArtboardIdRef.current = currentId;
    if (!artboard) return;
    setOpts((prev) => ({
      ...prev,
      breakpointSource: artboard.breakpoint === "mobile" ? "active" : "desktop",
    }));
    setPublishError(null);
  }, [artboard]);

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
    return ids;
  }, [olderPublishedIds, recentPublicIds, remoteActiveExports, unpublishedIds]);

  const hasMoreExports =
    olderCursor !== null
      ? Boolean(olderExportsPage?.hasMore)
      : Boolean(remoteActiveExports?.hasMore);
  const nextExportCursor =
    olderCursor !== null
      ? (olderExportsPage?.nextCursor ?? null)
      : (remoteActiveExports?.nextCursor ?? null);

  const pairedDesktopArtboard = React.useMemo(() => {
    if (!artboard) {
      return artboards.find((a) => a.breakpoint === "desktop") ?? artboards[0] ?? null;
    }
    if (artboard.breakpoint === "desktop") {
      return artboard;
    }
    const syncIds = responsiveSyncArtboardIds(artboards, artboard);
    return artboards.find((a) => a.breakpoint === "desktop" && syncIds.has(a.id)) ?? artboard;
  }, [artboard, artboards]);

  const sourceArtboard = React.useMemo(() => {
    if (opts.breakpointSource === "desktop") {
      return pairedDesktopArtboard ?? artboard;
    }
    return artboard ?? pairedDesktopArtboard;
  }, [opts.breakpointSource, pairedDesktopArtboard, artboard]);

  const rawTree =
    sourceArtboard && isDesignNodeTree(sourceArtboard.pageTree)
      ? (sourceArtboard.pageTree as DesignNode)
      : null;

  // A mobile artboard is always drawn with its mobile overrides applied. Export it the same way,
  // at any page width. A desktop artboard keeps them as rules for narrow screens.
  // Component instances first, then breakpoint overrides: expanded component children get their
  // mobile overrides and hidden state resolved before mobile stripOverrides runs.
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
      sourceIsMobile ? "mobile" : "desktop"
    );
    return sourceIsMobile ? stripOverrides(tree) : tree;
  }, [rawTree, components, sourceIsMobile]);

  const exportRoot = React.useMemo(() => {
    if (!resolvedTree) return null;
    if (opts.scope === "full") return resolvedTree;
    if (!selectedNodeId) return null;
    return findDesignNodeById(resolvedTree, selectedNodeId) ?? null;
  }, [resolvedTree, opts.scope, selectedNodeId]);

  const selectionNotOnSourceTree = Boolean(
    opts.scope === "selection" &&
      resolvedTree &&
      selectedNodeId &&
      !findDesignNodeById(resolvedTree, selectedNodeId)
  );

  const htmlString = React.useMemo(
    () =>
      exportRoot && opts.format === "html"
        ? designNodeToHTML(exportRoot, {
            outputMode: opts.outputMode,
            variableStore: resolvedVariableStore,
          })
        : "",
    [exportRoot, opts.outputMode, opts.format, resolvedVariableStore],
  );

  const tsxString = React.useMemo(() => {
    if (!exportRoot || opts.format !== "react-tailwind") return "";
    const componentName =
      sourceArtboard?.name?.replace(/[^a-zA-Z0-9]+/g, "") || "StudioExport";
    const safeName = /^[A-Z]/.test(componentName)
      ? componentName
      : `Studio${componentName}`;
    return designNodeToTSX(exportRoot, {
      componentName: safeName,
      variableStore: resolvedVariableStore,
    });
  }, [exportRoot, opts.format, sourceArtboard?.name, resolvedVariableStore]);

  const exportPreview = opts.format === "react-tailwind" ? tsxString : htmlString;
  const hasExportContent = Boolean(exportPreview);

  const externalImageCount = React.useMemo(
    () => (exportRoot ? countExternalImageReferences(exportRoot) : 0),
    [exportRoot]
  );
  const preflight = React.useMemo(
    () => runExportPreflight(exportRoot),
    [exportRoot]
  );

  const showBreakpointRow = React.useMemo(() => {
    if (artboard) {
      return responsiveSyncArtboardIds(artboards, artboard).size > 1;
    }
    return artboards.filter((a) => isDesignNodeTree(a.pageTree)).length > 1;
  }, [artboard, artboards]);

  const handleCopy = React.useCallback(async () => {
    if (!exportPreview) return;
    setClipboardError(null);
    try {
      await navigator.clipboard.writeText(exportPreview);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setClipboardError(
        "Clipboard unavailable — use HTTPS or Download ZIP."
      );
    }
  }, [exportPreview]);

  const handleDownloadZip = React.useCallback(async () => {
    if (!exportRoot) return;
    setZipLoading(true);
    try {
      // index.html opens standalone, so it is always a full document (font links included).
      const htmlForZip = designNodeToHTML(exportRoot, {
        outputMode: "document",
        variableStore: resolvedVariableStore,
      });
      const zipContents =
        opts.format === "react-tailwind" && tsxString
          ? {
              html: htmlForZip,
              tsx: tsxString,
              tokensCss: buildTokensCss({
                tokens: designTokens,
                tasteProfile,
                variableStore: resolvedVariableStore,
              }),
              tailwindTokensJs: buildTailwindTokensJs({
                tokens: designTokens,
                tasteProfile,
                variableStore: resolvedVariableStore,
              }),
              componentFileName: "Component.tsx",
            }
          : htmlForZip;
      const blob = await buildExportZipBlob(zipContents);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "studio-export.zip";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setZipLoading(false);
    }
  }, [
    exportRoot,
    tsxString,
    opts.format,
    designTokens,
    tasteProfile,
    resolvedVariableStore,
  ]);

  const handlePublish = React.useCallback(async () => {
    // Published pages are served standalone, so always publish a full document (font links included).
    const publishHtml = exportRoot
      ? designNodeToHTML(exportRoot, {
          outputMode: "document",
          variableStore: resolvedVariableStore,
        })
      : "";
    if (!publishHtml) return;
    setPublishLoading(true);
    setPublishError(null);
    setPublishNeedsSignIn(false);
    try {
      const res = await publishExport({ html: publishHtml });
      setRecentPublicIds((prev) => [res.publicId, ...prev.filter((id) => id !== res.publicId)]);
      setUnpublishedIds((prev) => {
        if (!prev.has(res.publicId)) return prev;
        const next = new Set(prev);
        next.delete(res.publicId);
        return next;
      });
    } catch (error) {
      const msg = String(error);
      if (msg.includes("UNAUTHENTICATED")) {
        setPublishNeedsSignIn(true);
      } else if (msg.includes("HTML_TOO_LARGE")) {
        setPublishError("Export exceeds 768 KB publish limit — Download ZIP instead.");
      } else if (msg.includes("RATE_LIMITED")) {
        setPublishError("Publish rate limit reached (20 per hour).");
      } else {
        setPublishError("Publish failed.");
      }
    } finally {
      setPublishLoading(false);
    }
  }, [exportRoot, publishExport, resolvedVariableStore]);

  const handleUnpublish = React.useCallback(
    async (publicId: string) => {
      if (!publicId) return;
      setUnpublishingId(publicId);
      setPublishError(null);
      try {
        await unpublishExport({ publicId });
        setRecentPublicIds((prev) => prev.filter((id) => id !== publicId));
        setUnpublishedIds((prev) => {
          const next = new Set(prev);
          next.add(publicId);
          return next;
        });
        setCopiedPublicId((prev) => (prev === publicId ? null : prev));
      } catch {
        setPublishError("Could not unpublish link.");
      } finally {
        setUnpublishingId(null);
      }
    },
    [unpublishExport],
  );

  const handleCopyPublishUrl = React.useCallback(async (publicId: string, url: string) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPublicId(publicId);
      setTimeout(() => setCopiedPublicId((prev) => (prev === publicId ? null : prev)), 1500);
    } catch {
      setPublishError("Could not copy link — copy manually.");
    }
  }, []);

  if (!rawTree) {
    return (
      <div className="p-3">
        <p className="text-[11px] leading-[1.5] text-[var(--text-muted)]">
          Export is available for V6 layouts. Generate a new site to use this feature.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <OnboardingHint
        hintKey="export-seen"
        text="Copy HTML or React + Tailwind, download a ZIP, or publish a read-only link (sign-in required)"
      />

      <div>
        <span className="mono-kicker mb-1.5 block text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
          Format
        </span>
        <InspectorSegmentedControl
          ariaLabel="Export format"
          value={opts.format}
          options={[
            { value: "react-tailwind", label: "React + Tailwind" },
            { value: "html", label: "HTML" },
          ]}
          onChange={(v) =>
            setOpts((o) => ({ ...o, format: v as ExportOptions["format"] }))
          }
        />
      </div>

      <div>
        <span className="mono-kicker mb-1.5 block text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
          Scope
        </span>
        <InspectorSegmentedControl
          ariaLabel="Export scope"
          value={opts.scope}
          options={[
            { value: "full", label: "Full page" },
            { value: "selection", label: "Selection" },
          ]}
          onChange={(v) =>
            setOpts((o) => ({ ...o, scope: v as ExportOptions["scope"] }))
          }
        />
      </div>

      {opts.format === "html" && (
        <div>
          <span className="mono-kicker mb-1.5 block text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
            Output
          </span>
          <InspectorSegmentedControl
            ariaLabel="HTML output mode"
            value={opts.outputMode}
            options={[
              { value: "fragment", label: "Fragment" },
              { value: "document", label: "Document" },
            ]}
            onChange={(v) =>
              setOpts((o) => ({ ...o, outputMode: v as ExportOptions["outputMode"] }))
            }
          />
        </div>
      )}

      {showBreakpointRow && (
        <div>
          <span className="mono-kicker mb-1.5 block text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
            Breakpoint
          </span>
          <InspectorSegmentedControl
            ariaLabel="Breakpoint source"
            value={opts.breakpointSource}
            options={[
              { value: "desktop", label: "Desktop" },
              { value: "active", label: "Active" },
            ]}
            onChange={(v) =>
              setOpts((o) => ({
                ...o,
                breakpointSource: v as ExportOptions["breakpointSource"],
              }))
            }
          />
        </div>
      )}

      {externalImageCount > 0 && (
        <p
          className="rounded-[4px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] leading-snug text-amber-600 dark:text-amber-300"
          role="status"
        >
          This export references {externalImageCount} external{" "}
          {externalImageCount === 1 ? "image" : "images"} — they require
          internet access to display.
        </p>
      )}

      <div className="rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="mono-kicker text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
            Publish preflight
          </span>
          <span
            className={
              preflight.ready
                ? "font-mono text-[9.5px] text-[#22C55E]"
                : "font-mono text-[9.5px] text-amber-500"
            }
          >
            {preflight.ready ? "Ready" : "Needs review"}
          </span>
        </div>
        {preflight.issues.length === 0 ? (
          <p className="text-[10.5px] leading-[1.45] text-[var(--text-muted)]">
            No blocking issues found. Preview the page before sending it to a client.
          </p>
        ) : (
          <div className="space-y-1">
            {preflight.issues.slice(0, 4).map((issue) => (
              <div key={issue.id} className="text-[10.5px] leading-snug">
                <span
                  className={
                    issue.severity === "error"
                      ? "text-[var(--destructive)]"
                      : issue.severity === "warning"
                        ? "text-amber-500"
                        : "text-[var(--text-muted)]"
                  }
                >
                  {issue.label}
                </span>
                <span className="text-[var(--text-muted)]"> — {issue.detail}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {selectionNotOnSourceTree && (
        <p className="text-[11px] leading-[1.45] text-[var(--text-muted)]">
          This selection is not on the{" "}
          {opts.breakpointSource === "desktop" ? "desktop" : "active"} artboard
          tree. Switch to Full page, change breakpoint source, or select a node
          on that artboard.
        </p>
      )}

      {opts.scope === "selection" && !selectedNodeId && !selectionNotOnSourceTree ? (
        <p className="text-[11px] text-[var(--text-muted)]">Select a node to export</p>
      ) : hasExportContent && !selectionNotOnSourceTree ? (
        <>
          <pre className="min-h-[96px] flex-1 overflow-x-auto overflow-y-auto whitespace-pre-wrap break-all rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2.5 font-mono text-[10px] leading-[1.55] text-[var(--text-secondary)]">
            {exportPreview}
          </pre>

          {clipboardError && (
            <p className="text-[11px] text-[var(--destructive)]">{clipboardError}</p>
          )}

          <div className="shrink-0 space-y-1.5">
            <button
              type="button"
              className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] bg-[#4B57DB] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7]"
              onClick={handleCopy}
            >
              {copied
                ? "Copied!"
                : opts.format === "react-tailwind"
                  ? "Copy TSX"
                  : "Copy HTML"}
            </button>

            <button
              type="button"
              className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--inspector-surface-hover)] disabled:pointer-events-none disabled:opacity-50"
              onClick={handleDownloadZip}
              disabled={zipLoading || publishLoading}
            >
              {zipLoading
                ? "Building ZIP…"
                : opts.format === "react-tailwind"
                  ? "Download ZIP + Tokens"
                  : "Download ZIP"}
            </button>
          </div>

          <div className="shrink-0 space-y-1.5 border-t border-[var(--inspector-border)] pt-2.5">
            <span className="mono-kicker block text-[9.5px] tracking-[0.1em] text-[var(--text-muted)]">
              Publish
            </span>
            <button
              type="button"
              className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-50"
              onClick={handlePublish}
              disabled={publishLoading || Boolean(unpublishingId) || zipLoading || !preflight.ready}
            >
              {publishLoading ? "Publishing…" : "Publish link"}
            </button>
            {publishNeedsSignIn && (
              <p className="text-[11px] text-[var(--text-muted)]">
                <Link
                  href={
                    typeof window !== "undefined"
                      ? `/auth/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
                      : "/auth/login"
                  }
                  className="text-[var(--accent-text,var(--accent))] underline underline-offset-2"
                >
                  Sign in
                </Link>{" "}
                to publish a shareable link.
              </p>
            )}
            {publishError && !publishNeedsSignIn && (
              <p className="break-words text-[11px] text-[var(--destructive)]">
                {publishError}
              </p>
            )}
            {activePublishedIds.length > 0 && (
              <div className="space-y-2">
                {activePublishedIds.map((publicId) => {
                  const origin = typeof window !== "undefined" ? window.location.origin : "";
                  const url = `${origin}/published/${publicId}`;
                  const isUnpublishing = unpublishingId === publicId;
                  return (
                    <div key={publicId} className="space-y-1.5">
                      <p className="break-all rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {url}
                      </p>
                      <div className="grid grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          className="flex h-7 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--inspector-surface-hover)]"
                          onClick={() => handleCopyPublishUrl(publicId, url)}
                        >
                          {copiedPublicId === publicId ? "Copied!" : "Copy"}
                        </button>
                        <button
                          type="button"
                          className="flex h-7 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-control-bg)] hover:text-[var(--destructive)] disabled:pointer-events-none disabled:opacity-50"
                          onClick={() => handleUnpublish(publicId)}
                          disabled={isUnpublishing || publishLoading}
                        >
                          {isUnpublishing ? "…" : "Unpublish"}
                        </button>
                        <button
                          type="button"
                          className="flex h-7 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
                          onClick={() =>
                            window.open(url, "_blank", "noopener,noreferrer")
                          }
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  );
                })}
                {hasMoreExports && nextExportCursor !== null && (
                  <button
                    type="button"
                    className="flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-transparent px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
                    onClick={() => setOlderCursor(nextExportCursor)}
                  >
                    Show older links
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
