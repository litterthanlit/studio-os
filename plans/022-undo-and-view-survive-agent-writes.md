# Plan 022 (M2A task A.5, part 2): An agent write no longer wipes the designer's undo history, selection or camera, and never lands in the middle of a drag

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plans 003 and 021 must have merged. Run
> `grep -c "export function mergeCanvasItems" lib/canvas/canvas-merge.ts`
> and `grep -c "applyNewerRemote" lib/canvas/canvas-context.tsx`. The first
> must print `1` and the second at least `3`. Otherwise STOP.
>
> **Drift check**: `git diff --stat 25127c3..HEAD -- lib/canvas/canvas-reducer.ts lib/canvas/history.ts lib/canvas/canvas-convex-sync.ts scripts/agent-presence-proof.ts`
> If one of these changed, compare the "Current state" excerpts against the
> live code. A mismatch in an excerpt quoted below is a STOP condition.
> `lib/canvas/canvas-context.tsx` and `lib/canvas/canvas-merge.ts` will have
> changed, because plans 003 and 021 edit them. That is expected.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (touches two hotspot files: the reducer and the canvas provider)
- **Depends on**: plans/021-merge-edits-inside-one-artboard.md (which needs 003 and 002)
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Plan 021 makes a designer's and an agent's edits to one artboard combine.
Three things still make working beside an agent feel broken:

1. **Undo is wiped.** Every time an agent write arrives, the editor throws
   away the designer's whole undo history. With an agent writing every few
   seconds, the designer has no undo at all.
2. **The selection and the camera jump.** When the designer has no unsaved
   edits, an agent write replaces the entire canvas state, including which
   node is selected and where the camera is. The designer is looking at one
   thing and is suddenly looking at another. An open variant comparison is
   closed.
3. **A write can land mid-drag.** Nothing stops a remote change from being
   applied while the designer is holding the mouse down on a drag, a resize
   or a marquee.

After this plan:

1. Undo keeps working across agent writes. Each undo step takes back one of
   the designer's own edits and leaves everything the agent did in place.
2. The designer's selection, camera and prompt panel state stay as they
   were when an agent write is applied. An open variant comparison stays
   open unless the agent changed that same artboard.
3. A remote change waits until the pointer is released, then applies.

The undo approach was prototyped against the repository's real
`lib/canvas/history.ts` before this plan was written. Three scenarios
passed: undo and redo step through the designer's edits while the agent's
write survives every step; undoing an edit the agent later overwrote leaves
the agent's value; undo does not bring back an item the agent deleted.

## Current state

Line numbers are for commit `25127c3`. Code from plans 003 and 021 does not
exist at that commit, so it is described by its contract.

- **Undo is a stack of whole-canvas snapshots** (`lib/canvas/history.ts:23-34`):

  ```ts
  export interface HistoryEntry {
    description: string;
    stateBefore: CanvasItem[];
    selectionBefore: UnifiedCanvasState["selection"];
    componentsBefore: ComponentMaster[];  // NEW — Track 3
  }

  export interface HistoryStack {
    entries: HistoryEntry[];
    cursor: number; // Points to the current position (-1 = no history)
    maxEntries: number; // Cap at 50 to avoid memory bloat
  }
  ```

  `undo` restores `entries[cursor].stateBefore` and stores the current items
  in that entry, so `redo` can come back. So entries above the cursor hold
  "after" states, and entries at or below it hold "before" states.

