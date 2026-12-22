import type { CaptureManifest } from "./types";

/** What Studio's page and the helper say to each other. Both sides import this file. */
export type PictureRequest = Pick<CaptureManifest, "width" | "height" | "scrollX" | "scrollY" | "stateKey"> & { project: string };

export type HelperMessage =
  | { helper: "ready" }
  | { helper: "picture"; png: ArrayBuffer; metadata: CaptureManifest }
  | { helper: "problem"; message: string }
  | { helper: "closed" };

/** Each project has its own port, so Studio finds the right app without being told where it is. */
export function helperPort(project: string): number {
  let hash = 0;
  for (const char of project) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 28_000 + (hash % 2000);
}
