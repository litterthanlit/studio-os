import { summarizeCompositionsForTaste } from "@/lib/canvas/composition-blueprint";
import { inferSiteName } from "@/lib/canvas/compose";
import type { SiteType } from "@/lib/canvas/templates";
import type { StreamedSection } from "../stream-parse";
import type { ScreenSetProgress } from "@/lib/canvas/generate-screen-set-core";
import { ContinueRunError, intentReferencesFor, type EngineStep, type GenerateCheckpoint } from "../types";

export class GenerationFailedError extends Error {
  constructor(message: string, readonly kind: string, readonly debug?: unknown) {
    super(message);
    this.name = "GenerationFailedError";
  }
}

/** Screen (V6 variants) or screen set, with the brief's classification and the compiled taste. */
export const generate: EngineStep<"generate"> = {
  key: "generate",
  async run({ runId, input, deps, checkpoints, progress, deadlineAtMs, partial, saveProgress, continuable }) {
    const brief = checkpoints.buildBrief!;
    const taste = checkpoints.compileTaste!;
    const assets = (checkpoints.resolveAssets?.assets ?? []).filter((asset) => asset.weight !== "muted");
    const referenceUrls = assets.map((asset) => asset.url);
    const rolesById = new Map(brief.brief.references.map((ref) => [ref.assetId, ref.roles as string[]]));
    const references = intentReferencesFor(assets, rolesById);
    const compositionContext = taste.compositionData.length > 0
      ? summarizeCompositionsForTaste(taste.compositionData)
      : undefined;

    await progress("generating", `${brief.kind} · taste: ${taste.sources.tasteProfile} · references: ${referenceUrls.length}`);
    const common = {
      prompt: input.prompt.trim(),
      tokens: taste.designTokens,
      siteType: input.siteType as SiteType | undefined,
      tasteProfile: taste.tasteProfile,
      referenceUrls,
      references,
      fidelityMode: input.fidelityMode ?? "balanced",
      compositionData: taste.compositionData.length > 0 ? taste.compositionData : undefined,
      compositionContext: compositionContext || undefined,
      intentClassification: brief.intentClassification,
      layeredTaste: taste.layered,
    };

    if (brief.kind === "screen-set") {
      const result = await deps.generateScreenSet({
        ...common,
        siteName: input.siteName ?? inferSiteName(input.prompt),
        breakpoint: brief.breakpoint,
        onProgress: progress,
        // One screen per serverless invocation: progress is checkpointed after every attempt.
        resume: (partial as ScreenSetProgress | undefined) ?? null,
        onCheckpoint: saveProgress,
        continuable,
        deadlineAtMs,
      });
      if (!result.ok) throw new GenerationFailedError(result.error, result.failure?.kind ?? "v6-failed");
      if (result.pendingScreenIds.length > 0) {
        throw new ContinueRunError(
          `${result.screens.length} of ${result.plan.length} screens · next: ${result.pendingScreenIds[0]}`,
        );
      }
      return { kind: "screen-set", result } satisfies GenerateCheckpoint;
    }

    // Live Build (1.9): each top-level section lands on the run as a partial
    // output while the rest of the page streams; the final tree is validated as before.
    let landed: Promise<unknown> = Promise.resolve();
    const onSection = (section: StreamedSection) => {
      const name = typeof section.node.name === "string" ? section.node.name : `Section ${section.index + 1}`;
      landed = landed.then(() =>
        deps.store
          .update(runId, {
            output: { kind: "section", ref: `section-${section.index}`, data: JSON.stringify({ index: section.index, node: section.node }) },
            step: "section-ready",
            detail: name,
          })
          .catch(() => undefined),
      );
    };
    const result = await deps.generateScreen({
      ...common,
      // Agents persist one tree. The editor previews Base and Pushed. Benchmarks keep all options.
      variantCount: input.target === "agent" ? 1 : input.target === "editor" ? 2 : 3,
      siteName: input.siteName ?? input.artboardName ?? inferSiteName(input.prompt),
      breakpoint: brief.breakpoint,
      onSection,
      deadlineAtMs,
    });
    await landed;
    if (!result.ok || !result.variants?.[0]?.pageTree) {
      const failure = result.ok ? null : result.v6Failure;
      throw new GenerationFailedError(
        result.ok ? "Generation returned no variants" : result.strictError ?? failure?.message ?? "Generation failed",
        result.ok ? "v6-failed" : failure?.kind ?? result.generationResult ?? "v6-failed",
        result.v6Debug,
      );
    }
    return { kind: "screen", result } satisfies GenerateCheckpoint;
  },
};
