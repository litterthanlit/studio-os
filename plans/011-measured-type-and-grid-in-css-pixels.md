# Plan 011: Measured type sizes and grid spacing reach the prompt in CSS pixels at the target width

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: this plan is written against the branch
> `claude/m2-verify-harness-fixes-uwgm2v` at commit `ac4cb16`, which changes
> `lib/intent/brief.ts` and `lib/taste/compile.ts` and was not yet merged
> when the plan was written. Run
> `grep -c "briefToneConflicts" lib/intent/brief.ts`. It must print `1` or
> more. If it prints `0`, that work has not merged into your checkout: STOP.
>
> The `brief.ts` and `compile.ts` changes this plan builds on come from pull
> request #40 (harness fix 3, "the brief wins tone conflicts"), which was open
> and held back on 2026-11-14. If #40 is closed without merging, report back:
> the excerpts need refreshing against `main`.
>
> **Drift check**: `git diff --stat ac4cb16..HEAD -- lib/intent/brief.ts lib/taste/compile.ts lib/intent/measure/type.ts lib/engine/steps/buildBrief.ts scripts/taste-compile-proof.ts scripts/intent-measure-proof.ts`
> If `ac4cb16` is unknown to your checkout, skip the command and compare the
> "Current state" excerpts against the live code by hand. On a mismatch,
> treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (changes numbers in the generation prompt)
- **Depends on**: the integration branch above being merged. Run before plans 012 and 013, which edit the same functions.
- **Category**: bug
- **Planned at**: `ac4cb16` on `claude/m2-verify-harness-fixes-uwgm2v` for `brief.ts` and `compile.ts`; `3ccda8b` on `main` for the other files (identical on both), 2026-11-13

## Why this matters

Studio OS measures a reference's type scale and grid from its pixels and
turns the results into hard rules for the generating model. Two of those
numbers are in the wrong unit.

**Type.** The measurement asks a vision model for the cap height of each text
block, in image pixels. Cap height is roughly 70 percent of a font's size.
Those cap heights are then written straight into the prompt as font sizes:
"Type sizes MUST use: display 50px; heading 28px; body 16px". They are also
in the pixels of whatever image was uploaded. A retina screenshot doubles
them. A tall full-page capture, which upload scales down to 2048 pixels on
its long side, shrinks them several times over.

**Grid.** Gutters and margins are reported in the uploaded image's pixels,
with a note saying which width they were measured at. The model is left to do
the conversion.

After this plan, type sizes are anchored to a 16 pixel body size, so the
reference's proportions carry over and its pixel density does not. Grid
gutters and margins are scaled to the width being generated.

## Current state

- **The type measurement** (`lib/intent/measure/type.ts`, identical on `main`
  and the integration branch):

  ```ts
  // lib/intent/measure/type.ts:8-22
  export type TextBox = { text?: string; heightPx: number; role?: string };

  export type MeasuredTypeScale = {
    /** Cluster sizes (px, ascending). */
    sizes: number[];
    /** Fitted modular ratio between adjacent steps. */
    ratio: number;
    /** Nearest named scale (e.g. 1.333 perfect fourth). */
    named: string;
    /** Mean squared deviation (in steps) of sizes from base · ratio^n. */
    residual: number;
    accepted: boolean;
    confidence: number;
    reason?: string;
  };
  ```

  ```ts
  // lib/intent/measure/type.ts:108-113
  const TYPE_BOX_PROMPT = `Measure the typography in this image. Return ONLY JSON:
  {"boxes":[{"text":"first words","heightPx":<number>,"role":"display|heading|subheading|body|caption|label"}]}
  Rules:
  - One entry per distinct text block (up to 24). heightPx = the CAP HEIGHT of one line in image pixels, measured, not guessed from role.
  - Include the smallest body/caption text and the largest display text.
  - Do not include logos, icons or text inside photos.`;
  ```

  ```ts
  // lib/intent/measure/type.ts:116-126
  export async function measureTypeScale(imageUrl: string): Promise<MeasuredTypeScale & { boxes: TextBox[] }> {
    ...
    const boxes = parseTextBoxes(response.choices[0]?.message?.content ?? "");
    return { ...measureTypeScaleFromBoxes(boxes), boxes };
  }
  ```

  So the measured object carries the `boxes`, with each box's `role`, at
  runtime. `sizes` are clustered cap heights, smallest first.

