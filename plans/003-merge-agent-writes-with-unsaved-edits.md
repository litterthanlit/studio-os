# Plan 003: An agent write never discards a designer's unsaved edits to other items

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/canvas/canvas-context.tsx lib/canvas/canvas-convex-sync.ts lib/canvas/agent-presence.ts app/canvas-v1/components/ExternalCanvasUpdateToast.tsx docs/VERIFY.md package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (this is the core save path of the editor)
- **Depends on**: plans/002-canvas-hash-decodes-stored-state.md
- **Category**: bug
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

The editor saves to Convex 8 seconds after the last edit. If an agent writes
to the same canvas during those 8 seconds, the editor refuses to save, because
the server now holds a newer revision. The designer's edits then exist only in
the browser tab. Three things destroy them: clicking Reload on the toast,
reloading the page, or a second agent write, which is applied silently over
them with no toast at all. Dismissing the toast leaves the tab unable to save
anything, with no visible sign.

The most common agent write is adding a new artboard (a generated screen). In
that case the designer's edits and the agent's write touch different canvas
items and can simply be combined. After this plan the editor merges at the
level of canvas items: every item only the designer changed is kept, every
item only the agent changed is taken, and the merged result is saved. When
both changed the same item, the agent's version is kept, the designer's
version of that item is written to a local backup, and the toast says so.

This plan does not merge two edits inside the same artboard. That needs
node-level operations, which the master plan schedules as tasks 3.1 and 3.3
(`docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`).

## Current state

All line numbers are for commit `3ccda8b`.

- `lib/canvas/canvas-context.tsx` is the React provider that loads and saves
  the canvas. The repository's master plan lists it as a hotspot file: only
  one change at a time may be in flight on it. Check that no other open branch
  is editing it before you start.

  It tracks sync state in refs:

  ```ts
  // lib/canvas/canvas-context.tsx:99-113
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convexSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convexSaveInFlightRef = useRef(false);
  const convexRetryPendingRef = useRef(false);
  const convexWriteBlockedRef = useRef(false);
  const skipConvexSaveRef = useRef(false);

  const loadedItemCountRef = useRef(-1);
  const loadedForProjectRef = useRef<string | null>(null);
  const hasInitialReconciledRef = useRef(false);
  const appliedRemoteRevisionRef = useRef<number | null>(null);
  const convexRevisionRef = useRef<number | null>(null);
  const pendingConvexStateRef = useRef<UnifiedCanvasState | null>(null);
  const lastSavedHashRef = useRef<string | null>(null);
  const remoteRevisionRef = useRef<number | null>(null);
  ```

  `lastSavedHashRef` is the hash of the state last known to be in Convex.
  There is no ref holding that state itself. This plan adds one.

- **Loss path 1: the save is blocked.** When the save timer fires and the
  server already has a newer revision, the save is abandoned:

  ```ts
  // lib/canvas/canvas-context.tsx:183-192  (inside flushConvexSave)
  if (
    shouldBlockLocalPersistForNewerRemote({
      localAppliedRevision: convexRevisionRef.current,
      remoteRevision: remoteRevisionRef.current,
    })
  ) {
    convexWriteBlockedRef.current = true;
    setExternalUpdateVisible(true);
    return;
  }
  ```

  Every later call returns early at line 172:
  `if (convexWriteBlockedRef.current) return;`

- **Loss path 2: a server conflict.** If the save is sent and the server
  rejects it:

  ```ts
  // lib/canvas/canvas-context.tsx:216-224
  if (message.includes("CANVAS_REVISION_CONFLICT")) {
    // Signed-in SoT: do not overwrite a newer remote revision from an
    // agent write. Local remains cache/draft until the user reloads.
    console.warn(
      "[canvas] Convex revision conflict — remote is source of truth; not overwriting",
      { projectId }
    );
    convexWriteBlockedRef.current = true;
    setExternalUpdateVisible(true);
  ```

