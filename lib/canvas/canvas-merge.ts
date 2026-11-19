/**
 * Three-way merge of canvas states: per canvas item, and inside each item per
 * field and (via `getNodeTree` / `withUpdatedTree` and `mergeNodeTrees`) per
 * design node and property.
 *
 * `base` is the state last known to be in Convex, `local` is the editor's
 * state with unsaved edits, `remote` is the newer revision an agent wrote.
 * Changes only the designer made are kept, changes only the agent made are
 * taken, and when both changed the same property the agent's value stays and
 * the designer's version of that item is reported as a conflict so it can be
 * backed up.
 *
 * Also holds the provider's remote-apply decisions (`syncedBaseFromRemote`,
 * `decideRemoteApply`) and the conflict backup format, so the proof can test them.
 *
 * Pure: no React, no DOM. `mergeCanvasStates` does not mutate its inputs.
 */

import { hashCanvasPersistState, stableSerialize } from "./canvas-content-hash";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "./canvas-convex-sync";
import { getNodeTree, withUpdatedTree } from "./canvas-item-conversion";
import { findDesignNodeById, type DesignNode } from "./design-node";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type UnifiedCanvasState,
} from "./unified-canvas-state";
import { flattenTree, type FlatNode, type NodeMap } from "@/lib/sync/node-map";
import { mergeNodeTrees, mergeValue, type MergeCounters } from "@/lib/sync/node-merge";

export type CanvasMergeConflict = {
  itemId: string;
  kind: "both-edited" | "remote-deleted-local-edited";
  /** The designer's version of the item, kept so it can be backed up. */
  localItem: CanvasItem;
  /** Set when the item was merged inside and this many of the designer's changes lost to the agent's. */
  propertyConflicts?: number;
};

export type CanvasMergeResult = {
  state: UnifiedCanvasState;
  conflicts: CanvasMergeConflict[];
  /** Number of items whose local version was kept or added. */
  localChangesKept: number;
};

/** Item fields that belong to the design tree. They are merged node by node, not as item fields. */
const TREE_OWNED_KEYS: Record<string, string[]> = {
  artboard: ["pageTree", "compiledCode"],
  frame: ["name", "style", "children", "isGroup", "responsiveOverrides", "hidden", "componentRef"],
  text: ["name", "style", "content", "responsiveOverrides", "hidden"],
};

type Fields = Record<string, unknown>;

function withoutCompiledCode(item: CanvasItem): unknown {
  if (item.kind !== "artboard" || !("compiledCode" in item)) return item;
  const copy: Record<string, unknown> = { ...item };
  delete copy.compiledCode;
  return copy;
}

/** Stable serialization of a canvas item ignoring derived `compiledCode`. */
export function serializeCanvasItem(item: CanvasItem): string {
  return stableSerialize(withoutCompiledCode(item));
}

/** True when two canvas items are equivalent, ignoring derived `compiledCode`. */
export function sameCanvasItem(a: CanvasItem, b: CanvasItem): boolean {
  return a === b || serializeCanvasItem(a) === serializeCanvasItem(b);
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || stableSerialize(a) === stableSerialize(b);
}

/**
 * Merge two versions of one item that both changed since `base`. Fields of the item are merged
 * one by one. The design tree is merged node by node. Returns null when that is not possible
 * (the kind changed, a tree is in the legacy format, or the node merge gave up).
 */
export function mergeItemContents(
  base: CanvasItem,
  local: CanvasItem,
  remote: CanvasItem,
): { item: CanvasItem; conflicts: number } | null {
  if (base.kind !== local.kind || local.kind !== remote.kind) return null;
  const counters: MergeCounters = { conflicts: 0, localKept: 0 };
  const treeKeys = TREE_OWNED_KEYS[remote.kind] ?? [];
  const b = base as unknown as Fields;
  const l = local as unknown as Fields;
  const r = remote as unknown as Fields;
  const shell: Fields = {};
  for (const key of new Set([...Object.keys(r), ...Object.keys(l)])) {
    if (treeKeys.includes(key)) {
      if (r[key] !== undefined) shell[key] = r[key];
      continue;
    }
    const value = mergeValue(b[key], l[key], r[key], 0, counters);
    if (value !== undefined) shell[key] = value;
  }
  const shellItem = shell as unknown as CanvasItem;
  if (treeKeys.length === 0) return { item: shellItem, conflicts: counters.conflicts };

  const baseTree = getNodeTree(base);
  const localTree = getNodeTree(local);
  const remoteTree = getNodeTree(remote);
  if (!baseTree || !localTree || !remoteTree) return null;
  const merged = mergeNodeTrees({ base: baseTree, local: localTree, remote: remoteTree });
  if (!merged) return null;
  return { item: withUpdatedTree(shellItem, merged.tree), conflicts: counters.conflicts + merged.conflicts };
}

// ─── Site structural reconciliation (same siteId artboards) ─────────────────

function flatNodeEqual(a: FlatNode, b: FlatNode): boolean {
  return (
    a.parentId === b.parentId &&
    sameValue(a.fields, b.fields) &&
    sameValue(a.childIds, b.childIds)
  );
}

function sameTreeStructure(a: NodeMap, b: NodeMap): boolean {
  if (a.rootId !== b.rootId || a.nodes.size !== b.nodes.size) return false;
  for (const [id, nodeA] of a.nodes) {
    const nodeB = b.nodes.get(id);
    if (!nodeB || nodeA.parentId !== nodeB.parentId) return false;
    if (nodeA.childIds.length !== nodeB.childIds.length) return false;
    for (let i = 0; i < nodeA.childIds.length; i++) {
      if (nodeA.childIds[i] !== nodeB.childIds[i]) return false;
    }
  }
  return true;
}