- **Where cap heights become font sizes** (`lib/taste/compile.ts` on the
  integration branch):

  ```ts
  // lib/taste/compile.ts:90-99
  // A measured, accepted type scale replaces an approximate one.
  const type = measured.find((d) => d.dimension === "typography" && d.provenance.source === "measured");
  const sizes = (type?.value as { sizes?: number[] } | undefined)?.sizes;
  if (tasteProfile && type && sizes && sizes.length >= 3) {
    const sorted = [...sizes].sort((a, b) => a - b);
    tasteProfile = {
      ...tasteProfile,
      typeScale: { body: Math.round(sorted[0]!), heading: Math.round(sorted[Math.floor(sorted.length / 2)]!), display: Math.round(sorted[sorted.length - 1]!) },
      typeScaleSource: type.provenance.confidence >= HARD_CONFIDENCE ? "measured" : "fallback",
    };
  }
  ```

  The directive compiler then prints them
  (`lib/canvas/directive-compiler.ts:223-244`): with
  `typeScaleSource === "measured"` the rule is
  `Type sizes MUST use: display Npx; heading Npx; body Npx` and it is HARD.

- **Where the type directive is built** (`lib/intent/brief.ts` on the
  integration branch):

  ```ts
  // lib/intent/brief.ts:220-229
  const type = typeRef ? perceptions[typeRef.assetId]?.measured.type : null;
  if (typeRef && type?.accepted) {
    directives.push({
      dimension: "typography",
      rule: `Type scale ratio ${type.ratio} (${type.named}); sizes step by ×${type.ratio}`,
      value: { ratio: type.ratio, sizes: type.sizes },
      hardness: type.confidence >= 0.6 ? "hard" : "soft",
      provenance: { source: "measured", refIds: [typeRef.assetId], confidence: type.confidence },
    });
  }
  ```

- **The grid directive** (same file):

  ```ts
  // lib/intent/brief.ts:210-219
  const grid = layoutRef ? perceptions[layoutRef.assetId]?.measured.grid : null;
  if (layoutRef && grid) {
    directives.push({
      dimension: "layout",
      rule: `Use a ${grid.columns}-column grid with ${grid.gutter}px gutters and ${grid.marginLeft}px outer margins (measured at ${grid.width}px)`,
      value: { columns: grid.columns, gutter: grid.gutter, margin: grid.marginLeft, width: grid.width },
      hardness: grid.confidence >= 0.7 ? "hard" : "soft",
      provenance: { source: "measured", refIds: [layoutRef.assetId], confidence: grid.confidence },
    });
  }
  ```

  `grid.width` is the uploaded image's width in pixels
  (`lib/intent/measure/grid.ts:17-18`). `gutter` and `marginLeft` are in the
  same pixels.

- **The function signature and its one caller**:

  ```ts
  // lib/intent/brief.ts:189-192
  export function briefToDirectives(
    brief: BriefDraft,
    perceptions: Record<string, ReferencePerception | undefined>,
  ): BriefDirective[] {
  ```

  ```ts
  // lib/engine/steps/buildBrief.ts:27 and :50
  const breakpoint = input.breakpoint ?? (intentProfile.outputType === "mobile-app-ui" ? "mobile" : "desktop");
  ...
  directives: briefToDirectives(brief, perceptions),
  ```

- **The Intent Card strips the width note** with a pattern that must keep
  matching (`lib/intent/reference-actions.ts`, `intentCardModel`):

  ```ts
  text: directive.rule.replace(/ \(measured at \d+px\)/, ""),
  ```

- **Existing proof expectations.** `scripts/taste-compile-proof.ts` line 74
  uses a fixture directive with `value: { ratio: 1.333, sizes: [16, ...] }`
  and line 141 asserts
  `{ body: 16, heading: 28, display: 50 }` with source `"measured"`. That
  fixture has no `cssSizes`, so it exercises the legacy path this plan keeps.

