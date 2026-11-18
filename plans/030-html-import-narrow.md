# Plan 030 (M2A task A.4, build): An agent can import a page it wrote in the authoring subset as an editable design, and is told exactly what did not come across

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plan 028 must be DONE.
> `grep -c "fetchPublicResource" lib/render/browser.ts` must print 1 or
> more, and `grep -c "proxyLaunchArgs" lib/render/browser.ts` must print 0.
> If not, STOP: this plan loads raw HTML in the server's browser, and
> finding S-24 makes that unsafe until 028 lands.
>
> **Drift check**: `git diff --stat d1243de..HEAD -- scripts/spikes docs/superpowers/specs/2026-11-14-html-import.md lib/render lib/canvas/design-tree-validator.ts lib/agent/canvas-agent-ops.ts lib/agent/mcp-tool-registry.ts lib/agent/agent-rate-limit.ts app/api/agent package.json`
> Plan 028 changes `lib/render/browser.ts` and adds
> `lib/render/public-fetch.ts`; that is expected. Plans 017, 018 and 026 add
> tools to the registry; additions there are expected. A change to the
> spike's converter or to an excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MEDIUM. New server path that loads caller-written HTML in the
  render browser. Contained by plan 028, by limits, and by never storing
  the HTML.
- **Depends on**: 028 (hard). 016 and 027 are done. Not on 024, 025 or 007.
- **Category**: feature (agent platform)
- **Planned at**: commit `d1243de` on `main`, 2026-11-18
- **Done**: 2026-11-18. Two rules changed in review, by owner ruling:
  (1) layout losses (`flex-grow`, `auto-margin`, `list-marker`, a
  validator rewrite of a layout key) are reported but explain no pixels,
  so a page whose layout shifted is refused and the reason names the
  feature to rewrite; (2) `exact` means zero losses of any kind, and a
  page whose only losses have no box is `with-losses` under the strict
  test. Step 4's "a pixel in a loss's box is explained" still holds for
  every other loss; plan 032 narrows it to the loss's own paint.

## Why this matters

The owner's goal is designing with a coding agent with as little
translation as possible. Today a design can leave Studio OS as code, and
code cannot come in. Plan 023 measured whether it can. The answer, after
an independent review, is narrow and useful:

- A page an agent writes on purpose in a small set of HTML and CSS (the
  "authoring subset") converts to an editable auto-layout design that
  matches the original pixel for pixel, at desktop width.
- An ordinary agent-written page mostly does not: of 11 realistic pages,
  1 passed the spike's gate and none fit the subset.

The owner chose to start narrow. So this plan does not try to convert
ordinary HTML well. It builds a tool that (1) tells the agent the rules,
(2) converts a page written to them, (3) measures how close the result is,
and (4) reports every loss it can detect, so the agent can rewrite and
resubmit. The loss report is the product: the spike's version of it could
not fail, and making it honest is the main new work here.

Read `docs/superpowers/specs/2026-11-14-html-import.md` before starting,
section 1a first, then 4, 5, 6 and 12.

## Decisions already made (do not reopen)

The spec's section 10 asks the owner five questions. For this narrow
version they are settled as follows. Each can be widened later by its own
plan.

| Question | Decision for this plan |
|---|---|
| One-sided borders | Listed as a loss. Adding per-side borders to `DesignNodeStyle` is a contract change across about ten files and is out of scope |
| Styles inside a line of text | Listed as a loss |
| Margins | Converted as the spike does (gap, padding, wrappers); the rules ask agents not to use them |
| `flex: 1` rows | Keep the spike's grid tracks. Plan 024 has not landed |
| A root holding only text | Wrap the root's children in one frame at import |
| Where it lives | A new tool, `import_html`. The spec proposed a field on `submit_design`, which does not exist yet (plan 007 is a spike). When it exists, it can call the same module |
| Scope | Desktop (1440 px) only. One way: no claim of round trip, resize or mobile |
| Tailwind | Not compiled in this version. A page that relies on the Tailwind CDN script is refused with a reason. Compiling was measured (it works, in about 55 ms) but v4 output differs from the v3 CDN the agent previewed, preflight restyles pages that are not Tailwind pages, the compile is synchronous and can produce 11 MB, and the CSS files would need tracing into the Vercel function. That is its own plan |

