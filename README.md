# Studio OS

Studio OS is a visual workspace for builders and coding agents. Bring in a screen, compare alternatives, mark up a choice and check the implementation against the approved design.

[Open Studio OS](https://studio-os.io) · [Contributing and current priorities](AGENTS.md)

## Connecting a coding agent

Claude Code, Codex, Cursor, Gemini CLI and Antigravity can use the hosted MCP server at `https://studio-os.io/api/mcp`. See the [Connect CLI](packages/connect/README.md) for setup or run `npm run mcp:server` for local stdio.

## Working on an existing app

1. **Bring in context.** Connect a GitHub repository or upload a folder. Studio indexes routes, components and tokens. It can capture public deployed pages. For a signed-in or local state, paste a screenshot. The agent can inspect source from a linked GitHub repo with `get_repo_index` and `get_repo_file`.
2. **Choose references.** Mark important inspiration as primary. Ask the agent to read `get_design_brief` and fetch the actual images with `get_references`. Use specific reference IDs when the board is crowded.
3. **Compare options.** Ask the agent to call `present_visual_options`. Sketch over the alternatives and pick one in Brainstorm. Ask the agent to retrieve the decision with `get_directions` if its host doesn't relay the pick.
4. **Implement and check.** Your coding agent changes your source files. It can read an artboard with `get_screen_design` and follow edits with `get_canvas_changes`. For an approved DesignNode artboard, supply a screenshot of the running implementation to `review_implementation` and check for drift, missing controls and stale approvals.

## Quick Start

```bash
npm ci
cp .env.example .env.local  # or create manually (see below)
npm run dev                  # http://localhost:3000
```

### Environment

Start with these settings in `.env.local`.
```bash
NEXT_PUBLIC_CONVEX_URL=
CONVEX_DEPLOYMENT=
CONVEX_INTERNAL_API_SECRET=
CONVEX_ADMIN_EMAILS=
PROVIDER_TOKEN_ENCRYPTION_KEY=
```

Convex is the source of truth for projects, canvas documents, Design Memory, generation runs, agent tokens, and durable rate limits.

Optional keys enable additional services.
- `ANTHROPIC_API_KEY` — Claude generation, perception, and Anthropic cross-family judging
- `OPENAI_API_KEY` — cross-family visual judge (`pairwiseJudge`, defaults to `openai/gpt-5`) and embeddings
- `OPENROUTER_API_KEY` — non-Claude/non-OpenAI model route overrides (`MODEL_ROUTE_*`)
- `LUMMI_API_KEY` — stock photography resolution (`photo:` intents and marketing backgrounds)
- `RESEND_API_KEY` — waitlist and transactional email
- `STUDIO_OS_AGENT_DAILY_GENERATIONS` / `STUDIO_OS_AGENT_DAILY_CRITIQUES` — per-user daily agent caps (default `100` each)

## Continuous integration

Pull requests run the dependency audit and repository checks. Code changes also build the Connect CLI, run lint, type checks and security checks, and select proofs by changed path. Convex and Chromium jobs start after verification succeeds when the change affects those areas. For the exact rules, see [the selector](scripts/ci-scope.mjs).

Changes to CI, root dependencies or build configuration select the full suite. Every push to `main` also runs it. To request full verification on a feature branch, choose **Actions → CI → Run workflow** and select that branch.

Preview the checks for your committed changes locally after fetching `origin/main`.

```bash
git diff --no-renames --name-only -z origin/main...HEAD -- | node scripts/ci-scope.mjs
```

## For AI Agents

Start with [AGENTS.md](AGENTS.md) for product direction, code paths and verification. The material in `extensions/cursor/` and the other extension folders is for agents working on a live canvas.

## Architecture

| Area | Implementation |
| --- | --- |
| App | Next.js App Router, React and TypeScript |
| Canvas | [DesignNode](lib/canvas/design-node.ts) trees, responsive overrides and [reducer](lib/canvas/canvas-reducer.ts) with snapshot undo and redo |
| Storage | [Convex](convex/schema.ts) stores signed-in projects, shared canvas revisions and Design Memory. Local storage holds drafts and cached data. |
| Generation | The [engine](lib/engine/pipeline.ts) analyzes references, builds a brief, compiles taste preferences, generates a design and verifies it. |
| Verification | Chromium renders designs for [layout and accessibility checks](lib/verify/scan.ts), [taste checks](lib/taste-check/) and optional [visual judging](lib/verify/judge.ts). |
| Agent access | The [MCP registry](lib/agent/mcp-tool-registry.ts) defines the available tools. The [model router](lib/ai/model-router.ts) selects providers for server-side model calls. |

## Marketing images

Generate the gitignored marketing backgrounds locally with a configured `LUMMI_API_KEY`.

```bash
npm run generate:marketing-images
```
