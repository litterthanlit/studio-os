# Plan 012: A measured grid, type scale or palette is passed to the generator as a soft hint even when no reference was given that role

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: this plan is written against the branch
> `claude/m2-verify-harness-fixes-uwgm2v` at commit `ac4cb16`, on top of
> plan 011. Run `grep -c "briefToneConflicts" lib/intent/brief.ts` and
> `grep -c "targetWidth" lib/intent/brief.ts`. Both must print `1` or more.
> If either prints `0`, STOP: the integration branch or plan 011 has not
> landed in your checkout.
>
> The `brief.ts` and `compile.ts` changes this plan builds on come from pull
> request #40 (harness fix 3, "the brief wins tone conflicts"), which was open
> and held back on 2026-11-14. If #40 is closed without merging, report back:
> the excerpts need refreshing against `main`.
>
> **Drift check**: compare the "Current state" excerpts against the live
> code by hand. Plan 011 rewrites the layout directive and adds `cssSizes`
> to the typography directive, so those two blocks will differ from the
> excerpts in the ways plan 011 describes. Any other difference is a STOP
> condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (adds lines to the generation prompt)
- **Depends on**: plans/011-measured-type-and-grid-in-css-pixels.md
- **Category**: bug
- **Planned at**: `ac4cb16` on `claude/m2-verify-harness-fixes-uwgm2v`, 2026-11-13

## Why this matters

Each reference is given roles such as layout, typography or colour. The
designer can set them with chips. When they do not, roles are inferred, at
most two per reference, and colour is tried last. The directives that carry
measured facts to the generator are built only for the reference that "owns"
a role.

The result is that measurements are made and then thrown away. A screenshot
is usually inferred as layout plus components, so its measured palette has no
owner and never reaches the prompt. The generator then works from a palette
guessed by an older model call. The same happens to a measured type scale on
a primary reference that was not given the typography role, and to a measured
grid.

After this plan, when no reference owns layout, typography or colour, the
best available measurement is still passed along. It is marked as unowned, is
always soft, and does not displace anything that is already in the prompt.

## Current state

All excerpts are from `ac4cb16`. Line numbers for `brief.ts` are before
plan 011.

- **Role inference caps at two and tries colour last**
  (`lib/intent/brief.ts:51-62`):

  ```ts
  export function inferRolesFromPerception(perception?: ReferencePerception): ReferenceRole[] {
    if (!perception) return ["mood"];
    const roles: ReferenceRole[] = [];
    const type = perception.composition?.referenceType;
    if (perception.measured.grid && perception.measured.grid.confidence >= 0.6 && perception.measured.grid.columns >= 2) roles.push("layout");
    if (perception.measured.type?.accepted && perception.measured.type.confidence >= 0.5) roles.push("typography");
    if (type === "photograph") roles.push("imagery");
    if (perception.appUi || type === "screenshot") roles.push("components");
    const accent = perception.measured.palette?.swatches.find((s) => s.role === "accent");
    if (accent && accent.area >= 0.08) roles.push("color");
    return roles.length > 0 ? [...new Set(roles)].slice(0, 2) : ["mood"];
  }
  ```

  `ReferenceType` is
  `"screenshot" | "photograph" | "editorial" | "poster" | "mixed"`
  (`types/composition-analysis.ts:1`).

- **Only an owner produces a measured directive**
  (`lib/intent/brief.ts:178-182`, `:206-208`):

  ```ts
  /** The reference that speaks for a role: role owners first (primary before default), never muted. */
  function ownerFor(brief: BriefDraft, role: ReferenceRole): BriefReference | undefined {
    const owners = brief.references.filter((ref) => ref.weight !== "muted" && ref.roles.includes(role));
    return owners.find((ref) => ref.weight === "primary") ?? owners[0];
  }
  ```

  ```ts
  const layoutRef = ownerFor(brief, "layout");
  const typeRef = ownerFor(brief, "typography");
  const colorRef = ownerFor(brief, "color");
  ```

  Each of the three directive blocks that follow starts with
  `if (layoutRef && grid)`, `if (typeRef && type?.accepted)` or
  `if (colorRef && palette && palette.swatches.length > 0)`. With no owner,
  nothing is emitted.

