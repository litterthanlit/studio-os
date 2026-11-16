# Plan 010: A preference learned on a page is applied the next time that page is regenerated

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- app/canvas-v1/components/PromptComposerV2.tsx lib/engine/client.ts lib/engine/request.ts lib/taste/preferences.ts lib/taste/compile.ts scripts/preferences-proof.ts`
> If `PromptComposerV2.tsx` or `preferences.ts` changed, compare the "Current
> state" excerpts against the live code before proceeding. On a mismatch,
> treat it as a STOP condition. `lib/engine/client.ts` and
> `lib/taste/compile.ts` differ on the pending branch
> `claude/m2-verify-harness-fixes-uwgm2v`; the parts this plan reads are the
> same there, a few lines lower.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED (edits `PromptComposerV2.tsx`, a hotspot file)
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

Studio OS learns from the designer. When they change a heading font or pick a
variant, the product proposes a preference such as "Heading font MUST be:
Fraunces", and the designer can accept it. A new preference starts with
"screen" scope: it applies to the screen it was learned on. Screen scope is
keyed by the artboard's site id and name.

Two things stop it from ever being applied in the editor:

1. The editor never tells the server which screen is being regenerated, so
   the server's scope check has no screen to match.
2. Every generation creates a brand-new site id. Even if the screen were
   sent, the id the preference was stored under is discarded the moment the
   page is regenerated.

So the loop the product is built around (generate, edit, regenerate better)
is broken at the last step for any preference that has not yet been promoted
to project scope. After this plan, regenerating a page keeps its site id and
sends its screen id, so accepted screen-scoped preferences are applied.

## Current state

All line numbers are for commit `3ccda8b`.

- **How a screen is identified** (`lib/taste/preferences.ts`):

  ```ts
  // lib/taste/preferences.ts:50-53
  /** "<siteId>:<name>" — one screen across its breakpoints. */
  export function screenIdForArtboard(artboard: { siteId: string; name: string }): string {
    return `${artboard.siteId}:${artboard.name}`;
  }
  ```

- **Default scope of a new preference** (`lib/taste/preferences.ts:79-88`):
  it is promoted to `user` or `project` only when the same preference was
  already seen elsewhere. Otherwise:

  ```ts
  return { level: "screen", targetId: args.screenId };
  ```

- **The server's scope check** (`lib/taste/compile.ts`, `inScope`):

  ```ts
  case "screen":
    return Boolean(scope.screenId) && rule.scope.targetId === scope.screenId;
  ```

  and the pipeline passes the scope from the run input
  (`lib/engine/steps/compileTaste.ts:86`):

  ```ts
  scope: { projectId: input.projectId, ...(input.screenId ? { screenId: input.screenId } : {}) },
  ```

- **The server already accepts a screen id** (`lib/engine/request.ts:77`):

  ```ts
  ...(typeof body.screenId === "string" && body.screenId ? { screenId: body.screenId.slice(0, 200) } : {}),
  ```

- **The client never sends one.** `lib/engine/client.ts`:

  ```ts
  // lib/engine/client.ts:73-85
  export async function startEngineRun(body: {
    projectId: string;
    prompt: string;
    mode?: "auto" | "screen" | "screen-set";
    siteType?: string;
    siteName?: string;
    fidelityMode?: string;
    references: EngineReference[];
    tasteProfile?: TasteProfile | null;
    designTokens?: DesignSystemTokens | null;
    /** Answers to brief questions (Intent Card). */
    answers?: Record<string, string>;
  }): Promise<{ runId: string; serverBacked: boolean }> {
  ```

  and the call site:

  ```ts
  // app/canvas-v1/components/PromptComposerV2.tsx:677-687
  const started = await startEngineRun({
    projectId: engineProjectId,
    prompt: prompt.value.trim(),
    siteType: prompt.siteType,
    siteName: prompt.value.trim().slice(0, 50),
    fidelityMode,
    references: engineReferences,
    ...(Object.keys(briefAnswers).length > 0 ? { answers: briefAnswers } : {}),
    // Signed in, the server reads taste + tokens from design memory; local projects send their cache.
    ...(designServerBacked ? {} : { tasteProfile, designTokens: projectTokens }),
  });
  ```

- **Every generation mints a new site id**
  (`app/canvas-v1/components/PromptComposerV2.tsx:753-754`):

  ```ts
  const siteId = uid("site");
  const nonArtboardItems = items.filter((item) => item.kind !== "artboard");
  ```

  The new artboards replace every existing artboard. The reducer's
  `REPLACE_SITE` (`lib/canvas/canvas-reducer.ts:2509-2514`) removes all
  artboard items and adds the new ones.

- **Artboard names.** A single generated page gets two artboards named by
  breakpoint (`PromptComposerV2.tsx:106`):

  ```ts
  name: `${label} ${BREAKPOINT_WIDTHS[breakpoint]}`,
  ```

  which gives `Desktop 1440` and `Mobile 375`. A generated app screen set
  gets one artboard per screen, named after the screen, and each carries a
  `screenRole` (`PromptComposerV2.tsx:137-140`). The file already detects an
  app canvas this way (line 997):

  ```ts
  () => items.some((item) => item.kind === "artboard" && Boolean(item.screenRole)),
  ```

- **Where preference signals get their screen id.**
  `lib/taste/use-preference-learning.tsx:80` calls
  `screenIdForArtboard(item)` for each generated artboard, and
  `lib/canvas/canvas-reducer.ts:3332` does the same for a variant pick. Both
  use the artboard's current `siteId` and `name`.

- **Site id in prompt history.** Each `PromptRun` stores `siteId` and a
  snapshot of its artboards (`lib/canvas/unified-canvas-state.ts:273-284`).
  Restore rebuilds artboards from the snapshot
  (`PromptComposerV2.tsx:1004-1011`). A legacy fallback for runs without a
  snapshot looks up artboards by `siteId` (lines 1013-1020).

- `PromptComposerV2.tsx` is listed as a hotspot file in the master plan: only
  one change may be in flight on it at a time. No open branch touched it at
  the time of writing.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline.
  `scripts/preferences-proof.ts` is the existing proof for
  `lib/taste/preferences.ts`. Extend it.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Preferences proof | `npm run proof:preferences` | exit 0 |
| Related proofs | `npm run proof:taste-compile`, `npm run proof:engine-pipeline`, `npm run proof:intent-ui` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `lib/taste/preferences.ts` (one new exported pure function)
- `lib/engine/client.ts` (one optional field on the `startEngineRun` body type)
- `app/canvas-v1/components/PromptComposerV2.tsx` (two small edits)
- `scripts/preferences-proof.ts` (new cases)

**Out of scope** (do NOT touch, even though they look related):
- `lib/taste/compile.ts`, `lib/engine/request.ts`,
  `lib/engine/steps/compileTaste.ts`. The server side already works.
- `screenIdForArtboard`. Do not change the id format. Stored preferences use it.
- The default scope logic in `lib/taste/preferences.ts:79-88`.
- `lib/canvas/canvas-reducer.ts`.
- Section regeneration (`/api/canvas/generate-component`). It uses a separate,
  older path and is tracked as S-15 in `plans/README.md`.
- Artboard names.

## Git workflow

- Branch: `advisor/010-screen-preferences-reach-regeneration`, from `main`.
- One commit: `fix(taste): regenerating a page keeps its site id and sends its screen id, so screen-scoped preferences apply`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Add a pure helper

In `lib/taste/preferences.ts`, below `screenIdForArtboard`, add:

```ts
/**
 * The screen a full regeneration replaces. The new artboards reuse its site id,
 * so "<siteId>:<name>" stays the same across regenerations. `screenId` is set
 * only for a single page (no app screens): one generation of an app screen set
 * covers many screens, so no single screen's preferences apply to it.
 */
export function regenerationTarget(
  items: ReadonlyArray<{ kind: string; siteId?: string; name?: string; breakpoint?: string; screenRole?: string }>,
): { siteId: string; screenId?: string } | null {
  const artboards = items.filter((item) => item.kind === "artboard" && item.siteId && item.name);
  if (artboards.length === 0) return null;
  const target = artboards.find((item) => item.breakpoint === "desktop") ?? artboards[0]!;
  const siteArtboards = artboards.filter((item) => item.siteId === target.siteId);
  const isAppSet = siteArtboards.some((item) => Boolean(item.screenRole));
  return {
    siteId: target.siteId!,
    ...(isAppSet ? {} : { screenId: screenIdForArtboard({ siteId: target.siteId!, name: target.name! }) }),
  };
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 2: Let the client send the screen id

In `lib/engine/client.ts`, add to the `startEngineRun` body type, after
`answers`:

```ts
/** The screen being regenerated ("<siteId>:<name>"): its screen-scoped preferences apply. */
screenId?: string;
```

The function already spreads `body` into the request, so no other change is
needed.

**Verify**: `npm run typecheck` exits 0.

### Step 3: Send it, and keep the site id

In `app/canvas-v1/components/PromptComposerV2.tsx`:

1. Import `regenerationTarget` from `@/lib/taste/preferences`. Check the
   existing imports first; the file may already import from that module.
2. Immediately before the `startEngineRun` call (line 677), add:

   ```ts
   // The page being replaced: its site id carries over and its accepted preferences apply.
   const replaced = regenerationTarget(items);
   ```

3. Add one line to the `startEngineRun` argument, after the `answers` line:

   ```ts
   ...(replaced?.screenId ? { screenId: replaced.screenId } : {}),
   ```

4. Replace line 753 with:

   ```ts
   const siteId = replaced?.siteId ?? uid("site");
   ```

`replaced` is declared inside the `try` block of `handleGenerate`, before
line 753, so it is in scope there. `items` is already read on line 754, so it
is already part of the callback's dependencies. Confirm both by reading the
function before editing.

**Verify**: `npm run typecheck` and `npm run lint` exit 0.
`grep -n 'const siteId = uid("site")' app/canvas-v1/components/PromptComposerV2.tsx`
returns no matches.

### Step 4: Prove it

`scripts/preferences-proof.ts` loads its modules with dynamic imports inside
`main()` (lines 28-34), for example
`const { classifyEdit, createPreferenceRecorder, proposalsFromSignal, screenIdForArtboard } = await import("../lib/taste/preferences");`.
Add `regenerationTarget` to that destructuring, and add `inScope` to the one
from `../lib/taste/compile` on the next line. Do not add top-level imports of
those modules. Then add a block inside `main()` that asserts:

1. **Empty canvas.** `regenerationTarget([])` is `null`. A list with only a
   note item is `null`.
2. **Single page.** Items
   `[{ kind: "artboard", siteId: "site-1", name: "Mobile 375", breakpoint: "mobile" }, { kind: "artboard", siteId: "site-1", name: "Desktop 1440", breakpoint: "desktop" }]`
   give `{ siteId: "site-1", screenId: "site-1:Desktop 1440" }`.
3. **Mobile only.** One mobile artboard gives its own site id and
   `"<siteId>:Mobile 375"`.
4. **App screen set.** Two artboards with `screenRole` set give
   `{ siteId }` with no `screenId` key
   (`assert.equal("screenId" in result, false)`).
5. **Same id as the learning side.** For the single-page case,
   `result.screenId === screenIdForArtboard({ siteId: "site-1", name: "Desktop 1440" })`.
6. **The scope check accepts it.** Using `inScope`, a rule with
   `scope: { level: "screen", targetId: "site-1:Desktop 1440" }` is in scope
   for `{ projectId: "p", screenId: "site-1:Desktop 1440" }` and out of scope
   for `{ projectId: "p" }`.
7. **Wiring.** Read `app/canvas-v1/components/PromptComposerV2.tsx` as text.
   It matches `/regenerationTarget\(items\)/`,
   `/screenId: replaced\.screenId/` and
   `/const siteId = replaced\?\.siteId \?\? uid\("site"\)/`.

**Verify**: `npm run proof:preferences` exits 0.

### Step 5: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- Seven new cases in `scripts/preferences-proof.ts`.
- Regression: `proof:taste-compile`, `proof:engine-pipeline`, `proof:intent-ui`
  (the last two read `PromptComposerV2.tsx` as text; if a pattern no longer
  matches code you edited, update only the pattern after confirming the
  behaviour it describes still holds).
- Not testable offline: the end-to-end loop. Give the operator this check,
  marked as not run. On a signed-in project: generate a page, change the
  heading font on the desktop artboard, wait for the proposed preference in
  Taste Memory and accept it, regenerate with the same prompt. Expected: the
  new page uses that heading font, and the desktop artboard's site id (shown
  in the inspector) is unchanged.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0
- [ ] `grep -n 'const siteId = uid("site")' app/canvas-v1/components/PromptComposerV2.tsx` returns no matches
- [ ] `git status --short` lists only the four in-scope files, plus any proof whose text pattern you had to update
- [ ] The report includes the manual check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `PromptComposerV2.tsx` lines 677-687 or 753-754 do not match the excerpts.
- Another open branch is editing `PromptComposerV2.tsx`.
- `replaced` would not be in scope at line 753 without restructuring the
  function.
- You find code that relies on a regenerated site having a different site id
  from the one it replaced. Report the `file:line`.

## Maintenance notes

- **Mobile artboard.** A single page has two artboards with different names,
  so they have different screen ids. Only the desktop artboard's id is sent.
  A preference learned from an edit on the mobile artboard keeps a different
  id and is not applied until it is promoted to project scope. Giving both
  artboards of a page one shared name is a larger change, because names are
  shown in the layers panel and stored in prompt history.
- **Old preferences.** Screen-scoped preferences stored before this change
  point at site ids that no longer exist. They stay unused. They do no harm.
- **Prompt history.** Restoring a run rebuilds its artboards from the run's
  snapshot, so reusing a site id does not affect it. Only the legacy fallback
  for runs without a snapshot looks artboards up by site id.
- **Agents.** Runs started by agents through `/api/agent/generate-screen`
  still send no screen id. That is a separate change.
- Reviewer: confirm the screen id is not sent for an app screen set, and that
  `uid("site")` is still used when the canvas has no artboards.
