# Editor look for UI work

The look for editing a real component, approved by the owner on 29 December 2026 and built since. It covers the chat panel, the local server and the hosted page. Studio's canvas keeps the look in [DESIGN.md](../DESIGN.md#editor-split).

Two further sketches, Every state and Ideas, are waiting for the owner's review. They are not built.

## In place

Edit the component inside its own screen. Layers sit on the left and properties on the right. Either panel can be hidden.

![The running app in the middle, layers on the left, and the Layout block with thin sliders on the right](editor-look/in-place.png)

As built, light and dark, with sample content:

![The built editor in light, with a row of buttons selected and its gap handle showing](editor-look/light.png)

![The built editor in dark, with a paragraph selected and a note that it is hard to read](editor-look/dark.png)

The first picture is the sketch. The built editor differs in a few places:

- The gap between parts can be pulled on the component itself. The Layout block shows the same number. Only the gap in the direction of the pull changes, and the edge of the space stays under the pointer.
- The name at the top left opens a menu with captures, versions and help. The hover, pressed and focus looks are in a menu beside the part's name.
- On the hosted page, **Back to project** (or **Back to canvas**) and **Components** are two icons before that name.
- [What else changes?](chat-editor.md#what-else-changes) stands beside the panel from 1280px, or 1520px with the layers open. A whole page needs 1700px. Below that it follows the controls.
- **All properties** still opens Studio's own inspector, with its own fields.

## Rules

1. **Keep the Layout block as it is.** Direction, the 3 by 3 alignment bars, the gap field and the spread and stretch buttons stay as they are in [LayoutSection](../app/canvas-v1/components/inspector/LayoutSection.tsx). The owner asked for this directly.
2. **Use thin sliders for the other numbers.** The track is 24px tall with a 32px grab area. The white slab is both the handle and the reading.
3. **Let people type every number.** A typed value stays after Tab. Arrow keys move the slider.
4. **Use one accent for selection.** Studio's accent marks the selected part, the chosen idea and the Layout block. The main button is black, or white on dark panels.
5. **Show the change before keeping it.** Keep lists each old and new value. Original compares without losing edits. Undo all returns to the starting values.
6. **Say when text is hard to read.** Show the contrast ratio with words, never color alone. Small text needs 4.5:1. Offer a fix and leave the choice to the person. Say nothing when a picture or another painted layer sits behind the words.

## Sizes

| Part | Value |
| --- | --- |
| Panels | 232px left, 296px right, 22px corners, 80px from the top |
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
| Colors | [matter.css](../components/matter/matter.css), from Matter UI's Matte world |
| Slider | [slider.tsx](../components/matter/slider.tsx), from Matter UI, wrapped with a typed number in [Tune](../prototypes/matter-editor/Tune.jsx) |
| Layout block | [LayoutSection](../app/canvas-v1/components/inspector/LayoutSection.tsx), the same component the canvas uses |
| Contrast note | [contrast.ts](../lib/editor/contrast.ts) |

The files in `components/matter` and `lib/matter` are installed from the [Matter UI](https://matterui.dev/) registry and are never edited here. Change them in Matter UI, then run `npm run matter:update`. It installs the current slider and drops the styles this editor does not use. After a new `--matter-*` color is used in look.css, run it again.

Only the slider is installed. Buttons and the Edit switch use Matte's colors on the existing controls, because their Matter versions would add about 40 KB of compressed code.

`npm run proof:editor-code` checks typed values, arrow keys, the contrast note, a pulled gap, old and new values, **Undo all**, and phones of 390 and 320px. `npm run benchmark:editor` measures the drag.
