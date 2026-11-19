import { stableSerialize } from "@/lib/canvas/canvas-content-hash";
import {
  deduplicateCrossItemIds,
  mergeItemContents,
  reconcileSiteArtboardStructure,
  sanitizeSelection,
  serializeCanvasItem,
} from "@/lib/canvas/canvas-merge";
import type { ComponentMaster } from "@/lib/canvas/design-node";
import type { HistoryStack } from "@/lib/canvas/history";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";

/** What changed remotely: the last saved canvas the editor knew, and the canvas that replaced it. */
export type RemoteRebase = {
  baseItems: CanvasItem[];
  remoteItems: CanvasItem[];
  baseComponents: ComponentMaster[];
  remoteComponents: ComponentMaster[];
  /**
   * Item IDs present in the live canvas state after applying the remote revision.
   * When provided, a remotely-deleted item that had local edits in a snapshot is kept if it
   * survived in the live state, and dropped otherwise. When omitted, remotely-deleted items
   * are dropped from snapshots.
   */
  liveItemIds?: string[];
};

/**
 * Apply a remote change to every undo snapshot. Afterwards each snapshot contains the remote
 * change, so undo and redo step through the designer's own edits and can never bring back a
 * canvas from before the remote write. Where a snapshot and the remote change disagree, the
 * remote side wins, including deletions — except for locally-edited items that survived the
 * remote deletion in the live canvas (`liveItemIds`).
 */