function sameNodeStructure(
  map: NodeMap,
  targetMembers: Set<string>,
  targetParentOf: Map<string, string | null>,
  targetChildOrder: Map<string, string[]>,
): boolean {
  if (map.nodes.size !== targetMembers.size) return false;
  for (const id of targetMembers) {
    const node = map.nodes.get(id);
    if (!node) return false;
    if (node.parentId !== (targetParentOf.get(id) ?? null)) return false;
    const expected = targetChildOrder.get(id) ?? [];
    if (node.childIds.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i++) {
      if (node.childIds[i] !== expected[i]) return false;
    }
  }
  return true;
}

function flattenIfSameRoot(item: CanvasItem | undefined, rootId: string): NodeMap | null {
  if (!item) return null;
  const tree = getNodeTree(item);
  if (!tree) return null;
  const map = flattenTree(tree);
  return map && map.rootId === rootId ? map : null;
}

function sameIdArray(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function cloneFields(fields: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(fields);
}

/**
 * Reconcile structural differences across artboards sharing a non-empty `siteId` and the same
 * tree `rootId` (e.g., desktop + mobile breakpoints of one site).
 *
 * Ensures every artboard in the site group ends up with the exact same node ID set and
 * parent-child hierarchy, while preserving each artboard's own breakpoint styles,
 * `responsiveOverrides`, and `hidden` flags on surviving or restored nodes.
 */
export function reconcileSiteArtboardStructure(args: {
  items: CanvasItem[];
  baseById: Map<string, CanvasItem>;
  localById: Map<string, CanvasItem>;
  remoteById: Map<string, CanvasItem>;
  conflicts?: CanvasMergeConflict[];
  /** Optional filter: only reconcile siteIds present in this set. */
  onlySiteIds?: ReadonlySet<string>;
}): CanvasItem[] {
  const { items, baseById, localById, remoteById, conflicts, onlySiteIds } = args;
  const siteGroups = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind !== "artboard" || !item.siteId) continue;
    if (onlySiteIds && !onlySiteIds.has(item.siteId)) continue;
    const list = siteGroups.get(item.siteId);
    if (list) list.push(i);
    else siteGroups.set(item.siteId, [i]);
  }

  let nextItems: CanvasItem[] | null = null;

  for (const indices of siteGroups.values()) {
    if (indices.length < 2) continue;

    // Flatten each artboard in the site and sub-group by rootId so separate pages sharing a
    // default siteId are never cross-merged.
    const byRoot = new Map<string, Array<{ index: number; item: ArtboardItem; merged: NodeMap }>>();
    for (const index of indices) {
      const item = items[index] as ArtboardItem;
      const tree = getNodeTree(item);
      if (!tree) continue;
      const map = flattenTree(tree);
      if (!map) continue;
      const list = byRoot.get(map.rootId);
      if (list) list.push({ index, item, merged: map });
      else byRoot.set(map.rootId, [{ index, item, merged: map }]);
    }

    for (const [rootId, rawGroup] of byRoot) {
      if (rawGroup.length < 2) continue;
      // Fast check: already structurally identical across all breakpoints.
      let alreadySynced = true;
      for (let i = 1; i < rawGroup.length; i++) {
        if (!sameTreeStructure(rawGroup[0]!.merged, rawGroup[i]!.merged)) {
          alreadySynced = false;
          break;
        }
      }
      if (alreadySynced) continue;

      // Put desktop first as canonical tie-breaker, preserving relative order otherwise.
      const group = [...rawGroup]
        .sort((a, b) => {
          const aDesktop = a.item.breakpoint === "desktop" ? 0 : 1;
          const bDesktop = b.item.breakpoint === "desktop" ? 0 : 1;
          return aDesktop - bDesktop;
        })
        .map((entry) => ({
          ...entry,
          base: flattenIfSameRoot(baseById.get(entry.item.id), rootId),
          local: flattenIfSameRoot(localById.get(entry.item.id), rootId),
          remote: flattenIfSameRoot(remoteById.get(entry.item.id), rootId),
        }));

      const remoteTouchedOn = (
        member: (typeof group)[number],
        id: string,
      ): boolean => {
        const rNode = member.remote?.nodes.get(id);
        if (!rNode) return false;
        const bNode = member.base?.nodes.get(id);
        return !bNode || !flatNodeEqual(rNode, bNode);
      };

      const allMergedIds = new Set<string>();
      for (const member of group) {
        for (const id of member.merged.nodes.keys()) allMergedIds.add(id);
      }

      // A node deleted by remote on at least one artboard (where it existed in base) and not
      // modified/added by remote on any sibling artboard is structurally deleted for the site.
      const remoteDeletedIds = new Set<string>();
      for (const id of allMergedIds) {
        if (id === rootId) continue;
        const deletedInSomeRemote = group.some(
          (m) => m.base?.nodes.has(id) && m.remote !== null && !m.remote.nodes.has(id),
        );
        if (!deletedInSomeRemote) continue;
        const touchedInSomeRemote = group.some((m) => remoteTouchedOn(m, id));
        if (!touchedInSomeRemote) remoteDeletedIds.add(id);
      }

      const targetMembers = new Set<string>([rootId]);
      for (const id of allMergedIds) {
        if (!remoteDeletedIds.has(id)) targetMembers.add(id);
      }

      // Parent selection for each target member.
      const targetParentOf = new Map<string, string | null>([[rootId, null]]);
      const parentFromLocal = new Set<string>();
      const pickParent = (id: string): { parentId: string | null; fromLocal: boolean } => {
        // 1. Prefer an artboard where remote moved the node.
        for (const m of group) {
          const mNode = m.merged.nodes.get(id);
          const rNode = m.remote?.nodes.get(id);
          const bNode = m.base?.nodes.get(id);
          if (mNode && rNode && rNode.parentId === mNode.parentId && rNode.parentId !== bNode?.parentId) {
            return { parentId: mNode.parentId, fromLocal: false };
          }
        }
        // 2. Next prefer an artboard where local moved the node under a surviving target parent.
        for (const m of group) {
          const mNode = m.merged.nodes.get(id);
          const lNode = m.local?.nodes.get(id);
          const bNode = m.base?.nodes.get(id);
          if (
            mNode &&
            lNode &&
            lNode.parentId === mNode.parentId &&
            lNode.parentId !== bNode?.parentId &&
            mNode.parentId != null &&
            targetMembers.has(mNode.parentId)
          ) {
            return { parentId: mNode.parentId, fromLocal: true };
          }
        }
        // 3. Next prefer any merged parent already in targetMembers (desktop first — e.g. a sibling
        //    artboard whose node-level merge already repaired a moved child back to its remote parent).
        for (const m of group) {
          const mNode = m.merged.nodes.get(id);
          if (mNode && mNode.parentId != null && targetMembers.has(mNode.parentId)) {
            return { parentId: mNode.parentId, fromLocal: false };
          }
        }
        // 4. Next fall back to any remote parent already in targetMembers.
        for (const m of group) {
          const rNode = m.remote?.nodes.get(id);
          if (rNode && rNode.parentId != null && targetMembers.has(rNode.parentId)) {
            return { parentId: rNode.parentId, fromLocal: false };
          }
        }
        // 5. Otherwise pick a parent that will be repaired/resurrected (preferring a remote-touched donor).
        for (const m of group) {
          const mNode = m.merged.nodes.get(id);
          if (mNode && remoteTouchedOn(m, id)) {
            return { parentId: mNode.parentId, fromLocal: false };
          }
        }
        for (const m of group) {
          const mNode = m.merged.nodes.get(id);
          if (mNode) {
            const lNode = m.local?.nodes.get(id);
            const bNode = m.base?.nodes.get(id);
            const isLocalMove =
              !!lNode && lNode.parentId === mNode.parentId && lNode.parentId !== bNode?.parentId;
            return { parentId: mNode.parentId, fromLocal: isLocalMove };
          }
        }
        return { parentId: null, fromLocal: false };
      };

      for (const id of targetMembers) {
        if (id === rootId) continue;
        const picked = pickParent(id);
        targetParentOf.set(id, picked.parentId);
        if (picked.fromLocal) parentFromLocal.add(id);
      }

      // Parent repair: guarantee every member's parent is in targetMembers.
      // Track which donor artboard resurrected each ancestor so multi-level paths walk cleanly
      // up that donor's acyclic remote tree without oscillating.
      const resurrectedByDonor = new Map<string, (typeof group)[number]>();
      const maxRepairIterations = Math.max(allMergedIds.size * 4, 16);
      let repairIterations = 0;
      let repaired = true;
      let repairExhausted = false;
      while (repaired) {
        if (++repairIterations > maxRepairIterations) {
          repairExhausted = true;
          break;
        }
        repaired = false;
        for (const id of [...targetMembers]) {
          if (id === rootId || !targetMembers.has(id)) continue;
          const parentId = targetParentOf.get(id);
          if (parentId != null && targetMembers.has(parentId)) continue;

          // Mirror mergeNodeTrees lines 138-141: if a local move placed `id` under a parent
          // that was removed, re-attach `id` to its surviving remote parent instead of deleting it.
          if (parentFromLocal.has(id)) {
            const remoteHome = group.find((m) => {
              const rParent = m.remote?.nodes.get(id)?.parentId;
              return rParent != null && targetMembers.has(rParent);
            });
            if (remoteHome) {
              targetParentOf.set(id, remoteHome.remote!.nodes.get(id)!.parentId);
              parentFromLocal.delete(id);
              repaired = true;
              continue;
            }
          }

          const existingDonor = resurrectedByDonor.get(id);
          const remoteDonor =
            parentId != null
              ? existingDonor && existingDonor.remote?.nodes.has(parentId)
                ? existingDonor
                : group.find((m) => remoteTouchedOn(m, id) && m.remote?.nodes.has(parentId))
              : undefined;

          if (remoteDonor && parentId != null) {
            // Walk up the donor's acyclic remote tree to rootId so arbitrarily deep nested edits
            // resurrect their entire ancestor chain in one monotonic pass.
            let cur: string | null = parentId;
            let walkSteps = 0;
            const maxWalk = remoteDonor.remote!.nodes.size + 1;
            while (cur != null && !targetMembers.has(cur) && ++walkSteps <= maxWalk) {
              const rParentNode = remoteDonor.remote!.nodes.get(cur);
              if (!rParentNode) break;
              targetMembers.add(cur);
              resurrectedByDonor.set(cur, remoteDonor);
              targetParentOf.set(cur, rParentNode.parentId);
              cur = rParentNode.parentId;
            }
          } else {
            targetMembers.delete(id);
            targetParentOf.delete(id);
            parentFromLocal.delete(id);
          }
          repaired = true;
        }
      }
      if (repairExhausted) continue;

      // If a parent was resurrected because of a remote edit inside it, bring back its remaining
      // remote descendants from THAT donor artboard so the section does not return half-empty.
      if (resurrectedByDonor.size > 0) {
        const donors = new Set(resurrectedByDonor.values());
        for (const donor of donors) {
          if (!donor.remote) continue;
          const donorResurrected = new Set<string>();
          for (const [resId, d] of resurrectedByDonor) {
            if (d === donor) donorResurrected.add(resId);
          }
          for (const [id, rNode] of donor.remote.nodes) {
            if (targetMembers.has(id) || !donor.merged.nodes.has(id)) continue;
            if (rNode.parentId !== null && donorResurrected.has(rNode.parentId)) {
              targetMembers.add(id);
              donorResurrected.add(id);
              targetParentOf.set(id, rNode.parentId);
            }
          }
        }
      }

      // Cycle safety check: every node must reach rootId.
      let hasCycle = false;
      for (const id of targetMembers) {
        let cur = id;
        let steps = 0;
        while (cur !== rootId) {
          const next = targetParentOf.get(cur);
          if (next == null || ++steps > targetMembers.size) {
            hasCycle = true;
            break;
          }
          cur = next;
        }
        if (hasCycle) break;
      }
      if (hasCycle) continue;

      // Child order per parent.
      const candidatesByParent = new Map<string, string[]>();
      for (const id of targetMembers) {
        const parentId = targetParentOf.get(id);
        if (parentId == null) continue;
        const list = candidatesByParent.get(parentId);
        if (list) list.push(id);
        else candidatesByParent.set(parentId, [id]);
      }

      const targetChildOrder = new Map<string, string[]>();
      for (const [parentId, list] of candidatesByParent) {
        const wanted = new Set(list);
        const countWanted = (order: string[] | undefined) =>
          order ? order.reduce((n, id) => n + (wanted.has(id) ? 1 : 0), 0) : 0;

        // Primary order: prefer remote-changed childIds, else artboard with the most wanted children (desktop first).
        let primaryOrder: string[] | undefined;
        for (const m of group) {
          const rOrder = m.remote?.nodes.get(parentId)?.childIds;
          const bOrder = m.base?.nodes.get(parentId)?.childIds;
          if (rOrder && !sameIdArray(rOrder, bOrder)) {
            primaryOrder = m.merged.nodes.get(parentId)?.childIds ?? rOrder;
            break;
          }
        }
        if (!primaryOrder) {
          let bestCount = -1;
          for (const m of group) {
            const mOrder = m.merged.nodes.get(parentId)?.childIds;
            const c = countWanted(mOrder);
            if (c > bestCount) {
              bestCount = c;
              primaryOrder = mOrder;
            }
          }
        }

        const out = (primaryOrder ?? []).filter((id) => wanted.has(id));
        const placed = new Set(out);
        const insertFrom = (order: string[] | undefined) => {
          if (!order) return;
          order.forEach((id, idx) => {
            if (!wanted.has(id) || placed.has(id)) return;
            let at = 0;
            for (let i = idx - 1; i >= 0; i--) {
              const pos = out.indexOf(order[i]!);
              if (pos >= 0) {
                at = pos + 1;
                break;
              }
            }
            out.splice(at, 0, id);
            placed.add(id);
          });
        };

        for (const m of group) insertFrom(m.merged.nodes.get(parentId)?.childIds);
        for (const m of group) insertFrom(m.remote?.nodes.get(parentId)?.childIds);
        for (const m of group) insertFrom(m.base?.nodes.get(parentId)?.childIds);
        for (const id of [...list].sort()) {
          if (!placed.has(id)) out.push(id);
        }
        targetChildOrder.set(parentId, out);
      }

      // Rebuild any artboard in the group whose structure differs from the unified target.
      const existingConflictIds = conflicts
        ? new Set(conflicts.filter((c) => c.kind === "both-edited").map((c) => c.itemId))
        : null;

      for (const member of group) {
        if (sameNodeStructure(member.merged, targetMembers, targetParentOf, targetChildOrder)) {
          continue;
        }

        // Check if reconciliation dropped any node that local had edited on this sibling artboard.
        if (conflicts && existingConflictIds && !existingConflictIds.has(member.item.id)) {
          let droppedLocalEdit = false;
          for (const [id, mNode] of member.merged.nodes) {
            if (targetMembers.has(id)) continue;
            const bNode = member.base?.nodes.get(id);
            if (!bNode || !flatNodeEqual(mNode, bNode)) {
              droppedLocalEdit = true;
              break;
            }
          }
          if (droppedLocalEdit) {
            conflicts.push({
              itemId: member.item.id,
              kind: "both-edited",
              localItem: localById.get(member.item.id) ?? member.item,
            });
            existingConflictIds.add(member.item.id);
          }
        }

        const buildNode = (id: string): DesignNode => {
          const ownMerged = member.merged.nodes.get(id);
          const ownRemote = member.remote?.nodes.get(id);
          const ownBase = member.base?.nodes.get(id);
          let source: FlatNode | undefined = ownMerged ?? ownRemote ?? ownBase;
          let cloned = false;
          if (!source) {
            for (const donor of group) {
              const found = donor.merged.nodes.get(id) ?? donor.remote?.nodes.get(id);
              if (found) {
                source = found;
                cloned = true;
                break;
              }
            }
          }
          const fields = cloned ? cloneFields(source!.fields) : { ...source!.fields };
          const childIds = targetChildOrder.get(id) ?? [];
          const hasChildrenKey = childIds.length > 0 || source!.hasChildrenKey;
          const built = { ...fields, id } as unknown as DesignNode;
          if (hasChildrenKey) built.children = childIds.map(buildNode);
          return built;
        };

        const rebuilt = buildNode(rootId);
        if (!nextItems) nextItems = [...items];
        nextItems[member.index] = withUpdatedTree(member.item, rebuilt);
      }
    }
  }

  return nextItems ?? items;
}

