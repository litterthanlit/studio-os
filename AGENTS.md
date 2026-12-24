# Studio OS · Builder Canvas

Start here when developing Studio OS. This file owns current product direction, priorities and verification. Update it in place when a decision changes. Keep history in Git.

**Build software visually — with the coding agent you already love.** Start with designers who build. They judge by eye, ship existing web apps with Claude Code, Codex or Cursor, and need the result to match what they meant. Read the [founder audit](docs/product/builder-canvas-audit.md) for the reasoning.

## Current focus

**The visual decision is the fundamental unit.** The Builder Canvas lets the builder compare and approve a change. The AI Design Director explains tradeoffs. Design Memory preserves the choice and its rationale. Verification checks the running result. A compatible agent embed and the full canvas should share one decision.

Keep three inputs distinct. The current screen shows what exists, repo constraints say what to preserve, and inspiration says what to change.

**Exploring comes first, and the interface stays out of the way.** Studio opens on the person's screens with its panels closed. There is no welcome dialog. An empty canvas says what to do once the saved one has loaded. Until then one line says it is opening, and offers to try again if that is slow or fails. Never call a project empty before the answer is known. The starter canvas explains itself in one line. Ideas appear on the canvas under the design they grew from, and choosing or varying one happens on the design itself. Keep one next step visible, and put anything else behind a control that already exists. Defer more drawing tools, inspector controls and agent surfaces unless a specific task calls for them.

## What works today

