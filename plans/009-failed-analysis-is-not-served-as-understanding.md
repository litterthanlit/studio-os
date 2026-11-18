# Plan 009: A failed reference analysis is reported as unavailable, never stored or used as if it came from the references

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/engine/steps/compileTaste.ts lib/engine/steps/analyzeReferences.ts lib/taste/extract-core.ts lib/canvas/analyze-images-core.ts lib/engine/types.ts package.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding. On a
> mismatch, treat it as a STOP condition. `lib/engine/types.ts` gains lines
> on the pending branch `claude/m2-verify-harness-fixes-uwgm2v`; the
> `TasteCheckpoint` type this plan edits is unchanged there.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none. If plan 008 has landed, that is fine; they touch different lines.
- **Category**: bug
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

Three steps of the reference pipeline replace a failure with plausible
defaults and then label the defaults as understanding.

1. When the token-analysis model call fails, the code returns a built-in
   analysis whose dominant colours are Studio OS's own brand colours. The
   pipeline records the resulting tokens as "derived" from the references.
2. When taste extraction has no model key or cannot parse the model's answer,
   it returns a generic profile. The pipeline records it as "extracted" and
   saves it to the project's design memory. Its font pairing is then compiled
   into a hard "Heading font MUST be" rule.
3. When the vision call for a reference fails, the partial result is saved in
   the per-reference cache with no expiry, so the failure is served on every
   later run.

In each case the designer sees output that claims to follow their references
and does not. After this plan, a failure produces no taste or tokens for that
source, is not saved, and is recorded on the run.

## Current state

All line numbers are for commit `3ccda8b`.

- **Token analysis.** `lib/canvas/analyze-images-core.ts`:

  ```ts
  // lib/canvas/analyze-images-core.ts:61-63
  export type ReferenceImageAnalysisResult =
    | { ok: true; analysis: ImageAnalysis; fallback?: boolean }
    | { ok: false; status: number; error: string };
  ```

  ```ts
  // lib/canvas/analyze-images-core.ts:72-74
  if (!hasModelKeyFor("measure")) {
    return { ok: true, analysis: fallbackAnalysis(images), fallback: true };
  }
  ```

  ```ts
  // lib/canvas/analyze-images-core.ts:123-127
  } catch (err) {
    const message = err instanceof Error ? err.message : "Analysis failed";
    warnSafe("[canvas/analyze] Falling back after error", { message });
    return { ok: true, analysis: fallbackAnalysis([]), fallback: true };
  }
  ```

  `fallbackAnalysis` (line 9) returns fixed colours, starting with
  `dominant: ["#4B57DB", "#0F172A", "#FAFAF8"]`. The `fallback: true` flag is
  already there. Nothing reads it.

- **The pipeline step that consumes it.** `lib/engine/steps/compileTaste.ts`:

  ```ts
  // lib/engine/steps/compileTaste.ts:46-52
  if (!designTokens && assets.length > 0) {
    const analyzed = await deps.analyzeImages(assets.slice(0, 6).map((asset) => asset.url)).catch(() => null);
    if (analyzed?.ok) {
      designTokens = analysisToTokens(analyzed.analysis);
      tokensSource = "derived";
    }
  }
  ```

  ```ts
  // lib/engine/steps/compileTaste.ts:60-76
  if (!tasteProfile && assets.length > 0) {
    const extracted = await deps.extractTaste({ ... });
    if (extracted.ok) {
      tasteProfile = extracted.profile;
      tasteSource = "extracted";
      if (brief) await deps.saveDerivedTaste?.(extracted.profile, brief.cacheKey).catch(() => undefined);
    }
  }
  ```

  The step returns (lines 91-97):

  ```ts
  return {
    tasteProfile: layered.tasteProfile,
    designTokens: compiledTokens,
    compositionData,
    layered,
    sources: { tasteProfile: tasteSource, designTokens: tokensSource },
  };
  ```

