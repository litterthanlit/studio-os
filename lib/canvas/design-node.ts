// lib/canvas/design-node.ts
// V6/V7 node model — universal layout, media, UI, and vector primitives with expanded CSS properties.
// Replaces the 16-type PageNode system for richer editorial and app-UI composition.

import type { TextSpan } from "./rich-text";
import type { VectorDocumentData } from "./vector-types";
import type { BindableStyleKey, TokenBindings } from "./design-variables";
import {
  cloneShaderFillValue,
  type ShaderColorSlot,
  type ShaderFillValue,
  type ShaderPresetId,
} from "./shader-utils";
import {
  cloneInteractionStates,
  type EditorInteractionState,
  type InteractionState,
  type InteractionStatesMap,
  type InteractionStyleOverride,
} from "./interaction-states";

import type {
  HorizontalConstraint,
  VerticalConstraint,
  NodeConstraints,
} from "./constraints";

export type { BindableStyleKey, TokenBindings, ShaderColorSlot, ShaderFillValue, ShaderPresetId };
export type {
  EditorInteractionState,
  InteractionState,
  InteractionStatesMap,
  InteractionStyleOverride,
};
export type { HorizontalConstraint, VerticalConstraint, NodeConstraints };

export type { TextSpan } from "./rich-text";

export type DesignNodeType =
  | "frame"
  | "text"
  | "image"
  | "button"
  | "divider"
  | "icon"
  | "input"
  | "svg";

export type SvgPrimitiveTag =
  | "path"
  | "circle"
  | "rect"
  | "line"
  | "polyline"
  | "polygon"
  | "ellipse";

export type SvgPrimitiveElement = {
  tag: SvgPrimitiveTag;
  attrs: Record<string, string | number>;
};

export type DesignInputType = "text" | "search" | "email" | "password" | "select" | "toggle";
export type DesignInputState = "default" | "focus" | "error" | "disabled";

export type Breakpoint = "desktop" | "mobile";

export type EffectType = "dropShadow" | "innerShadow" | "layerBlur" | "backgroundBlur";

type EffectBase = {
  id: string;
  type: EffectType;
  enabled?: boolean;
};

export type ShadowEffect = EffectBase & {
  type: "dropShadow" | "innerShadow";
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
};

export type BlurEffect = EffectBase & {
  type: "layerBlur" | "backgroundBlur";
  radius: number;
};

export type EffectEntry = ShadowEffect | BlurEffect;

export type DesignNode = {
  id: string;
  type: DesignNodeType;
  name: string;
  isGroup?: boolean;
  style: DesignNodeStyle;
  content?: DesignNodeContent;
  children?: DesignNode[];
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
  hidden?: Partial<Record<Breakpoint, boolean>>;
  componentRef?: ComponentInstanceRef;  // NEW — Track 3
};

// === Gradient Types (V6 Phase 2A) ===

export type GradientStop = {
  color: string;
  position: number; // 0-100
};

export type GradientValue = {
  type: "linear" | "radial" | "conic";
  angle?: number;                          // linear & conic, degrees
  position?: { x: number; y: number };     // radial & conic, center %. defaults 50/50
  stops: GradientStop[];
  interpolation?: "srgb" | "oklch";        // default "srgb"
};

// === Clip Path Types (V6 Phase 2F) ===

export type ClipPathValue = {
  type: "circle" | "ellipse" | "inset" | "polygon";
  circle?: { radius: number; cx: number; cy: number };           // all values as %
  ellipse?: { rx: number; ry: number; cx: number; cy: number };  // all values as %
  inset?: { top: number; right: number; bottom: number; left: number; borderRadius?: number };  // % except borderRadius in px
  polygon?: Array<{ x: number; y: number }>;                     // each point as %
};

// === Transform Types (V6 Phase 2B) ===

export type TransformValue = {
  rotate?: number;             // degrees, clockwise
  scale?: {
    x: number;                 // 1 = 100%
    y: number;
  };
};

// === Motion & Transition Types (Track B) ===

export type MotionPreset =
  | "fadeIn"
  | "fadeUp"
  | "fadeDown"
  | "slideLeft"
  | "slideRight"
  | "scaleIn"
  | "blurIn"
  | "float"
  | "pulse"
  | "spin";

export type MotionEasing =
  | "ease"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "linear"
  | "spring";

