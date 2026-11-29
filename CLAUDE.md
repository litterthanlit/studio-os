# CLAUDE.md

Guidance for AI agents working in the Studio OS codebase. Read this before writing code.

**Session continuity:** read [`SESSION.md`](./SESSION.md) first (current resume and invariants). This file is the codebase map. Do not start from `extensions/cursor/`.

## Agent roles

The session that owns a plan **orchestrates and never writes code**. It reads the plan, writes each task brief, dispatches a subagent, reads the report, runs the verification commands, and decides what happens next. It may edit docs (`SESSION.md`, plans, specs, PR text). Any change under `app/`, `lib/`, `convex/`, `scripts/`, `components/`, `types/` or `extensions/` is made by a dispatched subagent, never by the orchestrator, whatever model the orchestrator runs on.

Model split for dispatched work:

| Role | Model | Rule |
|---|---|---|
| Implementer, contract-bearing task (changes a shared type, an engine step, a hotspot file, or something later tasks build on) | Opus | Default for anything in the master plan's hotspot list |
| Implementer, contained task (one module, one proof, no shared contract) | Sonnet | |
| Reviewer, every task | Opus | A reviewer is only worth its cost if it catches what the implementer missed |
| Mechanical work (fixture generation, doc syncs, renames with a script) | Haiku | Never a code change that needs judgment |

Each implementer gets one task, the plan path, and the file list; it reports what it changed, what it ran, and what failed. Each reviewer gets the diff and the task's gate, not the implementer's conclusions.

## Product

Studio OS is a **design harness** — it makes AI models produce better design output, calibrated to each designer's taste. Designers import references, the system extracts taste, and generation is constrained by that taste profile. Output is structured DesignNode JSON rendered on an infinite canvas with a full editing environment.

The harness is not yet proven. Benchmark v2 ran on 2026-11-06 and the harness lost to raw Sonnet 10 to 2 with 2 ties over 14 cases. The gate, the fixes in flight and the current numbers are in `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`. The older "+4" figure came from a scorer that graded against the same taste profile it was given; do not cite it.

## Commands

```bash
npm run dev                        # Dev server on port 3000
npm run build                      # Production build (type errors fail the build)
npm run vercel-build               # Vercel build: deploys Convex first when CONVEX_DEPLOY_KEY is set
npm run lint                       # ESLint 9 flat config
npm run typecheck                  # tsc --noEmit
npm run verify                     # lint + typecheck + build
npm run proof:all                  # Every proof:* script plus security:regression (offline)
npx convex dev                     # Run Convex backend in development
npm run generate:marketing-images  # Fetch + crop Lummi images into public/marketing/
npm run benchmark                  # Full benchmark: taste extraction + raw vs harnessed + scoring
npm run benchmark:preflight        # Phase 1 only: taste extraction (no dev server needed)
```

Verification is `npm run verify` plus `npm run proof:all`. The proof scripts live in `scripts/*-proof.ts`, run offline with mocked model calls, and are listed in `docs/VERIFY.md`. Run both before every pull request. Manual browser checks cover what the proofs cannot.

## Environment

Create `.env.local` with at minimum:

```
NEXT_PUBLIC_CONVEX_URL=
CONVEX_DEPLOYMENT=
CONVEX_INTERNAL_API_SECRET=
PROVIDER_TOKEN_ENCRYPTION_KEY=
```

Convex auth/provider configuration is deployment-specific. Local UI work can use `STUDIO_OS_DEV_AUTH_BYPASS=true`; protected Convex functions still require a real identity.

External features degrade gracefully: `ANTHROPIC_API_KEY` (AI generation; `OPENROUTER_API_KEY` only for non-Claude model routes), `OPENAI_API_KEY` (embeddings), `LUMMI_API_KEY` (stock photos), `RESEND_API_KEY` (waitlist emails).

## Architecture

### Route Groups

```
app/
├── (dashboard)/       # Main app — sidebar + dot-grid
├── (canvas-view)/     # Fullscreen canvas — no sidebar
├── (marketing)/       # Public marketing site
├── api/               # Route handlers
├── auth/              # Auth entrypoints
├── onboarding/        # New user onboarding
├── share/             # Public share pages
└── published/         # Published export pages
```

### Data Layer

