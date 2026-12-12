// lib/canvas/safe-svg.ts
// Strict allowlist sanitizer & deterministic serializer for constrained SVG primitives.
// Security invariant: zero <script>, <foreignObject>, <use>, <image>, <style>, <animate>,
// event handlers, url(), javascript:, data:, or external network references can ever pass.

import type { SvgPrimitiveElement, SvgPrimitiveTag } from "./design-node";

export const MAX_SVG_ELEMENTS = 120;
export const MAX_PATH_DATA_LENGTH = 8192;
export const DEFAULT_SVG_VIEWBOX = "0 0 24 24";

const ALLOWED_TAGS = new Set<SvgPrimitiveTag>([
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
]);

const GEOMETRY_ATTRS: Record<SvgPrimitiveTag, ReadonlySet<string>> = {
  path: new Set(["d"]),
  circle: new Set(["cx", "cy", "r"]),
  rect: new Set(["x", "y", "width", "height", "rx", "ry"]),
  line: new Set(["x1", "y1", "x2", "y2"]),
  polyline: new Set(["points"]),
  polygon: new Set(["points"]),
  ellipse: new Set(["cx", "cy", "rx", "ry"]),
};

const PRESENTATION_ATTRS = new Set<string>([
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "fill-rule",
  "clip-rule",
]);

const CAMEL_TO_SVG_ATTR: Record<string, string> = {
  strokeWidth: "stroke-width",
  strokeLinecap: "stroke-linecap",
  strokeLinejoin: "stroke-linejoin",
  strokeDasharray: "stroke-dasharray",
  fillOpacity: "fill-opacity",
  strokeOpacity: "stroke-opacity",
  fillRule: "fill-rule",
  clipRule: "clip-rule",
};

const SVG_TO_JSX_ATTR: Record<string, string> = {
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-dasharray": "strokeDasharray",
  "fill-opacity": "fillOpacity",
  "stroke-opacity": "strokeOpacity",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
};

const VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
const PATH_D_RE = /^[0-9eE.,\s+\-MmLlHhVvCcSsQqTtAaZz]+$/;
const POINTS_RE = /^[0-9.,\s+\-]+$/;
const NUM_OR_PCT_RE = /^-?\d+(?:\.\d+)?%?$/;
const DASHARRAY_RE = /^[0-9.,\s]+$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.,%\s/+deg-]+\)$/i;
const NAMED_COLOR_RE = /^[a-zA-Z]{3,20}$/;
const LINECAP_VALUES = new Set(["butt", "round", "square"]);
const LINEJOIN_VALUES = new Set(["miter", "round", "bevel"]);
const FILLRULE_VALUES = new Set(["nonzero", "evenodd"]);
const FORBIDDEN_VALUE_RE = /(?:url\s*\(|javascript:|data:|expression\s*\(|https?:|\/\/|[<>;"'])/i;

export function sanitizeSvgViewBox(raw: unknown, fallback = DEFAULT_SVG_VIEWBOX): string {
  if (typeof raw !== "string") return fallback;
  const normalized = raw.trim().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!VIEWBOX_RE.test(normalized)) return fallback;
  const parts = normalized.split(" ").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return fallback;
  if (parts[2]! <= 0 || parts[3]! <= 0) return fallback;
  return parts.join(" ");
}

function sanitizeColorValue(raw: string): string | null {
  const v = raw.trim();
  if (!v || FORBIDDEN_VALUE_RE.test(v)) return null;
  if (v === "none" || v === "currentColor" || v === "transparent") return v;
  if (HEX_COLOR_RE.test(v) || FUNC_COLOR_RE.test(v) || NAMED_COLOR_RE.test(v)) return v;
  return null;
}

function sanitizeAttrValue(attr: string, raw: unknown): string | number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  const v = raw.trim();
  if (!v || FORBIDDEN_VALUE_RE.test(v)) return null;

  if (attr === "d") {
    if (v.length > MAX_PATH_DATA_LENGTH || !PATH_D_RE.test(v)) return null;
    return v;
  }
  if (attr === "points") {
    if (v.length > MAX_PATH_DATA_LENGTH || !POINTS_RE.test(v)) return null;
    return v;
  }
  if (attr === "fill" || attr === "stroke") {
    return sanitizeColorValue(v);
  }
  if (attr === "stroke-linecap") {
    return LINECAP_VALUES.has(v) ? v : null;
  }
  if (attr === "stroke-linejoin") {
    return LINEJOIN_VALUES.has(v) ? v : null;
  }
  if (attr === "fill-rule" || attr === "clip-rule") {
    return FILLRULE_VALUES.has(v) ? v : null;
  }
  if (attr === "stroke-dasharray") {
    return v === "none" || DASHARRAY_RE.test(v) ? v : null;
  }
  if (NUM_OR_PCT_RE.test(v)) {
    return v.endsWith("%") ? v : Number(v);
  }
  return null;
}

export function sanitizeSvgElements(raw: unknown): SvgPrimitiveElement[] {
  if (!Array.isArray(raw)) return [];
  const out: SvgPrimitiveElement[] = [];

  for (const item of raw) {
    if (out.length >= MAX_SVG_ELEMENTS) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const tag = typeof rec.tag === "string" ? (rec.tag.toLowerCase() as SvgPrimitiveTag) : null;
    if (!tag || !ALLOWED_TAGS.has(tag)) continue;

    const rawAttrs = rec.attrs && typeof rec.attrs === "object" ? (rec.attrs as Record<string, unknown>) : {};
    const allowedGeom = GEOMETRY_ATTRS[tag];
    const cleanAttrs: Record<string, string | number> = {};

    for (const [rawKey, rawVal] of Object.entries(rawAttrs)) {
      const key = CAMEL_TO_SVG_ATTR[rawKey] ?? rawKey.toLowerCase();
      if (!allowedGeom.has(key) && !PRESENTATION_ATTRS.has(key)) continue;
      const cleanVal = sanitizeAttrValue(key, rawVal);
      if (cleanVal !== null) {
        cleanAttrs[key] = cleanVal;
      }
    }

    if (Object.keys(cleanAttrs).length === 0) continue;
    out.push({ tag, attrs: cleanAttrs });
  }

  return out;
}

/**
 * Parse a simple inline `<svg ...>...</svg>` string into strictly sanitized `viewBox` + `elements`.
 * Any disallowed tag (`<script>`, `<foreignObject>`, `<use>`, `<image>`, `<style>`, etc.) or
 * disallowed attribute (`onload`, `onclick`, `href`, `style`, `url(...)`) is silently dropped.
 */
export function parseSafeSvgMarkup(raw: unknown): {
  viewBox: string;
  elements: SvgPrimitiveElement[];
} {
  if (typeof raw !== "string" || !raw.trim()) {
    return { viewBox: DEFAULT_SVG_VIEWBOX, elements: [] };
  }

  // Strip comments and dangerous container blocks before scanning tags.
  const stripped = raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\s*(script|style|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");

  const vbMatch = /<\s*svg\b[^>]*\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(stripped);
  const viewBox = sanitizeSvgViewBox(vbMatch?.[1] ?? vbMatch?.[2]);

  const rawElements: Array<{ tag: string; attrs: Record<string, string> }> = [];
  const tagRe = /<\s*(path|circle|rect|line|polyline|polygon|ellipse)\b([^>]*)\/?\s*>/gi;
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(stripped)) !== null) {
    if (rawElements.length >= MAX_SVG_ELEMENTS) break;
    const tag = m[1]!.toLowerCase();
    const attrStr = m[2] ?? "";
    const attrs: Record<string, string> = {};
    let am: RegExpExecArray | null;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1]!] = am[2] ?? am[3] ?? "";
    }
    rawElements.push({ tag, attrs });
  }

  return { viewBox, elements: sanitizeSvgElements(rawElements) };
}

