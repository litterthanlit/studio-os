# Plan 021 (M2A task A.5, part 1): A designer and an agent can edit the same artboard at the same time, and both sets of changes are kept

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plan 003 must have merged. Run
> `grep -c "export function mergeCanvasStates" lib/canvas/canvas-merge.ts`.
> It must print `1`. If the file does not exist, STOP: this plan extends
> code that plan 003 creates.
>
> **Drift check**: `git diff --stat 25127c3..HEAD -- lib/canvas/canvas-item-conversion.ts lib/canvas/design-node.ts lib/canvas/canvas-content-hash.ts lib/agent/canvas-write-rebase.ts lib/agent/canvas-agent-ops.ts`
> These files are read by this plan and should not have changed. If one
> did, compare the "Current state" excerpts against the live code. A
> mismatch is a STOP condition. `lib/canvas/canvas-context.tsx`,
> `docs/VERIFY.md` and `package.json` will have changed, because plans 002
> and 003 edit them. That is expected.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (changes what the editor does when an agent writes during a designer's edit)
- **Depends on**: plans/003-merge-agent-writes-with-unsaved-edits.md (which needs 002). Plan 022 follows this one.
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

The point of milestone M2A is that a designer and an agent work on the same
design at the same moment. After plan 003, that works as long as they touch
different canvas items. When both change the same artboard, even different
parts of it, the agent's whole artboard replaces the designer's, and the
designer's work goes to a backup nobody reads.

An agent and a designer working on one screen is the normal case, not the
edge case. The designer fixes a headline while the agent restyles the
footer. After this plan those two changes are combined. The merge works
node by node and property by property:

- Changes to different nodes are both kept.
- Changes to different properties of one node are both kept.
- When both changed the same property, the agent's value stays, as the
  project's rule 4 requires, and the designer's version of the item is
  backed up as before.
- Adding, deleting, moving and reordering nodes are merged too, with fixed
  rules for every case where the two sides disagree.

The merge code in this plan was prototyped and run before the plan was
written, on the cases listed in Step 5 and on several thousand random
merges. An independent reviewer then ran 20,000 more random merges against
it and found no lost change. Copy it as given. The proof in Step 5 is the
judge.

## Current state

Line numbers are for commit `25127c3`. Plan 003's code does not exist at
that commit, so its part is described by its contract.

- **What plan 003 leaves behind** (`lib/canvas/canvas-merge.ts`):
  - `mergeCanvasStates({ base, local, remote })` returns
    `{ state, conflicts, localChangesKept }`.
  - `CanvasMergeConflict` is
    `{ itemId: string; kind: "both-edited" | "remote-deleted-local-edited"; localItem: CanvasItem }`.
  - For each item id it applies a table of rules. The row this plan
    changes: the item is in base, local differs from base, remote differs
    from base, and local differs from remote. Plan 003 takes remote's item
    and records a `both-edited` conflict.
  - Its maintenance notes say: "`mergeCanvasStates` is the place to extend:
    add a node-level merge for the `both-edited` case on artboards."
  - `lib/canvas/canvas-context.tsx` has a function `applyNewerRemote` that
    calls `mergeCanvasStates`, a state value `mergeConflictCount`, and a
    toast sentence that contains the words `now show the agent's version`.
  - `scripts/canvas-merge-proof.ts` has 14 cases. Case 3 is "Both edit the
    same item differently".
  - `docs/VERIFY.md` rule 4 starts with
    ``4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins``.

- **A design tree** (`lib/canvas/design-node.ts:33-44`):

  ```ts
  export type DesignNode = {
    id: string;
    type: DesignNodeType;
    name: string;
    isGroup?: boolean;
    style: DesignNodeStyle;
    content?: DesignNodeContent;
    children?: DesignNode[];
    responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
    hidden?: Partial<Record<Breakpoint, boolean>>;
    componentRef?: ComponentInstanceRef;  // NEW — Track 3
  };
  ```

  `style` and `content` are flat objects of properties. Some style values
  are themselves objects or arrays (a gradient, a list of effects). This
  plan treats each of those as one value.

- **Reading and writing an item's tree**
  (`lib/canvas/canvas-item-conversion.ts:91-100`, `:107-155`):
  `getNodeTree(item)` returns the tree of an artboard (its `pageTree`, when
  it is in the current format), of a canvas frame or of a canvas text item
  (built from the item's own fields, with the item's id as the root id), and
  `null` for every other kind. `withUpdatedTree(item, tree)` writes a tree
  back. `CLAUDE.md` requires new code to use these two functions and never
  read `.pageTree` directly.

- **Equality.** `lib/canvas/canvas-content-hash.ts:50` exports
  `stableSerialize(value)`, a JSON serialisation with sorted keys. A key
  whose value is `undefined` is left out, so it compares equal to a missing
  key. A key whose value is `null` is kept.

- **The server already applies agent edits as operations.** The header of
  `lib/agent/canvas-write-rebase.ts` (lines 2-6):

  ```ts
  // Agent canvas writes that survive concurrent designer saves: load → apply →
  // save with expectedRevision; on CANVAS_REVISION_CONFLICT reload the newer
  // document, re-apply the same operations, and retry (up to 3 retries). Agent
  // operations (add_artboard, patch_node, add_code_item, …) are applied to the
  // latest state, so the designer's edit and the agent's change both land.
  ```

  So a `patch_node` from an agent is already applied to the newest saved
  canvas. Nothing on the server changes in this plan. What is missing is
  the editor's side: the designer's edits that are not saved yet (the
  editor saves 8 seconds after the last edit).

- **Node ids are stable.** `patch_node`
  (`lib/agent/canvas-agent-ops.ts:377-422`) changes a node's `style`,
  `content` or `name` and keeps its id. A merge by node id is therefore
  possible. `replace_artboard_tree` (lines 285-304) can replace a tree with
  one that has new ids. When the root keeps its id, the merge sees old
  nodes removed and new nodes added, which the rules below handle. When the
  root id changes too, the tree merge gives up and the whole item falls
  back to plan 003's rule: the agent's item is taken and a conflict is
  recorded.

- **`lib/sync/` does not exist yet.** The master plan names
  `lib/sync/node-map.ts` for this work (task A.5, and task 3.1 in Phase 3).

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:node-merge` | exit 0 |
| Plan 003's proof | `npm run proof:canvas-merge` | exit 0 |
| Sync proofs | `npm run proof:convex-canvas-sync`, `npm run proof:canvas-save-throttle`, `npm run proof:agent-presence`, `npm run proof:agent-write-rebase` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `docs/superpowers/specs/2026-11-14-co-editing-one-artboard.md` (create)
- `lib/sync/node-map.ts`, `lib/sync/node-merge.ts` (create)
- `lib/canvas/canvas-merge.ts`
- `lib/canvas/canvas-context.tsx` (the toast sentence only)
- `scripts/node-merge-proof.ts` (create)
- `scripts/canvas-merge-proof.ts` (case 3 only, as Step 4 describes)
- `docs/VERIFY.md` (rule 4 and one live check)
- `package.json` (one script line)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/canvas-reducer.ts`. Undo after an agent write is plan 022.
- `convex/**` and `lib/agent/**`. The server side already works.
- How the canvas is stored. One document per project stays. Master plan
  task 3.2 owns normalised storage.
- Operations with inverses, fractional indices, or an operation log. Those
  are master plan tasks 3.1 and 3.3. This plan compares three trees.
- A "restore my version" button for the backup.
- The 8-second save delay.

## Git workflow

- Branch: `advisor/021-merge-edits-inside-one-artboard`, from `main` after
  plan 003 has merged.
- Commits: `docs(spec): co-editing one artboard`,
  `feat(sync): three-way merge of a design tree by node id`,
  `feat(sync): designer and agent edits to one artboard are merged`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Write the short spec

The master plan requires a short spec before a task starts. Create
`docs/superpowers/specs/2026-11-14-co-editing-one-artboard.md` with the
status line
`Status: Approved as part of M2A (2026-11-14). Built by plans/021 and plans/022.`
and these sections, each a few sentences taken from this plan: what it is;
the three versions being compared (the last saved canvas, the designer's
unsaved canvas, the agent's new canvas); the rules table from Step 3; what
happens on a conflict; what it does not do (operations, storage, several
designers).

**Verify**: the file exists and `npm run proof:session-continuity` exits 0.

### Step 2: Flat node maps

Create `lib/sync/node-map.ts` with exactly this content:

```ts
import type { DesignNode } from "@/lib/canvas/design-node";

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
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: The tree merge

Create `lib/sync/node-merge.ts` with exactly this content. If the compiler
asks for a type cast somewhere, add the cast. Do not change what the code
does.

```ts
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
```

The rules this code implements, for the spec and for reviewers. "The
designer" is the local, unsaved side. "The agent" is the remote side.

| Situation | Result | Counted as a conflict |
|---|---|---|
| Only one side changed a property | That side's value | no |
| Both changed a property to the same value | That value | no |
| Both changed a property to different values | The agent's value | yes |
| One side added a node | The node is kept | no |
| The designer deleted a node the agent did not touch | It stays deleted | no |
| The designer deleted a node, and the agent changed it or something under it | The agent's node stays, with what the agent has under it. Nodes the designer had moved out of it stay where the designer put them | yes |
| The agent deleted a node the designer did not touch | It stays deleted | no |
| The agent deleted a node the designer changed | It stays deleted | yes |
| The designer added a node under a node the agent deleted | The new node goes | yes |
| The designer moved a node under a node the agent deleted | The node goes back to where the agent has it | yes |
| Only one side moved a node to another parent | That side's parent | no |
| Both moved a node to different parents | The agent's parent | yes |
| Only one side changed the order of a parent's children | That side's order | no |
| Both changed the child list of one parent (order, an addition or a removal) | The agent's order; nodes the designer added are placed after their left neighbour | only when the designer had reordered children that were already there and that order was lost |
| The moves would make a node its own ancestor, two nodes share an id, or the root differs | No merge: the function returns `null` | handled by the caller |

"A property" means one key of `style`, one key of `content`, one key of
`hidden`, one key inside one breakpoint of `responsiveOverrides`, or one of
the other fields of a node as a whole (`name`, `type`, `isGroup`,
`componentRef`).

**Verify**: `npm run typecheck` exits 0.

### Step 4: Use it for items

In `lib/canvas/canvas-merge.ts`:

1. Add `propertyConflicts?: number;` to `CanvasMergeConflict`, with the
   comment `/** Set when the item was merged inside and this many of the designer's changes lost to the agent's. */`.
2. Add the code below. It needs `stableSerialize`, `CanvasItem` and
   `CanvasMergeConflict`, which the file already imports or defines. If the
   file already has a helper that compares two items while ignoring
   `compiledCode`, keep one of the two and delete the other. If
   `scripts/canvas-merge-proof.ts` imports plan 003's helper by name, keep
   that name.

```ts
import { getNodeTree, withUpdatedTree } from "./canvas-item-conversion";
import { mergeNodeTrees, mergeValue, type MergeCounters } from "@/lib/sync/node-merge";

/** Item fields that belong to the design tree. They are merged node by node, not as item fields. */
const TREE_OWNED_KEYS: Record<string, string[]> = {
  artboard: ["pageTree", "compiledCode"],
  frame: ["name", "style", "children", "isGroup", "responsiveOverrides", "hidden", "componentRef"],
  text: ["name", "style", "content", "responsiveOverrides", "hidden"],
};

type Fields = Record<string, unknown>;

function withoutCompiledCode(item: CanvasItem): unknown {
  if (item.kind !== "artboard" || !("compiledCode" in item)) return item;
  const { compiledCode: _ignored, ...rest } = item;
  return rest;
}

function sameItem(a: CanvasItem, b: CanvasItem): boolean {
  return a === b || stableSerialize(withoutCompiledCode(a)) === stableSerialize(withoutCompiledCode(b));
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
```

3. Change `mergeCanvasStates` so that it gets `items`, `conflicts` and
   `localChangesKept` from
   `mergeCanvasItems({ base: base.items, local: local.items, remote: remote.items })`
   and delete the item loop it had. Everything else in `mergeCanvasStates`
   stays: the top-level fields, the prompt, the viewport and the selection.
4. Plan 003 said this file imports only types and `stableSerialize`. It now
   also imports `getNodeTree` and `withUpdatedTree`, because `CLAUDE.md`
   requires tree access to go through them. Update the file's header
   comment if it states the old rule.

In `scripts/canvas-merge-proof.ts`, look at case 3 ("Both edit the same item
differently"). With this plan, two edits to different fields of one item
are merged and are no longer a conflict. Make sure case 3 has both sides
change the **same** field of the item to different values (for example
both change `x`). Then it still expects remote's version and one
`both-edited` conflict. Add the assertion that the conflict's
`propertyConflicts` is `1`. Change no other case.

**Verify**: `npm run typecheck` and `npm run proof:canvas-merge` exit 0.

### Step 5: Prove it

Create `scripts/node-merge-proof.ts` and register
`"proof:node-merge": "npx tsx scripts/node-merge-proof.ts",`.

Fixture and helpers:

```ts
const frame = (id: string, children: DesignNode[] = [], style: Record<string, unknown> = {}) =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;
const text = (id: string, value: string, style: Record<string, unknown> = {}) =>
  ({ id, type: "text", name: id, style, content: { text: value } }) as DesignNode;

const base = frame("root", [
  frame("hero", [text("h1", "Hello", { fontSize: 48, color: "#111" }), text("sub", "Sub")], { padding: 24, background: "#fff" }),
  frame("features", [text("f1", "One"), text("f2", "Two"), text("f3", "Three")]),
  frame("footer", [text("legal", "Legal")]),
]);
```

Write three small helpers: `clone` (through `JSON.parse(JSON.stringify(...))`),
`edit(tree, id, fn)` that clones the tree and calls `fn` on the node with
that id, and `find(tree, id)`. Every case builds `local` and `remote` from
`base` with `edit`, calls `mergeNodeTrees({ base, local, remote })`, and
also checks that `base`, `local` and `remote` serialise to the same text
before and after the call.

**Tree cases:**

1. **Different nodes.** Designer sets `h1` text to "Designer". Agent sets
   `f2` `style.color` to "red". Both are in the result. `conflicts` is 0.
   `localKept` is above 0.
2. **Same node, different properties.** Designer sets `h1` `fontSize` to 64.
   Agent sets `h1` `color` to "#00f" and its text to "Agent". Result style
   is `{ fontSize: 64, color: "#00f" }`, text "Agent", 0 conflicts.
3. **Same property.** Designer sets `h1` color "green", agent "blue". Result
   "blue". 1 conflict.
4. **Identical edits.** Both set `h1` color "blue". 0 conflicts, and the
   result serialises the same as `local`.
5. **No local change.** Agent appends `f4` to `features`. The result
   serialises exactly as `remote`. `conflicts` 0, `localKept` 0.
6. **No remote change.** Designer inserts `mine` at index 1 of `features`.
   The result serialises exactly as `local`.
7. **Both add under one parent.** Designer inserts `mine` at index 1 of
   `features`. Agent appends `f4`. Children are
   `["f1", "mine", "f2", "f3", "f4"]`. 0 conflicts.
8. **Designer deletes, agent did not touch.** Designer removes `f2`. Agent
   changes `h1`. `f2` is gone, the agent's change is there, 0 conflicts.
9. **Designer deletes, agent edited.** Designer removes `f2`. Agent sets
   `f2` text. `f2` is present with the agent's text, the children of
   `features` are `["f1", "f2", "f3"]`, 1 conflict.
10. **Agent deletes.** Agent removes `f2`. With a designer change elsewhere:
    `f2` gone, 0 conflicts. With a designer change to `f2`'s text: `f2`
    gone, 1 conflict.
11. **Designer deletes a section, agent edits inside it.** Designer removes
    `hero` from `root`. Agent sets `sub` text. The root's children are
    `["hero", "features", "footer"]`, `hero`'s children are
    `["h1", "sub"]`, `sub` has the agent's text, and `conflicts` is at
    least 1.
12. **Designer adds under a section the agent removed.** Designer appends
    `mine` to `hero`. Agent removes `hero`. Neither `hero` nor `mine` is in
    the result. `conflicts` is at least 1.
13. **Designer moves, agent restyles.** Designer moves `sub` from `hero` to
    the start of `footer`. Agent sets `sub` color "red". `hero` has
    `["h1"]`, `footer` has `["sub", "legal"]`, `sub` is red, 0 conflicts.
14. **Both move one node to different parents.** Designer moves `sub` to the
    end of `footer`, agent to the end of `features`. `features` ends with
    `sub`, `footer` is `["legal"]`, `conflicts` is at least 1, and the
    result has the same number of nodes as `base`.
15. **Designer reorders, agent edits a child.** Designer reverses
    `features`. Agent sets `f1` text. Order is `["f3", "f2", "f1"]`, `f1`
    has the agent's text, 0 conflicts.
16. **Both change one list.** Designer reverses `features`. Agent appends
    `f4`. Order is `["f1", "f2", "f3", "f4"]`. 1 conflict.
16a. **A removal is not a reorder.** Designer removes `features` from
    `root`. Agent reverses `root`'s children. Root's children are
    `["footer", "hero"]`. 0 conflicts.
16b. **An addition is not a reorder.** Designer inserts `mine` at index 1 of
    `features`. Agent reverses `features`. `mine` is among the children,
    the others are in the order `["f3", "f2", "f1"]`, 0 conflicts.
16c. **Both reorder differently.** Designer reverses `features`. Agent
    swaps its first two children. Order is `["f2", "f1", "f3"]`. 1
    conflict.
17. **A cycle.** Designer moves `hero` under `footer`. Agent moves `footer`
    under `hero`. The result is `null`.
18. **Duplicate ids and a different root.** A `local` with a second node
    whose id is `f1` gives `null`. A `remote` whose root id is `other`
    gives `null`.
19. **Nested values.** Use a base with one frame `a` whose style is
    `{ gradient: { type: "linear", stops: [1, 2] }, padding: 8 }`, whose
    `responsiveOverrides` is `{ mobile: { padding: 4 } }` and whose `hidden`
    is `{}`. Designer sets `responsiveOverrides.mobile.fontSize` to 12,
    `hidden.mobile` to true, and the gradient to
    `{ type: "radial", stops: [1, 2] }`. Agent sets
    `responsiveOverrides.mobile.padding` to 2, adds
    `responsiveOverrides.desktop = { gap: 1 }`, and sets the gradient to
    `{ type: "linear", stops: [3] }`. Result: `responsiveOverrides` is
    `{ mobile: { padding: 2, fontSize: 12 }, desktop: { gap: 1 } }`,
    `hidden` is `{ mobile: true }`, the gradient is the agent's, 1 conflict.
20. **Removing a style key.** Designer deletes `h1` `color`. Agent sets `h1`
    `fontSize` to 50. Result style is exactly `{ fontSize: 50 }`. 0
    conflicts.
21. **The shape of `children` survives.** Merging `base` with two clones of
    itself: `h1` has no `children` key. With a base that has a frame whose
    `children` is `[]`, the merged frame's `children` is `[]`.
22. **The agent replaces a section.** Designer sets `h1` text. Agent replaces
    the first child of `root` with a new frame `hero2` holding a text
    `h1b`. Root's children are `["hero2", "features", "footer"]`, `h1` is
    gone, `conflicts` is at least 1.
23. **Random merges.** With a seeded pseudo-random generator (not
    `Math.random`), run 2,000 rounds. Each round makes `local` and `remote`
    from `base` by applying four random changes each, chosen from: set a
    style key, add a text child to a frame, delete a non-root node, reverse
    a frame's children, move a non-root node under another frame that is
    not inside it. Skip a round when a side ends up with duplicate ids. For
    every round where the merge is not `null`, assert:
    - `flattenTree(result.tree)` is not `null` (no duplicate ids);
    - every node in the result exists in `local` or `remote`;
    - every node the agent added (in `remote`, not in `base`) is in the
      result;
    - for every node in both `base` and the result, every style key the
      agent changed has the agent's value;
    - `mergeNodeTrees({ base, local: base, remote })` serialises as
      `remote`, and `mergeNodeTrees({ base, local, remote: base })`
      serialises as `local`;
    - when `conflicts` is 0, every node the designer added is in the
      result.

    Also assert that fewer than 5 percent of the rounds returned `null`.

**Item cases.** Import `mergeCanvasItems`, `mergeItemContents` and
`describeMergeConflicts` from `../lib/canvas/canvas-merge`. Build an
artboard item whose `pageTree` is a small tree, a note item, and a canvas
frame item (`kind: "frame"` with `style`, `children`, `width`, `height`).
Copy an artboard fixture from `scripts/canvas-merge-proof.ts`, or from the
artboard literal in `scripts/canvas-save-throttle-proof.ts` (around line
51), so the types check.

24. **One artboard, everything kept.** Designer changes a text node and the
    artboard's `x`. Agent changes another node's color and the artboard's
    `name`. The merged artboard has all four changes. `conflicts` is empty.
    `localChangesKept` is 1.
25. **Same property inside an artboard.** Designer changes node A's color
    and node B's text. Agent changes node A's color to something else. The
    merged artboard has the agent's color and the designer's text. One
    conflict with `kind: "both-edited"`, `propertyConflicts: 1`, and a
    `localItem` that serialises as the designer's artboard.
26. **A canvas frame.** Designer changes `width` and `style.width` to 300
    and `x` to 50. Agent changes `style.background` and a child's text.
    All of it is in the result. No conflict.
27. **An item without a tree.** Designer changes a note's `x`, agent its
    `text`. Both are in the result. No conflict.
28. **Fallback.** An artboard whose `pageTree` has `type: "page"` (the legacy
    format), changed on both sides: `mergeItemContents` returns `null`,
    `mergeCanvasItems` takes the agent's item, and the conflict has no
    `propertyConflicts`.
29. **`compiledCode`.** When both sides changed an artboard and the agent's
    version has a different `compiledCode`, the result has the agent's
    `compiledCode`.
30. **`"drop"`.** With base `[a, b, c]`, a designer change to `a`, and a
    remote that no longer has `a`: by default `a` is kept and the conflict
    kind is `remote-deleted-local-edited`. With
    `whenRemoteDeletedLocalEdited: "drop"`, `a` is not in the result.
31. **The sentence.** `describeMergeConflicts([])` is `""`. One conflict
    with `propertyConflicts: 1` gives a sentence containing
    `1 of your changes was replaced`. Two conflicts with `propertyConflicts`
    2 and 1 give `3 of your changes were replaced`. One conflict without
    `propertyConflicts` gives `1 item you were editing was also changed by the agent`.

End with `console.log("[proof:node-merge] ok");`.

**Verify**: `npm run proof:node-merge` exits 0.

### Step 6: The toast sentence

In `lib/canvas/canvas-context.tsx`, which is a hotspot file (one change in
flight at a time; check that no other open branch is editing it):

1. Find the sentence plan 003 built that contains
   `now show the agent's version`.
2. Add a state value next to `mergeConflictCount`:
   `const [mergeConflictMessage, setMergeConflictMessage] = useState("");`
3. In `applyNewerRemote`, where `setMergeConflictCount(conflicts.length)` is
   called, also call
   `setMergeConflictMessage(describeMergeConflicts(conflicts));`. Wherever
   `setMergeConflictCount(0)` is called, also call
   `setMergeConflictMessage("")`.
4. Replace the sentence from item 1 with `mergeConflictMessage`.
5. Import `describeMergeConflicts` from `./canvas-merge`.

Change nothing else in this file. The toast keeps the `role="status"` and
`aria-live="polite"` that plan 003 gave it, so a screen reader announces
the new sentence.

**Verify**: `npm run typecheck`, `npm run lint` and `npm run build` exit 0.
`grep -c "now show the agent's version" lib/canvas/canvas-context.tsx`
prints `0`.

### Step 7: Update the written rule

In `docs/VERIFY.md`:

1. Replace the whole of rule 4 (the line that starts with
   ``4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins``) with:

   ```
   4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins over an agent write. The editor merges (`mergeCanvasStates`): first per canvas item, then inside an item per node and per property (`mergeNodeTrees`). What only the designer changed is kept and re-saved. What only the agent changed is taken. When both changed the same property, the agent's value stays and the designer's version of that item is backed up to `studio-os:canvas-conflict-backup:<projectId>` in localStorage.
   ```

2. Next to the `proof:canvas-merge` line that plan 003 added, add
   `npm run proof:node-merge`.
3. Plan 003's live check has an item that says the agent patches artboard
   A while the designer has moved it, and expects "the agent's version of A
   is shown, a toast says one item now shows the agent's version". That is
   no longer what happens. Replace that item's expectation with:
   `Expected: A stays where you moved it and shows the agent's patch. No toast, and no backup is written.`
4. After plan 003's live check, add:

   ```
   Live check for editing one artboard together:

   1. Open a signed-in canvas with one artboard. Change a headline's text. Within 8 seconds, send an agent `patch_node` that changes the colour of a different node in the same artboard.
   2. Expected: both changes show, no toast. After about 8 seconds the Convex `revision` increases once more and holds both.
   3. Repeat, with the agent patching the colour of the same node whose colour you just changed. Expected: the agent's colour shows, a toast says 1 of your changes was replaced, and any other change you made in that artboard is still there.
   4. Reload the page after each case. Expected: nothing changes.
   ```

**Verify**: `npm run proof:session-continuity` exits 0.

### Step 8: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/node-merge-proof.ts`, 34 cases.
- Changed: case 3 of `scripts/canvas-merge-proof.ts`.
- Regression: `proof:canvas-merge`, `proof:convex-canvas-sync`,
  `proof:canvas-save-throttle`, `proof:agent-presence`,
  `proof:agent-write-rebase`.
- The provider cannot run offline. The live check in Step 7 is the
  behavioural test. Give it to the operator with your report and state
  clearly that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:node-merge` and `proof:canvas-merge`
- [ ] `grep -c "mergeCanvasItems" lib/canvas/canvas-merge.ts` prints at least `2`
- [ ] `grep -rn "pageTree" lib/sync lib/canvas/canvas-merge.ts` shows only the `TREE_OWNED_KEYS` line
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the Step 7 live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `lib/canvas/canvas-merge.ts` does not exist, or `mergeCanvasStates` does
  not return `{ state, conflicts, localChangesKept }`.
- An excerpt under "Current state" does not match the file.
- Another open branch is editing `lib/canvas/canvas-context.tsx`.
- A case in Step 5 cannot be made to pass with the code as given. Report
  the case and the values you got. Do not change the merge code or the
  rules table to make it pass.
- A case of `proof:canvas-merge` other than case 3 fails after Step 4.
- You find you need to change the reducer or anything under `convex/`.

## Maintenance notes

- **The merged tree is not re-validated.** Each side's tree was valid on its
  own. A merge can combine them into something the generator's validator
  would not produce, for example a child under a node whose type the agent
  changed. Agents cannot change a node's type through `patch_node`, so this
  needs `replace_artboard_tree`. If it shows up in practice, run
  `validateAndNormalizeDesignTree` on a merged artboard and fall back to the
  agent's version when it fails.
- **Desktop and mobile artboards of one site are merged separately.** Each
  is its own canvas item.
- **Two rules inherited from plan 003 at item level.** When the designer
  deleted a whole item and the agent edited it, the item comes back and no
  conflict is recorded. The same case one level down, for a node, is
  recorded. And a canvas frame keeps its width in two places (the item and
  its `style`), so a resize that conflicts is counted as two changes in the
  toast.
- **`localKept` from `mergeNodeTrees` is a rough count.** Nothing reads it
  except to check it is zero or not. Do not show it to anyone.
- **Property granularity.** A gradient, a transform or a list of effects is
  one value. Two sides editing different stops of one gradient is a
  conflict. Going finer means adding entries to `FIELD_MERGE_DEPTH` or a
  special case in `mergeValue`.
- **Cost.** The merge serialises nodes to compare them. It runs once per
  agent write that lands during unsaved designer edits. Plan 022 also runs
  it over the undo history, where items that did not change are skipped by
  identity.
- **This is not the operation log.** Master plan tasks 3.1 to 3.5 replace
  whole-document saves with operations. This merge compares three snapshots
  and keeps working until then. When operations arrive, `lib/sync/node-map.ts`
  is the shared piece.
- Reviewer: read the rules table against the proof cases, and check that
  the agent's value always wins a true conflict (rule 4 in `docs/VERIFY.md`).