- **The colour directive** (`lib/intent/brief.ts:230-247`):

  ```ts
  const palette = colorRef ? perceptions[colorRef.assetId]?.measured.palette : null;
  if (colorRef && palette && palette.swatches.length > 0) {
    const byRole = (role: string) => palette.swatches.find((s) => s.role === role);
    const parts = (["background", "surface", "text", "accent"] as const)
      .map((role) => (byRole(role) ? `${role} ${byRole(role)!.hex} (${Math.round(byRole(role)!.area * 100)}%)` : null))
      .filter(Boolean);
    const saturation = toneAxis("saturation");
    directives.push({
      dimension: "color",
      rule: saturation
        ? `Palette structure from ${colorRef.assetId} (${parts.join(", ")}); the brief asks for a ${saturation.brief} palette, so recolor accents to match`
        : `Palette measured from ${colorRef.assetId}: ${parts.join(", ")}`,
      value: palette.swatches.map((s) => ({ hex: s.hex, role: s.role, area: s.area })),
      // A palette the brief contradicts is a structure hint, never a HARD color rule.
      hardness: palette.confidence >= 0.7 && !saturation ? "hard" : "soft",
      provenance: { source: "measured", refIds: [colorRef.assetId], confidence: palette.confidence },
    });
  }
  ```

- **The directive type** (`lib/intent/brief.ts:32-38`):

  ```ts
  export type BriefDirective = {
    dimension: "layout" | "typography" | "color" | "mode" | "imagery" | "components" | "mood" | "density" | "tone";
    rule: string;
    value: unknown;
    hardness: "hard" | "soft";
    provenance: Provenance;
  };
  ```

- **How the compile treats a measured directive** (`lib/taste/compile.ts`):

  ```ts
  // lib/taste/compile.ts:214-220
  // 3. Measured (and brief-perceived) directives replace perceived ones on their dimension.
  for (const d of layered.measured) {
    const { directive, dimension, hard: isHard } = measuredToDirective(d);
    if (explicit.has(dimension)) continue;
    if (d.provenance.source === "measured" || d.provenance.source === "explicit") replace(dimension);
    (isHard ? hard : soft).push(directive);
  }
  ```

  `replace(dimension)` removes every existing hard and soft directive on that
  dimension. So any directive with `source: "measured"` displaces the
  perceived one, whatever its hardness.

  The measured type scale also overwrites the profile's type sizes
  (`lib/taste/compile.ts:90-99`, rewritten by plan 011): it looks for
  `measured.find((d) => d.dimension === "typography" && d.provenance.source === "measured")`.

  Measured colours change the design tokens only when the directive is hard
  (`lib/taste/compile.ts:297-299`):

  ```ts
  function measuredColorTokens(tokens: DesignSystemTokens, layered: LayeredTaste): DesignSystemTokens {
    const color = layered.measured.find((d) => d.dimension === "color" && d.provenance.source === "measured");
    if (!color || color.hardness !== "hard" || color.provenance.confidence < HARD_CONFIDENCE) return tokens;
  ```

- **Type is measured only for some references**
  (`lib/engine/steps/analyzeReferences.ts:29`): primary references and those
  with the typography role. This plan does not change that.

- **The Intent Card lists measured directives**
  (`lib/intent/reference-actions.ts`, `intentCardModel`): one row per
  directive whose provenance source is `measured` or `explicit`, with the id
  `d-${directive.dimension}`. With this plan there is still at most one
  directive per dimension, so ids stay unique.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline.
  `scripts/intent-engine-proof.ts` builds briefs from fake perceptions.
  `scripts/taste-compile-proof.ts` covers the compile.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Brief proof | `npm run proof:intent-engine` | exit 0 |
