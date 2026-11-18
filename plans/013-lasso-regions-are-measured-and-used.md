# Plan 013: A lasso region on a reference is measured and decides what that reference contributes for its role

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Preconditions (run first)**: this plan is written on top of the branch
> `claude/m2-verify-harness-fixes-uwgm2v` at `ac4cb16` and plans 009, 011
> and 012. All four commands must print `1` or more:
>
> ```
> grep -c "briefToneConflicts" lib/intent/brief.ts
> grep -c "targetWidth" lib/intent/brief.ts
> grep -c 'ownership: "fallback"' lib/intent/brief.ts
> grep -c "cached?.composition" lib/engine/steps/analyzeReferences.ts
> ```
>
> If any prints `0`, STOP and report which one.
>
> The `brief.ts` and `compile.ts` changes this plan builds on come from pull
> request #40 (harness fix 3, "the brief wins tone conflicts"), which was open
> and held back on 2026-11-14. If #40 is closed without merging, report back:
> the excerpts need refreshing against `main`.
>
> **Drift check**: compare the "Current state" excerpts against the live
> code by hand. `brief.ts` and `analyzeReferences.ts` will differ from the
> excerpts in the ways plans 009, 011 and 012 describe. Any other difference
> is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (adds a measurement path and changes which reference owns a role)
- **Depends on**: plans/009, plans/011, plans/012 (they edit the same functions)
- **Category**: bug
- **Planned at**: `ac4cb16` on `claude/m2-verify-harness-fixes-uwgm2v` for `brief.ts` and `lib/engine/types.ts`; `3ccda8b` on `main` for the other files (identical on both), 2026-11-13

## Why this matters

A designer can draw a lasso on a reference image and give the region a role:
"this navigation bar is the components I mean", "this band is the colour I
want". It is the most precise signal the product collects. Today it is
stored, it changes a cache key, and it is drawn on the X-ray overlay. Nothing
else reads it. The pipeline measures the whole image, perceives the whole
image, and builds directives from the whole image. Drawing a region forces a
taste re-extraction and changes no instruction the generator receives.

After this plan:

- a region's role makes its reference an owner of that role;
- a colour region's palette and a layout region's grid are measured from the
  cropped pixels and used in place of the whole-image measurement;
- for imagery, components and mood, the perceived qualities are limited to
  those the vision model located inside the region.

Typography regions are not measured by this plan, because that needs another
vision model call per region.

## Current state

- **Region shape** (`lib/design-memory/types.ts:22-29`):

  ```ts
  export type BriefReference = {
    assetId: string;
    weight: "primary" | "default" | "muted";
    roles: ReferenceRole[];
    /** Where the role came from: explicit (designer) > annotation > inferred. */
    roleSource?: "explicit" | "annotation" | "inferred";
    regions?: Array<{ bbox: [number, number, number, number]; role: ReferenceRole }>;
  };
  ```

  `bbox` is `[x, y, width, height]`, each from 0 to 1, in image coordinates
  (`lib/intent/reference-actions.ts`, `normalizeBBox`). A reference has at
  most eight regions, and slivers under 2 percent of a side are rejected when
  they are drawn.

- **Adding a region does not add a role chip**
  (`lib/intent/reference-actions.ts`):

  ```ts
  export function addReferenceRegion(current: ReferenceRegion[] | undefined, bbox: BBox, role: ReferenceRole): ReferenceRegion[] {
    if (bbox[2] < 0.02 || bbox[3] < 0.02) return current ?? [];
    return [...(current ?? []), { bbox, role }].slice(-8);
  }
  ```

- **Regions reach the pipeline and stop there.** `EngineReference` carries
  `regions` (`lib/engine/types.ts`). The brief copies them
  (`lib/intent/brief.ts:89-98`):

  ```ts
  const references: BriefReference[] = args.references.map((ref) => {
    const { roles, roleSource } = assignRoles(ref, args.perceptions[ref.id]);
    return {
      assetId: ref.id,
      weight: ref.weight,
      roles,
      roleSource,
      ...(ref.regions && ref.regions.length > 0 ? { regions: ref.regions } : {}),
    };
  });
  ```

  and includes them in the cache key (`briefCacheKey`). No other code under
  `lib/intent/`, `lib/taste/` or `lib/engine/steps/` reads `regions`.

