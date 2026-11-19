/** One visible element, as the browser measured it. */
export type PageElement = {
  /** Path from body, e.g. `body>div>main>section:nth-of-type(2)>h2`. Matches exactly one element. */
  key: string;
  /** Artboards only: the DesignNode this element belongs to. */
  nodeId?: string;
  tag: string;
  box: { x: number; y: number; width: number; height: number };
  /** Characters of text directly inside this element (not in children), and the first 40. */
  textLength: number;
  text?: string;
  /** True when the element is, or is inside, an h1, h2 or h3. */
  inHeading: boolean;
  /** Text colour as `rgba(r, g, b, a)`. Present when textLength > 0. */
  color?: string;
  /** The element's own background colour as `rgba(r, g, b, a)`, when its alpha is above 0. */
  fill?: string;
  /** True when the fill has alpha below 1, or the element has a background image or gradient. */
  fillUndecided: boolean;
  /** First family in the computed font-family, without quotes, at most 60 characters. */
  fontFamily: string;
  /** True when the page declares this family with @font-face and no face of it loaded. */
  fontFailed: boolean;
  fontSize: number;
  /** Top-left radius in px; 999 when it is at least half the shorter side. */
  radius: number;
  hasBorder: boolean;
  hasShadow: boolean;
  isImage: boolean;
};

export type PageSection = {
  key: string;
  nodeId?: string;
  box: PageElement["box"];
  /** Space above the first content and below the last content inside the section, in px. */
  spaceAbove: number;
  spaceBelow: number;
};

export type PageFacts = {
  viewport: { width: number };
  document: { width: number; height: number };
  /** Box of the root element. */
  root: PageElement["box"];
  /**
   * HTML only: when the root has no opaque fill of its own, the first opaque background
   * among its ancestors (body, html), as `rgba(...)`. Scored as a fill over the root box.
   */
  backdrop?: string;
  elements: PageElement[];
  sections: PageSection[];
  /** True when more than MAX_ELEMENTS were visible. */
  truncated: boolean;
};

export type TasteTargets = {
  palette: string[];
  headingFont: string | null;
  bodyFont: string | null;
  sectionPadding: { min: number; max: number };
  radius: { min: number; max: number };
  /** True when the taste asks for no shadows. */
  noShadow: boolean;
};

export type TasteDimension = "palette" | "typography" | "spacing" | "shape";

export type TasteFix =
  | { kind: "css"; selector: string; declarations: Record<string, string> }
  | { kind: "patch_node"; nodeId: string; style: Record<string, unknown> };

export type TasteIssue = {
  /** Stable for the same page: `${rule}:${detail}`. */
  id: string;
  dimension: TasteDimension;
  /** One plain sentence. */
  message: string;
  measured: string;
  expected: string;
  /** How many elements, and the first five. */
  count: number;
  elements: Array<{ key: string; nodeId?: string; text?: string }>;
  /** At most one fix per listed element. */
  fixes: TasteFix[];
};

export type TasteCheckResult = {
  resultVersion: 1;
  verdict: "on-taste" | "close" | "off-taste";
  /** One per area, in the order palette, typography, spacing, shape. No numeric grade. */
  readings: Array<{
    id: TasteDimension;
    state: "match" | "near" | "off" | "skipped";
    /** One plain sentence of fact, e.g. "71% of filled area and all text use your palette." */
    reading: string;
  }>;
  issues: TasteIssue[];
  moreIssues: number;
  /** Artboards only: findings from validateDesignNodeTaste that name no element. */
  structure: Array<{ severity: "hard" | "soft"; message: string }>;
  /** HTML only: widths where the page scrolls sideways. */
  responsive: Array<{ width: number; overflowPx: number; element?: string }>;
  notChecked: string[];
  targets: TasteTargets;
  widths: number[];
  compared?: { resolved: string[]; remaining: string[]; added: string[] };
};

/** A refusal whose message is safe to show: it never contains page text. */
export class TasteCheckRefusal extends Error {}
