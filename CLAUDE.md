# CLAUDE.md — Studio OS Domain Contracts & Judgment

Automated invariants (lint rules, `activeArtboardId`, `rounded-lg`/`rounded-xl`, `backdrop-blur`, direct `.pageTree`, `PUSH_HISTORY` ordering, raw agent `.json()`, `useSearchParams` `<Suspense>`, CSS/font bans, legacy `PageNode`/`ComposeDocumentView` freezes, judge thresholds) are enforced in CI via `npm run lint` and `npm run proof:repo-invariants`. Keep reading below strictly to non-enforceable domain judgment and persistence traps.

## Visual & Icon Craft
- **Palette & typography:** Sole accent `#4B57DB`. `Bespoke Serif` is display-only; `Geist Sans` handles UI; `IBM Plex Mono` (`.mono-kicker`) handles technical metadata. Inside `app/canvas-v1`, use semantic CSS variables (`--panel-bg`, `--text-primary`, etc.); outside the editor, keep crisp Tailwind/CSS styling without frosted glass.
- **Bespoke editor icons (`EditorIcons.tsx`):** Hand-crafted metaphors matching Figma/Framer/Paper restraint; align coordinates to a `0.5px` pixel grid where possible and verify legibility at 11/13/14px rather than shipping sloppy strokes.

## Non-Obvious Interaction & Persistence Traps
- **Direct text editing:** Double-clicking a text node enters `contentEditable` directly — never insert an intermediate formatting popover.
- **Clearing style overrides across breakpoints / instances:** JSON serialization strips `undefined`. Clearing a style key on mobile or a component instance child when the base style sets that key MUST persist a neutral sentinel (`OVERRIDE_CLEARED_VALUE` / `overridePatch` in `lib/canvas/breakpoint-override.ts`) — dropping to `undefined` would fall back to the desktop/master value on reload.
- **Convex storage limits & source of truth:** `canvasDocuments.state` is stored as a JSON string (`canvas-state-codec.ts`) to avoid Convex's 16-level object nesting cap. Convex is always the source of truth (`localStorage` is offline draft/cache only). Be mindful of `DATA-02` (Convex's 1 MiB document size cap on `generationRuns`).
- **Responsive breakpoint sync vs. app screen sets:** Structural edits sync across linked desktop/mobile breakpoint artboards for the same site via `responsiveSyncArtboardIds`, never across independent multi-screen app artboards sharing a `siteId`.
- **Verification habit:** Non-trivial features should add/update an offline `scripts/*-proof.ts` gate registered in `package.json` (`npm run proof:all`), and keep shipped plugin MCP tool docs in sync with `lib/agent/mcp-tool-registry.ts`.
