import { stableSerialize } from "@/lib/canvas/canvas-content-hash";
import { mergeCanvasItems, sanitizeSelection } from "@/lib/canvas/canvas-merge";
import type { ComponentMaster } from "@/lib/canvas/design-node";
import type { HistoryStack } from "@/lib/canvas/history";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";

/** What changed remotely: the last saved canvas the editor knew, and the canvas that replaced it. */
export type RemoteRebase = {
  baseItems: CanvasItem[];
  remoteItems: CanvasItem[];
  baseComponents: ComponentMaster[];
  remoteComponents: ComponentMaster[];
};

/**
 * Apply a remote change to every undo snapshot. Afterwards each snapshot contains the remote
 * change, so undo and redo step through the designer's own edits and can never bring back a
 * canvas from before the remote write. Where a snapshot and the remote change disagree, the
 * remote side wins, including deletions.
 */
export function rebaseHistoryStack(stack: HistoryStack, rebase: RemoteRebase): HistoryStack {
  const remoteChangedComponents =
    stableSerialize(rebase.remoteComponents) !== stableSerialize(rebase.baseComponents);
  return {
    ...stack,
    entries: stack.entries.map((entry) => {
      const items = mergeCanvasItems({
        base: rebase.baseItems,
        local: entry.stateBefore,
        remote: rebase.remoteItems,
        whenRemoteDeletedLocalEdited: "drop",
      }).items;
      return {
        ...entry,
        stateBefore: items,
        selectionBefore: sanitizeSelection(entry.selectionBefore, items),
        // Remote wins: when the remote change touched the components, every snapshot takes them.
        componentsBefore: remoteChangedComponents ? rebase.remoteComponents : entry.componentsBefore,
      };
    }),
  };
}
