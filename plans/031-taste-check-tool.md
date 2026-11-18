# Plan 031: An agent can ask whether a page or a canvas design is on the designer's taste, and gets a verdict, a plain reading per area, the problems by element, and a fix for each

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
gets a verdict (on taste, close, or off taste), one plain reading for each
of four areas ("71% of filled area uses your palette"), the problems in
order of how much of the page each affects, the elements involved, and a
fix for each. It applies the fixes and calls again; the answer says which
problems are gone.

There is no grade. Rams grades quality from 0 to 100; a second grade would
invite the same question ("what is a good score?") and say the wrong
thing. This check says what matches this designer and what does not.

The check is deterministic. The same page and the same taste give the
same answer, so an agent can trust that a resolved problem is a real fix.

## Decisions already made (do not reopen)

| Question | Decision for this plan |
|---|---|
| Model call | None. Rules and measurements only. The model-rated screenshot score stays where it is, in `submit_screenshot_for_review` |
| Inputs | `html` (a static page) or `artboardId` (a design on the canvas). Not a screenshot, not a URL |
| One measurement path | Both inputs are rendered, and one in-page collector measures the elements. One rule set runs on what it measured. An artboard is rendered with `buildRenderDocument`, so its elements carry `data-node-id` |
| Targets | From the existing code, not new tables: palette from `deriveDesignKnobs(...).color.palette`, fonts as `validateDesignNodeTaste` picks them, padding from `targetPaddingForDensity`, radius from `targetRadiusForKnob` |
| Result style | **Owner decision, 2026-11-18: a verdict and readings, no score.** No number from 0 to 100 appears anywhere in the result, in total or per area. Readings are facts with units (a share of area or text, a count of sections). The ordering of problems uses weights that stay inside the tool |
| Verdict | `on-taste`: every measured area matches (0.9 or more) and no structure finding. `close`: no area is off (each 0.7 or more) and no hard structure finding. `off-taste`: otherwise. A weighted total was tried on a prototype and let a whole area fail, so there is none |
| Fonts | Judged by name. "Did not load" is reported only for a font the page itself declares. Whether a system font is installed is not checked: the server's fonts are not the user's |
| Fix colours | The nearest palette colour of similar colourfulness, computed here. Not the validator's `nearestPaletteColor` |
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
- Expected fonts (lines 192, 193):
  `stringDirective(directives.hard, "headingFont") ?? tasteProfile.userOverrides?.headingFont ?? tasteProfile.typographyTraits.recommendedPairings[0]`,
  and the same with `bodyFont` and index 1.
- Heading text is `fontSize >= 28`; body text is `12 <= fontSize <= 18`
  (lines 131, 132).
- Private helpers this plan exports: `fontMatches(actual, expected)` (line 453),
  `targetPaddingForDensity(density)` (line 457),
  `targetRadiusForKnob(radius)` (line 463).
- Colours allowed off the palette (`isAllowedPaletteException`, line 470):
  pure white or black text; and, in minor roles only, white, black,
  `#f5f5f5`, `#eeeeee` and `#e5e5e5`. This plan keeps the first rule only.
- `nearestPaletteColor` (line 420) is not used here; Step 1 says why.

**How a caller builds the inputs** (`scripts/design-node-taste-proof.ts`
lines 255 to 263):
`deriveDesignKnobs({ tasteProfile, intentProfile, fidelityMode: "balanced" })`
and `compileTasteToDirectives(tasteProfile, "balanced")`.
`knobs.color.palette` holds the taste's suggested colours, or
`userOverrides.palette` when the designer set one
(`lib/canvas/design-knobs.ts` lines 134 and 190). The radius knob is set
from `ctaTone.shape` (line 154). With no `archetypeMatch` the
`premium-saas` preset applies.

**Colour maths.** `lib/verify/color.ts`: `parseColor`, `toHex`,
`colorDistance` (OKLab, times 100), `toOklab`. `lib/verify/checks/tokens.ts`
line 7 treats a distance of 3 or less as the same colour
(`TOKEN_MATCH_DELTA_E`); `#FAFAF8` to `#FFFFFF` is 1.6 and `#1A1A1A` to
`#222222` is 3.4. `parseColor` reads `rgb(...)` and `rgba(...)` in comma
and space forms, and returns null for `oklch`, `oklab`, `lab` and
`color(...)`, which Chromium's computed styles return as written.

**Rendering.** `lib/render/browser.ts`: `launchRenderBrowser()` (line 59),
`lockDownPage(page, "design")` (line 164: page JavaScript off, line 255;
only data URLs, font stylesheets, fonts and images from public https
addresses).
`lib/render/render.ts`: `withRenderCsp(html, "design")` (line 48),
`buildRenderDocument(tree)` (line 55, `data-node-id` on every node, body
background `#FAFAF8`). `lib/render/measure.ts` shows the pattern for a
function that is serialised into the page: it must not call anything
outside its own body, and the page needs a no-op `__name` first
(`render.ts`, `MEASURE_IN_PAGE`).