// ─── Cross-namespace ID deduplication ───────────────────────────────────────

function namespaceOf(item: CanvasItem): string {
  if (item.kind === "artboard" && typeof item.siteId === "string" && item.siteId.length > 0) {
    return `site:${item.siteId}`;
  }
  return `item:${item.id}`;
}

function collectDesignTreeIds(node: DesignNode, out: Set<string>): void {
  out.add(node.id);
  if (node.children) {
    for (const child of node.children) collectDesignTreeIds(child, out);
  }
}

export function collectCanvasItemIds(
  item: CanvasItem,
  cache?: WeakMap<CanvasItem, Set<string>>,
): Set<string> {
  const cached = cache?.get(item);
  if (cached) return cached;
  const ids = new Set<string>([item.id]);
  const tree = getNodeTree(item);
  if (tree) collectDesignTreeIds(tree, ids);
  cache?.set(item, ids);
  return ids;
}

function allocateFreshId(originalId: string, usedIds: Set<string>): string {
  let n = 1;
  let candidate = `${originalId}__local_${n}`;
  while (usedIds.has(candidate)) {
    n += 1;
    candidate = `${originalId}__local_${n}`;
  }
  usedIds.add(candidate);
  return candidate;
}

function remapDesignNodeTree(node: DesignNode, idMap: Map<string, string>): DesignNode {
  const mappedId = idMap.get(node.id) ?? node.id;
  if (!node.children) {
    return mappedId === node.id ? node : { ...node, id: mappedId };
  }
  let childrenChanged = false;
  const nextChildren = node.children.map((child) => {
    const nextChild = remapDesignNodeTree(child, idMap);
    if (nextChild !== child) childrenChanged = true;
    return nextChild;
  });
  if (mappedId === node.id && !childrenChanged) return node;
  return { ...node, id: mappedId, children: nextChildren };
}

