// lib/canvas/design-node-to-tsx.ts
// DesignNode tree → React + Tailwind TSX (inline style escape hatch for exact values).

import type { CSSProperties } from "react";
import type { DesignNode, DesignNodeStyle } from "./design-node";
import {
  collectTreeMotionCss,
  exportMotionScope,
  nodeHasMotion,
  sanitizeTransitionValue,
  scopedMotionExportId,
  withoutMotionStyleProperties,
} from "./design-motion";
import { resolveEffectiveStyle } from "./breakpoint-override";
import { designStyleToCSS } from "./design-style-to-css";
import {
  findVariableById,
  formatVariableCssRef,
  isSafeCssVarName,
  resolveVariableValue,
  type BindableStyleKey,
  type DesignVariableStore,
  type TokenBindings,
} from "./design-variables";
import {
  INTERACTION_STATES,
  INTERACTION_STATE_PSEUDO,
  INTERACTION_STATE_TW_PREFIX,
  collectTreeStateCss,
  interactionStateToCssDeclarations,
  isNonEmptyStateOverride,
  nodeHasInteractionStates,
  nodeNeedsInteractiveTabIndex,
  stateDeclarationsEqual,
  treeHasInteractionStates,
  type InteractionState,
} from "./interaction-states";
import { MOBILE_MEDIA_MAX_WIDTH } from "./compose";
import { resolveIcon } from "./icon-registry";
import { resolveBreakpointTree } from "./responsive-tree";
import { safeImageSrc, safeLinkHref } from "../security/safe-url";
import {
  iconSizeOf,
  iconStrokeWidthOf,
  inputStateOf,
  inputTypeOf,
  resolveCoverScrimBackground,
  toggleThumbStyle,
  toggleTrackStyle,
} from "./node-content-style";
import {
  parseSafeSvgMarkup,
  sanitizeSvgElements,
  sanitizeSvgViewBox,
  svgElementsToJsxLines,
} from "./safe-svg";
import { gradientToCss } from "./gradient-utils";
import {
  getEffectiveRichText,
  isSafeSpanColor,
  sanitizeSpanHref,
  type TextSpan,
} from "./rich-text";
import {
  SHADER_VERTEX_SOURCE,
  getShaderFragmentSource,
  resolveShaderCssVarColors,
  sanitizeShaderFillValue,
  shaderToFallbackCss,
  treeHasShaders,
  type ShaderFillValue,
} from "./shader-utils";

const MOBILE_MAX = MOBILE_MEDIA_MAX_WIDTH;

const COVER_MOBILE_PREFIX = `[@media(max-width:${MOBILE_MAX}px)]:`;

const STANDARD_Z_INDEX = new Set([0, 10, 20, 30, 40, 50]);

const SPACING_SCALE: Record<number, string> = {
  0: "0",
  1: "px",
  2: "0.5",
  4: "1",
  6: "1.5",
  8: "2",
  10: "2.5",
  12: "3",
  14: "3.5",
  16: "4",
  20: "5",
  24: "6",
  28: "7",
  32: "8",
  36: "9",
  40: "10",
  44: "11",
  48: "12",
  56: "14",
  64: "16",
  80: "20",
  96: "24",
};

function indent(depth: number): string {
  return "  ".repeat(depth);
}

function escapeJsxString(value: string): string {
  return JSON.stringify(value);
}

function sanitizeArbitrary(value: string): string {
  return value.replace(/\s+/g, "_");
}

function spacingClass(prefix: string, px: number, responsivePrefix = ""): string {
  const token = SPACING_SCALE[px];
  if (token !== undefined) return `${responsivePrefix}${prefix}-${token}`;
  return `${responsivePrefix}${prefix}-[${px}px]`;
}

function colorClass(prefix: "bg" | "text" | "border", value: string, responsivePrefix = ""): string {
  if (value.startsWith("#") || value.startsWith("rgb") || value.startsWith("hsl")) {
    return `${responsivePrefix}${prefix}-[${sanitizeArbitrary(value)}]`;
  }
  return `${responsivePrefix}${prefix}-[${sanitizeArbitrary(value)}]`;
}

function isLightColor(hex?: string): boolean {
  if (!hex || !hex.startsWith("#")) return false;
  let c = hex.replace("#", "");
  if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
}

function hasInlineValue(css: CSSProperties, key: keyof CSSProperties): boolean {
  const v = css[key];
  return v !== undefined && v !== null && v !== "";
}

/**
 * True when `desktopInline` emits `targetKey` (or a shorthand covering `targetKey`) into
 * `style={{ ... }}` on desktop, so a mobile Tailwind class targeting `targetKey` needs `!`
 * (`!important`) to win over the desktop inline style attribute.
 */
function desktopInlineConflicts(
  desktopInline: CSSProperties,
  targetKey: keyof CSSProperties,
): boolean {
  if (hasInlineValue(desktopInline, targetKey)) return true;
  if (
    targetKey === "backgroundColor" ||
    targetKey === "backgroundImage" ||
    targetKey === "background"
  ) {
    return (
      hasInlineValue(desktopInline, "background") ||
      hasInlineValue(desktopInline, "backgroundColor") ||
      hasInlineValue(desktopInline, "backgroundImage")
    );
  }
  if (
    targetKey === "paddingTop" ||
    targetKey === "paddingRight" ||
    targetKey === "paddingBottom" ||
    targetKey === "paddingLeft" ||
    targetKey === "padding"
  ) {
    return hasInlineValue(desktopInline, "padding");
  }
  if (
    targetKey === "marginTop" ||
    targetKey === "marginRight" ||
    targetKey === "marginBottom" ||
    targetKey === "marginLeft" ||
    targetKey === "margin"
  ) {
    return hasInlineValue(desktopInline, "margin");
  }
  if (targetKey === "rowGap" || targetKey === "columnGap") {
    return hasInlineValue(desktopInline, "gap");
  }
  if (targetKey === "gap") {
    return (
      hasInlineValue(desktopInline, "gap") ||
      hasInlineValue(desktopInline, "rowGap") ||
      hasInlineValue(desktopInline, "columnGap")
    );
  }
  if (
    targetKey === "borderWidth" ||
    targetKey === "borderStyle" ||
    targetKey === "borderColor" ||
    targetKey === "borderTop" ||
    targetKey === "border"
  ) {
    return hasInlineValue(desktopInline, "border");
  }
  if (
    targetKey === "borderTopColor" ||
    targetKey === "borderTopWidth" ||
    targetKey === "borderTopStyle"
  ) {
    return hasInlineValue(desktopInline, "border") || hasInlineValue(desktopInline, "borderTop");
  }
  if (
    targetKey === "outlineWidth" ||
    targetKey === "outlineColor" ||
    targetKey === "outlineStyle"
  ) {
    return hasInlineValue(desktopInline, "outline");
  }
  return false;
}

