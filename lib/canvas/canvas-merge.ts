/**
 * Three-way merge of canvas states: per canvas item, and inside each item
 * node by node and property by property (`mergeDesignTrees` / `mergeNodeTrees`).
 *
 * `base` is the state last known to be in Convex, `local` is the editor's
 * state with unsaved edits, `remote` is the newer revision an agent wrote.
 * Changes only the designer made are kept, changes only the agent made are
 * taken, and when both changed the same property differently the agent's value
 * wins and the designer's version of the item is reported as a conflict so it
 * can be backed up.
 *
 * Also holds the provider's remote-apply decisions (`syncedBaseFromRemote`,
 * `decideRemoteApply`), view-state preservation (`sanitizeSelection`,
 * `keepLocalViewState`), pointer/typing gesture hold (`createGestureHold`),
 * and the conflict backup format, so proofs can test them offline.
 *
 * Pure: no React, no DOM. `mergeCanvasStates` and `mergeDesignTrees` do not
 * mutate their inputs.
 */

import {
  trimDirectionMessages,
  MAX_DIRECTION_LINKED_IDS,
  trimAgentDirectionHistory,
} from "./agent-direction";
import { hashCanvasPersistState, stableSerialize } from "./canvas-content-hash";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "./canvas-convex-sync";
import { getNodeTree, withUpdatedTree } from "./canvas-item-conversion";
import { findDesignNodeById, type DesignNode } from "./design-node";
import {
  sanitizeDesignVariableStore,
  type DesignVariable,
  type DesignVariableMode,
  type DesignVariableStore,
} from "./design-variables";
import {
  detachSketchFromTarget,
  enforceCanvasSketchByteBudget,
  fitSketchBoundsToStrokes,
  isValidSketchTarget,
  sanitizeSketchItem,
  shiftSketchStrokePoints,
  type SketchStroke,
} from "./sketch-path";
import {
  createEmptyCanvas,
  type AgentDirection,
  type CanvasItem,
  type DirectionMessage,
  type SketchItem,
  type UnifiedCanvasState,
} from "./unified-canvas-state";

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

// ─── Node map & three-way design tree merge (Plan 021) ───────────────────────

export type FlatNode = {
  id: string;
  parentId: string | null;
  /** The node without `children`. */
  fields: Record<string, unknown>;
  childIds: string[];
  /** Whether the node had a `children` array at all, so `[]` and "no key" both survive a round trip. */
  hasChildrenKey: boolean;
};

export type NodeMap = { rootId: string; nodes: Map<string, FlatNode> };

/** Flatten a tree into a map keyed by node id. Returns null when two nodes share an id. */
export function flattenTree(root: DesignNode): NodeMap | null {
  const nodes = new Map<string, FlatNode>();
  let duplicate = false;
  const visit = (node: DesignNode, parentId: string | null) => {
    if (nodes.has(node.id)) {
      duplicate = true;
      return;
    }
    const { children, ...fields } = node;
    nodes.set(node.id, {
      id: node.id,
      parentId,
      fields: fields as Record<string, unknown>,
      childIds: (children ?? []).map((child) => child.id),
      hasChildrenKey: Array.isArray(children),
    });
    for (const child of children ?? []) visit(child, node.id);
  };
  visit(root, null);
  return duplicate ? null : { rootId: root.id, nodes };
}

export type MergeCounters = { conflicts: number; localKept: number };

const equal = (a: unknown, b: unknown) => a === b || stableSerialize(a) === stableSerialize(b);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Three-way merge of one value. `depth` is how many object levels may be merged key by key
 * before the value is treated as one unit. When both sides changed a unit differently, the
 * remote (agent) value is kept and one conflict is counted.
 */
