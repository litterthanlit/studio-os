// lib/canvas/design-node-to-html.ts
// Pure conversion: DesignNode tree → clean HTML string with inline styles.

import type { DesignNode } from "./design-node";
import { hashString } from "./canvas-content-hash";
import { designStyleToCSS } from "./design-style-to-css";
import { BREAKPOINT_WIDTHS } from "./compose";
import type { CSSProperties } from "react";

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
  "font-weight", "order", "aspect-ratio",
]);

function camelToKebab(str: string): string {
  return str.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/**
 * Convert React CSSProperties to an HTML inline style string.
 * Handles kebab-case conversion, px unit normalization, and value filtering.
 */
export function serializeInlineStyle(css: CSSProperties, important = false): string {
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

    parts.push(`${kebab}: ${serialized}${important ? " !important" : ""}`);
  }

  return parts.join("; ");
}

// ── Element mapping helpers ────────────────────────────────────────────────

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function indent(depth: number): string {
  return "  ".repeat(depth);
}

// ── Responsive override collection ─────────────────────────────────────────
/** HTML and TSX both use inline desktop styles, so only the mobile differences
 * need priority. Derive CSS from the full style to preserve inherited settings
 * such as display:grid when just the grid template changes. */
export function createResponsiveStyles() {
  const rules = new Map<string, string>();

  function classFor(node: DesignNode, desktop: CSSProperties): string {
    const overrides = node.responsiveOverrides?.mobile;
    if (!overrides) return "";
    const mobile = designStyleToCSS({
      ...node.style,
      ...overrides,
      padding: { ...node.style.padding, ...overrides.padding },
    });
    // Reset properties removed by the change, e.g. offsets on a formerly absolute frame.
    const changes = Object.fromEntries([
      ...Object.keys(desktop).filter((key) => !(key in mobile)).map((key) => [key, "unset"]),
      ...Object.entries(mobile).filter(([key, value]) => desktop[key as keyof CSSProperties] !== value),
    ]);
    const css = serializeInlineStyle(changes, true).replace(/</g, "\\3c ");
    if (!css) return "";
    // Reuse identical rules without putting node IDs (including instance "::" IDs) in selectors.
    const className = `dn-${hashString(css)}`;
    rules.set(className, css);
    return className;
  }

  function toCSS(): string {
    if (!rules.size) return "";
    return [
      `@media (max-width: ${BREAKPOINT_WIDTHS.mobile}px) {`,
      ...Array.from(rules, ([name, css]) => `  .${name} { ${css} }`),
      "}",
    ].join("\n");
  }

  return { classFor, toCSS };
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

// ── Tree-to-HTML walk ──────────────────────────────────────────────────────

function renderNode(
  node: DesignNode,
  depth: number,
  isExportRoot: boolean,
  responsive: ReturnType<typeof createResponsiveStyles>,
): string {
  const pad = indent(depth);
  const css = designStyleToCSS(node.style);
  const styleStr = serializeInlineStyle(css);
  const className = responsive.classFor(node, css);
  const classAttr = className ? ` class="${className}"` : "";
  const styleAttr = styleStr ? ` style="${escapeHtml(styleStr)}"` : "";

  switch (node.type) {
    case "frame": {
      const tag = isExportRoot ? "section" : "div";
      const hasCover = Boolean(node.style.coverImage);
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
        lines.push(`${indent(depth + 1)}<img src="${escapeHtml(node.style.coverImage!)}" alt="" style="${escapeHtml(coverStyle)}" />`);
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
        lines.push(`${indent(depth + 1)}<div style="${scrimStyle}"></div>`);
      }

      // Children — wrap in relative div when cover image present
      if (hasCover && node.children?.length) {
        const wrapStyle = serializeInlineStyle({ position: "relative", zIndex: 1 });
        lines.push(`${indent(depth + 1)}<div style="${wrapStyle}">`);
        for (const child of node.children) {
          lines.push(renderNode(child, depth + 2, false, responsive));
        }
        lines.push(`${indent(depth + 1)}</div>`);
      } else {
        for (const child of node.children ?? []) {
          lines.push(renderNode(child, depth + 1, false, responsive));
        }
      }

      lines.push(`${pad}</${tag}>`);
      return lines.join("\n");
    }

    case "text": {
      const lines: string[] = [];
      const href = node.content?.href;
      const openTag = href
        ? `<a href="${escapeHtml(href)}"${classAttr}${styleAttr}>`
        : `<p${classAttr}${styleAttr}>`;
      const closeTag = href ? "</a>" : "</p>";

      lines.push(`${pad}${openTag}`);

      if (node.content?.kicker) {
        const kickerStyle = serializeInlineStyle({
          display: "block",
          fontSize: 11,
          textTransform: "uppercase" as CSSProperties["textTransform"],
          letterSpacing: "0.05em",
          opacity: 0.5,
          marginBottom: 8,
        });
        lines.push(`${indent(depth + 1)}<span style="${kickerStyle}">${escapeHtml(node.content.kicker)}</span>`);
      }

      if (node.content?.text) {
        lines.push(`${indent(depth + 1)}${escapeHtml(node.content.text)}`);
      }

      if (node.content?.subtext) {
        const subtextStyle = serializeInlineStyle({
          display: "block",
          fontSize: "0.85em",
          opacity: 0.7,
          marginTop: 8,
        });
        lines.push(`${indent(depth + 1)}<span style="${subtextStyle}">${escapeHtml(node.content.subtext)}</span>`);
      }

      lines.push(`${pad}${closeTag}`);
      return lines.join("\n");
    }

    case "image": {
      const src = node.content?.src || "";
      const alt = node.content?.alt || "";
      const href = node.content?.href;

      const imgTag = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${classAttr}${styleAttr} />`;

      if (href) {
        return `${pad}<a href="${escapeHtml(href)}">${imgTag}</a>`;
      }
      return `${pad}${imgTag}`;
    }

    case "button": {
      const label = node.content?.label || node.content?.text || "";
      const href = node.content?.href;

      // href on button → <a role="button"> (valid HTML, no button-in-anchor nesting)
      if (href) {
        return `${pad}<a href="${escapeHtml(href)}" role="button"${classAttr}${styleAttr}>${escapeHtml(label)}</a>`;
      }
      return `${pad}<button${classAttr}${styleAttr}>${escapeHtml(label)}</button>`;
    }

    case "divider": {
      const hrCss = designStyleToCSS(node.style);
      const hrStyle = serializeInlineStyle({
        border: "none",
        borderTop: `${hrCss.borderWidth || 1}px solid ${hrCss.borderColor || "rgba(0,0,0,0.1)"}`,
        width: "100%",
        margin: "0",
      });
      return `${pad}<hr${classAttr} style="${escapeHtml(hrStyle)}" />`;
    }

    default:
      return `${pad}<!-- unknown node type: ${node.type} -->`;
  }
}

// ── Public API ─────────────────────────────────────────────────────────────

export type DesignNodeToHTMLOptions = {
  /** Caller passes the export root; scope is informational for future root-tag tweaks. */
  scope?: "selection" | "full";
  /** Fragment: no doctype (default). Document: wrap in HTML5 shell with viewport meta. */
  outputMode?: "fragment" | "document";
};

/** @deprecated Use DesignNodeToHTMLOptions */
export type ExportHTMLOptions = DesignNodeToHTMLOptions;

function wrapHtmlDocument(fragment: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Export</title>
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
  const responsive = createResponsiveStyles();
  const body = renderNode(node, 0, true, responsive);
  const css = responsive.toCSS();
  const html = css ? `<style>\n${css}\n</style>\n${body}` : body;

  const outputMode = options?.outputMode ?? "fragment";
  if (outputMode === "document") {
    return wrapHtmlDocument(html);
  }

  return html;
}
