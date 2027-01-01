# Studio OS

**Build software visually. Your app is like an instrument, and Studio is the designer’s best friend.** A designer should be able to point at something, try three ideas from their coding agent in place, shape one by hand and keep it in code. They should also be able to start by playing, before they know what to ask for.

[VISION.md](VISION.md) describes the experience we’re building toward. Keep the current work order here. [README](README.md) explains what someone can use today. [Design](DESIGN.md) covers interaction and appearance. [Regression checks](docs/regression-checks.md) protect existing workflows.

## What to build next

**Next milestone.** A designer opens an existing project from a connected cloud chat, changes something by eye and returns to the saved version in a second session. They never have to guess a file, interpret a numbered slider or paste a session ID. Test the same journey on an unfamiliar repo. Check the [current limits](docs/cloud-editing.md) before promising it.

1. **Open the right thing.** From Studio or a visual request in a connected chat, resume the right project, app and screen. A cloud user should need no terminal or local session. Suggest the source from the running app and its imports. Ask only to resolve genuine ambiguity or grant access. Keep the owner in control of execution and sharing.
2. **Make the first drag useful.** Offer a few controls named for what changes. A particle field might have drift and glow. A checkout might have row spacing and press depth. Use the connected agent to propose contextual controls, names, ranges and variations. Keep a useful set available without a model call. Show a control only when it has a source binding and a visible effect. Aim for 60 fps on the reference device. Measure input to visible change. Keep agent calls, builds and writes out of the drag.
3. **Explore without losing a version.** Keep the app in focus as ideas arrive. Point, tune, compare with the original, capture a moment and mix parts of two ideas. Use the canvas when spreading work out helps. Preserve the person's hand edits when an agent responds, the runner expires or a different host resumes the work. Make it clear what a capture will restore.
4. **Finish in code.** Show the exact change before approval. Preserve concurrent edits. Record the owner's choice and optional reason. Check the result from a fresh run of the changed code. Show what remains untested.

**Start with observed friction.** [Source suggestions](lib/cloud/adaptive/suggest.ts) currently cover a narrow set of Vite drawings. [Discovered controls](lib/cloud/runner/adaptive-plan.ts) can become “Radius” and “Radius 2”. The [player](app/cloud/LivePlay.tsx) and [cloud editor](app/cloud/CloudEditor.tsx) offer Capture, Apply, Keep and approval. Test whether a designer can predict which one changes code. Simplify the first point of confusion before adding another panel. Keep one clear next action. Keep the current screen, repo constraints and inspiration distinct. Use the same interaction principles for a whole screen, a component and an artwork. Keep repo names, demo file paths and named worlds out of product logic.

## How to tell if it works

Give someone a project they know. Ask them to change how it feels. Avoid naming a tool, a file or a sequence of clicks.

- **Product UI.** In an unfamiliar app, ask for a calmer screen. Try three ideas, combine one header with another layout and adjust spacing by hand. Resume from a second authorized host. Check that the selected app, version and hand edits survived.
- **Artwork.** In Solar Wind Breath, find the live scene, change the glow, move around it without changing the controls, save a moment and reopen it. Can the person explain what was saved?
- **Trust.** Change the source while an idea is open. The owner's edit must survive. Check the approved version independently and report any behavior the visual check missed.

Record the first request for help, time to first useful change and whether the designer came back voluntarily. Test with ten designers. The provisional signal is four completing a second distinct decision within 14 days. Track implementation reviews separately. Count embedded and full-screen use equally. Separate real host runs from simulations.

## Where to work

| Task | Start here | Preserve |
| --- | --- | --- |
| Open a project | [Import](components/new-project/useRepoSetup.ts), [live entry](app/canvas-v1/components/LiveScreens.tsx), [re-sync](lib/repo/resync-project.ts) | Wait for saved work before showing an empty state. Protect edited artboards on re-sync. A missing public screenshot does not rule out a cloud preview. Respect [personal repo access](lib/repo/installation-access.ts). |
| Play in the cloud | [Editor](app/cloud/LivePlay.tsx), [file suggestion](lib/cloud/adaptive/suggest.ts), [controls](lib/cloud/adaptive/bind.ts), [captures](lib/cloud/moments.ts) | Cloud is opt-in. Confirm execution and source scope. Keep navigation separate from edits. Run `npm run test:cloud` or the focused `npm run test:cloud:adaptive`. |
| Work with an agent | [Host contract](docs/cloud-hosts.md), [MCP tools](lib/agent/mcp-tool-registry.ts), [cloud sessions](lib/cloud/session.ts) | Reuse the authorized session. Respect dismissal, stale revisions and revoked access. An installed connector cannot wake an idle chat. |
| Edit inside a chat | [Contract and limits](docs/chat-editor.md), [design rules](lib/editor/session.ts), [where code is built](lib/editor/workshop.ts), [panel](packages/mcp-app-editor/src/main.tsx) | Opening a page reads the newest code. A design stays on the commit it was opened from. A hand edit the agent has not seen wins. The agent’s edit updates the open view and never opens another. Nothing is sent during a drag. Only the person keeps, approves and writes. Run `npm run proof:editor-session`, `npm run proof:editor-code`, `npm run proof:editor-places` and `npm run test:editor`. |
| Work locally | [Ideas](packages/connect/README.md#try-ideas-in-the-running-app), [Vite instrument](packages/instrument/README.md), [shared contract](packages/instrument/CONTRACT.md) | Keep both available with cloud off. Protect the person's files. Local Keep changes code. Cloud Keep saves a draft. |
| Compare and approve | [Canvas ideas](app/canvas-v1/components/IdeaActions.tsx), [approval](convex/approvals.ts), [choice](lib/verify/choice.ts), [review](lib/verify/impl-review.ts) | Selecting is reversible. Only the owner approves. Never infer a reason or promote a dry run to a verified implementation. |

## Working in this repo

- [README](README.md) covers setup. [GitHub deployment](docs/deploy/github.md) covers operator configuration. The files under `extensions/` ship to agents using the product.
- The [landing page](components/marketing-cursor/cursor-site.tsx) says only what the [README](README.md) says works today, limits included. Its [demo](components/marketing-cursor/idea-demo.tsx) is a working copy of the helper’s panel, so change both together. The sample app in it is Varna Weather Galaxy from the maker’s Data Art repo, on its real record. Run `npm run proof:landing` for changes here, and `npm run landing:pictures` when the sample app’s look changes.
- When Studio starts to collect, send, keep or delete something differently, update [/privacy](app/privacy/page.tsx), [/terms](app/terms/page.tsx) and [/project-data](app/project-data/page.tsx) in the same change. Facts only the owner knows live in [lib/legal.ts](lib/legal.ts). Run `npm run proof:legal`.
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