- **Loss path 3: silent overwrite.** The effect that reacts to a newer remote
  revision shows a toast only while a save is pending. Once the timer has
  fired and been blocked, nothing is "pending", so the next remote revision is
  applied over the unsaved edits:

  ```ts
  // lib/canvas/canvas-context.tsx:424-465
  useEffect(() => {
    if (!convexSyncEnabled || !remoteDoc || !hasInitialReconciledRef.current) return;
    if (!shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteDoc.revision)) {
      return;
    }

    const hasPendingLocalSave =
      convexSaveInFlightRef.current ||
      convexRetryPendingRef.current ||
      convexSaveTimerRef.current != null;

    if (hasPendingLocalSave || latestStateRef.current.masterEditSession) {
      setExternalUpdateVisible(true);
      return;
    }

    if (!remoteDoc.state) {
      setExternalUpdateVisible(true);
      return;
    }

    skipConvexSaveRef.current = true;
    convexWriteBlockedRef.current = false;
    const nextState = normalizeRemoteCanvasState(remoteDoc.state);
    lastSavedHashRef.current = hashCanvasPersistState(nextState);
    pendingConvexStateRef.current = null;
    if (convexSaveTimerRef.current) {
      clearTimeout(convexSaveTimerRef.current);
      convexSaveTimerRef.current = null;
    }
    loadedItemCountRef.current = nextState.items.length;
    dispatch({ type: "APPLY_REMOTE_STATE", state: nextState });
    saveUnifiedCanvas(projectId, nextState, { touchSyncMeta: false });
    appliedRemoteRevisionRef.current = remoteDoc.revision;
    convexRevisionRef.current = remoteDoc.revision;
    saveCanvasSyncMetadata(projectId, {
      revision: remoteDoc.revision,
      savedAt: remoteDoc.lastSavedAt || remoteDoc.updatedAt,
      source: "remote",
    });
    setExternalUpdateVisible(false);
  }, [convexSyncEnabled, projectId, remoteDoc, remoteDoc?.revision]);
  ```

- **Loss path 4: Reload.** `handleExternalReload`
  (`lib/canvas/canvas-context.tsx:483-509`) repeats the same block and replaces
  local state with the remote state.

- **How saves are scheduled.** The effect at lines 342-387 runs on every
  reducer change. If `skipConvexSaveRef.current` is true it records the hash
  and schedules nothing (this prevents an echo save after a remote apply).
  Otherwise, when the hash differs from `lastSavedHashRef.current`, it stores
  the state in `pendingConvexStateRef` and starts the 8-second timer. The save
  sends `expectedRevision: convexRevisionRef.current`.

- **Where `lastSavedHashRef` is assigned** (each of these is where the new
  base state must be recorded too): line 162 (reset to `null`), line 203
  (`payload.contentHash` after a successful save), line 279 (initial
  reconcile, `result.state`), line 361 (after a remote apply), line 448
  (auto-apply), line 492 (Reload).

- `lib/canvas/canvas-convex-sync.ts:50` exports
  `normalizeRemoteCanvasState(value: unknown): UnifiedCanvasState`.

- `lib/canvas/unified-canvas-state.ts:74-98` defines `UnifiedCanvasState`.
  The persisted, meaningful fields are `items`, `components`,
  `activeBreakpoint`, `exportArtifact` and `prompt.value`, `prompt.siteType`,
  `prompt.history`. `viewport` and `selection` are local view state. Each
  entry of `items` has a unique string `id`.

- `lib/canvas/canvas-content-hash.ts` exports `stableSerialize(value)` (a
  key-sorted JSON serialisation) and `hashCanvasPersistState(state)`.

- The reducer action `APPLY_REMOTE_STATE`
  (`lib/canvas/canvas-reducer.ts:3282-3296`) replaces the state and resets
  undo history. That reset is intentional and stays.

- **The reducer ignores a remote apply during a master-edit session**
  (`lib/canvas/canvas-reducer.ts:759-770`):

  ```ts
  if (state.masterEditSession) {
    const ALLOWED_DURING_MASTER_EDIT = new Set([
      "SET_VIEWPORT", "UNDO", "REDO", "PUSH_HISTORY",
      "SELECT_NODE", "DESELECT_ALL", "ESCAPE",
      "UPDATE_MASTER_NODE", "UPDATE_MASTER_NODE_STYLE",
      "COMMIT_MASTER_EDIT", "CANCEL_MASTER_EDIT",
      "ENTER_MASTER_EDIT",
    ]);
    if (!ALLOWED_DURING_MASTER_EDIT.has(action.type)) {
      return state;
    }
  }
  ```

  `APPLY_REMOTE_STATE` is not in the list. So while a designer is editing a
  component master, dispatching it changes nothing. The provider must not
  record a remote revision as applied in that situation, or the next save
  would overwrite the agent's write with a canvas that never included it.
  The Reload button has this hole today
  (`lib/canvas/canvas-context.tsx:483-509`). Step 4 closes it.