**Taste for a project.** `agentLoadDesignState(auth, projectId)` in
`lib/agent/convex-agent-client.ts` returns the stored row, or throws.
`resolveAgentDesignState` in `lib/agent/agent-design-state.ts` wraps it
and turns a load error into "no taste" (lines 46 to 51).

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

- `lib/canvas/design-node-taste-validator.ts`: add `export` to three
  helpers. No behaviour change.
- `lib/taste-check/` (new): `types.ts`, `collect-in-page.ts`,
  `targets.ts`, `rules.ts`, `load-page.ts`, `check-taste.ts`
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

### Step 1: Export three helpers

In `lib/canvas/design-node-taste-validator.ts` add `export` to
`fontMatches`, `targetPaddingForDensity` and `targetRadiusForKnob`. Change
nothing else. Do not export or use `nearestPaletteColor`: it limits the
candidates by role and measures in weighted RGB, so for a four-colour
palette it turns a dark fill into the lightest colour and grey text into
the accent.

**Verify**: `npm run typecheck`, `npm run proof:design-node-taste`.

### Step 2: Types and targets

`lib/taste-check/types.ts`:

```ts
/** One visible element, as the browser measured it. */
export type PageElement = {
  /** Path from body, e.g. `body>div>main>section:nth-of-type(2)>h2`. Matches exactly one element. */
  key: string;
  /** Artboards only: the DesignNode this element belongs to. */
  nodeId?: string;
  tag: string;
  box: { x: number; y: number; width: number; height: number };
  /** Characters of text directly inside this element (not in children), and the first 40. */
  textLength: number;
  text?: string;
  /** True when the element is, or is inside, an h1, h2 or h3. */
  inHeading: boolean;
  /** Text colour as `rgba(r, g, b, a)`. Present when textLength > 0. */
  color?: string;
  /** The element's own background colour as `rgba(r, g, b, a)`, when its alpha is above 0. */
  fill?: string;
  /** True when the fill has alpha below 1, or the element has a background image or gradient. */
  fillUndecided: boolean;
  /** First family in the computed font-family, without quotes, at most 60 characters. */
  fontFamily: string;
  /** True when the page declares this family with @font-face and no face of it loaded. */
  fontFailed: boolean;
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
  /** Box of the root element. */
  root: PageElement["box"];
  /**
   * HTML only: when the root has no opaque fill of its own, the first opaque background
   * among its ancestors (body, html), as `rgba(...)`. Scored as a fill over the root box.
   */
  backdrop?: string;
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
  /** At most one fix per listed element. */
  fixes: TasteFix[];
};

export type TasteCheckResult = {
  resultVersion: 1;
  verdict: "on-taste" | "close" | "off-taste";
  /** One per area, in the order palette, typography, spacing, shape. No numeric grade. */
  readings: Array<{
    id: TasteDimension;
    state: "match" | "near" | "off" | "skipped";
    /** One plain sentence of fact, e.g. "71% of filled area and all text use your palette." */
    reading: string;
  }>;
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

/** A refusal whose message is safe to show: it never contains page text. */
export class TasteCheckRefusal extends Error {}
```

`lib/taste-check/targets.ts` exports
`tasteTargets(taste: TasteProfile): { targets: TasteTargets; knobs: DesignKnobVector; directives: CompiledDirectives }`:

- `knobs = deriveDesignKnobs({ tasteProfile: taste, intentProfile: null, fidelityMode: "balanced" })`
- `directives = compileTasteToDirectives(taste, "balanced")`
- `palette`: `knobs.color.palette`, each expanded to six-digit lower-case
  hex; entries that `parseColor` cannot read are dropped
- `headingFont`, `bodyFont`: the expression at validator lines 192 and
  193. `stringDirective` is private; inline
  `directives.hard.find((d) => d.dimension === "headingFont")?.value` and
  keep it only when it is a string
- `sectionPadding`: `targetPaddingForDensity(knobs.layout.density)`
- `radius`: `targetRadiusForKnob(knobs.components.radius)`. The radius
  knob comes from `ctaTone.shape` (`lib/canvas/design-knobs.ts:154`), not
  from `imageTreatment.cornerRadius`
- `noShadow`: `taste.imageTreatment.shadow === "none"`

**Verify**: `npm run typecheck`.

### Step 3: The collector

`lib/taste-check/collect-in-page.ts` exports one function,
`collectPageFacts(rootSelector: string, maxElements: number, mode: "html" | "artboard"): PageFacts | { error: "no-root" | "invalid-selector" }`,
written like `measureRenderedNodes`: it runs in the browser and calls
nothing outside its own body. Export `MAX_ELEMENTS = 5000`.

