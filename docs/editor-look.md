# Editor look for UI work

The look for editing a real component, approved by the owner on 29 December 2026 and built since. It covers the chat panel, the local server and the hosted page. Studio's canvas keeps the look in [DESIGN.md](../DESIGN.md#editor-split).

Two further sketches, Every state and Ideas, are waiting for the owner's review. They are not built.

## A whole page

A page of the app fills the window, as it does in a browser. The owner chose this look on 1 January 2027. It starts at 820px wide. A single part of a page, a phone and a narrower panel beside a chat keep the look [in place](#in-place).

- **The page opens where its picture was.** The picture on the cover and the running page have the same left edge, top and size. A page is laid out 1440px wide and drawn up to a third larger than that. In a still wider window it gets more room instead.
- **The first time, the question stands over the picture.** The page waits behind it, in the place where it will run. A part on its own, or a page that needs values, has a card in the middle instead.
- **A page that fits in one screen fills this window too.** Heights in `vh` then count from the real window instead of the usual 900px. A longer page keeps the 900px its picture was taken with.
- **The app’s other pages stand beside it from 1180px.** They use the pictures on the canvas, and a page that can’t open says so. A page that Studio is taking a picture of keeps an empty card for it. One without a picture is a line of text. Pressing any of them puts it in the window. An app that draws all its addresses itself is one design, so edits go with you from page to page. A page that shows one of them says “Edited”. Otherwise each page is a design of its own, and Studio saves the open one first.
- **The controls take the place of the other pages.** Choosing something doesn’t move the page. Below 1180px the controls lie over its right side, and a part under them comes out.
- **Layers start closed.** They open on the left, and the page gets smaller to make room.
- **Before shows the original.** One press keeps it on screen. Held down, it shows for only as long as that.
- The first row has the way back, the app’s name and the open page. That name opens the menu, with **All pages and parts** in it. Zoom shows once it isn’t 100%.

## The canvas behind it

The canvas is the same app from further away.

- **An empty canvas has one button, Open my app.** Choosing another page and resuming a Play preview are text links under it.
- **Resting pages are real pictures, never sketches of a page.** Studio takes the missing ones of the app it built. They come in threes, a few seconds apart.
- **Every page has its place before its picture.** A plain card and its name stand there from the start, so nothing moves when the picture comes. Up to nine pages stand three to a row.
- Waiting cards pulse slowly. With reduced motion they stay still, and a picture appears without fading in.

## In place

Edit the component inside its own screen. Layers sit on the left and properties on the right. Either panel can be hidden.

![The running app in the middle, layers on the left, and the Layout block with thin sliders on the right](editor-look/in-place.png)

As built, light and dark, with sample content:

![The built editor in light, with a row of buttons selected and its gap handle showing](editor-look/light.png)

![The built editor in dark, with a paragraph selected and a note that it is hard to read](editor-look/dark.png)

The first picture is the sketch. The built editor differs in a few places:

- The gap between parts can be pulled on the component itself. The Layout block shows the same number. Only the gap in the direction of the pull changes, and the edge of the space stays under the pointer.
- The name at the top left opens a menu with captures, versions and help. The hover, pressed and focus looks are in a menu beside the part's name.
- On the hosted page, **Back to project** (or **Back to canvas**) and **Components** are two icons before that name. A whole page has only the first.
- [What else changes?](chat-editor.md#what-else-changes) stands beside the panel from 1280px, or 1520px with the layers open. Below that, and for a whole page, it follows the controls.
- **All properties** still opens Studio's own inspector, with its own fields.

## Rules

1. **Keep the Layout block as it is.** Direction, the 3 by 3 alignment bars, the gap field and the spread and stretch buttons stay as they are in [LayoutSection](../app/canvas-v1/components/inspector/LayoutSection.tsx). The owner asked for this directly.
2. **Use thin sliders for the other numbers.** The track is 24px tall with a 32px grab area. The white slab is both the handle and the reading.
3. **Let people type every number.** A typed value stays after Tab. Arrow keys move the slider.
4. **Use one accent for selection.** Studio's accent marks the selected part, the chosen idea and the Layout block. The main button is black, or white on dark panels.
5. **Show the change before keeping it.** Keep lists each old and new value. Original, or Before on a whole page, compares without losing edits. Undo all returns to the starting values.
6. **Say when text is hard to read.** Show the contrast ratio with words, never color alone. Small text needs 4.5:1. Offer a fix and leave the choice to the person. Say nothing when a picture or another painted layer sits behind the words.

## Sizes

| Part | Value |
| --- | --- |
| Window of a whole page | 20px from the sides and the bottom, 64px from the top, 18px corners. In a window 750px high or less, 56px from the top |
| Other pages | A column as wide as the controls. Pictures of 16 by 10 with 12px corners, 16px between pages |
| Panels | 232px left, 296px right, 22px corners, 80px from the top. Beside a whole page they start with its window and never go past the end of it |
| Slider | 24px track with 8px corners, slab inset by 2px with 6px corners |
| Main buttons | 44px tall |
| Type | Geist. 18px panel title, 14px body, 13px labels |
| Page and panel, light | `#F2F2F2` and `#FFFFFF`, muted text `#656565` |
| Page and panel, dark | `#0B0B0B` and `#1A1A1A`, muted text `#B8B8B8` |

Below 560px wide the panels come up from the bottom, one at a time. A long component name gives way so that **Keep** stays on screen.

## Where it lives

| Part | File |
| --- | --- |
| Sizes and layout | [look.css](../prototypes/matter-editor/look.css) |
| Where a page or a part stands | [room.mjs](../prototypes/matter-editor/room.mjs) |
| The cover before a page is there | [Opening](../app/cloud/editor/Opening.tsx) |
| The other pages | [Pages](../app/cloud/editor/Pages.tsx) |
| Colors | [matter.css](../components/matter/matter.css), from Matter UI's Matte world |
| Slider | [slider.tsx](../components/matter/slider.tsx), from Matter UI, wrapped with a typed number in [Tune](../prototypes/matter-editor/Tune.jsx) |
| Layout block | [LayoutSection](../app/canvas-v1/components/inspector/LayoutSection.tsx), the same component the canvas uses |
| Contrast note | [contrast.ts](../lib/editor/contrast.ts) |

The files in `components/matter` and `lib/matter` are installed from the [Matter UI](https://matterui.dev/) registry and are never edited here. Change them in Matter UI, then run `npm run matter:update`. It installs the current slider and drops the styles this editor does not use. After a new `--matter-*` color is used in look.css, run it again.

Only the slider is installed. Buttons and the Edit switch use Matte's colors on the existing controls, because their Matter versions would add about 40 KB of compressed code.

`scripts/editor/stage.test.ts` checks the window, the other pages and the turn between them. `npm run proof:editor-code` checks typed values, arrow keys, the contrast note, a pulled gap, old and new values, **Undo all**, and phones of 390 and 320px. `npm run benchmark:editor` measures the drag.
