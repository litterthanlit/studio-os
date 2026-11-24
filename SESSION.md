# SESSION.md — coding-agent continuity

Read this file first. Do not start from `extensions/cursor/`. That folder is the live MCP plugin for editing user canvases, not the architecture guide and not session memory.

This repo has no external project-memory service. Continuity for the next coding agent is **this file**, committed with the work.

## Last updated

2026-11-24 (Streamlined Antigravity MCP & OAuth): Added Google Antigravity OAuth Client ID Metadata Document (CIMD) support (`lib/oauth/known-clients.ts`, `client_id_metadata_document_supported: true` in `lib/oauth/metadata.ts`, resolved in `convex/oauth.ts` without DCR or SSRF); fixed Antigravity's config path across the UI and Connect CLI from legacy `~/.gemini/antigravity/mcp_config.json` to Antigravity 2.0's `~/.gemini/config/mcp_config.json` (migrating legacy managed entries on reconnect); added a native Antigravity plugin (`extensions/antigravity/` with zero-token OAuth `mcp_config.json`, 4 eager core tools, 1:1 logo, and `/studio-canvas`, `/pull-canvas-changes`, `/check-taste` skills); made the Antigravity tab in `AgentConnectPanel.tsx` and Settings OAuth-first (one-line terminal setup preserving existing tool settings + zero-token JSON + plugin install, with "Use a token instead" fallback); added `--oauth` mode (including project `.mcp.json`) and `agy` version detection to `packages/connect`; added `proof:antigravity-plugin` and expanded `proof:oauth`, `proof:studio-connect`, and `proof:agent-platform`.

2026-11-24 (`feat/mcp-references-and-critique`): Added two MCP tools for visual reference inspection and unbiased server-side review: `get_references` (`POST /api/agent/references`, `lib/agent/agent-references.ts` — SSRF-safe `fetchPublicImage` + `sharp` JPEG resize + optional X-ray lasso region crops, up to 4 non-muted refs primary-first, interleaved native MCP image blocks; plus `annotation`/`roles`/`regionCount` added to `buildCanvasSummary` & `get_design_brief`) and `critique_design` (`POST /api/agent/critique-design`, `lib/agent/agent-critique.ts` — resolves components and the selected breakpoint before rendering and running deterministic `runChecks` and `checkTaste`. An explicit, recognized `authorModel` enables cross-family visual critique with issue regions mapped to `sectionIds` and `nodeIds`. The daily cap `STUDIO_OS_AGENT_DAILY_CRITIQUES` defaults to 100/user/day and is consumed at the visual judge call). New proofs: `proof:agent-references`, `proof:agent-critique`.

2026-11-23 (`claude/funny-darwin-nem91q`): `convex/_generated/` is now real Convex codegen output, not the hand-written `anyApi` stub, so every `api.*` call is type-checked. Fixed the 12 type errors this exposed at their root (query trios in `convex/designMemory.ts` were typed as mutations; `withDecodedCanvasState` widened `null` to `undefined`; admin Pinterest page read a `message` the actions never return; storage ids branded as `Id<"_storage">`). After changing anything in `convex/`, run `npx convex dev --once` (with no login, `CONVEX_AGENT_MODE=anonymous` makes a throwaway local deployment) and commit `convex/_generated/`; the CI job `convex-codegen` fails if it is stale.