export type MotionTrigger = "mount" | "hover" | "loop";

export type MotionValue = {
  preset: MotionPreset;
  trigger?: MotionTrigger;
  durationMs?: number;
  delayMs?: number;
  easing?: MotionEasing;
  distancePx?: number;
  iterations?: number | "infinite";
};

export type TransitionProperty =
  | "all"
  | "transform"
  | "opacity"
  | "colors"
  | "shadow";

export type TransitionValue = {
  property?: TransitionProperty;
  durationMs?: number;
  easing?: MotionEasing;
  hoverScale?: number;
  hoverTranslateY?: number;
  hoverOpacity?: number;
};

// === Component System Types (Track 3) ===

export type AllowedStyleOverride = Pick<DesignNodeStyle,
  | "background" | "gradient" | "shader" | "foreground" | "textGradient" | "muted" | "accent"
  | "borderColor" | "borderWidth" | "borderRadius"
  | "outlineColor" | "outlineWidth" | "outlineOffset"
  | "opacity" | "shadow" | "blur" | "effects"
  | "fontFamily" | "fontSize" | "fontWeight" | "lineHeight"
  | "letterSpacing" | "fontStyle" | "textDecoration" | "textTransform" | "fontVariantNumeric" | "textAlign"
  | "padding"
  | "coverImage" | "coverSize" | "coverPosition"
  | "transform" | "transformOrigin"
  | "blendMode"
  | "clipPath"
  | "motion" | "transition"
  | "tokenBindings"
  | "states"
>;

export const TYPOGRAPHY_STYLE_FIELDS = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "fontStyle",
  "textDecoration",
  "textTransform",
  "fontVariantNumeric",
  "textAlign",
] as const;

export const ALLOWED_STYLE_FIELDS = new Set<string>([
  "background", "gradient", "shader", "foreground", "textGradient", "muted", "accent",
  "borderColor", "borderWidth", "borderRadius",
  "outlineColor", "outlineWidth", "outlineOffset",
  "opacity", "shadow", "blur", "effects",
  ...TYPOGRAPHY_STYLE_FIELDS,
  "padding",
  "coverImage", "coverSize", "coverPosition",
  "transform", "transformOrigin",
  "blendMode",
  "clipPath",
  "motion", "transition",
  "tokenBindings",
  "states",
]);

export type NodeOverride = {
  style?: Partial<AllowedStyleOverride>;
  content?: Partial<DesignNodeContent>;
  hidden?: Partial<Record<Breakpoint, boolean>>;
};

export type ComponentOverrides = Record<string, NodeOverride>;

export type ComponentInstanceRef = {
  masterId: string;
  masterVersion: number;
  overrides: ComponentOverrides;
  /** Named preset (Track 9). Omitted or null = default `master.tree`. */
  presetId?: string | null;
};

/** Alternate full tree for an instance; node IDs should match `master.tree` for overrides. */
export type ComponentPreset = {
  id: string;
  name: string;
  tree: DesignNode;
};

export type ComponentMaster = {
  id: string;
  name: string;
  category: string;
  source: "builtin" | "user";
  tree: DesignNode;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Optional named variants (Track 9). Default layout is always `tree`. */
  presets?: ComponentPreset[];
};

export type DesignNodeContent = {
  text?: string;
  richText?: TextSpan[];
  subtext?: string;
  kicker?: string;
  label?: string;
  href?: string;
  src?: string;
  alt?: string;
  icon?: string;
  // IR v7 primitives: icon, input, constrained svg
  iconName?: string;
  strokeWidth?: number;
  inputType?: DesignInputType;
  placeholder?: string;
  value?: string;
  checked?: boolean;
  inputState?: DesignInputState;
  svgViewBox?: string;
  svgElements?: SvgPrimitiveElement[];
  svgMarkup?: string;
  vectorData?: VectorDocumentData;
  // Transitional — preserved from PageNode for migration, not the final model
  price?: string;
  badge?: string;
  meta?: string;
};

