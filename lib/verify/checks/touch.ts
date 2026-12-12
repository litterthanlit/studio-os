import type { DesignNodeStyle } from "@/lib/canvas/design-node";
import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** WCAG 2.5.5 target size and both platforms' guidelines (44pt iOS, 48dp Android). */
export const MIN_TOUCH_TARGET_PX = 44;

export const touchCheck: DesignCheck = {
  id: "touch",
  needs: "render",
  unavailable: ({ breakpoint }) => (breakpoint === "mobile" ? null : "touch targets apply to mobile screens"),
  run({ tree, render }) {
    if (!render) return [];
    const issues: ScanIssue[] = [];
    for (const { node } of indexTree(tree).inOrder) {
      const interactive =
        node.type === "button" ||
        node.type === "input" ||
        (node.type === "text" && Boolean(node.content?.href));
      const box = render.nodes[node.id]?.box;
      if (!interactive || !box) continue;
      if (box.width >= MIN_TOUCH_TARGET_PX && box.height >= MIN_TOUCH_TARGET_PX) continue;
      const style: Partial<DesignNodeStyle> = {};
      if (box.height < MIN_TOUCH_TARGET_PX) style.minHeight = MIN_TOUCH_TARGET_PX;
      if (box.width < MIN_TOUCH_TARGET_PX) style.minWidth = MIN_TOUCH_TARGET_PX;
      issues.push({
        id: `touch:${node.id}`,
        check: "touch",
        severity: "error",
        nodeId: node.id,
        message: `Tap target is ${Math.round(box.width)}×${Math.round(box.height)}px; mobile needs at least ${MIN_TOUCH_TARGET_PX}×${MIN_TOUCH_TARGET_PX}px.`,
        measured: { width: Math.round(box.width), height: Math.round(box.height) },
        fix: { label: `Grow to ${MIN_TOUCH_TARGET_PX}px`, patches: [{ nodeId: node.id, style }] },
      });
    }
    return issues;
  },
};
