// How text and button content renders, shared by the canvas (ComposeDocumentViewV6) and the
// HTML export / server renderer (design-node-to-html), so what the designer sees is what the
// checks, the judge and the published page see.
import type { CSSProperties } from "react";
import type { DesignNode, DesignNodeStyle } from "./design-node";

const DEFAULT_TEXT_LINE_HEIGHT = 1.4;

export const DEFAULT_COVER_SCRIM_BACKGROUND =
  "linear-gradient(to bottom, rgba(0,0,0,0.1) 0%, rgba(0,0,0,0.45) 100%)";

const NAMED_SCRIM_RGB: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
};

function parseScrimRgb(color: string | undefined): [number, number, number] | null {
  if (!color) return [0, 0, 0];
  const trimmed = color.trim();
  if (!trimmed) return [0, 0, 0];
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED_SCRIM_RGB, lower)) return NAMED_SCRIM_RGB[lower]!;
  if (trimmed.startsWith("#")) {
    let hex = trimmed.slice(1);
    if ((hex.length === 3 || hex.length === 4) && /^[0-9a-fA-F]+$/.test(hex)) {
      hex = hex[0]! + hex[0]! + hex[1]! + hex[1]! + hex[2]! + hex[2]!;
    } else if (hex.length === 8 && /^[0-9a-fA-F]{8}$/.test(hex)) {
      hex = hex.slice(0, 6);
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*(?:,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(?:\d+(?:\.\d+)?|\.\d+)%?)?|\s+(\d{1,3})\s+(\d{1,3})(?:\s*\/\s*(?:\d+(?:\.\d+)?|\.\d+)%?)?)\s*\)$/i.exec(
      trimmed,
    );
  if (rgbMatch) {
    const r = rgbMatch[1]!;
    const g = rgbMatch[2] ?? rgbMatch[4]!;
    const b = rgbMatch[3] ?? rgbMatch[5]!;
    return [
      Math.min(255, Number(r)),
      Math.min(255, Number(g)),
      Math.min(255, Number(b)),
    ];
  }
  return null;
}

/**
 * Resolve cover scrim CSS background from `scrimColor` (default `#000000`) and
 * `scrimOpacity` (`0-100`, default `40`). When neither is configured, returns
 * the canonical editorial top-to-bottom gradient. Invalid `scrimColor` strings
 * fall back safely to `[0, 0, 0]` so unvalidated CSS is never emitted.
 */
export function resolveCoverScrimBackground(
  style: Pick<DesignNodeStyle, "scrimColor" | "scrimOpacity"> | undefined,
): string {
  if (!style || (style.scrimColor === undefined && style.scrimOpacity === undefined)) {
    return DEFAULT_COVER_SCRIM_BACKGROUND;
  }
  const opacityPct =
    typeof style.scrimOpacity === "number" && Number.isFinite(style.scrimOpacity)
      ? Math.min(100, Math.max(0, style.scrimOpacity))
      : 40;
  const bottomAlpha = Number((opacityPct / 100).toFixed(3));
  const topAlpha = Number(((opacityPct / 100) * 0.25).toFixed(3));
  const [r, g, b] = parseScrimRgb(style.scrimColor) ?? [0, 0, 0];
  return `linear-gradient(to bottom, rgba(${r},${g},${b},${topAlpha}) 0%, rgba(${r},${g},${b},${bottomAlpha}) 100%)`;
}

/** The text block of a text node: at least one line tall, wraps like the canvas editor. */
export function textBlockStyle(node: DesignNode): CSSProperties {
  const fontSizePx = typeof node.style.fontSize === "number" ? node.style.fontSize : 16;
  const lh = node.style.lineHeight;
  const lineHeightMult = typeof lh === "number" && lh > 0 && lh < 8 ? lh : DEFAULT_TEXT_LINE_HEIGHT;
  return {
    display: "block",
    minHeight: fontSizePx * lineHeightMult,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  };
}

export const TEXT_KICKER_STYLE: CSSProperties = {
  display: "block",
  fontSize: 11,
  fontWeight: 500,
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  opacity: 0.5,
  marginBottom: 8,
};

export const TEXT_SUBTEXT_STYLE: CSSProperties = {
  display: "block",
  marginTop: 8,
  fontSize: "0.85em",
  opacity: 0.7,
};

/** A button's visible label: generated trees use `label` or `text`. */
export function buttonLabel(node: DesignNode): string {
  return node.content?.label || node.content?.text || "";
}

/**
 * Browser defaults a button would otherwise add: a 2 px border and its own UI font. A button
 * gets a border or font only when the design sets one, on the canvas and in exports alike.
 */