export function mergeValue(
  base: unknown,
  local: unknown,
  remote: unknown,
  depth: number,
  counters: MergeCounters,
): unknown {
  if (equal(local, base)) return remote;
  if (equal(remote, base)) {
    counters.localKept += 1;
    return local;
  }
  if (equal(local, remote)) return remote;
  if (depth > 0 && isPlainObject(local) && isPlainObject(remote)) {
    const baseObject = isPlainObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const value = mergeValue(baseObject[key], local[key], remote[key], depth - 1, counters);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  counters.conflicts += 1;
  return remote;
}

/** How deep each node field is merged key by key. Fields not listed are one unit. */
const FIELD_MERGE_DEPTH: Record<string, number> = {
  style: 1,
  content: 1,
  hidden: 1,
  responsiveOverrides: 2,
};

function mergeFields(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  counters: MergeCounters,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const value = mergeValue(base[key], local[key], remote[key], FIELD_MERGE_DEPTH[key] ?? 0, counters);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export type NodeTreeMergeResult = { tree: DesignNode; conflicts: number; localKept: number };

/**
 * Three-way merge of one design tree by node id. Returns null when the trees cannot be merged
 * node by node (duplicate ids, a different root, or a parent cycle). The caller then falls back
 * to the whole-item rule.
 */
export function mergeNodeTrees(args: {
  base: DesignNode;
  local: DesignNode;
  remote: DesignNode;
}): NodeTreeMergeResult | null {
  const B = flattenTree(args.base);
  const L = flattenTree(args.local);
  const R = flattenTree(args.remote);
  if (!B || !L || !R) return null;
  if (B.rootId !== L.rootId || L.rootId !== R.rootId) return null;
  const rootId = R.rootId;
  const counters: MergeCounters = { conflicts: 0, localKept: 0 };

  const untouched = (side: NodeMap, id: string) => {
    const node = side.nodes.get(id);
    const base = B.nodes.get(id);
    return (
      !!node &&
      !!base &&
      node.parentId === base.parentId &&
      equal(node.fields, base.fields) &&
      equal(node.childIds, base.childIds)
    );
  };

  // 1. Which nodes exist in the result.
  const members = new Set<string>();
  for (const id of R.nodes.keys()) {
    if (L.nodes.has(id) || !B.nodes.has(id)) {
      members.add(id); // on both sides, or added by the agent
    } else if (untouched(R, id)) {
      counters.localKept += 1; // the designer deleted it and the agent left it alone: it stays deleted
    } else {
      members.add(id); // the designer deleted it, the agent changed it: the agent's node stays
      counters.conflicts += 1;
    }
  }
  for (const id of L.nodes.keys()) {
    if (R.nodes.has(id)) continue;
    if (!B.nodes.has(id)) members.add(id); // added by the designer
    else if (!untouched(L, id)) counters.conflicts += 1; // the agent deleted a node the designer changed
  }

  // 2. Each node's parent.
  const parentOf = new Map<string, string | null>();
  const parentFromLocal = new Set<string>();
  for (const id of members) {
    if (id === rootId) {
      parentOf.set(id, null);
      continue;
    }
    const local = L.nodes.get(id);
    const remote = R.nodes.get(id);
    const base = B.nodes.get(id);
    if (local && remote) {
      if (!base || local.parentId === base.parentId || local.parentId === remote.parentId) {
        parentOf.set(id, remote.parentId);
      } else if (remote.parentId === base.parentId) {
        parentOf.set(id, local.parentId); // only the designer moved it
        parentFromLocal.add(id);
        counters.localKept += 1;
      } else {
        parentOf.set(id, remote.parentId); // both moved it to different places
        counters.conflicts += 1;
      }
    } else if (remote) {
      parentOf.set(id, remote.parentId);
    } else {
      parentOf.set(id, local!.parentId);
      parentFromLocal.add(id);
    }
  }

  // 3. Repair until every node's parent exists in the result.
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...members]) {
      if (id === rootId || !members.has(id)) continue;
      const parentId = parentOf.get(id) as string;
      if (members.has(parentId)) continue;
      const remote = R.nodes.get(id);
      if (remote && parentFromLocal.has(id)) {
        // The designer moved it under a node the agent removed: put it where the agent has it.
        parentOf.set(id, remote.parentId);
        parentFromLocal.delete(id);
      } else if (remote) {
        // The agent's node sits under a node the designer deleted: bring that node back.
        members.add(parentId);
        parentOf.set(parentId, R.nodes.get(parentId)!.parentId);
      } else {
        // The designer added it under a node the agent removed: it goes.
        members.delete(id);
        parentOf.delete(id);
      }
      counters.conflicts += 1;
      changed = true;
    }
  }

  // 4. A node the designer deleted came back because of the agent's work. Bring back the rest of
  //    what the agent has under it too, so a deleted section does not return half empty. Nodes the
  //    designer moved out of it before deleting it stay where the designer put them.
  //    R.nodes is in parent-first order, so one pass is enough.
  for (const [id, remote] of R.nodes) {
    if (members.has(id) || L.nodes.has(id) || !B.nodes.has(id)) continue;
    const parentId = remote.parentId;
    if (parentId !== null && members.has(parentId) && !L.nodes.has(parentId)) {
      members.add(id);
      parentOf.set(id, parentId);
    }
  }

  // 5. Every node must reach the root. A cycle means the two sides moved nodes into each other.
  for (const id of members) {
    let current = id;
    let steps = 0;
    while (current !== rootId) {
      const next = parentOf.get(current);
      if (next == null || ++steps > members.size) return null;
      current = next;
    }
  }

  // 6. Order of children under each parent.
  const candidates = new Map<string, string[]>();
  for (const id of members) {
    const parentId = parentOf.get(id);
    if (parentId == null) continue;
    const list = candidates.get(parentId);
    if (list) list.push(id);
    else candidates.set(parentId, [id]);
  }
  const orderedChildren = new Map<string, string[]>();
  for (const [parentId, list] of candidates) {
    const wanted = new Set(list);
    const baseOrder = B.nodes.get(parentId)?.childIds;
    const localOrder = L.nodes.get(parentId)?.childIds;
    const remoteOrder = R.nodes.get(parentId)?.childIds;
    const remoteChanged = !!remoteOrder && !(baseOrder && equal(remoteOrder, baseOrder));
    const localChanged = !!localOrder && !(baseOrder && equal(localOrder, baseOrder));
    const useLocal = !!localOrder && !remoteChanged;
    const primary = useLocal ? localOrder! : (remoteOrder ?? localOrder ?? []);
    const out = primary.filter((id) => wanted.has(id));
    const placed = new Set(out);
    const insertFrom = (order: string[] | undefined) => {
      if (!order) return;
      order.forEach((id, index) => {
        if (!wanted.has(id) || placed.has(id)) return;
        let at = 0;
        for (let i = index - 1; i >= 0; i--) {
          const position = out.indexOf(order[i]!);
          if (position >= 0) {
            at = position + 1;
            break;
          }
        }
        out.splice(at, 0, id);
        placed.add(id);
      });
    };
    insertFrom(remoteOrder);
    insertFrom(localOrder);
    for (const id of [...list].sort()) {
      if (!placed.has(id)) out.push(id);
    }
    if (useLocal && localChanged) counters.localKept += 1;
    if (localChanged && remoteChanged) {
      // Both sides changed this list. It is a conflict only when the designer had reordered children
      // that were already there and that order was not kept. Adding or removing a child is not a reorder.
      const inBase = new Set(baseOrder ?? []);
      const inLocal = new Set(localOrder);
      const shared = (order: string[]) =>
        order.filter((id) => inBase.has(id) && inLocal.has(id) && placed.has(id) && parentOf.get(id) === parentId);
      const designerReordered = !equal(shared(localOrder!), shared(baseOrder ?? []));
      if (designerReordered && !equal(shared(out), shared(localOrder!))) counters.conflicts += 1;
    }
    orderedChildren.set(parentId, out);
  }

  // 7. Fields, then rebuild the tree.
  const build = (id: string): DesignNode => {
    const local = L.nodes.get(id);
    const remote = R.nodes.get(id);
    const base = B.nodes.get(id);
    let fields: Record<string, unknown>;
    if (local && remote && base) {
      fields = mergeFields(base.fields, local.fields, remote.fields, counters);
    } else if (local && remote) {
      if (!equal(local.fields, remote.fields)) counters.conflicts += 1; // both added the same id
      fields = remote.fields;
    } else {
      fields = (remote ?? local)!.fields;
    }
    const childIds = orderedChildren.get(id) ?? [];
    const hasChildrenKey = childIds.length > 0 || (remote ?? local)!.hasChildrenKey;
    const node = { ...fields, id } as unknown as DesignNode;
    if (hasChildrenKey) node.children = childIds.map(build);
    return node;
  };

  return { tree: build(rootId), conflicts: counters.conflicts, localKept: counters.localKept };
}

