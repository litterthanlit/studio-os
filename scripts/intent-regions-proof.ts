/**
 * Proof gate (plan 013): lasso regions on a reference are cropped, measured for
 * color/layout, drive role ownership and directives, filter perceived qualities,
 * and are attached per run without ever entering the analysis cache.
 *
 * Run: npm run proof:intent-regions
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import sharp from "sharp";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";
import { assignRoles, briefToDirectives, buildDesignBrief } from "../lib/intent/brief";
import { hexToRgb, measurePalette, type MeasuredPalette } from "../lib/intent/measure";
import { cropToRegion } from "../lib/intent/measure/image";
import type { ReferencePerception } from "../lib/intent/perceive";
import { measureReferenceRegions, overlapsRegion, type MeasuredRegion } from "../lib/intent/regions";
import type { CompositionAnalysis } from "../types/composition-analysis";

const fakeIntentProfile = {
  outputType: "marketing-site",
  businessGoal: "brand",
  confidence: 0.9,
  mustInclude: [],
  mustAvoid: [],
  targetAudience: "general",
  tone: "editorial",
  referenceRoles: [],
} as any;

const fakeComposition = {
  referenceType: "editorial",
  sections: [],
  visualHierarchy: {},
} as unknown as CompositionAnalysis;

function swatch(hex: string, role: "background" | "surface" | "text" | "accent", area: number) {
  const rgb = hexToRgb(hex);
  return { hex, rgb, oklab: [0.5, 0, 0] as [number, number, number], role, area };
}

async function main() {
  // Build a 400x200 image: left half #101010, right half #F0E9DC
  const rightHalf = await sharp({
    create: { width: 200, height: 200, channels: 3, background: { r: 0xf0, g: 0xe9, b: 0xdc } },
  }).png().toBuffer();
  const buffer = await sharp({
    create: { width: 400, height: 200, channels: 3, background: { r: 0x10, g: 0x10, b: 0x10 } },
  })
    .composite([{ input: rightHalf, left: 200, top: 0 }])
    .png()
    .toBuffer();
  const dataUrl = `data:image/png;base64,${buffer.toString("base64")}`;

  // 1. Crop size
  const crop1 = await cropToRegion(buffer, [0.5, 0, 0.5, 1]);
  assert.ok(crop1, "right-half crop succeeds");
  const meta1 = await sharp(crop1.buffer).metadata();
  assert.equal(meta1.width, 200);
  assert.equal(meta1.height, 200);
  assert.equal(crop1.imageWidth, 400);

  // 2. Sliver returns null
  assert.equal(await cropToRegion(buffer, [0, 0, 0.01, 1]), null, "sliver under 16px returns null");

  // 3. Out-of-range box is clamped
  const crop3 = await cropToRegion(buffer, [0.9, 0.9, 0.5, 0.5]);
  assert.ok(crop3, "clamped edge crop succeeds");
  const meta3 = await sharp(crop3.buffer).metadata();
  assert.equal(meta3.width, 40);
  assert.equal(meta3.height, 20);

  // 4. Region palette measures the cropped right half (#F0E9DC), unlike the 50/50 whole image
  const wholePalette = await measurePalette(buffer);
  assert.ok(wholePalette.swatches.length >= 2, "whole image has two equal halves");
  const measured = await measureReferenceRegions(dataUrl, [{ bbox: [0.5, 0, 0.5, 1], role: "color" }]);
  assert.equal(measured.length, 1);
  assert.ok(measured[0]!.palette && measured[0]!.palette.swatches.length >= 1, "color region returns measured palette");
  const largest = [...measured[0]!.palette!.swatches].sort((a, b) => b.area - a.area)[0]!;
  const [r, g, b] = hexToRgb(largest.hex);
  assert.ok(
    Math.abs(r - 0xf0) <= 6 && Math.abs(g - 0xe9) <= 6 && Math.abs(b - 0xdc) <= 6,
    `expected crop swatch near #F0E9DC, got ${largest.hex}`,
  );

  // 5. Other roles are located (not measured); ignore is skipped
  const nonColor = await measureReferenceRegions(dataUrl, [
    { bbox: [0.5, 0, 0.5, 1], role: "mood" },
    { bbox: [0, 0, 0.5, 1], role: "ignore" },
  ]);
  assert.equal(nonColor.length, 1);
  assert.equal(nonColor[0]!.role, "mood");
  assert.equal(nonColor[0]!.palette, undefined);
  assert.equal(nonColor[0]!.grid, undefined);

  // 6. overlapsRegion geometry checks
  assert.equal(overlapsRegion([0.6, 0.1, 0.2, 0.2], [0.5, 0, 0.5, 1]), true);
  assert.equal(overlapsRegion([0.1, 0.1, 0.2, 0.2], [0.5, 0, 0.5, 1]), false);
  assert.equal(overlapsRegion([0.45, 0, 0.1, 1], [0.5, 0, 0.5, 1]), true);
  assert.equal(overlapsRegion([0.6, 0.1, 0, 0.2], [0.5, 0, 0.5, 1]), false);

  // 7. Roles from regions
  const assigned = assignRoles({ id: "a", weight: "default", regions: [{ bbox: [0, 0, 0.5, 0.5], role: "color" }] }, undefined);
  assert.ok(assigned.roles.includes("color"), "region role makes reference a color owner");
  assert.equal(assigned.roleSource, "explicit");
  assert.deepEqual(
    assignRoles({ id: "a", weight: "default", roles: ["ignore"], regions: [{ bbox: [0, 0, 0.5, 0.5], role: "color" }] }, undefined).roles,
    ["ignore"],
  );
  assert.deepEqual(
    assignRoles({ id: "a", weight: "muted", regions: [{ bbox: [0, 0, 0.5, 0.5], role: "color" }] }, undefined).roles,
    ["ignore"],
  );

  // 8 & 9. Region palette drives color directive; absent region falls back to whole-image palette
  const darkPalette: MeasuredPalette = { swatches: [swatch("#111111", "background", 0.8)], confidence: 0.9, sampleCount: 100 };
  const lightPalette: MeasuredPalette = { swatches: [swatch("#F5F0E8", "background", 0.8)], confidence: 0.9, sampleCount: 100 };
  const colorRegionEntry: MeasuredRegion = { bbox: [0.5, 0, 0.5, 1], role: "color", imageWidth: 400, palette: lightPalette };

  const pWithRegion: ReferencePerception = {
    assetId: "ref-c",
    composition: fakeComposition,
    qualities: [],
    measured: { palette: darkPalette, grid: null, type: null, regions: [colorRegionEntry] },
    mode: "dark",
    confidence: 0.9,
  };
  const bColor = buildDesignBrief({
    prompt: "Landing page for a studio",
    intentProfile: fakeIntentProfile,
    references: [{ id: "ref-c", weight: "primary", regions: [{ bbox: [0.5, 0, 0.5, 1], role: "color" }] }],
    perceptions: { "ref-c": pWithRegion },
  });
  const dRegionColor = briefToDirectives(bColor, { "ref-c": pWithRegion }).find((d) => d.dimension === "color")!;
  assert.ok(JSON.stringify(dRegionColor.value).includes("#F5F0E8"), "region palette hex wins");
  assert.equal(JSON.stringify(dRegionColor.value).includes("#111111"), false, "whole-image dark hex replaced by region palette");
  assert.ok(dRegionColor.rule.includes("the marked region of"), "color directive names the marked region");

  const pWithoutRegion: ReferencePerception = { ...pWithRegion, measured: { palette: darkPalette, grid: null, type: null } };
  const dWholeColor = briefToDirectives(bColor, { "ref-c": pWithoutRegion }).find((d) => d.dimension === "color")!;
  assert.ok(JSON.stringify(dWholeColor.value).includes("#111111"), "falls back to whole-image palette when region measurement absent");
  assert.equal(dWholeColor.rule.includes("marked region"), false);

  // 10. Region grid scales by imageWidth and omits outer margins
  const layoutRegionEntry: MeasuredRegion = {
    bbox: [0.1, 0.2, 0.8, 0.5],
    role: "layout",
    imageWidth: 2880,
    grid: { columns: 4, columnWidth: 200, gutter: 48, marginLeft: 0, marginRight: 0, width: 1152, confidence: 0.9 },
  };
  const pLayout: ReferencePerception = {
    assetId: "ref-l",
    composition: fakeComposition,
    qualities: [],
    measured: { grid: null, type: null, regions: [layoutRegionEntry] },
    mode: "light",
    confidence: 0.9,
  };
  const bLayout = buildDesignBrief({
    prompt: "Landing page for a studio",
    intentProfile: fakeIntentProfile,
    references: [{ id: "ref-l", weight: "primary", regions: [{ bbox: [0.1, 0.2, 0.8, 0.5], role: "layout" }] }],
    perceptions: { "ref-l": pLayout },
  });
  const dLayout = briefToDirectives(bLayout, { "ref-l": pLayout }, { targetWidth: 1440 }).find((d) => d.dimension === "layout")!;
  assert.ok(dLayout.rule.includes("4-column grid with 24px gutters at 1440px"), `unexpected rule: ${dLayout.rule}`);
  assert.ok(dLayout.rule.includes("(measured at 2880px)"));
  assert.equal(dLayout.rule.includes("outer margins"), false, "region grid omits crop-edge outer margins");

  // 11. Perceived qualities filtered to overlapping region, falling back when none inside
  const pComp: ReferencePerception = {
    assetId: "ref-comp",
    composition: fakeComposition,
    qualities: [
      { dimension: "navigation", label: "minimal top navbar", evidence: [{ bbox: [0.05, 0.02, 0.9, 0.1] }], confidence: 0.9 },
      { dimension: "components", label: "dense footer links", evidence: [{ bbox: [0.05, 0.8, 0.9, 0.15] }], confidence: 0.9 },
    ],
    measured: { grid: null, type: null },
    mode: "light",
    confidence: 0.9,
  };
  const bCompInside = buildDesignBrief({
    prompt: "Landing page for a studio",
    intentProfile: fakeIntentProfile,
    references: [{ id: "ref-comp", weight: "primary", regions: [{ bbox: [0, 0, 1, 0.2], role: "components" }] }],
    perceptions: { "ref-comp": pComp },
  });
  const dCompInside = briefToDirectives(bCompInside, { "ref-comp": pComp }).find((d) => d.dimension === "components")!;
  assert.deepEqual(dCompInside.value, ["minimal top navbar"]);
  assert.ok(dCompInside.rule.includes("the marked region of"));

  const bCompOutside = buildDesignBrief({
    prompt: "Landing page for a studio",
    intentProfile: fakeIntentProfile,
    references: [{ id: "ref-comp", weight: "primary", regions: [{ bbox: [0, 0.4, 1, 0.2], role: "components" }] }],
    perceptions: { "ref-comp": pComp },
  });
  const dCompOutside = briefToDirectives(bCompOutside, { "ref-comp": pComp }).find((d) => d.dimension === "components")!;
  assert.deepEqual(dCompOutside.value, ["minimal top navbar", "dense footer links"]);
  assert.equal(dCompOutside.rule.includes("marked region"), false);

  // 12. analyzeReferences attaches measured.regions on fresh & cached runs without ever saving regions to cache
  const freshRegion: MeasuredRegion = { bbox: [0.5, 0, 0.5, 1], role: "color", imageWidth: 400, palette: lightPalette };
  const staleRegion: MeasuredRegion = { bbox: [0, 0, 0.5, 1], role: "color", imageWidth: 400, palette: darkPalette };
  const asset = {
    id: "ref-step",
    url: dataUrl,
    weight: "primary" as const,
    hash: "b".repeat(64),
    regions: [{ bbox: [0.5, 0, 0.5, 1] as [number, number, number, number], role: "color" as const }],
  };

  let savedToCache: ReferencePerception | null = null;
  let saveCount = 0;
  const freshRun = await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      analysisCache: {
        get: async () => null,
        save: async (_hash: string, _ver: string, perception: ReferencePerception) => {
          saveCount++;
          savedToCache = perception;
        },
      },
      perceiveReference: async (): Promise<ReferencePerception> => ({
        assetId: asset.id,
        composition: fakeComposition,
        qualities: [],
        measured: { palette: darkPalette, grid: null, type: null },
        mode: "dark",
        confidence: 0.9,
      }),
      measureRegions: async () => [freshRegion],
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.equal(freshRun.analyses[0]?.perception.measured.regions?.length, 1);
  assert.equal(saveCount, 1, "fresh perception with composition is saved once");
  assert.equal("regions" in (savedToCache!.measured as Record<string, unknown>), false, "cached perception never contains measured.regions");

  const cachedRun = await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      analysisCache: {
        get: async (): Promise<ReferencePerception> => ({
          assetId: asset.id,
          composition: fakeComposition,
          qualities: [],
          measured: { palette: darkPalette, grid: null, type: null, regions: [staleRegion] },
          mode: "dark",
          confidence: 0.9,
        }),
        save: async () => {
          throw new Error("should not save on cache hit");
        },
      },
      perceiveReference: async () => {
        throw new Error("should not perceive on cache hit");
      },
      measureRegions: async () => [freshRegion],
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.equal(cachedRun.analyses[0]?.cached, true);
  assert.deepEqual(cachedRun.analyses[0]?.perception.measured.regions, [freshRegion], "stale cached regions are replaced by fresh per-run region measurements");

  console.log("[proof:intent-regions] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