1. **Root.** `document.querySelector(rootSelector)` inside a `try`; a
   thrown `SyntaxError` returns `{ error: "invalid-selector" }`; null
   returns `{ error: "no-root" }`.
2. **Colours.** Chromium returns `oklch(...)`, `oklab(...)`,
   `color(srgb ...)` and `lab(...)` unconverted, and `parseColor` reads
   none of them (Tailwind 4 output is all `oklch`). Turn every colour into
   `rgba(r, g, b, a)` in the page: fill a 1 by 1 canvas with it after
   `clearRect` and read the pixel with `getImageData` (alpha is the fourth
   byte over 255, to two decimals). Reading `fillStyle` back does not
   convert. Cache by input string.
3. **Visible elements** under the root (the root included), in document
   order, up to `maxElements`: box wider and taller than 0, `display` not
   `none`, `visibility` `visible`, `opacity` above 0, tag not `script`,
   `style`, `template`, `noscript`. Stop at the limit and set `truncated`.
4. **Per element**, from `getBoundingClientRect` (relative to the root's
   top-left) and `getComputedStyle`:
   - `key`: the path from `body`, built from `tag:nth-of-type(n)` joined
     with `>`, starting with the literal `body`, dropping
     `:nth-of-type(1)` when the element is the only one of its tag among
     its siblings. It uses tags and positions only, never ids or classes,
     so it carries no page content, and it matches exactly one element
     from `document`
   - `nodeId`, in `"artboard"` mode only: the `data-node-id` of
     `element.closest("[data-node-id]")`; for an element with none whose
     only element child has one, the child's. (In `buildRenderDocument`
     output a node's text sits in an inner `<span>` and each node has a
     wrapper `div`, neither with an id.) In `"html"` mode never set it
   - `textLength` and `text`: the trimmed text of the element's own text
     nodes (child nodes of type 3), whitespace collapsed
   - `inHeading`: `element.closest("h1,h2,h3")` is not null
   - `color` when `textLength > 0`
   - `fill` when the background colour's alpha is above 0;
     `fillUndecided` when that alpha is below 1 or `backgroundImage` is
     not `none`
   - `fontFamily`: the first family, quotes removed, cut to 60 characters
   - `fontFailed`: `[...document.fonts]` has at least one face whose
     family (quotes removed) equals `fontFamily`, and none of them has
     `status === "loaded"`. Do not use `document.fonts.check`: it returns
     true for any family that has no `@font-face`, installed or not
   - `fontSize`; `radius` from `borderTopLeftRadius` (a percentage counts
     against the shorter side; at least half the shorter side is 999)
   - `hasBorder`: any side has width above 0 and style not `none`;
     `hasShadow`: `boxShadow` not `none`; `isImage`: tag `img`, `picture`,
     `video` or `svg`
5. **Backdrop**, in `"html"` mode: when the root has no `fill`, or its
   fill is undecided, walk up from the root's parent to `html` and take
   the first background colour with alpha 1.
6. **Sections.** Start at the root. Descend while the current element has
   no own text and exactly one visible element child that is at least
   120 px tall; shorter siblings (a nav, a header, a footer) do not stop
   the descent. The sections are the visible element children, at least
   120 px tall, of the element where that stops. For each, content is
   every visible descendant with own text or `isImage`. `spaceAbove` is
   the smallest content top minus the section top; `spaceBelow` is the
   section bottom minus the largest content bottom. A section with no
   content is left out.
7. `document`: `scrollWidth` and `scrollHeight` of
   `document.scrollingElement`.

**Verify**: `npm run typecheck`. The proof in Step 7 runs it.

### Step 4: The rules and the verdict

`lib/taste-check/rules.ts` exports
`judgeTaste(facts: PageFacts, targets: TasteTargets, mode: "html" | "artboard"): Pick<TasteCheckResult, "readings" | "issues" | "moreIssues"> & { allIssueIds: string[]; shares: Partial<Record<TasteDimension, number>> }`.
`shares` is for `checkTaste` and the proof; it never leaves the server.
It is a pure function: no browser, no clock, no randomness. Constants,
exported:

```ts
export const PALETTE_MATCH_DELTA_E = 3;      // same as TOKEN_MATCH_DELTA_E in lib/verify/checks/tokens.ts
export const FIX_CHROMA_WINDOW = 0.04;       // OKLab chroma, Math.hypot(a, b) of toOklab()
export const HEADING_MIN_PX = 28;            // as the tree validator
export const BODY_MIN_PX = 12;
export const BODY_MAX_PX = 18;
export const SHAPE_MIN_SIDE_PX = 24;
export const MATCH_SHARE = 0.9;              // an area at or above this matches
export const NEAR_SHARE = 0.7;               // at or above this, and below MATCH_SHARE, is near
/** Used only to order issues across areas. Never shown. */
export const ORDER_WEIGHTS = { palette: 30, typography: 30, spacing: 20, shape: 20 } as const;
export const MAX_ISSUES = 25;
```