- `app/canvas-v1/components/ExternalCanvasUpdateToast.tsx` takes
  `visible`, `message`, `onReload`, `onDismiss` and renders a fixed "Reload"
  button.

- **Documented rule this plan must keep.** `docs/VERIFY.md` line 14:

  > 4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins over an agent write. Toast + reload.

  This plan keeps the first sentence: when both sides changed the same item,
  the agent's version stays. It replaces "Toast + reload" with a merge.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>`. Model the new proof on
  `scripts/convex-canvas-sync-proof.ts`, which builds states with
  `createEmptyCanvas()` from `lib/canvas/unified-canvas-state.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:canvas-merge` | exit 0 |
| Sync proofs | `npm run proof:convex-canvas-sync`, `npm run proof:canvas-save-throttle`, `npm run proof:agent-presence`, `npm run proof:agent-write-rebase` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `lib/canvas/canvas-merge.ts` (create)
- `scripts/canvas-merge-proof.ts` (create)
- `lib/canvas/canvas-context.tsx`
- `app/canvas-v1/components/ExternalCanvasUpdateToast.tsx`
- `docs/VERIFY.md` (rule 4 and one new live check)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/canvas-reducer.ts`. Do not change `APPLY_REMOTE_STATE`.
- `convex/projects.ts` and anything under `convex/`. The server conflict rule
  stays as it is.
- `lib/agent/**`. The agent's own retry on conflict already works.
- The `isHydrated` checks at `canvas-context.tsx:315-320` and `:343-348`, and
  the unmount guard at `:402`. They have a separate known bug (deleting every
  item never saves). Leave them.
- Merging two edits inside one artboard's node tree. Master plan tasks 3.1 and
  3.3 own that.
- The 8-second debounce constant.

## Git workflow

- Branch: `advisor/003-merge-agent-writes-with-unsaved-edits`, from `main`
  after plan 002 has merged.
- Two commits: `feat(canvas): three-way merge of canvas items` (Steps 1-2) and
  `fix(canvas): merge a newer remote revision with unsaved local edits` (Steps 3-6).
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Write the pure merge function

Create `lib/canvas/canvas-merge.ts`. It must import only types and
`stableSerialize`. No React, no DOM.

```ts
import { stableSerialize } from "./canvas-content-hash";
import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";

export type CanvasMergeConflict = {
  itemId: string;
  kind: "both-edited" | "remote-deleted-local-edited";
  /** The designer's version of the item, kept so it can be backed up. */
  localItem: CanvasItem;
};

export type CanvasMergeResult = {
  state: UnifiedCanvasState;
  conflicts: CanvasMergeConflict[];
  /** Number of items whose local version was kept or added. */
  localChangesKept: number;
};

