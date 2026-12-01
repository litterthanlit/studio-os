// lib/canvas/interaction-states.ts
// Pure, isomorphic interactive state model (`hover` | `active` | `focus`),
// merge/resolution helpers, strict sanitization, and scoped CSS compiler.
// ZERO React / DOM / Node dependencies — safe for Convex, server routes, and client components.

import type {
  Breakpoint,
  ClipPathValue,
  DesignNode,
  DesignNodeStyle,
  EffectEntry,
  GradientValue,
  TransformValue,
} from "./design-node";
import {
  OVERRIDE_CLEARED_VALUE,
  mergeTokenBindings,
  overridePatch,
  resolveEffectiveStyle,
} from "./breakpoint-override";
import { blurEffectsToCss, normalizeLegacyEffects, shadowEffectsToCss } from "./design-effects";
import {
  SCOPE_FOR_STYLE_KEY,
  findVariableById,
  formatVariableCssRef,
  isSafeCssVarName,
  isSafeVariableColor,
  normalizeCssVarName,
  resolveVariableValue,
  sanitizeTokenBindings,
  type BindableStyleKey,
  type DesignVariableStore,
  type TokenBindings,
} from "./design-variables";
import { gradientToCss, isSafeGradientColor } from "./gradient-utils";
import { safeLinkHref } from "../security/safe-url";

// ─── Constants & Types ───────────────────────────────────────────────────────

export const INTERACTION_STATES = ["hover", "active", "focus"] as const;

export type InteractionState = (typeof INTERACTION_STATES)[number];

export type EditorInteractionState = "default" | InteractionState;

export const INTERACTION_STATE_LABELS: Record<EditorInteractionState, string> = {
  default: "Default",
  hover: "Hover",
  active: "Pressed",
  focus: "Focus",
};

export const INTERACTION_STATE_PSEUDO: Record<InteractionState, string> = {
  hover: ":hover",
  active: ":active",
  focus: ":focus-visible",
};

export const INTERACTION_STATE_TW_PREFIX: Record<InteractionState, string> = {
  hover: "hover:",
  active: "active:",
  focus: "focus-visible:",
};

/**
 * Visual, typographic, effect, outline, and token-binding overrides allowed inside
 * an interactive state. Layout/structural/position/size/motion/transition/states keys
 * are intentionally excluded so interaction states cannot trigger layout thrash or recursion.
 */
export type InteractionStyleOverride = Pick<
  DesignNodeStyle,
  | "background"
  | "gradient"
  | "foreground"
  | "textGradient"
  | "accent"
  | "muted"
  | "borderColor"
  | "borderWidth"
  | "borderRadius"
  | "fontWeight"
  | "textDecoration"
  | "letterSpacing"
  | "opacity"
  | "shadow"
  | "effects"
  | "blur"
  | "blendMode"
  | "clipPath"
  | "transform"
  | "transformOrigin"
  | "outlineColor"
  | "outlineWidth"
  | "outlineOffset"
  | "tokenBindings"
>;

export type InteractionStatesMap = Partial<Record<InteractionState, InteractionStyleOverride>>;

const INTERACTION_STATE_STYLE_KEY_LIST = [
  "background",
  "gradient",
  "foreground",
  "textGradient",
  "accent",
  "muted",
  "borderColor",
  "borderWidth",
  "borderRadius",
  "fontWeight",
  "textDecoration",
  "letterSpacing",
  "opacity",
  "shadow",
  "effects",
  "blur",
  "blendMode",
  "clipPath",
  "transform",
  "transformOrigin",
  "outlineColor",
  "outlineWidth",
  "outlineOffset",
  "tokenBindings",
] as const;

export const INTERACTION_STATE_STYLE_KEYS: ReadonlySet<string> = new Set<string>(
  INTERACTION_STATE_STYLE_KEY_LIST,
);

export const DEFAULT_STATE_TRANSITION_CSS =
  "background-color 160ms ease, border-color 160ms ease, color 160ms ease, box-shadow 160ms ease, opacity 160ms ease, transform 160ms ease, outline-color 160ms ease, filter 160ms ease";

// CSS LVFHA cascade order: `:hover` before `:focus-visible` before `:active`
// so pressing a hovered/focused element renders its Pressed (`:active`) styles.
const CSS_STATE_CASCADE_ORDER: readonly InteractionState[] = ["hover", "focus", "active"];

const MOBILE_MEDIA_MAX_WIDTH_PX = 767;

const VALID_BLEND_MODES = new Set<string>([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);

const VALID_TEXT_DECORATIONS = new Set<string>(["none", "underline", "line-through"]);

const STATE_BINDABLE_KEYS = new Set<BindableStyleKey>([
  "background",
  "foreground",
  "borderColor",
  "borderRadius",
]);

// ─── Internal Clone & Validation Utilities ───────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function escapeCssAttributeValue(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/gu, (char) => `\\${char.codePointAt(0)!.toString(16)} `);
}

function sanitizeCssSelector(selector: string): string {
  return selector.replace(/[<{}]|;|\/\*|\*\/|[\r\n]/g, "").trim();
}