## Current state

Line numbers are for commit `d1243de`.

**The spike.** `scripts/spikes/html-import-spike.ts` (669 lines) is the
harness; `scripts/spikes/html-import/extract-in-page.txt` (701 lines) is
the converter, run in the page through `page.evaluate`;
`scripts/spikes/html-import/fixtures/` holds 20 pages (`a-*` six in the
subset, `b-*` six of the author's "ordinary" pages, `c-*` seven hostile,
`t-utility` Tailwind). Useful pieces in the harness:

- constants at lines 37 to 42: `VIEWPORT = { width: 1440, height: 720 }`,
  `BOX_TOLERANCE_PX = 2`, `STRICT_TOLERANCE = 16`, `TILE = 32`;
- `pixels`, `channelDelta`, `diffShare`, `diffRegions` (lines 129 to 210):
  decoding two PNGs and comparing them;
- `shiftOf`, `SHIFT_MARGIN = 8`, `SHIFTS` (lines 242 to 256): the sub-pixel
  shift test. The review found it explains 0 regions in every run; do not
  port it;
- `buildTailwindCss` (line 289): compiles utility classes in process.
  Not used by this plan; delete it with the spike;
- `runFixture` (line 308): the pipeline. It calls
  `lockDownPage(page, "design")` (line 326), runs the converter, validates,
  and check-renders with `renderDocument` (line 407);
- `isAllowedKind` (line 482) and `gateFailures` (line 500): the gates.

**The authoring subset** is the ten rules in the spec's section 4, with a
worked example. The result type the spike proposes is in section 5.

**What the review found wrong with the spike's loss check** (spec section
1a). A difference region counts as explained when its rectangle touches
any element on the loss list. Regions merge, so one loss explains the
whole page. Losses that were silent in fact: the validator stripping a
grid template such as `2fr repeat(4, 1fr)` together with `display`
(`lib/canvas/design-tree-validator.ts`, `isValidGrid` and
`normalizeStyle`, with only a `console.warn`); `flex: 1` on a child in a
column and `margin-top: auto`; a body background outside `#root`; blocked
images and fonts left in the tree as live URLs; a blocked `@import`; and a
page that needs the Tailwind CDN script, which imports unstyled with one
loss entry, "script element".

**Realistic pages.** The reviewer's 11 pages are saved in
`plans/assets/030-realistic-fixtures/` (`r-article`, `r-comparison`,
`r-dashboard`, `r-footer`, `r-hero-split`, `r-landing-tw`,
`r-nav-dropdown`, `r-pricing`, `r-settings`, `r-signin`,
`r-testimonials`). The spec's section 1a table says what each lost.

**How an agent route is guarded** (after plan 005), from
`app/api/agent/screen-design/route.ts` lines 23 to 49: authenticate first
with `authorizeAgentRequest(req)`, then
`readGuardedJson(req, { requireAuth: false, maxBytes, rateLimit: { namespace, limit, windowMs, subjectKey: agentRateLimitSubject(preAuth) } })`,
then `authorizeAgentProjectAccess(req, projectId, preAuth)`.
`scripts/security-regression-check.ts` asserts this shape for the routes
named in two fixed lists (lines 132 to 161), not for every file under
`app/api/agent/`. A new route is unchecked until it is added to them.

**How an agent adds an artboard.** `lib/agent/canvas-agent-ops.ts`:
the `add_artboard` operation (line 37, handled at line 249) validates the
tree and runs `sanitizeTreeStyles`. `app/api/agent/canvas/route.ts` action
`write` applies operations with `writeCanvasWithRebase`.

**Tools** are registered in `lib/agent/mcp-tool-registry.ts` with
`server.registerTool(name, { description, inputSchema }, handler)`, each
calling a route with `callStudioApi`. The tool list agents read is
`extensions/cursor/skills/studio-canvas/SKILL.md` line 43.

**Proofs** are `scripts/*-proof.ts`, registered as `proof:<name>` in
`package.json`. Render proofs print one SKIP line and exit 0 when
`STUDIO_OS_DISABLE_SCREENSHOT=true`, and fail when Chromium is missing
without that variable (see `scripts/render-lockdown-proof.ts`).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | 0 errors |
| This plan's proof | `npm run proof:html-import` | exit 0, no SKIP line |
| Lockdown | `npm run proof:render-lockdown` | exit 0 |
| Security checks | `npm run security:regression` | exit 0 |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:agent-rate-limit` | exit 0 |
| All proofs | `npm run proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | `N/N passed` in both |
| Build | `npm run build` | exit 0 |

