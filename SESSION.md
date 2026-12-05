# Studio OS — Session Resume

Read this file first before coding. Do not start from `extensions/cursor/` — those files document the shipped MCP plugin for external agents.

## Active State
- M0 and M1 (engine pipeline, Design Memory, Intent Engine, layered taste compile, cross-family pairwise judge) are live on `main`.
- `main` enforces `npm run verify` (`lint` + `typecheck` + `build`) and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all`.
- Note: Benchmark v2 (`npm run benchmark`) is the sole valid quality benchmark; never reference legacy prototype scores.

## Canonical paths
- `CLAUDE.md` — domain contracts & design craft judgment
- `AGENTS.md` — product restraint judgment & verification commands
- `lib/canvas/design-node.ts` — IR v7 `DesignNode` schema
- `convex/schema.ts` — Convex source-of-truth schema (`canvasDocuments`)
- `lib/engine/pipeline.ts` — unified generation/edit pipeline
