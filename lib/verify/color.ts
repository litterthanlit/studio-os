import { deltaE, oklabToRgb, rgbToHex, rgbToOklab, type OKLab } from "@/lib/intent/measure/color";

export type RGBA = { r: number; g: number; b: number; a: number };

/** Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`. Anything else (gradients, names, vars) is null. */
export function parseColor(value: string | undefined | null): RGBA | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (v === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (v === "black") return { r: 0, g: 0, b: 0, a: 1 };
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.split("").map((c) => c + c).join("") : hex[1]!;
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const fn = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (fn) {
    const alpha = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? parseFloat(fn[4]) / 100 : parseFloat(fn[4]);
    return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: alpha };
  }
  return null;
}

/** `top` composited over an opaque `bottom`. */
export function composite(top: RGBA, bottom: RGBA): RGBA {
  const a = top.a;
  return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
}

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque color. */
export function relativeLuminance(color: RGBA): number {
  return 0.2126 * channelLuminance(color.r) + 0.7152 * channelLuminance(color.g) + 0.0722 * channelLuminance(color.b);
}

/** WCAG 2.x contrast ratio, 1–21. */
export function contrastRatio(foreground: RGBA, background: RGBA): number {
  const fg = foreground.a < 1 ? composite(foreground, background) : foreground;
  const [hi, lo] = [relativeLuminance(fg), relativeLuminance(background)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export function toHex(color: RGBA): string {
  return rgbToHex([Math.round(color.r), Math.round(color.g), Math.round(color.b)]);
}

export function toOklab(color: RGBA): OKLab {
  return rgbToOklab(color.r, color.g, color.b);
}

export function colorDistance(a: RGBA, b: RGBA): number {
  return deltaE(toOklab(a), toOklab(b));
}

/**
 * The color closest to `color` (OKLab) that reaches `minRatio` on `background`, moving only
 * lightness: hue and chroma stay, so the text keeps its palette character.
 */
export function nudgeLightnessForContrast(color: RGBA, background: RGBA, minRatio: number): RGBA | null {
  const [L, a, b] = toOklab(color);
  const darker = relativeLuminance(background) > 0.18;
  for (let step = 1; step <= 100; step++) {
    const nextL = darker ? L - step * 0.01 : L + step * 0.01;
    if (nextL < 0 || nextL > 1) break;
    const [r, g, bl] = oklabToRgb([nextL, a, b]);
    const candidate = { r, g, b: bl, a: 1 };
    if (contrastRatio(candidate, background) >= minRatio) return candidate;
  }
  return null;
}
