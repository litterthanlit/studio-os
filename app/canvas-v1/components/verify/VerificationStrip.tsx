"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { CircleX, TriangleAlert, X } from "lucide-react";
import {
  IconDirection,
  IconEye,
  IconTasteCheck,
  IconXRay,
} from "@/components/icons/studio-icons";
import { cn } from "@/lib/utils";
import type { DesignNode } from "@/lib/canvas/design-node";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { measureRenderedNodes, type RenderMetrics } from "@/lib/render/measure";
import { runChecks } from "@/lib/verify/scan";
import { fixActions } from "@/lib/verify/fix-actions";
import type { Breakpoint, ScanIssue, ScanReport } from "@/lib/verify/types";
import { IssueHeatmap, STATUS_COLORS } from "./IssueHeatmap";

type VerificationStripProps = {
  itemId: string;
  tree: DesignNode;
  breakpoint: Breakpoint;
  width: number;
  zoom: number;
  tokens: DesignSystemTokens | null;
  /** The element that contains the rendered tree (its root has data-node-id = tree.id). */
  contentRef: React.RefObject<HTMLElement | null>;
  dispatch: (action: CanvasAction) => void;
  /** Fixes edit the committed tree, so they wait while variants are being compared. */
  fixesDisabledReason?: string | null;
  /** Compact inline pill mode for the artboard header row (default: true). */
  compact?: boolean;
};

type ScanState = {
  report: ScanReport;
  metrics: RenderMetrics;
  treeAtScan: DesignNode;
  portalHost: HTMLElement;
};

function scanArtboard(props: VerificationStripProps): ScanState | null {
  const host = props.contentRef.current;
  const root = host?.querySelector(`[data-node-id="${CSS.escape(props.tree.id)}"]`);
  if (!host || !root) return null;
  const metrics: RenderMetrics = { ...measureRenderedNodes(root, props.zoom || 1), viewport: { width: props.width } };
  const report = runChecks({ tree: props.tree, breakpoint: props.breakpoint, render: metrics, tokens: props.tokens });
  return { report, metrics, treeAtScan: props.tree, portalHost: host };
}

/**
 * Compact inline verification pill + issues popover and issue heatmap for one artboard.
 * Scans the artboard as the canvas draws it (lib/render/measure + lib/verify), re-scans after
 * every change once scanned, and applies fixes as one undoable step.
 */