Chromium is required. `proof:render-parity` fails about one run in four on
unrelated code (T-22); re-run it alone before blaming this change. Proof
runs rewrite `docs/proofs/convex-canvas-limits.json`; restore it before
committing. Do not contact Convex.

## Scope

**In scope:**

- `lib/import/` (new): `authoring-subset.ts`, `html-to-design.ts`,
  `compare.ts`, `import-html.ts`. No Tailwind compile, no change to
  `next.config.ts`
- `app/api/agent/import-html/route.ts` (new)
- `lib/agent/mcp-tool-registry.ts`: one tool
- `scripts/html-import-proof.ts` (new), its fixtures under
  `scripts/fixtures/html-import/` (moved from the spike and from
  `plans/assets/030-realistic-fixtures/`), `package.json` (one script)
- `scripts/security-regression-check.ts`: assertions for the new route
- Delete `scripts/spikes/html-import-spike.ts`, `scripts/spikes/html-import/`
  and `plans/assets/030-realistic-fixtures/` once the proof passes
- `extensions/cursor/skills/studio-canvas/SKILL.md`, `docs/VERIFY.md`, the
  spec's status line

**Out of scope:**

- Any change to `DesignNodeStyle`, the validator's rules, the exporter or
  the editor. If a fixture needs one to pass, that is a STOP.
- Converting ordinary HTML better than the spike does. Do not add svg,
  form, table, pseudo-element or per-side border support.
- Mobile, round trip, resize.
- A UI for import in the editor.
- Storing the submitted HTML anywhere.

## Git workflow

Branch from `main`. One commit per step. One pull request. Do not merge it.

## Steps

Numbers quoted in these steps come from a prototype of this design run on
all 31 fixture pages three times, with identical results each time
(review of this plan, 2026-11-18).

### Step 1: The rules, as data

`lib/import/authoring-subset.ts` exports:

- `AUTHORING_SUBSET_RULES: string[]`: the ten rules from the spec's
  section 4, word for word, plus the worked example as
  `AUTHORING_SUBSET_EXAMPLE`.
- `authoringSubsetText(): string`: rules and example as one plain-text
  block, under 3,000 characters.

Replace rule 10 (the spec says Tailwind classes are compiled at import).
This version does not compile Tailwind; see "Decisions". Rule 10 here:
"Write plain CSS, inline or in a `<style>` block. Do not rely on a
Tailwind CDN script or any other script: scripts do not run at import."

### Step 2: The converter becomes a module

`lib/import/html-to-design.ts`. Move the converter from
`scripts/spikes/html-import/extract-in-page.txt` into a typed module that
serialises one function into the page, the way `measureRenderedNodes` is
used in `lib/render/render.ts` (read `MEASURE_IN_PAGE` and
`lib/render/measure.ts`). Keep its behaviour and its limits (1,500
elements under the root, depth 40, 5,000 characters per text node).
Export the result types. Do not improve the conversion; the proof must
show the six subset pages still come out exactly as in the spike.

**The root selector is an argument, never interpolated.** The spike builds
the evaluated string as `(${extractSource})("#root")`. `page.evaluate`
runs even with page JavaScript off, so putting a caller's string into that
source is code injection into the render page. Pass the selector as an
evaluate argument. An invalid selector, or one that matches nothing, is a
refusal ("invalid rootSelector"). Use the same selector for the screenshot
handle.

Losses become structured:

```ts
export type ImportLoss = {
  kind: string;            // "one-sided-border", "inline-style", "svg", "form-field", "table",
                           // "pseudo-element", "flex-grow", "auto-margin", "blocked-resource",
                           // "validator-rewrite", "body-style", "script", "outside-root", ...
  element: string;         // tag, id or class, first 40 characters of text
  detail: string;          // what was dropped, in plain words
  box: { x: number; y: number; width: number; height: number } | null;  // root coordinates
  rule: number | null;     // which authoring rule (1 to 10) would have avoided it
};
```

Every loss the spike's converter reports already has an element, so every
one gets that element's box. Three additions to the converter:

