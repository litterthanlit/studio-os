# Plan 032 (follow-up to 030): A reported import loss explains only the pixels its own feature paints

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plan 030 must be merged.
> `grep -c "isLayoutLoss" lib/import/compare.ts` must print 1 or more, and
> `ls plans/assets/032-fixtures` must list four HTML files.
>
> **Drift check**: `git diff --stat <030 merge commit>..HEAD -- lib/import scripts/html-import-proof.ts scripts/fixtures/html-import`
> Any change there since 030 merged is a STOP condition until it is read.

## Status

TODO. Written 2026-11-18 by the orchestrator of plan 030, from that plan's
fifth review round. Model: **Opus** (it changes the verdict logic that
`import_html` callers rely on).

## Why this matters

`import_html` grades a page `exact`, `with-losses` or refused. A page is
`with-losses` only if every pixel that differs between the page and the
check render is explained by a reported loss. Plan 030 shipped with the
rule "a pixel is explained when it lies in the box of a loss that has a
box" for every non-layout loss. Layout losses (flex-grow, auto-margin,
list-marker, a validator rewrite of a layout key) explain nothing, by the
owner's ruling during 030's review.

The remaining rule is too generous. A loss whose feature paints a sliver
of its element still excuses every difference anywhere in that element's
box, including differences it did not cause. Two pages reproduce it
(reviewed and reproduced by the orchestrator on 2026-11-18):

- **One-sided border.** A grid of three panels, each with a multi-layer
  inset `box-shadow` that `parseShadow` drops without a loss. Without a
  border the page is refused (unexplained 0.0445). Add
  `border-bottom:1px solid #E5E5E0` on the grid container and it comes
  back `ok`, `with-losses`, unexplained 0, pixelShare 0.0479. The only loss
  is `one-sided-border`, box 1344x86, covering all three panels.
- **Inline style.** A 400 px card with no padding and a dropped inset band
  on its bottom edge, holding `<p style="height:200px">`. Plain text:
  refused (0.0222). One `<b>bold</b>` word in the paragraph: `ok`,
  `with-losses`, unexplained 0. The only loss is `inline-style`, box
  400x200.

Agents are told `with-losses` means "this came across except the listed
items". Today that can hide several percent of unrelated drift. One-sided
borders and inline styles are the most common losses in the fixtures
(`b-article`, `b-dashboard`, `b-landing`, `r-article` are `with-losses` on
exactly these kinds), so the proof cannot currently tell whether those
rows also hide a silent drop.

## Decisions already made (do not reopen)

- Layout losses explain nothing (030 review, round 4). Keep it.
- `exact` means zero losses of any kind; losses with no box get
  `with-losses` only under the strict test (030 review, round 2). Keep it.
- The numeric thresholds stay as 030 shipped them: box tolerance 2 px,
  loss tolerance 16, exact tolerance 4, unexplained share 0.002, box
  agreement 0.95, explaining boxes grown by 2 px.
- `DesignNodeStyle`, the validator and the exporter do not change.

## The rule to build

A loss explains only the area its own feature paints, never the area of
its descendants:

| loss kind | explains |
|---|---|
| `one-sided-border`, `border-style` | the band along each affected side: border width + 2 px, inside the element's border box |
| `outline` | the outline band outside the border box: outline width + offset + 2 px |
| `inline-style`, `text-shadow`, `letter-spacing` and other text-run losses | the rectangles of the affected text runs (`Range.getClientRects()` of the text nodes from the first styled run onward), each grown by 2 px; for `text-shadow`, grown by the shadow's blur + offset |
| `background`, `background-image` (paint-only, element keeps its children) | the element's padding box minus every descendant's border box |
| `box-shadow` loss (when one is reported) | the band between the border box and the border box grown by the shadow's spread + blur + offset |
| opaque replaced content: `svg`, `iframe`, `embed`, `table`, `form-field`, `blocked-resource`, `large-image`, `video` | the whole box, as today |
| anything not listed | the whole box minus descendants' boxes; list each such kind in the PR so a reviewer can move it into a row above |

The paint areas are measured in the page by the converter (it already
runs in the page and has every element's computed style and box) and
carried on the loss internally, like `TrackedLoss.node`. They are stripped
from results.

## Scope

- `lib/import/html-to-design.ts`: measure the paint rectangles for each
  loss kind above.
- `lib/import/compare.ts`: `explainingBoxes` uses the paint rectangles.
- `lib/import/import-html.ts`: carry the rectangles; strip them from
  results.
- `scripts/html-import-proof.ts` and `scripts/fixtures/html-import/review/`.
- `docs/VERIFY.md`: one sentence.

Nothing else.

## Steps

### Step 1: Measure paint areas

In the converter, record for each loss the paint rectangles per the
table. Verify on `b-article` that its `inline-style` losses carry text
rectangles, not the paragraph box.

### Step 2: Explain only paint

Switch `explainingBoxes` to the paint rectangles. Add fixtures, all
pinned `refused`:
- `p1-border-launder.html` and `p1ctl.html` (the one-sided-border pair)
- `p2-inline-launder.html` and `p2ctl.html` (the inline-style pair)

Copy them from `plans/assets/032-fixtures/` (`P1.html`, `P1ctl.html`,
`P2.html`, `P2ctl.html`, the reviewer's exact pages), then delete that
directory in this plan's last commit.

Add a pure case 1 check for each table row: a difference inside the
paint area is explained; the same difference one descendant deeper is
not.

### Step 3: Re-run every pinned verdict

Run case 8 and compare every row with its pin. For each row that moves:
- if a subset page (`a-*`) is no longer `exact`, STOP;
- if a `with-losses` row becomes refused, inspect its unexplained pixels
  and say what they are. A real silent drop is a finding (list it); a
  measurement gap in this plan's paint areas is a bug to fix here.

### Step 4: Negative controls

Each applied temporarily, then reverted:
1. Paint areas replaced by whole boxes: case 8 fails on p1 and p2.
2. Text-run losses explain the whole element: case 8 fails on p2.
3. Descendant subtraction skipped for `background`: a pure case 1 check
   fails.

### Step 5: Gate

`npm run typecheck`, `npx eslint . --ignore-pattern ".claude/**"`,
`npm run security:regression`, `npm run proof:html-import` 10 runs in a
row, `npm run proof:all`, `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all`,
`npm run build`.

## Done criteria

- p1 and p2 are refused; their controls are refused.
- Every row from plan 030's original set keeps its verdict, or the PR
  explains each move as a real drop the old rule hid.
- The six subset pages are `exact`.
- The three negative controls fail as stated.
- 10 of 10 `proof:html-import` runs pass; no import over 20 s.

## STOP conditions

- A subset page stops being `exact`.
- A fix would need a change to `DesignNodeStyle`, the validator, the
  exporter or a threshold.
- More than three original `with-losses` rows become refused and the
  cause is not a real silent drop.
- The proof fails more than once in 10 runs.