- **A remote apply resets undo, on purpose**
  (`lib/canvas/canvas-reducer.ts:3282-3296`):

  ```ts
  case "APPLY_REMOTE_STATE": {
    // Remote SoT snapshot (agent or other tab). Reset undo so Cmd+Z cannot
    // restore pre-remote items and persist them over the new revision.
    return {
      ...action.state,
      selection: {
        ...action.state.selection,
        selectedNodeIds: action.state.selection.selectedNodeIds ?? [],
      },
      aiPreview: null,
      history: createHistoryStack(50),
      masterEditSession: null,
      variantPreview: null,
    };
  }
  ```

  The reason in the comment is real: a snapshot taken before the agent's
  write does not contain the agent's work, so undoing to it and saving
  would delete that work. This plan keeps that guarantee a different way.
  It applies the agent's change to every snapshot, so no snapshot is
  "pre-remote" any more.

  The action's type is on line 201:
  `| { type: "APPLY_REMOTE_STATE"; state: UnifiedCanvasState }`.

  The same case takes `selection` from the incoming state and sets
  `variantPreview: null`. That is the selection jump and the closed variant
  comparison.

- **Why a variant comparison cannot always stay open.** While a comparison
  is open, the artboard shows the variant's tree, not its own
  (`app/canvas-v1/components/CanvasArtboard.tsx:43-47`), and `PICK_VARIANT`
  replaces the artboard's tree with the chosen variant's
  (`lib/canvas/canvas-reducer.ts`, `case "PICK_VARIANT"`). The variant
  trees were made before the agent's write. If the agent changed that
  artboard, picking a variant would erase the agent's change. So the
  comparison is kept only when the remote change left that artboard alone.

- **The reducer ignores this action during a master-edit session**
  (`lib/canvas/canvas-reducer.ts:759-770`): `APPLY_REMOTE_STATE` is not in
  `ALLOWED_DURING_MASTER_EDIT`, so the reducer returns the state unchanged.
  Plan 003 handles this in the provider: `applyNewerRemote` returns `false`
  while `latestStateRef.current.masterEditSession` is set, and applies what
  was waiting when the session ends. Everything this plan adds goes through
  `applyNewerRemote`, so it is covered. Do not add the action to that list.

- **Ids of nodes inside a component instance.** A node shown inside an
  instance has the id `<instance id>::<master node id>`
  (`lib/canvas/component-resolver.ts:13`, `:90-98`). Only the instance
  itself is in the stored tree. The inspector can select such a node.

- **A proof asserts the reset** (`scripts/agent-presence-proof.ts:141-156`, first part):

  ```ts
  function testRemoteApplyResetsHistory() {
    const initial = createInitialReducerState(createEmptyCanvas());
    const withHistory = canvasReducer(initial, {
      type: "PUSH_HISTORY",
      description: "Human edit",
    });
    assert.equal(canUndoState(withHistory), true);

    const applied = canvasReducer(withHistory, {
      type: "APPLY_REMOTE_STATE",
      state: createEmptyCanvas(),
    });
    assert.equal(canUndoState(applied), false);
  ```

  It dispatches the action without the new optional field this plan adds,
  so it keeps passing. Do not edit it.

- **What a remote state carries**
  (`lib/canvas/canvas-convex-sync.ts:50-84`, `normalizeRemoteCanvasState`):
  the stored `selection` and `viewport` of whoever saved last, and a
  `prompt` whose `isGenerating`, `agentSteps`, `generationResult` and
  `liveSections` are reset.

- **The provider** (`lib/canvas/canvas-context.tsx`):
  - `latestStateRef` holds the current reducer state and is updated in an
    effect after each render (lines 308-311).
  - `dispatchGuarded` (lines 511-525) blocks saving after an undo or redo
    while a newer remote revision has not been applied yet. Leave it.
  - After plan 003 there is one function, `applyNewerRemote`, that applies a
    newer remote revision. Its contract, from plan 003:
    - it reads `const base = lastSyncedStateRef.current;` (the last state
      known to be saved), `remoteState` (the normalised remote document) and
      `localState` (the current local state);
    - when there are unsaved local edits it sets
      `nextState = mergeCanvasStates({ base, local: localState, remote: remoteState }).state`,
      which keeps the local `viewport` and `selection`; otherwise
      `nextState = remoteState`, which does not;
    - it then dispatches `{ type: "APPLY_REMOTE_STATE", state: nextState }`.
      This is the only place that action is dispatched;
    - it returns `true` when it handled the remote revision;
    - a ref `applyNewerRemoteRef` always points at the latest version of it.

