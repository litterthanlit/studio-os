> **Historical.** This handoff is a record of 2026-11-06. Harness fixes 1 to 4 merged as pull requests 39 to 42; the current program is [`plans/README.md`](../../../plans/README.md). Do not start work from this file.

# Handoff — 2026-11-06: M2 nearly landed; harness fixes 1–5 before M3

Read `SESSION.md`, then `CLAUDE.md`, then this file. Nick's decision (2026-11-06): **do harness fixes 1–5 below before any M3 work.**

## Rules Nick set for this program (still in force)

- One PR per milestone or fix, split smaller where needed, **branched from `main`, opened against `main`**. Do not stack PRs: when Nick merges a stacked PR, it lands in the base branch, not `main` (this happened with #30 and #31; #33 repaired it).
- Every PR: `npm run verify` plus `npm run proof:all` passing.
- QA every PR on its Vercel test copy before asking to merge: `npm run qa:preview -- <test-copy-url> <flows>` (Playwright; adds `x-vercel-protection-bypass` from `$VERCEL_AUTOMATION_BYPASS_SECRET` only for the test copy's origin, never print it; signs in with "Continue as a local user"). Send Nick screenshots (`qa-screenshots/<stamp>/`).
- Going live is merging to `main` (production build deploys Convex via `CONVEX_DEPLOY_KEY` + `npm run vercel-build`). Never promote a test copy.
- Before launch: gate the Anonymous auth provider off on production. Ask Nick before changing production settings or data.

## State of PRs

| PR | What | State |
|---|---|---|
| #29 | Vercel Chromium race fix, run deadline, refine keeps its regeneration | merged |
| #32 | Mobile artboards render `responsiveOverrides.mobile` | merged |
| #33 | M2 parts 1+2 (renderer 2.1, checks 2.2, judge 2.3, calibration 2.4) + export fixes (body margin, Geist base font, links, button border) | **open, green, waiting on Nick's merge** (branch `claude/atlas-m2-render-checks`) |
| — | M2c: verification strip 2.7, visual loop v3 2.6, impl review 2.8, agent-auth fix | branch `claude/atlas-m2-verify-ui`, QA green; **open a PR against `main` after #33 merges** (merge `main` into it first; `package.json` scripts conflicts are routine: keep both sides) |
| — | M2d: benchmark v2 2.5 | branch `claude/atlas-m2-benchmark` (on top of M2c); open after M2c lands |

Local worktrees (may not exist in a new container): `../studio-os-m2` (#33), `../studio-os-m2c`, `../studio-os-m2d`.

## Benchmark v2 result (the reason for fixes 1–5)

`npm run benchmark:v2 -- <test-copy-url>` (M2d branch). Results in `benchmark-results/v2-2026-11-06/` (`records.jsonl` journal, `report.json`, `report.md`, `*-raw.jpg`, `*-harnessed.jpg`, `*-harnessed.json`). The run journals each case; rerun the same command to resume. The run is complete and committed (MA-2 tie, AS-1 raw).

Final, 14 cases: **harnessed 2, raw 10, ties 2 → 21% harnessed win rate (95% bootstrap CI 4–43%)**, swap-consistent 86% (ties half; judge not yet calibrated against human labels).
- Harnessed won ED-1 (editorial with references: intent 9 vs 5) and CF-2.
- Raw won ED-2, SM-1, SM-2, CC-1, CR-1, DD-1, DD-2, CF-1, MA-1, AS-1. Ties: CC-2, MA-2. Raw wins originality almost everywhere.
- Failure causes seen: CC-1 harnessed screen = header over an empty body; DD-1/DD-2 first pass "No screens generated successfully"; most app prompts end `partial` at the 300 s cap; CR-1 broken hero image and references overrode a contradictory brief; judge calls harnessed output "clean but generic/template-like".
- Six verdicts were recovered from a log after a container restart (rationale lost). Container restarts kill background jobs: journal long work.

## Fixes 1–5 (do in this order; one PR each, re-run `benchmark:v2` after each and record the delta)

1. **App screens reliable** (plan task 4.10 pulled forward). Screen sets run inside one 300 s serverless call (`lib/canvas/generate-screen-set-core.ts`, engine `lib/engine/steps/generate.ts`) and end `partial`. Split into one engine run invocation per screen (or chained `after()` continuations that checkpoint each screen in `generationRuns` and resume), so a set finishes or reports exactly what's missing. Add a verify-step check that fails a screen whose body is empty (root renders with < N nodes or near-zero content height; use `lib/render` boxes). Reproduce first: `benchmark-results/v2-2026-11-06/CC-1-harnessed.jpg` shows the empty-body shape (its tree was not saved; rerun CC-1 to get one); the `*-harnessed.json` files hold the trees of the rerun cases.
2. **Media never missing.** `lib/canvas/design-media-resolver.ts` leaves image `src`/`coverImage` empty (export preflight already reports "missing image sources"; white hero text then sits on white). Guarantee a resolved image or a deliberate non-image fallback (solid/gradient surface + contrast-safe text) before the tree leaves `generate`.
3. **Brief wins conflicts with references.** `lib/intent/brief.ts` / `conflicts.ts` / `lib/taste/compile.ts`: references drive form (layout, type, palette) but never tone or content when the prompt contradicts them (CR-1: "playful children's museum" + moody editorial refs). Record the conflict, ask or downgrade the reference role, and make it visible on the Intent Card.
4. **Looser directives without references.** Prompt-only runs get few HARD rules (`lib/canvas/directive-compiler.ts`, `lib/taste/compile.ts`); keep HARD for measured reference values and user overrides only. Goal: originality score up without losing craft.
5. **Third benchmark arm:** raw model producing DesignNode with no harness (same schema prompt, no brief/taste/verify). Separates format cost from harness value. Add to `scripts/benchmark-v2.ts` + `/api/benchmark/raw` (`mode: "designnode"`), report both pairings.

## Open items for Nick

- **Convex functions on test copies.** Preview builds do not deploy Convex; the dev deployment lacks new functions (`evals:importPairs` → benchmark pairs are not filed for labeling). Either Nick runs `npx convex dev --once` against dev, or adds a Preview-only `CONVEX_DEPLOY_KEY` (dev deploy key) in Vercel. Ask before changing Vercel settings.
- **Judge agreement threshold** (`docs/VERIFY.md`, proposal ≥ 70% agreement, κ ≥ 0.4 over 40 labelled pairs). Nick labels pairs at `/admin/evals` once the evals functions exist on the deployment he uses.
- Canvas wraps every child in a plain `<div>` (so `fill`/`flexGrow` on children do nothing); exports now match the canvas. CSS-correct option (`display: contents`) changes existing designs — Nick's call, before 4.11.
- Anonymous auth provider still enabled on production: gate it before launch.

## Useful facts

- Vercel project and team ids: not kept in the repo (read them from the Vercel dashboard). Hobby plan keeps runtime logs 1 hour. Branch test-copy alias: `studio-os-git-<branch>-nicks-projects-14b58bdc.vercel.app` (long branch names get hashed; read it from `get_deployment`).
- The sandbox proxy drops silent requests after ~30 s: slow routes stream keep-alive bytes (`lib/http/keep-alive-json.ts`).
- Local Chromium for proofs: `PUPPETEER_EXECUTABLE_PATH=$(node -p "require('playwright').chromium.executablePath()")`; the renderer launches over a pipe.
- Run `npm run verify` from the main checkout, not a worktree with a symlinked `node_modules` (Turbopack rejects it); `rm -rf .next` between branches.
- `ignoreBuildErrors` is not set: the Vercel build type-checks `scripts/` too. Run `npx tsc --noEmit -p .` before pushing.
