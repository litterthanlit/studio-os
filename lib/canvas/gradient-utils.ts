// lib/canvas/gradient-utils.ts
// Pure gradient helpers — zero React/DOM dependencies.
// Shared across canvas rendering, HTML/TSX export, and the unified Paint Picker.

import type { GradientStop, GradientValue } from "./design-node";

type RgbaColor = { r: number; g: number; b: number; a: number };

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_RE =
  /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i;

const NAMED_COLORS: Record<string, RgbaColor> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function toHexByte(n: number): string {
  return Math.round(clamp(n, 0, 255))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

function parseColorRgba(value: string | undefined | null): RgbaColor | null {
  if (!value) return null;
  const raw = value.trim();
  const named = NAMED_COLORS[raw.toLowerCase()];
  if (named) return { ...named };

  const hexMatch = HEX_RE.exec(raw);
  if (hexMatch) {
    let digits = hexMatch[1];
    if (digits.length <= 4) {
      digits = digits
        .split("")
        .map((c) => c + c)
        .join("");
    }
    const r = parseInt(digits.slice(0, 2), 16);
    const g = parseInt(digits.slice(2, 4), 16);
    const b = parseInt(digits.slice(4, 6), 16);
    const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a: clamp(a, 0, 1) };
  }

  const rgbMatch = RGB_RE.exec(raw);
  if (rgbMatch) {
    return {
      r: clamp(Number(rgbMatch[1]), 0, 255),
      g: clamp(Number(rgbMatch[2]), 0, 255),
      b: clamp(Number(rgbMatch[3]), 0, 255),
      a: rgbMatch[4] === undefined ? 1 : clamp(Number(rgbMatch[4]), 0, 1),
    };
  }

  return null;
}

function formatColorRgba(r: number, g: number, b: number, a: number): string {
  const cr = Math.round(clamp(r, 0, 255));
  const cg = Math.round(clamp(g, 0, 255));
  const cb = Math.round(clamp(b, 0, 255));
  const ca = Math.round(clamp(a, 0, 1) * 100) / 100;
  if (ca >= 1) {
    return `#${toHexByte(cr)}${toHexByte(cg)}${toHexByte(cb)}`;
  }
  return `rgba(${cr}, ${cg}, ${cb}, ${ca})`;
}