- **After plan 021**, `lib/canvas/canvas-merge.ts` exports
  `mergeCanvasItems({ base, local, remote, whenRemoteDeletedLocalEdited })`,
  which returns `{ items, conflicts, localChangesKept }`. With
  `whenRemoteDeletedLocalEdited: "drop"`, an item the agent deleted is not
  kept even if the local side had changed it.

- **Both files this plan edits are hotspots.** The master plan (section 0,
  rule 3) lists `lib/canvas/canvas-context.tsx` and
  `lib/canvas/canvas-reducer.ts`: one change in flight at a time on each.
  Check that no other open branch is editing them before you start.

- **Finding a node** (`lib/canvas/design-node.ts:258`):
  `findDesignNodeById(node, targetId)` returns the node or `null`.
  `getNodeTree(item)` (`lib/canvas/canvas-item-conversion.ts:91`) returns an
  item's tree or `null`.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`. `scripts/agent-presence-proof.ts` shows
  how to drive the reducer in a proof with `createInitialReducerState`,
  `canvasReducer`, `canUndoState` and `createEmptyCanvas`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:undo-own-ops` | exit 0 |
| Merge proofs | `npm run proof:canvas-merge`, `npm run proof:node-merge` | both pass |
| Sync proofs | `npm run proof:convex-canvas-sync`, `npm run proof:canvas-save-throttle`, `npm run proof:agent-presence`, `npm run proof:agent-write-rebase` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `lib/sync/history-rebase.ts`, `lib/sync/gesture-hold.ts` (create)
- `lib/canvas/canvas-merge.ts` (two exported helpers)
- `lib/canvas/canvas-reducer.ts` (the `APPLY_REMOTE_STATE` action and case only)
- `lib/canvas/canvas-context.tsx` (`applyNewerRemote` and one new effect)
- `scripts/undo-own-ops-proof.ts` (create)
- `docs/VERIFY.md` (one live check)
- `docs/superpowers/specs/2026-11-14-co-editing-one-artboard.md` (one section; plan 021 created the file)
- `package.json` (one script line)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/history.ts`. The snapshot engine stays as it is.
- Any other reducer case. In particular `UNDO`, `REDO`, `PUSH_HISTORY` and
  `LOAD_STATE`.
- `scripts/agent-presence-proof.ts`. Its reset test still passes.
- The generation state in `prompt` (`isGenerating`, `agentSteps`,
  `generationResult`, `liveSections`). A remote apply still resets it. See
  Maintenance notes.
- `aiPreview`. A remote apply still clears it, because it holds a snapshot
  from before the agent's write.
- Text editing. A remote apply is not held back while a text node is being
  edited. See Maintenance notes.
- Operations with inverses and an operation log (master plan tasks 3.1 and
  3.3).

## Git workflow

- Branch: `advisor/022-undo-and-view-survive-agent-writes`, from `main`
  after plan 021 has merged.
- Commits: `feat(sync): undo history is carried across an agent write`,
  `fix(canvas): an agent write keeps the designer's selection and camera and waits for the pointer`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Two helpers for view state

In `lib/canvas/canvas-merge.ts`, add and export:

```ts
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

/** Put the designer's own view (camera, selection, prompt panel) onto a state that came from elsewhere. */
export function keepLocalViewState(next: UnifiedCanvasState, local: UnifiedCanvasState): UnifiedCanvasState {
  return {
    ...next,
    viewport: local.viewport,
    selection: sanitizeSelection(local.selection, next.items),
    prompt: { ...next.prompt, isOpen: local.prompt.isOpen, splitRatio: local.prompt.splitRatio },
  };
}
```

Import `findDesignNodeById` from `./design-node`. `getNodeTree` is already
imported after plan 021.

`mergeCanvasStates` (from plan 003) has its own lines that clear a
selection pointing at a removed item. Replace those lines with
`sanitizeSelection(local.selection, <the merged items>)`, so there is one
implementation.

