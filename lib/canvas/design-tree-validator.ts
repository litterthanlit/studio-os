// lib/canvas/design-tree-validator.ts
// Validates and normalizes AI-generated DesignNode JSON.
// Structural validation, ID deduplication, grid constraint enforcement.

import type { DesignInputState, DesignInputType, DesignNode, DesignNodeStyle, EffectEntry } from "./design-node";
import { sanitizeMotionValue, sanitizeTransitionValue } from "./design-motion";
import { normalizeIconName, resolveIconName } from "./icon-registry";
import { sanitizeVectorDocumentData } from "./pen-path";
import { isSafeGradientColor } from "./gradient-utils";
import { hasRichFormatting, sanitizeTextSpans, spansToPlainText } from "./rich-text";
import { parseSafeSvgMarkup, sanitizeSvgElements, sanitizeSvgViewBox } from "./safe-svg";
import { sanitizeShaderFillValue } from "./shader-utils";
import { sanitizeTokenBindings } from "./design-variables";
import {
  INTERACTION_STATES,
  INTERACTION_STATE_STYLE_KEYS,
  isNonEmptyStateOverride,
  isSafeOutlineColor,
  sanitizeInteractionStateOverride,
  sanitizeInteractionStates,
  type InteractionStatesMap,
} from "./interaction-states";
import { sanitizeNodeConstraints } from "./constraints";

const VALID_TYPES: Set<string> = new Set([
  "frame",
  "text",
  "image",
  "button",
  "divider",
  "icon",
  "input",
  "svg",
]);

const VALID_INPUT_TYPES = new Set<DesignInputType>(["text", "search", "email", "password", "select", "toggle"]);
const VALID_INPUT_STATES = new Set<DesignInputState>(["default", "focus", "error", "disabled"]);

const VALID_BREAKPOINTS = new Set<string>(["desktop", "mobile"]);

const UNSAFE_CSS_VALUE = /(?:;|url\(|expression\(|javascript:|\{|\})/i;

/**
 * Split a CSS grid track list on top-level whitespace while respecting balanced parentheses
 * (e.g. `"240px minmax(0, 1fr)"` → `["240px", "minmax(0, 1fr)"]`).
 * Returns `null` if parentheses are unbalanced.
 */
export function splitGridTracks(template: string): string[] | null {
  const tracks: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return null;
      current += ch;
    } else if (depth === 0 && /\s/.test(ch)) {
      if (current.length > 0) {
        tracks.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (depth !== 0) return null;
  if (current.length > 0) tracks.push(current);
  return tracks;
}

const VALID_SIMPLE_TRACK = /^(?:\d+(?:\.\d+)?(?:fr|px|%|rem|em|vw|vh)|0|auto|min-content|max-content|fit-content\(\s*\d+(?:\.\d+)?(?:px|%|rem|em|vw|vh)\s*\))$/;

function isValidSingleGridTrack(track: string): boolean {
  const t = track.trim();
  if (!t || UNSAFE_CSS_VALUE.test(t)) return false;
  if (VALID_SIMPLE_TRACK.test(t)) return true;

  const minmaxMatch = t.match(/^minmax\((.+)\)$/);
  if (minmaxMatch) {
    const body = minmaxMatch[1]!;
    let depth = 0;
    let commaIndex = -1;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i]!;
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth < 0) return false;
      } else if (ch === "," && depth === 0) {
        if (commaIndex !== -1) return false;
        commaIndex = i;
      }
    }
    if (depth !== 0 || commaIndex === -1) return false;
    const minPart = body.slice(0, commaIndex).trim();
    const maxPart = body.slice(commaIndex + 1).trim();
    return VALID_SIMPLE_TRACK.test(minPart) && VALID_SIMPLE_TRACK.test(maxPart);
  }

  return false;
}

/**
 * Expanded grid validation — accepts valid CSS grid notation.
 * Allows: fr, px, %, auto, repeat(), minmax(), auto-fit, auto-fill.
 * Rejects: nonsense strings, script/CSS injection, > 12 columns.
 */
export function isValidGrid(template: string): boolean {
  const t = template.trim();
  if (t.length === 0 || t.length > 200 || UNSAFE_CSS_VALUE.test(t)) return false;

  const parts = splitGridTracks(t);
  if (!parts || parts.length === 0 || parts.length > 12) return false;

  let totalColumns = 0;
  for (const part of parts) {
    const repeatMatch = part.match(/^repeat\(\s*(auto-fill|auto-fit|\d+)\s*,\s*(.+)\)$/);
    if (repeatMatch) {
      const countToken = repeatMatch[1]!;
      const innerStr = repeatMatch[2]!.trim();
      const innerTracks = splitGridTracks(innerStr);
      if (!innerTracks || innerTracks.length === 0) return false;
      if (!innerTracks.every(isValidSingleGridTrack)) return false;
      if (countToken === "auto-fill" || countToken === "auto-fit") {
        totalColumns += innerTracks.length;
      } else {
        const count = parseInt(countToken, 10);
        if (!Number.isFinite(count) || count < 1 || count > 12) return false;
        totalColumns += count * innerTracks.length;
      }
    } else if (isValidSingleGridTrack(part)) {
      totalColumns += 1;
    } else {
      return false;
    }
  }

  return totalColumns >= 1 && totalColumns <= 12;
}

/** Normalize shorthand grids: "1fr 1fr" → "repeat(2, 1fr)" */
function normalizeGrid(template: string): string {
  const t = template.trim();
  const parts = splitGridTracks(t);
  if (parts && parts.every((p) => p === "1fr") && parts.length >= 2 && parts.length <= 12) {
    return `repeat(${parts.length}, 1fr)`;
  }
  return t;
}

