# VERIFY

Manual and proof-script checks that are easy to miss in a coding session.

## Canvas source of truth (debut track 1)

Signed-in editor and agents share **one** Convex `canvasDocuments` row per project and **one** revision counter.

Conflict rule (signed in, project has a Convex id):

1. No remote document → seed Convex from the local cache.
2. Remote revision differs from local sync meta → **remote wins**. localStorage never replaces a newer remote revision (a higher local revision is stale cache, not authority).
3. Same revision and local `savedAt` is newer → unsynced draft of that revision; push with `expectedRevision` set to it.
4. UI `CANVAS_REVISION_CONFLICT` must **not** last-write-wins over an agent write. The editor merges per canvas item (`mergeCanvasStates`): items only the designer changed are kept and re-saved, items only the agent changed are taken, and when both changed the same item the agent's version stays and the designer's version is backed up to `studio-os:canvas-conflict-backup:<projectId>` in localStorage.

Shared write path:

- Apply ops: `applyCanvasDocumentWrite` (`lib/canvas/canvas-document.ts`)
- Serialize: `prepareCanvasDocumentSave` (UI full-state save uses this too)
- Persist: `persistCanvasState` in `convex/projects.ts` (`saveCanvas`, `saveCanvasForAgent`, `saveCanvasForUserAgent`)

```bash
npm run proof:convex-canvas-sync
```

Live check (signed-in project with `convexProjectId`):

1. Edit an artboard in the editor; wait ~8s for the throttled Convex save.
2. In the Convex dashboard, open `canvasDocuments` for that project and note `revision` N.
3. Agent `POST /api/agent/canvas` `{ action: "write", ... }` with `expectedRevision: N`.
4. Same row: `revision` is N+1. Editor toast or auto-apply shows the agent change. Local cache must not overwrite N+1 on reload.

```bash
npm run proof:canvas-merge
```

Live check for unsaved edits:

1. Open a signed-in canvas with two artboards. Move artboard A. Within 8 seconds, send an agent write that adds an artboard (`POST /api/agent/canvas` with `add_artboard`).
2. Expected: the new artboard appears, artboard A stays where you moved it, no toast. After about 8 seconds the Convex `revision` increases by one more and holds both changes.
3. Repeat, but have the agent patch artboard A itself. Expected: the agent's version of A is shown, a toast says one item now shows the agent's version, and `studio-os:canvas-conflict-backup:<projectId>` exists in localStorage.
4. After each case, wait for the Convex `revision` to increase before you reload the page: in case 1 until the merged save has landed (the second increase); in case 3 the agent's write is the last one when A was your only change. Then reload. Expected: nothing changes.
5. Enter master edit on a component. Send an agent write. Expected: a toast says the agent updated the canvas, and nothing changes while you edit, also if you click Reload. Finish or cancel the master edit. Expected: the agent's change appears, and the Convex `revision` still holds it after your next save.

## Canvas save throttle (Convex usage)

Prod Sep 2026: almost all Convex calls were `projects.saveCanvas` + `projects.loadCanvas` (~1:1). The editor saved on every reducer change (~3.5s) and `persistCanvasState` inserted a `canvasSnapshots` row per revision.

After:

- **Dirty-only:** Convex save runs only when the persist fingerprint changes (items / components / export / authored prompt). Viewport, selection, `updatedAt`, and prompt chrome do not count.
- **Debounce:** 8s trailing after the last meaningful change. Drag/pan bursts collapse to one save. Idle editor with no edits → **zero** Convex writes.
- **No echo:** remote `APPLY_REMOTE_STATE` / load adopt the hash and must not schedule `saveCanvas`. Server no-ops when `contentHash` matches (no revision bump, so `loadCanvas` does not re-fire). The server hashes the decoded state with `hashStoredCanvasState`, so the stored JSON string and the browser's object produce the same hash (`npm run proof:canvas-hash-stored`).
- **Snapshots:** agent writes always; user writes every 20 revisions or 10 minutes, whichever first. Keep newest 20 per document; prune older rows in batches. First snapshot write on a bloated document continues pruning in the background.

```bash
npm run proof:canvas-save-throttle
```

Live check:

1. Open a signed-in canvas. Pan and click-select for 30s. Convex dashboard: **no** new `saveCanvas` / `loadCanvas` while idle after that.
2. Drag an artboard, stop. At most **one** `saveCanvas` in the next ~8s. Same content a second later: **no** additional save.
3. Agent write auto-applies in the open editor: `saveCanvas` must not fire as an echo of that apply.

Before/after call volume (signed-in editor left open):

| | Before | After |
|---|---|---|
| Idle pan/select | ~1 `saveCanvas` + `loadCanvas` every 3.5s | 0 |
| Continuous drag | 1 write per throttle window, snapshot every write | 1 write after pointer-up + 8s; snapshot at most every 20 user revisions or 10 min |
| Remote apply | could save again (revision bump → query → apply → save) | 0 echo writes |

## Code on canvas (debut track 2)

Code/spec items are a first-class `kind: "code"` in `UnifiedCanvasState.items`. They have **no DesignNode tree** (`getNodeTree` returns null). Human edits (reducer `ADD_CODE` / `UPDATE_ITEM`) and agent ops (`add_code_item` / `patch_code`) both persist through the Track 1 path (`prepareCanvasDocumentSave` → `persistCanvasState`). Saves stay dirty-only with the 8s trailing debounce.

```bash
npm run proof:code-on-canvas
npm run proof:convex-canvas-sync
```

Live check (signed-in project with `convexProjectId`):

