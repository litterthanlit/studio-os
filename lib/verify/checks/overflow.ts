import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** Text narrower than this many font sizes, with more than a word in it, breaks mid-word. */
const SQUEEZED_EMS = 3;

export const overflowCheck: DesignCheck = {
  id: "overflow",
  needs: "render",
  run({ tree, render }) {
    if (!render) return [];
    const index = indexTree(tree);
    const issues: ScanIssue[] = [];
    const viewportWidth = render.viewport.width;
    const pastEdge = (id: string) => {
      const box = render.nodes[id]?.box;
      return box ? box.x + box.width - viewportWidth : 0;
    };
    for (const { node } of index.inOrder) {
      const measured = render.nodes[node.id];
      if (!measured) continue;

      // Past the screen edge: report the deepest node that sticks out, not every ancestor.
      const beyond = pastEdge(node.id);
      if (beyond > 1 && !(node.children ?? []).some((child) => pastEdge(child.id) > 1)) {
        issues.push({
          id: `overflow:${node.id}:edge`,
          check: "overflow",
          severity: "error",
          nodeId: node.id,
          message: `Extends ${Math.round(beyond)}px past the ${viewportWidth}px screen edge.`,
          measured: { beyondPx: Math.round(beyond), viewportWidth },
        });
      }

      if (measured.textLength > 8 && measured.fontSize > 0 && measured.box.width < measured.fontSize * SQUEEZED_EMS) {
        issues.push({
          id: `overflow:${node.id}:squeezed`,
          check: "overflow",
          severity: "error",
          nodeId: node.id,
          message: `Text is squeezed into a ${Math.round(measured.box.width)}px column, so words break mid-word.`,
          measured: { widthPx: Math.round(measured.box.width), fontSize: measured.fontSize },
        });
      }

      if (node.style.overflow === "hidden" && (measured.overflowX > 1 || measured.overflowY > 1)) {
        const cut = Math.round(Math.max(measured.overflowX, measured.overflowY));
        issues.push({
          id: `overflow:${node.id}:clipped`,
          check: "overflow",
          severity: "warning",
          nodeId: node.id,
          message: `Content is cut off by ${cut}px.`,
          measured: { clippedPx: cut },
        });
      }
    }
    return issues;
  },
};