function parseNonNegativePx(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) return null;
  const parsed = parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parsePaddingShorthand(
  raw: unknown,
): { top: number; right: number; bottom: number; left: number } | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return { top: raw, right: raw, bottom: raw, left: raw };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 1 || tokens.length > 4) return null;
    const values: number[] = [];
    for (const token of tokens) {
      const num = parseNonNegativePx(token);
      if (num === null) return null;
      values.push(num);
    }
    if (values.length === 1) {
      const v = values[0]!;
      return { top: v, right: v, bottom: v, left: v };
    }
    if (values.length === 2) {
      return { top: values[0]!, right: values[1]!, bottom: values[0]!, left: values[1]! };
    }
    if (values.length === 3) {
      return { top: values[0]!, right: values[1]!, bottom: values[2]!, left: values[1]! };
    }
    return { top: values[0]!, right: values[1]!, bottom: values[2]!, left: values[3]! };
  }
  return null;
}

let idCounter = 0;
function ensureUniqueId(prefix: string): string {
  idCounter++;
  return `${prefix}-v6${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function isValidNode(node: unknown): node is Record<string, unknown> {
  if (!node || typeof node !== "object") return false;
  const n = node as Record<string, unknown>;
  if (typeof n.type !== "string" || !VALID_TYPES.has(n.type)) return false;
  if (typeof n.id !== "string" || n.id.length === 0) return false;
  if (typeof n.name !== "string") return false;
  return true;
}

function sanitizeEffects(rawEffects: unknown): EffectEntry[] | undefined {
  if (!Array.isArray(rawEffects)) return undefined;
  const sanitized: EffectEntry[] = rawEffects.flatMap((entry): EffectEntry[] => {
    if (!entry || typeof entry !== "object") return [];
    const effect = entry as Record<string, unknown>;
    const type = effect.type;
    const id = typeof effect.id === "string" && effect.id.length > 0 ? effect.id : ensureUniqueId("fx");
    const enabled = typeof effect.enabled === "boolean" ? effect.enabled : true;

    if (type === "dropShadow" || type === "innerShadow") {
      const safeColor =
        typeof effect.color === "string" &&
        effect.color.trim().length > 0 &&
        !UNSAFE_CSS_VALUE.test(effect.color)
          ? effect.color.trim()
          : "rgba(0,0,0,0.15)";
      return [{
        id,
        type,
        enabled,
        x: Number(effect.x ?? 0),
        y: Number(effect.y ?? 0),
        blur: Math.max(0, Number(effect.blur ?? 0)),
        spread: Number(effect.spread ?? 0),
        color: safeColor,
      }];
    }

    if (type === "layerBlur" || type === "backgroundBlur") {
      return [{
        id,
        type,
        enabled,
        radius: Math.max(0, Number(effect.radius ?? 0)),
      }];
    }

    return [];
  });

  return sanitized.length > 0 ? sanitized : undefined;
}

function normalizePaddingValue(
  rawPadding: unknown,
  nodeName?: string,
): { top?: number; right?: number; bottom?: number; left?: number } | undefined {
  if (typeof rawPadding === "number" || typeof rawPadding === "string") {
    const parsed = parsePaddingShorthand(rawPadding);
    if (parsed) return parsed;
    if (nodeName) {
      console.warn(`[VALIDATOR] Stripped padding: "${String(rawPadding)}" from node ${nodeName}`);
    }
    return undefined;
  }
  if (rawPadding && typeof rawPadding === "object" && !Array.isArray(rawPadding)) {
    const rawPad = rawPadding as Record<string, unknown>;
    const cleanPad: { top?: number; right?: number; bottom?: number; left?: number } = {};
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const val = rawPad[side];
      if (typeof val === "number") {
        if (Number.isFinite(val)) {
          cleanPad[side] = Math.max(0, val);
        }
      } else if (typeof val === "string") {
        const num = parseNonNegativePx(val);
        if (num !== null) {
          cleanPad[side] = num;
        }
      }
    }
    return Object.keys(cleanPad).length > 0 ? cleanPad : undefined;
  }
  return undefined;
}

/** Null carries an intentional clear on overrides and survives JSON persistence. */
function sanitizeMotionFields(style: { motion?: unknown; transition?: unknown }, isOverride = false): void {
  const fields = { motion: sanitizeMotionValue, transition: sanitizeTransitionValue } as const;
  for (const key of ["motion", "transition"] as const) {
    if (!(key in style) || (isOverride && style[key] === null)) continue;
    const value = fields[key](style[key]);
    if (value === undefined) delete style[key];
    else style[key] = value;
  }
}

function sanitizeGradientField(
  raw: unknown,
  isOverride = false,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  if (src.type !== "linear" && src.type !== "radial" && src.type !== "conic") {
    return undefined;
  }
  if (isOverride && Array.isArray(src.stops) && src.stops.length === 0) {
    return { type: src.type, stops: [] };
  }
  if (!Array.isArray(src.stops) || src.stops.length < 2) {
    return undefined;
  }

  const stops = (src.stops as Array<Record<string, unknown>>).map((stop) => ({
    color:
      typeof stop?.color === "string" && isSafeGradientColor(stop.color)
        ? stop.color.trim()
        : "#000000",
    position: Math.max(
      0,
      Math.min(
        100,
        typeof stop?.position === "number" && Number.isFinite(stop.position)
          ? stop.position
          : 0,
      ),
    ),
  }));

  const g: Record<string, unknown> = {
    type: src.type,
    stops,
  };

  if (src.interpolation === "srgb" || src.interpolation === "oklch") {
    g.interpolation = src.interpolation;
  } else if (src.interpolation !== undefined) {
    g.interpolation = "srgb";
  }

  if (typeof src.angle === "number" && Number.isFinite(src.angle)) {
    g.angle =
      src.type === "linear" || src.type === "conic"
        ? ((src.angle % 360) + 360) % 360
        : src.angle;
  }

  if (
    (src.type === "radial" || src.type === "conic") &&
    src.position &&
    typeof src.position === "object" &&
    !Array.isArray(src.position)
  ) {
    const pos = src.position as Record<string, unknown>;
    g.position = {
      x: Math.max(0, Math.min(100, typeof pos.x === "number" && Number.isFinite(pos.x) ? pos.x : 50)),
      y: Math.max(0, Math.min(100, typeof pos.y === "number" && Number.isFinite(pos.y) ? pos.y : 50)),
    };
  }

  return g;
}

/**
 * Validates and normalizes a single style object in-place (mutates the copy).
 * Used for both base styles and responsive override styles.
 */
function normalizeStyle(
  rawStyle: Record<string, unknown>,
  nodeName: string,
  options?: { isOverride?: boolean; insideState?: boolean }
): Record<string, unknown> {
  const style = { ...rawStyle };

  // Alias CSS `gridTemplateColumns` → DesignNode `gridTemplate` when absent.
  if (style.gridTemplate === undefined && typeof style.gridTemplateColumns === "string") {
    style.gridTemplate = style.gridTemplateColumns;
  }
  if ("gridTemplateColumns" in style) {
    delete style.gridTemplateColumns;
  }

  // Defensively normalize numeric / CSS string shorthand padding (1-4 values) and BoxSpacing objects.
  if (style.padding !== undefined) {
    const normalizedPadding = normalizePaddingValue(style.padding, nodeName);
    if (normalizedPadding) {
      style.padding = normalizedPadding;
    } else {
      delete style.padding;
    }
  }

  // Validate and normalize grid template. "" is an explicit clear (a breakpoint override that
  // removes the desktop template), not an invalid template.
  if (typeof style.gridTemplate === "string" && style.gridTemplate !== "") {
    const normalized = normalizeGrid(style.gridTemplate as string);
    if (isValidGrid(normalized)) {
      style.gridTemplate = normalized;
    } else {
      console.warn(`[VALIDATOR] Stripped gridTemplate: "${style.gridTemplate}" from node ${nodeName}`);
      delete style.gridTemplate;
      delete style.display;
    }
  }

  if (style.gridTemplateRows) {
    const normalized = normalizeGrid(String(style.gridTemplateRows));
    if (isValidGrid(normalized)) {
      style.gridTemplateRows = normalized;
    } else {
      console.warn(`[VALIDATOR] Stripped gridTemplateRows: "${style.gridTemplateRows}" from node ${nodeName}`);
      delete style.gridTemplateRows;
    }
  }

  // Validate borderRadius — accept number or 4-value string
  const s = style;
  const n = { name: nodeName, id: nodeName };
  if (s.borderRadius != null) {
    if (typeof s.borderRadius === "string") {
      const str = s.borderRadius.trim();
      const fourValues = str.split(/\s+/);
      if (fourValues.length === 4) {
        const validValue = /^\d+(?:\.\d+)?(%|px)?$/;
        if (!fourValues.every((v) => validValue.test(v))) {
          console.warn(`[VALIDATOR] Stripped borderRadius: "${s.borderRadius}" from node ${n.name || n.id}`);
          delete s.borderRadius;
        }
      } else if (/^\d+(?:\.\d+)?(%|px)?$/.test(str)) {
        if (!str.endsWith("%")) {
          s.borderRadius = parseFloat(str);
        }
      } else {
        console.warn(`[VALIDATOR] Stripped borderRadius: "${s.borderRadius}" from node ${n.name || n.id}`);
        delete s.borderRadius;
      }
    }
  }

  // Validate gap / rowGap / columnGap — accept number, "Npx", or "rowGap colGap" string
  if (s.gap != null) {
    if (typeof s.gap === "string") {
      const parts = s.gap.trim().split(/\s+/);
      if (parts.length === 2) {
        const rowVal = parseNonNegativePx(parts[0]!);
        const colVal = parseNonNegativePx(parts[1]!);
        if (rowVal !== null && colVal !== null) {
          s.gap = `${rowVal} ${colVal}`;
        } else {
          console.warn(`[VALIDATOR] Stripped gap: "${s.gap}" from node ${n.name || n.id}`);
          delete s.gap;
        }
      } else if (parts.length === 1) {
        const num = parseNonNegativePx(parts[0]!);
        if (num !== null) {
          s.gap = num;
        } else {
          console.warn(`[VALIDATOR] Stripped gap: "${s.gap}" from node ${n.name || n.id}`);
          delete s.gap;
        }
      } else {
        console.warn(`[VALIDATOR] Stripped gap: "${s.gap}" from node ${n.name || n.id}`);
        delete s.gap;
      }
    }
  }

  for (const gapKey of ["rowGap", "columnGap"] as const) {
    if (s[gapKey] != null && typeof s[gapKey] === "string") {
      const parsed = parseNonNegativePx(s[gapKey] as string);
      if (parsed !== null) {
        s[gapKey] = parsed;
      } else {
        delete s[gapKey];
      }
    }
  }

  // Validate overflow — enum validation
  if (s.overflow) {
    const validOverflow = new Set(["visible", "hidden", "auto", "scroll"]);
    if (!validOverflow.has(s.overflow as string)) {
      console.warn(`[VALIDATOR] Stripped overflow: "${s.overflow}" from node ${n.name || n.id}`);
      delete s.overflow;
    }
  }

  // Ensure position is valid
  if (style.position && style.position !== "relative" && style.position !== "absolute") {
    delete style.position;
  }

  // Ensure display is valid
  if (style.display && style.display !== "flex" && style.display !== "grid") {
    delete style.display;
  }

  if (style.textTransform !== undefined) {
    const validTransforms = new Set(["none", "uppercase", "lowercase", "capitalize"]);
    if (typeof style.textTransform !== "string" || !validTransforms.has(style.textTransform)) {
      delete style.textTransform;
    }
  }

  if (style.fontVariantNumeric !== undefined) {
    const validNumeric = new Set(["normal", "tabular-nums"]);
    if (typeof style.fontVariantNumeric !== "string" || !validNumeric.has(style.fontVariantNumeric)) {
      delete style.fontVariantNumeric;
    }
  }

  if (style.textDecoration !== undefined) {
    const validDecorations = new Set(["none", "underline", "line-through"]);
    if (typeof style.textDecoration !== "string" || !validDecorations.has(style.textDecoration)) {
      delete style.textDecoration;
    }
  }

  const effects = sanitizeEffects(style.effects);
  if (effects) style.effects = effects;
  else if (options?.isOverride && Array.isArray(rawStyle.effects) && rawStyle.effects.length === 0) {
    style.effects = [];
  } else {
    delete style.effects;
  }

  if ("gradient" in style && style.gradient !== undefined) {
    const cleanGradient = sanitizeGradientField(style.gradient, options?.isOverride);
    if (cleanGradient) style.gradient = cleanGradient;
    else delete style.gradient;
  }

  if ("textGradient" in style && style.textGradient !== undefined) {
    const cleanTextGradient = sanitizeGradientField(style.textGradient, options?.isOverride);
    if (cleanTextGradient) style.textGradient = cleanTextGradient;
    else delete style.textGradient;
  }

  if ("shader" in style && style.shader !== undefined) {
    const cleanShader = sanitizeShaderFillValue(style.shader, {
      isOverride: options?.isOverride,
    });
    if (cleanShader !== undefined) {
      style.shader = cleanShader;
    } else {
      delete style.shader;
    }
  }

  if (style.transform && typeof style.transform === "object" && !Array.isArray(style.transform)) {
    const t = { ...(style.transform as Record<string, unknown>) };
    if (t.rotate !== undefined && typeof t.rotate !== "number") {
      delete t.rotate;
    }
    if (typeof t.rotate === "number") {
      t.rotate = ((t.rotate % 360) + 360) % 360;
      if (t.rotate === 0 && !options?.isOverride) delete t.rotate;
    }
    if (typeof t.scale === "number" && Number.isFinite(t.scale)) {
      const clamped = Math.max(0.01, Math.min(10, t.scale));
      t.scale = { x: clamped, y: clamped };
    } else if (t.scale && typeof t.scale === "object" && !Array.isArray(t.scale)) {
      const sc = { ...(t.scale as Record<string, unknown>) };
      if (typeof sc.x !== "number" || typeof sc.y !== "number" || !Number.isFinite(sc.x) || !Number.isFinite(sc.y)) {
        delete t.scale;
      } else {
        sc.x = Math.max(0.01, Math.min(10, sc.x));
        sc.y = Math.max(0.01, Math.min(10, sc.y));
        t.scale = sc;
      }
    } else {
      delete t.scale;
    }
    if (t.rotate !== undefined || t.scale !== undefined) {
      style.transform = t;
    } else if (options?.isOverride) {
      style.transform = {};
    } else {
      delete style.transform;
    }
  } else if ("transform" in style) {
    delete style.transform;
  }

  if (style.transformOrigin) {
    const o = style.transformOrigin as Record<string, unknown>;
    if (typeof o.x !== "number" || typeof o.y !== "number") {
      delete style.transformOrigin;
    } else {
      o.x = Math.max(0, Math.min(100, o.x as number));
      o.y = Math.max(0, Math.min(100, o.y as number));
    }
  }

  if (style.blendMode) {
    const validModes = new Set([
      "normal", "multiply", "screen", "overlay", "darken", "lighten",
      "color-dodge", "color-burn", "hard-light", "soft-light",
      "difference", "exclusion", "hue", "saturation", "color", "luminosity",
    ]);
    if (!validModes.has(style.blendMode as string)) {
      delete style.blendMode;
    }
  }

  if (style.clipPath) {
    const cp = style.clipPath as Record<string, unknown>;
    const validTypes = new Set(["circle", "ellipse", "inset", "polygon"]);
    if (!validTypes.has(cp.type as string)) {
      delete style.clipPath;
    } else {
      const clamp = (v: unknown, min: number, max: number, def: number) =>
        typeof v === "number" ? Math.max(min, Math.min(max, v)) : def;

      if (cp.type === "circle" && cp.circle) {
        const c = cp.circle as Record<string, unknown>;
        c.radius = clamp(c.radius, 0, 100, 50);
        c.cx = clamp(c.cx, 0, 100, 50);
        c.cy = clamp(c.cy, 0, 100, 50);
      }
      if (cp.type === "ellipse" && cp.ellipse) {
        const e = cp.ellipse as Record<string, unknown>;
        e.rx = clamp(e.rx, 0, 100, 50);
        e.ry = clamp(e.ry, 0, 100, 50);
        e.cx = clamp(e.cx, 0, 100, 50);
        e.cy = clamp(e.cy, 0, 100, 50);
      }
      if (cp.type === "inset" && cp.inset) {
        const i = cp.inset as Record<string, unknown>;
        i.top = clamp(i.top, 0, 100, 0);
        i.right = clamp(i.right, 0, 100, 0);
        i.bottom = clamp(i.bottom, 0, 100, 0);
        i.left = clamp(i.left, 0, 100, 0);
        if (i.borderRadius !== undefined) {
          i.borderRadius = clamp(i.borderRadius, 0, 999, 0);
        }
      }
      if (cp.type === "polygon") {
        const pts = cp.polygon;
        if (!Array.isArray(pts) || pts.length < 3) {
          delete style.clipPath;
        } else {
          cp.polygon = pts.map((p: Record<string, unknown>) => ({
            x: clamp(p.x, 0, 100, 50),
            y: clamp(p.y, 0, 100, 50),
          }));
        }
      }
    }
  }

  if ("tokenBindings" in style) {
    const cleanBindings = sanitizeTokenBindings(style.tokenBindings, {
      isOverride: options?.isOverride,
    });
    if (cleanBindings) {
      style.tokenBindings = cleanBindings;
    } else if (
      options?.isOverride &&
      rawStyle.tokenBindings &&
      typeof rawStyle.tokenBindings === "object" &&
      !Array.isArray(rawStyle.tokenBindings) &&
      Object.keys(rawStyle.tokenBindings as Record<string, unknown>).length === 0
    ) {
      style.tokenBindings = {};
    } else {
      delete style.tokenBindings;
    }
  }

  if ("outlineColor" in style) {
    if (options?.isOverride && style.outlineColor === "") {
      style.outlineColor = "";
    } else if (typeof style.outlineColor === "string" && isSafeOutlineColor(style.outlineColor)) {
      style.outlineColor = style.outlineColor.trim();
    } else {
      delete style.outlineColor;
    }
  }

  if ("outlineWidth" in style) {
    if (typeof style.outlineWidth === "number" && Number.isFinite(style.outlineWidth)) {
      style.outlineWidth = Math.max(0, Math.min(16, style.outlineWidth));
    } else {
      delete style.outlineWidth;
    }
  }

  if ("outlineOffset" in style) {
    if (typeof style.outlineOffset === "number" && Number.isFinite(style.outlineOffset)) {
      style.outlineOffset = Math.max(-16, Math.min(32, style.outlineOffset));
    } else {
      delete style.outlineOffset;
    }
  }

  if ("states" in style) {
    if (options?.insideState) {
      delete style.states;
    } else if (style.states && typeof style.states === "object" && !Array.isArray(style.states)) {
      const rawStates = style.states as Record<string, unknown>;
      if (options?.isOverride && Object.keys(rawStates).length === 0) {
        style.states = {};
      } else {
        const cleanStates: InteractionStatesMap = {};
        for (const stateKey of INTERACTION_STATES) {
          if (!Object.prototype.hasOwnProperty.call(rawStates, stateKey)) continue;
          const rawOv = rawStates[stateKey];
          if (!rawOv || typeof rawOv !== "object" || Array.isArray(rawOv)) continue;
          const ovRec = rawOv as Record<string, unknown>;
          if (options?.isOverride && Object.keys(ovRec).length === 0) {
            cleanStates[stateKey] = {};
            continue;
          }
          const filteredOv: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(ovRec)) {
            if (INTERACTION_STATE_STYLE_KEYS.has(k)) {
              filteredOv[k] = v;
            }
          }
          const normalizedOv = normalizeStyle(filteredOv, nodeName, {
            isOverride: true,
            insideState: true,
          });
          const sanitizedOv = sanitizeInteractionStateOverride(normalizedOv, {
            isOverride: options?.isOverride,
          });
          if (sanitizedOv && isNonEmptyStateOverride(sanitizedOv)) {
            cleanStates[stateKey] = sanitizedOv;
          }
        }
        if (Object.keys(cleanStates).length > 0) {
          style.states = cleanStates;
        } else {
          delete style.states;
        }
      }
    } else {
      delete style.states;
    }
  }

  for (const dimKey of ["maxWidth", "maxHeight"] as const) {
    if (dimKey in style && style[dimKey] !== undefined) {
      const val = style[dimKey];
      if (typeof val === "number") {
        if (!Number.isFinite(val) || val < 0) delete style[dimKey];
      } else if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed || UNSAFE_CSS_VALUE.test(trimmed)) {
          delete style[dimKey];
        } else {
          style[dimKey] = trimmed;
        }
      } else {
        delete style[dimKey];
      }
    }
  }

  if ("constraints" in style && style.constraints !== undefined) {
    const cleanConstraints = sanitizeNodeConstraints(style.constraints);
    if (cleanConstraints) {
      style.constraints = cleanConstraints;
    } else {
      delete style.constraints;
    }
  }

  sanitizeMotionFields(style, options?.isOverride);
  return style;
}

function invalidNodeReason(node: unknown): string {
  if (!node || typeof node !== "object") return "not an object";
  const n = node as Record<string, unknown>;
  if (typeof n.type !== "string" || !VALID_TYPES.has(n.type)) {
    return `unknown or invalid type "${String(n.type)}"`;
  }
  if (typeof n.id !== "string" || n.id.length === 0) {
    return "missing or empty id";
  }
  if (typeof n.name !== "string") {
    return "missing name";
  }
  return "invalid node shape";
}

function describeRawNode(node: unknown): string {
  if (!node || typeof node !== "object") return `value=${String(node)}`;
  const n = node as Record<string, unknown>;
  const id = typeof n.id === "string" && n.id.length > 0 ? `"${n.id}"` : "missing";
  const name = typeof n.name === "string" ? `"${n.name}"` : "missing";
  const type = typeof n.type === "string" ? `"${n.type}"` : String(n.type);
  return `id=${id}, name=${name}, type=${type}`;
}

export function validateAndNormalizeDesignTree(
  raw: unknown
): { ok: true; tree: DesignNode; warnings: string[] } | { ok: false; reason: string } {
  idCounter = 0;

  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "root is not an object" };
  }

  const root = raw as Record<string, unknown>;

  // DesignNode root must be type "frame"
  if (root.type !== "frame") {
    return { ok: false, reason: `root type is "${root.type}", expected "frame"` };
  }

  if (!Array.isArray(root.children) || root.children.length === 0) {
    return { ok: false, reason: "root has no children" };
  }

  // At least one child should be a frame (section-level)
  const frameChildren = root.children.filter(
    (c: unknown) =>
      c && typeof c === "object" && (c as Record<string, unknown>).type === "frame"
  );
  if (frameChildren.length === 0) {
    return { ok: false, reason: "no frame children found in root (expected section-level frames)" };
  }

  const seenIds = new Set<string>();
  const warnings: string[] = [];

  function normalizeNode(node: unknown, path: string): unknown {
    if (!isValidNode(node)) {
      warnings.push(`Dropped invalid node at ${path} (${describeRawNode(node)}): ${invalidNodeReason(node)}`);
      return null;
    }
    const n = { ...(node as Record<string, unknown>) };

    // Ensure unique ID
    let id = n.id as string;
    if (seenIds.has(id)) {
      const oldId = id;
      id = ensureUniqueId(n.type as string);
      warnings.push(`Renamed duplicate node id "${oldId}" to "${id}"`);
    }
    seenIds.add(id);
    n.id = id;

    // Normalize base style
    if (n.style && typeof n.style === "object") {
      n.style = normalizeStyle(n.style as Record<string, unknown>, n.name as string);
    }

    // Ensure style exists (DesignNode requires it)
    if (!n.style || typeof n.style !== "object") {
      n.style = {};
    }

    // Validate and normalize responsiveOverrides
    if (n.responsiveOverrides !== undefined) {
      if (!n.responsiveOverrides || typeof n.responsiveOverrides !== "object" || Array.isArray(n.responsiveOverrides)) {
        // Not a valid object — drop entirely
        delete n.responsiveOverrides;
      } else {
        const overrides = n.responsiveOverrides as Record<string, unknown>;
        for (const bp of Object.keys(overrides)) {
          if (!VALID_BREAKPOINTS.has(bp)) {
            // Unknown breakpoint — drop it
            delete overrides[bp];
            continue;
          }
          const overrideVal = overrides[bp];
          if (!overrideVal || typeof overrideVal !== "object" || Array.isArray(overrideVal)) {
            // Not a valid style object — drop
            delete overrides[bp];
            continue;
          }
          // Normalize the override style with the same rules as the base, preserving cleared sentinels
          let normalized = normalizeStyle(overrideVal as Record<string, unknown>, n.name as string, {
            isOverride: true,
          });
          // Remove properties whose value is identical to the base style (keep overrides sparse)
          const baseStyle = n.style as Record<string, unknown>;
          for (const prop of Object.keys(normalized)) {
            if (JSON.stringify(normalized[prop]) === JSON.stringify(baseStyle[prop])) {
              const { [prop]: _removed, ...rest } = normalized;
              normalized = rest;
            }
          }
          if (Object.keys(normalized).length === 0) {
            // Override has nothing meaningful left — drop it
            delete overrides[bp];
          } else {
            overrides[bp] = normalized;
          }
        }
        // If no breakpoints remain, remove the field entirely
        if (Object.keys(overrides).length === 0) {
          delete n.responsiveOverrides;
        } else {
          n.responsiveOverrides = overrides;
        }
      }
    }

    // Validate hidden breakpoint keys
    if (n.hidden !== undefined) {
      if (!n.hidden || typeof n.hidden !== "object" || Array.isArray(n.hidden)) {
        delete n.hidden;
      } else {
        const hidden = n.hidden as Record<string, unknown>;
        for (const bp of Object.keys(hidden)) {
          if (!VALID_BREAKPOINTS.has(bp)) {
            delete hidden[bp];
          }
        }
        if (Object.keys(hidden).length === 0) {
          delete n.hidden;
        } else {
          n.hidden = hidden;
        }
      }
    }

    // Normalize primitive-specific content (text richText; IR v7: icon, input, svg)
    if (n.type === "text") {
      if (n.content && typeof n.content === "object" && "richText" in (n.content as Record<string, unknown>)) {
        const rawContent = { ...(n.content as Record<string, unknown>) };
        const sanitizedSpans = sanitizeTextSpans(rawContent.richText);
        if (sanitizedSpans && hasRichFormatting(sanitizedSpans)) {
          rawContent.richText = sanitizedSpans;
          if (typeof rawContent.text !== "string" || rawContent.text.length === 0) {
            rawContent.text = spansToPlainText(sanitizedSpans);
          }
        } else {
          if (
            (typeof rawContent.text !== "string" || rawContent.text.length === 0) &&
            Array.isArray(rawContent.richText)
          ) {
            const plainSpans = (rawContent.richText as unknown[]).filter(
              (item): item is { text: string } =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as Record<string, unknown>).text === "string",
            );
            const plainFallback = spansToPlainText(plainSpans);
            if (plainFallback.length > 0) {
              rawContent.text = plainFallback.slice(0, 16_000);
            }
          }
          delete rawContent.richText;
        }
        n.content = rawContent;
      }
    } else if (n.type === "icon") {
      const rawContent = n.content && typeof n.content === "object" ? { ...(n.content as Record<string, unknown>) } : {};
      const rawName = typeof rawContent.iconName === "string" ? rawContent.iconName : typeof rawContent.icon === "string" ? rawContent.icon : undefined;
      const trimmedName = rawName?.trim();
      const resolvedIcon = resolveIconName(rawName);
      if (trimmedName && resolvedIcon === null) {
        warnings.push(
          `Icon "${trimmedName}" at ${path} is not in Studio OS's curated Lucide set; normalized to "circle"`
        );
      }
      delete rawContent.icon;
      rawContent.iconName = resolvedIcon ?? normalizeIconName(rawName);
      if (typeof rawContent.strokeWidth === "number" && Number.isFinite(rawContent.strokeWidth)) {
        rawContent.strokeWidth = Math.min(4, Math.max(0.75, rawContent.strokeWidth));
      } else {
        delete rawContent.strokeWidth;
      }
      n.content = rawContent;
    } else if (n.type === "input") {
      const rawContent = n.content && typeof n.content === "object" ? { ...(n.content as Record<string, unknown>) } : {};
      if (!VALID_INPUT_TYPES.has(rawContent.inputType as DesignInputType)) {
        rawContent.inputType = "text";
      }
      if (rawContent.inputState !== undefined && !VALID_INPUT_STATES.has(rawContent.inputState as DesignInputState)) {
        rawContent.inputState = "default";
      }
      if (rawContent.checked !== undefined) {
        rawContent.checked = Boolean(rawContent.checked);
      }
      n.content = rawContent;
    } else if (n.type === "svg") {
      const rawContent = n.content && typeof n.content === "object" ? { ...(n.content as Record<string, unknown>) } : {};
      let viewBox = sanitizeSvgViewBox(rawContent.svgViewBox);
      let elements = sanitizeSvgElements(rawContent.svgElements);
      if (elements.length === 0 && typeof rawContent.svgMarkup === "string") {
        const parsed = parseSafeSvgMarkup(rawContent.svgMarkup);
        viewBox = rawContent.svgViewBox ? sanitizeSvgViewBox(rawContent.svgViewBox, parsed.viewBox) : parsed.viewBox;
        elements = parsed.elements;
      }
      delete rawContent.svgMarkup;
      if (elements.length === 0) {
        warnings.push(
          `Dropped svg node at ${path} (id="${id}", name="${n.name as string}", type="svg"): empty or invalid SVG elements`
        );
        return null;
      }
      rawContent.svgViewBox = viewBox;
      rawContent.svgElements = elements;
      if (rawContent.vectorData !== undefined) {
        const cleanVectorData = sanitizeVectorDocumentData(rawContent.vectorData);
        if (cleanVectorData) {
          rawContent.vectorData = cleanVectorData;
        } else {
          delete rawContent.vectorData;
        }
      }
      n.content = rawContent;
    }

    // Recursively normalize children
    if (Array.isArray(n.children)) {
      n.children = n.children
        .map((child: unknown, index: number) => normalizeNode(child, `${path}.children[${index}]`))
        .filter(Boolean);
    }

    return n;
  }

  const rootPath = typeof root.id === "string" && root.id.length > 0 ? root.id : "root";
  const normalized = normalizeNode(root, rootPath);
  if (!normalized) {
    return { ok: false, reason: "root node failed validation" };
  }

  return { ok: true, tree: normalized as DesignNode, warnings };
}

