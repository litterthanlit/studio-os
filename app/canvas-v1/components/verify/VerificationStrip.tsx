"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, CircleCheck, CircleX, Layers, ScanSearch, TriangleAlert, Wand2 } from "lucide-react";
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
};

type ScanState = { report: ScanReport; metrics: RenderMetrics; treeAtScan: DesignNode };

function scanArtboard(props: VerificationStripProps): ScanState | null {
  const root = props.contentRef.current?.querySelector(`[data-node-id="${CSS.escape(props.tree.id)}"]`);
  if (!root) return null;
  const metrics: RenderMetrics = { ...measureRenderedNodes(root, props.zoom || 1), viewport: { width: props.width } };
  const report = runChecks({ tree: props.tree, breakpoint: props.breakpoint, render: metrics, tokens: props.tokens });
  return { report, metrics, treeAtScan: props.tree };
}

/**
 * Check counts, Scan, one-click fixes and the issue heatmap for one artboard. Scans the artboard
 * as the canvas draws it (lib/render/measure + lib/verify), re-scans after every change once
 * scanned, and applies fixes as one undoable step.
 */
export function VerificationStrip(props: VerificationStripProps) {
  const { tree, zoom, dispatch, itemId } = props;
  const [scan, setScan] = React.useState<ScanState | null>(null);
  const [expanded, setExpanded] = React.useState(false);
  const [heatmap, setHeatmap] = React.useState(true);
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

  const issues = scan?.report.issues ?? [];
  const fixesDisabled = Boolean(props.fixesDisabledReason);
  const fixable = fixesDisabled ? [] : issues.filter((issue) => issue.fix);
  const counts = scan?.report.counts ?? { error: 0, warning: 0 };

  const applyFixes = (targets: ScanIssue[]) => {
    for (const action of fixActions(itemId, tree, targets)) dispatch(action);
  };

  const selectNode = (nodeId: string) => {
    dispatch({ type: "SELECT_NODE", itemId, nodeId } as CanvasAction);
  };

  const scale = 1 / Math.max(zoom, 0.05);

  return (
    <>
      {scan && heatmap ? <IssueHeatmap issues={issues} metrics={scan.metrics} onSelect={selectNode} zoom={zoom} /> : null}
      <div
        className="absolute right-0 z-20"
        style={{ bottom: "100%", transform: `scale(${scale})`, transformOrigin: "right bottom", marginBottom: 6 / Math.max(zoom, 0.05) }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="w-[360px] overflow-hidden rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] text-[var(--text-secondary)]"
          style={{ boxShadow: "var(--float-shadow)" }}
        >
          {expanded && scan ? (
            <ul aria-label="Check issues" className="max-h-[260px] overflow-y-auto border-b border-[var(--border-subtle)]">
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
                      <Icon size={14} strokeWidth={1.6} aria-hidden className="mt-[2px] shrink-0" style={{ color: STATUS_COLORS[issue.severity] }} />
                      <button type="button" onClick={() => selectNode(issue.nodeId)} className="min-w-0 flex-1 cursor-pointer text-left">
                        <span className="sr-only">{issue.severity === "error" ? "Error: " : "Warning: "}</span>
                        <span className="block text-[11.5px] leading-[16px] text-[var(--text-primary)]">{issue.message}</span>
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
          ) : null}

          {fixesDisabled && scan ? (
            <p className="border-b border-[var(--border-subtle)] bg-[var(--inspector-surface)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
              {props.fixesDisabledReason}
            </p>
          ) : null}
          <div className="flex h-9 items-center gap-2 px-2.5">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">Checks</span>
            {scan ? (
              counts.error + counts.warning === 0 ? (
                <span className="inline-flex items-center gap-1 text-[11.5px] font-medium" style={{ color: STATUS_COLORS.pass }}>
                  <CircleCheck size={14} strokeWidth={1.6} aria-hidden /> All pass
                </span>
              ) : (
                <span className="inline-flex items-center gap-2 text-[11.5px] tabular-nums text-[var(--text-primary)]" aria-live="polite">
                  {counts.error > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <CircleX size={14} strokeWidth={1.6} aria-hidden style={{ color: STATUS_COLORS.error }} />
                      {counts.error} {counts.error === 1 ? "error" : "errors"}
                    </span>
                  ) : null}
                  {counts.warning > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <TriangleAlert size={14} strokeWidth={1.6} aria-hidden style={{ color: STATUS_COLORS.warning }} />
                      {counts.warning} {counts.warning === 1 ? "warning" : "warnings"}
                    </span>
                  ) : null}
                </span>
              )
            ) : (
              <span className="truncate text-[11px] text-[var(--text-muted)]">Contrast, overflow, spacing, tokens, a11y</span>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-1">
              {fixable.length > 0 ? (
                <button
                  type="button"
                  onClick={() => applyFixes(fixable)}
                  className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[4px] bg-[#4B57DB] px-2 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                >
                  <Wand2 size={13} strokeWidth={1.6} aria-hidden /> Fix {fixable.length}
                </button>
              ) : null}
              <button
                type="button"
                onClick={runScan}
                className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <ScanSearch size={13} strokeWidth={1.6} aria-hidden /> {scan ? "Rescan" : "Scan"}
              </button>
              {scan ? (
                <>
                  <button
                    type="button"
                    aria-pressed={heatmap}
                    aria-label="Issue heatmap"
                    title="Issue heatmap"
                    onClick={() => setHeatmap((value) => !value)}
                    className={`inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[4px] border transition-colors ${
                      heatmap
                        ? "border-[#4B57DB]/50 bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Layers size={13} strokeWidth={1.6} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={expanded ? "Hide issues" : "Show issues"}
                    onClick={() => setExpanded((value) => !value)}
                    className="inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    {expanded ? <ChevronDown size={13} strokeWidth={1.6} aria-hidden /> : <ChevronUp size={13} strokeWidth={1.6} aria-hidden />}
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