- Artboard widths: desktop is 1440, mobile is 375.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline.
  `scripts/intent-measure-proof.ts` covers `lib/intent/measure/`;
  `scripts/taste-compile-proof.ts` covers `lib/taste/compile.ts`;
  `scripts/intent-engine-proof.ts` covers the brief.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Measure proof | `npm run proof:intent-measure` | exit 0 |
| Brief proof | `npm run proof:intent-engine` | exit 0 |
| Compile proof | `npm run proof:taste-compile` | exit 0 |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/intent/measure/type.ts` (one new exported pure function)
- `lib/intent/measure/index.ts` (export it)
- `lib/intent/brief.ts` (the typography and layout directives, and one optional parameter)
- `lib/engine/steps/buildBrief.ts` (pass the target width)
- `lib/taste/compile.ts` (lines 90-99)
- `scripts/intent-measure-proof.ts`, `scripts/taste-compile-proof.ts`, `scripts/intent-engine-proof.ts` (new cases)

**Out of scope** (do NOT touch, even though they look related):
- `TYPE_BOX_PROMPT` and the fitting code in `measureTypeScaleFromBoxes`. The
  ratio is scale-free and correct.
- `lib/intent/measure/grid.ts`. The measurement stays in image pixels; only
  the directive converts.
- `lib/canvas/directive-compiler.ts`. Its rule text stays.
- `lib/canvas/reference-upload.ts`. Recording the original image size at
  upload is a larger follow-up.
- `lib/intent/reference-actions.ts`. Keep the rule text compatible with its
  pattern instead.
- `ANALYZER_VERSION`. Cached analyses stay valid: the stored measurement does
  not change, only how it is turned into directives.

## Git workflow

- Branch: `advisor/011-measured-type-and-grid-in-css-pixels`, from `main`
  after the integration branch has merged.
- Commits: `fix(intent): measured type sizes are anchored to the body size, not written as raw cap heights`
  and `fix(intent): measured grid gutters and margins are scaled to the target width`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Convert cap heights to CSS font sizes

In `lib/intent/measure/type.ts`, add:

```ts
/**
 * Font sizes in CSS px for a measured scale. Measured sizes are cap heights in
 * the pixels of the uploaded image, so neither their unit nor their scale is a
 * font size. They are rescaled so the body text is `bodyPx`: the median cap
 * height of boxes the model labelled "body", else the smallest cluster.
 */
