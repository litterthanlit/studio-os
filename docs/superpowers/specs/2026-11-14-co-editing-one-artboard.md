# Co-editing One Artboard

Status: Approved as part of M2A (2026-11-14). Built by plans/021 and plans/022.

## What it is

A designer and a coding agent routinely work on the same artboard at the same time — for example, the designer adjusts a headline while the agent restyles the footer. Previously, concurrent edits were merged only at the level of whole canvas items, so editing the same artboard caused the agent's entire artboard to replace the designer's unsaved changes.

This feature extends the editor's three-way merge so concurrent edits inside a single item are combined field by field, node by node, and property by property. Changes to different nodes or different properties of the same node are both kept. Adding, deleting, moving, and reordering nodes are merged under deterministic rules. Plan 022 extends the same merge to the designer's undo history so undoing after an agent write reverts only the designer's own edit.

## The three versions being compared

When a newer revision arrives from Convex while the designer has unsaved local edits, the editor compares three snapshots of the canvas:

1. **`base` (the last saved canvas)** — the state last known to be persisted in Convex before the designer's unsaved edits and the agent's write diverged.
2. **`local` (the designer's unsaved canvas)** — the editor's current state, holding changes made since `base` that have not yet been flushed by the 8-second save debounce.
3. **`remote` (the agent's new canvas)** — the newer revision delivered by Convex from an agent write (already rebased on the server against the latest saved document).

Items with a design tree (`artboard`, `frame`, `text`) have their tree accessed through `getNodeTree` and `withUpdatedTree`, flattened into node maps keyed by stable node IDs (`lib/sync/node-map.ts`), and merged by `mergeNodeTrees` (`lib/sync/node-merge.ts`). Non-tree item fields (such as canvas position `x`, `y`, `name`, or a note's `text`) are merged field by field as atomic units.

## Merge rules

"The designer" is the local, unsaved side. "The agent" is the remote side.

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

"A property" means one key of `style`, one key of `content`, one key of `hidden`, one key inside one breakpoint of `responsiveOverrides`, or one of the other fields of a node as a whole (`name`, `type`, `isGroup`, `componentRef`). Compound style values such as a gradient, a transform, or an effects list are treated as one unit.

## What happens on a conflict

In accordance with `docs/VERIFY.md` rule 4, the editor never last-write-wins over an agent write:

- When both sides changed the same property (or hit a structural conflict), the agent's value wins and the conflict is counted (`propertyConflicts`). All other non-conflicting designer edits in the same artboard remain intact and are queued for save on top of the agent's revision.
- When a tree cannot be merged node by node (different root id, duplicate node ids, parent cycle, or legacy `pageTree` format), the merge falls back to the whole-item rule: the agent's item is taken and recorded as a `both-edited` conflict without `propertyConflicts`.
- Whenever any conflict occurs, the designer's pre-merge version of the conflicting item is backed up to `studio-os:canvas-conflict-backup:<projectId>` in localStorage (without `compiledCode`), and the status toast tells the designer how many changes (or items, on fallback) were replaced by the agent's version.

## What it does not do

- **No operation log, inverses, or fractional indices.** This design compares three full snapshots rather than maintaining an op-based CRDT or server operation log (master plan tasks 3.1 and 3.3).
- **No storage or server changes.** Canvas state remains stored as a single `canvasDocuments` row per project, and server-side agent rebasing (`lib/agent/canvas-write-rebase.ts`) is unchanged. Normalised per-node storage belongs to master plan task 3.2.
- **No multi-designer real-time collaboration.** Conflict resolution assumes one designer in the editor and an agent writing to Convex, not simultaneous human-to-human co-editing across multiple browser sessions.
- **No backup-restore UI and no change to the 8-second save debounce.**

## Undo, view and gestures

Undo history survives across agent writes. Rather than throwing away the designer's entire undo stack whenever an agent revision arrives, the editor rebases every snapshot in the stack onto the remote change (`rebaseHistoryStack`). Each Cmd+Z / Cmd+Shift+Z step takes back or reapplies only one of the designer's own edits while leaving everything the agent added or changed in place, and undo never brings back an item the agent deleted. When no saved base is known, undo resets as before.

The designer's local view stays put when an agent write lands. Camera pan and zoom, prompt panel chrome (`isOpen`, `splitRatio`), and selection are preserved on top of the applied state (`keepLocalViewState`), with `sanitizeSelection` dropping only references to items or nodes that no longer exist. An open variant comparison stays open when the agent left that artboard untouched and closes only if the agent changed or removed it.

Remote changes never land in the middle of a pointer gesture. A lightweight gesture hold (`createGestureHold`) tracks active pointer drags, resizes, and marquees and defers incoming remote applies until pointer release (with a quiet timeout and `buttons === 0` fallback for missed releases), then applies and merges the remote change after the gesture finishes.