/**
 * Ensure no item/node ID appears in more than one distinct namespace after a merge.
 *
 * Artboards sharing a non-empty `siteId` form ONE namespace (they intentionally mirror each
 * other's node IDs, and receive the same remap map together so structural sync stays intact).
 * Every other item is its own namespace.
 *
 * When a collision occurs (e.g., dragging an item between canvas and artboard while an agent
 * edits it in its original location), the namespace that contained the ID in `remote` keeps
 * the original ID, and the locally-added/moved copy gets deterministic fresh IDs plus a
 * `both-edited` conflict record.
 */
export function deduplicateCrossItemIds(args: {
  items: CanvasItem[];
  remoteItems: CanvasItem[];
  localById: Map<string, CanvasItem>;
  conflicts?: CanvasMergeConflict[];
  itemIdsCache?: WeakMap<CanvasItem, Set<string>>;
}): CanvasItem[] {
  const { items, remoteItems, localById, conflicts, itemIdsCache } = args;
  if (items.length < 2) return items;

  const allUsedIds = new Set<string>();
  const idToNamespaces = new Map<string, Set<string>>();

  for (const item of items) {
    const ns = namespaceOf(item);
    const ids = collectCanvasItemIds(item, itemIdsCache);
    for (const id of ids) {
      allUsedIds.add(id);
      let nsSet = idToNamespaces.get(id);
      if (!nsSet) {
        nsSet = new Set<string>();
        idToNamespaces.set(id, nsSet);
      }
      nsSet.add(ns);
    }
  }

  const collidingIds: string[] = [];
  for (const [id, nsSet] of idToNamespaces) {
    if (nsSet.size > 1) collidingIds.push(id);
  }
  if (collidingIds.length === 0) return items;

  const remoteIdsByNamespace = new Map<string, Set<string>>();
  for (const rItem of remoteItems) {
    const ns = namespaceOf(rItem);
    let rSet = remoteIdsByNamespace.get(ns);
    if (!rSet) {
      rSet = new Set<string>();
      remoteIdsByNamespace.set(ns, rSet);
    }
    for (const id of collectCanvasItemIds(rItem, itemIdsCache)) {
      rSet.add(id);
    }
  }

  const namespaceRemaps = new Map<string, Map<string, string>>();
  const getRemap = (ns: string) => {
    let map = namespaceRemaps.get(ns);
    if (!map) {
      map = new Map<string, string>();
      namespaceRemaps.set(ns, map);
    }
    return map;
  };

  for (const id of collidingIds) {
    const namespaces = [...idToNamespaces.get(id)!];
    const remoteNamespaces = namespaces.filter((ns) => remoteIdsByNamespace.get(ns)?.has(id));
    const namespacesToRemap =
      remoteNamespaces.length > 0
        ? namespaces.filter((ns) => !remoteIdsByNamespace.get(ns)?.has(id))
        : namespaces.slice(1);

    for (const ns of namespacesToRemap) {
      getRemap(ns).set(id, allocateFreshId(id, allUsedIds));
    }
  }

  if (namespaceRemaps.size === 0) return items;

  const existingConflictIds = conflicts
    ? new Set(conflicts.filter((c) => c.kind === "both-edited").map((c) => c.itemId))
    : null;

  return items.map((item) => {
    const ns = namespaceOf(item);
    const remap = namespaceRemaps.get(ns);
    if (!remap || remap.size === 0) return item;

    const itemIds = collectCanvasItemIds(item, itemIdsCache);
    let touchesItem = false;
    for (const id of remap.keys()) {
      if (itemIds.has(id)) {
        touchesItem = true;
        break;
      }
    }
    if (!touchesItem) return item;

    let updated: CanvasItem = item;
    const tree = getNodeTree(item);
    if (tree) {
      const remappedTree = remapDesignNodeTree(tree, remap);
      if (remappedTree !== tree) {
        updated = withUpdatedTree(updated, remappedTree);
      }
    }
    const remappedItemId = remap.get(item.id);
    if (remappedItemId && remappedItemId !== updated.id) {
      updated = { ...updated, id: remappedItemId };
    }

    if (conflicts && existingConflictIds && !existingConflictIds.has(item.id)) {
      conflicts.push({
        itemId: item.id,
        kind: "both-edited",
        localItem: localById.get(item.id) ?? item,
      });
      existingConflictIds.add(item.id);
    }

    return updated;
  });
}

