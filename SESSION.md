# SESSION.md — coding-agent continuity

Read this file first. Do not start from `extensions/cursor/`. That folder is the live MCP plugin for editing user canvases, not the architecture guide and not session memory.

This repo has no external project-memory service. Continuity for the next coding agent is **this file**, committed with the work.

## Last updated

2026-11-29 — PR #112 review fixes. Merged latest `main` into `claude/relaxed-volta-ugm8w9`. The open Direction dock button keeps the accent on the glyph and uses high-contrast `--text-primary` on the label, and `editor-icons-proof.ts` rejects stray numbers after `Z` and accurately samples smooth quadratic `T` curves.

2026-11-29 — Friendlier Dock Icons & `>_` Direction Glyph (`claude/relaxed-volta-ugm8w9`, PR #112):
- **Unified Frame-Language Dock Glyphs (`app/canvas-v1/components/EditorIcons.tsx`, `CLAUDE.md`):** Standardized `createSvgProps` on `butt` caps and `round` joins around `IconArtboardFrame` (`0.8` corners, `2–12` live area), restoring `IconHandPalm` as the single pinned round-cap exception, lengthening ~25 editor icons to preserve optical ink at 13px, and aligning `IconPrompt` to an open `>` caret with a baseline-aligned typed slat over the full-width Studio OS base slat.
- **Calm `44px` Floating Dock (`app/canvas-v1/components/EditorTransportBar.tsx`, `UnifiedCanvasView.tsx`):** Rendered all dock glyphs via `DockIcon` (`18px`, `1.15` stroke) inside `36px` cells grouped `Navigate | Create | Annotate | Direction`, switched active state to `--accent-light` tint (`BOTTOM_CHROME_INSET = 56`), dropped the `K` cap badge inside the Direction button, and updated `proof:editor-icons` (`INK_FLOOR` + Frame/Hand pins) and `proof:canvas-tools`.

2026-11-29 — PR #110 review fixes. Merged latest `main` into `feat/color-picker-gradients`. ColorPickerPopover resyncs its controls on external Undo/Redo updates while open, targets and selects the focused gradient stop on arrow keys, caps height to the viewport with internal scrolling on short viewports, and inserts gradient stops using CSS-matching premultiplied sRGB and OKLCh shorter-hue interpolation.

2026-11-29 — Unified Solid | Gradient Color Picker & Conic Gradients (`feat/color-picker-gradients`):
- **Gradient Utilities, Conic Support & Export Parity (`lib/canvas/gradient-utils.ts`, `lib/canvas/design-node.ts`, `lib/canvas/design-style-to-css.ts`, `lib/canvas/design-tree-validator.ts`):** Widened `GradientValue.type` to `"linear" | "radial" | "conic"`, unified canvas/HTML/TSX CSS serialization through `gradientToCss` (including `in oklch shorter hue`, wrapped `angle`, and clamped `position` X/Y `%`), and added `gradientRampCss`, `interpolateStopColorAt`, `flipGradientStops`, `rotateGradientAngle`, `formatGradientSummary`, `createDefaultGradientFromColor`, and 6 `GRADIENT_PRESETS`.
- **Unified Paint Picker & Inspector Wiring (`app/canvas-v1/components/ColorPickerPopover.tsx`, `InspectorLayerRow.tsx`, `GradientEditor.tsx`, `DesignNodeInspector.tsx`, `scripts/color-picker-gradients-proof.ts`):** Added `Solid | Gradient` mode tabs directly inside `ColorPickerPopover` with `Linear | Radial | Conic`, `sRGB | OKLCh`, Flip & `+90°` actions, interactive click-to-add and draggable stop ramp, Angle & X/Y geometry controls, unified HSV/Hue/Opacity/Hex/Swatches driving the selected stop (zero nested popovers), and 1-click gradient presets; made gradient swatches and labels in `InspectorLayerRow` clickable to open the unified picker on the Gradient tab with burst undo coalescing; added `npm run proof:color-picker-gradients` (6/6).

2026-11-29 — PR #109 review fixes. Vector editing preserves imported artwork when it cannot round-trip through the Pen. Resized strokes retain their appearance, Pen and Arc keep separate drafts, and Shape Builder limits expensive calculations.

2026-11-29 — Geometric Vector Pen, Construction Guides, Shape Builder & Round-Trip Vector Editing (`feat/geometric-vector-pen`):
- **Pure Geometry Engine & Shape Builder (`lib/canvas/vector-types.ts`, `lib/canvas/vector-geometry.ts`, `lib/canvas/vector-shape-builder.ts`, `lib/canvas/pen-path.ts`, `lib/canvas/design-node.ts`, `lib/canvas/design-tree-validator.ts`):** Added dependency-free `VectorDocumentData` (paths with optional `holes` for `evenodd` compound shapes, non-printing `ConstructionGuide` circles/lines/axes/rects/polygons, optional `VectorSymmetry`) persisted on `DesignNodeContent.vectorData` and sanitized in `design-tree-validator.ts`. Built exact analytical intersection solvers (line-line, line-circle, circle-circle), circle tangent & perpendicular snapping, 9-tier `snapPointWithGuides`, Catmull-Rom `fitAutoCurveHandles`, 3-point circular `arcThroughThreePoints`, non-overlapping `expandCornerFillets`, direct `bendBezierSegment`, `mirrorVectorPath`, deterministic planar half-edge `buildShapeArrangement` + `mergeShapeBuilderFaces`, and uniform `xMidYMid meet` resize-aware round-trip extraction (`extractVectorDocumentFromFrame`, legacy SVG `M/L/C/Z` fallback, `sanitizeVectorColor`). Non-printing guides never emit into `svgElements`, HTML, or TSX exports.
- **Contextual Floating Mode Bar & Round-Trip Vector Edit Overlay (`app/canvas-v1/components/PenModeBar.tsx`, `CanvasPenOverlay.tsx`, `CanvasFrame.tsx`, `UnifiedCanvasView.tsx`):** Added floating `PenModeBar` above the bottom dock (`Pen 1`, `Curve 2`, `Arc 3`, `Construct 4` with `Circle`/`Line`/`Rect`/`Polygon`/`Axis`, `Build 5`, `Edit A`, `Snap`, `Grid`, `Mirror`, `Done`) with contextual polygon side stepper and corner-fillet `Corner R` scrubber; upgraded `CanvasPenOverlay` with all 6 drafting modes, Shape Builder unite/Alt-subtract sweeping, live symmetry previews, drafting HUD, internal session undo/redo, shortcut isolation, commit-before-tool-switch, and double-click round-trip editing of existing vector `FrameItem`s.
- **Direct Vector Inspector & Proof Gate (`app/canvas-v1/components/inspector/VectorInspectorSection.tsx`, `DesignNodeInspector.tsx`, `InspectorPanelV3.tsx`, `scripts/vector-pen-proof.ts`):** Added `VectorInspectorSection` (`Edit vector path`, Fill & Stroke paint rows with burst undo coalescing and strict color sanitization, Stroke Width, Cap, Join, uniform Corner Radius, Construction Guides counter/clear, ViewBox) surfaced immediately when selecting either a vector `FrameItem` root or a nested `svg` node, plus `IconVectorPen` + `VECTOR` header metadata in `InspectorPanelV3` and offline proof gate `npm run proof:vector-pen` (6/6).

2026-11-29 — PR #108 review fixes. Motion follows the editor breakpoint and preserves authored styles. Mobile clears survive reload, inspector Replay targets the selected node, and the HTML and React exports isolate each design’s motion rules.

2026-11-29 — Track B Native Motion on DesignNode (`feat/track-b-native-motion`):
- **Core Motion Contract, Sanitizer, Validator & MCP Ops (`lib/canvas/design-node.ts`, `lib/canvas/design-motion.ts`, `lib/canvas/design-tree-validator.ts`, `lib/agent/canvas-agent-ops.ts`, `lib/agent/agent-design-brief.ts`):** Added `MotionValue` (7 entrance + 3 loop presets, `mount`/`hover`/`loop` triggers, `spring` and standard easings) and `TransitionValue` (hover scale/lift/opacity + property transitions) on `DesignNodeStyle` and responsive overrides; built pure isomorphic sanitization, clamping, deterministic `@keyframes`, `:hover`, and `prefers-reduced-motion: reduce` CSS generation in `design-motion.ts`; wired validation/cloning, MCP `patch_node` set/clear (desktop + mobile), and `schemaGuide.effectsAndVisuals` docs.
- **Motion Inspector, Live V6 Canvas Renderer & Replay Controls (`app/canvas-v1/components/inspector/MotionSection.tsx`, `DesignNodeInspector.tsx`, `ComposeDocumentViewV6.tsx`, `CanvasArtboard.tsx`, `CanvasFrame.tsx`):** Added collapsible `MotionSection` with preset/trigger/timing/easing and hover-transition controls, inline Replay/Clear, history-backed edits, multi-select mixed detection, and breakpoint override dots; wired scoped `<style>` injection (`treeHasMotion`-gated) with replay-keyed keyframes, drag/resize pausing, and counter-scaled `Replay` buttons in `CanvasArtboard` and `CanvasFrame`.
- **HTML/TSX Export & Proof Suite (`lib/canvas/design-node-to-html.ts`, `lib/canvas/design-node-to-tsx.ts`, `scripts/native-motion-proof.ts`, `package.json`):** Emitted scoped `@keyframes`, animation/transition rules, `:hover` transforms, mobile overrides, and `prefers-reduced-motion` into HTML and TSX exports only when `treeHasMotion` is true (zero diff for non-motion trees); added `npm run proof:native-motion` covering sanitization, CSS generation, validator/clone, agent `patch_node`, HTML/TSX export + strict `tsc`, and `buildAgentDesignBrief`.

2026-11-29 — PR #107 review fixes. Direction-only changes now trigger canvas saves, and concurrent additions retain all open work. Agent updates validate request fields and can be retried without creating extra revisions. The drawer preserves the draft at capacity, attaches the selected canvas item, and keeps built-in AI actions in Engine mode.

2026-11-29 — Direction (K) ↔ Connected MCP Agent Handoff (`feat/direction-mcp-handoff`):
- **Persisted Agent Direction Queue (`lib/canvas/unified-canvas-state.ts`, `lib/canvas/agent-direction.ts`, `lib/canvas/canvas-persistence.ts`, `lib/canvas/canvas-convex-sync.ts`, `lib/canvas/canvas-content-hash.ts`, `lib/canvas/canvas-merge.ts`, `lib/canvas/canvas-reducer.ts`):** Added `AgentDirection` (`pending` | `in_progress` | `done` | `dismissed`, target item/node metadata, linked open comment IDs, `agentNote`, `actorLabel`) to `UnifiedCanvasState`, persisted cleanly via existing Convex `canvasDocuments` state, hashed in `meaningfulCanvasPersistPayload`, 3-way merged by `id` + timestamp in `mergeAgentDirections`, and driven via `ADD_AGENT_DIRECTION`, `UPDATE_AGENT_DIRECTION`, `REMOVE_AGENT_DIRECTION`, and `CLEAR_RESOLVED_AGENT_DIRECTIONS`.
- **MCP Handoff Tools & API (`lib/agent/canvas-agent-ops.ts`, `app/api/agent/canvas/route.ts`, `lib/agent/agent-design-brief.ts`, `app/api/agent/design-brief/route.ts`, `lib/agent/mcp-tool-registry.ts`, extension docs):** Exposed `pendingDirections` / `pendingDirectionCount` in `buildCanvasSummary` and `get_design_brief`, added `get_directions` and `update_direction` (now 33 MCP tools, with `resolveComments: true` resolving linked canvas pins when marked `done`), and documented them across `extensions/`.
- **Direction (`K`) `Engine | Agent` Mode & Dock Badge (`app/canvas-v1/components/PromptComposerV2.tsx`, `EditorTransportBar.tsx`, `UnifiedCanvasView.tsx`, `scripts/direction-handoff-proof.ts`):** Added `Engine | Agent` target toggle in Direction (`K`) (auto-selecting `Agent` when MCP presence is active), `Send to agent ⌘↵` queueing with active selection + open comments attached, live `Agent queue` status cards (`Queued`, `Working`, `Done`, `agentNote`, `Copy brief`, `Done`, `Clear done`), dock queue badge, and `proof:direction-handoff`.

2026-11-29 — Agent Logos in Connect Agent & Settings, Gemini CLI Removed (`feat/connect-agent-logos-remove-gemini-cli`):
- **Agent Brand Marks (`app/canvas-v1/components/AgentClientLogos.tsx`, `AgentConnectPanel.tsx`, `app/(dashboard)/settings/AgentConnectionsSection.tsx`):** Added crisp monochrome SVG brand marks (`Claude Code`, `Cursor`, `Antigravity`, `Codex`) beside each coding agent option in `AgentConnectPanel` and setup headings in `AgentConnectionsSection`, and removed Gemini CLI from both Connect UI surfaces while keeping `lib/agent/mcp-config-snippets.ts` and backend/CLI helpers intact for existing proofs.

2026-11-29 — Expanded Dock Tools (Inspect, Pen, Ruler, Comment), Larger Dock Icons & Right-Panel Polish (`feat/canvas-tools-and-inspector-polish`):
- **Bigger Dock Icons & Full Creative/Technical Dock (`EditorIcons.tsx`, `EditorTransportBar.tsx`, `UnifiedCanvasView.tsx`):** Added `IconRuler`, `IconCommentBubble`, and `IconInspectCode` (`14×14` viewBox, `proof:editor-icons` compliant); scaled `EditorTransportBar` to `h-[50px]` with `size-[38px]` buttons, `size={21}` / `strokeWidth={1.0}` tool glyphs (`Select V`, `Hand H`, `Frame F`, `Text T`, `Pen P`, `Ruler R`, `Comment C`), and right-side `[Inspect ⇧D | Direction K]` compartment (`BOTTOM_CHROME_INSET = 62`, drawer `bottom-[70px]`).
- **Inspect / Dev Mode (`CanvasInspectOverlay.tsx`, `InspectDevPanel.tsx`, `InspectorPanelV3.tsx`):** Hovering any canvas item or nested `DesignNode` in Inspect mode shows live pixel specs, tokens, and automatic hover spacing guides; the right rail swaps cleanly into `Inspect · Dev Mode` with box-model diagram, copyable style tokens, computed CSS, and JSX/TSX (`designNodeToTSX`).
- **Vector Bezier Pen Tool (`lib/canvas/pen-path.ts`, `CanvasPenOverlay.tsx`):** Click points or drag symmetric cubic Bezier handles (`Enter` / double-click / click first anchor to close) to commit real editable `FrameItem` + `svg` `DesignNode` items onto the canvas.
- **Edge Rulers, Draggable Snap Guides & Measure Mode (`CanvasRulersOverlay.tsx`, `UnifiedCanvasView.tsx`):** Toggleable `20px` top/left pixel rulers (`⇧R`, auto-on in Ruler tool `R`), drag-out horizontal/vertical guides persisted per project, automatic hover spacing guides, and freeform pixel tape measure.
- **Pinned Comment Threads + Agent/Direction Wiring (`unified-canvas-state.ts`, `CanvasCommentPin.tsx`, `canvas-agent-ops.ts`, `PromptComposerV2.tsx`):** Extended `NoteItem` with `variant: "comment"`, replies, resolve toggle, and target anchors; surfaced open comments in `buildCanvasSummary` and appended unresolved comments to Direction prompts (`EditorShortcutsModal.tsx` updated with `P`, `R`, `⇧R`, `C`, `⇧D`, `⇧C`).
- **Right Panel Clickability & Tactile Refinement (`InspectorDrawerSection.tsx`, `DesignNodeInspector.tsx`, `InspectorLayerRow.tsx`, `InspectorField.tsx`, `InspectorGlyphField.tsx`, `globals.css`):** Clicking anywhere on empty section rows (`Border`, `Shadow`, `Effects`, `Transform`, `Fill`, `Text fill`, `Image`) now adds/opens them directly; upgraded paint rows (`h-7 rounded-[6px]`), icon buttons (`rounded-[6px]`), segmented controls, and softened internal section dividers (`--inspector-divider`).

2026-11-29 — Tactile editor chrome elevation pass & redesigned Hand/Frame icons (`feat/tactile-editor-chrome-and-icons`):
- **Four-Corner Viewfinder Frame & Clean Hand Icons (`app/canvas-v1/components/EditorIcons.tsx`):** Replaced `IconArtboardFrame` with a 4-corner rounded viewfinder bracket with centered side gaps and `strokeLinecap="butt"`, and rebuilt `IconHandPalm` with clean non-overlapping fingers, natural height taper, and smooth rounded thumb curve.
- **3-Tier Editor Elevation, Crisp Chrome & Inspector Radii (`app/globals.css`, `app/canvas-v1/components/MiniRail.tsx`, `app/canvas-v1/components/UnifiedCanvasView.tsx`, `app/canvas-v1/components/EditorLeftPanel.tsx`, `app/canvas-v1/components/InspectorPanelV3.tsx`, `app/canvas-v1/components/inspector/InspectorField.tsx`, `app/canvas-v1/components/inspector/InspectorGlyphField.tsx`):** Tuned Light and Dark hardware elevation (`#161619` canvas → `#1F1F25` side islands → `#24242A` top pills/bottom dock in dark mode, with layered specular shadows across both themes); upgraded top pills in `MiniRail` (`h-11`, `rounded-[10px]`, full-height seam dividers, `1.15` stroke icons, recessed `Export` well), Left/Right islands (`top-[68px]`, `rounded-[10px]`, recessed `Layers | Sources` segmented switch), Direction drawer (`rounded-[10px]` on `--dock-bg`), and `rounded-[6px]` inspector controls.

2026-11-29 — Track A live sandboxed preview landed onto `main` + Alignment Grid & Bottom Dock polish (`feat/live-preview-and-dock-alignment-polish`):
- **Live Sandboxed Preview Surface (`lib/canvas/code-preview-doc.ts`, `lib/canvas/unified-canvas-state.ts`, `lib/canvas/canvas-reducer.ts`, `app/canvas-v1/components/CanvasCode.tsx`, `app/canvas-v1/components/UnifiedCanvasView.tsx`):** Upgraded `CodeItem` with optional `viewMode: "preview" | "code"` and `previewUrl` (defaulting to `preview` at `640×420` centered at `(340, 120)` for `html`/`tsx`/`jsx`/`svg` or live URLs); built a pure `srcDoc` runner with a pinned React 19 + Framer Motion (`framer-motion`, `motion/react`, `lucide-react`, `gsap`, `three`, Tailwind v4, Sucrase TSX) importmap, bare-package `esm.sh` rewriter, ephemeral sandbox storage shims, strict `<iframe sandbox="allow-scripts">` isolation (`allow-same-origin` only for cross-origin live URLs), Replay / Pause-Play (CSS `@keyframes` + WAAPI) / Interact pointer-lock toggle / Preview|Code switch, runtime error banner, and 8 corner/edge `ResizeHandles`.
- **Code/Preview Inspector & MCP Wiring (`app/canvas-v1/components/inspector/CodeItemInspector.tsx`, `lib/agent/canvas-agent-ops.ts`, `lib/agent/mcp-tool-registry.ts`, `scripts/live-canvas-preview-proof.ts`):** Added Preview|Code switch, `Mobile 390` / `Card 640` / `Desktop 1280` presets + `W`/`H` inputs, and validated `https://` / loopback `http://localhost` Live URL input in `CodeItemInspector`; extended MCP `add_code_item` and `patch_code` with `viewMode`, `previewUrl`, `width`, `height`; added `proof:live-canvas-preview`.
- **2-Bar Alignment Grid Glyphs & Streamlined Bottom Dock (`app/canvas-v1/components/inspector/LayoutSection.tsx`, `app/canvas-v1/components/EditorTransportBar.tsx`, `app/canvas-v1/components/UnifiedCanvasView.tsx`):** Updated the 3×3 alignment matrix in `LayoutSection` so each active/hovered cell renders a directional 2-bar `long/short`, `equal/equal`, `short/long` icon aligned left/center/right; removed Undo and Redo buttons from `EditorTransportBar` (`⌘Z`/`⌘⇧Z` remain active via `useCanvasKeyboard`).
- **Tactile Figma-Grade Bottom Dock (`app/canvas-v1/components/EditorTransportBar.tsx`, `app/globals.css`, `app/canvas-v1/components/UnifiedCanvasView.tsx`):** Upgraded the bottom dock to `h-12` (`48px`) with `size-9` buttons, `18px` icons at `1.48px` effective stroke (`strokeWidth={1.15}` in a `14×14` viewBox), solid `#4B57DB` active pill (`text-white`), lifted `--dock-bg`/`--dock-shadow` tokens across Dark and Light themes, a full-height edge-to-edge divider seam, a subtly recessed `Direction K` compartment, and `BOTTOM_CHROME_INSET = 60` / `bottom-[68px]` drawer clearance.

2026-11-28 — Track A live sandboxed canvas preview (`feat/live-canvas-preview`) + Phase 1 Wave 3 `main` landing (`fix/wave-3-main-and-inspector-rows`):
- **Live Sandboxed Preview Surface (`lib/canvas/code-preview-doc.ts`, `lib/canvas/unified-canvas-state.ts`, `lib/canvas/canvas-reducer.ts`, `app/canvas-v1/components/CanvasCode.tsx`, `app/canvas-v1/components/UnifiedCanvasView.tsx`):** Upgraded `CodeItem` with optional `viewMode: "preview" | "code"` and `previewUrl` (defaulting to `preview` at `640×420` for `html`/`tsx`/`jsx`/`svg` or live URLs); built a pure `srcDoc` runner with a single pinned React 19 + Framer Motion (`framer-motion`, `motion/react`, `lucide-react`, `gsap`, `three`, Tailwind v4, Sucrase TSX) importmap, bare-package `esm.sh` rewriter, strict `<iframe sandbox="allow-scripts">` isolation (never `allow-same-origin` on `srcDoc`; `allow-same-origin` only for cross-origin live URLs), Replay / Pause-Play (CSS `@keyframes` + Web Animations API) / Interact pointer-lock toggle / Preview|Code switch, runtime error banner, and 8 corner/edge `ResizeHandles`.
- **Code/Preview Inspector & MCP Wiring (`app/canvas-v1/components/inspector/CodeItemInspector.tsx`, `lib/agent/canvas-agent-ops.ts`, `lib/agent/mcp-tool-registry.ts`, `scripts/live-canvas-preview-proof.ts`):** Added Preview|Code switch, `Mobile 390` / `Card 640` / `Desktop 1280` presets + `W`/`H` inputs, and validated `https://` / loopback `http://localhost` Live URL input in `CodeItemInspector`; extended MCP `add_code_item` and `patch_code` with `viewMode`, `previewUrl`, `width`, `height`; added `proof:live-canvas-preview`.
- **Wave 3 `main` Proof Alignment (`scripts/inspector-rows-proof.ts`):** Cherry-picked PR #99 (`a99e48d`) onto `origin/main` and aligned `proof:inspector-rows` with Wave 3's clean `"Regular"` inherited weight label.

2026-11-28 — Wave 3 authoring & visual craft polish landed on `polish/wave-3-authoring-craft`:
- **Layers Resize Handles & Stack Auto-Layout Child Flow (`canvas-reducer.ts`, `ComposeDocumentViewV6.tsx`):** Updated `SELECT_ITEM` so single `frame`/`text` selection sets `activeItemId` and immediately reveals corner/edge resize handles when clicked in Layers or canvas; updated `handleFrameCommit` and `handleTextCommit` to omit `position: "absolute"` / `x` / `y` when drawing inside `flex`/`grid` containers so Gap/Padding/Alignment apply immediately, and picked contrast-aware default text foreground (`#F0F0F2` over dark hex frames, `#161618` otherwise).
- **Layers Text Previews & Zoom-Independent `1px` Selection Outlines (`LayersPanelV3.tsx`, `SelectionOutlineOverlay.tsx`, `CanvasFrame.tsx`, `CanvasText.tsx`, `CanvasArtboard.tsx`, `CanvasReference.tsx`, `CanvasCode.tsx`, `CanvasNote.tsx`, `ComposeDocumentViewV6.tsx`):** Displayed actual text copy (`content.text` / `label`) in Layers when a text node still has default `"Text"` naming; added shared SVG `vectorEffect="non-scaling-stroke"` `SelectionOutlineOverlay` across top-level canvas items and `ResizeOverlay` at `zoom > 1` so Chromium subpixel outline clamping never bloats `1px` outlines at high zoom.
- **Inspector Cleanup, Editable Color Picker Opacity & Resizable Rails (`DesignNodeInspector.tsx`, `LayoutSection.tsx`, `ColorPickerPopover.tsx`, `EditorLeftPanel.tsx`, `InspectorPanelV3.tsx`, `editor-b1-proof.ts`):** Cleaned inherited Font Weight labels to `"Regular"` (removing `"Inherit (Regular)"` truncation), collapsed unused text `Content` (Link/Kicker/Subtext) and `Padding` behind `+` toggles while keeping sections auto-open when set, added an editable numeric opacity `%` input and `14px` slider tracks in `ColorPickerPopover`, and made the left (`200–360px`) and right (`240–380px`) floating panels drag-resizable with `localStorage` persistence and double-click reset.

2026-11-29 — PR #100 review fixes. High-zoom selection retains authored shadows and clears the hover outline when the selection takes over. The font-weight menu offers a distinct Inherit action when a weight is set. Rails support keyboard resizing and persist the final drag width. Opening the color picker leaves the current fill intact, including mixed and transparent fills. Nested drawing follows flex and grid parents, and an explicit zero Padding override remains resettable.

2026-11-28 — Wave 2 Figma UI3 / Paper scale, flat dotless canvas, instant text edit & nested frame drawing polish landed on `polish/tier-2-native-feel-and-depth`:
- **Flat Dotless Canvas Surface, `100%` Default Zoom & Figma UI3 Chrome (`globals.css`, `unified-canvas-state.ts`, `EditorTransportBar.tsx`, `MiniRail.tsx`, `EditorLeftPanel.tsx`, `LayersPanelV3.tsx`, `InspectorField.tsx`, `InspectorGlyphField.tsx`, `InspectorPanelV3.tsx`, `DesignNodeInspector.tsx`):** Removed all canvas radial-gradient dot textures (and suppressed `body::after` dots while `.editor-shell` is active); tuned matte Light (`#E8E8E4`) and Dark (`#161619`) surfaces; changed empty-canvas default zoom from `0.42` to `1.0`; scaled bottom dock (`h-11`, `32×32px` buttons), top rail (`h-10`), left rail (`240px`), right inspector (`268px`, `12px` base, `28px` inputs), and themed `.inspector-range-slider` track; removed `Site:` ID + duplicate `Export artboard` + bare-text `Refine` + empty-frame `Selection colours`.
- **Instant Text Authoring & Hover Pill Removal (`ComposeDocumentViewV6.tsx`, `CanvasText.tsx`, `UnifiedCanvasView.tsx`, `canvas-reducer.ts`, `canvas-selection-tokens.ts`):** Removed `"CLICK TO SELECT"` / `"DOUBLE-CLICK TO EDIT"` hover tooltips; switched click-to-place text (`ADD_TEXT` + V6) to `"hug"` width, theme-aware fill (`#F0F0F2` dark / `#161618` light), auto-entering inline edit mode immediately on place (both root and nested inside frames/artboards via `pendingAutoEditNodeIdRef` + click-capture suppression), and clean `Escape` discard when empty; aligned V6 hover/selection outlines on zoom-compensated `#4B57DB`.
- **Direct Nested Drawing & Reparenting Inside `CanvasFrame` (`CanvasFrame.tsx`, `CanvasArtboard.tsx`, `UnifiedCanvasView.tsx`, `canvas-reducer.ts`, `CanvasReference.tsx`):** Enabled drawing child frames/text and drag-reparenting directly inside `CanvasFrame`s with crisp elevation shadows and automatic `onDrawComplete` reset back to `"select"`; hid empty-canvas onboarding cue during active frame/text tool or draw; added incremental `⌘D` duplicate names (`Frame 1` → `Frame 2`); collapsed reference `Region`/X-ray facts behind an `X-ray` toggle pill.

2026-11-28 — PR #102 review fixes. Merged the latest `main` into the first-run polish branch. Existing starters retain saved edits and can be reopened from Home or Welcome. The new layout applies when creating a starter. The welcome dialog contains keyboard focus, the mobile rail keeps Export reachable, and the grid inspector handles large track weights.

2026-11-28 — PR #97 review fixes. Keyboard nudges use the active breakpoint, preserve fractional positions, and start a new undo entry after Undo or Redo. Alt/Option spacing guides measure the rendered artboard body.

2026-11-28 — Tier 2 native canvas interaction feel, populated canvas polish, and in-depth Light/Dark token pass landed on `polish/tier-2-native-feel-and-depth`:
- **Live Dimension Pills, `Alt`-Hover Spacing Guides, Figma Handles & Keyboard Nudge (`DimensionPill.tsx`, `AltSpacingOverlay.tsx`, `UnifiedCanvasView.tsx`, `DesignNodeResizeHandles.tsx`, `ComposeDocumentViewV6.tsx`, `ResizeHandles.tsx`, `useCanvasKeyboard.ts`):** Added counter-scaled Figma-style `#4B57DB` live `W × H` `DimensionPill` overlays during frame/text draw and frame/node resize; added capture-phase `Alt`/Option-hover edge-to-edge red pixel distance guides (`#E11D48`) across canvas items including `FrameItem`/`ArtboardItem` bodies; upgraded `ResizeHandles.tsx` to zoom-compensated `7px` corner squares + invisible `8px` edge hit strips; fixed root `FrameItem`/`TextItem` `Delete`/`Backspace`/`⌘D` handling and added coalesced `Arrow` (1px) / `Shift+Arrow` (10px) keyboard nudging (including immediately after `ADD_FRAME`/`ADD_TEXT`).
- **Populated Canvas Visual & Zoom-Scaling Polish (`VariantCarousel.tsx`, `CanvasReference.tsx`, `CanvasArtboard.tsx`, `MeasurementLabel.tsx`, `SnapGuideLines.tsx`, `CanvasCode.tsx`, `CanvasNote.tsx`):** Migrated `VariantCarousel.tsx` to `.editor-shell` Light/Dark tokens counter-scaled cleanly above the artboard header; counter-scaled `CanvasReference.tsx` weight toggle badge, extracted swatches, and `RoleChips`/X-ray panel with zoom-compensated selection outlines; counter-scaled `CanvasArtboard` header labels, `TEMPLATE` badge, and selection outlines; aligned `MeasurementLabel` onto `#4B57DB`, `SnapGuideLines` onto zoom-compensated `1px` hairlines, and `CanvasCode`/`CanvasNote` onto zoom-compensated selection borders.
- **In-Depth Overlay, Menu & Dashboard Dark Parity (`TasteFeedbackDialog.tsx`, `AIPreviewBar.tsx`, `SizingModeToast.tsx`, `ExternalCanvasUpdateToast.tsx`, `NestedHoverPreview.tsx`, `CSSTab.tsx`, `ExportPopover.tsx`, `AgentConnectPanel.tsx`, `ContextMenu.tsx`, `DesignNodeContextMenu.tsx`, `component-gallery-client.tsx`):** Eliminated remaining hardcoded `#1A1A1A`/light-only inline styles across modals/bars/toasts/`CSSTab`/`/component-gallery` in favor of `.editor-shell` and dashboard semantic Light/Dark tokens; raised toasts above `EditorTransportBar` (`bottom-[68px]`); added target context header in `ExportPopover`; added `data-studio-context-menu-open="true"` and `--destructive` tokens on both context menus.

2026-11-28 — PR #96 review fixes. The Antigravity command selects HTTP explicitly and supports Windows Command Prompt for Studio OS URLs. Both setup surfaces show the minimum CLI version and point to config-file setup for older installs and updates. Config mergers remove stale stdio fields when switching to a remote endpoint. Settings waits for the current site origin before enabling the Cursor install link and places the terminal fallback alongside it.

2026-11-28 (`feat/agent-connect-deeplink-and-cli` — 1-Click Cursor Deep Link & Clean Antigravity CLI Setup):
- **Cursor 1-click install & Antigravity CLI (`lib/agent/mcp-config-snippets.ts`, `app/canvas-v1/components/AgentConnectPanel.tsx`, `app/(dashboard)/settings/AgentConnectionsSection.tsx`, `scripts/mcp-surgical-connect-proof.ts`):** Both canvas Connect agent and Settings offer **Open in Cursor**, a terminal merger, and a `~/.cursor/mcp.json` snippet. Antigravity offers `agy mcp add --type http studio-os "https://studio-os.io/api/mcp"`, a config-file setup command, and a `~/.gemini/config/mcp_config.json` snippet.

2026-11-28 — Tier 1 production polish landed on `polish/tier-1-inspector-home-settings` (`fe849e9`, `8e4672b`, `81b6d8d`, stacked on PR #93):
- **Quiet Inspector & `EmptySelection` (`DesignNodeInspector.tsx`, `InspectorPanelV3.tsx`, `inspector-rows-proof.ts`, `inspector-layers-proof.ts`):** Collapsed `Transform` to a quiet `Transform +` row by default (removing the 3-line help prose) and updated inspector proofs; removed hardcoded `DEFAULT_OVERVIEW_SWATCHES` padding, duplicate empty-state taste copy, `+ Add code`, and empty-canvas `Fit view` from `EmptySelection`.
- **Calm `/home` Wireframe Previews & Greeting (`home-client.tsx`):** Dropped the generic `"Designer"` fallback from the Home greeting for unnamed users, switched preview dot-grids to neutral monochrome, and added SSR-safe architectural mini-wireframe canvas previews + screen/frame metadata to project cards.
- **Unified Settings Theme & Cache Cleanup (`settings/page.tsx`):** Removed the redundant `STUDIO OS` eyebrow, unified `Theme (Light | Dark | System)` across dashboard and editor chrome (with collapsed `Customize editor chrome separately` disclosure), removed legacy `localStorage` tasks export cruft, and clarified `Clear local cache`.

2026-11-28 — Round 2 production polish & simplification landed directly on `main` (`c8bd490`, `d5cff9e`, `833e7fc`), PR #74 closed as superseded:
- **Unified `1.1px` `EditorIcons` + Single Projects Workspace (`EditorIcons.tsx`, `sidebar.tsx`, `command-palette.tsx`, `home-client.tsx`, `projects/page.tsx`, deleted `projects-client.tsx` & orphaned `brief-client`/`type-client`/`vision-client`/`flow-client`):** Added `IconFolder` and `IconSearch` (`14×14`, `strokeWidth=1.1`), unified `sidebar.tsx` and `command-palette.tsx` onto `EditorIcons`, collapsed `Home` + `Projects` into one visual card-grid Projects workspace on `/home` (`/projects` redirects to `/home`), removed duplicate sidebar project list and `Components` top-level nav, and updated `scripts/shell-b3-proof.ts`.
- **Clean Canvas Chrome & Breakpoint Relocation (`ComposeDocumentViewV6.tsx`, `CanvasFrame.tsx`, `MiniRail.tsx`, `EditorLeftPanel.tsx`, `UnifiedCanvasView.tsx`):** Removed `EmptyFrameLabel` (`"Empty"` text inside blank frames), added double-click inline frame renaming on canvas labels (`CanvasFrame`), removed unlabeled `+` from top-left `MiniRail`, and moved the Desktop/Mobile breakpoint toggle from `EditorLeftPanel` into `MiniRail` (shown only when artboards exist).
- **Context-Aware Frame Inspector & Quiet Direction Empty State (`InspectorPanelV3.tsx`, `DesignNodeInspector.tsx`, `LayoutSection.tsx`, `PromptComposerV2.tsx`, `scripts/inspector-rows-proof.ts`):** Added inline header title renaming in `InspectorPanelV3`; hid `Refine` on empty canvas frames; wired real editable `X`/`Y` and hid `Flow|Breakout`, flex-child `Grow`/`Shrink`, and empty `Text fill` on canvas root frames; replaced `G`/`S` with `Grow`/`Shrink`; tucked Blend mode / Overflow / Clip mask (`IconClip`, no `"Mk"`) behind an `Appearance` `+` disclosure; and hid `Options ⌄` in empty-canvas `Direction` (`K`).

2026-11-28 — Round 1 UX/UI polish & simplification landed directly on `main` (`c243c57`, `bb26ed4`, `f54e003`, `351508f`, `ac6b8f2`):
- **Figma-grade Canvas Frame & Selection Chrome (`CanvasFrame.tsx`, `DesignNodeResizeHandles.tsx`, `ComposeDocumentViewV6.tsx`, `UnifiedCanvasView.tsx`, `canvas-reducer.ts`, `canvas-selection-tokens.ts`):** Auto-incrementing `Frame N` names with `#FFFFFF` background and `0` padding; single counter-scaled non-uppercase label above top-left (`hideRootSelectionChrome` removes double root `Frame` label/outline); zoom-compensated 1px hairline border; 7px square corner handles + invisible 8px edge hit strips; removed `+`/`TEMPLATES` popover from blank canvas frames and empty root artboards; unscaled layout-space measurement + `transitionend` re-measure across discrete zoom transitions; suppressed post-`pointerup` surface deselect right after frame/text draw.
- **Simplified Direction Drawer (`PromptComposerV2.tsx`, `UnifiedCanvasView.tsx`, `TasteCard.tsx`, `globals.css`):** Eliminated double nested focus ring via `[data-focus-within-input]:focus-visible { outline: none; }`; collapsed stacked top headers into one prompt-first bar (`minHeight: 44px`, `maxHeight: 152px`) with quiet `×` close, single footer toolbar (`refs`, `Fidelity`, `Taste`/`Options`, `Run ⌘↵`), contextual preset chips only on existing artboards with empty prompt, and non-duplicated Fidelity in `TasteCard`.
- **Home, Projects, Sidebar & `⌘K` Cleanup (`home-client.tsx`, `projects-client.tsx`, `sidebar.tsx`, `command-palette.tsx`):** Removed raw `convexProjectId` strings, duplicate `Quick Actions` grid, fake `All | Draft | Active | Completed` pills and `Discovery` badges, fake `⌘K` filter badge, and dead Sidebar user `<div>` (now `<Link href="/settings">`); refined cover/initial project tiles; rewired `⌘K` to `useStudioProjects()` -> `/canvas?project=...` using semantic light/dark design tokens.

2026-11-28 — PR #92 review fixes. Export keeps pending publish requests when the popover closes, returns keyboard focus to the opener, and shows non-blocking preflight warnings. Manual config shows the setup command when clipboard access fails.

2026-11-27 (`feat/simplify-agent-panel` — Tab-Free Design Inspector + Top-Bar `Connect agent` & `Export` Popovers):
- **Pure tab-free `InspectorPanelV3` & `MiniRail` `Connect agent` / `Export` popovers (`MiniRail.tsx`, `InspectorPanelV3.tsx`, `ExportPopover.tsx`, `UnifiedCanvasView.tsx`, deleted `InspectorTabs.tsx`):** Removed the inspector tab bar completely so `InspectorPanelV3` is a pure Design inspector; anchored `AgentConnectPanel` as a centered popover under `MiniRail`'s always-visible `Connect agent` / live MCP presence pill, and anchored a 1-click `ExportPopover` (`Copy TSX`, `Copy HTML`, `Download ZIP`, `Publish link`, conditional `Screen | Selection` scope) under `MiniRail`'s top-right `Export` button with 3-way mutual exclusion across `Connect agent`, `Zoom`, and `Export`, `Escape` focus return, short-viewport scroll safety, and responsive reflow down to `320px`. Kept `ExportTab.tsx` intact for existing unit/smoke proof compatibility and updated `scripts/qa/flows/export.ts`.
- **Simplified `AgentConnectPanel` (`app/canvas-v1/components/AgentConnectPanel.tsx`):** Replaced the overflowing 5-button horizontal tab bar, stacked `<pre>` script walls, redundant kickers, and contributor repo-plugin `<details>` (`CLAUDE_CODE_PLUGIN_INSTALL`, `CURSOR_PLUGIN_SOURCE_PATH`) with a 5-row `role="radiogroup"` client selector (`Claude Code`, `Cursor`, `Antigravity`, `Codex`, `Gemini CLI`, persisted in `studio-os:agent-client`), one primary `h-7` setup CTA + one plain-English follow-up line at rest, reactive connected/live status strip (`agentActive` + project-scoped `listMyGrants` / `listMine`), client/project-scoped clipboard & token state, frame-snapped active states (zero `transition-colors`), semantic editor CSS variables for Light/Dark parity, and a quiet `Manual config` disclosure (`~/.cursor/mcp.json`, `~/.gemini/config/mcp_config.json`, `claude.ai` URL, token fallback).

2026-11-26 (`feat/stabilization-sprint-a-b` — PR #91 Review Fix-Up Pass):
- **Security, MCP & Convex fixes:** Made `ALLOW_SERVICE_AGENT_ACCESS` fail-closed (`!== "true"` in `convex/authHelpers.ts`); raised `app/api/mcp/route.ts` `maxDuration` from `120` to `300` so in-process `after()` generations keep their full 300s budget; added compound `by_project_revoked` (`["projectId", "revokedAt"]`) indexes on `agentTokens` & `oauthGrants` with bounded-read paginated revocation across `deleteProject` and `purgeDeletedProjectBatch` ticks; added lightweight `publishedExportMeta` table + composite `(createdAt, publicId)` tie-safe cursor pagination in `publicContent.listOwnerExports` (zero HTML reads for post-migration publishes, plus a bounded `<= 8`-row legacy `hasMeta === undefined` fallback so pre-existing active links still surface in Unpublish without hitting Convex's 16 MiB read limit) and wired `ExportTab`; added atomic `generationRuns.claimResume` + stale `"queued"` timeout recovery; normalized slug fallback in `projects.getBySlug` and capped `lib/project-store.ts` `slugify`/`uniqueProjectSlug` to 80 chars so long project slugs never break cloud sync or Agent Connect.
- **Harness, Editor, TSX & Connect fixes:** Stopped inline `data:` reference duplication across `generationRuns.input` & `resolveAssets` checkpoint (strip `data:` URIs in `encodeStepCheckpoint`, re-hydrate from `input.references` in `checkpointsFromRun`, and skip persisting `engineInput` in `agent-generation` when `!continueRun`); tightened `isDefaultDesignTokens` to compare all 8 default colors plus typography/spacing/radii/shadows/animation so custom tokens (even keeping `#4B57DB`/`#FAFAF8`) are preserved while unmodified stored defaults heal in `compileTaste` / `agent-design-state` / `use-project-design-state`; preserved `explicitOverrides` in `compileTaste` on degraded/muted runs; fixed `repairDesignNodeTaste` to skip already-on-palette colors and match luminance polarity so dark heroes & dark-mode palettes are not inverted; fixed `DesignNodeInspector` server image uploads to fail closed with inline errors instead of embedding unbounded base64 data URLs; fixed `design-node-to-tsx.ts` empty-root `null` return, safe JSX attribute quoting, Tailwind v3+v4 leading `!` important syntax, `applyNodeHiddenClasses` `!` stripping, `object-fill`/`object-none`/`object-scale-down`, and linked-`<img>` `<a>` box styling (moving all desktop/mobile `objectFit` rules onto `<img>` and off `<a>`); aligned mobile `patch_node` `null`-clearing for `gradient` (empty-stops sentinel) and `padding` (`0`); fixed `use-convex-project-id.ts` to always verify ownership via `api.projects.getBySlug` when signed in; wired `proof:mcp-surgical-connect` into CI `chromium-smoke` with a fail-on-`SKIP` guard; removed leftover `"Nick"` constant in `brief-client.tsx`.

2026-11-25 (`feat/stabilization-sprint-a-b` — Pre-Dogfooding Stabilization Sprints A + B):
- **Sprint A (Security, Harness Un-Sabotage & CI):** Centralized constant-time `assertServiceSecret` (`ALLOW_SERVICE_AGENT_ACCESS` userless gate) across all 11 Convex files + `by_storage_id` asset protection + `designMemory` owner isolation + CSPRNG/rate-limited `publishExport`/`unpublishExport` + bounded multi-tick `pruneCanvasSnapshots` + `convex/maintenance.ts` & `convex/crons.ts` (`bea5c0b`, `1803900`); pinned canonical origin (`lib/security/origin.ts`), moved MCP tool dispatch in-process (`lib/agent/mcp-inprocess-dispatch.ts`), set `client_id_metadata_document_supported: false` (DCR for generic SEP-991 clients while keeping Antigravity pre-allowlisted), added OAuth `scope`/`form-urlencoded`/unverified-client guards, project-bound token filtering, `inFlight` render/critique locks, 36 MP `sharp` cap, and `exceedsMaxTreeDepth` (`80d5c67`, `94edf23`, `ef3ef53`); stopped `defaultDesignTokens()` project poisoning, preserved `explicitOverrides` in `compileTaste`, unified agent taste/brief directives (`lib/agent/effective-design-state.ts`), added `resolveTree` across agent routes, added atomic `>310s` run timeout recovery + shared 270s `agent-generation` deadline (`5eabdbd`, `4eca5aa`); expanded CI `chromium-smoke` to all 11 real-Chromium proofs + `packages/connect` build (`94edf23`).
- **Sprint B (V6 Editor Basics, Zero-Checkout Connect, Surgical MCP Ops & Product Shell):** Added V6 `button`/`image`/`text` inspector content controls + inline `EditableButtonLabel`, mobile `effectiveStyle` reads, `node.hidden`, nested `⌘D`, `767px` mobile media rules + `390px` new mobile artboards, TSX mobile `!important` specificity + `overCover` + `safeLinkHref`/`safeImageSrc` (`1315298`, `ef3ef53`); made `AgentConnectPanel` and Settings 100% zero-checkout across all 5 clients (JSONC/BOM/TOML-safe `node -e` & CLI mergers), subtracted `AgentDesignHarnessPanel` & duplicate `MiniRail` chrome, added surgical `insert_node`/`delete_node`/`move_node` + mobile/clear/hidden `patch_node` (31 MCP tools synced across all 4 extensions), single-pass `critique_design`, and `rememberRevision` across agent read/render/critique routes (`bc03bac`, `f4eb879`); synced `/projects` with Convex + bounded multi-tick `projects.deleteProject` cascade delete (preserving shared `_storage` blobs), eliminated `"Nick"`/`"NG"` profile defaults, cleared user `studio-os:*` storage on sign-out, added `<CanvasProvider key={projectId}>` + permanent save-error guard, redirected `/onboarding` to `/auth/login`, and deleted 12 dead prototype routes + 4 `X-21` files + 5 unused dependencies (`22c87a9`, `7336527`). New proofs: `proof:convex-security`, `proof:api-oauth-security`, `proof:harness-integrity`, `proof:editor-b1`, `proof:mcp-surgical-connect`, `proof:shell-b3`.

2026-11-24 (Streamlined Antigravity MCP & OAuth): Added Google Antigravity OAuth Client ID Metadata Document (CIMD) support (`lib/oauth/known-clients.ts`, pre-allowlisted in `convex/oauth.ts` without SSRF); fixed Antigravity's config path across the UI and Connect CLI from legacy `~/.gemini/antigravity/mcp_config.json` to Antigravity 2.0's `~/.gemini/config/mcp_config.json` (migrating legacy managed entries on reconnect); added a native Antigravity plugin (`extensions/antigravity/` with zero-token OAuth `mcp_config.json`, 4 eager core tools, 1:1 logo, and `/studio-canvas`, `/pull-canvas-changes`, `/check-taste` skills); made the Antigravity tab in `AgentConnectPanel.tsx` and Settings OAuth-first (one-line terminal setup preserving existing tool settings + zero-token JSON + plugin install, with "Use a token instead" fallback); added `--oauth` mode (including project `.mcp.json`) and `agy` version detection to `packages/connect`; added `proof:antigravity-plugin` and expanded `proof:oauth`, `proof:studio-connect`, and `proof:agent-platform`.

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

Branch `feat/color-picker-gradients` (PR #110) adds unified Solid | Gradient editing (Linear, Radial, Conic, sRGB/OKLCh, interactive draggable stop ramp, presets) directly inside `ColorPickerPopover` (`npm run proof:color-picker-gradients`, `npm run verify`).

PR #109 merged geometric construction vector drawing, Shape Builder, round-trip vector editing, and direct Vector Inspector styling into `main`. `npm run proof:vector-pen` covers geometry, SVG export, and the review regressions.

PR #108 merged native DesignNode motion and its review fixes into `main`. `npm run proof:native-motion` covers animation and transition styles, mobile clear and reset, and HTML and TSX export.

PR #107 contains the Direction handoff and its review fixes. `npm run proof:direction-handoff` covers queue persistence, merge behavior, and agent updates.

PRs #93 through #96 are merged on `main`, including the Cursor install link and Antigravity setup. PR #97 includes the Tier 2 canvas polish and review fixes for nudging, undo grouping, and spacing guides. After merge, run end-to-end `litt.md` dogfooding and submit `extensions/antigravity` to the Antigravity Partner Marketplace to enable `antigravity://plugin/studio-os` install links.

PR #100 landed on `main` with Wave 3 authoring and the follow-up editor fixes. PR #101 merged into `fix/wave-3-main-and-inspector-rows` after PR #100 landed and remains off `main`. PR #102 is open and includes the latest `main` and the integrated first-run canvas polish.

**Current program:** `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`, built on the evidence in `docs/superpowers/plans/2026-09-22-architecture-review-design-brain.md`.
- **Pre-dogfooding stabilization (`feat/stabilization-sprint-a-b`, Sprints A + B + review fix-up) is ready for live prod/preview gates and merge.**
- **Production Rollout Gate (Owner: Nick — must verify after merge/deploy):**
  1. Rotate & split `CONVEX_INTERNAL_API_SECRET` between prod (`famous-bandicoot-640` + Vercel Production) and preview (`abundant-viper-482` + Vercel Preview); confirm a prod service call succeeds with the prod key and returns `FORBIDDEN` with the preview key.
  2. Confirm `ENABLE_ANON_DEV_AUTH`, `NEXT_PUBLIC_ENABLE_ANON_DEV_AUTH`, and `ALLOW_SERVICE_AGENT_ACCESS` are unset on prod (fail-closed).
  3. Live-verify Antigravity OAuth connects cleanly with `client_id_metadata_document_supported: false` and preview deployments resolve their preview origin via `VERCEL_URL`.
- **Locked `litt.md` Dogfood Gate (blocks Sprint C; Owner: Nick decides if any workaround blocks):**
  Start inside the `litt.md` repo (outside `studio-os`), connect an agent via zero-checkout instructions, open a real project, run a >2-minute hosted MCP generation and poll to completion, make a desktop edit by hand and a mobile edit (including clearing a desktop property) through the agent, reopen the project, and export the selected screen. **Pass:** generation completes and saves, both edits survive reload, and HTML/TSX export matches the canvas at both desktop (`1440px`) and mobile (`390px` / `<=767px`).
- **Open carryover (`DATA-02`):** `convex/generationRuns.ts` still accumulates step checkpoints, up to 60 streamed outputs, and `result` on one 1 MiB document (`result` alone is capped at 512 KiB). Keep `DATA-02` explicitly open until a large supported run can finish and its result can be retrieved within Convex's 1 MiB document limit.
- **After `litt.md` dogfooding (Sprint C):** port the stranded M3 stress-test commit `6f8bd51` from PR #66 (`+5,138` lines that merged into stacked branch `sprint-3/track-3b-collab-merge-and-undo` instead of `main`) onto `main`, fold in dogfooding findings, and run live **Benchmark v2** (`>= 75%` non-tie human–judge agreement and `Cohen's kappa >= 0.55` over `>= 30` labeled pairs, locked in `docs/VERIFY.md`). Open PRs `#67` and `#53` stay untouched unless Nick asks (PR `#74` closed 2026-11-28 as superseded).
- **Platform state:**
  - **Shared document & cascade delete.** Signed-in editor and agents share one `canvasDocuments` row and `revision` counter (`UnifiedCanvasPage` → `UnifiedCanvasView`); `projects.deleteProject` soft-deletes immediately, paginates project-bound `agentTokens`/`oauthGrants` revocation via `by_project`, and cascades child deletions in bounded `<= 6`-heavy-doc ticks while preserving shared `_storage` blobs.
  - **One engine pipeline (1.2) + atomic timeout & resume.** Editor, agents, and benchmark run `lib/engine/pipeline.ts` with JSON-encoded step checkpoints in `generationRuns`; stale `>310s` `"running"`/`"queued"` runs transition atomically (`ifRunningStaleBefore`) to `failed`, `claimResume` prevents concurrent double-resume, and `agent-generation` shares a single 270s `invocationDeadlineAtMs` inside `/api/mcp`'s 300s budget.
  - **Design Memory & unified taste (1.1–1.6).** `lib/agent/effective-design-state.ts` unifies editor and agent taste/token/directive resolution (ignoring stored `defaultDesignTokens()` so poisoned projects heal, and preserving `explicitOverrides` in `compileTaste`).
  - **31 MCP tools & zero-checkout 5-client connect.** In-process MCP dispatch (`lib/agent/mcp-inprocess-dispatch.ts`), surgical co-editing (`insert_node`, `delete_node`, `move_node`, desktop/mobile/clear/hidden `patch_node`), single-pass `critique_design` (`720px` render + `900px` `checkTaste` facts), and zero-checkout setup commands across all 5 coding-agent clients.

## Product

Studio OS is a **design harness**: references → taste extraction → HARD/SOFT/AVOID directives → V6/IR v7 DesignNode JSON → infinite canvas. Benchmark: raw 5/10, harnessed 9/10, delta +4. Treat that as historical: it comes from a text-summary scorer graded against the same taste profile, one editorial set. Benchmark v2 ran on 2026-11-06 (the harness lost to raw Sonnet 10 to 2 with 2 ties) and `v2-2026-11-07-all`'s 75% raw-DesignNode headline is **void/inconclusive** (10/14 raw attempts failed JSON parse and were counted as harness wins; on the 4 mutually rendered pairs the harness went 0W–3L–1T). Benchmark v2 in the master plan (task 2.5) re-measures cleanly after `litt.md` dogfooding and Sprint C. Debut is already shipped.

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

- **V6 / IR v7 DesignNode** (`frame | text | image | button | divider | icon | input | svg`): `lib/canvas/design-node.ts`
- **Canvas state + reducer:** `lib/canvas/unified-canvas-state.ts`, `lib/canvas/canvas-reducer.ts`
- **Renderer:** `app/canvas-v1/components/ComposeDocumentViewV6.tsx`
- **Convex canvas:** `convex/schema.ts` (`canvasDocuments`), `convex/projects.ts` (`persistCanvasState` via `loadCanvas` / `saveCanvas` / agent saves, plus `deleteProject` cascade), dirty-only writes in `lib/canvas/canvas-save-policy.ts`, shared write helpers in `lib/canvas/canvas-document.ts`, signed-in reconcile in `lib/canvas/canvas-convex-sync.ts`, agent presence in `lib/canvas/agent-presence.ts`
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
- `convex/crons.ts`
- `convex/maintenance.ts`
- `lib/security/origin.ts`
- `lib/canvas/design-node.ts`
- `lib/canvas/tree-depth.ts`
- `lib/canvas/unified-canvas-state.ts`
- `lib/canvas/canvas-reducer.ts`
- `lib/canvas/canvas-context.tsx`
- `lib/canvas/canvas-convex-sync.ts`
- `lib/canvas/canvas-document.ts`
- `lib/canvas/canvas-save-policy.ts`
- `lib/canvas/canvas-content-hash.ts`
- `lib/canvas/agent-presence.ts`
- `app/canvas-v1/components/AgentCanvasPresence.tsx`
- `app/canvas-v1/components/AgentConnectPanel.tsx`
- `app/canvas-v1/components/ExportPopover.tsx`
- `app/canvas-v1/components/CanvasCode.tsx`
- `lib/agent/canvas-agent-ops.ts`
- `lib/agent/mcp-inprocess-dispatch.ts`
- `lib/agent/mcp-config-snippets.ts`
- `lib/agent/effective-design-state.ts`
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