| Area | Start here | Boundary |
| --- | --- | --- |
| Repo and screens | [Onboarding](components/new-project/useRepoSetup.ts), [capture](lib/repo/capture-pages.ts), [re-sync](lib/repo/resync-project.ts) | GitHub access is read-only and covers only the person's own GitHub account. Organization repos stay blocked until access is checked per person and repo ([rule](lib/repo/installation-access.ts)). Hosted capture uses public HTTPS pages. A deployed page can differ from the synced commit. Re-sync protects edited artboards. |
| References and taste | [Agent state](lib/agent/effective-design-state.ts), [intent](lib/intent/brief.ts), [engine](lib/engine/pipeline.ts) | Inspiration takes priority over untouched page captures. The MCP brief reports stored taste and reference coverage. Generation and manual refresh run extraction. |
| Options and decisions | [Ideas on the canvas](app/canvas-v1/components/IdeaActions.tsx), [family tree](lib/canvas/idea-tree.ts), [Brainstorm thread](app/canvas-v1/components/BrainstormPanel.tsx), [MCP tools](lib/agent/mcp-tool-registry.ts), [canvas operations](lib/agent/canvas-agent-ops.ts) | “More like this” records the parent idea and waits. A person still prompts their agent for each round. Picking allows refinement. The next step for a picked idea shows above the dock and opens [one window](app/canvas-v1/components/ApprovalWindow.tsx) that asks one question at a time. Owner approval freezes a private viewport and notes independently of the canvas. Acknowledgment pins the exact approval ID and hash. |
| Ideas in the running app | [Session](packages/connect/src/ideas.ts), [on the page](packages/connect/src/page-layer.ts), [files](packages/connect/src/idea-files.ts), [code finder](packages/connect/src/page-facts.ts) | The builder points at a part of their app and sees three ideas in place, shapes one by hand and keeps it in the code ([guide](packages/connect/README.md#try-ideas-in-the-running-app)). The agent waits on one command and does what it prints. The app’s files change only while an idea shows and go back byte for byte. An edit made meanwhile stays, and the builder chooses which version to keep. An idea that would undo work saved since the builder asked is refused. Exact files and lines need React in development. Studio does not save these choices yet. The agent hears what was kept, what lost and why, as text. |
| An app as an instrument | [Reading the code](packages/instrument/src/lift.ts), [in the page](packages/instrument/src/page/runtime.ts), [finding what matters](packages/instrument/src/discover.ts), [the words](packages/instrument/src/deck/main.ts) | The builder’s app runs, and one row of words under it changes its own numbers while they move their hand ([guide](packages/instrument/README.md)). A drag never leaves the browser. **Keep** writes the numbers into the code. Works with Vite apps, started from this repo. Studio doesn’t open it yet. The agent chooses the words with [its guide](packages/instrument/GUIDE.md). |
| Past choices | [Record](lib/verify/choice.ts), [approval](convex/approvals.ts), [brief](lib/agent/agent-design-brief.ts) | Approving saves what was asked, the idea that was picked, the ideas that lost and the builder’s reason. The server reads all but the reason from the saved thread, so the record outlives it. Agents get the ten newest as `pastChoices` in the brief. A pick alone is never remembered, because an agent can pick for the builder. Never fill in a missing reason. Deleting the approval forgets the choice. Studio’s own generation does not read past choices yet, and the repo gets them only as text the builder or their agent puts there. |
| Implementation | [Screen export](app/api/agent/screen-design/route.ts), [helper](packages/connect/src/look.ts), [preview](lib/canvas/code-preview-doc.ts), [review](lib/verify/impl-review.ts) | The agent edits the repo. A small helper on the builder’s computer opens the running app and takes its picture when Studio asks. Only a current frozen target and an independent linked capture can verify a viewport. Mutable artboard comparisons are diagnostic. Behavior remains untested. |
| Cloud Play and Capture | [Editor](app/cloud/LivePlay.tsx), [layout](lib/cloud/layout-live/validate.ts), [live artwork](lib/cloud/instrument/README.md), [capture recipes](lib/cloud/moments.ts), [private runner](scripts/cloud/runner/README.md) | Cloud is opt-in. The owner chooses files and approves launch. Play tunes supported controls on this device. Capture saves a checked moment to this session. Keep and independent verification still require the owner. Run `npm run test:cloud`. |
| Discovered controls | [Probe](lib/cloud/runner/adaptive-plan.ts), [source edits](lib/cloud/adaptive/bind.ts), [player](app/cloud/AdaptivePlay.tsx) | On a supported Vite screen the owner chooses **Discover controls**. Studio tests the selected source values in a fresh sandbox. In MCP, inspect the session for options marked `adaptive`. Use `compose_cloud_option` with `baseId`, a new `id`, `title`, `summary` and `variation: { captureId, values: [{ id, value }] }`. Use the reported ranges. Omit `captureId` to start from the current settings. This makes an alternative and leaves the owner's selection intact. Run `npm run test:cloud:adaptive`. |

## Engineering handoff

**Current priority** — Exercise the signed-in flow with a real coding agent on a builder’s own repo. Track the first point they need help. The [original baseline at `e61f1bd`](https://github.com/litterthanlit/studio-os/commit/e61f1bd) predates the fixes below. Keep these cases as regression gates.

### Phase 1 · Trust and verification

**1A · Save the right selection.** All seven cases below reproduced locally on this base with synthetic inputs, a mock host and Chromium. Run the named suites offline with `npm run proof:<name>` when changing the loop.

| Case | Change | Required proof |
| --- | --- | --- |
| 1 · Two rounds offer B | In `lib/agent/canvas-agent-ops.ts`, return the option message ID through `app/api/agent/canvas/route.ts` and both open/present paths in `lib/agent/mcp-app-tools.ts`. Carry `(directionId, pickedOptionMessageId, optionId)` through `packages/mcp-app-canvas/src/{types.ts,CanvasStage.tsx,main.tsx}`. Share matching in `lib/canvas/{agent-direction,canvas-reducer}.ts` and agent writes. | `brainstorm-loop`, `mcp-apps-canvas` — explicit old B survives, missing round succeeds only for one match, ambiguous or invalid round rejects without mutation. |
| 2 · Failed save still tells the host “I picked B” | In `main.tsx` parse the tool’s JSON text. Return and require the exact saved tuple and revision, including idempotent retries. For the live frame, move notification from dispatch to matching save acknowledgment in `lib/canvas/canvas-context.tsx`. | `mcp-apps-canvas`, `embed-canvas`, `convex-canvas-sync`, `canvas-merge` — errors, exceptions, unavailable host, conflicts and superseded responses send nothing. Undo failed optimistic state. Confirmed retries notify once. Preserve initial revision zero. |
| 3 · Agent adds a dashboard as inspiration | Validate and persist optional `referenceKind` on `add_reference` in `lib/agent/canvas-agent-ops.ts`. Document it in `lib/agent/mcp-tool-registry.ts`. Reuse `lib/canvas/reference-selection.ts`. | `agent-references`, `engine-pipeline`, `taste-cache` — explicit `current-screen` survives save/reload and MCP inspection. Reject invalid kinds. Preserve default inspiration, legacy capture IDs and #161 batching. |
| 4 · Picking B invents a typography preference | Keep `PICK_VARIANT` history in `lib/canvas/canvas-reducer.ts`. Remove label-only inference in `lib/taste/preferences.ts`. | Update `preferences` and `harness-integrity` — B and “Pushed” alone propose nothing. Explicit edits still produce scoped proposals. |

For case 2, carry the tuple and revision through `app/canvas-v1/components/{BrainstormPanel,BrainstormOptionBadge,UnifiedCanvasView}.tsx` and `lib/embed/{embed-bridge.ts,embed-bridge-context.tsx}`. Rebuild the shipped app with `npm run build:mcp-app` before testing. A saved selection and an agent acknowledgment are separate events.

**1B · Preserve the approval.** Start in `lib/verify/approval.ts`, `convex/approvals.ts` and `convex/captures.ts` with tables in `convex/schema.ts`. Store versions independently of canvas backups and message history. Show the actual target PNG before approval. Render DesignNode via `lib/render/render.ts` at the agreed viewport and crop to the approved scope. For live/code previews require a local target capture. Bind the target to the reviewed state key. Keep markup separate from compared pixels. Block approval if the target is missing.

| Transition | Required evidence |
| --- | --- |
| Selected | A saved choice pins the round and option. Refinement stays open. For “B with A’s filter”, show the combined result before seeking approval. |
| Approved | Only a builder with write access can approve in `ApprovalWindow.tsx`. Check the expected saved revision atomically. Freeze project, decision and approval IDs, source item and selection when applicable, target capture ID and digest, optional before ID, capture metadata, annotations, the choice and what it was picked over, optional reason, approver and time. Hash the versioned manifest. Reapproval supersedes the old ID. |
| Implemented | Extend `get_directions` and `update_direction` via `lib/agent/{mcp-tool-registry,convex-agent-client}.ts` and the canvas route. Show acknowledgment for the exact approval ID/hash. Attach the code revision or patch digest and an independent implementation capture. Reject reuse of the target ID even if the pixels should match. |
| Verified | Append a passing visual review only if the approval hash and implementation revision are still current at write time. Keep failures and inconclusive attempts visible. The owner may say the current result looks right as soon as they see it, before or after the check. Before the check, store the answer on that capture and copy it to the review when it lands. Store it on the review as `acceptance`, keep the verdict, and never set `verifiedAt`. Agents cannot accept. Report untested behavior and unavailable control checks separately. |

Run `npm run proof:approval` for the Convex fixture and mounted approval panel. Edit the source and trim the round after approval. A fresh agent must recover the same authorized target or stop. Reject stale writes, self-approval by agents, cross-project reads, duplicate transitions and late results after reapproval. Delete private blobs and records on explicit removal and project purge in `convex/projects.ts`.

**1C · Verify the approved version.** Use `review_implementation` in `lib/agent/mcp-tool-registry.ts` and `app/api/agent/review-implementation/route.ts` with `approvalId`, `approvalHash` and `implementationCaptureId`. Resolve the frozen pixels server-side. Keep legacy artboard reviews diagnostic only. In `lib/verify/impl-review.ts`, return `pass | fail | inconclusive` with a reason. Check the streamed response’s `ok` field before using a verdict.

| Case | Required result in `scripts/impl-review-proof.ts` |
| --- | --- |
| 5 · Stale hash, identical pixels | Replace the existing stale-pass assertion. Stale or superseded approval → inconclusive. Identical current pixels → pass with zero drift. |
| 6 · Top 900px of a page 1800px tall | Mismatched scope, state, viewport, DPR or scroll, or unequal heights with unknown scope → inconclusive, request recapture. Compare matched viewports only within their visible bounds. |
| 7 · Extra 900px silently passes | For declared full pages at the same width, count missing and extra pixels over the union of both extents. A 900px vs 1800px pair with identical overlap fails at 50% in either order. |

Run synthetic PNG cases with `judge: null` before any browser skip. Run `proof:impl-review` with Chromium for the matched screen and missing-button controls. Extend `proof:agent-platform` from MCP through the route for approval success, stale hashes, cross-project denial and streamed `ok: false`.

### Phase 2 · Local and authenticated capture

1. **Open the app.** The agent or the builder runs one command on the builder’s computer ([guide](packages/connect/README.md#show-your-running-app-to-studio)). Studio’s own site serves it, so nothing depends on an npm release. The [helper](packages/connect/src/look.ts) opens the app in its own window. [Studio’s page](lib/verify/helper.ts) asks for the picture through a small window that the person’s click opens, because browsers restrict a website’s direct requests to the computer. The only website the helper answers is the Studio address in the command. It doesn’t reload the page, and it keeps routes, credentials and browser storage local. Never let it upload, or answer another website. Test picture changes at screen scales 1, 1.25 and 2. The step-by-step capture with files stays as the fallback.
2. **Confirm the destination.** [The approval window](app/canvas-v1/components/ApprovalWindow.tsx) shows the picture and the project it would be saved to before anything uploads. With files, the newest export can come from any project, so check the project, role, image and state.
3. **Grant access deliberately.** A builder can grant one PAT or OAuth connection permission to read the current approved target via `get_screen_design` with `approvalId` and `approvalHash`. Every tool using that credential has access. Use a dedicated token. Revocation or reapproval stops future reads. Before and implementation pixels stay private. Never route captures through references, public assets or model judging.
4. **Look and verify.** With the same account, filters and modal in the app’s window, **Show the result** takes the picture. Studio compares it with the approved picture on this device and asks “Does this look right?” **Looks right** uploads it with the owner’s answer. **Fix it** uploads nothing and sends the note and changed areas to the thread. Agents read a request that still stands as `openFix` in `get_directions`. It ends when its result or the owner’s answer changes, so never settle it with another message. After an upload the agent retrieves `pendingImplementationCaptureId` from `get_directions`, links it and the code revision through `update_direction`, then calls `review_implementation`. Pending evidence suspends old verdicts. Unclaimed uploads expire after 24 hours. Exact decoded matches pass, differences up to 30% require inspection and larger changes fail. The owner can accept either kind of difference after both images load. The marks and the sentence describing them are visual guidance. They never decide the verdict.

Run `npm run proof:helper`, `proof:running-screen`, `proof:approval`, `proof:mcp-roundtrips` and `proof:agent-platform`. Retain `proof:studio-connect`, `proof:convex-security`, `proof:onboarding` and `proof:impl-review`.

### Ideas in the running app

- What the agent is owed comes from the state on disk and on screen, never from a message sent once. Asking again gives the same work until it is done.
- Studio’s part of the page runs apart from the app’s scripts and starts before them. Only real input on something the person can see counts, and what they type never reaches the app. Text from the page is quoted to the agent as text, never as an instruction. Studio adds nothing to other websites.
- Studio replaces only the exact bytes it wrote last in that file. Anything else is the builder’s, however small or recent, so leave it, keep the original and let them choose. [`sameCode`](packages/connect/src/same-code.ts) may call a change layout only when the file says exactly the same.
- A press belongs to the app until Studio shows its shaping hint, and to Studio from then on. Never promise to undo what the app did when it was pressed.
- Write the builder’s files in place, because dev servers on Linux miss a file that was replaced. An idea is several files that belong together, so when the builder edited one of them, leave all of them and save copies of the originals.
- Only a program that can read the private key beside the browser profile can ask for ideas, because ideas change files. **Show the result** refuses while an idea is showing.

Run `npm run proof:ideas` with screenshots enabled for changes here, and try it by hand on a Next.js and a Vite app.

### An app as an instrument

- Nothing in `packages/instrument` may know an app or an artwork. What it knows about an app is in that app’s `.studio-os/instrument.json`.
- What is on screen has to be what the code would draw. Prove it by keeping a version and running the app again from its own files with none of Studio in it. The two pictures match to the pixel. This finds what looking can’t, such as a camera whose matrix was only half updated.
- A number that can’t be reached while the app runs is reported with the reason. Never offer it, and never reload the page to fake it. `discover` and `check` both start the app again with the numbers already in its code, because some are read in every frame and once at the start too.
- The builder edits the code while they play. Their edit shows, wins over the word it touches, and is never undone by **Keep**.
- Changing a speed never makes the motion jump. No drag may cause a request, a reload or a write.
- The local app and a cloud preview share [one contract](packages/instrument/CONTRACT.md). Change the contract, the code and the proof together.

Run `npm run proof:instrument` with screenshots enabled. For a change to how it feels, also run `npm run instrument -- measure <folder>` on a computer with a graphics card, and play it by hand.

### Reference and taste checks

- With six [captured pages](lib/repo/setup-steps.ts) followed by three default-weight inspiration images, all three inspirations should reach [MCP inspection](lib/agent/agent-references.ts), [perception](lib/engine/steps/analyzeReferences.ts) and generation. Keep user priorities, muted references and re-sync covered with `proof:agent-references`, `proof:engine-pipeline` and `proof:onboarding`.
- [Repo defaults](convex/githubRepos.ts) are a fallback until [extraction](lib/engine/steps/compileTaste.ts) succeeds. Reading `get_design_brief` makes no model calls. Check `referenceAnalysis` for the source, status, active count and verified coverage. A partial result covers the first six active images. Run `proof:taste-compile`, `proof:taste-degraded` and `proof:engine-pipeline` for changes to this flow.
- Say only what the repo sets. [`found`](lib/repo/repo-found.ts) records the colors, fonts and radius Studio read and the file each came from. Colors whose names do not say what they are for go in `found.named`. Every other token is a neutral filler so Studio can draw, and no screen, brief or agent rule may present it as the repo's. When nothing is found, speak for the files Studio read, not for the whole repo. Run `proof:connect-repo`, `proof:onboarding` and `proof:claude-panel`.
- When AI is off, busy or cannot read an image, [say so](app/canvas-v1/components/ReferenceAnalysisNotice.tsx) and leave the image unanalyzed. Never store a made-up result. Run `proof:ai-failure`.

## Builder test

Recruit ten builders now. After both phases pass, compare Studio with their usual workflow, including browser-capable agents, on real localhost and signed-in screens. Record the first point they need help. Count embedded and full-canvas use equally.

- **Explore → choose → implement → verify.** Require a real screen, two or more alternatives, an approval, code change and confirming capture. The provisional threshold is 4/10 builders voluntarily completing a second distinct decision within 14 days of their first session.
- **Implement → inspect → verify.** Inspect one implemented change against a prior approval. Without one, the builder can establish a first baseline. That alone cannot verify the result. Track completed reviews and voluntary repeats separately.

## Working in this repo

- [README](README.md) covers setup. [GitHub deployment](docs/deploy/github.md) covers operator configuration. The files under `extensions/` ship to agents using the product.
- Follow [DESIGN.md](DESIGN.md) and [design tokens](lib/design/tokens.ts) for UI changes. Convex owns signed-in project state. The browser holds drafts and cache.
- Run the relevant `proof:*` scripts in [package.json](package.json). Use `npm run proof:session-continuity` and `npm run proof:repo-invariants` for guide, link and MCP documentation changes.
- Full checks are `npm run verify` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all`. For sign-in, routing, layout or canvas start-up changes, also run `npm run smoke:app` ([setup](README.md#continuous-integration)). For capture and visual review changes, also run `npm run proof:onboarding`, `npm run proof:impl-review`, `npm run proof:helper`, `npm run proof:ideas` and `npm run proof:instrument` with screenshots enabled. Report skipped checks separately.
- After editing `convex/`, regenerate bindings with `npx convex dev --once` and include the generated changes.
- A canvas save that found no stored canvas sends revision 0, never a missing revision. The server then refuses to replace one that appeared meanwhile.
- New stored fields are optional, because open tabs and saved rows keep the old shape. Once a merge has written a new field, a git revert fails to deploy. Roll the site back in Vercel, then fix forward.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
