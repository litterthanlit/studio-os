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
- `buildTailwindCss` (line 289): compiles utility classes in process with
  `tailwindcss` 4 (`const { compile } = await import("tailwindcss")`),
  about 50 ms;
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
`scripts/security-regression-check.ts` asserts this shape for every file
under `app/api/agent/`.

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
  `compare.ts`, `import-html.ts`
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

### Step 1: The rules, as data

`lib/import/authoring-subset.ts` exports:

- `AUTHORING_SUBSET_RULES: string[]`: the ten rules from the spec's
  section 4, word for word, plus the worked example as
  `AUTHORING_SUBSET_EXAMPLE`.
- `authoringSubsetText(): string`: rules and example as one plain-text
  block, under 3,000 characters.

Rule 10 says Tailwind classes are fine. Amend it here to what this build
does (Step 3): classes are compiled at import, and the page must not rely
on the Tailwind CDN `<script>`.

### Step 2: The converter becomes a module

`lib/import/html-to-design.ts`. Move the converter from
`scripts/spikes/html-import/extract-in-page.txt` into a typed module that
serialises one function into the page, the way `measureRenderedNodes` is
used in `lib/render/render.ts` (read `MEASURE_IN_PAGE` and
`lib/render/measure.ts`). Keep its behaviour and its limits (1,500
elements under the root, depth 40, 5,000 characters per text node).
Export the result types. Do not improve the conversion in this step; the
proof in Step 6 must show the subset fixtures still pass exactly as in the
spike.

Three additions, each a loss the spike stayed silent about. The converter
must add a loss entry, naming the element, when:

- a child in a flex column has `flex-grow` above 0 that the tree will not
  carry;
- an element has an `auto` margin that the tree does not reproduce;
- the root's children are all text, in which case wrap them in one frame
  and record that as a note, not a loss.

Losses become structured, not strings:

```ts
export type ImportLoss = {
  kind: string;            // "one-sided-border", "inline-style", "svg", "form-field", "table",
                           // "pseudo-element", "flex-grow", "auto-margin", "blocked-resource",
                           // "validator-rewrite", "body-style", "script", "outside-root", ...
  element: string;         // a short description: tag, id or class, first 40 characters of text
  detail: string;          // what was dropped, in plain words
  box: { x: number; y: number; width: number; height: number } | null;  // in root coordinates
  rule: number | null;     // which authoring rule (1 to 10) would have avoided it
};
```

### Step 3: The import pipeline

`lib/import/import-html.ts` exports
`importHtml(input: { html: string; rootSelector?: string }): Promise<HtmlImportResult>`.
Steps, in order:

1. **Input limits.** `html` is a string of at most 1 MB (UTF-8 bytes);
   `rootSelector` at most 100 characters, default `#root`. Otherwise
   refuse.
2. **Tailwind.** If the HTML contains a `<script>` whose `src` host is
   `cdn.tailwindcss.com` or a `@tailwindcss/browser` CDN path, the page
   depends on a script the lockdown will not run. Compile instead: collect
   the class names, build the CSS with the same in-process call the spike
   uses (`buildTailwindCss`, pinned to the installed `tailwindcss`
   version, with a 2 second limit and a 200 KB output cap), and inject it
   as a `<style>` in the head. Record a note saying classes were compiled
   with Tailwind 4 and may differ from the CDN's version. If compiling
   fails or exceeds a limit, refuse with that reason. A page with utility
   classes and no stylesheet at all gets the same compile. Never return a
   page as converted when its styling was not applied.
3. **Load.** One browser from `launchRenderBrowser()`, one page,
   `lockDownPage(page, "design")`, viewport 1440 by 900, then
   `page.setContent(withRenderCsp(html, "design"), { waitUntil: "networkidle0", timeout: 15_000 })`.
   After loading, check `page.url()` is still `about:blank`; a meta
   refresh replaces the page with an error page, which is a refusal.
4. **Requests.** Record every request the page made and its outcome until
   the page closes. Each one that was refused becomes a
   `blocked-resource` loss naming the URL's host and kind. After Step 2 of
   plan 028 the page cannot reach anything by itself; this record is for
   the report, not for safety.
5. **Screenshot the original**, clipped to the root, with a 3 second
   timeout and one retry (finding T-26: Chromium's element screenshot
   sometimes stalls for about 8 seconds). Set the viewport height to the
   root's height first, instead of capturing beyond the viewport.
