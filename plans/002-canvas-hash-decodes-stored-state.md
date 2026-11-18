# Plan 002: The server ignores writes that change nothing, because it hashes the decoded canvas and not the JSON string

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/canvas/canvas-content-hash.ts convex/projects.ts scripts/agent-presence-proof.ts scripts/canvas-save-throttle-proof.ts docs/VERIFY.md package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none (run plan 001 first if it is available, so CI covers this)
- **Category**: bug
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

The canvas is stored in Convex as one document. To avoid needless writes, the
save mutation compares a content hash and returns early when nothing
meaningful changed. That hash is meant to ignore the viewport, the selection
and timestamps. Since the canvas started being stored as a JSON string, the
server hashes the whole string, so the hash includes all of those fields. The
early return never fires. Every agent write, including one that only changes
the selection or writes identical content, creates a new revision. Each new
revision makes every open editor re-apply the whole canvas and writes a full
snapshot row. It also triggers a known bug where a designer's unsaved edits
are dropped (plan 003). After this plan the server and the browser compute the
same hash, so no-op writes are no-ops again.

## Current state

- `lib/canvas/canvas-content-hash.ts` (82 lines) is the shared hash module. Its
  header says it must stay isomorphic: no React, DOM or Node-only APIs,
  because Convex imports it.

  ```ts
  // lib/canvas/canvas-content-hash.ts:28-30
  export function meaningfulCanvasPersistPayload(state: unknown): unknown {
    if (!state || typeof state !== "object") return state;
    const record = state as Record<string, unknown>;
  ```

  A string is not an object, so a JSON string is returned unchanged and then
  hashed whole:

  ```ts
  // lib/canvas/canvas-content-hash.ts:80-82
  export function hashCanvasPersistState(state: unknown): string {
    return hashString(stableSerialize(meaningfulCanvasPersistPayload(state)));
  }
  ```

- `lib/canvas/canvas-state-codec.ts` shows why the state is a string:

  ```ts
  // lib/canvas/canvas-state-codec.ts:1-8
  // Convex caps stored values at 16 levels of nesting, and a generated page tree
  // alone goes deeper (docs/proofs/convex-canvas-limits.json; on the preview,
  // every save after a generation failed). So `canvasDocuments.state` is stored
  // as a JSON string. Reads accept a legacy object as well.

  export function encodeStoredCanvasState(state: unknown): string {
    return JSON.stringify(state);
  }
  ```

- `convex/projects.ts` is the only writer of the canvas document:

  ```ts
  // convex/projects.ts:8
  import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
  ```

  ```ts
  // convex/projects.ts:170-176  (inside persistCanvasState)
  const contentHash = hashCanvasPersistState(args.state);

  if (existing) {
    const existingHash = existing.contentHash ?? hashCanvasPersistState(existing.state);
    if (existingHash === contentHash) {
      return { id: existing._id, revision: existing.revision, unchanged: true };
    }
  ```

  `args.state` is the JSON string sent by the browser
  (`lib/canvas/canvas-context.tsx:199`, `encodeStoredCanvasState(payload.state)`)
  and by agents (`lib/agent/convex-agent-client.ts:95`). `existing.state` is a
  string for new documents and an object for legacy ones.

- The browser hashes the decoded object, so the two sides disagree today.

- Two existing proofs assert that `convex/projects.ts` contains the text
  `hashCanvasPersistState`. They will fail once the call is renamed, so this
  plan updates them:

  ```ts
  // scripts/agent-presence-proof.ts:169
  assert.match(projects, /hashCanvasPersistState/);
  ```

  ```ts
  // scripts/canvas-save-throttle-proof.ts:240
  assert.match(projects, /hashCanvasPersistState/);
  ```

- `docs/VERIFY.md` line 41 states the intended behaviour: "Server no-ops when
  `contentHash` matches (no revision bump, so `loadCanvas` does not re-fire)."
  This plan makes that sentence true again.

- Convention for proofs: a `scripts/<name>-proof.ts` file using
  `node:assert/strict`, offline, registered in `package.json` as
  `proof:<name>` with the command `npx tsx scripts/<name>-proof.ts`. Model the
  new proof on `scripts/canvas-save-throttle-proof.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:canvas-hash-stored` | exit 0 |
| Related proofs | `npm run proof:all -- canvas` and `npm run proof:agent-presence` and `npm run proof:agent-write-rebase` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/canvas/canvas-content-hash.ts`
- `convex/projects.ts` (three lines: the import and the two hash calls)
- `scripts/canvas-hash-stored-proof.ts` (create)
- `scripts/agent-presence-proof.ts` (one assertion)
- `scripts/canvas-save-throttle-proof.ts` (one assertion)
- `package.json` (one new script line)
- `docs/VERIFY.md` (one sentence)

**Out of scope** (do NOT touch, even though they look related):
- `hashCanvasPersistState` and `meaningfulCanvasPersistPayload` themselves.
  Do not change what they return for objects. The browser depends on it.
- `lib/canvas/canvas-context.tsx`. Plan 003 owns that file.
- The Convex schema, and any deploy. Do not run `npx convex deploy`. The
  change reaches production when `main` is built.
- Any backfill of stored `contentHash` values. None is needed (see
  Maintenance notes).

## Git workflow

- Branch: `advisor/002-canvas-hash-decodes-stored-state`, from `main`.
- One commit: `fix(canvas): hash the decoded canvas on the server so no-op writes keep their revision`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Add `hashStoredCanvasState`

In `lib/canvas/canvas-content-hash.ts`, add at the end of the file:

```ts
/**
 * Hash of a canvas state as stored in Convex. The stored value is a JSON
 * string (see canvas-state-codec.ts) or, for legacy documents, an object.
 * Both must produce the same hash as the decoded object in the browser.
 */