/**
 * Normalize a single section frame for section-level regeneration or canvas frame items.
 * Accepts either a wrapped page root or a lone section frame.
 * Set `options.unwrapSingleChild` to `false` to preserve a 1-child outer frame (e.g. canvas FrameItem).
 */
export function validateAndNormalizeDesignSectionTree(
  raw: unknown,
  options?: { unwrapSingleChild?: boolean }
): { ok: true; tree: DesignNode; warnings: string[] } | { ok: false; reason: string } {
  const unwrapSingleChild = options?.unwrapSingleChild ?? true;
  const fullPage = validateAndNormalizeDesignTree(raw);
  if (fullPage.ok) {
    const tree = fullPage.tree;
    if (unwrapSingleChild && tree.children?.length === 1 && tree.children[0]?.type === "frame") {
      return { ok: true, tree: tree.children[0], warnings: fullPage.warnings };
    }
    return fullPage;
  }

  if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).type !== "frame") {
    return fullPage;
  }

  const wrapperId =
    (raw as Record<string, unknown>).id === "section-wrapper-root"
      ? "__section-wrapper-root__"
      : "section-wrapper-root";
  const wrapped = {
    type: "frame",
    id: wrapperId,
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: 1280 },
    children: [raw],
  };
  const wrappedResult = validateAndNormalizeDesignTree(wrapped);
  if (!wrappedResult.ok) {
    return wrappedResult;
  }

  const section = wrappedResult.tree.children?.[0];
  if (!section || section.type !== "frame") {
    return { ok: false, reason: "section normalization failed" };
  }

  return { ok: true, tree: section, warnings: wrappedResult.warnings };
}