export function buttonReset(node: DesignNode): CSSProperties {
  return {
    ...(node.style.borderWidth == null ? { border: "none" } : {}),
    ...(node.style.fontFamily ? {} : { fontFamily: "inherit" }),
    ...(node.style.fontSize == null ? { fontSize: "inherit" } : {}),
  };
}

/** A divider draws one rule; its border props style the rule, not a box around it. */
export function dividerRuleStyle(node: DesignNode, resolvedBorderColor?: string): CSSProperties {
  return {
    border: "none",
    borderTop: `${node.style.borderWidth ?? 1}px solid ${resolvedBorderColor || node.style.borderColor || "rgba(0,0,0,0.1)"}`,
    width: "100%",
    margin: 0,
  };
}

/** Border props a divider's wrapper must not draw (they belong to the rule). */
export function withoutBorder(style: CSSProperties): CSSProperties {
  const rest = { ...style };
  delete rest.border;
  delete rest.borderWidth;
  delete rest.borderColor;
  delete rest.borderStyle;
  return rest;
}

const NON_CAP_MAX_KEYWORDS = new Set(["none", "auto", "initial", "inherit", "unset", "revert"]);

/**
 * True when a `maxWidth`/`maxHeight` value defines an active, non-percentage cap
 * that can be mirrored onto a growing child's flex wrapper without squaring percentages.
 */
function hasActiveMaxLimit(v: number | string | undefined): v is number | string {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0;
  if (typeof v === "string") {
    const lower = v.trim().toLowerCase();
    return lower.length > 0 && !NON_CAP_MAX_KEYWORDS.has(lower) && !lower.includes("%");
  }
  return false;
}

/**
 * Style of the wrapper element every child of a frame sits in. The wrapper, not the child, is
 * the flex item of the parent. A child that should grow needs a wrapper that grows, and the
 * wrapper has to pass that growth on to the child inside it. So for a growing child the wrapper
 * grows by the same factor and becomes a flex container in the parent's direction; the child's
 * own flex-grow then fills the wrapper.
 */
export function childWrapperStyle(parent: DesignNode, child: DesignNode, overCover: boolean): CSSProperties {
  const isAbsolute = child.style.position === "absolute";
  const style: CSSProperties = overCover && !isAbsolute ? { position: "relative", zIndex: 1 } : {};
  const grow = child.style.flexGrow;
  // Same test as designStyleToCSS: a frame is a flex container when display is "flex" or a
  // flexDirection is set, and never when display is "grid".
  const parentIsFlex =
    parent.style.display !== "grid" && (parent.style.display === "flex" || Boolean(parent.style.flexDirection));
  // An absolutely positioned child is out of the flow: its wrapper must not take up space
  // or establish a positioned containing block (which would offset top/left relative to the
  // wrapper's flow position instead of the parent frame).
  if (parentIsFlex && typeof grow === "number" && grow > 0 && !isAbsolute) {
    const direction = parent.style.flexDirection || "column";
    style.flexGrow = grow;
    style.display = "flex";
    style.flexDirection = direction;
    // A width/height cap on the child must cap the wrapper too, or the wrapper keeps space the child cannot use.
    if (direction === "row" && hasActiveMaxLimit(child.style.maxWidth)) {
      style.maxWidth = typeof child.style.maxWidth === "string" ? child.style.maxWidth.trim() : child.style.maxWidth;
    }
    if (direction === "column" && hasActiveMaxLimit(child.style.maxHeight)) {
      style.maxHeight = typeof child.style.maxHeight === "string" ? child.style.maxHeight.trim() : child.style.maxHeight;
    }
  }
  return style;
}

// ── IR v7 Primitive Parity Helpers (icon, input, svg) ────────────────────────

export function iconSizeOf(node: DesignNode): number {
  if (typeof node.style.width === "number" && node.style.width > 0) return node.style.width;
  if (typeof node.style.height === "number" && node.style.height > 0) return node.style.height;
  if (typeof node.style.fontSize === "number" && node.style.fontSize > 0) return node.style.fontSize;
  return 20;
}

export function iconStrokeWidthOf(node: DesignNode): number {
  const sw = node.content?.strokeWidth;
  return typeof sw === "number" && Number.isFinite(sw) && sw > 0
    ? Math.min(4, Math.max(0.75, sw))
    : 1.75;
}

export function iconWrapperStyle(css: CSSProperties, node: DesignNode): CSSProperties {
  const size = iconSizeOf(node);
  return {
    ...css,
    display: css.display ?? "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: css.width ?? size,
    height: css.height ?? size,
    flexShrink: css.flexShrink ?? 0,
    lineHeight: 0,
    boxSizing: "border-box",
  };
}