2026-11-22 (Production UI/UX Polish on `feat/production-ui-ux-polish`, after PRs #68, #69, #70 merged to `main`): Eliminated all remaining dark-mode breaks, off-spec radii (`rounded-lg`/`rounded-xl`), `backdrop-blur`, and hardcoded light chrome across 45 editor files (`DesignNodeInspector` + 8 inspector primitives + adaptive `ColorPickerPopover`, all 15 menus/popovers/toolbars/modals with `.editor-shell` portal scoping, `CanvasArtboard`/`VerificationStrip`/`CanvasCode`/`CanvasNote`/`CanvasReference` + `Intent`/`Taste` sub-panels); added WCAG AA muted contrast (`>= 5.0:1`), `.editor-shell :focus-visible` & `prefers-reduced-motion` (`U-09`), ARIA keyboard `LayersPanelV3` tree navigation, Figma-style Zoom preset popover in `MiniRail`, Next.js production `error.tsx`/`not-found.tsx`/`loading.tsx` boundaries (`U-02`), and `proof:editor-polish` (7/7).

2026-11-22 (PR 1 — M2A Agent Fluency, Agent-Authored Loop, Gemini/All-Clients Connect & Live Co-Editing on `feat/dogfood-mcp-gemini-coedit`): Landed MCP protocol hardening (`Accept` normalization, `maxDuration=120`, shared `STUDIO_OS_MCP_INSTRUCTIONS`), `B-09`/`B-16` validator & agent-ops fixes, Agent-Authored IR v7 loop (`get_design_brief`, `submit_design`, `proof:agent-authored-design`), Plan `018` (`get_render` native MCP image content + `canvasUrl` deep links, `proof:agent-render`), Plan `017` (`canvasPresence` two-way selection + `get_selection` + live `select_on_canvas` overlay, `proof:agent-selection-presence`), Plan `020` extended (`packages/connect` CLI + `extensions/gemini/` native Gemini CLI extension + multi-client UI for Gemini CLI, Antigravity, Cursor, Claude Code, Codex, `proof:studio-connect`), and Plans `021` + `022` (node-by-node artboard merge, undo/redo rebasing, camera/selection/prompt preservation, pointer/text gesture hold, `proof:canvas-merge` 49/49).

2026-11-19 (Sprint 3, Track 3A): **Sprint 2 engineering merged to `main` ([PR #61](https://github.com/litterthanlit/studio-os/pull/61) Track 2B: Plans `008`–`013`, `R-04`, `G-05`, `B-23`; [PR #62](https://github.com/litterthanlit/studio-os/pull/62) Track 2A: IR v7 `icon`/`input`/`svg`, `G-17` shadows, Anthropic `json_schema`).** **Sprint 3 Track 3A (`sprint-3/track-3a-taste-check-and-canvas-changes`) landed**: Plan `031` (`check_taste` deterministic HTML + artboard taste check with verdict, factual readings, element-level CSS/`patch_node` fixes, locked-down Chromium collector, `proof:taste-check` A0–A25 + B1–B17) and Plan `026` (`get_canvas_changes` CSS-level diff + snapshot read/ensure without patching `canvasDocuments` + `nodeIdAttributes` across IR v6+v7 TSX/HTML exports, `proof:canvas-changes` 24/24).

2026-11-19 (Sprint 2, Track 2B): **Sprint 1 merged to `main` ([PR #60](https://github.com/litterthanlit/studio-os/pull/60), `61264d1`)** and 7 stale draft PRs (#5, #20, #21, #24, #25, #27, #37) closed. **Sprint 2 Track 2B (`sprint-2/taste-brain-and-eval-hygiene`) landed**: closed all 6 M1 Taste Memory cracks (Plans `008`–`013`), fixed `R-04` (taste gate & repair now resolve measured/learned/explicit palette instead of model-guessed `knobVector` palette), fixed `G-05` (button→text taste repair copies `content.label` into `content.text`), and fixed `B-23` (moved eval pair screenshots out of `evalPairs` into `evalPairImages` loaded only for the active unlabelled pair). New proofs: `proof:reference-ignore`, `proof:taste-degraded`, `proof:intent-regions`, `proof:eval-queue`.

2026-11-19 (Sprint 1): **Sprint 1 ("Stop the Bleeding") merged to `main` via PR #60 (`61264d1`).** Landed: Track 1A silent bug fixes (cross-family `critique()` in visual-loop-v3 with deadline guard, mobile refine viewport, `brief.breakpoint`, `runChecks()` in engine verify, section validator, conditional Noto Sans Symbols fallback), Plan `024` (`flexGrow`), Plan `025` (mobile overrides + content-hashed mobile classes + mobile artboard exports), Plan `019` (90-day agent token expiry), security hardening (Anonymous auth gated behind `ENABLE_ANON_DEV_AUTH` + UI gated on `NEXT_PUBLIC_ENABLE_ANON_DEV_AUTH`, SSRF-safe public image fetchers trusting only own Convex `/api/storage/`, HTTP security headers), dev/test route and dead legacy code removal, Plan `006` (critical advisories eliminated, `next@16.4.6`, `sharp@0.35.5`, CI critical-advisory gate + real-Chromium smoke job), and Plans `014` & `015` (entry-doc sync + M2A master plan amendment). CEO decisions locked: Convex stays source of truth (`.studio/*.design.json` repo spec parked), narrow HTML import follow-up Plan `032` frozen/rejected.

2026-11-14: Nick moved agent fluency ahead of M3. The master plan has a new milestone, M2A "With the agent" (section 6A): selection and presence both ways, a render and a canvas link for agents, the brief out and a checked design in, HTML in, editing one artboard together, and one command to connect. Entry docs synced with the code (plan 014 in `plans/`). Benchmark v2 on 2026-11-06: the harness lost to raw Sonnet 10 to 2 with 2 ties.

2026-11-06: **PR #23 (M0 + M1) and every follow-up fix are merged to `main` and live on studio-os.io** ([PR #28](https://github.com/litterthanlit/studio-os/pull/28), merged 2026-11-06). The notes below are the history of how that landed; where they say "not merged" or "on this branch", read "on `main`".

2026-09-24: milestones M0 (Phase 0, tasks 0.1–0.10) and M1 (Phase 1, tasks 1.1–1.10) implemented on branch `claude/vigilant-einstein-6zi4no`, [draft PR #23](https://github.com/litterthanlit/studio-os/pull/23). One commit per task; every Phase 0 and Phase 1 gate passes, plus `proof:multi-ref-fusion` and `proof:section-regen`. Not merged yet.

2026-11-04: on top of PR #23, branch `claude/vigilant-brown-03rxap` moves model calls off OpenRouter: Claude models go to Anthropic directly, and Haiku 5.5 replaces Gemini for measuring, classifying, tagging and judging. Merge it after PR #23.

2026-11-05: deployment state and traps, for the session finishing the Atlas plan.
- **Live site** (`studio-os.io`) runs `main`. On 2026-11-05 this branch was promoted to production by mistake and crashed the canvas (`designMemory:listPreferences` does not exist on the production Convex), so production was rolled back to `main`. After that rollback Vercel stops auto-assigning production: promote the next production build by hand.
- **Never promote a preview to production.** It ships the code without the Convex functions and tables. Go live by merging: PR #23, then this branch. To make Convex deploy with every production build, set `CONVEX_DEPLOY_KEY` (production key, Vercel Production only) and the Vercel build command `npm run vercel-build`.
- **Convex:** production `famous-bandicoot-640`, dev `abundant-viper-482`; the dev deployment has PR #23's tables (`npx convex dev --once` from this branch). Vercel Preview uses the dev deployment (`NEXT_PUBLIC_CONVEX_URL`). `CONVEX_INTERNAL_API_SECRET` is the same value in Vercel (Production + Preview) and both Convex deployments. `ANTHROPIC_API_KEY` is set in Vercel (Production + Preview) and in Convex.
- **Sign-in on test copies:** branch preview URLs show "Continue as a local user" (guest sign-in, no email), decided by hostname at runtime because this Vercel project exposes no `VERCEL_ENV` at build time. The dev deployment now has `JWT_PRIVATE_KEY` / `JWKS` (set 2026-11-05). Magic link on dev needs `SITE_URL` on the dev deployment = the branch preview URL; Google sign-in needs `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` on dev and the dev callback URL in Google Cloud.
- **Live-site bug fixed only by PR #23:** generating with several large references fails with "Request Entity Too Large" (references are sent as data URLs on `main`).
- **Open security item:** the Anonymous auth provider is now gated behind `ENABLE_ANON_DEV_AUTH=true` in `convex/auth.ts` (set ONLY on the dev Convex deployment; keep unset on prod `famous-bandicoot-640`). Also rotate and split `CONVEX_INTERNAL_API_SECRET` between prod and preview.
- **UI:** an audit and a high-fidelity mockup of a simpler editor (one prompt bar, two-tab inspector) exist as artifacts; implementing them is waiting on Nick's approval.

2026-11-05 (later): the eight-step browser QA of the test copy passes on this branch after these fixes (each commit says what it measured):
- **API auth:** browser calls to `requireAuth` routes sent no token, so every signed-in generation got 401. `components/api-auth-fetch.tsx` attaches the Convex Auth JWT to same-origin `/api/` calls. **`main` has the same bug**, so generation on the live site likely fails for signed-in users.
- **Canvas saves:** `canvasDocuments.state` is now stored as a JSON string (`lib/canvas/canvas-state-codec.ts`); a generated tree exceeded Convex's 16-level nesting limit and every save failed. This is the live confirmation of 0.6; the Phase 3 question is still Nick's.
- **300 s cap:** an engine run is one serverless call. `generateV6DesignVariants` skips the taste retry after 100 s and variants after 190 s; screen sets start no new screen after 180 s and end `partial`.
- **Editor:** run progress labels; mobile screen-set artboards keep mobile width; `migrateToSingleArtboard` no longer rewrites screen sets on load (it promoted, then would have deleted, screens); the Intent Card survives reload via the prompt-history entry.
- **Still open:** section regeneration (`/api/canvas/generate-component`) returned 500 once, not investigated; headless Chromium cannot start on Vercel (`libnss3.so`), so the visual-refine pass never runs; a run killed at 300 s stays `running`; Restyle reuses whatever text is in the prompt box.

## Resume point

**Current program:** `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`, built on the evidence in `docs/superpowers/plans/2026-09-22-architecture-review-design-brain.md`.
- **M0 + M1 + M2 PRs (#35–#57) are merged on `main`** (except drafts #37 and #53). The production build deploys Convex itself (`CONVEX_DEPLOY_KEY` + `npm run vercel-build`), so going live means merging to `main`. Never promote a test copy.
- **Nick's go-ahead (2026-11-06):** finish M2 through M6 in plan order, one PR per milestone (split smaller where needed), each branched from `main`, each passing `npm run verify` plus every `proof:*` script, each QA'd on its Vercel test copy in a headless browser with screenshots before Nick merges. Gate the Anonymous auth provider off on production before launch. Ask Nick before changing production settings or data. **Amended 2026-11-14:** after M2 comes M2A (master plan section 6A), then M3 to M6.
- **Open items:**
  1. **Fixed on `claude/fervent-hamilton-c2dm6k` (2026-11-06):** server-side Chromium on Vercel. Root cause: concurrent renders on a cold instance raced `@sparticuz/chromium`'s one-time unpack (2/3 parallel renders failed with `spawn ETXTBSY` on the test copy; `libnss3.so` is the same race a moment later). One unpack per process now. With screenshots working the visual-refine pass ran again and pushed runs past 300 s, so the pipeline passes a run deadline (start + 270 s) to every optional pass, and the refine loop now scores its regeneration instead of discarding it (QA: 4 → 6, kept). `GET /api/render/probe` (signed in) renders a fixture and reports the exact failure; `npm run qa:preview -- <url> render-probe generate` checks both on a test copy.
  2. The live half of 0.6. The 2026-11-05 QA hit Convex's 16-level nesting limit on a real save, which confirms (a). `canvasDocuments.state` is now a JSON string, so depth no longer limits saves; the 1 MiB document size still does. Phase 3 stays in plan order unless Nick says otherwise.
  3. `proof:model-routes` live cached-token check, the §2 M0 and §1.4 M1 demos: need `ANTHROPIC_API_KEY` in the proof environment.
  4. Still unexplained from the 2026-11-05 QA: one section-regeneration 500, runs killed at 300 s stay `running`, Restyle reuses the prompt box text.
  5. **Function storage (2026-11-06, `claude/trim-function-storage`):** the Hobby 10 GB Functions Storage cap was exceeded (each deployment kept seven 63 MB Chromium copies). Screenshots now use `@sparticuz/chromium-min`, pinned to `133.0.0`, and download the pack on cold start (`CHROMIUM_PACK_URL`, default GitHub release; bump both together). `vercel.json` deploys only `main` automatically: for a preview of a branch, use Vercel → Deployments → Create Deployment, then `npm run qa:preview -- <url> render-probe generate`.
- **QA tooling:** `npm run qa:preview -- <test-copy-url> [flow…]` (Playwright; adds the bypass header only for the test copy's origin; signs in as a local user; screenshots in `qa-screenshots/`). `npm run proof:all` runs every `proof:*` script plus `security:regression`.
- **Seen in QA, not yet fixed:** a generated desktop hero rendered empty, and the mobile artboard broke a headline letter by letter. M2's overflow checks should flag both.
- **Next:** Merge the production UI/UX polish PR (`feat/production-ui-ux-polish`), then connect your coding agent via MCP (`Gemini CLI` / `Antigravity` / `Cursor` / `Claude Code` / `Codex`) and dogfood Studio OS to design `litt.md`. After dogfooding, proceed to Track 3C (Atlas M3 stress-test matrix) and Benchmark v2 re-measurement. The judge-agreement threshold in `docs/VERIFY.md` is still undecided. An independent audit and executor plans are in `plans/README.md`.

**Platform state:**
- **Shared document.** The signed-in editor and agents still share one `canvasDocuments` row and `revision` counter. The live canvas route is `UnifiedCanvasPage` → `UnifiedCanvasView` only.
- **One engine pipeline (1.2).** The editor, agents and the benchmark all run `lib/engine/pipeline.ts`: resolveAssets → analyzeReferences → buildBrief → compileTaste → generate → verify → persist. Steps checkpoint into Convex `generationRuns` (JSON-string checkpoints), and failed runs resume from the failed step. The editor starts runs via `POST /api/engine/runs` and follows the run row (`watchQuery`, or polling when local). Progress labels come only from real step events.
- **Design Memory (1.1).** Convex `tasteLayers` (derived / explicit / learned), `tokenSets`, versioned `designBriefs`, `referenceAnalyses` (per owner + asset hash + analyzer version), `preferences` and `assets`. The 0.4 `designState` API reads and writes these layers and migrates the legacy `projectDesignState` row.
- **Intent Engine (1.3, 1.4).** Pixels are measured (OKLab palette, projection-profile grid, type ratio from vision text boxes), and one labelled vision call perceives qualities with evidence bboxes. The brief assigns roles per reference (explicit > annotation > inferred), records conflicts and at most 3 questions, and derives directives with provenance. `briefCacheKey` invalidates derived taste. Every image in every model call is labelled "Image N · id · weight · role".
- **Layered taste compile (1.5).** `lib/taste/compile.ts` layers derived ← explicit ← learned (in scope) plus measured brief directives. HARD numeric directives come only from measured values ≥ 0.7 or explicit overrides, and the archetype is a weighted hint. Legacy profiles produce byte-identical directive text.
- **Preferences (1.6).** Variant picks, section regenerations, edits at approve / regenerate / idle boundaries, and reverts become scoped `proposed` preferences (content edits are ignored). A headless `PreferenceLearning` hook at the canvas root writes them. Accepted ones feed the learned layer.
- **Models (1.10).** Call sites use `modelFor(route)` (`MODEL_ROUTES`, env `MODEL_ROUTE_*`). Claude models call Anthropic directly (`lib/ai/anthropic-chat.ts`, `ANTHROPIC_API_KEY`); OpenRouter serves only non-Claude overrides. Sonnet 4.6 runs perceive / generate / variant; Haiku 5.5 runs measure, classify, tag and the two in-loop judges (`judge`, `judgeRealtime`), which are the same family as the generator; the pairwise benchmark judge (`pairwiseJudge`) defaults to `openai/gpt-5` and refuses a same-family model (`MODEL_ROUTE_JUDGE` can move it). Proof: `proof:anthropic-chat`. The design prompt is a stable cacheable prefix (schema, rules) plus a per-request suffix.
- **Live Build (1.9).** The base generation streams. `lib/engine/stream-parse.ts` emits each completed top-level section onto the run, and desktop artboards render them with flat skeletons. The final tree is validated as before.
- **UI (1.7, 1.8).** The prompt panel has Intent sliders (explicit knobs + Restyle), the Intent Card and Taste Memory. References have role chips (keys 1–7), the X-ray overlay (X toggles, Esc exits) and a region lasso.
- **Agent writes.** They go through `writeCanvasWithRebase`: on `CANVAS_REVISION_CONFLICT` it reloads, re-applies the operations and retries (up to 3). `select_on_canvas` reports `selection.persisted: false` until presence ships (3.4).
- **Async runs.** MCP `generate_screen` / `generate_screen_set` return a `runId` at once and execute with `after()`. Agents poll with `get_run`. Screen sets end `complete | partial | failed` and list missing screen ids.
- **Uploads, telemetry, fonts.** References upload to Convex file storage (2048px). Model calls go through `tracedCompletion` / `tracedStreamCompletion` into `modelCalls`. Screenshots and exports load the design fonts.
- **Constraints carried over.** Convex writes stay dirty-fingerprint only, with an 8s trailing debounce. Transient editor state (`designSignals`, `prompt.liveSections`) is never persisted. Open docs PR #5 is unrelated. Do not regress `extensions/cursor/`.

## Product

Studio OS is a **design harness**: references → taste extraction → HARD/SOFT/AVOID directives → V6 DesignNode JSON → infinite canvas. Benchmark: raw 5/10, harnessed 9/10, delta +4. Treat that as historical: it comes from a text-summary scorer graded against the same taste profile, one editorial set. Benchmark v2 ran on 2026-11-06: the harness lost to raw Sonnet 10 to 2 with 2 ties. Benchmark v2 in the master plan (task 2.5) replaces it. Debut is already shipped.

## Invariants

- Debut is shipped — do not reopen or rebuild it
- Do not rebuild PageNode / V5
- Do not invent canvas / digest / attn surfaces
- Do not skip proof gates that already exist
- `convex/_generated/` is committed real codegen; never hand-edit it or restore the stub
- Convex is truth; localStorage is cache only. (`docs/superpowers/specs/2026-11-07-design-files-in-repo.md` proposes making the repository the truth for repo-linked projects; parked per CEO decision 2026-11-19.)

## Where to read (in order)

1. `SESSION.md` (this file) — resume, invariants, canonical paths
2. `CLAUDE.md` — commands, DesignNode, file map, design system
3. `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md` — current program: milestones, tasks, proof gates
4. `AGENTS.md` — roles (CEO / COO / Creative Director / QA) after the resume is clear
5. `extensions/cursor/` — only when installing or debugging the live MCP plugin

## Architecture

Do not re-learn this from the plugin folder.

- **V6 DesignNode** (`frame | text | image | button | divider`): `lib/canvas/design-node.ts`
- **Canvas state + reducer:** `lib/canvas/unified-canvas-state.ts`, `lib/canvas/canvas-reducer.ts`
- **Renderer:** `app/canvas-v1/components/ComposeDocumentViewV6.tsx`
- **Convex canvas:** `convex/schema.ts` (`canvasDocuments`), `convex/projects.ts` (`persistCanvasState` via `loadCanvas` / `saveCanvas` / agent saves), dirty-only writes in `lib/canvas/canvas-save-policy.ts`, shared write helpers in `lib/canvas/canvas-document.ts`, signed-in reconcile in `lib/canvas/canvas-convex-sync.ts`, agent presence in `lib/canvas/agent-presence.ts`
- **Engine:** `lib/engine/pipeline.ts`, `lib/engine/steps/*`, `lib/engine/run-store.ts`, `app/api/engine/runs/route.ts`; editor client in `lib/engine/client.ts`
- **Intent + taste:** `lib/intent/{measure,perceive,brief,conflicts,labels,reference-actions}.ts` → `lib/taste/compile.ts` (layers) → `lib/canvas/directive-compiler.ts` → `lib/canvas/design-tree-prompt.ts` (prefix + suffix) → `lib/canvas/generate-design-core.ts`
- **Design memory:** `convex/designMemory.ts`, `lib/design-memory/{types,client}.ts`; preferences in `lib/taste/preferences.ts`
- **Plugin (product MCP, not coding-agent memory):** `extensions/cursor/README.md`

## Canonical paths

Paths the next agent should open instead of rediscovering the tree from `extensions/cursor/`:

- `SESSION.md`
- `CLAUDE.md`
- `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
- `docs/superpowers/plans/2026-09-22-architecture-review-design-brain.md`
- `AGENTS.md`
- `README.md`
- `package.json`
- `convex/schema.ts`
- `convex/projects.ts`
- `lib/canvas/design-node.ts`
- `lib/canvas/unified-canvas-state.ts`
- `lib/canvas/canvas-reducer.ts`
- `lib/canvas/canvas-context.tsx`
- `lib/canvas/canvas-convex-sync.ts`
- `lib/canvas/canvas-document.ts`
- `lib/canvas/canvas-save-policy.ts`
- `lib/canvas/canvas-content-hash.ts`
- `lib/canvas/agent-presence.ts`
- `app/canvas-v1/components/AgentCanvasPresence.tsx`
- `app/canvas-v1/components/CanvasCode.tsx`
- `lib/agent/canvas-agent-ops.ts`
- `app/api/agent/canvas/route.ts`
- `docs/VERIFY.md`
- `docs/proofs/convex-canvas-limits.json`
- `lib/agent/agent-generation.ts`
- `lib/agent/agent-runs.ts`
- `lib/agent/agent-design-state.ts`
- `lib/agent/canvas-write-rebase.ts`
- `lib/agent/mcp-tool-registry.ts`
- `lib/agent/agent-references.ts`
- `lib/agent/agent-critique.ts`
- `convex/designState.ts`
- `convex/generationRuns.ts`
- `convex/assets.ts`
- `lib/canvas/intent-classifier.ts`
- `lib/canvas/font-links.ts`
- `lib/canvas/taste-edit-tracker.ts`
- `lib/canvas/reference-upload.ts`
- `lib/ai/model-router.ts`
- `lib/ai/model-telemetry.ts`
- `lib/canvas/directive-compiler.ts`
- `lib/canvas/design-tree-prompt.ts`
- `lib/canvas/generate-design-core.ts`
- `lib/project-store.ts`
- `convex/designMemory.ts`
- `lib/design-memory/types.ts`
- `lib/engine/pipeline.ts`
- `lib/engine/types.ts`
- `lib/engine/stream-parse.ts`
- `lib/intent/brief.ts`
- `lib/intent/perceive.ts`
- `lib/intent/reference-actions.ts`
- `lib/taste/compile.ts`
- `lib/taste/preferences.ts`
- `lib/taste/intent-sliders.ts`
- `app/canvas-v1/components/intent/ReferenceXray.tsx`
- `app/canvas-v1/components/ComposeDocumentViewV6.tsx`
- `extensions/cursor/README.md`

## Plugin vs coding agents

`extensions/cursor/` is a thin Agent/Cursor plugin: remote MCP URL + `STUDIO_OS_API_TOKEN`. Use it to list projects, read compact canvas state, and patch DesignNodes on a live Studio OS project.

Do **not** use it as:

- the codebase map
- session memory
- a substitute for `CLAUDE.md` / this file

## Proof

```bash
npm run proof:session-continuity
```

That gate fails if this file drifts (missing sections, dead canonical paths, or entry docs that no longer point here). When you touch an area, also run its `proof:*` script in `package.json`:

| Area | Proof scripts |
|---|---|
| Canvas sync, code items, agent presence | `proof:convex-canvas-sync`, `proof:canvas-save-throttle`, `proof:code-on-canvas`, `proof:agent-presence` |
| Phase 0 (M0) | `proof:render-fonts`, `proof:intent-routing`, `proof:taste-feedback`, `proof:app-ui-capability`, `proof:agent-platform`, `proof:agent-runs`, `proof:agent-write-rebase`, `proof:convex-canvas-limits`, `proof:model-telemetry` |
| Phase 1 (M1) | `proof:design-memory`, `proof:engine-pipeline`, `proof:intent-measure`, `proof:intent-engine`, `proof:taste-compile`, `proof:preferences`, `proof:model-routes`, `proof:stream-parse`, `proof:intent-sliders`, `proof:intent-ui` (plus `proof:multi-ref-fusion`, `proof:section-regen` for regression) |

`npm run verify` (lint + typecheck + build) is green as of M1.

## How to update this file

End of any session that lands work or changes the resume:

1. Set **Last updated**
2. Rewrite **Resume point** in 2–5 sentences (what landed, what is next, what is blocked)
3. Keep **Invariants** unless Nick changes them
4. Add or remove **Canonical paths** when those files move
5. Run `npm run proof:session-continuity`
6. Commit `SESSION.md` with the work