Each dimension produces a share from 0 to 1, kept unrounded, or is
skipped. Its `state` is `"match"` at `MATCH_SHARE` or more, `"near"` at
`NEAR_SHARE` or more, `"off"` below, and `"skipped"` when it could not
run (the `reading` then gives the reason). Compare the unrounded share.

Its `reading` is one sentence of fact, built from these templates.
Percentages are `Math.round(part * 100)`; write "all" for 100 and "none"
for 0. Leave out a clause whose group is empty.

- palette: `"<P>% of filled area and <Q>% of text use your palette."`
- typography: `"<P>% of heading text is in <headingFont>; <Q>% of body text is in <bodyFont>."`
- spacing: `"<k> of <n> sections have between <min> and <max> px of space above and below their content."`
- shape: `"<k> of <n> corners are within <min> to <max> px."`, and when
  the taste asks for no shadows and some exist,
  `" <s> elements have a shadow; your taste uses none."`

A reading never contains a grade, the word "score", or a number out of
100 that is not a share of something named.

**Fixes.** In `"html"` mode every fix is
`{ kind: "css", selector: element.key, declarations }`. In `"artboard"`
mode a fix is `{ kind: "patch_node", nodeId, style }` for an element with
a `nodeId`, and there is none for an element without. Declarations are
plain, without `!important`: the agent changes the rule that sets the
value.

