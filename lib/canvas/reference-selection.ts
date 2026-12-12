// lib/canvas/reference-selection.ts
// Shared, isomorphic classification and priority ordering for canvas references.
// Keeps user-added inspiration images ahead of unpromoted repo page captures across
// MCP inspection, engine perception/taste, and generation prompts while preserving
// explicit user choices (explicit ids, primary weight, mute/ignore, annotations/roles)
// and keeping captured current screens available as context.

import { summarizeCompositionsForTaste, type CompositionInput } from "./composition-blueprint";
import type { IntentReferenceInput } from "@/types/intent-profile";

/** Prefix `buildCaptureReferences` assigns to deployed page captures (including legacy canvases). */
export const CAPTURE_REFERENCE_ID_PREFIX = "ref-capture-";

/** Semantic origin of a canvas reference: inspiration to pull from vs captured current screen context. */
export type ReferenceKind = "inspiration" | "current-screen";

export type ReferencePriorityCandidate = {
  id?: string;
  weight?: "primary" | "default" | "muted";
  referenceKind?: ReferenceKind;
  roles?: readonly string[];
  annotation?: string;
  regions?: ReadonlyArray<{ role?: string }>;
  isStyleRef?: boolean;
};

/**
 * Classifies a reference as a captured current screen or an inspiration image.
 * Honors an explicit `referenceKind` first and falls back to the `ref-capture-` id prefix
 * so existing canvases saved before `referenceKind` existed behave identically.
 */
export function getReferenceKind(
  ref: Pick<ReferencePriorityCandidate, "id" | "referenceKind">,
): ReferenceKind {
  if (ref.referenceKind === "current-screen") return "current-screen";
  if (ref.referenceKind === "inspiration") return "inspiration";
  if (typeof ref.id === "string" && ref.id.startsWith(CAPTURE_REFERENCE_ID_PREFIX)) {
    return "current-screen";
  }
  return "inspiration";
}

export function isCapturedPageReference(
  ref: Pick<ReferencePriorityCandidate, "id" | "referenceKind">,
): boolean {
  return getReferenceKind(ref) === "current-screen";
}

/** True when the designer added explicit guidance (style flag, note, non-ignore role, or lasso region). */
export function hasExplicitReferenceSignal(
  ref: Pick<ReferencePriorityCandidate, "annotation" | "roles" | "regions" | "isStyleRef">,
): boolean {
  if (ref.isStyleRef) return true;
  if (typeof ref.annotation === "string" && ref.annotation.trim().length > 0) return true;
  if ((ref.roles ?? []).some((role) => Boolean(role) && role !== "ignore")) return true;
  if ((ref.regions ?? []).some((region) => Boolean(region?.role) && region.role !== "ignore")) {
    return true;
  }
  return false;
}

/**
 * Deterministic selection priority rank (lower is higher priority):
 *  0: Primary inspiration
 *  1: Primary current-screen (explicitly promoted by the designer)
 *  2: Default-weight inspiration
 *  3: Default-weight current-screen with explicit signal (annotation, roles, regions, style flag)
 *  4: Default-weight untouched current-screen (kept available as context)
 *  5: Muted or ignore-role reference
 */
export function referenceSelectionRank(
  ref: ReferencePriorityCandidate,
  effectiveWeight?: "primary" | "default" | "muted",
): number {
  const weight = effectiveWeight ?? ref.weight ?? "default";
  if (weight === "muted") return 6;
  if (ref.roles?.includes("ignore")) return 5;
  const isCapture = isCapturedPageReference(ref);
  if (weight === "primary") return isCapture ? 1 : 0;
  if (!isCapture) return 2;
  return hasExplicitReferenceSignal(ref) ? 3 : 4;
}

/** Stable priority sort preserving original order within each rank tier. */
export function sortReferencesByPriority<T>(
  items: readonly T[],
  toCandidate: (item: T) => ReferencePriorityCandidate,
  getWeight?: (item: T) => "primary" | "default" | "muted",
): T[] {
  return items
    .map((item, index) => ({
      item,
      index,
      rank: referenceSelectionRank(toCandidate(item), getWeight?.(item)),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * Prioritizes index-aligned `(referenceUrls, references, compositionData)` inputs before
 * capping to `maxUrls` and slicing for vision prompts. Ensures default-weight inspiration
 * images are never crowded out by captured pages even when called directly outside the engine.
 */
export function prioritizePromptReferenceInputs(args: {
  referenceUrls?: string[];
  references?: IntentReferenceInput[];
  compositionData?: CompositionInput[];
  compositionContext?: string;
  maxUrls: number;
}): {
  referenceUrls: string[];
  references: IntentReferenceInput[] | undefined;
  compositionData: CompositionInput[] | undefined;
  compositionContext: string | undefined;
} {
  const rawUrls = Array.isArray(args.referenceUrls) ? args.referenceUrls : [];
  const rawRefs = Array.isArray(args.references) ? args.references : undefined;
  const rawComp = Array.isArray(args.compositionData) ? args.compositionData : undefined;

  if (rawUrls.length === 0) {
    return {
      referenceUrls: [],
      references: rawRefs,
      compositionContext: args.compositionContext,
      compositionData: rawComp ? rawComp.slice(0, args.maxUrls) : undefined,
    };
  }

  type Entry = {
    originalIndex: number;
    url: string;
    ref?: IntentReferenceInput;
    rank: number;
  };

  const entries: Entry[] = [];
  for (let i = 0; i < rawUrls.length; i++) {
    const raw = rawUrls[i];
    if (typeof raw !== "string") continue;
    const url = raw.trim();
    if (!url) continue;
    const ref = rawRefs?.[i];
    // Exclude explicitly muted/ignored entries when metadata is provided.
    if (ref && (ref.weight === "muted" || ref.roles?.includes("ignore"))) continue;
    entries.push({
      originalIndex: i,
      url,
      ref,
      rank: ref ? referenceSelectionRank(ref) : 2,
    });
  }

  entries.sort((a, b) => a.rank - b.rank || a.originalIndex - b.originalIndex);
  const kept = entries.slice(0, args.maxUrls);

  const nextIndexByOriginal = new Map<number, number>();
  kept.forEach((entry, nextIndex) => {
    nextIndexByOriginal.set(entry.originalIndex, nextIndex);
  });

  const prioritizedUrls = kept.map((entry) => entry.url);
  const prioritizedRefs = rawRefs
    ? kept.map((entry, idx) => entry.ref ?? { id: `reference-${idx + 1}`, weight: "default" as const })
    : undefined;
  const prioritizedComp = rawComp
    ? rawComp
        .flatMap((entry) => {
          const mapped = nextIndexByOriginal.get(entry.referenceIndex);
          return mapped !== undefined ? [{ ...entry, referenceIndex: mapped }] : [];
        })
        .sort((a, b) => a.referenceIndex - b.referenceIndex)
        .slice(0, args.maxUrls)
    : undefined;

  // A preformatted summary uses the original image numbers. Keep caller-provided
  // context when the numbering is unchanged, otherwise rebuild from kept analyses.
  const changed = kept.length !== rawUrls.length || kept.some((entry, i) => entry.originalIndex !== i);
  const compositionContext = changed && args.compositionContext
    ? summarizeCompositionsForTaste(prioritizedComp ?? []) || undefined
    : args.compositionContext;

  return {
    referenceUrls: prioritizedUrls,
    references: prioritizedRefs,
    compositionData: prioritizedComp,
    compositionContext,
  };
}
