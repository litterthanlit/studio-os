# Harness Beats Raw: Benchmark v2 Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the harness beat raw Sonnet on benchmark v2, with and without user-supplied references, by using the four advantages raw does not have (a reference library it picks from itself, a content plan, chart and table bricks, and judged iteration), after first making the benchmark measure honestly and removing the two ways a harnessed screen ships broken.

**Architecture:** Every task is one PR from `main`, and each ends with a dry-run proof plus a live re-run of `benchmark:v2` on a Vercel test copy. The benchmark gains references per case, a third arm (the raw model writing DesignNode with no harness), a pass gate, seeds, and cost columns. The generation core gains two tree-only checks (`content`, `media`) with a media fallback and one content retry, a judged pick between its own variants, two new node types (`chart`, `table`), a content-plan step, and auto-references retrieved from the curated inspiration library when the user gives none. The prompt stops carrying the default kit tokens when nothing set them. Judge calibration becomes possible by re-filing the pairs that were judged while the Convex functions were missing.

**Companion spec:** `docs/superpowers/specs/2026-11-07-design-files-in-repo.md` (design files in the repository, agent connect, deep links). Not implemented by this plan; it is the architecture decision to make before M4 and M5.

**Tech Stack:** Next.js route handlers, `lib/engine` pipeline, `lib/verify` checks, `lib/render` (headless Chromium), Convex (`evals`), Playwright QA scripts under `scripts/qa`, `tsx` proof scripts.

