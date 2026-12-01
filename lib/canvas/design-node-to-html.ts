// lib/canvas/design-node-to-html.ts
// Pure conversion: DesignNode tree → clean HTML string with inline styles.

import type { DesignNode } from "./design-node";
import {
  collectTreeMotionCss,
  exportMotionScope,
  nodeHasMotion,
  scopedMotionExportId,
  withoutMotionStyleProperties,
} from "./design-motion";
import { designStyleToCSS } from "./design-style-to-css";
import {
  buildVariableCssBlocks,
  treeUsesTokenBindings,
  type DesignVariableStore,
} from "./design-variables";
import {
  INTERACTION_STATES,
  collectTreeStateCss,
  nodeHasInteractionStates,
  nodeNeedsInteractiveTabIndex,
  treeHasInteractionStates,
} from "./interaction-states";
import { MOBILE_MEDIA_MAX_WIDTH } from "./compose";
import { resolveBreakpointTree } from "./responsive-tree";
import {
  SYMBOL_FALLBACK_FAMILIES,
  designFontLinkTags,
  textUsesUnicodeSymbols,
  treeUsesUnicodeSymbols,
} from "./font-links";
import type { CSSProperties } from "react";
import {
  TEXT_KICKER_STYLE,
  TEXT_SUBTEXT_STYLE,
  buttonLabel,
  buttonReset,
  childWrapperStyle,
  dividerRuleStyle,
  iconStrokeWidthOf,
  iconWrapperStyle,
  inputDisplayText,
  inputShellStyle,
  inputTextSpanStyle,
  inputTypeOf,
  resolveCoverScrimBackground,
  svgWrapperStyle,
  textBlockStyle,
  toggleThumbStyle,
  toggleTrackStyle,
  withoutBorder,
} from "./node-content-style";
import { resolveIcon } from "./icon-registry";
import { parseSafeSvgMarkup, sanitizeSvgElements, sanitizeSvgViewBox, svgToHtml } from "./safe-svg";
import { getEffectiveRichText, richTextToHtml, textGradientToCss } from "./rich-text";
import { safeImageSrc, safeLinkHref } from "../security/safe-url";

// ── Style serialization ────────────────────────────────────────────────────

// CSS properties that take px units when given as numbers
const PX_PROPERTIES = new Set([
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "top", "left", "right", "bottom",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "gap", "row-gap", "column-gap",
  "font-size", "letter-spacing",
  "border-width", "border-radius",
  "outline-width", "outline-offset",
]);

// CSS properties that stay unitless
const UNITLESS_PROPERTIES = new Set([
  "opacity", "z-index", "flex-grow", "flex-shrink", "line-height",
  "font-weight", "order",
]);

