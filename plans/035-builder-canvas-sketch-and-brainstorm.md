# Plan 035 — The Builder Canvas: Freehand Sketch, Spatial & Eyes Vision, and Visual Brainstorm Harness

**Status:** Approved for execution (Phases 1–3; Phase 4 deferred behind `lib/engine` benchmark gate)  
**Branch:** `feat/builder-canvas-sketch-brainstorm`  
**Owner:** Studio OS Builder Canvas

## Goal

Turn Studio OS into **THE builder harness / canvas** — uniting:
1. **Freehand Sketching & Redlining (`Sketch (B)`)** on blank canvas or directly over artboards, live previews, frames, and references.
2. **Spatial & Eyes Vision via `get_render`** so connected coding agents (Claude Code, Cursor, Antigravity, Codex) literally see sketches, redlines, references (with X-ray regions & roles), comments, and compiled taste context in one tool they already know.
3. **Visual Brainstorm & Option Boards on `AgentDirection`** so agents can hold multi-turn visual conversations AND call **`present_visual_options`** to place **2–4 taste-calibrated visual options side-by-side** on the canvas, automatically bringing up/focusing the canvas via `?direction=<id>` deep-links and live sync, with tactile **`Pick this`** and **`Sketch over`** controls on every option.

**Additive guarantee:** Zero existing tools, MCP tools (33), artboard exports, taste checks, or planned capabilities are removed or broken. `lib/engine/*` is untouched across Phases 1–3 so benchmark harness work (`docs/superpowers/plans/2026-11-07-harness-beats-raw.md`) runs with zero interference.

---

## Core Architectural Decisions (Hardened)

1. **First-class `SketchItem` (`kind: "sketch"`), separate from `FrameItem` / `Pen (P)`**
   - `Pen (P)` remains precision Bezier vector authoring.
   - `Sketch (B)` creates `SketchItem`s — pure thinking/redline layers that never enter DesignNode HTML/TSX exports, auto-layout trees, or taste checks.
   - Sketches **never** sync between desktop and mobile responsive counterparts (`responsiveSyncArtboardIds` skips `kind: "sketch"`).

2. **Compact, safe stroke storage (Convex 1 MiB safe, zero SVG injection)**
   - **No `pathD` in storage.** Smooth quadratic SVG paths (`buildSmoothSketchPathD`) are derived deterministically from `points` at render/snapshot time. One source of truth, zero arbitrary agent-supplied SVG path strings.
   - **Single quantized flat point format:** `points: number[]` storing `[x0, y0, x1, y1, ...]` as half-pixel integers (`Math.round(localPx * 2)`), simplified on `pointerup` with Ramer–Douglas–Peucker (`ε = 1.5px`).
   - **Per-canvas byte budget + per-item caps:** max `150` strokes per `SketchItem`, max `256` simplified points (`512` ints) per stroke, and a hard **`128 KB` serialized byte budget across all `SketchItem`s on a canvas** enforced in `sanitizeSketchItems` (invoked in `stripCanvasForPersistence` and `normalizeRemoteCanvasState`).

3. **Predictable `SketchItem` geometry, redline targeting, grouping, and merging**
   - **Target-relative coordinates:** When `targetItemId` is set (drawn over an `artboard`, `frame`, `code`, or `reference`), `sketch.x` and `sketch.y` are stored **relative to the target item's `(x, y)`** (`resolveSketchWorldRect(sketch, items)` resolves absolute canvas coordinates at render/hit-test/snapshot time). Moving an artboard/reference moves its redlines in lockstep automatically. Deleting the target item converts attached sketches to free-floating (`targetItemId: null`, preserving their world `(x, y)`) instead of losing or breaking them.
   - **Predictable session grouping (no surprise proximity magnet):** Strokes append to the active `SketchItem` while `activeTool === "sketch"` stays active on the same `targetItemId`. Leaving Sketch mode, pressing `Esc`, or starting a stroke over a different target starts a new `SketchItem`.
   - **True 3-way stroke merge against `base` (`mergeSketchItems`):** Diffs `strokes` by `stroke.id` against `base` (identical pattern to `mergeAgentDirections`) so strokes erased locally stay erased when merging concurrent agent writes.
   - **Grouped highlighter opacity:** All `"highlighter"` strokes in a `SketchItem` render inside a single `<g opacity={0.35}>` so overlapping passes do not darken into muddy bands.
   - **Shortcuts & colors:** Bare `B` enters Sketch mode (verified no conflict with `Cmd+B` bold in `useCanvasKeyboard.ts`). Bare `E` toggles Eraser **only while `activeTool === "sketch"`** (never stolen globally). Curated 5-swatch ink palette uses neutral default ink (`#1A1A1A` light / `#F0F0F2` dark), accent `#4B57DB`, distinct redline vermilion `#DC2626` (visually distinct from `#E11D48` Alt-hover spacing guides), amber `#D97706`, and emerald `#059669`.