**Verify**: `npm run typecheck` and `npm run proof:canvas-merge` exit 0.

### Step 2: Carry the undo history across a remote change

Create `lib/sync/history-rebase.ts`:

```ts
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
```

The number of entries, their order, `cursor` and `maxEntries` do not change.

**Verify**: `npm run typecheck` exits 0.

### Step 3: The reducer

In `lib/canvas/canvas-reducer.ts`:

1. Change the action type on line 201 to:

   ```ts
   | { type: "APPLY_REMOTE_STATE"; state: UnifiedCanvasState; rebase?: RemoteRebase }
   ```

   and import `rebaseHistoryStack` and the type `RemoteRebase` from
   `@/lib/sync/history-rebase`, and `stableSerialize` from
   `./canvas-content-hash` if the file does not import it yet.

2. Replace the `APPLY_REMOTE_STATE` case with:

   ```ts
   case "APPLY_REMOTE_STATE": {
     // Remote SoT snapshot (agent or other tab).
     // With `rebase`, the remote change is applied to every undo snapshot, so Cmd+Z steps through
     // the designer's own edits and cannot restore pre-remote items over the new revision.
     // Without it there is nothing to rebase against, so undo is reset, as before.
     // An open variant comparison shows trees made before this remote change. Keep it open only
     // when the remote change left that artboard alone. Otherwise picking a variant would erase it.
     const variantItemId = state.variantPreview?.itemId;
     const untouchedByRemote = (itemId: string) => {
       const before = action.rebase?.baseItems.find((item) => item.id === itemId);
       const after = action.rebase?.remoteItems.find((item) => item.id === itemId);
       return !!before && !!after && stableSerialize(before) === stableSerialize(after);
     };
     const keepVariantPreview =
       variantItemId != null &&
       untouchedByRemote(variantItemId) &&
       action.state.items.some((item) => item.id === variantItemId);
     return {
       ...action.state,
       selection: {
         ...action.state.selection,
         selectedNodeIds: action.state.selection.selectedNodeIds ?? [],
       },
       aiPreview: null,
       history: action.rebase ? rebaseHistoryStack(state.history, action.rebase) : createHistoryStack(50),
       masterEditSession: null,
       variantPreview: keepVariantPreview ? state.variantPreview : null,
     };
   }
   ```

Change no other case.

**Verify**: `npm run typecheck` and `npm run proof:agent-presence` exit 0.

### Step 4: Hold a remote change while the pointer is down

Create `lib/sync/gesture-hold.ts`:

```ts
/**
 * Tracks whether the designer is in the middle of a pointer gesture (a drag, a resize, a marquee),
 * so a remote change can wait until it ends. No DOM here: the provider feeds it window events.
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
    /** Remember that a remote change is waiting for the gesture to end. */
    hold() {
      waiting = true;
    },
    /** The gesture ended. Returns true when a remote change was waiting. */
    release() {
      downAt = null;
      const wasWaiting = waiting;
      waiting = false;
      return wasWaiting;
    },
  };
}

export type GestureHold = ReturnType<typeof createGestureHold>;
```

**Verify**: `npm run typecheck` exits 0.

### Step 5: The provider

In `lib/canvas/canvas-context.tsx`:

1. Next to the other refs, add:

   ```ts
   const gestureHoldRef = useRef<GestureHold>(createGestureHold({ now: () => Date.now() }));
   const heldApplyTimerRef = useRef<number | null>(null);
   ```

   and import `createGestureHold` and the type `GestureHold` from
   `@/lib/sync/gesture-hold`, and `keepLocalViewState` from `./canvas-merge`.

