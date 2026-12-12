// lib/intent/measure/image.ts
// Decode any image input (URL, data URL, buffer) to raw RGB pixels with sharp,
// optionally downsampled. Server-only.

import sharp from "sharp";
import { fetchPublicImage } from "@/lib/security/fetch-public-image";

export type RawImage = { data: Uint8Array; width: number; height: number; channels: 3 };
export type ImageInput = Buffer | Uint8Array | string | RawImage;

export async function loadImageBuffer(input: Buffer | Uint8Array | string): Promise<Buffer> {
  if (typeof input !== "string") return Buffer.from(input);
  const { body } = await fetchPublicImage(input);
  return body;
}

/**
 * Crop to a normalized [x, y, w, h] region (0–1). Returns null when the
 * image has no size or the crop would be under 16px on a side.
 */
export async function cropToRegion(
  buffer: Buffer,
  bbox: [number, number, number, number],
): Promise<{ buffer: Buffer; imageWidth: number } | null> {
  const meta = await sharp(buffer).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) return null;
  const left = Math.max(0, Math.min(W - 1, Math.round(bbox[0] * W)));
  const top = Math.max(0, Math.min(H - 1, Math.round(bbox[1] * H)));
  const width = Math.min(W - left, Math.round(bbox[2] * W));
  const height = Math.min(H - top, Math.round(bbox[3] * H));
  if (width < 16 || height < 16) return null;
  return { buffer: await sharp(buffer).extract({ left, top, width, height }).png().toBuffer(), imageWidth: W };
}

/**
 * Decode to RGB. `maxWidth` downsamples, preserving aspect ratio. `kernel:
 * "nearest"` keeps only colors present in the source (no resampling blends),
 * which is what palette measurement needs.
 */
export async function decodeImage(
  input: ImageInput,
  maxWidth?: number,
  kernel: "nearest" | "cubic" = "cubic",
): Promise<RawImage> {
  if (typeof input === "object" && "data" in input && "channels" in input) return input as RawImage;
  let pipeline = sharp(await loadImageBuffer(input as Buffer | Uint8Array | string)).removeAlpha().toColourspace("srgb");
  if (maxWidth) pipeline = pipeline.resize({ width: maxWidth, withoutEnlargement: true, kernel });
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height, channels: 3 };
}

/** Original pixel width of an input (for scaling downsampled measurements back). */
export async function imageWidth(input: ImageInput): Promise<number> {
  if (typeof input === "object" && "data" in input && "channels" in input) return (input as RawImage).width;
  const meta = await sharp(await loadImageBuffer(input as Buffer | Uint8Array | string)).metadata();
  return meta.width ?? 0;
}
