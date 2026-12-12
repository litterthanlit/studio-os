import { MAX_TASTE_REFERENCES } from "../reference-taste";
import { hasModelKeyFor } from "@/lib/ai/model-router";
import { getReferenceKind, sortReferencesByPriority } from "@/lib/canvas/reference-selection";
import type { ReferencePerception } from "@/lib/intent/perceive";
import { ANALYZER_VERSION, type EngineStep, type ReferenceAnalysisEntry } from "../types";

const MAX_TYPE_SCALE_REFS = 4;

/**
 * Perception + measurement per non-muted reference (1.4), cached per content
 * hash + analyzer version in design memory. The legacy CompositionAnalysis is
 * the perception's derived view. Type scale is measured on up to the first 4
 * non-muted/non-ignored references (plus any primary or typography-role
 * reference). When a cached entry predates type-scale measurement (`measured.type == null`)
 * and the measure model is available, the cache is bypassed to populate `measured.type`.
 */
export const analyzeReferences: EngineStep<"analyzeReferences"> = {
  key: "analyzeReferences",
  async run({ deps, checkpoints, progress }) {
    const assets = sortReferencesByPriority(
      (checkpoints.resolveAssets?.assets ?? []).filter(
        (asset) => asset.weight !== "muted" && !asset.roles?.includes("ignore"),
      ),
      (asset) => asset,
    );
    const analyses: ReferenceAnalysisEntry[] = [];
    for (let index = 0; index < Math.min(assets.length, MAX_TASTE_REFERENCES); index++) {
      const asset = assets[index]!;
      const base = { referenceId: asset.id, hash: asset.hash, referenceIndex: index, weight: asset.weight };
      // Region measurements depend on the regions drawn now, so they are computed
      // every run and never written to the analysis cache.
      const withRegions = async (perception: ReferencePerception): Promise<ReferencePerception> => {
        const { regions: _stale, ...measured } = perception.measured;
        void _stale;
        const clean = { ...perception, measured };
        if (!asset.regions?.length || !deps.measureRegions) return clean;
        const regions = await deps.measureRegions(asset.url, asset.regions).catch(() => []);
        return regions.length > 0 ? { ...clean, measured: { ...measured, regions } } : clean;
      };
      const measureType =
        index < MAX_TYPE_SCALE_REFS ||
        asset.weight === "primary" ||
        Boolean(asset.roles?.includes("typography"));
      const cached = await deps.analysisCache?.get(asset.hash, ANALYZER_VERSION).catch(() => null);
      const bypassForType =
        measureType &&
        Boolean(cached?.composition) &&
        cached?.measured?.type == null &&
        hasModelKeyFor("measure");
      if (cached?.composition && !bypassForType) {
        analyses.push({ ...base, analysis: cached.composition, perception: await withRegions({ ...cached, assetId: asset.id }), cached: true });
        continue;
      }
      await progress("analyzing-reference", asset.id);
      try {
        const perception = await deps.perceiveReference(
          {
            id: asset.id,
            url: asset.url,
            weight: asset.weight,
            roles: asset.roles,
            referenceKind: getReferenceKind(asset),
          },
          { measureType },
        );
        if (perception.composition) {
          await deps.analysisCache?.save(asset.hash, ANALYZER_VERSION, perception).catch(() => undefined);
        }
        analyses.push({ ...base, analysis: perception.composition, perception: await withRegions(perception), cached: false });
      } catch {
        if (cached?.composition) {
          analyses.push({ ...base, analysis: cached.composition, perception: await withRegions({ ...cached, assetId: asset.id }), cached: true });
        }
        // fail open: generation proceeds without this reference's perception
      }
    }
    return { analyses };
  },
};