export function mergeCanvasStates(args: {
  base: UnifiedCanvasState;
  local: UnifiedCanvasState;
  remote: UnifiedCanvasState;
}): CanvasMergeResult
```

Rules. "Equal" means `stableSerialize(a) === stableSerialize(b)` after
removing the `compiledCode` property from artboard items (the persist hash
ignores it too).

For each item id, with `B`, `L`, `R` the item in base, local and remote
(`undefined` when absent):

| B | L | R | Result | Conflict |
|---|---|---|---|---|
| any | equal to B | present | take R | no |
| any | equal to B | absent | drop (agent deleted it) | no |
| present | differs from B | equal to B | take L | no, count in `localChangesKept` |
| present | differs from B | differs from B, equal to L | take R | no |
| present | differs from B | differs from B, differs from L | take R | `both-edited`, `localItem: L` |
| present | differs from B | absent | take L | `remote-deleted-local-edited`, count in `localChangesKept` |
| present | absent | equal to B | drop (designer deleted it) | no, count in `localChangesKept` |
| present | absent | differs from B | take R | no |
| absent | present | absent | take L (designer added it) | no, count in `localChangesKept` |
| absent | absent | present | take R (agent added it) | no |
| absent | present | present | take R | `both-edited` if L differs from R |

Order of `items` in the result: remote's order first, for every item taken
from remote or kept from local that exists in remote. Then every item kept
from local that does not exist in remote, in local's order.

Top-level fields, each compared with `stableSerialize`:
- `components`, `activeBreakpoint`, `exportArtifact`: if local differs from
  base and remote equals base, take local. Otherwise take remote.
- `prompt`: start from remote's `prompt`. For each of `value`, `siteType`,
  `history`: if local differs from base and remote equals base, take local's
  value for that key.
- `viewport` and `selection`: always take local. In `selection`, set
  `activeItemId` to `null` if that id is not in the merged `items`, filter
  `selectedItemIds` to ids that exist in the merged `items`, and if
  `activeItemId` became `null` also set `selectedNodeId: null` and
  `selectedNodeIds: []`.
- Every other field: take remote's.

The function must not mutate its inputs.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Prove the merge

Create `scripts/canvas-merge-proof.ts`. Build states from `createEmptyCanvas()`
and add items by hand. Use minimal items; a note-like object with
`{ id, kind: "note", x, y, ... }` is enough as long as the type checks, and an
artboard fixture can be copied from the artboard literal in
`scripts/canvas-save-throttle-proof.ts` (around line 51).

Assert each of these, one named block per case:

1. **Agent adds an artboard, designer moves a different item.** Result has
   both. `conflicts` is empty. `localChangesKept` is 1.
2. **Designer adds an item, agent edits another.** Result has the added item
   and the agent's edit. No conflicts.
3. **Both edit the same item differently.** Result holds remote's version.
   One `both-edited` conflict whose `localItem` equals local's version.
4. **Both make the identical edit.** No conflict.
5. **Agent deletes an item the designer did not touch.** Item is gone.
6. **Agent deletes an item the designer edited.** Item is kept with local's
   version. One `remote-deleted-local-edited` conflict.
7. **Designer deletes an item the agent did not touch.** Item is gone.
8. **Designer deletes an item the agent edited.** Item is present with
   remote's version.
9. **Nothing changed locally.** `stableSerialize(result.state.items)` equals
   `stableSerialize(remote.items)`, and `localChangesKept` is 0.
10. **Order.** Remote order `[a, b, c]`, local adds `d` after `a`. Result order
    is `[a, b, c, d]`.
11. **View state.** Local `viewport` is kept. A `selection.activeItemId` that
    points at an item removed by the merge becomes `null`.
12. **Prompt.** Local changed `prompt.value`, remote did not: local's value is
    kept. Remote changed `prompt.history`, local did not: remote's is kept.
13. **Inputs are not mutated.** Serialise `base`, `local`, `remote` before and
    after the call and compare.
14. **`compiledCode` is ignored.** Two artboards that differ only in
    `compiledCode` count as equal.

Register `"proof:canvas-merge": "npx tsx scripts/canvas-merge-proof.ts",` in
`package.json`.

**Verify**: `npm run proof:canvas-merge` exits 0.

### Step 3: Track the last synced state

In `lib/canvas/canvas-context.tsx`:

1. Add next to the other refs:
   `const lastSyncedStateRef = useRef<UnifiedCanvasState | null>(null);`
   and `const remoteDocRef = useRef<typeof remoteDoc>(undefined);`
2. In the effect at lines 127-129 that sets `remoteRevisionRef`, also set
   `remoteDocRef.current = remoteDoc;`.
3. Wherever `lastSavedHashRef.current` is assigned, assign
   `lastSyncedStateRef.current` to the matching state:
   - line 162 (reset): `null`
   - line 203 (save succeeded): the state that was sent. `payload.state` is
     the stripped persistence shape, so store the `state` variable read from
     `pendingConvexStateRef.current` at line 174.
   - line 279 (initial reconcile): `result.state`
   - line 361 (after a remote apply): leave it. Step 4 sets it.
   - lines 448 and 492: replaced in Step 4.

**Verify**: `npm run typecheck` exits 0.
`grep -c "lastSyncedStateRef.current =" lib/canvas/canvas-context.tsx` prints
at least `3`.

### Step 4: One function that applies a newer remote revision

Add a `useCallback` named `applyNewerRemote` above the auto-apply effect. It
replaces the duplicated block in the auto-apply effect and in
`handleExternalReload`. It returns `true` when it applied something.

```ts
const applyNewerRemote = useCallback((): boolean => {
  const doc = remoteDocRef.current;
  if (!doc?.state) return false;
  // The reducer ignores APPLY_REMOTE_STATE during a master-edit session. Recording the revision
  // as applied here would let the next save overwrite the agent's write. Wait for the session to end.
  if (latestStateRef.current.masterEditSession) return false;

  const remoteState = normalizeRemoteCanvasState(doc.state);
  const localState = extractCanvasState(latestStateRef.current);
  const base = lastSyncedStateRef.current;
  const localDirty =
    lastSavedHashRef.current != null &&
    hashCanvasPersistState(localState) !== lastSavedHashRef.current;

  let nextState = remoteState;
  let conflicts: CanvasMergeConflict[] = [];
  if (localDirty && base) {
    const merged = mergeCanvasStates({ base, local: localState, remote: remoteState });
    nextState = merged.state;
    conflicts = merged.conflicts;
  }
  const remoteHash = hashCanvasPersistState(remoteState);
  const needsSave = hashCanvasPersistState(nextState) !== remoteHash;

  convexWriteBlockedRef.current = false;
  lastSavedHashRef.current = remoteHash;
  lastSyncedStateRef.current = remoteState;
  pendingConvexStateRef.current = null;
  if (convexSaveTimerRef.current) {
    clearTimeout(convexSaveTimerRef.current);
    convexSaveTimerRef.current = null;
  }
  appliedRemoteRevisionRef.current = doc.revision;
  convexRevisionRef.current = doc.revision;
  // Skip the echo save only when nothing local is left to send.
  skipConvexSaveRef.current = !needsSave;
  loadedItemCountRef.current = nextState.items.length;
  dispatch({ type: "APPLY_REMOTE_STATE", state: nextState });
  saveUnifiedCanvas(projectId, nextState, { touchSyncMeta: needsSave });
  saveCanvasSyncMetadata(projectId, {
    revision: doc.revision,
    savedAt: doc.lastSavedAt || doc.updatedAt,
    source: "remote",
  });

  if (conflicts.length > 0) {
    backupConflictItems(projectId, doc.revision, conflicts);
    setMergeConflictCount(conflicts.length);
    setExternalUpdateVisible(true);
  } else {
    setMergeConflictCount(0);
    setExternalUpdateVisible(false);
  }
  return true;
}, [projectId]);
```

Supporting pieces:

- `const [mergeConflictCount, setMergeConflictCount] = useState(0);`
- A module-level helper in the same file:

  ```ts
  function backupConflictItems(projectId: string, remoteRevision: number, conflicts: CanvasMergeConflict[]) {
    try {
      window.localStorage.setItem(
        `studio-os:canvas-conflict-backup:${projectId}`,
        JSON.stringify({ savedAt: Date.now(), remoteRevision, items: conflicts.map((c) => c.localItem) }),
      );
    } catch {
      // Storage full or unavailable: the merge still applied.
    }
  }
  ```

- Why `skipConvexSaveRef` is set this way: when the merged state equals the
  remote state there is nothing to save, so the save effect must skip, as it
  does today. When the merged state still contains local changes, the save
  effect must run. It will see a hash that differs from
  `lastSavedHashRef.current`, schedule the normal 8-second save, and send
  `expectedRevision` equal to the remote revision just applied.

**Verify**: `npm run typecheck` exits 0.

### Step 5: Call it from the four places

1. **Auto-apply effect (lines 424-465).** Keep the two guards at the top.
   Replace the rest of the body with:

   ```ts
   // A save is on the wire: its result decides. The conflict branch calls applyNewerRemote.
   if (convexSaveInFlightRef.current) return;
   // Applying mid master-edit would close the session; ask first.
   if (latestStateRef.current.masterEditSession) {
     setExternalUpdateVisible(true);
     return;
   }
   if (!applyNewerRemote()) setExternalUpdateVisible(true);
   ```

   Add `applyNewerRemote` to the dependency array.

2. **Blocked branch in `flushConvexSave` (lines 183-192).** Replace the body
   of the `if` with:

   ```ts
   if (!applyNewerRemoteRef.current()) {
     convexWriteBlockedRef.current = true;
     setExternalUpdateVisible(true);
   }
   return;
   ```

   `flushConvexSave` is declared before `applyNewerRemote`, so call it through
   a ref: declare
   `const applyNewerRemoteRef = useRef<() => boolean>(() => false);` near the
   other refs, and after `applyNewerRemote` is defined add
   `useEffect(() => { applyNewerRemoteRef.current = applyNewerRemote; }, [applyNewerRemote]);`.

3. **Conflict branch in `flushConvexSave` (lines 216-224).** Keep the
   `console.warn`. Replace the two lines after it with the same four lines as
   in item 2. If the reactive query has not delivered the newer document yet,
   `applyNewerRemote` returns `false`, the tab is marked blocked, and the
   auto-apply effect merges when the document arrives.

4. **`handleExternalReload` (lines 483-509).** Replace the body with:

   ```ts
   // Nothing can be applied during a master-edit session. Keep the toast, so the designer
   // still sees that a change is waiting. It is applied when the session ends (item 6).
   if (latestStateRef.current.masterEditSession) return;
   if (!applyNewerRemote()) setExternalUpdateVisible(false);
   ```

   and set its dependency array to `[applyNewerRemote]`.

5. **Dismiss.** In the `onDismiss` handler passed to
   `ExternalCanvasUpdateToast`, also call `setMergeConflictCount(0)`. If
   `convexWriteBlockedRef.current` is still true when Dismiss is clicked, call
   `applyNewerRemote()` first, so a dismissed toast can never leave the tab
   unable to save. During a master-edit session that call returns `false`
   and the tab stays blocked until the session ends, which item 6 handles.

6. **When a master-edit session ends, apply what was waiting.** Add this
   below the effect that keeps `latestStateRef` current and below the
   effect that keeps `applyNewerRemoteRef` current. Effects run in the
   order they are declared, so both refs are fresh when this one runs.
   `reducerState` is the provider's reducer state variable.

   ```ts
   const masterEditActive = reducerState.masterEditSession != null;
   useEffect(() => {
     if (masterEditActive || !hasInitialReconciledRef.current) return;
     if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
       applyNewerRemoteRef.current();
     }
   }, [masterEditActive]);
   ```

**Verify**: `npm run typecheck` and `npm run lint` exit 0.
`grep -c "APPLY_REMOTE_STATE" lib/canvas/canvas-context.tsx` prints `1`.
`grep -c "masterEditSession) return false" lib/canvas/canvas-context.tsx`
prints `1`.

### Step 6: Tell the designer what happened

1. In `ExternalCanvasUpdateToast.tsx`, add an optional prop
   `actionLabel?: string` with default `"Reload"`, and render it as the button
   text. Add `role="status"` and `aria-live="polite"` to the outer `div` so a
   screen reader announces the message.
2. In `canvas-context.tsx`, where `toastMessage` is computed (line 532), use
   this when `mergeConflictCount > 0`:

   ```ts
   `Agent changes applied. ${mergeConflictCount} item${mergeConflictCount === 1 ? "" : "s"} you were editing now show the agent's version. Your version is backed up in this browser.`
   ```

   and pass `actionLabel="OK"` in that case. The existing copy and "Reload"
   label stay for the master-edit case.

Do not add new colours. The toast already uses the design system's
`#1A1A1A`, `#FFFFFF` and `#4B57DB`.

