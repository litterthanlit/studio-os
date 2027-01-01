# The first two changes

[Open the full comparison guide](studio-first-testers.pdf) for 28 unretouched screenshots. Pages 1–3 cover sign-in and import, 4–7 cover Edit and Back, 8–10 cover review and recovery, and 11–14 show what fresh reviewers did without a walkthrough. Zoom in to inspect the code.

All captures used Chromium locally with disposable accounts, simulated GitHub installations and a local preview runner. The first three pairs here compare the [combined branches](https://github.com/litterthanlit/studio-os/commit/aa6ff921) with the [production build used in the fourth trial](https://github.com/litterthanlit/studio-os/commit/2046d15f). Select a picture to see it full size.

## Import at 390 px

The repository name fits, a checkmark identifies the selected project and Studio explains that pages open signed out.

| Before | After |
| --- | --- |
| ![Clipped repository name and search hint](before/import-phone.png) | ![Checked repository and signed-out page notice](after/import-phone.png) |

## Edit and Back at 1,440 px

The designer sets the heading to 80 px. The controls explain that phones inherit the change. Back keeps all three screens at 29% zoom and returns focus to Continue editing. The middle picture shows the larger heading and an Edited label.

| Before | After |
| --- | --- |
| ![Pricing editor before](before/page-editor.png) | ![Pricing editor with the size dial and scope note](after/page-editor.png) |
| ![Canvas zoomed in after leaving the editor](before/canvas-edited.png) | ![Same canvas with the changed heading and focus on Continue editing](after/canvas-edited.png) |

## Check the code at 390 px

The [third trial](../first-testers.md#third-trial) exposed uncertainty about saving and long code lines. These pictures use a separate [hosted review test](../../scripts/editor/reach-hosts-proof.ts) before the fix and after [2b17082a](https://github.com/litterthanlit/studio-os/commit/2b17082a). The person chose Keep at 816 px and returned to the comparison at 390 px. Both sides preserve the width they checked. The corner values now wrap on screen and copy unchanged.

| Before | After |
| --- | --- |
| ![Both values offscreen](before/diff-phone.png) | ![Saved draft with both corner values, 8 and 16, visible](after/diff-phone.png) |

## Return for a second change

Two fresh agents in the [fourth trial](../first-testers.md#fourth-trial) used the browser with no walkthrough. Both came back through Projects, reviewed the changed file and confirmed both changes after another reload. Hosted Keep saves a draft in Studio. The repository stays unchanged.

| Pricing at 1,366 px | Home at 390 px |
| --- | --- |
| ![The three plans have larger descriptions and full-width buttons](trial/review-desktop.png) | ![Home has a smaller heading and rounder corners](trial/review-phone.png) |

[Run log and limits](../first-testers.md) · [How to reproduce the project tests](../../scripts/editor/journey.md)
