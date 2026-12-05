# Studio OS — Agent Guide

Read `SESSION.md` first for live resume state, and `CLAUDE.md` for non-enforceable design/persistence contracts. Never start from `extensions/` — those folders hold shipped MCP plugins for external agents, not Studio OS architecture docs.

## Product & Visual Judgment
- Default to minimal, functional, conversion-oriented restraint (clear hierarchy, calm density, crisp states, zero decorative excess) unless user references specify a stronger visual direction.
- Benchmark evaluation: `npm run benchmark` / Benchmark v2 is the source of truth — measure before tuning and never cite historical prototype deltas.
- Verify real visual/rendered output over assumptions when touching rendering or UI.

## Verification Commands
```bash
npm run verify                   # ESLint + TypeScript + Next.js production build
STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all  # All offline proof gates
```
After changing anything in `convex/`, regenerate and commit `convex/_generated/` via `npx convex dev --once`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
