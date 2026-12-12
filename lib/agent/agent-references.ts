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
import {
  getReferenceKind,
  isCapturedPageReference,
  sortReferencesByPriority,
  type ReferenceKind,
} from "@/lib/canvas/reference-selection";
import { fetchPublicImage, type PublicImageFetchOptions, type PublicImageResult } from "@/lib/security/fetch-public-image";

export const MAX_MCP_REFERENCES = 4;
export const MAX_MCP_REGION_CROPS = 4;
export const MIN_REF_MAX_WIDTH = 320;
export const MAX_REF_MAX_WIDTH = 1280;
export const DEFAULT_REF_MAX_WIDTH = 1024;
export const DEFAULT_REF_MAX_HEIGHT = 1600;
const REGION_CROP_MAX_WIDTH = 768;
const JPEG_QUALITY = 85;
const MAX_CONCURRENT_REFERENCE_PREPARES = MAX_MCP_REFERENCES;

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
  referenceKind: ReferenceKind;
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
 * - Otherwise excludes muted / ignore-role refs (unless `includeMuted` is true) and sorts by priority:
 *   explicit primary references first, then default-weight inspiration images, then captured current screens
 *   (prioritizing annotated/roled captures ahead of untouched captures) so current screens stay available
 *   as context without crowding out inspiration.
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

  const ordered = sortReferencesByPriority(
    filtered,
    (ref) => ref,
    (ref) => getEffectiveReferenceWeight(ref),
  );
  return {
    selected: ordered.slice(0, limit),
    totalReferences,
    missingIds: [],
  };
}

export function formatReferenceLabel(
  index: number,
  ref: Pick<ReferenceItem, "id" | "title" | "annotation" | "roles" | "referenceKind">,
  weight: ReferenceWeight,
): string {
  const parts: string[] = [`Reference ${index}`, ref.id, weight];
  if (isCapturedPageReference(ref)) {
    parts.push("current screen");
  }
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

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (;;) {
        const idx = nextIndex++;
        if (idx >= items.length) return;
        results[idx] = await worker(items[idx]!, idx);
      }
    }),
  );

  return results;
}