export function inputTypeOf(node: DesignNode): NonNullable<NonNullable<DesignNode["content"]>["inputType"]> {
  const t = node.content?.inputType;
  if (t === "search" || t === "email" || t === "password" || t === "select" || t === "toggle") return t;
  return "text";
}

export function inputStateOf(node: DesignNode): NonNullable<NonNullable<DesignNode["content"]>["inputState"]> {
  const s = node.content?.inputState;
  if (s === "focus" || s === "error" || s === "disabled") return s;
  return "default";
}

export function inputDisplayText(node: DesignNode): { text: string; isPlaceholder: boolean } {
  const type = inputTypeOf(node);
  const rawVal = node.content?.value;
  if (typeof rawVal === "string" && rawVal.length > 0) {
    const text = type === "password" ? "•".repeat(Math.min(16, Math.max(6, rawVal.length))) : rawVal;
    return { text, isPlaceholder: false };
  }
  const placeholder =
    node.content?.placeholder ??
    node.content?.text ??
    (type === "search" ? "Search..." : type === "select" ? "Select..." : "");
  return { text: placeholder, isPlaceholder: true };
}

export function toggleTrackStyle(css: CSSProperties, node: DesignNode): CSSProperties {
  const checked = Boolean(node.content?.checked);
  const state = inputStateOf(node);
  const width = typeof node.style.width === "number" && node.style.width >= 28 ? node.style.width : 40;
  const height = typeof node.style.height === "number" && node.style.height >= 16 ? node.style.height : 22;
  const restCss = { ...css };
  const cssBackgroundColor = restCss.backgroundColor;
  delete restCss.backgroundColor;
  delete restCss.padding;
  const uncheckedBackground =
    (typeof cssBackgroundColor === "string" && cssBackgroundColor) ||
    node.style.background ||
    "#D4D4D8";
  return {
    ...restCss,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: checked ? "flex-end" : "flex-start",
    width,
    height,
    paddingTop: 2,
    paddingRight: 2,
    paddingBottom: 2,
    paddingLeft: 2,
    borderRadius: 9999,
    background: checked ? (node.style.accent || "#4B57DB") : uncheckedBackground,
    boxSizing: "border-box",
    flexShrink: css.flexShrink ?? 0,
    ...(state === "disabled" ? { opacity: 0.5 } : {}),
  };
}

export function toggleThumbStyle(node: DesignNode): CSSProperties {
  const height = typeof node.style.height === "number" && node.style.height >= 16 ? node.style.height : 22;
  const knob = Math.max(12, height - 4);
  return {
    width: knob,
    height: knob,
    borderRadius: 9999,
    background: "#FFFFFF",
    boxShadow: "0 1px 2px rgba(0,0,0,0.18)",
    pointerEvents: "none",
    flexShrink: 0,
  };
}

export function inputShellStyle(css: CSSProperties, node: DesignNode): CSSProperties {
  const state = inputStateOf(node);
  const borderColor =
    state === "error"
      ? "#DC2626"
      : state === "focus"
        ? (node.style.accent || "#4B57DB")
        : (css.borderColor ?? "#D4D4D8");
  const stateShadow =
    state === "error"
      ? (css.boxShadow ?? "0 0 0 2px rgba(220,38,38,0.16)")
      : state === "focus"
        ? (css.boxShadow ?? "0 0 0 2px rgba(75,87,219,0.2)")
        : css.boxShadow;

  return {
    ...css,
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: css.gap ?? 8,
    minHeight: css.minHeight ?? (css.height == null ? 40 : undefined),
    ...(css.padding === undefined
      ? {
          paddingTop: css.paddingTop ?? 8,
          paddingBottom: css.paddingBottom ?? 8,
          paddingLeft: css.paddingLeft ?? 12,
          paddingRight: css.paddingRight ?? 12,
        }
      : {}),
    ...(css.background === undefined
      ? { backgroundColor: css.backgroundColor ?? "#FFFFFF" }
      : {}),
    borderWidth: css.borderWidth ?? 1,
    borderStyle: css.borderStyle ?? "solid",
    borderColor,
    borderRadius: css.borderRadius ?? 6,
    fontSize: css.fontSize ?? 14,
    lineHeight: css.lineHeight ?? 1.4,
    boxSizing: "border-box",
    ...(stateShadow ? { boxShadow: stateShadow } : {}),
    ...(state === "disabled" ? { opacity: 0.55 } : {}),
  };
}

export function inputTextSpanStyle(isPlaceholder: boolean): CSSProperties {
  return {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "inherit",
    opacity: isPlaceholder ? 0.55 : 1,
  };
}

export function svgWrapperStyle(css: CSSProperties): CSSProperties {
  return {
    ...css,
    display: css.display ?? "block",
    lineHeight: 0,
    boxSizing: "border-box",
  };
}