export function typeSizesInCssPx(
  type: Pick<MeasuredTypeScale, "sizes"> & { boxes?: TextBox[] },
  bodyPx = 16,
): number[] {
  const sizes = type.sizes.filter((s) => Number.isFinite(s) && s > 0);
  if (sizes.length === 0) return [];
  const bodyCaps = (type.boxes ?? [])
    .filter((box) => box.role === "body" && Number.isFinite(box.heightPx) && box.heightPx > 0)
    .map((box) => box.heightPx)
    .sort((a, b) => a - b);
  const anchor = bodyCaps.length > 0 ? bodyCaps[Math.floor(bodyCaps.length / 2)]! : sizes[0]!;
  const scale = bodyPx / anchor;
  return sizes.map((s) => Math.max(8, Math.min(200, Math.round(s * scale))));
}
```

Export it from `lib/intent/measure/index.ts` next to `measureTypeScale`.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Put the CSS sizes on the directive

In `lib/intent/brief.ts`, import `typeSizesInCssPx` from `./measure` (check
how the file imports other measure types and match it). In the typography
directive, change `value` to:

```ts
value: { ratio: type.ratio, sizes: type.sizes, cssSizes: typeSizesInCssPx(type) },
```

`type` is the object stored on the perception, so it carries `boxes` when the
measurement produced them. The rule text does not change.

**Verify**: `npm run typecheck` exits 0.

### Step 3: Use the CSS sizes when compiling

In `lib/taste/compile.ts`, replace lines 90-99 with:

```ts
// A measured, accepted type scale replaces an approximate one. `cssSizes` are
// font sizes anchored to a 16px body; briefs stored before they existed carry
// only raw `sizes`, which are used as before.
const type = measured.find((d) => d.dimension === "typography" && d.provenance.source === "measured");
const typeValue = type?.value as { sizes?: number[]; cssSizes?: number[] } | undefined;
const css = typeValue?.cssSizes && typeValue.cssSizes.length >= 3 ? [...typeValue.cssSizes].sort((a, b) => a - b) : null;
const raw = typeValue?.sizes && typeValue.sizes.length >= 3 ? [...typeValue.sizes].sort((a, b) => a - b) : null;
if (tasteProfile && type && (css || raw)) {
  const typeScale = css ? typeScaleFromCssSizes(css) : { body: Math.round(raw![0]!), heading: Math.round(raw![Math.floor(raw!.length / 2)]!), display: Math.round(raw![raw!.length - 1]!) };
  tasteProfile = {
    ...tasteProfile,
    typeScale,
    typeScaleSource: type.provenance.confidence >= HARD_CONFIDENCE ? "measured" : "fallback",
  };
}
```

and add this exported helper above `compileLayeredTaste`:

```ts
/** body / heading / display from ascending CSS font sizes anchored to a 16px body. */
export function typeScaleFromCssSizes(sorted: number[]): { body: number; heading: number; display: number } {
  const body = 16;
  const display = Math.min(Math.max(...sorted, body + 8), 160);
  const between = sorted.filter((s) => s > body && s < display);
  const heading = between.length > 0 ? between[Math.floor((between.length - 1) / 2)]! : Math.round(Math.sqrt(body * display));
  return { body, heading, display };
}
```

**Verify**: `npm run typecheck` exits 0. `npm run proof:taste-compile` exits 0
without any change to the proof (its fixture has no `cssSizes`, so the legacy
branch runs and still yields `{ body: 16, heading: 28, display: 50 }`).

### Step 4: Scale the grid to the target width

In `lib/intent/brief.ts`:

1. Add an optional third parameter to `briefToDirectives`:

   ```ts
   options: { targetWidth?: number } = {},
   ```

2. Replace the layout directive with:

   ```ts
   const grid = layoutRef ? perceptions[layoutRef.assetId]?.measured.grid : null;
   if (layoutRef && grid) {
     const targetWidth = options.targetWidth ?? 1440;
     const scale = grid.width > 0 ? targetWidth / grid.width : 1;
     // Gutters and margins only carry over between layouts of a similar kind:
     // a phone screenshot says nothing about desktop gutters, and the reverse.
     const comparable = scale >= 0.4 && scale <= 2.5;
     const gutter = Math.round(grid.gutter * scale);
     const margin = Math.round(grid.marginLeft * scale);
     directives.push({
       dimension: "layout",
       rule: comparable
         ? `Use a ${grid.columns}-column grid with ${gutter}px gutters and ${margin}px outer margins at ${targetWidth}px (measured at ${grid.width}px)`
         : `Use a ${grid.columns}-column grid (measured at ${grid.width}px)`,
       value: comparable
         ? { columns: grid.columns, gutter, margin, width: targetWidth, measuredWidth: grid.width }
         : { columns: grid.columns, measuredWidth: grid.width },
       hardness: grid.confidence >= 0.7 && comparable ? "hard" : "soft",
       provenance: { source: "measured", refIds: [layoutRef.assetId], confidence: grid.confidence },
     });
   }
   ```

   Both rule strings still end with ` (measured at Npx)`, so the Intent
   Card's pattern keeps removing it.

3. In `lib/engine/steps/buildBrief.ts`, change the call on line 50 to:

   ```ts
   directives: briefToDirectives(brief, perceptions, { targetWidth: breakpoint === "mobile" ? 375 : 1440 }),
   ```

**Verify**: `npm run typecheck` exits 0.
`grep -rn "briefToDirectives(" lib app scripts` lists every caller; each
either passes two arguments (default 1440) or three.

### Step 5: Prove it

In `scripts/intent-measure-proof.ts`, add cases for `typeSizesInCssPx`:

1. **Retina screenshot with a labelled body.** `sizes: [11, 22, 44, 110]`,
   `boxes` containing `{ heightPx: 22, role: "body" }` and
   `{ heightPx: 110, role: "display" }` → `[8, 16, 32, 80]`.
2. **Same proportions at half the pixel density** give the same answer:
   `sizes: [5.5, 11, 22, 55]` with a body box at 11 → `[8, 16, 32, 80]`.
3. **No body label.** `sizes: [12, 18, 27]`, no `boxes` → `[16, 24, 36]`.
4. **Clamps.** `sizes: [10, 400]`, no boxes → the second value is `200`.
5. **Empty.** `sizes: []` → `[]`.

In `scripts/taste-compile-proof.ts`, add cases:

6. `typeScaleFromCssSizes([8, 16, 32, 80])` → `{ body: 16, heading: 32, display: 80 }`.
7. `typeScaleFromCssSizes([16, 24, 36])` → `{ body: 16, heading: 24, display: 36 }`.
8. `typeScaleFromCssSizes([16, 300])` → display `160`, heading `51`
   (`Math.round(Math.sqrt(16 * 160))`).
9. `compileLayeredTaste` with a measured typography directive whose value is
   `{ ratio: 2, sizes: [11, 22, 44, 110], cssSizes: [8, 16, 32, 80] }` and
   confidence 0.9, on any derived profile, yields
   `typeScale` `{ body: 16, heading: 32, display: 80 }` and
   `typeScaleSource` `"measured"`.

In `scripts/intent-engine-proof.ts`, add cases for the grid. Build a brief
with one layout-owning reference whose perception has
`measured.grid = { columns: 12, columnWidth: 140, gutter: 48, marginLeft: 160, marginRight: 160, width: 2880, confidence: 0.9 }`:

10. `briefToDirectives(brief, perceptions, { targetWidth: 1440 })` gives a
    layout rule containing `24px gutters`, `80px outer margins` and
    `at 1440px (measured at 2880px)`, with `hardness: "hard"`.
11. With `{ targetWidth: 375 }` the scale is 0.13, so the rule is
    `Use a 12-column grid (measured at 2880px)` and the hardness is `"soft"`.
12. The Intent Card pattern still strips the note:
    `rule.replace(/ \(measured at \d+px\)/, "")` does not contain
    `measured`.
13. The typography directive for a reference whose measured type has
    `boxes` carries `value.cssSizes` with the same length as `value.sizes`.

**Verify**: `npm run proof:intent-measure`, `npm run proof:taste-compile` and
`npm run proof:intent-engine` exit 0.

### Step 6: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit 0.

## Test plan

- Thirteen new cases across three existing proofs, listed in Step 5.
- Not testable offline: whether the output looks better. This plan changes
  numbers in the generation prompt. Tell the operator to re-run the benchmark
  on a test copy before claiming any quality change, and say in your report
  that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0
- [ ] `grep -n "typeSizesInCssPx" lib/intent/brief.ts` returns at least one match
- [ ] `grep -n "targetWidth" lib/engine/steps/buildBrief.ts` returns one match
- [ ] `git status --short` lists only the in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The precondition fails, or the excerpts for `brief.ts` or `compile.ts` do
  not match.
- An existing proof asserts the old raw sizes for a directive that now
  carries `cssSizes`. Report the assertion. Do not change expected values
  without understanding why they were chosen.
- `measured.type` on a stored perception turns out not to carry `boxes`
  (for example, if the cache strips unknown fields). The fallback anchor
  still works, but report it, because the body anchor is the main benefit.

## Maintenance notes

- **Known limit.** When the vision model labels no block as "body", the
  smallest text is treated as body. If the smallest text is a caption, every
  size comes out too large by the caption-to-body ratio. The labelled path is
  the accurate one.
- **Body size is fixed at 16.** If a project needs a different body size, the
  designer's explicit override still wins, because explicit values take
  precedence over measured ones in the compile.
- **Cached briefs.** Briefs saved before this change have no `cssSizes`. The
  compile keeps using their raw sizes until the brief is rebuilt, which
  happens on the next run.
- **Follow-up.** Recording the original image width and device pixel ratio at
  upload (`lib/canvas/reference-upload.ts`) would make absolute sizes
  recoverable. With that, the "comparable" window for grids could be
  tightened.
- Reviewer: check the two proportion cases (1 and 2) carefully. They are the
  point of the change: the same design at two pixel densities must give the
  same sizes.