export function hashStoredCanvasState(stored: unknown): string {
  if (typeof stored !== "string") return hashCanvasPersistState(stored);
  try {
    return hashCanvasPersistState(JSON.parse(stored));
  } catch {
    return hashCanvasPersistState(stored);
  }
}
```

Do not import `canvas-state-codec.ts` here. Keep the file free of imports so
it stays isomorphic.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Use it in the mutation

In `convex/projects.ts`:

1. Line 8: import `hashStoredCanvasState` instead of `hashCanvasPersistState`.
2. Line 170: `const contentHash = hashStoredCanvasState(args.state);`
3. Line 173: `const existingHash = existing.contentHash ?? hashStoredCanvasState(existing.state);`

Change nothing else in this file.

**Verify**: `grep -n "hashCanvasPersistState" convex/projects.ts` returns no
matches. `grep -c "hashStoredCanvasState" convex/projects.ts` prints `3`.

### Step 3: Update the two text assertions

- `scripts/agent-presence-proof.ts:169`: change the pattern to `/hashStoredCanvasState/`.
- `scripts/canvas-save-throttle-proof.ts:240`: change the pattern to `/hashStoredCanvasState/`.

**Verify**: `npm run proof:agent-presence` and `npm run proof:canvas-save-throttle` exit 0.

### Step 4: Add the proof

Create `scripts/canvas-hash-stored-proof.ts`. Import
`hashCanvasPersistState` and `hashStoredCanvasState` from
`../lib/canvas/canvas-content-hash`, `encodeStoredCanvasState` from
`../lib/canvas/canvas-state-codec`, and `createEmptyCanvas` from
`../lib/canvas/unified-canvas-state`. Build a base state from
`createEmptyCanvas()` with one item added to `items` (copy the artboard
fixture used in `scripts/canvas-save-throttle-proof.ts`). Assert:

1. **String equals object.**
   `hashStoredCanvasState(encodeStoredCanvasState(base)) === hashCanvasPersistState(base)`.
2. **Legacy object.** `hashStoredCanvasState(base) === hashCanvasPersistState(base)`.
3. **Noise is ignored in string form.** Make a copy of `base` with a different
   `viewport.pan`, a different `selection.selectedItemIds`, and an added
   top-level `updatedAt: 123`. The encoded copy hashes equal to the encoded
   base.
4. **Content is not ignored.** Make a copy with one more item. The encoded
   copy hashes differently from the encoded base.
5. **Bad input does not throw.** `hashStoredCanvasState("{not json")` returns a
   string.
6. **Wiring.** Read `convex/projects.ts` as text and assert it matches
   `/hashStoredCanvasState\(args\.state\)/` and does not match
   `/hashCanvasPersistState\(/`.

End with `console.log("[proof:canvas-hash-stored] ok");`.

Add to `package.json` scripts, next to the other `proof:` lines:

```
"proof:canvas-hash-stored": "npx tsx scripts/canvas-hash-stored-proof.ts",
```

**Verify**: `npm run proof:canvas-hash-stored` exits 0 and prints the `ok` line.

### Step 5: Fix the documentation sentence

In `docs/VERIFY.md`, in the "Canvas save throttle" section, replace the
sentence beginning "Server no-ops when `contentHash` matches" with:

```
Server no-ops when `contentHash` matches (no revision bump, so `loadCanvas` does not re-fire). The server hashes the decoded state with `hashStoredCanvasState`, so the stored JSON string and the browser's object produce the same hash (`npm run proof:canvas-hash-stored`).
```

**Verify**: `npm run proof:session-continuity` exits 0.

### Step 6: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` all exit 0.

## Test plan

- New proof `scripts/canvas-hash-stored-proof.ts` with the six cases above.
- Regression: `proof:agent-write-rebase`, `proof:convex-canvas-sync`,
  `proof:canvas-save-throttle`, `proof:code-on-canvas`, `proof:agent-presence`
  must still pass. They exercise the object path, which this plan does not
  change.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` exits 0
- [ ] `npm run proof:all` exits 0, including `proof:canvas-hash-stored`
- [ ] `grep -n "hashCanvasPersistState" convex/projects.ts` returns no matches
- [ ] `git status --short` lists only the seven in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `convex/projects.ts` lines 165-176 do not match the excerpt above.
- `encodeStoredCanvasState` is no longer `JSON.stringify` (the codec changed).
- Any existing proof other than the two named assertions fails after Step 2.
- You find another caller that passes a string to `hashCanvasPersistState`.
  Report its `file:line`. Do not fix it under this plan.

## Maintenance notes

- **No backfill is needed.** Existing documents hold a `contentHash` computed
  from the string. The first write after deploy will not match it, so that
  one write proceeds as a normal change and stores the new-style hash.
- **Behaviour change to expect.** An agent write that changes only the
  selection now returns `unchanged: true` and does not bump the revision. The
  agent route already reports this as `persisted: false`
  (`app/api/agent/canvas/route.ts`), which is the documented behaviour.
- **Reviewer**: confirm the function added in Step 1 has no imports, and that
  `convex/projects.ts` changed in exactly three lines.
- **Interaction**: plan 003 changes how the browser reacts to a newer remote
  revision. With this plan in place, fewer remote revisions arrive, so plan
  003 fires less often. Land this plan first.
