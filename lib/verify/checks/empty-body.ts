import { contentCount, emptyBodyReason, hasShell } from "../empty-body";
import type { DesignCheck } from "../types";

/**
 * A screen whose shell has content and whose body has almost none (benchmark v2, CC-1). Scans
 * also run on sections and cards, so the check only applies to trees that have a shell. The scan
 * does not know whether the tree is a single page or a screen in a set: a shell over no content
 * is an error; a shell over a sparse body (a 404, a coming-soon page) is a warning.
 */
export const emptyBodyCheck: DesignCheck = {
  id: "empty-body",
  needs: "tree",
  run({ tree, breakpoint }) {
    if (!hasShell(tree)) return [];
    const empty = emptyBodyReason(tree, "page", breakpoint);
    if (empty) {
      return [{ id: `empty-body:${tree.id}`, check: "empty-body", severity: "error", nodeId: tree.id, message: `${empty[0]!.toUpperCase()}${empty.slice(1)}.` }];
    }
    if (!emptyBodyReason(tree, "screen", breakpoint)) return [];
    const body = contentCount(tree, breakpoint, true);
    const message = `The body is sparse: ${body} content node${body === 1 ? "" : "s"} outside the header and navigation.`;
    return [{ id: `empty-body:${tree.id}`, check: "empty-body", severity: "warning", nodeId: tree.id, message }];
  },
};
