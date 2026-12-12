import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** Edges this close but not equal read as a mistake; further apart reads as intent. */
const NEAR_MISS_PX = 4;

export const alignmentCheck: DesignCheck = {
  id: "alignment",
  needs: "render",
  run({ tree, render }) {
    if (!render) return [];
    const issues: ScanIssue[] = [];
    for (const { node } of indexTree(tree).inOrder) {
      const stacked = node.style.display === "flex" && node.style.flexDirection === "column";
      const leftAligned = !node.style.alignItems || node.style.alignItems === "flex-start" || node.style.alignItems === "stretch";
      const children = (node.children ?? []).filter((child) => child.style.position !== "absolute");
      if (!stacked || !leftAligned || children.length < 3) continue;
      const lefts = children.map((child) => render.nodes[child.id]?.box.x).filter((x): x is number => typeof x === "number");
      if (lefts.length < 3) continue;
      const counts = new Map<number, number>();
      for (const x of lefts) counts.set(Math.round(x), (counts.get(Math.round(x)) ?? 0) + 1);
      const [majority] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
      for (const child of children) {
        const x = render.nodes[child.id]?.box.x;
        if (typeof x !== "number") continue;
        const delta = Math.abs(Math.round(x) - majority);
        if (delta === 0 || delta > NEAR_MISS_PX) continue;
        issues.push({
          id: `alignment:${child.id}`,
          check: "alignment",
          severity: "warning",
          nodeId: child.id,
          message: `Left edge is ${delta}px off its siblings in “${node.name}”.`,
          measured: { offsetPx: delta },
        });
      }
    }
    return issues;
  },
};