export type DesignNodeStyle = {
  // ── Positioning ──
  // Default: relative (normal flow). Only breakout elements become absolute.
  position?: "relative" | "absolute";
  x?: number;           // left offset — only when absolute
  y?: number;           // top offset — only when absolute
  width?: number | "hug" | "fill";
  height?: number | "hug" | "fill";
  constraints?: NodeConstraints;
  zIndex?: number;
  overflow?: "visible" | "hidden";
  transform?: TransformValue;
  transformOrigin?: { x: number; y: number };  // percentage, defaults to { x: 50, y: 50 }

  // ── Layout ──
  display?: "flex" | "grid";
  flexDirection?: "row" | "column";
  /** Uniform gap (px) or split `"rowGap colGap"` for independent axes. */
  gap?: number | string;
  flexWrap?: "wrap" | "nowrap";
  alignItems?: "flex-start" | "center" | "flex-end" | "stretch" | "baseline";
  justifyContent?: "flex-start" | "center" | "flex-end" | "space-between";
  gridTemplate?: string;   // MVP: "repeat(N, 1fr)", "2fr 1fr", "1fr 2fr", "1fr 1fr 1fr" only
  gridTemplateRows?: string;
  flexGrow?: number;
  flexShrink?: number;
  /** CSS `aspect-ratio`: number (e.g. 1.77) or ratio string (e.g. `"16/9"`). */
  aspectRatio?: number | string;
  /** Transitional PageNode compatibility while legacy inspectors are retired. */
  direction?: "row" | "column";
  align?: "left" | "center" | "right";
  justify?: "start" | "center" | "end" | "between";
  columns?: number;
  paddingX?: number;
  paddingY?: number;
  emphasized?: boolean;
  badgeTone?: "surface" | "accent" | "outline";

  // ── Spacing ──
  padding?: { top?: number; right?: number; bottom?: number; left?: number };

  // ── Typography ──
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  letterSpacing?: number;
  fontStyle?: "normal" | "italic";
  textDecoration?: "none" | "underline" | "line-through";
  textTransform?: "none" | "uppercase" | "lowercase" | "capitalize";
  fontVariantNumeric?: "normal" | "tabular-nums";
  textAlign?: "left" | "center" | "right" | "justify";

  // ── Visual ──
  background?: string;
  gradient?: GradientValue;
  textGradient?: GradientValue;
  /** Native WebGL shader fill. A null override disables an inherited desktop shader on mobile. */
  shader?: ShaderFillValue | null;
  coverImage?: string;       // Raw URL — rendered as positioned <img>, NOT CSS background-image
  coverSize?: "cover" | "contain";
  coverPosition?: string;
  foreground?: string;
  muted?: string;
  accent?: string;
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number | string;
  outlineColor?: string;
  outlineWidth?: number;
  outlineOffset?: number;
  opacity?: number;
  shadow?: string;           // Raw CSS box-shadow value
  scrimEnabled?: boolean;    // undefined = auto (light foreground detection), true = always, false = never
  scrimColor?: string;       // defaults to #000000
  scrimOpacity?: number;     // 0-100, defaults to 40
  blur?: number;             // CSS filter: blur(Npx)
  effects?: EffectEntry[];   // Ordered Figma-like effects stack
  objectFit?: "cover" | "contain" | "fill";
  maxWidth?: number | string; // number=px, string=CSS value
  maxHeight?: number | string;
  minWidth?: number | string;
  minHeight?: number | string;
  blendMode?: "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "color-dodge" | "color-burn" | "hard-light" | "soft-light" | "difference" | "exclusion" | "hue" | "saturation" | "color" | "luminosity";
  clipPath?: ClipPathValue;

  // ── Motion & Transitions ──
  /** A null override disables the inherited preset. */
  motion?: MotionValue | null;
  /** A null override disables the inherited transition. */
  transition?: TransitionValue | null;

  // ── Live Design Variable Bindings ──
  tokenBindings?: TokenBindings;

  // ── Interactive States (`hover` | `active` | `focus`) ──
  states?: InteractionStatesMap;
};

// ── Helpers ──

export function walkDesignTree(node: DesignNode, callback: (n: DesignNode) => void): void {
  callback(node);
  node.children?.forEach((child) => walkDesignTree(child, callback));
}

/** Path from root to target, or null if not found. */
export function findDesignNodePath(root: DesignNode, targetId: string): DesignNode[] | null {
  function walk(n: DesignNode, path: DesignNode[]): DesignNode[] | null {
    const next = [...path, n];
    if (n.id === targetId) return next;
    for (const child of n.children ?? []) {
      const found = walk(child, next);
      if (found) return found;
    }
    return null;
  }
  return walk(root, []);
}