export function sanitizeUserStyle(
  style: Partial<DesignNodeStyle>,
  options?: { isOverride?: boolean },
): Partial<DesignNodeStyle> {
  const sanitized = { ...style };
  for (const [key, value] of Object.entries(sanitized)) {
    if (
      key === "padding" ||
      key === "motion" ||
      key === "transition" ||
      key === "gradient" ||
      key === "textGradient" ||
      key === "shader" ||
      key === "states" ||
      key === "constraints"
    ) {
      continue;
    }
    if (typeof value === "string" && /(?:url\(|expression\(|javascript:)/i.test(value)) {
      console.warn(`[VALIDATOR] Sanitized XSS attempt in ${key}`);
      delete (sanitized as Record<string, unknown>)[key];
    }
  }
  for (const dimKey of ["maxWidth", "maxHeight"] as const) {
    if (dimKey in sanitized && sanitized[dimKey] !== undefined) {
      const val = sanitized[dimKey];
      if (typeof val === "number") {
        if (!Number.isFinite(val) || val < 0) delete sanitized[dimKey];
      } else if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed || UNSAFE_CSS_VALUE.test(trimmed)) {
          delete sanitized[dimKey];
        } else {
          sanitized[dimKey] = trimmed;
        }
      } else {
        delete sanitized[dimKey];
      }
    }
  }
  if ("constraints" in sanitized && sanitized.constraints !== undefined) {
    const cleanConstraints = sanitizeNodeConstraints(sanitized.constraints);
    if (cleanConstraints) {
      sanitized.constraints = cleanConstraints;
    } else {
      delete sanitized.constraints;
    }
  }
  if ("padding" in sanitized && sanitized.padding !== undefined) {
    const normalizedPadding = normalizePaddingValue(sanitized.padding);
    if (normalizedPadding) {
      sanitized.padding = normalizedPadding;
    } else {
      delete sanitized.padding;
    }
  }
  if ("gradient" in sanitized && sanitized.gradient !== undefined) {
    const cleanGradient = sanitizeGradientField(sanitized.gradient, options?.isOverride);
    if (cleanGradient) {
      (sanitized as Record<string, unknown>).gradient = cleanGradient;
    } else {
      delete sanitized.gradient;
    }
  }
  if ("textGradient" in sanitized && sanitized.textGradient !== undefined) {
    const cleanTextGradient = sanitizeGradientField(sanitized.textGradient, options?.isOverride);
    if (cleanTextGradient) {
      (sanitized as Record<string, unknown>).textGradient = cleanTextGradient;
    } else {
      delete sanitized.textGradient;
    }
  }
  if ("shader" in sanitized && sanitized.shader !== undefined) {
    const cleanShader = sanitizeShaderFillValue(sanitized.shader, {
      isOverride: options?.isOverride,
    });
    if (cleanShader !== undefined) {
      sanitized.shader = cleanShader;
    } else {
      delete sanitized.shader;
    }
  }
  if ("outlineColor" in sanitized && sanitized.outlineColor !== undefined) {
    if (options?.isOverride && sanitized.outlineColor === "") {
      sanitized.outlineColor = "";
    } else if (typeof sanitized.outlineColor === "string" && isSafeOutlineColor(sanitized.outlineColor)) {
      sanitized.outlineColor = sanitized.outlineColor.trim();
    } else {
      delete sanitized.outlineColor;
    }
  }
  if ("outlineWidth" in sanitized && sanitized.outlineWidth !== undefined) {
    if (typeof sanitized.outlineWidth === "number" && Number.isFinite(sanitized.outlineWidth)) {
      sanitized.outlineWidth = Math.max(0, Math.min(16, sanitized.outlineWidth));
    } else {
      delete sanitized.outlineWidth;
    }
  }
  if ("outlineOffset" in sanitized && sanitized.outlineOffset !== undefined) {
    if (typeof sanitized.outlineOffset === "number" && Number.isFinite(sanitized.outlineOffset)) {
      sanitized.outlineOffset = Math.max(-16, Math.min(32, sanitized.outlineOffset));
    } else {
      delete sanitized.outlineOffset;
    }
  }
  if ("states" in sanitized && sanitized.states !== undefined) {
    const cleanStates = sanitizeInteractionStates(sanitized.states, {
      isOverride: options?.isOverride,
    });
    if (cleanStates !== undefined) {
      sanitized.states = cleanStates;
    } else {
      delete sanitized.states;
    }
  }
  sanitizeMotionFields(sanitized, options?.isOverride);
  return sanitized;
}

