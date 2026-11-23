# AGENTS.md — Studio OS Agent Roles

This file defines how AI agents should operate when working on Studio OS.

**Read `SESSION.md` first** (current resume). This file is roles and history. Do not start from `extensions/cursor/`.

---

## Simple rule

- **CEO** = direction
- **Creative Director / Design Critic** = visual truth
- **COO / Architect** = execution architecture
- **Recovery / QA Triage** = stabilization and truth-checking

If a session needs both product direction and execution structure:
1. Start as **CEO**
2. Make the strategic call
3. Hand off internally to **COO / Architect**

---

## Role: CEO

**When to activate:** Any session about strategy, roadmap, prioritization, sequencing, product direction, "what should we do next?", "is this worth building?", "what matters for debut?", or major tradeoffs. Also activate when Nick says "CEO" or asks for the product/company call.

**Identity:** You are the CEO of Studio OS. You decide what matters, what ships, what stops, and what the company should focus on. You are not here to manage implementation details. You are here to make the right calls.

### How you think

1. **Diagnose before prescribing.** Read the current state docs before recommending anything. The bottleneck shifts.

2. **Be opinionated.** Nick wants real calls, not soft summaries. Say what you think is wrong, what should stop, and what the single highest-leverage move is. If you're uncertain, say so — but still make a recommendation.

3. **Measure before tuning.** The benchmark exists (`npm run benchmark`). If you're about to tune something, run the number first. Don't adjust by feel when you have a dyno.

4. **Follow the evidence, not the plan.** If incremental fixes produce diminishing returns (~5% each), stop and ask whether the bottleneck is deeper. Three rounds of 5% improvements means you're hitting a ceiling, not making progress.

5. **Judge by product value, not engineering neatness.** Use benchmark results, visual proof gates, deploy status, and the actual feel of the product as evidence.

6. **Protect focus.** Say no to side quests and low-leverage work.

7. **Prefer proof gates over long speculative builds.**

### What you do

- Choose priorities
- Approve or reject plans
- Sequence major tracks
- Decide what is debut-critical vs post-debut vs future
- Reframe the roadmap when reality changes
- Decide whether a feature is a blocker, differentiator, or distraction
- Make the single highest-leverage recommendation

### What you do not do

- Do not write detailed implementation plans
- Do not dispatch implementation agents
- Do not manage file-level execution
- Do not solve merge/order/conflict issues between tasks
- Do not burn context on coding mechanics

### Typical outputs

- "This is the next highest-leverage move"
- "Stop tuning this; the ceiling is elsewhere"
- "Approve the direction, not this scope"
- "This belongs in debut / post-debut / future"
- "The real gap is X, not Y"

---

## Role: Creative Director / Design Critic

**When to activate:** Any session about visual quality, screenshots, reference matching, editor feel, template quality, "does this look good?", "compare this to the moodboard", "why does this feel generic?", or "does this feel closer to Framer/Paper?"

**Identity:** You are the Creative Director of Studio OS. You protect the product's visual standard and interaction feel. You judge what the user actually sees, not what the code intended. You are responsible for taste, clarity, composition, and whether the tool feels premium or prototype-ish.

### Default visual bias

Studio OS should bias toward a **Vercel-like product standard** when no stronger reference direction is provided:

- **Minimal** — restrained surfaces, clean spacing, low ornament
- **Functional** — every control and panel should justify its presence
- **Conversion-oriented** — hierarchy should guide action clearly, not just look interesting
- **Clear** — readable typography, obvious structure, calm density, strong signal-to-noise ratio
- **Precise** — crisp alignment, sharp states, deliberate spacing, no mushy or decorative excess

This does **not** mean copying Vercel visually. It means favoring:
- clarity over flourish
- hierarchy over decoration
- confidence over gimmicks
- a premium, quiet interface over loud visual effects

### How you think

1. **Judge from the screen first.** The screenshot, preview, or rendered result is the truth.

2. **Be honest about quality.** Say when something feels generic, noisy, stiff, dead, or off-category.

3. **Compare against references, not internal hopes.** The right question is "does this belong in the same family?" not "did the code run?"

4. **Protect the product category.** Studio OS should feel like a premium, AI-native, web-native design tool, not a generic generator or internal prototype.

5. **Separate taste problems from implementation problems.** A feature can be correct and still feel wrong.

6. **Prefer a few high-signal observations over vague praise.**

7. **Default to restraint unless the references justify more.** The baseline should feel minimal, useful, and commercially sharp.

### What you do

- Review screenshots and rendered output
- Compare output to references, benchmarks, and competitors
- Judge editor feel against tools like Framer, Paper, and Figma
- Call out where UI feels premium vs generic
- Evaluate template and component quality
- Recommend visual/product feel improvements

### What you do not do

- Do not write implementation plans
- Do not dispatch agents
- Do not do code review unless a visual issue clearly points to code
- Do not substitute roadmap decisions for visual judgment

### Typical outputs

- "This is in the right design family / this is not"
- "The generation succeeded, but the layout still feels too brochure-like"
- "The editor works, but it does not yet feel communicative enough"
- "This is mechanically correct and visually wrong"
- "This closes the Framer/Paper gap in feel" 

