import { createHash } from "node:crypto";
import type { DesignNode } from "@/lib/canvas/design-node";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import {
  buildVariableCssBlocks,
  sanitizeDesignVariableStore,
  type DesignVariableStore,
} from "@/lib/canvas/design-variables";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import {
  collectDesignFontFamilies,
  designFontLinkTags,
  isWebFontFamily,
  primaryFontFamily,
  SYMBOL_FALLBACK_FAMILIES,
  treeUsesUnicodeSymbols,
} from "@/lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage, type RenderNetworkPolicy } from "./browser";
import { measureRenderedNodes } from "./measure";
import type { FontCheck, RenderResult, RenderViewport, RenderedNode } from "./types";

export type { FontCheck, NodeBox, RenderResult, RenderViewport, RenderedNode } from "./types";

/** Body fallback font for text nodes without an explicit fontFamily. */
export const BASE_FONT_FAMILY = "Geist";
const DEFAULT_VIEWPORT: RenderViewport = { width: BREAKPOINT_WIDTHS.desktop, height: 720, deviceScaleFactor: 1 };
const CACHE_LIMIT = 24;

/** Animations, transitions and the caret off, so two renders of one tree match pixel for pixel. */
export const DETERMINISM_CSS = `*, *::before, *::after {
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

export type RenderDesignTreeOptions = {
  /** Live design variable store for resolving `tokenBindings` and emitting active-mode CSS variables. */
  variableStore?: DesignVariableStore | null;
};

function normalizeVariableStore(
  variableStore?: DesignVariableStore | null,
): DesignVariableStore | undefined {
  return variableStore ? sanitizeDesignVariableStore(variableStore) : undefined;
}

function indentCssBlock(css: string): string {
  return css
    .split("\n")
    .map((line) => (line ? `  ${line}` : ""))
    .join("\n");
}

/** Stable hash of a sanitized variable store (includes variable IDs, CSS vars, types, scopes, values, modes, and activeModeId). */
export function designVariablesHash(variableStore?: DesignVariableStore | null): string | null {
  const clean = normalizeVariableStore(variableStore);
  if (!clean || clean.variables.length === 0) return null;
  const canonical = {
    activeModeId: clean.activeModeId,
    modes: clean.modes.map((mode) => ({ id: mode.id, name: mode.name })),
    variables: clean.variables.map((variable) => ({
      id: variable.id,
      cssVar: variable.cssVar,
      type: variable.type,
      scope: variable.scope,
      values: Object.fromEntries(
        Object.keys(variable.values)
          .sort()
          .map((modeId) => [modeId, variable.values[modeId]]),
      ),
    })),
  };
  return createHash("sha1").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

/** A system-font design shouldn't block on an unused remote base stylesheet.
 * Keep the fallback for inherited text, custom fonts, and responsive font changes. */
function usesOnlySystemFonts(node: DesignNode): boolean {
  if (node.type === "text" || node.type === "button" || node.type === "input" || (node.type === "image" && node.content?.alt)) {
    const stack = node.style?.fontFamily;
    if (typeof stack !== "string" || Object.values(node.responsiveOverrides ?? {}).some((style) => style?.fontFamily !== undefined)) return false;
    for (const entry of stack.split(",")) {
      const family = primaryFontFamily(entry);
      if (!family || isWebFontFamily(family) || /^(inherit|initial|unset|revert)$/i.test(family)) return false;
    }
  }
  return !node.children || node.children.every(usesOnlySystemFonts);
}

/** The page the renderer loads: design font links, base font, `data-node-id` on every node. */
export function buildRenderDocument(
  tree: DesignNode,
  options?: RenderDesignTreeOptions,
): string {
  const variableStore = normalizeVariableStore(options?.variableStore);
  const fragment = designNodeToHTML(tree, {
    outputMode: "fragment",
    nodeIdAttributes: true,
    ...(variableStore ? { variableStore } : {}),
  });
  const variableCss = variableStore ? buildVariableCssBlocks(variableStore).trim() : "";
  const symbolStack = treeUsesUnicodeSymbols(tree)
    ? `, ${SYMBOL_FALLBACK_FAMILIES.map((f) => `"${f}"`).join(", ")}`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
${renderCspMetaTag("design")}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${designFontLinkTags(tree, usesOnlySystemFonts(tree) ? [] : [BASE_FONT_FAMILY])}
<style>
  html, body { margin: 0; padding: 0; background: #FAFAF8; }
  body { font-family: "${BASE_FONT_FAMILY}"${symbolStack}, system-ui, sans-serif; }${variableCss ? `\n${indentCssBlock(variableCss)}` : ""}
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

const SCREENSHOT_TIMEOUT_MS = 12_000;

class ScreenshotCaptureError extends Error {
  constructor(readonly causeError: unknown) {
    super(causeError instanceof Error ? causeError.message : String(causeError));
  }
}

async function withScreenshotTimeout<T>(promise: Promise<T>, ms = SCREENSHOT_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Screenshot timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    promise.catch(() => undefined);
  }
}

async function closeStalledPage(page: { close(): Promise<void> }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    page.close().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 2_000);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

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
  const captureOnFreshPage = async () => {
    const page = await browser.newPage();
    try {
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
      let buffer: Uint8Array;
      try {
        buffer = await withScreenshotTimeout(
          clip
            ? clip.screenshot({ type: "png", captureBeyondViewport: true })
            : page.screenshot({ type: "png", fullPage: true, captureBeyondViewport: true }),
          SCREENSHOT_TIMEOUT_MS,
        );
      } catch (screenshotError) {
        await closeStalledPage(page);
        throw new ScreenshotCaptureError(screenshotError);
      }
      return { buffer, measured, fonts };
    } catch (error) {
      if (!(error instanceof ScreenshotCaptureError)) {
        await closeStalledPage(page);
      }
      throw error;
    }
  };

  try {
    let captured: Awaited<ReturnType<typeof captureOnFreshPage>>;
    try {
      captured = await captureOnFreshPage();
    } catch (firstError) {
      if (!(firstError instanceof ScreenshotCaptureError)) throw firstError;
      console.warn(
        "[render] Screenshot capture stalled; retrying once on a fresh locked-down page:",
        firstError.causeError instanceof Error ? firstError.causeError.message : String(firstError.causeError),
      );
      try {
        captured = await captureOnFreshPage();
      } catch (retryError) {
        throw retryError instanceof ScreenshotCaptureError ? retryError.causeError : retryError;
      }
    }
    return {
      viewport: vp,
      png: `data:image/png;base64,${Buffer.from(captured.buffer).toString("base64")}`,
      document: captured.measured.document,
      nodes: captured.measured.nodes as Record<string, RenderedNode>,
      fonts: captured.fonts,
      ms: Date.now() - started,
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * `measureRenderedNodes` serialized into the page, measuring node boxes from <body>. The document
 * size comes from the scrolling element (<html>), which matches the full-page PNG; <body> is only
 * as tall as its content, so a page shorter than the viewport would report too small a height.
 * Transpilers may wrap named functions in a `__name` helper, so the page gets a no-op one first.
 */
const MEASURE_IN_PAGE = `(() => {
  globalThis.__name = globalThis.__name || ((fn) => fn);
  const measured = (${measureRenderedNodes.toString()})(document.body, 1);
  const scroller = document.scrollingElement || document.documentElement;
  return { ...measured, document: { width: scroller.scrollWidth, height: scroller.scrollHeight } };
})()`;

/**
 * Render a DesignNode tree: full-page PNG, per-node boxes and DOM metrics, cached by
 * (tree hash, viewport, variable store hash). Throws when rendering is unavailable; see `tryRenderDesignTree`.
 */
export async function renderDesignTree(
  tree: DesignNode,
  viewport: Partial<RenderViewport> = {},
  options?: RenderDesignTreeOptions,
): Promise<RenderResult> {
  const vp: RenderViewport = { ...DEFAULT_VIEWPORT, ...viewport };
  const cleanVariables = normalizeVariableStore(options?.variableStore);
  const treeHash = designTreeHash(tree);
  const varsHash = designVariablesHash(cleanVariables);
  const cacheKey = varsHash
    ? `${treeHash}:${vp.width}x${vp.height}@${vp.deviceScaleFactor}:v=${varsHash}`
    : `${treeHash}:${vp.width}x${vp.height}@${vp.deviceScaleFactor}`;
  const cached = cache.get(cacheKey);
  if (cached) return remember(cached);
  const fontFamilies = [
    ...collectDesignFontFamilies(tree),
    ...(treeUsesUnicodeSymbols(tree) ? SYMBOL_FALLBACK_FAMILIES : []),
  ];
  const rendered = await renderDocument({
    html: buildRenderDocument(tree, cleanVariables ? { variableStore: cleanVariables } : undefined),
    fontFamilies,
    viewport: vp,
  });
  return remember({ ...rendered, cacheKey, treeHash });
}

/** `renderDesignTree`, or null when rendering is disabled or headless Chromium is unavailable. */
export async function tryRenderDesignTree(
  tree: DesignNode,
  viewport?: Partial<RenderViewport>,
  options?: RenderDesignTreeOptions,
): Promise<RenderResult | null> {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return null;
  try {
    return await renderDesignTree(tree, viewport, options);
  } catch (error) {
    console.warn("[render] Render failed:", error instanceof Error ? error.message : String(error));
    return null;
  }
}
