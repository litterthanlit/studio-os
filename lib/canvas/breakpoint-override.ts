import type { Breakpoint, DesignNode, DesignNodeStyle } from "./design-node";

/**
 * Resolves a node's effective style at `breakpoint` by merging `responsiveOverrides[breakpoint]`
 * over desktop `node.style`. Shared by the inspector, selection summary, and TSX export.
 */
export function resolveEffectiveStyle(
  node: DesignNode,
  breakpoint: Breakpoint = "desktop"
): DesignNodeStyle {
  if (breakpoint !== "desktop" && node.responsiveOverrides?.[breakpoint]) {
    return { ...node.style, ...node.responsiveOverrides[breakpoint] };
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
  borderSides: { top: 0, right: 0, bottom: 0, left: 0 },
  letterSpacing: 0,
  blur: 0,
  effects: [],
  shadow: "",
  blendMode: "normal",
  transform: {},
  transformOrigin: { x: 50, y: 50 },
  motion: null,
  transition: null,
  minWidth: 0,
  minHeight: 0,
  maxWidth: "none",
  aspectRatio: "auto",
  // The model's zIndex is a number: 0 is the closest to "auto" (same paint order in flow).
  zIndex: 0,
  background: "",
  gradient: { type: "linear", stops: [] },
  foreground: "",
  borderColor: "",
  fontFamily: "",
  coverImage: "",
  coverPosition: "",
  scrimColor: "",
  gridTemplate: "",
  gridTemplateRows: "",
};

/** No value: undefined, null, empty paint string ("", "transparent", "none"), or cleared empty-stops gradient sentinel. */
export function isUnsetStyleValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return v === "" || v === "transparent" || v === "none";
  }
  if (
    typeof value === "object" &&
    "stops" in value &&
    Array.isArray((value as { stops?: unknown }).stops) &&
    (value as { stops: unknown[] }).stops.length < 2
  ) {
    return true;
  }
  return false;
}

function cloneClearedValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return [...value];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = cloneClearedValue(v);
  }
  return out;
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
    if (value !== undefined) set[key] = value;
    else if (isUnsetStyleValue(base?.[key])) drop.push(key);
    // A non-empty effects list replaces the legacy shadow/blur, so they can simply go
    // (a neutral blur 0 would still write `filter: blur(0px)`).
    else if ((key === "blur" || key === "shadow") && Array.isArray(patch.effects) && patch.effects.length > 0) drop.push(key);
    // Switching from desktop per-side borders to a uniform positive borderWidth clears
    // borderSides with an empty object (preserved for overrides by design-tree-validator)
    // instead of all-zero sides which would zero out the new uniform width.
    else if (
      key === "borderSides" &&
      typeof patch.borderWidth === "number" &&
      Number.isFinite(patch.borderWidth) &&
      patch.borderWidth > 0
    ) {
      set[key] = {};
    }
    else if (key in OVERRIDE_CLEARED_VALUE) set[key] = cloneClearedValue(OVERRIDE_CLEARED_VALUE[key]);
    else drop.push(key);
  }
  return { set: set as Partial<DesignNodeStyle>, drop };
}