export function mergeCanvasItems(args: {
  base: CanvasItem[];
  local: CanvasItem[];
  remote: CanvasItem[];
  /** "drop" is for undo snapshots (plan 022): an item the agent deleted stays deleted. Default "keep-local". */
  whenRemoteDeletedLocalEdited?: "keep-local" | "drop";
  /**
   * When `whenRemoteDeletedLocalEdited` is `"drop"`, item IDs in this set are still kept if
   * locally edited (used so undo snapshots preserve items that survived remote deletion in the live state).
   */
  keepRemoteDeletedIds?: ReadonlySet<string>;
}): { items: CanvasItem[]; conflicts: CanvasMergeConflict[]; localChangesKept: number } {
  const B = new Map(args.base.map((item) => [item.id, item]));
  const L = new Map(args.local.map((item) => [item.id, item]));
  const R = new Map(args.remote.map((item) => [item.id, item]));
  const taken = new Map<string, CanvasItem>();
  const conflicts: CanvasMergeConflict[] = [];
  let localChangesKept = 0;

  for (const id of new Set([...R.keys(), ...L.keys()])) {
    const b = B.get(id);
    const l = L.get(id);
    const r = R.get(id);
    if (!l) {
      if (!r) continue;
      if (!b) taken.set(id, r); // the agent added it
      else if (sameCanvasItem(r, b)) localChangesKept += 1; // the designer deleted it, the agent left it alone
      else taken.set(id, r); // the designer deleted it, the agent changed it
      continue;
    }
    if (b && sameCanvasItem(l, b)) {
      if (r) taken.set(id, r); // only the agent may have changed it, or deleted it
      continue;
    }
    if (!b) {
      if (!r) {
        taken.set(id, l); // the designer added it
        localChangesKept += 1;
      } else {
        taken.set(id, r);
        if (!sameCanvasItem(l, r)) conflicts.push({ itemId: id, kind: "both-edited", localItem: l });
      }
      continue;
    }
    // From here: the item is in base and the designer changed it.
    if (!r) {
      conflicts.push({ itemId: id, kind: "remote-deleted-local-edited", localItem: l });
      const keepDeleted =
        args.whenRemoteDeletedLocalEdited !== "drop" ||
        Boolean(args.keepRemoteDeletedIds?.has(id));
      if (keepDeleted) {
        taken.set(id, l);
        localChangesKept += 1;
      }
      continue;
    }
    if (sameCanvasItem(r, b)) {
      taken.set(id, l);
      localChangesKept += 1;
      continue;
    }
    if (sameCanvasItem(r, l)) {
      taken.set(id, r);
      continue;
    }
    // Both changed it, differently. Merge inside the item.
    const merged = mergeItemContents(b, l, r);
    if (!merged) {
      taken.set(id, r);
      conflicts.push({ itemId: id, kind: "both-edited", localItem: l });
      continue;
    }
    taken.set(id, merged.item);
    if (!sameCanvasItem(merged.item, r)) localChangesKept += 1;
    if (merged.conflicts > 0) {
      conflicts.push({ itemId: id, kind: "both-edited", localItem: l, propertyConflicts: merged.conflicts });
    }
  }

  // Remote's order first, then what only the designer has, in the designer's order.
  const ordered: CanvasItem[] = [];
  for (const item of args.remote) {
    const kept = taken.get(item.id);
    if (kept) ordered.push(kept);
  }
  for (const item of args.local) {
    if (!R.has(item.id) && taken.has(item.id)) ordered.push(taken.get(item.id)!);
  }

  const reconciled = reconcileSiteArtboardStructure({
    items: ordered,
    baseById: B,
    localById: L,
    remoteById: R,
    conflicts,
  });

  const items = deduplicateCrossItemIds({
    items: reconciled,
    remoteItems: args.remote,
    localById: L,
    conflicts,
  });

  return { items, conflicts, localChangesKept };
}