export function VerificationStrip(props: VerificationStripProps) {
  const { tree, zoom, dispatch, itemId, compact = true } = props;
  const [scan, setScan] = React.useState<ScanState | null>(null);
  const [expanded, setExpanded] = React.useState(false);
  const [heatmap, setHeatmap] = React.useState(true);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const propsRef = React.useRef(props);
  React.useLayoutEffect(() => {
    propsRef.current = props;
  });

  const runScan = React.useCallback(() => {
    const next = scanArtboard(propsRef.current);
    if (next) setScan(next);
  }, []);

  // Once scanned, keep the result current: re-scan after the tree changes and the canvas repaints.
  const scanned = scan !== null;
  React.useEffect(() => {
    if (!scanned) return;
    const timer = window.setTimeout(runScan, 350);
    return () => window.clearTimeout(timer);
  }, [tree, scanned, runScan]);

  // Close the issues popover on Escape or outside click.
  React.useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown, true);
    };
  }, [expanded]);

  const issues = scan?.report.issues ?? [];
  const fixesDisabled = Boolean(props.fixesDisabledReason);
  const fixable = fixesDisabled ? [] : issues.filter((issue) => issue.fix);
  const counts = scan?.report.counts ?? { error: 0, warning: 0 };
  const totalIssues = counts.error + counts.warning;

  const applyFixes = (targets: ScanIssue[]) => {
    for (const action of fixActions(itemId, tree, targets)) dispatch(action);
  };

  const selectNode = (nodeId: string) => {
    dispatch({ type: "SELECT_NODE", itemId, nodeId } as CanvasAction);
  };

  const scale = 1 / Math.max(zoom, 0.05);
  const heatmapNode =
    scan && heatmap ? (
      <IssueHeatmap issues={issues} metrics={scan.metrics} onSelect={selectNode} zoom={zoom} />
    ) : null;
  const heatmapOverlay =
    heatmapNode && scan?.portalHost
      ? createPortal(heatmapNode, scan.portalHost)
      : !compact
        ? heatmapNode
        : null;

  const issuesPopover =
    expanded && scan ? (
      <div
        className="absolute right-0 bottom-full z-30"
        style={{
          transform: `scale(${scale})`,
          transformOrigin: "right bottom",
          marginBottom: 6 / Math.max(zoom, 0.05),
        }}
      >
        <div
          className="w-[340px] overflow-hidden rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] text-[var(--text-secondary)]"
          style={{ boxShadow: "var(--island-shadow, var(--float-shadow))" }}
        >
          {/* Popover header */}
          <div className="flex h-9 items-center gap-2 border-b border-[var(--border-subtle)] px-2.5">
            {totalIssues === 0 ? (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-medium"
                style={{ color: STATUS_COLORS.pass }}
              >
                <IconTasteCheck size={13.5} strokeWidth={1.4} /> All checks pass
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-2 text-[11px] tabular-nums text-[var(--text-primary)]"
                aria-live="polite"
              >
                {counts.error > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    <CircleX size={13} strokeWidth={1.6} aria-hidden style={{ color: STATUS_COLORS.error }} />
                    {counts.error} {counts.error === 1 ? "error" : "errors"}
                  </span>
                ) : null}
                {counts.warning > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    <TriangleAlert size={13} strokeWidth={1.6} aria-hidden style={{ color: STATUS_COLORS.warning }} />
                    {counts.warning} {counts.warning === 1 ? "warning" : "warnings"}
                  </span>
                ) : null}
              </span>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-1">
              {fixable.length > 0 ? (
                <button
                  type="button"
                  onClick={() => applyFixes(fixable)}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] bg-[#4B57DB] px-2 text-[10.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                >
                  <IconDirection size={12} strokeWidth={1.4} /> Fix {fixable.length}
                </button>
              ) : null}
              <button
                type="button"
                aria-pressed={heatmap}
                aria-label="Issue heatmap"
                title="Toggle issue heatmap"
                onClick={() => setHeatmap((value) => !value)}
                className={cn(
                  "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] border transition-colors",
                  heatmap
                    ? "border-[#4B57DB]/50 bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                    : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                )}
              >
                <IconEye size={13} strokeWidth={1.35} />
              </button>
              <button
                type="button"
                onClick={runScan}
                aria-label="Rescan artboard"
                title="Rescan"
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <IconXRay size={13} strokeWidth={1.35} />
              </button>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Close issues"
                title="Close"
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X size={12} strokeWidth={1.6} aria-hidden />
              </button>
            </div>
          </div>

          {fixesDisabled ? (
            <p className="border-b border-[var(--border-subtle)] bg-[var(--inspector-surface)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
              {props.fixesDisabledReason}
            </p>
          ) : null}

          <ul aria-label="Check issues" className="max-h-[260px] overflow-y-auto">
            {issues.length === 0 ? (
              <li className="px-3 py-3 text-[11.5px] text-[var(--text-muted)]">Nothing to fix.</li>
            ) : (
              issues.map((issue) => {
                const Icon = issue.severity === "error" ? CircleX : TriangleAlert;
                const node = findDesignNodeById(tree, issue.nodeId);
                return (
                  <li
                    key={issue.id}
                    className="group flex min-h-[40px] items-start gap-2 border-b border-[var(--border-subtle)] px-3 py-2 transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]"
                  >
                    <Icon
                      size={14}
                      strokeWidth={1.6}
                      aria-hidden
                      className="mt-[2px] shrink-0"
                      style={{ color: STATUS_COLORS[issue.severity] }}
                    />
                    <button
                      type="button"
                      onClick={() => selectNode(issue.nodeId)}
                      className="min-w-0 flex-1 cursor-pointer text-left"
                    >
                      <span className="sr-only">{issue.severity === "error" ? "Error: " : "Warning: "}</span>
                      <span className="block text-[11.5px] leading-[16px] text-[var(--text-primary)]">
                        {issue.message}
                      </span>
                      <span className="block truncate font-mono text-[9.5px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        {issue.check} · {node?.name ?? issue.nodeId}
                      </span>
                    </button>
                    {issue.fix && !fixesDisabled ? (
                      <button
                        type="button"
                        onClick={() => applyFixes([issue])}
                        title={issue.fix.label}
                        className="shrink-0 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--accent-text)]"
                      >
                        Fix
                      </button>
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>
        </div>
      </div>
    ) : null;

  return (
    <>
      {heatmapOverlay}
      <div
        ref={containerRef}
        className={cn(
          compact ? "relative flex shrink-0 items-center gap-1.5" : "absolute right-0 bottom-full z-20 mb-1.5 flex items-center gap-1.5"
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {issuesPopover}

        {scan ? (
          <>
            <button
              type="button"
              aria-expanded={expanded}
              aria-live="polite"
              onClick={() => setExpanded((value) => !value)}
              title={
                totalIssues === 0
                  ? "All checks passed — click to inspect"
                  : `${totalIssues} ${totalIssues === 1 ? "issue" : "issues"} found — click to inspect`
              }
              className={cn(
                "inline-flex h-5 cursor-pointer items-center gap-1 rounded-[3px] border px-1.5 font-mono text-[9.5px] leading-none tabular-nums transition-colors",
                totalIssues === 0
                  ? "border-[#22C55E]/25 bg-[#22C55E]/12 text-[#22C55E] hover:bg-[#22C55E]/20"
                  : counts.error > 0
                    ? "border-[#EF4444]/30 bg-[#EF4444]/12 text-[#EF4444] hover:bg-[#EF4444]/20"
                    : "border-[#F59E0B]/30 bg-[#F59E0B]/12 text-[#F59E0B] hover:bg-[#F59E0B]/20"
              )}
            >
              {totalIssues === 0 ? (
                <>
                  <IconTasteCheck size={10.5} strokeWidth={1.4} className="shrink-0" />
                  <span>on-taste</span>
                </>
              ) : (
                `${totalIssues} ${totalIssues === 1 ? "issue" : "issues"}`
              )}
            </button>
            <button
              type="button"
              onClick={runScan}
              title="Rescan contrast, overflow, spacing, tokens, and a11y"
              className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 font-mono text-[9.5px] leading-none text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
            >
              <IconXRay size={10.5} strokeWidth={1.35} className="shrink-0" />
              <span>Scan</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={runScan}
            title="Scan contrast, overflow, spacing, tokens, and a11y"
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 font-mono text-[9.5px] leading-none text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          >
            <IconXRay size={10.5} strokeWidth={1.35} className="shrink-0" />
            <span>Scan</span>
          </button>
        )}
      </div>
    </>
  );
}