4. **Extend `get_render` — no duplicate snapshot route, no second rasterizer**
   - Reuse `app/api/agent/render/route.ts` (auth, per-caller `inFlight` lock, `STUDIO_OS_DISABLE_SCREENSHOT`, hardened Chromium with `script-src 'none'` CSP & `lockDownPage`, `sharp` resize, `rememberRevision`, `canvasUrl`).
   - Add optional parameters to `get_render`:
     - `sketchId?: string` — renders the sketch plus its `targetItemId` (if any) and nearby overlapping items (artboards, frames, references with X-ray boxes/roles, notes/comments, `CodeItem` static wireframe cards).
     - `region?: { x: number; y: number; width: number; height: number }` — renders any arbitrary spatial region of the canvas.
     - `includeSketches?: boolean` (defaults to `true`) — when rendering a normal `artboardId`/`itemId`, automatically composites any visible redline `SketchItem`s targeting or overlapping that item!
     - `includeEyesContext?: boolean` (defaults to `true` for `sketchId`/`region`) — attaches structured `spatialItems`, `openComments`, `activeReferences` (roles, weights, X-ray region count, annotations), and `tasteSummary` (from `effective-design-state.ts`) alongside the PNG image block.
   - Single renderer (hardened Chromium only — no separate SVG→`sharp` rasterizer, avoiding font/layout divergence).

5. **Extend `AgentDirection` — no 3rd conversation model; Agent (MCP) first**
   - Extend `AgentDirection` in `lib/canvas/unified-canvas-state.ts` & `lib/canvas/agent-direction.ts` with backwards-compatible optional fields:
     - `kind?: "direction" | "brainstorm"` (default `"direction"`)
     - `status`: `"pending" | "in_progress" | "options_ready" | "picked" | "done" | "dismissed"`
     - `sketchItemIds?: string[]`
     - `referenceItemIds?: string[]`
     - `messages?: DirectionMessage[]` (max `40` messages; each has `id`, `role: "user" | "agent" | "assistant"`, `authorLabel?`, `text`, `understanding?`, `questions?` (max 3), `options?` (max 4), `artifacts?`, `createdAt`)
     - `pickedOptionId?: string | null`
   - Reuses `agentDirections` persistence, `meaningfulCanvasPersistPayload` hashing, `mergeAgentDirections` (extended with true 3-way `messages` merge by `message.id`), dock badge, `get_directions`, and `update_direction` (extended to accept `reply` message payloads).
   - Adds **one** genuinely new MCP tool: **`present_visual_options`** (34 MCP tools total).
     - Atomically lays out **2–4 visual options side-by-side** (each either a V6 `DesignNode` `ArtboardItem` or a live interactive `CodeItem` preview calibrated with project tokens/fonts), creates or updates a `kind: "brainstorm"` `AgentDirection` (`status: "options_ready"`), and returns `{ directionId, canvasUrl, optionItems }` where `canvasUrl` carries `&direction=<id>`.
     - If Studio OS is already open, real-time Convex sync detects the arriving `options_ready` brainstorm direction, auto-fits the viewport onto the option row (when idle, or shows a crisp toast CTA when mid-gesture), and opens the Brainstorm view in the `K` drawer.
     - If the user is in Claude Code / Cursor / Antigravity / Codex, `STUDIO_OS_MCP_INSTRUCTIONS` and all 4 extension skills instruct the agent to inspect references/taste (`get_design_brief` + `get_references` + `get_render`) before calling `present_visual_options`, and immediately open/print `canvasUrl`.
   - Every visual option item on canvas renders a clean counter-scaled header bar (`Option A · Title`) with **`Pick this`** (sets `pickedOptionId`, `status: "picked"`, appends pick message so the connected agent sees it immediately) and **`Sketch over`** (switches to `Sketch (B)` focused on that option).

---

## Phased Execution Plan

Hotspot files (`unified-canvas-state.ts`, `canvas-reducer.ts`, `canvas-merge.ts`, `canvas-agent-ops.ts`, `mcp-tool-registry.ts`, `UnifiedCanvasView.tsx`, `PromptComposerV2.tsx`) are edited strictly sequentially — never in parallel.