function hasBalancedParens(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UNSAFE_CSS_DECL_RE = /(?:[\r\n;{}<>"'\\]|\/\*|\*\/|url\s*\(|expression\s*\(|javascript:|data:|<\/style)/i;
const SAFE_VAR_EXPR_RE = /^var\(\s*(--[a-z0-9][a-z0-9-]{0,62})(?:\s*,\s*([^;{}<>]+))?\s*\)$/i;

function sanitizeCssDeclValue(raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return null;
  if (UNSAFE_CSS_DECL_RE.test(trimmed)) return null;
  if (!hasBalancedParens(trimmed)) return null;
  return trimmed;
}

function cloneGradient(gradient: GradientValue): GradientValue {
  return {
    ...gradient,
    ...(gradient.position ? { position: { ...gradient.position } } : {}),
    stops: gradient.stops.map((stop) => ({ ...stop })),
  };
}

function cloneClipPath(cp: ClipPathValue): ClipPathValue {
  return {
    type: cp.type,
    ...(cp.circle ? { circle: { ...cp.circle } } : {}),
    ...(cp.ellipse ? { ellipse: { ...cp.ellipse } } : {}),
    ...(cp.inset ? { inset: { ...cp.inset } } : {}),
    ...(cp.polygon ? { polygon: cp.polygon.map((p) => ({ ...p })) } : {}),
  };
}

function cloneTransform(t: TransformValue): TransformValue {
  return {
    ...(t.rotate !== undefined ? { rotate: t.rotate } : {}),
    ...(t.scale ? { scale: { ...t.scale } } : {}),
  };
}

function hasValidGradientStops(g: GradientValue | undefined): boolean {
  return Boolean(g && Array.isArray(g.stops) && g.stops.length >= 2);
}

function isClearedGradientSentinel(g: GradientValue | undefined): boolean {
  return Boolean(g && Array.isArray(g.stops) && g.stops.length === 0);
}

function buildTransformCss(transform: TransformValue): string | undefined {
  const parts: string[] = [];
  if (typeof transform.rotate === "number" && Number.isFinite(transform.rotate) && transform.rotate !== 0) {
    parts.push(`rotate(${transform.rotate}deg)`);
  }
  if (transform.scale) {
    const { x, y } = transform.scale;
    if (Number.isFinite(x) && Number.isFinite(y) && (x !== 1 || y !== 1)) {
      parts.push(`scaleX(${x}) scaleY(${y})`);
    }
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function buildClipPathCss(cp: ClipPathValue): string | undefined {
  switch (cp.type) {
    case "circle": {
      const c = cp.circle ?? { radius: 50, cx: 50, cy: 50 };
      return `circle(${c.radius}% at ${c.cx}% ${c.cy}%)`;
    }
    case "ellipse": {
      const e = cp.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 };
      return `ellipse(${e.rx}% ${e.ry}% at ${e.cx}% ${e.cy}%)`;
    }
    case "inset": {
      const i = cp.inset ?? { top: 0, right: 0, bottom: 0, left: 0 };
      const round = i.borderRadius ? ` round ${i.borderRadius}px` : "";
      return `inset(${i.top}% ${i.right}% ${i.bottom}% ${i.left}%${round})`;
    }
    case "polygon": {
      const pts = cp.polygon;
      if (pts && pts.length >= 3) {
        return `polygon(${pts.map((p) => `${p.x}% ${p.y}%`).join(", ")})`;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function formatBorderRadiusCss(value: number | string): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? `${value}px` : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parts = trimmed.split(/\s+/);
    if (parts.length === 4) {
      return parts.map((v) => (v.includes("%") || v.endsWith("px") ? v : `${v}px`)).join(" ");
    }
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return `${trimmed}px`;
    }
    return trimmed;
  }
  return undefined;
}

// ─── Core Helpers ────────────────────────────────────────────────────────────

export function isInteractionState(v: unknown): v is InteractionState {
  return v === "hover" || v === "active" || v === "focus";
}

export function cloneInteractionStateOverride(
  ov?: InteractionStyleOverride,
): InteractionStyleOverride | undefined {
  if (!ov) return undefined;
  const out: InteractionStyleOverride = {};
  const src = ov as Record<string, unknown>;
  const dst = out as Record<string, unknown>;

  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const value = src[key];
    if (value === undefined) continue;

    if (key === "gradient" && ov.gradient) {
      out.gradient = cloneGradient(ov.gradient);
    } else if (key === "textGradient" && ov.textGradient) {
      out.textGradient = cloneGradient(ov.textGradient);
    } else if (key === "effects" && Array.isArray(ov.effects)) {
      out.effects = ov.effects.map((entry) => ({ ...entry }));
    } else if (key === "transform" && ov.transform) {
      out.transform = cloneTransform(ov.transform);
    } else if (key === "transformOrigin" && ov.transformOrigin) {
      out.transformOrigin = { ...ov.transformOrigin };
    } else if (key === "clipPath" && ov.clipPath) {
      out.clipPath = cloneClipPath(ov.clipPath);
    } else if (key === "tokenBindings" && ov.tokenBindings) {
      out.tokenBindings = { ...ov.tokenBindings };
    } else {
      dst[key] = value;
    }
  }

  return out;
}

export function cloneInteractionStates(
  states?: InteractionStatesMap,
): InteractionStatesMap | undefined {
  if (!states) return undefined;
  const out: InteractionStatesMap = {};
  let hasAny = false;
  for (const state of INTERACTION_STATES) {
    if (!Object.prototype.hasOwnProperty.call(states, state)) continue;
    const ov = states[state];
    if (ov === undefined) continue;
    out[state] = cloneInteractionStateOverride(ov)!;
    hasAny = true;
  }
  return hasAny ? out : undefined;
}

export function isNonEmptyStateOverride(ov?: InteractionStyleOverride): boolean {
  if (!ov || typeof ov !== "object") return false;
  const rec = ov as Record<string, unknown>;
  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    const val = rec[key];
    if (val === undefined) continue;
    if (key === "tokenBindings") {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return true;
      }
      continue;
    }
    return true;
  }
  return false;
}

export function hasAnyInteractionStates(states?: InteractionStatesMap): boolean {
  if (!states) return false;
  return INTERACTION_STATES.some((state) => isNonEmptyStateOverride(states[state]));
}

export function getActiveInteractionStates(style?: DesignNodeStyle): InteractionState[] {
  if (!style?.states) return [];
  return INTERACTION_STATES.filter((state) => isNonEmptyStateOverride(style.states?.[state]));
}

// ─── Merging & Resolution ────────────────────────────────────────────────────

export function mergeStateOverride(
  base?: InteractionStyleOverride,
  override?: InteractionStyleOverride,
): InteractionStyleOverride | undefined {
  if (!base && !override) return undefined;
  if (override !== undefined && Object.keys(override).length === 0) {
    // Explicit `{}` clear tombstone clears the base state override completely.
    return undefined;
  }
  if (!override) {
    const cloned = cloneInteractionStateOverride(base);
    return isNonEmptyStateOverride(cloned) ? cloned : undefined;
  }

  const merged: Record<string, unknown> = {
    ...(cloneInteractionStateOverride(base) ?? {}),
  };
  const ovRec = override as Record<string, unknown>;

  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    if (!Object.prototype.hasOwnProperty.call(ovRec, key)) continue;
    const val = ovRec[key];

    if (key === "tokenBindings") {
      if (val === undefined) {
        delete merged.tokenBindings;
      } else if (val && typeof val === "object" && !Array.isArray(val)) {
        const entries = Object.entries(val as Record<string, unknown>);
        if (entries.length === 0) {
          // Explicit `{}` clear-all-bindings tombstone.
          merged.tokenBindings = {};
        } else {
          const nextBindings: TokenBindings = {
            ...((base?.tokenBindings as TokenBindings | undefined) ?? {}),
          };
          for (const [rawBindKey, rawBindVal] of entries) {
            if (!STATE_BINDABLE_KEYS.has(rawBindKey as BindableStyleKey)) continue;
            const bk = rawBindKey as BindableStyleKey;
            if (rawBindVal === undefined) {
              delete nextBindings[bk];
            } else if (typeof rawBindVal === "string") {
              nextBindings[bk] = rawBindVal;
            }
          }
          if (Object.keys(nextBindings).length > 0) merged.tokenBindings = nextBindings;
          else delete merged.tokenBindings;
        }
      } else {
        delete merged.tokenBindings;
      }
      continue;
    }

    if (val === undefined) {
      delete merged[key];
      continue;
    }

    if (key === "gradient" && override.gradient) {
      merged.gradient = cloneGradient(override.gradient);
    } else if (key === "textGradient" && override.textGradient) {
      merged.textGradient = cloneGradient(override.textGradient);
    } else if (key === "effects" && Array.isArray(override.effects)) {
      merged.effects = override.effects.map((e) => ({ ...e }));
    } else if (key === "transform" && override.transform) {
      merged.transform = cloneTransform(override.transform);
    } else if (key === "transformOrigin" && override.transformOrigin) {
      merged.transformOrigin = { ...override.transformOrigin };
    } else if (key === "clipPath" && override.clipPath) {
      merged.clipPath = cloneClipPath(override.clipPath);
    } else {
      merged[key] = val;
    }
  }

  // Complementary fill/textGradient clearing so switching between solid and gradient never leaves stale paint.
  if (override.gradient && override.gradient.stops.length > 0 && override.background === undefined) {
    delete merged.background;
  } else if (
    typeof override.background === "string" &&
    override.background.trim() !== "" &&
    !hasValidGradientStops(override.gradient)
  ) {
    if (!Object.prototype.hasOwnProperty.call(ovRec, "gradient")) {
      delete merged.gradient;
    }
  }

  if (
    override.textGradient &&
    override.textGradient.stops.length > 0 &&
    override.foreground === undefined
  ) {
    delete merged.foreground;
  } else if (
    typeof override.foreground === "string" &&
    override.foreground.trim() !== "" &&
    !hasValidGradientStops(override.textGradient)
  ) {
    if (!Object.prototype.hasOwnProperty.call(ovRec, "textGradient")) {
      delete merged.textGradient;
    }
  }

  const out = merged as InteractionStyleOverride;
  return isNonEmptyStateOverride(out) ? out : undefined;
}

export function mergeInteractionStates(
  base?: InteractionStatesMap,
  override?: InteractionStatesMap,
): InteractionStatesMap | undefined {
  if (!base && !override) return undefined;
  if (override !== undefined && Object.keys(override).length === 0) {
    // Full states clear tombstone.
    return undefined;
  }

  const out: InteractionStatesMap = {};
  for (const state of INTERACTION_STATES) {
    if (override && Object.prototype.hasOwnProperty.call(override, state)) {
      const ov = override[state];
      if (!ov || Object.keys(ov).length === 0) {
        // Explicit clear for this state.
        continue;
      }
      const merged = mergeStateOverride(base?.[state], ov);
      if (merged && isNonEmptyStateOverride(merged)) {
        out[state] = merged;
      }
    } else if (base?.[state] && isNonEmptyStateOverride(base[state])) {
      out[state] = cloneInteractionStateOverride(base[state])!;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Merges an incoming override layer's `states` onto an existing override layer's `states`
 * (used for mobile responsive overrides and component instance overrides) while preserving
 * `{}` tombstones that suppress states inherited from `baseStates` (desktop or master).
 */
export function mergeInteractionStatesOverride(
  existing: InteractionStatesMap | undefined,
  incoming: InteractionStatesMap | undefined,
  baseStates?: InteractionStatesMap,
): InteractionStatesMap | undefined {
  const baseHasAny = hasAnyInteractionStates(baseStates);

  if (incoming === undefined || Object.keys(incoming).length === 0) {
    return baseHasAny ? {} : undefined;
  }

  const out: InteractionStatesMap = {};
  if (existing && Object.keys(existing).length === 0 && baseHasAny) {
    // Existing was a full clear tombstone: expand into per-state tombstones for untouched states.
    for (const state of INTERACTION_STATES) {
      if (isNonEmptyStateOverride(baseStates?.[state])) {
        out[state] = {};
      }
    }
  } else if (existing) {
    for (const state of INTERACTION_STATES) {
      if (!Object.prototype.hasOwnProperty.call(existing, state)) continue;
      const existingOv = existing[state];
      if (existingOv === undefined) continue;
      out[state] =
        Object.keys(existingOv).length === 0
          ? {}
          : cloneInteractionStateOverride(existingOv)!;
    }
  }

  for (const state of INTERACTION_STATES) {
    if (!Object.prototype.hasOwnProperty.call(incoming, state)) continue;
    const incOv = incoming[state];
    if (incOv === undefined) {
      delete out[state];
      continue;
    }
    if (Object.keys(incOv).length === 0) {
      if (baseStates === undefined || isNonEmptyStateOverride(baseStates[state])) {
        out[state] = {};
      } else {
        delete out[state];
      }
      continue;
    }
    const existingState = out[state];
    const existingForMerge =
      existingState && Object.keys(existingState).length > 0 ? existingState : undefined;
    const merged = mergeStateOverride(existingForMerge, incOv);
    if (merged && isNonEmptyStateOverride(merged)) {
      out[state] = merged;
    } else {
      delete out[state];
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Resolves a node's preview `DesignNodeStyle` for a given editor state (`default` | `hover` | `active` | `focus`).
 * Never mutates `baseStyle`.
 */
export function resolveNodeStyleForState(
  baseStyle: DesignNodeStyle,
  state: EditorInteractionState,
): DesignNodeStyle {
  if (state === "default") return baseStyle;
  const stateOv = baseStyle.states?.[state];
  if (!stateOv || !isNonEmptyStateOverride(stateOv)) return baseStyle;

  const resolved: DesignNodeStyle = { ...baseStyle };
  const ovRec = stateOv as Record<string, unknown>;
  const dst = resolved as Record<string, unknown>;

  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    if (key === "tokenBindings" || key === "gradient" || key === "textGradient" || key === "effects" || key === "transform") {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(ovRec, key) && ovRec[key] !== undefined) {
      dst[key] = ovRec[key];
    }
  }

  // Merge tokenBindings cleanly
  if (baseStyle.tokenBindings !== undefined || stateOv.tokenBindings !== undefined) {
    const mergedBindings = mergeTokenBindings(baseStyle.tokenBindings, stateOv.tokenBindings);
    if (mergedBindings) resolved.tokenBindings = mergedBindings;
    else delete resolved.tokenBindings;
  }

  // Complementary background / gradient handling
  if (stateOv.gradient !== undefined) {
    if (isClearedGradientSentinel(stateOv.gradient)) {
      delete resolved.gradient;
    } else if (hasValidGradientStops(stateOv.gradient)) {
      resolved.gradient = stateOv.gradient;
      if (!stateOv.background) delete resolved.background;
    }
  } else if (typeof stateOv.background === "string" && stateOv.background.trim() !== "") {
    delete resolved.gradient;
  }

  // Complementary foreground / textGradient handling
  if (stateOv.textGradient !== undefined) {
    if (isClearedGradientSentinel(stateOv.textGradient)) {
      delete resolved.textGradient;
    } else if (hasValidGradientStops(stateOv.textGradient)) {
      resolved.textGradient = stateOv.textGradient;
      if (!stateOv.foreground) delete resolved.foreground;
    }
  } else if (typeof stateOv.foreground === "string" && stateOv.foreground.trim() !== "") {
    delete resolved.textGradient;
  }

  // Effects clear sentinel
  if (Array.isArray(stateOv.effects)) {
    if (stateOv.effects.length === 0) {
      delete resolved.effects;
      delete resolved.shadow;
    } else {
      resolved.effects = stateOv.effects;
    }
  }

  // Transform clear sentinel
  if (stateOv.transform !== undefined) {
    if (Object.keys(stateOv.transform).length === 0) {
      delete resolved.transform;
    } else {
      resolved.transform = stateOv.transform;
    }
  }

  return resolved;
}

/**
 * Computes an updated `InteractionStatesMap` after applying `patch` to `state`
 * relative to `baseStyle`. Filters out disallowed keys, handles tokenBindings
 * tombstones, and prunes values identical to `baseStyle`.
 */
export function patchInteractionStateStyle(
  baseStyle: DesignNodeStyle,
  state: InteractionState,
  patch: Partial<DesignNodeStyle>,
): InteractionStatesMap | undefined {
  const filteredPatch: Partial<DesignNodeStyle> = {};
  const patchRec = patch as Record<string, unknown>;
  const filteredRec = filteredPatch as Record<string, unknown>;

  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    if (Object.prototype.hasOwnProperty.call(patchRec, key)) {
      filteredRec[key] = patchRec[key];
    }
  }

  const { set, drop } = overridePatch(filteredPatch, baseStyle);
  const nextOv: Record<string, unknown> = {
    ...(cloneInteractionStateOverride(baseStyle.states?.[state]) ?? {}),
  };

  // Handle tokenBindings per-key merging with baseStyle.tokenBindings
  if (Object.prototype.hasOwnProperty.call(filteredRec, "tokenBindings")) {
    const baseBindings = baseStyle.tokenBindings;
    const rawBindings = filteredPatch.tokenBindings;
    if (rawBindings === undefined) {
      const tombstones: TokenBindings = {};
      for (const [k, v] of Object.entries(baseBindings ?? {})) {
        if (STATE_BINDABLE_KEYS.has(k as BindableStyleKey) && typeof v === "string" && v.length > 0) {
          tombstones[k as BindableStyleKey] = "";
        }
      }
      if (Object.keys(tombstones).length > 0) nextOv.tokenBindings = tombstones;
      else delete nextOv.tokenBindings;
    } else if (rawBindings && typeof rawBindings === "object") {
      const entries = Object.entries(rawBindings);
      if (entries.length === 0) {
        const hasBase = Object.entries(baseBindings ?? {}).some(
          ([k, v]) => STATE_BINDABLE_KEYS.has(k as BindableStyleKey) && typeof v === "string" && v.length > 0,
        );
        if (hasBase) nextOv.tokenBindings = {};
        else delete nextOv.tokenBindings;
      } else {
        const mergedBindings: TokenBindings = {
          ...((nextOv.tokenBindings as TokenBindings | undefined) ?? {}),
        };
        for (const [rawKey, rawVal] of entries) {
          if (!STATE_BINDABLE_KEYS.has(rawKey as BindableStyleKey)) continue;
          const k = rawKey as BindableStyleKey;
          if (typeof rawVal === "string" && rawVal.length > 0) {
            if (baseBindings?.[k] === rawVal) {
              delete mergedBindings[k];
            } else {
              mergedBindings[k] = rawVal;
            }
          } else if (baseBindings?.[k]) {
            mergedBindings[k] = "";
          } else {
            delete mergedBindings[k];
          }
        }
        if (Object.keys(mergedBindings).length > 0) nextOv.tokenBindings = mergedBindings;
        else delete nextOv.tokenBindings;
      }
    } else {
      delete nextOv.tokenBindings;
    }
  }

  const baseHasActiveGradient = Boolean(
    baseStyle.gradient && Array.isArray(baseStyle.gradient.stops) && baseStyle.gradient.stops.length > 0,
  );
  const baseHasActiveTextGradient = Boolean(
    baseStyle.textGradient &&
      Array.isArray(baseStyle.textGradient.stops) &&
      baseStyle.textGradient.stops.length > 0,
  );

  for (const [key, val] of Object.entries(set)) {
    if (key === "tokenBindings") continue;
    nextOv[key] = val;
  }
  for (const key of drop) {
    if (key === "tokenBindings") continue;
    if (key === "gradient" && baseHasActiveGradient) {
      nextOv.gradient = { type: "linear", stops: [] };
      continue;
    }
    if (key === "textGradient" && baseHasActiveTextGradient) {
      nextOv.textGradient = { type: "linear", stops: [] };
      continue;
    }
    delete nextOv[key];
  }

  // Complementary gradient/solid cleanup within the state override
  const writingSolidBg =
    Object.prototype.hasOwnProperty.call(set, "background") &&
    typeof set.background === "string" &&
    set.background.trim() !== "" &&
    !hasValidGradientStops(set.gradient as GradientValue | undefined);
  if (writingSolidBg) {
    if (baseHasActiveGradient) {
      nextOv.gradient = { type: "linear", stops: [] };
    } else if (!Object.prototype.hasOwnProperty.call(filteredRec, "gradient")) {
      delete nextOv.gradient;
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, "gradient") &&
    hasValidGradientStops(set.gradient) &&
    !Object.prototype.hasOwnProperty.call(filteredRec, "background")
  ) {
    delete nextOv.background;
  }

  const writingSolidFg =
    Object.prototype.hasOwnProperty.call(set, "foreground") &&
    typeof set.foreground === "string" &&
    set.foreground.trim() !== "" &&
    !hasValidGradientStops(set.textGradient as GradientValue | undefined);
  if (writingSolidFg) {
    if (baseHasActiveTextGradient) {
      nextOv.textGradient = { type: "linear", stops: [] };
    } else if (!Object.prototype.hasOwnProperty.call(filteredRec, "textGradient")) {
      delete nextOv.textGradient;
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(set, "textGradient") &&
    hasValidGradientStops(set.textGradient) &&
    !Object.prototype.hasOwnProperty.call(filteredRec, "foreground")
  ) {
    delete nextOv.foreground;
  }

  // When base has an active gradient/textGradient and the state overrides it with a solid
  // color, keep BOTH the solid color and the empty-stops clear sentinel — even when the solid
  // color matches a leftover baseStyle.background / baseStyle.foreground.
  const stateClearsBaseGradient =
    baseHasActiveGradient &&
    (isClearedGradientSentinel(nextOv.gradient as GradientValue | undefined) ||
      (typeof nextOv.background === "string" &&
        nextOv.background.trim() !== "" &&
        !hasValidGradientStops(nextOv.gradient as GradientValue | undefined)));
  if (stateClearsBaseGradient && !isClearedGradientSentinel(nextOv.gradient as GradientValue | undefined)) {
    nextOv.gradient = { type: "linear", stops: [] };
  }

  const stateClearsBaseTextGradient =
    baseHasActiveTextGradient &&
    (isClearedGradientSentinel(nextOv.textGradient as GradientValue | undefined) ||
      (typeof nextOv.foreground === "string" &&
        nextOv.foreground.trim() !== "" &&
        !hasValidGradientStops(nextOv.textGradient as GradientValue | undefined)));
  if (
    stateClearsBaseTextGradient &&
    !isClearedGradientSentinel(nextOv.textGradient as GradientValue | undefined)
  ) {
    nextOv.textGradient = { type: "linear", stops: [] };
  }

  // Drop keys whose value strictly matches baseStyle[key]
  const baseRec = baseStyle as Record<string, unknown>;
  for (const key of Object.keys(nextOv)) {
    if (key === "tokenBindings") continue;
    if (stateClearsBaseGradient && (key === "background" || key === "gradient")) continue;
    if (stateClearsBaseTextGradient && (key === "foreground" || key === "textGradient")) continue;
    const val = nextOv[key];
    if (val === undefined) {
      delete nextOv[key];
      continue;
    }
    if (val === baseRec[key] || JSON.stringify(val) === JSON.stringify(baseRec[key])) {
      delete nextOv[key];
    }
  }

  const nextStates: InteractionStatesMap = { ...(cloneInteractionStates(baseStyle.states) ?? {}) };
  const typedOv = nextOv as InteractionStyleOverride;
  if (isNonEmptyStateOverride(typedOv)) {
    nextStates[state] = typedOv;
  } else {
    delete nextStates[state];
  }

  return Object.keys(nextStates).length > 0 ? nextStates : undefined;
}

/**
 * Clears one interaction state.
 * - For desktop/master edits (`!baseStates?.[state]`): removes `state` from the map.
 * - For mobile/instance overrides where `baseStates?.[state]` exists: stores `{}`
 *   clear tombstone so JSON persistence preserves clearing over the base/master state.
 */
export function clearInteractionState(
  states: InteractionStatesMap | undefined,
  state: InteractionState,
  baseStates?: InteractionStatesMap,
): InteractionStatesMap | undefined {
  const next: InteractionStatesMap = { ...(cloneInteractionStates(states) ?? {}) };
  if (baseStates && isNonEmptyStateOverride(baseStates[state])) {
    next[state] = {};
    return next;
  }
  delete next[state];
  return Object.keys(next).length > 0 ? next : undefined;
}

function stateRevertValueForKey(
  key: keyof InteractionStyleOverride,
  baseStyle: DesignNodeStyle,
): unknown {
  if (key === "gradient") {
    return hasValidGradientStops(baseStyle.gradient)
      ? cloneGradient(baseStyle.gradient!)
      : { type: "linear", stops: [] };
  }
  if (key === "textGradient") {
    return hasValidGradientStops(baseStyle.textGradient)
      ? cloneGradient(baseStyle.textGradient!)
      : { type: "linear", stops: [] };
  }
  const baseVal = (baseStyle as Record<string, unknown>)[key];
  if (baseVal !== undefined) {
    if (key === "effects" && Array.isArray(baseVal)) {
      return (baseVal as EffectEntry[]).map((e) => ({ ...e }));
    }
    if (key === "transform" && baseVal && typeof baseVal === "object") {
      return cloneTransform(baseVal as TransformValue);
    }
    if (key === "transformOrigin" && baseVal && typeof baseVal === "object") {
      return { ...(baseVal as { x: number; y: number }) };
    }
    if (key === "clipPath" && baseVal && typeof baseVal === "object") {
      return cloneClipPath(baseVal as ClipPathValue);
    }
    return baseVal;
  }
  if (key in OVERRIDE_CLEARED_VALUE) {
    return OVERRIDE_CLEARED_VALUE[key as keyof DesignNodeStyle];
  }
  if (key === "accent" || key === "muted") return "";
  if (key === "textDecoration") return "none";
  if (key === "fontWeight") return 400;
  return undefined;
}

/**
 * Builds a reducer-ready per-state delta (`{ [state]: delta }`) that updates keys
 * in `nextStored` and marks keys removed since `existingStored` as `undefined`.
 * When `preserveInheritance` is true (mobile / instance child layers), an empty `nextStored`
 * emits key deletions (`{ [k]: undefined }`) or `undefined` instead of `{}` so the layer
 * falls back cleanly to inheriting Master/Desktop instead of writing a clear-all tombstone.
 */
export function buildSparseStateDelta(
  existingStored: InteractionStyleOverride | undefined,
  nextStored: InteractionStyleOverride | undefined,
  opts?: { preserveInheritance?: boolean },
): InteractionStyleOverride | undefined {
  if (!nextStored || !isNonEmptyStateOverride(nextStored)) {
    if (opts?.preserveInheritance) {
      if (!existingStored || Object.keys(existingStored).length === 0) {
        return undefined;
      }
      const dropAll: Record<string, unknown> = {};
      for (const key of Object.keys(existingStored)) {
        dropAll[key] = undefined;
      }
      return dropAll as InteractionStyleOverride;
    }
    return {};
  }

  const delta: Record<string, unknown> = { ...nextStored };
  if (existingStored) {
    for (const key of Object.keys(existingStored)) {
      if (!(key in nextStored)) {
        delta[key] = undefined;
      }
    }
    if (
      existingStored.tokenBindings &&
      nextStored.tokenBindings &&
      Object.keys(nextStored.tokenBindings).length > 0
    ) {
      const mergedBindings: Record<string, unknown> = { ...nextStored.tokenBindings };
      for (const bindKey of Object.keys(existingStored.tokenBindings) as BindableStyleKey[]) {
        if (!(bindKey in nextStored.tokenBindings)) {
          mergedBindings[bindKey] = undefined;
        }
      }
      delta.tokenBindings = mergedBindings;
    }
  }
  return delta as InteractionStyleOverride;
}

/**
 * Computes a sparse per-key state override delta for Desktop, Mobile, or Component Instance Child
 * edits without snapshotting untouched inherited Master/Desktop state keys.
 * When clearing or matching-base over an inherited state key, stores the base value or
 * `OVERRIDE_CLEARED_VALUE` sentinel so `mergeInteractionStates` overrides Master/Desktop
 * cleanly and survives JSON persistence.
 */
export function computeSparseStateOverrideDelta(params: {
  baseStyle: DesignNodeStyle;
  state: InteractionState;
  patch: Partial<DesignNodeStyle>;
  storedStateOverride: InteractionStyleOverride | undefined;
  inheritedStateOverride: InteractionStyleOverride | undefined;
  isOverrideLayer: boolean;
}): {
  delta: InteractionStyleOverride | undefined;
  nextStored: InteractionStyleOverride | undefined;
  changed: boolean;
} {
  const {
    baseStyle,
    state,
    patch,
    storedStateOverride,
    inheritedStateOverride,
    isOverrideLayer,
  } = params;

  if (!isOverrideLayer) {
    const baseWithState: DesignNodeStyle = storedStateOverride
      ? { ...baseStyle, states: { [state]: storedStateOverride } }
      : { ...baseStyle, states: undefined };
    const nextStates = patchInteractionStateStyle(baseWithState, state, patch);
    const nextOv = nextStates?.[state];
    const changed = JSON.stringify(nextOv ?? null) !== JSON.stringify(storedStateOverride ?? null);
    if (!changed) {
      return { delta: undefined, nextStored: storedStateOverride, changed: false };
    }
    return {
      delta: buildSparseStateDelta(storedStateOverride, nextOv, { preserveInheritance: false }),
      nextStored: nextOv,
      changed: true,
    };
  }

  const resolvedExistingOv = mergeStateOverride(inheritedStateOverride, storedStateOverride);
  const baseWithResolved: DesignNodeStyle = resolvedExistingOv
    ? { ...baseStyle, states: { [state]: resolvedExistingOv } }
    : { ...baseStyle, states: undefined };
  const nextResolvedStates = patchInteractionStateStyle(baseWithResolved, state, patch);
  const nextResolvedOv = nextResolvedStates?.[state];

  if (JSON.stringify(nextResolvedOv ?? null) === JSON.stringify(resolvedExistingOv ?? null)) {
    return { delta: undefined, nextStored: storedStateOverride, changed: false };
  }

  const wasFullClearTombstone =
    storedStateOverride !== undefined && Object.keys(storedStateOverride).length === 0;
  const nextStored: Record<string, unknown> =
    storedStateOverride && Object.keys(storedStateOverride).length > 0
      ? (cloneInteractionStateOverride(storedStateOverride) as Record<string, unknown>)
      : {};

  const prevRec = (resolvedExistingOv ?? {}) as Record<string, unknown>;
  const nextRec = (nextResolvedOv ?? {}) as Record<string, unknown>;
  const inhRec = (inheritedStateOverride ?? {}) as Record<string, unknown>;

  for (const key of INTERACTION_STATE_STYLE_KEY_LIST) {
    if (key === "tokenBindings") {
      const prevTb = resolvedExistingOv?.tokenBindings;
      const nextTb = nextResolvedOv?.tokenBindings;
      const inhTb = inheritedStateOverride?.tokenBindings;
      const tbChanged = JSON.stringify(nextTb ?? null) !== JSON.stringify(prevTb ?? null);
      const needsTbTombstoneKeep =
        wasFullClearTombstone && inhTb !== undefined && nextTb === undefined;
      if (!tbChanged && !needsTbTombstoneKeep) continue;

      if (nextTb !== undefined && Object.keys(nextTb).length === 0) {
        nextStored.tokenBindings = {};
      } else {
        const storedTb: TokenBindings = {};
        for (const bk of STATE_BINDABLE_KEYS) {
          const targetVal = nextTb?.[bk];
          const inhVal = inhTb?.[bk];
          if (targetVal === inhVal) continue;
          if (targetVal !== undefined) {
            storedTb[bk] = targetVal;
          } else if (inhVal !== undefined) {
            const baseBinding = baseStyle.tokenBindings?.[bk];
            storedTb[bk] = typeof baseBinding === "string" && baseBinding.length > 0 ? baseBinding : "";
          }
        }
        if (Object.keys(storedTb).length > 0) nextStored.tokenBindings = storedTb;
        else delete nextStored.tokenBindings;
      }
      continue;
    }

    const prevVal = prevRec[key];
    const nextVal = nextRec[key];
    const inhVal = inhRec[key];
    const keyChanged = JSON.stringify(nextVal ?? null) !== JSON.stringify(prevVal ?? null);
    const needsTombstoneKeep = wasFullClearTombstone && inhVal !== undefined && nextVal === undefined;
    if (!keyChanged && !needsTombstoneKeep) continue;

    if (nextVal !== undefined) {
      nextStored[key] = nextVal;
    } else if (inhVal === undefined) {
      delete nextStored[key];
    } else {
      // `nextVal` is undefined while `inheritedStateOverride` defines `key`.
      // Check complementary paint auto-clearing in mergeStateOverride first.
      if (key === "background" && hasValidGradientStops(nextResolvedOv?.gradient)) {
        delete nextStored.background;
      } else if (
        key === "gradient" &&
        typeof nextResolvedOv?.background === "string" &&
        nextResolvedOv.background.trim() !== ""
      ) {
        delete nextStored.gradient;
      } else if (key === "foreground" && hasValidGradientStops(nextResolvedOv?.textGradient)) {
        delete nextStored.foreground;
      } else if (
        key === "textGradient" &&
        typeof nextResolvedOv?.foreground === "string" &&
        nextResolvedOv.foreground.trim() !== ""
      ) {
        delete nextStored.textGradient;
      } else {
        const revertVal = stateRevertValueForKey(key, baseStyle);
        if (revertVal !== undefined) {
          nextStored[key] = revertVal;
        } else {
          delete nextStored[key];
        }
      }
    }
  }

  const typedNext = nextStored as InteractionStyleOverride;
  const cleanedNext = isNonEmptyStateOverride(typedNext) ? typedNext : undefined;
  const storedChanged =
    JSON.stringify(cleanedNext ?? null) !== JSON.stringify(storedStateOverride ?? null);
  if (!storedChanged) {
    return { delta: undefined, nextStored: storedStateOverride, changed: false };
  }

  return {
    delta: buildSparseStateDelta(storedStateOverride, cleanedNext, { preserveInheritance: true }),
    nextStored: cleanedNext,
    changed: true,
  };
}

// ─── Strict Sanitization ─────────────────────────────────────────────────────

/**
 * Strict CSS color allowlist for outline and state color fields.
 * Permits hex, rgb/rgba, hsl/hsla, oklch/oklab/lch/lab, safe CSS named colors
 * (including `transparent` and `currentColor`), and safe `var(--name[, fallback])`.
 * Rejects control chars, `;`, `{`, `}`, `<`, `>`, `\`, `/*`, `url(`, `expression(`,
 * `javascript:`, `data:`, and unbalanced parentheses.
 */
export function isSafeOutlineColor(color: string): boolean {
  if (typeof color !== "string") return false;
  if (CONTROL_CHAR_RE.test(color)) return false;
  const trimmed = color.trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (UNSAFE_CSS_DECL_RE.test(trimmed)) return false;
  if (!hasBalancedParens(trimmed)) return false;

  if (isSafeGradientColor(trimmed)) return true;

  const varMatch = SAFE_VAR_EXPR_RE.exec(trimmed);
  if (varMatch) {
    const varName = varMatch[1]!;
    if (!isSafeCssVarName(varName)) return false;
    const fallback = varMatch[2]?.trim();
    if (fallback !== undefined && fallback.length > 0) {
      return isSafeGradientColor(fallback);
    }
    return true;
  }

  return false;
}

function sanitizeStateGradient(raw: unknown): GradientValue | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  if (src.type !== "linear" && src.type !== "radial" && src.type !== "conic") return undefined;

  if (Array.isArray(src.stops) && src.stops.length === 0) {
    return { type: src.type, stops: [] };
  }
  if (!Array.isArray(src.stops) || src.stops.length < 2) return undefined;

  const stops = (src.stops as Array<Record<string, unknown>>).map((stop) => ({
    color:
      typeof stop?.color === "string" && isSafeGradientColor(stop.color)
        ? stop.color.trim()
        : "#000000",
    position: clamp(
      typeof stop?.position === "number" && Number.isFinite(stop.position) ? stop.position : 0,
      0,
      100,
    ),
  }));

  const g: GradientValue = { type: src.type, stops };
  if (src.interpolation === "srgb" || src.interpolation === "oklch") {
    g.interpolation = src.interpolation;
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
      x: clamp(typeof pos.x === "number" && Number.isFinite(pos.x) ? pos.x : 50, 0, 100),
      y: clamp(typeof pos.y === "number" && Number.isFinite(pos.y) ? pos.y : 50, 0, 100),
    };
  }
  return g;
}

function sanitizeStateEffects(raw: unknown): EffectEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  const out: EffectEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fx = entry as Record<string, unknown>;
    const type = fx.type;
    const id = typeof fx.id === "string" && fx.id.length > 0 ? fx.id : `fx-state-${i}`;
    const enabled = typeof fx.enabled === "boolean" ? fx.enabled : true;

    if (type === "dropShadow" || type === "innerShadow") {
      const color =
        typeof fx.color === "string" && isSafeOutlineColor(fx.color)
          ? fx.color.trim()
          : "rgba(0,0,0,0.15)";
      const x = typeof fx.x === "number" && Number.isFinite(fx.x) ? fx.x : 0;
      const y = typeof fx.y === "number" && Number.isFinite(fx.y) ? fx.y : 0;
      const blur = typeof fx.blur === "number" && Number.isFinite(fx.blur) ? Math.max(0, fx.blur) : 0;
      const spread = typeof fx.spread === "number" && Number.isFinite(fx.spread) ? fx.spread : 0;
      out.push({ id, type, enabled, x, y, blur, spread, color });
    } else if (type === "layerBlur" || type === "backgroundBlur") {
      const radius =
        typeof fx.radius === "number" && Number.isFinite(fx.radius) ? Math.max(0, fx.radius) : 0;
      out.push({ id, type, enabled, radius });
    }
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeStateClipPath(raw: unknown): ClipPathValue | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const cp = raw as Record<string, unknown>;
  const cNum = (v: unknown, min: number, max: number, def: number) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(v, min, max) : def;

  if (cp.type === "circle") {
    const c = (cp.circle && typeof cp.circle === "object" ? cp.circle : {}) as Record<string, unknown>;
    return {
      type: "circle",
      circle: {
        radius: cNum(c.radius, 0, 100, 50),
        cx: cNum(c.cx, 0, 100, 50),
        cy: cNum(c.cy, 0, 100, 50),
      },
    };
  }
  if (cp.type === "ellipse") {
    const e = (cp.ellipse && typeof cp.ellipse === "object" ? cp.ellipse : {}) as Record<string, unknown>;
    return {
      type: "ellipse",
      ellipse: {
        rx: cNum(e.rx, 0, 100, 50),
        ry: cNum(e.ry, 0, 100, 50),
        cx: cNum(e.cx, 0, 100, 50),
        cy: cNum(e.cy, 0, 100, 50),
      },
    };
  }
  if (cp.type === "inset") {
    const i = (cp.inset && typeof cp.inset === "object" ? cp.inset : {}) as Record<string, unknown>;
    return {
      type: "inset",
      inset: {
        top: cNum(i.top, 0, 100, 0),
        right: cNum(i.right, 0, 100, 0),
        bottom: cNum(i.bottom, 0, 100, 0),
        left: cNum(i.left, 0, 100, 0),
        ...(i.borderRadius !== undefined ? { borderRadius: cNum(i.borderRadius, 0, 999, 0) } : {}),
      },
    };
  }
  if (cp.type === "polygon" && Array.isArray(cp.polygon) && cp.polygon.length >= 3) {
    return {
      type: "polygon",
      polygon: cp.polygon.map((pt) => {
        const p = (pt && typeof pt === "object" ? pt : {}) as Record<string, unknown>;
        return {
          x: cNum(p.x, 0, 100, 50),
          y: cNum(p.y, 0, 100, 50),
        };
      }),
    };
  }
  return undefined;
}

export function sanitizeInteractionStateOverride(
  raw: unknown,
  opts?: { isOverride?: boolean },
): InteractionStyleOverride | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;

  if (opts?.isOverride && Object.keys(src).length === 0) {
    return {};
  }

  const out: InteractionStyleOverride = {};

  for (const colorKey of ["background", "foreground", "accent", "muted", "borderColor", "outlineColor"] as const) {
    const val = src[colorKey];
    if (typeof val !== "string") continue;
    if (val === "") {
      out[colorKey] = "";
    } else if (isSafeOutlineColor(val)) {
      out[colorKey] = val.trim();
    }
  }

  if (typeof src.outlineWidth === "number" && Number.isFinite(src.outlineWidth)) {
    out.outlineWidth = clamp(src.outlineWidth, 0, 16);
  }
  if (typeof src.outlineOffset === "number" && Number.isFinite(src.outlineOffset)) {
    out.outlineOffset = clamp(src.outlineOffset, -16, 32);
  }
  if (typeof src.borderWidth === "number" && Number.isFinite(src.borderWidth)) {
    out.borderWidth = clamp(src.borderWidth, 0, 64);
  }

  if (typeof src.borderRadius === "number" && Number.isFinite(src.borderRadius)) {
    out.borderRadius = clamp(src.borderRadius, 0, 9999);
  } else if (typeof src.borderRadius === "string") {
    const str = src.borderRadius.trim();
    const parts = str.split(/\s+/);
    const validPart = /^\d+(?:\.\d+)?(%|px)?$/;
    if (parts.length === 4 && parts.every((p) => validPart.test(p))) {
      out.borderRadius = str;
    } else if (validPart.test(str)) {
      out.borderRadius = str.endsWith("%") ? str : parseFloat(str);
    }
  }

  if (typeof src.fontWeight === "number" && Number.isFinite(src.fontWeight)) {
    out.fontWeight = clamp(Math.round(src.fontWeight), 100, 900);
  }
  if (typeof src.textDecoration === "string" && VALID_TEXT_DECORATIONS.has(src.textDecoration)) {
    out.textDecoration = src.textDecoration as InteractionStyleOverride["textDecoration"];
  }
  if (typeof src.letterSpacing === "number" && Number.isFinite(src.letterSpacing)) {
    out.letterSpacing = clamp(src.letterSpacing, -2, 5);
  }
  if (typeof src.opacity === "number" && Number.isFinite(src.opacity)) {
    out.opacity = clamp(src.opacity, 0, 1);
  }
  if (typeof src.blur === "number" && Number.isFinite(src.blur)) {
    out.blur = clamp(src.blur, 0, 200);
  }

  if (typeof src.shadow === "string") {
    if (src.shadow === "") {
      out.shadow = "";
    } else {
      const safeShadow = sanitizeCssDeclValue(src.shadow);
      if (safeShadow) out.shadow = safeShadow;
    }
  }

  if ("effects" in src && src.effects !== undefined) {
    const cleanEffects = sanitizeStateEffects(src.effects);
    if (cleanEffects !== undefined) out.effects = cleanEffects;
  }

  if ("gradient" in src && src.gradient !== undefined) {
    const cleanGradient = sanitizeStateGradient(src.gradient);
    if (cleanGradient) out.gradient = cleanGradient;
  }
  if ("textGradient" in src && src.textGradient !== undefined) {
    const cleanTextGradient = sanitizeStateGradient(src.textGradient);
    if (cleanTextGradient) out.textGradient = cleanTextGradient;
  }

  if (typeof src.blendMode === "string" && VALID_BLEND_MODES.has(src.blendMode)) {
    out.blendMode = src.blendMode as InteractionStyleOverride["blendMode"];
  }

  if ("clipPath" in src && src.clipPath !== undefined) {
    const cleanClip = sanitizeStateClipPath(src.clipPath);
    if (cleanClip) out.clipPath = cleanClip;
  }

  if (src.transform && typeof src.transform === "object" && !Array.isArray(src.transform)) {
    const t = src.transform as Record<string, unknown>;
    const cleanT: TransformValue = {};
    if (typeof t.rotate === "number" && Number.isFinite(t.rotate)) {
      cleanT.rotate = ((t.rotate % 360) + 360) % 360;
    }
    if (typeof t.scale === "number" && Number.isFinite(t.scale)) {
      const c = clamp(t.scale, 0.01, 10);
      cleanT.scale = { x: c, y: c };
    } else if (t.scale && typeof t.scale === "object" && !Array.isArray(t.scale)) {
      const sc = t.scale as Record<string, unknown>;
      if (
        typeof sc.x === "number" &&
        typeof sc.y === "number" &&
        Number.isFinite(sc.x) &&
        Number.isFinite(sc.y)
      ) {
        cleanT.scale = { x: clamp(sc.x, 0.01, 10), y: clamp(sc.y, 0.01, 10) };
      }
    }
    if (cleanT.rotate !== undefined || cleanT.scale !== undefined || Object.keys(t).length === 0) {
      out.transform = cleanT;
    }
  }

  if (
    src.transformOrigin &&
    typeof src.transformOrigin === "object" &&
    !Array.isArray(src.transformOrigin)
  ) {
    const o = src.transformOrigin as Record<string, unknown>;
    if (
      typeof o.x === "number" &&
      typeof o.y === "number" &&
      Number.isFinite(o.x) &&
      Number.isFinite(o.y)
    ) {
      out.transformOrigin = { x: clamp(o.x, 0, 100), y: clamp(o.y, 0, 100) };
    }
  }

  if ("tokenBindings" in src && src.tokenBindings !== undefined) {
    const rawBindings = src.tokenBindings;
    if (
      rawBindings &&
      typeof rawBindings === "object" &&
      !Array.isArray(rawBindings) &&
      Object.keys(rawBindings as Record<string, unknown>).length === 0
    ) {
      out.tokenBindings = {};
    } else {
      const cleanBindings = sanitizeTokenBindings(rawBindings, { isOverride: true });
      if (cleanBindings) {
        const filtered: TokenBindings = {};
        for (const [k, v] of Object.entries(cleanBindings)) {
          if (STATE_BINDABLE_KEYS.has(k as BindableStyleKey) && typeof v === "string") {
            filtered[k as BindableStyleKey] = v;
          }
        }
        if (Object.keys(filtered).length > 0) out.tokenBindings = filtered;
      }
    }
  }

  return isNonEmptyStateOverride(out) ? out : undefined;
}

export function sanitizeInteractionStates(
  raw: unknown,
  opts?: { isOverride?: boolean },
): InteractionStatesMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;

  if (opts?.isOverride && Object.keys(src).length === 0) {
    return {};
  }

  const out: InteractionStatesMap = {};
  for (const state of INTERACTION_STATES) {
    if (!Object.prototype.hasOwnProperty.call(src, state)) continue;
    const rawOv = src[state];
    if (
      rawOv &&
      typeof rawOv === "object" &&
      !Array.isArray(rawOv) &&
      Object.keys(rawOv as Record<string, unknown>).length === 0
    ) {
      if (opts?.isOverride) {
        out[state] = {};
      }
      continue;
    }
    const cleanOv = sanitizeInteractionStateOverride(rawOv, { isOverride: true });
    if (cleanOv && isNonEmptyStateOverride(cleanOv)) {
      out[state] = cleanOv;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

// ─── Tree Inspection ─────────────────────────────────────────────────────────

export function nodeHasInteractionStates(node: DesignNode, breakpoint?: Breakpoint): boolean {
  if (breakpoint) {
    const effective = resolveEffectiveStyle(node, breakpoint);
    return hasAnyInteractionStates(effective.states);
  }
  if (hasAnyInteractionStates(node.style?.states)) return true;
  if (hasAnyInteractionStates(node.responsiveOverrides?.mobile?.states)) return true;
  return false;
}

export function treeHasInteractionStates(tree: DesignNode, breakpoint?: Breakpoint): boolean {
  if (nodeHasInteractionStates(tree, breakpoint)) return true;
  if (tree.children) {
    for (const child of tree.children) {
      if (treeHasInteractionStates(child, breakpoint)) return true;
    }
  }
  return false;
}

export function nodeNeedsInteractiveTabIndex(node: DesignNode): boolean {
  const hasDesktopFocus = isNonEmptyStateOverride(node.style?.states?.focus);
  const hasMobileFocus = isNonEmptyStateOverride(
    node.responsiveOverrides?.mobile?.states?.focus,
  );
  if (!hasDesktopFocus && !hasMobileFocus) return false;
  if (node.type === "button") return false;
  if (safeLinkHref(node.content?.href)) return false;
  return true;
}

// ─── Scoped CSS Declarations & Sheet Compiler ────────────────────────────────

function sanitizeFallbackForVar(raw: string | number | undefined): string | number | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed && isSafeVariableColor(trimmed) ? trimmed : undefined;
  }
  return undefined;
}

function resolveStateTokenCssRef(
  key: BindableStyleKey,
  stateOverride: InteractionStyleOverride,
  baseStyle: DesignNodeStyle,
  variableStore?: DesignVariableStore,
): string | undefined {
  const binding = stateOverride.tokenBindings?.[key];
  if (typeof binding !== "string" || binding.length === 0) return undefined;

  const rawFallback =
    (stateOverride as Record<string, unknown>)[key] ?? (baseStyle as Record<string, unknown>)[key];
  const fallbackVal =
    typeof rawFallback === "string" || typeof rawFallback === "number" ? rawFallback : undefined;

  if (variableStore) {
    const variable = findVariableById(variableStore, binding);
    if (!variable || !isSafeCssVarName(variable.cssVar)) return undefined;
    const resolvedFallback = sanitizeFallbackForVar(
      resolveVariableValue(variableStore, binding) ?? fallbackVal,
    );
    const ref = formatVariableCssRef(variable, resolvedFallback);
    return ref || undefined;
  }

  const scope = SCOPE_FOR_STYLE_KEY[key];
  const cssVar = normalizeCssVarName(binding, scope);
  if (!isSafeCssVarName(cssVar)) return undefined;
  const safeFallback = sanitizeFallbackForVar(fallbackVal);
  if (safeFallback === undefined || safeFallback === "") return `var(${cssVar})`;
  const formatted =
    typeof safeFallback === "number"
      ? `${safeFallback}px`
      : scope !== "color" && /^\d+(?:\.\d+)?$/.test(safeFallback)
        ? `${safeFallback}px`
        : safeFallback;
  return `var(${cssVar}, ${formatted})`;
}

export function interactionStateToCssDeclarations(
  stateOverride: InteractionStyleOverride,
  baseStyle: DesignNodeStyle,
  variableStore?: DesignVariableStore,
): {
  declarations: Record<string, string>;
  textGradientDeclarations?: Record<string, string>;
} {
  const declarations: Record<string, string> = {};
  let textGradientDeclarations: Record<string, string> | undefined;

  const setDecl = (prop: string, val: string | undefined) => {
    if (!val) return;
    const safe = sanitizeCssDeclValue(val);
    if (safe) declarations[prop] = safe;
  };

  const clearedAllBindings =
    stateOverride.tokenBindings !== undefined &&
    Object.keys(stateOverride.tokenBindings).length === 0;
  const clearedTokenKey = (key: BindableStyleKey): boolean =>
    stateOverride.tokenBindings?.[key] === "" ||
    (clearedAllBindings && Boolean(baseStyle.tokenBindings?.[key]));

  // ── Background / Gradient ──
  const hasStateGradient = hasValidGradientStops(stateOverride.gradient);
  const clearedStateGradient = isClearedGradientSentinel(stateOverride.gradient);
  const baseHasGradient = hasValidGradientStops(baseStyle.gradient);
  const bgVarRef = resolveStateTokenCssRef("background", stateOverride, baseStyle, variableStore);

  if (hasStateGradient) {
    const gCss = gradientToCss(stateOverride.gradient!);
    if (gCss) {
      setDecl("background-color", "transparent");
      setDecl("background", gCss);
    }
  } else if (bgVarRef) {
    if (baseHasGradient || clearedStateGradient) setDecl("background-image", "none");
    setDecl("background-color", bgVarRef);
  } else if (stateOverride.background !== undefined) {
    if (baseHasGradient || clearedStateGradient) setDecl("background-image", "none");
    if (stateOverride.background === "") {
      setDecl("background-color", "transparent");
    } else if (isSafeOutlineColor(stateOverride.background)) {
      setDecl("background-color", stateOverride.background);
    }
  } else if (clearedStateGradient) {
    setDecl("background-image", "none");
    if (baseStyle.background && isSafeOutlineColor(baseStyle.background)) {
      setDecl("background-color", baseStyle.background);
    }
  } else if (clearedTokenKey("background") && baseStyle.background) {
    if (isSafeOutlineColor(baseStyle.background)) {
      setDecl("background-color", baseStyle.background);
    }
  }

  // ── Foreground / Text Gradient ──
  const hasStateTextGradient = hasValidGradientStops(stateOverride.textGradient);
  const clearedStateTextGradient = isClearedGradientSentinel(stateOverride.textGradient);
  const baseHasTextGradient = hasValidGradientStops(baseStyle.textGradient);
  const fgVarRef = resolveStateTokenCssRef("foreground", stateOverride, baseStyle, variableStore);

  if (hasStateTextGradient) {
    const tgCss = gradientToCss(stateOverride.textGradient!);
    const safeTg = tgCss ? sanitizeCssDeclValue(tgCss) : null;
    if (safeTg) {
      textGradientDeclarations = {
        background: safeTg,
        "-webkit-background-clip": "text",
        "background-clip": "text",
        "-webkit-text-fill-color": "transparent",
        color: "transparent",
      };
    }
  } else if (
    fgVarRef ||
    stateOverride.foreground !== undefined ||
    clearedStateTextGradient ||
    clearedTokenKey("foreground")
  ) {
    let colorVal: string | undefined;
    if (fgVarRef) {
      colorVal = fgVarRef;
    } else if (stateOverride.foreground !== undefined) {
      colorVal =
        stateOverride.foreground === ""
          ? "inherit"
          : isSafeOutlineColor(stateOverride.foreground)
            ? stateOverride.foreground
            : undefined;
    } else if (baseStyle.foreground && isSafeOutlineColor(baseStyle.foreground)) {
      colorVal = baseStyle.foreground;
    }

    if (colorVal) setDecl("color", colorVal);
    if (baseHasTextGradient || clearedStateTextGradient) {
      const resetColor = (colorVal ? sanitizeCssDeclValue(colorVal) : null) ?? "currentColor";
      textGradientDeclarations = {
        background: "none",
        "-webkit-background-clip": "border-box",
        "background-clip": "border-box",
        "-webkit-text-fill-color": resetColor,
        color: resetColor,
      };
    }
  }

  // ── Border Color & Width ──
  const borderVarRef = resolveStateTokenCssRef("borderColor", stateOverride, baseStyle, variableStore);
  let hasBorderPaint = false;
  if (borderVarRef) {
    setDecl("border-color", borderVarRef);
    hasBorderPaint = true;
  } else if (stateOverride.borderColor !== undefined) {
    if (stateOverride.borderColor === "") {
      setDecl("border-color", "transparent");
    } else if (isSafeOutlineColor(stateOverride.borderColor)) {
      setDecl("border-color", stateOverride.borderColor);
      hasBorderPaint = true;
    }
  } else if (clearedTokenKey("borderColor") && baseStyle.borderColor) {
    if (isSafeOutlineColor(baseStyle.borderColor)) {
      setDecl("border-color", baseStyle.borderColor);
      hasBorderPaint = true;
    }
  }

  if (stateOverride.borderWidth !== undefined && Number.isFinite(stateOverride.borderWidth)) {
    setDecl("border-width", `${clamp(stateOverride.borderWidth, 0, 64)}px`);
  }
  if (
    (stateOverride.borderWidth !== undefined && stateOverride.borderWidth > 0) ||
    (hasBorderPaint && !baseStyle.borderWidth)
  ) {
    setDecl("border-style", "solid");
  }

  // ── Border Radius ──
  const radiusVarRef = resolveStateTokenCssRef("borderRadius", stateOverride, baseStyle, variableStore);
  if (radiusVarRef) {
    setDecl("border-radius", radiusVarRef);
  } else if (stateOverride.borderRadius !== undefined) {
    setDecl("border-radius", formatBorderRadiusCss(stateOverride.borderRadius));
  } else if (clearedTokenKey("borderRadius") && baseStyle.borderRadius !== undefined) {
    setDecl("border-radius", formatBorderRadiusCss(baseStyle.borderRadius));
  }

  // ── Typography ──
  if (stateOverride.fontWeight !== undefined && Number.isFinite(stateOverride.fontWeight)) {
    setDecl("font-weight", String(clamp(Math.round(stateOverride.fontWeight), 100, 900)));
  }
  if (stateOverride.textDecoration && VALID_TEXT_DECORATIONS.has(stateOverride.textDecoration)) {
    setDecl("text-decoration", stateOverride.textDecoration);
  }
  if (stateOverride.letterSpacing !== undefined && Number.isFinite(stateOverride.letterSpacing)) {
    setDecl("letter-spacing", `${stateOverride.letterSpacing}em`);
  }

  // ── Opacity ──
  if (stateOverride.opacity !== undefined && Number.isFinite(stateOverride.opacity)) {
    setDecl("opacity", String(clamp(stateOverride.opacity, 0, 1)));
  }

  // ── Effects / Shadow / Blur ──
  if (Array.isArray(stateOverride.effects)) {
    const baseEffects = normalizeLegacyEffects(baseStyle);
    const baseHadShadow = Boolean(
      baseStyle.shadow || (baseEffects && shadowEffectsToCss(baseEffects)),
    );
    const baseBlurCss = baseEffects ? blurEffectsToCss(baseEffects) : {};
    const baseHadFilter = Boolean(baseStyle.blur || baseBlurCss.filter);
    const baseHadBackdrop = Boolean(baseBlurCss.backdropFilter);

    if (stateOverride.effects.length === 0) {
      setDecl("box-shadow", "none");
      if (baseHadFilter) setDecl("filter", "none");
      if (baseHadBackdrop) {
        setDecl("backdrop-filter", "none");
        setDecl("-webkit-backdrop-filter", "none");
      }
    } else {
      const boxShadow = shadowEffectsToCss(stateOverride.effects);
      const { filter, backdropFilter } = blurEffectsToCss(stateOverride.effects);
      if (boxShadow) setDecl("box-shadow", boxShadow);
      else if (baseHadShadow) setDecl("box-shadow", "none");

      if (filter) setDecl("filter", filter);
      else if (baseHadFilter) setDecl("filter", "none");

      if (backdropFilter) {
        setDecl("backdrop-filter", backdropFilter);
        setDecl("-webkit-backdrop-filter", backdropFilter);
      } else if (baseHadBackdrop) {
        setDecl("backdrop-filter", "none");
        setDecl("-webkit-backdrop-filter", "none");
      }
    }
  } else {
    if (stateOverride.shadow !== undefined) {
      setDecl("box-shadow", stateOverride.shadow === "" ? "none" : stateOverride.shadow);
    }
    if (stateOverride.blur !== undefined && Number.isFinite(stateOverride.blur)) {
      const b = clamp(stateOverride.blur, 0, 200);
      setDecl("filter", b === 0 ? "none" : `blur(${b}px)`);
    }
  }

  // ── Blend Mode ──
  if (stateOverride.blendMode && VALID_BLEND_MODES.has(stateOverride.blendMode)) {
    setDecl("mix-blend-mode", stateOverride.blendMode);
  }

  // ── Clip Path ──
  if (stateOverride.clipPath) {
    const clipCss = buildClipPathCss(stateOverride.clipPath);
    if (clipCss) {
      setDecl("clip-path", clipCss);
      setDecl("-webkit-clip-path", clipCss);
    }
  }

  // ── Transform & Transform Origin ──
  if (stateOverride.transform !== undefined) {
    const transformCss = buildTransformCss(stateOverride.transform);
    setDecl("transform", transformCss ?? "none");
  }
  if (
    stateOverride.transformOrigin &&
    Number.isFinite(stateOverride.transformOrigin.x) &&
    Number.isFinite(stateOverride.transformOrigin.y)
  ) {
    const ox = clamp(stateOverride.transformOrigin.x, 0, 100);
    const oy = clamp(stateOverride.transformOrigin.y, 0, 100);
    setDecl("transform-origin", `${ox}% ${oy}%`);
  }

  // ── Outline (Focus Ring) ──
  if (stateOverride.outlineWidth !== undefined || stateOverride.outlineColor !== undefined) {
    if (stateOverride.outlineWidth === 0 || stateOverride.outlineColor === "") {
      setDecl("outline", "none");
    } else {
      const w = clamp(stateOverride.outlineWidth ?? baseStyle.outlineWidth ?? 2, 0, 16);
      const rawColor = stateOverride.outlineColor ?? baseStyle.outlineColor ?? "currentColor";
      const safeColor = isSafeOutlineColor(rawColor) ? rawColor.trim() : "currentColor";
      setDecl("outline", `${w}px solid ${safeColor}`);
    }
  }
  if (stateOverride.outlineOffset !== undefined && Number.isFinite(stateOverride.outlineOffset)) {
    setDecl("outline-offset", `${clamp(stateOverride.outlineOffset, -16, 32)}px`);
  }

  return {
    declarations,
    ...(textGradientDeclarations ? { textGradientDeclarations } : {}),
  };
}

export type CompiledStateDeclarations = {
  declarations: Record<string, string>;
  textGradientDeclarations?: Record<string, string>;
};

function stringRecordsEqual(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  if (a === b) return true;
  const keysA = a ? Object.keys(a) : [];
  const keysB = b ? Object.keys(b) : [];
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a![k] !== b![k]) return false;
  }
  return true;
}