function extractCssVarRef(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^var\(/i.test(trimmed) || !trimmed.endsWith(")")) return null;
  let depth = 0;
  for (let i = 3; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return null;
      if (depth === 0 && i !== trimmed.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  const inner = trimmed.slice(4, -1);
  const match = inner.match(/^\s*(--[a-z0-9][a-z0-9-]{0,62})\s*(?:,([\s\S]*))?$/i);
  if (!match) return null;
  const varName = match[1]!;
  const rawFallback = match[2]?.trim();
  if (!rawFallback) return `var(${varName})`;
  if (/(?:[\[\]{};\\"'<>\r\n]|\/\*|url\(|expression\(|javascript:|data:)/i.test(rawFallback)) {
    return `var(${varName})`;
  }
  const normalizedFallback = rawFallback
    .replace(/\s*,\s*/g, ",")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, "_");
  return normalizedFallback ? `var(${varName},${normalizedFallback})` : `var(${varName})`;
}

function omitTokenBinding(
  bindings: TokenBindings | undefined,
  key: BindableStyleKey,
): TokenBindings | undefined {
  if (!bindings || !(key in bindings)) return bindings;
  const next: TokenBindings = { ...bindings };
  delete next[key];
  return Object.keys(next).length > 0 ? next : undefined;
}

function cssToTailwindAndInline(
  css: CSSProperties,
  responsivePrefix = "",
  overrideInline?: CSSProperties,
): { classes: string[]; inline: CSSProperties } {
  const classes: string[] = [];
  const inline: CSSProperties = { ...css };

  const emit = (key: keyof CSSProperties, prefixedClass: string) => {
    if (overrideInline && desktopInlineConflicts(overrideInline, key)) {
      const withImportant =
        responsivePrefix && prefixedClass.startsWith(responsivePrefix)
          ? `${responsivePrefix}!${prefixedClass.slice(responsivePrefix.length)}`
          : `!${prefixedClass}`;
      classes.push(withImportant);
    } else {
      classes.push(prefixedClass);
    }
  };

  const take = (key: keyof CSSProperties, className: string) => {
    if (inline[key] !== undefined) {
      emit(key, `${responsivePrefix}${className}`);
      delete inline[key];
    }
  };

  if (inline.display === "flex") take("display", "flex");
  else if (inline.display === "grid") take("display", "grid");
  else if (inline.display === "block") take("display", "block");
  else if (inline.display === "inline-block") take("display", "inline-block");
  else if (inline.display === "inline-flex") take("display", "inline-flex");
  else if (inline.display === "none") take("display", "hidden");

  if (inline.flexDirection === "column") take("flexDirection", "flex-col");
  else if (inline.flexDirection === "row") take("flexDirection", "flex-row");
  else if (inline.flexDirection === "column-reverse") take("flexDirection", "flex-col-reverse");
  else if (inline.flexDirection === "row-reverse") take("flexDirection", "flex-row-reverse");

  if (inline.flexWrap === "wrap") take("flexWrap", "flex-wrap");
  else if (inline.flexWrap === "nowrap") take("flexWrap", "flex-nowrap");

  const alignMap: Record<string, string> = {
    "flex-start": "items-start",
    center: "items-center",
    "flex-end": "items-end",
    stretch: "items-stretch",
    baseline: "items-baseline",
  };
  if (typeof inline.alignItems === "string" && alignMap[inline.alignItems]) {
    emit("alignItems", `${responsivePrefix}${alignMap[inline.alignItems]}`);
    delete inline.alignItems;
  }

  const justifyMap: Record<string, string> = {
    "flex-start": "justify-start",
    center: "justify-center",
    "flex-end": "justify-end",
    "space-between": "justify-between",
    "space-around": "justify-around",
    "space-evenly": "justify-evenly",
  };
  if (typeof inline.justifyContent === "string" && justifyMap[inline.justifyContent]) {
    emit("justifyContent", `${responsivePrefix}${justifyMap[inline.justifyContent]}`);
    delete inline.justifyContent;
  }

  if (typeof inline.gap === "number") {
    emit("gap", spacingClass("gap", inline.gap, responsivePrefix));
    delete inline.gap;
  } else {
    const gapVar = extractCssVarRef(inline.gap);
    if (gapVar) {
      emit("gap", `${responsivePrefix}gap-[${gapVar}]`);
      delete inline.gap;
    }
  }
  if (typeof inline.rowGap === "number") {
    emit("rowGap", spacingClass("gap-y", inline.rowGap, responsivePrefix));
    delete inline.rowGap;
  }
  if (typeof inline.columnGap === "number") {
    emit("columnGap", spacingClass("gap-x", inline.columnGap, responsivePrefix));
    delete inline.columnGap;
  }

  const paddingVar = extractCssVarRef(inline.padding);
  if (paddingVar) {
    emit("padding", `${responsivePrefix}p-[${paddingVar}]`);
    delete inline.padding;
  }
  for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
    const key = `padding${side}` as keyof CSSProperties;
    const value = inline[key];
    if (typeof value === "number") {
      const prefix =
        side === "Top" ? "pt" : side === "Right" ? "pr" : side === "Bottom" ? "pb" : "pl";
      emit(key, spacingClass(prefix, value, responsivePrefix));
      delete inline[key];
    }
  }

  if (inline.width === "100%") take("width", "w-full");
  else if (inline.width === "auto") take("width", "w-auto");
  else if (typeof inline.width === "number") {
    emit("width", spacingClass("w", inline.width, responsivePrefix));
    delete inline.width;
  }

  if (inline.height === "100%") take("height", "h-full");
  else if (inline.height === "auto") take("height", "h-auto");
  else if (typeof inline.height === "number") {
    emit("height", spacingClass("h", inline.height, responsivePrefix));
    delete inline.height;
  }

  if (typeof inline.fontSize === "number") {
    emit("fontSize", `${responsivePrefix}text-[${inline.fontSize}px]`);
    delete inline.fontSize;
  }

  if (typeof inline.fontWeight === "number") {
    emit("fontWeight", `${responsivePrefix}font-[${inline.fontWeight}]`);
    delete inline.fontWeight;
  }

  if (typeof inline.lineHeight === "number") {
    emit("lineHeight", `${responsivePrefix}leading-[${inline.lineHeight}]`);
    delete inline.lineHeight;
  }

  if (inline.textAlign === "left") take("textAlign", "text-left");
  else if (inline.textAlign === "center") take("textAlign", "text-center");
  else if (inline.textAlign === "right") take("textAlign", "text-right");

  if (inline.textTransform === "uppercase") take("textTransform", "uppercase");
  else if (inline.textTransform === "lowercase") take("textTransform", "lowercase");
  else if (inline.textTransform === "capitalize") take("textTransform", "capitalize");
  else if (inline.textTransform === "none") take("textTransform", "normal-case");

  if (inline.fontVariantNumeric === "tabular-nums") take("fontVariantNumeric", "tabular-nums");
  else if (inline.fontVariantNumeric === "normal") take("fontVariantNumeric", "normal-nums");

  if (inline.textDecoration === "line-through") take("textDecoration", "line-through");

  if (typeof inline.color === "string") {
    const colorVar = extractCssVarRef(inline.color);
    emit(
      "color",
      colorVar
        ? `${responsivePrefix}text-[${colorVar}]`
        : colorClass("text", inline.color, responsivePrefix),
    );
    delete inline.color;
  }

  if (typeof inline.backgroundColor === "string" && !inline.background) {
    const bgVar = extractCssVarRef(inline.backgroundColor);
    emit(
      "backgroundColor",
      bgVar
        ? `${responsivePrefix}bg-[${bgVar}]`
        : colorClass("bg", inline.backgroundColor, responsivePrefix),
    );
    delete inline.backgroundColor;
  }

  if (typeof inline.borderColor === "string") {
    const borderVar = extractCssVarRef(inline.borderColor);
    emit(
      "borderColor",
      borderVar
        ? `${responsivePrefix}border-[${borderVar}]`
        : colorClass("border", inline.borderColor, responsivePrefix),
    );
    delete inline.borderColor;
  }

  if (inline.borderStyle === "solid" && typeof inline.borderWidth === "number") {
    if (inline.borderWidth === 1) emit("borderWidth", `${responsivePrefix}border`);
    else emit("borderWidth", `${responsivePrefix}border-[${inline.borderWidth}px]`);
    delete inline.borderWidth;
    delete inline.borderStyle;
  }

  if (typeof inline.borderRadius === "number") {
    const radiusClass =
      inline.borderRadius === 0
        ? `${responsivePrefix}rounded-none`
        : inline.borderRadius === 9999
          ? `${responsivePrefix}rounded-full`
          : `${responsivePrefix}rounded-[${inline.borderRadius}px]`;
    emit("borderRadius", radiusClass);
    delete inline.borderRadius;
  } else {
    const radiusVar = extractCssVarRef(inline.borderRadius);
    if (radiusVar) {
      emit("borderRadius", `${responsivePrefix}rounded-[${radiusVar}]`);
      delete inline.borderRadius;
    }
  }

  if (typeof inline.opacity === "number") {
    const pct = Math.round(inline.opacity * 100);
    if (pct % 5 === 0 && pct <= 100) {
      emit("opacity", `${responsivePrefix}opacity-${pct}`);
    } else {
      emit("opacity", `${responsivePrefix}opacity-[${inline.opacity}]`);
    }
    delete inline.opacity;
  }

  if (inline.position === "absolute") take("position", "absolute");
  else if (inline.position === "relative") take("position", "relative");
  else if (inline.position === "fixed") take("position", "fixed");
  else if (inline.position === "sticky") take("position", "sticky");

  if (typeof inline.top === "number" && inline.top === 0) take("top", "top-0");
  if (typeof inline.left === "number" && inline.left === 0) take("left", "left-0");
  if (typeof inline.right === "number" && inline.right === 0) take("right", "right-0");
  if (typeof inline.bottom === "number" && inline.bottom === 0) take("bottom", "bottom-0");

  if (inline.overflow === "hidden") take("overflow", "overflow-hidden");
  else if (inline.overflow === "auto") take("overflow", "overflow-auto");
  else if (inline.overflow === "scroll") take("overflow", "overflow-scroll");

  if (inline.flexGrow === 1) take("flexGrow", "grow");
  if (inline.flexShrink === 0) take("flexShrink", "shrink-0");

  if (inline.objectFit === "cover") take("objectFit", "object-cover");
  else if (inline.objectFit === "contain") take("objectFit", "object-contain");
  else if (inline.objectFit === "fill") take("objectFit", "object-fill");
  else if (inline.objectFit === "none") take("objectFit", "object-none");
  else if (inline.objectFit === "scale-down") take("objectFit", "object-scale-down");

  if (typeof inline.maxWidth === "number") {
    emit("maxWidth", spacingClass("max-w", inline.maxWidth, responsivePrefix));
    delete inline.maxWidth;
  } else if (inline.maxWidth === "none") {
    take("maxWidth", "max-w-none");
  }

  if (typeof inline.maxHeight === "number") {
    emit("maxHeight", spacingClass("max-h", inline.maxHeight, responsivePrefix));
    delete inline.maxHeight;
  } else if (inline.maxHeight === "none") {
    take("maxHeight", "max-h-none");
  }

  if (typeof inline.zIndex === "number" && Number.isInteger(inline.zIndex)) {
    const zClass = STANDARD_Z_INDEX.has(inline.zIndex)
      ? `z-${inline.zIndex}`
      : `z-[${inline.zIndex}]`;
    emit("zIndex", `${responsivePrefix}${zClass}`);
    delete inline.zIndex;
  } else if (inline.zIndex === "auto") {
    take("zIndex", "z-auto");
  }

  return { classes, inline };
}

function styleFromNode(css: CSSProperties): {
  className: string;
  styleAttr: string;
  inline: CSSProperties;
} {
  const { classes, inline } = cssToTailwindAndInline(css);
  const className = classes.filter(Boolean).join(" ");
  const styleAttr = serializeJsxStyle(inline);
  return { className, styleAttr, inline };
}

function serializeJsxStyle(css: CSSProperties, variables?: Record<string, string>): string {
  const entries = Object.entries(css).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );
  if (entries.length === 0 && !variables) return "";

  const parts = entries.map(([key, value]) => {
    if (typeof value === "number") {
      const pxProps = new Set([
        "width",
        "height",
        "top",
        "left",
        "right",
        "bottom",
        "paddingTop",
        "paddingRight",
        "paddingBottom",
        "paddingLeft",
        "marginTop",
        "marginRight",
        "marginBottom",
        "marginLeft",
        "fontSize",
        "borderWidth",
        "borderRadius",
        "gap",
        "rowGap",
        "columnGap",
        "letterSpacing",
        "minWidth",
        "minHeight",
        "maxWidth",
        "maxHeight",
      ]);
      const serialized = pxProps.has(key) && value !== 0 ? `${value}px` : String(value);
      return `${key}: ${JSON.stringify(serialized)}`;
    }
    return `${key}: ${JSON.stringify(String(value))}`;
  });

  // A spread keeps custom CSS properties valid in a typed React style literal.
  if (variables) parts.push(`...${JSON.stringify(variables)}`);
  return ` style={{ ${parts.join(", ")} }}`;
}

function attrs(className: string, styleAttr: string): string {
  const classAttr = className ? ` className="${className}"` : "";
  return `${classAttr}${styleAttr}`;
}

function nodeIdAttr(nodeId: string, enabled: boolean): string {
  if (!enabled) return "";
  if (/[&"\n\r]/.test(nodeId)) {
    return ` data-node-id={${JSON.stringify(nodeId)}}`;
  }
  return ` data-node-id="${nodeId}"`;
}

function mobileResponsivePrefix(): string {
  return COVER_MOBILE_PREFIX;
}

const INLINE_PX_PROPS = new Set([
  "width",
  "height",
  "top",
  "left",
  "right",
  "bottom",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "fontSize",
  "borderWidth",
  "borderRadius",
  "gap",
  "rowGap",
  "columnGap",
  "letterSpacing",
  "minWidth",
  "minHeight",
  "maxWidth",
  "maxHeight",
]);

function serializeComparableCssValue(key: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    return INLINE_PX_PROPS.has(key) && value !== 0 ? `${value}px` : String(value);
  }
  return String(value);
}

function camelToCssProp(key: string): string {
  return key
    .replace(/^Webkit/, "-webkit")
    .replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function inlineValueForArbitraryClass(key: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    raw = INLINE_PX_PROPS.has(key) && value !== 0 ? `${value}px` : String(value);
  } else {
    raw = String(value).trim();
  }
  if (!raw) return null;
  const cleaned = raw
    .replace(/"/g, "'")
    .replace(/[\[\]<>{};\\\n\r]+/g, "")
    .trim();
  if (!cleaned) return null;
  return sanitizeArbitrary(cleaned);
}

function responsiveClassesForNode(
  node: DesignNode,
  extraDesktopInline?: CSSProperties,
  hasMotion = false,
  variableStore?: DesignVariableStore | null,
): string[] {
  const mobile = node.responsiveOverrides?.mobile;
  if (!mobile || Object.keys(mobile).length === 0) return [];
  const mp = mobileResponsivePrefix();
  const desktopCss = exportNodeStyle(node, hasMotion, undefined, variableStore);
  const desktopConverted = cssToTailwindAndInline(desktopCss);
  const desktopInline: CSSProperties = extraDesktopInline
    ? { ...desktopConverted.inline, ...extraDesktopInline }
    : desktopConverted.inline;

  const mergedMobileCss = exportNodeStyle(node, hasMotion, "mobile", variableStore);
  const diffCss: CSSProperties = {};
  for (const [key, mobileVal] of Object.entries(mergedMobileCss)) {
    const mobileSerialized = serializeComparableCssValue(key, mobileVal);
    if (!mobileSerialized) continue;
    const desktopSerialized = serializeComparableCssValue(
      key,
      desktopCss[key as keyof CSSProperties],
    );
    if (mobileSerialized !== desktopSerialized) {
      (diffCss as Record<string, unknown>)[key] = mobileVal;
    }
  }
  if (diffCss.borderWidth !== undefined && mergedMobileCss.borderStyle !== undefined) {
    diffCss.borderStyle = mergedMobileCss.borderStyle;
  }
  if (
    desktopCss.background !== undefined &&
    mergedMobileCss.background === undefined &&
    mergedMobileCss.backgroundColor !== undefined
  ) {
    diffCss.backgroundColor = mergedMobileCss.backgroundColor;
  }
  for (const side of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const) {
    if (
      desktopCss[side] !== undefined &&
      mergedMobileCss[side] === undefined &&
      mergedMobileCss.padding === undefined
    ) {
      diffCss[side] = 0;
    }
  }

  const converted = cssToTailwindAndInline(diffCss, mp, desktopInline);
  const classes = [...converted.classes];

  // Convert remaining mobile inline properties (left/top, gridTemplateColumns/Rows, letterSpacing,
  // fontFamily, fontStyle, textDecoration, gradient background, boxShadow, filter, backdropFilter,
  // clipPath, transform, transformOrigin, mixBlendMode, minWidth/minHeight, etc.) into arbitrary classes.
  for (const [key, val] of Object.entries(converted.inline)) {
    const arb = inlineValueForArbitraryClass(key, val);
    if (!arb) continue;
    const bang = desktopInlineConflicts(desktopInline, key as keyof CSSProperties) ? "!" : "";
    classes.push(`${mp}${bang}[${camelToCssProp(key)}:${arb}]`);
  }

  // Breakout (position: "absolute") un-broken-out to relative on mobile: clear desktop left/top offsets.
  if (desktopCss.left !== undefined && mergedMobileCss.left === undefined) {
    classes.push(`${mp}![left:auto]`);
  }
  if (desktopCss.top !== undefined && mergedMobileCss.top === undefined) {
    classes.push(`${mp}![top:auto]`);
  }

  // Neutral resets for desktop properties cleared on mobile.
  if (desktopCss.fontFamily !== undefined && mergedMobileCss.fontFamily === undefined) {
    classes.push(`${mp}![font-family:inherit]`);
  }
  if (
    desktopCss.gridTemplateColumns !== undefined &&
    mergedMobileCss.gridTemplateColumns === undefined
  ) {
    classes.push(`${mp}![grid-template-columns:none]`);
  }
  if (
    desktopCss.gridTemplateRows !== undefined &&
    mergedMobileCss.gridTemplateRows === undefined
  ) {
    classes.push(`${mp}![grid-template-rows:none]`);
  }
  if (desktopCss.transform !== undefined && mergedMobileCss.transform === undefined) {
    classes.push(`${mp}![transform:none]`);
  }
  if (desktopCss.boxShadow !== undefined && mergedMobileCss.boxShadow === undefined) {
    classes.push(`${mp}![box-shadow:none]`);
  }
  if (desktopCss.filter !== undefined && mergedMobileCss.filter === undefined) {
    classes.push(`${mp}![filter:none]`);
  }
  if (desktopCss.backdropFilter !== undefined && mergedMobileCss.backdropFilter === undefined) {
    classes.push(`${mp}![backdrop-filter:none]`, `${mp}![-webkit-backdrop-filter:none]`);
  }
  if (desktopCss.mixBlendMode !== undefined && mergedMobileCss.mixBlendMode === undefined) {
    classes.push(`${mp}![mix-blend-mode:normal]`);
  }
  if (desktopCss.clipPath !== undefined && mergedMobileCss.clipPath === undefined) {
    classes.push(`${mp}![clip-path:none]`, `${mp}![-webkit-clip-path:none]`);
  }
  if (desktopCss.background !== undefined && mergedMobileCss.background === undefined) {
    classes.push(`${mp}![background-image:none]`);
  }

  if (desktopCss.backgroundColor !== undefined && mergedMobileCss.backgroundColor === undefined) {
    const bang = desktopInlineConflicts(desktopInline, "backgroundColor") ? "!" : "";
    classes.push(`${mp}${bang}bg-transparent`);
  }
  if (desktopCss.color !== undefined && mergedMobileCss.color === undefined) {
    const bang = desktopInlineConflicts(desktopInline, "color") ? "!" : "";
    classes.push(`${mp}${bang}text-inherit`);
  }
  if (desktopCss.borderColor !== undefined && mergedMobileCss.borderColor === undefined) {
    const bang = desktopInlineConflicts(desktopInline, "borderColor") ? "!" : "";
    classes.push(`${mp}${bang}border-transparent`);
  }

  return classes;
}

const DISPLAY_UTILITY_SET = new Set([
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "block",
  "inline-block",
  "inline",
  "contents",
  "hidden",
]);

function hasDesktopDisplayUtility(tokens: readonly string[]): boolean {
  return tokens.some((t) => DISPLAY_UTILITY_SET.has(stripImportantModifier(t)));
}

function defaultMobileDisplayForNode(node: DesignNode): string {
  const mobileStyle = resolveEffectiveStyle(node, "mobile");
  if (mobileStyle.display === "grid") return "grid";
  if (mobileStyle.display === "flex" || Boolean(mobileStyle.flexDirection)) return "flex";
  if (node.type === "input") {
    const t = inputTypeOf(node);
    if (t === "toggle") return "inline-flex";
    if (t === "search") return "flex";
    return "inline-block";
  }
  if (node.type === "icon") return "inline-flex";
  if (node.type === "button") return "inline-block";
  return "block";
}

function stripImportantModifier(token: string): string {
  return token.replace(/^!|!$/g, "");
}

function applyNodeHiddenClasses(tokens: string[], node: DesignNode): string[] {
  const hideDesktop = Boolean(node.hidden?.desktop);
  const hideMobile = Boolean(node.hidden?.mobile);
  if (!hideDesktop && !hideMobile) return tokens;

  const mp = mobileResponsivePrefix();
  const isDesktopDisplay = (t: string) => DISPLAY_UTILITY_SET.has(stripImportantModifier(t));
  const isMobileDisplay = (t: string) =>
    t.startsWith(mp) && DISPLAY_UTILITY_SET.has(stripImportantModifier(t.slice(mp.length)));

  if (hideDesktop && hideMobile) {
    const kept = tokens.filter((t) => !isDesktopDisplay(t) && !isMobileDisplay(t));
    return ["hidden", ...kept];
  }
  if (!hideDesktop && hideMobile) {
    const kept = tokens.filter((t) => !isMobileDisplay(t));
    return [...kept, `${mp}!hidden`];
  }
  // hideDesktop && !hideMobile
  const kept = tokens.filter((t) => !isDesktopDisplay(t));
  const hasExplicitMobileDisplay = kept.some(isMobileDisplay);
  if (hasExplicitMobileDisplay) {
    return ["hidden", ...kept];
  }
  return ["hidden", `${mp}${defaultMobileDisplayForNode(node)}`, ...kept];
}

/**
 * A frame's cover image and scrim for one breakpoint's style. Same rule as the canvas
 * (ComposeDocumentViewV6) and the HTML export: a mobile override of "" (or undefined) removes the
 * cover there, and an unsafe src (safeImageSrc) counts as no cover, as in HTML. The automatic scrim
 * uses this file's isLightColor (brightness > 160/255), which differs slightly from the canvas's
 * threshold (> 0.6).
 */
function coverState(style: DesignNodeStyle): { src: string; scrim: boolean } {
  const src = safeImageSrc(style.coverImage);
  const scrim =
    Boolean(src) && (style.scrimEnabled !== undefined ? style.scrimEnabled : isLightColor(style.foreground));
  return { src, scrim };
}

/** Classes that show an element at only one breakpoint ("" when it shows at both). */
function breakpointVisibility(desktop: boolean, mobile: boolean): string {
  if (desktop === mobile) return "";
  return desktop ? `${COVER_MOBILE_PREFIX}hidden` : `hidden ${COVER_MOBILE_PREFIX}block`;
}

/** A URL for a srcset list, where whitespace would end the URL. */
function srcsetUrl(src: string): string {
  return src.replace(/\s/g, (ch) => encodeURIComponent(ch));
}

/**
 * A JSX attribute value as an expression. JSX string attributes have no escapes, so a quote in a
 * URL would end the attribute; a JS string literal inside braces carries any text.
 */
function jsxExpressionAttr(value: string): string {
  return `{${JSON.stringify(value)}}`;
}

/**
 * Safe JSX attribute value: uses a clean double-quoted string when safe, and falls back to a JSX
 * expression `{...}` whenever quotes, backslashes, or newlines would break a JSX string literal.
 */
function jsxAttrValue(value: string): string {
  if (/["\\\r\n\u2028\u2029]/.test(value)) {
    return jsxExpressionAttr(value);
  }
  return JSON.stringify(value);
}

const COVER_FITS = new Set(["cover", "contain"]);
/** Keep user-entered CSS positions in React style values, outside Tailwind's class syntax. */
function coverFitAndPosition(desktop: DesignNodeStyle, mobile: DesignNodeStyle): {
  classes: string[];
  inline: CSSProperties;
  variables?: Record<string, string>;
} {
  const mp = COVER_MOBILE_PREFIX;
  const classes: string[] = [];
  const inline: CSSProperties = {};
  const fit = desktop.coverSize || "cover";
  const mobileFit = mobile.coverSize || "cover";
  if (fit !== mobileFit && COVER_FITS.has(fit) && COVER_FITS.has(mobileFit)) {
    classes.push(`object-${fit}`, `${mp}object-${mobileFit}`);
  } else {
    inline.objectFit = fit;
  }
  const position = desktop.coverPosition || "center";
  const mobilePosition = mobile.coverPosition || "center";
  if (position !== mobilePosition) {
    classes.push("[object-position:var(--cover-desktop-position)]", `${mp}[object-position:var(--cover-mobile-position)]`);
    return { classes, inline, variables: { "--cover-desktop-position": position, "--cover-mobile-position": mobilePosition } };
  }
  inline.objectPosition = position;
  return { classes, inline };
}

function withOverCoverTokens(tokens: string[], node: DesignNode, overCover: boolean): string[] {
  if (!overCover) return tokens;
  const mobileStyle = resolveEffectiveStyle(node, "mobile");
  if (node.style.position === "absolute") {
    if (
      mobileStyle.position !== "absolute" &&
      mobileStyle.zIndex == null &&
      !tokens.some((t) => t.startsWith(`${mobileResponsivePrefix()}z-`))
    ) {
      return [...tokens, `${mobileResponsivePrefix()}z-[1]`];
    }
    return tokens;
  }
  const next = [...tokens];
  if (!next.includes("relative") && !next.includes("sticky") && !next.includes("fixed")) {
    next.push("relative");
  }
  if (node.style.zIndex == null && !next.some((t) => /^z-/.test(t))) {
    next.push("z-[1]");
  }
  return next;
}

function isObjectFitToken(token: string): boolean {
  const lastColon = token.lastIndexOf(":");
  const bare = stripImportantModifier(lastColon === -1 ? token : token.slice(lastColon + 1));
  return (
    bare.startsWith("object-") ||
    bare.startsWith("[object-fit:") ||
    bare.startsWith("[object-position:")
  );
}

function motionNodeClass(scope: string, nodeId: string): string {
  return `sos-node-${scopedMotionExportId(scope, nodeId)}`;
}

const TRANSITION_TAILWIND_CLASS: Record<string, string> = {
  all: "transition-all",
  transform: "transition-transform",
  opacity: "transition-opacity",
  colors: "transition-colors",
  shadow: "transition-shadow",
};

function exportNodeStyle(
  node: DesignNode,
  hasMotion: boolean,
  breakpoint?: "mobile",
  variableStore?: DesignVariableStore | null,
): CSSProperties {
  const css = designStyleToCSS(
    resolveEffectiveStyle(node, breakpoint),
    variableStore ? { variableStore } : undefined,
  );
  return hasMotion ? withoutMotionStyleProperties(css, node) : css;
}

function motionClassesForNode(node: DesignNode, scope: string): string[] {
  const classes = ["sos-motion", motionNodeClass(scope, node.id)];
  const desktopTransition = sanitizeTransitionValue(node.style.transition);
  if (desktopTransition) {
    classes.push(TRANSITION_TAILWIND_CLASS[desktopTransition.property ?? "all"] ?? "transition-all");
  }
  return classes;
}

function escapeTemplateLiteral(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

function renderRichTextJsxParts(
  spans: readonly TextSpan[],
  disableLinks: boolean,
): string[] {
  const parts: string[] = [];
  for (const span of spans) {
    if (!span || typeof span.text !== "string" || span.text.length === 0) continue;
    const textExpr = `{${escapeJsxString(span.text)}}`;
    const safeHref = disableLinks ? undefined : sanitizeSpanHref(span.href);
    const classes: string[] = [];
    const inline: CSSProperties = {};

    if (span.bold) classes.push("font-bold");
    if (span.italic) classes.push("italic");
    if (span.underline && span.strikethrough) {
      inline.textDecoration = "underline line-through";
    } else if (span.underline) {
      classes.push("underline");
    } else if (span.strikethrough) {
      classes.push("line-through");
    }
    if (span.code) {
      classes.push(
        "font-mono",
        "text-[0.9em]",
        "bg-[rgba(128,128,128,0.14)]",
        "px-[5px]",
        "py-[1px]",
        "rounded-[4px]",
      );
    }
    if (typeof span.color === "string" && isSafeSpanColor(span.color)) {
      const safeColor = span.color.trim();
      inline.color = safeColor;
      inline.WebkitTextFillColor = safeColor;
    }

    const attrStr = attrs(classes.join(" "), serializeJsxStyle(inline));
    if (span.code) {
      const codeEl = `<code${attrStr}>${textExpr}</code>`;
      parts.push(
        safeHref
          ? `<a href=${jsxAttrValue(safeHref)} rel="noopener noreferrer">${codeEl}</a>`
          : codeEl,
      );
    } else if (safeHref) {
      parts.push(
        `<a href=${jsxAttrValue(safeHref)} rel="noopener noreferrer"${attrStr}>${textExpr}</a>`,
      );
    } else if (attrStr) {
      parts.push(`<span${attrStr}>${textExpr}</span>`);
    } else {
      parts.push(textExpr);
    }
  }
  return parts;
}

function buildTextGradientSpanAttrs(desktopCss: string, mobileCss: string): string {
  const mp = mobileResponsivePrefix();
  if (desktopCss && desktopCss === mobileCss) {
    return attrs(
      "bg-clip-text text-transparent",
      serializeJsxStyle({
        backgroundImage: desktopCss,
        WebkitBackgroundClip: "text",
        WebkitTextFillColor: "transparent",
      }),
    );
  }
  if (desktopCss && !mobileCss) {
    return attrs(
      [
        "bg-clip-text",
        "text-transparent",
        `${mp}![background-image:none]`,
        `${mp}![background-clip:border-box]`,
        `${mp}![-webkit-background-clip:border-box]`,
        `${mp}![color:inherit]`,
        `${mp}![-webkit-text-fill-color:inherit]`,
      ].join(" "),
      serializeJsxStyle({
        backgroundImage: desktopCss,
        WebkitBackgroundClip: "text",
        WebkitTextFillColor: "transparent",
      }),
    );
  }
  if (!desktopCss && mobileCss) {
    return attrs(
      [
        `${mp}bg-clip-text`,
        `${mp}text-transparent`,
        `${mp}[background-image:var(--text-grad-mobile)]`,
        `${mp}[-webkit-background-clip:text]`,
        `${mp}[-webkit-text-fill-color:transparent]`,
      ].join(" "),
      serializeJsxStyle({}, { "--text-grad-mobile": mobileCss }),
    );
  }
  return attrs(
    ["bg-clip-text", "text-transparent", `${mp}![background-image:var(--text-grad-mobile)]`].join(
      " ",
    ),
    serializeJsxStyle(
      {
        backgroundImage: desktopCss,
        WebkitBackgroundClip: "text",
        WebkitTextFillColor: "transparent",
      },
      { "--text-grad-mobile": mobileCss },
    ),
  );
}

type TsxShaderColorSlot = {
  fallback: string;
  cssVar?: string;
};

type TsxShaderConfig = {
  sourceKey: string;
  colors: TsxShaderColorSlot[];
  speed: number;
  scale: number;
  distortion: number;
  grain: number;
  angle: number;
  seed: number;
  fallbackCss: string;
};

type TsxShaderCollector = {
  sources: Record<string, string>;
  configs: Array<{ name: string; config: TsxShaderConfig }>;
  register: (
    shader: ShaderFillValue,
    variableStore?: DesignVariableStore | null,
  ) => string;
};

function clampFiniteShaderNumber(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function createTsxShaderCollector(): TsxShaderCollector {
  const sources: Record<string, string> = {};
  const configs: Array<{ name: string; config: TsxShaderConfig }> = [];
  const keyBySource = new Map<string, string>();
  const nameByConfigJson = new Map<string, string>();
  let customCount = 0;

  return {
    sources,
    configs,
    register(shader, variableStore) {
      const normalized = sanitizeShaderFillValue(shader) ?? shader;
      const glsl = getShaderFragmentSource(normalized);
      let sourceKey = keyBySource.get(glsl);
      if (!sourceKey) {
        sourceKey =
          normalized.preset !== "custom" && !(normalized.preset in sources)
            ? normalized.preset
            : `custom-${++customCount}`;
        keyBySource.set(glsl, sourceKey);
        sources[sourceKey] = glsl;
      }

      const config: TsxShaderConfig = {
        sourceKey,
        colors: resolveShaderCssVarColors(normalized, variableStore),
        speed: clampFiniteShaderNumber(normalized.speed, 0, 3, 0.55),
        scale: clampFiniteShaderNumber(normalized.scale, 0.2, 5, 1),
        distortion: clampFiniteShaderNumber(normalized.distortion, 0, 2.5, 0.7),
        grain: clampFiniteShaderNumber(normalized.grain, 0, 1, 0.06),
        angle: clampFiniteShaderNumber(normalized.angle, -360, 360, 0),
        seed: clampFiniteShaderNumber(normalized.seed, 0, 1000, 0),
        fallbackCss: shaderToFallbackCss(normalized, variableStore),
      };

      const serialized = JSON.stringify(config);
      const existingName = nameByConfigJson.get(serialized);
      if (existingName) return existingName;

      const name = `STUDIO_SHADER_CONFIG_${configs.length}`;
      nameByConfigJson.set(serialized, name);
      configs.push({ name, config });
      return name;
    },
  };
}

function tsxShadersMatch(
  a: ShaderFillValue | null,
  b: ShaderFillValue | null,
  variableStore?: DesignVariableStore | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.preset !== b.preset ||
    a.speed !== b.speed ||
    a.scale !== b.scale ||
    a.distortion !== b.distortion ||
    (a.grain ?? 0.06) !== (b.grain ?? 0.06) ||
    (a.angle ?? 0) !== (b.angle ?? 0) ||
    (a.seed ?? 0) !== (b.seed ?? 0)
  ) {
    return false;
  }
  if (getShaderFragmentSource(a) !== getShaderFragmentSource(b)) return false;
  return (
    JSON.stringify(resolveShaderCssVarColors(a, variableStore)) ===
    JSON.stringify(resolveShaderCssVarColors(b, variableStore))
  );
}

const STATE_CASCADE_ORDER: readonly InteractionState[] = ["hover", "focus", "active"];

function stateHashBase36(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, "0");
}

function stateNodeClass(scope: string, nodeId: string): string {
  return `sos-state-${scopedMotionExportId(scope, nodeId)}`;
}

function isSafeForTailwindArbitrary(prop: string, value: string): boolean {
  if (!value || value.length > 160) return false;
  if (/[\[\]{}<>;\\"'_\r\n]/.test(value)) return false;
  if (prop === "background") {
    if (/\bin\s+oklch\b/i.test(value)) return false;
    if ((value.match(/,/g)?.length ?? 0) > 2) return false;
  }
  return true;
}

function formatTailwindArbitraryValue(value: string): string {
  return value
    .trim()
    .replace(/\s*,\s*/g, ",")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, "_");
}

function nodeNeedsStateTextGradientSpan(node: DesignNode): boolean {
  if (!nodeHasInteractionStates(node)) return false;
  const mobileStyle = resolveEffectiveStyle(node, "mobile");
  const hasBaseGrad =
    Boolean(node.style.textGradient && node.style.textGradient.stops.length >= 2) ||
    Boolean(mobileStyle.textGradient && mobileStyle.textGradient.stops.length >= 2);
  if (hasBaseGrad) return true;
  for (const state of INTERACTION_STATES) {
    const dGrad = node.style.states?.[state]?.textGradient;
    if (dGrad && dGrad.stops.length >= 2) return true;
    const mGrad = mobileStyle.states?.[state]?.textGradient;
    if (mGrad && mGrad.stops.length >= 2) return true;
  }
  return false;
}

function extractMobileStateRulesFromCss(css: string): string[] {
  const match = css.match(/@media \(max-width: \d+px\) \{\n([\s\S]*?)\n\}/);
  if (!match) return [];
  return match[1]!
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const TAILWIND_ARBITRARY_CHECK_PROPS = new Set([
  "background",
  "box-shadow",
  "filter",
  "backdrop-filter",
  "-webkit-backdrop-filter",
  "clip-path",
  "-webkit-clip-path",
  "transform",
  "transform-origin",
  "outline",
  "outline-offset",
]);

type FallbackNodeEntry = {
  node: DesignNode;
  desktopFallbackByState: Partial<Record<InteractionState, Record<string, string>>>;
  textGradientByState: Partial<Record<InteractionState, Record<string, string>>>;
  hasMobileDiff: boolean;
  mobileHashPart: string;
};

type TsxStateFallbackResult = {
  css: string;
  fallbackClassByNodeId: Map<string, string>;
};

function formatImportantCssDecls(decls: Record<string, string>): string {
  return Object.entries(decls)
    .map(([prop, val]) => `${prop}: ${val} !important;`)
    .join(" ");
}

/**
 * Collects scoped `<style>` fallback rules ONLY for interactive-state cases that cannot be
 * cleanly expressed as single-element Tailwind utilities:
 * 1. `textGradient` overridden/cleared inside a state (targets inner `<span data-text-gradient="true">`)
 * 2. Mobile-specific `responsiveOverrides.mobile.states` overrides (different/cleared state on mobile)
 * 3. Complex declaration values unsuitable for Tailwind arbitrary syntax (e.g. OKLCh/multi-stop gradients)
 */
function collectTsxStateFallback(
  root: DesignNode,
  variableStore?: DesignVariableStore | null,
): TsxStateFallbackResult {
  if (!treeHasInteractionStates(root)) {
    return { css: "", fallbackClassByNodeId: new Map() };
  }

  const entries: FallbackNodeEntry[] = [];

  const visit = (node: DesignNode) => {
    if (nodeHasInteractionStates(node)) {
      const desktopFallbackByState: Partial<Record<InteractionState, Record<string, string>>> = {};
      const textGradientByState: Partial<Record<InteractionState, Record<string, string>>> = {};
      let needsFallback = false;

      for (const state of STATE_CASCADE_ORDER) {
        const stateOv = node.style.states?.[state];
        if (!stateOv || !isNonEmptyStateOverride(stateOv)) continue;
        const { declarations, textGradientDeclarations } = interactionStateToCssDeclarations(
          stateOv,
          node.style,
          variableStore ?? undefined,
        );
        if (textGradientDeclarations && Object.keys(textGradientDeclarations).length > 0) {
          textGradientByState[state] = textGradientDeclarations;
          needsFallback = true;
        }
        const unsafeDecls: Record<string, string> = {};
        for (const [prop, val] of Object.entries(declarations)) {
          if (prop === "background-color" && declarations["background"]) continue;
          if (TAILWIND_ARBITRARY_CHECK_PROPS.has(prop) && !isSafeForTailwindArbitrary(prop, val)) {
            unsafeDecls[prop] = val;
          }
        }
        if (Object.keys(unsafeDecls).length > 0) {
          desktopFallbackByState[state] = unsafeDecls;
          needsFallback = true;
        }
      }

      const mobileStyle = node.responsiveOverrides?.mobile
        ? resolveEffectiveStyle(node, "mobile")
        : undefined;
      let hasMobileDiff = false;
      let mobileHashPart = "";
      if (mobileStyle) {
        const mobileCompiledSummary: Record<string, unknown> = {};
        for (const state of STATE_CASCADE_ORDER) {
          const stateOv = node.style.states?.[state];
          const mobileOv = mobileStyle.states?.[state];
          const hasDesktopOv = Boolean(stateOv && isNonEmptyStateOverride(stateOv));
          const hasMobileOv = Boolean(mobileOv && isNonEmptyStateOverride(mobileOv));
          const desktopCompiled = hasDesktopOv
            ? interactionStateToCssDeclarations(stateOv!, node.style, variableStore ?? undefined)
            : null;
          const mobileCompiled = hasMobileOv
            ? interactionStateToCssDeclarations(mobileOv!, mobileStyle, variableStore ?? undefined)
            : null;
          const compiledDiffers =
            Boolean(desktopCompiled) !== Boolean(mobileCompiled) ||
            (desktopCompiled !== null &&
              mobileCompiled !== null &&
              !stateDeclarationsEqual(desktopCompiled, mobileCompiled));
          if (compiledDiffers) {
            hasMobileDiff = true;
            needsFallback = true;
            mobileCompiledSummary[state] = mobileCompiled ?? "cleared";
          }
        }
        if (hasMobileDiff) {
          mobileHashPart = JSON.stringify({
            states: mobileCompiledSummary,
            gradient: mobileStyle.gradient,
            textGradient: mobileStyle.textGradient,
            background: mobileStyle.background,
          });
        }
      }

      if (needsFallback) {
        entries.push({
          node,
          desktopFallbackByState,
          textGradientByState,
          hasMobileDiff,
          mobileHashPart,
        });
      }
    }

    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  visit(root);

  if (entries.length === 0) {
    return { css: "", fallbackClassByNodeId: new Map() };
  }

  const hashSeed = entries
    .map(
      (e) =>
        `${e.node.id}|${JSON.stringify(e.desktopFallbackByState)}|${JSON.stringify(e.textGradientByState)}|${e.mobileHashPart}`,
    )
    .join("\n");
  const scope = stateHashBase36(hashSeed);

  const fallbackClassByNodeId = new Map<string, string>();
  const desktopRules: string[] = [];
  const mobileRules: string[] = [];

  for (const entry of entries) {
    const cls = stateNodeClass(scope, entry.node.id);
    fallbackClassByNodeId.set(entry.node.id, cls);
    const selector = `.${cls}`;

    for (const state of STATE_CASCADE_ORDER) {
      const pseudo = INTERACTION_STATE_PSEUDO[state];
      const desktopDecls = entry.desktopFallbackByState[state];
      if (desktopDecls && Object.keys(desktopDecls).length > 0) {
        desktopRules.push(`${selector}${pseudo} { ${formatImportantCssDecls(desktopDecls)} }`);
      }
      const tgDecls = entry.textGradientByState[state];
      if (tgDecls && Object.keys(tgDecls).length > 0) {
        const body = formatImportantCssDecls(tgDecls);
        desktopRules.push(
          `${selector}${pseudo}[data-text-gradient="true"], ${selector}${pseudo} [data-text-gradient="true"] { ${body} }`,
        );
      }
    }

    if (entry.hasMobileDiff) {
      const singleNode: DesignNode = { ...entry.node, children: undefined };
      // Double class selector gives (0,3,0) specificity inside `@layer utilities` so mobile
      // `@media` rules cleanly override desktop Tailwind `hover:!` utilities `(0,2,0)`.
      const mobileCollected = collectTreeStateCss(singleNode, {
        selectorForNode: () => `.${cls}.${cls}`,
        variableStore: variableStore ?? undefined,
        editorCanvas: false,
        dividerIsDirectHr: true,
      }).css;
      const extracted = extractMobileStateRulesFromCss(mobileCollected);
      mobileRules.push(...extracted);
    }
  }

  const sections: string[] = [];
  if (desktopRules.length > 0) {
    sections.push(desktopRules.join("\n"));
  }
  if (mobileRules.length > 0) {
    sections.push(
      `@media (max-width: ${MOBILE_MAX}px) {\n${mobileRules.map((r) => `  ${r}`).join("\n")}\n}`,
    );
  }
  const innerCss = sections.join("\n");
  // Place fallback rules inside `@layer utilities` so `!important` declarations compete in the
  // same CSS Cascade layer as Tailwind v4 utilities (instead of losing to layered `!important`).
  const css = innerCss
    ? `@layer theme, base, components, utilities;\n@layer utilities {\n${innerCss
        .split("\n")
        .map((line) => (line ? `  ${line}` : ""))
        .join("\n")}\n}`
    : "";

  return {
    css,
    fallbackClassByNodeId,
  };
}

function stateClassesForNode(
  node: DesignNode,
  desktopInline: CSSProperties,
  hasMotion: boolean,
  variableStore: DesignVariableStore | null | undefined,
  fallbackClass: string | undefined,
  existingClasses: readonly string[] = [],
): string[] {
  if (!nodeHasInteractionStates(node)) return [];

  const classes: string[] = [];
  if (fallbackClass) {
    classes.push(fallbackClass);
  }

  const hasTransitionClass = existingClasses.some(
    (c) => c === "transition" || c.startsWith("transition-"),
  );
  if (node.style.transition === undefined) {
    if (!hasTransitionClass) {
      classes.push("transition-all");
    }
    classes.push("duration-150", "motion-reduce:transition-none");
  }

  const mobileStyle = node.responsiveOverrides?.mobile
    ? resolveEffectiveStyle(node, "mobile")
    : undefined;
  const hasPointerState =
    isNonEmptyStateOverride(node.style.states?.hover) ||
    isNonEmptyStateOverride(node.style.states?.active) ||
    isNonEmptyStateOverride(mobileStyle?.states?.hover) ||
    isNonEmptyStateOverride(mobileStyle?.states?.active);
  const isInteractiveElement =
    node.type === "button" ||
    node.type === "frame" ||
    Boolean(safeLinkHref(node.content?.href));
  if (hasPointerState && isInteractiveElement && !existingClasses.includes("cursor-pointer")) {
    classes.push("cursor-pointer");
  }

  const conflictInline: CSSProperties = { ...desktopInline };
  if (hasMotion) {
    if (node.style.motion || node.style.transition?.hoverOpacity !== undefined) {
      conflictInline.opacity = 1;
    }
    if (node.style.motion?.preset === "blurIn") {
      conflictInline.filter = "blur(0px)";
    }
    if (
      node.style.transition?.hoverScale !== undefined ||
      node.style.transition?.hoverTranslateY !== undefined
    ) {
      conflictInline.transform = "none";
    }
  }

  const bangFor = (key: keyof CSSProperties): string =>
    desktopInlineConflicts(conflictInline, key) ? "!" : "";

  for (const state of STATE_CASCADE_ORDER) {
    const stateOv = node.style.states?.[state];
    if (!stateOv || !isNonEmptyStateOverride(stateOv)) continue;
    const prefix = INTERACTION_STATE_TW_PREFIX[state];
    const { declarations } = interactionStateToCssDeclarations(
      stateOv,
      node.style,
      variableStore ?? undefined,
    );

    const cssProps: CSSProperties = {};
    const postClasses: string[] = [];

    if (declarations["background-image"] === "none") {
      classes.push(`${prefix}${bangFor("backgroundImage")}[background-image:none]`);
    }
    if (declarations["background"]) {
      if (isSafeForTailwindArbitrary("background", declarations["background"])) {
        postClasses.push(
          `${prefix}${bangFor("background")}[background:${formatTailwindArbitraryValue(declarations["background"])}]`,
        );
      }
    } else if (declarations["background-color"]) {
      if (declarations["background-color"] === "transparent") {
        classes.push(`${prefix}${bangFor("backgroundColor")}bg-transparent`);
      } else {
        cssProps.backgroundColor = declarations["background-color"];
      }
    }

    if (declarations["color"]) {
      if (declarations["color"] === "inherit") {
        classes.push(`${prefix}${bangFor("color")}text-inherit`);
      } else {
        cssProps.color = declarations["color"];
      }
    }

    if (node.type === "divider") {
      if (declarations["border-color"]) {
        const colorVar = extractCssVarRef(declarations["border-color"]);
        const arb = colorVar ?? formatTailwindArbitraryValue(declarations["border-color"]);
        postClasses.push(`${prefix}${bangFor("borderTopColor")}[border-top-color:${arb}]`);
      }
      if (declarations["border-width"]) {
        postClasses.push(
          `${prefix}${bangFor("borderTopWidth")}[border-top-width:${formatTailwindArbitraryValue(declarations["border-width"])}]`,
        );
      }
    } else {
      if (declarations["border-color"]) {
        if (declarations["border-color"] === "transparent") {
          classes.push(`${prefix}${bangFor("borderColor")}border-transparent`);
        } else {
          cssProps.borderColor = declarations["border-color"];
        }
      }
      if (declarations["border-width"]) {
        const bwMatch = declarations["border-width"].match(/^(\d+(?:\.\d+)?)px$/);
        const bwNum = bwMatch ? Number(bwMatch[1]) : undefined;
        if (bwNum === 0) {
          classes.push(`${prefix}${bangFor("borderWidth")}border-0`);
        } else if (bwNum !== undefined && declarations["border-style"] === "solid") {
          cssProps.borderWidth = bwNum;
          cssProps.borderStyle = "solid";
        } else if (bwNum !== undefined) {
          classes.push(
            `${prefix}${bangFor("borderWidth")}${bwNum === 1 ? "border" : `border-[${bwNum}px]`}`,
          );
        }
      } else if (declarations["border-style"] === "solid") {
        classes.push(`${prefix}${bangFor("borderStyle")}border-solid`);
      }
    }

    if (declarations["border-radius"]) {
      const brMatch = declarations["border-radius"].match(/^(\d+(?:\.\d+)?)px$/);
      if (brMatch) {
        cssProps.borderRadius = Number(brMatch[1]);
      } else if (extractCssVarRef(declarations["border-radius"])) {
        cssProps.borderRadius = declarations["border-radius"];
      } else {
        postClasses.push(
          `${prefix}${bangFor("borderRadius")}rounded-[${formatTailwindArbitraryValue(declarations["border-radius"])}]`,
        );
      }
    }

    if (declarations["font-weight"]) {
      const fw = Number(declarations["font-weight"]);
      if (Number.isFinite(fw)) cssProps.fontWeight = fw;
    }

    if (declarations["text-decoration"]) {
      if (declarations["text-decoration"] === "underline") {
        classes.push(`${prefix}${bangFor("textDecoration")}underline`);
      } else if (declarations["text-decoration"] === "line-through") {
        cssProps.textDecoration = "line-through";
      } else if (declarations["text-decoration"] === "none") {
        classes.push(`${prefix}${bangFor("textDecoration")}no-underline`);
      }
    }

    if (declarations["letter-spacing"]) {
      postClasses.push(
        `${prefix}${bangFor("letterSpacing")}tracking-[${formatTailwindArbitraryValue(declarations["letter-spacing"])}]`,
      );
    }

    if (declarations["opacity"]) {
      const op = Number(declarations["opacity"]);
      if (Number.isFinite(op)) cssProps.opacity = op;
    }

    if (declarations["mix-blend-mode"]) {
      postClasses.push(
        `${prefix}${bangFor("mixBlendMode")}mix-blend-${declarations["mix-blend-mode"]}`,
      );
    }

    const converted = cssToTailwindAndInline(cssProps, prefix, conflictInline);
    classes.push(...converted.classes, ...postClasses);

    if (declarations["box-shadow"] && isSafeForTailwindArbitrary("box-shadow", declarations["box-shadow"])) {
      classes.push(
        `${prefix}${bangFor("boxShadow")}[box-shadow:${formatTailwindArbitraryValue(declarations["box-shadow"])}]`,
      );
    }
    if (declarations["filter"] && isSafeForTailwindArbitrary("filter", declarations["filter"])) {
      classes.push(
        `${prefix}${bangFor("filter")}[filter:${formatTailwindArbitraryValue(declarations["filter"])}]`,
      );
    }
    if (
      declarations["backdrop-filter"] &&
      isSafeForTailwindArbitrary("backdrop-filter", declarations["backdrop-filter"])
    ) {
      const bfArb = formatTailwindArbitraryValue(declarations["backdrop-filter"]);
      classes.push(
        `${prefix}${bangFor("backdropFilter")}[backdrop-filter:${bfArb}]`,
        `${prefix}${bangFor("WebkitBackdropFilter")}[-webkit-backdrop-filter:${bfArb}]`,
      );
    }
    if (declarations["clip-path"] && isSafeForTailwindArbitrary("clip-path", declarations["clip-path"])) {
      const cpArb = formatTailwindArbitraryValue(declarations["clip-path"]);
      classes.push(
        `${prefix}${bangFor("clipPath")}[clip-path:${cpArb}]`,
        `${prefix}${bangFor("WebkitClipPath")}[-webkit-clip-path:${cpArb}]`,
      );
    }
    if (declarations["transform"]) {
      const tVal = declarations["transform"];
      if (tVal === "none") {
        const bang = bangFor("transform");
        classes.push(`${prefix}${bang}[transform:none]`, `${prefix}${bang}scale-100`);
      } else if (
        !desktopInlineConflicts(conflictInline, "transform") &&
        stateOv.transform?.scale &&
        stateOv.transform.scale.x === stateOv.transform.scale.y &&
        !stateOv.transform.rotate
      ) {
        classes.push(`${prefix}scale-[${stateOv.transform.scale.x}]`);
      } else if (isSafeForTailwindArbitrary("transform", tVal)) {
        classes.push(
          `${prefix}${bangFor("transform")}[transform:${formatTailwindArbitraryValue(tVal)}]`,
        );
      }
    }
    if (
      declarations["transform-origin"] &&
      isSafeForTailwindArbitrary("transform-origin", declarations["transform-origin"])
    ) {
      classes.push(
        `${prefix}${bangFor("transformOrigin")}[transform-origin:${formatTailwindArbitraryValue(declarations["transform-origin"])}]`,
      );
    }
    if (declarations["outline"] && isSafeForTailwindArbitrary("outline", declarations["outline"])) {
      classes.push(
        `${prefix}${bangFor("outline")}[outline:${formatTailwindArbitraryValue(declarations["outline"])}]`,
      );
    }
    if (
      declarations["outline-offset"] &&
      isSafeForTailwindArbitrary("outline-offset", declarations["outline-offset"])
    ) {
      classes.push(
        `${prefix}${bangFor("outlineOffset")}[outline-offset:${formatTailwindArbitraryValue(declarations["outline-offset"])}]`,
      );
    }
  }

  return classes;
}

function renderNode(
  node: DesignNode,
  depth: number,
  isExportRoot: boolean,
  usedIcons: Set<string>,
  nodeIdAttributes: boolean,
  overCover = false,
  motionScope?: string,
  variableStore?: DesignVariableStore | null,
  fallbackClassByNodeId?: Map<string, string>,
  shaderCollector?: TsxShaderCollector,
): string {
  if (!isExportRoot && Boolean(node.hidden?.desktop) && Boolean(node.hidden?.mobile)) {
    return "";
  }
  const pad = indent(depth);
  const hasMotion = Boolean(motionScope && nodeHasMotion(node));
  const css = exportNodeStyle(node, hasMotion, undefined, variableStore);
  const { className, styleAttr, inline: nodeInline } = styleFromNode(css);
  const motionClasses = motionScope && hasMotion ? motionClassesForNode(node, motionScope) : [];
  const baseClassList = className ? className.split(" ") : [];
  const fallbackStateClass = fallbackClassByNodeId?.get(node.id);
  const stateClasses = stateClassesForNode(
    node,
    nodeInline,
    hasMotion,
    variableStore,
    fallbackStateClass,
    [...baseClassList, ...motionClasses],
  );
  const rawTokens = [
    ...baseClassList,
    ...responsiveClassesForNode(node, undefined, hasMotion, variableStore),
    ...motionClasses,
    ...stateClasses,
  ].filter(Boolean);
  const coveredTokens = withOverCoverTokens(rawTokens, node, overCover);
  const mergedTokens = applyNodeHiddenClasses(coveredTokens, node);
  const mergedClass = mergedTokens.join(" ");
  const idAttr = nodeIdAttr(node.id, nodeIdAttributes);
  const tabIndexAttr = nodeNeedsInteractiveTabIndex(node) ? " tabIndex={0}" : "";

  switch (node.type) {
    case "frame": {
      const tag = isExportRoot ? "section" : "div";
      const mobileStyle = resolveEffectiveStyle(node, "mobile");
      const desktopCover = coverState(node.style);
      const mobileCover = coverState(mobileStyle);
      const hasAnyCover = Boolean(desktopCover.src || mobileCover.src);
      const desktopShader = node.style.shader ?? null;
      const mobileShader = mobileStyle.shader ?? null;
      const hasAnyShader = Boolean(desktopShader || mobileShader);
      const hasAnyBgLayer = hasAnyCover || hasAnyShader;
      let frameTokens = coveredTokens;
      if (
        hasAnyBgLayer &&
        !frameTokens.includes("relative") &&
        !frameTokens.includes("absolute") &&
        !frameTokens.includes("fixed") &&
        !frameTokens.includes("sticky")
      ) {
        frameTokens = [...frameTokens, "relative"];
      }
      if (
        hasAnyBgLayer &&
        !node.style.overflow &&
        !frameTokens.some((t) => t.startsWith("overflow-"))
      ) {
        frameTokens = [...frameTokens, "overflow-hidden"];
      }
      const frameClass = applyNodeHiddenClasses(frameTokens, node).join(" ");

      const lines: string[] = [];
      lines.push(`${pad}<${tag}${idAttr}${tabIndexAttr}${attrs(frameClass, styleAttr)}>`);

      if (hasAnyShader && shaderCollector) {
        const baseShaderClass = "absolute inset-0 w-full h-full z-0 pointer-events-none rounded-[inherit]";
        if (desktopShader && mobileShader && tsxShadersMatch(desktopShader, mobileShader, variableStore)) {
          const configName = shaderCollector.register(desktopShader, variableStore);
          lines.push(
            `${indent(depth + 1)}<StudioShaderCanvas config={${configName}} className="${baseShaderClass}" />`,
          );
        } else {
          if (desktopShader) {
            const configName = shaderCollector.register(desktopShader, variableStore);
            const vis = breakpointVisibility(true, false);
            const cls = vis ? `${baseShaderClass} ${vis}` : baseShaderClass;
            lines.push(
              `${indent(depth + 1)}<StudioShaderCanvas config={${configName}} className="${cls}" />`,
            );
          }
          if (mobileShader) {
            const configName = shaderCollector.register(mobileShader, variableStore);
            const vis = breakpointVisibility(false, true);
            const cls = vis ? `${baseShaderClass} ${vis}` : baseShaderClass;
            lines.push(
              `${indent(depth + 1)}<StudioShaderCanvas config={${configName}} className="${cls}" />`,
            );
          }
        }
      }

      // A cover that only one breakpoint has is hidden at the other; one swapped on mobile goes in
      // a <picture>, so the browser downloads only the image it shows.
      if (hasAnyCover) {
        const fitAndPosition = coverFitAndPosition(node.style, mobileStyle);
        const coverStyle = serializeJsxStyle({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: "100%",
          height: "100%",
          ...fitAndPosition.inline,
          zIndex: 0,
          pointerEvents: "none",
        }, fitAndPosition.variables);
        const coverClasses = [breakpointVisibility(Boolean(desktopCover.src), Boolean(mobileCover.src)), ...fitAndPosition.classes];
        const coverClass = attrs(coverClasses.filter(Boolean).join(" "), "");
        const img = `<img src=${jsxExpressionAttr(desktopCover.src || mobileCover.src)} alt=""${coverClass}${coverStyle} />`;
        if (desktopCover.src && mobileCover.src && mobileCover.src !== desktopCover.src) {
          // `contents` keeps the <picture> out of the frame's layout: the <img> is still placed
          // against the frame, and no flex or grid item is added.
          const source = `<source media="(max-width: ${MOBILE_MAX}px)" srcSet=${jsxExpressionAttr(srcsetUrl(mobileCover.src))} />`;
          lines.push(`${indent(depth + 1)}<picture className="contents">${source}${img}</picture>`);
        } else {
          lines.push(`${indent(depth + 1)}${img}`);
        }
      }

      if (desktopCover.scrim || mobileCover.scrim) {
        const desktopScrimBg = resolveCoverScrimBackground(node.style);
        const mobileScrimBg = resolveCoverScrimBackground(mobileStyle);
        const sameScrimBg = desktopScrimBg === mobileScrimBg;
        const scrimStyle = serializeJsxStyle(
          {
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            ...(sameScrimBg ? { background: desktopScrimBg } : {}),
            zIndex: 0,
            pointerEvents: "none",
          },
          sameScrimBg
            ? undefined
            : { "--scrim-desktop-bg": desktopScrimBg, "--scrim-mobile-bg": mobileScrimBg },
        );
        const scrimClasses = [
          breakpointVisibility(desktopCover.scrim, mobileCover.scrim),
          ...(sameScrimBg
            ? []
            : [
                "[background:var(--scrim-desktop-bg)]",
                `${COVER_MOBILE_PREFIX}[background:var(--scrim-mobile-bg)]`,
              ]),
        ]
          .filter(Boolean)
          .join(" ");
        const scrimClass = attrs(scrimClasses, "");
        lines.push(`${indent(depth + 1)}<div${scrimClass}${scrimStyle} />`);
      }

      for (const child of node.children ?? []) {
        const rendered = renderNode(
          child,
          depth + 1,
          false,
          usedIcons,
          nodeIdAttributes,
          hasAnyBgLayer,
          motionScope,
          variableStore,
          fallbackClassByNodeId,
          shaderCollector,
        );
        if (rendered) lines.push(rendered);
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "text": {
      const href = safeLinkHref(node.content?.href);
      const tag = href ? "a" : "p";
      const hrefAttr = href ? ` href=${jsxAttrValue(href)}` : "";
      const richSpans = getEffectiveRichText(node.content);
      const useRichText = Boolean(richSpans);
      const hasMultiLineText =
        (typeof node.content?.text === "string" && node.content.text.includes("\n")) ||
        Boolean(richSpans?.some((s) => typeof s?.text === "string" && s.text.includes("\n")));
      const baseTextTokens =
        href && !hasDesktopDisplayUtility(mergedTokens) && !nodeInline.display
          ? ["block", ...mergedTokens]
          : mergedTokens;
      const textTokens =
        hasMultiLineText && !baseTextTokens.includes("whitespace-pre-wrap")
          ? [...baseTextTokens, "whitespace-pre-wrap"]
          : baseTextTokens;
      const textClass = textTokens.join(" ");
      const lines: string[] = [];
      lines.push(`${pad}<${tag}${idAttr}${hrefAttr}${tabIndexAttr}${attrs(textClass, styleAttr)}>`);

      if (node.content?.kicker) {
        lines.push(
          `${indent(depth + 1)}<span className="block text-[11px] uppercase tracking-[0.05em] opacity-50 mb-2">`,
        );
        lines.push(`${indent(depth + 2)}{${escapeJsxString(node.content.kicker)}}`);
        lines.push(`${indent(depth + 1)}</span>`);
      }

      const desktopTextGradCss =
        node.style.textGradient && node.style.textGradient.stops.length >= 2
          ? gradientToCss(node.style.textGradient)
          : "";
      const mobileTextStyle = resolveEffectiveStyle(node, "mobile");
      const mobileTextGradCss =
        mobileTextStyle.textGradient && mobileTextStyle.textGradient.stops.length >= 2
          ? gradientToCss(mobileTextStyle.textGradient)
          : "";
      const hasTextGradient = Boolean(desktopTextGradCss || mobileTextGradCss);
      const needsStateTextGrad = nodeNeedsStateTextGradientSpan(node);
      const textGradDataAttr = needsStateTextGrad ? ' data-text-gradient="true"' : "";

      if (useRichText || node.content?.text) {
        const innerParts = useRichText
          ? renderRichTextJsxParts(richSpans!, Boolean(href))
          : [`{${escapeJsxString(node.content!.text!)}}`];

        if (hasTextGradient) {
          const gradAttrs = buildTextGradientSpanAttrs(desktopTextGradCss, mobileTextGradCss);
          if (innerParts.length === 1) {
            lines.push(`${indent(depth + 1)}<span${textGradDataAttr}${gradAttrs}>${innerParts[0]}</span>`);
          } else {
            lines.push(`${indent(depth + 1)}<span${textGradDataAttr}${gradAttrs}>`);
            for (const part of innerParts) {
              lines.push(`${indent(depth + 2)}${part}`);
            }
            lines.push(`${indent(depth + 1)}</span>`);
          }
        } else if (needsStateTextGrad) {
          if (innerParts.length === 1) {
            lines.push(`${indent(depth + 1)}<span data-text-gradient="true">${innerParts[0]}</span>`);
          } else {
            lines.push(`${indent(depth + 1)}<span data-text-gradient="true">`);
            for (const part of innerParts) {
              lines.push(`${indent(depth + 2)}${part}`);
            }
            lines.push(`${indent(depth + 1)}</span>`);
          }
        } else {
          for (const part of innerParts) {
            lines.push(`${indent(depth + 1)}${part}`);
          }
        }
      }

      if (node.content?.subtext) {
        lines.push(`${indent(depth + 1)}<span className="block text-[0.85em] opacity-70 mt-2">`);
        lines.push(`${indent(depth + 2)}{${escapeJsxString(node.content.subtext)}}`);
        lines.push(`${indent(depth + 1)}</span>`);
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "image": {
      const src = safeImageSrc(node.content?.src);
      if (!src) return "";
      const alt = node.content?.alt || "";
      const href = safeLinkHref(node.content?.href);
      if (href) {
        const imgFitTokens = mergedTokens.filter(isObjectFitToken);
        const nonFitTokens = mergedTokens.filter((t) => !isObjectFitToken(t));
        const hasDesktopDisplay = hasDesktopDisplayUtility(nonFitTokens) || Boolean(nodeInline.display);
        const anchorTokens = hasDesktopDisplay ? nonFitTokens : ["block", ...nonFitTokens];
        const {
          objectFit: inlineObjectFit,
          objectPosition: inlineObjectPosition,
          ...anchorInline
        } = nodeInline;
        const imgInline: CSSProperties = {
          ...(inlineObjectFit !== undefined ? { objectFit: inlineObjectFit } : {}),
          ...(inlineObjectPosition !== undefined ? { objectPosition: inlineObjectPosition } : {}),
        };
        const anchorStyleAttr = serializeJsxStyle(anchorInline);
        const imgStyleAttr = serializeJsxStyle(imgInline);
        const imgClass = ["w-full", "h-full", ...imgFitTokens].join(" ");
        const img = `<img src=${jsxAttrValue(src)} alt=${jsxAttrValue(alt)}${attrs(imgClass, imgStyleAttr)} />`;
        return `${pad}<a${idAttr} href=${jsxAttrValue(href)}${attrs(anchorTokens.join(" "), anchorStyleAttr)}>${img}</a>`;
      }
      const img = `<img${idAttr}${tabIndexAttr} src=${jsxAttrValue(src)} alt=${jsxAttrValue(alt)}${attrs(mergedClass, styleAttr)} />`;
      return `${pad}${img}`;
    }

    case "button": {
      const label = node.content?.label || node.content?.text || "";
      const href = safeLinkHref(node.content?.href);
      if (href) {
        const buttonAnchorTokens =
          !hasDesktopDisplayUtility(mergedTokens) && !nodeInline.display
            ? ["inline-block", ...mergedTokens]
            : mergedTokens;
        return `${pad}<a${idAttr} href=${jsxAttrValue(href)} role="button"${attrs(buttonAnchorTokens.join(" "), styleAttr)}>{${escapeJsxString(label)}}</a>`;
      }
      return `${pad}<button${idAttr} type="button"${attrs(mergedClass, styleAttr)}>{${escapeJsxString(label)}}</button>`;
    }

    case "divider": {
      const dividerBoxNode: DesignNode = {
        ...node,
        style: {
          ...node.style,
          borderWidth: undefined,
          borderColor: undefined,
          tokenBindings: omitTokenBinding(node.style.tokenBindings, "borderColor"),
        },
        ...(node.responsiveOverrides?.mobile
          ? {
              responsiveOverrides: {
                ...node.responsiveOverrides,
                mobile: {
                  ...node.responsiveOverrides.mobile,
                  borderWidth: undefined,
                  borderColor: undefined,
                  tokenBindings: omitTokenBinding(
                    node.responsiveOverrides.mobile.tokenBindings,
                    "borderColor",
                  ),
                },
              },
            }
          : {}),
      };
      const dividerBox = styleFromNode(exportNodeStyle(dividerBoxNode, hasMotion, undefined, variableStore));
      const desktopBorderWidth =
        typeof node.style.borderWidth === "number" && Number.isFinite(node.style.borderWidth)
          ? node.style.borderWidth
          : 1;
      const desktopBoundBorderVar = variableStore
        ? findVariableById(variableStore, node.style.tokenBindings?.borderColor)
        : undefined;
      const desktopBoundBorderRef =
        desktopBoundBorderVar && isSafeCssVarName(desktopBoundBorderVar.cssVar)
          ? formatVariableCssRef(
              desktopBoundBorderVar,
              resolveVariableValue(variableStore, desktopBoundBorderVar.id) ?? node.style.borderColor,
            )
          : "";
      const desktopBorderColor =
        desktopBoundBorderRef || node.style.borderColor || "rgba(0,0,0,0.1)";
      const desktopRule = `${desktopBorderWidth}px solid ${desktopBorderColor}`;
      const hrInline: CSSProperties = {
        ...dividerBox.inline,
        border: "none",
        borderTop: desktopRule,
        ...(dividerBoxNode.style.width === undefined ? { width: "100%" } : {}),
        margin: 0,
      };
      const mobileDividerStyle = resolveEffectiveStyle(node, "mobile");
      const mobileBorderWidth =
        typeof mobileDividerStyle.borderWidth === "number" &&
        Number.isFinite(mobileDividerStyle.borderWidth)
          ? mobileDividerStyle.borderWidth
          : 1;
      const mobileBoundBorderVar = variableStore
        ? findVariableById(variableStore, mobileDividerStyle.tokenBindings?.borderColor)
        : undefined;
      const mobileBoundBorderRef =
        mobileBoundBorderVar && isSafeCssVarName(mobileBoundBorderVar.cssVar)
          ? formatVariableCssRef(
              mobileBoundBorderVar,
              resolveVariableValue(variableStore, mobileBoundBorderVar.id) ??
                mobileDividerStyle.borderColor,
            )
          : "";
      const mobileBorderColor =
        mobileBoundBorderRef || mobileDividerStyle.borderColor || "rgba(0,0,0,0.1)";
      const mobileRule = `${mobileBorderWidth}px solid ${mobileBorderColor}`;
      const mobileRuleArb =
        mobileRule !== desktopRule ? inlineValueForArbitraryClass("borderTop", mobileRule) : null;
      const mp = mobileResponsivePrefix();
      const dividerBaseClasses = dividerBox.className ? dividerBox.className.split(" ") : [];
      const dividerStateClasses = stateClassesForNode(
        node,
        hrInline,
        hasMotion,
        variableStore,
        fallbackStateClass,
        [...dividerBaseClasses, ...motionClasses],
      );
      const dividerTokens = applyNodeHiddenClasses(
        withOverCoverTokens(
          [
            ...dividerBaseClasses,
            ...responsiveClassesForNode(dividerBoxNode, hrInline, hasMotion, variableStore),
            ...(mobileRuleArb ? [`${mp}![border-top:${mobileRuleArb}]`] : []),
            ...motionClasses,
            ...dividerStateClasses,
          ].filter(Boolean),
          dividerBoxNode,
          overCover,
        ),
        dividerBoxNode,
      );
      const hrStyle = serializeJsxStyle(hrInline);
      return `${pad}<hr${idAttr}${tabIndexAttr}${attrs(dividerTokens.join(" "), hrStyle)} />`;
    }

    case "icon": {
      const icon = resolveIcon(node.content?.iconName ?? node.content?.icon);
      usedIcons.add(icon.pascalName);
      const size = iconSizeOf(node);
      const strokeWidth = iconStrokeWidthOf(node);
      const aria = node.content?.label ? ` aria-label=${jsxAttrValue(node.content.label)}` : ` aria-hidden="true"`;
      return `${pad}<${icon.pascalName}${idAttr}${tabIndexAttr} size={${size}} strokeWidth={${strokeWidth}}${aria}${attrs(mergedClass, styleAttr)} />`;
    }

    case "input": {
      const iType = inputTypeOf(node);
      const state = inputStateOf(node);
      const disabledAttr = state === "disabled" ? " disabled" : "";
      if (iType === "toggle") {
        const checked = Boolean(node.content?.checked);
        // Same track/knob geometry and colors as the canvas (toggleTrackStyle / toggleThumbStyle).
        const trackCss = toggleTrackStyle(css, node);
        const track = cssToTailwindAndInline(hasMotion ? withoutMotionStyleProperties(trackCss, node) : trackCss);
        const knob = Number(toggleThumbStyle(node).width);
        const mobileKnob = Number(toggleThumbStyle(resolveBreakpointTree(node, "mobile")).width);
        const toggleStateClasses = stateClassesForNode(
          node,
          track.inline,
          hasMotion,
          variableStore,
          fallbackStateClass,
          ["transition-colors", ...track.classes, ...motionClasses],
        );
        const trackTokens = applyNodeHiddenClasses(
          withOverCoverTokens(
            [
              "transition-colors",
              ...track.classes,
              ...responsiveClassesForNode(node, track.inline, hasMotion, variableStore),
              ...motionClasses.filter((cls) => cls !== "transition-colors"),
              ...toggleStateClasses,
            ].filter(Boolean),
            node,
            overCover,
          ),
          node,
        );
        const trackClass = trackTokens.join(" ");
        const mp = mobileResponsivePrefix();
        const mobileKnobClass =
          mobileKnob !== knob ? ` ${spacingClass("h", mobileKnob, mp)} ${spacingClass("w", mobileKnob, mp)}` : "";
        const knobClass = `block shrink-0 ${spacingClass("h", knob)} ${spacingClass("w", knob)}${mobileKnobClass} rounded-full bg-white shadow-sm`;
        return `${pad}<button${idAttr} type="button" role="switch" aria-checked={${checked}}${disabledAttr}${attrs(trackClass, serializeJsxStyle(track.inline))}><span className="${knobClass}" /></button>`;
      }
      // Focus/error states own the border color at every breakpoint (same colors as inputShellStyle).
      const stateClass =
        state === "error"
          ? "border-[#DC2626] ring-2 ring-[rgba(220,38,38,0.16)]"
          : state === "focus"
            ? `${colorClass("border", node.style.accent || "#4B57DB")} ring-2 ring-[rgba(75,87,219,0.2)]`
            : "";
      const inputNoBorderNode: DesignNode = node.responsiveOverrides?.mobile
        ? {
            ...node,
            style: {
              ...node.style,
              borderColor: undefined,
              tokenBindings: omitTokenBinding(node.style.tokenBindings, "borderColor"),
            },
            responsiveOverrides: {
              ...node.responsiveOverrides,
              mobile: {
                ...node.responsiveOverrides.mobile,
                borderColor: undefined,
                tokenBindings: omitTokenBinding(
                  node.responsiveOverrides.mobile.tokenBindings,
                  "borderColor",
                ),
              },
            },
          }
        : {
            ...node,
            style: {
              ...node.style,
              borderColor: undefined,
              tokenBindings: omitTokenBinding(node.style.tokenBindings, "borderColor"),
            },
          };
      const baseShellTokens = stateClass
        ? withOverCoverTokens(
            [
              ...styleFromNode({ ...css, borderColor: undefined }).className.split(" ").filter(Boolean),
              ...responsiveClassesForNode(
                inputNoBorderNode,
                undefined,
                hasMotion,
                variableStore,
              ),
              ...stateClass.split(" ").filter(Boolean),
              ...motionClasses,
              ...stateClasses,
            ],
            node,
            overCover,
          )
        : coveredTokens;
      const defaultPaddingClasses = extractCssVarRef(css.padding) ? [] : ["px-3", "py-2"];
      const placeholder = node.content?.placeholder ?? node.content?.text ?? "";
      const value = node.content?.value;
      if (iType === "select") {
        const selectClass = applyNodeHiddenClasses(
          ["rounded-md", "border", ...defaultPaddingClasses, "text-sm", ...baseShellTokens],
          node,
        ).join(" ");
        const optionValue = value ?? "";
        const optionLabel = value || placeholder || "Select...";
        return `${pad}<select${idAttr} defaultValue=${jsxAttrValue(optionValue)}${disabledAttr}${attrs(selectClass, styleAttr)}><option value=${jsxAttrValue(optionValue)}>{${escapeJsxString(optionLabel)}}</option></select>`;
      }
      if (iType === "search") {
        usedIcons.add("Search");
        const wrapClass = applyNodeHiddenClasses(
          ["flex", "items-center", "gap-2", "rounded-md", "border", ...defaultPaddingClasses, "text-sm", ...baseShellTokens],
          node,
        ).join(" ");
        return [
          `${pad}<div${idAttr}${attrs(wrapClass, styleAttr)}>`,
          `${indent(depth + 1)}<Search size={15} className="shrink-0 opacity-55" aria-hidden="true" />`,
          `${indent(depth + 1)}<input type="search" placeholder=${jsxAttrValue(placeholder)}${value ? ` defaultValue=${jsxAttrValue(value)}` : ""}${disabledAttr} className="w-full bg-transparent outline-none" />`,
          `${pad}</div>`,
        ].join("\n");
      }
      const inputClass = applyNodeHiddenClasses(
        ["rounded-md", "border", ...defaultPaddingClasses, "text-sm", ...baseShellTokens],
        node,
      ).join(" ");
      return `${pad}<input${idAttr} type=${jsxAttrValue(iType)} placeholder=${jsxAttrValue(placeholder)}${value ? ` defaultValue=${jsxAttrValue(value)}` : ""}${disabledAttr}${attrs(inputClass, styleAttr)} />`;
    }

    case "svg": {
      let viewBox = sanitizeSvgViewBox(node.content?.svgViewBox);
      let elements = sanitizeSvgElements(node.content?.svgElements);
      if (elements.length === 0 && node.content?.svgMarkup) {
        const parsed = parseSafeSvgMarkup(node.content.svgMarkup);
        viewBox = node.content.svgViewBox ? sanitizeSvgViewBox(node.content.svgViewBox, parsed.viewBox) : parsed.viewBox;
        elements = parsed.elements;
      }
      const inner = svgElementsToJsxLines(elements, indent(depth + 1));
      return [
        `${pad}<svg${idAttr}${tabIndexAttr} viewBox=${jsxAttrValue(viewBox)} fill="none" stroke="currentColor"${attrs(mergedClass, styleAttr)}>`,
        ...inner,
        `${pad}</svg>`,
      ].join("\n");
    }

    default:
      return `${pad}{/* unknown node type: ${node.type} */}`;
  }
}

function buildTsxShaderRuntime(
  sources: Record<string, string>,
  configs: Array<{ name: string; config: TsxShaderConfig }>,
): string {
  const vertexLiteral = JSON.stringify(SHADER_VERTEX_SOURCE);
  const sourcesLiteral = JSON.stringify(sources, null, 2);
  const configDeclarations = configs
    .map(({ name, config }) => `const ${name}: StudioShaderConfig = ${JSON.stringify(config, null, 2)};`)
    .join("\n\n");

  return `type StudioShaderColorSlot = {
  fallback: string;
  cssVar?: string;
};

type StudioShaderConfig = {
  sourceKey: string;
  colors: StudioShaderColorSlot[];
  speed: number;
  scale: number;
  distortion: number;
  grain: number;
  angle: number;
  seed: number;
  fallbackCss: string;
};

type StudioCompiledProgram = {
  program: WebGLProgram;
  aPosition: number;
  uTime: WebGLUniformLocation | null;
  uResolution: WebGLUniformLocation | null;
  uColors: WebGLUniformLocation | null;
  uColorCount: WebGLUniformLocation | null;
  uScale: WebGLUniformLocation | null;
  uDistortion: WebGLUniformLocation | null;
  uGrain: WebGLUniformLocation | null;
  uAngle: WebGLUniformLocation | null;
  uSeed: WebGLUniformLocation | null;
};

type StudioShaderUniforms = {
  time: number;
  colors: Float32Array;
  colorCount: number;
  scale: number;
  distortion: number;
  grain: number;
  angle: number;
  seed: number;
};

const STUDIO_SHADER_VERTEX_SOURCE = ${vertexLiteral};

const STUDIO_SHADER_SOURCES: Record<string, string> = ${sourcesLiteral};

${configDeclarations}

const STUDIO_SHADER_QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);

let studioColorProbeCtx: CanvasRenderingContext2D | null = null;

function parseStudioShaderColor01(raw: string): [number, number, number] {
  const s = raw.trim();
  if (!s) return [0.294, 0.341, 0.859];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (hex) {
    let digits = hex[1] ?? "";
    if (digits.length <= 4) {
      digits = digits[0]! + digits[0]! + digits[1]! + digits[1]! + digits[2]! + digits[2]!;
    }
    return [
      parseInt(digits.slice(0, 2), 16) / 255,
      parseInt(digits.slice(2, 4), 16) / 255,
      parseInt(digits.slice(4, 6), 16) / 255,
    ];
  }
  const rgb = /^rgba?\\(\\s*([\\d.]+%?)[\\s,]+([\\d.]+%?)[\\s,]+([\\d.]+%?)/i.exec(s);
  if (rgb) {
    const ch = (v: string): number =>
      v.includes("%")
        ? Math.max(0, Math.min(1, parseFloat(v) / 100))
        : Math.max(0, Math.min(1, parseFloat(v) / 255));
    return [ch(rgb[1]!), ch(rgb[2]!), ch(rgb[3]!)];
  }
  if (typeof document !== "undefined") {
    try {
      if (!studioColorProbeCtx) {
        const probe = document.createElement("canvas");
        probe.width = 1;
        probe.height = 1;
        studioColorProbeCtx = probe.getContext("2d", { willReadFrequently: true });
      }
      if (studioColorProbeCtx) {
        studioColorProbeCtx.clearRect(0, 0, 1, 1);
        studioColorProbeCtx.fillStyle = "#4B57DB";
        studioColorProbeCtx.fillStyle = s;
        studioColorProbeCtx.fillRect(0, 0, 1, 1);
        const px = studioColorProbeCtx.getImageData(0, 0, 1, 1).data;
        return [px[0]! / 255, px[1]! / 255, px[2]! / 255];
      }
    } catch {
      // Fall back to default brand accent.
    }
  }
  return [0.294, 0.341, 0.859];
}

class StudioSharedShaderPool {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private vertexBuffer: WebGLBuffer | null = null;
  private vertexShader: WebGLShader | null = null;
  private readonly programs = new Map<string, StudioCompiledProgram | null>();
  private contextLost = false;
  private readonly restoreListeners = new Set<() => void>();

  constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.initSharedResources();
    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.programs.clear();
    this.vertexBuffer = null;
    this.vertexShader = null;
  };

  private handleContextRestored = (): void => {
    this.contextLost = false;
    this.programs.clear();
    this.initSharedResources();
    for (const listener of this.restoreListeners) {
      listener();
    }
  };

  private initSharedResources(): void {
    const gl = this.gl;
    if (gl.isContextLost()) {
      this.contextLost = true;
      return;
    }
    const buffer = gl.createBuffer();
    if (buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, STUDIO_SHADER_QUAD, gl.STATIC_DRAW);
      this.vertexBuffer = buffer;
    }
    const vs = gl.createShader(gl.VERTEX_SHADER);
    if (vs) {
      gl.shaderSource(vs, STUDIO_SHADER_VERTEX_SOURCE);
      gl.compileShader(vs);
      if (gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
        this.vertexShader = vs;
      } else {
        gl.deleteShader(vs);
        this.vertexShader = null;
      }
    }
  }

  public subscribeRestore(listener: () => void): () => void {
    this.restoreListeners.add(listener);
    return () => {
      this.restoreListeners.delete(listener);
    };
  }

  private getProgram(sourceKey: string): StudioCompiledProgram | null {
    if (this.programs.has(sourceKey)) {
      return this.programs.get(sourceKey) ?? null;
    }
    const fragmentSource = STUDIO_SHADER_SOURCES[sourceKey];
    if (!fragmentSource) {
      this.programs.set(sourceKey, null);
      return null;
    }
    const gl = this.gl;
    if (!this.vertexShader || !this.vertexBuffer) {
      this.initSharedResources();
    }
    if (!this.vertexShader || !this.vertexBuffer) {
      return null;
    }
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    if (!fs) return null;
    gl.shaderSource(fs, fragmentSource);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      gl.deleteShader(fs);
      this.programs.set(sourceKey, null);
      return null;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.detachShader(program, fs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      this.programs.set(sourceKey, null);
      return null;
    }
    const compiled: StudioCompiledProgram = {
      program,
      aPosition: gl.getAttribLocation(program, "a_position"),
      uTime: gl.getUniformLocation(program, "u_time"),
      uResolution: gl.getUniformLocation(program, "u_resolution"),
      uColors:
        gl.getUniformLocation(program, "u_colors[0]") ?? gl.getUniformLocation(program, "u_colors"),
      uColorCount: gl.getUniformLocation(program, "u_colorCount"),
      uScale: gl.getUniformLocation(program, "u_scale"),
      uDistortion: gl.getUniformLocation(program, "u_distortion"),
      uGrain: gl.getUniformLocation(program, "u_grain"),
      uAngle: gl.getUniformLocation(program, "u_angle"),
      uSeed: gl.getUniformLocation(program, "u_seed"),
    };
    this.programs.set(sourceKey, compiled);
    return compiled;
  }

  public renderToCanvas(
    targetCanvas: HTMLCanvasElement,
    targetCtx2d: CanvasRenderingContext2D,
    width: number,
    height: number,
    sourceKey: string,
    uniforms: StudioShaderUniforms,
  ): boolean {
    if (this.contextLost || this.gl.isContextLost()) {
      return false;
    }
    const entry = this.getProgram(sourceKey);
    if (!entry || !this.vertexBuffer) {
      if (targetCanvas.width > 0 && targetCanvas.height > 0) {
        targetCtx2d.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      }
      return false;
    }
    const gl = this.gl;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(entry.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    if (entry.aPosition >= 0) {
      gl.enableVertexAttribArray(entry.aPosition);
      gl.vertexAttribPointer(entry.aPosition, 2, gl.FLOAT, false, 0, 0);
    }
    if (entry.uTime !== null) gl.uniform1f(entry.uTime, uniforms.time);
    if (entry.uResolution !== null) gl.uniform2f(entry.uResolution, width, height);
    if (entry.uColors !== null) gl.uniform3fv(entry.uColors, uniforms.colors);
    if (entry.uColorCount !== null) gl.uniform1f(entry.uColorCount, uniforms.colorCount);
    if (entry.uScale !== null) gl.uniform1f(entry.uScale, uniforms.scale);
    if (entry.uDistortion !== null) gl.uniform1f(entry.uDistortion, uniforms.distortion);
    if (entry.uGrain !== null) gl.uniform1f(entry.uGrain, uniforms.grain);
    if (entry.uAngle !== null) gl.uniform1f(entry.uAngle, uniforms.angle);
    if (entry.uSeed !== null) gl.uniform1f(entry.uSeed, uniforms.seed);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (targetCanvas.width !== width || targetCanvas.height !== height) {
      targetCanvas.width = width;
      targetCanvas.height = height;
    }
    targetCtx2d.drawImage(this.canvas, 0, 0, width, height, 0, 0, width, height);
    return true;
  }
}

let studioSharedShaderPool: StudioSharedShaderPool | null = null;
let studioSharedShaderPoolUnavailable = false;

function getStudioSharedShaderPool(): StudioSharedShaderPool | null {
  if (typeof document === "undefined" || studioSharedShaderPoolUnavailable) return null;
  if (studioSharedShaderPool) return studioSharedShaderPool;
  try {
    const offscreen = document.createElement("canvas");
    offscreen.width = 2;
    offscreen.height = 2;
    const glAttrs: WebGLContextAttributes = {
      preserveDrawingBuffer: true,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "default",
    };
    const gl = (offscreen.getContext("webgl", glAttrs) ||
      offscreen.getContext("experimental-webgl", glAttrs)) as WebGLRenderingContext | null;
    if (!gl) {
      studioSharedShaderPoolUnavailable = true;
      return null;
    }
    studioSharedShaderPool = new StudioSharedShaderPool(offscreen, gl);
    return studioSharedShaderPool;
  } catch {
    studioSharedShaderPoolUnavailable = true;
    return null;
  }
}

function StudioShaderCanvas({
  config,
  className,
}: {
  config: StudioShaderConfig;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const configRef = useRef<StudioShaderConfig>(config);
  configRef.current = config;
  const controllerRef = useRef<{ refreshConfig: () => void } | null>(null);
  const didMountRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;

    const ctx2d = canvas.getContext("2d");
    const pool = getStudioSharedShaderPool();
    if (!ctx2d || !pool) return;

    let disposed = false;
    let failed = false;
    const colorUniforms = new Float32Array(12);
    let colorCount = Math.min(4, Math.max(1, configRef.current.colors.length));
    let hasCssVars = configRef.current.colors.some((slot) => Boolean(slot.cssVar));
    let width = 0;
    let height = 0;
    let elapsed = 0;
    let visible = true;
    let rafId: number | null = null;
    let lastTs: number | null = null;
    let lastColorCheck = 0;

    const resolveColors = () => {
      const slots = configRef.current.colors;
      colorCount = Math.min(4, Math.max(1, slots.length));
      let computed: CSSStyleDeclaration | null = null;
      let lastRgb: [number, number, number] = [0.294, 0.341, 0.859];
      for (let i = 0; i < 4; i += 1) {
        if (i < slots.length) {
          const slot = slots[i]!;
          let value = slot.fallback;
          if (slot.cssVar) {
            if (!computed) computed = window.getComputedStyle(canvas);
            const fromVar = computed.getPropertyValue(slot.cssVar).trim();
            if (fromVar) value = fromVar;
          }
          lastRgb = parseStudioShaderColor01(value);
        }
        colorUniforms[i * 3] = lastRgb[0];
        colorUniforms[i * 3 + 1] = lastRgb[1];
        colorUniforms[i * 3 + 2] = lastRgb[2];
      }
    };

    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      const cssWidth = canvas.clientWidth || Math.round(rect.width);
      const cssHeight = canvas.clientHeight || Math.round(rect.height);
      if (cssWidth <= 0 || cssHeight <= 0) {
        width = 0;
        height = 0;
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      let w = Math.max(1, Math.round(cssWidth * dpr));
      let h = Math.max(1, Math.round(cssHeight * dpr));
      if (w > 960 || h > 960) {
        const ratio = 960 / Math.max(w, h);
        w = Math.max(1, Math.round(w * ratio));
        h = Math.max(1, Math.round(h * ratio));
      }
      width = w;
      height = h;
    };

    const draw = (): boolean => {
      if (disposed || width <= 0 || height <= 0) return false;
      const cfg = configRef.current;
      const ok = pool.renderToCanvas(canvas, ctx2d, width, height, cfg.sourceKey, {
        time: elapsed,
        colors: colorUniforms,
        colorCount,
        scale: cfg.scale,
        distortion: cfg.distortion,
        grain: cfg.grain,
        angle: cfg.angle,
        seed: cfg.seed,
      });
      failed = !ok;
      return ok;
    };

    const rmq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(rmq?.matches);

    const shouldAnimate = (): boolean =>
      !disposed &&
      !failed &&
      configRef.current.speed > 0 &&
      visible &&
      width > 0 &&
      height > 0 &&
      !document.hidden &&
      !reducedMotion;

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTs = null;
    };

    const tick = (now: number) => {
      rafId = null;
      if (!shouldAnimate()) {
        lastTs = null;
        return;
      }
      if (lastTs !== null) {
        const dt = Math.min(Math.max((now - lastTs) / 1000, 0), 0.1);
        elapsed += dt * configRef.current.speed;
      }
      lastTs = now;
      if (hasCssVars && now - lastColorCheck > 250) {
        lastColorCheck = now;
        resolveColors();
      }
      if (draw() && shouldAnimate()) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastTs = null;
      }
    };

    const syncLoop = () => {
      if (shouldAnimate()) {
        if (rafId === null) {
          lastTs = null;
          rafId = window.requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
      }
    };

    let mutationObserver: MutationObserver | null = null;
    const ensureMutationObserver = () => {
      if (!hasCssVars || mutationObserver || typeof MutationObserver === "undefined") return;
      const observed = new Set<Element>();
      mutationObserver = new MutationObserver(() => {
        resolveColors();
        if (!failed) draw();
      });
      const watch = (el: Element | null) => {
        if (!el || observed.has(el)) return;
        observed.add(el);
        mutationObserver?.observe(el, {
          attributes: true,
          attributeFilter: ["data-theme", "class", "style"],
        });
      };
      watch(document.documentElement);
      watch(document.body);
      let cur: HTMLElement | null = canvas.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.hasAttribute("data-theme") || cur.hasAttribute("data-vars")) {
          watch(cur);
        }
        cur = cur.parentElement;
      }
    };

    controllerRef.current = {
      refreshConfig() {
        failed = false;
        hasCssVars = configRef.current.colors.some((slot) => Boolean(slot.cssVar));
        ensureMutationObserver();
        resolveColors();
        measure();
        draw();
        syncLoop();
      },
    };

    const unsubscribeRestore = pool.subscribeRestore(() => {
      failed = false;
      resolveColors();
      measure();
      draw();
      syncLoop();
    });

    ensureMutationObserver();
    resolveColors();
    measure();
    draw();
    syncLoop();

    let resizeObserver: ResizeObserver | null = null;
    const handleResize = () => {
      measure();
      if (!failed) draw();
      syncLoop();
    };
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(canvas);
    } else {
      window.addEventListener("resize", handleResize);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          visible = entry.isIntersecting;
          if (visible && !failed) {
            if (hasCssVars) resolveColors();
            measure();
            draw();
          }
          syncLoop();
        },
        { threshold: 0 },
      );
      intersectionObserver.observe(canvas);
    }

    const handleVisibilityChange = () => syncLoop();
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const handleReducedMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      syncLoop();
    };
    if (rmq) {
      if (typeof rmq.addEventListener === "function") {
        rmq.addEventListener("change", handleReducedMotionChange);
      } else if (typeof rmq.addListener === "function") {
        rmq.addListener(handleReducedMotionChange);
      }
    }

    return () => {
      disposed = true;
      didMountRef.current = false;
      controllerRef.current = null;
      stopLoop();
      unsubscribeRestore();
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener("resize", handleResize);
      intersectionObserver?.disconnect();
      mutationObserver?.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (rmq) {
        if (typeof rmq.removeEventListener === "function") {
          rmq.removeEventListener("change", handleReducedMotionChange);
        } else if (typeof rmq.removeListener === "function") {
          rmq.removeListener(handleReducedMotionChange);
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    controllerRef.current?.refreshConfig();
  }, [config]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={className}
      style={{ background: config.fallbackCss, borderRadius: "inherit" }}
    />
  );
}`;
}

export type DesignNodeToTSXOptions = {
  componentName?: string;
  /** Emit `data-node-id` on every node element so canvas changes can be matched back to exported TSX. */
  nodeIdAttributes?: boolean;
  /** Live design variable store for emitting Tailwind CSS variable utility classes. */
  variableStore?: DesignVariableStore | null;
};

export function designNodeToTSX(
  node: DesignNode,
  options?: DesignNodeToTSXOptions,
): string {
  const componentName = options?.componentName ?? "StudioExport";
  const nodeIdAttributes = Boolean(options?.nodeIdAttributes);
  const variableStore = options?.variableStore;
  const motionScope = exportMotionScope(node);
  const motionCss = motionScope
    ? collectTreeMotionCss(node, {
        scopePrefix: `sos-${motionScope}`,
        selectorForNode: (nodeId) => `.${motionNodeClass(motionScope, nodeId)}`,
      }).css
    : "";
  const stateFallback = collectTsxStateFallback(node, variableStore);
  const combinedCss = [motionCss, stateFallback.css].filter(Boolean).join("\n");
  const hasActiveStyleBlock = Boolean(combinedCss);
  const hasShaders = treeHasShaders(node);
  const shaderCollector = hasShaders ? createTsxShaderCollector() : undefined;
  const usedIcons = new Set<string>();
  const renderedBody = renderNode(
    node,
    hasActiveStyleBlock ? 3 : 2,
    true,
    usedIcons,
    nodeIdAttributes,
    false,
    motionScope,
    variableStore,
    stateFallback.fallbackClassByNodeId.size > 0
      ? stateFallback.fallbackClassByNodeId
      : undefined,
    shaderCollector,
  );
  const body = renderedBody.trim() ? renderedBody : `${indent(hasActiveStyleBlock ? 3 : 2)}null`;
  const iconImport =
    usedIcons.size > 0
      ? `import { ${[...usedIcons].sort().join(", ")} } from "lucide-react";\n\n`
      : "";
  const hasEmittedShaders = Boolean(
    shaderCollector && Object.keys(shaderCollector.sources).length > 0,
  );

  if (!hasEmittedShaders) {
    if (hasActiveStyleBlock) {
      const safeCss = escapeTemplateLiteral(combinedCss);
      return `/** Generated by Studio OS — React + Tailwind export */
${iconImport}export function ${componentName}() {
  return (
    <>
      <style>{\`
${safeCss}
      \`}</style>
${body}
    </>
  );
}
`;
    }

    return `/** Generated by Studio OS — React + Tailwind export */
${iconImport}export function ${componentName}() {
  return (
${body}
  );
}
`;
  }

  const reactImport = 'import { useEffect, useRef } from "react";\n';
  const importsBlock =
    usedIcons.size > 0
      ? `${reactImport}import { ${[...usedIcons].sort().join(", ")} } from "lucide-react";\n\n`
      : `${reactImport}\n`;
  const shaderRuntime = buildTsxShaderRuntime(
    shaderCollector!.sources,
    shaderCollector!.configs,
  );

  if (hasActiveStyleBlock) {
    const safeCss = escapeTemplateLiteral(combinedCss);
    return `"use client";

/** Generated by Studio OS — React + Tailwind export */
${importsBlock}export function ${componentName}() {
  return (
    <>
      <style>{\`
${safeCss}
      \`}</style>
${body}
    </>
  );
}

${shaderRuntime}
`;
  }

  return `"use client";

/** Generated by Studio OS — React + Tailwind export */
${importsBlock}export function ${componentName}() {
  return (
${body}
  );
}

${shaderRuntime}
`;
}