### Phase 1 — Freehand Sketch & Redline Foundation (`Sketch (B)`)
- **Pure module (`lib/canvas/sketch-path.ts`):**
  - `SketchStroke`, `SketchToolStyle`, `SKETCH_INK_SWATCHES`, `MAX_SKETCH_STROKES`, `MAX_SKETCH_POINTS`, `MAX_CANVAS_SKETCH_BYTES = 131072`.
  - `simplifySketchPoints` (RDP), `quantizeSketchPoints` / `dequantizeSketchPoints` (half-pixel integer flat array), `buildSmoothSketchPathD`, `computeStrokeBounds`, `resolveSketchWorldRect`, `appendStrokeToSketch`, `hitTestSketchStroke`, `detachSketchFromTarget`, `sanitizeSketchItem`, `enforceCanvasSketchByteBudget`.
- **State, reducer, sync & merge:**
  - `lib/canvas/unified-canvas-state.ts`: add `SketchItem` (`kind: "sketch"`) to `CanvasItem` union.
  - `lib/canvas/canvas-reducer.ts`: add `ADD_SKETCH_STROKE`, `ERASE_SKETCH_STROKE`, `UPDATE_SKETCH`, `CLEAR_SKETCH` (all preceded by `PUSH_HISTORY`); handle `DELETE_ITEMS` / `REMOVE_ITEM` by detaching any child sketches to free-floating world coordinates; keep `responsiveSyncArtboardIds` strictly non-syncing for sketches.
  - `lib/canvas/canvas-persistence.ts` & `lib/canvas/canvas-convex-sync.ts`: run `enforceCanvasSketchByteBudget` on save and remote normalize.
  - `lib/canvas/canvas-merge.ts`: true 3-way `mergeSketchItems(base, local, remote)` by `stroke.id` (preserves erasures).
- **UI & tools:**
  - `app/canvas-v1/components/EditorIcons.tsx`: add `IconSketchBrush` (`14×14`, `proof:editor-icons` compliant).
  - `app/canvas-v1/components/EditorTransportBar.tsx` & `EditorShortcutsModal.tsx`: add `Sketch (B)` right beside `Pen (P)`.
  - `app/canvas-v1/components/CanvasSketchOverlay.tsx`: smooth pointer-capture drawing + session-scoped grouping + target hit-test (`artboard` | `frame` | `code` | `reference`) + Eraser stroke hit-test.
  - `app/canvas-v1/components/SketchSubBar.tsx`: quiet single-row floating sub-bar above dock when `activeTool === "sketch"` (`Pen` | `Marker` | `Highlighter` | `Eraser (E)` + 5 ink swatches + `Brainstorm →` button).
  - `app/canvas-v1/components/CanvasSketch.tsx`: renders strokes (highlighter grouped inside `<g opacity={0.35}>`), resolves target-relative world rect, zoom-independent `SelectionOutlineOverlay`, counter-scaled `Sketch N` header pill + visibility & quick actions.
  - `app/canvas-v1/components/inspector/SketchItemInspector.tsx` + `InspectorPanelV3.tsx` + `LayersPanelV3.tsx`: right-rail Sketch inspector & Layers Sketches section.
  - `app/canvas-v1/components/UnifiedCanvasView.tsx` & `app/canvas-v1/hooks/useCanvasKeyboard.ts`: wire `B`, sketch-only `E`, render `CanvasSketch` & `CanvasSketchOverlay` & `SketchSubBar`.
- **Gate:** `npm run proof:sketch-canvas` + `npm run proof:editor-icons` + `npm run proof:canvas-merge` + `npm run verify`.

### Phase 2 — Spatial & Eyes Vision on `get_render`
- **Composite stage module (`lib/render/canvas-snapshot.ts`):**
  - `computeRenderStageBounds(items, opts)` (for `sketchId`, `region`, or `itemId` + `includeSketches`).
  - `buildCanvasCompositeDocument(items, bounds, opts)` rendering z-ordered static HTML+SVG stage (DesignNode artboards/frames/text via `designNodeToHTML`, SSRF-safe `ReferenceItem`s with X-ray lasso boxes & role badges, `CodeItem` static wireframe/summary cards, `NoteItem` stickies/comment pins, `ArrowItem`, and `<svg>` `SketchItem` strokes with grouped highlighter `<g opacity={0.35}>` and optional item ID badges). Hardened `renderCspMetaTag("design")` (`script-src 'none'`).
  - `buildSpatialEyesContext(items, bounds, effectiveDesignState)` returning `includedItems`, `openComments`, `activeReferences`, and `tasteSummary`.
