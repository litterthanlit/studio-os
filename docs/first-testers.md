# First testers

## Done
- Read live GitHub heads and guides. Started release/first-testers at #277 79fd0850. Verified #274 a312868f → #276 5dd3a5ab → #277 with git merge-base --is-ancestor.
- Merged main 06b0459c, #275 3d4b50ef and #273 f135462c in order. All five PRs open. No separate local safety work or attached patch found.

## Next
1. Safety and five-project proof, including recovery and race tests.
2. In-canvas Edit and exact return. Then failure copy, known leftovers, timing, tester basics, accessibility and independent review.
3. Full CI on the final SHA. Keep this PR a draft.

## Decisions
- Preserve the selective installer and its npm fallback. Workspace Play and Edit install from the project root.
- Local tests use fixture services. No execution of imported user projects or live sandbox calls. Saved installs stay off.

## Evidence
- Integration at eca6b6b3. Checks pending.

## Needs Nick
- After final review, decide on merge and deployment. No settings, keys or deployments changed here.