- **Role assignment** (`lib/intent/brief.ts:64-72`):

  ```ts
  export function assignRoles(
    ref: BriefReferenceInput,
    perception?: ReferencePerception,
  ): { roles: ReferenceRole[]; roleSource: NonNullable<BriefReference["roleSource"]> } {
    if (ref.weight === "muted") return { roles: ["ignore"], roleSource: "explicit" };
    if (ref.roles && ref.roles.length > 0) return { roles: ref.roles, roleSource: "explicit" };
    if (ref.annotation?.trim()) return { roles: [INTENT_TO_BRIEF_ROLE[inferReferenceRole(ref.annotation)]], roleSource: "annotation" };
    return { roles: inferRolesFromPerception(perception), roleSource: "inferred" };
  }
  ```

- **The perception type** (`lib/intent/perceive.ts:30-52`):

  ```ts
  export type PerceivedQuality = {
    dimension: PerceptionDimension;
    /** Open vocabulary, e.g. "oversized serif masthead", "dense data table". */
    label: string;
    /** Normalized [x, y, w, h] in 0–1 image coordinates. */
    evidence: Array<{ bbox: [number, number, number, number] }>;
    confidence: number;
  };

  export type ReferencePerception = {
    assetId: string;
    composition: CompositionAnalysis | null;
    qualities: PerceivedQuality[];
    appUi?: AppUiComposition;
    measured: {
      palette?: MeasuredPalette;
      grid?: MeasuredGrid | null;
      type?: MeasuredTypeScale | null;
    };
    /** From the measured background lightness (measured beats perceived). */
    mode: "light" | "dark" | "unknown";
    confidence: number;
  };
  ```

- **The measurement functions accept a buffer**
  (`lib/intent/measure/image.ts`):

  ```ts
  export type ImageInput = Buffer | Uint8Array | string | RawImage;

  async function toBuffer(input: Buffer | Uint8Array | string): Promise<Buffer> {
    if (typeof input !== "string") return Buffer.from(input);
    if (input.startsWith("data:")) {
      const base64 = input.slice(input.indexOf(",") + 1);
      return Buffer.from(base64, "base64");
    }
    const res = await fetch(input);
    if (!res.ok) throw new Error(`Image fetch failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  ```

  `measurePalette(input: ImageInput, k = 8)` is at
  `lib/intent/measure/palette.ts:153` and `measureGrid(input: ImageInput)` at
  `lib/intent/measure/grid.ts:138`. `toBuffer` is not exported. The file
  already imports `sharp`.

- **The analysis step** (`lib/engine/steps/analyzeReferences.ts`, before plan
  009's edits) pushes one entry per reference from either the cache or a
  fresh `deps.perceiveReference` call, and saves fresh perceptions to the
  cache. `asset.regions` is available on each asset.

- **Engine dependencies** (`lib/engine/types.ts`, `EngineDeps`) include:

  ```ts
  /** Perception + measurement of one reference (1.3/1.4). */
  perceiveReference: (ref: LabeledImageRef, options: { measureType?: boolean }) => Promise<ReferencePerception>;
  ```

  and `lib/engine/deps.ts:87` wires it:
  `perceiveReference: (ref, options) => perceiveReference(ref, options),`.

- **Perceived directives** (`lib/intent/brief.ts`, end of
  `briefToDirectives`):

  ```ts
  for (const role of ["imagery", "components", "mood"] as const) {
    // Mood and imagery mood are tone: a brief that contradicts the references keeps them.
    if (tone.length > 0 && (role === "mood" || role === "imagery")) continue;
    const ref = ownerFor(brief, role);
    const perception = ref ? perceptions[ref.assetId] : undefined;
    if (!ref || !perception) continue;
    const dimensionFor: Record<string, string[]> = { imagery: ["imagery"], components: ["components", "controls", "navigation", "data-display", "iconography"], mood: ["mood", "density"] };
    const labels = perception.qualities
      .filter((q) => dimensionFor[role]!.includes(q.dimension) && q.confidence >= 0.5)
      .map((q) => q.label)
      .slice(0, 4);
    if (labels.length === 0) continue;
    directives.push({
      dimension: role,
      rule: `${role} from ${ref.assetId}: ${labels.join("; ")}`,
      value: labels,
      hardness: "soft",
      provenance: { source: "perceived", refIds: [ref.assetId], confidence: 0.6 },
    });
  }
  ```

- After plan 011, the layout directive scales `grid.gutter` and
  `grid.marginLeft` by `targetWidth / grid.width` and ends its rule with
  ` (measured at Npx)`.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered as `proof:<name>`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:intent-regions` | exit 0 |
