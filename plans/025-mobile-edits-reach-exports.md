# Plan 025: Mobile edits reach exported and published pages (finding G-14)

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Order (check first)**: plans 016 and 024 edit the same function as this
> plan, and their instructions quote code this plan removes. Look at their
> rows in `plans/README.md`. Each must be DONE or REJECTED. If either is
> TODO or IN PROGRESS, STOP and tell the operator: this plan runs last of
> the three. This plan's steps say what to keep from each.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- lib/canvas/design-node-to-html.ts lib/canvas/responsive-tree.ts lib/canvas/design-style-to-css.ts app/canvas-v1/components/inspector/ExportTab.tsx package.json`
> Changes from plans 016 and 024 in `design-node-to-html.ts` are expected.
> Any other change to an excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (rewrites how the exporter attaches styles; output for designs without mobile edits must not change)
- **Depends on**: plans 016 and 024 must each be DONE or REJECTED first.
- **Category**: bug
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

A designer adjusts a design for mobile: smaller headline, stacked columns,
tighter padding. The canvas shows the result. The exported HTML, the ZIP
and the published page do not: they keep the desktop values.

The cause: a mobile edit is stored as an override on the node. The canvas
merges overrides into the style before drawing. The exporter writes the
desktop style inline on each element and the overrides as a CSS class
inside a media query. A class rule does not override an inline style, so
every override of a property the desktop style also sets is dead.

Measured on 2026-11-14 in headless Chromium, on a test design of 22 nodes
with mobile overrides on 14 of them (font sizes, a row that stacks, widths,
padding, a divider, a button, a cover image, absolute badges):

| At 375 px wide | Nodes drawn as the canvas draws them |
|---|---|
| Today's export | 0 of 22 |
| With this plan's change | 22 of 22, and the two screenshots are identical |

At 1440 px both match. For designs with no mobile overrides, the changed
exporter produced byte-for-byte the same HTML as today's on nine outputs.
The change was built and measured on a scratch copy of the file before
this plan was written. A reviewer then applied the plan word for word and
ran about fifty further override cases. Two were drawn wrong (a value
removed on mobile, and a colour changed under a gradient) and one
malformed value could disable later rules. The code in Step 1 handles all
three, and the proof has a case for each.

There is a second, smaller problem with the same symptom. A mobile artboard
is always shown with its overrides applied, at any zoom. Exported, its
overrides apply only when the page is 375 px wide or less. Opened on a
laptop, the published page of a mobile artboard shows none of the edits
made on it. This plan fixes that too.

## Current state

Line numbers are for commit `25127c3`.

- **Where a mobile edit goes** (`lib/canvas/canvas-reducer.ts:1192-1207`):
  on a mobile artboard, or on a desktop artboard while the editor's
  breakpoint toggle is on mobile, `UPDATE_NODE_STYLE` writes to
  `node.responsiveOverrides.mobile`, not to `node.style`.

- **How the canvas applies it** (`lib/canvas/responsive-tree.ts:18-32`):
  `resolveBreakpointTree(tree, breakpoint)` returns the tree with each
  node's overrides merged over its style. For `"desktop"` it returns the
  tree itself. It keeps the tree's shape: same nodes, same children, same
  order. `app/canvas-v1/components/CanvasArtboard.tsx:56-60` draws that.

