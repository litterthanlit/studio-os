import { createHash } from "node:crypto";
import type { DesignNode } from "@/lib/canvas/design-node";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import { collectDesignFontFamilies, designFontLinkTags } from "@/lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage, type RenderNetworkPolicy } from "./browser";
import type { FontCheck, RenderResult, RenderViewport, RenderedNode } from "./types";

export type { FontCheck, NodeBox, RenderResult, RenderViewport, RenderedNode } from "./types";

/** Body fallback font for text nodes without an explicit fontFamily. */
const BASE_FONT_FAMILY = "Geist";
const DEFAULT_VIEWPORT: RenderViewport = { width: BREAKPOINT_WIDTHS.desktop, height: 720, deviceScaleFactor: 1 };
const CACHE_LIMIT = 24;

/** Animations, transitions and the caret off, so two renders of one tree match pixel for pixel. */
const DETERMINISM_CSS = `*, *::before, *::after {
  animation: none !important;
  transition: none !important;
  caret-color: transparent !important;
}`;

/**
 * The content policy `<meta>` for a server render. "design" allows stylesheets from the font
 * hosts only; "public-assets" allows any https stylesheet, as its request filter does.
 */
export function renderCspMetaTag(policy: RenderNetworkPolicy = "design"): string {
  const styleSources = policy === "public-assets" ? "https:" : "https://fonts.googleapis.com https://api.fontshare.com";
  return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src https: data:; style-src 'unsafe-inline' ${styleSources}; font-src https: data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
}

/**
 * Everything up to and including a doctype that the HTML parser honours: only HTML whitespace
 * (`\t \n \f \r` and space; not BOM or NBSP), comments and `<?...>` before it. Comments end where
 * the parser ends them: `<!-->`, `<!--->`, or the first `-->` or `--!>`. Each part can match only
 * one way, so a document with no such doctype fails fast.
 */
const BEFORE_HEAD = /^(?:[\t\n\f\r ]|<!--(?:>|->|(?!-?>)(?:(?!--!?>)[^])*--!?>)|<\?[^>]*>)*<!doctype[^>]*>/i;

/**
 * `html` with the policy `<meta>` inserted directly after its doctype, or at the very start when
 * the parser would not honour one there. Either way the parser opens `<html>` and `<head>` itself
 * and the tag becomes the first element of `<head>`, whatever comments, attributes or markup
 * follow, and the document keeps its standards or quirks mode. A policy already in the document
 * is not trusted: a second identical policy is harmless.
 */
export function withRenderCsp(html: string, policy: RenderNetworkPolicy = "design"): string {
  const meta = renderCspMetaTag(policy);
  const prefix = html.match(BEFORE_HEAD)?.[0] ?? "";
  return `${prefix}${meta}${html.slice(prefix.length)}`;
}

/** The page the renderer loads: design font links, base font, `data-node-id` on every node. */
export function buildRenderDocument(tree: DesignNode): string {
  const fragment = designNodeToHTML(tree, { outputMode: "fragment", nodeIdAttributes: true });
  return `<!DOCTYPE html>
<html lang="en">
<head>
${renderCspMetaTag("design")}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${designFontLinkTags(tree, [BASE_FONT_FAMILY])}
<style>
  html, body { margin: 0; padding: 0; background: #FAFAF8; }
  body { font-family: "${BASE_FONT_FAMILY}", system-ui, sans-serif; }
  ${DETERMINISM_CSS}
</style>
</head>
<body>
${fragment}
</body>
</html>`;
}