| Compile proof | `npm run proof:taste-compile` | exit 0 |
| Related | `npm run proof:intent-ui`, `npm run proof:multi-ref-fusion`, `npm run proof:engine-pipeline` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/intent/brief.ts`
- `lib/taste/compile.ts` (two guards)
- `scripts/intent-engine-proof.ts`, `scripts/taste-compile-proof.ts` (new cases)

**Out of scope** (do NOT touch, even though they look related):
- `inferRolesFromPerception` and the cap of two inferred roles. Changing who
  owns a role changes which directives are HARD.
- `ownerFor`. Owners keep exactly their current behaviour.
- `lib/intent/conflicts.ts`.
- `lib/engine/steps/analyzeReferences.ts`. Which references get a type
  measurement stays as it is.
- `lib/canvas/directive-compiler.ts` and `lib/canvas/design-tree-prompt.ts`.
- The perceived directives for imagery, components and mood.

## Git workflow

- Branch: `advisor/012-unowned-measurements-reach-the-prompt`, from `main`
  after plan 011 has merged.
- One commit: `fix(intent): unowned measurements reach the generator as soft hints`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Mark ownership on the directive type

In `lib/intent/brief.ts`, add an optional field to `BriefDirective`:

```ts
/** "fallback": no reference owns this role; the measurement is a hint from the best available reference. */
ownership?: "fallback";
```

Owner directives leave it unset, so every existing directive is unchanged.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Find the best unowned measurement

In `lib/intent/brief.ts`, below `ownerFor`, add:

```ts
/**
 * When no reference owns a role, the reference whose measurement can still
 * inform it: not muted, not ignored, primary before default, in brief order.
 * Photographs are skipped: their pixels are a scene, not a page.
 */