1. In the editor, Layers → Code → **Add code** (or press `C`, or Inspector empty state **Add code**). A code item appears on the canvas.
2. Select it. Inspector shows label, language, and content. Edit the text; wait ~8s for the throttled Convex save.
3. Convex `canvasDocuments` for that project: `items` includes `{ kind: "code", ... }`. Note `revision` N.
4. Agent write: `POST /api/agent/canvas` `{ action: "write", operations: [{ type: "patch_code", itemId, content: "..." }], expectedRevision: N }`.
5. Same row: `revision` is N+1 and the code item content matches the patch. Reload the editor: the patched text is still there (remote SoT, not a local-only draft).

## Inspector padding edits

`UPDATE_NODE_STYLE` and `UPDATE_NODE_STYLE_BATCH` merge `padding` per side with each node's own padding (`applyNodeStylePatch` in `lib/canvas/canvas-reducer.ts`); every other style key replaces. The inspector sends only the sides that changed (`buildPaddingStylePatch`). On a mobile artboard the patch merges into `responsiveOverrides.mobile.padding`, and a node's first padding override starts from its base padding, because the renderer merges an override over style shallowly.

```bash
npm run proof:padding-merge
```

Live check:

1. Select two frames with different top and bottom padding. Change horizontal padding in the Layout section. Expected: both frames get the new left and right; each keeps its own top and bottom.
2. On a mobile artboard, change one padding side of a frame that already has mobile padding. Expected: only that side changes on mobile, and the desktop artboard is unchanged.

## Clearing a style on a breakpoint

On a mobile breakpoint, `UPDATE_NODE_STYLE` and `UPDATE_NODE_STYLE_BATCH` use `overridePatch` to normalize clears before saving, because JSON drops `undefined`. When desktop sets a value and the key has a neutral value such as `coverImage: ""`, `background: ""`, `opacity: 1`, or `borderRadius: 0`, the override stores that value. Other cleared keys inherit desktop. The reducer applies the same rule to existing clears on the edited node so an unrelated edit preserves supported clears. A cleared padding side is omitted, and an empty override is removed. The inspector uses the shared rule for instance children.

