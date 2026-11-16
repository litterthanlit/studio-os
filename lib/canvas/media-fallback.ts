// lib/canvas/media-fallback.ts
// What a design shows when a photo cannot be resolved: a deliberate surface
// instead of an empty src (broken image, or white text left on white).
// Benchmark v2: CR-1's hero image was broken; export preflight kept reporting
// "missing image sources".

import type { DesignNode, GradientValue } from "./design-node";
import { contrastRatio, nudgeLightnessForContrast, parseColor, relativeLuminance, toHex, type RGBA } from "@/lib/verify/color";

const MIN_TEXT_CONTRAST = 4.5;
const NEUTRAL_ACCENT: RGBA = { r: 120, g: 112, b: 100, a: 1 };

function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return { r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t), a: 1 };
}

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
const INK: RGBA = { r: 24, g: 24, b: 27, a: 1 };

/** The design's accent: the first solid button background, else a warm neutral. */
export function treeAccent(tree: DesignNode): RGBA {
  let accent: RGBA | null = null;
  const visit = (node: DesignNode) => {
    if (accent) return;
    if (node.type === "button") {
      const color = parseColor(node.style?.background);
      if (color && color.a > 0.5) accent = { ...color, a: 1 };
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return accent ?? NEUTRAL_ACCENT;
}

/** Two stops of a surface tinted by the accent: light (for dark text) or dark (for light text). */
export function fallbackStops(tone: "light" | "dark", accent: RGBA): [RGBA, RGBA] {
  return tone === "light" ? [mix(WHITE, accent, 0.1), mix(WHITE, accent, 0.22)] : [mix(INK, accent, 0.18), mix(INK, accent, 0.38)];
}

/** An SVG data URI for an image node whose photo could not be resolved (works on canvas and in exports). */
export function fallbackImageSrc(accent: RGBA, label?: string): string {
  const [from, to] = fallbackStops("light", accent);
  const title = (label ?? "").replace(/[<>&"]/g, "").slice(0, 80);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">` +
    (title ? `<title>${title}</title>` : "") +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${toHex(from)}"/><stop offset="1" stop-color="${toHex(to)}"/></linearGradient></defs>` +
    `<rect width="1600" height="1000" fill="url(#g)"/>` +
    `<circle cx="1180" cy="380" r="260" fill="${toHex(to)}" opacity="0.55"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** True for a src that a fallback produced. */
export function isFallbackSrc(src: string | undefined): boolean {
  return Boolean(src?.startsWith("data:image/svg+xml"));
}

type TextColor = { node: DesignNode; color: RGBA | null };

/** Text with words under `frame`, with the color each inherits (null when nothing sets one). */
function textColorsUnder(frame: DesignNode): TextColor[] {
  const out: TextColor[] = [];
  const visit = (node: DesignNode, inherited: RGBA | null) => {
    const own = parseColor(node.style?.foreground);
    const color = own && own.a > 0 ? own : inherited;
    if ((node.type === "text" || node.type === "button") && (node.content?.text ?? "").trim()) {
      // A button's label sits on its own background when it has one.
      if (node.type === "text" || !parseColor(node.style?.background)) out.push({ node, color });
    }
    // Children with their own opaque surface are not on the cover.
    for (const child of node.children ?? []) {
      const surface = parseColor(child.style?.background);
      if (surface && surface.a > 0.9) continue;
      visit(child, color);
    }
  };
  visit(frame, null);
  return out;
}

/**
 * Replaces an unresolved cover image on `frame` with a gradient that its text can be read on:
 * dark when the text on it is light, light otherwise. Text that still misses 4.5:1 is nudged.
 * Mutates `frame` (the resolver works on its own tree).
 */
export function applyCoverFallback(frame: DesignNode, accent: RGBA): void {
  delete frame.style.coverImage;
  const texts = textColorsUnder(frame);
  const known = texts.flatMap((entry) => (entry.color ? [entry.color] : []));
  const lightText = known.filter((color) => relativeLuminance(color) > 0.4).length;
  const tone: "light" | "dark" = known.length > 0 && lightText * 2 >= known.length ? "dark" : "light";
  const [from, to] = fallbackStops(tone, accent);
  const gradient: GradientValue = {
    type: "linear",
    angle: 135,
    stops: [
      { color: toHex(from), position: 0 },
      { color: toHex(to), position: 100 },
    ],
  };
  frame.style.gradient = gradient;
  frame.style.background = toHex(mix(from, to, 0.5));
  // The scrim existed for a photo; on a flat surface it only muddies the color.
  frame.style.scrimEnabled = false;

  // Check against the lighter stop for light text and the darker stop for dark text (worst case).
  const worst = (color: RGBA) => (relativeLuminance(color) > 0.4 ? (relativeLuminance(from) > relativeLuminance(to) ? from : to) : relativeLuminance(from) < relativeLuminance(to) ? from : to);
  for (const entry of texts) {
    const color = entry.color ?? (tone === "dark" ? WHITE : INK);
    const surface = worst(color);
    if (contrastRatio(color, surface) >= MIN_TEXT_CONTRAST) {
      if (!entry.color) entry.node.style.foreground = toHex(color);
      continue;
    }
    const nudged = nudgeLightnessForContrast(color, surface, MIN_TEXT_CONTRAST) ?? (tone === "dark" ? WHITE : INK);
    entry.node.style.foreground = toHex(nudged);
  }
}