- **Extend existing render route & MCP tool:**
  - `app/api/agent/render/route.ts`: support `sketchId`, `region`, `includeSketches` (default `true`), and `includeEyesContext` through the existing auth / `inFlight` / `STUDIO_OS_DISABLE_SCREENSHOT` / hardened Chromium / `sharp` / `rememberRevision` / `canvasUrl` pipeline.
  - `lib/agent/canvas-agent-ops.ts` & `lib/agent/agent-design-brief.ts`: add compact `sketches` summary (`id`, `name`, `strokeCount`, `targetItemId`, `worldBounds`, `visible`) to `buildCanvasSummary` & `get_design_brief`.
  - `lib/agent/mcp-tool-registry.ts` & `extensions/**`: extend `get_render` input schema & description; update `STUDIO_OS_MCP_INSTRUCTIONS`.
- **Gate:** `npm run proof:canvas-snapshot` + `npm run proof:agent-render` + `npm run verify`.

### Phase 3 — Visual Brainstorm & Agent Option Boards on `AgentDirection`
- **Extended Direction & Brainstorm contract (`lib/canvas/agent-direction.ts`):**
  - Add `kind?: "direction" | "brainstorm"`, `DirectionMessage`, `BrainstormOption`, `DirectionArtifactRef`, `sketchItemIds`, `referenceItemIds`, `pickedOptionId`, statuses `options_ready` & `picked`, caps, sanitizer, and `formatAgentDirectionBrief` updates.
  - Extend `mergeAgentDirections` in `lib/canvas/canvas-merge.ts` with true 3-way message merge by `message.id`.
  - Add reducer actions `APPEND_DIRECTION_MESSAGE`, `PICK_BRAINSTORM_OPTION`, `CLEANUP_UNPICKED_OPTIONS` in `lib/canvas/canvas-reducer.ts`.
- **MCP `present_visual_options` + `&direction=` deep-link:**
  - `lib/agent/canvas-url.ts`: support `&direction=<id>` in `buildCanvasUrl` / `parseCanvasDeepLink`.
  - `lib/agent/canvas-agent-ops.ts`, `app/api/agent/canvas/route.ts`, `lib/agent/mcp-tool-registry.ts`, `extensions/{claude-code,cursor,gemini,antigravity}/**`:
    - Extend `update_direction` to append structured `reply` messages (`understanding`, `questions`, `options`, `artifacts`).
    - Add **`present_visual_options`** MCP tool (34 tools total): atomically lays out 2–4 visual options side-by-side (`ArtboardItem` or live `CodeItem` preview with optional project token CSS variables & font links injected via `code-preview-doc.ts`), creates/updates the `kind: "brainstorm"` `AgentDirection`, sets `status: "options_ready"`, returns `{ directionId, canvasUrl, optionItems }`.
    - Update `STUDIO_OS_MCP_INSTRUCTIONS` & all 4 extension skills so agents inspect Eyes (`get_design_brief`, `get_references`, `get_render`) and present visual options + open `canvasUrl` whenever brainstorming.
- **Canvas Visual Option Cards & Drawer UI:**
  - `app/canvas-v1/components/BrainstormOptionBadge.tsx`: counter-scaled top bar on any `ArtboardItem` / `CodeItem` linked to an active brainstorm option (`Option A · Title`, summary tooltip, **`Pick this`**, **`Sketch over`**).
  - `app/canvas-v1/components/BrainstormView.tsx` inside `PromptComposerV2.tsx` (`Direction | Brainstorm` switch in `K` drawer): attached sketch & active reference pills, multi-turn thread messages (`understanding`, clickable clarifying question pills, visual option cards with jump-to-canvas links), `Waiting for agent` + `Copy brainstorm brief`, and `"Keep only picked"` cleanup.
  - `UnifiedCanvasView.tsx`: parse `&direction=` on load (fit viewport to option items + open drawer), auto-focus/toast when live `options_ready` arrives from an agent write, wire `Sketch over` directly into `Sketch (B)` targeting that option.
- **Gate:** `npm run proof:brainstorm-loop` + `npm run proof:direction-handoff` + `npm run proof:all` + `npm run verify` + real-Chromium visual check in Light & Dark themes.

### Phase 4 — Deferred (Post-Benchmark / Post-Agent Proof)
- Built-in Studio OS **Engine** brainstorm partner (`modelFor("brainstorm")`, `/api/canvas/brainstorm`) using the exact same `AgentDirection` thread contract + `lib/engine` sketch bridge + hardened live prototype builder (with size cap & broken-compile proof), scheduled once Agent mode proves the loop and coordinated with `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`.