function camelToKebab(str: string): string {
  return str.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/**
 * Convert React CSSProperties to an HTML inline style string.
 * Handles kebab-case conversion, px unit normalization, and value filtering.
 */
export function serializeInlineStyle(css: CSSProperties): string {
  const parts: string[] = [];

  for (const [key, value] of Object.entries(css)) {
    if (value === undefined || value === null || value === "") continue;

    const kebab = camelToKebab(key);

    let serialized: string;
    if (typeof value === "number") {
      if (UNITLESS_PROPERTIES.has(kebab)) {
        serialized = String(value);
      } else if (PX_PROPERTIES.has(kebab)) {
        serialized = `${value}px`;
      } else {
        // Default: add px for numbers on unknown dimensional properties
        serialized = value === 0 ? "0" : `${value}px`;
      }
    } else {
      serialized = String(value);
    }

    parts.push(`${kebab}: ${serialized}`);
  }

  return parts.join("; ");
}

// ── Element mapping helpers ────────────────────────────────────────────────

/** Escapes any value for HTML text or a quoted attribute; non-strings are coerced, not thrown on. */
function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A serialized inline style, escaped for use inside `style="..."`. */
function styleAttrValue(css: CSSProperties): string {
  return escapeHtml(serializeInlineStyle(css));
}

function indent(depth: number): string {
  return "  ".repeat(depth);
}

// ── Mobile overrides ───────────────────────────────────────────────────────
// Every element is written with its desktop style inline. Where the same element's style differs
// at the mobile breakpoint, it gets a class and a rule inside a media query. The rule's
// declarations are marked !important, because a class rule does not otherwise beat an inline style.

type ResponsiveRules = {
  /** `style` (and `class` when the mobile style differs) for one element. */
  attrs: (desktop: CSSProperties, mobile: CSSProperties) => { classAttr: string; styleAttr: string };
  rules: string[];
};

/**
 * A short hash (FNV-1a, base 36) used to name an export's mobile override classes. It is taken
 * over the root id and the export's rendered content, so two different exports pasted into one
 * page do not share class names (generated trees nearly all use the root id "page-root"), while
 * the same tree always exports the same.
 */
function exportToken(text: string): string {
  let hash = 0x811c9dc5;
  for (const ch of text) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Class names are `dn-<token>-m<n>`; an empty token gives `dn-m<n>` (used only for the hashing pass). */
function createResponsiveRules(token: string): ResponsiveRules {
  const rules: string[] = [];
  const attrs: ResponsiveRules["attrs"] = (desktop, mobile) => {
    const style = serializeInlineStyle(desktop);
    const styleAttr = style ? ` style="${escapeHtml(style)}"` : "";
    const declarations = mobileDeclarations(desktop, mobile);
    if (declarations.length === 0) return { classAttr: "", styleAttr };
    const className = `dn-${token ? `${token}-` : ""}m${rules.length + 1}`;
    rules.push(`.${className} { ${declarations.join("; ")} }`);
    return { classAttr: ` class="${className}"`, styleAttr };
  };
  return { attrs, rules };
}

const UNSAFE_RULE_DECL_RE =
  /(?:[\r\n;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|javascript:|data:|<\/style)/i;
const QUOTE_ALLOWED_RULE_KEYS = new Set(["fontFamily"]);

/**
 * One CSS declaration for a rule in the style block, or "" when the value cannot be written safely.
 * Rejects control/structural chars (`;`, `{`, `}`, `<`, `>`, `\`, newlines), comment markers,
 * dangerous CSS functions (`url(`, `expression(`, `javascript:`, `data:`), quotes on non-fontFamily
 * properties, and unbalanced quotes or parentheses so unsanitized trees cannot corrupt or inject
 * declarations into `@media` blocks.
 */
function ruleDeclaration(key: string, value: unknown): string {
  const text = serializeInlineStyle({ [key]: value } as CSSProperties);
  if (!text) return "";
  if (UNSAFE_RULE_DECL_RE.test(text)) return "";
  if (!QUOTE_ALLOWED_RULE_KEYS.has(key) && /["']/.test(text)) return "";
  const count = (char: string) => text.split(char).length - 1;
  const unbalanced = count('"') % 2 !== 0 || count("'") % 2 !== 0 || count("(") !== count(")");
  return unbalanced ? "" : text;
}

/** The declarations that turn an element's desktop style into its mobile style. */
function mobileDeclarations(desktop: CSSProperties, mobile: CSSProperties): string[] {
  const desktopEntries = desktop as Record<string, unknown>;
  const mobileEntries = mobile as Record<string, unknown>;
  const written = (entries: Record<string, unknown>) => Object.keys(entries).filter((key) => ruleDeclaration(key, entries[key]));
  const removed = written(desktopEntries).filter((key) => !ruleDeclaration(key, mobileEntries[key]));
  const changed = written(mobileEntries).filter((key) => ruleDeclaration(key, mobileEntries[key]) !== ruleDeclaration(key, desktopEntries[key]));
  if (removed.length === 0 && changed.length === 0) return [];
  // A property that exists only on desktop is taken back first. `revert` returns it to what the
  // element would have without the inline style: the inherited value, or the browser's default.
  const resets = removed.map((key) => `${camelToKebab(key)}: revert !important`);
  // Normally only the changed properties are written. Every mobile property is written, in order,
  // when one was taken back (a reset of a shorthand can clear a longhand that is still needed), and
  // when the element has a `background` shorthand (it must keep overriding the background colour,
  // as it does inline).
  const writeAll = removed.length > 0 || Boolean(ruleDeclaration("background", mobileEntries.background));
  const keys = writeAll ? written(mobileEntries) : changed;
  return [...resets, ...keys.map((key) => `${ruleDeclaration(key, mobileEntries[key])} !important`)];
}

// ── Light color detection (same test as the canvas, with a 160/255 threshold where it uses 0.6) ──

function isLightColor(hex?: string): boolean {
  if (!hex || !hex.startsWith("#")) return false;
  let c = hex.replace("#", "");
  if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
}

/**
 * Links look like the canvas draws the node: no browser underline or link blue unless the
 * design asks for them.
 */
function linkReset(node: DesignNode): CSSProperties {
  return {
    textDecoration: node.style.textDecoration ?? "none",
    ...(node.style.foreground ? {} : { color: "inherit" }),
  };
}

/**
 * A frame's cover image and scrim at one breakpoint. `node` is the frame resolved for that
 * breakpoint, so a mobile override of "" (or undefined) removes the cover there, as on the canvas
 * (ComposeDocumentViewV6). The automatic scrim uses this file's isLightColor (brightness > 160/255),
 * which differs slightly from the canvas's threshold (> 0.6).
 */
function coverState(node: DesignNode): { src: string; scrim: boolean } {
  const src = safeImageSrc(node.style.coverImage);
  const scrim = Boolean(src) && (node.style.scrimEnabled !== undefined ? node.style.scrimEnabled : isLightColor(node.style.foreground));
  return { src, scrim };
}

/** A URL for a srcset list, where whitespace would end the URL. */
function srcsetUrl(src: string): string {
  return src.replace(/\s/g, (ch) => encodeURIComponent(ch));
}

// ── Tree-to-HTML walk ──────────────────────────────────────────────────────

type RenderContext = {
  responsive: ResponsiveRules;
  nodeIdAttributes: boolean;
  motionScope?: string;
  stateScope?: string;
  variableStore?: DesignVariableStore | null;
  variableScope?: string;
};

function nodeNeedsStateTextGradientSpan(node: DesignNode, mobile: DesignNode): boolean {
  if (!nodeHasInteractionStates(node)) return false;
  const hasBaseGrad =
    Boolean(node.style.textGradient && node.style.textGradient.stops.length >= 2) ||
    Boolean(mobile.style.textGradient && mobile.style.textGradient.stops.length >= 2);
  if (hasBaseGrad) return true;
  for (const state of INTERACTION_STATES) {
    const dGrad = node.style.states?.[state]?.textGradient;
    if (dGrad && dGrad.stops.length >= 2) return true;
    const mGrad = mobile.style.states?.[state]?.textGradient;
    if (mGrad && mGrad.stops.length >= 2) return true;
  }
  return false;
}

const SYMBOL_FALLBACK_STACK = SYMBOL_FALLBACK_FAMILIES.map((f) => `"${f}"`).join(", ");

function nodeUsesUnicodeSymbols(node: DesignNode): boolean {
  if (node.type !== "text" && node.type !== "button") return false;
  const c = node.content;
  return Boolean(
    c &&
      (textUsesUnicodeSymbols(c.text) ||
        textUsesUnicodeSymbols(c.label) ||
        textUsesUnicodeSymbols(c.kicker) ||
        textUsesUnicodeSymbols(c.subtext) ||
        getEffectiveRichText(c)?.some((s) => textUsesUnicodeSymbols(s.text))),
  );
}

/**
 * Append Noto Sans Symbols fallback families only on text/button nodes that actually contain
 * Unicode symbol glyphs (arrows, checkmarks, bullets, geometric shapes), keeping ASCII nodes unchanged.
 */
function withSymbolFontFallback(css: CSSProperties, node: DesignNode): CSSProperties {
  if (!css.fontFamily || !nodeUsesUnicodeSymbols(node)) return css;
  if (css.fontFamily.includes(SYMBOL_FALLBACK_FAMILIES[1])) return css;
  return { ...css, fontFamily: `${css.fontFamily}, ${SYMBOL_FALLBACK_STACK}` };
}

/** `mobile` is the same node as it renders at the mobile breakpoint (see resolveBreakpointTree). */
function renderNode(
  node: DesignNode,
  mobile: DesignNode,
  depth: number,
  isExportRoot: boolean,
  ctx: RenderContext,
): string {
  const pad = indent(depth);
  const styleOpts = ctx.variableStore ? { variableStore: ctx.variableStore } : undefined;
  // Same box model as the canvas: padding and borders sit inside the designed width.
  const css: CSSProperties = withSymbolFontFallback(
    { ...designStyleToCSS(node.style, styleOpts), boxSizing: "border-box" },
    node,
  );
  const attrs = ctx.responsive.attrs;
  const mobileCss: CSSProperties = withSymbolFontFallback(
    { ...designStyleToCSS(mobile.style, styleOpts), boxSizing: "border-box" },
    mobile,
  );
  const idAttrs = ctx.nodeIdAttributes
    ? ` data-node-id="${escapeHtml(node.id)}" data-node-type="${escapeHtml(node.type)}"`
    : "";
  const varScopeAttr =
    isExportRoot && ctx.variableScope ? ` data-vars="${escapeHtml(ctx.variableScope)}"` : "";
  const motionId = ctx.motionScope && nodeHasMotion(node) ? scopedMotionExportId(ctx.motionScope, node.id) : "";
  const motionAttrs = motionId ? ` data-motion-id="${motionId}"` : "";
  const stateId =
    ctx.stateScope && nodeHasInteractionStates(node)
      ? scopedMotionExportId(ctx.stateScope, node.id)
      : "";
  const stateAttrs = stateId ? ` data-state-id="${stateId}"` : "";
  const tabIndexAttr = stateId && nodeNeedsInteractiveTabIndex(node) ? ' tabindex="0"' : "";
  /** Attributes of the node's own element: class (if any), node id, variable scope, motion/state ids, style. */
  const applyRootHidden = (s: CSSProperties, hidden: boolean): CSSProperties =>
    hidden ? { ...s, display: "none" } : s;
  const own = (desktop: CSSProperties, mobileStyle: CSSProperties) => {
    const d = isExportRoot ? applyRootHidden(desktop, Boolean(node.hidden?.desktop)) : desktop;
    const m = isExportRoot ? applyRootHidden(mobileStyle, Boolean(mobile.hidden?.mobile)) : mobileStyle;
    const { classAttr, styleAttr } = attrs(
      motionId ? withoutMotionStyleProperties(d, node) : d,
      motionId ? withoutMotionStyleProperties(m, node) : m,
    );
    return `${classAttr}${idAttrs}${varScopeAttr}${motionAttrs}${stateAttrs}${tabIndexAttr}${styleAttr}`;
  };
  /** Attributes of an inner element: class (if any) and style. */
  const plain = (desktop: CSSProperties, mobileStyle: CSSProperties) => {
    const { classAttr, styleAttr } = attrs(desktop, mobileStyle);
    return `${classAttr}${styleAttr}`;
  };

  switch (node.type) {
    case "frame": {
      const tag = isExportRoot ? "section" : "div";
      const desktopCover = coverState(node);
      const mobileCover = coverState(mobile);
      const hasAnyCover = Boolean(desktopCover.src || mobileCover.src);
      const frameCss: CSSProperties = hasAnyCover
        ? { ...css, position: css.position ?? "relative", overflow: css.overflow ?? "hidden" }
        : css;
      const mobileFrameCss: CSSProperties = hasAnyCover
        ? { ...mobileCss, position: mobileCss.position ?? "relative", overflow: mobileCss.overflow ?? "hidden" }
        : mobileCss;

      const lines: string[] = [];
      lines.push(`${pad}<${tag}${own(frameCss, mobileFrameCss)}>`);

      // Cover image — uses explicit top/left/right/bottom (no inset shorthand). A cover that only one
      // breakpoint has is hidden at the other; one swapped on mobile goes in a <picture>, so the
      // browser downloads only the image it shows.
      if (desktopCover.src || mobileCover.src) {
        const coverStyle = (source: DesignNode, shown: boolean): CSSProperties => ({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: "100%",
          height: "100%",
          objectFit: source.style.coverSize || "cover",
          objectPosition: source.style.coverPosition || "center",
          zIndex: 0,
          pointerEvents: "none",
          ...(shown ? {} : { display: "none" }),
        });
        const imgAttrs = plain(coverStyle(node, Boolean(desktopCover.src)), coverStyle(mobile, Boolean(mobileCover.src)));
        const img = `<img src="${escapeHtml(desktopCover.src || mobileCover.src)}" alt=""${imgAttrs} />`;
        if (desktopCover.src && mobileCover.src && mobileCover.src !== desktopCover.src) {
          // display: contents keeps the <picture> out of the frame's layout: the <img> is still
          // placed against the frame, and no flex or grid item is added.
          const source = `<source media="(max-width: ${MOBILE_MEDIA_MAX_WIDTH}px)" srcset="${escapeHtml(srcsetUrl(mobileCover.src))}" />`;
          lines.push(`${indent(depth + 1)}<picture style="display: contents">${source}${img}</picture>`);
        } else {
          lines.push(`${indent(depth + 1)}${img}`);
        }
      }

      // Scrim
      if (desktopCover.scrim || mobileCover.scrim) {
        const scrimStyle = (source: DesignNode, shown: boolean): CSSProperties => ({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: resolveCoverScrimBackground(source.style),
          zIndex: 0,
          pointerEvents: "none",
          ...(shown ? {} : { display: "none" }),
        });
        lines.push(`${indent(depth + 1)}<div${plain(scrimStyle(node, desktopCover.scrim), scrimStyle(mobile, mobileCover.scrim))}></div>`);
      }

      // Every child sits in its own block wrapper, as on the canvas (ComposeDocumentViewV6):
      // the wrapper is the flex/grid item, so exported layout matches what the designer saw.
      // Over a cover image the wrapper also lifts the child above it.
      // A growing child's wrapper grows with it: see childWrapperStyle.
      const children = node.children ?? [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        if (child.type === "image" && !safeImageSrc(child.content?.src)) continue;
        const mobileChild = mobile.children?.[i] ?? child;
        const childHideDesktop = Boolean(child.hidden?.desktop);
        const childHideMobile = Boolean(mobileChild.hidden?.mobile);
        if (childHideDesktop && childHideMobile) continue;
        const desktopWrapper: CSSProperties = childHideDesktop
          ? { display: "none" }
          : childWrapperStyle(node, child, Boolean(desktopCover.src));
        const mobileWrapper: CSSProperties = childHideMobile
          ? { display: "none" }
          : childWrapperStyle(mobile, mobileChild, Boolean(mobileCover.src));
        lines.push(`${indent(depth + 1)}<div${plain(desktopWrapper, mobileWrapper)}>`);
        lines.push(renderNode(child, mobileChild, depth + 2, false, ctx));
        lines.push(`${indent(depth + 1)}</div>`);
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "text": {
      const lines: string[] = [];
      const href = safeLinkHref(node.content?.href);
      const textStyle = (source: DesignNode, sourceCss: CSSProperties): CSSProperties => ({
        ...sourceCss,
        margin: 0,
        ...(href ? { ...linkReset(source), display: sourceCss.display ?? "block" } : {}),
      });
      const textAttrs = own(textStyle(node, css), textStyle(mobile, mobileCss));
      const openTag = href ? `<a href="${escapeHtml(href)}"${textAttrs}>` : `<p${textAttrs}>`;
      const closeTag = href ? "</a>" : "</p>";

      lines.push(`${pad}${openTag}`);

      if (node.content?.kicker) {
        lines.push(`${indent(depth + 1)}<span style="${styleAttrValue(TEXT_KICKER_STYLE)}">${escapeHtml(node.content.kicker)}</span>`);
      }

      const richSpans = getEffectiveRichText(node.content);
      const useRichText = Boolean(richSpans);
      const hasBody = typeof node.content?.text === "string" || useRichText;
      if (hasBody) {
        const blockAttrs = plain(textBlockStyle(node), textBlockStyle(mobile));
        const innerHtml = useRichText
          ? richTextToHtml(richSpans!, escapeHtml, { disableLinks: Boolean(href) })
          : escapeHtml(node.content!.text);
        const desktopTextGrad = textGradientToCss(node.style.textGradient) as CSSProperties | null;
        const mobileTextGrad = textGradientToCss(mobile.style.textGradient) as CSSProperties | null;
        const needsStateTextGrad = Boolean(stateId) && nodeNeedsStateTextGradientSpan(node, mobile);
        const textGradDataAttr = needsStateTextGrad ? ' data-text-gradient="true"' : "";
        const bodyHtml =
          desktopTextGrad || mobileTextGrad
            ? `<span${textGradDataAttr}${plain(desktopTextGrad ?? {}, mobileTextGrad ?? {})}>${innerHtml}</span>`
            : needsStateTextGrad
              ? `<span data-text-gradient="true">${innerHtml}</span>`
              : innerHtml;
        lines.push(`${indent(depth + 1)}<span${blockAttrs}>${bodyHtml}</span>`);
      }

      if (node.content?.subtext) {
        lines.push(`${indent(depth + 1)}<span style="${styleAttrValue(TEXT_SUBTEXT_STYLE)}">${escapeHtml(node.content.subtext)}</span>`);
      }

      lines.push(`${pad}${closeTag}`);
      return lines.join("\n");
    }

    case "image": {
      const src = safeImageSrc(node.content?.src);
      if (!src) return "";
      const alt = node.content?.alt || "";
      const href = safeLinkHref(node.content?.href);

      // A block box, as on the canvas (ComposeDocumentViewV6): an inline image sits on a text
      // baseline and its line box is taller than the image. The canvas also crops by default.
      if (href) {
        // The link is the node's box, as the canvas wrapper is, so it covers the image only.
        // object-fit sits on the link with the node's class, and the image inherits it, so a
        // mobile override still reaches the image.
        const linkStyle = (sourceCss: CSSProperties): CSSProperties => ({
          ...sourceCss,
          display: "block",
          overflow: sourceCss.overflow ?? "hidden",
          objectFit: sourceCss.objectFit ?? "cover",
        });
        const innerImgStyle = (sourceCss: CSSProperties): CSSProperties => ({
          display: "block",
          width: "100%",
          height: sourceCss.height != null ? "100%" : "auto",
          objectFit: "inherit",
        });
        return `${pad}<a href="${escapeHtml(href)}"${own(linkStyle(css), linkStyle(mobileCss))}><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${plain(innerImgStyle(css), innerImgStyle(mobileCss))} /></a>`;
      }
      const imgStyle = (sourceCss: CSSProperties): CSSProperties => ({
        ...sourceCss,
        display: "block",
        objectFit: sourceCss.objectFit ?? "cover",
      });
      return `${pad}<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${own(imgStyle(css), imgStyle(mobileCss))} />`;
    }

    case "button": {
      const label = buttonLabel(node);
      const href = safeLinkHref(node.content?.href);

      // href on button → <a role="button"> (valid HTML, no button-in-anchor nesting)
      if (href) {
        const linkStyle = (source: DesignNode, sourceCss: CSSProperties): CSSProperties => ({
          ...buttonReset(source),
          ...sourceCss,
          ...linkReset(source),
          display: sourceCss.display ?? "inline-block",
        });
        return `${pad}<a href="${escapeHtml(href)}" role="button"${own(linkStyle(node, css), linkStyle(mobile, mobileCss))}>${escapeHtml(label)}</a>`;
      }
      return `${pad}<button${own({ ...buttonReset(node), ...css }, { ...buttonReset(mobile), ...mobileCss })}>${escapeHtml(label)}</button>`;
    }

    case "divider": {
      const desktopRule = dividerRuleStyle(
        node,
        typeof css.borderColor === "string" ? css.borderColor : undefined,
      );
      const mobileRule = dividerRuleStyle(
        mobile,
        typeof mobileCss.borderColor === "string" ? mobileCss.borderColor : undefined,
      );
      return `${pad}<div${own(withoutBorder(css), withoutBorder(mobileCss))}><hr${plain(desktopRule, mobileRule)} /></div>`;
    }

    case "icon": {
      const icon = resolveIcon(node.content?.iconName ?? node.content?.icon);
      const strokeWidth = iconStrokeWidthOf(node);
      const svgMarkup = svgToHtml(
        "0 0 24 24",
        icon.elements,
        {
          width: "100%",
          height: "100%",
          fill: "none",
          stroke: "currentColor",
          strokeWidth,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        },
        ' aria-hidden="true" style="display: block; width: 100%; height: 100%; flex-shrink: 0"',
      );
      const label = node.content?.label;
      const aria = label ? ` aria-label="${escapeHtml(label)}" role="img"` : ' aria-hidden="true"';
      return `${pad}<span${aria}${own(iconWrapperStyle(css, node), iconWrapperStyle(mobileCss, mobile))}>${svgMarkup}</span>`;
    }

    case "input": {
      const iType = inputTypeOf(node);
      if (iType === "toggle") {
        const checked = Boolean(node.content?.checked);
        return `${pad}<div role="switch" aria-checked="${checked}"${own(toggleTrackStyle(css, node), toggleTrackStyle(mobileCss, mobile))}><span${plain(toggleThumbStyle(node), toggleThumbStyle(mobile))}></span></div>`;
      }
      const { text: displayText, isPlaceholder } = inputDisplayText(node);
      const parts: string[] = [];
      if (iType === "search") {
        const searchIcon = resolveIcon("search");
        parts.push(
          svgToHtml(
            "0 0 24 24",
            searchIcon.elements,
            {
              width: 15,
              height: 15,
              fill: "none",
              stroke: "currentColor",
              strokeWidth: 1.75,
              strokeLinecap: "round",
              strokeLinejoin: "round",
            },
            ' aria-hidden="true" style="display: block; flex-shrink: 0; opacity: 0.55"',
          ),
        );
      }
      parts.push(`<span style="${styleAttrValue(inputTextSpanStyle(isPlaceholder))}">${escapeHtml(displayText)}</span>`);
      if (iType === "select") {
        const chevron = resolveIcon("chevron-down");
        parts.push(
          svgToHtml(
            "0 0 24 24",
            chevron.elements,
            {
              width: 15,
              height: 15,
              fill: "none",
              stroke: "currentColor",
              strokeWidth: 1.75,
              strokeLinecap: "round",
              strokeLinejoin: "round",
            },
            ' aria-hidden="true" style="display: block; flex-shrink: 0; opacity: 0.55"',
          ),
        );
      }
      return `${pad}<div${own(inputShellStyle(css, node), inputShellStyle(mobileCss, mobile))}>${parts.join("")}</div>`;
    }

    case "svg": {
      let viewBox = sanitizeSvgViewBox(node.content?.svgViewBox);
      let elements = sanitizeSvgElements(node.content?.svgElements);
      if (elements.length === 0 && node.content?.svgMarkup) {
        const parsed = parseSafeSvgMarkup(node.content.svgMarkup);
        viewBox = node.content.svgViewBox ? sanitizeSvgViewBox(node.content.svgViewBox, parsed.viewBox) : parsed.viewBox;
        elements = parsed.elements;
      }
      const svgMarkup = svgToHtml(
        viewBox,
        elements,
        {
          width: "100%",
          height: "100%",
          fill: "none",
          stroke: "currentColor",
          preserveAspectRatio: "xMidYMid meet",
        },
        ' style="display: block; width: 100%; height: 100%"',
      );
      return `${pad}<div${own(svgWrapperStyle(css), svgWrapperStyle(mobileCss))}>${svgMarkup}</div>`;
    }

    default:
      return `${pad}<!-- unknown node type -->`;
  }
}

// ── Public API ─────────────────────────────────────────────────────────────

export type DesignNodeToHTMLOptions = {
  /** Caller passes the export root; scope is informational for future root-tag tweaks. */
  scope?: "selection" | "full";
  /** Fragment: no doctype (default). Document: wrap in HTML5 shell with viewport meta. */
  outputMode?: "fragment" | "document";
  /** Emit `data-node-id` on every node element so a renderer can measure per-node boxes. */
  nodeIdAttributes?: boolean;
  /** Live design variable store for resolving tokenBindings and emitting CSS mode blocks. */
  variableStore?: DesignVariableStore | null;
};

/** @deprecated Use DesignNodeToHTMLOptions */
export type ExportHTMLOptions = DesignNodeToHTMLOptions;

/** Text without its own fontFamily renders in this, as on the canvas and in the renderer. */
const EXPORT_BASE_FONT = "Geist";

function wrapHtmlDocument(
  fragment: string,
  fontLinkTags: string,
  includeSymbolFallback: boolean,
): string {
  const fontLinks = fontLinkTags ? `\n${fontLinkTags}` : "";
  const symbolStack = includeSymbolFallback ? `, ${SYMBOL_FALLBACK_STACK}` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Export</title>${fontLinks}
<style>
  html, body { margin: 0; padding: 0; }
  body { font-family: "${EXPORT_BASE_FONT}"${symbolStack}, system-ui, sans-serif; }
</style>
</head>
<body>
${fragment}
</body>
</html>`;
}

/**
 * Convert a DesignNode tree to clean HTML with inline styles.
 * Default returns a fragment (no `<!DOCTYPE>`); set `outputMode: "document"` for a full HTML page.
 */
export function designNodeToHTML(
  node: DesignNode,
  options?: DesignNodeToHTMLOptions,
): string {
  // The passed node is always the export root
  const outputMode = options?.outputMode ?? "fragment";
  const motionScope = exportMotionScope(node);
  const mobileTree = resolveBreakpointTree(node, "mobile");
  const variableStore = options?.variableStore;
  const rawVariableCss =
    variableStore && treeUsesTokenBindings(node)
      ? buildVariableCssBlocks(variableStore).trim()
      : "";
  const hasScopedFragmentVars = outputMode === "fragment" && Boolean(rawVariableCss);

  const hasStates = treeHasInteractionStates(node);
  let stateScope: string | undefined;
  if (hasStates) {
    const probeStateCss = collectTreeStateCss(node, {
      variableStore: variableStore ?? undefined,
      editorCanvas: false,
    }).css;
    if (probeStateCss) {
      stateScope = exportToken(probeStateCss);
    }
  }

  const renderWith = (token: string, variableScope?: string) => {
    const responsive = createResponsiveRules(token);
    const body = renderNode(node, mobileTree, 0, true, {
      responsive,
      nodeIdAttributes: options?.nodeIdAttributes ?? false,
      motionScope,
      stateScope,
      variableStore,
      variableScope,
    });
    return { responsive, body };
  };
  // Render once without a token, hash the root id, variables (if any), rules and markup, then
  // render again with class / data-vars tokens that carry that hash.
  const draft = renderWith("");
  const needsToken = draft.responsive.rules.length > 0 || hasScopedFragmentVars;
  let token = "";
  let variableScope: string | undefined;
  let responsive = draft.responsive;
  let body = draft.body;
  if (needsToken) {
    const hashInput = rawVariableCss
      ? `${String(node.id ?? "")}\n${rawVariableCss}\n${draft.responsive.rules.join("\n")}\n${draft.body}`
      : `${String(node.id ?? "")}\n${draft.responsive.rules.join("\n")}\n${draft.body}`;
    token = exportToken(hashInput);
    variableScope = hasScopedFragmentVars ? token : undefined;
    const finalRender = renderWith(draft.responsive.rules.length > 0 ? token : "", variableScope);
    responsive = finalRender.responsive;
    body = finalRender.body;
  }
  let html = body;

  const motionCss = motionScope
    ? collectTreeMotionCss(node, {
        scopePrefix: `sos-${motionScope}`,
        selectorForNode: (nodeId) => `[data-motion-id="${scopedMotionExportId(motionScope, nodeId)}"]`,
      }).css
    : "";

  const stateCss = stateScope
    ? collectTreeStateCss(node, {
        selectorForNode: (nodeId) => `[data-state-id="${scopedMotionExportId(stateScope, nodeId)}"]`,
        variableStore: variableStore ?? undefined,
        editorCanvas: false,
      }).css
    : "";

  const variableCss =
    hasScopedFragmentVars && variableStore && variableScope
      ? buildVariableCssBlocks(variableStore, {
          rootSelector: `[data-vars="${variableScope}"]`,
        }).trim()
      : rawVariableCss;

  // Prepend variable CSS blocks, mobile responsive rules, native motion CSS, and interaction-state CSS inside a single <style> block
  const styleParts: string[] = [];
  if (variableCss) {
    styleParts.push(
      variableCss
        .split("\n")
        .map((line) => (line ? `  ${line}` : ""))
        .join("\n"),
    );
  }
  if (responsive.rules.length > 0) {
    styleParts.push(
      [
        `  @media (max-width: ${MOBILE_MEDIA_MAX_WIDTH}px) {`,
        ...responsive.rules.map((rule) => `    ${rule}`),
        "  }",
      ].join("\n"),
    );
  }
  if (motionCss) {
    styleParts.push(
      motionCss
        .split("\n")
        .map((line) => (line ? `  ${line}` : ""))
        .join("\n"),
    );
  }
  if (stateCss) {
    styleParts.push(
      stateCss
        .split("\n")
        .map((line) => (line ? `  ${line}` : ""))
        .join("\n"),
    );
  }
  if (styleParts.length > 0) {
    html = `<style>\n${styleParts.join("\n")}\n</style>\n${html}`;
  }

  if (outputMode === "document") {
    return wrapHtmlDocument(
      html,
      designFontLinkTags(node, [EXPORT_BASE_FONT]),
      treeUsesUnicodeSymbols(node),
    );
  }

  return html;
}