/**
 * Fetch, orient, downscale to compact JPEG, and optionally crop X-ray lasso regions
 * for up to 4 canvas references concurrently. Fails open per reference, preserves
 * deterministic priority order, and enforces the global region crop budget.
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

  const includeRegions = Boolean(args.includeRegions);

  type PreparedPhase1 =
    | {
        ok: true;
        ref: ReferenceItem;
        weight: ReferenceWeight;
        baseWidth: number;
        baseHeight: number;
        orientedData: Buffer | null;
        encodedWidth: number;
        encodedHeight: number;
        encodedBase64: string;
      }
    | {
        ok: false;
        id: string;
        reason: string;
      };

  // Phase 1: Fetch, EXIF-orient, and downscale selected references concurrently
  // (bounded to MAX_CONCURRENT_REFERENCE_PREPARES). Input/priority order is preserved
  // by index and per-reference errors are isolated so one failure never blocks others.
  const phase1 = await mapWithConcurrency<ReferenceItem, PreparedPhase1>(
    selected,
    MAX_CONCURRENT_REFERENCE_PREPARES,
    async (ref) => {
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
          return { ok: false, id: ref.id, reason: "Invalid image dimensions" };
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

        const keepOrientedForCrops =
          includeRegions && (ref.regions?.some((r) => r.role !== "ignore") ?? false);

        return {
          ok: true,
          ref,
          weight,
          baseWidth,
          baseHeight,
          orientedData: keepOrientedForCrops ? oriented.data : null,
          encodedWidth: encoded.info.width,
          encodedHeight: encoded.info.height,
          encodedBase64: encoded.data.toString("base64"),
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Failed to load reference image";
        return { ok: false, id: ref.id, reason };
      }
    },
  );

  // Phase 2: Assign deterministic 1-based reference indices & labels in selected order,
  // collect skipped entries, and gather valid region crop candidates up to the global budget.
  const skipped: AgentSkippedReference[] = missingIds.map((id) => ({
    id,
    reason: "Reference not found on canvas",
  }));
  const references: AgentPreparedReference[] = [];

  type CropCandidate = {
    refPos: number;
    refIndex: number;
    regionIndex: number;
    role: ReferenceRole;
    bbox: BBox;
    rect: { left: number; top: number; width: number; height: number };
    orientedData: Buffer;
  };
  const cropCandidates: CropCandidate[] = [];

  for (const item of phase1) {
    if (!item.ok) {
      skipped.push({ id: item.id, reason: item.reason });
      continue;
    }

    const refPos = references.length;
    const refIndex = refPos + 1;
    const { ref, weight } = item;
    const roles = ref.roles ?? [];
    const annotation = ref.annotation?.trim() || null;
    const label = formatReferenceLabel(refIndex, ref, weight);
    const regions = ref.regions ?? [];

    references.push({
      index: refIndex,
      id: ref.id,
      title: ref.title?.trim() || null,
      weight,
      referenceKind: getReferenceKind(ref),
      roles,
      annotation,
      width: item.encodedWidth,
      height: item.encodedHeight,
      mimeType: "image/jpeg",
      imageBase64: item.encodedBase64,
      label,
      regionCount: regions.length,
      regionCrops: [],
    });

    if (includeRegions && item.orientedData && regions.length > 0) {
      for (let rIdx = 0; rIdx < regions.length; rIdx++) {
        const region = regions[rIdx]!;
        if (region.role === "ignore") continue;
        const rect = computeRegionExtractRect(region.bbox, item.baseWidth, item.baseHeight);
        if (!rect) continue;
        cropCandidates.push({
          refPos,
          refIndex,
          regionIndex: rIdx + 1,
          role: region.role,
          bbox: region.bbox,
          rect,
          orientedData: item.orientedData,
        });
      }
    }
  }

  if (includeRegions && cropCandidates.length > 0) {
    const runCrop = async (candidate: CropCandidate): Promise<AgentReferenceRegionCrop | null> => {
      try {
        const cropped = await sharp(candidate.orientedData)
          .extract(candidate.rect)
          .resize({
            width: REGION_CROP_MAX_WIDTH,
            height: REGION_CROP_MAX_WIDTH,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({ quality: JPEG_QUALITY })
          .toBuffer({ resolveWithObject: true });

        return {
          regionIndex: candidate.regionIndex,
          role: candidate.role,
          bbox: candidate.bbox,
          width: cropped.info.width,
          height: cropped.info.height,
          mimeType: "image/jpeg",
          imageBase64: cropped.data.toString("base64"),
          label: `Reference ${candidate.refIndex} · region ${candidate.regionIndex} · role: ${candidate.role}`,
        };
      } catch {
        // Skip malformed region crop without failing the reference.
        return null;
      }
    };

    // Execute the primary global-budget batch concurrently; backfill sequentially
    // from overflow candidates only if a crop unexpectedly fails.
    const primaryBatch = cropCandidates.slice(0, MAX_MCP_REGION_CROPS);
    const primaryResults = await mapWithConcurrency(primaryBatch, MAX_MCP_REGION_CROPS, runCrop);
    let remainingRegionBudget = MAX_MCP_REGION_CROPS;
    for (let i = 0; i < primaryBatch.length; i++) {
      const crop = primaryResults[i];
      if (!crop) continue;
      references[primaryBatch[i]!.refPos]!.regionCrops.push(crop);
      remainingRegionBudget -= 1;
    }

    for (let i = primaryBatch.length; i < cropCandidates.length && remainingRegionBudget > 0; i++) {
      const candidate = cropCandidates[i]!;
      const crop = await runCrop(candidate);
      if (!crop) continue;
      references[candidate.refPos]!.regionCrops.push(crop);
      remainingRegionBudget -= 1;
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
