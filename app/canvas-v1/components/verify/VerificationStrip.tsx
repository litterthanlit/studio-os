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
        <div className="w-[360px] overflow-hidden rounded-[6px] border border-[#EFEFEC] bg-white text-[#1A1A1A] dark:border-[#333333] dark:bg-[#1F1F1F] dark:text-white">
          {expanded && scan ? (
            <ul aria-label="Check issues" className="max-h-[260px] overflow-y-auto border-b border-[#EFEFEC] dark:border-[#333333]">
              {issues.length === 0 ? (
                <li className="px-3 py-3 text-[12px] text-[#6B6B6B]">Nothing to fix.</li>
              ) : (
                issues.map((issue) => {
                  const Icon = issue.severity === "error" ? CircleX : TriangleAlert;
                  const node = findDesignNodeById(tree, issue.nodeId);
                  return (
                    <li key={issue.id} className="group flex min-h-[40px] items-start gap-2 border-b border-[#F5F5F0] px-3 py-2 last:border-b-0 hover:bg-[#FAFAF8] dark:border-[#2A2A2A] dark:hover:bg-[#262626]">
                      <Icon size={16} strokeWidth={1.5} aria-hidden className="mt-[1px] shrink-0" style={{ color: STATUS_COLORS[issue.severity] }} />
                      <button type="button" onClick={() => selectNode(issue.nodeId)} className="min-w-0 flex-1 text-left">
                        <span className="sr-only">{issue.severity === "error" ? "Error: " : "Warning: "}</span>
                        <span className="block text-[12px] leading-[16px]">{issue.message}</span>
                        <span className="block truncate font-mono text-[10px] uppercase tracking-[1px] text-[#A0A0A0]">
                          {issue.check} · {node?.name ?? issue.nodeId}
                        </span>
                      </button>
                      {issue.fix && !fixesDisabled ? (
                        <button
                          type="button"
                          onClick={() => applyFixes([issue])}
                          title={issue.fix.label}
                          className="shrink-0 rounded-[4px] border border-[#E5E5E0] px-2 py-1 text-[11px] text-[#1A1A1A] transition-colors hover:border-[#4B57DB] hover:text-[#4B57DB] dark:border-[#333333] dark:text-white"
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
            <p className="border-b border-[#EFEFEC] px-3 py-1.5 text-[11px] text-[#6B6B6B] dark:border-[#333333]">{props.fixesDisabledReason}</p>
          ) : null}
          <div className="flex h-10 items-center gap-2 px-3">
            <span className="font-mono text-[10px] uppercase tracking-[1px] text-[#A0A0A0]">Checks</span>
            {scan ? (
              counts.error + counts.warning === 0 ? (
                <span className="inline-flex items-center gap-1 text-[12px]" style={{ color: STATUS_COLORS.pass }}>
                  <CircleCheck size={16} strokeWidth={1.5} aria-hidden /> All pass
                </span>
              ) : (
                <span className="inline-flex items-center gap-2 text-[12px]" aria-live="polite">
                  {counts.error > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <CircleX size={16} strokeWidth={1.5} aria-hidden style={{ color: STATUS_COLORS.error }} />
                      {counts.error} {counts.error === 1 ? "error" : "errors"}
                    </span>
                  ) : null}
                  {counts.warning > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <TriangleAlert size={16} strokeWidth={1.5} aria-hidden style={{ color: STATUS_COLORS.warning }} />
                      {counts.warning} {counts.warning === 1 ? "warning" : "warnings"}
                    </span>
                  ) : null}
                </span>
              )
            ) : (
              <span className="text-[12px] text-[#6B6B6B]">Contrast, overflow, spacing, tokens, a11y</span>
            )}

            <div className="ml-auto flex items-center gap-1">
              {fixable.length > 0 ? (
                <button
                  type="button"
                  onClick={() => applyFixes(fixable)}
                  className="inline-flex h-7 items-center gap-1 rounded-[4px] bg-[#4B57DB] px-2 text-[12px] font-medium text-white transition-colors hover:bg-[#3D49C7]"
                >
                  <Wand2 size={16} strokeWidth={1.5} aria-hidden /> Fix {fixable.length}
                </button>
              ) : null}
              <button
                type="button"
                onClick={runScan}
                className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#E5E5E0] px-2 text-[12px] transition-colors hover:border-[#4B57DB] hover:text-[#4B57DB] dark:border-[#333333]"
              >
                <ScanSearch size={16} strokeWidth={1.5} aria-hidden /> {scan ? "Rescan" : "Scan"}
              </button>
              {scan ? (
                <>
                  <button
                    type="button"
                    aria-pressed={heatmap}
                    aria-label="Issue heatmap"
                    title="Issue heatmap"
                    onClick={() => setHeatmap((value) => !value)}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-[4px] border transition-colors ${heatmap ? "border-[#4B57DB] text-[#4B57DB]" : "border-[#E5E5E0] dark:border-[#333333]"}`}
                  >
                    <Layers size={16} strokeWidth={1.5} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={expanded ? "Hide issues" : "Show issues"}
                    onClick={() => setExpanded((value) => !value)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-[#E5E5E0] transition-colors hover:border-[#4B57DB] dark:border-[#333333]"
                  >
                    {expanded ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden /> : <ChevronUp size={16} strokeWidth={1.5} aria-hidden />}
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
