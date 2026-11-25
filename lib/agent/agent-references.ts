// lib/agent/agent-references.ts
// Pure / injectable reference inspection helpers shared by POST /api/agent/references
// (MCP `get_references`) and POST /api/agent/critique-design (MCP `critique_design`).

import sharp from "sharp";
import type { ReferenceRole } from "@/lib/design-memory/types";
import type { BBox } from "@/lib/intent/reference-actions";
import {
  getEffectiveReferenceWeight,
  type CanvasItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { fetchPublicImage, type PublicImageFetchOptions, type PublicImageResult } from "@/lib/security/fetch-public-image";

export const MAX_MCP_REFERENCES = 4;
export const MAX_MCP_REGION_CROPS = 4;
export const MIN_REF_MAX_WIDTH = 320;
export const MAX_REF_MAX_WIDTH = 1280;
export const DEFAULT_REF_MAX_WIDTH = 1024;
export const DEFAULT_REF_MAX_HEIGHT = 1600;
const REGION_CROP_MAX_WIDTH = 768;
const JPEG_QUALITY = 85;

export type ReferenceWeight = "primary" | "default" | "muted";

export type AgentReferenceRegionCrop = {
  regionIndex: number;
  role: ReferenceRole;
  bbox: BBox;
  width: number;
  height: number;
  mimeType: "image/jpeg";
  imageBase64: string;
  label: string;
};

export type AgentPreparedReference = {
  index: number;
  id: string;
  title: string | null;
  weight: ReferenceWeight;
  roles: ReferenceRole[];
  annotation: string | null;
  width: number;
  height: number;
  mimeType: "image/jpeg";
  imageBase64: string;
  label: string;
  regionCount: number;
  regionCrops: AgentReferenceRegionCrop[];
};

export type AgentSkippedReference = {
  id: string;
  reason: string;
};

export type AgentReferencesResult = {
  totalReferences: number;
  returnedCount: number;
  references: AgentPreparedReference[];
  skipped: AgentSkippedReference[];
};

export type ReferenceImageFetcher = (
  input: string,
  options?: PublicImageFetchOptions,
) => Promise<PublicImageResult>;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function isIgnoredOrMutedReference(ref: ReferenceItem): boolean {
  if (getEffectiveReferenceWeight(ref) === "muted") return true;
  if (ref.roles?.includes("ignore")) return true;
  return false;
}

/**
 * Select up to `limit` canvas references for an agent.
 * - Explicit `referenceIds` preserve caller order (deduped, capped at `limit`) and report unknown ids.
 * - Otherwise excludes muted / ignore-role refs (unless `includeMuted` is true) and sorts primary first.
 */
export function selectReferencesForAgent(
  items: CanvasItem[],
  options: {
    referenceIds?: string[];
    includeMuted?: boolean;
    limit?: number;
  } = {},
): {
  selected: ReferenceItem[];
  totalReferences: number;
  missingIds: string[];
} {
  const limit = clamp(options.limit ?? MAX_MCP_REFERENCES, 1, MAX_MCP_REFERENCES);
  const allRefs = items.filter(
    (item): item is ReferenceItem => item.kind === "reference" && Boolean(item.imageUrl?.trim()),
  );
  const totalReferences = allRefs.length;

  if (options.referenceIds && options.referenceIds.length > 0) {
    const byId = new Map(allRefs.map((ref) => [ref.id, ref]));
    const seen = new Set<string>();
    const selected: ReferenceItem[] = [];
    const missingIds: string[] = [];

    for (const rawId of options.referenceIds) {
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const found = byId.get(id);
      if (!found) {
        missingIds.push(id);
        continue;
      }
      if (selected.length < limit) {
        selected.push(found);
      }
    }

    return { selected, totalReferences, missingIds };
  }

  const filtered = options.includeMuted
    ? allRefs
    : allRefs.filter((ref) => !isIgnoredOrMutedReference(ref));

  const rank = (ref: ReferenceItem): number => {
    const w = getEffectiveReferenceWeight(ref);
    if (w === "primary") return 0;
    if (w === "default") return 1;
    return 2;
  };

  const ordered = [...filtered].sort((a, b) => rank(a) - rank(b));
  return {
    selected: ordered.slice(0, limit),
    totalReferences,
    missingIds: [],
  };
}

export function formatReferenceLabel(
  index: number,
  ref: Pick<ReferenceItem, "id" | "title" | "annotation" | "roles">,
  weight: ReferenceWeight,
): string {
  const parts: string[] = [`Reference ${index}`, ref.id, weight];
  if (ref.title?.trim()) {
    parts.push(ref.title.trim().slice(0, 80));
  }
  const activeRoles = (ref.roles ?? []).filter((r) => r !== "ignore");
  if (activeRoles.length > 0) {
    parts.push(`roles: ${activeRoles.join(", ")}`);
  }
  if (ref.annotation?.trim()) {
    parts.push(`note: "${ref.annotation.trim().slice(0, 200)}"`);
  }
  return parts.join(" · ");
}

export function computeRegionExtractRect(
  bbox: BBox,
  imageWidth: number,
  imageHeight: number,
): { left: number; top: number; width: number; height: number } | null {
  if (imageWidth < 2 || imageHeight < 2) return null;
  const [nx, ny, nw, nh] = bbox;
  if (![nx, ny, nw, nh].every((n) => Number.isFinite(n))) return null;
  if (nw <= 0 || nh <= 0) return null;

  const left = clamp(Math.floor(nx * imageWidth), 0, imageWidth - 1);
  const top = clamp(Math.floor(ny * imageHeight), 0, imageHeight - 1);
  const right = clamp(Math.ceil((nx + nw) * imageWidth), left + 1, imageWidth);
  const bottom = clamp(Math.ceil((ny + nh) * imageHeight), top + 1, imageHeight);
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  return { left, top, width, height };
}

/**
 * Fetch, orient, downscale to compact JPEG, and optionally crop X-ray lasso regions
 * for up to 4 canvas references. Fails open per reference and reports skips.
 */
export async function prepareAgentReferences(args: {
  items: CanvasItem[];
  referenceIds?: string[];
  includeMuted?: boolean;
  maxWidth?: number;
  includeRegions?: boolean;
  fetchImage?: ReferenceImageFetcher;
}): Promise<AgentReferencesResult> {
  const maxWidth = clamp(
    Math.round(args.maxWidth ?? DEFAULT_REF_MAX_WIDTH),
    MIN_REF_MAX_WIDTH,
    MAX_REF_MAX_WIDTH,
  );
  const fetchImage = args.fetchImage ?? fetchPublicImage;
  const { selected, totalReferences, missingIds } = selectReferencesForAgent(args.items, {
    referenceIds: args.referenceIds,
    includeMuted: args.includeMuted,
  });

  const skipped: AgentSkippedReference[] = missingIds.map((id) => ({
    id,
    reason: "Reference not found on canvas",
  }));
  const references: AgentPreparedReference[] = [];
  let remainingRegionBudget = args.includeRegions ? MAX_MCP_REGION_CROPS : 0;

  for (const ref of selected) {
    const weight = getEffectiveReferenceWeight(ref);
    try {
      const fetched = await fetchImage(ref.imageUrl);
      // Normalize EXIF orientation before resizing or cropping normalized region boxes.
      const oriented = await sharp(fetched.body, {
        limitInputPixels: 36_000_000,
        sequentialRead: true,
      })
        .rotate()
        .toBuffer({ resolveWithObject: true });
      const baseWidth = oriented.info.width ?? 0;
      const baseHeight = oriented.info.height ?? 0;
      if (baseWidth < 1 || baseHeight < 1) {
        skipped.push({ id: ref.id, reason: "Invalid image dimensions" });
        continue;
      }

      const encoded = await sharp(oriented.data)
        .resize({
          width: maxWidth,
          height: DEFAULT_REF_MAX_HEIGHT,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer({ resolveWithObject: true });

      const refIndex = references.length + 1;
      const roles = ref.roles ?? [];
      const annotation = ref.annotation?.trim() || null;
      const label = formatReferenceLabel(refIndex, ref, weight);
      const regions = ref.regions ?? [];
      const regionCrops: AgentReferenceRegionCrop[] = [];

      if (remainingRegionBudget > 0 && regions.length > 0) {
        for (let rIdx = 0; rIdx < regions.length && remainingRegionBudget > 0; rIdx++) {
          const region = regions[rIdx]!;
          if (region.role === "ignore") continue;
          const rect = computeRegionExtractRect(region.bbox, baseWidth, baseHeight);
          if (!rect) continue;
          try {
            const cropped = await sharp(oriented.data)
              .extract(rect)
              .resize({
                width: REGION_CROP_MAX_WIDTH,
                height: REGION_CROP_MAX_WIDTH,
                fit: "inside",
                withoutEnlargement: true,
              })
              .jpeg({ quality: JPEG_QUALITY })
              .toBuffer({ resolveWithObject: true });

            regionCrops.push({
              regionIndex: rIdx + 1,
              role: region.role,
              bbox: region.bbox,
              width: cropped.info.width,
              height: cropped.info.height,
              mimeType: "image/jpeg",
              imageBase64: cropped.data.toString("base64"),
              label: `Reference ${refIndex} · region ${rIdx + 1} · role: ${region.role}`,
            });
            remainingRegionBudget -= 1;
          } catch {
            // Skip malformed region crop without failing the reference.
          }
        }
      }

      references.push({
        index: refIndex,
        id: ref.id,
        title: ref.title?.trim() || null,
        weight,
        roles,
        annotation,
        width: encoded.info.width,
        height: encoded.info.height,
        mimeType: "image/jpeg",
        imageBase64: encoded.data.toString("base64"),
        label,
        regionCount: regions.length,
        regionCrops,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Failed to load reference image";
      skipped.push({ id: ref.id, reason });
    }
  }

  return {
    totalReferences,
    returnedCount: references.length,
    references,
    skipped,
  };
}

/**
 * Convert prepared agent references into data-URL inputs suitable for server-side
 * vision judges (avoids external judge failures on private/Convex storage URLs).
 */
export function judgeReferencesFromPrepared(
  prepared: Pick<AgentReferencesResult, "references">,
  options?: { includeRegions?: boolean },
): Array<{ url: string; label: string }> {
  const out: Array<{ url: string; label: string }> = [];
  for (const ref of prepared.references) {
    out.push({
      url: `data:${ref.mimeType};base64,${ref.imageBase64}`,
      label: ref.label.replace(/^Reference \d+\s*·\s*/, ""),
    });
    if (options?.includeRegions) {
      for (const crop of ref.regionCrops) {
        out.push({
          url: `data:${crop.mimeType};base64,${crop.imageBase64}`,
          label: `${ref.id} · region ${crop.regionIndex} · role: ${crop.role}`,
        });
      }
    }
  }
  return out;
}
