# First testers

## Done
- Read live GitHub heads and guides. Started release/first-testers at #277 79fd0850. Verified #274 a312868f → #276 5dd3a5ab → #277 with git merge-base --is-ancestor.
- Merged main 06b0459c, #275 3d4b50ef and #273 f135462c in order. All five PRs open. No attached patch found.
- Found the earlier safety work in #278 (247bacf0) and merged it at aa6ff921. Rebuilt the generated editor from both branches. [Draft PR #279](https://github.com/litterthanlit/studio-os/pull/279) targets main.
- Late poll race fixed in 2adffe86 and 0d252b15. Preserve conflict history beyond 800 edited fields in 915d6fbe.
- Added input recovery before blur, multiple abandoned tab backups, quota warnings and atomic hosted Keep. Astra found two further Undo races. Fixed local lost Write reply in 39f2bdf8 and delayed cloud save in 12698a77.
- Edit opens in a same-origin dialog above the mounted canvas. Reload and history carry the editor address. The iframe keeps its own sealed frame policy. Unavailable imports and signed-out pages have setup guidance. Owner errors use safe messages.
- Stage 1 rerun completed on six public projects, five through a mapped screen. The short case also recovered the receipt after a lost Write reply and restored identical bytes on Undo. Astra found stale session copies after Back, missing versions during an in-flight save and an inherited permission. Fixed in 60ef242e, be48aea1, bc91561f and 8024af5a.
- Stage 2 now checks both project and canvas on reload. Back respects the clicked view and focuses a newly chosen page. The old inspector covered the next page, fixed in 0b48e048. Static screens win over less specific saved pages (9f980fd3).
- Stage 3 recovery includes failed, stale and empty app lookups, signed-out pages, a way to review conflicting values, private error messages and a retry or way back from the embedded error page.
- Stage 4 now separates an active visual edit from a saved group or capture. A kept edit is recognized per element even when other code in the same file changes.
- Stage 4 added bounded picture retries, shared size guidance and sibling-Keep tests. After Astra’s second review, a lost response and later Undo respect equal-value edits by another tab and merge each field independently (bec257ba and 87ce887b).
- Stage 5 now has an optional signed-in timing run via STUDIO_EDITOR_TIMINGS=1 and a single-read path for large saved pages.
- Stage 2 now returns keyboard focus to a screen reference on Back. The canvas reserves its active item for frames and text. Stage 5 now skips recompiling untouched edits and looks up a large group of watched children in one pass. Stalled account checks give a retry after 15 seconds. The owner is verified before retrying a save under a refreshed login.
- Fixed a second failure after an access error with no local backup (755554e1). A conflicting edit now stays open for review. Corrected static versus dynamic page selection, the reference chosen in Live and slow-build directions.
- Edit stays reachable on a partially visible screen, including with a panel open. A keyboard user can focus a hidden picture without selecting it or changing zoom. With more than one selected picture there is no ambiguous Edit button.
- Sign-in now reports recoverable errors in plain language, times out after 20 seconds, ignores a late failed attempt and follows the selected sign-in method on Enter. Project deletion now removes browser copies for the matching owner and project, including open editor tabs, and rolls back an initial file removal failure.

## Next
1. Rerun the full signed-in smoke, including the 403 → 409 protection. Confirm recovery after a later file deletion batch fails.
2. Finish the sample path, private feedback, data explanation, limits checks and accessibility. Run independent desktop and phone trials and repeat the six real projects. Astra reviews continue.
3. Full CI on the final SHA. Keep this PR a draft.

## Decisions
- Preserve the selective installer and its npm fallback. Workspace Play and Edit install from the project root.
- Local tests use fixture services. No execution of imported user projects or live sandbox calls. Saved installs stay off.

