import type { DesignNode } from "@/lib/canvas/design-node";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { fixPatches } from "./scan";
import type { ScanIssue } from "./types";

/**
 * Canvas actions that apply these issues' fixes to an artboard: one PUSH_HISTORY first (so a
 * single undo reverts every fix), then one style or content update per patch.
 */
export function fixActions(itemId: string, tree: DesignNode, issues: ScanIssue[]): CanvasAction[] {
  const patches = fixPatches(issues);
  if (patches.length === 0) return [];
  const label = issues.length === 1 ? (issues[0]!.fix?.label ?? "Applied fix") : `Applied ${issues.length} check fixes`;
  return [
    { type: "PUSH_HISTORY", description: label },
    ...patches.map((patch): CanvasAction =>
      "style" in patch
        ? { type: "UPDATE_NODE_STYLE", itemId, nodeId: patch.nodeId, style: patch.style }
        : {
            type: "UPDATE_NODE",
            itemId,
            nodeId: patch.nodeId,
            changes: { content: { ...findDesignNodeById(tree, patch.nodeId)?.content, ...patch.content } } as never,
          },
    ),
  ];
}
