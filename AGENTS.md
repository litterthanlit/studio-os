# Studio OS · Builder Canvas

Start here when developing Studio OS. This file owns current product direction, priorities and verification. Update it in place when a decision changes. Keep history in Git.

**Help a builder choose a visual change to a real app, implement it with their coding agent and verify the result.** Start with builders improving existing web apps in Claude Code, Codex or Cursor.

For product strategy, read the [Builder Canvas founder audit](docs/product/builder-canvas-audit.md). It explains why builders would choose Studio over pasting screenshots into their agent and where an AI design director fits. Follow the engineering handoff below for current work.

## Current focus

The builder should see their current screen beside distinct alternatives, mark up a choice, then compare the running implementation with what they approved. Keep three inputs distinct. The current screen shows what exists, repo constraints say what to preserve, and inspiration says what to change.

Prioritize obstacles to that workflow. Defer more drawing tools, inspector controls, visual polish passes and new agent surfaces unless a specific task calls for them.

## What works today

| Area | Start here | Boundary |
| --- | --- | --- |
| Repo and screens | [Onboarding](components/new-project/useRepoSetup.ts), [capture](lib/repo/capture-pages.ts), [re-sync](lib/repo/resync-project.ts) | GitHub access is read-only. Hosted capture uses public HTTPS pages. A deployed page can differ from the synced commit. Re-sync protects edited artboards. |
| References and taste | [Agent state](lib/agent/effective-design-state.ts), [intent](lib/intent/brief.ts), [engine](lib/engine/pipeline.ts) | Inspiration takes priority over untouched page captures. The MCP brief reports stored taste and reference coverage. Generation and manual refresh run extraction. |
| Options and decisions | [Brainstorm](app/canvas-v1/components/BrainstormPanel.tsx), [MCP tools](lib/agent/mcp-tool-registry.ts), [canvas operations](lib/agent/canvas-agent-ops.ts) | A pick records a decision. External agents may need to retrieve it. A connection alone does not confirm acknowledgment. |
| Implementation | [Screen export](app/api/agent/screen-design/route.ts), [preview](lib/canvas/code-preview-doc.ts), [review](lib/verify/impl-review.ts) | The coding agent edits the repo. Review compares a supplied screenshot with a DesignNode artboard. A live iframe has no equivalent review baseline yet. |

## Engineering handoff

**Bring in a running screen.** Capture and recapture a user-approved local or signed-in state at the same viewport. Keep credentials local and preserve hosted public-address checks. Then make agent acknowledgment and before/after review visible for the chosen option.

### Reference and taste checks

- With six [captured pages](lib/repo/setup-steps.ts) followed by three default-weight inspiration images, all three inspirations should reach [MCP inspection](lib/agent/agent-references.ts), [perception](lib/engine/steps/analyzeReferences.ts) and generation. Keep user priorities, muted references and re-sync covered with `proof:agent-references`, `proof:engine-pipeline` and `proof:onboarding`.
- [Repo defaults](convex/githubRepos.ts) are a fallback until [extraction](lib/engine/steps/compileTaste.ts) succeeds. Reading `get_design_brief` makes no model calls. Check `referenceAnalysis` for the source, status, active count and verified coverage. A partial result covers the first six active images. Run `proof:taste-compile`, `proof:taste-degraded` and `proof:engine-pipeline` for changes to this flow.

## Builder test

Recruit ten builders in parallel with the fixes. Compare their usual screenshot workflow with Studio on a real change. Include signed-in and localhost screens. Record the first point each builder needs help or leaves the canvas.

Count builders who finish two distinct decisions within 14 days of their first session. Each requires a real screen, two or more options, a pick, a code change and a confirming screenshot. The second use must be self-initiated. Four of ten is a provisional threshold for further investment.

## Working in this repo

- [README](README.md) covers setup. [GitHub deployment](docs/deploy/github.md) covers operator configuration. The files under `extensions/` ship to agents using the product.
- Follow [DESIGN.md](DESIGN.md) and [design tokens](lib/design/tokens.ts) for UI changes. Convex owns signed-in project state. The browser holds drafts and cache.
- Run the relevant `proof:*` scripts in [package.json](package.json). Use `npm run proof:session-continuity` and `npm run proof:repo-invariants` for guide, link and MCP documentation changes.
- Full checks are `npm run verify` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all`. For capture and visual review changes, also run `npm run proof:onboarding` and `npm run proof:impl-review` with screenshots enabled. Report skipped checks separately.
- After editing `convex/`, regenerate bindings with `npx convex dev --once` and include the generated changes.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