**Verify**: `npm run typecheck`, `npm run lint`, `npm run build` exit 0.

### Step 7: Update the written rule

In `docs/VERIFY.md`:

1. Replace rule 4 (line 14) with:

   ```
   4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins over an agent write. The editor merges per canvas item (`mergeCanvasStates`): items only the designer changed are kept and re-saved, items only the agent changed are taken, and when both changed the same item the agent's version stays and the designer's version is backed up to `studio-os:canvas-conflict-backup:<projectId>` in localStorage.
   ```

2. Add under the "Canvas source of truth" section:

   ````
   ```bash
   npm run proof:canvas-merge
   ```

   Live check for unsaved edits:

   1. Open a signed-in canvas with two artboards. Move artboard A. Within 8 seconds, send an agent write that adds an artboard (`POST /api/agent/canvas` with `add_artboard`).
   2. Expected: the new artboard appears, artboard A stays where you moved it, no toast. After about 8 seconds the Convex `revision` increases by one more and holds both changes.
   3. Repeat, but have the agent patch artboard A itself. Expected: the agent's version of A is shown, a toast says one item now shows the agent's version, and `studio-os:canvas-conflict-backup:<projectId>` exists in localStorage.
   4. Reload the page after each case. Expected: nothing changes.
   5. Enter master edit on a component. Send an agent write. Expected: a toast says the agent updated the canvas, and nothing changes while you edit, also if you click Reload. Finish or cancel the master edit. Expected: the agent's change appears, and the Convex `revision` still holds it after your next save.
   ````