- **Taste extraction.** `lib/taste/extract-core.ts`:

  ```ts
  // lib/taste/extract-core.ts:701-703
  export type TasteExtractResult =
    | { ok: true; profile: TasteProfile; cached: boolean }
    | { ok: false; status: number; error: string };
  ```

  ```ts
  // lib/taste/extract-core.ts:777-783
  const derivedConfidence = computeConfidence(referenceUrls.length, scoredImages);
  const fallback = fallbackTasteProfile(derivedConfidence);

  if (!hasModelKeyFor("perceive")) {
    tasteCache.set(projectId, { signature, profile: fallback });
    return { ok: true, profile: fallback, cached: false };
  }
  ```

  ```ts
  // lib/taste/extract-core.ts:891-905
  let raw: Partial<TasteProfile> = {};
  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      raw = JSON.parse(jsonMatch[0]) as Partial<TasteProfile>;
    } else {
      logSafe("[taste/extract] No JSON found in response", { responsePreview: text.slice(0, 300) });
    }
  } catch (parseErr) {
    warnSafe("[taste/extract] JSON parse failed", { ... });
    logSafe("[taste/extract] Response tail", { responseTail: text.slice(-200) });
    // Fall through to normalization with empty raw — will use fallback values
  }
  ```

  ```ts
  // lib/taste/extract-core.ts:914-930
  const profile = {
    ...normalizeTasteProfile(raw, fallback, derivedConfidence),
    ...(compositionData?.length ? deriveTasteStructureFromCompositions(compositionData) : {}),
  };
  ...
  tasteCache.set(projectId, { signature, profile });
  return { ok: true, profile, cached: false };
  ```

  When `raw` is empty, `profile` is the generic fallback.

- **Per-reference cache.** `lib/engine/steps/analyzeReferences.ts`:

  ```ts
  // lib/engine/steps/analyzeReferences.ts:20-34
  const cached = await deps.analysisCache?.get(asset.hash, ANALYZER_VERSION).catch(() => null);
  if (cached) {
    analyses.push({ ...base, analysis: cached.composition, perception: { ...cached, assetId: asset.id }, cached: true });
    continue;
  }
  await progress("analyzing-reference", asset.id);
  try {
    const perception = await deps.perceiveReference( ... );
    analyses.push({ ...base, analysis: perception.composition, perception, cached: false });
    if (perception.composition || perception.measured.palette) {
      await deps.analysisCache?.save(asset.hash, ANALYZER_VERSION, perception).catch(() => undefined);
    }
  ```

  `perception.composition` is `null` when the vision call failed
  (`lib/intent/perceive.ts:166` turns a failed call into an empty string).
  The palette is measured locally and almost always exists, so a failed
  vision call is saved.

- **The checkpoint type** (`lib/engine/types.ts`):

  ```ts
  export type TasteCheckpoint = {
    tasteProfile: TasteProfile | null;
    designTokens: DesignSystemTokens;
    compositionData: Array<{ analysis: CompositionAnalysis; weight: "primary" | "default" | "muted"; referenceIndex: number }>;
    /** Layered compile input (1.5): merged profile + measured brief directives + learned rules in scope. */
    layered: LayeredTaste;
    sources: { tasteProfile: "request" | "project" | "extracted" | "none"; designTokens: "request" | "project" | "derived" | "default" };
  };
  ```