- **`flex-grow`**: a child of a flex **column** whose computed `flex-grow`
  is above 0. Box: the child's.
- **`auto-margin`**: a computed `auto` (read with `computedStyleMap`, since
  `getComputedStyle` returns pixels) on `margin-top` or `margin-bottom` of
  a child in a column, or on `margin-left` or `margin-right` in a row.
  Horizontal auto margins in a column are already converted; do not report
  those. Box: the element's.
- **Root wrap**: when no child of the root is a frame (the validator's
  rule at `lib/canvas/design-tree-validator.ts:343-348`; a root holding
  text and an image is refused too), wrap the root's children in one frame
  and add a note, not a loss.

### Step 3: The import pipeline

`lib/import/import-html.ts` exports
`importHtml(input: { html: string; rootSelector?: string }): Promise<HtmlImportResult>`.
Steps, in order:

1. **Input limits.** `html` is a string of at most 1 MB (UTF-8 bytes);
   `rootSelector` at most 100 characters, default `#root`. Otherwise
   refuse.
2. **Scripts.** If the HTML has a `<script>` with a `src` whose host is
   `cdn.tailwindcss.com`, or whose path contains `@tailwindcss/browser`,
   refuse before loading: "this page relies on the Tailwind CDN script,
   which does not run at import; write plain CSS (rule 10)". Any other
   script is a `script` loss with a null box, as in the spike.
3. **Load.** One browser from `launchRenderBrowser()`, one page,
   `lockDownPage(page, "design")`, viewport 1440 by 900, then
   `page.setContent(withRenderCsp(html, "design"), { waitUntil: "networkidle0", timeout: 15_000 })`.
   Loading through `withRenderCsp` changed no measurement on any fixture.
   A `setContent` timeout is a refusal. After loading, `page.url()` must
   still be `about:blank`; a meta refresh replaces the page, which is a
   refusal.
4. **Same backdrop.** The check render's document has a `#FAFAF8` body
   (`lib/render/render.ts:65`). Inject
   `html, body { background: #FAFAF8 !important }` into the original
   before the screenshot, so both are captured on the same backdrop. If
   the page's own `html` or `body` has a background (computed, before the
   injection) that differs from the root's, add a `body-style` loss with a
   null box: "the page background is set on body; set it on #root (rule
   1)". Do not report body fonts, margin or padding: fonts are carried by
   each text node's computed style, and body spacing only moves the root.
   (Read literally, "a font the root does not also set" would put a loss
   on every subset page, which all declare `body{font-family:Arial}`.)
5. **Size.** Measure the root. Refuse a root wider than 1,440 px or taller
   than 10,000 px: a 200,000 px root takes about 1.15 GB to decode for
   comparison. Then set the viewport height once to `root.y + root.height`
   (once: a root with `min-height: 100vh` grows with the viewport), and
   use that same viewport for the check render.
6. **Screenshot the original**, clipped to the root, with a 3 second
   timeout and one retry (finding T-26).
7. **Convert** in the page (Step 2).
8. **What actually loaded.** Do not use the request record to decide: with
   the content policy on, a blocked image produces no request event at
   all, and after plan 028 an upstream 404 is answered to the page and
   shows as finished. Decide by a positive list:
   - an image node keeps its `src` only if its `<img>` has
     `naturalWidth > 0` in the page;
   - a `coverImage` is kept only if a request for that exact URL finished
     with a 2xx status (`request.response()?.status()`), or it is a
     `data:` URL that decoded (probe it with an `Image` in the page);
   - everything else is removed from the tree and reported as
     `blocked-resource` with the element's box;
   - a declared font family that `document.fonts.check` says is not
     loaded is a `blocked-resource` with a null box.
9. **Validate and sanitise**:
   `validateAndNormalizeDesignTree(structuredClone(tree))`, then
   `sanitizeTreeStyles`. Compare the converter's tree with the tree after
   BOTH steps (sanitising deletes `url(` values silently). Match nodes by
   id. Report as `validator-rewrite`, with the node's original box: a
   node that was removed; a top-level style key that was removed or
   changed. Treat `display` removed together with `gridTemplate` as one
   loss, and ignore a `gridTemplate` change that is only the validator's
   normal form (`1fr 1fr` to `repeat(2, 1fr)`). Prototyped on all 29
   converted trees: 0 false positives, and `r-footer` is flagged for
   exactly its grid template.
   The validator logs the node name and the rejected value with
   `console.warn` (`design-tree-validator.ts:120`, `:146`, `:166`), and
   node names come from page text. Before validating, replace each node's
   `name` with its id in the copy that is validated, and restore names
   afterwards, so page content does not reach the logs.
