import { emptyBodyReason } from "../empty-body";
import type { DesignCheck } from "../types";

/** A screen whose shell has content and whose body has almost none (benchmark v2, CC-1). */
export const emptyBodyCheck: DesignCheck = {
  id: "empty-body",
  needs: "tree",
  run({ tree, breakpoint }) {
    const reason = emptyBodyReason(tree, breakpoint);
    if (!reason) return [];
    const message = `${reason[0]!.toUpperCase()}${reason.slice(1)}.`;
    return [{ id: `empty-body:${tree.id}`, check: "empty-body", severity: "error", nodeId: tree.id, message }];
  },
};
