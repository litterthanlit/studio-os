import type { DesignNode } from "@/lib/canvas/design-node";

export type RenderViewport = {
  width: number;
  /** Initial viewport height; full-page captures grow to the document height. */
  height: number;
  deviceScaleFactor: number;
};

/** CSS pixels, relative to the top-left of the document. */
export type NodeBox = { x: number; y: number; width: number; height: number };

/** What the browser measured for one DesignNode (`data-node-id` element). */
export type RenderedNode = {
  id: string;
  type: DesignNode["type"];
  box: NodeBox;
  /** Content wider/taller than the element's own box, in px (scroll size − client size). */
  overflowX: number;
  overflowY: number;
  /** Computed text color as `rgba(r, g, b, a)`. */
  color: string;
  /** First opaque background behind the element (its own or an ancestor's), `rgba(…)`. */
  backgroundColor: string;
  /** True when an image (cover or <img>) sits behind the text, so contrast is not decidable from colors. */
  overImage: boolean;
  fontSize: number;
  fontWeight: number;
  /** Rendered text length; 0 for nodes without text. */
  textLength: number;
};

export type FontCheck = { family: string; loaded: boolean };

export type RenderResult = {
  /** `${treeHash}:${width}x${height}@${deviceScaleFactor}`. */
  cacheKey: string;
  treeHash: string;
  viewport: RenderViewport;
  /** Full-page PNG as a data URL. */
  png: string;
  document: { width: number; height: number };
  nodes: Record<string, RenderedNode>;
  fonts: FontCheck[];
  ms: number;
};
