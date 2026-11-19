import type { PageElement, PageFacts, PageSection } from "./types";

export const MAX_ELEMENTS = 5000;

/**
 * Runs inside headless Chromium via `page.evaluate`. Must not reference any
 * helper or constant outside its own body (same pattern as `measureRenderedNodes`).
 */
export function collectPageFacts(
  rootSelector: string,
  maxElements: number,
  mode: "html" | "artboard",
): PageFacts | { error: "no-root" | "invalid-selector" } {
  let root: Element | null = null;
  try {
    root = document.querySelector(rootSelector);
  } catch {
    return { error: "invalid-selector" };
  }
  if (!root) return { error: "no-root" };

  const EXCLUDED_TAGS = new Set(["script", "style", "template", "noscript"]);
  const IMAGE_TAGS = new Set(["img", "picture", "video", "svg"]);

  const round2 = (n: number): number => Math.round(n * 100) / 100;

  // Convert any CSS colour (including oklch, oklab, lab, color(srgb ...), color-mix) to rgba().
  const colorCache = new Map<string, { rgba: string; a: number } | null>();
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const toRgba = (raw: string | null | undefined): { rgba: string; a: number } | null => {
    if (!raw || !ctx) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (colorCache.has(trimmed)) return colorCache.get(trimmed)!;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = trimmed;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const r = data[0] ?? 0;
    const g = data[1] ?? 0;
    const b = data[2] ?? 0;
    const a = round2((data[3] ?? 0) / 255);
    const res = { rgba: `rgba(${r}, ${g}, ${b}, ${a})`, a };
    colorCache.set(trimmed, res);
    return res;
  };

  const stripQuotes = (s: string): string => s.trim().replace(/^["']+|["']+$/g, "").trim();

  // Pre-index @font-face declarations once.
  const declaredFonts = new Set<string>();
  const loadedFonts = new Set<string>();
  for (const face of Array.from(document.fonts)) {
    const family = stripQuotes(face.family).toLowerCase();
    if (!family) continue;
    declaredFonts.add(family);
    if (face.status === "loaded") loadedFonts.add(family);
  }

  const keyFor = (el: Element): string => {
    if (el === document.body) return "body";
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.body) {
      const tag = cur.tagName.toLowerCase();
      const parent: Element | null = cur.parentElement;
      if (!parent) {
        parts.push(tag);
        break;
      }
      let sameTagCount = 0;
      let index = 0;
      const siblings = parent.children;
      for (let i = 0; i < siblings.length; i++) {
        const sib = siblings[i]!;
        if (sib.tagName.toLowerCase() === tag) {
          sameTagCount++;
          if (sib === cur) index = sameTagCount;
        }
      }
      parts.push(sameTagCount === 1 ? tag : `${tag}:nth-of-type(${index})`);
      cur = parent;
    }
    if (cur === document.body) parts.push("body");
    parts.reverse();
    return parts.join(">");
  };

  const nodeIdFor = (el: Element): string | undefined => {
    if (mode !== "artboard") return undefined;
    const own = el.getAttribute("data-node-id");
    if (own) return own;
    if (el.children.length === 1) {
      const fromChild = el.children[0]!.getAttribute("data-node-id");
      if (fromChild) return fromChild;
    }
    const fromClosest = el.closest("[data-node-id]")?.getAttribute("data-node-id");
    if (fromClosest) return fromClosest;
    return undefined;
  };

  const ownTextOf = (el: Element): string => {
    const chunks: string[] = [];
    for (let i = 0; i < el.childNodes.length; i++) {
      const child = el.childNodes[i]!;
      if (child.nodeType === 3) {
        const val = child.nodeValue ?? "";
        if (val.trim().length > 0) chunks.push(val);
      }
    }
    return chunks.join(" ").replace(/\s+/g, " ").trim();
  };

  const parseRadiusPx = (raw: string, width: number, height: number): number => {
    const token = (raw.trim().split(/\s+/)[0] ?? "0").trim();
    const shorter = Math.min(width, height);
    let px = 0;
    if (token.endsWith("%")) {
      const pct = parseFloat(token);
      px = Number.isFinite(pct) ? (pct / 100) * shorter : 0;
    } else {
      const val = parseFloat(token);
      px = Number.isFinite(val) ? val : 0;
    }
    if (shorter > 0 && px >= shorter / 2 - 0.01) return 999;
    return round2(px);
  };

  const hasVisibleBorder = (cs: CSSStyleDeclaration): boolean => {
    const sides: Array<[string, string]> = [
      [cs.borderTopWidth, cs.borderTopStyle],
      [cs.borderRightWidth, cs.borderRightStyle],
      [cs.borderBottomWidth, cs.borderBottomStyle],
      [cs.borderLeftWidth, cs.borderLeftStyle],
    ];
    for (const [w, s] of sides) {
      if (parseFloat(w) > 0 && s !== "none" && s !== "hidden") return true;
    }
    return false;
  };

  const rootRect = root.getBoundingClientRect();
  const rootBox = {
    x: 0,
    y: 0,
    width: round2(rootRect.width),
    height: round2(rootRect.height),
  };

  const elements: PageElement[] = [];
  const elementByDom = new Map<Element, PageElement>();
  const rectByDom = new Map<Element, DOMRect>();
  let truncated = false;

  const visit = (el: Element): void => {
    if (truncated) return;
    const tag = el.tagName.toLowerCase();
    if (EXCLUDED_TAGS.has(tag)) return;

    const cs = window.getComputedStyle(el);
    if (cs.display === "none") return;
    const opacity = parseFloat(cs.opacity);
    if (!Number.isFinite(opacity) || opacity <= 0) return;

    const rect = el.getBoundingClientRect();
    const isVisible = rect.width > 0 && rect.height > 0 && cs.visibility === "visible";

    if (isVisible) {
      if (elements.length >= maxElements) {
        truncated = true;
        return;
      }

      const ownText = ownTextOf(el);
      const textLength = ownText.length;
      const text = textLength > 0 ? ownText.slice(0, 40) : undefined;
      const inHeading = el.closest("h1,h2,h3") !== null;
      const color = textLength > 0 ? toRgba(cs.color)?.rgba : undefined;

      const bg = toRgba(cs.backgroundColor);
      const hasBgImage = cs.backgroundImage !== "none" && cs.backgroundImage !== "";
      const fill = bg && bg.a > 0 ? bg.rgba : undefined;
      const fillUndecided = (bg !== null && bg.a > 0 && bg.a < 1) || hasBgImage;

      const firstFamily = stripQuotes(cs.fontFamily.split(",")[0] ?? "").slice(0, 60);
      const famLower = firstFamily.toLowerCase();
      const fontFailed =
        famLower.length > 0 && declaredFonts.has(famLower) && !loadedFonts.has(famLower);

      const fontSize = round2(parseFloat(cs.fontSize) || 0);
      const radius = parseRadiusPx(cs.borderTopLeftRadius, rect.width, rect.height);
      const hasBorder = hasVisibleBorder(cs);
      const hasShadow = cs.boxShadow !== "none" && cs.boxShadow !== "";
      const isImage = IMAGE_TAGS.has(tag);

      const item: PageElement = {
        key: keyFor(el),
        tag,
        box: {
          x: round2(rect.left - rootRect.left),
          y: round2(rect.top - rootRect.top),
          width: round2(rect.width),
          height: round2(rect.height),
        },
        textLength,
        inHeading,
        fillUndecided,
        fontFamily: firstFamily,
        fontFailed,
        fontSize,
        radius,
        hasBorder,
        hasShadow,
        isImage,
      };
      const nodeId = nodeIdFor(el);
      if (nodeId !== undefined) item.nodeId = nodeId;
      if (text !== undefined) item.text = text;
      if (color !== undefined) item.color = color;
      if (fill !== undefined) item.fill = fill;

      elements.push(item);
      elementByDom.set(el, item);
      rectByDom.set(el, rect);
    }

    const children = el.children;
    for (let i = 0; i < children.length; i++) {
      visit(children[i]!);
      if (truncated) return;
    }
  };

  visit(root);

  // Backdrop (HTML mode only): when root has no opaque fill of its own, walk ancestors to html.
  let backdrop: string | undefined;
  if (mode === "html") {
    const rootFact = elementByDom.get(root);
    const rootHasOpaqueFill = Boolean(rootFact?.fill) && !rootFact?.fillUndecided;
    if (!rootHasOpaqueFill) {
      let anc: Element | null = root.parentElement;
      while (anc) {
        const bg = toRgba(window.getComputedStyle(anc).backgroundColor);
        if (bg && bg.a === 1) {
          backdrop = bg.rgba;
          break;
        }
        anc = anc.parentElement;
      }
    }
  }

  // Sections: descend while current has no own text and exactly one visible child >= 120px tall
  // (and that child itself contains at least one visible child >= 120px tall so single-section
  // containers are not descended past).
  const tallVisibleChildren = (parent: Element): Element[] => {
    const out: Element[] = [];
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i]!;
      const info = elementByDom.get(child);
      if (info && info.box.height >= 120) out.push(child);
    }
    return out;
  };

  let sectionContainer: Element = root;
  while (true) {
    if (ownTextOf(sectionContainer).length > 0) break;
    const tall = tallVisibleChildren(sectionContainer);
    if (tall.length !== 1) break;
    const only = tall[0]!;
    if (ownTextOf(only).length === 0 && tallVisibleChildren(only).length === 0) break;
    sectionContainer = only;
  }

  const sectionEls = tallVisibleChildren(sectionContainer);
  const sections: PageSection[] = [];

  for (const secEl of sectionEls) {
    const secInfo = elementByDom.get(secEl);
    const secRect = rectByDom.get(secEl);
    if (!secInfo || !secRect) continue;

    let minContentTop = Number.POSITIVE_INFINITY;
    let maxContentBottom = Number.NEGATIVE_INFINITY;
    let hasContent = false;

    const scanContent = (node: Element): void => {
      const children = node.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        const info = elementByDom.get(child);
        const childRect = rectByDom.get(child);
        if (info && childRect && (info.textLength > 0 || info.isImage)) {
          hasContent = true;
          if (childRect.top < minContentTop) minContentTop = childRect.top;
          if (childRect.bottom > maxContentBottom) maxContentBottom = childRect.bottom;
        }
        scanContent(child);
      }
    };
    scanContent(secEl);

    if (!hasContent) continue;

    const secEntry: PageSection = {
      key: secInfo.key,
      box: secInfo.box,
      spaceAbove: Math.round(minContentTop - secRect.top),
      spaceBelow: Math.round(secRect.bottom - maxContentBottom),
    };
    if (secInfo.nodeId !== undefined) secEntry.nodeId = secInfo.nodeId;
    sections.push(secEntry);
  }

  const scroller = document.scrollingElement || document.documentElement;
  const facts: PageFacts = {
    viewport: { width: window.innerWidth },
    document: {
      width: Math.round(scroller.scrollWidth),
      height: Math.round(scroller.scrollHeight),
    },
    root: rootBox,
    elements,
    sections,
    truncated,
  };
  if (backdrop !== undefined) facts.backdrop = backdrop;
  return facts;
}
