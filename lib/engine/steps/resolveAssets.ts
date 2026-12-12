import { createHash } from "node:crypto";
import { getReferenceKind, referenceSelectionRank } from "@/lib/canvas/reference-selection";
import type { EngineReference, EngineStep, ResolvedAsset } from "../types";

/** An "Ignore" chip means the same as muting: no later step may read the image. */
function effectiveWeight(ref: { weight: "primary" | "default" | "muted"; roles?: string[] }): "primary" | "default" | "muted" {
  return ref.roles?.includes("ignore") ? "muted" : ref.weight;
}

/**
 * Normalize references into assets with a stable content key: the uploaded
 * bytes' SHA-256 when known, else a hash of the URL. References marked "ignore"
 * are muted here so no later step reads them. Non-muted references come first,
 * ordered by priority (explicit primary → default inspiration → annotated/roled
 * captured screens → untouched captured screens → muted/ignored) so current
 * screens stay available as context without crowding out inspiration.
 */
export function resolveReferenceAssets(references: EngineReference[]): ResolvedAsset[] {
  return references
    .filter((ref) => typeof ref.url === "string" && ref.url.trim().length > 0)
    .map((ref, index) => {
      const normalized = {
        ...ref,
        weight: effectiveWeight(ref),
        referenceKind: getReferenceKind(ref),
      };
      return { ref: normalized, index, rank: referenceSelectionRank(normalized, normalized.weight) };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ ref }) => ({
      ...ref,
      hash: ref.contentHash && /^[a-f0-9]{64}$/.test(ref.contentHash)
        ? ref.contentHash
        : createHash("sha256").update(ref.url).digest("hex"),
    }));
}

export const resolveAssets: EngineStep<"resolveAssets"> = {
  key: "resolveAssets",
  async run({ input, progress }) {
    await progress("loading-context", `${input.references.length} reference(s)`);
    return { assets: resolveReferenceAssets(input.references) };
  },
};
