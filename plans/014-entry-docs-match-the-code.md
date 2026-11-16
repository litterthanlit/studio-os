# Plan 014: CLAUDE.md, AGENTS.md, SESSION.md and the plugin skill say what the code does today

> **Executor instructions**: Follow this plan step by step. This is a
> documentation change plus a small addition to one proof script. Use the
> replacement text exactly as given. Run every verification command and
> confirm the expected result before moving to the next step. If anything in
> the "STOP conditions" section occurs, stop and report. Do not improvise.
> When done, update the status row for this plan in `plans/README.md`,
> unless a reviewer dispatched you and told you they maintain the index.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- CLAUDE.md AGENTS.md SESSION.md extensions/cursor/skills/studio-canvas/SKILL.md scripts/session-continuity-proof.ts`
> If any of these changed since this plan was written, compare the "Current
> state" excerpts against the live files before proceeding. On a mismatch in
> a line this plan replaces, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Every agent that works in this repository is told to read `SESSION.md`, then
`CLAUDE.md`, then `AGENTS.md`. Those files currently tell it that the design
harness is proven by a benchmark (it is not), that there is no test suite
(there are about 45 proof scripts), that type errors are expected and
ignored (they fail the build), that generation runs through a route the
editor no longer uses for full pages, and that milestone work already merged
is still a draft. An agent that believes these starts from a false picture:
it skips the real gates, dismisses real type errors, and defends an
architecture claim the current plan exists to test. After this plan the
three files and the plugin skill match the code, and the continuity proof
fails if the worst of these statements come back.

## Current state

Line numbers are for commit `25127c3`.

### `CLAUDE.md`

```
26	Benchmark proven: Raw 5/10, Harnessed 9/10, **Delta +4**.
```

```
30	```bash
31	npm run dev                        # Dev server on port 3000
32	npm run build                      # Production build (TS errors ignored via next.config.ts)
33	npm run vercel-build               # Vercel build: deploys Convex first when CONVEX_DEPLOY_KEY is set
34	npm run lint                       # ESLint 9 flat config
35	npx convex dev                     # Run Convex backend in development
36	npm run generate:marketing-images  # Fetch + crop Lummi images into public/marketing/
37	npm run benchmark                  # Full benchmark: taste extraction + raw vs harnessed + scoring
38	npm run benchmark:preflight        # Phase 1 only: taste extraction (no dev server needed)
39	```
40
41	No automated test suite. Manual browser testing is the primary verification method.
```

```
102	### AI Generation Pipeline
103
104	```
105	References → /api/taste/extract → TasteProfile
106	                                      ↓
107	                        compileTasteToDirectives() → HARD/SOFT/AVOID directives
108	                                      ↓
109	                        buildDesignTreePrompt() → model → DesignNode JSON
110	                                      ↓
111	                        validateAndNormalizeDesignTree() → resolveDesignMediaUrls()
112	                                      ↓
113	                        1+1 variant derivation (base + pushed)
114	                                      ↓
115	                        REPLACE_SITE → artboards on canvas
116	```
```

```
134	### Colors (hex values directly — no CSS variable indirection)
```

```
188	| `app/canvas-v1/components/FloatingPromptPanel.tsx` | Floating prompt panel |
```

```
195	| `app/api/canvas/generate-component/route.ts` | Generation API — single + variant modes |
```

```
199	| `app/api/taste/extract/route.ts` | Taste extraction from references |
```

```
211	| `app/api/export/publish/route.ts` | Publish to shareable URL |
```

```
219	- No `rounded-xl`, `rounded-lg`, or CSS variable tokens — use direct hex
```

```
228	- `ignoreBuildErrors: true` is intentional — ~32 pre-existing TS errors are not regressions
```

The facts behind each correction:

- `next.config.ts` has no `ignoreBuildErrors` setting.
  `grep -n ignoreBuildErrors next.config.ts tsconfig.json` returns nothing.
- `package.json` defines `typecheck` (`tsc --noEmit`), `verify`
  (`npm run lint && npm run typecheck && npm run build`) and `proof:all`.
- Full-page generation runs through the engine. `lib/engine/pipeline.ts:28`:
  `const STEPS = [resolveAssets, analyzeReferences, buildBrief, compileTaste, generate, verify, persist]`.
  The editor starts a run with `POST /api/engine/runs`
  (`lib/engine/client.ts`, `startEngineRun`).
- The generator derives two variants from the base, named pushed and
  restructured (`lib/ai/model-router.ts:44`, purpose
  `"Pushed / restructured variant derivation"`). The carousel shows Base and
  Pushed.
- `app/canvas-v1/components/FloatingPromptPanel.tsx` has no importers.
- `app/api/canvas/generate-component/route.ts` is still called for section
  regeneration (`app/canvas-v1/components/PromptComposerV2.tsx:616`,
  `app/canvas-v1/components/LayersPanelV3.tsx:883`).
- `app/api/taste/extract/route.ts` is still called by the editor's taste
  refresh (`PromptComposerV2.tsx:489`). The engine calls
  `lib/taste/extract-core.ts` directly.
- `app/api/export/publish/route.ts` returns HTTP 410 with the message
  "Publishing now uses authenticated Convex mutations." Publishing is
  `publishExport` in `convex/publicContent.ts:22`.
- The Theme System section of the same file (lines 128-130) says to use
  semantic token classes inside the editor, which contradicts lines 134 and
  219.
- The master plan on `main` records that benchmark v2 ran on 2026-11-06 and
  the harness lost to raw Sonnet 10 to 2 with 2 ties
  (`docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md:14`).

### `AGENTS.md`

```
286	| **The harness works** | Benchmark delta +4 on BS-01 Editorial. Taste extraction, directive compilation, validation, repair, scoring — all proven. Don't re-question the harness architecture. |
```

```
297	- **M1 — It understood me (design-brain master plan Phase 1):** **CODE COMPLETE** on [draft PR #23](https://github.com/litterthanlit/studio-os/pull/23), 2026-09-24. Tasks 1.1–1.10 each landed as one commit with its gate.
```

```
300	  - **Models.** `modelFor(route)` routing (the judge is a different family from the generator), a cacheable prompt prefix, and streamed base generation (Live Build).
```

```
303	- **M0 — Trustworthy (design-brain master plan Phase 0):** **CODE COMPLETE** on [draft PR #23](https://github.com/litterthanlit/studio-os/pull/23), 2026-09-23. Tasks 0.1–0.10 each landed as one commit with its gate.
```

Lines 350 and 351 link four files under `docs/superpowers/specs/` dated
2026-04. That folder now holds one file,
`2026-11-07-design-files-in-repo.md`.

Facts: PR #23's work reached `main` through PR #28, merged 2026-11-06
(`SESSION.md:9`). Model routes (`lib/ai/model-router.ts:45-47`): `judge` and
`judgeRealtime` default to Haiku 5.5, the same family as the Sonnet
generator; `pairwiseJudge` defaults to `openai/gpt-5`.

### `SESSION.md`

```
44	- **Next:** M2 (Phase 2), starting with 2.1 renderer parity and 2.2 deterministic checks.
```

Line 53 contains: `Haiku 5.5 runs measure, classify, tag and both judges, so
the judge is a different model but the same family as the generator`.

Line 63 contains: `Benchmark: raw 5/10, harnessed 9/10, delta +4. Treat that
as historical`.

Line 71: `- Convex is truth; localStorage is cache only`.

Pull request state on 2026-11-14:

- Merged: #30 (tasks 2.1 and 2.2), #31 (tasks 2.3 and 2.4), #33 (lands both
  on `main`), #34, #38, #44.
- Open: #35 (tasks 2.6, 2.7, 2.8), #36 (task 2.5, benchmark v2), and the
  harness fixes #39, #40, #41, #42, #43. The harness plan on `main` records
  the intended merge order as #35, #36, #42, #39, #41, #43, with #40 held
  open.
- The judge-agreement threshold is still undecided (`docs/VERIFY.md:108`:
  "Threshold: pending Nick").

### `extensions/cursor/skills/studio-canvas/SKILL.md`

```
43	- Tools already registered on the live server (do not add local stubs): `list_projects`, `get_canvas`, `get_node`, `get_screen_design`, `generate_screen`, `generate_screen_set`, `get_run`, `review_implementation`, `write_canvas`, `patch_node`, `move_item`, `select_on_canvas`, `delete_item`, `get_design_contract`, `request_design`, `submit_screenshot_for_review`.
```

`lib/agent/mcp-tool-registry.ts` registers 19 tools. The three missing from
the list are `add_code_item`, `patch_code` and `get_code`.

### `scripts/session-continuity-proof.ts`

It checks that `SESSION.md` has its required headings and phrases, a dated
"Last updated", a resume point of at least 80 characters, and canonical
paths that exist. It does not check any statement of fact.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Continuity proof | `npm run proof:session-continuity` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `CLAUDE.md`
- `AGENTS.md`
- `SESSION.md`
- `extensions/cursor/skills/studio-canvas/SKILL.md`
- `scripts/session-continuity-proof.ts`

**Out of scope** (do NOT touch):
- The "Agent roles" section of `CLAUDE.md` (lines 7-20). It was added on
  2026-11-13 and is current.
- The Design System section of `CLAUDE.md`, except the one heading on line
  134. Colour values are a design decision.
- The master plan and the harness plan. Plan 015 amends the master plan.
- `README.md`, `docs/VERIFY.md`, `tasks/todo.md`, `tasks/lessons.md`.
- The rest of the `AGENTS.md` project-state list. It is a dated dump and says
  so on line 295.
- Any source file other than the one proof script.

## Git workflow

- Branch: `advisor/014-entry-docs-match-the-code`, from `main`.
- One commit: `docs: entry docs match the code (benchmark, gates, pipeline, merged milestones, tool list)`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: `CLAUDE.md`

Make these replacements. Line numbers are for `25127c3`.

1. **Line 26.** Replace the whole line with:

   ```
   The harness is not yet proven. Benchmark v2 ran on 2026-11-06 and the harness lost to raw Sonnet 10 to 2 with 2 ties over 14 cases. The gate, the fixes in flight and the current numbers are in `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`. The older "+4" figure came from a scorer that graded against the same taste profile it was given; do not cite it.
   ```

2. **Line 32.** Change the comment to `# Production build (type errors fail the build)`.

3. **After line 34** (`npm run lint`), add three lines inside the code block:

   ```
   npm run typecheck                  # tsc --noEmit
   npm run verify                     # lint + typecheck + build
   npm run proof:all                  # Every proof:* script plus security:regression (offline)
   ```

4. **Line 41.** Replace the whole line with:

   ```
   Verification is `npm run verify` plus `npm run proof:all`. The proof scripts live in `scripts/*-proof.ts`, run offline with mocked model calls, and are listed in `docs/VERIFY.md`. Run both before every pull request. Manual browser checks cover what the proofs cannot.
   ```

5. **Lines 104-116** (the fenced block under "AI Generation Pipeline").
   Replace the block, including its fences, with:

   ````
   ```
   POST /api/engine/runs → lib/engine/pipeline.ts (one pipeline for the editor, agents and the benchmark)

   resolveAssets → analyzeReferences → buildBrief → compileTaste → generate → verify → persist
        │                │                │              │             │
        │                │                │              │             └ base tree (streamed) → taste gate → visual refine → pushed + restructured variants
        │                │                │              └ layered taste: derived ← explicit ← learned, plus measured brief directives
        │                │                └ roles per reference, conflicts, at most 3 questions, directives with provenance
        │                └ per reference: measured palette, grid, type scale; one vision call for perception
        └ references ordered primary first, muted last, hashed for caching

   The editor follows the run row and applies the result with REPLACE_SITE.
   Section regeneration still uses /api/canvas/generate-component.
   ```
   ````

6. **Line 134.** Replace with `### Colors`.

7. **Line 188.** Delete the row.

8. **Line 195.** Replace the row with:

   ```
   | `app/api/canvas/generate-component/route.ts` | Section regeneration (older route; full-page generation runs through `lib/engine`) |
   ```

9. **Line 199.** Replace the row with:

   ```
   | `app/api/taste/extract/route.ts` | Taste refresh from the editor; the engine calls `lib/taste/extract-core.ts` directly |
   ```

10. **After line 203** (the `types/taste-profile.ts` row), add:

    ```
    | `lib/engine/pipeline.ts`, `lib/engine/steps/*` | The generation pipeline and its seven steps |
    | `app/api/engine/runs/route.ts`, `lib/engine/client.ts` | Start and follow a run |
    | `lib/intent/*` | Reference measurement, perception and the design brief |
    | `lib/taste/compile.ts` | Layered taste compile (derived, explicit, learned, measured) |
    | `lib/agent/mcp-tool-registry.ts`, `app/api/mcp/route.ts`, `app/api/agent/*` | MCP tools for coding agents and the routes behind them |
    ```

11. **Line 211.** Replace the row with:

    ```
    | `convex/publicContent.ts` | Publish and share links (Convex mutations) |
    ```

12. **Line 219.** Replace with:

    ```
    - No `rounded-xl` or `rounded-lg`. Inside the editor (`app/canvas-v1`), use the semantic token classes from `app/globals.css` so dark mode works. Elsewhere, use the hex values from the Design System section directly.
    ```

13. **Line 228.** Replace with:

    ```
    - Type errors fail the build. `next.config.ts` does not ignore them. Fix them; do not treat them as pre-existing.
    ```

**Verify**:
`grep -c "Delta +4\|No automated test suite\|ignoreBuildErrors: true\|TS errors ignored\|FloatingPromptPanel\|1+1 variant" CLAUDE.md`
prints `0`. `grep -c "lib/engine/pipeline.ts" CLAUDE.md` prints at least `2`.

### Step 2: `AGENTS.md`

1. **Line 286.** Replace the row with:

   ```
   | **The harness is not yet proven** | Benchmark v2 (2026-11-06): the harness lost to raw Sonnet 10 to 2 with 2 ties over 14 cases, most of them without references. The earlier "+4" came from a scorer graded against its own taste profile. The gate and the fixes are in `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`; its Task 7 replaces this row with the measured result. Question the harness with measurements, not opinions. |
   ```

2. **Line 297.** Replace
   `**CODE COMPLETE** on [draft PR #23](https://github.com/litterthanlit/studio-os/pull/23), 2026-09-24.`
   with
   `**MERGED AND LIVE** (PR #23 through PR #28, merged 2026-11-06).`

3. **Line 300.** Replace `(the judge is a different family from the generator)`
   with
   `(the in-loop judges default to Haiku, the same family as the Sonnet generator; the pairwise benchmark judge defaults to GPT-5 and refuses a same-family model)`.

4. **Line 303.** Make the same replacement as on line 297, keeping its own
   date wording: replace
   `**CODE COMPLETE** on [draft PR #23](https://github.com/litterthanlit/studio-os/pull/23), 2026-09-23.`
   with
   `**MERGED AND LIVE** (PR #23 through PR #28, merged 2026-11-06).`

5. **Lines 350 and 351.** For each Markdown link whose target starts with
   `docs/superpowers/specs/2026-04`, keep the link text and remove the link,
   then append ` (removed from the repository; see git history)` once at the
   end of each of the two lines. Before editing, run
   `ls docs/superpowers/specs` and confirm none of the four files exist. If
   one exists, leave its link alone.

**Verify**: `grep -c "draft PR #23\|Don't re-question" AGENTS.md` prints `0`.
`grep -c "docs/superpowers/specs/2026-04" AGENTS.md` prints `0`.

### Step 3: `SESSION.md`

1. Under `## Last updated`, add a new first paragraph (keep the existing
   ones below it):

   ```
   2026-11-14: entry docs synced with the code (plan 014 in `plans/`). M2 state: tasks 2.1 to 2.4 are on `main` (PRs #30, #31, #33). Open: #35 (2.6, 2.7, 2.8), #36 (2.5, benchmark v2) and the harness fixes #39 to #43, with #40 held open. Benchmark v2 on 2026-11-06: the harness lost to raw Sonnet 10 to 2 with 2 ties.
   ```

2. **Line 44.** Replace with:

   ```
   - **Next:** land the open M2 pull requests in the order the harness plan gives (#35, #36, #42, #39, #41, #43; #40 is held open), then re-measure (`docs/superpowers/plans/2026-11-07-harness-beats-raw.md`). The judge-agreement threshold in `docs/VERIFY.md` is still undecided. An independent audit and executor plans are in `plans/README.md`.
   ```

3. **Line 53.** Replace
   `Haiku 5.5 runs measure, classify, tag and both judges, so the judge is a different model but the same family as the generator`
   with
   `Haiku 5.5 runs measure, classify, tag and the two in-loop judges (`judge`, `judgeRealtime`), which are the same family as the generator; the pairwise benchmark judge (`pairwiseJudge`) defaults to `openai/gpt-5` and refuses a same-family model`.
   Keep the rest of the line.

4. **Line 63.** After the sentence ending `one editorial set.`, add:
   ` Benchmark v2 ran on 2026-11-06: the harness lost to raw Sonnet 10 to 2 with 2 ties.`

5. **Line 71.** Replace with:

   ```
   - Convex is truth; localStorage is cache only. (`docs/superpowers/specs/2026-11-07-design-files-in-repo.md` proposes making the repository the truth for repo-linked projects. That is a proposal, not decided.)
   ```

**Verify**: `npm run proof:session-continuity` exits 0.
`grep -c "starting with 2.1 renderer parity" SESSION.md` prints `0`.

### Step 4: The plugin skill's tool list

In `extensions/cursor/skills/studio-canvas/SKILL.md` line 43, add
`` `add_code_item`, `patch_code`, `get_code`, `` after `` `select_on_canvas`, ``
so the list has all 19 names in the registry's order.

**Verify**: the command below prints nothing (every registered tool is named
in the skill file):

```
for t in $(grep -A1 "server.registerTool(" lib/agent/mcp-tool-registry.ts | grep -o '"[a-z_]*"' | tr -d '"'); do grep -q "\`$t\`" extensions/cursor/skills/studio-canvas/SKILL.md || echo "missing: $t"; done
```

### Step 5: Make the proof catch this drift

In `scripts/session-continuity-proof.ts`, add a new check function and call
it from the same place the existing checks are called. Follow the file's
existing style for reading files (it already reads `SESSION.md`, `README.md`
and source files as text with `readFileSync`).

```ts
function testEntryDocsMatchCode() {
  const claude = readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");
  for (const stale of [
    "Delta +4",
    "No automated test suite",
    "ignoreBuildErrors: true",
    "TS errors ignored",
  ]) {
    assert.ok(!claude.includes(stale), `CLAUDE.md states something the code contradicts: "${stale}"`);
  }
  const nextConfig = readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
  assert.ok(!nextConfig.includes("ignoreBuildErrors"), "next.config.ts ignores build errors; update CLAUDE.md's caveat if that is intended");

  const registry = readFileSync(path.join(ROOT, "lib/agent/mcp-tool-registry.ts"), "utf8");
  const skill = readFileSync(path.join(ROOT, "extensions/cursor/skills/studio-canvas/SKILL.md"), "utf8");
  const tools = [...registry.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)].map((match) => match[1]!);
  assert.ok(tools.length >= 19, `expected at least 19 registered MCP tools, found ${tools.length}`);
  for (const tool of tools) {
    assert.ok(skill.includes(`\`${tool}\``), `plugin skill does not list the registered tool ${tool}`);
  }
}
```

Use the names the file already uses for its root constant and imports. If
the root constant is not called `ROOT`, use the file's name for it.

**Verify**: `npm run proof:session-continuity` exits 0. Then prove the check
works: temporarily add the text `Delta +4` to `CLAUDE.md`, run the proof,
confirm it exits non-zero with the message above, and remove the text again.
`git diff --stat CLAUDE.md` must show only the changes from Step 1.

### Step 6: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and
`npm run proof:session-continuity` exit 0.

## Test plan

- The new check in `scripts/session-continuity-proof.ts`, exercised once by
  hand in Step 5.
- No other test. This is a documentation change.

## Done criteria

ALL must hold:

- [ ] `grep -c "Delta +4\|No automated test suite\|ignoreBuildErrors: true" CLAUDE.md` prints `0`
- [ ] `grep -c "draft PR #23\|Don't re-question" AGENTS.md` prints `0`
- [ ] `grep -c "starting with 2.1 renderer parity" SESSION.md` prints `0`
- [ ] The loop in Step 4 prints nothing
- [ ] `npm run proof:session-continuity`, `npm run lint`, `npm run typecheck` exit 0
- [ ] `git status --short` lists only the five in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- A line this plan replaces does not match the excerpt.
- `next.config.ts` does contain `ignoreBuildErrors`. The caveat would then be
  true and must stay.
- A pull request named above has merged or closed since 2026-11-14. Report
  which; the `SESSION.md` text needs the new state, and you should not guess
  it.
- `npm run proof:session-continuity` fails for a reason other than your
  edits.

## Maintenance notes

- **One rule was chosen by the advisor.** Step 1 item 12 resolves a
  contradiction inside `CLAUDE.md` by allowing semantic token classes in the
  editor and requiring hex elsewhere. That matches what the editor code does
  today. The owner should confirm it in review.
- **Not fixed here.** The muted text colour `#A0A0A0` in the Design System
  section has a contrast ratio of about 2.5 to 1 on the app backgrounds,
  below the 4.5 to 1 accessibility minimum for body text. Changing it is a
  design decision, tracked as U-09 in `plans/README.md`.
- **`tasks/todo.md` and `tasks/lessons.md`** were last edited in May 2026.
  Either retire them or bring them up to date. That is the owner's call.
- **When the benchmark is re-measured**, Task 7 of the harness plan updates
  the `AGENTS.md` row from Step 2 and the first line of `CLAUDE.md`'s Product
  section.
- Reviewer: check that nothing in the "Agent roles" section changed, and
  that the pipeline diagram matches `lib/engine/pipeline.ts:28`.