/** Alias exported for callers referencing design trees directly. */
export const mergeDesignTrees = mergeNodeTrees;

// ─── Item-level merge (Plan 021) ─────────────────────────────────────────────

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

function sameItem(a: CanvasItem, b: CanvasItem): boolean {
  return a === b || stableSerialize(withoutCompiledCode(a)) === stableSerialize(withoutCompiledCode(b));
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableSerialize(a) === stableSerialize(b);
}

const SKETCH_META_KEYS = [
  "name",
  "label",
  "visible",
  "locked",
  "targetItemId",
  "zIndex",
] as const;

/**
 * True three-way merge for a `SketchItem` modified concurrently by designer and agent.
 *
 * Rebases stroke points into a common `base`-origin quantized space before 3-way diffing
 * by `stroke.id` so untouched strokes shifted by leftward/upward expansion compare equal
 * (never resurrecting local erasures or producing false conflicts). After merging strokes,
 * fits tight enclosing bounds with exact half-pixel origin snapping and rebases all
 * surviving strokes into the merged origin.
 */
export function mergeSketchItems(
  base: SketchItem,
  local: SketchItem,
  remote: SketchItem,
  counters: MergeCounters,
): SketchItem {
  const b = base as unknown as Fields;
  const l = local as unknown as Fields;
  const r = remote as unknown as Fields;

  const mergedMeta: Fields = {
    id: remote.id,
    kind: "sketch",
  };
  for (const key of SKETCH_META_KEYS) {
    const value = mergeValue(b[key], l[key], r[key], 0, counters);
    if (value !== undefined) {
      mergedMeta[key] = value;
    }
  }

  const baseTarget = base.targetItemId ?? null;
  const localTarget = local.targetItemId ?? null;
  const remoteTarget = remote.targetItemId ?? null;
  const sameTargetFrame = baseTarget === localTarget && baseTarget === remoteTarget;
  const winningTarget = (mergedMeta.targetItemId as string | null | undefined) ?? null;

  let localShiftX = 0;
  let localShiftY = 0;
  let remoteShiftX = 0;
  let remoteShiftY = 0;
  let anchorOrigin = { x: base.x, y: base.y };
  let fallbackBounds = {
    x: base.x,
    y: base.y,
    width: Math.max(base.width, local.width, remote.width),
    height: Math.max(base.height, local.height, remote.height),
  };

  if (sameTargetFrame) {
    localShiftX = Math.round((local.x - base.x) * 2);
    localShiftY = Math.round((local.y - base.y) * 2);
    remoteShiftX = Math.round((remote.x - base.x) * 2);
    remoteShiftY = Math.round((remote.y - base.y) * 2);
  } else {
    // Rebase only sides that stayed in base's coordinate frame before 3-way diffing.
    if (localTarget === baseTarget) {
      localShiftX = Math.round((local.x - base.x) * 2);
      localShiftY = Math.round((local.y - base.y) * 2);
    }
    if (remoteTarget === baseTarget) {
      remoteShiftX = Math.round((remote.x - base.x) * 2);
      remoteShiftY = Math.round((remote.y - base.y) * 2);
    }

    let mergedX: number;
    let mergedY: number;
    if (localTarget === winningTarget && remoteTarget !== winningTarget) {
      mergedX = local.x;
      mergedY = local.y;
    } else if (remoteTarget === winningTarget && localTarget !== winningTarget) {
      mergedX = remote.x;
      mergedY = remote.y;
    } else {
      mergedX = mergeValue(base.x, local.x, remote.x, 0, counters) as number;
      mergedY = mergeValue(base.y, local.y, remote.y, 0, counters) as number;
    }
    const mergedWidth = mergeValue(base.width, local.width, remote.width, 0, counters) as number;
    const mergedHeight = mergeValue(base.height, local.height, remote.height, 0, counters) as number;

    anchorOrigin =
      baseTarget === winningTarget ? { x: base.x, y: base.y } : { x: mergedX, y: mergedY };
    fallbackBounds = {
      x: mergedX,
      y: mergedY,
      width: mergedWidth,
      height: mergedHeight,
    };
  }

  const shiftedLocalStrokes =
    localShiftX === 0 && localShiftY === 0
      ? local.strokes
      : local.strokes.map((stroke) => shiftSketchStrokePoints(stroke, localShiftX, localShiftY));
  const shiftedRemoteStrokes =
    remoteShiftX === 0 && remoteShiftY === 0
      ? remote.strokes
      : remote.strokes.map((stroke) => shiftSketchStrokePoints(stroke, remoteShiftX, remoteShiftY));

  const baseById = new Map(base.strokes.map((stroke) => [stroke.id, stroke]));
  const localById = new Map(shiftedLocalStrokes.map((stroke) => [stroke.id, stroke]));
  const remoteById = new Map(shiftedRemoteStrokes.map((stroke) => [stroke.id, stroke]));

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const addId = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  };
  for (const stroke of shiftedRemoteStrokes) addId(stroke.id);
  for (const stroke of shiftedLocalStrokes) addId(stroke.id);

  const mergedStrokesInAnchor: SketchStroke[] = [];
  for (const id of orderedIds) {
    const baseStroke = baseById.get(id);
    const localStroke = localById.get(id);
    const remoteStroke = remoteById.get(id);

    if (localStroke && !remoteStroke && !baseStroke) {
      mergedStrokesInAnchor.push(localStroke);
      counters.localKept += 1;
      continue;
    }
    if (remoteStroke && !localStroke && !baseStroke) {
      mergedStrokesInAnchor.push(remoteStroke);
      continue;
    }
    if (baseStroke && !localStroke && remoteStroke) {
      if (equal(remoteStroke, baseStroke)) {
        // Deleted in local and untouched in remote -> keep deleted.
        counters.localKept += 1;
      } else {
        // Deleted in local but modified in remote -> remote wins.
        mergedStrokesInAnchor.push(remoteStroke);
        counters.conflicts += 1;
      }
      continue;
    }
    if (baseStroke && localStroke && !remoteStroke) {
      if (!equal(localStroke, baseStroke)) {
        // Deleted in remote while modified in local -> remote wins, report conflict.
        counters.conflicts += 1;
      }
      continue;
    }
    if (localStroke && remoteStroke && !baseStroke) {
      if (!equal(localStroke, remoteStroke)) {
        counters.conflicts += 1;
      }
      mergedStrokesInAnchor.push(remoteStroke);
      continue;
    }
    if (!localStroke || !remoteStroke || !baseStroke) continue;

    if (equal(localStroke, baseStroke)) {
      mergedStrokesInAnchor.push(remoteStroke);
    } else if (equal(remoteStroke, baseStroke)) {
      mergedStrokesInAnchor.push(localStroke);
      counters.localKept += 1;
    } else if (equal(localStroke, remoteStroke)) {
      mergedStrokesInAnchor.push(remoteStroke);
    } else {
      mergedStrokesInAnchor.push(remoteStroke);
      counters.conflicts += 1;
    }
  }

  const fitted = fitSketchBoundsToStrokes(
    mergedStrokesInAnchor,
    anchorOrigin,
    fallbackBounds,
  );

  return sanitizeSketchItem({
    ...(mergedMeta as unknown as SketchItem),
    x: fitted.x,
    y: fitted.y,
    width: fitted.width,
    height: fitted.height,
    strokes: fitted.strokes,
  });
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
  if (base.kind === "sketch" && local.kind === "sketch" && remote.kind === "sketch") {
    const counters: MergeCounters = { conflicts: 0, localKept: 0 };
    const merged = mergeSketchItems(base, local, remote, counters);
    return { item: merged, conflicts: counters.conflicts };
  }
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

