// lib/canvas/design-node-to-html.ts
// Pure conversion: DesignNode tree → clean HTML string with inline styles.

import type { DesignNode, DesignNodeStyle } from "./design-node";
import { designStyleToCSS } from "./design-style-to-css";
import { BREAKPOINT_WIDTHS } from "./compose";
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
  textBlockStyle,
  withoutBorder,
} from "./node-content-style";
import { safeClassToken, safeImageSrc, safeLinkHref } from "../security/safe-url";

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

// ── Responsive override collection ─────────────────────────────────────────
// Walks tree in depth-first order (deterministic), emits one rule per node ID.
// Deduplication: each node.id can only appear once (IDs are unique in the tree).

type OverrideRule = { className: string; css: string };

function collectOverrides(node: DesignNode, rules: OverrideRule[]): void {
  const mobileOverrides = node.responsiveOverrides?.mobile;
  if (mobileOverrides && Object.keys(mobileOverrides).length > 0) {
    const overrideCss = designStyleToCSS(mobileOverrides as DesignNodeStyle);
    const serialized = serializeInlineStyle(overrideCss);
    if (serialized) {
      rules.push({ className: `dn-${safeClassToken(node.id)}`, css: serialized });
    }
  }
  // Recurse children in order — guarantees tree-order emission
  node.children?.forEach((child) => collectOverrides(child, rules));
}

// ── Light color detection (matches renderer logic) ─────────────────────────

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

// ── Tree-to-HTML walk ──────────────────────────────────────────────────────

type RenderContext = {
  hasOverrides: (id: string) => boolean;
  nodeIdAttributes: boolean;
};

const SYMBOL_FALLBACK_STACK = SYMBOL_FALLBACK_FAMILIES.map((f) => `"${f}"`).join(", ");

