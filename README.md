# Studio OS

A shared, web-native design canvas and taste engine for humans and coding agents. Curate references, calibrate taste on an infinite canvas, co-edit designs live with your coding agent over MCP, verify output with deterministic and cross-family checks, and sync directly to React + Tailwind code.

**Live:** [studio-os.io](https://studio-os.io)

## Connecting a Coding Agent (MCP)

Studio OS exposes a hosted Streamable HTTP MCP server at `https://studio-os.io/api/mcp` (plus a local stdio fallback via `npm run mcp:server`) for **Claude Code**, **Cursor**, **Gemini CLI**, **Antigravity**, and **Codex**:

- **Extensions & skills:** `extensions/antigravity/`, `extensions/claude/`, `extensions/cursor/`, `extensions/gemini/`
- **CLI setup:** `packages/connect/` (`connect --token <sos_live_…> --client <client>`)
- **Core co-editing loop (31 MCP tools):**
  1. **Context & references:** `get_design_brief` (compiled HARD/SOFT/AVOID directives, tokens, IR v7 guide) + `get_references` (native MCP reference images, weights, roles, annotations, and optional X-ray region crops)
  2. **Author & edit:** `submit_design` (validated IR v7 `DesignNode` screens), `import_html`, surgical node operations (`patch_node` with desktop/mobile overrides, `insert_node`, `delete_node`, `move_node`), `write_canvas`, or async server generation (`generate_screen`, `generate_screen_set`, `get_run`)
  3. **Unbiased verification:** `critique_design` (Chromium render + deterministic layout/a11y checks + `check_taste` + strictly cross-family vision critic mapped to `sectionIds`/`nodeIds`), `check_taste`, `get_render`, and `review_implementation`
  4. **Live co-editing & code handoff:** `get_selection`, `select_on_canvas`, `get_canvas_changes` (CSS-level diffs from designer edits), and `get_screen_design(format: "tsx", nodeIds: true)`

## Quick Start

```bash
npm ci
cp .env.example .env.local  # or create manually (see below)
npm run dev                  # http://localhost:3000
```

### Environment

Minimum `.env.local`:
```bash
NEXT_PUBLIC_CONVEX_URL=
CONVEX_DEPLOYMENT=
CONVEX_INTERNAL_API_SECRET=
CONVEX_ADMIN_EMAILS=
PROVIDER_TOKEN_ENCRYPTION_KEY=
```

Convex is the source of truth for projects, canvas documents, Design Memory, generation runs, agent tokens, and durable rate limits.

Optional keys for full capabilities:
- `ANTHROPIC_API_KEY` — Claude generation, perception, and Anthropic cross-family judging
- `OPENAI_API_KEY` — cross-family visual judge (`pairwiseJudge`, defaults to `openai/gpt-5`) and embeddings
- `OPENROUTER_API_KEY` — non-Claude/non-OpenAI model route overrides (`MODEL_ROUTE_*`)
- `LUMMI_API_KEY` — stock photography resolution (`photo:` intents and marketing backgrounds)
- `RESEND_API_KEY` — waitlist and transactional email
- `STUDIO_OS_AGENT_DAILY_GENERATIONS` / `STUDIO_OS_AGENT_DAILY_CRITIQUES` — per-user daily agent caps (default `100` each)

## Verification & Proofs

```bash
npm run verify                   # ESLint + TypeScript + Next.js production build
npm run proof:all                # All offline proof gates + security regression checks
npm run proof:session-continuity # Continuity and MCP tool-doc sync gate
```

After changing anything in `convex/`, regenerate and commit `convex/_generated/` with `npx convex dev --once`.

## For AI Agents

Read these before writing code. Do not start from `extensions/cursor/` — that folder is the live MCP plugin, not session memory.

1. **`SESSION.md`** — current resume, invariants, canonical paths (read first)
2. **`CLAUDE.md`** — codebase guide (architecture, commands, design system, constraints, key files)
3. **`AGENTS.md`** — role definitions (CEO, COO, Creative Director, QA) after the resume is clear

`npm run proof:session-continuity` fails if that order drifts.

## Architecture

- **Framework:** Next.js 16 (App Router, Turbopack), React, TypeScript
- **Design IR & Canvas:** Infinite canvas with IR v7 `DesignNode` renderer (`frame`, `text`, `image`, `button`, `divider`, `icon`, `input`, `svg`), responsive mobile overrides, live selection presence, and node-by-node co-edit merging
- **State:** `useReducer` with snapshot undo/redo, undo rebasing across remote agent writes, and dirty-fingerprint Convex persistence
- **Storage:** Convex (`canvasDocuments`, Design Memory tables, `generationRuns`, `canvasPresence`, `agentTokens`, file storage); `localStorage` is cache/offline draft only
- **Engine & Taste Brain:** Shared server pipeline (`lib/engine/pipeline.ts`) — measured palette/grid/type scale + reference perception → layered taste compile (`derived ← explicit ← learned`) → HARD/SOFT/AVOID directives → generation & Live Build streaming
- **Verification:** Locked-down headless Chromium (`@sparticuz/chromium-min`) running deterministic layout/a11y checks (`lib/verify/scan.ts`), deterministic `check_taste` (`lib/taste-check/`), and strictly cross-family vision judging (`lib/verify/judge.ts`)
- **AI Routing:** Direct Anthropic SDK for Claude, OpenAI direct for GPT-5 judging, OpenRouter for overrides (`lib/ai/model-router.ts`)

## Marketing Images

Marketing backgrounds are gitignored. Generate locally:
```bash
# Requires LUMMI_API_KEY in .env.local
npm run generate:marketing-images
```