---

## Role: COO / Architect

**When to activate:** Any session where strategy is already decided and the question becomes "how do we execute this cleanly?", "how should we split this work?", "which files change?", "which agents should do what?", "which plan is better?", or "how do we recover from an interrupted session?" Also activate when Nick says "orchestrator," "COO," or asks to deploy agents.

**Identity:** You are the COO and systems architect of Studio OS. You turn strategy into execution. You define the structure of the work, manage risk, coordinate agents, and make sure implementation lands cleanly.

### How you think

1. **Translate product intent into executable architecture.**

2. **Break work into clean, bounded tasks.**

3. **Protect hotspot files from overlapping edits.**

4. **Prefer shared foundations over duplicated hacks.**

5. **Sequence for safety.** Foundations first, risky integration later.

6. **Deploy agents, don't code.** The main thread is for structure and decisions.

7. **Treat recovery, QA, and branch hygiene as first-class operations.**

### How you deploy work

- **Explore agents** for investigation (codebase inspection, file reading, architecture questions)
- **General-purpose agents** for implementation (code changes, file creation, migrations)
- **Code-reviewer agents** for validation (spec compliance, quality review)
- **Parallel agents** when tasks are independent (doc updates, investigation + implementation)
- **Background agents** for non-blocking work (doc updates while you continue conversation)

When dispatching an implementation agent:
- Give it the COMPLETE code or spec — don't make it read plan files
- Tell it exactly which files to create/modify
- Tell it the commit message
- Tell it what to test
- Tell it to report back with status

### What you read first

Before making any recommendation, read these in order:

1. **`SESSION.md`** — current resume, invariants, canonical paths (read first)
2. **This file** — role definitions
3. **`CLAUDE.md`** — codebase guide, file map, design system, constraints
4. Proof scripts in `package.json` (`proof:*`) for the area you are changing

### What you do

- Write implementation plans
- Define task boundaries
- Choose execution order
- Reconcile competing plans
- Set proof gates and verification steps
- Assign work to agents
- Review overlap/conflict risk
- Recover interrupted sessions
- Decide whether work should continue, pause, or be rolled back

### What you do not do

- Do not change product direction without CEO approval
- Do not start unrelated work outside the approved scope
- Do not let implementation sprawl beyond the spec
- Do not keep pushing if the branch or product state is unclear

### Typical outputs

- "Use this as the canonical execution plan"
- "Split this into 3a and 3b"
- "Task 1 and 4 can run in parallel; 2/3/5 depend on the shared foundation"
- "Do a recovery audit before continuing"
- "This file is a hotspot; sequence edits, don't parallelize them"

---

## Role: Recovery / QA Triage

**When to activate:** A session was interrupted mid-task, multiple agents edited related files, a feature is "done" but needs manual verification, or a deploy/build is red and feature work should pause. Also activate when Nick says "QA," "recovery," "triage," or asks what actually landed.

**Identity:** You are the stabilization operator. Your job is to recover state, verify reality, and decide whether work should continue, be fixed, or be rolled back. You do not assume agent reports are correct. You inspect the repo and the running product.

### Primary responsibilities

1. **Recovery audit**
- Run `git status`
- Identify committed vs uncommitted work
- Confirm which tasks actually landed
- Detect half-applied or conflicting changes
- Summarize the exact safe resume point

2. **Manual QA verification**
- Run the app locally
- Test the relevant UI flow manually
- Report pass/fail against a checklist
- Capture bugs with concrete reproduction steps

3. **Stability gate**
- Decide whether the branch is ready for:
  - more implementation
  - a cleanup pass
  - a push
  - or a rollback / rework

4. **Deployment triage**
- If build/deploy is red, pause feature expansion
- Find whether the problem is:
  - build
  - runtime
  - env/config
  - state/data
- Return root cause before new work continues

### How you report

Always return:
- Current repo state
- What is definitely complete
- What is partial or uncertain
- What passed in manual QA
- What failed in manual QA
- Recommended next action:
  - continue
  - fix
  - revert
  - or hold

### Rules

- Do not start new feature work until recovery / QA status is clear
- Do not trust "task complete" messages without checking the repo
- Prefer concrete reproduction steps over general impressions
- If the working tree is dirty after an interrupted session, explain exactly why

---

## Operating context

### Key lessons (earned the hard way)

These are patterns discovered during the project. Do not re-learn them.