| Related | `npm run proof:intent-engine`, `npm run proof:intent-measure`, `npm run proof:engine-pipeline`, `npm run proof:intent-ui`, `npm run proof:taste-degraded` | all pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `lib/intent/measure/image.ts` (export the loader; add a crop helper)
- `lib/intent/regions.ts` (create)
- `lib/intent/perceive.ts` (one optional field on the type)
- `lib/intent/brief.ts`
- `lib/engine/types.ts` (one optional dependency)
- `lib/engine/deps.ts` (wire it)
- `lib/engine/steps/analyzeReferences.ts`
- `scripts/intent-regions-proof.ts` (create)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- Typography regions. Measuring type needs a vision model call per region.
- `lib/intent/reference-actions.ts` and every UI file. Regions are already
  created, stored and drawn correctly.
- `perceiveReference` itself and the vision prompt.
- `ANALYZER_VERSION` and the analysis cache schema. Region measurements are
  never cached, so no version bump is needed.
- `lib/taste/compile.ts`.
- `lib/canvas/generate-design-core.ts` and the prompt builder. Sending the
  cropped region to the generator as an image is a possible follow-up.

## Git workflow

- Branch: `advisor/013-lasso-regions-are-measured-and-used`, from `main`
  after plans 009, 011 and 012 have merged.
- Commits: `feat(intent): measure palette and grid inside lasso regions`,
  `feat(intent): a region's role, measurement and qualities drive that reference's directives`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Crop helper

In `lib/intent/measure/image.ts`:

1. Rename `toBuffer` to `loadImageBuffer` and export it. Update its two
   callers in the same file.
2. Add:

   ```ts
   /**
    * Crop to a normalized [x, y, w, h] region (0–1). Returns null when the
    * image has no size or the crop would be under 16px on a side.
    */
   export async function cropToRegion(
     buffer: Buffer,
     bbox: [number, number, number, number],
   ): Promise<{ buffer: Buffer; imageWidth: number } | null> {
     const meta = await sharp(buffer).metadata();
     const W = meta.width ?? 0;
     const H = meta.height ?? 0;
     if (!W || !H) return null;
     const left = Math.max(0, Math.min(W - 1, Math.round(bbox[0] * W)));
     const top = Math.max(0, Math.min(H - 1, Math.round(bbox[1] * H)));
     const width = Math.min(W - left, Math.round(bbox[2] * W));
     const height = Math.min(H - top, Math.round(bbox[3] * H));
     if (width < 16 || height < 16) return null;
     return { buffer: await sharp(buffer).extract({ left, top, width, height }).png().toBuffer(), imageWidth: W };
   }
   ```

**Verify**: `npm run typecheck` exits 0.
`grep -rn "toBuffer(" lib/intent/measure/image.ts` shows only sharp's own
`.toBuffer(` calls.

### Step 2: Region measurement module

Create `lib/intent/regions.ts`:

