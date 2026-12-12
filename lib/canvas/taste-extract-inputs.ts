// lib/canvas/taste-extract-inputs.ts
// Inputs for /api/taste/extract: the reference list (identity, weight, role), the
// cache signature over everything that shapes the result, and labelled vision blocks.

import { imageLabel, labeledImageBlocks } from "@/lib/intent/labels";
import type { CompositionInput } from "@/lib/canvas/composition-blueprint";
import { inferReferenceRole, type IntentReferenceRole } from "@/types/intent-profile";

export type TasteReferenceWeight = "primary" | "default" | "muted";

export type TasteExtractReference = {
  id: string;
  url: string;
  weight: TasteReferenceWeight;
  role?: IntentReferenceRole;
  roles?: IntentReferenceRole[];
  annotation?: string;
};

export type TasteExtractReferenceInput = {
  id?: string;
  url?: string;
  weight?: string;
  role?: string;
  roles?: string[];
  annotation?: string;
};

const ROLES: readonly IntentReferenceRole[] = [
  "layout", "palette", "typography", "mood", "imagery", "component", "interaction",
];

function toWeight(value: unknown): TasteReferenceWeight {
  return value === "primary" || value === "muted" ? value : "default";
}

function parseExplicitRoles(rawRoles: unknown, rawRole: unknown): IntentReferenceRole[] {
  const tokens: string[] = [];
  if (Array.isArray(rawRoles)) {
    for (const item of rawRoles) {
      if (typeof item === "string") tokens.push(...item.split(","));
    }
  }
  if (typeof rawRole === "string") {
    tokens.push(...rawRole.split(","));
  }
  const matched: IntentReferenceRole[] = [];
  for (const token of tokens) {
    const cleaned = token.trim().toLowerCase();
    const valid = ROLES.find((r) => r === cleaned);
    if (valid && !matched.includes(valid)) matched.push(valid);
  }
  return matched;
}

function effectiveRoles(ref: TasteExtractReference): IntentReferenceRole[] {
  if (ref.roles && ref.roles.length > 0) return ref.roles;
  return ref.role ? [ref.role] : [];
}

/**
 * Normalize the request's references, preserving the given order.
 * `references` (ids, weights, roles/annotations) wins over the legacy
 * `referenceUrls` + `referenceWeights` (keyed by URL) pair.
 */
export function normalizeTasteReferences(args: {
  references?: TasteExtractReferenceInput[];
  referenceUrls?: string[];
  referenceWeights?: Record<string, string>;
  limit: number;
}): TasteExtractReference[] {
  if (Array.isArray(args.references) && args.references.length > 0) {
    return args.references
      .filter((ref): ref is TasteExtractReferenceInput & { url: string } =>
        Boolean(ref) && typeof ref.url === "string" && ref.url.trim().length > 0,
      )
      .slice(0, args.limit)
      .map((ref, index) => {
        const explicitRoles = parseExplicitRoles(ref.roles, ref.role);
        const annotation = typeof ref.annotation === "string" ? ref.annotation.trim().slice(0, 500) : "";
        const roles: IntentReferenceRole[] =
          explicitRoles.length > 0
            ? explicitRoles
            : annotation
              ? [inferReferenceRole(annotation)]
              : [];
        const role = roles[0];
        return {
          id: typeof ref.id === "string" && ref.id ? ref.id.slice(0, 120) : `reference-${index + 1}`,
          url: ref.url.trim(),
          weight: toWeight(ref.weight),
          ...(role ? { role, roles } : {}),
          ...(annotation ? { annotation } : {}),
        };
      });
  }
  const weights = args.referenceWeights ?? {};
  return (args.referenceUrls ?? [])
    .filter((url) => typeof url === "string" && url.trim().length > 0)
    .slice(0, args.limit)
    .map((url, index) => ({ id: `reference-${index + 1}`, url, weight: toWeight(weights[url]) }));
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`)
    .join(",")}}`;
}

/**
 * Cache signature over every input that shapes the extracted profile. References
 * keep their given order (primary-first ordering and weights are meaningful), so
 * re-weighting, re-ordering or a new prompt invalidates the cache.
 */
export function buildTasteSignature(args: {
  contextVersion: number;
  prompt?: string;
  references: TasteExtractReference[];
  existingTokens?: unknown;
  compositionContext?: string;
  compositionData?: CompositionInput[];
}): string {
  return stableStringify({
    contextVersion: args.contextVersion,
    prompt: args.prompt?.trim() || null,
    references: args.references.map((ref) => {
      const roles = effectiveRoles(ref);
      return {
        id: ref.id,
        url: ref.url,
        weight: ref.weight,
        role: ref.role ?? null,
        roles: roles.length > 0 ? roles : null,
        annotation: ref.annotation?.trim() || null,
      };
    }),
    existingTokens: args.existingTokens ?? null,
    compositionContext: args.compositionContext || null,
    compositionData: args.compositionData?.map((entry) => ({
      referenceIndex: entry.referenceIndex,
      weight: entry.weight,
      referenceType: entry.analysis.referenceType,
      referenceConfidence: entry.analysis.referenceConfidence,
      spacingSystem: entry.analysis.spacingSystem,
      headingToBodyRatio: entry.analysis.headingToBodyRatio,
      density: entry.analysis.density,
    })) ?? null,
  });
}

export function tasteImageLabel(ref: TasteExtractReference, index: number): string {
  return imageLabel({ id: ref.id, weight: ref.weight, roles: effectiveRoles(ref) }, index);
}

/**
 * One text label + one image block per reference. Primary and role-bearing
 * references are sent at high detail; the rest at low detail.
 */
export function buildTasteImageContent(references: TasteExtractReference[]) {
  return labeledImageBlocks(
    references.map((ref) => ({ id: ref.id, url: ref.url, weight: ref.weight, roles: effectiveRoles(ref) })),
    (ref) => (ref.weight === "primary" || (ref.roles?.length ?? 0) > 0 ? "high" : "low"),
  );
}
