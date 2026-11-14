# Plan 024: A node's Grow setting takes effect on the canvas, in the renderer and in exports

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- lib/canvas/node-content-style.ts lib/canvas/design-node-to-html.ts lib/canvas/design-style-to-css.ts app/canvas-v1/components/ComposeDocumentViewV6.tsx scripts/render-parity-proof.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. Plan 016 also edits
> `lib/canvas/design-node-to-html.ts`, near the lines this plan changes. If
> it has landed, the excerpt below may show `escapeHtml(...)` around the
> cover and scrim styles; that is expected. A change to the child wrapper
> lines themselves is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED (changes how existing designs that use Grow are drawn)
- **Depends on**: none. Do not run in parallel with plan 016; both edit `lib/canvas/design-node-to-html.ts`.
- **Category**: bug
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

A node can be told to grow and take up the free space in its parent. The
inspector has a "Grow" field for it, and the generation prompt tells the
model to use it for app screens: a scrolling body that fills the screen so
the tab bar sits at the bottom, a label that pushes a chevron to the right
edge of a row.

None of that works. Setting Grow has no effect on the canvas, in the
server renderer that the checks and the judge look at, or in exported
HTML. The cause is one line in each renderer: every child of a frame is
put inside a plain wrapper element, and the wrapper, not the child, is the
flex item of the parent. The child's Grow lands on an element that is not
a flex item, where browsers ignore it.

Measured on 2026-11-14 with a reduced copy of the mobile example from the
generation prompt (`lib/canvas/design-tree-prompt.ts:432`), with its
paddings written as objects, rendered through `designNodeToHTML` in
headless Chromium:

| | Today | With this plan's change |
|---|---|---|
| Body with `flexGrow: 1` in an 812 px screen | 79 px tall | 672 px tall |
| Tab bar | top edge at 163 px | 756 to 812 px, the bottom of the screen |
| Chevron after a label with `flexGrow: 1` in a row | directly after the label | at the right edge of the row |

The "with this plan's change" column was measured on a scratch copy of the
two files with the code from Steps 1 and 2 applied. Further cases were run
there, and an independent reviewer repeated all of Step 4's layout cases
and tried to break the change. That found two layouts an earlier draft got
wrong (a growing child that is absolutely positioned, and one with a
maximum width), which the code in Step 1 now handles. Designs that do not
use Grow rendered byte for byte as before.

## Current state

Line numbers are for commit `25127c3`.

- **The export and the server renderer** wrap each child
  (`lib/canvas/design-node-to-html.ts:208-218`):

  ```ts
  // Every child sits in its own block wrapper, as on the canvas (ComposeDocumentViewV6):
  // the wrapper is the flex/grid item, so exported layout matches what the designer saw.
  // Over a cover image the wrapper also lifts the child above it.
  const childWrapper = hasCover
    ? `<div style="${serializeInlineStyle({ position: "relative", zIndex: 1 })}">`
    : "<div>";
  for (const child of node.children ?? []) {
    lines.push(`${indent(depth + 1)}${childWrapper}`);
    lines.push(renderNode(child, depth + 2, false, ctx));
    lines.push(`${indent(depth + 1)}</div>`);
  }
  ```

- **The canvas** wraps each child the same way, in two places in
  `app/canvas-v1/components/ComposeDocumentViewV6.tsx`:

  ```tsx
  // :696-700
  const renderChildren = (hasCover: boolean) =>
    node.children?.map((child) => {
      const wrapper = hasCover ? { position: "relative" as const, zIndex: 1 } : {};
      return (
        <div key={child.id} style={wrapper}>
  ```

  ```tsx
  // :749-750, inside the branch that adds insertion bars to the root frame
  children.forEach((child, index) => {
    const wrapper = hasCover ? { position: "relative" as const, zIndex: 1 } : {};
  ```

  and that second `wrapper` is used at line 759:
  `<div key={child.id} style={wrapper}>`.

- **Where Grow becomes CSS** (`lib/canvas/design-style-to-css.ts:63`):
  `if (style.flexGrow != null) css.flexGrow = style.flexGrow;`. That CSS
  goes on the child's own element, inside the wrapper.