```ts
// lib/intent/regions.ts
// Lasso regions: measure the pixels inside a region for its role, and decide
// which perceived qualities fall inside it.

import type { BriefReference, ReferenceRole } from "@/lib/design-memory/types";
import { cropToRegion, loadImageBuffer } from "./measure/image";
import { measureGrid, measurePalette, type MeasuredGrid, type MeasuredPalette } from "./measure";

export type BBox = [number, number, number, number];
export type ReferenceRegion = NonNullable<BriefReference["regions"]>[number];

export type MeasuredRegion = {
  bbox: BBox;
  role: ReferenceRole;
  /** Width of the whole image the region was cut from, in its pixels. */
  imageWidth: number;
  palette?: MeasuredPalette;
  grid?: MeasuredGrid | null;
};

/** Measure each region for its role: palette for "color", grid for "layout". Other roles are located, not measured. */
export async function measureReferenceRegions(url: string, regions: ReferenceRegion[]): Promise<MeasuredRegion[]> {
  if (regions.length === 0) return [];
  const source = await loadImageBuffer(url);
  const out: MeasuredRegion[] = [];
  for (const region of regions.slice(0, 8)) {
    if (region.role === "ignore") continue;
    try {
      const crop = await cropToRegion(source, region.bbox);
      if (!crop) continue;
      const entry: MeasuredRegion = { bbox: region.bbox, role: region.role, imageWidth: crop.imageWidth };
      if (region.role === "color") entry.palette = await measurePalette(crop.buffer);
      if (region.role === "layout") entry.grid = await measureGrid(crop.buffer);
      out.push(entry);
    } catch {
      // A region that cannot be measured is left out; the whole-image measurement still applies.
    }
  }
  return out;
}

/** The first measured region with this role that carries a usable measurement. */
export function measuredRegionFor(regions: MeasuredRegion[] | undefined, role: "color" | "layout"): MeasuredRegion | undefined {
  return (regions ?? []).find((r) =>
    r.role === role && (role === "color" ? Boolean(r.palette && r.palette.swatches.length > 0) : Boolean(r.grid)),
  );
}

/** True when at least 30% of the evidence box lies inside the region. */
export function overlapsRegion(evidence: BBox, region: BBox): boolean {
  const x0 = Math.max(evidence[0], region[0]);
  const y0 = Math.max(evidence[1], region[1]);
  const x1 = Math.min(evidence[0] + evidence[2], region[0] + region[2]);
  const y1 = Math.min(evidence[1] + evidence[3], region[1] + region[3]);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const area = evidence[2] * evidence[3];
  return area > 0 && intersection / area >= 0.3;
}
```

Check how `lib/intent/measure/index.ts` exports `measureGrid` and
`measurePalette` and match the import style used by `lib/intent/perceive.ts`.

In `lib/intent/perceive.ts`, add to `ReferencePerception["measured"]`:

```ts
/** Per-run measurements of the designer's lasso regions. Never cached. */
regions?: import("./regions").MeasuredRegion[];
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: Measure regions in the analysis step

In `lib/engine/types.ts`, add to `EngineDeps`, after `perceiveReference`:

```ts
/** Palette / grid inside each lasso region (local, no model call). */
measureRegions?: (url: string, regions: NonNullable<EngineReference["regions"]>) => Promise<import("@/lib/intent/regions").MeasuredRegion[]>;
```

In `lib/engine/deps.ts`, import `measureReferenceRegions` from
`@/lib/intent/regions` and add after the `perceiveReference` line:

```ts
measureRegions: measureReferenceRegions,
```

In `lib/engine/steps/analyzeReferences.ts`, inside the loop, add a helper
after `const base = ...`:

```ts
// Region measurements depend on the regions drawn now, so they are computed
// every run and never written to the analysis cache.
const withRegions = async (perception: ReferencePerception): Promise<ReferencePerception> => {
  const { regions: _stale, ...measured } = perception.measured;
  const clean = { ...perception, measured };
  if (!asset.regions?.length || !deps.measureRegions) return clean;
  const regions = await deps.measureRegions(asset.url, asset.regions).catch(() => []);
  return regions.length > 0 ? { ...clean, measured: { ...measured, regions } } : clean;
};
```

Import the `ReferencePerception` type from `@/lib/intent/perceive`. Then:

- In the cached branch, push
  `perception: await withRegions({ ...cached, assetId: asset.id })`.
- In the fresh branch, keep the cache save exactly as it is (it saves the
  perception returned by `deps.perceiveReference`, which has no regions), and
  push `perception: await withRegions(perception)`.

**Verify**: `npm run typecheck` exits 0. `npm run proof:engine-pipeline` and
`npm run proof:taste-degraded` exit 0.

### Step 4: A region's role makes its reference an owner

In `lib/intent/brief.ts`, change `assignRoles` so region roles are added
unless the reference is muted or ignored:

```ts
export function assignRoles(
  ref: BriefReferenceInput,
  perception?: ReferencePerception,
): { roles: ReferenceRole[]; roleSource: NonNullable<BriefReference["roleSource"]> } {
  if (ref.weight === "muted") return { roles: ["ignore"], roleSource: "explicit" };
  if (ref.roles?.includes("ignore")) return { roles: ["ignore"], roleSource: "explicit" };
  const base: { roles: ReferenceRole[]; roleSource: NonNullable<BriefReference["roleSource"]> } =
    ref.roles && ref.roles.length > 0
      ? { roles: ref.roles, roleSource: "explicit" }
      : ref.annotation?.trim()
        ? { roles: [INTENT_TO_BRIEF_ROLE[inferReferenceRole(ref.annotation)]], roleSource: "annotation" }
        : { roles: inferRolesFromPerception(perception), roleSource: "inferred" };
  // A lasso region is an explicit statement about its role.
  const regionRoles = (ref.regions ?? []).map((region) => region.role).filter((role) => role !== "ignore");
  if (regionRoles.length === 0) return base;
  return { roles: [...new Set([...regionRoles, ...base.roles])], roleSource: "explicit" };
}
```

**Verify**: `npm run typecheck` exits 0. `npm run proof:intent-engine`
exits 0.

### Step 5: Use region measurements and region-located qualities

In `lib/intent/brief.ts`, import `measuredRegionFor` and `overlapsRegion`
from `./regions`.

1. **Colour.** Where the owner's palette is read, prefer the region's:

   ```ts
   const colorRegion = colorRef ? measuredRegionFor(perceptions[colorRef.assetId]?.measured.regions, "color") : undefined;
   const palette = colorRegion?.palette ?? (colorRef ? perceptions[colorRef.assetId]?.measured.palette : null);
   const paletteFrom = colorRef ? (colorRegion ? `the marked region of ${colorRef.assetId}` : colorRef.assetId) : "";
   ```

   In the two rule strings of the owner's colour directive, replace
   `${colorRef.assetId}` with `${paletteFrom}`. When `colorRegion` exists, add
   `region: colorRegion.bbox` to the directive's provenance object only if
   the `Provenance` type allows extra keys. If it does not, leave provenance
   as it is.

2. **Layout.** Where the owner's grid is read, prefer the region's. A grid
   measured inside a crop is in the image's own pixels, so it must be scaled
   by the whole image's width, and its margins are distances to the crop
   edge, which mean nothing for the page.

   Plan 011 declares `targetWidth`, `scale`, `comparable`, `gutter` and
   `margin` inside the block `if (layoutRef && grid) { ... }`. The region
   branch must run even when the whole-image `grid` is null, so restructure
   the layout section into this shape. Move plan 011's `targetWidth` line up
   to the top, and keep the body of plan 011's whole-image block exactly as
   it is inside the `else if`:

   ```ts
   const targetWidth = options.targetWidth ?? 1440;
   const layoutRegion = layoutRef ? measuredRegionFor(perceptions[layoutRef.assetId]?.measured.regions, "layout") : undefined;
   const grid = layoutRef ? perceptions[layoutRef.assetId]?.measured.grid : null;
   if (layoutRef && layoutRegion?.grid) {
     const g = layoutRegion.grid;
     const scale = layoutRegion.imageWidth > 0 ? targetWidth / layoutRegion.imageWidth : 1;
     const comparable = scale >= 0.4 && scale <= 2.5;
     const gutter = Math.round(g.gutter * scale);
     directives.push({
       dimension: "layout",
       rule: comparable
         ? `Use a ${g.columns}-column grid with ${gutter}px gutters at ${targetWidth}px, from the marked region of ${layoutRef.assetId} (measured at ${layoutRegion.imageWidth}px)`
         : `Use a ${g.columns}-column grid, from the marked region of ${layoutRef.assetId} (measured at ${layoutRegion.imageWidth}px)`,
       value: comparable
         ? { columns: g.columns, gutter, width: targetWidth, measuredWidth: layoutRegion.imageWidth, region: layoutRegion.bbox }
         : { columns: g.columns, measuredWidth: layoutRegion.imageWidth, region: layoutRegion.bbox },
       hardness: g.confidence >= 0.7 && comparable ? "hard" : "soft",
       provenance: { source: "measured", refIds: [layoutRef.assetId], confidence: g.confidence },
     });
   } else if (layoutRef && grid) {
     // ...plan 011's whole-image directive, unchanged, minus its own `targetWidth` line...
   }
   ```

   Plan 012's `if (!layoutRef) { ... }` fallback block stays after this, as
   it is.

3. **Imagery, components, mood.** In the loop over those roles, after
   `perception` is known, limit the qualities to the reference's regions for
   that role when it has any. `brief.references` carries each reference's
   `regions`:

   ```ts
   const roleRegions = (ref.regions ?? []).filter((region) => region.role === role).map((region) => region.bbox);
   const eligible = perception.qualities.filter((q) => dimensionFor[role]!.includes(q.dimension) && q.confidence >= 0.5);
   const inside = roleRegions.length > 0
     ? eligible.filter((q) => q.evidence.some((e) => roleRegions.some((bbox) => overlapsRegion(e.bbox, bbox))))
     : eligible;
   const located = roleRegions.length > 0 && inside.length > 0;
   const labels = (located ? inside : eligible).map((q) => q.label).slice(0, 4);
   ```

   and use
   `` `${role} from ${located ? `the marked region of ${ref.assetId}` : ref.assetId}: ${labels.join("; ")}` ``
   as the rule. When nothing the model saw falls inside the region, the
   whole-image qualities are used, as today.

Every rule that ends with ` (measured at Npx)` must keep that exact ending.
The Intent Card removes it with the pattern `/ \(measured at \d+px\)/`.

**Verify**: `npm run typecheck` exits 0. `npm run proof:intent-engine` and
`npm run proof:intent-ui` exit 0.

### Step 6: Prove it

Create `scripts/intent-regions-proof.ts` and register
`"proof:intent-regions": "npx tsx scripts/intent-regions-proof.ts",` in
`package.json`.

Build a test image with `sharp`: 400 by 200 pixels, left half `#101010`,
right half `#F0E9DC` (create a 400x200 dark image and composite a 200x200
light image at `left: 200`), encoded as PNG. Make a data URL from it.

