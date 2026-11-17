"use client";

import { CircleX, TriangleAlert } from "lucide-react";
import type { RenderMetrics } from "@/lib/render/measure";
import type { ScanIssue } from "@/lib/verify/types";

/** Verification-only status palette (master plan §1.6). Always paired with an icon and text. */
export const STATUS_COLORS = {
  error: "#EF4444",
  warning: "#F59E0B",
  pass: "#10B981",
} as const;

type NodeHeat = { nodeId: string; severity: "error" | "warning"; issues: ScanIssue[] };

/** Issues grouped per node; a node with any error is drawn as an error. */
export function heatByNode(issues: ScanIssue[]): NodeHeat[] {
  const byNode = new Map<string, NodeHeat>();
  for (const issue of issues) {
    const entry = byNode.get(issue.nodeId) ?? { nodeId: issue.nodeId, severity: "warning" as const, issues: [] };
    entry.issues.push(issue);
    if (issue.severity === "error") entry.severity = "error";
    byNode.set(issue.nodeId, entry);
  }
  return [...byNode.values()];
}

/**
 * Outlines every node with issues on the artboard, in the status palette, with a tag (icon +
 * count) that selects the node. Boxes come from the scan, in artboard pixels.
 */
export function IssueHeatmap({ issues, metrics, onSelect, zoom }: { issues: ScanIssue[]; metrics: RenderMetrics; onSelect: (nodeId: string) => void; zoom: number }) {
  const heat = heatByNode(issues);
  const tagScale = 1 / Math.max(zoom, 0.05);
  return (
    <div className="pointer-events-none absolute left-0 top-0 z-10" aria-hidden={heat.length === 0}>
      {heat.map(({ nodeId, severity, issues: nodeIssues }) => {
        const box = metrics.nodes[nodeId]?.box;
        if (!box) return null;
        const color = STATUS_COLORS[severity];
        const Icon = severity === "error" ? CircleX : TriangleAlert;
        return (
          <div
            key={nodeId}
            className="absolute"
            style={{
              left: box.x,
              top: box.y,
              width: Math.max(box.width, 2),
              height: Math.max(box.height, 2),
              outline: `${1.5 * tagScale}px solid ${color}`,
              background: `${color}14`,
            }}
          >
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelect(nodeId);
              }}
              aria-label={`${nodeIssues.length} ${severity === "error" ? "error" : "warning"}${nodeIssues.length === 1 ? "" : "s"}: ${nodeIssues.map((issue) => issue.message).join(" ")}`}
              title={nodeIssues.map((issue) => issue.message).join("\n")}
              className="pointer-events-auto absolute left-0 top-0 inline-flex items-center gap-0.5 rounded-[2px] px-1 py-px text-[10px] font-medium text-white"
              style={{ background: color, transform: `translateY(-100%) scale(${tagScale})`, transformOrigin: "left bottom" }}
            >
              <Icon size={12} strokeWidth={2} aria-hidden />
              {nodeIssues.length}
            </button>
          </div>
        );
      })}
    </div>
  );
}