The canvas and both HTML and TSX exports honor a mobile `coverImage: ""`. See [Mobile cover export](#mobile-cover-export) for export verification.

```bash
npm run proof:mobile-cover-removal
```

The proof covers single and batch style writes, reset cleanup, and an existing clear created by `UPDATE_TEXT_STYLE_SITE` and normalized by a later style write.

Live check:

1. On a mobile artboard, select a frame whose desktop style has a cover image. In Fill, remove the image. Expected: the cover disappears on mobile and stays on the desktop artboard, and one Undo brings it back.
2. Reload the editor. Expected: still no cover on mobile, cover still on desktop.
3. On the mobile artboard, set the frame's opacity to 50%, then clear the field. Expected: 100% on mobile after a reload, whatever desktop has.

## Inspector rows

The Position, Size, Appearance and Typography rows use the glyph field (`app/canvas-v1/components/inspector/InspectorGlyphField.tsx`): a 26px box with a leading glyph or mono letter, the value, and an optional unit or unit menu. W and H carry Fixed/Hug/Fill in their unit menu and write `width`/`height` as a measured number, `"hug"` or `"fill"`. The proof mounts the real `DesignNodeInspector` on the real reducer and checks:

- every numeric field, select and text input in those sections has a glyph or letter;
- the W/H menus write the right values with history pushed before the change, show the measured size of the node in the inspected artboard (or "Mixed") in Hug/Fill, and write only the mobile override on a mobile artboard;
- each override reset clears exactly its own override (width, font size, font family, font weight, and rotate without the scale beside it; the resolved transform keeps the base or master rotation), and the weight "Inherit" option clears the weight on desktop and drops the override on mobile or an instance child;
- fields an instance may not override stay disabled, and an instance child's edits land in its override map;
- Typography offers no vertical-align control, and no control writes `display`, `flexDirection` or `justifyContent` on a text node.

```bash
npm run proof:inspector-rows
```

Live check: select a section, then a text node, in light and dark. Every field shows its glyph; switching W to Hug or Fill and back to Fixed keeps the measured size; on a mobile artboard the accent glyph on an overridden field resets it.

## Canvas keyboard scope

The canvas shortcut handler (`app/canvas-v1/hooks/useCanvasKeyboard.ts`) and both Space-to-pan listeners (`useCanvasGestures.ts`, `ComposeDocumentViewV6.tsx`) ask `shouldCanvasHandleKey` in `app/canvas-v1/hooks/canvas-keyboard-scope.ts` whether a key is theirs, based on the event target (or the focused element). Text fields, selects, contenteditable (`isContentEditable`, so `contenteditable="false"` islands are not text), dialogs, menus, listboxes and sliders keep every key. Inside the inspector root (`data-studio-inspector`, also put on the color picker when it opens from the inspector, since it portals outside the `<aside>`) only Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z reach the canvas. Other buttons, links, tabs, radios and tree rows keep Escape, Tab, Enter, Space, arrows, Home and End unless they were focused by a pointer; after a mouse click those keys go to the canvas. Focus modality is tracked by `installFocusModalityTracking` (installed by `useCanvasKeyboard`, reference-counted per document): a `focusin` right after a `pointerdown`/`mousedown` on or around the focused element is pointer focus; any other `focusin` (Tab, programmatic or roving focus such as the layers tree's `row.focus(); row.click()`) is keyboard focus, and a synthetic `.click()` never counts as pointer focus. It does not read `:focus-visible`, because real Chrome turns that on for the focused element as soon as any key is pressed, before keydown listeners run. Tool letters, Delete and Cmd shortcuts always reach the canvas. Rendered design content (`[data-node-id]`, including design `<button>` nodes) counts as canvas. The proof registers happy-dom as the DOM (no browser), mounts the real hooks and the real color picker with react-dom on a real canvas state, focuses each target by keyboard or mouse and fires real key events. Mouse focus dispatches `pointerdown` and `mousedown` on the element and then focuses it; keyboard focus is a plain `.focus()`. It checks:

- the classifier puts inputs, selects, contenteditable and menu/dialog content in text-entry, inspector controls in inspector, design nodes and `contenteditable="false"` islands in canvas, and toolbar buttons, links and tree rows in control; the modality tracker marks pointer focus only after a pointerdown, ignores synthetic clicks, survives a double install and is removed on the last cleanup, and with no tracker every focus counts as keyboard;
- from an inspector button, radio group, radio or select (keyboard or mouse focus): Escape, Tab, arrows, Cmd+arrows, Delete and V dispatch nothing; Cmd/Ctrl+Z undoes and Cmd+Shift+Z redoes (not from the select);
- from body and from a design `<button data-node-id>`: Escape, Tab, Cmd+arrow and Delete dispatch their canvas actions;
- from a keyboard-focused toolbar button or layer row: Tab, Escape and Enter dispatch nothing; mouse-focused, they reach the canvas; V and Delete work either way;
- after a mouse click on a layer row, the tree's own ArrowDown path (`focus(); click()`) moves focus to the next row, which then keeps Escape and Tab;
- from an input or contenteditable design text: nothing;
- the color picker opened from the inspector carries the marker and its swatches pass only undo/redo; opened from elsewhere it does not; its Escape closes it without the canvas walking the selection up;
- Space pans (held, default prevented) from body and design content, not from an inspector control, a keyboard-focused button or an input, and keyup always clears the held state.

```bash
npm run proof:canvas-keyboard-scope
```

Live check: select a text node, click a segmented control in the inspector, then press the arrow keys, Escape, Tab and Space. Expected: the control responds, the canvas selection stays and the canvas does not pan. Press Cmd+Z: the toggle is undone. Open a fill color picker, click a swatch, press Delete: nothing is deleted; press Escape: the picker closes and the selection stays. Click a design button on the canvas and press Escape: the selection walks up to its parent. Click a layer row or toolbar button with the mouse, then press Escape: the selection walks up. Tab to a toolbar button with the keyboard, then press Escape or Enter: the canvas is untouched. Press V or Delete from either: the tool changes or the node is deleted.

## Inspector layout

The Layout section (`app/canvas-v1/components/inspector/LayoutSection.tsx`) has a mode row (vertical stack, horizontal stack, grid), a 3×3 alignment grid with Space-between, Stretch and Wrap toggles, column and row gap fields, C/R track fields with the grid templates in a popover, Grow/Shrink, and padding per side with a link toggle in the header. The grid's mapping lives in `lib/canvas/alignment-grid.ts`:

- horizontal stack: column → `justifyContent`, row → `alignItems`; vertical stack: row → `justifyContent`, column → `alignItems`;
- space-between: a cell sets only `alignItems`, and the whole main-axis line lights;
- stretch (and an unset `alignItems`, which renders as stretch) lights the whole cross-axis line, and a cell then sets only `justifyContent`; only the Stretch toggle replaces it; baseline lights no cell and is named under the grid; values outside the model's list (an AI's `space-around`) light nothing on that axis, are named, and are never rewritten by reading them;
- grid containers: the model has no `justifyItems`, and `justifyContent` moves tracks rather than items, so a cell sets only `alignItems` from its row and the whole row lights; a `justifyContent` left on a grid is named under the grid with a clear button;
- writes drop keys whose value would not change (so a breakpoint gains no overrides for untouched fields), and a multi-selection maps the clicked cell per node (clearing track alignment touches only its grid nodes);
- Tab, Escape, Backspace, Delete, Enter and Space on its controls never reach the canvas: the section stops nothing itself (only the grid's arrows and the templates popover's Escape); the global canvas keyboard scope turns them away because focus is inside the inspector root, and their default is kept;
- `gap` is a number or `"row column"`; equal values write one number, and 0 stays 0.

```bash
npm run proof:alignment-grid    # every cell × direction both ways, space-between, stretch/baseline, grid, AI values, gap and track fields
npm run proof:inspector-layout  # the real inspector on the real reducer: mode row, cells (desktop and mobile override), toggles, padding link, split gap, templates popover, instance-forbidden fields
```

Live check: select a stack section, click cells in both directions, toggle Space between, Stretch and Wrap, and link padding; select a grid section and open Templates (Escape closes it and returns focus). On a mobile artboard, a cell click shows the accent reset dot on the grid. Check light and dark.

## Inspector layers

Fill, Text fill and Border are layer rows (`app/canvas-v1/components/inspector/InspectorLayerRow.tsx`): a swatch that opens the colour picker, the Solid/Gradient menu right after it (fill only), the hex, the opacity and a minus. The DesignNode style holds one colour string per slot (`background`, `foreground`, `borderColor`) and no per-slot visibility flag, so (`layer-paint.ts`):

- opacity is the colour's alpha: `#RRGGBB` at 100%, `rgba(r, g, b, a)` below; a typed hex keeps each selected node's own alpha, and opacity applies per node;
- the hex writes live only at six digits; three digits expand on commit; Escape puts back the value from before focus inside the same edit burst, and the burst's entry, now a no-op, is dropped (`DROP_NOOP_HISTORY`), so Escape leaves no undo step;
- the section header `+` adds the slot's one value (fill `#FFFFFF`, border `#E5E5E0` at 1px, text fill the nearest ancestor's colour or `#1A1A1A`) and is gone while a value exists; an empty section is a single header row; `"transparent"`, `"none"` and `""` read as empty;
- the rows have no eye (no visibility flag in the model); remove and opacity cover it. Shadow and Effects keep their eye, which writes the effect's own `enabled`;
- remove on desktop deletes the keys. On a breakpoint or an instance child an override of `undefined` is dropped by every JSON save, so no inspector write stores one: over a base value it stores an explicit neutral (`""` for colours and the font, `0` for border width and radius, `1` for opacity, see `OVERRIDE_NEUTRAL`), and where the base has none it drops the override key; any other field drops the key so the base shows. Every Remove, Escape revert and header-dot reset is one undo step (`RESET_NODE_STYLE_OVERRIDE` takes `skipHistory`; instance children go through `SET_INSTANCE_OVERRIDE_KEYS`). Clearing grid columns or rows stores `""`. A gradient or clip mask from the base has no storable "none": in an override, Remove/Solid and "No clip mask" are disabled and say why. A write that changes nothing (an empty value over an unset base) pushes no undo step. Canvas-level frame and text items on mobile take the same path (`RESET_NODE_STYLE_OVERRIDE` handles them through `updateItemTree`). The TSX export clears a removed colour on mobile with `max-[375px]:bg-transparent`, `text-inherit` or `border-transparent`, as the HTML export does with `revert`. A font cleared on mobile (`fontFamily: ""` over a desktop font) emits `[@media(max-width:375px)]:[font-family:inherit]!`: the media query includes the 375px boundary like the HTML export's, and `!important` beats the desktop font, which TSX writes as an inline style. A gradient has no storable "none": where it comes from desktop (or the master), Remove and Solid are disabled and say why. The empty header shows the override dot, which brings the base value back;
- the gradient editor and the frame image fill (URL, size, position, scrim) sit under the fill row; border width sits behind the border row's disclosure (`aria-expanded`), and 0 is a width (the model has no border style; borders render solid).