export function rebaseHistoryStack(stack: HistoryStack, rebase: RemoteRebase): HistoryStack {
  if (stack.entries.length === 0) return stack;

  const remoteChangedComponents =
    rebase.remoteComponents !== rebase.baseComponents &&
    stableSerialize(rebase.remoteComponents) !== stableSerialize(rebase.baseComponents);

  const serializedCache = new WeakMap<CanvasItem, string>();
  const getSerialized = (item: CanvasItem): string => {
    const cached = serializedCache.get(item);
    if (cached !== undefined) return cached;
    const serialized = serializeCanvasItem(item);
    serializedCache.set(item, serialized);
    return serialized;
  };
  const fastSame = (a: CanvasItem, b: CanvasItem): boolean =>
    a === b || getSerialized(a) === getSerialized(b);

  const baseById = new Map(rebase.baseItems.map((item) => [item.id, item]));
  const remoteById = new Map(rebase.remoteItems.map((item) => [item.id, item]));

  const remoteUnchangedIds = new Set<string>();
  const remoteEditedIds = new Set<string>();
  const remoteAddedIds = new Set<string>();
  const remoteDeletedIds = new Set<string>();
  const remoteChangedSiteIds = new Set<string>();

  const recordSiteId = (item: CanvasItem | undefined) => {
    if (item && item.kind === "artboard" && item.siteId) {
      remoteChangedSiteIds.add(item.siteId);
    }
  };

  for (const [id, r] of remoteById) {
    const b = baseById.get(id);
    if (!b) {
      remoteAddedIds.add(id);
      recordSiteId(r);
    } else if (fastSame(b, r)) {
      remoteUnchangedIds.add(id);
    } else {
      remoteEditedIds.add(id);
      recordSiteId(b);
      recordSiteId(r);
    }
  }
  for (const [id, b] of baseById) {
    if (!remoteById.has(id)) {
      remoteDeletedIds.add(id);
      recordSiteId(b);
    }
  }

  let remoteReorderedItems = rebase.baseItems.length !== rebase.remoteItems.length;
  if (!remoteReorderedItems) {
    for (let i = 0; i < rebase.baseItems.length; i++) {
      if (rebase.baseItems[i]!.id !== rebase.remoteItems[i]!.id) {
        remoteReorderedItems = true;
        break;
      }
    }
  }

  const remoteChangedItems =
    remoteEditedIds.size > 0 ||
    remoteAddedIds.size > 0 ||
    remoteDeletedIds.size > 0 ||
    remoteReorderedItems;

  if (!remoteChangedItems && !remoteChangedComponents) {
    return stack;
  }

  if (!remoteChangedItems) {
    return {
      ...stack,
      entries: stack.entries.map((entry) => ({
        ...entry,
        componentsBefore: rebase.remoteComponents,
      })),
    };
  }

  const keepRemoteDeletedIds = rebase.liveItemIds ? new Set(rebase.liveItemIds) : undefined;
  // For each remotely-deleted item that survived in the live state, only keep it in the
  // contiguous post-base edit run adjacent to `stack.cursor`. Once undo (or redo) crosses back
  // to an entry where the item matches `base` (or is absent), older/further pre-save snapshots
  // must NOT resurrect the deleted item.
  const keptDeletedEntryIndices = new Map<string, Set<number>>();
  if (keepRemoteDeletedIds && keepRemoteDeletedIds.size > 0 && remoteDeletedIds.size > 0) {
    const entryCount = stack.entries.length;
    const cursor = Math.min(stack.cursor, entryCount - 1);
    for (const id of remoteDeletedIds) {
      if (!keepRemoteDeletedIds.has(id)) continue;
      const b = baseById.get(id)!;
      const allowed = new Set<number>();
      for (let i = cursor; i >= 0; i--) {
        const l = stack.entries[i]!.stateBefore.find((item) => item.id === id);
        if (!l || fastSame(l, b)) break;
        allowed.add(i);
      }
      for (let i = Math.max(0, cursor + 1); i < entryCount; i++) {
        const l = stack.entries[i]!.stateBefore.find((item) => item.id === id);
        if (!l || fastSame(l, b)) break;
        allowed.add(i);
      }
      if (allowed.size > 0) keptDeletedEntryIndices.set(id, allowed);
    }
  }

  const mergedItemCache = new Map<string, WeakMap<CanvasItem, CanvasItem>>();
  const itemIdsCache = new WeakMap<CanvasItem, Set<string>>();

  const mergeEditedItem = (id: string, b: CanvasItem, l: CanvasItem, r: CanvasItem): CanvasItem => {
    let byLocal = mergedItemCache.get(id);
    if (!byLocal) {
      byLocal = new WeakMap();
      mergedItemCache.set(id, byLocal);
    }
    const cached = byLocal.get(l);
    if (cached) return cached;
    let merged: CanvasItem;
    if (fastSame(l, b) || fastSame(r, l)) {
      merged = r;
    } else {
      merged = mergeItemContents(b, l, r)?.item ?? r;
    }
    byLocal.set(l, merged);
    return merged;
  };

  return {
    ...stack,
    entries: stack.entries.map((entry, entryIndex) => {
      const localById = new Map(entry.stateBefore.map((item) => [item.id, item]));
      const taken = new Map<string, CanvasItem>();

      for (const id of remoteUnchangedIds) {
        const l = localById.get(id);
        if (!l) continue; // local deleted it, remote left it alone
        const b = baseById.get(id)!;
        const r = remoteById.get(id)!;
        taken.set(id, l === b ? r : l);
      }

      for (const id of remoteAddedIds) {
        taken.set(id, remoteById.get(id)!);
      }

      for (const id of remoteEditedIds) {
        const l = localById.get(id);
        const r = remoteById.get(id)!;
        if (!l) {
          taken.set(id, r); // local deleted it, remote edited it -> remote wins
        } else {
          taken.set(id, mergeEditedItem(id, baseById.get(id)!, l, r));
        }
      }

      if (keptDeletedEntryIndices.size > 0) {
        for (const [id, allowed] of keptDeletedEntryIndices) {
          if (!allowed.has(entryIndex)) continue;
          const l = localById.get(id);
          if (l) taken.set(id, l);
        }
      }

      for (const localItem of entry.stateBefore) {
        if (!baseById.has(localItem.id) && !remoteById.has(localItem.id)) {
          taken.set(localItem.id, localItem); // locally added in this snapshot
        }
      }

      const ordered: CanvasItem[] = [];
      for (const remoteItem of rebase.remoteItems) {
        const kept = taken.get(remoteItem.id);
        if (kept) ordered.push(kept);
      }
      for (const localItem of entry.stateBefore) {
        if (!remoteById.has(localItem.id) && taken.has(localItem.id)) {
          ordered.push(taken.get(localItem.id)!);
        }
      }

      const reconciled =
        remoteChangedSiteIds.size > 0
          ? reconcileSiteArtboardStructure({
              items: ordered,
              baseById,
              localById,
              remoteById,
              onlySiteIds: remoteChangedSiteIds,
            })
          : ordered;

      const items = deduplicateCrossItemIds({
        items: reconciled,
        remoteItems: rebase.remoteItems,
        localById,
        itemIdsCache,
      });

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
