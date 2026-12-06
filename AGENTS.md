# Studio OS

Verification:
- `npm run verify` (ESLint + TypeScript + Next.js production build)
- `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` (all offline proof gates)
- `npx convex dev --once` after any edit under `convex/`

`extensions/` holds shipped MCP plugins for external agents, not Studio OS architecture docs.

UI work follows `DESIGN.md` (tokens in `lib/design/tokens.ts`).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