2. Above `applyNewerRemote`, add one callback. It uses only refs, so its
   dependency list is empty:

   ```ts
   // A gesture ended, or its release was missed. Apply a remote change that was waiting for it.
   const applyHeldRemote = useCallback(() => {
     if (!gestureHoldRef.current.release()) return;
     if (heldApplyTimerRef.current != null) window.clearTimeout(heldApplyTimerRef.current);
     // Let the gesture's own pointer-up handler, and the render it causes, finish first.
     heldApplyTimerRef.current = window.setTimeout(() => {
       heldApplyTimerRef.current = null;
       // Another path may have applied it meanwhile. Applying twice would hide a conflict toast.
       if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
         applyNewerRemoteRef.current();
       }
     }, 50);
   }, []);
   ```

3. In `applyNewerRemote`:
   - After the two early `return false` lines at its top (no remote state;
     a master-edit session is open), add:

     ```ts
     // Never apply in the middle of a drag, resize or marquee. applyHeldRemote applies it afterwards.
     if (gestureHoldRef.current.active()) {
       gestureHoldRef.current.hold();
       return true;
     }
     ```

     Returning `true` here means "handled": every caller then leaves the
     tab as it is, and the change is applied when the gesture ends.
   - After `nextState` has its final value (merged, or the remote state),
     and before it is hashed or dispatched, add:

     ```ts
     nextState = keepLocalViewState(nextState, localState);
     ```

     The view fields are not part of the saved-canvas hash, so this does
     not change whether a save is needed.
   - Change the dispatch to pass the rebase information. `base` is the
     value read from `lastSyncedStateRef.current` at the top of the
     function, before that ref is reassigned:

     ```ts
     dispatch({
       type: "APPLY_REMOTE_STATE",
       state: nextState,
       rebase: base
         ? {
             baseItems: base.items,
             remoteItems: remoteState.items,
             baseComponents: base.components,
             remoteComponents: remoteState.components,
           }
         : undefined,
     });
     ```

4. Add one effect, after `applyNewerRemoteRef` is defined:

   ```ts
   // Feed pointer events to the gesture hold, and apply a waiting remote change when the gesture ends.
   useEffect(() => {
     const hold = gestureHoldRef.current;
     const press = () => hold.press();
     const move = (event: PointerEvent) => {
       if (!hold.isDown()) return;
       // Moving with no button held means the release happened where this window could not see it.
       if (event.buttons === 0) applyHeldRemote();
       else hold.touch();
     };
     const release = () => applyHeldRemote();
     window.addEventListener("pointerdown", press, true);
     window.addEventListener("pointermove", move, true);
     window.addEventListener("pointerup", release, true);
     window.addEventListener("pointercancel", release, true);
     window.addEventListener("blur", release);
     // A release that was never seen and no pointer movement since: once the hold has gone quiet, apply.
     const quietCheck = window.setInterval(() => {
       if (hold.isDown() && !hold.active()) applyHeldRemote();
     }, 2000);
     return () => {
       window.removeEventListener("pointerdown", press, true);
       window.removeEventListener("pointermove", move, true);
       window.removeEventListener("pointerup", release, true);
       window.removeEventListener("pointercancel", release, true);
       window.removeEventListener("blur", release);
       window.clearInterval(quietCheck);
       if (heldApplyTimerRef.current != null) window.clearTimeout(heldApplyTimerRef.current);
     };
   }, [applyHeldRemote]);
   ```

   The cleanup clears the pending timer, so nothing is applied after the
   provider has unmounted.

Change nothing else in this file. Leave `dispatchGuarded` as it is.

**Verify**: `npm run typecheck`, `npm run lint` and `npm run build` exit 0.
`grep -c "APPLY_REMOTE_STATE" lib/canvas/canvas-context.tsx` prints `1`.

### Step 6: Prove it

Create `scripts/undo-own-ops-proof.ts` and register
`"proof:undo-own-ops": "npx tsx scripts/undo-own-ops-proof.ts",`.

Fixtures: an artboard item whose `pageTree` is

```
root (frame)
├─ hero (frame): h1 (text "Hello", style.color "red"), sub (text "Sub")
└─ list (frame): a (text "A"), b (text "B")
```

and a note item. Copy an artboard fixture from
`scripts/node-merge-proof.ts` so the types check. Helpers: `clone`, and
`node(item, id)` that returns the node with that id inside an item's tree.

