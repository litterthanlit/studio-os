import type { AdaptiveBuild } from "./types";

// Each bin covers 32 × 32 CSS pixels of the checked 1280 × 800 viewport.
// One hex digit per bin keeps a five-control recipe under 5 KiB of hints.
export const hitGrid = { columns: 40, rows: 25 };
const { columns, rows } = hitGrid;
export const hitPattern = new RegExp(`^[0-9a-f]{${columns * rows}}$`);

/** Coordinates are fractions of the untransformed preview. A match means
 * changing this control affected pixels nearby at discovery time. It does
 * not identify the object under the pointer. No local evidence returns []. */
export function controlsAt(live: Pick<AdaptiveBuild, "sheet" | "hitMap">, x: number, y: number): string[] {
  const { hitMap } = live;
  if (!hitMap || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return [];
  const matches = [];
  for (const { id } of live.sheet.controls) {
    const grid = hitMap[id];
    if (typeof grid !== "string" || !hitPattern.test(grid)) continue;
    let local = 0, peak = 0, total = 0;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === "0") continue;
      const value = parseInt(grid[i], 16);
      total += value;
      peak = Math.max(peak, value);
      // Allow a little pointing error on fine strokes and hollow outlines,
      // but never fill the space between distant clusters of changed pixels.
      const dx = i % columns + .5 - x * columns;
      const dy = Math.floor(i / columns) + .5 - y * rows;
      local = Math.max(local, value * Math.max(0, 1 - (dx * dx + dy * dy) / 4));
    }
    // Uniform changes carry no location signal. A diffuse change can still
    // qualify where it is concentrated. Keep all overlapping local matches.
    const mean = total / grid.length;
    if (local < Math.max(.75, peak * .25, mean * 1.75)) continue;
    // Favor specific effects over larger changes spanning several objects.
    // Bound the boost so a nearly empty grid can't dominate the result.
    matches.push({ id, score: (local - mean) / Math.max(mean, .4) });
  }
  return matches.sort((a, b) => b.score - a.score).map(match => match.id);
}