function escapeXmlAttr(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Convert a sanitized element's attrs to React/JSX camelCase props (for Canvas & TSX export). */
export function svgAttrsToReactProps(attrs: Record<string, string | number>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(attrs)) {
    out[SVG_TO_JSX_ATTR[k] ?? k] = v;
  }
  return out;
}

export type SvgRenderDefaults = {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: "butt" | "round" | "square";
  strokeLinejoin?: "miter" | "round" | "bevel";
  width?: string | number;
  height?: string | number;
  preserveAspectRatio?: string;
};

/** Render sanitized SVG primitive elements to deterministic inner HTML markup. */
export function svgElementsToInnerHtml(elements: SvgPrimitiveElement[]): string {
  return elements
    .map((el) => {
      const attrs = Object.entries(el.attrs)
        .map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`)
        .join(" ");
      return `<${el.tag}${attrs ? ` ${attrs}` : ""} />`;
    })
    .join("");
}

/** Render a full deterministic `<svg>` HTML element from sanitized viewBox + elements. */
export function svgToHtml(
  viewBox: string,
  elements: SvgPrimitiveElement[],
  defaults: SvgRenderDefaults,
  extraAttrs = "",
): string {
  const safeVb = sanitizeSvgViewBox(viewBox);
  const svgAttrs: string[] = [
    `xmlns="http://www.w3.org/2000/svg"`,
    `viewBox="${escapeXmlAttr(safeVb)}"`,
  ];
  if (defaults.width != null) svgAttrs.push(`width="${escapeXmlAttr(defaults.width)}"`);
  if (defaults.height != null) svgAttrs.push(`height="${escapeXmlAttr(defaults.height)}"`);
  if (defaults.fill != null) svgAttrs.push(`fill="${escapeXmlAttr(defaults.fill)}"`);
  if (defaults.stroke != null) svgAttrs.push(`stroke="${escapeXmlAttr(defaults.stroke)}"`);
  if (defaults.strokeWidth != null) svgAttrs.push(`stroke-width="${escapeXmlAttr(defaults.strokeWidth)}"`);
  if (defaults.strokeLinecap != null) svgAttrs.push(`stroke-linecap="${escapeXmlAttr(defaults.strokeLinecap)}"`);
  if (defaults.strokeLinejoin != null) svgAttrs.push(`stroke-linejoin="${escapeXmlAttr(defaults.strokeLinejoin)}"`);
  if (defaults.preserveAspectRatio) svgAttrs.push(`preserveAspectRatio="${escapeXmlAttr(defaults.preserveAspectRatio)}"`);
  return `<svg ${svgAttrs.join(" ")}${extraAttrs}>${svgElementsToInnerHtml(elements)}</svg>`;
}

/** Render sanitized SVG primitive elements to indented JSX lines (for React + Tailwind export). */
export function svgElementsToJsxLines(elements: SvgPrimitiveElement[], pad: string): string[] {
  return elements.map((el) => {
    const reactProps = svgAttrsToReactProps(el.attrs);
    const attrs = Object.entries(reactProps)
      .map(([k, v]) => (typeof v === "number" ? `${k}={${v}}` : `${k}=${JSON.stringify(v)}`))
      .join(" ");
    return `${pad}<${el.tag}${attrs ? ` ${attrs}` : ""} />`;
  });
}