- **When a frame is a flex container**
  (`lib/canvas/design-style-to-css.ts:38-46`):

  ```ts
  if (style.display === "grid") {
    css.display = "grid";
    ...
  } else if (style.display === "flex" || style.flexDirection) {
    css.display = "flex";
    css.flexDirection = style.flexDirection || "column";
    if (style.flexWrap) css.flexWrap = style.flexWrap;
  }
  ```

  A frame with only `flexDirection` set is a flex container too, and the
  default direction is `column`. The new code must decide the same way.

- **The inspector** offers the field
  (`app/canvas-v1/components/inspector/LayoutInspectorFramer.tsx:333-342`):
  a number input labelled "Grow" that writes `flexGrow`.

- **The prompt** teaches it (`lib/canvas/design-tree-prompt.ts:419`):
  "**Scrollable body** — flex column gap 16, padding 16, flexGrow 1", and
  the example on line 432 uses `"flexGrow":1` on the body and on a row's
  label.

- **A file for styles the canvas and the export share**
  (`lib/canvas/node-content-style.ts:1-3`):

  ```ts
  // How text and button content renders, shared by the canvas (ComposeDocumentViewV6) and the
  // HTML export / server renderer (design-node-to-html), so what the designer sees is what the
  // checks, the judge and the published page see.
  ```

  Both renderers already import from it
  (`lib/canvas/design-node-to-html.ts:9-17`,
  `app/canvas-v1/components/ComposeDocumentViewV6.tsx:21`). The wrapper's
  style belongs there, so the two cannot drift apart.

- **Mobile artboards store edits as overrides.** A style edit on a mobile
  artboard is written to the node's `responsiveOverrides.mobile`, not to
  its `style` (`lib/canvas/canvas-reducer.ts:1192-1207`). The canvas merges
  those overrides before drawing (`lib/canvas/responsive-tree.ts:18-32`).
  The export writes them as a CSS class inside a media query
  (`lib/canvas/design-node-to-html.ts:95-105`), and a class rule does not
  override a property the element sets inline. So in exported HTML a mobile
  override of a property the base style also sets has no effect. That is a
  separate bug that exists today (finding G-14 in `plans/README.md`). It
  shapes this plan's operator check and one of its maintenance notes.

- **A proof that the canvas and the renderer agree**
  (`scripts/render-parity-proof.ts`): for each entry of `FIXTURES` (lines
  124-128) it renders the tree through both, and requires every node's box
  within 2 px and at most 2% of pixels differing. It needs a Chromium
  binary and prints `SKIP` without one. Its `chromiumAvailable` function
  (lines 186-198) shows how to find one.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:flex-grow` | exit 0, with no `SKIP` line |
| Renderer proofs | `npm run proof:render-parity`, `npm run proof:render-fonts`, `npm run proof:verify-checks`, `npm run proof:code-export` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

The new proof's second half and `proof:render-parity` need a Chromium
binary. If they print `SKIP`, set `PUPPETEER_EXECUTABLE_PATH` to a Chromium
or Chrome binary and run them again. Without one, STOP: this change cannot
be accepted on string checks alone.

## Scope

**In scope** (the only files you should modify):
- `lib/canvas/node-content-style.ts` (one new function)
- `lib/canvas/design-node-to-html.ts` (the child wrapper lines)
- `app/canvas-v1/components/ComposeDocumentViewV6.tsx` (two lines and one import)
- `scripts/flex-grow-proof.ts` (create)
- `scripts/render-parity-proof.ts` (one more fixture)
- `package.json` (one script line)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/design-style-to-css.ts`. The child keeps its own `flex-grow`.
- `flexShrink`. The "Shrink" field has the same cause and is left alone
  here. See Maintenance notes.
- Making every wrapper a flex container, or removing the wrapper with
  `display: contents`. Either would change how every existing design is
  drawn.
- `app/canvas-v1/components/MasterEditOverlay.tsx` and
  `lib/canvas/design-node-to-tsx.ts`. Neither wraps each child, so Grow
  already works in them.