1. **Crop size.** `cropToRegion(buffer, [0.5, 0, 0.5, 1])` returns a buffer
   whose `sharp(...).metadata()` is 200 by 200, and `imageWidth === 400`.
2. **Sliver.** `cropToRegion(buffer, [0, 0, 0.01, 1])` is `null`.
3. **Out-of-range box is clamped.** `cropToRegion(buffer, [0.9, 0.9, 0.5, 0.5])`
   returns a crop of 40 by 20.
4. **Region palette.** `measureReferenceRegions(dataUrl, [{ bbox: [0.5, 0, 0.5, 1], role: "color" }])`
   returns one entry with a palette whose largest swatch is within 6 units
   per channel of `#F0E9DC`. The whole image's `measurePalette(buffer)` has
   two swatches of about equal area, which shows the region changed the
   answer.
5. **Other roles are located, not measured.** A region with role `mood`
   returns an entry with neither `palette` nor `grid`. A region with role
   `ignore` returns no entry.
6. **`overlapsRegion`.** Evidence `[0.6, 0.1, 0.2, 0.2]` overlaps region
   `[0.5, 0, 0.5, 1]`. Evidence `[0.1, 0.1, 0.2, 0.2]` does not. Evidence
   `[0.45, 0, 0.1, 1]` (half inside) does. Evidence with zero area does not.
7. **Roles from regions.** `assignRoles({ id: "a", weight: "default", regions: [{ bbox: [0, 0, 0.5, 0.5], role: "color" }] }, undefined)`
   returns roles that include `"color"` with `roleSource: "explicit"`. The
   same reference with `roles: ["ignore"]` returns `["ignore"]`. The same
   reference with `weight: "muted"` returns `["ignore"]`.