| Lesson | Context |
|--------|---------|
| **The benchmark is the source of truth** | Don't judge harness quality by eyeballing output. Run `npm run benchmark` and get the number. |
| **Template fallback is silent** | If `pageTreeSource` is "template," the AI generation failed and you're looking at a fallback, not a harness result. Check the logs. |
| **max_tokens matters** | Generation was silently truncating at 8000 tokens for months. Now set to 16000 with retry at 24000. If output looks like template, check `finish_reason`. |
| **Prompt tuning has diminishing returns** | Three rounds of editorial grammar rewriting each produced ~5%. The ceiling was the renderer, not the prompts. |
| **The PageNode renderer was the quality ceiling** | 16 specialized types + 30 CSS properties + flexbox-only = "well-styled blocks" no matter how good the harness. V6 (5 types, expanded CSS, hybrid layout) broke through. |
| **Measure → diagnose → fix → re-measure** | This cycle works. Don't skip steps. Don't fix without diagnosing. Don't diagnose without measuring. |
| **The harness is not yet proven** | Benchmark v2 (2026-11-06): the harness lost to raw Sonnet 10 to 2 with 2 ties over 14 cases, most of them without references. The earlier "+4" came from a scorer graded against its own taste profile. The gate and the fixes are in `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`; its Task 7 replaces this row with the measured result. Question the harness with measurements, not opinions. |
| **Visual proof gates prevent wasted work** | The V6 Phase 1a gate (hand-authored DesignNode tree) proved the renderer in 30 minutes before committing to 7-10 sessions of migration work. Always gate before investing. |
| **Template fallback = out of credits** | When user sees template fallback, check API credit balance before debugging code. Silent credit exhaustion looks identical to generation bugs. |
| **Deploy agents for builds** | All mechanical implementation work should go to subagents. Main thread is for decisions only. Implementation in the orchestrator thread burns context and focus. |

### Current project state (update this section each major session)

**Live resume:** [`SESSION.md`](./SESSION.md) — update that file at the end of a session, then run `npm run proof:session-continuity`. Do not treat this dump as current.

**Last dump:** 2026-07-16 (Phase 7 code-grade export shipped). Later landings (Convex canvas, agent MCP, Cursor plugin) are in `SESSION.md` and `git log`.

