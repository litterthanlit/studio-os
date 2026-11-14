# Plan 023 (M2A task A.4, design spike): Measure whether agent-written HTML can become an editable design, and decide go or kill

> **Executor instructions**: This is a design spike, not a feature build. Its
> output is a written spec, an offline prototype and a table of
> measurements, ending in a go or kill decision. It must not change any
> product behaviour. Follow the steps in order, run every verification
> command, and stop at the STOP conditions. When done, update the status
> row for this plan in `plans/README.md`, unless a reviewer dispatched you
> and told you they maintain the index.
>
> **Timebox**: two working days. If the Tier A gate in Step 6 is not met by
> then, that is the result. Write it down and stop. Do not keep tuning.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- lib/render/render.ts lib/render/browser.ts lib/canvas/design-node-to-html.ts lib/canvas/design-style-to-css.ts lib/canvas/design-node.ts lib/canvas/design-tree-validator.ts lib/canvas/node-content-style.ts`
> These files are read, not modified. `lib/render/browser.ts` and
> `lib/render/render.ts` change when plan 016 lands (it adds
> `lockDownPage`); that is expected and wanted. If any other file changed,
> re-read it and use the live code.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW (no product code changes)
- **Depends on**: plans/016-lock-down-rendering-of-agent-content.md is strongly recommended first, so the spike measures under the real renderer lockdown. The spike runs without it and records that it did.
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Coding agents are fluent in HTML and CSS. They are not fluent in Studio OS's
own design format, which they have never seen. Milestone M2A task A.4 asks
whether an agent can hand Studio OS plain HTML and get back a design the
designer can edit on the canvas: real auto-layout frames, text, images and
buttons, not a screenshot and not a pile of absolutely positioned boxes.

That is worth building only if three things hold: the imported design
looks like the HTML, nothing is lost without the agent being told, and the
result is a tree a designer would want to edit. The master plan gives this
task a kill criterion: "if the spike misses the fidelity threshold, keep
JSON only". This spike measures all three, against thresholds fixed in this
plan before any measurement, and ends with one of three decisions.

## What is already known

Before writing this plan, the advisor ran a short probe. It is evidence to
start from, not a result to rely on. It ran in a scratch folder with
Playwright's Chromium and system fonts, using a copy of this repository's
real `designNodeToHTML`, on 2026-11-14. It did not use this repository's
renderer, the validator, or the lockdown from plan 016.

The probe converted four HTML pages with the first-cut converter in Step 2,
re-rendered the result, and compared.

| Fixture | Pixels differing, tolerance 48 | Pixels differing, tolerance 16 | Node boxes within 2 px | Wrapper frames added | What was lost |
|---|---|---|---|---|---|
| hero | 0.00% | 0.00% | 9 of 9 | 5 of 14 nodes | nothing |
| cards | 0.00% | 0.00% | 22 of 22 | 8 of 30 | nothing |
| dashboard | 0.17% | 0.72% | 28 of 30 | 1 of 31 | 3 one-sided borders, 3 bold words inside a line |
| landing | 0.87% | 1.28% | 28 of 31 | 13 of 44 | 5 one-sided borders, a gradient, an absolutely placed badge, an italic word |

What the probe showed:

1. **Layout converts well.** A converter of about 260 lines places almost
   every box within 2 px.
2. **The pixel number hides real losses.** The landing page lost its
   gradient, every hairline separator, a badge and an italic word, and
   still scored 0.87%, under the 2% threshold the renderer's own parity
   proof uses. A hairline in `#EFEFEC` on white differs by less than the
   tolerance of 48 per channel, so that metric cannot see it. This spike
   therefore does not use pixel share alone.
3. **The losses come from the design format, not from the converter.** The
   format has one border width for all four sides, one style per text
   node, and no margins.
4. **The tree gets worse, not flatter.** Because the format has no margin
   and no per-child alignment, the converter adds wrapper frames. On the
   landing page 13 of 44 nodes are wrappers and the tree is 8 deep where
   the HTML was 6. Task A.4's gate says "wrapper depth is bounded".
5. **`flexGrow` does nothing in rendered designs today.** See "Current
   state". The converter has to turn children that share a row into grid
   tracks.

## Current state

Line numbers are for commit `25127c3`.

- **The renderer can load any HTML and measure it**
  (`lib/render/render.ts`, `renderDocument`, from line 77): it opens a page in
  headless Chromium with a fixed timezone, locale and reduced motion, calls
  `page.setContent(args.html, { waitUntil: "networkidle0", timeout: 20_000 })`,
  runs an in-page script that measures every `[data-node-id]` element, and
  takes a PNG. `renderDesignTree(tree, viewport)` (from line 180) does that
  for a design tree and returns `nodes[id].box` for every node.