**Verify**: `npm run proof:session-continuity` and `npm run proof:all` exit 0.

## Test plan

- New: `scripts/canvas-merge-proof.ts`, 14 cases listed in Step 2.
- Regression: `proof:convex-canvas-sync`, `proof:canvas-save-throttle`,
  `proof:agent-presence`, `proof:agent-write-rebase`. Some of these assert on
  the text of `canvas-context.tsx` with regular expressions, for example
  `scripts/agent-presence-proof.ts` lines 165-175. If one fails because a
  pattern no longer matches code you moved into `applyNewerRemote`, read the
  assertion, confirm the behaviour it describes still holds, and update only
  the pattern. If the behaviour it describes no longer holds, STOP.
- The provider itself cannot run offline. The live check in Step 7 is the
  behavioural test. Give it to the operator with your report and state
  clearly that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:canvas-merge`
- [ ] `grep -c "APPLY_REMOTE_STATE" lib/canvas/canvas-context.tsx` prints `1`
- [ ] `grep -n "convexWriteBlockedRef.current = true" lib/canvas/canvas-context.tsx` shows each occurrence inside an `if (!applyNewerRemote...` block or in the UNDO/REDO guard at the old line 519
- [ ] `git status --short` lists only the in-scope files, plus any proof whose text pattern you had to update
- [ ] The report to the operator includes the Step 7 live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The excerpts under "Current state" do not match the file.
- Another open branch is editing `lib/canvas/canvas-context.tsx`.
- Plan 002 has not merged. Without it every agent write creates a revision
  and this code runs far more often than intended.
- An existing proof fails because the behaviour it describes changed, not
  only its text pattern.
- You find you need to change `APPLY_REMOTE_STATE`, the reducer, or anything
  under `convex/`.
- The merge proof cannot be made to pass for a case in the table. Report the
  case. Do not change the table.

## Maintenance notes

- **Known limit.** Two edits inside the same artboard are a same-item
  conflict, so the agent's version of that artboard wins and the designer's is
  only backed up. Editing one artboard together with an agent needs node-level
  merge. That is master plan task 3.1 (flat node maps and operations) and 3.3
  (client sync engine). `mergeCanvasStates` is the place to extend: add a
  node-level merge for the `both-edited` case on artboards.
- **During a master-edit session, remote changes wait.** The reducer
  ignores a remote apply while a component master is being edited, so
  `applyNewerRemote` refuses to run then, saving stays blocked, and the
  waiting change is applied when the session ends. Clicking Reload during
  the session does nothing except keep the toast. Applying during the
  session would need the reducer to accept the action and a decision on
  what happens to uncommitted master edits.
- **No restore button yet.** The backup is written, and nothing reads it. A
  small follow-up can add "Restore my version" to the toast. It must push
  history before changing items (`PUSH_HISTORY` before the mutation is a rule
  of this codebase).
- **Undo history** is cleared by every remote apply, merged or not. That is
  existing, intended behaviour.
- **Reviewer**: check that no code path sets `convexWriteBlockedRef.current =
  true` without first trying `applyNewerRemote`, and that
  `skipConvexSaveRef.current` is `false` exactly when the merged state differs
  from the remote state.
- **Selection and camera.** On the merge path the designer's viewport and
  selection are kept. On the plain path (no local edits) they are still
  replaced by the remote ones. That separate bug is not fixed here.
