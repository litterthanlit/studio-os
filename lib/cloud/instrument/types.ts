/** Private owner response. Never persist this source or forward it to a host. */
export type InstrumentProgram = {
  kind: "shader" | "canvas";
  /**
   * An untrusted expression for a dedicated, network-disabled worker ONLY.
   * (offscreenCanvas, mutableNumericValues) => (timeMs) => boolean
   * False means the GPU is still compiling. Retry the same time next frame.
   */
  source: string;
  controls: string[];
  width: number;
  height: number;
  timeMs: number;
  isSeekable: boolean;
  canvasSelector?: string;
};