export function stateDeclarationsEqual(
  a: CompiledStateDeclarations,
  b: CompiledStateDeclarations,
): boolean {
  return (
    stringRecordsEqual(a.declarations, b.declarations) &&
    stringRecordsEqual(a.textGradientDeclarations, b.textGradientDeclarations)
  );
}

export type CollectTreeStateCssOptions = {
  scopePrefix?: string;
  selectorForNode?: (nodeId: string) => string;
  breakpoint?: Breakpoint;
  variableStore?: DesignVariableStore;
  editorCanvas?: boolean;
  /** True when the caller renders `divider` directly as `<hr>` (e.g. TSX) instead of `<div><hr /></div>`. */
  dividerIsDirectHr?: boolean;
};

function formatImportantDeclarations(decls: Record<string, string>): string {
  return Object.entries(decls)
    .map(([prop, val]) => `${prop}: ${val} !important;`)
    .join(" ");
}

function splitDividerDeclarations(decls: Record<string, string>): {
  wrapperDecls: Record<string, string>;
  hrDecls: Record<string, string>;
} {
  const wrapperDecls: Record<string, string> = {};
  const hrDecls: Record<string, string> = {};
  for (const [prop, val] of Object.entries(decls)) {
    if (prop === "border-color") {
      hrDecls["border-top-color"] = val;
    } else if (prop === "border-width") {
      hrDecls["border-top-width"] = val;
      const num = parseFloat(val);
      if (Number.isFinite(num) && num > 0) {
        hrDecls["border-top-style"] = "solid";
      }
    } else if (prop === "border-style") {
      if (val === "none") {
        hrDecls["border-top-style"] = "none";
      } else if (decls["border-width"] && parseFloat(decls["border-width"]) > 0) {
        hrDecls["border-top-style"] = val;
      }
    } else {
      wrapperDecls[prop] = val;
    }
  }
  return { wrapperDecls, hrDecls };
}