10. **Tree size.** A `data:` image over 64 KB is removed and reported as a
    loss ("embed images by URL"). If the tree's JSON is then over 256 KB,
    refuse. Convex caps a document at 1 MB and the canvas holds more than
    one artboard.
11. **Check render** in the same browser, on a second page with the same
    lockdown and the same viewport: `buildRenderDocument` for the tree,
    screenshot clipped to the root, measured boxes. (Under plan 028 each
    page has its own 40 MB and 200-request budget, so one import can fetch
    up to twice that; note it in a comment.)
12. **Compare** (Step 4) and build the result.
13. Close the browser in a `finally`. The whole import has a 30 second
    deadline; past it, refuse with "timed out". Measured: about 4.6 s for
    a typical page, 5.4 s at 1,485 elements, 10.4 s with 5,000 expensive
    selectors added.

The HTML is never written to disk, a database or a log. Log only sizes,
timings, counts and the verdict.

```ts
type ImportCheck = {
  boxAgreement: number;        // share of compared nodes within 2 px
  pixelShare: number;          // share of pixels differing at tolerance 16
  unexplainedShare: number;    // share differing and outside every loss box
  png?: string;                // data URL of the re-render, only when asked for
};

export type HtmlImportResult =
  | {
      ok: false;
      reason: string;
      losses: ImportLoss[];
      rules: string;
      check?: ImportCheck;                       // present when the page was converted and compared
      unexplainedRegions?: Array<{               // up to 5, largest first
        box: { x: number; y: number; width: number; height: number };
        element: string;                         // the deepest converted node covering it
      }>;
    }
  | {
      ok: true;
      fidelity: "exact" | "with-losses";
      tree: DesignNode;
      losses: ImportLoss[];
      notes: string[];
      check: ImportCheck;
      treeQuality: { nodes: number; depth: number; wrappers: number; fixedWidths: number; absolute: number };
      rules?: string;                            // included when fidelity is not "exact"
    };
```

The refusal carries the comparison and the regions on purpose. A page can
be refused for a loss the converter did not name: `r-landing-tw`'s
multi-layer `box-shadow` vanishes because `parseShadow` in
`lib/canvas/design-effects.ts:11` mangles a computed value that starts
with a colour. Without the regions the agent would be told "does not
match" and nothing else.

### Step 4: An honest comparison

`lib/import/compare.ts`, pure functions over two decoded images and the
loss list. Port `pixels`, `channelDelta` and `diffShare` from the spike.
Do not port the spike's region explanation or its shift test.

- **Box agreement** compares converted nodes with the original elements'
  boxes, within 2 px, and leaves out wrapper nodes (ids starting `wrap-`)
  and text nodes that carry an `inline-style` loss, as the spike does.
  Counting every node, pixel-identical pages such as `b-cards` drop to
  0.85 and would lose `exact`.
- `unexplainedPixels(original, rerender, losses)`: pixels that differ by
  more than 16 on any channel AND lie in no loss's `box` grown by 2 px. A
  loss with a null box explains nothing. Pixels outside the two images'
  overlap count as differing.
- Do not add a rule that lets a loss explain what lies below it. It was
  tried: it brings most realistic pages to zero, and it is the spike's
  bug in another form.
- The verdict:
  - `exact`: no losses, box agreement 1, and 0 differing pixels at
    tolerance **4**. Tolerance 16 alone hides a whole-page background
    difference and `#EFEFEC` hairlines; the six subset pages are 0.000%
    even at tolerance 0, so this costs nothing.
  - `with-losses`: at least one loss, `unexplainedShare` at most 0.002,
    and box agreement at least 0.95.
  - otherwise **refuse**: "the converted design does not match the page,
    and the difference is not explained by a reported loss", with `check`,
    `unexplainedRegions`, the losses and the rules. This includes the case
    of no losses and a non-zero difference.

