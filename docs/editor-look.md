# Editor look for UI work

The target look for editing a real component. **Nothing here is built yet.** [DESIGN.md](../DESIGN.md#editor-split) still describes the editor that ships today. Change its tokens in the same pull request as the code.

The owner approved **In place** on 29 December 2026. **Every state** and **Ideas** follow its look and are waiting for the owner's review. The pictures use sample content.

## Three views

The recommendation is one editor that opens on In place. The other two are views you step into for the same component, with the same selection and unsaved changes. The owner has not confirmed this yet.

### In place

Edit the component inside its own screen. Layers sit on the left and properties on the right. Either panel can be hidden.

![The running app in the middle, layers on the left, and the Layout block with thin sliders on the right](editor-look/in-place.png)

### Every state

See each state in each theme together. Shape and type controls change every look at once. While one of those sliders is held, all the looks it changes are outlined. Color controls change only the selected look, and the panel names it.

![Six looks of one badge in a grid, with its real-size uses below and properties on the right](editor-look/every-state.png)

### Ideas

Try the agent's ideas inside the app. Each idea keeps its own tuning when you switch. Each slider says which values it moves.

![Four ideas on the left, the chosen one in the running app, and three named sliders on the right](editor-look/ideas.png)

## Rules

1. **Keep the Layout block as it is.** Direction, the 3 by 3 alignment bars, the gap field and the spread and stretch buttons stay as they are in [LayoutSection](../app/canvas-v1/components/inspector/LayoutSection.tsx). The owner asked for this directly.
2. **Use thin sliders for the other numbers.** The track is 24px tall with a 32px grab area. The white slab is both the handle and the reading.
3. **Let people type every number.** A typed value stays after Tab. Arrow keys move the slider.
4. **Use one accent for selection.** Studio's accent marks the selected part, the chosen idea and the Layout block. The main button is black, or white on dark panels.
5. **Show the change before keeping it.** Keep lists each old and new value. Original compares without losing edits. Undo all returns to the starting values.
6. **Say when text is hard to read.** Show the contrast ratio with words, never color alone. Small text needs 4.5:1. Offer a fix and leave the choice to the person.

## Sizes

| Part | Value |
| --- | --- |
| Panels | 232px left, 296px right, 22px corners, 80px from the top |
| Slider | 24px track with 8px corners, slab inset by 2px with 6px corners |
| Main buttons | 44px tall |
| Type | Geist. 18px panel title, 14px body, 13px labels |
| Page and panel, light | `#F2F2F2` and `#FFFFFF`, muted text `#656565` |
| Page and panel, dark | `#0B0B0B` and `#1A1A1A`, muted text `#B8B8B8` |

The panel, slider and segmented control values come from the Matte style in [Matter UI](https://matterui.dev/). Install its parts when building and set the track to 24px. Its default is 44px. Do not copy the sketch's markup.

## Building it

Keep the existing [inspector](../app/canvas-v1/components/inspector/DesignNodeInspector.tsx) and restyle it. The slider change belongs in [InspectorField](../app/canvas-v1/components/inspector/InspectorField.tsx), so every section that uses it follows. The shader editor and color picker have their own sliders and need the same change.

Start after the open cloud editor pull requests settle, because they change the same screens. Before calling it done, check a drag, a typed value, the keyboard, reduced motion, a narrow phone and both themes on a real component. The sketch covers desktop only.
