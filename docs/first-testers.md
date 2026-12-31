# First testers

## Done
- Read live GitHub heads and guides. Started release/first-testers at #277 79fd0850. Verified #274 a312868f → #276 5dd3a5ab → #277 with git merge-base --is-ancestor.
- Merged main 06b0459c, #275 3d4b50ef and #273 f135462c in order. All five PRs open. No attached patch found.

- Found the earlier safety work in #278 (247bacf0) and merged it at aa6ff921. Rebuilt the generated editor from both branches. [Draft PR #279](https://github.com/litterthanlit/studio-os/pull/279) targets main.
- Late poll race fixed in 2adffe86 and 0d252b15. Preserve conflict history beyond 800 edited fields in 915d6fbe.

## Next
1. Safety and five-project proof, including recovery and race tests.
2. In-canvas Edit and exact return. Then failure copy, known leftovers, timing, tester basics, accessibility and independent review.
3. Full CI on the final SHA. Keep this PR a draft.

## Decisions
- Preserve the selective installer and its npm fallback. Workspace Play and Edit install from the project root.
- Local tests use fixture services. No execution of imported user projects or live sandbox calls. Saved installs stay off.

## Evidence
- Node 22 and system Chromium, disposable files. Short journey passed local Write, failed rebuild, reload, exact Undo and two-tab handoff. Hosted and public cases in progress. See [journey scope](../scripts/editor/journey.md).
- New late-poll and long-history cases failed before fixes and passed in session and cloud-store proofs. No hosted deployment used.
- Local backend version lookup blocked here. Pinned the official GitHub Convex local binary precompiled-2026-12-21-26984c6 after verifying its published checksum. Browser CDNs also blocked. Using Debian packages locally.

## Needs Nick
- After final review, decide on merge and deployment. No settings, keys or deployments changed here.