To drive the reducer, start from
`createInitialReducerState({ ...createEmptyCanvas(), items })`. To record a
designer edit, dispatch `{ type: "PUSH_HISTORY", description }` and then
replace the items directly: `state = { ...state, items: editedItems }`. To
apply a remote change, dispatch `APPLY_REMOTE_STATE` with `state` set to
`mergeCanvasStates({ base, local, remote }).state` and `rebase` built from
`base` and `remote`, where `base`, `local` and `remote` are canvases made
with `{ ...createEmptyCanvas(), items }`.

Cases:

1. **Undo and redo step through the designer's edits.** Base items `s0`
   (one artboard). The designer sets `h1` text to "A" (edit A), then `sub`
   text to "B" (edit B), each after a `PUSH_HISTORY`. The agent's canvas is
   `s0` with node `b` `style.color` "blue" and a second artboard added.
   Apply it. Then:
   - `canUndoState` is true.
   - `UNDO`: `sub` text is "Sub", `h1` text is "A", `b` color is "blue",
     and there are two artboards.
   - `UNDO` again: `h1` text is "Hello", `b` color is "blue", two
     artboards. The items serialise the same as the agent's canvas items.
   - `REDO`: `h1` text "A", `b` color "blue".
   - `REDO`: `sub` text "B", two artboards.
2. **An edit the agent later overwrote.** The designer sets `h1` color to
   "green" after a `PUSH_HISTORY`. Treat that as saved: `base` is the canvas
   with green. The agent's canvas sets `h1` color "blue" and `a` text "R".
   Apply with `local` equal to `base`. `UNDO`: `h1` color is "blue" and `a`
   text is "R".
3. **A deleted item does not come back.** Items are the artboard and a
   note. The designer moves the note (`x: 99`) after a `PUSH_HISTORY`, and
   that is saved (`base`). The agent's canvas has no note. Apply. `UNDO`:
   there is one item.
4. **No rebase information, no undo.** `APPLY_REMOTE_STATE` without `rebase`
   after a `PUSH_HISTORY`: `canUndoState` is false.
5. **The redo side is carried too.** The designer makes edit A, then
   dispatches `UNDO`. The agent's canvas changes node `b`. Apply with `base`
   and `local` equal to `s0`. `REDO`: `h1` text is "A" and `b` has the
   agent's color.
6. **Snapshot selection is cleaned.** A history entry whose
   `selectionBefore.activeItemId` is the note's id, and an agent canvas
   without the note: after the apply, that entry's
   `selectionBefore.activeItemId` is `null` and its `selectedItemIds` does
   not contain the note's id. To make such an entry, set
   `state = { ...state, selection: { ...state.selection, activeItemId: noteId, selectedItemIds: [noteId] } }`
   before the `PUSH_HISTORY`. Read the entry from `state.history.entries`.
7. **Components.** Call `rebaseHistoryStack` directly. When
   `remoteComponents` differs from `baseComponents`, every entry's
   `componentsBefore` becomes `remoteComponents`, whatever it held. When
   `remoteComponents` equals `baseComponents`, every entry's
   `componentsBefore` is unchanged.
8. **Shape.** After `rebaseHistoryStack`, the number of entries, `cursor`
   and `maxEntries` equal those of the input, and the input stack was not
   mutated (serialise before and after).
9. **The variant comparison.** Put a reducer state into variant preview
   with `{ type: "SET_VARIANT_PREVIEW", itemId: <artboard id>, variants: [] }`.
   Then, each from that same starting state:
   - a remote change that only adds a note, applied with `rebase`:
     `variantPreview` is not `null`;
   - a remote change that patches a node in that artboard, with `rebase`:
     `variantPreview` is `null`;
   - a remote change that removes the artboard, with `rebase`: `null`;
   - any apply without `rebase`: `null`.