/** `sanitizeUserStyle` applied to every node's style and mobile overrides, plus safe SVG/richText sanitization. Returns a new tree. */
export function sanitizeTreeStyles<T extends { type?: unknown; content?: unknown; style?: unknown; responsiveOverrides?: { mobile?: unknown }; children?: T[] }>(node: T): T {
  const next: T = { ...node };
  if (next.style && typeof next.style === "object") {
    next.style = sanitizeUserStyle(next.style as Partial<DesignNodeStyle>);
  }
  if (next.responsiveOverrides?.mobile && typeof next.responsiveOverrides.mobile === "object") {
    next.responsiveOverrides = {
      ...next.responsiveOverrides,
      mobile: sanitizeUserStyle(next.responsiveOverrides.mobile as Partial<DesignNodeStyle>, { isOverride: true }),
    };
  }
  if (
    next.type === "text" &&
    next.content &&
    typeof next.content === "object" &&
    "richText" in (next.content as Record<string, unknown>)
  ) {
    const rawContent = { ...(next.content as Record<string, unknown>) };
    const sanitizedSpans = sanitizeTextSpans(rawContent.richText);
    if (sanitizedSpans && hasRichFormatting(sanitizedSpans)) {
      rawContent.richText = sanitizedSpans;
    } else {
      delete rawContent.richText;
    }
    next.content = rawContent;
  }
  if (next.type === "svg" && next.content && typeof next.content === "object") {
    const rawContent = { ...(next.content as Record<string, unknown>) };
    let viewBox = sanitizeSvgViewBox(rawContent.svgViewBox);
    let elements = sanitizeSvgElements(rawContent.svgElements);
    if (elements.length === 0 && typeof rawContent.svgMarkup === "string") {
      const parsed = parseSafeSvgMarkup(rawContent.svgMarkup);
      viewBox = rawContent.svgViewBox ? sanitizeSvgViewBox(rawContent.svgViewBox, parsed.viewBox) : parsed.viewBox;
      elements = parsed.elements;
    }
    delete rawContent.svgMarkup;
    rawContent.svgViewBox = viewBox;
    rawContent.svgElements = elements;
    if (rawContent.vectorData !== undefined) {
      const cleanVectorData = sanitizeVectorDocumentData(rawContent.vectorData);
      if (cleanVectorData) {
        rawContent.vectorData = cleanVectorData;
      } else {
        delete rawContent.vectorData;
      }
    }
    next.content = rawContent;
  }
  if (Array.isArray(next.children)) next.children = next.children.map((child) => sanitizeTreeStyles(child));
  return next;
}
