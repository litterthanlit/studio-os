# The first two changes

These are unretouched Chromium screenshots. The first three comparisons show the combined branches at [aa6ff921](https://github.com/litterthanlit/studio-os/commit/aa6ff921) and [the release build](https://github.com/litterthanlit/studio-os/commit/2046d15f). Both versions ran locally. Studio built the screens using disposable accounts, a simulated GitHub installation and a local preview runner. Open any picture to inspect it at full size.

## Getting in at 390 px

| Step | Before | After |
| --- | --- | --- |
| Move to the password field with Tab | ![Before, password field](before/login-phone.png) | ![After, visible keyboard focus on Password](after/login-phone.png) |
| Choose a repository or try the sample | ![Before, first visit](before/first-phone.png) | ![After, first visit and choices](after/first-phone.png) |
| Identify a private repository | ![Before, clipped repository name and search hint](before/import-phone.png) | ![After, checked repository and signed-out page notice](after/import-phone.png) |

## Editing the Pricing page at 1,440 px

In the release build, Back keeps the three screens at 29% zoom and returns focus to Continue editing. The middle picture shows the larger heading. Its Edited label tells the designer the change is still in Studio.

| Step | Before | After |
| --- | --- | --- |
| Select the picture on the canvas | ![Selected screen before](before/canvas-screen.png) | ![Selected screen with the Edit action visible](after/canvas-screen.png) |
| Check what Studio will run | ![Permission before](before/confirm-page.png) | ![Permission in the editor over the canvas](after/confirm-page.png) |
| Set the heading to 80 px | ![Pricing editor before](before/page-editor.png) | ![Pricing editor after with the size dial](after/page-editor.png) |
| Go Back | ![Canvas after an edit on the original build](before/canvas-edited.png) | ![Canvas showing the selected screen with the changed heading](after/canvas-edited.png) |

## Returning at 390 px

The saved checkout came from the same signed-in smoke test. The browser went offline during the change. Studio kept a recovery copy and saved the 30 px heading after reconnection. Reopening required no new build. The tea tin overlaps the total in the example app at this width. Studio preserves that layout in both captures.

| Before | After |
| --- | --- |
| ![Checkout reopened before](before/reopened-phone.png) | ![Checkout reopened after](after/reopened-phone.png) |

## Checking a shared button on a 390 px phone

The [third trial](../first-testers.md#third-trial) exposed uncertainty about saving and long code lines. These pictures use a separate [hosted review test](../../scripts/editor/reach-hosts-proof.ts) before the fix and after [2b17082a](https://github.com/litterthanlit/studio-os/commit/2b17082a). The person chose Keep at 816 px and returned to the comparison at 390 px. The draft stays at the width they checked. “Gifts” uses the same button. The new view shows both corner shapes and the exact code change from 8 to 16. The text wraps on screen and copies unchanged.

| Step | Before | After |
| --- | --- | --- |
| Check that the draft saved and see the shared button | ![Before, clipped shared comparison and no visible status](before/keep-phone.png) | ![After, draft saved in Studio and both Gifts buttons visible](after/keep-phone.png) |
| Check the changed values | ![Before, both values offscreen](before/diff-phone.png) | ![After, both values on screen](after/diff-phone.png) |

## Reviewing the generated change

The [second trial](../first-testers.md#second-trial) ran at [b53cb593](https://github.com/litterthanlit/studio-os/commit/b53cb593). Fresh agents could only see browser pictures and interact with Studio. The desktop reviewer changed the Wholesale heading. The phone reviewer halved the type size on Home. Each compared the original with a version built from the changed code. Hosted Keep saves a draft. Copying it leaves GitHub unchanged. After these trials we added a checkmark to the selected repository, clarified how to hold Original and showed repeated changes in Keep.

| Desktop | Phone |
| --- | --- |
| ![Desktop selection](trial/selected-desktop.png) | ![Phone selection](trial/selected-phone.png) |
| ![Desktop comparison](trial/review-desktop.png) | ![Phone comparison](trial/review-phone.png) |

[Run log and limits](../first-testers.md) · [How to reproduce the project tests](../../scripts/editor/journey.md)