10. **The designer's view is kept.** `keepLocalViewState(next, local)` where
    `local` has a viewport `{ pan: { x: 5, y: 6 }, zoom: 2 }`, the artboard
    active with `selectedNodeId: "h1"`, and `prompt.isOpen` different from
    `next`'s: the result has the local viewport, the local selection, the
    local `prompt.isOpen`, and `next`'s items. When `next` has no artboard:
    `activeItemId` is `null`, `selectedNodeId` is `null`,
    `selectedNodeIds` is `[]`. When `next` has the artboard without the
    node `h1`: `activeItemId` is still the artboard and `selectedNodeId` is
    `null`. Also, calling `sanitizeSelection` directly:
    - `selectedNodeId: "h1"`, `selectedNodeIds: ["h1", "sub"]`, and items
      whose artboard has no `h1`: the result is `selectedNodeId: "sub"`,
      `selectedNodeIds: ["sub"]`;
    - a selected id `"hero::title"` (a node inside a component instance
      whose instance node is `hero`): the selection is unchanged;
    - `selectedNodeId` equal to the tree's root id: unchanged.
11. **The gesture hold.** With a fake clock and `maxHoldMs: 100`: before
    `press`, `active()` and `isDown()` are false. After `press`, both are
    true. `hold()` then `release()` returns true, a second `release()`
    returns false, and `isDown()` is false. After `press` at time 0,
    `touch()` at time 90 and the clock at 150: `active()` is still true. At
    time 300 with no further `touch()`: `active()` is false and `isDown()`
    is true.
12. **Wiring.** Read as text: `lib/canvas/canvas-context.tsx` matches
    `/rebase:/`, `/keepLocalViewState\(/`, `/gestureHoldRef\.current\.active\(\)/`
    and `/window\.clearTimeout\(heldApplyTimerRef\.current\)/`.
    `lib/canvas/canvas-reducer.ts` matches `/rebaseHistoryStack\(state\.history, action\.rebase\)/`.

13. **Master edit.** A reducer state with `masterEditSession` set (build
    one with `{ ...state, masterEditSession: { masterId: "m", snapshotTree: <any node>, historyBoundaryIndex: 0, dirty: false, returnTo: null } }`):
    dispatching `APPLY_REMOTE_STATE` returns the very same state object.
    This records why the provider must not apply during a session. And
    `lib/canvas/canvas-context.tsx`, read as text, matches
    `/masterEditSession\) return false/`.

End with `console.log("[proof:undo-own-ops] ok");`.

**Verify**: `npm run proof:undo-own-ops` exits 0.

### Step 7: Documents

1. In `docs/VERIFY.md`, next to `proof:node-merge`, add
   `npm run proof:undo-own-ops`, and after plan 021's live check add:

   ```
   Live check for undo, selection and gestures beside an agent:

   1. Change a headline's text. Send an agent `patch_node` to another node in the same artboard. Press Cmd+Z. Expected: the headline goes back, the agent's change stays. Press Cmd+Shift+Z. Expected: the headline change returns, the agent's change stays.
   2. Select a node and zoom in on it. Send an agent write that adds an artboard. Expected: the selection and the camera do not move.
   3. Press and hold on an artboard and start dragging it. While holding, send an agent write. Expected: nothing changes while you hold. On release, the artboard is where you dropped it and the agent's change appears.
   4. Open a variant comparison on an artboard. Send an agent write to another artboard. Expected: the comparison stays open.
   ```

2. Also in `docs/VERIFY.md`, find the sentence
   ``History is reset on `APPLY_REMOTE_STATE`.`` (in the agent presence live
   check, item 4, which starts with "Human undo"). Replace that one
   sentence with:
   ``On `APPLY_REMOTE_STATE` the undo history is rebased onto the remote change (`rebaseHistoryStack`), so every undo step still contains the agent's work; it is reset only when no saved base is known.``
   Keep the words "Human undo" at the start of the item. A proof asserts on
   them.
3. In `docs/superpowers/specs/2026-11-14-co-editing-one-artboard.md`, add a
   section "Undo, view and gestures" with three short paragraphs taken from
   "Why this matters" in this plan.

