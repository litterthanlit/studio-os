# Studio OS

A design harness that makes AI models produce better design output, calibrated to each designer's taste. Import references, extract taste, constrain generation, edit on an infinite canvas.

**Live:** [studio-os.io](https://studio-os.io)

## Quick Start

```bash
npm install
cp .env.example .env.local  # or create manually (see below)
npm run dev                  # http://localhost:3000
```

### Environment

Minimum `.env.local`:
```
NEXT_PUBLIC_CONVEX_URL=
CONVEX_DEPLOYMENT=
CONVEX_INTERNAL_API_SECRET=
CONVEX_ADMIN_EMAILS=
PROVIDER_TOKEN_ENCRYPTION_KEY=
```

Convex is the backend boundary for user data, admin functions, public shares, and durable provider limits. Optional keys for full features: `OPENROUTER_API_KEY` (AI generation), `LUMMI_API_KEY` (stock photos), `OPENAI_API_KEY` (embeddings), `RESEND_API_KEY` (waitlist email).

## Verification

Run `npm run verify` for lint, type checking and a production build. Run `npm run verify:proofs` for regression checks. See [verification notes](./docs/VERIFY.md) for editor benchmarks and checks that use live services.

## For AI Agents

Read these before writing code. Do not start from `extensions/cursor/` — that folder is the live MCP plugin, not session memory.

1. **`SESSION.md`** — current resume, invariants, canonical paths (read first)
2. **`CLAUDE.md`** — codebase guide (architecture, commands, design system, constraints, key files)
3. **`AGENTS.md`** — role definitions (CEO, COO, Creative Director, QA) after the resume is clear

`npm run proof:session-continuity` fails if that order drifts.

## Architecture

- **Framework:** Next.js 16, App Router, TypeScript
- **Canvas:** Infinite canvas with V6 DesignNode renderer (5 node types, live HTML/CSS)
- **State:** `useReducer` with 50+ actions, snapshot undo/redo
- **Storage:** Convex for backend data and durable limits; localStorage is only a local cache/draft fallback
- **AI:** OpenRouter models configured in [model routes](./lib/ai/model-router.ts)
- **Taste Engine:** Reference extraction → directive compilation → constrained generation → feedback loop

## Marketing Images

Marketing backgrounds are gitignored. Generate locally:
```bash
# Requires LUMMI_API_KEY in .env.local
npm run generate:marketing-images
```