function nodeUsesUnicodeSymbols(node: DesignNode): boolean {
  if (node.type !== "text" && node.type !== "button") return false;
  const c = node.content;
  return Boolean(
    c &&
      (textUsesUnicodeSymbols(c.text) ||
        textUsesUnicodeSymbols(c.label) ||
        textUsesUnicodeSymbols(c.kicker) ||
        textUsesUnicodeSymbols(c.subtext)),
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

function renderNode(
  node: DesignNode,
  depth: number,
  isExportRoot: boolean,
  ctx: RenderContext,
): string {
  const pad = indent(depth);
  // Same box model as the canvas: padding and borders sit inside the designed width.
  const css: CSSProperties = withSymbolFontFallback(
    { ...designStyleToCSS(node.style), boxSizing: "border-box" },
    node,
  );
  const styleStr = serializeInlineStyle(css);
  const classAttr =
    (ctx.hasOverrides(node.id) ? ` class="dn-${safeClassToken(node.id)}"` : "") +
    (ctx.nodeIdAttributes ? ` data-node-id="${escapeHtml(node.id)}" data-node-type="${escapeHtml(node.type)}"` : "");
  const styleAttr = styleStr ? ` style="${escapeHtml(styleStr)}"` : "";

  switch (node.type) {
    case "frame": {
      const tag = isExportRoot ? "section" : "div";
      const coverSrc = safeImageSrc(node.style.coverImage);
      const hasCover = Boolean(coverSrc);
      const needsScrim = hasCover && (
        node.style.scrimEnabled !== undefined
          ? node.style.scrimEnabled
          : isLightColor(node.style.foreground)
      );

      // Ensure positioned containing block for cover image
      // designStyleToCSS() always sets position, but guard against edge cases
      let finalStyleAttr = styleAttr;
      if (hasCover && !styleStr.includes("position:")) {
        const fixedCss = { ...css, position: "relative" as const };
        const fixedStyleStr = serializeInlineStyle(fixedCss);
        finalStyleAttr = fixedStyleStr ? ` style="${escapeHtml(fixedStyleStr)}"` : "";
      }

      const lines: string[] = [];
      lines.push(`${pad}<${tag}${classAttr}${finalStyleAttr}>`);

      // Cover image — uses explicit top/left/right/bottom (no inset shorthand)
      if (hasCover) {
        const coverStyle = serializeInlineStyle({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: "100%",
          height: "100%",
          objectFit: node.style.coverSize || "cover",
          objectPosition: node.style.coverPosition || "center",
          zIndex: 0,
          pointerEvents: "none",
        });
        lines.push(`${indent(depth + 1)}<img src="${escapeHtml(coverSrc)}" alt="" style="${escapeHtml(coverStyle)}" />`);
      }

      // Scrim
      if (needsScrim) {
        const scrimStyle = serializeInlineStyle({
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: "linear-gradient(to bottom, rgba(0,0,0,0.1) 0%, rgba(0,0,0,0.45) 100%)",
          zIndex: 0,
          pointerEvents: "none",
        });
        lines.push(`${indent(depth + 1)}<div style="${escapeHtml(scrimStyle)}"></div>`);
      }

      // Every child sits in its own block wrapper, as on the canvas (ComposeDocumentViewV6):
      // the wrapper is the flex/grid item, so exported layout matches what the designer saw.
      // Over a cover image the wrapper also lifts the child above it.
      // A growing child's wrapper grows with it: see childWrapperStyle.
      for (const child of node.children ?? []) {
        const wrapperStyle = serializeInlineStyle(childWrapperStyle(node, child, hasCover));
        const childWrapper = wrapperStyle ? `<div style="${escapeHtml(wrapperStyle)}">` : "<div>";
        lines.push(`${indent(depth + 1)}${childWrapper}`);
        lines.push(renderNode(child, depth + 2, false, ctx));
        lines.push(`${indent(depth + 1)}</div>`);
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "text": {
      const lines: string[] = [];
      const href = safeLinkHref(node.content?.href);
      const textStyleAttr = ` style="${escapeHtml(serializeInlineStyle({ ...css, margin: 0, ...(href ? { ...linkReset(node), display: css.display ?? "block" } : {}) }))}"`;
      const openTag = href
        ? `<a href="${escapeHtml(href)}"${classAttr}${textStyleAttr}>`
        : `<p${classAttr}${textStyleAttr}>`;
      const closeTag = href ? "</a>" : "</p>";

      lines.push(`${pad}${openTag}`);

      if (node.content?.kicker) {
        lines.push(`${indent(depth + 1)}<span style="${styleAttrValue(TEXT_KICKER_STYLE)}">${escapeHtml(node.content.kicker)}</span>`);
      }

      if (typeof node.content?.text === "string") {
        lines.push(`${indent(depth + 1)}<span style="${styleAttrValue(textBlockStyle(node))}">${escapeHtml(node.content.text)}</span>`);
      }

      if (node.content?.subtext) {
        lines.push(`${indent(depth + 1)}<span style="${styleAttrValue(TEXT_SUBTEXT_STYLE)}">${escapeHtml(node.content.subtext)}</span>`);
      }

      lines.push(`${pad}${closeTag}`);
      return lines.join("\n");
    }

    case "image": {
      const src = safeImageSrc(node.content?.src);
      const alt = node.content?.alt || "";
      const href = safeLinkHref(node.content?.href);

      // A block box, as on the canvas (ComposeDocumentViewV6): an inline image sits on a text
      // baseline and its line box is taller than the image. The canvas also crops by default.
      // Inline, the default also beats a mobile object-fit override, as any inline style beats
      // the override rules (G-14, plan 025).
      const objectFit = css.objectFit ?? "cover";
      if (href) {
        // The link is the node's box, as the canvas wrapper is, so it covers the image only.
        // object-fit sits on the link with the node's class, and the image inherits it, so a
        // mobile override still reaches the image.
        const linkStyle = serializeInlineStyle({ ...css, display: "block", overflow: css.overflow ?? "hidden", objectFit });
        // 100% also when only a mobile height is set: against the link's auto height on desktop
        // it resolves to auto, and on mobile it fills the override's height.
        const hasHeight = css.height != null || node.responsiveOverrides?.mobile?.height != null;
        const innerStyle = styleAttrValue({ display: "block", width: "100%", height: hasHeight ? "100%" : "auto", objectFit: "inherit" });
        return `${pad}<a href="${escapeHtml(href)}"${classAttr} style="${escapeHtml(linkStyle)}"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" style="${innerStyle}" /></a>`;
      }
      const imgStyle = serializeInlineStyle({ ...css, display: "block", objectFit });
      return `${pad}<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${classAttr} style="${escapeHtml(imgStyle)}" />`;
    }

    case "button": {
      const label = buttonLabel(node);
      const href = safeLinkHref(node.content?.href);

      // href on button → <a role="button"> (valid HTML, no button-in-anchor nesting)
      if (href) {
        const linkStyle = serializeInlineStyle({ ...buttonReset(node), ...css, ...linkReset(node), display: css.display ?? "inline-block" });
        return `${pad}<a href="${escapeHtml(href)}" role="button"${classAttr} style="${escapeHtml(linkStyle)}">${escapeHtml(label)}</a>`;
      }
      const buttonStyle = serializeInlineStyle({ ...buttonReset(node), ...css });
      return `${pad}<button${classAttr} style="${escapeHtml(buttonStyle)}">${escapeHtml(label)}</button>`;
    }

    case "divider": {
      const wrapperStyle = serializeInlineStyle(withoutBorder(css));
      const ruleStyle = serializeInlineStyle(dividerRuleStyle(node));
      return `${pad}<div${classAttr}${wrapperStyle ? ` style="${escapeHtml(wrapperStyle)}"` : ""}><hr style="${escapeHtml(ruleStyle)}" /></div>`;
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
  // Collect responsive override rules (depth-first, tree order, one per node)
  const overrideRules: OverrideRule[] = [];
  collectOverrides(node, overrideRules);

  const overrideIds = new Set(overrideRules.map((r) => r.className.replace("dn-", "")));
  const hasOverrides = (id: string) => overrideIds.has(safeClassToken(id));

  // The passed node is always the export root
  let html = renderNode(node, 0, true, { hasOverrides, nodeIdAttributes: options?.nodeIdAttributes ?? false });

  // Prepend responsive style block if any overrides exist
  if (overrideRules.length > 0) {
    const styleLines = [
      "<style>",
      `  @media (max-width: ${BREAKPOINT_WIDTHS.mobile}px) {`,
      ...overrideRules.map((r) => `    .${r.className} { ${r.css.replace(/[<>{}]/g, "")} }`),
      "  }",
      "</style>",
      "",
    ];
    html = styleLines.join("\n") + html;
  }

  const outputMode = options?.outputMode ?? "fragment";
  if (outputMode === "document") {
    return wrapHtmlDocument(
      html,
      designFontLinkTags(node, [EXPORT_BASE_FONT]),
      treeUsesUnicodeSymbols(node),
    );
  }

  return html;
}