/** Stable hash of a tree: key order does not change it. */
export function designTreeHash(tree: DesignNode): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .sort()
          .map((key) => [key, stable((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return createHash("sha1").update(JSON.stringify(stable(tree))).digest("hex").slice(0, 16);
}

const cache = new Map<string, RenderResult>();

function remember(result: RenderResult): RenderResult {
  cache.delete(result.cacheKey);
  cache.set(result.cacheKey, result);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return result;
}

/** A rendered document before caching: what `renderDocument` measures for any HTML page. */
export type DocumentRender = Omit<RenderResult, "cacheKey" | "treeHash">;

/**
 * Load an HTML document in headless Chromium and measure every `[data-node-id]` element.
 * Fixed locale (en-US), timezone (UTC), reduced motion. `clipSelector` limits the PNG to
 * one element (full page otherwise). Throws when rendering is unavailable.
 */
export async function renderDocument(args: {
  html: string;
  fontFamilies: string[];
  viewport?: Partial<RenderViewport>;
  clipSelector?: string;
  network?: RenderNetworkPolicy;
}): Promise<DocumentRender> {
  const vp: RenderViewport = { ...DEFAULT_VIEWPORT, ...args.viewport };
  const started = Date.now();
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await lockDownPage(page, args.network ?? "design");
    await page.emulateTimezone("UTC");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    await page.setContent(withRenderCsp(args.html, args.network ?? "design"), { waitUntil: "networkidle0", timeout: 20_000 });

    // Stylesheets only fetch font files for glyphs in use; force-load every design family, then settle.
    const fonts: FontCheck[] = await page.evaluate(async (fontFamilies: string[]) => {
      await Promise.all(fontFamilies.map((family) => document.fonts.load(`16px "${family}"`).catch(() => [])));
      await document.fonts.ready;
      return fontFamilies.map((family) => ({
        family,
        loaded:
          document.fonts.check(`16px "${family}"`) &&
          [...document.fonts].some((face) => face.family.replace(/["']/g, "") === family && face.status === "loaded"),
      }));
    }, args.fontFamilies);
    await page.evaluate(() => Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null)))));

    const measured = (await page.evaluate(MEASURE_IN_PAGE)) as {
      nodes: Record<string, RenderedNode>;
      document: { width: number; height: number };
    };
    const clip = args.clipSelector ? await page.$(args.clipSelector) : null;
    const buffer = clip
      ? await clip.screenshot({ type: "png", captureBeyondViewport: true })
      : await page.screenshot({ type: "png", fullPage: true, captureBeyondViewport: true });
    return {
      viewport: vp,
      png: `data:image/png;base64,${Buffer.from(buffer).toString("base64")}`,
      document: measured.document,
      nodes: measured.nodes as Record<string, RenderedNode>,
      fonts,
      ms: Date.now() - started,
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * Runs inside the page: boxes and computed metrics for every `[data-node-id]` element.
 * A string, not a function: transpilers add helpers (e.g. `__name`) to functions that do
 * not exist inside the page.
 */
const MEASURE_IN_PAGE = `(() => {
  const transparent = (color) => color === "transparent" || /rgba\\([^)]*,\\s*0\\)$/.test(color);
  const nodes = {};
  for (const element of Array.from(document.querySelectorAll("[data-node-id]"))) {
    const id = element.dataset.nodeId;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    let backgroundColor = "rgba(250, 250, 248, 1)";
    let overImage = false;
    for (let current = element; current; current = current.parentElement) {
      const currentStyle = getComputedStyle(current);
      if (current !== element && current.querySelector(":scope > img[alt='']")) overImage = true;
      if (currentStyle.backgroundImage !== "none") overImage = true;
      if (!transparent(currentStyle.backgroundColor)) {
        backgroundColor = currentStyle.backgroundColor;
        break;
      }
    }
    const type = element.dataset.nodeType
      || (element.tagName === "IMG" ? "image"
        : element.tagName === "HR" ? "divider"
        : element.tagName === "BUTTON" || element.getAttribute("role") === "button" ? "button"
        : element.tagName === "P" || element.tagName === "A" ? "text"
        : "frame");
    nodes[id] = {
      id,
      type,
      box: { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height },
      overflowX: Math.max(0, element.scrollWidth - element.clientWidth),
      overflowY: Math.max(0, element.scrollHeight - element.clientHeight),
      color: style.color,
      backgroundColor,
      overImage,
      fontSize: parseFloat(style.fontSize) || 0,
      fontWeight: Number(style.fontWeight) || 400,
      textLength: type === "frame" ? 0 : (element.innerText || "").trim().length,
    };
  }
  return {
    nodes,
    document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
  };
})()`;

/**
 * Render a DesignNode tree: full-page PNG, per-node boxes and DOM metrics, cached by
 * (tree hash, viewport). Throws when rendering is unavailable; see `tryRenderDesignTree`.
 */
export async function renderDesignTree(tree: DesignNode, viewport: Partial<RenderViewport> = {}): Promise<RenderResult> {
  const vp: RenderViewport = { ...DEFAULT_VIEWPORT, ...viewport };
  const treeHash = designTreeHash(tree);
  const cacheKey = `${treeHash}:${vp.width}x${vp.height}@${vp.deviceScaleFactor}`;
  const cached = cache.get(cacheKey);
  if (cached) return remember(cached);
  const rendered = await renderDocument({
    html: buildRenderDocument(tree),
    fontFamilies: collectDesignFontFamilies(tree),
    viewport: vp,
  });
  return remember({ ...rendered, cacheKey, treeHash });
}

/** `renderDesignTree`, or null when rendering is disabled or headless Chromium is unavailable. */
export async function tryRenderDesignTree(tree: DesignNode, viewport?: Partial<RenderViewport>): Promise<RenderResult | null> {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return null;
  try {
    return await renderDesignTree(tree, viewport);
  } catch (error) {
    console.warn("[render] Render failed:", error instanceof Error ? error.message : String(error));
    return null;
  }
}