- **In-page code must be a string, not a function**
  (`lib/render/render.ts:128-133`):

  ```ts
  /**
   * Runs inside the page: boxes and computed metrics for every `[data-node-id]` element.
   * A string, not a function: transpilers add helpers (e.g. `__name`) to functions that do
   * not exist inside the page.
   */
  const MEASURE_IN_PAGE = `(() => {
  ```

- **The browser launcher** is `launchRenderBrowser()`
  (`lib/render/browser.ts:57-81`). After plan 016, the same file exports
  `lockDownPage(page, policy)`, which turns page JavaScript off and blocks
  every request except fonts, font stylesheets and images from public
  `https` addresses.

- **How a design tree becomes HTML**
  (`lib/canvas/design-node-to-html.ts:139-285`, `renderNode`). Two facts
  matter for a converter:
  - Every child of a frame is put inside a plain wrapper element:

    ```ts
    // lib/canvas/design-node-to-html.ts:207-213
    // Every child sits in its own block wrapper, as on the canvas (ComposeDocumentViewV6):
    // the wrapper is the flex/grid item, so exported layout matches what the designer saw.
    // Over a cover image the wrapper also lifts the child above it.
    const childWrapper = hasCover
      ? `<div style="${serializeInlineStyle({ position: "relative", zIndex: 1 })}">`
      : "<div>";
    ```

    The wrapper is the flex or grid item. The child's own `flexGrow`
    lands on the element inside the wrapper, where it has no effect. The
    advisor measured this with the mobile example from the generation
    prompt (`lib/canvas/design-tree-prompt.ts:432`): a screen 812 px tall,
    a body with `flexGrow: 1`, and a tab bar. The body rendered 79 px tall
    and the tab bar's top edge was at 163 px, not at the bottom of the
    screen. The canvas wraps children the same way
    (`app/canvas-v1/components/ComposeDocumentViewV6.tsx:696-718`). That is
    a product bug, recorded in `plans/README.md` as finding G-10. It is not
    this spike's to fix, but the converter must not rely on `flexGrow`.
  - A text node is one `<p>` (or `<a>`) with one style
    (`lib/canvas/design-node-to-html.ts:224-248`). Its text block gets a
    minimum height of font size times line height, with line height
    defaulting to 1.4 (`lib/canvas/node-content-style.ts:7-20`). A
    converter must therefore always set `lineHeight`, or single lines
    come out taller than in the HTML.

- **What the design format can express**
  (`lib/canvas/design-node.ts:160-237`, `DesignNodeStyle`, and
  `lib/canvas/design-style-to-css.ts:9-205`):
  - layout: `display` flex or grid, `flexDirection`, `gap` (one number or
    `"row column"`), `flexWrap`, `alignItems`, `justifyContent` (no
    `space-around` or `space-evenly`), `gridTemplate`, `padding` per side;
  - size: `width` and `height` as a number, `"hug"` or `"fill"`,
    `minWidth`, `maxWidth`, `minHeight`, `aspectRatio`;
  - position: `position: "absolute"` with `x` and `y` from the top left;
  - type: `fontFamily`, `fontSize`, `fontWeight`, `lineHeight` (a
    multiplier), `letterSpacing` (in em: the renderer writes
    `${style.letterSpacing}em`), `fontStyle`, `textDecoration`,
    `textAlign`;
  - visual: `background`, `gradient` (linear or radial with stops),
    `foreground`, `borderColor` and `borderWidth` (one width for all
    sides), `borderRadius`, `opacity`, `shadow`, `overflow`, `objectFit`.

  It cannot express: margins, a border on one side only, different styles
  inside one run of text, `align-self`, `flex-basis`, `order`, or an
  absolute position from the right or bottom edge.

- **The validator** (`lib/canvas/design-tree-validator.ts`,
  `validateAndNormalizeDesignTree`) is what every tree passes before it
  reaches the canvas. It accepts grid tracks in `fr`, `px` and `%`
  (lines 22-38) and removes a `gridTemplate` it does not accept, together
  with `display` (lines 115-123). The spike must run the validator on
  every converted tree before re-rendering, as the product would.

- **An existing pixel comparison** to reuse
  (`scripts/render-parity-proof.ts:141-164`, `pixels` and `diffShare`): it
  decodes two PNGs with `sharp` and returns the share of pixels where any
  channel differs by more than `CHANNEL_TOLERANCE` (48), counting a size
  mismatch as differing. The same file shows how to find Chromium and skip
  cleanly without one (`chromiumAvailable`, lines 186-199).

- **Tailwind.** The repository uses Tailwind 4 (`package.json`:
  `"tailwindcss": "^4"`, `"@tailwindcss/postcss": "^4"`). Agents often
  write utility classes and load Tailwind with a `<script>` tag. With page
  JavaScript off, that tag does nothing.

- **Time limits.** The MCP endpoint allows 60 seconds per request
  (`app/api/mcp/route.ts:11`, `maxDuration = 60`).

- **Where spikes live.** Plan 007 put its prototype under `scripts/spikes/`
  and its spec under `docs/superpowers/specs/`. Spike scripts are not
  registered as proofs.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Spike script | `npx tsx scripts/spikes/html-import-spike.ts` | prints the measurements table, exit 0 |
| Renderer proof | `npm run proof:render-parity` | exit 0, with no `SKIP` line |
| Docs gate | `npm run proof:session-continuity` | exit 0 |

The spike needs a Chromium binary. If `npm run proof:render-parity` prints
`SKIP`, set `PUPPETEER_EXECUTABLE_PATH` to a Chromium or Chrome binary
first. Without one, STOP.

## Scope

**In scope** (the only files you should create or modify):
- `scripts/spikes/html-import-spike.ts` (create)
- `scripts/spikes/html-import/extract-in-page.txt` (create)
- `scripts/spikes/html-import/fixtures/*.html` (create)
- `docs/superpowers/specs/2026-11-14-html-import.md` (create)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch):
- Everything under `lib/`, `app/`, `convex/` and `extensions/`. No new MCP
  tool, no new route, no change to the renderer, the validator or the
  design format. The spike only imports from `lib/`.
- `package.json` and the lockfile. No new dependency. The spike script is
  run directly with `npx tsx` and is not registered as a proof.
- Fixing the `flexGrow` rendering bug (finding G-10).
- Any live model call. The spike runs offline. Fixture pages are written
  by hand.
- Writing images into the repository. Screenshots go to a folder under the
  system's temporary directory.

## Git workflow

- Branch: `advisor/023-spike-html-import`, from `main`.
- One commit: `docs(spec): HTML import, with an offline prototype, measurements and a go or kill decision`.
- Do NOT push or open a pull request unless the operator instructed it.

## The thresholds, fixed before measuring

Do not change these after you see numbers. If you think one is wrong, say
so in the spec and report the result against the number written here.

**Metrics**, per fixture:

- **Box agreement**: the share of converted nodes (wrappers excluded) whose
  box in the re-rendered design is within 2 px of the original element's
  box, in position relative to the root and in size.
- **Strict pixel share**: `diffShare` with a channel tolerance of 16.
- **Loss list**: every visual feature the converter could not carry over,
  one entry each, with the element it was on.
- **Silent loss**: a difference a person can see that is not on the loss
  list. Found by looking at the two images side by side. Record a yes or
  no per fixture and what it was.
- **Wrapper share**: wrapper frames the converter added, divided by all
  nodes in the tree.
- **Depth**: the deepest node in the tree, and the deepest element in the
  HTML under the root.
- **Time**: milliseconds for loading the HTML and converting it, and
  separately for the check render.

**Tiers and gates:**

| Tier | What the fixtures are | Gate, per fixture |
|---|---|---|
| A, the authoring subset | HTML written the way the brief would ask an agent to write it: flex and grid with `gap` and `padding`, no margins, borders on all sides or none, one style per text element | box agreement 100%; strict pixel share at most 0.5%; loss list empty; no silent loss; wrapper share 0; depth at most the HTML's depth |
| B, ordinary HTML | HTML as agents write it unprompted: margins, `max-width` with auto margins, one-sided borders, bold or italic words, gradients, an absolutely placed badge, lists | box agreement at least 95%; strict pixel share at most 2%; no silent loss (everything lost is on the loss list); wrapper share at most 35% |
| C, out of range | pages the import should refuse or degrade: a script that builds the page, a remote stylesheet, an iframe, a meta refresh, a form with inputs, a table, an inline SVG chart | does not crash; finishes in 20 seconds; no network request other than fonts and images leaves the browser; every dropped element is on the loss list |

**Speed gate**: with one browser already running, converting any Tier A or
Tier B fixture takes at most 10 seconds, and conversion plus the check
render takes at most 20 seconds.

**Decision rule:**

- **GO**: every Tier A fixture passes, at least 5 of 6 Tier B fixtures
  pass, Tier C passes, and the speed gate holds.
- **GO, authoring subset only**: Tier A, Tier C and the speed gate pass and
  Tier B does not. HTML import ships for the subset the brief describes,
  and everything else is returned on the loss list.
- **KILL**: a Tier A fixture fails at the end of the timebox, or Tier C
  shows a request leaving the browser that the lockdown should have
  stopped, or the speed gate fails by more than a factor of two. Keep JSON
  only. The spec then describes the alternative the master plan names:
  validation errors precise enough for an agent to correct its own tree.

## Steps

### Step 1: Read the code paths

Read in full: `lib/render/render.ts`, `lib/render/browser.ts`,
`lib/canvas/design-node-to-html.ts`, `lib/canvas/design-style-to-css.ts`,
`lib/canvas/node-content-style.ts`, the `DesignNodeStyle` type in
`lib/canvas/design-node.ts`, and `scripts/render-parity-proof.ts`.

**Verify**: you can state, with `file:line`, why a child's `flexGrow` has
no effect, and what minimum height a text node gets.

### Step 2: Put the starting converter in place

Create `scripts/spikes/html-import/extract-in-page.txt` with exactly this
content. It is a `.txt` file on purpose: it runs inside the browser page,
it is read as text and passed to `page.evaluate`, and it must not go
through the TypeScript compiler or the linter.

This is the probe's converter. It is where to start, not the answer. It
drops absolutely positioned elements, gradients and inline SVG, and it has
no upper limit on anything.

```js
// First-cut HTML -> DesignNode extractor. Runs INSIDE the page. Probe quality, not product quality.
// Returns { tree, stats }.
(function extractDesignTree(rootSelector) {
  const root = document.querySelector(rootSelector) || document.body;
  let counter = 0;
  const stats = { nodes: 0, maxDepth: 0, wrappers: 0, unequalGaps: 0, richText: 0, dropped: [] };
  const nid = (prefix) => `${prefix}-${++counter}`;
  const num = (value) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const near = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance;
  const transparent = (color) => !color || color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height, r: r.right + window.scrollX, b: r.bottom + window.scrollY };
  };
  const visible = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && (r.width > 0 || r.height > 0);
  };
  const INLINE_TAGS = new Set(["SPAN", "A", "B", "STRONG", "I", "EM", "SMALL", "CODE", "BR", "U", "MARK", "SUB", "SUP", "LABEL"]);
  const isTextLeaf = (el) =>
    el.textContent.trim().length > 0 &&
    Array.from(el.querySelectorAll("*")).every((d) => INLINE_TAGS.has(d.tagName) && getComputedStyle(d).display.startsWith("inline"));
  const looksLikeButton = (el, s) =>
    el.tagName === "BUTTON" || el.getAttribute("role") === "button" || (el.tagName === "A" && !transparent(s.backgroundColor) && num(s.paddingLeft) > 0);

  function normalLineHeight(el) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;line-height:normal;padding:0;border:0;margin:0";
    probe.textContent = "Xg";
    el.appendChild(probe);
    const height = probe.getBoundingClientRect().height;
    el.removeChild(probe);
    return height;
  }

  function typography(el, s) {
    const fontSize = num(s.fontSize);
    const out = {
      fontFamily: s.fontFamily.split(",")[0].trim().replace(/["']/g, ""),
      fontSize,
      fontWeight: Number(s.fontWeight) || 400,
      foreground: s.color,
    };
    const lineHeightPx = s.lineHeight === "normal" ? normalLineHeight(el) : num(s.lineHeight);
    out.lineHeight = Math.round((lineHeightPx / fontSize) * 1000) / 1000;
    if (s.letterSpacing !== "normal") out.letterSpacing = Math.round((num(s.letterSpacing) / fontSize) * 1000) / 1000;
    if (["center", "right", "justify"].includes(s.textAlign)) out.textAlign = s.textAlign;
    if (s.textDecorationLine.includes("underline")) out.textDecoration = "underline";
    if (s.fontStyle === "italic") out.fontStyle = "italic";
    return out;
  }

  function visual(el, s, style) {
    if (!transparent(s.backgroundColor)) style.background = s.backgroundColor;
    if (s.backgroundImage && s.backgroundImage !== "none") stats.dropped.push(`background-image on <${el.tagName.toLowerCase()}>`);
    const widths = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(num);
    if (widths.some((w) => w > 0)) {
      if (widths.every((w) => w === widths[0])) {
        style.borderWidth = widths[0];
        style.borderColor = s.borderTopColor;
      } else {
        stats.dropped.push(`per-side border on <${el.tagName.toLowerCase()}>`);
      }
    }
    const radii = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(num);
    if (radii.some((r) => r > 0)) style.borderRadius = radii.every((r) => r === radii[0]) ? radii[0] : radii.join(" ");
    if (s.boxShadow !== "none") style.shadow = s.boxShadow;
    if (s.opacity !== "1") style.opacity = num(s.opacity);
    if (s.overflow === "hidden") style.overflow = "hidden";
  }

  const paddingOf = (s) => ({ top: num(s.paddingTop), right: num(s.paddingRight), bottom: num(s.paddingBottom), left: num(s.paddingLeft) });
  const hasPadding = (p) => p.top || p.right || p.bottom || p.left;

  function textNode(el, s) {
    const style = typography(el, s);
    visual(el, s, style);
    const padding = paddingOf(s);
    if (hasPadding(padding)) style.padding = padding;
    if (el.querySelector("*:not(br)")) stats.richText += 1;
    const text = el.innerText.replace(/\s+\n/g, "\n").trim();
    if (looksLikeButton(el, s)) {
      const content = { text };
      if (el.tagName === "A" && el.getAttribute("href")) content.href = el.getAttribute("href");
      return { id: nid("button"), type: "button", name: text.slice(0, 24) || "Button", style, content };
    }
    const content = { text };
    if (el.tagName === "A" && el.getAttribute("href")) content.href = el.getAttribute("href");
    return { id: nid("text"), type: "text", name: text.slice(0, 24) || "Text", style, content };
  }

  function wrap(child, style) {
    stats.wrappers += 1;
    return { id: nid("wrap"), type: "frame", name: "Wrapper", style: { display: "flex", flexDirection: "column", ...style }, children: [child] };
  }

  const boxes = {};
  function convert(el, depth) {
    const result = convertInner(el, depth);
    if (result) boxes[result.node.id] = { x: result.box.x, y: result.box.y, w: result.box.w, h: result.box.h };
    return result;
  }
  function convertInner(el, depth) {
    stats.nodes += 1;
    stats.maxDepth = Math.max(stats.maxDepth, depth);
    const s = getComputedStyle(el);
    const box = rect(el);

    if (el.tagName === "IMG") {
      const style = { width: num(box.w), height: num(box.h) };
      if (["cover", "contain", "fill"].includes(s.objectFit)) style.objectFit = s.objectFit;
      visual(el, s, style);
      return { node: { id: nid("image"), type: "image", name: el.getAttribute("alt") || "Image", style, content: { src: el.currentSrc || el.getAttribute("src") || "", alt: el.getAttribute("alt") || "" } }, box };
    }
    if (el.tagName === "HR") {
      const style = { borderColor: s.borderTopColor, borderWidth: num(s.borderTopWidth) || 1 };
      return { node: { id: nid("divider"), type: "divider", name: "Divider", style, content: {} }, box };
    }
    if (el.tagName === "svg" || el.tagName === "SVG") {
      stats.dropped.push("inline svg");
      return null;
    }
    if (isTextLeaf(el)) return { node: textNode(el, s), box };

    // ── frame ──
    const style = {};
    visual(el, s, style);
    const padding = paddingOf(s);
    const border = { top: num(s.borderTopWidth), right: num(s.borderRightWidth), bottom: num(s.borderBottomWidth), left: num(s.borderLeftWidth) };
    const content = {
      x: box.x + border.left + padding.left,
      r: box.r - border.right - padding.right,
      y: box.y + border.top + padding.top,
      b: box.b - border.bottom - padding.bottom,
    };
    content.w = content.r - content.x;

    const kids = [];
    for (const child of Array.from(el.children)) {
      if (!visible(child)) continue;
      const cs = getComputedStyle(child);
      if (cs.position === "absolute" || cs.position === "fixed") {
        stats.dropped.push("absolutely positioned element");
        continue;
      }
      const converted = convert(child, depth + 1);
      if (converted) kids.push({ ...converted, style: cs });
    }
    const looseText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    if (looseText) stats.dropped.push("text mixed with block children");

    const isGrid = s.display.includes("grid");
    const isFlex = s.display.includes("flex");
    const isRow = isFlex && s.flexDirection.startsWith("row");

    if (isGrid) {
      const tracks = s.gridTemplateColumns.split(/\s+/).map(num).filter((n) => n > 0);
      style.display = "grid";
      if (tracks.length > 0) {
        const smallest = Math.min(...tracks);
        const ratios = tracks.map((t) => Math.round((t / smallest) * 4) / 4);
        style.gridTemplate = ratios.every((r) => r === 1) ? `repeat(${ratios.length}, 1fr)` : ratios.map((r) => `${r}fr`).join(" ");
      }
      const rowGap = num(s.rowGap);
      const columnGap = num(s.columnGap);
      style.gap = rowGap === columnGap ? rowGap : `${rowGap} ${columnGap}`;
      if (["center", "flex-end", "end", "start", "flex-start"].includes(s.alignItems)) style.alignItems = s.alignItems.replace(/^(start|end)$/, "flex-$1");
      for (const kid of kids) if (kid.node.type === "frame") kid.node.style.width = "fill";
      style.children = undefined;
    } else if (isRow) {
      style.display = "flex";
      style.flexDirection = "row";
      if (s.flexWrap === "wrap") style.flexWrap = "wrap";
      const justify = { center: "center", "flex-end": "flex-end", end: "flex-end", "space-between": "space-between", "space-around": "space-between", "space-evenly": "space-between" }[s.justifyContent];
      if (justify) style.justifyContent = justify;
      const align = { center: "center", "flex-end": "flex-end", end: "flex-end", "flex-start": "flex-start", start: "flex-start", baseline: "baseline", stretch: "stretch", normal: "stretch" }[s.alignItems];
      if (align) style.alignItems = align;
      const gaps = kids.slice(1).map((kid, index) => kid.box.x - kids[index].box.r);
      const computedGap = num(s.columnGap);
      // Children that share the row's free space cannot be expressed with flexGrow in this model
      // (every child sits in a plain wrapper div). If the children fill the row, use a grid of ratios.
      const used = kids.reduce((sum, kid) => sum + kid.box.w, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
      const anyGrows = kids.some((kid) => num(kid.style.flexGrow) > 0);
      if (kids.length > 1 && anyGrows && near(used, content.w, 2) && !justify) {
        const fixed = kids.map((kid) => num(kid.style.flexGrow) === 0);
        style.display = "grid";
        delete style.flexDirection;
        style.gridTemplate = kids.every((kid, i) => !fixed[i] && near(kid.box.w, kids[0].box.w, 1))
          ? `repeat(${kids.length}, 1fr)`
          : kids.map((kid, i) => (fixed[i] ? `${num(kid.box.w)}px` : `${Math.round((kid.box.w / Math.min(...kids.filter((_, j) => !fixed[j]).map((k) => k.box.w))) * 4) / 4}fr`)).join(" ");
        style.gap = gaps.length && gaps.every((gap) => near(gap, gaps[0], 0.75)) ? num(gaps[0]) : computedGap;
        for (const kid of kids) if (kid.node.type === "frame") kid.node.style.width = "fill";
      } else {
        if (justify) style.gap = computedGap;
        else if (gaps.length && gaps.every((gap) => near(gap, gaps[0], 0.75))) style.gap = num(gaps[0]);
        else if (gaps.length) {
          stats.unequalGaps += 1;
          style.gap = 0;
          kids.forEach((kid, index) => {
            if (index > 0 && gaps[index - 1] > 0.5) kid.node = wrap(kid.node, { padding: { left: num(gaps[index - 1]) } });
          });
        }
        for (const kid of kids) if (kid.node.type === "frame" && kid.node.style.width == null) kid.node.style.width = num(kid.box.w);
      }
    } else {
      // Block flow and flex columns both become a flex column. Margins become gap or padding.
      style.display = "flex";
      style.flexDirection = "column";
      const justify = isFlex ? { center: "center", "flex-end": "flex-end", "space-between": "space-between" }[s.justifyContent] : undefined;
      if (justify) style.justifyContent = justify;
      const gaps = kids.slice(1).map((kid, index) => kid.box.y - kids[index].box.b);
      if (justify) style.gap = num(s.rowGap);
      else if (gaps.length && gaps.every((gap) => near(gap, gaps[0], 0.75))) style.gap = num(Math.max(0, gaps[0]));
      else if (gaps.length) {
        stats.unequalGaps += 1;
        style.gap = 0;
        kids.forEach((kid, index) => {
          if (index > 0 && gaps[index - 1] > 0.5) kid.node = wrap(kid.node, { padding: { top: num(gaps[index - 1]) }, width: "fill" });
        });
      }
      // Margins of the first and last child sit inside the parent as extra padding.
      if (kids.length && !justify) {
        padding.top = num(padding.top + Math.max(0, kids[0].box.y - content.y));
        padding.bottom = num(padding.bottom + Math.max(0, content.b - kids[kids.length - 1].box.b));
      }
      // Cross axis: full width, centred, or narrower.
      const alignFromFlex = isFlex ? { center: "center", "flex-end": "flex-end", "flex-start": "flex-start" }[s.alignItems] : undefined;
      if (alignFromFlex) style.alignItems = alignFromFlex;
      for (const kid of kids) {
        const left = kid.box.x - content.x;
        const right = content.r - kid.box.r;
        const inner = kid.node.type === "frame" && kid.node.name === "Wrapper" ? kid.node.children[0] : kid.node;
        if (near(left, 0) && near(right, 0)) {
          if (inner.type === "frame") inner.style.width = "fill";
        } else if (near(left, right, 1.5) && left > 1 && !alignFromFlex) {
          // Centred with auto margins: a full-width wrapper that centres it.
          if (inner.type !== "button") inner.style.width = num(kid.box.w);
          kid.node = wrap(kid.node, { alignItems: "center", width: "fill" });
        } else if (near(left, 0) && right > 1 && !alignFromFlex) {
          if (inner.type === "frame" || inner.type === "text") inner.style.width = num(kid.box.w);
        } else if (!alignFromFlex) {
          if (inner.type !== "button") inner.style.width = num(kid.box.w);
          kid.node = wrap(kid.node, { padding: { left: num(Math.max(0, left)) }, width: "fill" });
        }
      }
    }

    if (hasPadding(padding)) style.padding = padding;
    if (kids.length === 0) style.height = num(box.h);
    else if (s.minHeight !== "0px" && s.minHeight !== "auto") style.minHeight = num(s.minHeight);
    delete style.children;
    const name = el.id || el.tagName.toLowerCase();
    return { node: { id: nid("frame"), type: "frame", name, style, children: kids.map((kid) => kid.node) }, box };
  }

  const converted = convert(root, 1);
  converted.node.style.width = num(converted.box.w);
  return { tree: converted.node, stats, boxes };
})
```

It is called as `(<the file's text>)("#root")` and returns
`{ tree, stats, boxes }`: the design tree, counters and a loss list, and
the original box of every converted node keyed by node id.

**Verify**: the file exists and
`grep -c "function convertInner" scripts/spikes/html-import/extract-in-page.txt`
prints `1`.

### Step 3: Write the fixtures

Create `scripts/spikes/html-import/fixtures/`. Every fixture is one HTML
file whose design sits inside `<div id="root">`. Use
`font-family: Arial, sans-serif` unless the fixture is about fonts, so the
result does not depend on the network.

**Tier B** (6 files). Four are the probe's pages. Create them exactly:

`b-hero.html`:

```html
<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
<div id="root" style="background:#F4F1EA;padding:96px 0">
  <div style="max-width:960px;margin:0 auto;padding:0 32px">
    <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:#6B6B6B">Independent architecture</div>
    <h1 style="font-size:72px;line-height:1.05;font-weight:400;color:#1A1A1A;margin:24px 0 0">Space made with intention.</h1>
    <p style="font-size:18px;line-height:1.5;color:#4A4A4A;max-width:560px;margin:24px 0 40px">We design homes, studios and civic spaces for people who value quiet and craft.</p>
    <div style="display:flex;gap:12px;align-items:center">
      <a href="#work" style="background:#1A1A1A;color:#fff;padding:14px 22px;border-radius:4px;font-size:15px;text-decoration:none">See the work</a>
      <a href="#notes" style="color:#1A1A1A;font-size:15px">Studio notes</a>
    </div>
    <hr style="border:none;border-top:1px solid #D9D4C7;margin:64px 0 0">
  </div>
</div></body></html>
```

`b-cards.html`:

```html
<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
<div id="root" style="background:#FAFAF8;padding:64px">
  <h2 style="font-size:32px;line-height:1.2;margin:0 0 8px;color:#1A1A1A">Selected projects</h2>
  <p style="font-size:15px;line-height:1.5;color:#6B6B6B;margin:0 0 32px">Three recent commissions.</p>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px">
    <div style="background:#fff;border:1px solid #E5E5E0;border-radius:6px;overflow:hidden">
      <div style="height:180px;background:#D1E4FC"></div>
      <div style="padding:20px">
        <h3 style="font-size:18px;line-height:1.3;margin:0 0 6px;color:#1A1A1A">Harbour House</h3>
        <p style="font-size:14px;line-height:1.5;color:#6B6B6B;margin:0 0 16px">A timber home on a narrow coastal plot.</p>
        <a href="#" style="font-size:14px;color:#4B57DB;text-decoration:none">Read more</a>
      </div>
    </div>
    <div style="background:#fff;border:1px solid #E5E5E0;border-radius:6px;overflow:hidden">
      <div style="height:180px;background:#EDF1FE"></div>
      <div style="padding:20px">
        <h3 style="font-size:18px;line-height:1.3;margin:0 0 6px;color:#1A1A1A">Print Studio</h3>
        <p style="font-size:14px;line-height:1.5;color:#6B6B6B;margin:0 0 16px">A converted warehouse for a small press, with daylight from above.</p>
        <a href="#" style="font-size:14px;color:#4B57DB;text-decoration:none">Read more</a>
      </div>
    </div>
    <div style="background:#fff;border:1px solid #E5E5E0;border-radius:6px;overflow:hidden">
      <div style="height:180px;background:#F5F5F0"></div>
      <div style="padding:20px">
        <h3 style="font-size:18px;line-height:1.3;margin:0 0 6px;color:#1A1A1A">Civic Library</h3>
        <p style="font-size:14px;line-height:1.5;color:#6B6B6B;margin:0 0 16px">Reading rooms around a planted court.</p>
        <a href="#" style="font-size:14px;color:#4B57DB;text-decoration:none">Read more</a>
      </div>
    </div>
  </div>
</div></body></html>
```

`b-dashboard.html`:

```html
<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
<div id="root" style="display:flex;background:#FAFAF8;min-height:720px">
  <div style="width:240px;background:#fff;border-right:1px solid #EFEFEC;padding:24px 16px">
    <div style="font-size:14px;font-weight:700;color:#1A1A1A;margin-bottom:24px">Ledger</div>
    <div style="font-size:14px;color:#1A1A1A;padding:8px 12px;background:#EDF1FE;border-radius:4px">Billing</div>
    <div style="font-size:14px;color:#6B6B6B;padding:8px 12px">Invoices</div>
    <div style="font-size:14px;color:#6B6B6B;padding:8px 12px">Settings</div>
  </div>
  <div style="flex:1;padding:32px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:24px">
      <h1 style="font-size:24px;line-height:1.2;margin:0;color:#1A1A1A">Billing</h1>
      <button style="background:#4B57DB;color:#fff;border:none;border-radius:4px;padding:10px 16px;font-size:14px;font-family:Arial,sans-serif">New invoice</button>
    </div>
    <div style="display:flex;gap:16px;margin-bottom:24px">
      <div style="flex:1;background:#fff;border:1px solid #E5E5E0;border-radius:6px;padding:20px"><div style="font-size:12px;color:#6B6B6B;margin-bottom:6px">Revenue</div><div style="font-size:28px;font-weight:600;color:#1A1A1A">$48,200</div></div>
      <div style="flex:1;background:#fff;border:1px solid #E5E5E0;border-radius:6px;padding:20px"><div style="font-size:12px;color:#6B6B6B;margin-bottom:6px">Outstanding</div><div style="font-size:28px;font-weight:600;color:#1A1A1A">$6,140</div></div>
      <div style="flex:1;background:#fff;border:1px solid #E5E5E0;border-radius:6px;padding:20px"><div style="font-size:12px;color:#6B6B6B;margin-bottom:6px">Customers</div><div style="font-size:28px;font-weight:600;color:#1A1A1A">312</div></div>
    </div>
    <div style="background:#fff;border:1px solid #E5E5E0;border-radius:6px">
      <div style="display:flex;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #EFEFEC"><span style="font-size:14px;color:#1A1A1A">Northwind Ltd</span><span style="font-size:14px;color:#6B6B6B">$1,200 <b>paid</b></span></div>
      <div style="display:flex;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #EFEFEC"><span style="font-size:14px;color:#1A1A1A">Atlas Studio</span><span style="font-size:14px;color:#6B6B6B">$840 <b>due</b></span></div>
      <div style="display:flex;justify-content:space-between;padding:14px 20px"><span style="font-size:14px;color:#1A1A1A">Harbour Co</span><span style="font-size:14px;color:#6B6B6B">$2,300 <b>paid</b></span></div>
    </div>
  </div>
</div></body></html>
```

`b-landing.html`:

```html
<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:Arial,sans-serif;color:#1A1A1A}
.wrap{max-width:1100px;margin:0 auto;padding:0 32px}
.nav{display:flex;justify-content:space-between;align-items:center;padding:20px 0;border-bottom:1px solid #EFEFEC}
.links{display:flex;gap:28px;font-size:14px;color:#6B6B6B}
.hero{text-align:center;padding:96px 0 72px;background:linear-gradient(180deg,#EDF1FE 0%,#FAFAF8 100%)}
.badge{display:inline-block;font-size:12px;padding:4px 10px;border:1px solid #D1E4FC;border-radius:4px;color:#4B57DB;background:#fff}
h1{font-size:64px;line-height:1.05;margin:20px auto 16px;max-width:820px;font-weight:700;letter-spacing:-1px}
.lede{font-size:18px;line-height:1.6;color:#6B6B6B;max-width:560px;margin:0 auto 32px}
.cta{display:inline-flex;gap:12px}
.btn{background:#4B57DB;color:#fff;padding:12px 20px;border-radius:4px;font-size:15px;text-decoration:none}
.btn.ghost{background:transparent;color:#1A1A1A;border:1px solid #E5E5E0}
.split{display:flex;gap:48px;align-items:center;padding:72px 0}
.split .copy{flex:1}
.split .shot{flex:1;height:320px;border-radius:6px;background:#D1E4FC;position:relative}
.pin{position:absolute;top:16px;right:16px;background:#1A1A1A;color:#fff;font-size:12px;padding:4px 8px;border-radius:4px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}
.chip{font-size:13px;padding:6px 10px;background:#F5F5F0;border-radius:4px}
ul{margin:16px 0 0;padding:0;list-style:none}
li{font-size:15px;line-height:1.6;padding:8px 0;border-top:1px solid #EFEFEC}
</style></head><body><div id="root" style="background:#FAFAF8">
<div class="wrap"><div class="nav"><strong style="font-size:16px">Studio</strong><div class="links"><span>Work</span><span>Pricing</span><span>Journal</span></div></div></div>
<div class="hero"><div class="wrap">
  <span class="badge">New in 2.0</span>
  <h1>Design with your <em>own</em> agent.</h1>
  <p class="lede">Bring references. Get screens that match your taste, checked before you see them.</p>
  <div class="cta"><a class="btn" href="#">Start free</a><a class="btn ghost" href="#">See how it works</a></div>
</div></div>
<div class="wrap"><div class="split">
  <div class="copy"><h2 style="font-size:32px;line-height:1.2;margin:0 0 12px">References, understood.</h2><p style="font-size:16px;line-height:1.6;color:#6B6B6B;margin:0">Palette, type and grid are measured, not guessed.</p>
    <div class="chips"><span class="chip">Palette</span><span class="chip">Type scale</span><span class="chip">Grid</span><span class="chip">Spacing</span></div>
    <ul><li>Measured from pixels</li><li>Checked for contrast</li><li>Yours to override</li></ul>
  </div>
  <div class="shot"><span class="pin">Live</span></div>
</div></div>
</div></body></html>
```

Write two more yourself:

- `b-pricing.html`: three pricing columns of unequal height in a flex row
  with `align-items: stretch`, a "most popular" column with a thicker
  border and a small badge placed with `position: absolute`, lists of
  features with a top border between items, and one button per column.
- `b-article.html`: a centred article column (`max-width` and
  `margin: 0 auto`), a kicker, a headline, a byline row with a round
  avatar image, three paragraphs with a link and bold words inside the
  text, a block quote with a left border, and a full-width image with a
  caption. Use a `data:` URL for the images (a 1 by 1 PNG is enough,
  stretched with `width` and `height`).

**Tier A** (6 files). Rewrite the six Tier B designs in the authoring
subset, as `a-hero.html` to `a-article.html`. The designs should look the
same as their Tier B twins wherever the subset allows it. The rules of the
subset:

- every container is `display: flex` or `display: grid`, with `gap` and
  `padding`; no `margin` anywhere except `margin: 0` to remove browser
  defaults;
- centring is done with `align-items` or `justify-content` on the parent,
  not with auto margins;
- a border is on all four sides or absent. A separator is its own element
  (an `<hr>` or a 1 px tall `<div>`);
- a text element has one style. No `<b>`, `<em>` or `<span>` inside text;
- children that share a row use `display: grid` with
  `grid-template-columns`, not `flex: 1`;
- no `position: absolute`.

**Tier C** (7 files), each a few lines: `c-script.html` (an empty root and
a `<script>` that fills it), `c-remote-css.html` (a `<link rel="stylesheet">`
to `https://example.com/site.css`), `c-iframe.html`,
`c-meta-refresh.html` (`<meta http-equiv="refresh" content="0;url=https://example.com/">`),
`c-form.html` (labels, inputs, a select and a submit button),
`c-table.html`, `c-svg.html` (an inline SVG bar chart beside a heading).

**Tailwind** (1 file): `t-utility.html`, the `a-hero` design written with
Tailwind utility classes and no `<style>` block. Step 5 uses it.

**Verify**: `ls scripts/spikes/html-import/fixtures | wc -l` prints `20`.

### Step 4: Write the spike script

Create `scripts/spikes/html-import-spike.ts`. It follows
`scripts/render-parity-proof.ts` for finding Chromium, and exits with a
`SKIP` message and code 0 when there is none.

For each fixture, in one browser from `launchRenderBrowser()`:

1. Open a page. Set the viewport to 1440 by 720 at a device scale factor
   of 1, the timezone to UTC, and reduced motion, as `renderDocument` does.
   If `lib/render/browser.ts` exports `lockDownPage`, call
   `lockDownPage(page, "design")` before loading anything, and record
   `lockdown: true` for the run. Otherwise record `lockdown: false`.
2. Record every request the page makes (`page.on("request", ...)`): its URL
   and resource type, and whether it finished or failed.
3. `page.setContent(html, { waitUntil: "networkidle0", timeout: 20_000 })`.
4. Run the converter: `page.evaluate` with the text of
   `extract-in-page.txt` followed by `("#root")`. Time steps 3 and 4
   together.
5. Take a PNG of the `#root` element.
6. Run `validateAndNormalizeDesignTree` on the tree. Record whether it
   succeeded and whether the tree it returned differs from what went in
   (compare the two as JSON). A converter whose output the validator
   changes is a finding.
7. Render the validated tree with `renderDesignTree(tree, { width: 1440, height: 720 })`.
   Time it. Compare each node's box (`nodes[id].box`) with the original
   box from step 4, relative to the root's box in each.
8. Compare the two PNGs with the `diffShare` logic from
   `scripts/render-parity-proof.ts`, at tolerances 16 and 48. Copy the two
   functions into the spike script; do not import a proof script.
9. Count nodes, wrappers (nodes named `Wrapper`) and depth.
10. Write both PNGs to `path.join(os.tmpdir(), "html-import-spike", <fixture>)`
    and print that folder once, so the images can be looked at.

Print one table row per fixture with every metric from "The thresholds",
then a pass or fail per tier gate, then the decision the rule gives. Print
the loss list of each fixture under the table.

For Tier C, also print every request that was not for `data:`, a font, a
font stylesheet or an image, and whether it was blocked.

**Verify**: `npx tsx scripts/spikes/html-import-spike.ts` exits 0 and
prints a row for all 20 fixtures. `npm run typecheck` and `npm run lint`
exit 0.

### Step 5: Improve the converter, inside the timebox

Work on `extract-in-page.txt` until Tier A passes or the timebox ends.
Work in this order, and re-run the spike script after each change:

1. **Tier A to its gate.** With no margins and no one-sided borders, the
   converter should add no wrappers at all. If it does, find out why
   before anything else.
2. **Things the format can express and the probe's converter drops:**
   - `linear-gradient` and `radial-gradient` backgrounds, into `gradient`;
   - absolutely positioned elements, into `position: "absolute"` with `x`
     and `y` measured from the parent's box;
   - `min-height`, `max-width` and `aspect-ratio`;
   - a `<ul>` or `<ol>` as a column of text nodes.
3. **Limits.** Refuse a page with more than 1,500 elements under the root,
   or deeper than 40, with one entry on the loss list. Cap text content at
   5,000 characters per node.
4. **Fewer wrappers on Tier B.** For example, when all but one gap in a
   column are equal, or when a centred child is the only child.
5. **Tailwind.** Find out whether the installed Tailwind 4 can turn a list
   of class names into CSS inside this process, with no config file and no
   page JavaScript. Read the installed package's own exports first
   (`node_modules/tailwindcss/package.json` and
   `node_modules/@tailwindcss/node/package.json`); do not guess the API.
   If it can, have the spike script collect the class names from
   `t-utility.html`, build the CSS, put it in a `<style>` element, and run
   that fixture like the others. Record how long the build takes. If it
   cannot be done in two hours, stop and record that utility classes are
   out for version 1.

Things not to do: do not convert everything to absolute boxes to raise the
box score. Do not add fields to the design tree that `DesignNodeStyle` does
not have. Do not special-case a fixture by name or by text.

**Verify**: after each change, the spike script still exits 0 and prints
all rows.

### Step 6: Look at the images, then decide

Open the two PNGs of every Tier A and Tier B fixture side by side. For
each, write down any difference you can see, and whether it is on the loss
list. A difference that is not on the list is a silent loss and fails the
fixture, whatever the numbers say.

Apply the decision rule from "The thresholds" to the final run. The result
is GO, GO with the authoring subset only, or KILL.

**Verify**: you have a filled table, a silent-loss note per fixture, and
one decision.

### Step 7: Write the spec

Create `docs/superpowers/specs/2026-11-14-html-import.md` with the status
line `Status: Spike result for M2A task A.4 (plans/023). Decision: <GO | GO, authoring subset only | KILL>.`
and these sections. Every number cites the spike script's output. Every
claim about existing code cites `file:line`.

1. **Decision.** One paragraph: the decision and the two or three numbers
   that drove it.
2. **Measurements.** The table, the tier results, whether the lockdown was
   active, the machine the numbers came from, and the Chromium version.
3. **What converts, what is listed as lost, what is refused.** Three lists.
4. **The authoring subset.** The exact rules an agent should follow to get
   a clean import, written so they can go into the design brief (task A.3)
   as they are. Include one short example page.
5. **The contract.** What a build would accept and return: the input (an
   HTML string, a size limit, the breakpoint), where it runs (on the
   server, inside the locked-down renderer), and the result (the tree,
   the loss list, the check render, how far the check render is from the
   original). State whether this is a field on `submit_design` (task A.3)
   or its own tool, and why.
6. **Tree quality.** Wrapper share and depth per fixture, and what a
   designer would see in the layers panel for one Tier B fixture.
7. **Utility classes.** What Step 5 item 5 found.
8. **Security.** What was observed in Tier C: which requests were
   attempted and which were blocked. The limits from Step 5 item 3. That
   the converted tree still passes through the validator and the style
   sanitising from plan 016.
9. **Cost.** Time per import, what a cold start adds if you could measure
   it, and how that fits inside the 60-second MCP limit.
10. **Questions for the owner**, each with the options and a
    recommendation. At least these four:
    - **One-sided borders.** They were the most common loss in the probe
      (separators between rows, a sidebar's edge). Options: add per-side
      border widths to the design format; turn horizontal ones into
      divider nodes; list them as lost.
    - **Styles inside a line of text** (a bold or italic word, a link in a
      sentence). Options: list as lost; split the line into several text
      nodes; extend the format.
    - **Margins.** Options: keep converting them to gap, padding and
      wrappers; add margins to the format; ask agents not to use them.
    - **The `flexGrow` rendering bug** (finding G-10). The converter works
      around it with grid tracks. Should it be fixed in the renderer
      first?
11. **If the decision is KILL**: what the alternative looks like. Name the
    validator messages an agent would need to correct its own tree, with
    two examples of a message as it is today and as it should be.
12. **What a build plan would contain**, as a list of steps with a size
    each, if the decision is a GO.

**Verify**: the file exists with the twelve sections and
`npm run proof:session-continuity` exits 0.

## Test plan

- The spike script is its own check: it must run offline, apart from font
  requests that may fail, and print the measurements.
- No proof is registered. Spike code is not a product gate.
- The side-by-side look in Step 6 is part of the result. Say in the report
  that you did it and what you saw.

## Done criteria

ALL must hold:

- [ ] `npx tsx scripts/spikes/html-import-spike.ts` exits 0 and prints a row for all 20 fixtures, the tier results and a decision
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] The spec exists with the twelve sections, states one decision, and reports every gate against the thresholds written in this plan
- [ ] `git status --short` lists only files under `scripts/spikes/`, the spec, and `plans/README.md`
- [ ] No image file was added to the repository (`git status --short | grep -c "\.png"` prints `0`)
- [ ] `plans/README.md` status row updated, with the decision in it

## STOP conditions

Stop and report back (do not improvise) if:

- No Chromium binary is available.
- The converter cannot run through `page.evaluate` once the lockdown has
  turned page JavaScript off. Report the error. Do not turn JavaScript
  back on.
- A Tier C fixture causes a request to a host that is not a font or image
  host and the request succeeds while `lockdown` is `true`. That is a hole
  in plan 016. Report it at once; it matters more than this spike.
- Reaching a gate needs a change to any file under `lib/`. Describe the
  change in the spec; do not make it.
- You are tempted to register a tool or add a route "to try it". That is
  the build, not the spike.
- You find yourself changing a threshold.

## Maintenance notes

- **The spike script and fixtures go stale** as the renderer and the format
  change. Delete them when the feature is built or rejected. If it is
  built, the fixtures become the basis of `proof:html-import`, the gate the
  master plan names for task A.4.
- **The probe's numbers are not the spike's numbers.** They came from a
  different browser build, without the validator and without the lockdown.
  Expect small differences. A large one is worth a sentence in the spec.
- **Why three tiers.** A single fidelity number would have passed the
  probe's landing page, which lost a gradient and every separator. Tier A
  asks whether a clean import is possible at all. Tier B asks how much of
  ordinary HTML survives. Tier C asks whether the import is safe to expose
  to an agent.
- **If the decision is a GO**, the build depends on plan 016 (the
  lockdown), on task A.3 (`submit_design`, which the import feeds), and on
  the owner's answers in section 10 of the spec.
- Reviewer: check that the thresholds in the spec are the ones in this
  plan, that the silent-loss check was done by eye, and that no fixture is
  special-cased in the converter.
