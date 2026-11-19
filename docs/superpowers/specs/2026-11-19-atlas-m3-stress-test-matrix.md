# Atlas M3: App Model, Fixtures, and Stress-Test Matrix

Status: Approved for Sprint 3 Track 3C (2026-11-19). Implements the core of Master Plan §8 Tasks 4.7 (App Model), 4.8 (Data Slots & Fixtures), and 4.9 (Stress Test Matrix).

## What it is

A single happy-path artboard hides the states where real product interfaces break: empty lists, loading skeletons, server/permission errors, 12+ repeated rows, long internationalized names, pseudo-localized strings (+35% expansion), right-to-left (RTL) layouts, dark surfaces, 200% text scaling (WCAG 1.4.4), and 320px / 375px / 768px viewports.

Track 3C introduces three cohesive, offline-verifiable layers built directly on top of the locked-down Chromium renderer (`lib/render/render.ts`) and deterministic verification engine (`lib/verify/scan.ts`):

1. **App Model (`lib/app-model/`)**: a typed screen-state graph (`AppModel`: `surfaces`, `states`, `transitions`, `fixtures`, `acceptance`), transition graph validation, per-viewport coverage matrix (`designed | implemented | verified | missing`), and migration from existing artboard `screenRole` / `screenPurpose` metadata.
2. **Deterministic Fixtures (`lib/app-model/fixtures.ts`)**: seeded generators for names, long names, emails, amounts, dates, pseudo-localization (`pseudoLocalize`), and RTL (`toRtlText`), plus immutable repeat-expansion (`expandFixtureRepeats`) for list/table templates.
3. **Stress-Test Matrix (`lib/stress-test/`)**: transforms a `DesignNode` artboard immutably across all 14 M3 stress recipes (`empty`, `loading`, `error`, `forbidden`, `success`, `many`, `long-text`, `pseudo-loc`, `rtl`, `dark`, `text-200`, `viewport-320`, `viewport-375`, `viewport-tablet`), renders all recipes inside a single-browser locked-down batch session (`lib/stress-test/render-batch.ts`, or tree-only when screenshots are disabled), evaluates `runChecks`, produces a structured `pass | warn | fail | incomplete` matrix with base-derived `fixes` (`applyStressFixes`) cleanly separated from recipe-specific `advisories`, and exposes the matrix to coding agents via `POST /api/agent/stress-test` and MCP tool `stress_test_screen`.

## The 14 Stress-Test Recipes

| Recipe ID | Category | Viewport | Breakpoint | What it stresses |
|---|---|---|---|---|
| `empty` | data-state | 1440×900 | desktop | Replaces list/data content with an empty-state shell; verifies layout stays structured and readable |
| `loading` | data-state | 1440×900 | desktop | Replaces content blocks with muted skeleton placeholders |
| `error` | data-state | 1440×900 | desktop | Injects a high-contrast error banner + retry action into the screen shell |
| `forbidden` | data-state | 1440×900 | desktop | Renders a 403 permission-denied surface inside the shell |
| `success` | data-state | 1440×900 | desktop | Injects a confirmation banner and verified state badges |
| `many` | cardinality | 1440×900 | desktop | Expands repeated rows/cards to 12 items to test vertical rhythm and grid/flex stability |
| `long-text` | copy | 1440×900 | desktop | Substitutes seeded long names, long emails, wide currency amounts, and long headings |
| `pseudo-loc` | i18n | 1440×900 | desktop | Applies deterministic accented pseudo-localization (~35–40% longer strings wrapped in `[... ]`) |
| `rtl` | i18n | 1440×900 | desktop | Mirrors horizontal row alignment/text alignment and substitutes realistic Arabic copy |
| `dark` | theme | 1440×900 | desktop | Remaps light canvas/card surfaces to dark surfaces (`#0F1115` / `#181B22`) to catch unadapted dark text contrast failures |
| `text-200` | a11y | 1440×900 | desktop | Scales typography to 200% (`fontSize * 2`) to catch clipped/squeezed/overflowing text |
| `viewport-320` | viewport | 320×640 | mobile | Resolves mobile overrides and renders at 320px width (WCAG 1.4.10 Reflow) |
| `viewport-375` | viewport | 375×812 | mobile | Resolves mobile overrides and renders at 375px width (standard phone + 44×44 touch targets) |
| `viewport-tablet` | viewport | 768×1024 | desktop | Renders desktop layout at 768px tablet width to catch rigid pixel-width overflow |

## Auto-Fixes, Advisories, and Incomplete Status

- **Base-derived `fixes`**: `collectStressFixes` runs tree checks once on the unmodified desktop `baseTree` so distorted recipe values (200% font sizes, RTL-mirrored padding, mobile-override padding, dark-surface colors) NEVER leak into `fixes`. Mobile-only `touch` and rigid-width `overflow` fixes are verified against each node's own rendered box and emitted strictly under `responsiveOverrides.mobile` so desktop base styles are never overwritten. `applyStressFixes(tree, matrix)` applies them immutably, and `patch_node` accepts XSS-sanitized `responsiveOverrides`.
- **Separate `advisories`**: recipe-specific, dark-mode-only, tablet-only, synthetic-node, or non-auto-fixable findings are returned in `advisories` (`{ id, nodeId, check, recipes, severity, message, reason }`) and never mixed into `fixes`.
- **`incomplete` cell status**: when Chromium is unavailable or the hard deadline expires before a recipe renders, cells with 0 errors are marked `status: "incomplete"` (`incompleteReason: "render-unavailable" | "deadline"`) — never `"pass"`.

## Agent Route & MCP Tool

- **`POST /api/agent/stress-test`**:
  - `maxDuration = 60`, `deadlineMs = 35_000` (with hard timer abort + single-browser teardown).
  - Plan 005 auth-before-rate-limit: `authorizeAgentRequest(req)` → `readGuardedJson` (`namespace: "agent-stress-test"`, `limit: 15/hr`, `subjectKey: agentRateLimitSubject(preAuth)`) → `authorizeAgentProjectAccess(req, projectId, preAuth)`.
  - Per-caller in-flight concurrency guard (429 on overlap, released in `finally`).
  - Read-only: never mutates the canvas; returns the matrix (`cells`, `fixes`, `advisories`, `summary`).
- **MCP tool `stress_test_screen`**: registered in `lib/agent/mcp-tool-registry.ts` and documented in `extensions/cursor/skills/studio-canvas/SKILL.md`.

## What it does not do (out of scope for Track 3C)

- Does not add a Convex `appModels` table or new canvas editor views (Flow / Atlas canvas UI comes in M4).
- Does not call LLMs ("Design missing states" AI generation remains a follow-up that invokes the existing `lib/engine` pipeline with these fixtures and recipes).
- Does not modify `lib/render/*` or weaken any existing verification check.

## Proof Gates

- `npm run proof:app-model`: Billing flow with 6 states, valid/invalid transition validation, coverage counts per viewport, `screenRole` migration, and deterministic fixture generators.
- `npm run proof:stress-test`:
  - Part A (offline / CI): all 14 recipes transform cleanly and immutably, catch seeded breakages, apply auto-fixes cleanly, deterministic results, route & MCP registration verified.
  - Part B (real Chromium; skipped cleanly with 1 SKIP line when `STUDIO_OS_DISABLE_SCREENSHOT=true`): renders seeded Billing screen across real Chromium recipes, catches real layout/overflow/touch/contrast breakages, applies `applyStressFixes`, re-renders in Chromium, and proves breakages clear.
