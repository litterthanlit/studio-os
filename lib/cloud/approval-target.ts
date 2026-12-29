import { sha256Hex, type CaptureMetadata } from "../verify/approval";
import type { CloudFrame } from "./types";

// The same approved PNG is used both by the active session and the independent
// capture ledger. No app script, animation samples or temporary URLs are stored.
export async function cloudTarget(sessionId: string, frame: CloudFrame) {
  const prefix = "data:image/png;base64,";
  if (!frame.image.startsWith(prefix)) throw new Error("Missing target PNG");
  const decoded = atob(frame.image.slice(prefix.length));
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  const png = bytes.buffer;
  const metadata: CaptureMetadata = {
    version: 1, scope: "viewport", stateKey: sessionId, width: frame.width, height: frame.height,
    pixelWidth: frame.width, pixelHeight: frame.height, scrollX: 0, scrollY: frame.scrollY ?? 0,
    dpr: 1, sha256: await sha256Hex(png),
  };
  return { role: "target" as const, metadata, png };
}