- Mobile overrides in the export (finding G-14).
- The generation prompt and the inspector. Neither needs to change.

## Git workflow

- Branch: `advisor/024-flex-grow-takes-effect`, from `main`.
- One commit: `fix(render): a node's Grow takes effect on the canvas, in the renderer and in exports`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: One function for the wrapper's style

In `lib/canvas/node-content-style.ts`, add at the end of the file:

```ts
/**
 * Style of the wrapper element every child of a frame sits in. The wrapper, not the child, is
 * the flex item of the parent. A child that should grow needs a wrapper that grows, and the
 * wrapper has to pass that growth on to the child inside it. So for a growing child the wrapper
 * grows by the same factor and becomes a flex container in the parent's direction; the child's
 * own flex-grow then fills the wrapper.
 */
export function childWrapperStyle(parent: DesignNode, child: DesignNode, overCover: boolean): CSSProperties {
  const style: CSSProperties = overCover ? { position: "relative", zIndex: 1 } : {};
  const grow = child.style.flexGrow;
  // Same test as designStyleToCSS: a frame is a flex container when display is "flex" or a
  // flexDirection is set, and never when display is "grid".
  const parentIsFlex =
    parent.style.display !== "grid" && (parent.style.display === "flex" || Boolean(parent.style.flexDirection));
  // An absolutely positioned child is out of the flow: its wrapper must not take up space.
  if (parentIsFlex && typeof grow === "number" && grow > 0 && child.style.position !== "absolute") {
    const direction = parent.style.flexDirection || "column";
    style.flexGrow = grow;
    style.display = "flex";
    style.flexDirection = direction;
    // A width cap on the child must cap the wrapper too, or the wrapper keeps space the child cannot use.
    if (direction === "row" && typeof child.style.maxWidth === "number") style.maxWidth = child.style.maxWidth;
  }
  return style;
}
```

For a child that does not grow, the function returns what the two
renderers use today: an empty object, or `{ position: "relative", zIndex: 1 }`
over a cover image.

**Verify**: `npm run typecheck` exits 0.

### Step 2: The export and the server renderer

In `lib/canvas/design-node-to-html.ts`:

1. Add `childWrapperStyle` to the import from `./node-content-style`.
2. Replace three things quoted under "Current state": the
   `const childWrapper = ...` statement, the `for (...)` line, and the
   `lines.push(...childWrapper...)` line directly after it. Put this in
   their place:

   ```ts
   for (const child of node.children ?? []) {
     const wrapperStyle = serializeInlineStyle(childWrapperStyle(node, child, hasCover));
     const childWrapper = wrapperStyle ? `<div style="${escapeHtml(wrapperStyle)}">` : "<div>";
     lines.push(`${indent(depth + 1)}${childWrapper}`);
   ```

   Keep the three-line comment above it, and add one line to it:
   `// A growing child's wrapper grows with it: see childWrapperStyle.`
   Keep the rest of the loop as it is: the `renderNode` push, the closing
   `</div>` push and the closing brace. There must be exactly one push of
   `childWrapper`.

**Verify**: `npm run typecheck` exits 0. `npm run proof:code-export` exits 0.

### Step 3: The canvas

In `app/canvas-v1/components/ComposeDocumentViewV6.tsx`:

1. Add `childWrapperStyle` to the import from
   `@/lib/canvas/node-content-style` (line 21).
2. In `renderChildren` (line 698) and in the insertion-bar branch (line
   750), replace

   ```ts
   const wrapper = hasCover ? { position: "relative" as const, zIndex: 1 } : {};
   ```

   with

   ```ts
   const wrapper = childWrapperStyle(node, child, hasCover);
   ```

   In both places `node` is the frame being drawn and `child` is the loop
   variable.

Change nothing else in this file.

**Verify**: `npm run typecheck` and `npm run lint` exit 0.
`grep -c "childWrapperStyle(node, child, hasCover)" app/canvas-v1/components/ComposeDocumentViewV6.tsx`
prints `2`.
`grep -c 'position: "relative" as const, zIndex: 1' app/canvas-v1/components/ComposeDocumentViewV6.tsx`
prints `0`.