Project data is migrating to **Convex**. `localStorage` under `studio-os:*` remains a cache/draft fallback through `lib/project-store.ts`; backend data, public shares, published export metadata, admin inspiration data, provider usage, and rate limits live in Convex.

### Canvas Data Model

`UnifiedCanvasState` with flat `items: CanvasItem[]` array. Seven item kinds:

| Kind | Purpose |
|------|---------|
| `reference` | Imported reference images with taste extraction |
| `artboard` | Breakpoint-scoped design containers (desktop/mobile) with DesignNode tree |
| `frame` | Canvas-surface frames — DesignNode fields inlined (single-level, no wrapper) |
| `text` | Canvas-surface text — DesignNode fields inlined |
| `note` | Sticky notes |
| `arrow` | Annotation arrows |
| `code` | Code/spec surface — `name`, `language`, `content`; no DesignNode tree |

**Selection model:** `activeItemId` gates which item's node tree is editable. `selectedNodeId` / `selectedNodeIds` for nodes within the active item. Any item with DesignNode content (artboard, frame, text) can be active. Code items are selected via `selectedItemIds` only (`activeItemId` stays null).

**State engine:** `useReducer` with 50+ action types. Snapshot-based undo/redo (max 50 entries, in-memory). Canvas provider in `lib/canvas/canvas-context.tsx`.

### V6 / IR v7 DesignNode Model

8 universal node types: `frame | text | image | button | divider | icon | input | svg`. Expanded CSS style model (positioning, CSS Grid, `flexGrow`, coverImage backgrounds, gradients, transforms, blend modes, clip paths, multi-layer effects, `responsiveOverrides.mobile`, per-breakpoint `hidden`). Hybrid layout: auto-layout by default, absolute positioning for breakout.

Width/height type: `number | "hug" | "fill"`.

### AI Generation Pipeline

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

**Taste loop (closed):** Generate → compare variants → pick → edit → confirm taste changes → reference own work → generate better.

- **Weighted references:** star/default/mute per reference (2x/1x/0x in extraction)
- **Section-level regeneration:** right-click section → "Regenerate similar/different"
- **Variant comparison:** carousel tabs (Base/Pushed) on artboard, PICK_VARIANT to commit
- **Generation-as-reference:** right-click section → "Use as Reference" (html-to-image capture)
- **Feedback loop:** taste edit detection at generation boundary, userOverrides become hard constraints

### Theme System

Editor chrome: **Light | Dark | System** stored in localStorage. `data-theme` attribute on editor root. Semantic tokens in `app/globals.css`. Dashboard/marketing use `next-themes` separately.

Dark mode: `@custom-variant dark` in `globals.css` ties Tailwind's `dark:` to `[data-theme="dark"]`. Use semantic classes (`bg-card-bg`, `text-text-secondary`) inside the editor.

## Design System

### Colors
- Accent: `#4B57DB` / hover: `#3D49C7` / light: `#D1E4FC` / subtle: `#EDF1FE`
- Backgrounds: `#FAFAF8` (primary), `#F5F5F0` (panels), `#FFFFFF` (surfaces)
- Borders: `#EFEFEC` (chrome, 0.5px), `#E5E5E0` (controls, 1px), `#4B57DB` (active, 1.5px)
- Text: `#1A1A1A` (primary), `#6B6B6B` (secondary), `#A0A0A0` (muted)

### Typography
- **Bespoke Serif** (`font-serif`) — display headings only. NEVER for body or UI.
- **Geist Sans** — all UI text, body, buttons, labels.
- **IBM Plex Mono** — overline kickers (`.mono-kicker` 10px uppercase tracking-[1px] `#A0A0A0`), code, data.

### Radius
`rounded-[2px]` (inputs), `rounded-[4px]` (cards/buttons), `rounded-[6px]` (containers). No `rounded-xl` or pill shapes.

### Icons
Two sources, nothing else:

- **Bespoke set** in `app/canvas-v1/components/EditorIcons.tsx` for editor tools, element types, panels, theme and Settings (`IconSettings`, also used in the dashboard sidebars). Its style (tight corners, one stroke weight) follows the logo mark (`public/studio-os-mark.svg`); its metaphors do not.
- **Lucide** for everything else: generic utility glyphs (chevrons, close, copy, trash, alignment). Sidebar: 18px `strokeWidth={1}`. Elsewhere: 16px `strokeWidth={1.5}`.