function buildStateRules(
  selector: string,
  state: InteractionState,
  stateOverride: InteractionStyleOverride,
  baseStyle: DesignNodeStyle,
  options?: {
    variableStore?: DesignVariableStore;
    editorCanvas?: boolean;
    nodeType?: DesignNode["type"];
    dividerIsDirectHr?: boolean;
  },
): string[] {
  const { declarations, textGradientDeclarations } = interactionStateToCssDeclarations(
    stateOverride,
    baseStyle,
    options?.variableStore,
  );
  const pseudo = INTERACTION_STATE_PSEUDO[state];
  const pseudoSelector = options?.editorCanvas
    ? `${selector}:not([data-state-preview-active])${pseudo}`
    : `${selector}${pseudo}`;

  const rules: string[] = [];
  if (options?.nodeType === "divider") {
    const { wrapperDecls, hrDecls } = splitDividerDeclarations(declarations);
    if (options.dividerIsDirectHr) {
      const merged = { ...wrapperDecls, ...hrDecls };
      if (Object.keys(merged).length > 0) {
        rules.push(`${pseudoSelector} { ${formatImportantDeclarations(merged)} }`);
      }
    } else {
      if (Object.keys(wrapperDecls).length > 0) {
        rules.push(`${pseudoSelector} { ${formatImportantDeclarations(wrapperDecls)} }`);
      }
      if (Object.keys(hrDecls).length > 0) {
        rules.push(`${pseudoSelector} hr { ${formatImportantDeclarations(hrDecls)} }`);
      }
    }
  } else if (Object.keys(declarations).length > 0) {
    rules.push(`${pseudoSelector} { ${formatImportantDeclarations(declarations)} }`);
  }
  if (textGradientDeclarations && Object.keys(textGradientDeclarations).length > 0) {
    const body = formatImportantDeclarations(textGradientDeclarations);
    rules.push(
      `${pseudoSelector}[data-text-gradient="true"], ${pseudoSelector} [data-text-gradient="true"] { ${body} }`,
    );
  }
  return rules;
}

