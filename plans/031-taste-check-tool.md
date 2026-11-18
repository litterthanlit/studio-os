# Plan 031: An agent can ask whether a page or a canvas design is on the designer's taste, and gets a score, the problems by element, and a fix for each

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plan 028 must be DONE.
> `grep -c "fetchPublicResource" lib/render/browser.ts` must print 1 or
> more. If not, STOP: this plan loads caller-written HTML in the server's
> browser.
>
> **Drift check**: `git diff --stat 4154c8c..HEAD -- lib/canvas/design-node-taste-validator.ts lib/canvas/design-knobs.ts lib/canvas/directive-compiler.ts lib/verify/color.ts lib/render lib/agent/mcp-tool-registry.ts lib/agent/agent-design-state.ts app/api/agent scripts/security-regression-check.ts package.json`
> Plans 017, 018, 026 and 030 add tools and routes; additions there are
> expected. A change to a function this plan exports or calls by name
> (listed under "Current state") is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MEDIUM. A second server path that loads caller-written HTML in
  the render browser (plan 030 is the first). Contained by plan 028, by
  limits, and by never storing the HTML. No model call, no canvas write.
- **Depends on**: 028 (hard, done). Independent of 030: either may land
  first.
- **Category**: feature (agent platform)
- **Planned at**: commit `4154c8c` on `main`, 2026-11-18

## Why this matters

The owner's position is that Studio OS is the taste and verification
layer for agents that design in code. Today the taste checks exist, and an
agent cannot reach them:

- `validateDesignNodeTaste` and `scoreDesignNodeTaste` decide whether a
  generated design is on taste. Only the generation route calls them. Their
  findings are totals ("Uses 3 off-palette colors"), with no element and no
  fix.
- `submit_screenshot_for_review` asks a model to rate a screenshot. It
  needs references and a model key, costs money, is not repeatable, and
  returns a sentence per dimension.
- Nothing checks a page the agent wrote in HTML.