export function mergeCanvasItems(args: {
  base: CanvasItem[];
  local: CanvasItem[];
  remote: CanvasItem[];
  /** "drop" is for undo snapshots (plan 022): an item the agent deleted stays deleted. Default "keep-local". */
  whenRemoteDeletedLocalEdited?: "keep-local" | "drop";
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
      else if (sameItem(r, b)) localChangesKept += 1; // the designer deleted it, the agent left it alone
      else taken.set(id, r); // the designer deleted it, the agent changed it
      continue;
    }
    if (b && sameItem(l, b)) {
      if (r) taken.set(id, r); // only the agent may have changed it, or deleted it
      continue;
    }
    if (!b) {
      if (!r) {
        taken.set(id, l); // the designer added it
        localChangesKept += 1;
      } else {
        taken.set(id, r);
        if (!sameItem(l, r)) conflicts.push({ itemId: id, kind: "both-edited", localItem: l });
      }
      continue;
    }
    // From here: the item is in base and the designer changed it.
    if (!r) {
      conflicts.push({ itemId: id, kind: "remote-deleted-local-edited", localItem: l });
      if (args.whenRemoteDeletedLocalEdited !== "drop") {
        taken.set(id, l);
        localChangesKept += 1;
      }
      continue;
    }
    if (sameItem(r, b)) {
      taken.set(id, l);
      localChangesKept += 1;
      continue;
    }
    if (sameItem(r, l)) {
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
    if (!sameItem(merged.item, r)) localChangesKept += 1;
    if (merged.conflicts > 0) {
      conflicts.push({ itemId: id, kind: "both-edited", localItem: l, propertyConflicts: merged.conflicts });
    }
  }

  // Remote's order first, then what only the designer has, in the designer's order.
  const items: CanvasItem[] = [];
  for (const item of args.remote) {
    const kept = taken.get(item.id);
    if (kept) items.push(kept);
  }
  for (const item of args.local) {
    if (!R.has(item.id) && taken.has(item.id)) items.push(taken.get(item.id)!);
  }

  // Detach any surviving SketchItem whose targetItemId was deleted in the merged result so it
  // preserves its exact world coordinates instead of jumping to (0, 0).
  const survivingIds = new Set(items.map((item) => item.id));
  const resolvedItems = items.map((item) => {
    if (item.kind !== "sketch" || !item.targetItemId || survivingIds.has(item.targetItemId)) {
      return item;
    }
    const deletedTarget =
      L.get(item.targetItemId) ?? B.get(item.targetItemId) ?? R.get(item.targetItemId);
    if (deletedTarget && isValidSketchTarget(deletedTarget)) {
      return detachSketchFromTarget(item, deletedTarget);
    }
    return { ...item, targetItemId: null };
  });

  return { items: enforceCanvasSketchByteBudget(resolvedItems), conflicts, localChangesKept };
}

