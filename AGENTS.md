# Studio OS · Builder Canvas

Start here when developing Studio OS. This file owns current product direction, priorities and verification. Update it in place when a decision changes. Keep history in Git.

**Build software visually — with the coding agent you already love.** Start with builders improving existing web apps in Claude Code, Codex or Cursor. Read the [founder audit](docs/product/builder-canvas-audit.md) for the reasoning.

## Current focus

**The visual decision is the fundamental unit.** The Builder Canvas lets the builder compare and approve a change. The AI Design Director explains tradeoffs. Design Memory preserves the choice and its rationale. Verification checks the running result. A compatible agent embed and the full canvas should share one decision.

Keep three inputs distinct. The current screen shows what exists, repo constraints say what to preserve, and inspiration says what to change. Defer more drawing tools, inspector controls, polish passes and agent surfaces unless a specific task calls for them.

## What works today

| Area | Start here | Boundary |
| --- | --- | --- |
| Repo and screens | [Onboarding](components/new-project/useRepoSetup.ts), [capture](lib/repo/capture-pages.ts), [re-sync](lib/repo/resync-project.ts) | GitHub access is read-only. Hosted capture uses public HTTPS pages. A deployed page can differ from the synced commit. Re-sync protects edited artboards. |
| References and taste | [Agent state](lib/agent/effective-design-state.ts), [intent](lib/intent/brief.ts), [engine](lib/engine/pipeline.ts) | Inspiration takes priority over untouched page captures. The MCP brief reports stored taste and reference coverage. Generation and manual refresh run extraction. |
| Options and decisions | [Brainstorm](app/canvas-v1/components/BrainstormPanel.tsx), [MCP tools](lib/agent/mcp-tool-registry.ts), [canvas operations](lib/agent/canvas-agent-ops.ts) | A pick records a selection on a mutable item. External agents may need to retrieve it. A connection alone does not confirm acknowledgment. |
| Implementation | [Screen export](app/api/agent/screen-design/route.ts), [preview](lib/canvas/code-preview-doc.ts), [review](lib/verify/impl-review.ts) | The coding agent edits the repo. Review compares a supplied screenshot with a DesignNode artboard. A live iframe has no equivalent review baseline yet. |

## Engineering handoff

