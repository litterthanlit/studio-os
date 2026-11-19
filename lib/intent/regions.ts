// lib/intent/regions.ts
// Lasso regions: measure the pixels inside a region for its role, and decide
// which perceived qualities fall inside it.

import type { BriefReference, ReferenceRole } from "@/lib/design-memory/types";
import { cropToRegion, loadImageBuffer } from "./measure/image";
import { measureGrid, type MeasuredGrid } from "./measure/grid";
import { measurePalette, type MeasuredPalette } from "./measure/palette";

export type BBox = [number, number, number, number];
export type ReferenceRegion = NonNullable<BriefReference["regions"]>[number];

export type MeasuredRegion = {
  bbox: BBox;
  role: ReferenceRole;
  /** Width of the whole image the region was cut from, in its pixels. */
  imageWidth: number;
  palette?: MeasuredPalette;
  grid?: MeasuredGrid | null;
};

/** Measure each region for its role: palette for "color", grid for "layout". Other roles are located, not measured. */
export async function measureReferenceRegions(url: string, regions: ReferenceRegion[]): Promise<MeasuredRegion[]> {
  if (regions.length === 0) return [];
  const source = await loadImageBuffer(url);
  const out: MeasuredRegion[] = [];
  for (const region of regions.slice(0, 8)) {
    if (region.role === "ignore") continue;
    try {
      const crop = await cropToRegion(source, region.bbox);
      if (!crop) continue;
      const entry: MeasuredRegion = { bbox: region.bbox, role: region.role, imageWidth: crop.imageWidth };
      if (region.role === "color") entry.palette = await measurePalette(crop.buffer);
      if (region.role === "layout") entry.grid = await measureGrid(crop.buffer);
      out.push(entry);
    } catch {
      // A region that cannot be measured is left out; the whole-image measurement still applies.
    }
  }
  return out;
}

/** The first measured region with this role that carries a usable measurement. */
export function measuredRegionFor(regions: MeasuredRegion[] | undefined, role: "color" | "layout"): MeasuredRegion | undefined {
  return (regions ?? []).find((r) =>
    r.role === role && (role === "color" ? Boolean(r.palette && r.palette.swatches.length > 0) : Boolean(r.grid)),
  );
}

/** True when at least 30% of the evidence box lies inside the region. */
export function overlapsRegion(evidence: BBox, region: BBox): boolean {
  const x0 = Math.max(evidence[0], region[0]);
  const y0 = Math.max(evidence[1], region[1]);
  const x1 = Math.min(evidence[0] + evidence[2], region[0] + region[2]);
  const y1 = Math.min(evidence[1] + evidence[3], region[1] + region[3]);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const area = evidence[2] * evidence[3];
  return area > 0 && intersection / area >= 0.3;
}