### Step 4: Prove it

Create `scripts/flex-grow-proof.ts` and register
`"proof:flex-grow": "npx tsx scripts/flex-grow-proof.ts",` in
`package.json`, on a new line directly after the `proof:render-parity`
line.

Helpers for building trees:

```ts
const text = (id: string, value: string, style: Record<string, unknown> = {}): DesignNode =>
  ({ id, type: "text", name: id, style: { fontSize: 14, lineHeight: 1.4, ...style }, content: { text: value } }) as DesignNode;
const frame = (id: string, style: Record<string, unknown>, children: DesignNode[] = []): DesignNode =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;
```

**Part A, no browser needed.** Call `childWrapperStyle` and
`designNodeToHTML` directly.

1. Parent `{ display: "flex", flexDirection: "column" }`, child
   `{ flexGrow: 1 }`: the result is exactly
   `{ flexGrow: 1, display: "flex", flexDirection: "column" }`.
2. Parent `{ display: "flex", flexDirection: "row" }`, child
   `{ flexGrow: 2 }`: `{ flexGrow: 2, display: "flex", flexDirection: "row" }`.
3. Parent with only `{ flexDirection: "row" }`: the same as case 2's shape,
   with the child's factor.
4. Parent `{ display: "flex" }` with no direction: `flexDirection` is
   `"column"`.
5. Parent `{ display: "grid", gridTemplate: "1fr 1fr" }`, child
   `{ flexGrow: 1 }`: `{}`.
6. Parent with no layout at all, child `{ flexGrow: 1 }`: `{}`.
7. Child with `flexGrow: 0`, and child with no `flexGrow`: `{}`.
8. `overCover` true and a child that does not grow:
   `{ position: "relative", zIndex: 1 }`. `overCover` true and a growing
   child in a flex column: those two keys plus the three from case 1.
8a. A child with `{ flexGrow: 1, position: "absolute" }` in a flex column:
   `{}`.
8b. A child with `{ flexGrow: 1, maxWidth: 300 }` in a flex row:
   `{ flexGrow: 1, display: "flex", flexDirection: "row", maxWidth: 300 }`.
   The same child in a flex column: no `maxWidth` key. A child with
   `maxWidth: "70%"` in a flex row: no `maxWidth` key.
