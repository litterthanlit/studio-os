import { stableSerialize } from "@/lib/canvas/canvas-content-hash";
import type { DesignNode } from "@/lib/canvas/design-node";
import { flattenTree, type NodeMap } from "./node-map";

export type MergeCounters = { conflicts: number; localKept: number };

const equal = (a: unknown, b: unknown) => a === b || stableSerialize(a) === stableSerialize(b);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Three-way merge of one value. `depth` is how many object levels may be merged key by key
 * before the value is treated as one unit. When both sides changed a unit differently, the
 * remote (agent) value is kept and one conflict is counted.
 */
export function mergeValue(base: unknown, local: unknown, remote: unknown, depth: number, counters: MergeCounters): unknown {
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
export function mergeNodeTrees(args: { base: DesignNode; local: DesignNode; remote: DesignNode }): NodeTreeMergeResult | null {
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
    return !!node && !!base && node.parentId === base.parentId && equal(node.fields, base.fields) && equal(node.childIds, base.childIds);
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