/** The sentence the toast shows after a merge that had conflicts. Empty when there were none. */
export function describeMergeConflicts(conflicts: CanvasMergeConflict[]): string {
  if (conflicts.length === 0) return "";
  const backup = "Your version is backed up in this browser.";
  if (conflicts.every((conflict) => typeof conflict.propertyConflicts === "number")) {
    const total = conflicts.reduce((sum, conflict) => sum + (conflict.propertyConflicts ?? 0), 0);
    return `Agent changes applied. ${total} of your changes ${total === 1 ? "was" : "were"} replaced by the agent's. ${backup}`;
  }
  const count = conflicts.length;
  return `Agent changes applied. ${count} item${count === 1 ? "" : "s"} you were editing ${count === 1 ? "was" : "were"} also changed by the agent. ${backup}`;
}

export function mergeCanvasStates(args: {
  base: UnifiedCanvasState;
  local: UnifiedCanvasState;
  remote: UnifiedCanvasState;
}): CanvasMergeResult {
  const { base, local, remote } = args;
  const { items, conflicts, localChangesKept } = mergeCanvasItems({
    base: base.items,
    local: local.items,
    remote: remote.items,
  });

  const pick = <T>(baseValue: T, localValue: T, remoteValue: T): T =>
    !sameValue(localValue, baseValue) && sameValue(remoteValue, baseValue)
      ? localValue
      : remoteValue;

  const prompt: UnifiedCanvasState["prompt"] = {
    ...remote.prompt,
    value: pick(base.prompt.value, local.prompt.value, remote.prompt.value),
    siteType: pick(base.prompt.siteType, local.prompt.siteType, remote.prompt.siteType),
    history: pick(base.prompt.history, local.prompt.history, remote.prompt.history),
  };

  const selection = sanitizeSelection(local.selection, items);

  const state: UnifiedCanvasState = {
    ...remote,
    items,
    // The components array is compared as a whole: when both sides changed any component
    // master, the agent's whole array is taken and no conflict is reported.
    components: pick(base.components, local.components, remote.components),
    activeBreakpoint: pick(base.activeBreakpoint, local.activeBreakpoint, remote.activeBreakpoint),
    exportArtifact: pick(base.exportArtifact, local.exportArtifact, remote.exportArtifact),
    prompt,
    viewport: local.viewport,
    selection,
  };

  return { state, conflicts, localChangesKept };
}