**Spec:** `docs/superpowers/plans/2026-11-06-handoff-harness-fixes.md` (Nick's fixes 1 to 5 and the rules), read next to the benchmark run in `benchmark-results/v2-2026-11-06/` and the master plan task 2.5 in `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`.

## Why this order differs from the handoff's 1 to 5

The handoff lists: app screens reliable, media never missing, brief wins conflicts, looser directives, third arm. This plan does all five, but measures first and tunes last:

1. Twelve of fourteen cases have no references, so the taste layer (M1) never runs. The only case with aligned references, ED-1, the harness won. Tuning directives against a set that never exercises them is tuning blind.
2. The third arm is the one experiment that separates "DesignNode costs us X" from "the harness adds or costs Y". It is cheap and it changes which later fixes matter.
3. Two of ten losses (CC-1 empty body, CR-1 broken hero) are breakage, not taste. They are fixed by checks, not prompts.
4. The judge has no human agreement number yet, and the pairs were never filed because the dev deployment lacked `evals:*`. Until that is fixed, every win rate is unanchored.

5. Raw gets one shot. The harness can pick the better of its own two variants with the judge, iterate with loop v3, plan content before layout, and retrieve references from a curated library when the user gives none. None of that runs in today's benchmark. Tasks 2b, 3b, 4b and 5b add them, each measured.

**Out of scope, deliberately:** the screen-set split per screen (plan task 4.10, handoff fix 1a). Every benchmark case is one screen, and `EngineInput.mode: "screen"` already generates one app screen inside the budget; Task 2 makes the benchmark use it. The product bug (sets end `partial` at 300 s) is real and gets its own plan after this re-measure. Icons (4.1) stay in M3; chart and table nodes are pulled forward here (Task 3b) because dense screens cannot win without them. The repo-file architecture is specified, not built.

**Pass gate, decided before any run (Task 6b encodes it):** the `harness-vs-html` bootstrap 95 % CI floor is above 50 %, over at least 60 comparisons (30 cases × 2 seeds), with judge agreement at or above the VERIFY.md threshold. The floor is the gate; an observed win rate is not. With 60 comparisons the floor clears 50 % at roughly 68 % observed; at 60 % observed it takes about 100 comparisons. If the first full run lands between 55 % and 68 %, add a third seed rather than lowering the bar. (Corrected 2026-11-13 after the audit's finding P-01: the earlier "≥ 60 % and floor > 50 %" was two conditions where only the second decided.)

**If the gate is never passed:** it blocks public claims and the AGENTS.md benchmark lesson, not the roadmap. After Task 7 the next plan starts regardless, with the measured number published as measured. M3 to M6 wait on the gate for marketing copy only. (Added 2026-11-13 after finding P-02.)

## Coordination with the harness-fixes agent (read before starting any task)

Another agent is implementing the handoff's fixes 1 to 5 on these branches, integrated on `claude/m2-verify-harness-fixes-uwgm2v` (on top of M2d). Their work covers most of Tasks 2 to 5 here. **Do not redo it.** Before each of those tasks, read the branch diff against `claude/atlas-m2-benchmark`, keep only the delta listed below, and if the delta is already there, mark the task done and move on.

| Their branch | What it contains (commit subjects, 2026-11-06/07) | Plan task | Delta this plan still owns |
|---|---|---|---|
| `claude/harness-fix-1-app-screens` | screen sets run one screen per invocation and reject empty bodies; empty-body check with shell screens; retry a malformed base answer once; output-budget guard; failure-reason logging | Task 3 (content check and retry) | Confirm the empty-body rule is a `lib/verify` check named `content` runnable from `runChecks` and from the engine `verify` step; add it there if it lives only in generation. The `media` check stays Task 3. |
| `claude/harness-fix-2-media` | every image resolves or gets a deliberate fallback surface | Task 3 (media fallback) | Confirm `applyMediaFallback` (or their name) runs on both base and retry paths and in screen sets; add the `media` check and the Review Focus 3 contrast test. |
| `claude/harness-fix-3-brief-wins` | the brief wins tone conflicts; restraint words read as serious tone; live QA flow | Task 5 | None expected. Verify the Intent Card row and the negative case in `proof:intent-engine`. |
| `claude/harness-fix-4-loose-directives` | prompt-only runs get patterns, not a template or editor tokens; live QA flow | Task 4 | Verify `tokensSource: "project"` still wins (Review Focus 5) and that app prompts keep the app frame; add the `"neutral"` archetype only if their change still falls back to `premium-saas` grammar. |
| `claude/harness-fix-5-designnode-arm` | third arm: raw model writing DesignNode, no harness | Task 2 (third arm) | Pairing-aware stats (`V2Pairing`, three tables), single-screen engine runs through the API, `rawFailed` handling (Review Focus 4). |

Unaffected by their work and fully owned here: Tasks 0, 1, 2b, 3b, 4b, 5b, 6, 6b, 7. Task 0 now also waits for their PRs to land after #35 and #36; branch each remaining task from `main` at that point.

**Status from that agent's report, 2026-11-07.** PRs in merge order: #35, #36, #42 (fix 1), #39 (fix 2), #41 (fix 4), #43 (fix 5, after #36); **#40 (fix 3) is held open**: the brief wins on tone and the Intent Card shows it, but a "colorful" brief still gets one accent (`#3B5EFC`), likely because reference-analysis colors outweigh the tone palette in the prompt. That color delta is now Task 5's delta. Their 14-case score: 21 % before, 43 % with all five fixes (5 wins, 7 losses, 2 ties), before two later fixes (cut-off pages retried, which was CC-1; colorful briefs get color, which was CR-1). Their first third-arm number (75 %) was void: a bug counted 10 raw-DesignNode failures as harness wins, which is this plan's Review Focus 4, now fixed on #43. **Blocker:** the judge's OpenAI account has no credits (`429 no credits remaining`); no re-run, no third-arm score, and no judged pick (2b) until it is topped up. Flaky proofs seen: `proof:render-parity` fails under load and passes alone; the `generate` QA flow's "a regenerated tree is scored" check failed once. Run a failed proof alone before calling it red; if it fails alone, it is red.

## Global Constraints

- One PR per task, branched from `main`, opened against `main`. No stacked PRs (handoff rule). Until M2d (`claude/atlas-m2-benchmark`) is merged, branch from it and open the PR only after it lands.
- Every PR: `npm run verify` and `npm run proof:all` pass. `npx tsc --noEmit -p .` before pushing (Vercel type-checks `scripts/`).
- QA each PR on its Vercel test copy: `npm run qa:preview -- <url> render-probe generate`. Previews are manual (`vercel.json` deploys only `main`): create the branch deployment first. Screenshots to `qa-screenshots/<stamp>/`.
- After every task that changes generation or the benchmark, re-run `npm run benchmark:v2 -- <test-copy-url>` and commit the results directory. Record the three win rates in the PR description.
- Model calls are mocked in proofs. Live proofs only with `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` set.
- The judge must not share the generator's family (`MODEL_ROUTE_PAIRWISE_JUDGE`, default `openai/gpt-5`). Never route it to a Claude model.
- Hotspot files are edited in sequence, never in parallel: `lib/canvas/design-tree-prompt.ts`, `lib/canvas/generate-design-core.ts`, `lib/engine/steps/*.ts`.
- Design-system rules hold for any UI touched: `#4B57DB` only accent, no `rounded-xl`, Lucide icons only.
- Ask Nick before changing Vercel or Convex production settings or data. Never promote a preview to production.
- Container restarts kill background jobs: `benchmark:v2` journals to `records.jsonl` and resumes; never start it without the journal path on disk.
- `ENGINE_STEPS` is the checkpoint contract: a step added to it (Task 5b) must run on resumed runs that predate it (`checkpointsFromRun` returns no checkpoint for it, so it executes), and `proof:engine-pipeline` must cover that resume.
- New node types (Task 3b) must render identically on the canvas, in the server renderer and in HTML export (`proof:render-parity` covers all three), and must be rejected by the validator with a reason, never silently dropped, when their spec is malformed.
- Auto-references (Task 4b) come only from `inspirationImages` rows with `curationStatus` approved. Never from other users' uploads.

## Review Focus

1. A reference image that fails to upload (file storage down, 90 s wait expires): the case must be recorded as `error`, never run as a no-reference case and counted as a loss or a win. Pinned in Task 1 step 5.
2. A content retry that also returns an empty body: the result must be the tree with more leaf nodes, never the retry by default, and `v6Debug.contentRetry` must say both failed. Pinned in Task 3 step 10.
3. A `photo:` intent that stays unresolved on a frame's `coverImage` with light text over it: the fallback must set a dark surface and the contrast fix must then darken or lighten the text; white-on-white must not survive. Pinned in Task 3 step 7.
4. The raw DesignNode arm returning JSON that fails validation: the pairing must record `harnessFailed`-style `rawFailed`, not throw and lose the whole case. Pinned in Task 2 step 9.
5. A prompt-only run on a project that already has tokens in design memory: the kit-free prompt must apply only when `tokensSource === "default"`, never override a designer's tokens. Pinned in Task 4 step 4.

---

### Task 0: Land M2 and set the baseline

**Files:**
- Read: `docs/superpowers/plans/2026-11-06-handoff-harness-fixes.md`, `SESSION.md`

**Interfaces:**
- Produces: a `main` that contains `scripts/benchmark-v2.ts`, `app/api/benchmark/{raw,judge}/route.ts`, `lib/verify/*`, `lib/benchmark/v2-stats.ts`, and the committed run `benchmark-results/v2-2026-11-06/`.

- [ ] **Step 1: Confirm PR states**

Check that #33 (M2 parts 1+2) is merged, then that M2c (`claude/atlas-m2-verify-ui`) and M2d (`claude/atlas-m2-benchmark`) have PRs against `main`. Open the missing ones (merge `main` in first; keep both sides of `package.json` script conflicts).

- [ ] **Step 2: Wait for Nick to merge, then verify main**

Run: `git fetch origin main && git checkout main && git pull && npm run proof:benchmark-v2`
Expected: `benchmark-v2 proof passed`

- [ ] **Step 3: Record the baseline in the PR tracker**

Write into `SESSION.md` under "Last updated": `Baseline before harness fixes: 21% harnessed (2/10/2, n=14), CI 4–43%, swap-consistent 86%, judge uncalibrated.`

- [ ] **Step 4: Commit**

```bash
git add SESSION.md
git commit -m "docs(session): record the benchmark v2 baseline before harness fixes"
```

---

### Task 1: References for every case, and "no reference" as a deliberate arm

**Files:**
- Modify: `benchmark-sets.v2.json`
- Create: `benchmark-refs/<category>/` folders (Nick curates the images; the agent wires them)
- Create: `lib/benchmark/v2-cases.ts`
- Modify: `scripts/benchmark-v2.ts` (load through `v2-cases.ts`)
- Modify: `scripts/benchmark-v2-proof.ts`

**Interfaces:**
- Produces: `loadV2Cases(file: string): V2Case[]` and `type V2Case = { id: string; category: string; breakpoint: "desktop" | "mobile"; references: string[]; noReference?: true; prompt: string }`. `loadV2Cases` throws when a case has fewer than 2 references and is not `noReference: true`, or when a referenced file is missing.

**Human step (Nick, before the agent starts):** drop 2 or 3 reference images per category into `benchmark-refs/SM/`, `benchmark-refs/DD/`, `benchmark-refs/CF/`, `benchmark-refs/CC/`, `benchmark-refs/MA/`, `benchmark-refs/AS/` (JPEG or PNG, longest side at least 1200 px, one coherent taste per folder, the way `benchmark-refs/BS-01/` was curated). ED cases reuse `BS-01`. CR-1 keeps its deliberately conflicting pair.

- [ ] **Step 1: Write the failing proof**

Append to `scripts/benchmark-v2-proof.ts`:

```ts
import { loadV2Cases } from "../lib/benchmark/v2-cases";
const loaded = loadV2Cases("benchmark-sets.v2.json");
assert.ok(loaded.length >= 14);
for (const entry of loaded) {
  assert.ok(entry.references.length >= 2 || entry.noReference === true, `${entry.id} has no references and is not marked noReference`);
  for (const file of entry.references) assert.ok(existsSync(file), `${entry.id}: ${file} missing`);
}
assert.ok(loaded.filter((c) => c.noReference).length >= 2, "at least two deliberate no-reference cases");
assert.throws(() => loadV2Cases("scripts/fixtures/v2-cases-missing-ref.json"), /fewer than 2 references/);
console.log(`[proof] 3. ${loaded.length} cases: every case has 2+ references or is a deliberate no-reference case`);
```

Create `scripts/fixtures/v2-cases-missing-ref.json` with one case that has `"references": []` and no `noReference`.

- [ ] **Step 2: Run it to make sure it fails**

Run: `npm run proof:benchmark-v2`
Expected: FAIL with `Cannot find module '../lib/benchmark/v2-cases'`

- [ ] **Step 3: Implement `loadV2Cases(file: string): V2Case[]` in `lib/benchmark/v2-cases.ts`**

Read the JSON, validate each case, resolve reference paths relative to the repo root, throw `Error("<id>: fewer than 2 references (mark noReference: true to run prompt-only)")` or `Error("<id>: reference <path> missing")`.

- [ ] **Step 4: Edit `benchmark-sets.v2.json`**

Give every case its folder's files. Mark exactly these as `"noReference": true` with `"references": []`: `SM-2` and `CF-2` (one marketing, one app). Add two new cases so the no-reference arm is not only those two: `ED-3` (editorial, no reference, prompt: "A landing page for a photography book publisher: one large image per section, captions, a quiet order button.") and `DD-3` (dense-dashboard, references from `benchmark-refs/DD/`, prompt: "A support-team dashboard: open tickets by priority, response-time chart, agents online, a queue table.").

- [ ] **Step 5: Make an upload failure an error, not a silent no-reference run**

In `scripts/benchmark-v2.ts` `runCase`, after the `waitForFunction` for uploaded images, read the uploaded URLs:

```ts
const uploaded = await session.page.$$eval('[data-canvas-surface="true"] img', (imgs) => imgs.map((img) => (img as HTMLImageElement).src));
const remote = uploaded.filter((src) => /^https?:\/\//.test(src));
if (remote.length < entry.references.length) return fail(`references: ${remote.length}/${entry.references.length} uploaded`);
```

Wrap the `waitForFunction` in try/catch that returns `fail("references: upload timed out")`.

- [ ] **Step 6: Replace the inline case loader**

In `scripts/benchmark-v2.ts` replace the `allCases` JSON parse with `loadV2Cases("benchmark-sets.v2.json")` and the local `V2Case` type with the import.

- [ ] **Step 7: Run the proof and the dry run**

Run: `npm run proof:benchmark-v2 && npm run benchmark:v2 -- --dry-run`
Expected: `benchmark-v2 proof passed` and `benchmark v2 dry run passed`

- [ ] **Step 8: Commit**

```bash
git add benchmark-sets.v2.json benchmark-refs lib/benchmark/v2-cases.ts scripts/benchmark-v2.ts scripts/benchmark-v2-proof.ts scripts/fixtures/v2-cases-missing-ref.json
git commit -m "feat(benchmark): references for every v2 case; no-reference is a deliberate arm"
```

---

### Task 2: Third arm, raw DesignNode, and single-screen engine runs

**Files:**
- Modify: `app/api/benchmark/raw/route.ts`
- Create: `lib/benchmark/raw-designnode.ts`
- Modify: `app/api/benchmark/judge/route.ts`
- Modify: `lib/benchmark/v2-stats.ts`
- Modify: `scripts/benchmark-v2.ts`
- Modify: `scripts/qa/editor.ts`
- Modify: `scripts/benchmark-v2-proof.ts`
- Create: `scripts/raw-designnode-proof.ts`, add `proof:raw-designnode` to `package.json`

**Interfaces:**
- Consumes: `buildDesignTreePromptParts(tokens, prompt, siteName, options).prefix` (`lib/canvas/design-tree-prompt.ts`), `parseDesignNodeResponse(raw, finishReason)` (`lib/canvas/generate-design-core.ts`), `validateAndNormalizeDesignTree(tree)`, `resolveDesignMediaUrls(tree)`, `defaultDesignTokens()`.
- Produces:
  - `buildRawDesignNodePrompt(prompt: string, breakpoint: "desktop" | "mobile"): string` in `lib/benchmark/raw-designnode.ts`: the schema prefix plus `## Creative Brief\n"<prompt>"\n\nReturn ONLY the root DesignNode JSON object for this brief.` Nothing else: no tokens section, no directives, no knobs, no archetype grammar.
  - `POST /api/benchmark/raw` body `{ prompt, references?, breakpoint?, format?: "html" | "designnode" }`; `format: "designnode"` returns `{ ok: true, tree, model, ms }` or `{ ok: false, error }`.
  - `POST /api/benchmark/judge` body `{ caseId, set, category, prompt, references?, breakpoint?, candidates: [JudgeCandidateBody, JudgeCandidateBody] }` with `type JudgeCandidateBody = { id: "harnessed" | "rawHtml" | "rawTree"; html?: string; tree?: unknown }`. The legacy `{ rawHtml, harnessedTree }` body still works and means `[{id:"harnessed", tree}, {id:"rawHtml", html}]`. Pair id: `${set}:${caseId}:${a.id}-vs-${b.id}`.
  - `type V2Pairing = "harness-vs-html" | "harness-vs-tree" | "tree-vs-html"`; `V2CaseResult` gains `pairing: V2Pairing` and `outcome` becomes `"a" | "b" | "tie"` (A is the first id in the pairing name); `v2ReportByPairing(results: V2CaseResult[]): Record<V2Pairing, V2Report>`.
  - `startEngineRun(session, body: EngineRunRequestBody)` and `waitForRun(session, runId, projectId, timeoutMs)` in `scripts/qa/editor.ts`; `generateFromPrompt` keeps its signature and calls `waitForRun`.

- [ ] **Step 1: Write the failing proof for the prompt**

`scripts/raw-designnode-proof.ts`:

```ts
import assert from "node:assert/strict";
import { buildRawDesignNodePrompt } from "../lib/benchmark/raw-designnode";
const text = buildRawDesignNodePrompt("A checkout page for a specialty coffee shop", "desktop");
assert.ok(text.includes("## DesignNode Schema"), "carries the schema");
assert.ok(text.includes('"A checkout page for a specialty coffee shop"'), "carries the brief");
for (const banned of ["## Design Tokens", "HARD CONSTRAINTS", "## Intent Profile", "Design Knobs", "#4B57DB"]) assert.ok(!text.includes(banned), `must not carry ${banned}`);
console.log("raw-designnode proof passed");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx tsx scripts/raw-designnode-proof.ts`
Expected: FAIL with `Cannot find module`

- [ ] **Step 3: Implement `buildRawDesignNodePrompt` in `lib/benchmark/raw-designnode.ts`**

Call `buildDesignTreePromptParts(defaultDesignTokens(), prompt, "Untitled", { breakpoint })` and return `prefix` plus the brief suffix from the Interfaces block. If the prefix contains `#4B57DB` (the 4A accent mapping is in the suffix today, so it should not), strip that line.

- [ ] **Step 4: Run the proof**

Run: `npx tsx scripts/raw-designnode-proof.ts`
Expected: `raw-designnode proof passed`

- [ ] **Step 5: Add `format: "designnode"` to the raw route**

In `app/api/benchmark/raw/route.ts`: when `format === "designnode"`, call the model with `buildRawDesignNodePrompt` as the single user text (plus the reference image blocks as today), `maxTokens: 16_000`, `temperature: 0.7`, step `"benchmark.raw-designnode"`; then `parseDesignNodeResponse(answer, finishReason)`, `validateAndNormalizeDesignTree`, `resolveDesignMediaUrls`. Return `{ ok: false, error: "raw DesignNode failed validation: <reason>" }` on failure.

- [ ] **Step 6: Generalize the judge route to two candidates**

Render each candidate: `html` through `renderDocument({ html: stripScripts(html), fontFamilies: [], viewport })`, `tree` through `renderDesignTree(validated.tree, viewport)`. Keep the legacy body mapping. File the pair with `aSource`/`bSource` set to the candidate ids and the new pair id.

- [ ] **Step 7: Write the failing stats proof**

In `scripts/benchmark-v2-proof.ts` replace the results fixture with pairing-aware results and assert:

```ts
const byPairing = v2ReportByPairing(results);
assert.equal(byPairing["harness-vs-html"].overall.n, 10);
assert.equal(byPairing["harness-vs-tree"].overall.n, 10);
assert.equal(byPairing["tree-vs-html"].overall.n, 10);
assert.equal(byPairing["harness-vs-html"].overall.winRate, 0.7);
```

Run: `npm run proof:benchmark-v2`
Expected: FAIL with `v2ReportByPairing is not a function`

- [ ] **Step 8: Implement the stats change in `lib/benchmark/v2-stats.ts`**

Add `V2Pairing`, change `outcome` to `"a" | "b" | "tie"` (score: a = 1, tie = 0.5, b = 0), rename the `WinRate` fields `harnessed`/`raw` to `a`/`b`, and add `v2ReportByPairing`. Update `scripts/benchmark-v2-proof.ts` assertions that used `harnessed`/`raw`.

- [ ] **Step 9: Run three pairings per case in `scripts/benchmark-v2.ts`**

In `runCase`: after the harnessed tree, call `/api/benchmark/raw` twice (`format: "html"`, `format: "designnode"`). A raw DesignNode failure is recorded as `rawFailed: string` on the `tree-vs-html` and `harness-vs-tree` records with `outcome: "a"` for `harness-vs-tree` and `outcome: "b"` for `tree-vs-html` (the failing arm loses, as `harnessFailed` already does), and the case continues. Judge the three pairings, save `${id}-rawTree.jpg` and `${id}-rawTree.json`. `records.jsonl` gets one line per pairing (`caseId` plus `pairing`); resume logic keys on `caseId + pairing`. `writeReport` prints one table per pairing, in this order: `harness-vs-html` (the headline), `harness-vs-tree` (harness value at equal format), `tree-vs-html` (format cost).

- [ ] **Step 10: Start the harnessed run through the API with `mode: "screen"`**

In `scripts/qa/editor.ts` add `startEngineRun(session, body)` (POST `/api/engine/runs` through `session.apiFetch`, returns `{ runId, projectId }`) and extract the polling loop from `generateFromPrompt` into `waitForRun`. In `scripts/benchmark-v2.ts` call `startEngineRun(session, { projectId, prompt: entry.prompt, mode: "screen", target: "benchmark", breakpoint: entry.breakpoint, references: remote.map((url, i) => ({ id: `ref-${i + 1}`, url, weight: "default" })) })` where `projectId` comes from `createProject`, then `waitForRun`. Keep `generateFromPrompt` for `qa:preview`.

- [ ] **Step 11: Dry run and proofs**

Run: `npm run proof:benchmark-v2 && npm run proof:raw-designnode && npm run benchmark:v2 -- --dry-run && npm run proof:judge-contract`
Expected: all pass; the dry run writes three tables.

- [ ] **Step 12: Live run on the test copy and commit results**

Run: `npm run benchmark:v2 -- <test-copy-url> --workers 2`
Expected: `benchmark-results/v2-<date>/report.md` with three win rates. Record them in the PR.

- [ ] **Step 13: Commit**

```bash
git add app/api/benchmark lib/benchmark scripts/benchmark-v2.ts scripts/qa/editor.ts scripts/benchmark-v2-proof.ts scripts/raw-designnode-proof.ts package.json benchmark-results
git commit -m "feat(benchmark): third arm, raw DesignNode without the harness; single-screen engine runs"
```

---

### Task 2b: Judged pick between the harness's own variants, and loop evidence per case

**Files:**
- Create: `lib/verify/pick.ts`
- Modify: `lib/engine/steps/verify.ts`, `lib/engine/types.ts` (`VerifyCheckpoint`), `lib/engine/pipeline.ts` (`buildRunResult` carries `v6Debug` and `pick`)
- Modify: `scripts/benchmark-v2.ts` (save `${id}-harnessed.debug.json`; report columns)
- Create: `scripts/variant-pick-proof.ts`, add `proof:variant-pick`

**Interfaces:**
- Consumes: `compare(a, b, ctx, complete?)` from `lib/verify/judge.ts`, `hasModelKeyFor("pairwiseJudge")` from `lib/ai/model-router.ts`, `tryRenderDesignTree(tree, viewport)`.
- Produces:
  - `pickBestVariant(args: { variants: Array<{ name: string; tree: DesignNode }>; prompt: string; references: Array<{ url: string; label?: string }>; viewportWidth: number; generatorModel: string; deadlineAtMs?: number; render?; judge? }): Promise<{ index: number; verdict: JudgeVerdict | null; reason: "judged" | "single" | "no-judge" | "no-render" | "deadline" }>`. With two or more variants, a judge key and at least 60 s left, it renders each and judges base against pushed; the winner moves to index 0. Ties keep the base.
  - `VerifyCheckpoint` gains `pick?: { index: number; reason: string; confidence?: number }`; `buildRunResult` reorders `variants` so the pick is first and copies `v6Debug` (including `visualLoop`) into `result`.
  - Benchmark records gain `loopRounds: number`, `loopStopped: string`, `pick: string`.

- [ ] **Step 1: Write the failing proof**

`scripts/variant-pick-proof.ts` with a mocked `render` (returns a 1×1 PNG and empty nodes) and a mocked `judge` that prefers the candidate whose id is `"pushed"`:

```ts
const picked = await pickBestVariant({ variants: [{ name: "base", tree: base }, { name: "pushed", tree: pushed }], prompt: "p", references: [], viewportWidth: 1440, generatorModel: "anthropic/claude-sonnet-4-6", render, judge });
assert.equal(picked.index, 1); assert.equal(picked.reason, "judged");
const single = await pickBestVariant({ variants: [{ name: "base", tree: base }], prompt: "p", references: [], viewportWidth: 1440, generatorModel: "anthropic/claude-sonnet-4-6", render, judge });
assert.deepEqual([single.index, single.reason], [0, "single"]);
const late = await pickBestVariant({ ...twoVariants, deadlineAtMs: Date.now() + 10_000 });
assert.deepEqual([late.index, late.reason], [0, "deadline"]);
const tie = await pickBestVariant({ ...twoVariants, judge: tieJudge });
assert.equal(tie.index, 0, "ties keep the base");
```

- [ ] **Step 2: Run it to make sure it fails, implement `pickBestVariant`, run again**

Run: `npx tsx scripts/variant-pick-proof.ts`
Expected: FAIL with `Cannot find module`, then `variant-pick proof passed`

- [ ] **Step 3: Call it from the engine verify step**

For `generated.kind === "screen"` with ≥ 2 variants: render with `tryRenderDesignTree`, judge, reorder in the checkpoint, set `pick`. Extend `scripts/engine-pipeline-proof.ts`: with a mocked judge that prefers `pushed`, `result.variants[0].name === "pushed"` and `result.pick.reason === "judged"`.

- [ ] **Step 4: Save the debug record per benchmark case and add the columns**

`scripts/benchmark-v2.ts`: write `${id}-harnessed.debug.json` from `payload.v6Debug` and `payload.pick`; the per-case table gets `loop` (`<rounds>/<stopped>`) and `pick` columns. If `visualLoop` is missing on every case, the run prints `WARNING: visual loop v3 did not run (pairwise judge key?)`.

- [ ] **Step 5: Live run, commit**

Run: `npm run proof:variant-pick && npm run proof:engine-pipeline && npm run benchmark:v2 -- <test-copy-url>`
Expected: every case has a `loop` cell with rounds ≥ 1 and a `pick` cell.

```bash
git add lib/verify/pick.ts lib/engine scripts/variant-pick-proof.ts scripts/engine-pipeline-proof.ts scripts/benchmark-v2.ts package.json benchmark-results
git commit -m "feat(verify): judged pick between variants; loop rounds and pick recorded per benchmark case"
```

---

### Task 3: Content and media checks, media fallback, one content retry

**Files:**
- Create: `lib/verify/checks/content.ts`, `lib/verify/checks/media.ts`
- Modify: `lib/verify/types.ts` (`CheckId` gains `"content" | "media"`), `lib/verify/scan.ts` (`CHECKS`)
- Modify: `lib/canvas/design-media-resolver.ts`
- Modify: `lib/canvas/generate-design-core.ts` (after `resolveDesignMediaUrls`, both base and retry paths)
- Modify: `lib/canvas/generate-screen-set-core.ts` (`generateAppScreenSet`, where each screen's validated tree is accepted)
- Modify: `lib/engine/steps/verify.ts`
- Modify: `scripts/verify-checks-proof.ts`
- Create: `scripts/content-retry-proof.ts`, add `proof:content-retry` to `package.json`

**Interfaces:**
- Consumes: `indexTree(tree)` (`lib/verify/tree.ts`), `runChecks(ctx, only?)` and `applyFixes(tree, issues)` (`lib/verify/scan.ts`), `DesignSystemTokens`.
- Produces:
  - `contentCheck: DesignCheck` (id `"content"`, needs `"tree"`). Leaf = `text | image | button` with non-empty `content.text` / `content.src` / `content.label`. Issues: `content:<rootId>:body` (error, "The page has no content below its first section.") when leaves outside the root's first child number fewer than 6; `content:<sectionId>:empty` (error, "Section “<name>” has no content.") for each root child with zero leaves.
  - `mediaCheck: DesignCheck` (id `"media"`, needs `"tree"`). `media:<id>:missing` (error, "Image has no source.") for image nodes whose `content.src` is empty or still starts with `photo:`; `media:<id>:cover` (error, "Cover image did not resolve.") for frames whose `style.coverImage` starts with `photo:`.
  - `applyMediaFallback(tree: DesignNode, tokens: DesignSystemTokens): DesignNode` in `design-media-resolver.ts`: image nodes without `src` become `{ ...node, type: "frame", content: undefined, style: { ...style, background: tokens.colors.secondary }, children: [] }` keeping id, name, width and height; frames with an unresolved `coverImage` drop it and set `style.background = tokens.colors.secondary`. Pure; returns a new tree.
  - `GenerateV6DesignVariantsInput` is unchanged; `V6GenerationDebug` gains `contentRetry?: { attempted: boolean; baseLeaves: number; retryLeaves?: number; kept: "base" | "retry" }`.
  - `VerifyCheckpoint` is unchanged; `verify` adds `content`/`media` issue messages to `warnings` and throws `Error("Verification failed: every tree is empty")` when every tree has a `content:*:body` error.

- [ ] **Step 1: Write the failing check proofs**

In `scripts/verify-checks-proof.ts` add a fixture `emptyScreen`: a root with a header frame (two text leaves) and a second frame "Body" with no leaves; and `brokenMedia`: an image with `content.src: "photo:latte art"` and a frame with `style.coverImage: "photo:cafe"`. Assert:

```ts
assert.deepEqual(ids(runChecks({ tree: emptyScreen, breakpoint: "desktop" }, ["content"])), ["content:page:body", "content:body:empty"]);
assert.deepEqual(ids(runChecks({ tree: brokenMedia, breakpoint: "desktop" }, ["media"])), ["media:hero-img:missing", "media:hero:cover"]);
assert.deepEqual(runChecks({ tree: desktopScreen, breakpoint: "desktop" }, ["content", "media"]).issues, [], "the seeded screen is full and resolved");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npm run proof:verify-checks`
Expected: FAIL (type error on `"content"` not in `CheckId`, or empty issue list)

- [ ] **Step 3: Implement `contentCheck` and `mediaCheck`, register them in `CHECKS`, extend `CheckId`**

- [ ] **Step 4: Run the proof**

Run: `npm run proof:verify-checks`
Expected: PASS, including the existing steps 1 to 4.

- [ ] **Step 5: Write the failing fallback proof**

In `scripts/verify-checks-proof.ts`:

```ts
const fallen = applyMediaFallback(brokenMedia, tokens);
assert.equal(runChecks({ tree: fallen, breakpoint: "desktop" }, ["media"]).issues.length, 0);
assert.equal(findDesignNodeById(fallen, "hero-img")!.type, "frame");
assert.equal(findDesignNodeById(fallen, "hero")!.style.coverImage, undefined);
assert.equal(findDesignNodeById(fallen, "hero")!.style.background, tokens.colors.secondary);
```

- [ ] **Step 6: Run it to make sure it fails, implement `applyMediaFallback`, run again**

Run: `npm run proof:verify-checks`
Expected: FAIL with `applyMediaFallback is not exported`, then PASS.

- [ ] **Step 7: Pin the contrast behaviour over a fallback surface**

Add to the fixture a white (`#FFFFFF`) text child inside `hero` over the (now) dark fallback, and a `#1A1A1A` text child inside a frame whose `coverImage` resolved. Assert that after `applyMediaFallback` then `applyFixes(tree, runChecks(...,["contrast"]).issues)` no `contrast:*` issue remains and the white text is still white (dark surface, no fix needed) while a `#F5F5F5` text over `tokens.colors.secondary` with `secondary: "#F0F0F0"` in a second tokens fixture gets darkened. This is Review Focus 3.

- [ ] **Step 8: Hook the fallback and content check into generation**

In `lib/canvas/generate-design-core.ts`, right after each `resolveDesignMediaUrls` (base and taste-retry paths): `tree = applyMediaFallback(tree, tokens)`. After the base tree is resolved and before the taste gate: run `runChecks({ tree: baseTree, breakpoint }, ["content"])`. If it has a `content:*:body` error and `deadlineAtMs - Date.now() >= TASTE_RETRY_MIN_REMAINING_MS`, make one more `tracedCompletion("design.content-retry", { ...baseParams, messages: [...baseParams.messages, { role: "user", content: "The previous attempt returned a page with no body content below the header. Return the complete page with every section the brief asks for." }] })`, parse, validate, resolve, fall back, and keep the tree with more leaves. Record `v6Debug.contentRetry`.

- [ ] **Step 9: Same for screen sets**

In `generateAppScreenSet`, where a screen's validated tree is accepted: apply the fallback; a screen with a `content:*:body` error is not accepted, it is listed in `missingScreenIds` with reason `"empty"` (no retry inside sets; the budget is per set).

- [ ] **Step 10: Write the failing retry proof**

`scripts/content-retry-proof.ts` runs `generateV6DesignVariants` with a mocked router (the repo's existing pattern in `scripts/visual-loop-v2-proof.ts`) whose first answer is a header-only tree and whose second answer is (a) a full tree, then (b) another header-only tree. Assert for (a): `variants[0].pageTree` has ≥ 6 leaves and `v6Debug.contentRetry.kept === "retry"`; for (b): `kept === "base"` or `"retry"` by leaf count, `attempted === true`, and the result is still `ok: true` (an empty page is reported through `verify`, not thrown here). This is Review Focus 2.

- [ ] **Step 11: Run it to make sure it fails, implement, run again**

Run: `npx tsx scripts/content-retry-proof.ts`
Expected: FAIL, then `content-retry proof passed`

- [ ] **Step 12: Extend the engine verify step**

Run `runChecks(..., ["content", "media"])` per tree, push messages to `warnings`, throw when every tree has a `content:*:body` error. Extend `scripts/engine-pipeline-proof.ts` with one injected empty tree among two to assert the warning text and `treeCount`.

- [ ] **Step 13: Reproduce CC-1 and re-run**

Run: `npm run benchmark:v2 -- <test-copy-url> --cases CC-1,CR-1 --merge benchmark-results/v2-<task-2-date>/report.json`
Expected: `CC-1-harnessed.jpg` has a body; `CR-1-harnessed.jpg` has no broken image placeholder. Then the full run.

- [ ] **Step 14: Commit**

```bash
git add lib/verify lib/canvas/design-media-resolver.ts lib/canvas/generate-design-core.ts lib/canvas/generate-screen-set-core.ts lib/engine/steps/verify.ts scripts/verify-checks-proof.ts scripts/content-retry-proof.ts scripts/engine-pipeline-proof.ts package.json benchmark-results
git commit -m "feat(verify): content and media checks; media fallback and one content retry in generation"
```

---

### Task 3b: `chart` and `table` nodes (M3 4.4 and 4.8 pulled forward, declarative, not SVG escape hatches)

**Files:**
- Modify: `lib/canvas/design-node.ts` (`DesignNodeType`, `content.chart`, `content.table`)
- Create: `lib/canvas/chart-svg.ts`, `lib/canvas/table-html.ts`
- Modify: `lib/canvas/design-tree-validator.ts`, `lib/canvas/design-tree-prompt.ts` (schema section and the "5 types" mental model become 7), `lib/canvas/design-node-to-html.ts`, `app/canvas-v1/components/ComposeDocumentViewV6.tsx`, `app/canvas-v1/components/inspector/DesignNodeInspector.tsx`
- Modify: `scripts/render-parity-proof.ts`, `scripts/design-node-taste-proof.ts`
- Create: `scripts/chart-table-proof.ts`, add `proof:chart-table`

**Interfaces:**
- Produces:
  - `DesignNodeType` gains `"chart" | "table"`.
  - `content.chart?: { kind: "line" | "bar" | "area" | "donut"; series: Array<{ name: string; values: number[]; color?: string }>; labels?: string[]; valueFormat?: "number" | "currency" | "percent" }` (at most 4 series, 60 points each).
  - `content.table?: { columns: Array<{ key: string; label: string; align?: "left" | "right"; width?: number }>; rows: Array<Record<string, string | number>>; status?: { key: string; map: Record<string, "success" | "warning" | "danger" | "info"> } }` (at most 8 columns, 50 rows).
  - `renderChartSvg(chart: ChartContent, box: { width: number; height: number }, palette: { accent: string; text: string; textMuted: string; border: string }): string` in `chart-svg.ts`: deterministic inline SVG, no fonts beyond the node's, no randomness. `renderTableHtml(table: TableContent, style: DesignNodeStyle, palette): string` in `table-html.ts`: semantic `<table>` with `data-node-id` on the table element only.
  - Validator: a `chart` without `content.chart` or over the caps fails with reason `"chart: <field>"`; same for `table`. Normalization clamps nothing silently.
  - Prompt: the schema section lists both types with one compact example each, and the app frame (`buildFrameForArchetype` for app archetypes) says "Use `table` for lists of records and `chart` for trends; never draw charts out of frames."
  - Canvas and HTML export both render the SVG string for `chart` and the table HTML for `table`; the inspector shows a read-only summary (series count, rows) plus the normal style sections. Editing the data lives in 4.8, not here.

- [ ] **Step 1: Write the failing proof**

`scripts/chart-table-proof.ts`: a fixture tree with one `chart` (two series, 12 points) and one `table` (5 columns, 6 rows, a status column). Assert the validator accepts it; a chart with 5 series is rejected with `/chart: series/`; `renderChartSvg` output is byte-identical across two calls and contains `<svg` and exactly 2 `<path` or `<rect` groups; `renderTableHtml` contains 6 `<tr` in `<tbody>`; `designNodeToHtml(tree)` contains both; `tryRenderDesignTree(tree)` (skip without Chromium) returns a box for both nodes with height > 0.

- [ ] **Step 2: Run it to make sure it fails, implement the types, validator and renderers, run again**

Run: `npx tsx scripts/chart-table-proof.ts`
Expected: FAIL on type errors, then `chart-table proof passed`

- [ ] **Step 3: Extend `proof:render-parity` with the fixture**

Run: `npm run proof:render-parity`
Expected: canvas-equivalent HTML and the server render stay within the pixel-diff threshold on the chart and table fixture.

- [ ] **Step 4: Teach the prompt and the validator proofs**

Update the schema and mental-model text, then run `npm run proof:design-node-taste && npm run proof:app-ui-capability` to show app prompts mention `table` and `chart` and the validator proof still passes.

- [ ] **Step 5: Live re-run the dense cases, then everything**

Run: `npm run benchmark:v2 -- <test-copy-url> --cases DD-1,DD-2,DD-3,SM-2,CC-2 --merge benchmark-results/v2-<task-3-date>/report.json`
Expected: `DD-*-harnessed.jpg` show a drawn chart and a real table, no empty gray boxes.

- [ ] **Step 6: Commit**

```bash
git add lib/canvas app/canvas-v1 scripts/chart-table-proof.ts scripts/render-parity-proof.ts scripts/design-node-taste-proof.ts package.json benchmark-results
git commit -m "feat(design-node): chart and table nodes rendered on canvas, server and export"
```

---

### Task 4: Prompt-only runs stop defaulting to the Studio OS kit

**Files:**
- Modify: `lib/canvas/design-tree-prompt.ts` (`buildDesignTreePromptParts` options, suffix tokens section, `resolveEffectiveArchetype`)
- Modify: `lib/canvas/generate-design-core.ts` (`GenerateV6DesignVariantsInput.tokensSource`, pass through), `lib/canvas/generate-screen-set-core.ts` (same)
- Modify: `lib/engine/steps/generate.ts` (pass `tokensSource: taste.sources.designTokens`)
- Modify: `scripts/taste-compile-proof.ts` or create `scripts/kit-free-prompt-proof.ts` (add `proof:kit-free-prompt`)

**Interfaces:**
- Produces:
  - `buildDesignTreePromptParts(..., options?: { ...; tokensSource?: "request" | "project" | "derived" | "default"; hasReferences?: boolean })`. When `tokensSource === "default"` and `hasReferences === false`, the suffix's `## Design Tokens` block is replaced by `## Design Tokens\nNone were set. Choose a background, surface, text and accent (hexes) and a heading and body font that fit this brief's domain, audience and tone, and put them on the root frame's style. Do not default to a violet-blue accent or an off-white page.` and the 4A accent mapping is omitted.
  - `resolveEffectiveArchetype(args: { tasteArchetype?; intentProfile?; prompt?; breakpoint?; hasReferences?: boolean })` returns `"neutral"` instead of `"premium-saas"` when there is no taste archetype, no app output type, and `hasReferences === false` (undefined keeps today's fallback); `getDesignArchetypeGrammar("neutral")` returns `""` and `usesPremiumSaasProductGrammar("neutral")` is false.
  - `GenerateV6DesignVariantsInput.tokensSource?: "request" | "project" | "derived" | "default"`.

- [ ] **Step 1: Write the failing proof**

`scripts/kit-free-prompt-proof.ts`:

```ts
import assert from "node:assert/strict";
import { buildDesignTreePromptParts, resolveEffectiveArchetype } from "../lib/canvas/design-tree-prompt";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
const prompt = "A checkout page for a specialty coffee shop: cart summary, shipping address, delivery options and payment.";
const kitFree = buildDesignTreePromptParts(defaultDesignTokens(), prompt, "Grounds", { tokensSource: "default", hasReferences: false });
assert.ok(!kitFree.suffix.includes("#4B57DB"), "no kit accent");
assert.ok(!kitFree.suffix.includes("#FAFAF8"), "no kit background");
assert.ok(kitFree.suffix.includes("fit this brief's domain"), "asks for a domain palette");
assert.ok(!kitFree.suffix.includes("PRODUCT PRIMITIVE ACCENT"), "no 4A mapping");
assert.equal(resolveEffectiveArchetype({ prompt, hasReferences: false }), "neutral");
const projectTokens = buildDesignTreePromptParts({ ...defaultDesignTokens(), colors: { ...defaultDesignTokens().colors, accent: "#C0392B" } }, prompt, "Grounds", { tokensSource: "project", hasReferences: false });
assert.ok(projectTokens.suffix.includes("accent: #C0392B"), "designer tokens still win");
const withRefs = buildDesignTreePromptParts(defaultDesignTokens(), prompt, "Grounds", { tokensSource: "default", hasReferences: true });
assert.ok(withRefs.suffix.includes("## Design Tokens\n- background"), "unchanged when references exist");
console.log("kit-free-prompt proof passed");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx tsx scripts/kit-free-prompt-proof.ts`
Expected: FAIL on `no kit accent`

- [ ] **Step 3: Implement the options, the suffix branch and the `"neutral"` archetype**

- [ ] **Step 4: Run the proof, then `proof:taste-compile` and `proof:app-ui-capability` for regression**

Run: `npx tsx scripts/kit-free-prompt-proof.ts && npm run proof:taste-compile && npm run proof:app-ui-capability && npm run proof:intent-routing`
Expected: all pass (legacy profiles still produce byte-identical directive text; app prompts still get the app frame). This pins Review Focus 5 (`tokensSource: "project"` keeps designer tokens).

- [ ] **Step 5: Thread `tokensSource` and `hasReferences` from the engine**

`lib/engine/steps/generate.ts`: `tokensSource: taste.sources.designTokens`, `hasReferences: referenceUrls.length > 0` into `common`; both cores pass them to the prompt builders (including `buildDesignTreeSectionPrompt` callers that take tokens, so section repairs stay kit-free).

- [ ] **Step 6: Live re-run, no-reference cases first**

Run: `npm run benchmark:v2 -- <test-copy-url> --cases SM-2,CF-2,ED-3 --merge benchmark-results/v2-<task-3-date>/report.json`
Expected: the three harnessed screenshots use no violet-blue accent. Then the full run.

- [ ] **Step 7: Commit**

```bash
git add lib/canvas/design-tree-prompt.ts lib/canvas/generate-design-core.ts lib/canvas/generate-screen-set-core.ts lib/engine/steps/generate.ts scripts/kit-free-prompt-proof.ts package.json benchmark-results
git commit -m "feat(generation): prompt-only runs choose a domain palette instead of the Studio OS kit"
```

---

### Task 4b: Auto-references from the curated inspiration library

**Files:**
- Modify: `convex/schema.ts` (`inspirationImages.embedding` with a `vectorIndex("by_embedding", { vectorField: "embedding", dimensions: <what generateEmbedding returns>, filterFields: ["curationStatus"] })`)
- Create: `convex/inspirationSearch.ts` (`searchForBrief` action, service secret), `convex/inspirationEmbed.ts` (backfill action)
- Modify: `lib/engine/types.ts` (`EngineInput.autoReferences?: boolean`, `ResolvedAsset.origin: "user" | "library"`), `lib/engine/deps.ts` (`findLibraryReferences`), `lib/engine/steps/resolveAssets.ts`, `lib/engine/request.ts`
- Modify: `lib/intent/brief.ts` (`constraints` gets "References picked from the library: <titles>"), `app/canvas-v1/components/intent/IntentCard.tsx` (row "From the library")
- Modify: `scripts/benchmark-v2.ts` (column `refs: user|library|none`), `scripts/engine-pipeline-proof.ts`
- Create: `scripts/auto-references-proof.ts`, add `proof:auto-references`

**Interfaces:**
- Consumes: `generateEmbedding(text)` and `buildEmbeddingText(fields)` (`lib/ai/embeddings.ts`), `inspirationImages` rows (`imageUrl`, `title`, `tags`, `colors`, `mood`, `style`, `curationStatus`, `scoreOverall`).
- Produces:
  - `searchForBrief(args: { serviceSecret: string; text: string; outputType: string; limit: number }): Promise<Array<{ id: string; imageUrl: string; title?: string; mood?: string; score: number }>>`: embeds `text`, vector-searches approved rows, returns the top `limit` after dropping any two whose `mood` differ from the brief's tone words (reuse `detectPromptToneConflict` lexicon from Task 5; Task 4b runs after Task 5 lands or inlines the lexicon). Deterministic for the same inputs.
  - `EngineDeps.findLibraryReferences(args: { prompt: string; outputType?: string; limit: number }): Promise<EngineReference[]>`; the Convex implementation calls `searchForBrief`; the memory implementation returns `[]`.
  - `resolveAssets`: when `input.references` is empty and `input.autoReferences !== false`, call `findLibraryReferences({ prompt, limit: 3 })`; each becomes a `ResolvedAsset` with `weight: "default"`, `origin: "library"`, `annotation: "library"`. Progress detail: `"3 reference(s) from the library"`.
  - `parseEngineInput` reads `autoReferences` (default true). The editor sends `autoReferences: true`; the benchmark sends it as the case says (`noReference` cases send true, so "no user reference" is what the arm means from now on; a `--no-library` flag sends false for the ablation).

- [ ] **Step 1: Write the failing proof**

`scripts/auto-references-proof.ts` runs the pipeline with the memory store and a mocked `findLibraryReferences` returning 3 assets. Assert: `checkpoints.resolveAssets.assets` has 3 with `origin: "library"`; `checkpoints.buildBrief.brief.constraints` includes "References picked from the library"; with `autoReferences: false` the assets are `[]`; with one user reference the library is not consulted (mock throws if called).

- [ ] **Step 2: Run it to make sure it fails, implement, run again**

Run: `npx tsx scripts/auto-references-proof.ts`
Expected: FAIL, then `auto-references proof passed`

- [ ] **Step 3: Backfill embeddings**

`convex/inspirationEmbed.ts` `backfill` action embeds approved rows without `embedding` in batches of 50 using `buildEmbeddingText({ title, tags, colors, mood, style })`. Human step: Nick runs it once against dev (`npx convex run inspirationEmbed:backfill`) and tells you the count. Assert in the PR description: count embedded, count approved.

- [ ] **Step 4: Intent Card and benchmark column**

The Intent Card shows "From the library: <3 titles>" as a row, not a question. Benchmark records carry `refs`.

- [ ] **Step 5: Live run twice: with the library and the ablation**

Run: `npm run benchmark:v2 -- <test-copy-url>` then `npm run benchmark:v2 -- <test-copy-url> --no-library --cases <noReference ids>`
Expected: the report shows the no-user-reference cases with and without the library side by side.

- [ ] **Step 6: Commit**

```bash
git add convex lib/engine lib/intent/brief.ts app/canvas-v1/components/intent/IntentCard.tsx scripts/auto-references-proof.ts scripts/engine-pipeline-proof.ts scripts/benchmark-v2.ts package.json benchmark-results
git commit -m "feat(engine): auto-references from the curated library when the user gives none"
```

---

### Task 5: The brief wins tone conflicts with references

**Files:**
- Modify: `lib/intent/conflicts.ts`
- Modify: `lib/intent/brief.ts` (`buildDesignBrief`, `briefToDirectives`)
- Modify: `scripts/intent-engine-proof.ts`

**Interfaces:**
- Consumes: `ReferencePerception.qualities: Array<{ dimension: string; label: string; confidence: number }>` (`lib/intent/perceive.ts`), `DesignBrief["conflicts"]` entries `{ dimension, options, resolution? }`.
- Produces:
  - `detectPromptToneConflict(prompt: string, refs: ConflictReference[]): { dimension: "tone"; options: [string, string]; resolution: "brief" } | null` in `conflicts.ts`. Lexicon (word-boundary, case-insensitive): BRIGHT = `playful|colou?rful|fun|cheerful|bright|vibrant|whimsical|kids|children|friendly|warm`; MOODY = `moody|dark|somber|sombre|serious|austere|luxur|minimal|restrained|editorial|brutal`. A conflict exists when the prompt matches one set and a non-muted reference's `mood` qualities (confidence ≥ 0.5) match the other. `options` = `[<prompt words matched>, <reference labels matched>]`.
  - `buildDesignBrief` appends that conflict to `brief.conflicts` (never a question; the brief decides).
  - `briefToDirectives`: when a `tone` conflict with `resolution: "brief"` exists, skip the `mood` and `imagery` reference directives and emit `{ dimension: "tone", rule: "Tone, copy and imagery follow the brief, not the references: <prompt words>. References inform layout, type and palette only.", value: <prompt words>, hardness: "hard", provenance: { source: "explicit", confidence: 1 } }`.

- [ ] **Step 1: Write the failing proof**

In `scripts/intent-engine-proof.ts` add a case: prompt "A playful, colorful landing page for a children's science museum", two references whose perception has `qualities: [{ dimension: "mood", label: "moody editorial", confidence: 0.8 }]` and roles `["layout","typography","color","mood"]`. Assert the brief has a conflict `{ dimension: "tone", resolution: "brief" }`, the directives contain one `tone` directive with `hardness: "hard"`, no `mood` or `imagery` directive, and the `layout` directive is still present. Add the negative: prompt "A moody editorial landing page" with the same references produces no `tone` conflict.

- [ ] **Step 2: Run it to make sure it fails**

Run: `npm run proof:intent-engine`
Expected: FAIL with `detectPromptToneConflict is not a function`

- [ ] **Step 3: Implement, then run the proof and `proof:taste-compile`**

Run: `npm run proof:intent-engine && npm run proof:taste-compile`
Expected: PASS

- [ ] **Step 4: Confirm the Intent Card shows it**

The Intent Card lists `brief.conflicts`; check in `app/canvas-v1/components/intent/IntentCard.tsx` that a conflict with `resolution` renders as a statement ("Tone follows the brief: playful, colorful") not a question. Adjust the copy only if it renders as a question.

- [ ] **Step 5: Live re-run CR-1, then the full run**

Run: `npm run benchmark:v2 -- <test-copy-url> --cases CR-1 --merge benchmark-results/v2-<task-4-date>/report.json`
Expected: `CR-1-harnessed.jpg` is colorful; the judge rationale no longer says "somber".

- [ ] **Step 6: Commit**

```bash
git add lib/intent/conflicts.ts lib/intent/brief.ts scripts/intent-engine-proof.ts app/canvas-v1/components/intent/IntentCard.tsx benchmark-results
git commit -m "feat(intent): the brief wins tone conflicts; references keep layout, type and palette"
```

---

### Task 5b: A content plan before layout

**Files:**
- Modify: `lib/engine/types.ts` (`ENGINE_STEPS` gains `"planContent"` between `compileTaste` and `generate`; `ContentPlanCheckpoint`; `EngineCheckpoints.planContent`)
- Create: `lib/engine/steps/planContent.ts`, `lib/content/plan.ts`
- Modify: `lib/engine/pipeline.ts` (`STEPS`), `lib/engine/steps/generate.ts` (pass `contentPlan`), `lib/canvas/generate-design-core.ts` and `generate-screen-set-core.ts` (`contentPlan?` input), `lib/canvas/design-tree-prompt.ts` (suffix `## Content Plan`)
- Modify: `lib/ai/model-router.ts` (`MODEL_ROUTES.plan`, default Haiku 5.5, env `MODEL_ROUTE_PLAN`)
- Modify: `scripts/engine-pipeline-proof.ts`, `scripts/model-routes-proof.ts`
- Create: `scripts/content-plan-proof.ts`, add `proof:content-plan`

**Interfaces:**
- Produces:
  - `type ContentPlan = { sections: Array<{ name: string; purpose: string; copy: { headline?: string; body?: string; cta?: string }; data?: { kind: "list" | "table" | "metrics" | "chart"; rows?: Array<Record<string, string | number>>; metrics?: Array<{ label: string; value: string; delta?: string }>; series?: Array<{ name: string; values: number[] }> } }>; voice: string; mustInclude: string[] }`.
  - `planContent(args: { prompt: string; outputType: string; breakpoint: "desktop" | "mobile"; goal: string; tone?: string; complete: (system: string, user: string) => Promise<string> }): Promise<ContentPlan>` in `lib/content/plan.ts`. Prompt rule copied into the system text: "Write real content, not placeholders: names, amounts, dates, plausible numbers. No lorem ipsum. Every item the brief names becomes a section or a row." Output is parsed and clamped: at most 12 sections, 20 rows, 6 metrics.
  - The engine step stores the plan; `generate` passes it; the prompt suffix renders it as `## Content Plan` with one line per section and the data inline as compact JSON, before `## Design Tokens`.
  - On a model failure the step returns `{ plan: null, error }` and generation proceeds without a plan (the plan is an aid, never a blocker).

- [ ] **Step 1: Write the failing proof**

`scripts/content-plan-proof.ts` with a mocked `complete` returning a 4-section plan for the checkout prompt. Assert the parsed plan has 4 sections, the cart section has 3 rows, and `buildDesignTreePromptParts(..., { contentPlan })` suffix contains `## Content Plan` and the row's product name. A malformed answer yields `plan: null`.

- [ ] **Step 2: Run it to make sure it fails, implement, run again**

Run: `npx tsx scripts/content-plan-proof.ts`
Expected: FAIL, then `content-plan proof passed`

- [ ] **Step 3: Register the step and prove resume across the contract change**

`scripts/engine-pipeline-proof.ts`: a run record saved with the six old steps done resumes by executing only `planContent`, `generate`, `verify`, `persist`. `npm run proof:model-routes` shows the `plan` route resolves.

- [ ] **Step 4: Live run, commit**

Run: `npm run benchmark:v2 -- <test-copy-url>`
Expected: SM-2's harnessed screen now has three plans, a comparison table and an FAQ; CC-1 has cart rows with product names and prices.

```bash
git add lib/engine lib/content lib/canvas lib/ai/model-router.ts scripts/content-plan-proof.ts scripts/engine-pipeline-proof.ts scripts/model-routes-proof.ts package.json benchmark-results
git commit -m "feat(engine): a content plan step before layout; real copy and data in every section"
```

---

### Task 6: File the judged pairs and calibrate the judge

**Files:**
- Create: `scripts/evals-file-pairs.ts`, add `evals:file-pairs` to `package.json`
- Modify: `docs/VERIFY.md` (threshold decision), `docs/proofs/judge-agreement.json` (generated)

**Interfaces:**
- Consumes: `evals.importPairs` (`convex/evals.ts`, args `{ serviceSecret, pairs: [{ pairId, set, category, prompt, aImage, bImage, aSource, bSource, judge? }] }`), `judgeAgreement(pairs)` (`lib/verify/agreement.ts`), `report.json` cases.
- Produces: `npm run evals:file-pairs -- benchmark-results/v2-<date>` reads `report.json` and the `*-harnessed.jpg` / `*-raw.jpg` / `*-rawTree.jpg` files, builds one pair per pairing with the images as `data:image/jpeg;base64,...`, and calls `importPairs` through `ConvexHttpClient` with `NEXT_PUBLIC_CONVEX_URL` and `CONVEX_INTERNAL_API_SECRET`. Prints `filed <n> pairs for set benchmark-v2`.

**Human steps (Nick):** (1) run `npx convex dev --once` from the branch so the dev deployment has `evals:*`, or add a Preview-only `CONVEX_DEPLOY_KEY`; (2) label at least 40 pairs at `/admin/evals` on the test copy; (3) set the threshold in `docs/VERIFY.md` (proposal stands: ≥ 70 % agreement, κ ≥ 0.4, no category below 60 %).

- [ ] **Step 1: Write the failing dry-run proof**

Add to `scripts/benchmark-v2-proof.ts`: `buildPairsFromRun(dir)` over a fixture directory `scripts/fixtures/v2-run-mini/` (two cases, three pairings, 1×1 JPEGs) returns 6 pairs with ids `benchmark-v2:ED-1:harnessed-vs-rawHtml` and so on, `aImage` starting with `data:image/jpeg;base64,`.

- [ ] **Step 2: Run it to make sure it fails, implement `buildPairsFromRun(dir: string): ImportPair[]` in `scripts/evals-file-pairs.ts` (export it; `main()` runs only when invoked directly), run again**

Run: `npm run proof:benchmark-v2`
Expected: PASS

- [ ] **Step 3: File the real pairs**

Run: `npm run evals:file-pairs -- benchmark-results/v2-<latest>`
Expected: `filed 42 pairs for set benchmark-v2` (14 cases × 3 pairings) and no `FORBIDDEN`.

- [ ] **Step 4: After Nick labels, run the agreement report**

Run: `npm run judge:agreement -- --set benchmark-v2`
Expected: prints agreement, kappa, per-category; writes `docs/proofs/judge-agreement.json`. Paste the three numbers into `docs/VERIFY.md` under "Judge calibration" and into the benchmark `report.md` footer line (replace "not yet established").

- [ ] **Step 5: Commit**

```bash
git add scripts/evals-file-pairs.ts scripts/fixtures/v2-run-mini scripts/benchmark-v2-proof.ts package.json docs/VERIFY.md docs/proofs/judge-agreement.json
git commit -m "feat(evals): file benchmark pairs from a committed run; record judge agreement"
```

---

### Task 6b: Thirty cases, two seeds, a pass gate, cost columns, and a completeness criterion

**Files:**
- Modify: `benchmark-sets.v2.json` (to 30 cases: 4 per category for the six categories, plus 3 conflicting-reference and 3 adverse-state), `benchmark-refs/` (Nick curates for the new cases)
- Modify: `lib/benchmark/v2-stats.ts` (`passesGate`, seeds), `scripts/benchmark-v2.ts` (`--seeds 2`, cost and latency columns), `scripts/benchmark-v2-proof.ts`
- Modify: `lib/verify/judge.ts` (`JUDGE_RUBRIC` gains `"completeness"`; archetype weights), `scripts/judge-contract-proof.ts`
- Modify: `app/api/benchmark/raw/route.ts` (return `usage` and `costUsd` from the traced call), `app/api/engine/runs/[id]/route.ts` (sum `modelCalls.costUsd` and latency for the run into `result.cost`)
- Modify: `docs/VERIFY.md` (gate text)

**Interfaces:**
- Produces:
  - `V2CaseResult` gains `seed: number`, `costUsd?: { a: number; b: number }`, `latencyMs?: { a: number; b: number }`.
  - `passesGate(report: V2Report, agreement: { agreement: number; kappa: number } | null): { pass: boolean; reasons: string[] }`: pass when `n >= 60` comparisons on the `harness-vs-html` pairing, `ci95[0] > 0.5`, and agreement at or above the VERIFY.md threshold; every failed condition is a reason, and the report prints `observed <winRate>, floor <ci95[0]>` next to the verdict so nobody reads the observed rate as the gate.
  - `--seeds N` runs each case N times for the `harness-vs-html` pairing only (journal key `caseId + pairing + seed`); the other pairings run once.
  - `JUDGE_RUBRIC = ["intent", "completeness", "craft", "hierarchy", "originality"]`; the system prompt defines completeness as "every element the brief names is present and usable". The winner is still the model's call; scores stay informational. For app output types the prompt says "weight completeness and craft above originality".
  - Report tables gain `cost (a / b)` and `latency (a / b)` columns and a footer `Gate: PASS|FAIL (<reasons>)`.

- [ ] **Step 1: Write the failing proofs**

`scripts/benchmark-v2-proof.ts`: `passesGate` on 59 comparisons fails with reason `n < 60`; on 60 at 0.7 observed with CI floor 0.52 and agreement `{ 0.75, 0.45 }` passes; on 60 at 0.6 observed (floor about 0.47) fails with reason `ci floor 0.47 <= 0.5`; with agreement `null` fails with reason `judge agreement missing`. `scripts/judge-contract-proof.ts`: the parsed sample has five criteria and rejects a four-criterion answer.

- [ ] **Step 2: Run them to make sure they fail, implement, run again**

Run: `npm run proof:benchmark-v2 && npm run proof:judge-contract`
Expected: PASS

- [ ] **Step 3: Extend the case set to 30 and validate**

Run: `npm run proof:benchmark-v2`
Expected: the Task 1 validation accepts all 30.

- [ ] **Step 4: Cost and latency**

The raw route returns `usage` and `costUsd` from `tracedCompletion`; the run route sums the run's `modelCalls`. `scripts/benchmark-v2.ts` fills the columns. Dry run shows the columns with zeros.

- [ ] **Step 5: Live run with seeds, commit**

Run: `npm run benchmark:v2 -- <test-copy-url> --seeds 2 --workers 2`
Expected: 60 headline comparisons, 30 each for the other two pairings, a gate line, cost per arm.

```bash
git add benchmark-sets.v2.json benchmark-refs lib/benchmark lib/verify/judge.ts scripts app/api/benchmark/raw/route.ts "app/api/engine/runs/[id]/route.ts" docs/VERIFY.md package.json benchmark-results
git commit -m "feat(benchmark): 30 cases, seeds, a pass gate, cost and latency per arm, completeness in the rubric"
```

---

### Task 7: Re-measure, publish, and hand off

**Files:**
- Modify: `AGENTS.md` (lines near 280 to 290: the "The harness works / Benchmark delta +4" lesson), `SESSION.md`, `docs/superpowers/plans/2026-11-06-handoff-harness-fixes.md` (mark done)
- Commit: `benchmark-results/v2-<final-date>/`

- [ ] **Step 1: Full live run with every fix merged**

Run: `npm run benchmark:v2 -- <test-copy-url> --workers 2`
Expected: three tables; every case has three pairings; no `error` rows (rerun any with `--cases` and `--merge`).

- [ ] **Step 2: Read the numbers against each other and against the gate**

Write one paragraph in `report.md` under the tables answering: does the gate pass; does the harness beat raw DesignNode (harness value); does raw DesignNode lose to raw HTML (format cost); what the library ablation shows on no-user-reference cases; what each arm costs. If `harness-vs-tree` is under 50 %, the taste, plan and directive layers are the problem and the next plan is tuning. If `tree-vs-html` is still under 50 % after Task 3b, the next plan is the rest of M3's primitives (icons, components). If the gate passes, the next plan is the companion spec: design files in the repo and one-command agent connect.

- [ ] **Step 3: Update the AGENTS.md lesson with the real numbers, whatever they are**

Replace "Benchmark delta +4 on BS-01 Editorial ... Don't re-question the harness architecture." with the three win rates, n, CI and the judge agreement, dated.

- [ ] **Step 4: Update SESSION.md resume point and the handoff doc**

SESSION.md "Start here" points to this plan's final report; the handoff's fixes table gets a state column. Run: `npm run proof:session-continuity`.

- [ ] **Step 5: Commit**

```bash
git add AGENTS.md SESSION.md docs/superpowers/plans/2026-11-06-handoff-harness-fixes.md benchmark-results
git commit -m "docs(benchmark): v2 re-measure after harness fixes; three arms, judge agreement, next decision"
```