export function findDesignNodeById(node: DesignNode, targetId: string | null): DesignNode | null {
  if (!targetId) return null;
  if (node.id === targetId) return node;
  for (const child of node.children ?? []) {
    const match = findDesignNodeById(child, targetId);
    if (match) return match;
  }
  return null;
}

export function findDesignNodeParent(root: DesignNode, targetId: string): DesignNode | null {
  for (const child of root.children ?? []) {
    if (child.id === targetId) return root;
    const match = findDesignNodeParent(child, targetId);
    if (match) return match;
  }
  return null;
}

/** Deep-clone a DesignNode tree with fresh IDs on every node. */
export function cloneDesignNode(node: DesignNode): DesignNode {
  return {
    ...node,
    id: `${node.type}-${Math.random().toString(36).slice(2, 10)}`,
    children: node.children?.map(cloneDesignNode),
  };
}

function cloneGradientValue(gradient: GradientValue): GradientValue {
  return {
    ...gradient,
    ...(gradient.position ? { position: { ...gradient.position } } : {}),
    stops: gradient.stops.map((stop) => ({ ...stop })),
  };
}

/**
 * Deep-clone a DesignNode tree, remapping every node ID using the provided function.
 * Returns the cloned tree and a mapping from original IDs to new IDs.
 */
export function cloneDesignNodeWithIdMap(
  node: DesignNode,
  mapId: (originalId: string) => string
): { tree: DesignNode; idMap: Record<string, string> } {
  const idMap: Record<string, string> = {};

  function cloneNode(n: DesignNode): DesignNode {
    const newId = mapId(n.id);
    idMap[n.id] = newId;
    const clonedStates = cloneInteractionStates(n.style.states);
    return {
      ...n,
      id: newId,
      style: {
        ...n.style,
        padding: n.style.padding ? { ...n.style.padding } : undefined,
        ...(n.style.constraints ? { constraints: { ...n.style.constraints } } : {}),
        ...(n.style.gradient ? { gradient: cloneGradientValue(n.style.gradient) } : {}),
        ...(n.style.textGradient ? { textGradient: cloneGradientValue(n.style.textGradient) } : {}),
        ...(n.style.shader !== undefined ? { shader: cloneShaderFillValue(n.style.shader) } : {}),
        ...(n.style.motion ? { motion: { ...n.style.motion } } : {}),
        ...(n.style.transition ? { transition: { ...n.style.transition } } : {}),
        ...(n.style.tokenBindings ? { tokenBindings: { ...n.style.tokenBindings } } : {}),
        ...(clonedStates ? { states: clonedStates } : {}),
      },
      content: n.content
        ? {
            ...n.content,
            ...(n.content.richText
              ? { richText: n.content.richText.map((span) => ({ ...span })) }
              : {}),
          }
        : undefined,
      children: n.children?.map(cloneNode),
      responsiveOverrides: n.responsiveOverrides
        ? Object.fromEntries(
            Object.entries(n.responsiveOverrides).map(([bp, style]) => [
              bp,
              style
                ? {
                    ...style,
                    ...(style.constraints ? { constraints: { ...style.constraints } } : {}),
                    ...(style.gradient ? { gradient: cloneGradientValue(style.gradient) } : {}),
                    ...(style.textGradient
                      ? { textGradient: cloneGradientValue(style.textGradient) }
                      : {}),
                    ...(style.shader !== undefined
                      ? { shader: cloneShaderFillValue(style.shader) }
                      : {}),
                    ...(style.motion ? { motion: { ...style.motion } } : {}),
                    ...(style.transition ? { transition: { ...style.transition } } : {}),
                    ...(style.tokenBindings ? { tokenBindings: { ...style.tokenBindings } } : {}),
                    ...(style.states !== undefined
                      ? {
                          states:
                            Object.keys(style.states).length === 0
                              ? {}
                              : cloneInteractionStates(style.states),
                        }
                      : {}),
                  }
                : style,
            ])
          ) as DesignNode["responsiveOverrides"]
        : undefined,
      hidden: n.hidden ? { ...n.hidden } : undefined,
      // componentRef is intentionally NOT cloned — resolved trees don't have nested instances in Track 3
    };
  }

  return { tree: cloneNode(node), idMap };
}
