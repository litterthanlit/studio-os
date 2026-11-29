// lib/canvas/design-style-to-css.ts
// Converts DesignNodeStyle to React CSSProperties.
// This is the ONLY place where DesignNode styles become CSS.

import type { DesignNodeStyle } from "./design-node";
import type { CSSProperties } from "react";
import { blurEffectsToCss, normalizeLegacyEffects, shadowEffectsToCss } from "./design-effects";
import { gradientToCss } from "./gradient-utils";

export function designStyleToCSS(style: DesignNodeStyle): CSSProperties {
  const css: CSSProperties = {};

  // ── Positioning ──
  if (style.position === "absolute") {
    css.position = "absolute";
    if (style.x != null) css.left = style.x;
    if (style.y != null) css.top = style.y;
  } else {
    css.position = "relative";
  }

  if (style.width != null) {
    if (style.width === "fill") css.width = "100%";
    else if (style.width === "hug") css.width = "auto";
    else css.width = style.width;
  }
  if (style.height != null) {
    if (style.height === "fill") css.height = "100%";
    else if (style.height === "hug") css.height = "auto";
    else css.height = style.height;
  }

  if (style.zIndex != null) css.zIndex = style.zIndex;
  if (style.overflow) css.overflow = style.overflow;

  // ── Layout ──
  // IMPORTANT: Only set display when explicitly defined in style.
  // Leaf nodes (text, image, button, divider) should NOT get display: flex.
  const rawRecord = style as Record<string, unknown>;
  if (style.display === "grid") {
    css.display = "grid";
    const gridTemplate =
      style.gridTemplate ??
      (typeof rawRecord.gridTemplateColumns === "string" ? rawRecord.gridTemplateColumns : undefined);
    if (gridTemplate) css.gridTemplateColumns = gridTemplate;
    if (style.gridTemplateRows) css.gridTemplateRows = style.gridTemplateRows;
  } else if (style.display === "flex" || style.flexDirection) {
    css.display = "flex";
    css.flexDirection = style.flexDirection || "column";
    if (style.flexWrap) css.flexWrap = style.flexWrap;
  }

  if (style.gap != null) {
    if (typeof style.gap === "string") {
      const parts = String(style.gap).trim().split(/\s+/);
      if (parts.length === 2) {
        const rg = parseFloat(parts[0]!);
        const cg = parseFloat(parts[1]!);
        if (Number.isFinite(rg)) css.rowGap = rg;
        if (Number.isFinite(cg)) css.columnGap = cg;
      } else {
        const single = parseFloat(parts[0] ?? "");
        css.gap = Number.isFinite(single) && /^\d+(?:\.\d+)?(?:px)?$/i.test(parts[0] ?? "") ? single : style.gap;
      }
    } else {
      css.gap = style.gap;
    }
  }
  if (rawRecord.rowGap != null) {
    const rg = typeof rawRecord.rowGap === "number" ? rawRecord.rowGap : parseFloat(String(rawRecord.rowGap));
    if (Number.isFinite(rg)) css.rowGap = rg;
  }
  if (rawRecord.columnGap != null) {
    const cg = typeof rawRecord.columnGap === "number" ? rawRecord.columnGap : parseFloat(String(rawRecord.columnGap));
    if (Number.isFinite(cg)) css.columnGap = cg;
  }
  if (style.alignItems) css.alignItems = style.alignItems;
  if (style.justifyContent) css.justifyContent = style.justifyContent;
  if (style.flexGrow != null) css.flexGrow = style.flexGrow;
  if (style.flexShrink != null) css.flexShrink = style.flexShrink;
  if (style.aspectRatio != null) css.aspectRatio = style.aspectRatio;

  // ── Spacing ──
  if (style.padding != null) {
    const rawPad = style.padding as unknown;
    if (typeof rawPad === "number" && Number.isFinite(rawPad)) {
      css.paddingTop = rawPad;
      css.paddingRight = rawPad;
      css.paddingBottom = rawPad;
      css.paddingLeft = rawPad;
    } else if (typeof rawPad === "string") {
      css.padding = rawPad;
    } else if (typeof rawPad === "object") {
      if (style.padding.top != null) css.paddingTop = style.padding.top;
      if (style.padding.right != null) css.paddingRight = style.padding.right;
      if (style.padding.bottom != null) css.paddingBottom = style.padding.bottom;
      if (style.padding.left != null) css.paddingLeft = style.padding.left;
    }
  }

  // ── Typography ──
  if (style.fontFamily) css.fontFamily = style.fontFamily;
  if (style.fontSize != null) css.fontSize = style.fontSize;
  if (style.fontWeight != null) css.fontWeight = style.fontWeight;
  if (style.lineHeight != null) css.lineHeight = style.lineHeight;
  if (style.letterSpacing != null) css.letterSpacing = `${style.letterSpacing}em`;
  if (style.fontStyle) css.fontStyle = style.fontStyle;
  if (style.textDecoration) css.textDecoration = style.textDecoration;
  if (style.textAlign) css.textAlign = style.textAlign;

  // ── Visual ──
  if (style.background) css.backgroundColor = style.background;
  if (style.gradient && style.gradient.stops.length >= 2) {
    const background = gradientToCss(style.gradient);
    if (background) css.background = background;
  }
  if (style.foreground) css.color = style.foreground;
  if (style.borderColor) css.borderColor = style.borderColor;
  const bs = style.borderSides;
  const hasBorderSides =
    bs != null &&
    (typeof bs.top === "number" ||
      typeof bs.right === "number" ||
      typeof bs.bottom === "number" ||
      typeof bs.left === "number");
  if (hasBorderSides) {
    const top = typeof bs.top === "number" && Number.isFinite(bs.top) ? bs.top : 0;
    const right = typeof bs.right === "number" && Number.isFinite(bs.right) ? bs.right : 0;
    const bottom = typeof bs.bottom === "number" && Number.isFinite(bs.bottom) ? bs.bottom : 0;
    const left = typeof bs.left === "number" && Number.isFinite(bs.left) ? bs.left : 0;
    if (top === 0 && right === 0 && bottom === 0 && left === 0) {
      css.borderWidth = 0;
    } else {
      css.borderStyle = "solid";
      css.borderTopWidth = top;
      css.borderRightWidth = right;
      css.borderBottomWidth = bottom;
      css.borderLeftWidth = left;
    }
  } else if (style.borderWidth != null) {
    css.borderWidth = style.borderWidth;
    css.borderStyle = "solid";
  }
  if (style.borderRadius != null) {
    if (typeof style.borderRadius === "string") {
      const parts = String(style.borderRadius).trim().split(/\s+/);
      if (parts.length === 4) {
        css.borderRadius = parts.map((v) => (/(%|px)$/i.test(v) ? v : `${v}px`)).join(" ");
      } else {
        css.borderRadius = style.borderRadius;
      }
    } else {
      css.borderRadius = style.borderRadius;
    }
  }
  if (style.opacity != null) css.opacity = style.opacity;
  const normalizedEffects = normalizeLegacyEffects(style);
  if (normalizedEffects && normalizedEffects.length > 0) {
    const boxShadow = shadowEffectsToCss(normalizedEffects);
    const { filter, backdropFilter } = blurEffectsToCss(normalizedEffects);
    if (boxShadow) css.boxShadow = boxShadow;
    else if (!Array.isArray(style.effects) && style.shadow) css.boxShadow = style.shadow;
    if (filter) css.filter = filter;
    if (backdropFilter) {
      css.backdropFilter = backdropFilter;
      css.WebkitBackdropFilter = backdropFilter;
    }
  } else {
    if (style.shadow) css.boxShadow = style.shadow;
    if (style.blur != null) css.filter = `blur(${style.blur}px)`;
  }
  if (style.objectFit) css.objectFit = style.objectFit;
  if (style.maxWidth != null) {
    css.maxWidth = typeof style.maxWidth === "number" ? style.maxWidth : style.maxWidth;
  }
  if (style.minWidth != null) {
    css.minWidth = typeof style.minWidth === "number" ? style.minWidth : style.minWidth;
  }
  if (style.minHeight != null) {
    css.minHeight = typeof style.minHeight === "number" ? style.minHeight : style.minHeight;
  }
  if (style.transform) {
    const parts: string[] = [];
    if (typeof style.transform.rotate === "number" && style.transform.rotate !== 0) {
      parts.push(`rotate(${style.transform.rotate}deg)`);
    }
    if (style.transform.scale) {
      const { x, y } = style.transform.scale;
      if (x !== 1 || y !== 1) {
        parts.push(`scaleX(${x}) scaleY(${y})`);
      }
    }
    if (parts.length > 0) {
      css.transform = parts.join(" ");
    }
  }
  if (style.transformOrigin) {
    css.transformOrigin = `${style.transformOrigin.x}% ${style.transformOrigin.y}%`;
  }
  if (style.blendMode && style.blendMode !== "normal") {
    css.mixBlendMode = style.blendMode;
  }

  if (style.clipPath) {
    const cp = style.clipPath;
    let clipValue: string | undefined;

    switch (cp.type) {
      case "circle": {
        const c = cp.circle ?? { radius: 50, cx: 50, cy: 50 };
        clipValue = `circle(${c.radius}% at ${c.cx}% ${c.cy}%)`;
        break;
      }
      case "ellipse": {
        const e = cp.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 };
        clipValue = `ellipse(${e.rx}% ${e.ry}% at ${e.cx}% ${e.cy}%)`;
        break;
      }
      case "inset": {
        const i = cp.inset ?? { top: 0, right: 0, bottom: 0, left: 0 };
        const round = i.borderRadius ? ` round ${i.borderRadius}px` : "";
        clipValue = `inset(${i.top}% ${i.right}% ${i.bottom}% ${i.left}%${round})`;
        break;
      }
      case "polygon": {
        const pts = cp.polygon;
        if (pts && pts.length >= 3) {
          clipValue = `polygon(${pts.map((p) => `${p.x}% ${p.y}%`).join(", ")})`;
        }
        break;
      }
    }

    if (clipValue) {
      css.clipPath = clipValue;
      (css as Record<string, unknown>)["WebkitClipPath"] = clipValue;
    }
  }

  return css;
}
