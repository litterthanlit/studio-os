import { DOT } from "./look.js";

const VALUES = 3;

// Built once for each picture, not every frame.
export function rowsOf(count) {
  const out = new Float32Array(count * VALUES);
  for (let i = 0; i < count; i += 1) {
    const turn = i * 2.4;
    const away = 0.08 + 0.9 * Math.sqrt(i / count);
    out[i * 3] = Math.cos(turn) * away;
    out[i * 3 + 1] = Math.sin(turn) * away;
    out[i * 3 + 2] = (0.03 + 0.02 * (i % 3)) * DOT.scale;
  }
  return out;
}