- `extractTasteProfile` is also called by the route
  `app/api/taste/extract/route.ts`, which returns the profile to the browser.
  Adding an optional field to the result does not change that route.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered as `proof:<name>`. `scripts/intent-engine-proof.ts` fakes
  `analyzeImages` and `extractTaste`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:taste-degraded` | exit 0 |
| Related proofs | `npm run proof:intent-engine`, `npm run proof:engine-pipeline`, `npm run proof:taste-feedback`, `npm run proof:taste-compile` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/engine/steps/compileTaste.ts`
- `lib/engine/steps/analyzeReferences.ts`
- `lib/engine/types.ts` (one optional field on `TasteCheckpoint`)
- `lib/taste/extract-core.ts` (the result type and the two fallback returns)
- `scripts/taste-degraded-proof.ts` (create)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/analyze-images-core.ts`. It already sets `fallback: true`.
- `fallbackAnalysis` and `fallbackTasteProfile` themselves. Other callers and
  keyless local development still use them.
- `app/api/taste/extract/route.ts` and the editor code that calls it.
- `lib/intent/perceive.ts`.
- Bumping `ANALYZER_VERSION`. Step 3 handles old cache entries without it.
- Any UI for showing the warning. This plan records it on the run only.

## Git workflow

- Branch: `advisor/009-failed-analysis-not-served`, from `main`.
- Commits: `fix(taste): fallback tokens and taste are not recorded as derived from references`
  and `fix(engine): do not cache or reuse a reference analysis whose vision call failed`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Mark fallback taste in the extractor

In `lib/taste/extract-core.ts`:

1. Extend the result type:

   ```ts
   export type TasteExtractResult =
     | { ok: true; profile: TasteProfile; cached: boolean; /** True when the profile is the generic fallback, not read from the references. */ fallback?: boolean }
     | { ok: false; status: number; error: string };
   ```

2. No-key branch (lines 780-783): remove the `tasteCache.set` line and return
   `{ ok: true, profile: fallback, cached: false, fallback: true }`.
3. After the parse block (line 905), add
   `const parsedNothing = Object.keys(raw).length === 0;`.
4. At the end (lines 929-930): when `parsedNothing` is true, skip
   `tasteCache.set` and return
   `{ ok: true, profile, cached: false, fallback: true }`. Otherwise keep the
   existing two lines.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Do not use or save fallbacks in the pipeline

In `lib/engine/types.ts`, add to `TasteCheckpoint`:

```ts
/** Sources that failed and were left out (the run still completes). */
degraded?: Array<"token-analysis-unavailable" | "taste-extraction-unavailable">;
```

In `lib/engine/steps/compileTaste.ts`:

1. Declare `const degraded: NonNullable<TasteCheckpoint["degraded"]> = [];`
   near the top of `run`.
2. Token analysis block:

   ```ts
   if (analyzed?.ok && !analyzed.fallback) {
     designTokens = analysisToTokens(analyzed.analysis);
     tokensSource = "derived";
   } else {
     degraded.push("token-analysis-unavailable");
   }
   ```

3. Taste block:

   ```ts
   if (extracted.ok && !extracted.fallback) {
     tasteProfile = extracted.profile;
     tasteSource = "extracted";
     if (brief) await deps.saveDerivedTaste?.(extracted.profile, brief.cacheKey).catch(() => undefined);
   } else {
     degraded.push("taste-extraction-unavailable");
   }
   ```

4. Add `...(degraded.length > 0 ? { degraded } : {})` to the returned object.

With a fallback, `designTokens` stays `null`, so the existing line
`const baseTokens = designTokens ?? defaultDesignTokens();` supplies the
defaults and `tokensSource` stays `"default"`.

**Verify**: `npm run typecheck` exits 0.

### Step 3: Do not cache or reuse a failed vision call

In `lib/engine/steps/analyzeReferences.ts`:

1. Use a cached entry only when its vision part exists:
   change `if (cached) {` to `if (cached?.composition) {`.
2. Save only when the vision part exists: change
   `if (perception.composition || perception.measured.palette) {` to
   `if (perception.composition) {`.
3. Update the comment above the step: a perception without a composition is
   used for this run and not cached.

**Verify**: `npm run typecheck` exits 0.

### Step 4: Prove it

Create `scripts/taste-degraded-proof.ts`. Call the step `run` functions
directly with a minimal context cast to the step's context type
(`as unknown as Parameters<typeof compileTaste.run>[0]`), as plan 008's proof
does. The context needs `input`, `checkpoints`, `deps`,
`progress: async () => {}` and `deadlineAtMs`.

For `compileTaste`, use one non-muted asset in
`checkpoints.resolveAssets.assets`, no `buildBrief` checkpoint, and fake
`deps` with `loadProjectState: async () => null`. Import `fallbackAnalysis`
from `../lib/canvas/analyze-images-core`.

1. **Fallback tokens are not derived.** `analyzeImages` returns
   `{ ok: true, analysis: fallbackAnalysis([]), fallback: true }` and
   `extractTaste` returns `{ ok: false, status: 500, error: "x" }`. Result:
   `sources.designTokens === "default"`, and `degraded` contains both
   `"token-analysis-unavailable"` and `"taste-extraction-unavailable"`.
2. **Fallback taste is not used or saved.** `extractTaste` returns
   `{ ok: true, profile: <any minimal profile object cast to TasteProfile>, cached: false, fallback: true }`
   and `saveDerivedTaste` is a fake that counts calls. Result:
   `tasteProfile === null`, `sources.tasteProfile === "none"`, the fake was
   not called. Give the context a `buildBrief` checkpoint with a `cacheKey`
   for this case, so the save path would be reachable.
3. **A real result still works.** `extractTaste` returns
   `{ ok: true, profile, cached: false }` with no `fallback`. Result:
   `sources.tasteProfile === "extracted"`, `degraded` does not contain
   `"taste-extraction-unavailable"`, and `saveDerivedTaste` was called once.

For `analyzeReferences`, use a fake `analysisCache` that records `get` and
`save` calls:

4. **A failed vision call is not saved.** `perceiveReference` returns a
   perception with `composition: null` and `measured: { palette: <any object> , grid: null, type: null }`.
   `save` is not called, and the returned analysis has `cached: false`.
5. **A poisoned cache entry is not reused.** `analysisCache.get` returns a
   perception with `composition: null`. `perceiveReference` is called once.
6. **A good cache entry is reused.** `analysisCache.get` returns a perception
   with a non-null `composition` (any object cast to the type).
   `perceiveReference` is not called, and the analysis has `cached: true`.

Then read `lib/taste/extract-core.ts` as text and assert it matches
`/fallback: true/` at least twice and does not match
`/tasteCache\.set\(projectId, \{ signature, profile: fallback \}\)/`.

Register `"proof:taste-degraded": "npx tsx scripts/taste-degraded-proof.ts",`.

**Verify**: `npm run proof:taste-degraded` exits 0.

### Step 5: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit 0.

## Test plan

- New `scripts/taste-degraded-proof.ts`, six behavioural cases plus the text
  check.
- Regression: `proof:intent-engine` asserts
  `sources.tasteProfile === "extracted"` for a faked successful extraction
  (lines 277-298). Its fake does not set `fallback`, so it must still pass.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:taste-degraded`
- [ ] `grep -n "analyzed?.ok && !analyzed.fallback" lib/engine/steps/compileTaste.ts` returns one match
- [ ] `grep -n "cached?.composition" lib/engine/steps/analyzeReferences.ts` returns one match
- [ ] `git status --short` lists only the six in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Any excerpt under "Current state" does not match the file.
- An existing proof relies on the fallback profile being returned as a normal
  result. Report the proof and the assertion.
- A keyless proof (`proof:visual-loop-v2`, `proof:section-regen`) fails
  because generation now receives no taste profile. Report the failure; the
  owner decides whether keyless runs should keep a generic profile.

## Maintenance notes

- **What the designer sees.** Nothing new yet. The run's `compileTaste`
  checkpoint carries `degraded`. Showing "reference analysis unavailable" on
  the Intent Card is a follow-up that needs the owner's approval, because it
  changes a UI surface.
- **Existing saved fallback taste.** Projects that already stored a generic
  profile as derived taste keep it until their brief changes. Clearing those
  is a data decision for the owner.
- **Cost.** A reference whose vision call failed is now analysed again on the
  next run. That is one vision call per failed reference per run, until it
  succeeds.
- **Related, not fixed here.** A cached analysis made when a reference was not
  the primary has no type-scale measurement. Starring that reference later
  still returns the cached entry without one. Tracked as R-03 in
  `plans/README.md`.
- Reviewer: check that `/api/taste/extract` still returns a profile in
  keyless development, since the editor's legacy refresh path uses it.