**Palette.** Skipped when `targets.palette` is empty ("the taste profile
has no palette").

- Fills: every element with a `fill` and `fillUndecided` false, weighted
  by box area clipped to the root box; plus `facts.backdrop`, when
  present, weighted by the root's area. Text: every element with
  `textLength > 0`, weighted by `textLength`. A colour `parseColor`
  cannot read, or with alpha below 1, is left out of both.
- A colour is on palette when `colorDistance` to some palette colour is at
  most `PALETTE_MATCH_DELTA_E`. Text that is exactly `#ffffff` or
  `#000000` is allowed, as in the validator.
- `share` is the mean of the on-palette share of fill weight and the
  on-palette share of text weight. With no fills, or no text, use the one
  that exists.
- One issue per distinct off-palette colour and role, id
  `palette-fill:<hex>` or `palette-text:<hex>` (the backdrop's id is
  `palette-fill:<hex>` too, with element key `body`).
- **The fix colour** is the palette colour with the smallest
  `colorDistance` to the source, looking first only at palette colours
  whose OKLab chroma is within `FIX_CHROMA_WINDOW` of the source's, and at
  the whole palette when none is. (Plain nearest sends a neutral grey to a
  saturated accent.) CSS `background-color` or `color`; `patch_node` style
  `{ background }` or `{ foreground }`.

**Typography.** Skipped when both fonts are null.

- Heading text: `inHeading`, or `fontSize >= HEADING_MIN_PX`. Body text:
  every other element with text and
  `BODY_MIN_PX <= fontSize <= BODY_MAX_PX`.
- A text element is right when `fontMatches(fontFamily, expected)` and
  `fontFailed` is false. `share` is the mean of the right share of heading
  characters and of body characters, over the groups that have an
  expected font and at least one element.
- One issue per wrong family and group, id `font-heading:<family>` or
  `font-body:<family>`. When the family matches and `fontFailed` is true,
  the id is `font-not-loaded:<family>`, the message says the page declares
  the font and it did not load, and there is no fix. Otherwise the fix is
  CSS `font-family: "<expected>"`, or `patch_node` with `{ fontFamily }`.
- Whether an undeclared (system) font is installed anywhere is not
  checked: it is judged by name.

**Spacing.** Skipped when there are no sections.

- A section's padding is `(spaceAbove + spaceBelow) / 2`. It is right when
  it lies within `targets.sectionPadding`.
- `share` is the right share of sections, by count.
- One issue per wrong section, id `section-padding:<key>`. HTML fix: CSS
  on the section's key, `padding-top` and `padding-bottom` set to the
  nearest bound. For an artboard, no fix: the space may come from a child,
  and the message says to bring the section's top and bottom padding to
  the bound.

**Shape.** Skipped when no element qualifies for radius and (when
`noShadow`) none has a shadow.

- Radius elements: have a `fill`, a border or `isImage`; are at least
  `SHAPE_MIN_SIDE_PX` on both sides; are narrower than 90% of the
  viewport; are not sections. Right when `radius` lies within
  `targets.radius`. Radius share is the right share, by count.
- When `targets.noShadow`: shadow share is
  `1 - shadowed / (radius elements ∪ shadowed elements)`, by count, over
  every element with `hasShadow`, whatever its width.
- `share` is the radius share when `noShadow` is false or nothing has a
  shadow; the shadow share when there are no radius elements; otherwise
  the mean of the two.
- One issue per distinct wrong radius value, id `radius:<px>`, fix
  `border-radius` (or `borderRadius`) set to the nearest bound. One issue
  `shadow` listing the shadowed elements, fix `box-shadow: none`; no
  `patch_node` fix (shadows are stored as effects; the message says to
  remove the shadow effect).

**Nothing measurable.** When every dimension is skipped, throw
`new TasteCheckRefusal("The taste profile has nothing this check can measure")`.

**Order.** There is no total. To order issues, give each an internal
weight: the gain in its dimension's share if only that issue's elements
were counted as right, times `ORDER_WEIGHTS` for the dimension. Sort by
that weight, largest first, then by id. The weight is not returned.
`allIssueIds` is every
id, sorted. Keep the first `MAX_ISSUES` in `issues`; `moreIssues` is how
many were cut. Each issue lists at most five elements and their fixes;
`count` is the full number.

**Verify**: `npm run typecheck`. The rule cases in Step 7 run without a
browser.

### Step 5: Load and check

`lib/taste-check/load-page.ts` exports
`measurePage(input: { html: string; rootSelector: string; mode: "html" | "artboard"; widths: number[] }): Promise<{ facts: PageFacts; overflow: Array<{ width: number; overflowPx: number; element?: string }> }>`.

1. One browser from `launchRenderBrowser()`, one page,
   `lockDownPage(page, "design")`, timezone UTC, reduced motion, as
   `renderDocument` does. Close the browser in `finally`.
2. Viewport `widths[0]` by 900. Then
   `page.setContent(withRenderCsp(html, "design"), { waitUntil: "networkidle0", timeout: 15_000 })`.
   A timeout is a refusal. After loading, `page.url()` must still be
   `about:blank`; otherwise refuse.
3. `lockDownPage` turns page JavaScript off (`lib/render/browser.ts:255`).
   `page.evaluate` still runs, but **inside it `requestAnimationFrame`,
   `setTimeout` and promises that wait on them never fire**. Do not wait
   for frames, timers or `document.fonts.ready` in the page.
4. Every function compiled by tsx refers to a helper named `__name`. Run
   `await page.evaluate("globalThis.__name = globalThis.__name || ((fn) => fn)")`
   once, before any other evaluate. Then
   `await page.evaluate(collectPageFacts, rootSelector, MAX_ELEMENTS, mode)`.
   The selector is an argument, never part of a source string.
5. Refuse, with these messages, when: the collector returned
   `invalid-selector` ("rootSelector is not a valid selector") or
   `no-root` ("no element matches rootSelector"); `facts.truncated` ("the
   page has more than 5,000 visible elements"); the document is taller
   than 20,000 px; or no element has text and none is an image ("the page
   rendered empty; scripts do not run here, so send the built HTML with
   its CSS inline").
6. For each further width: `page.setViewport({ width, height: 900 })`,
   then in the next evaluate read `scrollWidth` of the scrolling element
   (reading it forces layout). When it exceeds the width by more than
   1 px, record the excess and the `key` of the first element, in document
   order, whose right edge is past the viewport width and that has no
   child also past it, built with the collector's path rule.
7. The whole of `measurePage` has a 40 second deadline
   (`Promise.race` with a timer in Node, then close the browser). Past it,
   refuse with "the check timed out". The route that serves MCP calls has
   a 60 second limit of its own (`app/api/mcp/route.ts`), and a call that
   dies there reaches the agent as a parse error with no message.

Every refusal is a thrown `TasteCheckRefusal`.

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

- **HTML.** Limits first, each a refusal: `html` at most 1 MB of UTF-8;
  `rootSelector` at most 100 characters; `widths` one to four integers
  from 320 to 2560, default `[1440, 1024, 768, 390]`. Refuse a page with a
  `<script>` whose `src` host is `cdn.tailwindcss.com` or whose path
  contains `@tailwindcss/browser`: "this page relies on the Tailwind CDN
  script, which does not run here; send compiled CSS". Refuse a page that
  matches `/<meta[^>]+http-equiv\s*=\s*["']?refresh/i`: "meta refresh is
  not allowed" (a refresh to `about:blank` passes the `page.url()` test,
  and one that fires during measurement destroys the page). The root
  selector is the caller's, else `#root` when
  `/\bid\s*=\s*["']?root\b/` matches the HTML, else `body`. Then
  `measurePage` in `"html"` mode. `notChecked` is
  `["structure and avoid-list patterns (canvas designs only)", "type scale", "imagery", "colours with transparency or over images", "whether system fonts are installed"]`.
- **Artboard.**
  `measurePage({ html: buildRenderDocument(tree), rootSelector: "body > [data-node-id]", mode: "artboard", widths: [width] })`.
  `responsive` is empty. Then
  `validateDesignNodeTaste({ tree, tasteProfile: taste, intentProfile: null, knobVector: knobs, directives, fidelityMode: "balanced" })`.
  `structure` is its violations whose dimension is `intent`, `imagery` or
  `cta`, plus those whose dimension is `structure`, whose `repair` is
  `"regenerate-section"` and whose message does not start with
  `"Section count"` (that rule is about whole landing pages and fires on
  any small screen). The validator's palette, font, padding, radius and
  type-scale findings are dropped: the rules above report the first four
  by element. `notChecked` is
  `["type scale", "colours with transparency or over images", "whether system fonts are installed"]`.
- `judgeTaste(facts, targets, mode)`.
- `verdict`, over the readings that are not skipped:
  - `"on-taste"`: every one is `"match"`, and `structure` is empty;
  - `"close"`: none is `"off"`, and `structure` has no hard entry;
  - `"off-taste"`: otherwise.
  Small issues can remain under an `"on-taste"` verdict; they are still
  listed.
- `compared`, when `previousIssueIds` is given: keep at most 200 of them
  and drop any longer than 300 characters (do not refuse: a deep section
  key makes a long id). `resolved` are previous ids not in `allIssueIds`,
  `remaining` are in both, `added` are in `allIssueIds` and not previous.

**Verify**: `npm run typecheck`.

### Step 6: The route and the tool

`app/api/agent/check-taste/route.ts`, `POST`, guarded like
`review-implementation`:

- body: `{ projectId, html?, artboardId?, rootSelector?, widths?, previousIssueIds?, targetsOnly? }`.
  Exactly one of `html`, `artboardId` or `targetsOnly: true`; otherwise
  400. The route checks this; the tool's schema keeps all three optional.
- `maxBytes` 2.5 MB (JSON escaping inflates a 1 MB page).
- rate limit namespace `agent-check-taste`, 60 per hour. No model call, so
  it does not consume the daily generation caps; say so in a comment.
- At most one check in flight per caller: a second concurrent call gets
  429. Key it `agentRateLimitSubject(preAuth) ?? "anonymous"`; release in
  `finally`. It is a module-level map, so it holds per server instance,
  and callers without a subject share one slot; say both in a comment.
- `projectId` is required. After `authorizeAgentProjectAccess`, load the
  taste with
  `agentLoadDesignState(agentConvexAuthFromResult(auth), auth.projectId!)`
  from `lib/agent/convex-agent-client.ts`, not with
  `resolveAgentDesignState`: that function swallows a load error and
  returns no taste, which would tell the caller the project has none. A
  load error is a 502. The row's `tasteProfile` counts when it is an
  object with a string `summary`. None: 400,
  `"This project has no taste profile yet. Add references and extract taste in Studio OS, then check again."`
  The body has no taste field, and none is read.
- `targetsOnly`: return `{ targets }` from `tasteTargets`.
- `artboardId`: load the canvas as `review-implementation` does; 404 when
  the artboard is missing or is not a DesignNode artboard; width from
  `BREAKPOINT_WIDTHS`.
- A `TasteCheckRefusal` is a 400 with its message. Any other error is a
  502 with the fixed text `"Taste check failed"`.
- Never echo the HTML. Never log the HTML, an element's text, a font
  family or a selector. An error message must never contain a slice of
  the HTML.
- `export const maxDuration = 60`.

Tool `check_taste` in `lib/agent/mcp-tool-registry.ts`:

- description: `"Check a page or a canvas design against this project's taste profile. Send html (a static page with its CSS inline; scripts do not run) or artboardId. Returns a verdict (on-taste, close or off-taste), one plain reading for each of colours, fonts, section spacing and shape, the problems in order of how much of the page each affects, the elements involved, and a fix for each: CSS for a page (change the rule that sets the value), a patch_node style for a canvas design. Apply the fixes and call again with previousIssueIds to see which are resolved. Call with targetsOnly true to read the palette, fonts, section spacing and corner radius before you design. The same input always gives the same answer. There is no numeric grade."`
- input: `projectId?`, `html?`, `artboardId?`, `rootSelector?`, `widths?`,
  `previousIssueIds?`, `targetsOnly?`

Add `check_taste` to the tool list in
`extensions/cursor/skills/studio-canvas/SKILL.md`, with one workflow line:
read the targets, design, check, apply the fixes, check again until
`verdict` is `on-taste`.

In `scripts/security-regression-check.ts`:

- add `"check-taste"` to the list in "agent routes rate-limit by the
  authenticated subject" and to the list in "agent project routes reuse
  the earlier auth result". Do not add it to "agent generation routes
  consume the daily caps".
- add one entry, "the taste check takes no taste from the caller and logs
  no page content", for `app/api/agent/check-taste/route.ts` (`src`) and
  `lib/taste-check/load-page.ts` (`loader`):
  - `assert.match(src, /authorizeAgentRequest\([\s\S]*readGuardedJson</)`
  - `assert.doesNotMatch(src, /readGuardedJson<\{[^}]*tasteProfile/)`
  - `assert.doesNotMatch(src, /resolveAgentDesignState/)`
  - `assert.doesNotMatch(src, /console\.\w+\([^)]*\b(html|rootSelector|text)\b/)`
  - `assert.match(loader, /lockDownPage\(/)` and
    `assert.match(loader, /withRenderCsp\(/)`
  - `assert.doesNotMatch(loader, /\$\{[^}]*rootSelector/)`

**Verify**: `npm run typecheck`, `npm run security:regression`,
`npm run proof:agent-platform`.

### Step 7: The proof

`scripts/taste-check-proof.ts`, registered as `proof:taste-check`.

**The base taste**, written in the proof and used by every case but one:
`archetypeMatch: "minimal-tech"`; suggested colours `#FAFAF8`
(background), `#FFFFFF` (surface), `#1A1A1A` (text), `#4B57DB` (accent);
`recommendedPairings: ["Georgia", "Arial"]`; `layoutBias.density:
"spacious"`; `ctaTone.shape: "subtle-radius"`; `imageTreatment.sizing:
"contained"`, `imageTreatment.shadow: "none"`. Assert the targets it
yields: palette those four colours, `sectionPadding` `{ min: 56, max: 180 }`,
`radius` `{ min: 0, max: 12 }`, fonts Georgia and Arial, `noShadow` true.
A change to the knob tables then shows up here. Fonts are judged by name,
so the proof needs no font files and no network.

**Part A: rule cases, no browser.** Hand-written `PageFacts`. These run
in CI. Unless a row says otherwise, the facts hold on-palette text,
headings in Georgia and body text in Arial, four sections inside the
padding range, and three cards with radius 8.

| Case | Asserts |
|---|---|
| on taste | verdict `on-taste`; four readings, all `match`; no issues |
| one off-palette fill covering a quarter of the fill area | palette share 0.875, state `near`; reading begins "75% of filled area and all text"; one issue `palette-fill:<hex>`; verdict `close` |
| the same with no text on the page | palette share 0.75, state `near`; the reading has no text clause |
| off-palette fill over 70% of the fill area, text on palette | palette share 0.65, state `off`; verdict `off-taste` |
| fix colours | `#3355FF` gives `#4b57db`; `#666666` and `#222222` give `#1a1a1a`; `#EEEEEE` gives `#fafaf8` or `#ffffff`; none gives a colour outside the palette |
| 60% of body characters in Verdana, headings right | one issue `font-body:Verdana`; typography share 0.7, state `near` |
| every body character in Verdana, headings right | typography share 0.5, state `off`; verdict `off-taste` although the other three match |
| the heading family declared and failed | one issue `font-not-loaded:Georgia`, no fix |
| two of four sections tighter than the minimum | spacing state `off`; reading "2 of 4 sections have between 56 and 180 px ..."; two issues; each fix sets both paddings to 56 px |
| a 16 px radius on three cards | one issue `radius:16` with `count` 3 |
| shadows on two cards | one issue `shadow`; shape share below 1; the reading has the shadow sentence |
| a shadow on a full-width header only, no other shadows | one issue `shadow`; shape share below 1 |
| white text on an accent fill | no palette issue |
| a backdrop colour off the palette | one issue `palette-fill:<hex>` with element key `body` |
| empty palette | palette `skipped` with a reason in its reading; the verdict comes from the other three |
| nothing measurable | throws `TasteCheckRefusal` |
| order | a wrong body font on 60% of body text sorts before one on 10%; ties sort by id |
| no grade | no reading contains "score" or "/100", and the result object has no key named `score`, `impact`, `pass` or `total` at any depth |
| issue cap | 40 distinct off-palette colours give 25 issues, `moreIssues` 15 and 40 ids in `allIssueIds` |
| artboard mode | an element with a `nodeId` gets a `patch_node` fix; one without gets none; no `css` fix appears |
| verdict and structure | with all four `match`: a soft structure entry gives `close`; a hard one gives `off-taste` |
| determinism | the same facts judged twice give deeply equal results |
| compared | given the ids of a first check and facts with one issue fixed, `resolved` holds that id only; a 400-character previous id is dropped, not refused |

If a share in this table does not come out, STOP and report the number.
The shares were computed on a prototype of these rules.

**Part B: browser cases.** When `STUDIO_OS_DISABLE_SCREENSHOT=true`, print
one SKIP line for this part and exit 0 after Part A. Without that variable
and without Chromium, fail. Fixtures in `scripts/fixtures/taste-check/`,
each a complete static page with inline CSS. They style links and buttons
explicitly (an unstyled link is `rgb(0, 0, 238)` and an unstyled button's
fill is `#EFEFEF`, both off this palette), use no grey text, and use no
id selectors and no inline `style` attributes, so an appended rule can
override them.

| Fixture | Asserts |
|---|---|
| `on-taste.html` (`#root > header, main > section × 4, footer`) | verdict `on-taste`; no issues; four sections found; no `responsive` entries |
| `off-palette.html` (the `main` background and two cards in `#FDE68A`) | issues in palette only; verdict `off-taste`; each issue's element keys match exactly one element with `document.querySelectorAll` |
| `wrong-font.html` (all body text in Verdana) | issues in typography only; verdict `off-taste` |
| `tight.html` (every section 16 px) | issues in spacing only; verdict `off-taste` |
| `nested.html` (sections two wrappers deep, no `#root`) | the sections are found; root is `body` |
| `oklch.html` (on-palette colours written in `oklch()` and `color-mix()`) | no palette issue; no colour left unread |
| `backdrop.html` (a red `body` background, a transparent `#root`) | a palette issue with element key `body` |
| `font-failed.html` (`@font-face` for the heading family with a broken `data:` source) | issue `font-not-loaded:<family>` |
| `overflow.html` (a fixed 900 px wide block) | `responsive` has entries for 768 and 390 and none for 1440 or 1024; the element key names the block |
| `script-only.html` (content added by a script) | refused with the "rendered empty" message |
| `tailwind-cdn.html`, `meta-refresh.html` | each refused before loading, with its own message |
| bad selector | `rootSelector: "]["` is refused with "not a valid selector"; `"#nope"` with "no element matches" |
| fix loop | take `off-palette.html`, `wrong-font.html` and `tight.html` in turn; append a `<style>` built from the returned CSS fixes, each declaration with `!important` added by the proof; check again with the first result's issue ids: every one is in `resolved`, and the verdict is `on-taste` |
| artboard | a small DesignNode tree (two sections, on taste) with one button filled `#3355FF` and white text: the issue lists the button's node id and a `patch_node` fix with `background: "#4b57db"`; applying that style to the tree and checking again resolves it, and `structure` is empty |
| artboard structure | a second taste, `archetypeMatch: "editorial-brand"`, and a tree with a card grid: `structure` holds the hard entry "Editorial/portfolio intent but card grid detected" and the verdict is `off-taste` |
| same input twice | deeply equal results |
| time | each check above finishes in under 10 seconds |
| prerender | a page with `<link rel="prerender" href="http://127.0.0.1:<port>/">`, where the proof listens on that port: the check completes and the listener sees no connection (the pattern in `scripts/render-lockdown-proof.ts`) |

**Verify**: both proof commands in "Commands you will need", then
`npm run proof:all` in both modes, then `npm run build`.

### Step 8: Document

- `docs/VERIFY.md`: one section, "Taste check", with the two proof
  commands and what each part proves.
- `plans/README.md`: status row.

## Test plan

Step 7 is the test. Part A proves the rules and the verdict with no browser,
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
- The on-taste fixture does not get the verdict `on-taste`, or a Part A
  share does not come out, without changing a constant in Step 4. Report the
  measured numbers; do not tune the constants to fit.
- A wait inside `page.evaluate` hangs. Page JavaScript is off; remove the
  wait, do not turn JavaScript on.
- The fix loop cannot pass because a returned selector does not select
  exactly one element, or a fix colour is not a palette colour.
- The same input gives two different results.
- Passing a proof needs a change to `validateDesignNodeTaste`, the
  scorer, `lockDownPage` or `launchRenderBrowser`.
- A check of a 1 MB page with 5,000 elements takes more than 30 seconds
  locally (a 667 KB page with 6,500 elements and 5,000 costly selectors
  took 10.9 seconds on the prototype; small pages take about 2.3).

## Maintenance notes

- **The two thresholds (0.9 and 0.7) are a first version.**
  `resultVersion` is in every result so they can change. The right way to tune them is
  against the designer's own labels (`lib/verify/agreement.ts`), not by
  eye.
- **Two sets of taste rules now exist**: the tree validator (totals, used
  by generation) and this one (by element, used by agents). They share
  targets and helpers. A later plan should make generation use this one
  and retire the totals.
- **A running app cannot be checked yet.** The check needs a static page
  with inline CSS, and scripts do not run. The next step is a small local
  command that captures a running page (the rendered DOM with its
  stylesheets inlined) and sends it. `judgeTaste` takes plain measured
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
- **Not measured**: the serverless Chromium on Vercel (cold start time,
  and whether a 1 by 1 canvas reads colours the same way). Check one call
  on a preview deployment before relying on it.
- A CSS fix names the element, not the rule that styles it. An agent
  working in source code has to find that rule. The fix loop proof adds
  `!important` for that reason; the tool does not.
- This plan was reviewed against the code with a working prototype of the
  collector, the loader and the rules (2026-11-18). The review changed
  the pass rule, the fix colour rule, the section rule, the element keys,
  the font rule and the colour reading.
