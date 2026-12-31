# Studio OS

**Build software visually.** Design in the app you're building. Point at something you want to change. Try three ideas from your coding agent, shape one by hand and check the result in code. If you already have something worth playing with, start there.

[Open Studio OS](https://studio-os.io) · [Try a cloud session](docs/cloud-editing.md) · [Read the vision](VISION.md) · [Contribute](AGENTS.md)

## Try one change

Open a project you know well. Choose something you can judge by eye, like the spacing of a gallery or the way a particle field moves.

| I want to… | Start here | What gets saved |
| --- | --- | --- |
| Tune a running app without a local setup | On a deployment with **cloud editing enabled**, open a supported personal GitHub project. Review the launch plan. Choose [Play](docs/cloud-editing.md#play-with-the-app) if offered. | Capture saves a moment in the session. Keep freezes a draft. Publishing requires a separate, explicit approval. |
| Try ideas in a local or signed-in app | Have your coding agent [open the running app](packages/connect/README.md#try-ideas-in-the-running-app). Choose **Change something** and point. | Trying an idea temporarily changes local files. Keep writes your chosen version there. This flow doesn't record the choice in Studio's cloud history. |
| Compare directions or sketch a change | Open the canvas. Start from a saved screen or paste a screenshot. Mark the area and ask your agent for alternatives. | A pick stays open for refinement. Approval freezes a target for the agent to implement and check. |

Cloud editing is an opt-in preview. The public site and the deployment your agent uses may have different capabilities. A missing public screenshot doesn't mean a supported project can't run in the cloud.

## Working with your agent

Try asking for an outcome instead of naming a tool.

> The gallery feels cramped. Show me three layouts with the same images. Let me adjust the spacing.

Then try “Keep the spacing I just set. Use the heading from the first idea.” In [cloud sessions](docs/cloud-editing.md#redesign-a-screen), your agent needs the files you confirm and matching sections to mix. On the canvas, mark up an alternative and ask the agent to show the combination before you approve.

### Connecting a coding agent

Use the MCP endpoint on the **same Studio deployment** as your project. For the public site, add `https://studio-os.io/api/mcp` to a host that supports remote MCP and browser OAuth. Review the return domain and grant access to one project, or **All my projects** if you need to create or switch projects. For cloud testing, follow the [host guide](docs/cloud-hosts.md) or [remote Codex pairing](docs/cloud-editing.md#connect-codex-from-a-remote-terminal).

Ask “Show my Studio OS projects” or “Resume the gallery in Studio.” Some hosts show an inline view. Others give you a link to open with the same account. If the chat is idle, send the request there. Saving a note alone won't wake it.

For Claude Code, Codex, Cursor, Gemini CLI and Antigravity setup options, see the [Connect CLI](packages/connect/README.md). Local stdio is available through `npm run mcp:server`.

## Quick Start

To develop Studio OS itself, use Node 22.23 or newer and npm.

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

Pushes to `main` and most pull requests run the dependency audit, lint, types, proofs, browser checks, Convex codegen and a production build. Pull requests limited to Markdown at the root or in `docs/` run a smaller set of checks. See [the selector](scripts/ci-scope.mjs).

The `app` job opens the built app in Chrome against a throwaway Convex deployment. It signs up, creates a project, writes on the canvas and finds the work again from a second browser. To run it locally, use two terminals. It refuses any Convex deployment that is not on your machine.

```bash
CONVEX_AGENT_MODE=anonymous npx convex dev
```

```bash
npm run smoke:app
```

## For AI Agents

Start with [AGENTS.md](AGENTS.md) for product direction, code paths and verification. The material in `extensions/cursor/` and the other extension folders is for agents working on a live canvas.

## Architecture

| Area | Implementation |
| --- | --- |
| App | Next.js App Router, React and TypeScript |
| Cloud editing | The [session service](lib/cloud/session.ts) binds the source revision, confirmed files, options and approvals. [Play](app/cloud/LivePlay.tsx) responds on the device. The [private runner](scripts/cloud/runner/README.md) builds and checks versions. |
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