/** Drop selection that points at items or nodes that no longer exist. */
export function sanitizeSelection(
  selection: UnifiedCanvasState["selection"],
  items: CanvasItem[],
): UnifiedCanvasState["selection"] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const activeItem = selection.activeItemId ? byId.get(selection.activeItemId) : undefined;
  const lostActiveItem = selection.activeItemId !== null && !activeItem;
  const rawSelectedNodeIds = selection.selectedNodeIds ?? [];
  const primary = lostActiveItem ? null : selection.selectedNodeId;
  const needsNodeCheck = !lostActiveItem && (rawSelectedNodeIds.length > 0 || primary !== null);
  const tree = needsNodeCheck && activeItem ? getNodeTree(activeItem) : null;
  // A node inside a component instance has the id "<instance id>::<master node id>".
  // Only the instance is in the stored tree, so look that up. With no tree to check, keep the id.
  const nodeExists = (nodeId: string) =>
    !tree || findDesignNodeById(tree, nodeId.split("::")[0] ?? nodeId) !== null;
  const selectedNodeIds = lostActiveItem
    ? []
    : needsNodeCheck
      ? rawSelectedNodeIds.filter(nodeExists)
      : [];
  return {
    ...selection,
    selectedItemIds: selection.selectedItemIds.filter((id) => byId.has(id)),
    activeItemId: activeItem ? selection.activeItemId : null,
    // When the primary node is gone and others survive, the first survivor becomes the primary,
    // so the primary is always inside the list, as every reducer path keeps it.
    selectedNodeId: primary !== null && !nodeExists(primary) ? (selectedNodeIds[0] ?? null) : primary,
    selectedNodeIds,
  };
}

/** Put the designer's own view (camera, selection, prompt panel) onto a state that came from elsewhere. */
export function keepLocalViewState(next: UnifiedCanvasState, local: UnifiedCanvasState): UnifiedCanvasState {
  return {
    ...next,
    viewport: local.viewport,
    selection: sanitizeSelection(local.selection, next.items),
    prompt: { ...next.prompt, isOpen: local.prompt.isOpen, splitRatio: local.prompt.splitRatio },
  };
}

// ─── Provider decisions (pure, so the proof can test them) ──────────────────

/** The part of a Convex `canvasDocuments` row these decisions read. */
export type RemoteCanvasDocLike = { revision: number; state: unknown };

/**
 * What Convex holds after the initial reconcile: the base for later merges and the hash a
 * save compares against. Always from the remote document, never from the local cache (an
 * unsynced draft in the cache must stay dirty). `null` when Convex has no usable document.
 */
export function syncedBaseFromRemote(remoteDoc: RemoteCanvasDocLike | null | undefined): {
  syncedState: UnifiedCanvasState | null;
  syncedHash: string | null;
} {
  if (!remoteDoc || !isValidRemoteCanvasState(remoteDoc.state)) {
    return { syncedState: null, syncedHash: null };
  }
  const syncedState = normalizeRemoteCanvasState(remoteDoc.state);
  return { syncedState, syncedHash: hashCanvasPersistState(syncedState) };
}