A competitor (Rams, see `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
section 1.5 once pull request 53 is merged) reviews agent-written
interface code against one fixed rulebook, gives a score from 0 to 100,
and hands back patches. Its loop is: check, fix, check again. This plan
builds the same loop against the one thing Rams does not have, this
designer's taste profile.

One tool, `check_taste`. The agent sends a page (or names an artboard). It
gets a score from 0 to 100, the problems ranked by how many points each
costs, the elements involved, and a fix for each. It applies the fixes and
calls again; the answer says which problems are gone.

The check is deterministic. The same page and the same taste give the
same score, so an agent can trust that a higher score means a real fix.

## Decisions already made (do not reopen)

| Question | Decision for this plan |
|---|---|
| Model call | None. Rules and measurements only. The model-rated screenshot score stays where it is, in `submit_screenshot_for_review` |
| Inputs | `html` (a static page) or `artboardId` (a design on the canvas). Not a screenshot, not a URL |
| One measurement path | Both inputs are rendered, and one in-page collector measures the elements. One rule set runs on what it measured. An artboard is rendered with `buildRenderDocument`, so its elements carry `data-node-id` |
| Targets | From the existing code, not new tables: palette from `deriveDesignKnobs(...).color.palette`, fonts as `validateDesignNodeTaste` picks them, padding from `targetPaddingForDensity`, radius from `targetRadiusForKnob` |
| Whose taste | The project's stored taste profile only. The caller cannot pass one: an agent must not be able to pass by bringing its own taste |
| Fidelity mode | `"balanced"`, fixed |
| Structure rules (card grid, pricing, avoid list) | Artboards only, from `validateDesignNodeTaste`. For HTML they are listed under `notChecked` |
| Screen sizes | HTML: 1440, 1024, 768 and 390 px by default. Taste is measured at the first width; the others are checked for sideways scrolling only. An artboard is rendered at its own breakpoint width only: a design does not resize |
| Scripts | Do not run (`lockDownPage`). A page that needs scripts to show anything is refused with a message that says so |
| Writes | None. The tool returns fixes; the agent applies them with `patch_node` or in its own code |
| Accessibility rulebook | Out of scope. `lib/verify/checks` already has ten checks for designs; exposing them is a separate plan |

## Current state

Line numbers are for commit `4154c8c`.

**Taste rules for trees.** `lib/canvas/design-node-taste-validator.ts`:

- `validateDesignNodeTaste(args)` (line 178) takes `tree`, `tasteProfile`,
  `intentProfile`, `knobVector`, `directives`, `fidelityMode` and returns
  `{ passed, score, violations, repairable, metrics }`. A violation is
  `{ severity: "hard" | "soft", dimension, message, repair? }`.
- Expected fonts (lines 187, 188):
  `stringDirective(directives.hard, "headingFont") ?? tasteProfile.userOverrides?.headingFont ?? tasteProfile.typographyTraits.recommendedPairings[0]`,
  and the same with `bodyFont` and index 1.
- Heading text is `fontSize >= 28`; body text is `12 <= fontSize <= 18`
  (lines 131, 132).
- Private helpers this plan exports: `nearestPaletteColor(color, palette, role)`
  (line 420), `fontMatches(actual, expected)` (line 453),
  `targetPaddingForDensity(density)` (line 457),
  `targetRadiusForKnob(radius)` (line 463).
- Colours allowed off the palette (`isAllowedPaletteException`, line 470):
  pure white or black text.

**How a caller builds the inputs** (`scripts/design-node-taste-proof.ts`
lines 255 to 263):
`deriveDesignKnobs({ tasteProfile, intentProfile, fidelityMode: "balanced" })`
and `compileTasteToDirectives(tasteProfile, "balanced")`.
`knobs.color.palette` holds the taste's suggested colours, or
`userOverrides.palette` when the designer set one
(`lib/canvas/design-knobs.ts` lines 134 and 190).

**Colour maths.** `lib/verify/color.ts`: `parseColor`, `toHex`,
`colorDistance` (OKLab). `lib/verify/checks/tokens.ts` line 7 treats a
distance of 3 or less as the same colour (`TOKEN_MATCH_DELTA_E`).

**Rendering.** `lib/render/browser.ts`: `launchRenderBrowser()` (line 59),
`lockDownPage(page, "design")` (line 164: no scripts; only data URLs, font
stylesheets, fonts and images from public https addresses).
`lib/render/render.ts`: `withRenderCsp(html, "design")` (line 48),
`buildRenderDocument(tree)` (line 55, `data-node-id` on every node, body
background `#FAFAF8`). `lib/render/measure.ts` shows the pattern for a
function that is serialised into the page: it must not call anything
outside its own body, and the page needs a no-op `__name` first
(`render.ts`, `MEASURE_IN_PAGE`).

**Taste for a project.** `resolveAgentDesignState({ auth, projectId })` in
`lib/agent/agent-design-state.ts` returns `tasteProfile` (null when the
project has none) and `source.tasteProfile`.

**How an agent route is guarded** (`app/api/agent/review-implementation/route.ts`
lines 33 to 86): `authorizeAgentRequest(req)`, then
`readGuardedJson(req, { requireAuth: false, maxBytes, rateLimit: { namespace, limit, windowMs, subjectKey: agentRateLimitSubject(preAuth) } })`,
then `authorizeAgentProjectAccess(req, projectId, preAuth)`. The canvas is
read with `agentLoadCanvas` and `normalizeRemoteCanvasState`; an artboard's
tree with `getNodeTree`; its width with `BREAKPOINT_WIDTHS` (desktop 1440,
mobile 375). `scripts/security-regression-check.ts` (the list that starts
at "agent routes rate-limit by the authenticated subject") names the
routes it checks; a new route is unchecked until added.

**Tools** are registered in `lib/agent/mcp-tool-registry.ts` with
`server.registerTool`. `callStudioApi` (line 30) throws on any non-2xx and
keeps only the `error` string. The tool list agents read is in
`extensions/cursor/skills/studio-canvas/SKILL.md` ("Tools already
registered on the live server").

**Proofs** are `scripts/*-proof.ts`, registered as `proof:<name>` in
`package.json`. CI runs with `STUDIO_OS_DISABLE_SCREENSHOT=true` and has
no Chromium (finding T-25), so a proof that only runs in a browser proves
nothing there.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | 0 errors |
| This plan's proof | `npm run proof:taste-check` | exit 0, no SKIP line |
| Same, as CI runs it | `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:taste-check` | exit 0, one SKIP line for the browser cases, every rule case run |
| Taste proofs | `npm run proof:design-node-taste`, `npm run proof:app-ui-capability` | exit 0 |
| Lockdown | `npm run proof:render-lockdown` | exit 0 |
| Security checks | `npm run security:regression` | exit 0 |
| All proofs | `npm run proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | `N/N passed` in both |
| Build | `npm run build` | exit 0 |

`proof:render-parity` fails about one run in four on unrelated code
(T-22); re-run it alone before blaming this change. Proof runs rewrite
`docs/proofs/convex-canvas-limits.json`; restore it before committing. Do
not contact Convex.

## Scope

**In scope:**

- `lib/canvas/design-node-taste-validator.ts`: add `export` to four
  helpers. No behaviour change.
- `lib/taste-check/` (new): `types.ts`, `collect-in-page.ts`,
  `targets.ts`, `score.ts`, `load-page.ts`, `check-taste.ts`
- `app/api/agent/check-taste/route.ts` (new)
- `lib/agent/mcp-tool-registry.ts`: one tool
- `scripts/taste-check-proof.ts` (new), fixtures under
  `scripts/fixtures/taste-check/`, `package.json` (one script),
  `scripts/run-all-proofs.ts` only if proofs are listed there by hand
- `scripts/security-regression-check.ts`: the new route
- `extensions/cursor/skills/studio-canvas/SKILL.md`, `docs/VERIFY.md`

**Out of scope:**

- Any change to what `validateDesignNodeTaste` decides, to the scorer, or
  to generation.
- A model-rated score, references, or screenshots as input.
- Capturing a running app (a React app with linked stylesheets). See
  "Maintenance notes".
- A panel in the editor.
- Storing the submitted HTML or the result.
- Sharing a page loader with plan 030. If `lib/import/import-html.ts`
  exists when you start, leave it alone.

## Git workflow

Branch from `main`. One commit per step. One pull request. Do not merge it.

## Steps

### Step 1: Export four helpers

In `lib/canvas/design-node-taste-validator.ts` add `export` to
`nearestPaletteColor`, `fontMatches`, `targetPaddingForDensity` and
`targetRadiusForKnob`. Change nothing else.

**Verify**: `npm run typecheck`, `npm run proof:design-node-taste`.

### Step 2: Types and targets

`lib/taste-check/types.ts`:

```ts
/** One visible element, as the browser measured it. */
export type PageElement = {
  /** `data-node-id` when present, else a selector path such as `main>section:nth-of-type(2)>h2`. */
  key: string;
  nodeId?: string;
  tag: string;
  box: { x: number; y: number; width: number; height: number };
  /** Characters of text directly inside this element (not in children), and the first 40. */
  textLength: number;
  text?: string;
  /** Computed text colour, `rgba(...)`. Present when textLength > 0. */
  color?: string;
  /** The element's own background colour when it is not transparent. */
  fill?: string;
  /** True when the fill has alpha below 1, or the element has a background image or gradient. */
  fillUndecided: boolean;
  /** First family in the computed font-family, without quotes. */
  fontFamily: string;
  /** False when the browser did not load that family and is showing a fallback. */
  fontLoaded: boolean;
  fontSize: number;
  /** Top-left radius in px; 999 when it is at least half the shorter side. */
  radius: number;
  hasBorder: boolean;
  hasShadow: boolean;
  isImage: boolean;
};

export type PageSection = {
  key: string;
  nodeId?: string;
  box: PageElement["box"];
  /** Space above the first content and below the last content inside the section, in px. */
  spaceAbove: number;
  spaceBelow: number;
};

export type PageFacts = {
  viewport: { width: number };
  document: { width: number; height: number };
  elements: PageElement[];
  sections: PageSection[];
  /** True when more than MAX_ELEMENTS were visible. */
  truncated: boolean;
};

export type TasteTargets = {
  palette: string[];
  headingFont: string | null;
  bodyFont: string | null;
  sectionPadding: { min: number; max: number };
  radius: { min: number; max: number };
  /** True when the taste asks for no shadows. */
  noShadow: boolean;
};

export type TasteDimension = "palette" | "typography" | "spacing" | "shape";

export type TasteFix =
  | { kind: "css"; selector: string; declarations: Record<string, string> }
  | { kind: "patch_node"; nodeId: string; style: Record<string, unknown> };

export type TasteIssue = {
  /** Stable for the same page: `${rule}:${detail}`. */
  id: string;
  dimension: TasteDimension;
  /** One plain sentence. */
  message: string;
  measured: string;
  expected: string;
  /** How many elements, and the first five. */
  count: number;
  elements: Array<{ key: string; nodeId?: string; text?: string }>;
  /** Points of the total score this issue costs. */
  impact: number;
  /** One fix per listed element. */
  fixes: TasteFix[];
};

export type TasteCheckResult = {
  scoreVersion: 1;
  score: number;
  pass: boolean;
  dimensions: Array<{ id: TasteDimension; score: number | null; skipped?: string; summary: string }>;
  issues: TasteIssue[];
  moreIssues: number;
  /** Artboards only: findings from validateDesignNodeTaste that name no element. */
  structure: Array<{ severity: "hard" | "soft"; message: string }>;
  /** HTML only: widths where the page scrolls sideways. */
  responsive: Array<{ width: number; overflowPx: number; element?: string }>;
  notChecked: string[];
  targets: TasteTargets;
  widths: number[];
  compared?: { resolved: string[]; remaining: string[]; added: string[] };
};
```

`lib/taste-check/targets.ts` exports
`tasteTargets(taste: TasteProfile): { targets: TasteTargets; knobs: DesignKnobVector; directives: CompiledDirectives }`:

- `knobs = deriveDesignKnobs({ tasteProfile: taste, intentProfile: null, fidelityMode: "balanced" })`
- `directives = compileTasteToDirectives(taste, "balanced")`
- `palette`: `knobs.color.palette`, each expanded to six-digit lower-case
  hex; entries that `parseColor` cannot read are dropped
- `headingFont`, `bodyFont`: the expression at validator lines 187 and
  188. `stringDirective` is private; inline
  `directives.hard.find((d) => d.dimension === "headingFont")?.value` and
  keep it only when it is a string
- `sectionPadding`: `targetPaddingForDensity(knobs.layout.density)`
- `radius`: `targetRadiusForKnob(knobs.components.radius)`
- `noShadow`: `taste.imageTreatment.shadow === "none"`

**Verify**: `npm run typecheck`.

### Step 3: The collector

`lib/taste-check/collect-in-page.ts` exports one function,
`collectPageFacts(rootSelector: string | null, maxElements: number): PageFacts`,
written like `measureRenderedNodes`: it runs in the browser, is serialised
with `.toString()`, and calls nothing outside its own body. Export
`MAX_ELEMENTS = 5000`.

1. **Root.** With a selector, `document.querySelector(rootSelector)`;
   null means the caller's selector matched nothing (the loader refuses).
   Without one: the first of `[data-node-id]`, `#root`, `main`, `body`
   that exists.
2. **Visible elements** under the root, in document order, up to
   `maxElements`: box wider and taller than 0, `display` not `none`,
   `visibility` `visible`, `opacity` above 0, tag not `script`, `style`,
   `template`, `noscript`. Stop at the limit and set `truncated`.
3. **Per element**, from `getBoundingClientRect` (relative to the root's
   top-left) and `getComputedStyle`:
   - `key`: `dataset.nodeId`, else the path from the root built from
     `tag:nth-of-type(n)` joined with `>`, dropping `:nth-of-type(1)` when
     the element is the only one of its tag among its siblings
   - `textLength` and `text`: the trimmed text of the element's own text
     nodes (child nodes of type 3), whitespace collapsed
   - `color` when `textLength > 0`
   - `fill`: `backgroundColor` when its alpha is above 0;
     `fillUndecided` when that alpha is below 1 or `backgroundImage` is
     not `none`
   - `fontFamily`: the first family, quotes removed; `fontLoaded`:
     `document.fonts.check('16px "<family>"')`, and true for the generic
     names `serif`, `sans-serif`, `monospace`, `system-ui`, `ui-sans-serif`,
     `ui-serif`, `ui-monospace`
   - `fontSize`; `radius` from `borderTopLeftRadius` (a percentage counts
     against the shorter side; at least half the shorter side is 999)
   - `hasBorder`: any side has width above 0 and style not `none`;
     `hasShadow`: `boxShadow` not `none`; `isImage`: tag `img`, `picture`,
     `video` or `svg`
4. **Sections.** Start at the root. While the current element has exactly
   one visible element child and no own text, descend. The visible element
   children of where that stops, each at least 120 px tall, are the
   sections. For each, content is every visible descendant with own text
   or `isImage`. `spaceAbove` is the smallest content top minus the
   section top; `spaceBelow` is the section bottom minus the largest
   content bottom. A section with no content is left out.
5. `document`: `scrollWidth` and `scrollHeight` of
   `document.scrollingElement`.

**Verify**: `npm run typecheck`. The proof in Step 7 runs it.

### Step 4: The rules and the score

`lib/taste-check/score.ts` exports
`scoreTaste(facts: PageFacts, targets: TasteTargets): Pick<TasteCheckResult, "score" | "dimensions" | "issues" | "moreIssues">`.
It is a pure function: no browser, no clock, no randomness. Constants,
exported:

```ts
export const PALETTE_MATCH_DELTA_E = 3;      // same as TOKEN_MATCH_DELTA_E in lib/verify/checks/tokens.ts
export const HEADING_MIN_PX = 28;            // as the tree validator
export const BODY_MIN_PX = 12;
export const BODY_MAX_PX = 18;
export const SHAPE_MIN_SIDE_PX = 24;
export const WEIGHTS = { palette: 30, typography: 30, spacing: 20, shape: 20 } as const;
export const PASS_SCORE = 80;
export const MAX_ISSUES = 25;
```

Each dimension produces a share from 0 to 1, or is skipped with a reason.
A dimension's score is `Math.round(share * 100)`.

**Palette.** Skipped when `targets.palette` is empty ("the taste profile
has no palette").

- Fills: every element with a `fill` and `fillUndecided` false, weighted
  by box area clipped to the document. Text: every element with
  `textLength > 0`, weighted by `textLength`.
- A colour is on palette when `colorDistance` to some palette colour is at
  most `PALETTE_MATCH_DELTA_E`. Text that is exactly `#ffffff` or
  `#000000` is allowed, as in the validator.
- `share` is the mean of the on-palette share of fill weight and the
  on-palette share of text weight. With no fills, or no text, use the one
  that exists.
- One issue per distinct off-palette colour and role, id
  `palette-fill:<hex>` or `palette-text:<hex>`. Its fix replaces the
  colour with `nearestPaletteColor(hex, targets.palette, role)`, role
  `"background"` for fills and `"text"` for text: CSS `background-color`
  or `color`; for an element with a `nodeId`, `patch_node` with style
  `{ background }` or `{ foreground }`.

**Typography.** Skipped when both fonts are null.

- Heading text: `fontSize >= HEADING_MIN_PX`, or tag `h1`, `h2` or `h3`.
  Body text: every other element with text and
  `BODY_MIN_PX <= fontSize <= BODY_MAX_PX`.
- A text element is right when `fontMatches(fontFamily, expected)` and
  `fontLoaded`. `share` is the mean of the right share of heading
  characters and of body characters, over the groups that have an
  expected font and at least one element.
- One issue per wrong family and group, id `font-heading:<family>` or
  `font-body:<family>`. When the family matches and `fontLoaded` is false,
  the id is `font-not-loaded:<family>` and the message says the font is
  named and a fallback is showing, so the page must load it. Fix: CSS
  `font-family: "<expected>"`; `patch_node` with `{ fontFamily }`.

**Spacing.** Skipped when there are no sections.

- A section's padding is `(spaceAbove + spaceBelow) / 2`. It is right when
  it lies within `targets.sectionPadding`.
- `share` is the right share of sections, by count.
- One issue per wrong section, id `section-padding:<key>`. Fix: CSS on the
  section's selector, `padding-top` and `padding-bottom` set to the
  nearest bound. For an artboard, no fix: the space may come from a child,
  and the message says to raise the section's top and bottom padding to
  the bound.

**Shape.** Skipped when no element qualifies.

- Radius is checked on elements that have a `fill`, a border or
  `isImage`, are at least `SHAPE_MIN_SIDE_PX` on both sides, are narrower
  than 90% of the viewport, and are not sections. Right when `radius` lies
  within `targets.radius`.
- When `targets.noShadow`, every element with `hasShadow` is wrong.
- `share` is the right share of the radius elements, by count; when
  `noShadow` applies and any element has a shadow, it is the mean of that
  and the share of those radius elements without a shadow.
- One issue per distinct wrong radius value, id `radius:<px>`, fix
  `border-radius` (or `borderRadius`) set to the nearest bound. One issue
  `shadow` listing the shadowed elements, fix `box-shadow: none`; no
  `patch_node` fix (shadows are stored as effects; say to remove the
  shadow effect).

**Total.** `score` is the weighted mean of the dimension scores that ran,
using `WEIGHTS`, rounded. When every dimension is skipped, throw
`new Error("The taste profile has nothing this check can measure")`.

**Impact.** An issue's `impact` is the points the total would gain if only
that issue were fixed: recompute the dimension share with that issue's
elements counted as right, and take the difference in total, to one
decimal place. Sort issues by impact, largest first, then by id. Keep the
first `MAX_ISSUES`; `moreIssues` is how many were cut. Each issue lists at
most five elements and five fixes; `count` is the full number.

**Verify**: `npm run typecheck`. The rule cases in Step 7 run without a
browser.

### Step 5: Load and check

`lib/taste-check/load-page.ts` exports
`measurePage(input: { html: string; rootSelector?: string; widths: number[] }): Promise<{ facts: PageFacts; overflow: Array<{ width: number; overflowPx: number; element?: string }> }>`.

1. One browser from `launchRenderBrowser()`, one page,
   `lockDownPage(page, "design")`, timezone UTC, reduced motion, as
   `renderDocument` does. Close the browser in `finally`.
2. Viewport `widths[0]` by 900. Then
   `page.setContent(withRenderCsp(html, "design"), { waitUntil: "networkidle0", timeout: 15_000 })`.
   A timeout is a refusal. After loading, `page.url()` must still be
   `about:blank`; otherwise refuse.
3. `await page.evaluate(() => document.fonts.ready)`.
4. Run the collector. Pass `rootSelector` and `MAX_ELEMENTS` as arguments
   to `page.evaluate`, never by building them into the source string.
5. Refuse, with these messages, when: the selector matched nothing ("no
   element matches rootSelector"); `facts.truncated` ("the page has more
   than 5,000 visible elements"); the document is taller than 20,000 px;
   or no element has text and none is an image ("the page rendered empty;
   scripts do not run here, so send the built HTML with its CSS inline").
6. For each further width: `page.setViewport({ width, height: 900 })`,
   wait two animation frames, read `scrollWidth` of the scrolling element.
   When it exceeds the width by more than 1 px, record the excess and the
   `key` of the first element, in document order, whose right edge is
   past the viewport width and that has no child also past it. Compute
   that key in the page with the same path rule as the collector.

A refusal is a thrown `TasteCheckRefusal` (a small error class in
`types.ts` with a `message` safe to show: it never contains page text).

`lib/taste-check/check-taste.ts` exports:

```ts
export async function checkTaste(input: {
  taste: TasteProfile;
  source:
    | { kind: "html"; html: string; rootSelector?: string; widths?: number[] }
    | { kind: "artboard"; tree: DesignNode; width: number };
  previousIssueIds?: string[];
  /** Seam for proofs. */
  measure?: typeof measurePage;
}): Promise<TasteCheckResult>
```

- **HTML.** Limits first: `html` at most 1 MB of UTF-8; `rootSelector` at
  most 100 characters; `widths` one to four integers from 320 to 2560,
  default `[1440, 1024, 768, 390]`. Refuse a page with a `<script>` whose
  `src` host is `cdn.tailwindcss.com` or whose path contains
  `@tailwindcss/browser`: "this page relies on the Tailwind CDN script,
  which does not run here; send compiled CSS". Then `measurePage`.
  `notChecked` is
  `["structure and avoid-list patterns (canvas designs only)", "type scale", "imagery", "colours with transparency or over images"]`.
- **Artboard.** `measurePage({ html: buildRenderDocument(tree), widths: [width] })`.
  `responsive` is empty. Then
  `validateDesignNodeTaste({ tree, tasteProfile: taste, intentProfile: null, knobVector: knobs, directives, fidelityMode: "balanced" })`,
  and `structure` is its violations whose dimension is `intent`,
  `imagery` or `cta`, or whose dimension is `structure` with
  `repair === "regenerate-section"`. The validator's palette, font,
  padding and radius findings are dropped: the rules above report the
  same things by element. `notChecked` is
  `["colours with transparency or over images"]`.
- `scoreTaste(facts, targets)`. For an artboard, subtract 10 from the
  score for each hard `structure` entry and 4 for each soft one, not below
  0.
- `pass`: `score >= PASS_SCORE` and no hard `structure` entry.
- `compared`, when `previousIssueIds` is given (at most 200 strings of at
  most 200 characters): `resolved` are previous ids not present now,
  `remaining` are in both, `added` are new. Compare against every issue
  found, including those cut by `MAX_ISSUES`.

**Verify**: `npm run typecheck`.

### Step 6: The route and the tool

`app/api/agent/check-taste/route.ts`, `POST`, guarded like
`review-implementation`:

- body: `{ projectId, html?, artboardId?, rootSelector?, widths?, previousIssueIds?, targetsOnly? }`.
  Exactly one of `html`, `artboardId` or `targetsOnly: true`; otherwise 400.
- `maxBytes` 2.5 MB (JSON escaping inflates a 1 MB page).
- rate limit namespace `agent-check-taste`, 60 per hour. No model call, so
  it does not consume the daily generation caps; say so in a comment.
- At most one check in flight per caller: a second concurrent call gets
  429. Key by the rate-limit subject, falling back to the caller's IP;
  release in `finally`. It is a module-level map, so it holds per server
  instance; say so in a comment.
- `projectId` is required. After `authorizeAgentProjectAccess`, load the
  taste with `resolveAgentDesignState({ auth: agentConvexAuthFromResult(auth), projectId: auth.projectId! })`
  and no `tasteProfile` argument. No taste: 400,
  `"This project has no taste profile yet. Add references and extract taste in Studio OS, then check again."`
- `targetsOnly`: return `{ targets }` from `tasteTargets`.
- `artboardId`: load the canvas as `review-implementation` does; 404 when
  the artboard is missing or is not a DesignNode artboard; width from
  `BREAKPOINT_WIDTHS`.
- A `TasteCheckRefusal` is a 400 with its message. Any other error is a
  502 with the fixed text `"Taste check failed"`.
- Never echo the HTML. Never log the HTML, an element's text or a
  selector. An error message must never contain a slice of the HTML.
- `export const maxDuration = 60`.

Tool `check_taste` in `lib/agent/mcp-tool-registry.ts`:

- description: `"Check a page or a canvas design against this project's taste profile. Send html (a static page with its CSS inline; scripts do not run) or artboardId. Returns a score from 0 to 100, the problems ranked by the points each costs, the elements involved, and a fix for each: CSS for a page, a patch_node style for a canvas design. Apply the fixes and call again with previousIssueIds to see which are resolved. Call with targetsOnly true to read the palette, fonts, section spacing and corner radius before you design. The same input always gives the same score."`
- input: `projectId?`, `html?`, `artboardId?`, `rootSelector?`, `widths?`,
  `previousIssueIds?`, `targetsOnly?`

Add `check_taste` to the tool list in
`extensions/cursor/skills/studio-canvas/SKILL.md`, with one workflow line:
read the targets, design, check, apply the fixes, check again until
`pass` is true.

Add `"check-taste"` to the route list in
`scripts/security-regression-check.ts` ("agent routes rate-limit by the
authenticated subject"), and one check that the route file contains
neither `tasteProfile:` in its body type nor `console.` followed by `html`.

**Verify**: `npm run typecheck`, `npm run security:regression`,
`npm run proof:agent-platform`.

### Step 7: The proof

`scripts/taste-check-proof.ts`, registered as `proof:taste-check`. One
taste profile for every case, written in the proof: palette `#FAFAF8`,
`#FFFFFF`, `#1A1A1A`, `#4B57DB`; pairing `["Georgia", "Arial"]` (system
fonts, so no network is needed); density `spacious`; corner radius
`subtle`; shadow `none`. Print the targets it yields and assert them, so a
change to the knob tables shows up here.

**Part A: rule cases, no browser.** Hand-written `PageFacts` objects.
These run in CI.

| Case | Asserts |
|---|---|
| on taste | score 100, no issues, pass |
| one off-palette fill covering a quarter of the fill area | palette score between 80 and 90; one issue `palette-fill:<hex>`; its fix names the nearest palette colour for a background |
| body text in a wrong font, 60% of body characters | one issue `font-body:<family>`; typography score 70 |
| expected font named and not loaded | one issue `font-not-loaded:<family>` |
| two of four sections tighter than the minimum | spacing score 50; two issues; each fix sets both paddings to the minimum |
| a 16 px radius on three cards, target 0 to 12 | one issue `radius:16` with `count` 3 |
| shadows when the taste says none | one issue `shadow` |
| white text on an accent fill | no palette issue |
| empty palette | palette skipped with a reason; score is the mean of the rest |
| nothing measurable | throws |
| impact | for the off-palette case, `impact` equals the score gained when that colour is replaced, within 0.1 |
| issue cap | 40 distinct off-palette colours give 25 issues and `moreIssues` 15 |
| determinism | the same facts scored twice give deeply equal results |
| compared | given the ids of a first check and facts with one issue fixed, `resolved` holds that id only |

**Part B: browser cases.** When `STUDIO_OS_DISABLE_SCREENSHOT=true`, print
one SKIP line for this part and continue to exit 0. Without that variable
and without Chromium, fail. Fixtures in `scripts/fixtures/taste-check/`,
each a complete static page with inline CSS:

| Fixture | Asserts |
|---|---|
| `on-taste.html` | pass; score at least 95; no `responsive` entries |
| `off-palette.html` | fails on palette only; the issue's element key resolves with `document.querySelector` to the offending element |
| `wrong-font.html` | fails on typography only |
| `tight.html` | fails on spacing only |
| `overflow.html` (a fixed 900 px wide block) | `responsive` has entries for 768 and 390 and none for 1440 or 1024; the element key names the block |
| `script-only.html` (content added by a script) | refused with the "rendered empty" message |
| `tailwind-cdn.html` | refused before loading |
| fix loop | take `off-palette.html`, append a `<style>` built from the returned CSS fixes (`selector { declarations }`), check again with `previousIssueIds`: every previous id is in `resolved`, and the page passes |
| artboard | a small DesignNode tree with one off-palette button: the issue lists that node's id and a `patch_node` fix; applying the fix's style to the tree and checking again resolves it |
| artboard structure | a tree with a card grid under an editorial taste: `structure` has a hard entry and `pass` is false |
| same input twice | deeply equal results |
| hostile | a page with `<meta http-equiv="refresh">` is refused; a page with `<link rel="prerender" href="http://127.0.0.1:9/">` checks normally and the lockdown proof's sink sees nothing (reuse the pattern in `scripts/render-lockdown-proof.ts`) |

**Verify**: both proof commands in "Commands you will need", then
`npm run proof:all` in both modes, then `npm run build`.

### Step 8: Document

- `docs/VERIFY.md`: one section, "Taste check", with the two proof
  commands and what each part proves.
- `plans/README.md`: status row.

## Test plan

Step 7 is the test. Part A proves the rules and the score with no browser,
so CI covers them. Part B proves that what the browser measures feeds the
rules, that a fix returned by the tool resolves the issue it came with,
and that the load path refuses what it should.

## Done criteria

- [ ] `check_taste` is registered and listed in the skill file
- [ ] `npm run proof:taste-check` exits 0 with no SKIP line; with
      `STUDIO_OS_DISABLE_SCREENSHOT=true` it exits 0, prints one SKIP line
      and runs every Part A case
- [ ] The fix loop case passes: the tool's own fixes resolve its own issues
- [ ] `npm run proof:design-node-taste` and `npm run proof:app-ui-capability`
      still pass (the exports changed nothing)
- [ ] `npm run security:regression` passes and names the new route
- [ ] `npm run proof:all` passes in both modes; `npm run build` exits 0
- [ ] The route makes no model call, writes nothing, and logs no page content

## STOP conditions

- A function named under "Current state" has changed its signature or its
  decision since `4154c8c`.
- `knobs.color.palette` is empty for the proof's taste profile. The plan
  assumes it carries the suggested colours.
- An on-taste fixture cannot reach a score of 95 without changing a
  constant in Step 4. Report the measured numbers; do not tune the
  constants to fit.
- The fix loop cannot pass because a returned selector does not select
  the element, or the nearest palette colour is not within
  `PALETTE_MATCH_DELTA_E` of a palette colour.
- The same input gives two different results.
- Passing a proof needs a change to `validateDesignNodeTaste`, the
  scorer, `lockDownPage` or `launchRenderBrowser`.
- A check of the 1 MB limit page takes more than 30 seconds locally.

## Maintenance notes

- **The weights and the pass mark are a first version.** `scoreVersion`
  is in every result so they can change. The right way to tune them is
  against the designer's own labels (`lib/verify/agreement.ts`), not by
  eye.
- **Two sets of taste rules now exist**: the tree validator (totals, used
  by generation) and this one (by element, used by agents). They share
  targets and helpers. A later plan should make generation use this one
  and retire the totals.
- **A running app cannot be checked yet.** The check needs a static page
  with inline CSS, and scripts do not run. The next step is a small local
  command that captures a running page (the rendered DOM with its
  stylesheets inlined) and sends it. `scoreTaste` takes plain measured
  facts for this reason: a local collector can also run
  `collectPageFacts` in the developer's own browser and send the facts.
- **Not on every pull request yet.** The master plan's Atlas check (M5)
  is this check run per screen and per state in CI. This plan is its
  first slice.
- **Shared loader.** Plan 030 has its own code that loads caller HTML in
  the render browser. Once both plans are merged, one module should own
  that.
- Section spacing is measured as the space around content, which differs
  from the validator's average of a section's four paddings. For an
  artboard the validator's padding finding is dropped in favour of this
  one.
- Borders are not checked against the palette.