/** The sentence the toast shows after a merge that had conflicts. Empty when there were none. */
export function describeMergeConflicts(conflicts: CanvasMergeConflict[], backedUp = true): string {
  if (conflicts.length === 0) return "";
  const backup = backedUp
    ? "Your version is backed up in this browser."
    : "Your version could not be backed up in this browser.";
  if (conflicts.every((conflict) => typeof conflict.propertyConflicts === "number")) {
    const total = conflicts.reduce((sum, conflict) => sum + (conflict.propertyConflicts ?? 0), 0);
    return `Agent changes applied. ${total} of your changes ${total === 1 ? "was" : "were"} replaced by the agent's. ${backup}`;
  }
  const count = conflicts.length;
  return `Agent changes applied. ${count} item${count === 1 ? "" : "s"} you were editing ${count === 1 ? "was" : "were"} also changed by the agent. ${backup}`;
}

// ─── View state & gesture hold (Plan 022) ────────────────────────────────────

/** Drop selection that points at items or nodes that no longer exist. */
export function sanitizeSelection(
  selection: UnifiedCanvasState["selection"],
  items: CanvasItem[],
): UnifiedCanvasState["selection"] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const activeItem = selection.activeItemId ? byId.get(selection.activeItemId) : undefined;
  const lostActiveItem = selection.activeItemId !== null && !activeItem;
  const tree = activeItem ? getNodeTree(activeItem) : null;
  // A node inside a component instance has the id "<instance id>::<master node id>".
  // Only the instance is in the stored tree, so look that up. With no tree to check, keep the id.
  const nodeExists = (nodeId: string) =>
    !tree || findDesignNodeById(tree, nodeId.split("::")[0] ?? nodeId) !== null;
  const selectedNodeIds = lostActiveItem ? [] : (selection.selectedNodeIds ?? []).filter(nodeExists);
  const primary = lostActiveItem ? null : selection.selectedNodeId;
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

/** Put the designer's own view (camera, selection, prompt UI/generation status) onto a state from elsewhere. */
export function keepLocalViewState(next: UnifiedCanvasState, local: UnifiedCanvasState): UnifiedCanvasState {
  return {
    ...next,
    viewport: local.viewport,
    selection: sanitizeSelection(local.selection, next.items),
    prompt: {
      ...next.prompt,
      isOpen: local.prompt.isOpen,
      splitRatio: local.prompt.splitRatio,
      isGenerating: local.prompt.isGenerating,
      agentSteps: local.prompt.agentSteps,
      generationResult: local.prompt.generationResult,
      liveSections: local.prompt.liveSections,
    },
  };
}

/**
 * Tracks whether the designer is in the middle of a pointer gesture (a drag, a resize, a marquee)
 * or inline text edit, so a remote change can wait until it ends. No DOM here: the provider feeds
 * it window events.
 */
export function createGestureHold(options: { now: () => number; maxHoldMs?: number }) {
  const maxHoldMs = options.maxHoldMs ?? 10_000;
  let downAt: number | null = null;
  let waiting = false;
  return {
    /** A pointer went down. */
    press() {
      downAt = options.now();
    },
    /** The pointer moved with a button still held. The gesture is alive, so the limit starts again. */
    touch() {
      if (downAt !== null) downAt = options.now();
    },
    /** True when a press was seen and no release yet. */
    isDown() {
      return downAt !== null;
    },
    /** True while a pointer is down and was pressed or moved within the limit. */
    active() {
      return downAt !== null && options.now() - downAt < maxHoldMs;
    },
    /** Remember that a remote change is waiting for the gesture or text edit to end. */
    hold() {
      waiting = true;
    },
    /** True when a remote change is queued waiting for the interaction to end. */
    isWaiting() {
      return waiting;
    },
    /** The pointer gesture ended. Returns true when a remote change was waiting. */
    release() {
      downAt = null;
      const wasWaiting = waiting;
      waiting = false;
      return wasWaiting;
    },
    /** Consume the waiting flag (e.g. after inline text editing ends). Returns true if waiting. */
    consumeWaiting() {
      const wasWaiting = waiting;
      waiting = false;
      return wasWaiting;
    },
  };
}

export type GestureHold = ReturnType<typeof createGestureHold>;

// ─── Full canvas state merge ─────────────────────────────────────────────────