`IconArtboardFrame` (the corner-bracket frame) is the reference glyph: every other icon is drawn to match its line ends, corners, live area and weight. Do not change it. `proof:editor-icons` pins its full markup, and that of `IconHandPalm` (the user-approved hand from main); `--print-pins` regenerates the pins.

Rules for the bespoke set. `npm run proof:editor-icons` enforces 1–3; 4 and 5 are review checks:
1. `viewBox="0 0 14 14"`, `stroke="currentColor"`, no hard-coded colors. Default 14px, stroke 1.1; callers pass 1.1 too, with no per-call bumps. The bottom dock renders every icon through `DockIcon` (18px, stroke 1.15); never pass `size` or `strokeWidth` there.
2. Butt line caps and round joins, set once in `createSvgProps`. No icon overrides `strokeLinecap`, `strokeLinejoin` or `transform`, by attribute, `style` or spread, except `IconHandPalm` while its markup matches the pin. Where a stroke turns a corner, use the Frame's 0.8 radius; stroked rects in the nine dock glyphs must take `rx="0.8"`, elsewhere `rx="0.8"` or none; filled rects use `rx="0.3"`. Zero-length segments fail (butt caps draw nothing), so draw dots as small filled circles.
3. Every icon's stroked geometry stays inside the 1–13 box (IconSettings and IconHandPalm are allowlisted); aim the main shape at the Frame's 2–12 live area. Each icon's stroked length is pinned in the proof's `INK_FLOOR` table; a redraw that shrinks it by more than 8% fails, so update the entry deliberately (`--print-ink` prints the table).
4. Put coordinates on 0.5 increments where the shape allows, so lines stay crisp at 11–14px (not checked: arcs land off-grid). Use the metaphor designers already know from Figma, Framer and Paper: corner brackets for frame, a caret writing the Studio OS mark for Direction (a `>` with a short typed slat over the mark's base slat), a hand for pan, a gear for settings. Brand comes from the drawing style, never from inventing a new symbol. No pills.
5. Check new glyphs at 11, 13 and 14px in the real editor before merging.

### Rules
1. Violet-blue `#4B57DB` is the ONLY accent color
2. Panel chrome: solid `bg-white`, no blur, no transparency
3. Panel headers: `.mono-kicker` pattern
4. Compact list rows (40px thumb, hover borders), not big cards
5. No decorative gradients, heavy shadows, or emojis
6. All inputs: `focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40`

## Key Files

### Canvas & State
| File | Purpose |
|------|---------|
| `lib/canvas/unified-canvas-state.ts` | All types: CanvasItem, FrameItem, TextItem, ArtboardItem, UnifiedCanvasState |
| `lib/canvas/canvas-reducer.ts` | 50+ actions, history integration, updateItemTree helper |
| `lib/canvas/canvas-context.tsx` | React provider, load/save, useCanvas hook |
| `lib/canvas/canvas-item-conversion.ts` | canvasItemToDesignNode, designNodeToCanvasItem, getNodeTree, withUpdatedTree |
| `lib/canvas/design-node.ts` | DesignNode types, tree walkers, clone helpers |
| `lib/canvas/design-style-to-css.ts` | DesignNodeStyle → React CSSProperties |

### Rendering & Interaction
| File | Purpose |
|------|---------|
| `app/canvas-v1/components/UnifiedCanvasView.tsx` | Main canvas — items, gestures, drag, tools |
| `app/canvas-v1/components/ComposeDocumentViewV6.tsx` | V6 renderer — live HTML/CSS, full interaction |
| `app/canvas-v1/components/CanvasArtboard.tsx` | Artboard wrapper — header, renderer, generation animation |
| `app/canvas-v1/components/CanvasFrame.tsx` | Canvas-level frame renderer |
| `app/canvas-v1/components/CanvasText.tsx` | Canvas-level text renderer |
| `app/canvas-v1/components/CanvasCode.tsx` | Code/spec item surface |
| `app/canvas-v1/components/VariantCarousel.tsx` | Pill tabs for variant comparison |

### Inspector & Panels
| File | Purpose |
|------|---------|
| `app/canvas-v1/components/InspectorPanelV3.tsx` | Right rail — Design inspector |
| `app/canvas-v1/components/MiniRail.tsx` | Top floating pills — project/panel toggles, Connect agent (`AgentConnectPanel.tsx`), zoom, Export (`ExportPopover.tsx`) |
| `app/canvas-v1/components/inspector/DesignNodeInspector.tsx` | V6 inspector — all property sections |
| `app/canvas-v1/components/LayersPanelV3.tsx` | Tree navigator — Site/Canvas/References/Notes groups |
| `app/canvas-v1/components/PromptComposerV2.tsx` | Generation pipeline + taste feedback dialog trigger |
| `app/canvas-v1/components/EditorTransportBar.tsx` | Bottom toolbar — tools, zoom, generate, undo/redo |

### AI & Taste
| File | Purpose |
|------|---------|
| `app/api/canvas/generate-component/route.ts` | Section regeneration (older route; full-page generation runs through `lib/engine`) |
| `lib/canvas/design-tree-prompt.ts` | Prompt builder — full page + section-level |
| `lib/canvas/design-tree-validator.ts` | Validates/normalizes AI output |
| `lib/canvas/design-media-resolver.ts` | Resolves photo intents to stock URLs |
| `app/api/taste/extract/route.ts` | Taste refresh from the editor; the engine calls `lib/taste/extract-core.ts` directly |
| `lib/canvas/directive-compiler.ts` | TasteProfile → HARD/SOFT/AVOID directives |
| `lib/canvas/taste-edit-tracker.ts` | Detects taste-divergent edits for feedback loop |
| `lib/canvas/section-context-builder.ts` | Sibling section summaries for section regen |
| `types/taste-profile.ts` | TasteProfile type with userOverrides |
| `lib/engine/pipeline.ts`, `lib/engine/steps/*` | The generation pipeline and its seven steps |
| `app/api/engine/runs/route.ts`, `lib/engine/client.ts` | Start and follow a run |
| `lib/intent/*` | Reference measurement, perception and the design brief |
| `lib/taste/compile.ts` | Layered taste compile (derived, explicit, learned, measured) |
| `lib/agent/mcp-tool-registry.ts`, `app/api/mcp/route.ts`, `app/api/agent/*` | MCP tools for coding agents and the routes behind them |

### Export
| File | Purpose |
|------|---------|
| `lib/canvas/design-node-to-html.ts` | DesignNode → HTML (inline styles, responsive classes) |
| `lib/canvas/build-export-zip.ts` | ZIP handoff (index.html + README) |
| `app/canvas-v1/components/inspector/ExportTab.tsx` | Export UI — scope, format, ZIP, publish |
| `convex/publicContent.ts` | Publish and share links (Convex mutations) |

## Constraints (DO NOT violate)

- `PUSH_HISTORY` BEFORE the mutation it records
- All structural actions sync across same-`siteId` responsive counterparts (desktop/mobile). App screen sets also share a `siteId` but never sync; use `responsiveSyncArtboardIds()` in `lib/canvas/canvas-reducer.ts`
- Text nodes: double-click goes straight to contentEditable, NO popover
- Keep UI in the design system — no new colors, no emojis
- No `rounded-xl` or `rounded-lg`. Inside the editor (`app/canvas-v1`), use the semantic token classes from `app/globals.css` so dark mode works. Elsewhere, use the hex values from the Design System section directly.
- Canvas-level FrameItem/TextItem: single-level model (DesignNode fields inlined, no wrapper)
- `activeItemId` (not `activeArtboardId`) — any editable item can be active
- `getNodeTree()` / `withUpdatedTree()` for tree access — never access `.pageTree` directly in new code

## Caveats

- `useSearchParams()` must be in a `<Suspense>` boundary (caused production build outage)
- `@react-pdf/renderer` requires `transpilePackages` in `next.config.ts`
- Type errors fail the build. `next.config.ts` does not ignore them. Fix them; do not treat them as pre-existing.
- Marketing images (`public/marketing/*.webp`) are gitignored — run `npm run generate:marketing-images`
- `.next-build-verify/` is a stale build cache — in `.gitignore` + `.vercelignore`, do not commit
