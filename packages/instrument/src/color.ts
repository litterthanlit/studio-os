import type { ColorMove } from "./types";

type Three = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (x: number) => Math.min(1, Math.max(0, x));

function toLch([r, g, b]: Three): Three {
  const [lr, lg, lb] = [r, g, b].map(toLinear);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const q = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, q), Math.atan2(q, a)];
}

function fromLch([light, chroma, hue]: Three): Three {
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** Moves a color by eye: hue turns, and light and chroma scale, without the brightness jumping between hues. */
export function moveColor(rgb: Three, move: Required<ColorMove>): Three {
  if (move.turn === 0 && move.chroma === 1 && move.light === 1) return rgb;
  const [light, chroma, hue] = toLch(rgb);
  const l = clamp(light * move.light);
  const h = hue + (move.turn * Math.PI) / 180;
  // A hue the screen cannot show this vividly loses chroma, not its hue.
  for (let c = chroma * move.chroma; ; c *= 0.96) {
    const out = fromLch([l, c, h]);
    if (c < 0.002 || out.every((x) => x > -0.0005 && x < 1.0005)) return out.map((x) => toGamma(clamp(x))) as Three;
  }
}

export function readColor(value: number | string): { rgb: Three; alpha: string } {
  if (typeof value === "number") return { rgb: [value >> 16, (value >> 8) & 255, value & 255].map((x) => x / 255) as Three, alpha: "" };
  const hex = value.slice(1);
  const pairs = hex.length < 6 ? [...hex].map((c) => c + c) : hex.match(/../g)!;
  return { rgb: pairs.slice(0, 3).map((p) => Number.parseInt(p, 16) / 255) as Three, alpha: pairs[3] ?? "" };
}

export function writeColor(rgb: Three, like: number | string): number | string {
  const bytes = rgb.map((x) => Math.round(clamp(x) * 255));
  if (typeof like === "number") return (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
  return `#${bytes.map((b) => b.toString(16).padStart(2, "0")).join("")}${readColor(like).alpha}`;
}