/**
 * Builds mobile revert rules when desktop defines an interaction state that mobile
 * explicitly cleared via a `{}` tombstone, restoring each property to its mobile base value.
 */
function buildClearedStateRevertRules(
  selector: string,
  state: InteractionState,
  desktopOverride: InteractionStyleOverride,
  desktopBaseStyle: DesignNodeStyle,
  mobileBaseStyle: DesignNodeStyle,
  variableStore?: DesignVariableStore,
  options?: { nodeType?: DesignNode["type"]; dividerIsDirectHr?: boolean },
): string[] {
  const { declarations: desktopDecls, textGradientDeclarations: desktopTg } =
    interactionStateToCssDeclarations(desktopOverride, desktopBaseStyle, variableStore);

  // Synthesize an override populated from mobileBaseStyle for keys present in desktopOverride
  // plus coupled keys in the same visual group so resetting e.g. solid desktop Hover preserves a
  // mobile/Default gradient (or textGradient, effects, border, outline, tokenBindings).
  const baseRevertOverride: InteractionStyleOverride = {};
  const dst = baseRevertOverride as Record<string, unknown>;
  const baseRec = mobileBaseStyle as Record<string, unknown>;
  for (const key of Object.keys(desktopOverride)) {
    if (key === "tokenBindings" || !INTERACTION_STATE_STYLE_KEYS.has(key)) continue;
    if (baseRec[key] !== undefined) {
      dst[key] = baseRec[key];
    }
  }

  const desktopBindings = desktopOverride.tokenBindings;
  const clearedAllBindings =
    desktopBindings !== undefined && Object.keys(desktopBindings).length === 0;
  const touchesBinding = (key: BindableStyleKey) =>
    desktopBindings !== undefined && (clearedAllBindings || key in desktopBindings);

  const touchedTokenKeys = new Set<BindableStyleKey>();

  const touchedBg =
    "background" in desktopOverride ||
    "gradient" in desktopOverride ||
    touchesBinding("background");
  if (touchedBg) {
    if (mobileBaseStyle.background !== undefined) {
      baseRevertOverride.background = mobileBaseStyle.background;
    }
    if (mobileBaseStyle.gradient !== undefined) {
      baseRevertOverride.gradient = mobileBaseStyle.gradient;
    }
    touchedTokenKeys.add("background");
  }

  const touchedFg =
    "foreground" in desktopOverride ||
    "textGradient" in desktopOverride ||
    touchesBinding("foreground");
  if (touchedFg) {
    if (mobileBaseStyle.foreground !== undefined) {
      baseRevertOverride.foreground = mobileBaseStyle.foreground;
    }
    if (mobileBaseStyle.textGradient !== undefined) {
      baseRevertOverride.textGradient = mobileBaseStyle.textGradient;
    }
    touchedTokenKeys.add("foreground");
  }

  const touchedBorder =
    "borderColor" in desktopOverride ||
    "borderWidth" in desktopOverride ||
    touchesBinding("borderColor");
  if (touchedBorder) {
    if (mobileBaseStyle.borderWidth !== undefined) {
      baseRevertOverride.borderWidth = mobileBaseStyle.borderWidth;
    }
    if (
      mobileBaseStyle.borderColor !== undefined &&
      ("borderColor" in desktopOverride ||
        (mobileBaseStyle.borderWidth !== undefined && mobileBaseStyle.borderWidth > 0))
    ) {
      baseRevertOverride.borderColor = mobileBaseStyle.borderColor;
    }
    touchedTokenKeys.add("borderColor");
  }

  const touchedRadius =
    "borderRadius" in desktopOverride || touchesBinding("borderRadius");
  if (touchedRadius) {
    if (mobileBaseStyle.borderRadius !== undefined) {
      baseRevertOverride.borderRadius = mobileBaseStyle.borderRadius;
    }
    touchedTokenKeys.add("borderRadius");
  }

  if (
    "effects" in desktopOverride ||
    "shadow" in desktopOverride ||
    "blur" in desktopOverride
  ) {
    if (mobileBaseStyle.effects !== undefined) {
      baseRevertOverride.effects = mobileBaseStyle.effects;
    }
    if (mobileBaseStyle.shadow !== undefined) {
      baseRevertOverride.shadow = mobileBaseStyle.shadow;
    }
    if (mobileBaseStyle.blur !== undefined) {
      baseRevertOverride.blur = mobileBaseStyle.blur;
    }
  }

  if (
    "outlineWidth" in desktopOverride ||
    "outlineColor" in desktopOverride ||
    "outlineOffset" in desktopOverride
  ) {
    if (mobileBaseStyle.outlineWidth !== undefined) {
      baseRevertOverride.outlineWidth = mobileBaseStyle.outlineWidth;
    }
    if (mobileBaseStyle.outlineColor !== undefined) {
      baseRevertOverride.outlineColor = mobileBaseStyle.outlineColor;
    }
    if (mobileBaseStyle.outlineOffset !== undefined) {
      baseRevertOverride.outlineOffset = mobileBaseStyle.outlineOffset;
    }
  }

  if (mobileBaseStyle.tokenBindings && touchedTokenKeys.size > 0) {
    const mobileBaseBindings: TokenBindings = {};
    for (const key of touchedTokenKeys) {
      const val = mobileBaseStyle.tokenBindings[key];
      if (typeof val === "string" && val.length > 0) {
        mobileBaseBindings[key] = val;
      }
    }
    if (Object.keys(mobileBaseBindings).length > 0) {
      baseRevertOverride.tokenBindings = mobileBaseBindings;
    }
  }

  const { declarations: baseDecls, textGradientDeclarations: baseTg } =
    interactionStateToCssDeclarations(baseRevertOverride, mobileBaseStyle, variableStore);

  const neutralForProp = (prop: string): string => {
    switch (prop) {
      case "background-color":
        return "transparent";
      case "background":
      case "background-image":
      case "box-shadow":
      case "filter":
      case "backdrop-filter":
      case "-webkit-backdrop-filter":
      case "clip-path":
      case "-webkit-clip-path":
      case "transform":
      case "outline":
      case "text-decoration":
        return "none";
      case "opacity":
        return "1";
      case "mix-blend-mode":
        return "normal";
      case "border-width":
      case "border-radius":
      case "outline-offset":
        return "0px";
      case "border-style":
        return "none";
      case "border-color":
        return "transparent";
      case "letter-spacing":
        return "normal";
      case "transform-origin":
        return "50% 50%";
      default:
        return "inherit";
    }
  };

  const revertDecls: Record<string, string> = {};
  const baseHasBgShorthand = Boolean(baseDecls["background"]);
  const desktopHadBgShorthand = Boolean(desktopDecls["background"]);

  // Emit `background: none` before `background-color` when reverting a desktop gradient back
  // to a solid/transparent mobile base so the shorthand doesn't clobber the restored color.
  if (desktopHadBgShorthand && !baseHasBgShorthand) {
    revertDecls["background"] = "none";
  }

  for (const prop of Object.keys(desktopDecls)) {
    if (prop === "background") {
      if (baseHasBgShorthand) {
        revertDecls["background"] = baseDecls["background"]!;
      }
      continue;
    }
    if (prop === "background-image" && baseHasBgShorthand) {
      continue;
    }
    revertDecls[prop] = baseDecls[prop] ?? neutralForProp(prop);
  }

  if (baseHasBgShorthand && !revertDecls["background"]) {
    revertDecls["background"] = baseDecls["background"]!;
  }

  const pseudoSelector = `${selector}${INTERACTION_STATE_PSEUDO[state]}`;
  const rules: string[] = [];
  if (options?.nodeType === "divider") {
    const { wrapperDecls, hrDecls } = splitDividerDeclarations(revertDecls);
    if (options.dividerIsDirectHr) {
      const merged = { ...wrapperDecls, ...hrDecls };
      if (Object.keys(merged).length > 0) {
        rules.push(`${pseudoSelector} { ${formatImportantDeclarations(merged)} }`);
      }
    } else {
      if (Object.keys(wrapperDecls).length > 0) {
        rules.push(`${pseudoSelector} { ${formatImportantDeclarations(wrapperDecls)} }`);
      }
      if (Object.keys(hrDecls).length > 0) {
        rules.push(`${pseudoSelector} hr { ${formatImportantDeclarations(hrDecls)} }`);
      }
    }
  } else if (Object.keys(revertDecls).length > 0) {
    rules.push(`${pseudoSelector} { ${formatImportantDeclarations(revertDecls)} }`);
  }
  if (desktopTg && Object.keys(desktopTg).length > 0) {
    const tgRevert: Record<string, string> = {};
    for (const prop of Object.keys(desktopTg)) {
      if (baseTg?.[prop]) {
        tgRevert[prop] = baseTg[prop]!;
      } else if (prop === "background") {
        tgRevert[prop] = "none";
      } else if (prop === "-webkit-background-clip" || prop === "background-clip") {
        tgRevert[prop] = "border-box";
      } else if (prop === "-webkit-text-fill-color" || prop === "color") {
        tgRevert[prop] = baseDecls["color"] ?? "inherit";
      } else {
        tgRevert[prop] = "inherit";
      }
    }
    const body = formatImportantDeclarations(tgRevert);
    rules.push(
      `${pseudoSelector}[data-text-gradient="true"], ${pseudoSelector} [data-text-gradient="true"] { ${body} }`,
    );
  }
  return rules;
}