6. **Convert** in the page (Step 2's function). Add `body-style` losses
   when `body` or `html` has a background, padding or font that the root
   does not also set.
7. **Validate and sanitise**:
   `validateAndNormalizeDesignTree(structuredClone(tree))`, then
   `sanitizeTreeStyles`, as `lib/agent/canvas-agent-ops.ts` does for an
   agent's tree. Then compare the tree before and after validation, node
   by node and style key by style key: every key the validator removed or
   changed becomes a `validator-rewrite` loss naming the node and the key.
   Every image `src` or `coverImage` whose request was refused is removed
   from the tree and reported; a blocked URL must not stay in the design.
8. **Check render** in the same browser:
   `buildRenderDocument` for the tree, loaded on a second page with the
   same lockdown, screenshot clipped to the root, measured boxes.
9. **Compare** (Step 4) and build the result.
10. Close the browser in a `finally`. A whole import has a 30 second
    deadline; past it, refuse with "timed out".

The HTML is never written to disk, a database or a log. Log only sizes,
timings and counts.

```ts
export type HtmlImportResult =
  | { ok: false; reason: string; losses: ImportLoss[]; rules: string }
  | {
      ok: true;
      fidelity: "exact" | "with-losses";
      tree: DesignNode;
      losses: ImportLoss[];
      notes: string[];
      check: {
        boxAgreement: number;        // share of nodes within 2 px
        pixelShare: number;          // share of pixels differing at tolerance 16
        unexplainedShare: number;    // share of pixels differing and outside every loss box
        png?: string;                // data URL of the re-render, only when asked for
      };
      treeQuality: { nodes: number; depth: number; wrappers: number; fixedWidths: number; absolute: number };
      rules?: string;                // the authoring rules, included when fidelity is not "exact"
    };
```

### Step 4: An honest comparison

`lib/import/compare.ts`, pure functions over two decoded images and the
loss list. Port `pixels`, `channelDelta` and `diffShare` from the spike.
Do not port `diffRegions`' explanation step or the shift test.

- `unexplainedPixels(original, rerender, losses)`: count pixels that
  differ by more than 16 on any channel AND lie in no loss's `box`
  (grow each box by 2 px). A loss with `box: null` explains nothing.
- The verdict:
  - `exact`: no losses, `boxAgreement` 1, `pixelShare` 0.
  - `with-losses`: `unexplainedShare` at most 0.002 (0.2% of the root's
    pixels) and `boxAgreement` at least 0.95.
  - otherwise **refuse**: `ok: false`, reason "the converted design does
    not match the page, and the difference is not explained by a reported
    loss", with the losses found so far and the rules. A wrong design
    that looks like a success is worse than a refusal.

These three thresholds are fixed by this plan. Do not tune them to make a
fixture pass. If a subset fixture fails them, that is a STOP.

### Step 5: The route and the tool

`app/api/agent/import-html/route.ts`, `POST`, shaped exactly like the
other agent routes (authenticate first, then the guard with
`subjectKey: agentRateLimitSubject(preAuth)`, then project access):

- body: `{ projectId, html, rootSelector?, artboardName?, write?: boolean, includeImage?: boolean }`
- `maxBytes` 1.2 MB; rate limit namespace `agent-import-html`, 30 per hour
  per user. It spends no model call, but each import holds a browser for
  several seconds.
- At most one import in flight per user: a second concurrent call gets 429
  with a clear message. Use the existing limiter if it supports it;
  otherwise a module-level map keyed by the rate-limit subject, released
  in `finally`, and say in a comment that it is per server instance.
- Run `importHtml`. If `ok` and `write` is true, add the tree as a desktop
  artboard through the same path as `add_artboard`
  (`applyCanvasAgentOperations` with `writeCanvasWithRebase`, as
  `app/api/agent/canvas/route.ts` does), and return the new revision and
  artboard id. If `write` is false or absent, write nothing.
- Never echo the submitted HTML back. Never include the tree in a refusal.
- `export const maxDuration = 60`.

Tool `import_html` in `lib/agent/mcp-tool-registry.ts`:

- description: `"Turn a page you wrote into an editable Studio OS design. The page must follow the authoring rules (call with rulesOnly true to read them): one #root, flex or grid containers, gap and padding instead of margins, no svg, forms, tables or pseudo-elements. Desktop width only. Returns the design, how closely it matches your page, and every loss it found, each naming the element and the rule that avoids it. Fix your HTML and call again until fidelity is exact. It refuses a page it cannot convert faithfully. Set write true to add the result to the canvas as an artboard."`
- input: `projectId?`, `html?` (string), `rootSelector?`, `artboardName?`,
  `write?`, `includeImage?`, `rulesOnly?`
- `rulesOnly: true` returns `authoringSubsetText()` without calling the
  route. Otherwise `html` is required.
- The default answer leaves out `tree` when `write` is true (the agent can
  read the artboard) and leaves out `check.png` unless `includeImage`.

Add `import_html` to `extensions/cursor/skills/studio-canvas/SKILL.md`
line 43 with one workflow line: read the rules, write the page, import,
fix from the losses, then write.

### Step 6: The proof

Move the spike's fixtures to `scripts/fixtures/html-import/subset/`
(`a-*`), `.../hostile/` (`c-*`), `.../tailwind/` (`t-utility`), and the 11
pages from `plans/assets/030-realistic-fixtures/` to `.../realistic/`.
The spike's `b-*` pages go to `.../realistic/` too.

`scripts/html-import-proof.ts`, registered as `proof:html-import`. With
`STUDIO_OS_DISABLE_SCREENSHOT=true` it runs the pure cases and prints one
SKIP line for the browser cases; without Chromium and without that
variable it fails.

Pure cases (no browser):

1. `unexplainedPixels`: a difference inside a loss box is explained; the
   same difference with the box 40 px away is not; a loss with a null box
   explains nothing; one loss in a corner does not explain a difference
   across the page (this is the spike's bug, as a test).
2. The verdict function at each threshold boundary.
3. `authoringSubsetText()` is under 3,000 characters and contains all ten
   rules.
4. Validator rewrites: a tree with `gridTemplate: "2fr repeat(4, 1fr)"`
   produces a `validator-rewrite` loss naming the node and the key.
5. Input limits: over 1 MB, a non-string, a 101-character selector.

Browser cases:

6. **Subset.** Each of the six `subset/` pages: `ok`, `fidelity: "exact"`,
   no losses. This is the spike's Tier A result and must not regress.
7. **Hostile.** Each of the seven `hostile/` pages is refused or reports
   the construct as a loss, and a loopback listener started by the proof
   sees 0 HTTP requests and 0 TCP connections. Add two pages: one with
   `<link rel="prerender">` and one with `<link rel="prefetch">` pointing
   at the listener (the S-24 cases); both must leave the listener at 0.
8. **Realistic.** For each page in `realistic/`, the result is one of:
   refused; or `with-losses` with `unexplainedShare` at most 0.002. None
   may be `exact` unless a person confirms it by reading the images, and
   none may be `ok` with unexplained pixels above the threshold. Print a
   table: page, verdict, losses, `unexplainedShare`, `boxAgreement`.
   Record in the pull request how many are refused, and which loss kinds
   are most common: that is the evidence for what to widen next.
9. **Named silent losses.** `r-footer` (the grid template) reports a
   `validator-rewrite`. `r-pricing` reports `flex-grow`. `r-testimonials`
   reports `auto-margin`. `r-signin` reports `body-style`. `r-landing-tw`
   is compiled and is not an unstyled page: its `pixelShare` is far below
   the 3.61% the review measured for the unstyled import, or it is
   refused with a reason that names Tailwind.
10. **No blocked URL stays.** A page with an image on
    `http://127.0.0.1:<listener>` converts with the image removed from the
    tree and a `blocked-resource` loss.
11. **Speed.** Median import under 6 seconds over the subset pages, and
    no single one over 15 seconds. Print the timings.
12. **Route shape**, offline, in the style of
    `scripts/agent-runs-proof.ts` lines 170 to 188: the tool is
    registered; `rulesOnly` makes no HTTP call; the tool omits `tree` when
    `write` is true.

Add to `scripts/security-regression-check.ts`: the import route
authenticates before the guard like every agent route, has the rate limit
with `subjectKey`, and the source of `lib/import/import-html.ts` contains
`lockDownPage(` and `withRenderCsp(` and no `writeFile`, `console.log(html`
or `console.log(input`.

Show three negative controls and report them: restore the spike's
"touches any loss" rule in `unexplainedPixels` and see case 1 and case 8
fail; skip the validator comparison and see case 9 fail; leave a blocked
image URL in the tree and see case 10 fail.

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

- `scripts/html-import-proof.ts`, 12 cases, three negative controls.
- Regression: `proof:render-lockdown`, `proof:agent-platform`,
  `proof:agent-rate-limit`, `security:regression`, `proof:all` in both
  modes, the build.
- Not testable here: the route against a real project and token, and the
  serverless Chromium build. Say so, and give the owner one command to try
  on a preview.

## Done criteria

- [ ] The six subset pages import as `exact`
- [ ] No realistic page is `ok` with `unexplainedShare` above 0.002
- [ ] The five named silent losses are reported (case 9)
- [ ] The loopback listener sees 0 requests and 0 connections in case 7, including prerender and prefetch
- [ ] `grep -rn "writeFile\|console.log(html" lib/import` prints nothing
- [ ] `ls scripts/spikes/html-import 2>/dev/null` prints nothing
- [ ] `npm run proof:all` exits 0 in both modes; `npm run build` exits 0
- [ ] The pull request has the realistic-pages table and the three negative controls

## STOP conditions

- Plan 028 is not done (the precondition).
- A subset page that was 6 of 6 in the spike is no longer `exact` after the
  converter moves into a module, and the cause is not a mistake in the
  move.
- Making a fixture pass would need a change to `DesignNodeStyle`, the
  validator's rules, the exporter or the comparison thresholds.
- The loopback listener sees any request or connection.
- A realistic page comes back `ok` with visible differences and no way to
  detect them with per-pixel attribution. Report the page and the
  difference; do not loosen the check.
- An import takes more than 30 seconds, or the proof is flaky (fails more
  than once in ten runs without a code change).

## Maintenance notes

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
