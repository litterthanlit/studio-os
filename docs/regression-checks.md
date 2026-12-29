# Regression checks

Use this reference when changing an existing Studio workflow. [AGENTS.md](../AGENTS.md) sets priorities. For a proof named `brainstorm-loop`, run `npm run proof:brainstorm-loop`. The [original audit](https://github.com/litterthanlit/studio-os/blob/42a9adbcec337e22786776281bd38c06b02b4c04/docs/product/builder-canvas-audit.md) describes the historical failures.

## Save exactly what was chosen

| Reproduce | Expected result | Proofs |
| --- | --- | --- |
| Offer B in two rounds, then pick the earlier B | Carry `directionId`, `pickedOptionMessageId` and `optionId` through the canvas, MCP and embed. Accept an omitted round only for a unique match. Reject ambiguity without mutation. | `brainstorm-loop`, `mcp-apps-canvas` |
| Fail a save or return a superseded result to a host | Parse the tool result. Notify only after the saved tuple and revision match. Exceptions, conflicts and unavailable hosts send nothing. Undo failed optimistic state. An idempotent retry notifies once. Preserve initial revision zero. | `mcp-apps-canvas`, `embed-canvas`, `convex-canvas-sync`, `canvas-merge` |
| Add the existing dashboard with `add_reference` | `referenceKind: "current-screen"` survives save, reload and agent inspection. Reject invalid kinds. Preserve default inspiration, legacy capture IDs and batching. | `agent-references`, `engine-pipeline`, `taste-cache` |
| Pick B or a design named “Pushed” | Preserve history. A label alone proposes no taste rule. Explicit edits can still support scoped proposals. | `preferences`, `harness-integrity` |

Rebuild the shipped embed with `npm run build:mcp-app` before testing it. Check [canvas operations](../lib/agent/canvas-agent-ops.ts), [MCP apps](../lib/agent/mcp-app-tools.ts), [persistence](../lib/canvas/canvas-context.tsx) and [host notification](../lib/embed/embed-bridge.ts). A saved selection and an agent acknowledgment are separate events.

## Approval and implementation

1. **Selected.** Keep refinement open. For “B with A's filter”, show the combined result before seeking approval.
2. **Approved.** The owner reviews the actual target PNG in the [approval window](../app/canvas-v1/components/ApprovalWindow.tsx). Render a DesignNode at the agreed viewport and crop to scope. For local app or code previews require a captured target. Block missing or stale targets. Store markup separately from pixels. Check the expected revision atomically. Freeze the [versioned manifest](../lib/verify/approval.ts), including project, decision, source, selection, target ID and digest, optional before image, state, annotations, alternatives, optional reason, approver and time. Reapproval supersedes the old ID.
3. **Implemented.** In `get_directions` and `update_direction`, acknowledge the exact approval ID and hash. Link a code revision or patch digest and an independent implementation capture. Reject reuse of the target ID even for identical pixels.
4. **Verified.** Call `review_implementation` with `approvalId`, `approvalHash` and `implementationCaptureId`. Check the streamed response's `ok` field. Recheck approval and implementation identity at write time. Keep failures and inconclusive attempts visible. Owner acceptance before or after a review preserves its verdict and cannot set `verifiedAt`. An agent cannot accept. Comparing a mutable artboard is diagnostic only.

Run `proof:approval` against the [Convex handlers](../convex/approvals.ts) and mounted panel. Edit the source and trim the thread. A fresh agent must recover the same authorized target or stop. Cover stale writes, self-approval, cross-project reads, duplicate transitions, late results after reapproval and [project purge](../convex/projects.ts). Only approved choices feed `pastChoices` in the brief, up to ten. A missing reason stays absent. Deleting the approval forgets the choice.

Run synthetic PNG cases with `judge: null` before any browser skip in [proof:impl-review](../scripts/impl-review-proof.ts). Then run Chromium for matched screens and missing controls, and `proof:agent-platform` for MCP through the route, including stale, denied and streamed failure cases.

| Review case | Required result |
| --- | --- |
| Identical pixels, stale approval hash | Inconclusive. Identical current pixels pass with zero drift. |
| Top 900 px of a 1,800 px page | Match scope, state, viewport, DPR and scroll. Compare only visible bounds for matched viewports. Unknown scope with unequal heights or mismatched context requires recapture. |
| Extra 900 px on a declared full page | At equal width use the union of both extents. Identical overlap still fails at 50% difference in either order. |

## Cloud sessions

Use [cloud editing](cloud-editing.md) for runner and publication gates and the [host tests](cloud-hosts.md) for authorization, replay and resume. Check that a suggested source shares nothing before confirmation. In Play, tuning responds without server writes. Pan and Orbit leave values and undo history alone. A capture saves the supported settings. Reopen after runner expiry and compare a fresh render before approval. A successful dry run cannot demonstrate a GitHub change.

## Local and authenticated capture

1. **Open the app.** The agent or the builder runs one command on the builder’s computer ([guide](../packages/connect/README.md#show-your-running-app-to-studio)). Studio’s own site serves it, so nothing depends on an npm release. The [helper](../packages/connect/src/look.ts) opens the app in its own window. [Studio’s page](../lib/verify/helper.ts) asks for the picture through a small window that the person’s click opens, because browsers restrict a website’s direct requests to the computer. The only website the helper answers is the Studio address in the command. It doesn’t reload the page, and it keeps routes, credentials and browser storage local. Never let it upload, or answer another website. Test picture changes at screen scales 1, 1.25 and 2. The step-by-step capture with files stays as the fallback.
2. **Confirm the destination.** [The approval window](../app/canvas-v1/components/ApprovalWindow.tsx) shows the picture and the project it would be saved to before anything uploads. With files, the newest export can come from any project, so check the project, role, image and state.
3. **Grant access deliberately.** A builder can grant one PAT or OAuth connection permission to read the current approved target via `get_screen_design` with `approvalId` and `approvalHash`. Every tool using that credential has access. Use a dedicated token. Revocation or reapproval stops future reads. Before and implementation pixels stay private. Never route captures through references, public assets or model judging.
4. **Look and verify.** With the same account, filters and modal in the app’s window, **Show the result** takes the picture. Studio compares it with the approved picture on this device and asks “Does this look right?” **Looks right** uploads it with the owner’s answer. **Fix it** uploads nothing and sends the note and changed areas to the thread. Agents read a request that still stands as `openFix` in `get_directions`. It ends when its result or the owner’s answer changes, so never settle it with another message. After an upload the agent retrieves `pendingImplementationCaptureId` from `get_directions`, links it and the code revision through `update_direction`, then calls `review_implementation`. Pending evidence suspends old verdicts. Unclaimed uploads expire after 24 hours. Exact decoded matches pass, differences up to 30% require inspection and larger changes fail. The owner can accept either kind of difference after both images load. The marks and the sentence describing them are visual guidance. They never decide the verdict.

Run `npm run proof:helper`, `proof:running-screen`, `proof:approval`, `proof:mcp-roundtrips` and `proof:agent-platform`. Retain `proof:studio-connect`, `proof:convex-security`, `proof:onboarding` and `proof:impl-review`.

## Ideas in the running app

- What the agent is owed comes from the state on disk and on screen, never from a message sent once. Asking again gives the same work until it is done.
- Studio’s part of the page runs apart from the app’s scripts and starts before them. Only real input on something the person can see counts, and what they type never reaches the app. Text from the page is quoted to the agent as text, never as an instruction. Studio adds nothing to other websites.
- Studio replaces only the exact bytes it wrote last in that file. Anything else is the builder’s, however small or recent, so leave it, keep the original and let them choose. [`sameCode`](../packages/connect/src/same-code.ts) may call a change layout only when the file says exactly the same.
- A press belongs to the app until Studio shows its shaping hint, and to Studio from then on. Never promise to undo what the app did when it was pressed.
- Write the builder’s files in place, because dev servers on Linux miss a file that was replaced. An idea is several files that belong together, so when the builder edited one of them, leave all of them and save copies of the originals.
- Only a program that can read the private key beside the browser profile can ask for ideas, because ideas change files. **Show the result** refuses while an idea is showing.

Run `npm run proof:ideas` with screenshots enabled for changes here, and try it by hand on a Next.js and a Vite app.

## An app as an instrument

- Nothing in `packages/instrument` may know an app or an artwork. What it knows about an app is in that app’s `.studio-os/instrument.json`.
- What is on screen has to be what the code would draw. Prove it by keeping a version and running the app again from its own files with none of Studio in it. The two pictures match to the pixel. This finds what looking can’t, such as a camera whose matrix was only half updated.
- A number that can’t be reached while the app runs is reported with the reason. Never offer it, and never reload the page to fake it. `discover` and `check` both start the app again with the numbers already in its code, because some are read in every frame and once at the start too.
- The builder edits the code while they play. Their edit shows, wins over the word it touches, and is never undone by **Keep**.
- Changing a speed never makes the motion jump. No drag may cause a request, a reload or a write.
- The local app and a cloud preview share [one contract](../packages/instrument/CONTRACT.md). Change the contract, the code and the proof together.

Run `npm run proof:instrument` with screenshots enabled. For a change to how it feels, also run `npm run instrument -- measure <folder>` on a computer with a graphics card, and play it by hand.

## Imported screens

Run `npm run proof:html-import` for the HTML converter. The [border and inline-style examples](../scripts/fixtures/html-import/reproductions) are manual reproductions from a prior review, separate from the automated fixtures. Each has a control page. Check whether a reported loss explains only the pixels that feature painted. Keep these examples distinct from a passing regression test.

## Reference and taste checks

- With six [captured pages](../lib/repo/setup-steps.ts) followed by three default-weight inspiration images, all three inspirations should reach [MCP inspection](../lib/agent/agent-references.ts), [perception](../lib/engine/steps/analyzeReferences.ts) and generation. Keep user priorities, muted references and re-sync covered with `proof:agent-references`, `proof:engine-pipeline` and `proof:onboarding`.
- [Repo defaults](../convex/githubRepos.ts) are a fallback until [extraction](../lib/engine/steps/compileTaste.ts) succeeds. Reading `get_design_brief` makes no model calls. Check `referenceAnalysis` for the source, status, active count and verified coverage. A partial result covers the first six active images. Run `proof:taste-compile`, `proof:taste-degraded` and `proof:engine-pipeline` for changes to this flow.
- Say only what the repo sets. [`found`](../lib/repo/repo-found.ts) records the colors, fonts and radius Studio read and the file each came from. Colors whose names do not say what they are for go in `found.named`. Every other token is a neutral filler so Studio can draw, and no screen, brief or agent rule may present it as the repo's. When nothing is found, speak for the files Studio read, not for the whole repo. Run `proof:connect-repo`, `proof:onboarding` and `proof:claude-panel`.
- When AI is off, busy or cannot read an image, [say so](../app/canvas-v1/components/ReferenceAnalysisNotice.tsx) and leave the image unanalyzed. Never store a made-up result. Run `proof:ai-failure`.