function fallbackSourceFor<T>(
  brief: BriefDraft,
  perceptions: Record<string, ReferencePerception | undefined>,
  pick: (perception: ReferencePerception) => T | null | undefined,
): { ref: BriefReference; value: T } | undefined {
  const candidates = brief.references.filter((ref) => ref.weight !== "muted" && !ref.roles.includes("ignore"));
  const ordered = [...candidates.filter((ref) => ref.weight === "primary"), ...candidates.filter((ref) => ref.weight !== "primary")];
  for (const ref of ordered) {
    const perception = perceptions[ref.assetId];
    if (!perception || perception.composition?.referenceType === "photograph") continue;
    const value = pick(perception);
    if (value) return { ref, value };
  }
  return undefined;
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: Emit fallback directives

In `briefToDirectives`, after each of the three owner blocks, add an `else`
branch that runs only when there is no owner. The thresholds are the same
ones `inferRolesFromPerception` uses.

Layout, after the `if (layoutRef && grid) { ... }` block:

```ts
if (!layoutRef) {
  const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.grid && p.measured.grid.confidence >= 0.6 && p.measured.grid.columns >= 2 ? p.measured.grid : null));
  if (found) {
    directives.push({
      dimension: "layout",
      rule: `No reference was given the layout role; ${found.ref.assetId} measures as a ${found.value.columns}-column grid (measured at ${found.value.width}px)`,
      value: { columns: found.value.columns, measuredWidth: found.value.width },
      hardness: "soft",
      ownership: "fallback",
      provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
    });
  }
}
```

Typography, after the `if (typeRef && type?.accepted) { ... }` block:

```ts
if (!typeRef) {
  const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.type?.accepted && p.measured.type.confidence >= 0.5 ? p.measured.type : null));
  if (found) {
    directives.push({
      dimension: "typography",
      rule: `No reference was given the typography role; ${found.ref.assetId} measures a type scale ratio of ${found.value.ratio} (${found.value.named})`,
      value: { ratio: found.value.ratio },
      hardness: "soft",
      ownership: "fallback",
      provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
    });
  }
}
```

The typography fallback carries the ratio only. It has no `sizes` and no
`cssSizes`, so it cannot set the profile's type sizes.

Colour, after the `if (colorRef && palette && ...) { ... }` block:

```ts
if (!colorRef) {
  const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.palette && p.measured.palette.swatches.length > 0 ? p.measured.palette : null));
  if (found && !toneAxis("saturation")) {
    const byRole = (role: string) => found.value.swatches.find((s) => s.role === role);
    const parts = (["background", "surface", "text", "accent"] as const)
      .map((role) => (byRole(role) ? `${role} ${byRole(role)!.hex} (${Math.round(byRole(role)!.area * 100)}%)` : null))
      .filter(Boolean);
    directives.push({
      dimension: "color",
      rule: `No reference was given the color role; ${found.ref.assetId} measures as: ${parts.join(", ")}`,
      value: found.value.swatches.map((s) => ({ hex: s.hex, role: s.role, area: s.area })),
      hardness: "soft",
      ownership: "fallback",
      provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
    });
  }
}
```

When the brief contradicts the references on saturation
(`toneAxis("saturation")` is set), no fallback palette is emitted. The brief
wins on tone.

The `modeSource` line below these blocks uses `colorRef`. Leave it as it is.

**Verify**: `npm run typecheck` exits 0.

### Step 4: Keep fallback directives from displacing anything

In `lib/taste/compile.ts`:

1. In the type-scale block (lines 90-99 before plan 011), change the lookup
   so a fallback directive is never used to set type sizes:

   ```ts
   const type = measured.find((d) => d.dimension === "typography" && d.provenance.source === "measured" && d.ownership !== "fallback");
   ```

2. In step 3 of `compileLayeredDirectives`, only an owned measurement
   replaces the perceived directive:

   ```ts
   if ((d.provenance.source === "measured" || d.provenance.source === "explicit") && d.ownership !== "fallback") replace(dimension);
   ```

`measuredColorTokens` needs no change: a fallback is never hard, so it
already returns the tokens untouched.

**Verify**: `npm run typecheck` exits 0. `npm run proof:taste-compile` exits 0
before you add new cases.

### Step 5: Prove it

In `scripts/intent-engine-proof.ts`, add cases. Use fake perceptions in the
shape the file already uses.

1. **Unowned palette is emitted.** One primary reference with explicit roles
   `["layout"]` and a measured palette with four swatches. The directives
   contain exactly one `color` directive with `ownership === "fallback"`,
   `hardness === "soft"`, `provenance.source === "measured"`, and
   `provenance.refIds` equal to that reference's id. Its rule starts with
   `No reference was given the color role`.
2. **An owner wins.** Add a second reference with explicit roles `["color"]`
   and its own palette. The single `color` directive has no `ownership`
   field and names the second reference.
3. **Photographs are skipped.** One reference with roles `["mood"]`, a
   palette, and `composition.referenceType === "photograph"`. No `color`
   directive.
4. **Ignored and muted references are skipped.** One reference with roles
   `["ignore"]` and one with `weight: "muted"`, each with a palette and grid.
   No `color` or `layout` directive.
5. **Primary first.** A default reference listed first and a primary
   reference listed second, both with palettes and roles `["components"]`.
   The fallback names the primary one.
6. **Unowned grid.** A reference with roles `["components"]` and a measured
   grid with 12 columns and confidence 0.8 gives a `layout` directive with
   `ownership === "fallback"` whose value has `columns: 12` and no `gutter`
   key. With confidence 0.5 there is no `layout` directive.
7. **Unowned type scale.** A reference with roles `["components"]` and an
   accepted measured type scale gives a `typography` directive with
   `ownership === "fallback"` whose value has `ratio` and neither `sizes` nor
   `cssSizes`.
8. **The brief wins on tone.** If the fixture file has a helper for building
   a brief with a saturation tone conflict, use it and assert no fallback
   `color` directive is emitted. If it has none, skip this case and say so in
   your report.

In `scripts/taste-compile-proof.ts`, add cases:

9. **A fallback does not replace the perceived directive.** Compile a derived
   profile that produces a `palette` directive, plus a measured brief
   directive `{ dimension: "color", ownership: "fallback", hardness: "soft", provenance: { source: "measured", refIds: ["r"], confidence: 0.9 }, ... }`.
   The result still contains the profile's own `palette` directive, and also
   contains the fallback's rule text in `soft`.
10. **An owned measurement still replaces it.** The same input without
    `ownership` removes the profile's `palette` directive, as today.
11. **A fallback type directive does not set type sizes.** With a fallback
    typography directive and a derived profile whose `typeScaleSource` is
    `"fallback"`, the compiled profile's `typeScale` and `typeScaleSource`
    are unchanged.
12. **A fallback alone switches on the layered compile, and that is all it
    does.** Compile a derived profile with exactly one brief directive, a
    fallback `color` directive, and no learned rules. Compare with the same
    profile compiled with no brief directives. Assert: every directive that
    was HARD without the fallback is still present with the fallback, either
    HARD or SOFT, and the fallback's rule text is in `soft`. Print which
    dimensions moved from HARD to SOFT. This documents the side effect
    described under Maintenance notes; it must not remove any directive.

**Verify**: `npm run proof:intent-engine` and `npm run proof:taste-compile`
exit 0.

### Step 6: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit 0.

## Test plan

- Twelve new cases across two existing proofs, listed in Step 5.
- Regression: `proof:intent-ui` (the Intent Card lists measured directives),
  `proof:multi-ref-fusion`, `proof:engine-pipeline`.
- Not testable offline: whether the output improves. This plan adds soft
  lines to the generation prompt. Tell the operator to re-run the benchmark
  on a test copy before claiming any quality change, and say in your report
  that you did not run it.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0
- [ ] `grep -c 'ownership: "fallback"' lib/intent/brief.ts` prints `3`
- [ ] `grep -c 'ownership !== "fallback"' lib/taste/compile.ts` prints `2`
- [ ] `git status --short` lists only the four in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- A precondition fails.
- An existing proof asserts that a brief with no colour owner has no `color`
  directive. Report the assertion; the owner should confirm the new
  behaviour is wanted.
- `proof:intent-ui` fails because the Intent Card now shows a row it did not
  show before. Report what the row says. Do not hide it.
- You find that a fallback directive ends up HARD anywhere in the compiled
  output.

## Maintenance notes

- **What changes for the designer.** The Intent Card gains a row such as
  "No reference was given the color role; A measures as: ...". That is
  deliberate: it shows a fact that was previously dropped, and prompts the
  designer to add a role chip if they want it enforced.
- **Two palettes in one prompt.** When no reference owns colour, the prompt
  now holds the perceived palette (possibly hard) and the measured one
  (soft). They can disagree. Making the measured palette win outright is the
  larger change tracked as R-12 in `plans/README.md`; it needs a benchmark
  comparison first.
- **Side effect when the fallback is the only brief directive.** The compile
  treats a brief with any directive as "layered"
  (`isLayered` in `lib/taste/compile.ts`: `layered.measured.length > 0 || layered.learned.length > 0`).
  On that path, perceived numeric rules (type scale, spacing, radius, density,
  grid) are demoted from HARD to SOFT and the archetype's banned node types
  become a soft hint. A brief with references almost always has a `mode`
  directive already, so this path is normally on. In the rare run where the
  fallback is the only directive, it now switches on. Nothing is removed.
  Proof case 12 records which dimensions move.
- **Promotion.** If the designer adds a colour chip to the reference, it
  becomes the owner and the existing owner path applies, including the
  chance of a hard rule.
- Reviewer: confirm no path can make a fallback directive hard, and that the
  owner blocks are byte-for-byte unchanged apart from plan 011's edits.
