// One lossless 1280 × 800 RGB PNG can exceed 4 MB after base64 encoding.
// Keep the complete frame plus state below Convex's function payload budget.
export const maxCloudFrameBytes = 4_800_000;
const partBytes = 900_000;
export const maxFrameParts = Math.ceil(maxCloudFrameBytes / (partBytes - 3));
type Part = { frame: string; part?: number; parts?: number };

/** Split only for storage. Never reduce resolution, re-encode pixels, or
 * split a multi-byte target label. Small and legacy frames stay one row. */
export function splitFrame(frame: string): Part[] | undefined {
  const bytes = new TextEncoder().encode(frame);
  if (bytes.length > maxCloudFrameBytes) return;
  if (bytes.length <= partBytes) return [{ frame }];
  const pieces: string[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + partBytes, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    pieces.push(decoder.decode(bytes.subarray(start, end)));
    start = end;
  }
  return pieces.map((frame, part) => ({ frame, part, parts: pieces.length }));
}

export function joinFrame(rows: Part[]): string | undefined {
  if (rows.length === 0) return;
  if (rows.length === 1 && rows[0].part === undefined && rows[0].parts === undefined) return rows[0].frame;
  const ordered = rows.slice().sort((a, b) => (a.part ?? -1) - (b.part ?? -1));
  if (ordered.length > maxFrameParts || ordered.some((row, i) => row.part !== i || row.parts !== rows.length))
    throw new Error("Incomplete preview.");
  return ordered.map(row => row.frame).join("");
}