## Evidence
- Node 22 and system Chromium, disposable files. Short journey passed local Write, failed rebuild, reload, exact Undo and two-tab handoff. Hosted fixture passed disconnected tab close, reload, double Keep, changed source, reopen and Undo. Real app sources inside Linux isolation passed the initial journey for simple-portfolio, demo-spa-react-vite, turborepo and React-Weather-App. The stronger run below supersedes this first pass. See [journey scope](../scripts/editor/journey.md).
- New late-poll and long-history cases failed before fixes and passed in session and cloud-store proofs. No hosted deployment used.
- Local backend version lookup blocked here. Pinned the official GitHub Convex local binary precompiled-2026-12-21-26984c6 after verifying its published checksum. Browser CDNs also blocked. Using Debian packages locally.
- Chromium recovery passed three abandoned journals, failed storage, dropped responses, a stalled build and concurrent review. Reopen tests passed 22 cases, then the added lost-response regression passed. The new delayed-save tests pass with a Convex mutation paused until after Undo.
- Browser Back and focus passed in an isolated canvas harness. Embed headers passed 8/8. GitHub verify passed at ad4c518c. Local baseline built but sign-up timed out in the local backend under heavy concurrent test load. No sign-up pass claimed for that run.
- Public rerun at 18:58 UTC with e5ba1ac0 and 1cbb45e5 passed 6/6 in one isolated Chromium job. Weather forecast (30→43 px), nkitch (16→43), simple-portfolio (60→43), demo-spa (32→43), turborepo (13.6→43) and React-Weather-App (30→43). All ran pinned real source through project creation, edit, offline recovery, reload, Keep, git apply/reverse, changed source, reopen and Undo. Demo SPA used its view component because hash routes are outside the map. Local Convex handlers, synthetic personal installation, sandbox adapter and injected failures. No live GitHub write.
- Cloud-store proof passed all 11 groups. Hosted Chromium workshop and recovery passed with simulated services. Browser Back, Forward and stale project checks passed in an isolated harness. CI at ad4c518c passed verify, cloud, Chromium, Firefox and WebKit. Its app job caught the inspector overlap. Local sign-up succeeded with reduced concurrent load.
- Baseline aa6ff921 passed local sign-up and the full signed-in smoke test with 21 pictures after reducing load. At 996bc455 GitHub verify passed. The app job and local Chromium found that Back leaves focus on the document. Firefox and WebKit caught a component search retry opening the wrong list. Fixed the latter in 57ef9585, then the unchanged nine Chromium recovery checks passed. Explicit page retry, early picture and new search passed separately.
- All 33 saved-source reopening tests passed. Simulated picture read failures now offer a retry. The owner read test went from four sequential reads of a chunked saved page to one, still rejecting a different owner. Production timing comparisons pending.
- Signed-in Back passed in the rebuilt local app at 950cbb26. The selected screen, focus and exact canvas position survived. Reopened the edited page with the 80 px heading and no new build.
- In the red test, dragging one value across 20 steps with 60 earlier styles read those styles 2,400 times. The same test now reads them 60 times. A 200-row sealed flex preview went from 201 document queries per animation frame to about 2 (two runs). These counts measure work, not frame rate. A delayed preview test checks one build, useful progress after 15 seconds, a way back and retry on timeout. All eight account checks passed in 390 px Chromium using a stubbed identity provider and clock.

- At 950cbb26 GitHub verify, Chromium, Firefox and WebKit passed. The app job found Edit offscreen and the cloud job caught a broken Live link. Both failures reproduced locally. Live passed after bf849b29. At 1,000 and 390 px, the card proof passed through 0.25×–2×, with just five pixels visible, keyboard activation, moving panels and 0.1× multiple selection.
- Three local signed-in Chromium runs per version, production Next build and stubbed GitHub and sandbox. Medians in milliseconds at aa6ff921 → 950cbb26. Edit to consent 1,645 → 1,830, Run to page 1,526 → 1,056, Edit to first visible change including automated consent 4,270 → 3,713, reopen 1,800 → 1,550. Drag 28 → 31 fps and 95th percentile frame interval 76 → 61 ms. The consent wait got longer in this small sample. Host load varied, so these are observations only.
- Phone trace reproduced a scaled frame reporting the last coordinate only on lift. A 120 px swipe now moves 120 px and taps, cancels, app scrolling and slider gestures have separate assertions. Astra found one final unwanted pan of 27 × 23 px and overlapping Edit bars in multi-selection, fixed by 482c7538 and b2625117. Latest stage 1–5 review at fb5eff16 reported no P1.
- Ten 390 px sign-in cases passed in Chromium with a simulated provider, including a late rejected email request during password entry. The deletion tests cover owner scope, a failed initial asset removal and active tabs.

## Needs Nick
- After final review, decide on merge and deployment. No settings, keys or deployments changed here.