const MAX_GRADIENT_COLOR_LEN = 128;
const GRADIENT_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UNSAFE_GRADIENT_COLOR_RE =
  /(?:["'`;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|javascript:|data:)/i;
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SAFE_FUNC_COLOR_RE =
  /^(?:rgba?|hsla?|oklch|oklab|lch|lab)\(\s*[0-9a-zA-Z.%+\-\s,/]+\s*\)$/i;
const SAFE_NAMED_COLOR_RE = /^[a-zA-Z]{3,24}$/;

function hasBalancedParens(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Strict CSS color allowlist for gradient stops.
 * Permits hex, rgb/rgba, hsl/hsla, oklch/oklab/lch/lab, and CSS named colors (including `transparent`).
 * Rejects control chars, quotes, `;`, `{`, `}`, `<`, `>`, `\`, `/*`, `url(`, `expression(`,
 * `javascript:`, `data:`, and unbalanced parentheses.
 */
export function isSafeGradientColor(raw: string): boolean {
  if (typeof raw !== "string") return false;
  if (GRADIENT_CONTROL_CHAR_RE.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_GRADIENT_COLOR_LEN) return false;
  if (UNSAFE_GRADIENT_COLOR_RE.test(trimmed)) return false;
  if (!hasBalancedParens(trimmed)) return false;
  return (
    SAFE_HEX_COLOR_RE.test(trimmed) ||
    SAFE_FUNC_COLOR_RE.test(trimmed) ||
    SAFE_NAMED_COLOR_RE.test(trimmed)
  );
}

function sortStopsByPosition(stops: readonly GradientStop[]): GradientStop[] {
  return [...stops].sort((a, b) => a.position - b.position);
}

function formatStopsList(stops: readonly GradientStop[]): string {
  return sortStopsByPosition(stops)
    .map((stop) => {
      const pos = Math.round(clamp(Number.isFinite(stop.position) ? stop.position : 0, 0, 100) * 100) / 100;
      const safeColor = isSafeGradientColor(stop.color) ? stop.color.trim() : "#000000";
      return `${safeColor} ${pos}%`;
    })
    .join(", ");
}

/**
 * Emits a standards-compliant CSS gradient string for linear, radial, and conic gradients.
 * Sorts stops by position so dragging stops past one another always renders valid CSS.
 */
export function gradientToCss(g: GradientValue): string {
  if (!g || !Array.isArray(g.stops) || g.stops.length < 2) return "";

  const stops = formatStopsList(g.stops);
  const interp = g.interpolation === "oklch" ? " in oklch shorter hue" : "";

  if (g.type === "linear") {
    const angle = typeof g.angle === "number" && Number.isFinite(g.angle) ? g.angle : 180;
    return `linear-gradient(${angle}deg${interp}, ${stops})`;
  }

  if (g.type === "radial") {
    const cx = typeof g.position?.x === "number" && Number.isFinite(g.position.x) ? clamp(g.position.x, 0, 100) : 50;
    const cy = typeof g.position?.y === "number" && Number.isFinite(g.position.y) ? clamp(g.position.y, 0, 100) : 50;
    return `radial-gradient(circle at ${cx}% ${cy}%${interp}, ${stops})`;
  }

  if (g.type === "conic") {
    const angle = typeof g.angle === "number" && Number.isFinite(g.angle) ? g.angle : 0;
    const cx = typeof g.position?.x === "number" && Number.isFinite(g.position.x) ? clamp(g.position.x, 0, 100) : 50;
    const cy = typeof g.position?.y === "number" && Number.isFinite(g.position.y) ? clamp(g.position.y, 0, 100) : 50;
    return `conic-gradient(from ${angle}deg at ${cx}% ${cy}%${interp}, ${stops})`;
  }

  return "";
}

/**
 * Always renders a left-to-right linear preview bar sorted by stop position,
 * used as the interactive stop ramp background in the Paint Picker and GradientEditor.
 */
export function gradientRampCss(
  stops: readonly GradientStop[],
  interpolation?: "srgb" | "oklch",
): string {
  const safeStops =
    stops.length >= 2
      ? stops
      : [
          { color: "#000000", position: 0 },
          { color: "#FFFFFF", position: 100 },
        ];
  const interp = interpolation === "oklch" ? " in oklch shorter hue" : "";
  return `linear-gradient(90deg${interp}, ${formatStopsList(safeStops)})`;
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(c: number): number {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function rgbaToOklch(c: RgbaColor): { L: number; C: number; H: number | null } {
  const lr = srgbChannelToLinear(c.r / 255);
  const lg = srgbChannelToLinear(c.g / 255);
  const lb = srgbChannelToLinear(c.b / 255);

  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, b);
  // Achromatic colors have a powerless/missing hue in CSS Color 4 so the other endpoint's hue carries forward.
  const H = C < 1e-6 ? null : (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;
  return { L, C, H };
}

function oklchToSrgb(L: number, C: number, H: number): [number, number, number] {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [
    linearChannelToSrgb(lr) * 255,
    linearChannelToSrgb(lg) * 255,
    linearChannelToSrgb(lb) * 255,
  ];
}

/**
 * Computes the CSS-matching interpolated color at `position` (0-100) between
 * neighboring stops using premultiplied alpha in either sRGB or OKLCh shorter-hue
 * space so clicking anywhere on the ramp inserts a seamless stop.
 */
export function interpolateStopColorAt(
  stops: readonly GradientStop[],
  position: number,
  interpolation: "srgb" | "oklch" = "srgb",
): string {
  if (!stops || stops.length === 0) return "#808080";
  const pos = clamp(Number.isFinite(position) ? position : 50, 0, 100);
  const sorted = sortStopsByPosition(stops);

  if (pos <= sorted[0].position) return sorted[0].color;
  if (pos >= sorted[sorted.length - 1].position) return sorted[sorted.length - 1].color;

  let left = sorted[0];
  let right = sorted[sorted.length - 1];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sorted[i].position <= pos && pos <= sorted[i + 1].position) {
      left = sorted[i];
      right = sorted[i + 1];
      break;
    }
  }

  const span = right.position - left.position;
  const t = span <= 0 ? 0 : (pos - left.position) / span;
  const c1 = parseColorRgba(left.color);
  const c2 = parseColorRgba(right.color);
  if (!c1 || !c2) {
    return t < 0.5 ? left.color : right.color;
  }

  const alpha = c1.a + (c2.a - c1.a) * t;

  if (interpolation === "oklch") {
    const lch1 = rgbaToOklch(c1);
    const lch2 = rgbaToOklch(c2);

    const L =
      alpha <= 1e-6
        ? lch1.L + (lch2.L - lch1.L) * t
        : (lch1.L * c1.a * (1 - t) + lch2.L * c2.a * t) / alpha;
    const C =
      alpha <= 1e-6
        ? lch1.C + (lch2.C - lch1.C) * t
        : (lch1.C * c1.a * (1 - t) + lch2.C * c2.a * t) / alpha;

    let H: number;
    if (lch1.H === null && lch2.H === null) {
      H = 0;
    } else if (lch1.H === null) {
      H = lch2.H!;
    } else if (lch2.H === null) {
      H = lch1.H;
    } else {
      let diff = lch2.H - lch1.H;
      if (diff > 180) diff -= 360;
      else if (diff < -180) diff += 360;
      H = ((lch1.H + diff * t) % 360 + 360) % 360;
    }

    const [r, g, b] = oklchToSrgb(L, C, H);
    return formatColorRgba(r, g, b, alpha);
  }

  // Premultiplied sRGB interpolation matching CSS Images 3/4.
  if (alpha <= 1e-6) {
    return formatColorRgba(
      c1.r + (c2.r - c1.r) * t,
      c1.g + (c2.g - c1.g) * t,
      c1.b + (c2.b - c1.b) * t,
      0,
    );
  }

  const w1 = c1.a * (1 - t);
  const w2 = c2.a * t;
  return formatColorRgba(
    (c1.r * w1 + c2.r * w2) / alpha,
    (c1.g * w1 + c2.g * w2) / alpha,
    (c1.b * w1 + c2.b * w2) / alpha,
    alpha,
  );
}

/** Mirrors all stop positions (100 - pos) and reverses stop order cleanly. */
export function flipGradientStops(gradient: GradientValue): GradientValue {
  const mirrored = [...gradient.stops]
    .reverse()
    .map((stop) => ({
      ...stop,
      position: Math.round(clamp(100 - stop.position, 0, 100)),
    }));
  return {
    ...gradient,
    stops: mirrored,
  };
}

/** Increments gradient angle by `deltaDeg` (default 90) modulo 360. */
export function rotateGradientAngle(
  gradient: GradientValue,
  deltaDeg = 90,
): GradientValue {
  const base =
    typeof gradient.angle === "number" && Number.isFinite(gradient.angle)
      ? gradient.angle
      : gradient.type === "conic"
        ? 0
        : 180;
  const nextAngle = (((base + deltaDeg) % 360) + 360) % 360;
  return {
    ...gradient,
    angle: nextAngle,
  };
}

/** Short human summary label for the inspector Fill row. */
export function formatGradientSummary(g: GradientValue): string {
  if (g.type === "radial") return "Radial";
  if (g.type === "conic") {
    const angle = typeof g.angle === "number" && Number.isFinite(g.angle) ? Math.round(g.angle) : 0;
    return `Conic ${angle}°`;
  }
  const angle = typeof g.angle === "number" && Number.isFinite(g.angle) ? Math.round(g.angle) : 180;
  return `Linear ${angle}°`;
}

/**
 * Builds a clean 2-stop linear gradient (180deg) from an existing solid base color
 * (preserving non-empty color strings as stop 0) paired with a balanced companion stop.
 */
export function createDefaultGradientFromColor(baseColor?: string): GradientValue {
  const trimmed = baseColor?.trim();
  const isBlank =
    !trimmed || trimmed.toLowerCase() === "transparent" || trimmed.toLowerCase() === "none";
  const startColor = isBlank ? "#4B57DB" : trimmed;

  const parsed = parseColorRgba(startColor);
  let endColor = "#FFFFFF";
  if (isBlank) {
    endColor = "#8B5CF6";
  } else if (parsed) {
    const luma = (0.299 * parsed.r + 0.587 * parsed.g + 0.114 * parsed.b) / 255;
    if (luma > 0.72) {
      // Light base -> subtle cool slate step down so the gradient is immediately legible
      endColor = formatColorRgba(
        parsed.r * 0.84 + 24 * 0.16,
        parsed.g * 0.84 + 24 * 0.16,
        parsed.b * 0.86 + 32 * 0.14,
        parsed.a,
      );
    } else {
      // Mid/dark base -> lift cleanly toward light neutral
      endColor = formatColorRgba(
        parsed.r + (255 - parsed.r) * 0.42,
        parsed.g + (255 - parsed.g) * 0.42,
        parsed.b + (255 - parsed.b) * 0.42,
        parsed.a,
      );
    }
  }

  return {
    type: "linear",
    angle: 180,
    interpolation: "srgb",
    stops: [
      { color: startColor, position: 0 },
      { color: endColor, position: 100 },
    ],
  };
}

/** Curated Studio OS gradient presets — restrained, clean, commercially sharp. */
export const GRADIENT_PRESETS: Array<{ name: string; gradient: GradientValue }> = [
  {
    name: "Indigo Glow",
    gradient: {
      type: "linear",
      angle: 135,
      interpolation: "oklch",
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#7C3AED", position: 100 },
      ],
    },
  },
  {
    name: "Slate Mist",
    gradient: {
      type: "linear",
      angle: 180,
      interpolation: "srgb",
      stops: [
        { color: "#F8FAFC", position: 0 },
        { color: "#CBD5E1", position: 100 },
      ],
    },
  },
  {
    name: "Obsidian",
    gradient: {
      type: "linear",
      angle: 160,
      interpolation: "srgb",
      stops: [
        { color: "#18181B", position: 0 },
        { color: "#3F3F46", position: 100 },
      ],
    },
  },
  {
    name: "Warm Paper",
    gradient: {
      type: "linear",
      angle: 180,
      interpolation: "srgb",
      stops: [
        { color: "#FAFAF8", position: 0 },
        { color: "#E7E5E0", position: 100 },
      ],
    },
  },
  {
    name: "Dusk Violet",
    gradient: {
      type: "radial",
      position: { x: 30, y: 25 },
      interpolation: "oklch",
      stops: [
        { color: "#6366F1", position: 0 },
        { color: "#1E1B4B", position: 100 },
      ],
    },
  },
  {
    name: "Aurora",
    gradient: {
      type: "conic",
      angle: 45,
      position: { x: 50, y: 50 },
      interpolation: "oklch",
      stops: [
        { color: "#4B57DB", position: 0 },
        { color: "#0EA5E9", position: 50 },
        { color: "#4B57DB", position: 100 },
      ],
    },
  },
];
