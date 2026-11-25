// lib/canvas/design-node-to-tsx.ts
// DesignNode tree → React + Tailwind TSX (inline style escape hatch for exact values).

import type { CSSProperties } from "react";
import type { DesignNode, DesignNodeStyle } from "./design-node";
import { designStyleToCSS } from "./design-style-to-css";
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

const MOBILE_MAX = MOBILE_MEDIA_MAX_WIDTH;

const COVER_MOBILE_PREFIX = `[@media(max-width:${MOBILE_MAX}px)]:`;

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

function cssToTailwindAndInline(
  css: CSSProperties,
  responsivePrefix = "",
): { classes: string[]; inline: CSSProperties } {
  const classes: string[] = [];
  const inline: CSSProperties = { ...css };

  const take = (key: keyof CSSProperties, className: string) => {
    if (inline[key] !== undefined) {
      classes.push(`${responsivePrefix}${className}`);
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
    classes.push(`${responsivePrefix}${alignMap[inline.alignItems]}`);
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
    classes.push(`${responsivePrefix}${justifyMap[inline.justifyContent]}`);
    delete inline.justifyContent;
  }

  if (typeof inline.gap === "number") {
    classes.push(spacingClass("gap", inline.gap, responsivePrefix));
    delete inline.gap;
  }
  if (typeof inline.rowGap === "number") {
    classes.push(spacingClass("gap-y", inline.rowGap, responsivePrefix));
    delete inline.rowGap;
  }
  if (typeof inline.columnGap === "number") {
    classes.push(spacingClass("gap-x", inline.columnGap, responsivePrefix));
    delete inline.columnGap;
  }

  for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
    const key = `padding${side}` as keyof CSSProperties;
    const value = inline[key];
    if (typeof value === "number") {
      const prefix =
        side === "Top" ? "pt" : side === "Right" ? "pr" : side === "Bottom" ? "pb" : "pl";
      classes.push(spacingClass(prefix, value, responsivePrefix));
      delete inline[key];
    }
  }

  if (inline.width === "100%") take("width", "w-full");
  else if (inline.width === "auto") take("width", "w-auto");
  else if (typeof inline.width === "number") {
    classes.push(spacingClass("w", inline.width, responsivePrefix));
    delete inline.width;
  }

  if (inline.height === "100%") take("height", "h-full");
  else if (inline.height === "auto") take("height", "h-auto");
  else if (typeof inline.height === "number") {
    classes.push(spacingClass("h", inline.height, responsivePrefix));
    delete inline.height;
  }

  if (typeof inline.fontSize === "number") {
    classes.push(`${responsivePrefix}text-[${inline.fontSize}px]`);
    delete inline.fontSize;
  }

  if (typeof inline.fontWeight === "number") {
    classes.push(`${responsivePrefix}font-[${inline.fontWeight}]`);
    delete inline.fontWeight;
  }

  if (typeof inline.lineHeight === "number") {
    classes.push(`${responsivePrefix}leading-[${inline.lineHeight}]`);
    delete inline.lineHeight;
  }

  if (inline.textAlign === "left") take("textAlign", "text-left");
  else if (inline.textAlign === "center") take("textAlign", "text-center");
  else if (inline.textAlign === "right") take("textAlign", "text-right");

  if (typeof inline.color === "string") {
    classes.push(colorClass("text", inline.color, responsivePrefix));
    delete inline.color;
  }

  if (typeof inline.backgroundColor === "string" && !inline.background) {
    classes.push(colorClass("bg", inline.backgroundColor, responsivePrefix));
    delete inline.backgroundColor;
  }

  if (typeof inline.borderColor === "string") {
    classes.push(colorClass("border", inline.borderColor, responsivePrefix));
    delete inline.borderColor;
  }

  if (inline.borderStyle === "solid" && typeof inline.borderWidth === "number") {
    if (inline.borderWidth === 1) classes.push(`${responsivePrefix}border`);
    else classes.push(`${responsivePrefix}border-[${inline.borderWidth}px]`);
    delete inline.borderWidth;
    delete inline.borderStyle;
  }

  if (typeof inline.borderRadius === "number") {
    classes.push(spacingClass("rounded", inline.borderRadius, responsivePrefix));
    delete inline.borderRadius;
  }

  if (typeof inline.opacity === "number") {
    const pct = Math.round(inline.opacity * 100);
    if (pct % 5 === 0 && pct <= 100) {
      classes.push(`${responsivePrefix}opacity-${pct}`);
    } else {
      classes.push(`${responsivePrefix}opacity-[${inline.opacity}]`);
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

  if (typeof inline.maxWidth === "number") {
    classes.push(spacingClass("max-w", inline.maxWidth, responsivePrefix));
    delete inline.maxWidth;
  }

  if (typeof inline.zIndex === "number" && inline.zIndex >= 0 && inline.zIndex <= 50) {
    classes.push(`${responsivePrefix}z-${inline.zIndex}`);
    delete inline.zIndex;
  }

  return { classes, inline };
}

function styleFromNode(style: DesignNodeStyle, responsivePrefix = ""): {
  className: string;
  styleAttr: string;
} {
  const css = designStyleToCSS(style);
  const { classes, inline } = cssToTailwindAndInline(css, responsivePrefix);
  const className = classes.filter(Boolean).join(" ");
  const styleAttr = serializeJsxStyle(inline);
  return { className, styleAttr };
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
  return `max-[${MOBILE_MAX}px]:`;
}

/**
 * A mobile override of "" over a desktop value removes it on mobile (the inspector's Remove on a
 * breakpoint). designStyleToCSS writes nothing for "", so the desktop class would still apply;
 * these classes take it back, as the HTML export's `revert` does. A cleared font is handled below.
 */
const MOBILE_CLEARED_CLASSES: Array<[keyof DesignNodeStyle, string]> = [
  ["background", "bg-transparent"],
  ["foreground", "text-inherit"],
  ["borderColor", "border-transparent"],
];

function isClearedValue(value: unknown): boolean {
  return typeof value === "string" && (value.trim() === "" || value.trim().toLowerCase() === "transparent" || value.trim().toLowerCase() === "none");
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

function responsiveClassesForNode(node: DesignNode): string[] {
  const mobile = node.responsiveOverrides?.mobile;
  if (!mobile || Object.keys(mobile).length === 0) return [];
  const mp = mobileResponsivePrefix();
  const desktopInline = cssToTailwindAndInline(designStyleToCSS(node.style)).inline;
  const mobileRecord = mobile as Record<string, unknown>;
  const inheritGridForTemplate =
    mobile.display === undefined &&
    node.style.display === "grid" &&
    (mobile.gridTemplate !== undefined ||
      mobile.gridTemplateRows !== undefined ||
      "gridTemplateColumns" in mobileRecord);
  const mobileForCss: DesignNodeStyle = inheritGridForTemplate
    ? { ...(mobile as DesignNodeStyle), display: "grid" }
    : (mobile as DesignNodeStyle);
  const converted = cssToTailwindAndInline(designStyleToCSS(mobileForCss), mp);
  const classes = inheritGridForTemplate
    ? converted.classes.filter((cls) => cls !== `${mp}grid`)
    : [...converted.classes];

  // Convert remaining mobile inline properties (gridTemplateColumns/Rows, letterSpacing, fontFamily,
  // fontStyle, textDecoration, gradient background, boxShadow, filter, backdropFilter, clipPath,
  // transform, transformOrigin, mixBlendMode, minWidth/minHeight, etc.) into arbitrary Tailwind classes.
  for (const [key, val] of Object.entries(converted.inline)) {
    const arb = inlineValueForArbitraryClass(key, val);
    if (!arb) continue;
    const bang = desktopInline[key as keyof CSSProperties] !== undefined ? "!" : "";
    classes.push(`${mp}[${camelToCssProp(key)}:${arb}]${bang}`);
  }

  // Match the HTML export's inclusive breakpoint and override the desktop inline family.
  if (mobile.fontFamily === "" && node.style.fontFamily) {
    classes.push(`[@media(max-width:${MOBILE_MAX}px)]:[font-family:inherit]!`);
  }
  // Neutral resets for desktop inline properties cleared on mobile.
  if (desktopInline.gridTemplateColumns !== undefined && isClearedValue(mobile.gridTemplate)) {
    classes.push(`${mp}[grid-template-columns:none]!`);
  }
  if (desktopInline.gridTemplateRows !== undefined && isClearedValue(mobile.gridTemplateRows)) {
    classes.push(`${mp}[grid-template-rows:none]!`);
  }
  if (desktopInline.transform !== undefined && !converted.inline.transform && "transform" in mobile) {
    classes.push(`${mp}[transform:none]!`);
  }
  if (
    desktopInline.boxShadow !== undefined &&
    !converted.inline.boxShadow &&
    ("effects" in mobile || "shadow" in mobile)
  ) {
    classes.push(`${mp}[box-shadow:none]!`);
  }
  if (
    desktopInline.filter !== undefined &&
    !converted.inline.filter &&
    ("effects" in mobile || "blur" in mobile)
  ) {
    classes.push(`${mp}[filter:none]!`);
  }
  if (
    desktopInline.backdropFilter !== undefined &&
    !converted.inline.backdropFilter &&
    "effects" in mobile
  ) {
    classes.push(`${mp}[backdrop-filter:none]!`, `${mp}[-webkit-backdrop-filter:none]!`);
  }
  if (
    desktopInline.mixBlendMode !== undefined &&
    !converted.inline.mixBlendMode &&
    mobile.blendMode === "normal"
  ) {
    classes.push(`${mp}[mix-blend-mode:normal]!`);
  }
  if (
    desktopInline.background !== undefined &&
    !converted.inline.background &&
    ("gradient" in mobile || "background" in mobile)
  ) {
    classes.push(`${mp}[background-image:none]!`);
  }

  for (const [key, cls] of MOBILE_CLEARED_CLASSES) {
    const base = node.style[key];
    if (key in mobile && isClearedValue(mobile[key]) && typeof base === "string" && !isClearedValue(base)) {
      classes.push(`${mp}${cls}`);
    }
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

function defaultMobileDisplayForNode(node: DesignNode): string {
  const mobileStyle: DesignNodeStyle = { ...node.style, ...node.responsiveOverrides?.mobile };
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

function applyNodeHiddenClasses(tokens: string[], node: DesignNode): string[] {
  const hideDesktop = Boolean(node.hidden?.desktop);
  const hideMobile = Boolean(node.hidden?.mobile);
  if (!hideDesktop && !hideMobile) return tokens;

  const mp = mobileResponsivePrefix();
  const isDesktopDisplay = (t: string) => DISPLAY_UTILITY_SET.has(t);
  const isMobileDisplay = (t: string) =>
    t.startsWith(mp) && DISPLAY_UTILITY_SET.has(t.slice(mp.length));

  if (hideDesktop && hideMobile) {
    const kept = tokens.filter((t) => !isDesktopDisplay(t) && !isMobileDisplay(t));
    return ["hidden", ...kept];
  }
  if (!hideDesktop && hideMobile) {
    const kept = tokens.filter((t) => !isMobileDisplay(t));
    return [...kept, `${mp}hidden`];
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
  if (!overCover || node.style.position === "absolute") return tokens;
  const next = [...tokens];
  if (!next.includes("relative") && !next.includes("sticky") && !next.includes("fixed")) {
    next.push("relative");
  }
  if (node.style.zIndex == null && !next.some((t) => /^z-/.test(t))) {
    next.push("z-[1]");
  }
  return next;
}

function renderNode(
  node: DesignNode,
  depth: number,
  isExportRoot: boolean,
  usedIcons: Set<string>,
  nodeIdAttributes: boolean,
  overCover = false,
): string {
  if (!isExportRoot && Boolean(node.hidden?.desktop) && Boolean(node.hidden?.mobile)) {
    return "";
  }
  const pad = indent(depth);
  const { className, styleAttr } = styleFromNode(node.style);
  const rawTokens = [
    ...(className ? className.split(" ") : []),
    ...responsiveClassesForNode(node),
  ].filter(Boolean);
  const coveredTokens = withOverCoverTokens(rawTokens, node, overCover);
  const mergedClass = applyNodeHiddenClasses(coveredTokens, node).join(" ");
  const idAttr = nodeIdAttr(node.id, nodeIdAttributes);

  switch (node.type) {
    case "frame": {
      const tag = isExportRoot ? "section" : "div";
      const mobileStyle: DesignNodeStyle = { ...node.style, ...node.responsiveOverrides?.mobile };
      const desktopCover = coverState(node.style);
      const mobileCover = coverState(mobileStyle);
      const hasAnyCover = Boolean(desktopCover.src || mobileCover.src);
      const frameTokens =
        hasAnyCover && !node.style.overflow && !coveredTokens.some((t) => t.startsWith("overflow-"))
          ? [...coveredTokens, "overflow-hidden"]
          : coveredTokens;
      const frameClass = applyNodeHiddenClasses(frameTokens, node).join(" ");

      const lines: string[] = [];
      lines.push(`${pad}<${tag}${idAttr}${attrs(frameClass, styleAttr)}>`);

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
        const rendered = renderNode(child, depth + 1, false, usedIcons, nodeIdAttributes, hasAnyCover);
        if (rendered) lines.push(rendered);
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "text": {
      const href = safeLinkHref(node.content?.href);
      const tag = href ? "a" : "p";
      const hrefAttr = href ? ` href=${escapeJsxString(href)}` : "";
      const lines: string[] = [];
      lines.push(`${pad}<${tag}${idAttr}${hrefAttr}${attrs(mergedClass, styleAttr)}>`);

      if (node.content?.kicker) {
        lines.push(
          `${indent(depth + 1)}<span className="block text-[11px] uppercase tracking-[0.05em] opacity-50 mb-2">`,
        );
        lines.push(`${indent(depth + 2)}{${escapeJsxString(node.content.kicker)}}`);
        lines.push(`${indent(depth + 1)}</span>`);
      }

      if (node.content?.text) {
        lines.push(`${indent(depth + 1)}{${escapeJsxString(node.content.text)}}`);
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
        const anchorTokens = applyNodeHiddenClasses(
          withOverCoverTokens(["block"], node, overCover),
          node,
        );
        const imgClass = rawTokens.join(" ");
        const img = `<img src=${escapeJsxString(src)} alt=${escapeJsxString(alt)}${attrs(imgClass, styleAttr)} />`;
        return `${pad}<a${idAttr} href=${escapeJsxString(href)}${attrs(anchorTokens.join(" "), "")}>${img}</a>`;
      }
      const img = `<img${idAttr} src=${escapeJsxString(src)} alt=${escapeJsxString(alt)}${attrs(mergedClass, styleAttr)} />`;
      return `${pad}${img}`;
    }

    case "button": {
      const label = node.content?.label || node.content?.text || "";
      const href = safeLinkHref(node.content?.href);
      if (href) {
        return `${pad}<a${idAttr} href=${escapeJsxString(href)} role="button"${attrs(mergedClass, styleAttr)}>{${escapeJsxString(label)}}</a>`;
      }
      return `${pad}<button${idAttr} type="button"${attrs(mergedClass, styleAttr)}>{${escapeJsxString(label)}}</button>`;
    }

    case "divider": {
      const hrStyle = serializeJsxStyle({
        border: "none",
        borderTop: `${node.style.borderWidth ?? 1}px solid ${node.style.borderColor ?? "rgba(0,0,0,0.1)"}`,
        width: "100%",
        margin: 0,
      });
      return `${pad}<hr${idAttr}${attrs(mergedClass, "")}${hrStyle} />`;
    }

    case "icon": {
      const icon = resolveIcon(node.content?.iconName ?? node.content?.icon);
      usedIcons.add(icon.pascalName);
      const size = iconSizeOf(node);
      const strokeWidth = iconStrokeWidthOf(node);
      const aria = node.content?.label ? ` aria-label=${escapeJsxString(node.content.label)}` : ` aria-hidden="true"`;
      return `${pad}<${icon.pascalName}${idAttr} size={${size}} strokeWidth={${strokeWidth}}${aria}${attrs(mergedClass, styleAttr)} />`;
    }

    case "input": {
      const iType = inputTypeOf(node);
      const state = inputStateOf(node);
      const disabledAttr = state === "disabled" ? " disabled" : "";
      if (iType === "toggle") {
        const checked = Boolean(node.content?.checked);
        // Same track/knob geometry and colors as the canvas (toggleTrackStyle / toggleThumbStyle).
        const track = cssToTailwindAndInline(toggleTrackStyle(designStyleToCSS(node.style), node));
        const knob = Number(toggleThumbStyle(node).width);
        const mobileKnob = Number(toggleThumbStyle(resolveBreakpointTree(node, "mobile")).width);
        const trackTokens = applyNodeHiddenClasses(
          withOverCoverTokens(
            ["transition-colors", ...track.classes, ...responsiveClassesForNode(node)].filter(Boolean),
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
      const baseShellTokens = stateClass
        ? withOverCoverTokens(
            [
              ...styleFromNode({ ...node.style, borderColor: undefined }).className.split(" ").filter(Boolean),
              ...responsiveClassesForNode(
                node.responsiveOverrides?.mobile
                  ? {
                      ...node,
                      responsiveOverrides: {
                        ...node.responsiveOverrides,
                        mobile: { ...node.responsiveOverrides.mobile, borderColor: undefined },
                      },
                    }
                  : node,
              ),
              ...stateClass.split(" ").filter(Boolean),
            ],
            node,
            overCover,
          )
        : coveredTokens;
      const placeholder = node.content?.placeholder ?? node.content?.text ?? "";
      const value = node.content?.value;
      if (iType === "select") {
        const selectClass = applyNodeHiddenClasses(
          ["rounded-md", "border", "px-3", "py-2", "text-sm", ...baseShellTokens],
          node,
        ).join(" ");
        return `${pad}<select${idAttr} defaultValue=${escapeJsxString(value ?? "")}${disabledAttr}${attrs(selectClass, styleAttr)}><option value="">{${escapeJsxString(value || placeholder || "Select...")}}</option></select>`;
      }
      if (iType === "search") {
        usedIcons.add("Search");
        const wrapClass = applyNodeHiddenClasses(
          ["flex", "items-center", "gap-2", "rounded-md", "border", "px-3", "py-2", "text-sm", ...baseShellTokens],
          node,
        ).join(" ");
        return [
          `${pad}<div${idAttr}${attrs(wrapClass, styleAttr)}>`,
          `${indent(depth + 1)}<Search size={15} className="shrink-0 opacity-55" aria-hidden="true" />`,
          `${indent(depth + 1)}<input type="search" placeholder=${escapeJsxString(placeholder)}${value ? ` defaultValue=${escapeJsxString(value)}` : ""}${disabledAttr} className="w-full bg-transparent outline-none" />`,
          `${pad}</div>`,
        ].join("\n");
      }
      const inputClass = applyNodeHiddenClasses(
        ["rounded-md", "border", "px-3", "py-2", "text-sm", ...baseShellTokens],
        node,
      ).join(" ");
      return `${pad}<input${idAttr} type=${escapeJsxString(iType)} placeholder=${escapeJsxString(placeholder)}${value ? ` defaultValue=${escapeJsxString(value)}` : ""}${disabledAttr}${attrs(inputClass, styleAttr)} />`;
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
        `${pad}<svg${idAttr} viewBox=${escapeJsxString(viewBox)} fill="none" stroke="currentColor"${attrs(mergedClass, styleAttr)}>`,
        ...inner,
        `${pad}</svg>`,
      ].join("\n");
    }

    default:
      return `${pad}{/* unknown node type: ${node.type} */}`;
  }
}

export type DesignNodeToTSXOptions = {
  componentName?: string;
  /** Emit `data-node-id` on every node element so canvas changes can be matched back to exported TSX. */
  nodeIdAttributes?: boolean;
};

export function designNodeToTSX(
  node: DesignNode,
  options?: DesignNodeToTSXOptions,
): string {
  const componentName = options?.componentName ?? "StudioExport";
  const nodeIdAttributes = Boolean(options?.nodeIdAttributes);
  const usedIcons = new Set<string>();
  const body = renderNode(node, 2, true, usedIcons, nodeIdAttributes);
  const iconImport =
    usedIcons.size > 0
      ? `import { ${[...usedIcons].sort().join(", ")} } from "lucide-react";\n\n`
      : "";

  return `/** Generated by Studio OS — React + Tailwind export */
${iconImport}export function ${componentName}() {
  return (
${body}
  );
}
`;
}