**Verify**: `npm run proof:session-continuity` exits 0.

### Step 8: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/undo-own-ops-proof.ts`, thirteen cases.
- Regression: `proof:agent-presence` (its history-reset test must still
  pass unchanged), `proof:canvas-merge`, `proof:node-merge`,
  `proof:convex-canvas-sync`, `proof:canvas-save-throttle`,
  `proof:agent-write-rebase`.
- The provider and real pointer gestures cannot run offline. The live check
  in Step 7 is the behavioural test. Give it to the operator with your
  report and state clearly that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:undo-own-ops`
- [ ] `git diff --stat main -- scripts/agent-presence-proof.ts lib/canvas/history.ts` prints nothing
- [ ] `grep -c "APPLY_REMOTE_STATE" lib/canvas/canvas-context.tsx` prints `1`
- [ ] `grep -c "createHistoryStack(50)" lib/canvas/canvas-reducer.ts` prints the same number as on `main`
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the Step 7 live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- A precondition command does not print what is expected.
- An excerpt under "Current state" does not match the file.
- Another open branch is editing `lib/canvas/canvas-context.tsx` or
  `lib/canvas/canvas-reducer.ts`.
- `applyNewerRemote` does not have a `base`, a `remoteState`, a `localState`
  and a `nextState` as described under "Current state". Report what it has.
- `applyNewerRemote` does not return `false` while a master-edit session is
  open (`grep -c "masterEditSession) return false" lib/canvas/canvas-context.tsx`
  prints `0`). Plan 003 was amended to add that. Without it, the pointer
  release added here could record a remote revision as applied while the
  reducer ignored it.
- `APPLY_REMOTE_STATE` is dispatched from more than one place.
- `proof:agent-presence` fails.
- A case in Step 6 cannot be made to pass. Report the case and the values.
  Do not change the rebase rule.

## Maintenance notes

- **Why snapshots and not inverse operations.** The master plan's task 3.3
  replaces snapshot undo with the designer's own inverse operations. That
  needs the operation log from tasks 3.1 and 3.2. Rebasing snapshots gives
  the same result for the designer now, with the existing undo engine, and
  is removed when 3.3 lands.
- **Cost.** One remote apply merges up to 50 snapshots. Items that are the
  same object as in the base are skipped without serialising. A canvas with
  many large artboards that the designer has edited many times is the slow
  case. If it shows up as a pause when an agent writes, measure
  `rebaseHistoryStack` first.
- **A long pointer hold.** The 10-second limit starts again each time the
  pointer moves with a button held, so a long drag keeps holding. A pointer
  held perfectly still for 10 seconds no longer holds a remote change back.
  A release the window never saw is noticed at the next pointer movement,
  or within about 2 seconds after the limit. With two touch points, the
  first one lifted ends the hold.
- **Undo entries from before the first load are now kept.** `LOAD_STATE`
  keeps the undo history, and until now the first agent write wiped it.
  After this plan those entries are rebased and stay. That was already the
  behaviour whenever no agent wrote.
- **Not covered: text editing.** A remote change is applied while a text
  node is being edited. Typed text that is not committed yet lives in the
  page, not in the state, and survives as long as the agent did not change
  that same node. If the agent did, the designer's commit then overwrites
  the agent's text for that node.
- **Not covered: generation state.** `normalizeRemoteCanvasState` resets
  `prompt.isGenerating`, `agentSteps`, `generationResult` and
  `liveSections`. If an agent writes while the designer's own generation is
  running, the progress display may reset. Whether the editor depends on
  that reset at the end of a run was not checked, so this plan leaves it.
  It is the next thing to look at for agent fluency.
- **`aiPreview` is still cleared** by a remote apply, because it holds a
  copy of the items from before the agent's write.
- Reviewer: confirm that after an apply with `rebase`, no sequence of undo
  steps can produce a canvas that lacks something the agent added or
  changed, and that the reset path is still taken when `rebase` is absent.
