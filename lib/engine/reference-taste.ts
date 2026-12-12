import { createHash } from "node:crypto";
import type { TasteProfile } from "@/types/taste-profile";
import { ANALYZER_VERSION, type EngineReference, type ResolvedAsset } from "./types";
import { resolveReferenceAssets } from "./steps/resolveAssets";

export const MAX_TASTE_REFERENCES = 6;
const KEY_PREFIX = "refs-v1:";

/** Brief roles → taste-extraction roles (the extractor's older vocabulary). */
const TASTE_ROLE: Record<string, string> = {
  layout: "layout",
  typography: "typography",
  color: "palette",
  imagery: "imagery",
  components: "component",
  mood: "mood",
};

export function tasteExtractionInputs(assets: ResolvedAsset[], rolesById?: Map<string, string[]>) {
  return assets.filter((asset) => asset.weight !== "muted").slice(0, MAX_TASTE_REFERENCES).map((asset) => {
    const roles = [...new Set((rolesById?.get(asset.id) ?? asset.roles ?? [])
      .map((role) => TASTE_ROLE[role]).filter((role): role is string => Boolean(role)))];
    return {
      id: asset.id, url: asset.url, weight: asset.weight,
      ...(roles.length ? { role: roles.join(", "), roles } : {}),
      ...(asset.annotation !== undefined ? { annotation: asset.annotation } : {}),
    };
  });
}

// Separate image identity from the brief's inferred roles and conflict answers.
// The MCP read path can verify the former without calling a model or saving a brief.
export function referenceTasteKey(assets: ResolvedAsset[]): string {
  const inputs = assets.filter((asset) => asset.weight !== "muted").slice(0, MAX_TASTE_REFERENCES)
    .map((asset) => [
      asset.id, asset.hash, asset.weight, asset.referenceKind, asset.isStyleRef ?? false,
      asset.annotation?.trim() || null, asset.roles ?? [],
      asset.regions?.map(({ role, bbox }) => [role, bbox]) ?? [],
    ]);
  const digest = createHash("sha256").update(JSON.stringify([ANALYZER_VERSION, inputs])).digest("hex");
  return `${KEY_PREFIX}${digest}:`;
}

/** Manual refresh has no brief yet. A generated profile must match both parts. */
export function matchesTasteCacheKey(saved: string, current: string): boolean {
  if (saved === current) return true;
  return typeof saved === "string" && saved.startsWith(KEY_PREFIX)
    && saved.length === KEY_PREFIX.length + 65 && saved.endsWith(":") && current.startsWith(saved);
}

export type ReferenceTasteStatus = {
  source: "repo-seed" | "references" | "project" | "none";
  status: "no-references" | "not-analyzed" | "unverified" | "stale" | "partial" | "current";
  activeCount: number;
  /** Only report coverage for a verified match. */
  analyzedCount: number;
};

export function referenceTasteStatus(
  refs: EngineReference[],
  design: { tasteProfile: TasteProfile | null; tasteCacheKey?: string | null },
): ReferenceTasteStatus {
  const active = resolveReferenceAssets(refs).filter((asset) => asset.weight !== "muted");
  const { tasteProfile } = design;
  const tasteCacheKey = design.tasteCacheKey ?? tasteProfile?.referenceCacheKey;
  const source = !tasteProfile ? "none" : tasteProfile.origin === "repo-seed" ? "repo-seed"
    : tasteCacheKey ? "references" : "project";
  const activeCount = active.length;
  const base = { source, activeCount, analyzedCount: 0 } as const;
  if (!activeCount) return { ...base, status: "no-references" };
  if (source === "repo-seed" || source === "none") return { ...base, status: "not-analyzed" };
  if (typeof tasteCacheKey !== "string" || !tasteCacheKey.startsWith(KEY_PREFIX)) return { ...base, status: "unverified" };
  if (!tasteCacheKey.startsWith(referenceTasteKey(active))) return { ...base, status: "stale" };
  const analyzedCount = Math.min(activeCount, MAX_TASTE_REFERENCES);
  return { source, activeCount, analyzedCount, status: analyzedCount < activeCount ? "partial" : "current" };
}
