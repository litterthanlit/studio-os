import { MAX_TASTE_REFERENCES, matchesTasteCacheKey, tasteExtractionInputs } from "../reference-taste";
import { analysisToTokens } from "@/lib/canvas/generate-system";
import { defaultDesignTokens, isDefaultDesignTokens } from "@/lib/agent/default-design-tokens";
import { compileLayeredTaste, layeredTokens } from "@/lib/taste/compile";
import type { EngineStep, TasteCheckpoint } from "../types";

/**
 * Taste + tokens for generation, same precedence for every entrypoint:
 *   taste:  request → project design memory → extracted from references → none
 *   tokens: request → project design memory → derived from references → defaults
 * Extracted taste is written back to design memory (derived layer).
 */
export const compileTaste: EngineStep<"compileTaste"> = {
  key: "compileTaste",
  async run({ input, deps, checkpoints, progress }) {
    await progress("taste");
    const assets = (checkpoints.resolveAssets?.assets ?? []).filter((asset) => asset.weight !== "muted");
    const analyses = checkpoints.analyzeReferences?.analyses ?? [];
    const compositionData: TasteCheckpoint["compositionData"] = analyses.flatMap((entry) =>
      entry.analysis ? [{ analysis: entry.analysis, weight: entry.weight, referenceIndex: entry.referenceIndex }] : [],
    );
    const brief = checkpoints.buildBrief;
    const rolesById = new Map((brief?.brief.references ?? []).map((ref) => [ref.assetId, ref.roles]));
    const loaded = await deps.loadProjectState().catch(() => null);
    const explicitOverrides = input.tasteProfile?.userOverrides ?? loaded?.tasteProfile?.userOverrides;
    const stored = input.tasteProfile ?? loaded?.tasteProfile;
    // Unkeyed designer profiles still take precedence over automatic extraction.
    const cacheKey = input.tasteProfile ? input.tasteProfile.referenceCacheKey
      : loaded?.tasteCacheKey ?? stored?.referenceCacheKey;
    const stale = Boolean(brief && cacheKey && !matchesTasteCacheKey(cacheKey, brief.cacheKey));
    if (stale) await progress("taste-invalidated", "references or brief changed");

    const degraded: NonNullable<TasteCheckpoint["degraded"]> = [];

    const storedProjectTokens =
      loaded?.designTokens && !isDefaultDesignTokens(loaded.designTokens)
        ? loaded.designTokens
        : null;
    let designTokens = input.designTokens ?? storedProjectTokens ?? null;
    let tokensSource: TasteCheckpoint["sources"]["designTokens"] = input.designTokens
      ? "request"
      : storedProjectTokens
        ? "project"
        : "default";
    if (!designTokens && assets.length > 0) {
      const analyzed = await deps.analyzeImages(assets.slice(0, MAX_TASTE_REFERENCES).map((asset) => asset.url)).catch(() => null);
      if (analyzed?.ok && !analyzed.fallback) {
        designTokens = analysisToTokens(analyzed.analysis);
        tokensSource = "derived";
      } else {
        degraded.push("token-analysis-unavailable");
      }
    }

    let tasteProfile = stale ? null : stored ?? null;
    let tasteSource: TasteCheckpoint["sources"]["tasteProfile"] =
      !tasteProfile ? "none" : input.tasteProfile ? "request" : "project";
    // A repo seed is useful fallback context, never evidence of image analysis.
    if ((!tasteProfile || tasteProfile.origin === "repo-seed") && assets.length > 0) {
      const extracted = await deps.extractTaste({
        projectId: input.projectId,
        references: tasteExtractionInputs(assets, rolesById),
        prompt: input.prompt,
        existingTokens: designTokens ?? undefined,
        compositionData: compositionData.length > 0 ? compositionData : undefined,
        tasteCacheKey: brief?.cacheKey,
      }).catch(() => null);
      if (extracted?.ok && !extracted.fallback) {
        if (brief) {
          await deps.saveDerivedTaste?.(extracted.profile, brief.cacheKey).catch(() => degraded.push("taste-not-saved"));
        }
        tasteProfile =
          !extracted.profile.userOverrides && explicitOverrides
            ? { ...extracted.profile, userOverrides: explicitOverrides }
            : extracted.profile;
        tasteSource = "extracted";
      } else {
        degraded.push("taste-extraction-unavailable");
      }
    }

    // If re-extraction failed or all references were muted while the designer had explicit
    // overrides locked in, keep the previous profile carrying those explicit overrides rather
    // than silently dropping them.
    if (!tasteProfile && explicitOverrides && stored) {
      tasteProfile = { ...stored, userOverrides: explicitOverrides };
      tasteSource = input.tasteProfile ? "request" : "project";
    }

    // Layered compile: derived ← explicit ← learned in scope, plus the brief's measured
    // directives. Measured colors refine derived or default tokens, never tokens the designer
    // or the request set.
    const learned = (await deps.loadLearned?.().catch(() => [])) ?? [];
    const layered = compileLayeredTaste({
      derived: tasteProfile,
      explicit: explicitOverrides,
      learned,
      briefDirectives: brief?.directives ?? [],
      scope: { projectId: input.projectId, ...(input.screenId ? { screenId: input.screenId } : {}) },
    });
    const baseTokens = designTokens ?? defaultDesignTokens();
    const compiledTokens = tokensSource === "derived" || tokensSource === "default" ? layeredTokens(baseTokens, layered) : baseTokens;

    return {
      tasteProfile: layered.tasteProfile,
      designTokens: compiledTokens,
      compositionData,
      layered,
      sources: { tasteProfile: tasteSource, designTokens: tokensSource },
      ...(degraded.length > 0 ? { degraded } : {}),
    };
  },
};