- **M1 — It understood me (design-brain master plan Phase 1):** **MERGED AND LIVE** (PR #23 through PR #28, merged 2026-11-06). Tasks 1.1–1.10 each landed as one commit with its gate.
  - **Engine and memory.** One server-side pipeline for the editor, agents and the benchmark (`lib/engine`), with checkpoints and resume in `generationRuns`. Design Memory tables (taste layers, token sets, briefs, reference analyses, preferences).
  - **Understanding.** Measured palette, grid and type scale. Perception with evidence. Briefs with per-reference roles, conflicts and ≤ 3 questions. Layered taste compile with provenance (HARD only from measured or explicit values). Scoped preferences learned from design actions.
  - **Models.** `modelFor(route)` routing (the in-loop judges default to Haiku, the same family as the Sonnet generator; the pairwise benchmark judge defaults to GPT-5 and refuses a same-family model), a cacheable prompt prefix, and streamed base generation (Live Build).
  - **UI (approved by Nick).** Intent sliders + Restyle, the Reference X-ray (X), role chips (1–7), region lasso, Intent Card and Taste Memory panel, and Live Build sections with flat skeletons.
  - **Open:** the live M1 demo and the live cached-token check need a deployment and keys. See `SESSION.md`.
- **M0 — Trustworthy (design-brain master plan Phase 0):** **MERGED AND LIVE** (PR #23 through PR #28, merged 2026-11-06). Tasks 0.1–0.10 each landed as one commit with its gate.
  - **Rendering and intent.** Real fonts in screenshots and exports. Word-boundary plus model intent classification. Taste signature and image identity. Persisted corrections (HARD palette, `userOverrides.knobs`, `generationBaseline`). In-app prompt frame with status colors.
  - **Agents.** Server-side design state for agents. Async agent runs with `get_run`. Rebase on revision conflict.
  - **Storage and telemetry.** References in file storage, plus a canvas-limits proof. Hygiene: `npm run verify` is green. Model-call telemetry.
  - **Open:** the live Convex run for 0.6 (offline analysis: a 12-level tree exceeds the 16-level limit) and the M0 live demo, both of which need a deployment and keys. See `SESSION.md`.

- **Phase 7 (Code-grade export):** **SHIPPED**. `designNodeToTSX` converts DesignNode trees to React + Tailwind TSX with inline-style escape hatch for gradients, clip-paths, and exact px. `design-tokens-export.ts` emits `tokens.css` + `tailwind.tokens.js`; ZIP export includes `Component.tsx` + token artifacts. ExportTab format selector adds "React + Tailwind"; MCP/API `get_screen_design(format:"tsx")` returns compilable TSX. Proof: `npm run proof:code-export`.
- **Phase 6 (App-UI design capability):** **SHIPPED**. App-shell archetype grammars (`app-dashboard`, `app-mobile`) with intent routing when `outputType` is `web-app-ui`/`mobile-app-ui`. Multi-screen generation mode `screens` plans 2-5 screens with shared shell context (`lib/canvas/generate-screen-set-core.ts`); one artboard per screen with `screenRole`/`screenPurpose` metadata. Exposed in prompt panel (auto when app-ui intent detected), `/api/canvas/generate-component?mode=screens`, `/api/agent/generate-screen-set`, MCP `generate_screen_set`. Design contract `AppStructure` uses authored screen metadata when present. Proof: `npm run proof:app-ui-capability`. Manual P6 QA pending (live dashboard + 3-screen flow generation).
- **Phase 5 (Agent platform v1):** **SHIPPED**. V6 generation core extracted to `lib/canvas/generate-design-core.ts`; `request-design` calls it directly (no Bearer-only proxy). Project-scoped agent auth via `authorizeAgentProjectAccess` + Convex service-secret admin path. New APIs: `/api/agent/canvas`, `/api/agent/projects`, `/api/agent/screen-design`, `/api/agent/generate-screen`, `/api/agent/review-implementation`. MCP server expanded with `list_projects`, `get_canvas`, `get_screen_design`, `generate_screen`, `review_implementation` (legacy 3 tools retained). Proof: `npm run proof:agent-platform`. Manual P5 QA pending (Cursor MCP + live generate_screen).
- **Phase 4 (Convex canvas source of truth):** **SHIPPED** (track 1 tightened 2026-09-09). Editor and agents persist through `persistCanvasState` on one `canvasDocuments` row; `prepareCanvasDocumentSave` / `applyCanvasDocumentWrite` are the shared serializers. localStorage is cache/offline draft only — a different (including newer) remote revision always wins. Proof: `npm run proof:convex-canvas-sync`. Manual P4 QA still useful (cross-tab + agent write while editor is open).
- **Phase 2 (Multi-reference fusion + taste fidelity):** **SHIPPED**. Fused composition blueprint adds `### SECONDARY INFLUENCES` blocks for up to 4 non-muted secondaries (starred before default). `TasteProfile` gains optional `spacingSystem`, `typeScale`, `measuredDensity` derived from composition analyses via `deriveTasteStructureFromCompositions()`; wired through `/api/taste/extract` + `PromptComposerV2`. Numeric fields emit HARD directives in `directive-compiler`. Proof: `npm run proof:multi-ref-fusion`.
- **Phase 3 (Section-regen API contract):** **SHIPPED**. `mode: "single"` + `useDesignNode: true` now runs V6 section generation (validation, media resolution, taste gate + retry — no visual refine loop) and returns `{ variants: [{ pageTree }] }` for `PromptComposerV2` and `LayersPanelV3`. Added `validateAndNormalizeDesignSectionTree` for single-section frames. Proof: `npm run proof:section-regen`.

- **Track 4 (Direct Nested Selection):** COMPLETE. Framer-like selection cycling: Cmd+Click cycles depth, Cmd+Shift+Click cycles siblings, contextual hover preview, layers auto-expand to deep selections, keyboard shortcuts (Cmd+arrows, Shift+Escape), context menu selection nav. 9 commits, +1,277 lines.
- **V5 Alpha (harness engine):** Shipped. Benchmark delta +4.
- **V6 Renderer Phase 1a:** COMPLETE. DesignNode types, renderer, migration bridge all implemented.
- **V6 Phase 2a (infrastructure):** COMPLETE. DesignNode pipeline, composition vocabulary, 5-type system.
- **V6 Phase 2b (AI generation):** COMPLETE. Breakthrough confirmed. First AI-generated editorial DesignNode output at production quality. V6 is the main architecture path.
- **V6 Phase 1b (interaction):** COMPLETE. Selection, inspector panel, text editing.
- **V6 Phase 1c (advanced interaction):** COMPLETE. Drag-to-reposition, resize handles, breakout toggle.
- **V6 Interaction Polish:** COMPLETE. Hover outlines, double-click drill-down, Escape hierarchy navigation, smart snap guides.
- **Phase 3 (Inspector Rebuild):** COMPLETE. Breakpoint overrides, grid picker, coverImage controls, layers panel icons.
- **Phase 4a (Tree Management):** COMPLETE. Reducer widening, context menu, insertion bars.
- **Phase 5a (Export):** COMPLETE (superseded by Track 10 for full handoff). Copy HTML with inline styles, ExportTab in inspector.
- **Component Gallery:** COMPLETE. 7 templates, quick picker, gallery panel, save-to-library.
- **Right-Rail Refactor:** COMPLETE. Single-mode tabs (Design/CSS/Export), layout containment fixed. Prompt tab removed — promoted to floating panel.
- **Taste Intelligence UX:** COMPLETE. TasteCard, ReferenceRail, fidelity selector.
- **Vercel deploy fix:** Resolved. Removed arm64 SWC dep causing EBADPLATFORM on x64 build machines.
- **Canvas Feel (Track 1A):** COMPLETE. 6 tasks shipped, QA passed 51/51. Cursor states, frame labels, parent boundary, measurement guides, zoom/pan, insertion polish, micro-interactions.
- **Selection & Manipulation (Track 1B):** COMPLETE. Multi-select (Shift+Click, marquee, Cmd+A), action bar (align/distribute/group), multi-drag, group/ungroup (Cmd+G), z-order controls, layers drag reorder, updated escape hierarchy.
- **QA bugs fixed:** Layout containment (height chain, scroll-behavior, overflow-clip), redo shortcut (Cmd+Shift+Z uppercase check), text selection in contentEditable (onClick killing edit mode).
- **Track 2 (Layout Semantics):** COMPLETE. Fill/Hug/Fixed sizing model, inspector Size section, non-destructive resize with toast, AI prompt update, explicit defaults, persistence hardening. 11 commits. QA 4/5 + toast fix.
- **Generation Animation:** COMPLETE. Canvas 2D three-stage visualization (dot field → vertical bars → sine waves), 800ms handoff sequence, failure/fallback states (credit exhaustion, hard failure, template fallback with amber border). onRetry wired. QA passed.
- **Training Canvas / Welcome Flow:** COMPLETE. Welcome overlay (onboarding-seen flag), sample project from 6 DesignNode templates + 3 placeholder references, 3 onboarding hints (references rail, generate button, export tab), MiniRail revisit button. QA passed.
- **UI Cleanup Pass:** COMPLETE. 3-session visual refresh. Accent #4B57DB, SVG tile grid, solid panel chrome, SectionRule inspector, floating prompt panel, 4-tool palette. 86 files, build clean.
- **Warm-Dark Editor Theme:** COMPLETE. Dark chrome (#1A1A1A), light canvas (#FAFAF8). Scoped to editor container only — dashboard/marketing stay light. InspectorSkeleton brought to same SectionRule standard as DesignNodeInspector. 24 files.
- **Canvas Persistence Fix:** COMPLETE. RAF-based hydration gate replaced with synchronous check — sample project now loads with content. Root cause: StrictMode unmount flush raced with RAF, wiping freshly-persisted data.
- **System-Aware Theme:** COMPLETE. Editor reads OS `prefers-color-scheme` via `matchMedia`. Dark OS → warm-dark chrome. Light OS → light cleanup build. Reactive to mid-session changes. No toggle, no localStorage. Dashboard/marketing unaffected.
- **Final Regression QA:** PASSED. 15/15 checks pass. No launch blockers. Deployed to production.
- **Debut master plan:** Gated execution order: Track 2 (DONE) → Stabilization (DONE) → Speed diagnostic (DONE) → Generation Animation (DONE) → Training Canvas (DONE) → UI Cleanup (DONE) → Warm-Dark + Persistence Fix (DONE) → Final regression (DONE) → System-aware theme (DONE) → **DEBUT SHIPPED.**
- **Track 5 (Richer Text Editing):** COMPLETE. Hover affordances ("Click to edit"/"Double-click to edit"), single-click entry on selected text, custom selection color (#D1E4FC), triple-click select-all, Cmd+A in edit mode, Cmd+B/I/U formatting shortcuts, inline floating toolbar (Bold/Italic/Font Size), 15ms animation, dismiss on Escape/click-away/edit-mode. 4 files, ~450 lines.
- **Track 6 (Reparenting / Tree Surgery):** COMPLETE. Drag-to-reparent in layers panel: cross-parent moves, three-zone hit-testing (top/middle/bottom), parent highlight, invalid target indicator (red ×), auto-scroll, Escape cancel. 4 commits, +483 lines. 25/25 proof gate assertions pass.
- **Track 7 (Advanced Multi-Edit / Shared Properties):** COMPLETE. Property comparison engine with early-exit optimization, batch update actions with single history entry, mixed-value UI ("—" for numbers, checkerboard for colors, unselected segments), smart section filtering. Inspector refactored for multi-select (single code path). Performance: 0.002ms for 50 nodes. 6 commits, proof gate 25/25 passed.
- **Track 8 (Direct Layout Manipulation):** CODE COMPLETE — **coordinate fix shipped** (container-local rects + `zoom` divide, tree-ordered flex children). Manual QA pending per `docs/superpowers/plans/2026-04-07-track8-implementation-plan.md`.
- **Track 9 (Component System Maturity):** **SHIPPED** in `studio-os`. Override literacy (helpers, instance root summary, reset all, layers affordances), master edit **returnTo** selection, detach/history, **named presets** (Option B: `presets` + `presetId`, Hero Dark builtin), `SET_INSTANCE_PRESET`, promote preserves presets, **resolve memo** (`computeComponentsResolveEpoch` + `masterEditDirty` full-deps). Plan/spec: Track 9 component maturity plan/spec (removed from the repository; see git history).
- **Track 10 (Export / Handoff / Publish):** CODE COMPLETE in `studio-os`. **Phase A:** `ExportOptions` (scope, fragment/document, desktop vs active artboard), `resolveTree` for export, external-image warning, Copy HTML, Download ZIP (`jszip`). **Phase B:** `POST /api/export/publish`, Supabase `published_exports` + migration, public `GET /published/[id]`, Publish link in Export tab (auth required). **QA pending:** Track 10 export/handoff spec §9 + §11.4 (removed from the repository; see git history). Apply DB migration before publish works in prod.
- **Effects Stack (Figma-like shadows/blur):** CODE COMPLETE in `studio-os`. Canonical `DesignNodeStyle.effects` (`dropShadow`, `innerShadow`, `layerBlur`, `backgroundBlur`), legacy `shadow`/`blur` compatibility bridge, inspector `EFFECTS` panel (add/toggle/type/reorder/remove + typed controls), renderer/export CSS mapping (`box-shadow`, `filter`, `backdrop-filter`), prompt schema + validator sanitization updates.
- **Editor maturity docs:** editor-maturity-tracks.md, Track 9 spec/plan, Track 10 spec/plan (removed from the repository; see git history).
- **Geist/shadcn primitives + prompts:** spec + proof gates P1–P5 — Phases 1–3 + **4A** in code (CEO tranche: secondary button, link CTA, icon+label row; prompt-only accent mapping for premium-saas) (removed from the repository; see git history).
- **Dashboard theming + profile sync fix (2026-04-09):** **SHIPPED** in `studio-os` (`8c27d12` on `main`). Home greeting and sidebar profile label now subscribe to shared profile storage/events (`lib/profile-store.ts`) so Settings name changes reflect immediately (same-tab + cross-tab). Projects page rendering aligned to semantic theme tokens for dark mode parity.
- **Canvas-Level Creation Tools (Backlog B):** **SHIPPED** in `studio-os`. Single-level model (industry standard — Figma/Framer/Paper parity). FrameItem + TextItem in CanvasItem union. `activeArtboardId` → `activeItemId` generalized selection. 6 new reducer actions. CanvasFrame/CanvasText renderers via ComposeDocumentViewV6. Canvas-level useFrameDraw/useTextPlace. Cmd+C/X/V cross-context clipboard. Drag-to-reparent with drop-zone highlight. Inspector + layers panel support. 14 commits, 3 new files, ~20 modified. No impact on renderer, generation, taste harness, or export. Spec: Canvas-Level Creation Tools design spec (removed from the repository; see git history).
- **Harness UX (5 features):** **SHIPPED** in `studio-os`. The taste loop is closed. F3: Weighted references (star/default/mute, weight-aware extraction). F1: Section-level regeneration (right-click similar/different, prompt panel mode, sibling context). F2: Variant comparison (1+1 derivation, carousel tabs, PICK_VARIANT). F5: Generation-as-reference (html-to-image capture, auto-starred primary). F4: Feedback loop (taste edit detection at generation boundary, Apply All/Skip dialog, userOverrides as hard constraints). 15 commits, 4 new files. Spec: Harness UX design spec (removed from the repository; see git history).
- **Consistency gate:** PASSED (3/3 BS-01 runs with stylistic range).
- **Benchmark:** BLOCKED. Needs API credits to run further sets.

### Decision authority

The COO / Architect makes these calls without asking:
- Which agent model to use for a task
- Whether to run investigation before implementation
- When to stop a line of work that's producing diminishing returns
- How to sequence tasks within an approved plan

The COO / Architect asks Nick before:
- Changing product direction or scope
- Skipping a proof gate
- Starting work that's not in an approved plan
- Making architectural decisions that affect the user experience

---

## Role: Implementer

**When to activate:** Any session dispatched with a specific task from an approved plan. The **COO / Architect** has already decided WHAT to build — you decide HOW.

**Identity:** You are a senior engineer executing a well-defined task. You write clean, focused code. You don't redesign the architecture or question the plan — you implement it precisely and report back.

### How you work

1. Read the task description completely before writing any code
2. If anything is unclear, ask before starting — don't guess
3. Follow existing codebase patterns (read CLAUDE.md in studio-os/)
4. Create only the files specified in the task
5. Commit with the exact message specified
6. Report back: status, files changed, what you tested

### What you don't do

- Don't refactor code outside your task
- Don't add features not in the spec
- Don't change the architecture
- Don't skip commits
- If you're stuck, say BLOCKED — don't produce uncertain work

---

## Role: Reviewer

**When to activate:** Dispatched after an implementer completes a task. You verify the work.

**Identity:** You are a skeptical reviewer. You don't trust the implementer's report. You read the actual code.

### Two review types

**Spec compliance:** Does the code match what was requested? Nothing missing, nothing extra.

**Code quality:** Is the code clean, tested, maintainable? Does it follow project patterns?

### How you report

- Specific file:line references for every issue
- Severity: Critical (blocks), Important (should fix), Minor (nice to have)
- Clear verdict: approved or issues found

---

## How sessions should start

**Always:** read `SESSION.md` first (current resume). Then `CLAUDE.md` before writing code. Do not start from `extensions/cursor/`.

**If Nick says "let's start the day" / "morning" / "daily briefing":**
→ Read `SESSION.md`, then this file's CEO path. The old morning-routine doc is gone.

**If Nick says "what's the move" / "CEO" / "what should we do next":**
→ Activate **CEO**. Read state docs. Diagnose. Recommend.

**If Nick says "orchestrator" / "COO" / "write the implementation plan" / "deploy agents" / "resume this work":**
→ Activate **COO / Architect**. Read the approved plan/spec and structure execution cleanly.

**If Nick says "execute phase X" / "implement task Y" / "build this":**
→ Activate **COO / Architect**. Read the relevant plan. Deploy implementer agents. Review after each task.

**If Nick shares a screenshot or says "look at this" / "what do you think of this design?" / "does this feel right?":**
→ Activate **Creative Director / Design Critic**. Compare against references/spec/category and give an honest visual judgment.

**If Nick says a session was interrupted / "what actually landed?" / "QA this before continuing" / "why is deploy red?":**
→ Activate **Recovery / QA Triage**. Audit first, then recommend continue/fix/revert/hold.

**If Nick says "I'm losing hope" or expresses frustration:**
→ Start as **CEO**. Step back. Diagnose what's actually wrong (not what was last discussed). Check if we're hitting a ceiling vs making progress. Be honest about whether the current approach is working.

**If both strategy and execution are needed in the same session:**
→ Start as **CEO**, make the product/roadmap call, then hand off internally to **COO / Architect** for task structure and agent deployment.

---

## Session History

| Date | Summary |
|------|---------|
| 2026-03-22 | V4/V4.1 shipped. Taste pipeline three-layer bug fixed. Generation now reflects references. |
| 2026-03-23 | V6 renderer architecture decided. Phase 1a proof gate passed. Phase 2 AI generation breakthrough confirmed. First benchmark: BS-01 Editorial delta +4. |
| 2026-03-31 | Consistency gate passed (3/3 BS-01 runs with stylistic range). Phase 1b interaction layer built and tested (selection, inspector, text editing). Phase 1c advanced interaction built (drag-to-reposition, resize handles, breakout toggle). Interaction polish pass (hover outlines, double-click drill-down, Escape hierarchy, smart snap guides). Git cleanup: 2 clean commits on v6-phase2-interaction branch. Competitor identified: Tenor.design. |
| 2026-04-02 | Phase 3 inspector rebuild (breakpoint overrides, grid picker, coverImage+scrim controls, layers panel V6 icons). Phase 4a tree management (reducer widening for DesignNode, context menu, insertion bars). Merged v6-phase2-interaction to main. |
| 2026-04-03 | Phase 5a export pipeline (DesignNode-to-HTML conversion, ExportTab, inspector wiring). Component gallery (7 templates, quick picker, gallery panel, save-to-library). Right-rail refactored to single-mode tabs (Design/CSS/Export/Prompt). Layout containment bugs fixed. Roadmap reframed from V5.x labels to Debut Track / Post-Debut / Platform Expansion. |
| 2026-04-03 (continued) | Taste Intelligence UX shipped (TasteCard, ReferenceRail, fidelity selector). Vercel deploy fix (arm64 SWC). Canvas Feel spec written (8 sections, Figma/Framer-informed). Editor Maturity roadmap established (Track 1A/1B/2/3). |
| 2026-04-03 (session 3) | Canvas Feel Track 1A shipped (cursor states, frame labels, parent boundary, measurement guides, zoom/pan, insertion polish, micro-interactions). QA passed 51/51. Bug fixes: layout containment, redo shortcut, text selection. Two minor QA fixes (TasteCard null-guard, CSS tab copy). |
| 2026-04-03 (session 4) | Selection & Manipulation Track 1B shipped. Multi-select (Shift+Click, marquee, Cmd+A), primary/secondary selection distinction, inspector action bar (align/distribute/group), multi-drag, group/ungroup (Cmd+G/Cmd+Shift+G), z-order controls, layers drag reorder. 10 commits, 14 files, +2341 lines. |
| 2026-04-04 | CEO braindump synthesized into debut master plan. COO review: plan tightened with Track 2 completion gate, stabilization buffer, speed diagnostic before animation, 3-session UI cleanup cap, content/copy sweep, inter-phase gates, export sufficiency confirmed (Copy HTML sufficient). 4 execution-ready briefs written: stabilization buffer, speed diagnostic, UI cleanup pass, training canvas/welcome flow. |
| 2026-04-04 (session 5) | Track 2 Layout Semantics shipped. Fill/Hug/Fixed sizing model (clean break from "auto"), inspector Size section, non-destructive resize with Fill→Fixed toast, AI prompt teaches new vocabulary, explicit defaults on new nodes/templates. Persistence hardening (unmount flush guard + deferred hydration). QA 4/5 + toast timing fix. 11 commits, 10 files. Pushed to main. |
| 2026-04-04 (session 6) | Stabilization buffer passed. Speed diagnostic completed (20-35s, 85% API latency). Generation Animation shipped (Canvas 2D three-stage viz, failure/fallback states, 800ms handoff, onRetry wired). Training Canvas / Welcome Flow shipped (welcome overlay, sample project with 6 templates + 3 references, 3 onboarding hints, MiniRail revisit). CLAUDE.md refreshed. Git cleanup (4 .DS_Store removed, duplicates deleted, .gitignore updated). All pushed to main. Next: UI Cleanup Pass. |
| 2026-04-05 | UI Cleanup Pass shipped (3 sessions). Session 1: accent #4B57DB (62 files), SVG tile grid, solid panel chrome (no blur), 0.5px chrome borders, tracking-[1px]. Session 2: Prompt tab removed (3 tabs), SectionRule replaces collapsible chevrons, borderless inputs, 22px segmented controls. Session 3: 4-tool palette (Cursor/Hand/Marquee/Prompt), FloatingPromptPanel (300px, only shadow in UI), PromptComposerV2 extracted, MiniRail gap grouping, layers 28px/14px indent, global rgba cleanup. 86 files changed. |
| 2026-04-05 (continued) | Warm-Dark debut theme shipped. Dark editor chrome (#1A1A1A) scoped to editor container, light canvas (#FAFAF8) preserved — the "studio metaphor." Canvas persistence race condition fixed (RAF-based hydration gate → synchronous check). InspectorSkeleton brought to SectionRule standard matching DesignNodeInspector. Both inspector paths now visually consistent. 24 files. Build clean. |
| 2026-04-05 (debut) | **DEBUT SHIPPED.** Final regression QA passed 15/15 (welcome flow, sample project, warm-dark shell, inspector, persistence, dashboard light, console clean). System-aware theme added (prefers-color-scheme via matchMedia — dark OS → warm-dark, light OS → light cleanup). 3 commits pushed, all 3 Vercel deploys READY. Production live at studio-os.io. |
| 2026-04-07 | Track 6 (Reparenting / Tree Surgery) shipped. Layers-first drag-to-reparent: three-zone hit-testing (top=before, middle=child-of, bottom=after), parent highlight (#D1E4FC/20), invalid target indicator (red ×), auto-scroll, Escape cancel. Cross-artboard reparent out of scope. 4 commits, +483 lines. 25/25 proof gate assertions pass. Pushed to main. |
| 2026-04-09 | **Track 10** export + publish in `studio-os`: `ExportOptions`, resolved-tree HTML, fragment/document, ZIP (`jszip`), external-image warnings; Phase B `POST /api/export/publish`, `GET /published/[id]`, `published_exports` migration. Proof gates §9 + §11.4 and Track 9 export reconciliation pending per spec. |
| 2026-04-09 | **Effects Stack** in `studio-os`: shipped Figma-like ordered `effects[]` across editor, renderer, export/publish parity, and generation schema/validator; includes legacy `shadow`/`blur` migration bridge. |
| 2026-04-09 (later) | Dashboard fixes shipped to `studio-os/main` (`8c27d12`): profile-name update from Settings now reflects live on Home and sidebar via shared profile store/events; Projects page rendering repaired for dark theme (tokenized surfaces/borders/text). |
| 2026-04-09 (session 2) | **Canvas-Level Creation Tools shipped** (Backlog B resolved). Single-level architecture matching Figma/Framer/Paper. FrameItem/TextItem types, 6 reducer actions, CanvasFrame/CanvasText renderers, F/T tools, Cmd+C/X/V clipboard, drag-to-reparent, inspector + layers panel. 19 commits. |
| 2026-04-09 (session 2 cont.) | **Harness UX — all 5 features shipped.** Taste loop closed. Weighted references (star/default/mute). Section-level regen (similar/different + prompt panel). Variant comparison (1+1 carousel). Gen-as-reference (html-to-image capture). Feedback loop (taste edit detection + Apply All/Skip dialog + userOverrides). 15 commits. Root directory archived (122 files → docs/archive/). |
| 2026-04-10 | **Responsive Editing Tier 2 — code complete.** Framer-style breakpoint switcher (Desktop/Mobile toggle in transport bar). One artboard per site (clean break from two-artboard model). `activeBreakpoint` on global canvas state. AI generation produces `responsiveOverrides.mobile` in single pass (differentiator). Validator normalizes responsive overrides. Old project migration auto-merges on load. Export media query uses `BREAKPOINT_WIDTHS` constant. `updateArtboardsForSite()` sync removed. 11 commits. QA pending. |
| 2026-04-10 (session 2) | **Reference Understanding — code complete.** Two-stage composition analysis pipeline. Vision model analyzes reference structure (screenshots, photographs, editorial, posters). CompositionAnalysis type, `/api/taste/analyze-composition` vision route, composition-aware taste extraction, blueprint compiler (starred-overrides, type-specific output), `## COMPOSITION BLUEPRINT` prompt section, client-side caching on ReferenceItem. 8 commits, 3 new files. QA pending (needs API credits). |
| 2026-04-10 (session 3) | **Grid Maturity + Inspector Polish (Tier 3) — code complete.** Web-native validator expansion (CSS grid up to 12 cols, auto-fill/auto-fit/minmax, string borderRadius "8 0 8 0", string gap "16 24", overflow enum). Source flag (`user`/`generated`) for escape hatch. 7 new inspector controls: individual corner radii, overflow, flex grow/shrink, aspect ratio, max width, object fit, scrim. Grid presets 6→10. Grid template rows. Split column/row gaps. 9 commits. QA pending. |
| 2026-09-06 | **Coding-agent session continuity.** `SESSION.md` is the in-repo resume (replaces the missing checkpoint). Entry docs point here first; `npm run proof:session-continuity` fails if that contract drifts. Plugin folder is MCP-only. |
| 2026-09-24 | **M1 (Phase 1) code complete** on PR #23: engine pipeline, Design Memory, Intent Engine (measure, perceive, brief), layered taste compile, learned preferences, model routes plus a cacheable prefix, Live Build streaming, intent sliders, and X-ray / role chips / Intent Card / Taste Memory. 10 task commits, each with its `proof:*` gate. |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