9. **Designs without Grow are written exactly as before.** Build a tree
   whose root is a flex column with four children: a flex row holding two
   texts, a grid holding two frames, a frame with `coverImage` set (to the
   `data:` URL from case 15) and no `foreground`, holding two texts, and
   one text. No node has `flexGrow`. In the HTML from `designNodeToHTML`:
   - the text `flex-grow` does not occur;
   - the number of lines whose trimmed text is exactly `<div>` is 8 (the
     root's four children, the row's two and the grid's two);
   - the number of lines whose trimmed text is exactly
     `<div style="position: relative; z-index: 1">` is 2 (the cover
     frame's children).
10. **The wrapper carries the growth in the HTML.** For a flex column with
    a growing child, the HTML contains
    `<div style="flex-grow: 1; display: flex; flex-direction: column">`.

**Part B, in Chromium.** Find a browser the way
`scripts/render-parity-proof.ts` does. Without one, print
`[proof] SKIP flex-grow layout (no Chromium)` and end after Part A. Render
each tree with `renderDesignTree(tree, { width, height: 720 })` and read
`nodes[id].box`. Allow 1 px of tolerance in every comparison. Cases 11 and
12 render at width 375. Cases 13 to 19 give their root `width: 800` (case
18: 300) and render at that same width. If there is no Chromium, print the
`SKIP` line and return without printing the final `ok` line, so the `SKIP`
stays the last line of output.

11. **A mobile screen.** Root: flex column, `width: 375`, `height: 812`.
    Children: a header frame with a title; a body frame with
    `flexGrow: 1` holding one row; a tab bar frame with `height: 56`.
    Render at width 375. The tab bar's bottom edge is at 812, the body's
    bottom edge equals the tab bar's top edge, and the body is taller than
    600.
12. **A label pushes its neighbour to the edge.** Inside that body: a row
    (`display: "flex"`, `flexDirection: "row"`, `alignItems: "center"`,
    `padding: { top: 16, right: 16, bottom: 16, left: 16 }`) with a text
    `{ flexGrow: 1 }` and a second text. Write the padding as that object:
    a bare number is ignored by `designStyleToCSS`. The second text's right
    edge is at the row's right edge minus 16.
13. **Growth is shared by factor.** A row 800 wide with three frames of
    height 40: one with `width: 200`, one with `flexGrow: 1`, one with
    `flexGrow: 2`. Their widths are 200, 200 and 400, and they sit side by
    side with no gap.
14. **A grid is untouched.** A grid `1fr 1fr`, 800 wide, with two frames of
    height 40, the first with `flexGrow: 1`: both are 400 wide.
15. **Over a cover image.** A flex column 800 by 400 with `coverImage` set
    to `data:image/gif;base64,R0lGODlhAQABAAAAACw=`, holding a text, a
    frame with `flexGrow: 1`, and a text. The last text's bottom edge is at
    400, and the growing frame's top edge equals the first text's bottom
    edge.
16. **A centred row keeps the child's own height.** A row with
    `alignItems: "center"`, a frame 100 by 120, and a growing frame
    holding one line of text. The growing frame is 700 wide, less than 40
    tall, and vertically centred on the row (its centre is at 60).
17. **A stretching row stretches the growing child.** The same without
    `alignItems`. The growing frame is 700 wide and 120 tall.
18. **Text can grow.** A flex column 300 by 300 with three texts, the
    middle one with `flexGrow: 1`. The last text's bottom edge is at 300.
19. **The two special cases.**
    - A flex column 400 by 600 holding a frame 100 tall, a frame with
      `{ position: "absolute", x: 10, y: 10, width: 50, height: 50, flexGrow: 1 }`,
      and a frame 50 tall: the last frame's top edge is at 100.
    - A flex row 800 wide holding a frame `{ flexGrow: 1, maxWidth: 300, height: 40 }`
      and a frame 100 wide: the first is 300 wide and the second's left
      edge is at 300.

End with `console.log("[proof:flex-grow] ok");`.

Then add one fixture to `scripts/render-parity-proof.ts`, so the canvas and
the renderer are checked against each other on a growing child. Define
the mobile screen from case 11 (with the row from case 12 inside its body)
as a constant named `mobileShell`, with the root's `id` set to
`"mobile-shell"`, and add
`{ name: "mobile shell with a growing body", tree: mobileShell, width: 375 },`
to `FIXTURES`. Give every text a `fontFamily` the other fixtures already
use (`"Inter"`). Put a text inside the tab bar frame. Do not leave any
frame without children in this fixture: the canvas draws an "Empty" label
inside a large empty frame and the export does not, which would fail the
pixel comparison for a reason that has nothing to do with this plan.

**Verify**: `npm run proof:flex-grow` exits 0 with no `SKIP` line.
`npm run proof:render-parity` exits 0 with no `SKIP` line and prints a line
for the new fixture.

### Step 5: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/flex-grow-proof.ts`: twelve cases without a browser, nine
  in Chromium.
- New fixture in `scripts/render-parity-proof.ts`. It fails if only one of
  the two renderers was changed, which is the mistake this plan is most
  likely to produce.
- Regression: `proof:render-parity` (its three existing fixtures must
  still match, and its "exported document matches the renderer" check
  still requires zero differing pixels), `proof:render-fonts`,
  `proof:verify-checks`, `proof:code-export`.
- Not run by the executor: the editor itself. Give the operator this
  check, marked as not run. On a test copy:
  1. Open a mobile app screen made by generation. The body fills the
     screen and the tab bar is at the bottom of the artboard.
  2. On a **desktop** artboard, draw a frame 600 wide with layout set to
     row, and put two text nodes in it. Select the first and set "Grow" to
     1: the second text moves to the right edge. Set Grow to 0: it moves
     back. Undo and redo both steps. Export the artboard as HTML and
     confirm the export matches the canvas in both states.

  Do the Grow edit on a desktop artboard, not a mobile one. On a mobile
  artboard the edit is stored as an override, which the canvas honours and
  the export does not (finding G-14). That mismatch exists today for every
  property and is not caused by this plan.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:flex-grow` and `proof:render-parity`, neither with a `SKIP` line
- [ ] `grep -c "childWrapperStyle" lib/canvas/design-node-to-html.ts` prints `3` (the import, the call and the comment)
- [ ] `grep -c "childWrapperStyle(node, child, hasCover)" app/canvas-v1/components/ComposeDocumentViewV6.tsx` prints `2`
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the editor check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An excerpt under "Current state" does not match the file.
- No Chromium binary is available for Part B and the parity proof.
- `proof:render-parity` fails on one of its three existing fixtures after
  the change. Designs without Grow must render as before. Report the
  fixture and the numbers.
- The parity proof's new fixture fails with both renderers changed. Report
  the box values from both. Do not loosen the proof's tolerances.
- `ComposeDocumentViewV6.tsx` has a third place that wraps a frame's
  children. Report it.
- You find yourself changing `design-style-to-css.ts` or adding
  `display: contents`.

## Maintenance notes

- **Existing designs that use Grow will look different after this lands.**
  They will look the way they were written: bodies fill their screens and
  tab bars drop to the bottom. A designer who adjusted a design by hand to
  compensate may need to undo that adjustment.
- **Benchmark numbers move.** The checks and the judge look at the
  renderer's output, and generated app screens use Grow. Re-run the
  benchmark on a test copy before quoting any number from before this
  change.
- **In a row, a growing child now also stretches to the row's height** when
  the row does not set `alignItems`, because its wrapper is a flex
  container. That is what a flex item does. A row with
  `alignItems: "center"` is unaffected. Cases 16 and 17 pin both.
- **Shrink is still ignored.** `flexShrink` on a node has the same cause.
  It matters less: a wrapper already refuses to shrink below its content,
  so a fixed-size child with Shrink 0 behaves correctly today, and the
  component library's four uses of `flexShrink: 0` are of that kind. Text
  with Shrink 0 still wraps. Carrying `flexShrink` on the wrapper is a
  small follow-up in `childWrapperStyle`.
- **Why not a simpler fix.** Removing the wrapper, or giving it
  `display: contents`, would make every child the real flex item. That is
  the cleanest model, and it would change the layout of every design
  already saved: widths set to "fill" would resolve against a different
  box, and the lift above a cover image needs the wrapper. This plan
  changes only nodes that ask to grow.
- **Grow edited on a mobile artboard.** The edit is stored in
  `responsiveOverrides.mobile`. The canvas merges overrides before drawing,
  so the wrapper there follows the mobile value. The export does not: it
  decides the wrapper from the base style, and its override class cannot
  beat an inline style anyway (finding G-14). Until G-14 is fixed, Grow
  changed on a mobile artboard shows on the canvas and not in exported or
  published HTML. Before this plan both ignored Grow, so they agreed by
  accident.
- **What growing does to leaf nodes.** These follow from how browsers lay
  out a growing flex item, and a designer will see them: a growing button
  in a column becomes full width and tall; a growing image with no
  `objectFit` stretches in exported HTML (the canvas draws images with a
  default of cover, so the box matches and the pixels do not); a growing
  divider becomes a tall box; and resizing a growing node along the
  direction it grows in looks as if nothing happened.
- **Pages already published** are stored HTML. They keep their old layout
  until they are published again.
- **Plan 023 (the HTML import spike)** tells its converter not to rely on
  Grow and to use grid tracks. Once this plan has landed, a converter can
  use `flexGrow` for a child that takes the rest of a row.
- Reviewer: confirm both renderers call `childWrapperStyle`, and that the
  parity proof ran in Chromium and did not skip.
