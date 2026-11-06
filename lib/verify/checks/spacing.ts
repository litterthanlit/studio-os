import type { DesignNodeStyle } from "@/lib/canvas/design-node";
import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** 0–2px are hairlines and resets, not spacing decisions. */
const HAIRLINE_PX = 2;

function snap(value: number, unit: number): number {
  return Math.max(unit, Math.round(value / unit) * unit);
}

function parseGap(gap: DesignNodeStyle["gap"]): number[] {
  if (typeof gap === "number") return [gap];
  if (typeof gap === "string") return gap.split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
  return [];
}

export const spacingCheck: DesignCheck = {
  id: "spacing",
  needs: "tree",
  run({ tree, tokens }) {
    const unit = tokens?.spacing?.unit && tokens.spacing.unit > 0 ? tokens.spacing.unit : 4;
    const off = (value: number) => value > HAIRLINE_PX && value % unit !== 0;
    const issues: ScanIssue[] = [];
    for (const { node } of indexTree(tree).inOrder) {
      const offenders: string[] = [];
      const style: Partial<DesignNodeStyle> = {};
      const padding = node.style.padding;
      if (padding) {
        const sides = (["top", "right", "bottom", "left"] as const).filter((side) => typeof padding[side] === "number" && off(padding[side]!));
        if (sides.length) {
          offenders.push(...sides.map((side) => `padding-${side} ${padding[side]}px`));
          style.padding = { ...padding, ...Object.fromEntries(sides.map((side) => [side, snap(padding[side]!, unit)])) };
        }
      }
      const gaps = parseGap(node.style.gap);
      if (gaps.some(off)) {
        offenders.push(`gap ${gaps.join(" ")}px`);
        const snapped = gaps.map((value) => (off(value) ? snap(value, unit) : value));
        style.gap = typeof node.style.gap === "number" ? snapped[0] : snapped.join(" ");
      }
      if (offenders.length === 0) continue;
      issues.push({
        id: `spacing:${node.id}`,
        check: "spacing",
        severity: "warning",
        nodeId: node.id,
        message: `${offenders.join(", ")} ${offenders.length === 1 ? "is" : "are"} off the ${unit}px spacing scale.`,
        measured: { unit, values: offenders.join(", ") },
        fix: { label: `Snap to the ${unit}px scale`, patches: [{ nodeId: node.id, style }] },
      });
    }
    return issues;
  },
};
