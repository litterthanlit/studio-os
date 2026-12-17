/* eslint-disable @typescript-eslint/no-explicit-any -- the converter runs in the page on DOM values, as the spike's did */
/**
 * HTML -> DesignNode converter (plan 030, from the plan 023 spike's `extract-in-page.txt`).
 *
 * `extractDesignTree` runs INSIDE the page, with page JavaScript off, through `page.evaluate`.
 * Puppeteer serialises the function; the root selector is passed as an evaluate ARGUMENT and
 * never put into evaluated source (`evaluateAtRoot`). It must not call anything outside its own
 * body.
 *
 * Behaviour and limits are the spike's (1,500 elements under the root, depth 40, 5,000
 * characters per text node). Additions: losses are structured (`ImportLoss`), `flex-grow` and
 * `auto-margin` are reported, and a root with no frame child gets its children wrapped in one
 * frame (a note, not a loss).
 */
import type { Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";

export type LossBox = { x: number; y: number; width: number; height: number };

export type ImportLoss = {
  /** "one-sided-border", "inline-style", "svg", "form-field", "table", "pseudo-element", "flex-grow",
   * "auto-margin", "blocked-resource", "validator-rewrite", "body-style", "script", ... */
  kind: string;
  /** Tag, id or class, and the first 40 characters of text. */
  element: string;
  /** What was dropped, in plain words. */
  detail: string;
  /** Root coordinates (the converter returns page coordinates; `import-html.ts` moves them). */
  box: LossBox | null;
  /** Which authoring rule (1 to 10) would have avoided it. */
  rule: number | null;
};

/**
 * A loss as the pipeline tracks it: `node` is the converted node a layout loss (flex-grow,
 * auto-margin, list-marker, a container's validator-rewrite) belongs to, and `key` the style key
 * a validator-rewrite names. `import-html.ts` uses both to explain only the nodes that actually
 * moved, and strips them from results.
 */
export type TrackedLoss = ImportLoss & { node?: string; key?: string };

/** Page box of an element, as the converter measures it. */
export type PageBox = { x: number; y: number; w: number; h: number };

export type ExtractStats = {
  nodes: number;
  maxDepth: number;
  wrappers: number;
  unequalGaps: number;
  richText: number;
  /** Text and button node ids that carry an `inline-style` loss: left out of box agreement. */
  richTextNodes: string[];
  inventedSizes: number;
  inventedPadding: number;
  inventedNotes: string[];
};

export type ExtractResult =
  | { error: string }
  | {
      tree: DesignNode;
      stats: ExtractStats;
      /** Page coordinates of every converted node, by node id. */
      boxes: Record<string, PageBox>;
      /** Page coordinates in each box; moved to root coordinates by the caller. */
      losses: TrackedLoss[];
      notes: string[];
      /** Image node id -> its `<img>` decoded (`naturalWidth > 0`). */
      imageLoaded: Record<string, boolean>;
    };

/** Reasons the converter gives; the selector one is checked by callers. */
export const INVALID_ROOT_SELECTOR = "invalid rootSelector";

/** Transpilers may wrap named functions in a `__name` helper: give the page a no-op one first. */
const NAME_SHIM = "globalThis.__name = globalThis.__name || ((fn) => fn); undefined";

/** Optional limits & live-page primitive flags passed into `extractDesignTree`. */
export type ExtractLimits = {
  maxElements?: number;
  maxDepth?: number;
  /** Convert inline `<svg>` to `svg` nodes and `<input>`/`<textarea>`/`<select>` to `input` nodes, and keep absolute children on any parent. */
  convertLivePrimitives?: boolean;
  /** One still of the viewport-sized foreground canvas on a live page. */
  canvasSnapshot?: string | null;
};

/**
 * Runs `fn(selector)` in the page. The selector travels as an evaluate argument, so a caller's
 * string never becomes code in the render page.
 */
export async function evaluateAtRoot<T>(page: Page, fn: (selector: string) => T, selector: string): Promise<T> {
  await page.evaluate(NAME_SHIM);
  return (await page.evaluate(fn as (selector: string) => unknown, selector)) as T;
}

/**
 * Runs `fn(selector, limits)` in the page. Both arguments travel as evaluate parameters, so caller
 * values never become code in the render page.
 */
export async function evaluateAtRootWithLimits<T>(
  page: Page,
  fn: (selector: string, limits?: ExtractLimits) => T,
  selector: string,
  limits?: ExtractLimits,
): Promise<T> {
  await page.evaluate(NAME_SHIM);
  return (await page.evaluate(
    fn as (selector: string, limits?: ExtractLimits) => unknown,
    selector,
    limits,
  )) as T;
}

/** The root's page box, or an error when the selector is invalid or matches nothing. Runs in the page. */
export function measureRootInPage(rootSelector: string): { error: string } | { x: number; y: number; width: number; height: number } {
  let root: Element | null = null;
  try {
    root = document.querySelector(rootSelector);
  } catch {
    return { error: "invalid rootSelector" };
  }
  if (!root) return { error: "invalid rootSelector" };
  const r = root.getBoundingClientRect();
  return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
}

/** The converter. Runs in the page; see the file comment. */
export function extractDesignTree(rootSelector: string, limits?: ExtractLimits): ExtractResult {
  if (typeof rootSelector !== "string" || !rootSelector.trim()) {
    return { error: "invalid rootSelector" };
  }
  let root: Element | null = null;
  try {
    root = document.querySelector(rootSelector);
  } catch {
    return { error: "invalid rootSelector" };
  }
  if (!root) return { error: "invalid rootSelector" };

  // ── Limits ──
  const MAX_ELEMENTS = typeof limits?.maxElements === "number" && limits.maxElements > 0 ? limits.maxElements : 1500;
  const MAX_DEPTH = typeof limits?.maxDepth === "number" && limits.maxDepth > 0 ? limits.maxDepth : 40;
  const convertLivePrimitives = Boolean(limits?.convertLivePrimitives);
  const MAX_TEXT = 5000;
  const all = root.querySelectorAll("*");
  if (all.length > MAX_ELEMENTS) return { error: `too many elements under the root (${all.length} > ${MAX_ELEMENTS})` };
  for (const el of Array.from(all)) {
    let depth = 1;
    for (let p: Element | null = el; p && p !== root; p = p.parentElement) depth++;
    if (depth > MAX_DEPTH) return { error: `the page is nested deeper than ${MAX_DEPTH} levels` };
  }

  let counter = 0;
  const stats: ExtractStats = {
    nodes: 0, maxDepth: 0, wrappers: 0, unequalGaps: 0, richText: 0,
    richTextNodes: [],
    inventedSizes: 0, inventedPadding: 0, inventedNotes: [],
  };
  const losses: TrackedLoss[] = [];
  const notes: string[] = [];
  const imageLoaded: Record<string, boolean> = {};
  const nid = (prefix: string) => `${prefix}-${++counter}`;
  const num = (value: any): number => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const near = (a: number, b: number, tolerance = 1) => Math.abs(a - b) <= tolerance;
  const describe = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const mark = el.id ? `#${el.id}` : el.classList.length ? `.${el.classList[0]}` : "";
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
    return `<${tag}${mark}>${text ? ` "${text}"` : ""}`;
  };
  /** The loss entry's element: tag, id or class, and the first 40 characters of text. */
  const label = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const mark = el.id ? `#${el.id}` : el.classList.length ? `.${el.classList[0]}` : "";
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `<${tag}${mark}>${text ? ` "${text}"` : ""}`;
  };
  const rect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height, r: r.right + window.scrollX, b: r.bottom + window.scrollY };
  };
  /** One loss entry; every converter loss names an element, so every one has that element's box. */
  const drop = (kind: string, detail: string, el: Element, rule: number | null, node?: string) => {
    const r = rect(el);
    losses.push({ kind, element: label(el), detail, box: { x: r.x, y: r.y, width: r.w, height: r.h }, rule, ...(node ? { node } : {}) });
  };
  /** How much taller a column child is than it would be without flex-grow, measured by setting it briefly. */
  const grownBy = (el: HTMLElement) => {
    const before = el.getAttribute("style");
    const full = el.getBoundingClientRect().height;
    el.style.setProperty("flex-grow", "0", "important");
    const content = el.getBoundingClientRect().height;
    if (before == null) el.removeAttribute("style");
    else el.setAttribute("style", before);
    return full - content;
  };
  const isWrapper = (node: any) => node.type === "frame" && node.id.startsWith("wrap-");
  const transparent = (color: string) => !color || color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
  /** The element's own declared value ("auto", "64px", "50%", "none"), not the used pixels. */
  const own = (el: Element, prop: string): string => {
    try {
      const value = (el as any).computedStyleMap().get(prop);
      return value ? value.toString() : "auto";
    } catch {
      return "auto";
    }
  };
  /** As `own`, but null when the value cannot be read (no default to "auto"). */
  const ownStrict = (el: Element, prop: string): string | null => {
    try {
      const value = (el as any).computedStyleMap().get(prop);
      return value ? value.toString() : null;
    } catch {
      return null;
    }
  };
  const isPx = (value: string) => /^-?[\d.]+px$/.test(value);
  /** The width an element takes when nothing stretches it (max-content), measured by setting it briefly. */
  const naturalWidth = (el: HTMLElement) => {
    const before = el.getAttribute("style");
    el.style.setProperty("width", "max-content", "important");
    const width = el.getBoundingClientRect().width;
    if (before == null) el.removeAttribute("style");
    else el.setAttribute("style", before);
    return width;
  };
  const isPct = (value: string) => /^[\d.]+%$/.test(value);

  const INLINE_TAGS = new Set(["SPAN", "A", "B", "STRONG", "I", "EM", "SMALL", "CODE", "BR", "U", "MARK", "SUB", "SUP", "LABEL", "S", "DEL", "INS", "ABBR", "TIME", "Q", "CITE", "KBD"]);
  const UNSUPPORTED = new Set(["IFRAME", "INPUT", "SELECT", "TEXTAREA", "VIDEO", "AUDIO", "CANVAS", "TABLE", "OBJECT", "EMBED", "FORM-FIELD"]);
  const SKIPPED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK", "META"]);
  /** Loss kind and rule for each element that is left out of the tree. */
  const UNSUPPORTED_KIND: Record<string, [string, number | null]> = {
    IFRAME: ["iframe", 9], INPUT: ["form-field", 9], SELECT: ["form-field", 9], TEXTAREA: ["form-field", 9], "FORM-FIELD": ["form-field", 9],
    TABLE: ["table", 9], VIDEO: ["media", null], AUDIO: ["media", null], CANVAS: ["canvas", null], OBJECT: ["embed", 9], EMBED: ["embed", 9],
  };

  const visible = (el: Element) => {
    const s = getComputedStyle(el);
    if (s.display === "contents") return true;
    // Screen-reader-only links are clipped, despite having a non-zero box.
    if (convertLivePrimitives && (s.clip === "rect(0px, 0px, 0px, 0px)" || s.clipPath === "inset(50%)")) return false;
    const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && (r.width > 0 || r.height > 0);
  };
  /** Element children, with `display: contents` elements replaced by their own children. */
  const childElements = (el: Element): Element[] => {
    const out: Element[] = [];
    for (const child of Array.from(el.children)) {
      if (SKIPPED.has(child.tagName)) continue;
      if (getComputedStyle(child).display === "contents") out.push(...childElements(child));
      else out.push(child);
    }
    return out;
  };
  const isBoxyInline = (el: Element) => {
    const s = getComputedStyle(el);
    return s.display.startsWith("inline-") || el.tagName === "A" || !transparent(s.backgroundColor) ||
      num(s.paddingLeft) > 0 || num(s.borderLeftWidth) > 0;
  };
  const isTextLeaf = (el: Element) => {
    if ((el.textContent || "").trim().length === 0) return false;
    const descendants = Array.from(el.querySelectorAll("*"));
    if (!descendants.every((d) => INLINE_TAGS.has(d.tagName) && getComputedStyle(d).display.startsWith("inline"))) return false;
    // Two or more boxed inline elements with nothing but spaces between them are a row, not a line.
    const kids = Array.from(el.children).filter((c) => c.tagName !== "BR");
    const looseText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent || "").trim());
    if (kids.length >= 2 && !looseText && kids.every(isBoxyInline)) return false;
    return true;
  };
  const looksLikeButton = (el: Element, s: CSSStyleDeclaration) =>
    el.tagName === "BUTTON" || el.getAttribute("role") === "button" ||
    (el.tagName === "A" && num(s.paddingLeft) > 0 && (!transparent(s.backgroundColor) || num(s.borderTopWidth) > 0));

  function normalLineHeight(el: Element) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;line-height:normal;padding:0;border:0;margin:0";
    probe.textContent = "Xg";
    el.appendChild(probe);
    const height = probe.getBoundingClientRect().height;
    el.removeChild(probe);
    return height;
  }

  function typography(el: Element, s: CSSStyleDeclaration) {
    const fontSize = num(s.fontSize);
    const out: any = {
      fontFamily: s.fontFamily.split(",")[0]!.trim().replace(/["']/g, ""),
      fontSize,
      fontWeight: Number(s.fontWeight) || 400,
      foreground: s.color,
    };
    if (convertLivePrimitives) {
      // The page's webfont may not be installed in the editor. Keep its generic
      // fallback so a sans-serif or monospace layout doesn't switch to serif.
      const generic = s.fontFamily.split(",").map((font) => font.trim())
        .find((font) => /^(sans-serif|serif|monospace|system-ui)$/.test(font));
      if (generic && generic !== out.fontFamily) out.fontFamily += `, ${generic}`;
    }
    const lineHeightPx = s.lineHeight === "normal" ? normalLineHeight(el) : num(s.lineHeight);
    out.lineHeight = Math.round((lineHeightPx / fontSize) * 1000) / 1000;
    if (s.letterSpacing !== "normal" && num(s.letterSpacing) !== 0) out.letterSpacing = Math.round((parseFloat(s.letterSpacing) / fontSize) * 1e6) / 1e6;
    const rtl = s.direction === "rtl";
    const align = ({ center: "center", right: "right", justify: "justify", end: rtl ? "left" : "right", start: rtl ? "right" : undefined, left: rtl ? "left" : undefined, "-webkit-center": "center" } as Record<string, string | undefined>)[s.textAlign];
    if (align) out.textAlign = align;
    if (s.textDecorationLine.includes("underline")) out.textDecoration = "underline";
    if (s.textDecorationLine.includes("line-through")) drop("text-decoration", `line-through on ${describe(el)}`, el, 6);
    if (s.fontStyle === "italic") out.fontStyle = "italic";
    if (s.textShadow && s.textShadow !== "none") drop("text-shadow", `text-shadow on ${describe(el)}`, el, null);
    if (s.whiteSpace === "nowrap" || s.whiteSpace === "pre") drop("white-space", `white-space: ${s.whiteSpace} on ${describe(el)} (text may wrap)`, el, null);
    return out;
  }

  // ── Backgrounds, borders, effects ──

  /** Splits a CSS list on commas that are not inside parentheses. */
  function splitTop(value: string) {
    const parts: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < value.length; i++) {
      if (value[i] === "(") depth++;
      else if (value[i] === ")") depth--;
      else if (value[i] === "," && depth === 0) {
        parts.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(value.slice(start).trim());
    return parts;
  }
  function parseStops(parts: string[]) {
    const stops: Array<{ color: string; position: number | null }> = [];
    for (const part of parts) {
      const m = part.match(/^(rgba?\([^)]*\)|#[0-9a-f]{3,8}|[a-z]+)\s*(?:([\d.]+)%)?$/i);
      if (!m) return null;
      stops.push({ color: m[1]!, position: m[2] != null ? num(m[2]) : null });
    }
    if (stops.length < 2) return null;
    stops.forEach((stop, i) => { if (stop.position == null) stop.position = Math.round((i / (stops.length - 1)) * 100); });
    return stops;
  }
  const SIDE_ANGLES: Record<string, number> = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
  function parseGradient(layer: string): any {
    const linear = layer.match(/^linear-gradient\((.*)\)$/);
    if (linear) {
      const parts = splitTop(linear[1]!);
      let angle = 180;
      if (/^-?[\d.]+deg$/.test(parts[0]!)) angle = num(parts.shift());
      else if (SIDE_ANGLES[parts[0]!] != null) angle = SIDE_ANGLES[parts.shift()!]!;
      const stops = parseStops(parts);
      return stops ? { gradient: { type: "linear", angle, stops } } : null;
    }
    const radial = layer.match(/^radial-gradient\((.*)\)$/);
    if (radial) {
      const parts = splitTop(radial[1]!);
      let position = { x: 50, y: 50 };
      let exact = true;
      if (!/^(rgba?\(|#)/.test(parts[0]!)) {
        const head = parts.shift()!;
        const at = head.match(/at ([\d.]+)% ([\d.]+)%/);
        if (at) position = { x: num(at[1]), y: num(at[2]) };
        if (!/^circle\b/.test(head) || /closest|farthest-side|px/.test(head)) exact = false;
      } else exact = false;
      const stops = parseStops(parts);
      return stops ? { gradient: { type: "radial", position, stops }, approximate: !exact } : null;
    }
    return null;
  }
  function background(el: Element, s: CSSStyleDeclaration, style: any) {
    const image = s.backgroundImage;
    if (!image || image === "none") return;
    const layers = splitTop(image);
    if (layers.length > 1) {
      drop("background", `layered background (${layers.length} layers) on ${describe(el)}`, el, 7);
      return;
    }
    const layer = layers[0]!;
    const url = layer.match(/^url\("?(.*?)"?\)$/);
    if (url) {
      style.coverImage = url[1];
      style.coverSize = s.backgroundSize === "contain" ? "contain" : "cover";
      if (s.backgroundSize !== "cover" && s.backgroundSize !== "contain") drop("background", `background-size ${s.backgroundSize} drawn as cover on ${describe(el)}`, el, 7);
      if (s.backgroundPosition && s.backgroundPosition !== "50% 50%") style.coverPosition = s.backgroundPosition;
      return;
    }
    const parsed = parseGradient(layer);
    if (!parsed) {
      drop("background", `background image or gradient on ${describe(el)}`, el, 7);
      return;
    }
    style.gradient = parsed.gradient;
    if (parsed.approximate) drop("background", `radial gradient shape approximated as a circle on ${describe(el)}`, el, 7);
  }

  const SIDES = ["Top", "Right", "Bottom", "Left"];
  /** Visual style. Returns padding to add per side for one-sided borders that were dropped. */
  function visual(el: Element, s: CSSStyleDeclaration, style: any) {
    const cs = s as any;
    const compensate: Record<string, number> = { top: 0, right: 0, bottom: 0, left: 0 };
    if (!transparent(s.backgroundColor)) style.background = s.backgroundColor;
    background(el, s, style);
    const widths = SIDES.map((k) => (cs[`border${k}Style`] === "none" || cs[`border${k}Style`] === "hidden" ? 0 : num(cs[`border${k}Width`])));
    if (widths.some((w) => w > 0)) {
      const colors = SIDES.map((k) => cs[`border${k}Color`]);
      const kinds = SIDES.map((k) => cs[`border${k}Style`]);
      if (widths.every((w) => w === widths[0]) && colors.every((c) => c === colors[0]) && kinds.every((k) => k === kinds[0])) {
        style.borderWidth = widths[0];
        style.borderColor = colors[0];
        if (kinds[0] !== "solid") drop("border-style", `${kinds[0]} border drawn solid on ${describe(el)}`, el, 5);
      } else {
        drop("one-sided-border", `one-sided border on ${describe(el)}`, el, 5);
        SIDES.forEach((k, i) => { compensate[k.toLowerCase()] = widths[i]!; });
      }
    }
    const radii = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
    if (radii.every((r) => r === radii[0]) && isPct(radii[0]!)) style.borderRadius = radii[0];
    else {
      const px = radii.map(num);
      if (px.some((r) => r > 0)) style.borderRadius = px.every((r) => r === px[0]) ? px[0] : px.join(" ");
    }
    if (s.boxShadow !== "none") style.shadow = s.boxShadow;
    if (s.opacity !== "1") style.opacity = num(s.opacity);
    if (s.overflow === "hidden" || s.overflow === "clip") style.overflow = "hidden";
    else if (/auto|scroll/.test(s.overflow)) {
      style.overflow = "hidden";
      if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) drop("overflow", `scrolling content clipped (overflow ${s.overflow}) in ${describe(el)}`, el, null);
    }
    if (s.outlineStyle !== "none" && num(s.outlineWidth) > 0) drop("outline", `outline on ${describe(el)}`, el, 5);
    if (s.filter && s.filter !== "none") {
      const blur = s.filter.match(/^blur\(([\d.]+)px\)$/);
      if (blur) style.blur = num(blur[1]);
      else drop("filter", `filter ${s.filter} on ${describe(el)}`, el, null);
    }
    if (s.mixBlendMode && s.mixBlendMode !== "normal") style.blendMode = s.mixBlendMode;
    if (s.position !== "static" && s.zIndex !== "auto") style.zIndex = Number(s.zIndex) || 0;
    if (s.transform && s.transform !== "none") {
      const m = s.transform.match(/^matrix\(([^)]*)\)$/);
      const v = m ? m[1]!.split(",").map(Number) : null;
      if (!v) drop("transform", `3D transform on ${describe(el)}`, el, 8);
      else {
        const [a, b, c, d, e, f] = v as [number, number, number, number, number, number];
        const sx = Math.hypot(a, b);
        const rotate = Math.round((Math.atan2(b, a) * 180) / Math.PI * 100) / 100;
        const sy = (a * d - b * c) / sx;
        const skewed = Math.abs(c + sy * Math.sin((rotate * Math.PI) / 180)) > 0.01 || Math.abs(d - sy * Math.cos((rotate * Math.PI) / 180)) > 0.01;
        style.transform = {};
        if (rotate) style.transform.rotate = rotate;
        if (!near(sx, 1, 0.001) || !near(sy, 1, 0.001)) style.transform.scale = { x: Math.round(sx * 1000) / 1000, y: Math.round(sy * 1000) / 1000 };
        if (skewed) drop("transform", `skew transform on ${describe(el)}`, el, 8);
        if (Math.abs(e) > 0.5 || Math.abs(f) > 0.5) drop("transform", `translate transform on ${describe(el)}`, el, 8);
        const origin = s.transformOrigin.split(" ").map(num);
        const r = el.getBoundingClientRect();
        const he = el as HTMLElement;
        const ox = he.offsetWidth ? Math.round((origin[0]! / he.offsetWidth) * 100) : 50;
        const oy = he.offsetHeight ? Math.round((origin[1]! / he.offsetHeight) * 100) : 50;
        if ((ox !== 50 || oy !== 50) && r.width) style.transformOrigin = { x: ox, y: oy };
      }
    }
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(el, pseudo).content;
      if (content && content !== "none" && content !== "normal") drop("pseudo-element", `${pseudo} content on ${describe(el)}`, el, 8);
    }
    return compensate;
  }

  const paddingOf = (s: CSSStyleDeclaration) => ({ top: num(s.paddingTop), right: num(s.paddingRight), bottom: num(s.paddingBottom), left: num(s.paddingLeft) });
  const hasPadding = (p: any) => p.top || p.right || p.bottom || p.left;
  const addPadding = (a: any, b: any) => ({ top: num(a.top + b.top), right: num(a.right + b.right), bottom: num(a.bottom + b.bottom), left: num(a.left + b.left) });

  // Bookkeeping for the invented-size and invented-padding counts.
  const elementOf = new Map<string, Element>(); // node id -> element
  const expectedPadding = new Map<string, any>(); // node id -> computed padding plus allowed border compensation

  function textContentOf(el: HTMLElement) {
    let text = el.innerText.replace(/\s+\n/g, "\n").trim();
    if (text.length > MAX_TEXT) {
      drop("text-length", `text cut to ${MAX_TEXT} characters in ${describe(el)}`, el, null);
      text = text.slice(0, MAX_TEXT);
    }
    return text;
  }

  function textNode(el: Element, s: CSSStyleDeclaration) {
    const style = typography(el, s);
    const compensate = visual(el, s, style);
    const padding = addPadding(paddingOf(s), compensate);
    if (hasPadding(padding)) style.padding = padding;
    const id = looksLikeButton(el, s) ? nid("button") : nid("text");
    // Styles inside the line: one entry per inline element that looks different from the line itself.
    let rich = false;
    for (const inner of Array.from(el.querySelectorAll("*:not(br)"))) {
      const is = getComputedStyle(inner);
      const differs =
        is.fontWeight !== s.fontWeight || is.fontStyle !== s.fontStyle || is.color !== s.color ||
        is.fontSize !== s.fontSize || is.textDecorationLine !== s.textDecorationLine || !transparent(is.backgroundColor) ||
        (inner.tagName === "A" && inner.getAttribute("href"));
      if (differs) {
        stats.richText += 1;
        rich = true;
        // The box is the whole text element: without the styled run, the line can wrap differently.
        drop("inline-style", `styled text inside a line: ${describe(inner)}`, el, 6);
      }
    }
    if (rich) stats.richTextNodes.push(id);
    const text = textContentOf(el as HTMLElement);
    const content: any = { text };
    if (el.tagName === "A" && el.getAttribute("href")) content.href = el.getAttribute("href");
    elementOf.set(id, el);
    expectedPadding.set(id, padding);
    if (id.startsWith("button")) return { id, type: "button", name: text.slice(0, 24) || "Button", style, content };
    return { id, type: "text", name: text.slice(0, 24) || "Text", style, content };
  }

  /** A run of text sitting directly in a container next to elements: its own text node. */
  function looseTextNode(parent: Element, textNodeDom: Node, s: CSSStyleDeclaration) {
    const range = document.createRange();
    range.selectNodeContents(textNodeDom);
    const r = range.getBoundingClientRect();
    const box = { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height, r: r.right + window.scrollX, b: r.bottom + window.scrollY };
    const style = typography(parent, s);
    const text = (textNodeDom.textContent || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    const id = nid("text");
    boxes[id] = { x: box.x, y: box.y, w: box.w, h: box.h };
    return { node: { id, type: "text", name: text.slice(0, 24) || "Text", style, content: { text } } as any, box, el: null as Element | null, cs: null as CSSStyleDeclaration | null };
  }

  function wrap(child: any, style: any) {
    stats.wrappers += 1;
    return { id: nid("wrap"), type: "frame", name: "Wrapper", style: { display: "flex", flexDirection: "column", ...style }, children: [child] };
  }

  const boxes: Record<string, PageBox> = {};
  function convert(el: Element, depth: number, parent: Element | null): any {
    const result = convertInner(el, depth, parent);
    if (result) boxes[result.node.id] = { x: result.box.x, y: result.box.y, w: result.box.w, h: result.box.h };
    return result;
  }

  /** Declared width/height a node keeps whatever its parent does: px, or % of the parent. */
  function ownSize(el: Element, s: CSSStyleDeclaration, style: any, box: any, axis: "w" | "h") {
    const prop = axis === "w" ? "width" : "height";
    const value = own(el, prop);
    if (isPx(value) || (isPct(value) && value !== "100%")) style[prop] = num(box[axis]);
    else if (value === "100%") style[prop] = "fill";
    const min = own(el, `min-${prop}`);
    const max = own(el, `max-${prop}`);
    const extra = s.boxSizing === "content-box"
      ? (axis === "w" ? num(s.paddingLeft) + num(s.paddingRight) + num(s.borderLeftWidth) + num(s.borderRightWidth)
        : num(s.paddingTop) + num(s.paddingBottom) + num(s.borderTopWidth) + num(s.borderBottomWidth))
      : 0;
    if (isPx(min) && num(min) > 0) style[axis === "w" ? "minWidth" : "minHeight"] = num(num(min) + extra);
    if (axis === "w" && isPx(max) && style.width == null) style.maxWidth = num(num(max) + extra);
    if (axis === "h" && max !== "none" && max !== "auto") drop("max-height", `max-height on ${describe(el)}`, el, null);
  }

  function convertInner(el: Element, depth: number, _parent: Element | null): any {
    stats.nodes += 1;
    stats.maxDepth = Math.max(stats.maxDepth, depth);
    const s = getComputedStyle(el);
    const box = rect(el);

    if (convertLivePrimitives && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
      const tag = el.tagName;
      const rawType = tag === "INPUT" ? ((el as HTMLInputElement).type || "text").toLowerCase() : tag.toLowerCase();
      if (tag === "INPUT" && rawType === "hidden") return null;
      const style: any = typography(el, s);
      const compensate = visual(el, s, style);
      const padding = addPadding(paddingOf(s), compensate);
      if (hasPadding(padding)) style.padding = padding;
      style.width = num(box.w);
      style.height = num(box.h);
      ownSize(el, s, style, box, "w");
      ownSize(el, s, style, box, "h");

      if (tag === "INPUT" && (rawType === "submit" || rawType === "button" || rawType === "reset")) {
        const rawLabel =
          ((el as HTMLInputElement).value || "").trim() ||
          (el.getAttribute("aria-label") || "").trim() ||
          (rawType === "reset" ? "Reset" : rawType === "submit" ? "Submit" : "Button");
        const id = nid("button");
        elementOf.set(id, el);
        expectedPadding.set(id, padding);
        return {
          node: {
            id,
            type: "button",
            name: rawLabel.slice(0, 24) || "Button",
            style,
            content: { text: rawLabel.slice(0, 200) },
          },
          box,
        };
      }

      // Map DOM form controls to valid DesignInputType values ("text" | "search" | "email" | "password" | "select" | "toggle")
      // so validateAndNormalizeDesignTree never coerces checkboxes/radios/textarea/number into blank "text" inputs.
      const INPUT_TYPE_MAP: Record<string, string> = {
        text: "text",
        email: "email",
        password: "password",
        search: "search",
        number: "text",
        tel: "text",
        url: "text",
        textarea: "text",
        select: "select",
        checkbox: "toggle",
        radio: "toggle",
      };
      const inputType = INPUT_TYPE_MAP[rawType] ?? "text";
      const content: any = { inputType };
      const placeholder = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").trim();
      if (placeholder) content.placeholder = placeholder.slice(0, 200);
      if (
        (el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).disabled ||
        el.getAttribute("aria-disabled") === "true"
      ) {
        content.inputState = "disabled";
      } else if (el.getAttribute("aria-invalid") === "true") {
        content.inputState = "error";
      }
      if (tag === "SELECT") {
        const sel = el as HTMLSelectElement;
        const selected = sel.selectedOptions?.[0]?.textContent?.trim() || sel.value || "";
        if (selected) content.value = selected.slice(0, 200);
      } else if (rawType === "checkbox" || rawType === "radio") {
        content.checked = Boolean((el as HTMLInputElement).checked);
      } else if (inputType !== "password") {
        const rawVal =
          (el as HTMLInputElement | HTMLTextAreaElement).value ||
          (tag === "TEXTAREA" ? el.textContent || "" : "");
        const val = rawVal.trim();
        if (val) content.value = val.slice(0, 500);
      }
      const id = nid("input");
      elementOf.set(id, el);
      expectedPadding.set(id, padding);
      const name = (placeholder || el.getAttribute("name") || rawType).slice(0, 24);
      return { node: { id, type: "input", name, style, content }, box };
    }
    if (convertLivePrimitives && limits?.canvasSnapshot && el.tagName === "CANVAS" &&
        el === document.elementFromPoint(innerWidth / 2, innerHeight / 2)) {
      const id = nid("image");
      const style = { width: num(box.w), height: num(box.h) };
      visual(el, s, style);
      elementOf.set(id, el);
      imageLoaded[id] = true;
      drop("canvas", "Canvas captured as a still image", el, null, id);
      const content = { src: limits.canvasSnapshot, alt: el.getAttribute("aria-label") || "Canvas" };
      return { node: { id, type: "image", name: "Canvas", style, content }, box };
    }
    if (UNSUPPORTED.has(el.tagName)) {
      const [kind, rule] = UNSUPPORTED_KIND[el.tagName] ?? ["element", 9];
      drop(kind, `${el.tagName.toLowerCase()} element is not converted: ${describe(el)}`, el, rule);
      return null;
    }
    if (el.tagName === "IMG") {
      const img = el as HTMLImageElement;
      const style: any = { width: num(box.w), height: num(box.h) };
      if (["cover", "contain", "fill"].includes(s.objectFit)) style.objectFit = s.objectFit;
      visual(el, s, style);
      const id = nid("image");
      elementOf.set(id, el);
      expectedPadding.set(id, paddingOf(s));
      imageLoaded[id] = img.naturalWidth > 0;
      return { node: { id, type: "image", name: el.getAttribute("alt") || "Image", style, content: { src: img.currentSrc || el.getAttribute("src") || "", alt: el.getAttribute("alt") || "" } }, box };
    }
    if (el.tagName === "HR" && !(num(s.borderTopWidth) === 0 && !transparent(s.backgroundColor))) {
      const style = { borderColor: s.borderTopColor, borderWidth: num(s.borderTopWidth) || 1 };
      if (s.borderTopStyle !== "solid" && s.borderTopStyle !== "inset") drop("border-style", `${s.borderTopStyle} rule drawn solid: ${describe(el)}`, el, 5);
      const id = nid("divider");
      return { node: { id, type: "divider", name: "Divider", style, content: {} }, box };
    }
    if (el.tagName === "svg" || el.tagName === "SVG") {
      if (!convertLivePrimitives) {
        drop("svg", `inline svg: ${describe(el)}`, el, 9);
        return null;
      }
      if (box.w <= 0 || box.h <= 0) return null;
      const viewBox = el.getAttribute("viewBox") || `0 0 ${Math.max(1, Math.round(box.w))} ${Math.max(1, Math.round(box.h))}`;
      const style: any = { width: num(box.w), height: num(box.h), foreground: s.color };
      visual(el, s, style);
      // Inline computed CSS paint attributes onto SVG primitives so class-styled SVGs do not turn blank after sanitization.
      const clone = el.cloneNode(true) as Element;
      const SVG_SHAPE_SELECTOR = "path,circle,rect,line,polyline,polygon,ellipse";
      const origShapes = Array.from(el.querySelectorAll(SVG_SHAPE_SELECTOR));
      const cloneShapes = Array.from(clone.querySelectorAll(SVG_SHAPE_SELECTOR));
      for (let i = 0; i < origShapes.length && i < cloneShapes.length; i++) {
        const origShape = origShapes[i]!;
        const cloneShape = cloneShapes[i]!;
        const ps = getComputedStyle(origShape);
        if (!cloneShape.hasAttribute("fill") && ps.fill) {
          cloneShape.setAttribute("fill", ps.fill === "none" || transparent(ps.fill) ? "none" : ps.fill);
        }
        if (!cloneShape.hasAttribute("stroke") && ps.stroke && ps.stroke !== "none" && !transparent(ps.stroke)) {
          cloneShape.setAttribute("stroke", ps.stroke);
          if (!cloneShape.hasAttribute("stroke-width") && num(ps.strokeWidth) > 0) {
            cloneShape.setAttribute("stroke-width", String(num(ps.strokeWidth)));
          }
          if (!cloneShape.hasAttribute("stroke-linecap") && ps.strokeLinecap && ps.strokeLinecap !== "butt") {
            cloneShape.setAttribute("stroke-linecap", ps.strokeLinecap);
          }
          if (!cloneShape.hasAttribute("stroke-linejoin") && ps.strokeLinejoin && ps.strokeLinejoin !== "miter") {
            cloneShape.setAttribute("stroke-linejoin", ps.strokeLinejoin);
          }
        }
        if (!cloneShape.hasAttribute("opacity") && ps.opacity && ps.opacity !== "1") {
          cloneShape.setAttribute("opacity", ps.opacity);
        }
        if (!cloneShape.hasAttribute("fill-opacity") && ps.fillOpacity && ps.fillOpacity !== "1") {
          cloneShape.setAttribute("fill-opacity", ps.fillOpacity);
        }
        if (!cloneShape.hasAttribute("stroke-opacity") && ps.strokeOpacity && ps.strokeOpacity !== "1") {
          cloneShape.setAttribute("stroke-opacity", ps.strokeOpacity);
        }
        if (!cloneShape.hasAttribute("fill-rule") && ps.fillRule && ps.fillRule !== "nonzero") {
          cloneShape.setAttribute("fill-rule", ps.fillRule);
        }
      }
      const id = nid("svg");
      elementOf.set(id, el);
      expectedPadding.set(id, paddingOf(s));
      const labelText = el.getAttribute("aria-label") || el.querySelector("title")?.textContent?.trim() || "SVG";
      return {
        node: {
          id,
          type: "svg",
          name: labelText.slice(0, 24) || "SVG",
          style,
          content: { svgViewBox: viewBox, svgMarkup: clone.outerHTML.slice(0, 32_000) },
        },
        box,
      };
    }
    if (isTextLeaf(el)) {
      const node = textNode(el, s);
      ownSize(el, s, node.style, box, "w");
      ownSize(el, s, node.style, box, "h");
      return { node, box };
    }

    // ── frame ──
    const style: any = {};
    const id = nid("frame");
    const compensate = visual(el, s, style);
    const padding = addPadding(paddingOf(s), compensate);
    const ownPadding = { ...padding };
    const border = { top: num(s.borderTopWidth), right: num(s.borderRightWidth), bottom: num(s.borderBottomWidth), left: num(s.borderLeftWidth) };
    const emittedBorder = style.borderWidth || 0;
    const content: any = {
      x: box.x + border.left + paddingOf(s).left,
      r: box.r - border.right - paddingOf(s).right,
      y: box.y + border.top + paddingOf(s).top,
      b: box.b - border.bottom - paddingOf(s).bottom,
    };
    content.w = content.r - content.x;
    if (/^(UL|OL)$/.test(el.tagName) && Array.from(el.children).some((li) => getComputedStyle(li).display === "list-item" && getComputedStyle(li).listStyleType !== "none")) {
      drop("list-marker", `list markers on ${describe(el)}`, el, null, id);
    }

    const isGrid = s.display.includes("grid");
    const isFlex = s.display.includes("flex");
    const isRow = isFlex && s.flexDirection.startsWith("row");
    const isColumnFlex = isFlex && !isRow;

    // Children: elements, plus runs of loose text; absolutely placed ones handled at the end.
    const kids: any[] = [];
    const absolute: Element[] = [];
    const domKids = childElements(el);
    const looseTextNodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && (n.textContent || "").trim());
    const inlineRow = !isGrid && !isFlex && domKids.length >= 2 && looseTextNodes.length === 0 &&
      domKids.every((c) => getComputedStyle(c).display.startsWith("inline"));
    for (const child of domKids) {
      if (!visible(child)) continue;
      const cs = getComputedStyle(child);
      if (cs.position === "absolute" || cs.position === "fixed") {
        absolute.push(child);
        continue;
      }
      const converted = convert(child, depth + 1, el);
      if (converted) kids.push({ ...converted, el: child, cs });
    }
    for (const textDom of looseTextNodes) kids.push(looseTextNode(el, textDom, s));

    // Plan 030 additions: what a flex container's children do that the tree cannot carry, reported
    // only when it moved something: a child taller than its content, an auto margin above 0.
    for (const kid of kids) {
      if (!kid.el || !kid.cs) continue;
      if (isColumnFlex && num(kid.cs.flexGrow) > 0) {
        const grown = grownBy(kid.el);
        if (grown > 0.5) drop("flex-grow", `flex-grow ${kid.cs.flexGrow} in a column on ${describe(kid.el)} makes it ${num(grown)} px taller (the tree does not grow children)`, kid.el, 4, kid.node.id);
      }
      const autoSides = isColumnFlex ? ["margin-top", "margin-bottom"] : isRow ? ["margin-left", "margin-right"] : [];
      const camel: Record<string, string> = { "margin-top": "marginTop", "margin-bottom": "marginBottom", "margin-left": "marginLeft", "margin-right": "marginRight" };
      const auto = autoSides.filter((side) => ownStrict(kid.el, side) === "auto" && num((kid.cs as any)[camel[side]!]) > 0.5);
      if (auto.length) drop("auto-margin", `${auto.join(" and ")}: auto on ${describe(kid.el)} (auto margins along the main axis are not carried over)`, kid.el, 3, kid.node.id);
    }

    const layout = isGrid ? "grid" : isRow || inlineRow ? "row" : "column";
    const rtl = s.direction === "rtl";
    const reversed = isFlex && s.flexDirection.endsWith("reverse");
    if (layout === "row") kids.sort((a, b) => a.box.x - b.box.x);
    else if (layout === "column") kids.sort((a, b) => a.box.y - b.box.y);
    const flipped = layout === "row" && (reversed !== rtl);

    const ownHeight = own(el, "height");
    const stretchesKids = (align: string) => align === "stretch" || align === "normal";
    const fillCross = (kid: any) => {
      // Stretched in the cross axis: a node with no height of its own takes the line's height.
      if (!kid.el || kid.node.type === "image" || kid.node.type === "divider") return;
      if (kid.node.style.height != null) return;
      if (own(kid.el, "height") !== "auto") return;
      kid.node.style.height = "fill";
    };

    if (layout === "grid") {
      style.display = "grid";
      const written = own(el, "grid-template-columns");
      const tracks = s.gridTemplateColumns.split(/\s+/).map(num).filter((n) => n > 0);
      if (written && written !== "none" && !written.includes("[")) {
        const parts = written.trim().split(/\s+/);
        style.gridTemplate = parts.length >= 2 && parts.every((p) => p === "1fr") ? `repeat(${parts.length}, 1fr)` : written;
      } else if (tracks.length > 0) {
        style.gridTemplate = tracks.map((t) => `${t}px`).join(" ");
      }
      const rows = own(el, "grid-template-rows");
      if (rows && rows !== "none" && !rows.includes("[")) style.gridTemplateRows = rows;
      const rowGap = num(s.rowGap);
      const columnGap = num(s.columnGap);
      style.gap = rowGap === columnGap ? rowGap : `${rowGap} ${columnGap}`;
      const align = ({ center: "center", "flex-end": "flex-end", end: "flex-end", "flow-end": "flex-end", "self-end": "flex-end", start: "flex-start", "flex-start": "flex-start", "flow-start": "flex-start", "self-start": "flex-start", baseline: "baseline" } as Record<string, string>)[s.alignItems];
      if (align) style.alignItems = align;
      if (!["normal", "stretch"].includes(s.justifyItems) && !/legacy|normal/.test(s.justifyItems)) drop("grid-placement", `justify-items ${s.justifyItems} on ${describe(el)}`, el, null);
      for (const kid of kids) {
        if (kid.cs && (kid.cs.gridColumnStart !== "auto" || kid.cs.gridRowStart !== "auto" || kid.cs.gridColumnEnd !== "auto" || kid.cs.gridRowEnd !== "auto")) {
          drop("grid-placement", `grid placement on ${describe(kid.el)}`, kid.el, null);
        }
        if (kid.node.style.width == null && (kid.node.type === "frame" || kid.node.type === "button")) kid.node.style.width = "fill";
        if (!align && stretchesKids(kid.cs ? kid.cs.alignSelf === "auto" ? s.alignItems : kid.cs.alignSelf : "normal")) fillCross(kid);
      }
    } else if (layout === "row") {
      style.display = "flex";
      style.flexDirection = "row";
      const wraps = s.flexWrap === "wrap" || (inlineRow && kids.length > 1 && kids.some((k) => k.box.y >= kids[0].box.b - 1));
      if (wraps) style.flexWrap = "wrap";
      let justify = isFlex
        ? ({ center: "center", "flex-end": "flex-end", end: "flex-end", "flow-end": "flex-end", "flex-start": undefined, start: undefined, "flow-start": undefined, "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" } as Record<string, string | undefined>)[s.justifyContent]
        : ({ center: "center", right: "flex-end", end: rtl ? "flex-start" : "flex-end", "-webkit-center": "center" } as Record<string, string | undefined>)[s.textAlign];
      if (flipped && isFlex) justify = ({ "flex-end": undefined, center: "center", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly", undefined: "flex-end" } as Record<string, string | undefined>)[String(justify)];
      if (justify) style.justifyContent = justify;
      const align = inlineRow ? "baseline" : ({ center: "center", "flex-end": "flex-end", end: "flex-end", "flow-end": "flex-end", "self-end": "flex-end", "flex-start": "flex-start", start: "flex-start", "flow-start": "flex-start", "self-start": "flex-start", baseline: "baseline", stretch: "stretch", normal: "stretch" } as Record<string, string>)[s.alignItems];
      if (align) style.alignItems = align;
      const gaps: number[] = kids.slice(1).map((kid, index) => kid.box.x - kids[index].box.r);
      const computedGap = num(s.columnGap);
      const used = kids.reduce((sum, kid) => sum + kid.box.w, 0) + gaps.reduce((sum, gap) => sum + gap, 0);
      const anyGrows = kids.some((kid) => kid.cs && num(kid.cs.flexGrow) > 0);
      if (kids.length > 1 && anyGrows && !wraps && near(used, content.w, 2) && !justify) {
        // Children that share the row's free space: grid tracks (flexGrow has no effect through the
        // renderer's child wrapper before plan 024). Fixed children keep their declared width.
        style.display = "grid";
        delete style.flexDirection;
        const zeroBasis = kids.every((kid) => !kid.cs || num(kid.cs.flexGrow) === 0 || num(kid.cs.flexBasis) === 0);
        const growing = kids.filter((kid) => kid.cs && num(kid.cs.flexGrow) > 0);
        const smallest = Math.min(...growing.map((k) => k.box.w));
        const tracks = kids.map((kid) => {
          if (kid.cs && num(kid.cs.flexGrow) > 0) return zeroBasis ? `${num(kid.cs.flexGrow)}fr` : `${Math.round((kid.box.w / smallest) * 100) / 100}fr`;
          return kid.el && isPx(own(kid.el, "width")) ? `${num(kid.box.w)}px` : "auto";
        });
        style.gridTemplate = tracks.every((t) => t === "1fr") ? `repeat(${tracks.length}, 1fr)` : tracks.join(" ");
        style.gap = gaps.length && gaps.every((gap) => near(gap, gaps[0]!, 0.75)) ? num(gaps[0]) : computedGap;
        if (style.alignItems === "stretch") delete style.alignItems;
        for (const kid of kids) {
          if (kid.node.type === "frame" || kid.node.type === "button") {
            if (kid.node.style.width == null || typeof kid.node.style.width === "number") kid.node.style.width = "fill";
          }
          if (!style.alignItems) fillCross(kid);
        }
      } else {
        if (wraps) {
          const rowGap = num(s.rowGap);
          const colGap = inlineRow && gaps.length ? Math.max(0, num(Math.min(...gaps.filter((g) => g > -1)))) : computedGap;
          style.gap = rowGap === colGap ? rowGap : `${rowGap} ${colGap}`;
        } else if (justify) style.gap = computedGap;
        else if (gaps.length && gaps.every((gap) => near(gap, gaps[0]!, 0.75))) style.gap = num(Math.max(0, gaps[0]!));
        else if (gaps.length) {
          stats.unequalGaps += 1;
          const base = Math.max(0, Math.min(...gaps));
          style.gap = num(base);
          kids.forEach((kid, index) => {
            if (index > 0 && gaps[index - 1]! - base > 0.5) kid.node = wrap(kid.node, { padding: { left: num(gaps[index - 1]! - base) } });
          });
        }
        if (style.alignItems === "stretch") for (const kid of kids) if (!isWrapper(kid.node)) fillCross(kid);
      }
    } else {
      // Block flow and flex columns both become a flex column. Margins become gap, padding or wrappers.
      style.display = "flex";
      style.flexDirection = "column";
      const justify = isColumnFlex ? ({ center: "center", "flex-end": "flex-end", end: "flex-end", "flow-end": "flex-end", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" } as Record<string, string>)[s.justifyContent] : undefined;
      if (justify) style.justifyContent = justify;
      const gaps: number[] = kids.slice(1).map((kid, index) => kid.box.y - kids[index].box.b);
      const computedGap = num(s.rowGap);
      // Leading and trailing child margins sit inside the parent as extra padding (counted as invented).
      if (kids.length && !justify && kids[0].cs) {
        // An inline-level child in block flow sits in a line box that can be taller than the child
        // itself: the space above and below it inside the parent belongs to that line, not to a margin.
        const sizedByContent = own(el, "height") === "auto" && !isPx(own(el, "min-height"));
        const inLine = (kid: any) => !isFlex && !isGrid && kid.cs && kid.cs.display.startsWith("inline") && sizedByContent;
        const first = kids[0];
        const leadGap = Math.max(0, first.box.y - content.y);
        const lead = inLine(first) ? leadGap : Math.min(leadGap, Math.max(0, num(first.cs.marginTop)));
        const last = kids[kids.length - 1];
        const trailGap = Math.max(0, content.b - last.box.b);
        const trail = !last.cs ? 0 : inLine(last) ? trailGap : Math.min(trailGap, Math.max(0, num(last.cs.marginBottom)));
        padding.top = num(padding.top + lead);
        padding.bottom = num(padding.bottom + trail);
      }
      // Cross axis. Where each child sits: full width, at the start, centred, at the end.
      const where = (kid: any) => {
        const left = kid.box.x - content.x;
        const right = content.r - kid.box.r;
        if (near(left, 0) && near(right, 0)) return "full";
        if (near(left, right, 1.5) && left > 1) return "center";
        if (near(left, 0)) return "start";
        if (near(right, 0)) return "end";
        return "other";
      };
      const placed = kids.map((kid) => ({ kid, at: where(kid) }));
      let align = isColumnFlex ? ({ center: "center", "flex-end": "flex-end", end: "flex-end", "flow-end": "flex-end", "self-end": "flex-end", "flex-start": "flex-start", start: "flex-start", "flow-start": "flex-start", "self-start": "flex-start", stretch: "stretch", normal: "stretch", baseline: "flex-start" } as Record<string, string>)[s.alignItems] || "stretch" : "stretch";
      if (!isColumnFlex && placed.length && placed.every((p) => p.at === "center")) align = "center";
      if (align !== "stretch") style.alignItems = align;
      const fits = (at: string) => at === "full" || at === (align === "center" ? "center" : align === "flex-end" ? "end" : align === "flex-start" ? "start" : "start");
      for (const p of placed) {
        const kid = p.kid;
        const inner = kid.node;
        const declaredWidth = kid.el ? own(kid.el, "width") : "auto";
        if (inner.style.width != null) {
          // The node keeps its declared width.
        } else if (p.at === "full" && align === "stretch") {
          if (inner.type === "frame" || inner.type === "button") inner.style.width = "fill";
        } else if (p.at === "full" || (p.at === "center" && inner.style.maxWidth != null)) {
          // Full width or centred with a max-width under a parent that does not stretch: only a number
          // holds it, unless the child is that wide by its own content.
          const hugs = kid.el && inner.style.maxWidth == null && naturalWidth(kid.el) >= kid.box.w - 0.5;
          if (inner.type !== "divider" && declaredWidth === "auto" && !hugs) {
            inner.style.width = num(kid.box.w);
            delete inner.style.maxWidth;
          }
        } else if (p.at === "start" && align === "stretch" && inner.style.maxWidth == null && (inner.type === "frame" || inner.type === "text")) {
          // An inline-level child at the start of a block: it hugs in HTML but would stretch here.
          inner.style.width = num(kid.box.w);
        }
        if (fits(p.at)) continue;
        if (p.at === "center") kid.node = wrap(kid.node, { alignItems: "center", width: "fill" });
        else if (p.at === "end") kid.node = wrap(kid.node, { alignItems: "flex-end", width: "fill" });
        else kid.node = wrap(kid.node, { padding: { left: num(Math.max(0, kid.box.x - content.x)) }, width: "fill", alignItems: "flex-start" });
      }
      // Gaps: one gap for the column; a larger gap before a child goes on a wrapper.
      if (justify) style.gap = computedGap;
      else if (gaps.length && gaps.every((gap) => near(gap, gaps[0]!, 0.75))) style.gap = num(Math.max(0, gaps[0]!));
      else if (gaps.length) {
        stats.unequalGaps += 1;
        const base = Math.max(0, Math.min(...gaps));
        if (Math.min(...gaps) < -0.5) drop("margin", `overlapping children (negative margin) in ${describe(el)}`, el, 2);
        style.gap = num(base);
        kids.forEach((kid, index) => {
          if (index === 0 || gaps[index - 1]! - base <= 0.5) return;
          const extra = num(gaps[index - 1]! - base);
          if (isWrapper(kid.node) && !kid.node.style.padding?.top) kid.node.style.padding = { ...(kid.node.style.padding || {}), top: extra };
          else kid.node = wrap(kid.node, { padding: { top: extra }, width: "fill" });
        });
      }
    }

    // Absolutely placed children: strict mode requires last child of a gap-free parent; live-page mode keeps any absolute child.
    for (const child of absolute) {
      const cs = getComputedStyle(child);
      const lastChild = domKids[domKids.length - 1] === child;
      const gapFree = (style.gap == null || style.gap === 0) && style.display !== "grid" && !style.justifyContent;
      if (cs.position === "fixed" || (!convertLivePrimitives && (!lastChild || !gapFree))) {
        drop("position", `${cs.position === "fixed" ? "fixed" : "absolutely positioned"} element: ${describe(child)}`, child, 8);
        continue;
      }
      const converted = convert(child, depth + 1, el);
      if (!converted) continue;
      converted.node.style.position = "absolute";
      converted.node.style.x = num(converted.box.x - box.x - emittedBorder);
      converted.node.style.y = num(converted.box.y - box.y - emittedBorder);
      if (/^(UL|OL)$/.test(child.tagName)) drop("list-marker", `list markers on ${describe(child)}`, child, null, converted.node.id);
      kids.push({ ...converted, el: child, cs });
    }

    if (hasPadding(padding)) style.padding = padding;
    // Height: declared px or %, min-height; a stretched child gets "fill" from its parent.
    if (isPx(ownHeight) || (isPct(ownHeight) && ownHeight !== "100%")) style.height = num(box.h);
    // The editor wraps each layer in an auto-height element. A 100%-high
    // viewport wrapper with only absolute children otherwise collapses to zero.
    else if (ownHeight === "100%") style.height = convertLivePrimitives && box.h >= innerHeight * 0.9 ? num(box.h) : "fill";
    ownSize(el, s, style, box, "w");
    const minHeight = own(el, "min-height");
    if (isPx(minHeight) && num(minHeight) > 0) style.minHeight = num(s.boxSizing === "content-box" ? num(minHeight) + border.top + border.bottom + paddingOf(s).top + paddingOf(s).bottom : num(minHeight));
    if (own(el, "max-height") !== "none") drop("max-height", `max-height on ${describe(el)}`, el, null);
    const ratio = own(el, "aspect-ratio");
    if (ratio && ratio !== "auto") style.aspectRatio = ratio.replace(/\s/g, "");
    const name = el.id || el.tagName.toLowerCase();
    elementOf.set(id, el);
    expectedPadding.set(id, ownPadding);
    return { node: { id, type: "frame", name, style, children: kids.map((kid) => kid.node) }, box };
  }

  const converted = convert(root, 1, null);
  if (!converted || !converted.node) {
    return { error: `root element ${describe(root)} could not be converted` };
  }
  if (!converted.node.style) converted.node.style = {};
  converted.node.style.width = num(converted.box.w);

  // Count what the converter made up: numeric sizes where the element's own value is auto, and
  // padding that differs from the element's computed padding (border compensation allowed).
  const visit = (node: any, isRoot: boolean) => {
    const el = elementOf.get(node.id);
    if (el && !isWrapper(node)) {
      for (const [prop, cssProp] of [["width", "width"], ["height", "height"]] as const) {
        if (isRoot && prop === "width") continue;
        if (typeof node.style[prop] === "number" && own(el, cssProp) === "auto") {
          stats.inventedSizes += 1;
          stats.inventedNotes.push(`${node.id} ${prop} ${node.style[prop]} (declared auto)`);
        }
      }
      const expected = expectedPadding.get(node.id) || { top: 0, right: 0, bottom: 0, left: 0 };
      const emitted = node.style.padding || { top: 0, right: 0, bottom: 0, left: 0 };
      if (["top", "right", "bottom", "left"].some((side) => (emitted[side] || 0) !== (expected[side] || 0))) {
        stats.inventedPadding += 1;
        stats.inventedNotes.push(`${node.id} padding ${JSON.stringify(emitted)} (computed ${JSON.stringify(expected)})`);
      }
    }
    for (const child of node.children || []) visit(child, false);
  };
  visit(converted.node, true);

  // Root wrap (plan 030): the validator refuses a root with no frame child, so the root's children
  // move into one frame that takes the root's layout. A note, not a loss: nothing is dropped.
  const rootNode = converted.node;
  const rootKids: any[] = rootNode.children || [];
  if (rootKids.length > 0 && !rootKids.some((child) => child.type === "frame")) {
    const layoutKeys = [
      "display",
      "flexDirection",
      "flexWrap",
      "gap",
      "gridTemplate",
      "gridTemplateRows",
      "alignItems",
      "justifyContent",
    ];
    const wrapStyle: any = { width: "fill" };
    for (const key of layoutKeys) {
      if (rootNode.style[key] != null) {
        wrapStyle[key] = rootNode.style[key];
        delete rootNode.style[key];
      }
    }
    if (wrapStyle.display == null) {
      wrapStyle.display = "flex";
      wrapStyle.flexDirection = "column";
    }
    if (
      wrapStyle.display === "flex" &&
      (rootNode.style.height != null || rootNode.style.minHeight != null)
    ) {
      const isRowDir =
        wrapStyle.flexDirection === "row" || wrapStyle.flexDirection === "row-reverse";
      if (
        (!isRowDir && wrapStyle.justifyContent != null) ||
        (isRowDir && wrapStyle.alignItems != null)
      ) {
        wrapStyle.flexGrow = 1;
      }
    }
    rootNode.style.display = "flex";
    rootNode.style.flexDirection = "column";
    stats.wrappers += 1;
    rootNode.children = [{ id: nid("wrap"), type: "frame", name: "Content", style: wrapStyle, children: rootKids }];
    notes.push("The root held no container, only text or images: its children were wrapped in one frame (rule 1).");
  }

  return { tree: rootNode, stats, boxes, losses, notes, imageLoaded };
}