- **How the exporter writes overrides today**
  (`lib/canvas/design-node-to-html.ts:95-105`):

  ```ts
  function collectOverrides(node: DesignNode, rules: OverrideRule[]): void {
    const mobileOverrides = node.responsiveOverrides?.mobile;
    if (mobileOverrides && Object.keys(mobileOverrides).length > 0) {
      const overrideCss = designStyleToCSS(mobileOverrides as DesignNodeStyle);
      const serialized = serializeInlineStyle(overrideCss);
      if (serialized) {
        rules.push({ className: `dn-${node.id}`, css: serialized });
      }
    }
    // Recurse children in order — guarantees tree-order emission
    node.children?.forEach((child) => collectOverrides(child, rules));
  }
  ```

  and (`:333-353`) `designNodeToHTML` puts those rules in one block:

  ```ts
  const styleLines = [
    "<style>",
    `  @media (max-width: ${BREAKPOINT_WIDTHS.mobile}px) {`,
    ...overrideRules.map((r) => `    .${r.className} { ${r.css} }`),
    "  }",
    "</style>",
    "",
  ];
  ```

  Three things are wrong with this. The rules lose to the inline styles.
  The CSS is computed from the override alone, so it always contains
  `position: relative` (`designStyleToCSS` writes that for any style that
  is not absolute), which would un-position an absolute node if the rule
  did win. And several styles the exporter writes are not on the node's
  own element, so a class on that element cannot reach them: the text
  block's minimum height (font size times line height, on an inner
  `<span>`), a divider's rule (on an inner `<hr>`), and a cover image's fit
  and position (on an inner `<img>`).

