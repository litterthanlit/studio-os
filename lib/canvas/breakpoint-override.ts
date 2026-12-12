import type { Breakpoint, DesignNode, DesignNodeStyle } from "./design-node";
import type { BindableStyleKey, TokenBindings } from "./design-variables";
import { hasAnyInteractionStates, mergeInteractionStates } from "./interaction-states";

/**
 * Merges breakpoint override `tokenBindings` per-key over desktop `tokenBindings`.
 * - Non-empty string values override that key.
 * - `""` (tombstone) detaches a desktop binding on that key without touching sibling keys.
 * - Empty `{}` (legacy clear-all) clears all desktop bindings.
 */
export function mergeTokenBindings(
  base: TokenBindings | undefined,
  override: TokenBindings | undefined,
): TokenBindings | undefined {
  if (override === undefined) return base;
  const overrideEntries = Object.entries(override);
  if (overrideEntries.length === 0) return undefined;
  const merged: TokenBindings = { ...(base ?? {}) };
  for (const [key, value] of overrideEntries) {
    if (value === "") {
      delete merged[key as BindableStyleKey];
    } else if (typeof value === "string" && value.length > 0) {
      merged[key as BindableStyleKey] = value;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Resolves a node's effective style at `breakpoint` by merging `responsiveOverrides[breakpoint]`
 * over desktop `node.style`, deep-merging `tokenBindings` per key and `states` per interaction state.
 * Shared by the inspector, selection summary, canvas tree resolution, and TSX/HTML exports.
 */
export function resolveEffectiveStyle(
  node: DesignNode,
  breakpoint: Breakpoint = "desktop"
): DesignNodeStyle {
  if (breakpoint !== "desktop" && node.responsiveOverrides?.[breakpoint]) {
    const override = node.responsiveOverrides[breakpoint]!;
    const merged: DesignNodeStyle = { ...node.style, ...override };
    if (node.style.tokenBindings !== undefined || override.tokenBindings !== undefined) {
      const mergedBindings = mergeTokenBindings(
        node.style.tokenBindings,
        override.tokenBindings,
      );
      if (mergedBindings) {
        merged.tokenBindings = mergedBindings;
      } else {
        delete merged.tokenBindings;
      }
    }
    if (node.style.states !== undefined || override.states !== undefined) {
      const mergedStates = mergeInteractionStates(node.style.states, override.states);
      if (mergedStates) {
        merged.states = mergedStates;
      } else {
        delete merged.states;
      }
    }
    return merged;
  }
  return node.style;
}

/**
 * How a style override (a breakpoint's `responsiveOverrides[bp]`, or an instance child's style
 * override) stores "no value". Saves are JSON, which drops `undefined`, so an override that held
 * `undefined` would show the base value again after a reload. One rule for the reducer
 * (applyNodeStylePatch) and the inspector (instance children, no-op detection).
 */

/**
 * The value an override stores when a patch clears a key the base style sets. Numeric and
 * structural keys get a neutral value, colour, font, cover and grid strings get "", and motion
 * fields get null. A cleared key not listed here is dropped from the override, so the base value
 * shows.
 */
export const OVERRIDE_CLEARED_VALUE: { [K in keyof DesignNodeStyle]?: DesignNodeStyle[K] } = {
  opacity: 1,
  borderRadius: 0,
  borderWidth: 0,
  letterSpacing: 0,
  blur: 0,
  effects: [],
  shadow: "",
  blendMode: "normal",
  transform: {},
  transformOrigin: { x: 50, y: 50 },
  motion: null,
  transition: null,
  shader: null,
  minWidth: 0,
  minHeight: 0,
  maxWidth: "none",
  maxHeight: "none",
  constraints: { horizontal: "left", vertical: "top" },
  aspectRatio: "auto",
  // The model's zIndex is a number: 0 is the closest to "auto" (same paint order in flow).
  zIndex: 0,
  background: "",
  foreground: "",
  borderColor: "",
  outlineColor: "",
  outlineWidth: 0,
  outlineOffset: 0,
  fontFamily: "",
  coverImage: "",
  coverPosition: "",
  scrimColor: "",
  gridTemplate: "",
  gridTemplateRows: "",
  tokenBindings: {},
  states: {},
  textTransform: "none",
  fontVariantNumeric: "normal",
  textGradient: { type: "linear", stops: [] },
};

/** No value: undefined, null, or an empty paint string ("", "transparent", "none"). */
export function isUnsetStyleValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  return v === "" || v === "transparent" || v === "none";
}

function hasNonEmptyTokenBindings(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).some(
    (entry) => typeof entry === "string" && entry.length > 0,
  );
}

/**
 * Splits a patch for an override: values to set, and keys to drop (the base shows again).
 * A key patched to `undefined` is dropped when the base has no value for it; otherwise it stores
 * its OVERRIDE_CLEARED_VALUE, or is dropped when it has none.
 */
export function overridePatch(
  patch: Partial<DesignNodeStyle>,
  base: Partial<DesignNodeStyle> | null | undefined
): { set: Partial<DesignNodeStyle>; drop: Array<keyof DesignNodeStyle> } {
  const set: Record<string, unknown> = {};
  const drop: Array<keyof DesignNodeStyle> = [];
  for (const [rawKey, value] of Object.entries(patch)) {
    const key = rawKey as keyof DesignNodeStyle;
    if (key === "tokenBindings") {
      const baseBindings = base?.tokenBindings;
      const baseHasBindings = hasNonEmptyTokenBindings(baseBindings);
      if (value === undefined) {
        if (baseHasBindings) set.tokenBindings = {};
        else drop.push(key);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const cleaned: TokenBindings = {};
        for (const [bindKey, entry] of Object.entries(value as Record<string, unknown>)) {
          if (typeof entry !== "string") continue;
          if (entry.length > 0) {
            cleaned[bindKey as BindableStyleKey] = entry;
          } else if (entry === "" && baseBindings?.[bindKey as BindableStyleKey]) {
            cleaned[bindKey as BindableStyleKey] = "";
          }
        }
        if (Object.keys(cleaned).length > 0) {
          set.tokenBindings = cleaned;
        } else if (Object.keys(value as Record<string, unknown>).length === 0 && baseHasBindings) {
          set.tokenBindings = {};
        } else {
          drop.push(key);
        }
      } else {
        drop.push(key);
      }
      continue;
    }
    if (key === "states") {
      const baseHasStates = hasAnyInteractionStates(base?.states);
      if (value === undefined) {
        if (baseHasStates) set.states = {};
        else drop.push(key);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length === 0) {
          if (baseHasStates) set.states = {};
          else drop.push(key);
        } else {
          set.states = value;
        }
      } else {
        drop.push(key);
      }
      continue;
    }
    if (value !== undefined) set[key] = value;
    else if (isUnsetStyleValue(base?.[key])) drop.push(key);
    // A non-empty effects list replaces the legacy shadow/blur, so they can simply go
    // (a neutral blur 0 would still write `filter: blur(0px)`).
    else if ((key === "blur" || key === "shadow") && Array.isArray(patch.effects) && patch.effects.length > 0) drop.push(key);
    else if (key in OVERRIDE_CLEARED_VALUE) set[key] = OVERRIDE_CLEARED_VALUE[key];
    else drop.push(key);
  }
  return { set: set as Partial<DesignNodeStyle>, drop };
}