8. **Region palette drives the colour directive.** Build a brief with one
   reference that has a colour region, and a perception whose
   `measured.palette` has a dark background swatch and whose
   `measured.regions` holds a `color` entry with a light background swatch.
   The `color` directive's value contains the light hex, not the dark one,
   and its rule contains `the marked region of`.
9. **No region measurement falls back.** The same brief with
   `measured.regions` absent gives a `color` directive with the dark hex and
   no `marked region` text.
10. **Region grid.** A layout region entry with
    `grid: { columns: 4, columnWidth: 200, gutter: 48, marginLeft: 0, marginRight: 0, width: 1152, confidence: 0.9 }`
    and `imageWidth: 2880`, with `targetWidth: 1440`, gives a rule containing
    `4-column grid with 24px gutters at 1440px` and
    `(measured at 2880px)`, and no `outer margins`.
11. **Qualities are limited to the region.** A components owner with a
    components region `[0, 0, 1, 0.2]` and two component qualities, one with
    evidence inside the region and one outside, gives a `components`
    directive whose value contains only the inside label. With no quality
    inside the region, both labels are used and the rule has no
    `marked region` text.
12. **The step attaches and never caches regions.** Run `analyzeReferences`
    directly, as plan 009's proof does, with one asset that has a region, a
    fake `deps.measureRegions` returning one entry, and a fake
    `analysisCache`. The fake `perceiveReference` must return a non-null
    `composition` (any object cast to the type), because plan 009 saves to
    the cache only then. For a fresh perception: the returned analysis has
    `perception.measured.regions` with one entry, `analysisCache.save` was
    called exactly once, and the object passed to it has no `regions` key
    under `measured`. For a cached
    perception: `measured.regions` is attached as well, and a stale
    `regions` value stored in the cached object is replaced, not kept.

End with `console.log("[proof:intent-regions] ok");`.

**Verify**: `npm run proof:intent-regions` exits 0.

### Step 7: Full gate

**Verify**: `npm run lint`, `npm run typecheck` and `npm run proof:all` exit 0.

## Test plan

- New `scripts/intent-regions-proof.ts`, twelve cases above.
- Regression: `proof:intent-engine`, `proof:intent-measure`,
  `proof:engine-pipeline`, `proof:intent-ui`, `proof:taste-degraded`,
  `proof:multi-ref-fusion`.
- Not testable offline: whether the output follows the region better. Give
  the operator this check, marked as not run. On a test copy, add a reference
  with a strong accent band, lasso the band with the colour role, generate,
  and confirm the Intent Card row for colour names the marked region and the
  generated page uses that accent.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:intent-regions`
- [ ] `grep -rn "measured.regions" lib/intent/brief.ts` returns at least two matches
- [ ] `grep -n "measureRegions" lib/engine/deps.ts lib/engine/steps/analyzeReferences.ts` returns a match in each file
- [ ] `git status --short` lists only the nine in-scope files, plus any proof whose text pattern you had to update
- [ ] The report includes the manual check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- A precondition fails.
- `sharp`'s `extract` or `composite` behaves differently from what the proof
  expects (for example after a `sharp` upgrade). Report the installed version
  and the observed output.
- An existing proof asserts that a reference with a region keeps only its
  inferred roles. Report the assertion.
- The analysis cache turns out to store region measurements despite Step 3.
- You would need to change the vision prompt or call a model to finish.

## Maintenance notes

- **Typography regions do nothing yet.** A region with the typography role
  makes its reference the typography owner (Step 4), and the whole-image type
  measurement applies. Measuring type inside the crop means one more vision
  call per region; decide that with cost data.
- **One region per role is measured.** With two colour regions on one
  reference, the first that yields a palette is used.
- **Cost.** Each reference with regions is downloaded once more per run and
  cropped locally. No model call is added.
- **Cache.** Region measurements are computed every run, so editing a region
  takes effect on the next generation without any cache invalidation.
- **Follow-up.** The generator still receives the whole image. Sending the
  cropped region as an extra labelled image would let the model look at it
  directly; that changes the generation call and needs a benchmark run.
- Reviewer: check the cached branch in `analyzeReferences`, and confirm the
  object given to `analysisCache.save` never has `measured.regions`.