/**
 * Refs and the on-load push after the initial reconcile.
 *
 * - `appliedRevision`: the reconcile's, passed through. When it has none and Convex has no
 *   document, 0: the seed save then sends `expectedRevision: 0`, which the server's insert
 *   ignores, but which conflicts if an agent created the document first (documents start at
 *   revision 1), so the seed never overwrites it. With a document and no revision, null.
 * - `pushOnLoad`: push the local cache on load only for an unsynced draft of a readable
 *   document, or to seed when there is no document at all. A document this client cannot
 *   read (unknown schema, unparsable state) is not overwritten on load.
 */
export function initialSyncDecision(args: {
  remoteDoc: RemoteCanvasDocLike | null;
  reconcile: { appliedRevision: number | null; pushLocalToRemote: boolean };
}): { appliedRevision: number | null; pushOnLoad: boolean } {
  const { remoteDoc, reconcile } = args;
  const appliedRevision = reconcile.appliedRevision ?? (remoteDoc ? null : 0);
  const unreadableDocument = remoteDoc != null && !isValidRemoteCanvasState(remoteDoc.state);
  return { appliedRevision, pushOnLoad: reconcile.pushLocalToRemote && !unreadableDocument };
}

export type RemoteApplyDecision =
  | { apply: false; reason: "no-document" | "not-newer" | "save-in-flight" | "master-edit" }
  | {
      apply: true;
      nextState: UnifiedCanvasState;
      conflicts: CanvasMergeConflict[];
      /** True when `nextState` still holds local changes that must be saved on top of the remote. */
      needsSave: boolean;
      remoteState: UnifiedCanvasState;
      remoteHash: string;
    };

/**
 * Whether to apply a remote revision now, and what to apply.
 *
 * - No state on the document: nothing to apply.
 * - Not newer than the revision already applied: nothing to apply (after a server conflict the
 *   reactive query may not have delivered the newer document yet).
 * - A save is on the wire: its own result path decides.
 * - A master edit is open: the reducer ignores a remote apply then, so wait for it to end.
 * - Otherwise apply. With local changes since `base` (the state in Convex), merge per item.
 *   `base === null` means Convex had no document: every local item counts as the designer's.
 */
export function decideRemoteApply(args: {
  remoteDoc: RemoteCanvasDocLike | null | undefined;
  appliedRevision: number | null;
  saveInFlight: boolean;
  masterEditOpen: boolean;
  localState: UnifiedCanvasState;
  base: UnifiedCanvasState | null;
  lastSavedHash: string | null;
}): RemoteApplyDecision {
  const { remoteDoc, appliedRevision, localState, base, lastSavedHash } = args;
  if (!remoteDoc?.state) return { apply: false, reason: "no-document" };
  if (appliedRevision != null && remoteDoc.revision <= appliedRevision) {
    return { apply: false, reason: "not-newer" };
  }
  if (args.saveInFlight) return { apply: false, reason: "save-in-flight" };
  if (args.masterEditOpen) return { apply: false, reason: "master-edit" };

  const remoteState = normalizeRemoteCanvasState(remoteDoc.state);
  const localDirty =
    lastSavedHash == null || hashCanvasPersistState(localState) !== lastSavedHash;

  let nextState = remoteState;
  let conflicts: CanvasMergeConflict[] = [];
  if (localDirty) {
    const merged = mergeCanvasStates({
      base: base ?? createEmptyCanvas(),
      local: localState,
      remote: remoteState,
    });
    nextState = merged.state;
    conflicts = merged.conflicts;
  }
  const remoteHash = hashCanvasPersistState(remoteState);
  const needsSave = hashCanvasPersistState(nextState) !== remoteHash;
  return { apply: true, nextState, conflicts, needsSave, remoteState, remoteHash };
}

// ─── Conflict backup ─────────────────────────────────────────────────────────

export const CONFLICT_BACKUP_KEEP = 20;

export type ConflictBackupEntry = {
  savedAt: number;
  remoteRevision: number;
  items: CanvasItem[];
};

/** A backup entry for the designer's versions of conflicting items, without `compiledCode`. */
export function conflictBackupEntry(
  remoteRevision: number,
  conflicts: CanvasMergeConflict[],
  savedAt: number,
): ConflictBackupEntry {
  const items = conflicts.map((conflict) => {
    const copy: Record<string, unknown> = { ...conflict.localItem };
    delete copy.compiledCode;
    return copy as CanvasItem;
  });
  return { savedAt, remoteRevision, items };
}

/**
 * The next stored backup value: previous entries plus `entry`, newest `keep` kept.
 * `previous` is the raw stored string. An unreadable value starts a new list; a single
 * entry object (the first format) becomes the first entry.
 */
export function nextConflictBackupValue(
  previous: string | null,
  entry: ConflictBackupEntry,
  keep = CONFLICT_BACKUP_KEEP,
): ConflictBackupEntry[] {
  let entries: ConflictBackupEntry[] = [];
  if (previous) {
    try {
      const parsed: unknown = JSON.parse(previous);
      const isEntry = (value: unknown): value is ConflictBackupEntry =>
        !!value &&
        typeof value === "object" &&
        Array.isArray((value as ConflictBackupEntry).items) &&
        typeof (value as ConflictBackupEntry).savedAt === "number";
      if (Array.isArray(parsed)) entries = parsed.filter(isEntry);
      else if (isEntry(parsed)) entries = [parsed];
    } catch {
      entries = [];
    }
  }
  return [...entries, entry].slice(-Math.max(1, keep));
}