Shadow and Effects are one header row with a `+` until used, then list their entries (type, eye, reorder within the section, remove; X, Y, blur, spread and colour, or the blur radius). Text nodes lead with Typography and show padding in a Padding section instead of Layout. Overflow and the clip mask sit under Appearance; Selection colours is last. Overflow, object fit and the scrim, which an instance may not override, are disabled inside one. On a breakpoint, Layout, Appearance, Typography, the rows and the effects read the style as it renders there and write the override (Position and Size still read the base). Multi-select style writes push one history entry (the batch action no longer pushes a second).

The proof mounts the real `DesignNodeInspector` on the real reducer and checks:

- hex and opacity on each row write the colour string, with history pushed before the change;
- remove clears the slot (fill also clears the gradient, border also its width) and the section collapses to its `+`; `+` writes the default and disappears;
- no eye on the rows, and the Solid/Gradient menu sits right after the swatch;
- on a mobile artboard hex, opacity, `+` and remove write `responsiveOverrides.mobile` only; after a JSON save and load the resolved mobile render, the resolved instance child and the desktop node still have no fill or border where it was removed; an empty base drops the key; a desktop gradient cannot be removed on mobile; the empty header's dot resets;
- on mobile, opacity, corner radius, blend, font size, line height, letter spacing and text align show the breakpoint's values;
- multi-select: Mixed placeholder, per-node alpha, per-node opacity, one history entry per edit, the mixed-effects note once;
- hex typing at six digits, three on commit, Escape revert; border width 0; the disclosure's ARIA; a CSS-named scrim colour shows as written;
- one undo step each for a mobile + Border → Remove, a type → Escape (also across an expired burst) and the mobile and instance-child header dots; a reset with nothing to reset pushes nothing; per-corner radius mode follows undo and external writes;
- on mobile, font Default, opacity 100%, radius 0, an empty border width and an empty font size survive a JSON save, and no override holds `undefined`;
- after a mobile Remove, the canvas render, the HTML export and the TSX export agree, including the TSX mobile font reset;
- a mixed fill selection (gradient and solid) shows "Mixed" and converts in either order, keeping existing gradients; Escape restores shadow, scrim and divider colour edits;
- on mobile, clearing grid columns stores `""` (kept by the tree validator), "No clip mask" over a desktop mask is disabled, and writes that change nothing push nothing; a non-empty effects list drops legacy blur/shadow;
- a canvas-level frame item on mobile: opacity 50 → 100 and + Border → Remove render right after a save, one undo step each;
- mobile `transform {}`, `effects []` and blend `"normal"` render neutral after a save; an instance child's opacity 100% over the master's stores 1;
- desktop parity: opacity, Remove Fill, layout mode, font size and a multi-select edit dispatch `PUSH_HISTORY` then the same style action as before;
- instance-forbidden fields (overflow, object fit, scrim) are disabled with the master title, the rows stay enabled, and an instance child's edit lands in its override map;
- a text node shows Typography first, no Layout, a Padding section; a frame shows Position, Size, Layout, Appearance, Fill, Border; Selection colours is last;
- Shadow and Effects add, edit, switch type (all four effect types), hide, reorder and collapse again;
- every field the old Styles, Effects and Layer blocks had is reachable (the proof lists them; selects must offer the option it picks).

```bash
npm run proof:inspector-layers
```

Live check: select a section, then a text node, in light and dark. Add a fill, change its opacity, remove it; add a border and open its width; add a shadow and a blur. On a mobile artboard, remove a fill, reload: it stays removed, and the Fill header's accent dot brings the desktop fill back. A text node on mobile shows its mobile font size and alignment.

## Inspector taste layer

The inspector shows where a value meets the project's taste profile (`lib/taste/inspector-taste.ts`, drawn by `app/canvas-v1/components/inspector/InspectorTaste.tsx` through an optional `taste` prop on the glyph field, the layer row and the Layout section). Hints use the definitions the generator and its taste gate already apply: palette and radius hints appear only where the taste gate would flag the element too, and section padding follows the generator's spacing directive (no gate checks it). Radius and palette hints also appear on canvas-level frame and text items, which the artboard gate does not check. The stored profile records no reference per value, so every source is generic ("from your taste profile"), "measured from your references" for a measured type scale, or "on your 8px spacing scale"; no reference is ever named. Rules:

- palette: a `userOverrides.palette` with any hex in it (the gate's `extractHexList`) is the whole palette (strict), as in `resolveEffectivePalette`; otherwise the `colorBehavior.suggestedColors` roles (Background, Surface, Text, Accent, Secondary). A matching opaque fill, text fill or border colour shows the name as a token. Under a strict palette, a plain hex outside it gets a hint with the nearest palette colour, unless the gate excepts it (`isAllowedPaletteException` with the slot's gate role from `styleColorRole`: white/black text, light neutrals on minor roles) or the node is status UI (`collectStatusNodeIds`); the gate reads only hex, untrimmed, so rgba values get no hint. The gate fails a page only above its off-palette threshold; the inspector hints each off-palette colour on its element, even a single minor one;
- corner radius: the gate's range, `tasteTargets(profile).targets.radius` (`deriveDesignKnobs` → `targetRadiusForKnob`: `ctaTone.shape` plus any learned `userOverrides.knobs` correction; `imageTreatment.cornerRadius` plays no part). Only on elements the gate measures: an opaque background colour without a gradient, a border with a numeric width above 0, or an image; not a section; not `width: "fill"` (page-wide in the gate's eyes); at least 24px on each stored side; narrower than 90% of the page (hug passes). A radius of half the shorter side or more reads as 999, as the gate reads it. In range: a dot; outside: "Use" the nearest bound, never 999;
- type scale: a font size equal to a `typeScale` step shows Display, Heading or Body, only when `typeScaleSource` is `"measured"`; then the size field keeps a fixed token slot (the token or `px`) and one row template, so it never changes size;
- spacing: with a px base in `spacingSystem`, padding sides and gaps that are multiples of it carry a dot, a top-level section of a real artboard (not a canvas frame's child) whose top or bottom padding is off the base gets a hint with the nearest multiples, and quick picks (base × 1, 2, 3, 4, 6, 8) sit above the padding fields: top and bottom on a section with split padding (labelled "top & bottom"), all four sides everywhere else;
- the tip line is mounted for any single selection with a profile, so values moving on and off taste never shift the panel; no profile and a multi-selection show nothing.

A dot's or token's source is visually hidden text that its input names in `aria-describedby`; a hint is a `role="status"` line whose fix button says where the value comes from ("Use 8px, from your taste profile"); the picks are a labelled group of buttons with `aria-pressed`. Every fix and pick goes through `applyImmediate`: one undo step, the breakpoint override on mobile, the override map on an instance child. `InspectorPanelV3` re-reads the profile on `project-state-updated` and updates only when the profile or tokens changed.

The proof checks the pure module (tokens, dots, hints and scale for a measured, a strict, a fallback and no profile; the gate's radius range for sharp, pill and a learned correction; the gate's palette exceptions and status UI; no reference name), checks every hinted colour against the gate's `offPaletteColors`, and, with Chromium, checks the radius hint against `checkTaste` on a rendered artboard element by element (skipped with `STUDIO_OS_DISABLE_SCREENSHOT=true`). It then mounts the real `DesignNodeInspector` on the real reducer: descriptions and accessible names; fixes and picks as one undo step each on desktop, mobile and an instance child; typed off-taste values still write; the tip stays mounted across a nudge that removes the last dot; the font size field keeps its template and slot; section and non-section picks; a canvas frame's child is not a section; no profile and a multi-selection render nothing.

```bash
npm run proof:inspector-taste
```

Live check: with a profile that has `spacingSystem: "8px base"` and a measured `typeScale`, select a filled card whose radius is outside the gate's range: the tip, the palette token, padding dots, the radius hint and the scale picks show; "Use 8" fixes it and Cmd+Z brings it back. Nudge padding off and on the scale: the tip stays put. Type a font size through a scale step: the field keeps its width. Check light and dark.

## Canvas interaction fixes

Structural edits (paste, insert, duplicate, delete, group, reorder, reparent, align, distribute, instances) sync only to an artboard's responsive counterparts (`responsiveSyncArtboardIds` in `lib/canvas/canvas-reducer.ts`). A site group with a repeated breakpoint or any `screenRole`/`screenPurpose` is an app screen set, and edits stay on the screen they were made on. A counterpart is skipped when the paste anchor is missing there, or when a grouped selection is not valid there (not absolute, not direct children of one parent, no measurable bounds). Multi-select Cmd+[ / Cmd+] plans its moves with `planMultiSelectReorder` and pushes no history when nothing would move, including on canvas frame items. The proof also covers the persist hash (U-01), empty-canvas persistence (B-08), single undo for batched reorder and duplicate (U-06), IME-safe text editing (U-08) and Restyle (B-18).

```bash
npm run proof:canvas-interaction-fixes
```

Live check:

1. Generate an app screen set. Copy a layer on Home and paste it at the page root. Expected: only Home gets the layer.
2. On a site with desktop and mobile artboards, paste at the root of desktop. Expected: mobile gets the same layer at the same position.
3. Close the tab right after deleting every item on a canvas, then reopen. Expected: the canvas is empty (the pagehide flush and hydration gate are not covered offline).

## Canvas item memoization

The 7 canvas item components (`CanvasArtboard`, `CanvasReference`, `CanvasFrame`, `CanvasText`, `CanvasCode`, `CanvasNote`, `CanvasArrow`) do not call `useCanvas()`. They read dispatch and small state slices from `lib/canvas/canvas-store.tsx` (`useCanvasDispatch`, `useCanvasSelector`, `useCanvasStateGetter`), so pan, zoom (except artboards and lasso-mode references), other items' drags and unrelated selection changes do not re-render them. The proof mounts the real `CanvasNote`, `CanvasArrow` and `CanvasCode` against the real reducer and counts renders; the four larger items are covered by source checks only.

```bash
npm run proof:canvas-memo
```

Live check: with React DevTools "Highlight updates" on, pan and zoom the canvas, drag one item, and select another. Expected: only the dragged or (de)selected item highlights; artboards also highlight on zoom.

## Agent presence (debut track 3)

Agent writes stamp document-level authorship on the same `canvasDocuments` row: `lastWriter: "agent"`, `lastAgentAt`, `lastAgentRevision`. The signed-in editor reads this from the reactive `loadCanvas` query (no polling). Human undo must not persist over a newer agent revision. Authorship is not written on `contentHash` no-ops.

```bash
npm run proof:agent-presence
npm run proof:convex-canvas-sync
```

Live check (signed-in project with `convexProjectId`, editor tab open):

1. Note Convex `canvasDocuments.revision` N for the open project.
2. Agent write: `POST /api/agent/canvas` `{ action: "write", operations: [...], expectedRevision: N }`.
3. Same row: `revision` is N+1, `lastWriter` is `"agent"`, `lastAgentRevision` is N+1. Editor chrome shows **Agent updated canvas** with that revision (auto-apply or toast). No Connect Cursor / paste-token step required.
4. Human undo: after the agent revision is applied, Cmd+Z must **not** restore pre-agent items onto Convex. History is reset on `APPLY_REMOTE_STATE`. If an agent revision is **ahead** of the editor’s applied revision, undo/save is blocked: toast **Agent updated canvas** + Reload (same Track 1 conflict rule; no last-write-wins).
5. Agent writes still send `expectedRevision`; mismatch returns 409 `CANVAS_REVISION_CONFLICT`.

Chrome preview (dev only, no Convex required): open `/canvas?project=starter-canvas&agentPresence=1` for the presence chip, or `agentPresence=conflict` for the agent toast. Live authorship still comes from `loadCanvas`.

## Judge calibration (master plan 2.3, 2.4)

The pairwise judge (`lib/verify/judge.ts`) compares two rendered designs on intent, craft, hierarchy and originality, once in each image order. It runs on `MODEL_ROUTE_PAIRWISE_JUDGE` (default `openai/gpt-5`, needs `OPENAI_API_KEY`) and refuses to judge output from its own model family.

Calibration loop:

1. Benchmark v2 imports pairs with judge verdicts (`evals:importPairs`).
2. An admin labels pairs at `/admin/evals`: Design 1 / Tie / Design 2, plus a one-line reason. Which side is raw and which is harnessed stays hidden, and the display order is shuffled per pair.
3. `npm run judge:agreement` (or `-- --set benchmark-v2`) prints agreement, Cohen's kappa and per-category agreement, and writes `docs/proofs/judge-agreement.json`.

**Threshold (locked by Nick, CEO, 2026-11-24):** trust the pairwise judge for benchmark claims at **≥ 75% non-tie human–judge agreement** and **Cohen's kappa ≥ 0.55** over at least **30 labelled pairs**, with no category below **60%**. Benchmark reports continue to show the measured agreement alongside every judge-based number.

```bash
npm run proof:judge-contract
npm run judge:agreement -- --file pairs.json
```

## Verification stack (master plan 2.1, 2.2, 2.6–2.8)

- **Renderer** (`lib/render/render.ts`): PNG, per-node boxes and DOM metrics in headless Chromium; fixed locale, timezone and motion; cached by (tree hash, viewport). `proof:render-parity` holds it to the canvas pixel for pixel. `GET /api/render/probe` (signed in) checks server Chromium on a deployment; `?concurrency=3` reproduces cold-start renders, `?judge=1` runs the live judge.
- **Checks** (`lib/verify`): contrast, tokens, spacing, overflow, touch targets, alignment, headings, alt text, consistency. `proof:verify-checks`.
- **Verification strip** (editor): select an artboard → Scan. The strip measures the artboard as drawn (`lib/render/measure.ts`, shared with the server), lists issues, applies fixes as one undoable step (`proof:verify-fix-history`) and outlines issue nodes. During Base/Pushed comparison it scans the shown variant and waits for a pick before fixing; at the mobile width the strip hides during comparison so it does not cover the variant tabs.
- **Visual loop v3** (`lib/canvas/visual-loop-v3.ts`): auto-fixes, then regenerates only flagged sections and keeps a repair only when the independent judge prefers it. Runs inside generation when `MODEL_ROUTE_PAIRWISE_JUDGE`'s key is configured, bounded by the run deadline. `proof:visual-loop-v3`.
- **Implementation review** (`POST /api/agent/review-implementation`, MCP `review_implementation`): renders the approved artboard at the screenshot's viewport; fails on a missing approved control, overall drift above 30 % or a confident judge preference for the design; flags stale reviews by artboard hash. `proof:impl-review`.

Manual QA (automated in `npm run qa:preview -- <test-copy-url> <flow>`): `render-probe`, `generate`, `export`, `judge`, `mobile-artboard`, `verify-strip`, `impl-review`.

## Benchmark v2 (master plan 2.5)

```bash
npm run proof:benchmark-v2                                   # offline statistics and raw-HTML handling
npm run benchmark:v2 -- --dry-run                            # report path with synthetic verdicts
npm run benchmark:v2 -- <test-copy-url> [--cases ED-1,DD-1]  # live: ~6 min per case, model spend on the deployment's keys
```

Live runs need, on the test copy, `STUDIO_OS_BENCHMARK_ROUTES=true` (both `/api/benchmark/*` routes answer 404 without it; unset it after the run and never leave it on in production) and an admin account (`requireAdmin`: a verified allowlisted email or an `admin` role). The runner signs in with `BENCHMARK_ADMIN_EMAIL` and `BENCHMARK_ADMIN_PASSWORD`; a local (anonymous) user gets 403. In production Convex hides error text, so an expired session shows as 403, not 401. The runner refuses a target that is not `https:` (plain `http:` only for `localhost` or `127.0.0.1`), since it types the admin password into that page. `/api/benchmark/score` (used by `npm run benchmark`) has the same gate; those scripts send `BENCHMARK_ADMIN_TOKEN` (an admin's Convex Auth token) as the Bearer token. Before the first case it posts an empty body to `/api/benchmark/raw` and stops on 404, 401 or 403. Each judged pair is filed as `<set>:<caseId>:<runId>.<nonce>`, so a rerun adds pairs and never replaces a labeled one. The judge route renders model-written HTML inside the locked-down no-network render browser (plan 028, `lockDownPage` + sink proxy) behind admin-only plus `STUDIO_OS_BENCHMARK_ROUTES=true`.

Raw = the generation model with no harness writing one HTML page; harnessed = the engine pipeline through the editor. The independent judge compares rendered pages in both orders; ties count half. Reports land in `benchmark-results/v2-<date>/` and every pair is filed for labeling at `/admin/evals`.

## HTML import (plan 030)

`POST /api/agent/import-html` (MCP `import_html`) converts a page an agent wrote to the ten authoring rules (`lib/import/authoring-subset.ts`; `import_html` with `rulesOnly: true` returns them) into a DesignNode tree at 1440 px, one way. It is not an importer for arbitrary HTML. The page loads in the render browser with `lockDownPage` and the render content policy; the tree is re-rendered and compared pixel by pixel, and a difference counts as explained only inside the box of a reported loss, and layout losses (flex-grow, auto-margin, list markers, a container's validator rewrite of a layout key) explain no pixels at all: they are listed with their boxes, and a page refused while one is present is told which layout features to rewrite. Losses with no box (scripts, resource hints, a body background, fonts) explain no pixel: a page whose only losses are of that kind is `with-losses` only if it passes the `exact` test's pixel and box checks. Results: `exact` (no losses, every box within 2 px, 0 pixels over tolerance 4), `with-losses` (at most 0.2 % of pixels unexplained, 95 % of boxes), or a refusal with the losses, the comparison and up to five regions where the result differs. A finished import is HTTP 200 either way; `write: true` adds an `exact` or `with-losses` result as a desktop artboard. Tailwind from the CDN script is refused (rule 10). The HTML is never stored or logged.

```bash
npm run proof:html-import                                 # 13 cases; needs Chromium (~2.5 min)
npm run proof:html-import -- 8 9                          # selected cases, e.g. for a negative control
STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:html-import   # pure cases only, one SKIP line
```

The proof pins a verdict for each ordinary and realistic page in `scripts/fixtures/html-import/`; a change in a verdict fails it until the table in `scripts/html-import-proof.ts` is updated in the same commit, with the reason. On a deployment (needs a token for a project and Chromium on the server; `write` is left off, so nothing is saved):

```bash
jq -n --arg html "$(cat scripts/fixtures/html-import/subset/a-hero.html)" --arg projectId "$PROJECT_ID" '{projectId: $projectId, html: $html}' \
  | curl -sS -X POST "$PREVIEW_URL/api/agent/import-html" -H "Authorization: Bearer $STUDIO_OS_API_TOKEN" -H "Content-Type: application/json" --data @- \
  | jq '{ok, fidelity, reason, losses: (.losses | length), check}'
```

Expected: `"ok": true`, `"fidelity": "exact"`, 0 losses, `boxAgreement` 1, in under about 10 s (a cold start downloads Chromium first).

## Taste check (plan 031)

`POST /api/agent/check-taste` (MCP `check_taste`) checks a static HTML page (with inline CSS; scripts do not run) or a canvas DesignNode artboard against the project's stored taste profile (`lib/taste-check`). No model call, no canvas write, no numeric grade: returns a deterministic verdict (`on-taste`, `close`, or `off-taste`), one factual reading per area (`palette`, `typography`, `spacing`, `shape`), issues ordered by impact on the page with affected elements and fixes (`css` for HTML, `patch_node` for artboards), artboard structure findings, and responsive horizontal-overflow checks. Call with `targetsOnly: true` to inspect targets before designing, or pass `previousIssueIds` on follow-up calls to see `resolved`, `remaining`, and `added` issues. The submitted HTML is never stored, echoed, or logged.

```bash
npm run proof:taste-check                                  # Part A (pure rules) + Part B (Chromium fixtures, fix loop, artboards, lockdown)
STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:taste-check # CI mode: runs all Part A rule cases and prints one SKIP line for Part B
```

- **Part A (no browser, runs in CI):** verifies target derivation, all four dimension rules and exact shares, chroma-aware palette fix colors, `@font-face` load failures, section padding and shape/shadow rules, verdict and structure composition, issue ordering and 25-issue cap, artboard `patch_node` fixes, no-grade invariants, determinism, and `compared` diffs.
- **Part B (headless Chromium):** verifies the in-page DOM/style collector (including `oklch()`/`color-mix()`, backdrops, nested sections, broken `@font-face`, responsive overflow, and selector uniqueness), refusals (empty script-only pages, Tailwind CDN, meta refresh, invalid/missing selectors), end-to-end fix loops for HTML and DesignNode artboards, editorial card-grid structure checks, determinism, per-check timing (< 10 s), and `lockDownPage` prerender blocking.

## Agent co-editing, render & Studio Connect proofs

| Command | Covers |
|---|---|
| `npm run proof:agent-authored-design` | Compiled agent design brief (`POST /api/agent/design-brief`, `get_design_brief`), agent-authored DesignNode submission (`POST /api/agent/submit-design`, `submit_design`), validation/sanitization, and MCP HTTP Accept normalization. |
| `npm run proof:agent-render` | Locked-down artboard/node PNG rendering (`POST /api/agent/render`, `get_render`), `canvasUrl` deep links, native MCP image output, and `STUDIO_OS_DISABLE_SCREENSHOT=true` fallback. |
| `npm run proof:agent-selection-presence` | Two-way live presence & selection (`POST /api/agent/presence`, `get_selection`, `select_on_canvas`), `canvasPresence` TTLs, zero revision bump on `canvasDocuments`, and editor presence wiring. |
| `npm run proof:studio-connect` | Universal Studio OS Connect CLI (`packages/connect`), Gemini CLI extension (`extensions/gemini`), and multi-ecosystem MCP config snippets (isolated temp dirs + ephemeral loopback mock server). |
| `npm run proof:oauth` | OAuth sign-in for MCP clients (plan 033): PKCE, redirect URI rules, codes, refresh rotation and reuse detection, revocation, discovery documents, and the MCP SDK client end to end against the route handlers with Convex faked. |
| `npm run proof:mcp-surgical-connect` | Zero-checkout 5-client JSONC/BOM/TOML mergers, surgical `insert_node` / `delete_node` / `move_node` + mobile/clear/hidden `patch_node`, single-pass `critique_design`, and 31-tool extension sync. |
| `npm run proof:convex-security` & `npm run proof:api-oauth-security` | Constant-time `assertServiceSecret`, `by_storage_id` asset protection, `designMemory` isolation, canonical origin pinning, in-process MCP dispatch, DCR/OAuth guards, and project-bound scopes. |
| `npm run proof:harness-integrity` & `npm run proof:editor-b1` & `npm run proof:shell-b3` | Token poisoning guard, `explicitOverrides` preservation, unified agent taste, `>310s` run recovery, V6 content controls, `767px`/`390px` mobile parity, TSX `!important` specificity, and Convex `deleteProject` cascade. |

```bash
npm run proof:agent-authored-design
npm run proof:agent-render                                  # skips Chromium check when STUDIO_OS_DISABLE_SCREENSHOT=true
npm run proof:agent-selection-presence
npm run proof:studio-connect
npm run proof:oauth
npm run proof:mcp-surgical-connect
```

## Claude Code plugin (plan 034)

`extensions/claude/` and `.claude-plugin/marketplace.json` install Studio OS in Claude Code with the canvas skill. The proof checks that both manifests parse, the server entry is a bare `http` URL ending in `/api/mcp` with no headers, no file holds a token string, and the skill has frontmatter.

```bash
npm run proof:claude-plugin
```

Live check, in a throwaway home folder: `HOME=$(mktemp -d) claude plugin validate ./extensions/claude`, then `claude plugin marketplace add "$(pwd)"` and `claude plugin install studio-os@studio-os`.

## Mobile cover export

A frame's cover image (`style.coverImage`) is an absolutely positioned `<img>`, not CSS, so a mobile override that removes or swaps it (`responsiveOverrides.mobile.coverImage`) has to reach the exports through markup. HTML (`lib/canvas/design-node-to-html.ts`): a removed cover and its scrim get a `display: none !important` rule in the mobile media block (`@media (max-width: 767px)`); a swapped cover sits in `<picture style="display: contents">` with a `<source media="(max-width: 767px)">`, so only one image downloads; a mobile-only cover is hidden inline and shown by the mobile rule. TSX (`lib/canvas/design-node-to-tsx.ts`): the same with `[@media(max-width:767px)]:hidden`, `<picture className="contents">` and `hidden [@media(max-width:767px)]:block`; the children's `relative z-[1]` wrapper is written only for a desktop cover (for a mobile-only cover it would break the desktop flex gap, and the positioned children already paint above the cover). The scrim follows each breakpoint's own cover, `scrimEnabled` and foreground. A mobile `coverSize` or `coverPosition` becomes a mobile rule (HTML) or responsive utilities with the `[@media(max-width:767px)]:` prefix (TSX). Differing object positions are stored in CSS custom properties so expressions such as `calc()` survive export. TSX writes cover URLs as `{"…"}` expressions so quotes survive, and drops unsafe ones (`safeImageSrc`) as HTML does. Frames with no mobile override of `coverImage`, `coverSize`, `coverPosition`, `foreground` or `scrimEnabled` export as before, apart from the TSX cover `src` now being written as an expression. The proof also checks the canvas side (`resolveBreakpointTree`), that `designStyleToCSS` never writes the cover, that the scrim hides at mobile for a dark mobile foreground or `scrimEnabled: false`, and that the TSX parses (TypeScript `transpileModule`) with a quote and a space in the cover URLs.

```bash
npm run proof:mobile-cover-export
```

Live check: on a desktop artboard with a cover-image hero, switch to mobile, remove the cover (or pick another image), export HTML and open it at 390px (or 375px–430px) and at 1440px.

## CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:
- `verify-and-proofs`: `npm ci`, `npm --prefix packages/connect run build`, `npm run lint`, `npm run typecheck`, `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all`, `npm run build`.
- `chromium-smoke`: installs Chromium and runs all 11 browser-dependent proofs (`render-fonts`, `flex-grow`, `responsive-export`, `render-lockdown`, `render-parity`, `taste-check`, `verify-checks`, `agent-render`, `html-import`, `impl-review`, `inspector-taste`) without `STUDIO_OS_DISABLE_SCREENSHOT`.
- `convex-codegen`: runs `CONVEX_AGENT_MODE=anonymous npx convex dev --once` and verifies `git diff --exit-code convex/_generated`.
- `security-advisories`: fails on critical npm advisories.
It uses no secrets. `npm run proof:all -- --strict` fails when any proof skipped a live API/Convex check, so it only passes in a fully provisioned local run.

## Editor icons

- Bespoke icon set rules (viewBox, currentColor, rect corner radii, default size and stroke, sidebar settings glyph): `npm run proof:editor-icons`. Rules live in CLAUDE.md "Icons".