What this means in practice, from the prototype: a loss that does not move
layout (a one-sided border, an inline style, a list marker) gives
`with-losses`. A loss that moves content (an svg, a form field, a table, a
pseudo-element, `flex: 1`, an auto margin) shifts everything after it, so
the page is refused, with the loss named. Of the 17 non-subset pages, 2
are `exact`, 4 `with-losses` and 11 refused. That is the intended
behaviour for this version: the agent removes the construct and resubmits.

These thresholds are fixed by this plan. Do not tune them to make a
fixture pass.

### Step 5: The route and the tool

`app/api/agent/import-html/route.ts`, `POST`, shaped like the other agent
routes (authenticate first, then the guard with
`subjectKey: agentRateLimitSubject(preAuth)`, then project access):

- body: `{ projectId, html, rootSelector?, artboardName?, write?: boolean, includeImage?: boolean }`
- `maxBytes` 2.5 MB: JSON escaping can inflate a valid 1 MB page past 1.2
  MB. Vercel's limit is 4.5 MB.
- rate limit namespace `agent-import-html`, 30 per hour per user. This
  route spends no model call, so it does NOT consume the daily generation
  caps (`consumeAgentDailyCaps`); say so in a comment.
- At most one import in flight per caller: a second concurrent call gets
  429. Key it by the rate-limit subject, falling back to the caller's IP
  when the subject is null; release in `finally`. It is a module-level
  map, so it holds per server instance, and the service identity shares
  one slot. Say both in a comment.
- Run `importHtml`. **A finished import is returned with HTTP 200 whether
  `ok` is true or false.** `callStudioApi` in
  `lib/agent/mcp-tool-registry.ts` (lines 43 to 46) throws on any non-2xx
  and drops the body, so a refusal sent as a 4xx would reach the agent
  without its losses. 4xx and 5xx are only for auth, limits, bad input and
  crashes.
- If `ok` and `write` is true, add the tree as a desktop artboard through
  `applyCanvasAgentOperations` with `writeCanvasWithRebase`, as
  `app/api/agent/canvas/route.ts` does. That path validates and sanitises
  again; there is no second path. Take the new artboard's id from the
  `applied` entry `add_artboard:<id>`, and return it with the revision. If
  `write` is false or absent, write nothing.
- Never echo the submitted HTML. Never include `tree` in a refusal. An
  error message must never contain a slice of the HTML or of the
  converter's output.
- `export const maxDuration = 60`. The MCP route's own 60 seconds wraps
  this call, and a cold browser start counts against it.

Tool `import_html` in `lib/agent/mcp-tool-registry.ts`:

- description: `"Turn a page you wrote into an editable Studio OS design. The page must follow the authoring rules (call with rulesOnly true to read them): one #root, flex or grid containers, gap and padding instead of margins, plain CSS, no scripts, svg, forms, tables or pseudo-elements. Desktop width only. Returns fidelity exact, with-losses, or a refusal. Every loss names the element and the rule that avoids it; a refusal also says where the result differs. Anything that moves layout when dropped gets the page refused, so remove it and call again until fidelity is exact. Set write true to add the result to the canvas as an artboard."`
- input: `projectId?`, `html?`, `rootSelector?`, `artboardName?`, `write?`,
  `includeImage?`, `rulesOnly?`
- `rulesOnly: true` returns `authoringSubsetText()` without calling the
  route. Otherwise `html` is required.
- The default answer leaves out `tree` when `write` is true and leaves out
  `check.png` unless `includeImage`.

Add `import_html` to `extensions/cursor/skills/studio-canvas/SKILL.md`
line 43 with one workflow line: read the rules, write the page, import,
fix from the losses, then write.

### Step 6: The proof

Move fixtures to `scripts/fixtures/html-import/`: `subset/` (the spike's
`a-*`), `ordinary/` (the spike's `b-*`), `realistic/` (the 11 pages from
`plans/assets/030-realistic-fixtures/`), `hostile/` (see case 7). The
spike's `t-utility` page moves to `realistic/`.

`scripts/html-import-proof.ts`, registered as `proof:html-import`. With
`STUDIO_OS_DISABLE_SCREENSHOT=true` it runs the pure cases and prints one
SKIP line for the browser cases; without Chromium and without that
variable it fails.

Pure cases:

1. `unexplainedPixels`: a difference inside a loss box is explained; the
   same difference with the box 40 px away is not; a null box explains
   nothing; one loss in a corner does not explain a difference across the
   page (the spike's bug, as a test).
2. The verdict at each boundary, including: no losses with one differing
   pixel is a refusal; `exact` needs tolerance 4.
3. `authoringSubsetText()` is under 3,000 characters and has ten rules.
4. Validator comparison: a tree with
   `gridTemplate: "2fr repeat(4, 1fr)"` gives one `validator-rewrite`
   loss; a tree with `1fr 1fr` gives none; a style with `url(...)` that
   `sanitizeTreeStyles` removes gives one.
5. Input limits: over 1 MB, a non-string, a 101-character selector, a
   Tailwind CDN script (refused before any browser starts).

Browser cases:

6. **Subset.** Each of the six `subset/` pages: `ok`, `exact`, no losses.
7. **Hostile.** Rewrite the hostile fixtures to carry a `LISTENER`
   placeholder that the proof fills with its own loopback listener's
   address (today they point at `https://example.com`, so a listener sees
   nothing whether the lockdown works or not). Cover: iframe, object, meta
   refresh, a stylesheet link, `@import`, an `http:` image, preconnect,
   prefetch and prerender. Each is refused or reports the construct as a
   loss, and the listener sees 0 HTTP requests and 0 TCP connections. This
   case passes only after plan 028. If it is run before, the prerender
   page must make it FAIL, not skip.
8. **Pinned verdicts.** One table in the proof, one row per fixture in
   `ordinary/` and `realistic/`, with the expected verdict. From the
   prototype: `exact` for `b-cards` and `b-hero`; `with-losses` for
   `b-article`, `b-dashboard`, `b-landing` and `r-article`; refused for
   the rest (`r-landing-tw` and `t-utility` are refused before loading,
   for Tailwind). The proof checks:
   - every fixture's verdict equals its row; a change fails the proof
     until the row is updated in the same commit;
   - every `exact` result has 0 differing pixels at tolerance 4,
     recomputed by the proof from the two images, not taken from the
     result;
   - every `ok` result has `unexplainedShare` at most 0.002;
   - every refusal that got as far as comparing carries `check` and at
     least one `unexplainedRegions` entry.
   Print the table with losses, `unexplainedShare` and box agreement. If
   your run disagrees with a pinned verdict, do not change the row to
   match: find out why first, and report it. (The prototype ran before the
   same-backdrop change in Step 3.4 and the tolerance 4 rule; `r-article`,
   whose body is white, is the one most likely to move. Explain any move.)
9. **Named losses.** `r-footer` reports a `validator-rewrite` (line 9, the
   grid template). `r-pricing` reports `flex-grow` (line 30, `.plan ul`).
   `r-testimonials` reports `auto-margin` (line 19). `r-signin` reports
   `body-style` (line 10). `r-landing-tw` is refused with a reason that
   names Tailwind and rule 10 (line 7).
10. **No unloaded image stays.** A page with an image on
    `http://127.0.0.1:<listener>` converts with the image removed from the
    tree and a `blocked-resource` loss; a page with a 960 KB `data:` image
    reports it as a loss and the tree is under 256 KB.
11. **Limits.** A root 10,001 px tall is refused. An invalid selector is
    refused. A selector containing `"); alert(1); ("` is refused as
    invalid and nothing else happens.
12. **Speed.** Median under 8 seconds over the subset pages, none over 20
    seconds. Print the timings.
13. **Route and tool shape**, offline, in the style of
    `scripts/agent-runs-proof.ts` lines 170 to 188: the tool is
    registered; `rulesOnly` makes no HTTP call; `tree` is omitted when
    `write` is true; a refusal arrives as a 200 with its losses.

`scripts/security-regression-check.ts`: the agent-route checks use fixed
route lists (lines 132 to 161), not a walk of `app/api/agent/`. Add
`"import-html"` to both lists, and assert for it that
`authorizeAgentRequest(` comes before `readGuardedJson<`. Do NOT add it to
the daily-caps list at lines 164 to 168. Also assert that
`lib/import/import-html.ts` contains `lockDownPage(` and `withRenderCsp(`,
and that `lib/import/html-to-design.ts` does not build its evaluated
source with the selector in a template string.

Negative controls to run and report: restore "touches any loss explains
it" in `unexplainedPixels` (cases 1 and 8 fail); skip the validator
comparison (case 9 fails); keep an unloaded image (case 10 fails);
interpolate the selector (case 11 fails).

**Verify**: `npm run proof:html-import` exits 0 three times in a row with
no SKIP line.

### Step 7: Remove the spike, document, gate

1. Delete `scripts/spikes/html-import-spike.ts`,
   `scripts/spikes/html-import/` and `plans/assets/030-realistic-fixtures/`.
2. Spec status line: add "Built by plan 030 (narrow scope)". Change
   nothing else in the spec.
3. `docs/VERIFY.md`: a short section on `proof:html-import`.
4. Run every command in "Commands you will need".

## Test plan

- `scripts/html-import-proof.ts`, 13 cases, four negative controls.
- Regression: `proof:render-lockdown`, `proof:agent-platform`,
  `proof:agent-rate-limit`, `security:regression`, `proof:all` in both
  modes, the build.
- Not testable here: the route against a real project and token, and the
  serverless Chromium build. Say so, and give the owner one command to try
  on a preview.

## Done criteria

- [ ] The six subset pages import as `exact`
- [ ] Every ordinary and realistic page gets its pinned verdict (case 8), and no page is `ok` with `unexplainedShare` above 0.002
- [ ] The five named losses are reported (case 9)
- [ ] A refusal reaches the agent as a 200 with its losses and regions
- [ ] The loopback listener sees 0 requests and 0 connections in case 7, including prerender and prefetch
- [ ] `grep -rn "writeFile\|console.log(html" lib/import` prints nothing
- [ ] `ls scripts/spikes/html-import 2>/dev/null` prints nothing
- [ ] `npm run proof:all` exits 0 in both modes; `npm run build` exits 0
- [ ] The pull request has the verdict table and the four negative controls

## STOP conditions

- Plan 028 is not done (the precondition).
- A subset page that was 6 of 6 in the spike is no longer `exact` after the
  converter moves into a module, and the cause is not a mistake in the
  move.
- Making a fixture pass would need a change to `DesignNodeStyle`, the
  validator's rules, the exporter or the comparison thresholds.
- The loopback listener sees any request or connection.
- Your run disagrees with a pinned verdict in case 8 and you cannot
  explain why.
- A page comes back `ok` with visible differences and no way to
  detect them with per-pixel attribution. Report the page and the
  difference; do not loosen the check.
- An import takes more than 30 seconds, or the proof is flaky (fails more
  than once in ten runs without a code change).

## Maintenance notes

- **What to expect.** A loss that moves layout gets the page refused, by
  design. On the fixtures, 2 of 17 non-subset pages are exact, 4 import
  with losses and 11 are refused. If agents find that too strict in use,
  the fix is to convert more constructs, not to loosen the comparison.
- **A known converter bug.** `parseShadow` in
  `lib/canvas/design-effects.ts:11` mangles a computed `box-shadow` that
  starts with a colour, so multi-layer shadows vanish. Worth its own small
  plan; this plan only makes the result visible in a refusal's regions.
- **What this is.** A converter for pages written to ten rules, with a
  measuring step that refuses to call a wrong result a success. It is not
  an HTML importer for arbitrary pages. Say so wherever it is described.
- **What to widen next, and how to decide.** Case 8's table shows which
  losses real pages hit most. The review's count: one-sided borders, svg
  icons, form fields, pseudo-elements, margins. Per-side borders touch
  `lib/canvas/design-node.ts`, `design-style-to-css.ts`,
  `node-content-style.ts`, `design-node-to-tsx.ts`, the inspector, the
  validator, `sanitizeTreeStyles`, the prompt and the taste validator: a
  contract change with its own plan.
- **Round trip** needs the converter to collapse unstyled single-child
  `<div>`s and to read the exporter's button markup back as a button.
  Until then, importing an export doubles the tree.
- **Node addresses.** When plan 026 has landed, an imported node could
  carry where it came from in the agent's source (a selector), so a canvas
  change can be sent back with an address. That is the join between this
  plan and 026, and its own plan.
- **Reviewer attention.** Security review with live attacks against the
  route (a loopback listener, counted at the listener), and a read of the
  comparison for any way a loss can explain pixels it does not cover.
