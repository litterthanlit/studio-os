import sharp from "sharp";
import { digest } from "./edits";
import type { CloudFrame, CloudTarget } from "./types";

/**
 * Protect visible siblings when a person chooses one instance. Compare layout,
 * labels and resting pixels of the other non-overlapping targets. This makes no
 * claim about off-screen instances or another route.
 */
export async function visibleSiblings(frame: CloudFrame, selection: CloudTarget) {
  const outside = frame.targets.filter(
    (t) =>
      t.selector !== selection.selector &&
      (t.x + t.width <= selection.x ||
        t.x >= selection.x + selection.width ||
        t.y + t.height <= selection.y ||
        t.y >= selection.y + selection.height),
  );
  if (!outside.length) return digest([]);
  const pixels = await sharp(Buffer.from(frame.image.split(",")[1], "base64"), {
    limitInputPixels: frame.width * frame.height,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (pixels.info.width !== frame.width || pixels.info.height !== frame.height)
    throw new Error("Unmatched capture size");
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256");
  for (const t of outside) {
    hash.update(JSON.stringify([t.selector, t.label, t.x, t.y, t.width, t.height]));
    for (let y = Math.ceil(t.y); y < Math.floor(t.y + t.height); y++) {
      const row = y * frame.width;
      hash.update(pixels.data.subarray((row + Math.ceil(t.x)) * 4, (row + Math.floor(t.x + t.width)) * 4));
    }
  }
  return hash.digest("hex");
}