function parseDirectionTimestamp(iso: string | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseDirectionUpdatedAt(direction: AgentDirection): number {
  return parseDirectionTimestamp(direction.updatedAt);
}

function mergeDirectionMessages(
  baseList: readonly DirectionMessage[] | undefined,
  localList: readonly DirectionMessage[] | undefined,
  remoteList: readonly DirectionMessage[] | undefined,
  preferLocal: boolean,
  pickedOptionMessageId?: string | null,
): DirectionMessage[] | undefined {
  const bArr = baseList ?? [];
  const lArr = localList ?? [];
  const rArr = remoteList ?? [];
  if (lArr.length === 0 && rArr.length === 0) return undefined;

  const baseById = new Map(bArr.map((msg) => [msg.id, msg]));
  const localById = new Map(lArr.map((msg) => [msg.id, msg]));
  const remoteById = new Map(rArr.map((msg) => [msg.id, msg]));

  const orderIndex = new Map<string, number>();
  const registerOrder = (id: string) => {
    if (!orderIndex.has(id)) orderIndex.set(id, orderIndex.size);
  };
  for (const msg of bArr) registerOrder(msg.id);
  for (const msg of rArr) registerOrder(msg.id);
  for (const msg of lArr) registerOrder(msg.id);

  const surviving: DirectionMessage[] = [];
  for (const id of orderIndex.keys()) {
    const b = baseById.get(id);
    const l = localById.get(id);
    const r = remoteById.get(id);

    if (l && !r && !b) {
      surviving.push(l);
      continue;
    }
    if (r && !l && !b) {
      surviving.push(r);
      continue;
    }
    // A concurrent reply may have trimmed the round just picked on the other side.
    if (b && !l && r) {
      if (id === pickedOptionMessageId || !equal(r, b)) surviving.push(r);
      continue;
    }
    if (b && l && !r) {
      if (id === pickedOptionMessageId || !equal(l, b)) surviving.push(l);
      continue;
    }
    if (!l || !r) continue;

    if (b && equal(l, b)) {
      surviving.push(r);
    } else if (b && equal(r, b)) {
      surviving.push(l);
    } else if (equal(l, r)) {
      surviving.push(r);
    } else {
      surviving.push(preferLocal ? l : r);
    }
  }

  if (surviving.length === 0) return undefined;

  surviving.sort((a, b) => {
    const diff = parseDirectionTimestamp(a.createdAt) - parseDirectionTimestamp(b.createdAt);
    if (diff !== 0) return diff;
    return (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
  });

  return trimDirectionMessages(surviving, pickedOptionMessageId);
}

function mergeDirectionIdList(
  baseList: readonly string[] | undefined,
  localList: readonly string[] | undefined,
  remoteList: readonly string[] | undefined,
  maxCount?: number,
): string[] | undefined {
  const bArr = baseList ?? [];
  const lArr = localList ?? [];
  const rArr = remoteList ?? [];
  if (lArr.length === 0 && rArr.length === 0) return undefined;
  if (equal(lArr, bArr)) return rArr.length > 0 ? [...rArr] : undefined;
  if (equal(rArr, bArr)) return lArr.length > 0 ? [...lArr] : undefined;

  const baseSet = new Set(bArr);
  const localSet = new Set(lArr);
  const remoteSet = new Set(rArr);

  const out: string[] = [];
  const seen = new Set<string>();
  const maybeAdd = (id: string) => {
    if (seen.has(id)) return;
    const inBase = baseSet.has(id);
    const inLocal = localSet.has(id);
    const inRemote = remoteSet.has(id);
    if ((inLocal && inRemote) || (inLocal && !inBase) || (inRemote && !inBase)) {
      seen.add(id);
      out.push(id);
    }
  };
  for (const id of rArr) maybeAdd(id);
  for (const id of lArr) maybeAdd(id);

  const capped = maxCount !== undefined && out.length > maxCount ? out.slice(0, maxCount) : out;
  return capped.length > 0 ? capped : undefined;
}

const DIRECTION_SPECIAL_MERGE_KEYS = new Set<keyof AgentDirection>([
  "messages",
  "sketchItemIds",
  "referenceItemIds",
  "commentIds",
  "pickedOptionId",
  "pickedOptionMessageId",
]);

function mergeConcurrentDirectionEdits(
  base: AgentDirection | undefined,
  local: AgentDirection,
  remote: AgentDirection,
): AgentDirection {
  const preferLocal = parseDirectionUpdatedAt(local) > parseDirectionUpdatedAt(remote);
  const preferred = preferLocal ? local : remote;
  const other = preferLocal ? remote : local;
  const merged = { ...preferred };

  const applyField = <Key extends keyof AgentDirection>(key: Key) => {
    if (DIRECTION_SPECIAL_MERGE_KEYS.has(key)) return;
    const before = base?.[key];
    const value = preferred[key];
    if (value !== before && !(Array.isArray(value) && equal(value, before))) return;

    const otherValue = other[key];
    if (otherValue === undefined) delete merged[key];
    else merged[key] = otherValue;
  };
  for (const key of Object.keys({ ...local, ...remote }) as Array<keyof AgentDirection>) {
    applyField(key);
  }

  // 3-way union merge of linked ID arrays.
  const mergedSketchIds = mergeDirectionIdList(
    base?.sketchItemIds,
    local.sketchItemIds,
    remote.sketchItemIds,
    MAX_DIRECTION_LINKED_IDS,
  );
  if (mergedSketchIds && mergedSketchIds.length > 0) merged.sketchItemIds = mergedSketchIds;
  else delete merged.sketchItemIds;

  const mergedRefIds = mergeDirectionIdList(
    base?.referenceItemIds,
    local.referenceItemIds,
    remote.referenceItemIds,
    MAX_DIRECTION_LINKED_IDS,
  );
  if (mergedRefIds && mergedRefIds.length > 0) merged.referenceItemIds = mergedRefIds;
  else delete merged.referenceItemIds;

  const mergedCommentIds = mergeDirectionIdList(
    base?.commentIds,
    local.commentIds,
    remote.commentIds,
  );
  if (mergedCommentIds && mergedCommentIds.length > 0) merged.commentIds = mergedCommentIds;
  else delete merged.commentIds;

  // If remote started a brand-new option round (a new message carrying options),
  // take remote's pick fields and keep options_ready status regardless of clock skew
  // so we never carry a Round 1 pick onto Round 2 or emit { status: "picked", pickedOptionId: null }.
  const baseMsgIds = new Set((base?.messages ?? []).map((m) => m.id));
  const remoteAddedOptionRound = (remote.messages ?? []).some(
    (m) => !baseMsgIds.has(m.id) && Array.isArray(m.options) && m.options.length > 0,
  );
  const pickSignature = (dir?: AgentDirection) =>
    `${dir?.pickedOptionMessageId ?? ""}::${dir?.pickedOptionId ?? ""}`;
  const basePicked = pickSignature(base);
  const localPicked = pickSignature(local);
  const remotePicked = pickSignature(remote);
  const copyPickFields = (source: AgentDirection) => {
    if (source.pickedOptionId === undefined) delete merged.pickedOptionId;
    else merged.pickedOptionId = source.pickedOptionId;
    if (source.pickedOptionMessageId === undefined) delete merged.pickedOptionMessageId;
    else merged.pickedOptionMessageId = source.pickedOptionMessageId;
  };

  if (remoteAddedOptionRound) {
    copyPickFields(remote);
    if (remote.status === "options_ready" && merged.status === "picked") {
      merged.status = remote.status;
    }
  } else if (localPicked !== basePicked && remotePicked === basePicked) {
    copyPickFields(local);
  } else if (remotePicked !== basePicked && localPicked === basePicked) {
    copyPickFields(remote);
  } else {
    copyPickFields(preferred);
  }

  // The agent has not read a request it does not hold yet, so its round cannot close it.
  const heldIds = new Set([...(base?.messages ?? []), ...(remote.messages ?? [])].map((m) => m.id));
  if (local.status === "pending" && local.messages?.some((m) => m.basedOn && !m.options && !heldIds.has(m.id))) {
    merged.status = "pending";
  }

  // Resolve the winning pick before applying the message cap.
  const messages = mergeDirectionMessages(
    base?.messages, local.messages, remote.messages, preferLocal, merged.pickedOptionMessageId,
  );
  if (messages) merged.messages = messages;
  else delete merged.messages;

  return merged;
}

/**
 * Three-way merge of queued `agentDirections` by `id`.
 * Keeps locally queued directions when an agent writes to the canvas remotely,
 * adopts remote agent status/note updates when the designer also made local edits,
 * and respects deletions on either side when untouched on the other.
 */
export function mergeAgentDirections(args: {
  base?: AgentDirection[];
  local?: AgentDirection[];
  remote?: AgentDirection[];
}): { directions: AgentDirection[] | undefined; localKept: number } {
  const baseList = args.base ?? [];
  const localList = args.local ?? [];
  const remoteList = args.remote ?? [];

  const baseById = new Map(baseList.map((entry) => [entry.id, entry]));
  const localById = new Map(localList.map((entry) => [entry.id, entry]));
  const remoteById = new Map(remoteList.map((entry) => [entry.id, entry]));

  // Order: brand-new local additions first, then remote list order, then remaining local-only entries.
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const addOrder = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  };

  for (const entry of localList) {
    if (!baseById.has(entry.id) && !remoteById.has(entry.id)) addOrder(entry.id);
  }
  for (const entry of remoteList) addOrder(entry.id);
  for (const entry of localList) addOrder(entry.id);

  const merged: AgentDirection[] = [];
  let localDeletionsKept = 0;

  for (const id of orderedIds) {
    const b = baseById.get(id);
    const l = localById.get(id);
    const r = remoteById.get(id);

    if (l && !r && !b) {
      merged.push(l);
      continue;
    }
    if (r && !l && !b) {
      merged.push(r);
      continue;
    }
    if (b && !l && r) {
      // Deleted locally: omit if remote didn't change it; keep remote if remote updated it.
      if (equal(b, r)) {
        localDeletionsKept += 1;
        continue;
      }
      merged.push(r);
      continue;
    }
    if (b && l && !r) {
      // Deleted remotely: omit if local didn't change it; keep local if local updated it.
      if (equal(b, l)) continue;
      merged.push(l);
      continue;
    }
    if (!l || !r) continue;

    if (equal(b, r) && !equal(b, l)) {
      merged.push(l);
      continue;
    }
    if (equal(b, l) && !equal(b, r)) {
      merged.push(r);
      continue;
    }
    if (equal(l, r)) {
      merged.push(r);
      continue;
    }

    // Keep independent edits. Fields changed on both sides use the newer update (remote on ties).
    merged.push(mergeConcurrentDirectionEdits(b, l, r));
  }

  const retained = trimAgentDirectionHistory(merged);
  return {
    directions: retained.length > 0 ? retained : undefined,
    localKept: localDeletionsKept + retained.filter(
      (direction) => localById.has(direction.id) && !equal(direction, remoteById.get(direction.id)),
    ).length,
  };
}

/**
 * Three-way merge of project-scoped `DesignVariableStore` (modes, activeModeId, and variables by id).
 * Preserves concurrent user + agent variable additions, per-mode value updates, and clean deletions.
 */
export function mergeDesignVariables(
  base: DesignVariableStore | undefined,
  local: DesignVariableStore | undefined,
  remote: DesignVariableStore | undefined,
): { variables: DesignVariableStore | undefined; localKept: number } {
  if (!local && !remote) return { variables: undefined, localKept: 0 };
  if (equal(local, base)) return { variables: remote, localKept: 0 };
  if (equal(remote, base)) return { variables: local, localKept: 1 };
  if (equal(local, remote)) return { variables: remote, localKept: 0 };

  if (!local && remote) {
    return { variables: remote, localKept: 0 };
  }
  if (local && !remote) {
    return { variables: local, localKept: 1 };
  }

  // Both local and remote exist and differ from base.
  const localStore = local!;
  const remoteStore = remote!;
  let localKept = 0;

  // 1. Merge modes by id
  const baseModes = new Map((base?.modes ?? []).map((m) => [m.id, m]));
  const localModes = new Map(localStore.modes.map((m) => [m.id, m]));
  const remoteModes = new Map(remoteStore.modes.map((m) => [m.id, m]));
  const orderedModeIds: string[] = [];
  const seenModeIds = new Set<string>();
  for (const m of remoteStore.modes) {
    if (!seenModeIds.has(m.id)) {
      seenModeIds.add(m.id);
      orderedModeIds.push(m.id);
    }
  }
  for (const m of localStore.modes) {
    if (!seenModeIds.has(m.id)) {
      seenModeIds.add(m.id);
      orderedModeIds.push(m.id);
    }
  }

  const mergedModes: DesignVariableMode[] = [];
  for (const id of orderedModeIds) {
    const b = baseModes.get(id);
    const l = localModes.get(id);
    const r = remoteModes.get(id);

    if (l && !r && !b) {
      mergedModes.push(l);
      localKept += 1;
    } else if (r && !l && !b) {
      mergedModes.push(r);
    } else if (b && !l && r) {
      if (equal(b, r)) {
        localKept += 1;
      } else {
        mergedModes.push(r);
      }
    } else if (b && l && !r) {
      if (!equal(b, l)) {
        mergedModes.push(l);
        localKept += 1;
      }
    } else if (l && r) {
      if (b && equal(r, b) && !equal(l, b)) {
        mergedModes.push(l);
        localKept += 1;
      } else {
        mergedModes.push(r);
      }
    }
  }

  const finalModes = mergedModes.length > 0 ? mergedModes : remoteStore.modes;
  const finalModeIdSet = new Set(finalModes.map((m) => m.id));

  // 2. Merge activeModeId
  let activeModeId = remoteStore.activeModeId;
  if (
    localStore.activeModeId !== base?.activeModeId &&
    remoteStore.activeModeId === base?.activeModeId &&
    finalModeIdSet.has(localStore.activeModeId)
  ) {
    activeModeId = localStore.activeModeId;
    localKept += 1;
  } else if (!finalModeIdSet.has(activeModeId)) {
    activeModeId = finalModes[0]?.id ?? "light";
  }

  // 3. Merge variables by id
  const baseVars = new Map((base?.variables ?? []).map((v) => [v.id, v]));
  const localVars = new Map(localStore.variables.map((v) => [v.id, v]));
  const remoteVars = new Map(remoteStore.variables.map((v) => [v.id, v]));
  const orderedVarIds: string[] = [];
  const seenVarIds = new Set<string>();
  for (const v of remoteStore.variables) {
    if (!seenVarIds.has(v.id)) {
      seenVarIds.add(v.id);
      orderedVarIds.push(v.id);
    }
  }
  for (const v of localStore.variables) {
    if (!seenVarIds.has(v.id)) {
      seenVarIds.add(v.id);
      orderedVarIds.push(v.id);
    }
  }

  const mergedVariables: DesignVariable[] = [];
  for (const id of orderedVarIds) {
    const b = baseVars.get(id);
    const l = localVars.get(id);
    const r = remoteVars.get(id);

    if (l && !r && !b) {
      mergedVariables.push(l);
      localKept += 1;
      continue;
    }
    if (r && !l && !b) {
      mergedVariables.push(r);
      continue;
    }
    if (b && !l && r) {
      if (equal(b, r)) {
        localKept += 1;
      } else {
        mergedVariables.push(r);
      }
      continue;
    }
    if (b && l && !r) {
      if (!equal(b, l)) {
        mergedVariables.push(l);
        localKept += 1;
      }
      continue;
    }
    if (!l || !r) continue;

    if (b && equal(l, b)) {
      mergedVariables.push(r);
      continue;
    }
    if (b && equal(r, b)) {
      mergedVariables.push(l);
      localKept += 1;
      continue;
    }
    if (equal(l, r)) {
      mergedVariables.push(r);
      continue;
    }

    // Both modified the same variable: merge metadata and per-mode values cleanly
    const counters: MergeCounters = { conflicts: 0, localKept: 0 };
    const name = mergeValue(b?.name, l.name, r.name, 0, counters) as string;
    const cssVar = mergeValue(b?.cssVar, l.cssVar, r.cssVar, 0, counters) as string;
    const type = mergeValue(b?.type, l.type, r.type, 0, counters) as DesignVariable["type"];
    const scope = mergeValue(b?.scope, l.scope, r.scope, 0, counters) as DesignVariable["scope"];
    const values = mergeValue(
      b?.values,
      l.values,
      r.values,
      1,
      counters,
    ) as Record<string, string | number>;
    if (counters.localKept > 0) localKept += 1;
    // The repo baseline (Re-sync's merge base) merges per mode like the values. It is not a
    // designer edit, so it does not count toward the local changes kept.
    const repoValues = mergeValue(b?.repoValues, l.repoValues, r.repoValues, 1, { conflicts: 0, localKept: 0 }) as
      | Record<string, string | number>
      | undefined;
    mergedVariables.push({ id, name, cssVar, type, scope, values, ...(repoValues ? { repoValues } : {}) });
  }

  // The repo's token ids: the side that changed them since the base wins, remote first.
  const repoVariableIds = equal(remoteStore.repoVariableIds, base?.repoVariableIds)
    ? localStore.repoVariableIds
    : remoteStore.repoVariableIds;

  const sanitized = sanitizeDesignVariableStore({
    modes: finalModes,
    activeModeId,
    variables: mergedVariables,
    ...(repoVariableIds ? { repoVariableIds } : {}),
  });

  return {
    variables: sanitized ?? remoteStore,
    localKept,
  };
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

  const { directions: mergedDirections, localKept: directionLocalKept } = mergeAgentDirections({
    base: base.agentDirections,
    local: local.agentDirections,
    remote: remote.agentDirections,
  });

  const { variables: mergedVariables, localKept: variablesLocalKept } = mergeDesignVariables(
    base.variables,
    local.variables,
    remote.variables,
  );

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

  if (mergedDirections) {
    state.agentDirections = mergedDirections;
  } else {
    delete state.agentDirections;
  }

  if (mergedVariables) {
    state.variables = mergedVariables;
  } else {
    delete state.variables;
  }

  return {
    state,
    conflicts,
    localChangesKept: localChangesKept + directionLocalKept + variablesLocalKept,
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
 * - If Convex has no document, always seed with `expectedRevision: 0`. A cached
 *   revision may belong to a previous document. Zero permits an insert and
 *   forces a conflict if an agent creates revision 1 before that insert.
 * - `pushOnLoad`: push the local cache on load only for an unsynced draft of a readable
 *   document, or to seed when there is no document at all. A document this client cannot
 *   read (unknown schema, unparsable state) is not overwritten on load.
 */
export function initialSyncDecision(args: {
  remoteDoc: RemoteCanvasDocLike | null;
  reconcile: { appliedRevision: number | null; pushLocalToRemote: boolean };
}): { appliedRevision: number | null; pushOnLoad: boolean } {
  const { remoteDoc, reconcile } = args;
  const appliedRevision = remoteDoc ? reconcile.appliedRevision : 0;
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