**Plan against [PR #161 at `e61f1bd`](https://github.com/litterthanlit/studio-os/commit/e61f1bd).** These are proposed changes. Agree on the 1B capture fields first. Build the local helper in parallel with 1A → 1B → 1C. Connect recapture to 1C before pilot sessions.

### Phase 1 · Trust and verification

**1A · Save the right selection.** All seven cases below reproduced locally on this base with synthetic inputs, a mock host and Chromium. Port the diagnostic fixtures to the named suites. Run each offline with `npm run proof:<name>` before and after the fix.

| Case | Change | Required proof |
| --- | --- | --- |
| 1 · Two rounds offer B | In `lib/agent/canvas-agent-ops.ts`, return the option message ID through `app/api/agent/canvas/route.ts` and both open/present paths in `lib/agent/mcp-app-tools.ts`. Carry `(directionId, pickedOptionMessageId, optionId)` through `packages/mcp-app-canvas/src/{types.ts,CanvasStage.tsx,main.tsx}`. Share matching in `lib/canvas/{agent-direction,canvas-reducer}.ts` and agent writes. | `brainstorm-loop`, `mcp-apps-canvas` — explicit old B survives, missing round succeeds only for one match, ambiguous or invalid round rejects without mutation. |
| 2 · Failed save still tells the host “I picked B” | In `main.tsx` parse the tool’s JSON text. Return and require the exact saved tuple and revision, including idempotent retries. For the live frame, move notification from dispatch to matching save acknowledgment in `lib/canvas/canvas-context.tsx`. | `mcp-apps-canvas`, `embed-canvas`, `convex-canvas-sync`, `canvas-merge` — errors, exceptions, unavailable host, conflicts and superseded responses send nothing. Undo failed optimistic state. Confirmed retries notify once. Preserve initial revision zero. |
| 3 · Agent adds a dashboard as inspiration | Validate and persist optional `referenceKind` on `add_reference` in `lib/agent/canvas-agent-ops.ts`. Document it in `lib/agent/mcp-tool-registry.ts`. Reuse `lib/canvas/reference-selection.ts`. | `agent-references`, `engine-pipeline`, `taste-cache` — explicit `current-screen` survives save/reload and MCP inspection. Reject invalid kinds. Preserve default inspiration, legacy capture IDs and #161 batching. |
| 4 · Picking B invents a typography preference | Keep `PICK_VARIANT` history in `lib/canvas/canvas-reducer.ts`. Remove label-only inference in `lib/taste/preferences.ts`. | Update `preferences` and `harness-integrity` — B and “Pushed” alone propose nothing. Explicit edits still produce scoped proposals. |

For case 2, carry the tuple and revision through `app/canvas-v1/components/{BrainstormPanel,BrainstormOptionBadge,UnifiedCanvasView}.tsx` and `lib/embed/{embed-bridge.ts,embed-bridge-context.tsx}`. Rebuild the shipped app with `npm run build:mcp-app` before testing. A saved selection and an agent acknowledgment are separate events.

**1B · Preserve the approval.** Add `lib/verify/approval.ts`, `convex/approvals.ts` and `convex/captures.ts` with tables in `convex/schema.ts`. Store versions independently of canvas backups and message history. Show the actual target PNG before approval. Render DesignNode via `lib/render/render.ts` at the agreed viewport and crop to the approved scope. For live/code previews require a local target capture. Bind the target to the reviewed state key. Keep markup separate from compared pixels. Block approval if the target is missing.

| Transition | Required evidence |
| --- | --- |
| Selected | A saved choice pins the round and option. Refinement stays open. For “B with A’s filter”, show the combined result before seeking approval. |
| Approved | Only a builder with write access can approve in `BrainstormPanel.tsx`. Check the expected saved revision atomically. Freeze project, decision and approval IDs, source item and selection when applicable, target capture ID and digest, optional before ID, capture metadata, annotations, optional reason, approver and time. Hash the versioned manifest. Reapproval supersedes the old ID. |
| Implemented | Extend `get_directions` and `update_direction` via `lib/agent/{mcp-tool-registry,convex-agent-client}.ts` and the canvas route. Show acknowledgment for the exact approval ID/hash. Attach the code revision or patch digest and an independent implementation capture. Reject reuse of the target ID even if the pixels should match. |
| Verified | Append a passing visual review only if the approval hash and implementation revision are still current at write time. Keep failures and inconclusive attempts visible. Report untested behavior and unavailable control checks separately. |

Register new suites in `package.json`. Add `scripts/approval-proof.ts` as `proof:approval` using a local Convex fixture. Edit the source and trim the round after approval. A fresh agent must recover the same authorized target or stop. Reject stale writes, self-approval by agents, cross-project reads, duplicate transitions and late results after reapproval. Delete private blobs and records on explicit removal and project purge in `convex/projects.ts`.

**1C · Verify the approved version.** Extend `review_implementation` in `lib/agent/mcp-tool-registry.ts` and `app/api/agent/review-implementation/route.ts` with `approvalId`, `approvalHash` and `implementationCaptureId`. Resolve the frozen pixels server-side. Keep legacy artboard reviews diagnostic only. In `lib/verify/impl-review.ts`, return `pass | fail | inconclusive` with a reason. Check the streamed response’s `ok` field before using a verdict.

| Case | Required result in `scripts/impl-review-proof.ts` |
| --- | --- |
| 5 · Stale hash, identical pixels | Replace the existing stale-pass assertion. Stale or superseded approval → inconclusive. Identical current pixels → pass with zero drift. |
| 6 · Top 900px of a page 1800px tall | Mismatched scope, state, viewport, DPR or scroll, or unequal heights with unknown scope → inconclusive, request recapture. Compare matched viewports only within their visible bounds. |
| 7 · Extra 900px silently passes | For declared full pages at the same width, count missing and extra pixels over the union of both extents. A 900px vs 1800px pair with identical overlap fails at 50% in either order. |

Run synthetic PNG cases with `judge: null` before any browser skip. Run `proof:impl-review` with Chromium for the matched screen and missing-button controls. Extend `proof:agent-platform` from MCP through the route for approval success, stale hashes, cross-project denial and streamed `ok: false`.

### Phase 2 · Local and authenticated capture

1. **Capture locally.** Add an interactive `studio-os capture` session in `packages/connect/src/capture.ts`, wired through `{args,cli,commands,types}.ts` and an optional Playwright dependency in `packages/connect/package.json`. Open a fresh headed browser. The builder navigates, signs in and stages the screen. Keep the session open. Leave `lib/repo/capture-pages.ts` and hosted public-address checks unchanged.
2. **Share one reviewed image.** Preview locally. On consent export a lossless viewport PNG and versioned JSON with digest, random state key, CSS viewport, DPR, scroll, scope and pixel dimensions. Keep raw routes, cookies, headers and browser storage local. Restage if pixels expose secrets. In a new `app/canvas-v1/components/RunningScreenImport.tsx`, let the signed-in builder confirm project and role (`current-screen`, `target` or `implementation`) and bind recaptures to the chosen approval before upload.
3. **Keep captures private.** Verify image bounds and digest server-side. Authorize project access on upload and every byte read. Use opaque IDs. Extend `get_screen_design` in the MCP registry and `app/api/agent/screen-design/route.ts` to return frozen pixels by approval ID only with explicit builder permission for that agent. Bypass public asset URLs, reference uploads, taste batching, automatic model judging and legacy taste scoring. Reference priority alone cannot isolate private screens.
4. **Recapture.** In the same session, check the route against the local state key, restore viewport and scroll, and ask the builder to confirm account, data, filters and modal after reload. If state changed, restage it. Compare the new capture to the approved target in 1C. Show before, approval and running result together. Discard the session on exit. To resume, reopen the local manifest and explicitly reconfirm the staged state before reusing its key.

Add `scripts/running-screen-proof.ts` as `proof:running-screen`. Use a loopback login fixture with a filtered modal. Assert cancel sends zero bytes, credential canaries stay local, no automatic reference or model calls occur, access and deletion work, and changed state blocks verification. Exercise a matching recapture and a real visual regression. Retain `proof:studio-connect`, `proof:convex-security`, `proof:onboarding` and `proof:impl-review`.

### Reference and taste checks

- With six [captured pages](lib/repo/setup-steps.ts) followed by three default-weight inspiration images, all three inspirations should reach [MCP inspection](lib/agent/agent-references.ts), [perception](lib/engine/steps/analyzeReferences.ts) and generation. Keep user priorities, muted references and re-sync covered with `proof:agent-references`, `proof:engine-pipeline` and `proof:onboarding`.
- [Repo defaults](convex/githubRepos.ts) are a fallback until [extraction](lib/engine/steps/compileTaste.ts) succeeds. Reading `get_design_brief` makes no model calls. Check `referenceAnalysis` for the source, status, active count and verified coverage. A partial result covers the first six active images. Run `proof:taste-compile`, `proof:taste-degraded` and `proof:engine-pipeline` for changes to this flow.

## Builder test

Recruit ten builders now. After both phases pass, compare Studio with their usual workflow, including browser-capable agents, on real localhost and signed-in screens. Record the first point they need help. Count embedded and full-canvas use equally.

- **Explore → choose → implement → verify.** Require a real screen, two or more alternatives, an approval, code change and confirming capture. The provisional threshold is 4/10 builders voluntarily completing a second distinct decision within 14 days of their first session.
- **Implement → inspect → verify.** Inspect one implemented change against a prior approval. Without one, the builder can establish a first baseline. That alone cannot verify the result. Track completed reviews and voluntary repeats separately.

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