/**
 * Walks a `DesignNode` tree and compiles scoped CSS rules for all interactive states
 * (`:hover`, `:focus-visible`, `:active`), default state transitions, responsive mobile
 * state overrides, and `prefers-reduced-motion: reduce`.
 */
export function collectTreeStateCss(
  tree: DesignNode,
  options?: CollectTreeStateCssOptions,
): { css: string } {
  const scopePrefix = options?.scopePrefix ? sanitizeCssSelector(options.scopePrefix) : "";
  const desktopRules: string[] = [];
  const mobileRules: string[] = [];
  const reducedMotionSelectors: string[] = [];

  const visit = (node: DesignNode) => {
    const effectiveStyle = options?.breakpoint
      ? resolveEffectiveStyle(node, options.breakpoint)
      : node.style;
    const mobileStyle =
      !options?.breakpoint && node.responsiveOverrides?.mobile
        ? resolveEffectiveStyle(node, "mobile")
        : undefined;

    const hasDesktopStates = hasAnyInteractionStates(effectiveStyle.states);
    const hasMobileStates = Boolean(mobileStyle && hasAnyInteractionStates(mobileStyle.states));

    if (hasDesktopStates || hasMobileStates) {
      const rawNodeSelector = options?.selectorForNode
        ? sanitizeCssSelector(options.selectorForNode(node.id))
        : `[data-node-id="${escapeCssAttributeValue(node.id)}"]`;
      const selector = scopePrefix ? `${scopePrefix} ${rawNodeSelector}` : rawNodeSelector;

      if (selector) {
        const baseDecls: string[] = [];
        const hasPointerState =
          isNonEmptyStateOverride(effectiveStyle.states?.hover) ||
          isNonEmptyStateOverride(effectiveStyle.states?.active) ||
          isNonEmptyStateOverride(mobileStyle?.states?.hover) ||
          isNonEmptyStateOverride(mobileStyle?.states?.active);

        const isInteractiveElement =
          node.type === "button" ||
          node.type === "frame" ||
          Boolean(safeLinkHref(node.content?.href));

        if (!options?.editorCanvas && hasPointerState && isInteractiveElement) {
          baseDecls.push("cursor: pointer;");
        }

        if (effectiveStyle.transition === undefined) {
          baseDecls.push(`transition: ${DEFAULT_STATE_TRANSITION_CSS};`);
          reducedMotionSelectors.push(selector);
        }

        if (baseDecls.length > 0) {
          desktopRules.push(`${selector} { ${baseDecls.join(" ")} }`);
        }

        let emittedMobileStateRule = false;
        for (const state of CSS_STATE_CASCADE_ORDER) {
          const stateOv = effectiveStyle.states?.[state];
          const hasDesktopOv = Boolean(stateOv && isNonEmptyStateOverride(stateOv));
          if (hasDesktopOv) {
            desktopRules.push(
              ...buildStateRules(selector, state, stateOv!, effectiveStyle, {
                variableStore: options?.variableStore,
                editorCanvas: options?.editorCanvas,
                nodeType: node.type,
                dividerIsDirectHr: options?.dividerIsDirectHr,
              }),
            );
          }

          if (mobileStyle) {
            const mobileOv = mobileStyle.states?.[state];
            const hasMobileOv = Boolean(mobileOv && isNonEmptyStateOverride(mobileOv));
            const desktopCompiled = hasDesktopOv
              ? interactionStateToCssDeclarations(stateOv!, effectiveStyle, options?.variableStore)
              : null;
            const mobileCompiled = hasMobileOv
              ? interactionStateToCssDeclarations(mobileOv!, mobileStyle, options?.variableStore)
              : null;
            const compiledDiffers =
              Boolean(desktopCompiled) !== Boolean(mobileCompiled) ||
              (desktopCompiled !== null &&
                mobileCompiled !== null &&
                !stateDeclarationsEqual(desktopCompiled, mobileCompiled));

            if (hasMobileOv && (compiledDiffers || emittedMobileStateRule)) {
              const mRules = buildStateRules(selector, state, mobileOv!, mobileStyle, {
                variableStore: options?.variableStore,
                editorCanvas: false,
                nodeType: node.type,
                dividerIsDirectHr: options?.dividerIsDirectHr,
              });
              if (mRules.length > 0) {
                mobileRules.push(...mRules);
                emittedMobileStateRule = true;
              }
            } else if (!hasMobileOv && hasDesktopOv && compiledDiffers) {
              const rRules = buildClearedStateRevertRules(
                selector,
                state,
                stateOv!,
                effectiveStyle,
                mobileStyle,
                options?.variableStore,
                {
                  nodeType: node.type,
                  dividerIsDirectHr: options?.dividerIsDirectHr,
                },
              );
              if (rRules.length > 0) {
                mobileRules.push(...rRules);
                emittedMobileStateRule = true;
              }
            }
          }
        }
      }
    }

    if (node.children) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };

  visit(tree);

  const sections: string[] = [];
  if (desktopRules.length > 0) {
    sections.push(desktopRules.join("\n"));
  }
  if (mobileRules.length > 0) {
    sections.push(
      `@media (max-width: ${MOBILE_MEDIA_MAX_WIDTH_PX}px) {\n${mobileRules.map((r) => `  ${r}`).join("\n")}\n}`,
    );
  }
  if (reducedMotionSelectors.length > 0) {
    sections.push(
      `@media (prefers-reduced-motion: reduce) {\n  ${reducedMotionSelectors.join(", ")} { transition: none !important; }\n}`,
    );
  }

  return { css: sections.join("\n") };
}
