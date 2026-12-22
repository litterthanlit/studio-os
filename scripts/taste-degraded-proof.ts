/**
 * Proof gate (plan 009): fallback tokens and taste profiles are never labeled as
 * derived/extracted or saved to design memory, and failed vision calls are never
 * cached or reused from cache.
 *
 * Run: npm run proof:taste-degraded
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fallbackAnalysis } from "../lib/canvas/analyze-images-core";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";
import { compileTaste } from "../lib/engine/steps/compileTaste";
import type { ReferencePerception } from "../lib/intent/perceive";
import type { TasteProfile } from "../types/taste-profile";
import type { CompositionAnalysis } from "../types/composition-analysis";

const ROOT = path.resolve(__dirname, "..");

const minimalProfile = {
  id: "tp-1",
  archetypeMatch: "editorial-brand",
  archetypeConfidence: 0.85,
  palette: { primary: "#1A1A1A", secondary: "#F5F0E8", accent: "#D9480F", neutrals: ["#FFFFFF"] },
  typography: { headingStyle: "serif", bodyStyle: "sans-serif", headingFont: "Playfair Display", bodyFont: "Inter" },
  layoutBias: { heroStyle: "editorial", sectionFlow: "narrative", density: "airy" },
  imageTreatment: { style: "editorial", sizing: "full-bleed" },
  confidence: 0.85,
} as unknown as TasteProfile;

const fakeComposition = {
  referenceType: "editorial",
  sections: [],
  visualHierarchy: {},
} as unknown as CompositionAnalysis;

async function main() {
  const asset = {
    id: "ref-1",
    url: "https://example.test/ref.png",
    weight: "primary" as const,
    hash: "a".repeat(64),
  };

  // 1. Fallback tokens are not derived; degraded records both unavailable sources
  const res1 = await compileTaste.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "bakery landing page", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      loadProjectState: async () => null,
      analyzeImages: async () => ({ ok: true, analysis: fallbackAnalysis([]), fallback: true }),
      extractTaste: async () => ({ ok: false, status: 500, error: "x" }),
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof compileTaste.run>[0]);

  assert.equal(res1.sources.designTokens, "default", "fallback image analysis must not become derived tokens");
  assert.ok(res1.degraded?.includes("token-analysis-unavailable"), "degraded records token-analysis-unavailable");
  assert.ok(res1.degraded?.includes("taste-extraction-unavailable"), "degraded records taste-extraction-unavailable");

  // 2. Fallback taste is not used or saved
  let savedDerivedCalls = 0;
  const res2 = await compileTaste.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "bakery landing page", references: [] },
    checkpoints: {
      resolveAssets: { assets: [asset] },
      buildBrief: { brief: { references: [] }, cacheKey: "brief-key-1", directives: [] },
    },
    deps: {
      loadProjectState: async () => null,
      analyzeImages: async () => ({ ok: true, analysis: fallbackAnalysis([]), fallback: true }),
      extractTaste: async () => ({ ok: true, profile: minimalProfile, cached: false, fallback: true }),
      saveDerivedTaste: async () => {
        savedDerivedCalls++;
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof compileTaste.run>[0]);

  assert.equal(res2.tasteProfile, null, "fallback taste profile must not be applied");
  assert.equal(res2.sources.tasteProfile, "none", "fallback taste source stays none");
  assert.equal(savedDerivedCalls, 0, "fallback taste profile must never be saved to design memory");
  assert.ok(res2.degraded?.includes("taste-extraction-unavailable"), "degraded records taste-extraction-unavailable");

  // 3. A real extraction result still works and saves derived taste
  let savedRealCalls = 0;
  const res3 = await compileTaste.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "bakery landing page", references: [] },
    checkpoints: {
      resolveAssets: { assets: [asset] },
      buildBrief: { brief: { references: [] }, cacheKey: "brief-key-2", directives: [] },
    },
    deps: {
      loadProjectState: async () => null,
      analyzeImages: async () => ({ ok: true, analysis: fallbackAnalysis([]) }),
      extractTaste: async () => ({ ok: true, profile: minimalProfile, cached: false }),
      saveDerivedTaste: async () => {
        savedRealCalls++;
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof compileTaste.run>[0]);

  assert.equal(res3.sources.tasteProfile, "extracted", "real extraction sets source to extracted");
  assert.equal(res3.degraded?.includes("taste-extraction-unavailable") ?? false, false, "real extraction is not degraded");
  assert.equal(savedRealCalls, 1, "real extracted taste is saved once");
  assert.equal(res3.degraded?.includes("taste-not-saved") ?? false, false, "stored taste is not reported as unsaved");

  // 3b. The browser keeps the run's taste when the server could not store it, so the run must say so.
  const unsaved = await compileTaste.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "bakery landing page", references: [] },
    checkpoints: {
      resolveAssets: { assets: [asset] },
      buildBrief: { brief: { references: [] }, cacheKey: "brief-key-3", directives: [] },
    },
    deps: {
      loadProjectState: async () => null,
      analyzeImages: async () => ({ ok: true, analysis: fallbackAnalysis([]) }),
      extractTaste: async () => ({ ok: true, profile: minimalProfile, cached: false }),
      saveDerivedTaste: async () => { throw new Error("offline"); },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof compileTaste.run>[0]);
  assert.equal(unsaved.sources.tasteProfile, "extracted", "the run still uses the taste");
  assert.ok(unsaved.degraded?.includes("taste-not-saved"), "a failed taste save is reported");

  // 4. A failed vision call (composition: null, palette present) is not cached
  let saveCalls4 = 0;
  const res4 = await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      analysisCache: {
        get: async () => null,
        save: async () => {
          saveCalls4++;
        },
      },
      perceiveReference: async (): Promise<ReferencePerception> => ({
        assetId: asset.id,
        composition: null,
        qualities: [],
        measured: {
          palette: { swatches: [{ hex: "#F5F0E8", role: "background", area: 0.7 }], mode: "light", confidence: 0.9 } as unknown as ReferencePerception["measured"]["palette"],
          grid: null,
          type: null,
        },
        mode: "light",
        confidence: 0.4,
      }),
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.equal(saveCalls4, 0, "failed vision call must not be saved to analysis cache");
  assert.equal(res4.analyses[0]?.cached, false, "failed vision call is marked uncached");

  // 5. A poisoned cache entry (composition: null) is not reused
  let perceiveCalls5 = 0;
  await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      analysisCache: {
        get: async (): Promise<ReferencePerception> => ({
          assetId: asset.id,
          composition: null,
          qualities: [],
          measured: { grid: null, type: null },
          mode: "unknown",
          confidence: 0,
        }),
        save: async () => {},
      },
      perceiveReference: async (): Promise<ReferencePerception> => {
        perceiveCalls5++;
        return {
          assetId: asset.id,
          composition: fakeComposition,
          qualities: [],
          measured: { grid: null, type: null },
          mode: "light",
          confidence: 0.8,
        };
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.equal(perceiveCalls5, 1, "poisoned cache entry with null composition triggers fresh perception");

  // 6. A good cache entry (non-null composition) is reused without perceiving again
  let perceiveCalls6 = 0;
  const res6 = await analyzeReferences.run({
    input: { projectId: "p1", mode: "screen", target: "editor", prompt: "test", references: [] },
    checkpoints: { resolveAssets: { assets: [asset] } },
    deps: {
      analysisCache: {
        get: async (): Promise<ReferencePerception> => ({
          assetId: asset.id,
          composition: fakeComposition,
          qualities: [],
          measured: { grid: null, type: null },
          mode: "light",
          confidence: 0.9,
        }),
        save: async () => {},
      },
      perceiveReference: async () => {
        perceiveCalls6++;
        throw new Error("should not call perceiveReference when good cache exists");
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.equal(perceiveCalls6, 0, "good cached perception skips perceiveReference");
  assert.equal(res6.analyses[0]?.cached, true, "good cached perception is marked cached: true");

  // 7. Source guard on extract-core.ts
  const extractSrc = readFileSync(path.join(ROOT, "lib/taste/extract-core.ts"), "utf8");
  const fallbackMatches = extractSrc.match(/fallback: true/g) ?? [];
  assert.ok(fallbackMatches.length >= 2, `expected at least 2 fallback: true returns in extract-core.ts, got ${fallbackMatches.length}`);
  assert.equal(
    /tasteCache\.set\(projectId, \{ signature, profile: fallback \}\)/.test(extractSrc),
    false,
    "extract-core.ts must not cache the generic fallback profile",
  );

  console.log("[proof:taste-degraded] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
