# Plan 008: A reference marked "Ignore" is excluded from analysis, taste extraction and generation

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/engine/steps/resolveAssets.ts lib/engine/steps/analyzeReferences.ts lib/engine/steps/compileTaste.ts lib/engine/steps/generate.ts lib/intent/labels.ts package.json`
> If `resolveAssets.ts` changed, compare the "Current state" excerpt against
> the live code before proceeding. On a mismatch, treat it as a STOP
> condition. Changes to the other files do not block this plan.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none. Valid on `main` at `3ccda8b` and on the pending branch `claude/m2-verify-harness-fixes-uwgm2v` at `ac4cb16` (`resolveAssets.ts` is identical on both).
- **Category**: bug
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

A designer can put an "Ignore" chip on a reference image. The Intent Card
then shows that reference as ignored. The generation pipeline does not ignore
it. Every step filters only on `weight === "muted"`, so an ignored reference
is still analysed by the vision model, still sent to token analysis and taste
extraction, and still attached to the generation call as an unlabelled image.
The product tells the designer one thing and does another, and the ignored
image keeps shaping the output. After this plan, "Ignore" has the same effect
as muting.

## Current state

All line numbers are for commit `3ccda8b`.

- The pipeline's first step normalises references into assets. It is the one
  place every later step reads from:

  ```ts
  // lib/engine/steps/resolveAssets.ts:9-26
  export const resolveAssets: EngineStep<"resolveAssets"> = {
    key: "resolveAssets",
    async run({ input, progress }) {
      await progress("loading-context", `${input.references.length} reference(s)`);
      const rank = (weight: string) => (weight === "primary" ? 0 : weight === "default" ? 1 : 2);
      const assets: ResolvedAsset[] = input.references
        .filter((ref) => typeof ref.url === "string" && ref.url.trim().length > 0)
        .map((ref, index) => ({ ref, index }))
        .sort((a, b) => rank(a.ref.weight) - rank(b.ref.weight) || a.index - b.index)
        .map(({ ref }) => ({
          ...ref,
          hash: ref.contentHash && /^[a-f0-9]{64}$/.test(ref.contentHash)
            ? ref.contentHash
            : createHash("sha256").update(ref.url).digest("hex"),
        }));
      return { assets };
    },
  };
  ```

- A reference has a `weight` and optional `roles`
  (`lib/engine/types.ts`, `EngineReference`):

  ```ts
  weight: "primary" | "default" | "muted";
  /** Roles the designer assigned (role chips); win over annotation and inference. */
  roles?: ReferenceRole[];
  ```

  `ReferenceRole` is
  `"layout" | "typography" | "color" | "mood" | "imagery" | "components" | "ignore"`
  (`lib/design-memory/types.ts:18`).

- The chip is exclusive. `toggleReferenceRole` in
  `lib/intent/reference-actions.ts` returns `["ignore"]` when Ignore is
  switched on and removes `"ignore"` when any other role is added.

- Three later steps drop only muted references:

  ```ts
  // lib/engine/steps/analyzeReferences.ts:15
  const assets = (checkpoints.resolveAssets?.assets ?? []).filter((asset) => asset.weight !== "muted");
  ```

  The same line appears at `lib/engine/steps/compileTaste.ts:26` and in
  `lib/engine/steps/generate.ts` (line 20 on `main`).

- The image label hides the role instead of dropping the image:

  ```ts
  // lib/intent/labels.ts:15-16
  export function imageLabel(ref: Omit<LabeledImageRef, "url">, index: number): string {
    const roles = (ref.roles ?? []).filter((role) => role && role !== "ignore");
  ```

- The brief already treats a muted reference as ignored
  (`lib/intent/brief.ts`, `assignRoles`):

  ```ts
  if (ref.weight === "muted") return { roles: ["ignore"], roleSource: "explicit" };
  ```

  So converting an ignored reference to `weight: "muted"` in the first step
  makes every later step, and the brief, agree.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`. `scripts/engine-pipeline-proof.ts` shows
  how engine code is imported and faked.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:reference-ignore` | exit 0 |
| Engine proofs | `npm run proof:engine-pipeline`, `npm run proof:intent-engine` | both pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/engine/steps/resolveAssets.ts`
- `scripts/reference-ignore-proof.ts` (create)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `lib/engine/steps/analyzeReferences.ts`, `compileTaste.ts`, `generate.ts`.
  Their `weight !== "muted"` filters are correct once the first step converts
  ignored references.
- `lib/intent/labels.ts`. Its filter becomes a harmless second guard.
- `lib/intent/brief.ts` and `lib/intent/reference-actions.ts`.
- Any UI file. The chip and the Intent Card already show the right thing.

## Git workflow

- Branch: `advisor/008-ignore-chip-excludes-reference`, from `main`.
- One commit: `fix(engine): a reference marked Ignore is treated as muted by every step`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Convert ignored references in the first step

In `lib/engine/steps/resolveAssets.ts`, compute the effective weight before
sorting, so an ignored reference also sorts last:

```ts
/** An "Ignore" chip means the same as muting: no later step may read the image. */
function effectiveWeight(ref: { weight: "primary" | "default" | "muted"; roles?: string[] }): "primary" | "default" | "muted" {
  return ref.roles?.includes("ignore") ? "muted" : ref.weight;
}
```

and change the pipeline to:

```ts
const assets: ResolvedAsset[] = input.references
  .filter((ref) => typeof ref.url === "string" && ref.url.trim().length > 0)
  .map((ref, index) => ({ ref: { ...ref, weight: effectiveWeight(ref) }, index }))
  .sort((a, b) => rank(a.ref.weight) - rank(b.ref.weight) || a.index - b.index)
  .map(({ ref }) => ({
    ...ref,
    hash: ...unchanged...
  }));
```

Update the comment above the step to say that ignored references are muted
here. Change nothing else.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Prove it

Create `scripts/reference-ignore-proof.ts`. Import `resolveAssets` from
`../lib/engine/steps/resolveAssets` and `analyzeReferences` from
`../lib/engine/steps/analyzeReferences`. Call each step's `run` directly with
a minimal context object cast to the step's context type, for example
`as unknown as Parameters<typeof resolveAssets.run>[0]`. The context needs
`input`, `checkpoints`, `deps`, `progress: async () => {}` and
`deadlineAtMs: Date.now() + 60_000`.

Input references:

```ts
const references = [
  { id: "a", url: "https://example.test/a.png", weight: "default", roles: ["layout"] },
  { id: "b", url: "https://example.test/b.png", weight: "primary", roles: ["ignore"] },
  { id: "c", url: "https://example.test/c.png", weight: "muted" },
  { id: "d", url: "https://example.test/d.png", weight: "primary" },
];
```

Assert:

1. `resolveAssets` returns four assets in the order `d`, `a`, then `b` and
   `c` (muted last, original order kept among equals).
2. Asset `b` has `weight === "muted"` and still has `roles` equal to
   `["ignore"]`.
3. Assets `a` and `d` keep their weights.
4. The input array is not mutated: `references[1].weight` is still
   `"primary"`.
5. Running `analyzeReferences` with a fake `deps.perceiveReference` that
   records the ids it is called with, and no `analysisCache`, perceives
   exactly `d` and `a`, in that order. The fake returns
   `{ assetId: ref.id, composition: null, qualities: [], measured: { grid: null, type: null }, mode: "unknown", confidence: 0 }`.

End with `console.log("[proof:reference-ignore] ok");`.

Register `"proof:reference-ignore": "npx tsx scripts/reference-ignore-proof.ts",`
in `package.json`.

**Verify**: `npm run proof:reference-ignore` exits 0.

### Step 3: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit 0.

## Test plan

- New `scripts/reference-ignore-proof.ts`, five cases above.
- Regression: `proof:engine-pipeline`, `proof:intent-engine`,
  `proof:multi-ref-fusion`.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:reference-ignore`
- [ ] `git status --short` lists only the three in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `resolveAssets.ts` does not match the excerpt.
- An existing proof fails because it expects an ignored reference to be
  analysed or sent to the generator. Report the proof and the assertion.
- `EngineReference.roles` no longer exists or no longer allows `"ignore"`.

## Maintenance notes

- The brief's cache key includes each reference's weight
  (`briefCacheKey` in `lib/intent/brief.ts`). A project that had an ignored,
  non-muted reference gets a new key once, so its derived taste is extracted
  again on the next run. That is intended: the old taste was extracted with
  the ignored image included.
- The reference keeps its `roles: ["ignore"]`, so the Intent Card still
  explains why it was left out.
- Reviewer: confirm no other step reads `input.references` directly and
  bypasses the assets from this step
  (`grep -rn "input.references" lib/engine/steps`).
