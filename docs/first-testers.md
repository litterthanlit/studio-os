# First testers

## Done
- Read live GitHub heads and guides. Started release/first-testers at #277 79fd0850. Verified #274 a312868f → #276 5dd3a5ab → #277 with git merge-base --is-ancestor.
- Merged main 06b0459c, #275 3d4b50ef and #273 f135462c in order. All five PRs open. No attached patch found.

- Found the earlier safety work in #278 (247bacf0) and merged it at aa6ff921. Rebuilt the generated editor from both branches. [Draft PR #279](https://github.com/litterthanlit/studio-os/pull/279) targets main.
- Late poll race fixed in 2adffe86 and 0d252b15. Preserve conflict history beyond 800 edited fields in 915d6fbe.

- Added input recovery before blur, multiple abandoned tab backups, quota warnings and atomic hosted Keep. Astra found two further Undo races. Fixed local lost Write reply in 39f2bdf8 and delayed cloud save in 12698a77.
- Edit opens in a same-origin dialog above the mounted canvas. Reload and history carry the editor address. The iframe keeps its own sealed frame policy. Unavailable imports and signed-out pages have setup guidance. Owner errors use safe messages.

## Next
1. Complete six-app rerun with the stronger import and Git evidence. Resume the local baseline from /tmp/studio-before. Check signed-in overlay in CI and locally.
2. Finish page selection, Edited and preview accuracy, size scope and landed patch matching. Measure, then address tester basics and accessibility. Independent Astra reviews continue.
3. Full CI on the final SHA. Keep this PR a draft.

## Decisions
- Preserve the selective installer and its npm fallback. Workspace Play and Edit install from the project root.
- Local tests use fixture services. No execution of imported user projects or live sandbox calls. Saved installs stay off.

## Evidence
- Node 22 and system Chromium, disposable files. Short journey passed local Write, failed rebuild, reload, exact Undo and two-tab handoff. Hosted fixture passed disconnected tab close, reload, double Keep, changed source, reopen and Undo. Real app sources inside Linux isolation passed the initial journey for simple-portfolio, demo-spa-react-vite, turborepo and React-Weather-App. The weather-forecast and nkitch checks need a rerun. e5ba1ac0 now exercises project creation and verifies Git apply/reverse. See [journey scope](../scripts/editor/journey.md).
- New late-poll and long-history cases failed before fixes and passed in session and cloud-store proofs. No hosted deployment used.
- Local backend version lookup blocked here. Pinned the official GitHub Convex local binary precompiled-2026-12-21-26984c6 after verifying its published checksum. Browser CDNs also blocked. Using Debian packages locally.

- Chromium recovery passed three abandoned journals, failed storage, dropped responses, a stalled build and concurrent review. Reopen tests passed 22 cases, then the added lost-response regression passed. The new delayed-save tests pass with a Convex mutation paused until after Undo.
- Browser Back and focus passed in an isolated canvas harness. Embed headers passed 8/8. GitHub verify passed at ad4c518c. Local baseline built but sign-up timed out in the local backend under heavy concurrent test load. No sign-up pass claimed for that run.

## Needs Nick
- After final review, decide on merge and deployment. No settings, keys or deployments changed here.
