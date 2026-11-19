import sharp, { type OutputInfo } from "sharp";
import type { NodeBox } from "@/lib/render/types";

export type AgentImage = {
  mimeType: "image/jpeg";
  dataBase64: string;
  width: number;
  height: number;
  /** True when the picture was cut off at the height limit. */
  truncated: boolean;
};

const MAX_WIDTH = 1024;
const MAX_SOURCE_HEIGHT = 6000;
const MAX_BYTES = 900_000;

const ENCODE_STEPS: ReadonlyArray<{ width: number; quality: number }> = [
  { width: MAX_WIDTH, quality: 80 },
  { width: 768, quality: 65 },
  { width: 512, quality: 50 },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Crop a full-page PNG to one node (when given), cap its height, scale it to at
 * most 1024px wide, and encode it as JPEG small enough for an MCP tool result.
 */
export async function prepareAgentImage(
  pngDataUrl: string,
  box?: NodeBox | null,
): Promise<AgentImage> {
  const comma = pngDataUrl.indexOf(",");
  const base64 = comma >= 0 ? pngDataUrl.slice(comma + 1) : pngDataUrl;
  const buffer = Buffer.from(base64, "base64");
  const metadata = await sharp(buffer).metadata();
  const sourceWidth = metadata.width;
  const sourceHeight = metadata.height;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("Could not read rendered image dimensions");
  }

  let left = 0;
  let top = 0;
  let width = sourceWidth;
  let height = sourceHeight;

  if (box) {
    left = clamp(Math.round(box.x), 0, sourceWidth - 1);
    top = clamp(Math.round(box.y), 0, sourceHeight - 1);
    width = clamp(Math.round(box.width), 1, sourceWidth - left);
    height = clamp(Math.round(box.height), 1, sourceHeight - top);
  }

  const truncated = height > MAX_SOURCE_HEIGHT;
  const extractHeight = truncated ? MAX_SOURCE_HEIGHT : height;

  let chosen: { data: Buffer; info: OutputInfo } | null = null;
  for (const step of ENCODE_STEPS) {
    const candidate = await sharp(buffer)
      .extract({ left, top, width, height: extractHeight })
      .resize({ width: step.width, withoutEnlargement: true })
      .flatten({ background: "#FFFFFF" })
      .jpeg({ quality: step.quality })
      .toBuffer({ resolveWithObject: true });
    chosen = candidate;
    if (candidate.data.length <= MAX_BYTES) {
      break;
    }
  }

  return {
    mimeType: "image/jpeg",
    dataBase64: chosen!.data.toString("base64"),
    width: chosen!.info.width,
    height: chosen!.info.height,
    truncated,
  };
}