- **Where the exporter writes a `style` attribute** (`renderNode`, lines
  138-286). These are all the sites:

  | Element | Style comes from |
  |---|---|
  | frame element | `css` (the node's `designStyleToCSS` plus `boxSizing`) |
  | cover `<img>` | a fixed object plus `node.style.coverSize` and `coverPosition` |
  | scrim `<div>` | a fixed object |
  | each child's wrapper `<div>` | `{ position: "relative", zIndex: 1 }` over a cover, nothing otherwise (after plan 024: `childWrapperStyle(node, child, hasCover)`) |
  | text `<p>` or `<a>` | `css`, `margin: 0`, and for a link `linkReset(node)` and `display` |
  | kicker and subtext `<span>` | fixed constants |
  | text block `<span>` | `textBlockStyle(node)` |
  | `<img>` of an image node | `css` |
  | button `<button>` or `<a role="button">` | `buttonReset(node)`, `css`, and for a link `linkReset(node)` and `display` |
  | divider wrapper `<div>` | `withoutBorder(css)` |
  | divider `<hr>` | `dividerRuleStyle(node)` |

- **The export tab** (`app/canvas-v1/components/inspector/ExportTab.tsx:66-81`):

  ```tsx
  const sourceArtboard = React.useMemo(() => {
    if (opts.breakpointSource === "desktop") {
      return desktopArtboard ?? artboard;
    }
    return artboard;
  }, [opts.breakpointSource, desktopArtboard, artboard]);

  const rawTree =
    sourceArtboard && isDesignNodeTree(sourceArtboard.pageTree)
      ? (sourceArtboard.pageTree as DesignNode)
      : null;

  const resolvedTree = React.useMemo(
    () => (rawTree ? resolveTree(rawTree, components) : null),
    [rawTree, components]
  );
  ```

  `resolvedTree` feeds the HTML preview, the ZIP, Publish, the React
  export and the export preflight. The source can be a mobile artboard.
  The canvas resolves the breakpoint first
  (`app/canvas-v1/components/CanvasArtboard.tsx:58`) and component
  instances afterwards, inside the renderer.

- **The server renderer** builds its page with `designNodeToHTML`
  (`lib/render/render.ts:25`), so it gets the same rules. A render 375 px
  wide therefore shows the mobile version once the rules work.

- **Existing proofs**: `proof:code-export`, `proof:render-parity` (it
  requires the exported document of each of its fixtures to match the
  renderer with zero differing pixels) and `proof:responsive-canvas`.
  None of their fixtures has an override that reaches the exporter, and no
  script reads the `dn-<node id>` class names.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:responsive-export` | exit 0, with no `SKIP` line |
| Export and renderer proofs | `npm run proof:code-export`, `npm run proof:render-parity`, `npm run proof:responsive-canvas`, `npm run proof:render-fonts` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

The new proof's second half needs a Chromium binary. If it prints `SKIP`,
set `PUPPETEER_EXECUTABLE_PATH` and run it again. Without one, STOP.

## Scope

**In scope** (the only files you should modify):
- `lib/canvas/design-node-to-html.ts`
- `app/canvas-v1/components/inspector/ExportTab.tsx` (the `resolvedTree` memo and one import)
- `scripts/responsive-export-proof.ts` (create)
- `package.json` (one script line)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/design-style-to-css.ts`, `lib/canvas/responsive-tree.ts` and
  the canvas. The canvas is right. The exporter is brought into line.
- The width at which the mobile rules apply (375 px). See Maintenance
  notes: most phones are wider than that. It is the owner's decision.
- The React and Tailwind code export (`lib/canvas/design-node-to-tsx.ts`).
- Pages that are already published. They are stored HTML.

## Git workflow

- Branch: `advisor/025-mobile-edits-reach-exports`, from `main`.
- Commits: `fix(export): mobile overrides win over inline styles and reach every styled element`,
  `fix(export): a mobile artboard is exported as it is drawn`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Replace the override collector

In `lib/canvas/design-node-to-html.ts`, delete the `OverrideRule` type and
the `collectOverrides` function (the whole "Responsive override
collection" section), and put this in their place:

```ts
// ── Mobile overrides ───────────────────────────────────────────────────────
// Every element is written with its desktop style inline. Where the same element's style differs
// at the mobile breakpoint, it gets a class and a rule inside a media query. The rule's
// declarations are marked !important, because a class rule does not otherwise beat an inline style.

type ResponsiveRules = {
  /** `style` (and `class` when the mobile style differs) for one element. */
  attrs: (desktop: CSSProperties, mobile: CSSProperties) => { classAttr: string; styleAttr: string };
  rules: string[];
};

function createResponsiveRules(): ResponsiveRules {
  const rules: string[] = [];
  const attrs: ResponsiveRules["attrs"] = (desktop, mobile) => {
    const style = serializeInlineStyle(desktop);
    const styleAttr = style ? ` style="${escapeHtml(style)}"` : "";
    const declarations = mobileDeclarations(desktop, mobile);
    if (declarations.length === 0) return { classAttr: "", styleAttr };
    const className = `dn-m${rules.length + 1}`;
    rules.push(`.${className} { ${declarations.join("; ")} }`);
    return { classAttr: ` class="${className}"`, styleAttr };
  };
  return { attrs, rules };
}

/**
 * One CSS declaration for a rule in the style block, or "" when the value cannot be written safely.
 * `<>{}` could close the rule or the block and are removed. A value with a comment opener, a
 * backslash, or an unbalanced quote or parenthesis would swallow the rules after it, so it is dropped.
 */
function ruleDeclaration(key: string, value: unknown): string {
  const text = serializeInlineStyle({ [key]: value } as CSSProperties).replace(/[<>{}]/g, "");
  const count = (char: string) => text.split(char).length - 1;
  const unbalanced = count('"') % 2 !== 0 || count("'") % 2 !== 0 || count("(") !== count(")");
  return text.includes("/*") || text.includes("\\") || unbalanced ? "" : text;
}

/** The declarations that turn an element's desktop style into its mobile style. */
function mobileDeclarations(desktop: CSSProperties, mobile: CSSProperties): string[] {
  const desktopEntries = desktop as Record<string, unknown>;
  const mobileEntries = mobile as Record<string, unknown>;
  const written = (entries: Record<string, unknown>) => Object.keys(entries).filter((key) => ruleDeclaration(key, entries[key]));
  const removed = written(desktopEntries).filter((key) => !ruleDeclaration(key, mobileEntries[key]));
  const changed = written(mobileEntries).filter((key) => ruleDeclaration(key, mobileEntries[key]) !== ruleDeclaration(key, desktopEntries[key]));
  if (removed.length === 0 && changed.length === 0) return [];
  // A property that exists only on desktop is taken back first. `revert` returns it to what the
  // element would have without the inline style: the inherited value, or the browser's default.
  const resets = removed.map((key) => `${camelToKebab(key)}: revert !important`);
  // Normally only the changed properties are written. Every mobile property is written, in order,
  // when one was taken back (a reset of a shorthand can clear a longhand that is still needed), and
  // when the element has a `background` shorthand (it must keep overriding the background colour,
  // as it does inline).
  const writeAll = removed.length > 0 || Boolean(ruleDeclaration("background", mobileEntries.background));
  const keys = writeAll ? written(mobileEntries) : changed;
  return [...resets, ...keys.map((key) => `${ruleDeclaration(key, mobileEntries[key])} !important`)];
}
```

Add `import { resolveBreakpointTree } from "./responsive-tree";` to the
file's imports.

What this does: each element is still written with its desktop style
inline. `attrs(desktop, mobile)` compares that with the same element's
style at the mobile breakpoint. If they differ, the element gets a class
and the rule gets the declarations that differ, each marked `!important`
so it beats the inline style. A property the mobile style no longer has is
taken back with `revert`, which returns it to the inherited value or the
browser's default, as if the inline style had never set it.

**Verify**: nothing yet; the file does not compile until Step 2 is done.

### Step 2: Send every styled element through it

Still in `lib/canvas/design-node-to-html.ts`. Make these edits to the code
as it is now. If plan 016 or 024 has landed, their changes stay: keep the
`safeLinkHref(...)`, `safeImageSrc(...)` and `coverSrc` lines from 016, and
the `childWrapperStyle` call from 024.

1. **`RenderContext`**: replace `hasOverrides: (id: string) => boolean;`
   with `responsive: ResponsiveRules;`.

2. **`renderNode`'s signature**: add a second parameter, the same node as
   it is at the mobile breakpoint:

   ```ts
   /** `mobile` is the same node as it renders at the mobile breakpoint (see resolveBreakpointTree). */
   function renderNode(
     node: DesignNode,
     mobile: DesignNode,
     depth: number,
     isExportRoot: boolean,
     ctx: RenderContext,
   ): string {
   ```

3. **The top of `renderNode`**: keep `pad` and `css`. Delete `styleStr`,
   `classAttr` and `styleAttr`. Add:

   ```ts
   const attrs = ctx.responsive.attrs;
   const mobileCss: CSSProperties = { ...designStyleToCSS(mobile.style), boxSizing: "border-box" };
   const idAttrs = ctx.nodeIdAttributes ? ` data-node-id="${escapeHtml(node.id)}" data-node-type="${node.type}"` : "";
   /** Attributes of the node's own element: class (if any), node id, style. */
   const own = (desktop: CSSProperties, mobileStyle: CSSProperties) => {
     const { classAttr, styleAttr } = attrs(desktop, mobileStyle);
     return `${classAttr}${idAttrs}${styleAttr}`;
   };
   /** Attributes of an inner element: class (if any) and style. */
   const plain = (desktop: CSSProperties, mobileStyle: CSSProperties) => {
     const { classAttr, styleAttr } = attrs(desktop, mobileStyle);
     return `${classAttr}${styleAttr}`;
   };
   ```

4. **Each site** from the table under "Current state". In every case the
   rule is the same: build the style object twice, once from `node` and
   `css`, once from `mobile` and `mobileCss`, and write the element's
   attributes with `own(...)` for the node's own element or `plain(...)`
   for an inner one.

   | Site | Becomes |
   |---|---|
   | frame element | `` `${pad}<${tag}${own(css, mobileCss)}>` ``. Delete the `finalStyleAttr` block above it: `designStyleToCSS` always sets `position`, so it never did anything |
   | cover `<img>` | turn `coverStyle` into a function of a node, `const coverStyle = (source: DesignNode): CSSProperties => ({ ... objectFit: source.style.coverSize \|\| "cover", objectPosition: source.style.coverPosition \|\| "center", ... })`, and write `` alt=""${plain(coverStyle(node), coverStyle(mobile))} /> `` |
   | scrim | unchanged |
   | children loop | iterate with an index, and first compute `const mobileChild = mobile.children?.[index] ?? child;` |
   | child wrapper | compute the wrapper's style as an object, for the child and for its mobile twin, and write `` `<div${plain(desktopWrapper, mobileWrapper)}>` ``. If plan 024 was rejected, both are `hasCover ? { position: "relative", zIndex: 1 } : {}`. If plan 024 landed, they are `childWrapperStyle(node, child, hasCover)` and `childWrapperStyle(mobile, mobileChild, hasCover)`, and 024's two string variables in the loop (`wrapperStyle` and `childWrapper`) go away |
   | recursion | `renderNode(child, mobileChild, depth + 2, false, ctx)` |
   | text `<p>` or `<a>` | make the style a function, `const textStyle = (source: DesignNode, sourceCss: CSSProperties): CSSProperties => ({ ...sourceCss, margin: 0, ...(href ? { ...linkReset(source), display: sourceCss.display ?? "block" } : {}) })`. Call `own(textStyle(node, css), textStyle(mobile, mobileCss))` **once**, keep the result in a variable, and use that variable in whichever of the `<a ...>` and `<p ...>` tags is written. Each call registers a rule, so a second call would leave a rule nothing uses |
   | text block `<span>` | `` `<span${plain(textBlockStyle(node), textBlockStyle(mobile))}>` `` |
   | kicker and subtext | unchanged |
   | image `<img>` | `` `<img src="..." alt="..."${own(css, mobileCss)} />` `` |
   | button with a link | make the style a function of `(source, sourceCss)` in the same way, with `buttonReset(source)`, `sourceCss`, `linkReset(source)` and `display: sourceCss.display ?? "inline-block"`, and write `` role="button"${own(linkStyle(node, css), linkStyle(mobile, mobileCss))}> `` |
   | button without a link | `` `<button${own({ ...buttonReset(node), ...css }, { ...buttonReset(mobile), ...mobileCss })}>` `` |
   | divider | `` `${pad}<div${own(withoutBorder(css), withoutBorder(mobileCss))}><hr${plain(dividerRuleStyle(node), dividerRuleStyle(mobile))} /></div>` `` |

   `attrs` escapes the style itself. Do not wrap its result in
   `escapeHtml` again.

5. **`designNodeToHTML`**: replace everything from the
   `// Collect responsive override rules` comment down to and including the
   `if (overrideRules.length > 0) { ... }` block with:

   ```ts
   const responsive = createResponsiveRules();
   // The passed node is always the export root
   let html = renderNode(node, resolveBreakpointTree(node, "mobile"), 0, true, {
     responsive,
     nodeIdAttributes: options?.nodeIdAttributes ?? false,
   });

   // Prepend the mobile rules, if any element differs at the mobile breakpoint
   if (responsive.rules.length > 0) {
     const styleLines = [
       "<style>",
       `  @media (max-width: ${BREAKPOINT_WIDTHS.mobile}px) {`,
       ...responsive.rules.map((rule) => `    ${rule}`),
       "  }",
       "</style>",
       "",
     ];
     html = styleLines.join("\n") + html;
   }
   ```

6. **What stays from plan 016, if it landed.**
   - `const href = safeLinkHref(node.content?.href);` at the text, image
     and button sites. The new `textStyle` and `linkStyle` functions read
     that `href`.
   - `safeImageSrc(...)` for the image node's `src`, and `coverSrc` with
     `hasCover = Boolean(coverSrc)` for the cover image. The cover `<img>`
     keeps `src="${escapeHtml(coverSrc)}"`.
   - The scrim's `escapeHtml(scrimStyle)`, and `styleAttrValue(...)` on the
     kicker and subtext spans. Keep the `styleAttrValue` helper.
   - The extra quote escape in `escapeHtml`.
   - 016's rule that the file contains no `style="${serializeInlineStyle`.
     It must still hold when you are done.

   **What goes from plan 016.** Its class names built from node ids
   (`safeClassToken`, `hasOverrides`) and its clean-up of the old style
   block are removed by item 5, on purpose: class names no longer contain
   node ids, and `ruleDeclaration` cleans each declaration. In 016's
   import line, remove `safeClassToken` and keep `safeImageSrc` and
   `safeLinkHref`.

   **Plan 016's proof asserts on those class names.** After 016,
   `scripts/render-lockdown-proof.ts` checks class names built from node
   ids in two places: case 3 (two nodes with ids `a.b` and `a_b`, where
   only `a.b` has a mobile override; it expects the selector `dn-a_2e_b`
   and that class on the `a.b` element) and case 6c (it expects
   `class="dn-5"` and `class="dn-_5b_object_20_Object_5d_"` for ids that
   are not strings). Rewrite those assertions to say the same thing with
   the new class names: the mobile rule for `a.b` selects exactly one
   element, that element is the `a.b` node, the `a_b` node is not
   selected, and ids that are not strings export without throwing and
   without adding markup. Keep the direct checks of `safeClassToken`
   itself if the function still exists in `lib/security/safe-url.ts`;
   delete them with the function if nothing else uses it. Add
   `npm run proof:render-lockdown` to the commands you run after this
   step.

7. **Leftovers.** `DesignNodeStyle` in the `./design-node` import is no
   longer used once `collectOverrides` is gone. Remove it from the import
   if nothing else in the file uses it, along with anything else the
   compiler or the linter reports as unused.

**Verify**: `npm run typecheck` and `npm run lint` exit 0.
`npm run proof:code-export` and `npm run proof:render-parity` exit 0.
`grep -c "collectOverrides\|hasOverrides" lib/canvas/design-node-to-html.ts`
prints `0`.

### Step 3: A mobile artboard is exported as it is drawn

In `app/canvas-v1/components/inspector/ExportTab.tsx`, import
`resolveBreakpointTree` from `@/lib/canvas/responsive-tree` and change
`resolvedTree` to:

```tsx
// A mobile artboard is always drawn with its mobile overrides applied. Export it the same way,
// at any page width. A desktop artboard keeps them as rules for narrow screens.
// Breakpoint first, then component instances: the same order as the canvas.
const sourceIsMobile = sourceArtboard?.breakpoint === "mobile";
const resolvedTree = React.useMemo(
  () => (rawTree ? resolveTree(resolveBreakpointTree(rawTree, sourceIsMobile ? "mobile" : "desktop"), components) : null),
  [rawTree, components, sourceIsMobile]
);
```

The resolved tree's nodes still carry their overrides. The exporter then
finds no difference between the desktop and mobile style of any element,
and writes no rules.

`resolvedTree` also feeds the React export and the export preflight. For a
mobile artboard both now see the mobile design: the React export's base
classes come from the merged style (it still adds its own narrow-screen
classes, which now repeat the base), and the preflight counts breakout
layers at their mobile positions. That is the intended result, and
`lib/canvas/design-node-to-tsx.ts` itself is not changed.

**Verify**: `npm run typecheck` and `npm run lint` exit 0.

### Step 4: Prove it

Create `scripts/responsive-export-proof.ts` and register
`"proof:responsive-export": "npx tsx scripts/responsive-export-proof.ts",`
in `package.json`, on a new line directly after the `proof:render-parity`
line.

Two helpers: `strip(tree)` returns a copy of a tree with every
`responsiveOverrides` removed, and `html(tree)` is
`designNodeToHTML(tree, { outputMode: "fragment" })`.

**Part A, no browser needed.**

1. A tree with no overrides: the HTML contains no `<style>` and no
   `class="dn-m`.
2. A text node with `fontSize: 40`, `lineHeight: 1.2` and a mobile override
   `fontSize: 20`: the HTML still contains `font-size: 40px` inline, and
   the style block contains `font-size: 20px !important` and
   `min-height: 24px !important`.
3. An override equal to the desktop value (`fontSize: 40` over
   `fontSize: 40`): no `<style>`.
4. An absolutely positioned frame with a mobile override of `background`
   only: its rule contains `background-color` and does not contain
   `position`.
5. A frame with `gap: 48` and a mobile override `gap: "8 20"`: its rule
   contains `gap: revert !important`, `row-gap: 8px !important` and
   `column-gap: 20px !important`, with the reset first.
6. A frame with `position: "absolute", x: 10, y: 10` and a mobile override
   `position: "relative"`: its rule contains `left: revert !important`,
   `top: revert !important` and `position: relative !important`.
6a. A frame with `background: "#00ff00"` and a `gradient`, and a mobile
   override of `background` only: its rule contains both
   `background-color` and, after it, `background: linear-gradient`. The
   gradient must keep covering the colour, as it does inline.
6b. Two sibling texts with `fontSize: 20`. The first has a mobile override
   `fontFamily: "red /*"`, the second `fontSize: 10`. The style block does
   not contain `/*`, and it contains `font-size: 10px !important`. A value
   that cannot be written safely is dropped, and the rules after it
   survive.
7. A divider with a mobile override of `borderColor` and `borderWidth`:
   the `<hr` tag has a `class="dn-m` attribute.
8. A frame with a cover image and a mobile override of `coverPosition`:
   the cover `<img` tag has a `class="dn-m` attribute and its rule
   contains `object-position`.
9. A mobile override `shadow: "0 0 0 red } </style><script>alert(1)</script>"`:
   the HTML contains `</style>` exactly once and does not contain
   `<script>`.
10. All rules are in one block that starts with
    `@media (max-width: 375px) {`, and it comes before the first element.
11. **A mobile artboard's tree writes no rules.** For the test design below,
    `html(resolveBreakpointTree(design, "mobile"))` contains no `<style>`.
12. `app/canvas-v1/components/inspector/ExportTab.tsx`, read as text,
    matches `/resolveTree\(resolveBreakpointTree\(rawTree/`.

**The test design** for case 11 and Part B: a page frame (flex column,
`width: 1440`, padding and gap, with mobile overrides `width: 375`, smaller
padding and gap) holding at least:

- a headline text whose font size is overridden;
- a row of two column frames that the override turns into a column, with a
  changed gap; one column has overrides of `width` to `"fill"`, padding,
  and `gap` to a `"row column"` string;
- inside a column: a text with an overridden font size, a divider with
  overridden colour and width, a button with overridden background,
  foreground, border and width, and a button with a link and an overridden
  font size;
- inside the other column: an absolutely positioned frame whose `x` and `y`
  are overridden, a second one whose background only is overridden, a
  third whose `position` is overridden to `"relative"`, a text with a link
  and an overridden `textDecoration`, and an image whose size and radius
  are overridden;
- a grid of three frames whose `gridTemplate` is overridden to `"1fr"`;
- a frame with a cover image (use
  `data:image/gif;base64,R0lGODlhAQABAAAAACw=`) whose height, padding,
  `coverPosition` and `coverSize` are overridden, holding a text;
- a frame with a gradient whose height, opacity and `maxWidth` are
  overridden;
- a frame with `background: "#00ff00"` and a gradient whose stops are
  partly transparent, with a mobile override of `background` to
  `"#ff0000"`;
- a frame that sets `foreground`, `fontSize`, `lineHeight` and `textAlign`,
  holding a text with its own `foreground` and `fontSize` and a mobile
  override that sets both to `undefined`. Build this one in code, not from
  JSON: the override must have the keys with the value `undefined`. On
  mobile the text must take its parent's colour and size;
- a frame with `display: "flex"`, `flexDirection: "row"` and a height, with
  a mobile override that sets `display` and `flexDirection` to `null`.

Give every text a `fontFamily` of `"Inter"`, except the text in the frame
that tests removed values, which sets none.

**Part B, in Chromium.** Find a browser the way
`scripts/render-parity-proof.ts` does. Without one, print
`[proof] SKIP responsive export (no Chromium)` and return without printing
the final `ok` line. Use `renderDocument` and `buildRenderDocument` from
`lib/render/render.ts`, with `fontFamilies: ["Inter", "Geist"]`.

13. **At 375 px the export is the mobile design.** Render
    `buildRenderDocument(design)` and
    `buildRenderDocument(strip(resolveBreakpointTree(design, "mobile")))`,
    both with `viewport: { width: 375, height: 800 }`. For every node id,
    the two `nodes[id]` entries are deeply equal (box, colours, font size,
    font weight). Compare the two PNGs with `pixels` and `diffShare` copied
    from `scripts/render-parity-proof.ts`, and require a share of exactly
    0. Do not compare the PNG strings: each render is a separate browser
    launch.
14. **At 1440 px it is the desktop design.** The same with
    `buildRenderDocument(strip(design))` at width 1440.

End with `console.log("[proof:responsive-export] ok");`.

**Verify**: `npm run proof:responsive-export` exits 0 with no `SKIP` line.

### Step 5: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/responsive-export-proof.ts`: fourteen cases without a browser,
  two in Chromium. Cases 13 and 14 are the ones that matter: they compare
  the export with the tree the canvas draws
  (`resolveBreakpointTree`, used at
  `app/canvas-v1/components/CanvasArtboard.tsx:58`), node by node and
  pixel by pixel. That the canvas and the exporter draw one and the same
  tree alike is the job of `proof:render-parity`, not of this proof.
- Regression: `proof:code-export`, `proof:render-parity` (its "exported
  document matches the renderer" check requires zero differing pixels on
  designs without overrides), `proof:responsive-canvas`,
  `proof:render-fonts`.
- Not run by the executor: the editor. Give the operator this check,
  marked as not run. On a test copy:
  1. On a desktop artboard, switch the editor to the mobile breakpoint.
     Make a headline smaller and stack a row. Publish. Open the published
     page and narrow the browser window to 375 px or use the browser's
     device mode. The page shows the mobile edits. At full width it shows
     the desktop design.
  2. On a mobile artboard, change a text's size and a frame's padding.
     Publish. Open the published page at full width. It shows the edits.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:responsive-export` with no `SKIP` line
- [ ] `grep -c "collectOverrides\|hasOverrides" lib/canvas/design-node-to-html.ts` prints `0`
- [ ] `grep -c "resolveBreakpointTree" lib/canvas/design-node-to-html.ts` prints `3` (the import, the comment and the call), and the same command on `app/canvas-v1/components/inspector/ExportTab.tsx` prints `2`
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the editor check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An excerpt under "Current state" does not match the file, apart from the
  changes plans 016 and 024 make.
- `renderNode` has a site that writes a `style` attribute and is not in the
  table. Report it. Every styled element has to go through `attrs`.
- `proof:render-parity` or `proof:code-export` fails after Step 2. Designs
  without overrides must export exactly as before.
- Case 13 or 14 fails. Report the node ids that differ and both values. Do
  not loosen the comparison.
- No Chromium binary is available.

## Maintenance notes

- **Most phones never get the mobile rules.** The media query applies at
  375 px wide or less (`BREAKPOINT_WIDTHS.mobile`,
  `lib/canvas/compose.ts:151-154`). Current phones are mostly 390 to 430
  px wide, so on them a published page shows the desktop design scaled to
  the screen. That is finding G-15 in `plans/README.md`. It is one
  constant to change in the exporter, and it is a product decision: where
  does "mobile" end. Until it changes, this plan's fix is visible in
  device emulation, on small phones, and in 375 px renders.
- **What still cannot follow a mobile override**: anything that is not a
  style. A cover image that exists only on mobile or only on desktop, and
  the scrim that depends on the foreground colour, are written once, from
  the desktop style. Removing a cover image on mobile is a real action in
  the inspector, so this gap is reachable.
- **Class names restart at `dn-m1` on every call.** Two exported fragments
  pasted into one page would share names. Nothing in the repository
  combines fragments today.
- **The agent route `app/api/agent/screen-design/route.ts`** exports a tree
  with `designNodeToHTML` and does not resolve a mobile artboard first, as
  the export tab now does. It gets working rules from this plan, and it
  still has the "mobile artboard seen at full width" problem that Step 3
  fixes for the export tab.
- **Why `!important`.** The alternative is to stop writing inline styles
  and give every element a class. That changes every exported page and
  every proof that reads the HTML. Marking only the mobile differences
  keeps designs without mobile edits byte for byte the same.
- **Why not write the mobile design a second time and hide one copy.** It
  is exact by construction and would double every exported page, which is
  handed to developers as clean HTML.
- **The server renderer** gets this for free: a render 375 px wide now
  shows the mobile version. Plan 018's `get_render` renders a mobile
  artboard at 375 px, so it will show what the designer sees.
- **Pages already published** keep their old HTML until published again.
- Reviewer: check that no `style="` in `renderNode` bypasses `attrs`
  except the three fixed ones (scrim, kicker, subtext), and that cases 13
  and 14 ran in Chromium.
