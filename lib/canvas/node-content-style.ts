// How text and button content renders, shared by the canvas (ComposeDocumentViewV6) and the
// HTML export / server renderer (design-node-to-html), so what the designer sees is what the
// checks, the judge and the published page see.
import type { CSSProperties } from "react";
import type { DesignNode } from "./design-node";

const DEFAULT_TEXT_LINE_HEIGHT = 1.4;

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
export function dividerRuleStyle(node: DesignNode): CSSProperties {
  return {
    border: "none",
    borderTop: `${node.style.borderWidth ?? 1}px solid ${node.style.borderColor || "rgba(0,0,0,0.1)"}`,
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
