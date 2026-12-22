/** Shared wire format for a single reviewed viewport, independent of the canvas. */
export type CaptureMetadata = {
  version: 1;
  scope: "viewport";
  stateKey: string;
  width: number;
  height: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  pixelWidth: number;
  pixelHeight: number;
  sha256: string;
};

export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;

export async function sha256Hex(input: string | ArrayBuffer): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function sameCaptureState(a: CaptureMetadata, b: CaptureMetadata): boolean {
  return a.version === b.version && a.scope === b.scope && a.stateKey === b.stateKey &&
    a.width === b.width && a.height === b.height && a.dpr === b.dpr &&
    a.scrollX === b.scrollX && a.scrollY === b.scrollY &&
    a.pixelWidth === b.pixelWidth && a.pixelHeight === b.pixelHeight;
}

export function validViewport(width: number, height: number) {
  return Number.isInteger(width) && width >= 320 && width <= 2560 &&
    Number.isInteger(height) && height >= 240 && height <= 2000;
}

export async function validateCapture(png: ArrayBuffer, meta: CaptureMetadata) {
  if (!meta || meta.version !== 1 || meta.scope !== "viewport" ||
      Object.keys(meta).length !== 11 ||
      typeof meta.stateKey !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(meta.stateKey) ||
      !validViewport(meta.width, meta.height) || meta.dpr !== 1 ||
      meta.pixelWidth !== meta.width || meta.pixelHeight !== meta.height ||
      !Number.isSafeInteger(meta.scrollX) || !Number.isSafeInteger(meta.scrollY)) {
    throw new Error("Invalid viewport metadata. Capture the screen again at 1x scale, up to 2560 by 2000 pixels.");
  }
  const header = new DataView(png);
  if (png.byteLength < 57 || png.byteLength > MAX_CAPTURE_BYTES ||
      header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      header.getUint32(16) !== meta.pixelWidth || header.getUint32(20) !== meta.pixelHeight ||
      header.getUint32(png.byteLength - 8) !== 0x49454e44 ||
      meta.sha256 !== await sha256Hex(png)) {
    throw new Error("This PNG does not match its JSON file. Choose two files from the same capture.");
  }
}

export async function readCaptureFiles(files: File[]) {
  const image = files.find(file => /\.png$/i.test(file.name));
  const manifest = files.find(file => /\.json$/i.test(file.name));
  if (files.length !== 2 || !image || !manifest || image.size > MAX_CAPTURE_BYTES || manifest.size > 4096) {
    throw new Error("Choose one PNG (up to 8 MB) and its matching JSON file together.");
  }
  const png = await image.arrayBuffer();
  let metadata: CaptureMetadata;
  try { metadata = JSON.parse(await manifest.text()); }
  catch { throw new SyntaxError("This JSON file did not come with a capture. Choose the one saved next to the PNG."); }
  await validateCapture(png, metadata);
  try { (await createImageBitmap(new Blob([png], { type: "image/png" }))).close(); }
  catch { throw new Error("This PNG could not be opened. Capture the screen again."); }
  return { png, metadata };
}
