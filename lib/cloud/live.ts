import type { InstrumentProgram } from "./instrument/types";
import type { LayoutLive } from "./layout-live/validate";
import type { CloudResponse } from "./types";

/** Single-response sidecar. Never save a runtime, send it to an agent, or
 * include one in an approval. Only the authenticated owner can press Play. */
export type LiveSurface =
  | ({ kind: "adaptive" } & import("./adaptive/types").AdaptiveBuild)
  | { kind: "layout"; layout: LayoutLive }
  | { kind: "instrument"; program: InstrumentProgram };

export type PlayResponse = CloudResponse & { live?: LiveSurface };
