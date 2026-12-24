/**
 * HTML import (plan 030): a page an agent wrote in the authoring subset becomes an editable
 * DesignNode tree, with every loss it can detect, and a measured check that refuses to call a
 * wrong result a success.
 *
 * This is a converter for pages written to ten rules (`authoring-subset.ts`), at desktop width,
 * one way. It is not an HTML importer for arbitrary pages.
 *
 * The HTML is never written to disk, a database or a log. Callers log only sizes, timings,
 * counts and the verdict.
 */
import type { HTTPRequest, Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import { sanitizeTreeStyles, validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { collectDesignFontFamilies, primaryFontFamily } from "@/lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage } from "@/lib/render/browser";
import { buildRenderDocument, withRenderCsp } from "@/lib/render/render";
import type { AddressLookup } from "@/lib/security/public-address";
import { authoringSubsetText } from "./authoring-subset";
import {
  EXACT_TOLERANCE,
  PIXEL_TOLERANCE,
  boxAgreement,
  diffShare,
  differingPixels,
  explainingBoxes,
  importVerdict,
  isLayoutLoss,
  pixels,
  unexplainedPixels,
  unexplainedRegionBoxes,
  type Pixels,
  type UnexplainedPixels,
} from "./compare";
import {
  INVALID_ROOT_SELECTOR,
  evaluateAtRoot,
  extractDesignTree,
  measureRootInPage,
  type ImportLoss,
  type LossBox,
  type PageBox,
  type TrackedLoss,
} from "./html-to-design";

export type { ImportLoss } from "./html-to-design";

export const IMPORT_LIMITS = {
  /** UTF-8 bytes of the submitted page. */
  htmlBytes: 1024 * 1024,
  selectorChars: 100,
  viewportWidth: 1440,
  initialViewportHeight: 900,
  maxRootWidth: 1440,
  /** A 200,000 px root takes about 1.15 GB to decode for comparison. */
  maxRootHeight: 10_000,
  loadTimeoutMs: 15_000,
  screenshotTimeoutMs: 3_000,
  /** A `data:` image larger than this is removed: embed images by URL. */
  maxDataImageBytes: 64 * 1024,
  /** Convex caps a document at 1 MB and the canvas holds more than one artboard. */
  maxTreeJsonBytes: 256 * 1024,
  deadlineMs: 30_000,
} as const;

const DEFAULT_ROOT_SELECTOR = "#root";
/** The check render's body background (`lib/render/render.ts`): both captures use the same backdrop. */
const BACKDROP_CSS = "html, body { background: #FAFAF8 !important }";

export const TAILWIND_CDN_REASON =
  "this page relies on the Tailwind CDN script, which does not run at import; write plain CSS (rule 10)";
export const MISMATCH_REASON =
  "the converted design does not match the page, and the difference is not explained by a reported loss";

export type ImportCheck = {
  /** Share of compared nodes within 2 px. */
  boxAgreement: number;
  /** Share of pixels differing at tolerance 16. */
  pixelShare: number;
  /** Share differing and outside every loss box. */
  unexplainedShare: number;
  /** Data URL of the re-render, only when asked for. */
  png?: string;
};

export type UnexplainedRegion = {
  box: LossBox;
  /** The deepest converted node covering it. */
  element: string;
};

export type TreeQuality = { nodes: number; depth: number; wrappers: number; fixedWidths: number; absolute: number };

export type HtmlImportResult =
  | {
      ok: false;
      reason: string;
      losses: ImportLoss[];
      rules: string;
      /** Present when the page was converted and compared. */
      check?: ImportCheck;
      /** Up to 5, largest first. */
      unexplainedRegions?: UnexplainedRegion[];
    }
  | {
      ok: true;
      fidelity: "exact" | "with-losses";
      tree: DesignNode;
      losses: ImportLoss[];
      notes: string[];
      check: ImportCheck;
      treeQuality: TreeQuality;
      /** Included when fidelity is not "exact". */
      rules?: string;
    };

export type ImportHtmlInput = { html: string; rootSelector?: string; includeImage?: boolean };

/** What the proof inspects beyond the result: both captures and the compared tree. Never set in production. */
export type ImportInspection = {
  original: Buffer;
  rerender: Buffer;
  tree: DesignNode;
  losses: ImportLoss[];
  /** The boxes the losses that are not layout losses explain (`explainingBoxes`), root coordinates. */
  explainers: Array<Pick<ImportLoss, "box">>;
  screenshotRetries: number;
};

export type ImportHtmlOptions = {
  /** Proofs pass a name resolution stub to `lockDownPage`; no production caller does. */
  lookup?: AddressLookup;
  deadlineMs?: number;
  inspect?: (inspection: ImportInspection) => void;
};

/** Losses as a result reports them: without the pipeline's node bookkeeping. */
const publicLosses = (losses: TrackedLoss[]): ImportLoss[] => losses.map(({ node: _node, key: _key, ...loss }) => loss);

function refusal(reason: string, losses: TrackedLoss[] = [], extra: { check?: ImportCheck; unexplainedRegions?: UnexplainedRegion[] } = {}): HtmlImportResult {
  return { ok: false, reason, losses: publicLosses(losses), rules: authoringSubsetText(), ...extra };
}

/** True when a `<script src>` in the page is the Tailwind CDN (play) script. */
export function usesTailwindCdn(html: string): boolean {
  for (const tag of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = tag[0].match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const value = (src?.[1] ?? src?.[2] ?? src?.[3] ?? "").trim();
    if (!value) continue;
    try {
      const url = new URL(value, "https://page.invalid/");
      if (url.hostname.toLowerCase() === "cdn.tailwindcss.com" || decodeURIComponent(url.pathname).includes("@tailwindcss/browser")) return true;
    } catch {
      if (value.includes("cdn.tailwindcss.com") || value.includes("@tailwindcss/browser")) return true;
    }
  }
  return false;
}

/** Input limits, checked before any browser starts. Null when the input may be loaded. */
export function checkImportInput(input: { html: unknown; rootSelector?: unknown }): string | null {
  if (typeof input.html !== "string") return "html must be a string";
  if (Buffer.byteLength(input.html, "utf8") > IMPORT_LIMITS.htmlBytes) return "html is larger than 1 MB";
  if (input.rootSelector !== undefined && typeof input.rootSelector !== "string") return INVALID_ROOT_SELECTOR;
  if (typeof input.rootSelector === "string" && input.rootSelector.length > IMPORT_LIMITS.selectorChars) return INVALID_ROOT_SELECTOR;
  if (usesTailwindCdn(input.html)) return TAILWIND_CDN_REASON;
  return null;
}

/**
 * Convert one page. A finished import, accepted or refused, is a result; this throws only when
 * the import could not run (no browser, a crash).
 */
export async function importHtml(input: ImportHtmlInput, options: ImportHtmlOptions = {}): Promise<HtmlImportResult> {
  const invalid = checkImportInput(input);
  if (invalid) return refusal(invalid);
  const selector = input.rootSelector?.trim() || DEFAULT_ROOT_SELECTOR;

  let browser: Awaited<ReturnType<typeof launchRenderBrowser>> | null = null;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const launched = await launchRenderBrowser();
    if (finished) {
      await launched.close().catch(() => undefined);
      throw new Error("timed out");
    }
    browser = launched;
    return runImport(launched, input.html, selector, input.includeImage === true, options);
  })();
  work.catch(() => undefined);
  const deadline = new Promise<HtmlImportResult>((resolve) => {
    timer = setTimeout(() => resolve(refusal("timed out: the import took longer than 30 seconds")), options.deadlineMs ?? IMPORT_LIMITS.deadlineMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    finished = true;
    clearTimeout(timer);
    const open = browser as Awaited<ReturnType<typeof launchRenderBrowser>> | null;
    if (open) await open.close().catch(() => undefined);
  }
}

async function preparePage(page: Page, height: number, lookup?: AddressLookup): Promise<void> {
  await lockDownPage(page, "design", { lookup });
  await page.emulateTimezone("UTC");
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
  await page.setViewport({ width: IMPORT_LIMITS.viewportWidth, height, deviceScaleFactor: 1 });
}

/** setContent; null when loaded, else the refusal reason. */
async function loadPage(page: Page, html: string): Promise<string | null> {
  const deadline = performance.now() + IMPORT_LIMITS.loadTimeoutMs;
  const timeoutMessage = "the page did not finish loading within 15 seconds";
  // setContent may never emit Chromium's networkIdle lifecycle event. A
  // cached data: image can even report finished before its request. Track
  // only network traffic here. Load and decode cover inline resources.
  const pending = new Set<HTTPRequest>();
  const started = (request: HTTPRequest) => {
    if (/^https?:/i.test(request.url())) pending.add(request);
  };
  let quietSince = performance.now();
  const finished = (request: HTTPRequest) => {
    if (pending.delete(request)) quietSince = performance.now();
  };
  page.on("request", started);
  page.on("requestfinished", finished);
  page.on("requestfailed", finished);
  try {
    await page.setContent(withRenderCsp(html, "design"), { waitUntil: "load", timeout: IMPORT_LIMITS.loadTimeoutMs });
    // Keep the 500 ms quiet period and the original, shared load deadline.
    quietSince = performance.now();
    for (;;) {
      const now = performance.now();
      if (now >= deadline) return timeoutMessage;
      const wait = pending.size ? 50 : quietSince + 500 - now;
      if (wait <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(wait, deadline - now)));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return /time(?:d )?out/i.test(message) ? timeoutMessage : "the page could not be loaded";
  } finally {
    page.off("request", started);
    page.off("requestfinished", finished);
    page.off("requestfailed", finished);
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.evaluate(() => Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null)))));
  return null;
}

/** One element screenshot, or an error after 3 seconds. */
async function captureOnce(page: Page, selector: string): Promise<Buffer> {
  const handle = await page.$(selector);
  if (!handle) throw new Error("screenshot target missing");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const shot = handle.screenshot({ type: "png", captureBeyondViewport: true });
    shot.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("screenshot timed out")), IMPORT_LIMITS.screenshotTimeoutMs);
    });
    return Buffer.from(await Promise.race([shot, timeout]));
  } finally {
    clearTimeout(timer);
    handle.dispose().catch(() => undefined);
  }
}

/**
 * An element screenshot with a 3 second timeout and one retry (finding T-26: Chromium's element
 * screenshot sometimes stalls for about 8 s). A capture stalled on one page holds that page's
 * next capture too, so the retry runs on a fresh page that `reopen` loads the same way.
 */
async function screenshotOf(page: Page, selector: string, reopen: () => Promise<Page>, onRetry: () => void): Promise<Buffer> {
  try {
    return await captureOnce(page, selector);
  } catch {
    onRetry();
    const fresh = await reopen();
    try {
      return await captureOnce(fresh, selector);
    } finally {
      await fresh.close().catch(() => undefined);
    }
  }
}

/** The check render's backdrop, injected into the original after its background was read. */
async function injectBackdrop(page: Page): Promise<void> {
  await page.evaluate((css: string) => {
    const style = document.createElement("style");
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }, BACKDROP_CSS);
}

type PageFacts = {
  metaRefresh: boolean;
  rootBackground: string | null;
  html: { color: string; image: string };
  body: { color: string; image: string };
  scripts: Array<{ src: string }>;
  stylesheets: string[];
  imports: string[];
  hints: Array<{ rel: string; href: string }>;
};

/** What lies outside the root, read before the backdrop is injected. Runs in the page. */
function pageFactsInPage(rootSelector: string): PageFacts {
  let root: Element | null = null;
  try {
    root = document.querySelector(rootSelector);
  } catch {
    root = null;
  }
  const bg = (el: Element) => {
    const s = getComputedStyle(el);
    return { color: s.backgroundColor, image: s.backgroundImage };
  };
  const imports: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules;
    } catch {
      rules = null;
    }
    for (const rule of Array.from(rules ?? [])) {
      if (rule instanceof CSSImportRule) {
        try {
          imports.push(new URL(rule.href, sheet.href || document.baseURI).href);
        } catch {
          imports.push(rule.href);
        }
      }
    }
  }
  const hintRels = ["preconnect", "dns-prefetch", "prefetch", "prerender", "preload", "modulepreload"];
  return {
    metaRefresh: Array.from(document.querySelectorAll("meta[http-equiv]")).some((meta) => (meta.getAttribute("http-equiv") || "").toLowerCase() === "refresh"),
    rootBackground: root ? JSON.stringify(bg(root)) : null,
    html: bg(document.documentElement),
    body: document.body ? bg(document.body) : { color: "rgba(0, 0, 0, 0)", image: "none" },
    scripts: Array.from(document.querySelectorAll("script")).map((script) => ({ src: script.getAttribute("src") || "" })),
    stylesheets: Array.from(document.querySelectorAll("link")).filter((link) => link.relList.contains("stylesheet")).map((link) => link.href),
    imports,
    hints: Array.from(document.querySelectorAll("link"))
      .map((link) => ({ rel: Array.from(link.relList).find((rel) => hintRels.includes(rel.toLowerCase())) || "", href: link.getAttribute("href") || "" }))
      .filter((hint) => hint.rel),
  };
}

/** Families that `document.fonts` says are not loaded. Runs in the page. */
async function unloadedFontsInPage(families: string[]): Promise<string[]> {
  const missing: string[] = [];
  for (const family of families) {
    let available = true;
    try {
      const faces = [...document.fonts].filter((face) => face.family.replace(/["']/g, "") === family);
      available = document.fonts.check(`16px "${family}"`) && (faces.length === 0 || faces.some((face) => face.status === "loaded"));
    } catch {
      available = true;
    }
    if (!available) missing.push(family);
  }
  return missing;
}

/** Whether each `data:` URL decodes as an image. Runs in the page. */
async function dataUrlsDecodeInPage(urls: string[]): Promise<boolean[]> {
  return Promise.all(
    urls.map(async (url) => {
      const image = new Image();
      image.src = url;
      const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000));
      const decoded = image.decode().then(() => image.naturalWidth > 0, () => false);
      return Promise.race([decoded, timeout]);
    }),
  );
}

/** Page boxes of every `[data-node-id]` element in the check render. Runs in the page. */
function renderedBoxesInPage(): Record<string, { x: number; y: number; width: number; height: number }> {
  const out: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"))) {
    const r = element.getBoundingClientRect();
    out[element.dataset.nodeId!] = { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
  }
  return out;
}

const walk = (node: DesignNode, visit: (node: DesignNode, parent: DesignNode | null) => void, parent: DesignNode | null = null) => {
  visit(node, parent);
  for (const child of node.children ?? []) walk(child, visit, node);
};

/** Imported text normally has its own computed font. Avoid fetching an
 * unrelated webfont for a page that uses only system fonts. The renderer
 * still requests every declared webfont and any required symbol faces. */
export function buildImportCheckDocument(tree: DesignNode): string {
  let includeBaseFont = false;
  walk(tree, (node) => {
    if (node.type !== "text" && node.type !== "button" && node.type !== "input") return;
    const stack = node.style?.fontFamily;
    if (typeof stack !== "string" || !primaryFontFamily(stack)) includeBaseFont = true;
  });
  return buildRenderDocument(tree, { includeBaseFont });
}

const toBox = (box: PageBox | undefined): LossBox | null => (box ? { x: box.x, y: box.y, width: box.w, height: box.h } : null);

/** Remove a node from its parent's children. */
function removeNode(tree: DesignNode, id: string): boolean {
  let removed = false;
  walk(tree, (node) => {
    if (!node.children) return;
    const next = node.children.filter((child) => child.id !== id);
    if (next.length !== node.children.length) {
      node.children = next;
      removed = true;
    }
  });
  return removed;
}

const nodeLabel = (node: DesignNode) => `${node.type} "${String(node.name ?? "").slice(0, 40)}" (${node.id})`;

/** "1fr 1fr" -> "repeat(2, 1fr)": the validator's normal form, not a rewrite. */
const isGridNormalForm = (before: unknown, after: unknown) =>
  typeof before === "string" && typeof after === "string" && /^1fr(\s+1fr)+$/.test(before.trim()) && after === `repeat(${before.trim().split(/\s+/).length}, 1fr)`;

/**
 * Losses for what `validateAndNormalizeDesignTree` and `sanitizeTreeStyles` changed, by node id:
 * a node removed; a top-level style key removed or changed. `display` removed together with
 * `gridTemplate` is one loss; a `gridTemplate` that only moved to the validator's normal form is
 * none.
 */
export function validatorRewrites(before: DesignNode, after: DesignNode, boxes: Record<string, PageBox | LossBox | undefined>): TrackedLoss[] {
  const afterById = new Map<string, DesignNode>();
  walk(after, (node) => afterById.set(node.id, node));
  const losses: TrackedLoss[] = [];
  const boxOf = (id: string): LossBox | null => {
    const box = boxes[id];
    if (!box) return null;
    return "w" in box ? { x: box.x, y: box.y, width: box.w, height: box.h } : box;
  };
  walk(before, (node) => {
    const next = afterById.get(node.id);
    if (!next) {
      losses.push({ kind: "validator-rewrite", element: nodeLabel(node), detail: "the node was removed by the design validator", box: boxOf(node.id), rule: null, node: node.id });
      return;
    }
    const a = (node.style ?? {}) as Record<string, unknown>;
    const b = (next.style ?? {}) as Record<string, unknown>;
    const gridDropped = "gridTemplate" in a && !("gridTemplate" in b);
    for (const key of Object.keys(a)) {
      if (gridDropped && key === "display" && !("display" in b)) continue;
      if (key === "gridTemplate" && isGridNormalForm(a[key], b[key])) continue;
      if (!(key in b)) {
        const detail = key === "gridTemplate"
          ? `grid template "${String(a[key])}" is not accepted, so the container lost its grid layout`
          : `style ${key} was removed by the design validator`;
        losses.push({ kind: "validator-rewrite", element: nodeLabel(node), detail, box: boxOf(node.id), rule: key === "gridTemplate" ? 2 : null, node: node.id, key });
      } else if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
        losses.push({ kind: "validator-rewrite", element: nodeLabel(node), detail: `style ${key} was changed by the design validator`, box: boxOf(node.id), rule: null, node: node.id, key });
      }
    }
  });
  return losses;
}

/**
 * Validate and sanitise as an agent write does, with node names replaced by ids in the copy that
 * is validated (the validator logs node names, and names come from page text), then restored.
 */
export function validateImportedTree(tree: DesignNode): { ok: true; tree: DesignNode } | { ok: false; reason: string } {
  const copy = structuredClone(tree);
  const names = new Map<string, string>();
  walk(copy, (node) => {
    names.set(node.id, node.name);
    node.name = node.id;
  });
  const validated = validateAndNormalizeDesignTree(copy);
  if (!validated.ok) return validated;
  const sanitized = sanitizeTreeStyles(validated.tree);
  walk(sanitized, (node) => {
    const name = names.get(node.id);
    if (name !== undefined) node.name = name;
  });
  return { ok: true, tree: sanitized };
}

function treeQuality(tree: DesignNode): TreeQuality {
  const quality = { nodes: 0, depth: 0, wrappers: 0, fixedWidths: 0, absolute: 0 };
  const visit = (node: DesignNode, depth: number) => {
    quality.nodes++;
    quality.depth = Math.max(quality.depth, depth);
    if (node.id.startsWith("wrap-")) quality.wrappers++;
    if (typeof node.style?.width === "number") quality.fixedWidths++;
    if (node.style?.position === "absolute") quality.absolute++;
    for (const child of node.children ?? []) visit(child, depth + 1);
  };
  visit(tree, 1);
  return quality;
}

async function runImport(
  browser: Awaited<ReturnType<typeof launchRenderBrowser>>,
  html: string,
  selector: string,
  includeImage: boolean,
  options: ImportHtmlOptions,
): Promise<HtmlImportResult> {
  const losses: TrackedLoss[] = [];

  // 3. Load, locked down, with the render content policy.
  const page = await browser.newPage();
  const loaded = new Set<string>();
  page.on("requestfinished", (request: HTTPRequest) => {
    const status = request.response()?.status() ?? 0;
    if (status >= 200 && status < 300) loaded.add(request.url());
  });
  await preparePage(page, IMPORT_LIMITS.initialViewportHeight, options.lookup);
  const loadError = await loadPage(page, html);
  if (loadError) return refusal(loadError);
  const facts = await evaluateAtRoot(page, pageFactsInPage, selector);
  if (page.url() !== "about:blank" || facts.metaRefresh) {
    return refusal("the page navigates away (meta refresh); remove it");
  }
  for (const script of facts.scripts) {
    losses.push({ kind: "script", element: "<script>", detail: `script ${script.src ? `from ${script.src.slice(0, 80)} ` : ""}did not run (page JavaScript is off at import)`, box: null, rule: 10 });
  }
  for (const hint of facts.hints) {
    losses.push({ kind: "resource-hint", element: "<link>", detail: `link rel="${hint.rel}" to ${hint.href.slice(0, 80)} is ignored at import`, box: null, rule: null });
  }
  for (const url of [...facts.stylesheets, ...facts.imports]) {
    if (!loaded.has(url)) {
      losses.push({ kind: "blocked-resource", element: facts.stylesheets.includes(url) ? "<link>" : "@import", detail: `stylesheet ${url.slice(0, 80)} was not loaded (only font stylesheets from Google Fonts or Fontshare are)`, box: null, rule: 8 });
    }
  }

  // 4. Same backdrop as the check render; a page background outside the root is a loss.
  if (facts.rootBackground !== null) {
    const hasBackground = (bg: { color: string; image: string }) => !/rgba\([^)]*,\s*0\)$|^transparent$/.test(bg.color) || bg.image !== "none";
    for (const [tag, bg] of [["html", facts.html], ["body", facts.body]] as const) {
      if (hasBackground(bg) && JSON.stringify(bg) !== facts.rootBackground) {
        losses.push({ kind: "body-style", element: `<${tag}>`, detail: `the page background is set on ${tag}; set it on #root (rule 1)`, box: null, rule: 1 });
        break;
      }
    }
  }
  await injectBackdrop(page);

  // 5. Size: refuse a root too large to compare; set the viewport height once.
  const root = await evaluateAtRoot(page, measureRootInPage, selector);
  if ("error" in root) return refusal(root.error, losses);
  if (root.width > IMPORT_LIMITS.maxRootWidth) return refusal(`the root is wider than ${IMPORT_LIMITS.maxRootWidth} px`, losses);
  if (root.height > IMPORT_LIMITS.maxRootHeight) return refusal(`the root is taller than ${IMPORT_LIMITS.maxRootHeight} px`, losses);
  // The viewport grows to the root's bottom edge: a root pushed far down (body margin or padding)
  // would need as large a capture as a root that tall.
  if (root.y + root.height > IMPORT_LIMITS.maxRootHeight) {
    return refusal(`the root ends ${Math.round(root.y + root.height)} px below the top of the page, past the ${IMPORT_LIMITS.maxRootHeight} px limit; remove the space above it`, losses);
  }
  const viewportHeight = Math.max(1, Math.ceil(root.y + root.height));
  await page.setViewport({ width: IMPORT_LIMITS.viewportWidth, height: viewportHeight, deviceScaleFactor: 1 });

  // 6. Screenshot the original, clipped to the root. A retry loads the page again on a fresh page.
  let screenshotRetries = 0;
  const originalPng = await screenshotOf(
    page,
    selector,
    async () => {
      const fresh = await browser.newPage();
      await preparePage(fresh, viewportHeight, options.lookup);
      const error = await loadPage(fresh, html);
      if (error) throw new Error(`screenshot retry: ${error}`);
      await injectBackdrop(fresh);
      return fresh;
    },
    () => screenshotRetries++,
  );

  // 7. Convert in the page.
  const extracted = await evaluateAtRoot(page, extractDesignTree, selector);
  if ("error" in extracted) return refusal(extracted.error, losses);
  let tree = extracted.tree;
  const { boxes, stats } = extracted;
  losses.push(...extracted.losses);
  // Converter boxes are page coordinates; a result reports root coordinates.
  const rootBox = boxes[tree.id];
  const inRootCoordinates = () =>
    losses.map((loss) => ({ ...loss, box: loss.box && rootBox ? { x: loss.box.x - rootBox.x, y: loss.box.y - rootBox.y, width: loss.box.width, height: loss.box.height } : loss.box }));

  // 8. What actually loaded, decided by a positive list.
  for (const [id, ok] of Object.entries(extracted.imageLoaded)) {
    if (ok) continue;
    let image: DesignNode | null = null;
    walk(tree, (node) => {
      if (node.id === id) image = node;
    });
    if (image && removeNode(tree, id)) {
      losses.push({ kind: "blocked-resource", element: nodeLabel(image), detail: "the image did not load, so it was removed (use a public https image)", box: toBox(boxes[id]), rule: null });
    }
  }
  const covers: DesignNode[] = [];
  walk(tree, (node) => {
    if (typeof node.style?.coverImage === "string") covers.push(node);
  });
  const dataCovers = covers.filter((node) => node.style.coverImage!.startsWith("data:"));
  const dataDecoded = dataCovers.length ? await page.evaluate(dataUrlsDecodeInPage, dataCovers.map((node) => node.style.coverImage!)) : [];
  for (const node of covers) {
    const url = node.style.coverImage!;
    const ok = url.startsWith("data:") ? dataDecoded[dataCovers.indexOf(node)] === true : loaded.has(url);
    if (ok) continue;
    delete node.style.coverImage;
    delete node.style.coverSize;
    delete node.style.coverPosition;
    losses.push({ kind: "blocked-resource", element: nodeLabel(node), detail: "the background image did not load, so it was removed (use a public https image)", box: toBox(boxes[node.id]), rule: null });
  }
  const families = new Set<string>();
  walk(tree, (node) => {
    if (typeof node.style?.fontFamily !== "string") return;
    const family = primaryFontFamily(node.style.fontFamily);
    if (family) families.add(family);
  });
  for (const family of await page.evaluate(unloadedFontsInPage, [...families])) {
    losses.push({ kind: "blocked-resource", element: `font "${family.slice(0, 40)}"`, detail: `the font family "${family}" did not load`, box: null, rule: null });
  }

  // 9. Validate and sanitise; report what they changed.
  const validated = validateImportedTree(tree);
  if (!validated.ok) return refusal(`the design validator refused the tree: ${validated.reason}`, inRootCoordinates());
  losses.push(...validatorRewrites(tree, validated.tree, boxes));
  tree = validated.tree;

  // 10. Tree size.
  const tooLarge: DesignNode[] = [];
  walk(tree, (node) => {
    const src = node.type === "image" ? node.content?.src : undefined;
    if (typeof src === "string" && src.startsWith("data:") && src.length > IMPORT_LIMITS.maxDataImageBytes) tooLarge.push(node);
    const cover = node.style?.coverImage;
    if (typeof cover === "string" && cover.startsWith("data:") && cover.length > IMPORT_LIMITS.maxDataImageBytes) {
      delete node.style.coverImage;
      delete node.style.coverSize;
      delete node.style.coverPosition;
      losses.push({ kind: "large-image", element: nodeLabel(node), detail: `a ${Math.round(cover.length / 1024)} KB data: background image was removed; embed images by URL`, box: toBox(boxes[node.id]), rule: null });
    }
  });
  for (const node of tooLarge) {
    removeNode(tree, node.id);
    losses.push({ kind: "large-image", element: nodeLabel(node), detail: `a ${Math.round(String(node.content?.src).length / 1024)} KB data: image was removed; embed images by URL`, box: toBox(boxes[node.id]), rule: null });
  }
  const treeBytes = Buffer.byteLength(JSON.stringify(tree), "utf8");
  if (treeBytes > IMPORT_LIMITS.maxTreeJsonBytes) {
    return refusal(`the converted design is ${Math.round(treeBytes / 1024)} KB, over the 256 KB limit`, inRootCoordinates());
  }

  // 11. Check render: same browser, a second page, the same lockdown and viewport. Under plan 028
  // each page has its own 40 MB and 200-request budget, so one import can fetch up to twice that.
  const openCheck = async () => {
    const opened = await browser.newPage();
    await preparePage(opened, viewportHeight, options.lookup);
    const error = await loadPage(opened, buildImportCheckDocument(tree));
    if (error) throw new Error(`check render: ${error}`);
    await opened.evaluate(async (fontFamilies: string[]) => {
      await Promise.all(fontFamilies.map((family) => document.fonts.load(`16px "${family}"`).catch(() => [])));
      await document.fonts.ready;
    }, collectDesignFontFamilies(tree));
    return opened;
  };
  const check = await openCheck();
  const rendered = await check.evaluate(renderedBoxesInPage);
  const rerenderPng = await screenshotOf(check, `[data-node-id="${tree.id}"]`, openCheck, () => screenshotRetries++);

  // 12. Compare, in root coordinates.
  const rootLosses = inRootCoordinates();
  const originalBoxes: Record<string, LossBox> = {};
  for (const [id, box] of Object.entries(boxes)) originalBoxes[id] = { x: box.x, y: box.y, width: box.w, height: box.h };
  const agreement = boxAgreement(tree, originalBoxes, rendered, new Set(stats.richTextNodes));
  const explainers = explainingBoxes(rootLosses);
  const [pa, pb] = await Promise.all([pixels(originalPng), pixels(rerenderPng)]);
  const unexplained = unexplainedPixels(pa, pb, explainers, PIXEL_TOLERANCE);
  const differingAtExact = differingPixels(pa, pb, EXACT_TOLERANCE);
  const fidelity = importVerdict({
    losses: rootLosses.length,
    boxedLosses: rootLosses.filter((loss) => loss.box).length,
    boxAgreement: agreement.share,
    unexplainedShare: unexplained.share,
    differingAtExactTolerance: differingAtExact,
  });
  const checkResult: ImportCheck = {
    boxAgreement: agreement.share,
    pixelShare: diffShare(pa, pb, PIXEL_TOLERANCE),
    unexplainedShare: unexplained.share,
    ...(includeImage ? { png: `data:image/png;base64,${rerenderPng.toString("base64")}` } : {}),
  };
  options.inspect?.({ original: originalPng, rerender: rerenderPng, tree, losses: publicLosses(rootLosses), explainers, screenshotRetries });

  if (fidelity === "refuse") {
    const regions = refusalRegions(pa, pb, explainers, unexplained, agreement.misses, originalBoxes, rootBox ? { x: rootBox.x, y: rootBox.y } : { x: 0, y: 0 });
    const unexplainedRegions = regions.map((box) => ({ box, element: deepestCovering(tree, originalBoxes, rootBox, box) }));
    return refusal(mismatchReason(rootLosses), rootLosses, { check: checkResult, unexplainedRegions });
  }
  return {
    ok: true,
    fidelity,
    tree,
    losses: publicLosses(rootLosses),
    notes: extracted.notes,
    check: checkResult,
    treeQuality: treeQuality(tree),
    ...(fidelity === "exact" ? {} : { rules: authoringSubsetText() }),
  };
}

/**
 * The refusal reason after comparing. Layout losses explain no pixels, so when any is present the
 * reason names them: they are what the agent has to rewrite.
 */
export function mismatchReason(losses: TrackedLoss[]): string {
  // Converter losses name an element of the page; a validator rewrite names its node by id only.
  const where = (loss: TrackedLoss) =>
    loss.kind === "validator-rewrite" ? `node ${loss.node ?? "?"}` : loss.element.startsWith("<") ? loss.element.split(/[\s>]/)[0] + ">" : loss.element.slice(0, 40);
  const what = (loss: TrackedLoss) => (loss.kind === "validator-rewrite" ? `${loss.key} rewrite` : loss.kind);
  const layout = [...new Set(losses.filter(isLayoutLoss).map((loss) => `${what(loss)} on ${where(loss)} (${layoutAdvice(loss)})`))];
  if (layout.length === 0) return MISMATCH_REASON;
  const named = layout.length > 3 ? `${layout.slice(0, 3).join(", ")} and ${layout.length - 3} more` : layout.join(", ");
  return `${MISMATCH_REASON}; layout features the canvas cannot reproduce: ${named}`;
}

/** How to rewrite one layout feature so it converts. */
function layoutAdvice(loss: TrackedLoss): string {
  if (loss.kind === "flex-grow" || loss.kind === "auto-margin") return "use fixed sizes or gap";
  if (loss.kind === "list-marker") return "remove the markers or draw them as text";
  switch (loss.key) {
    case "gridTemplate":
    case "gridTemplateRows":
      return "use px, fr or % tracks";
    case "display":
      return "use display flex or grid";
    case "gap":
      return "use one or two gap lengths in px";
    case "position":
      return "use relative or absolute positioning, or none";
    default:
      return "use plain px or % values";
  }
}

/**
 * Where a refused import differs: unexplained pixels at tolerance 16; with no losses, any pixel
 * over tolerance 4 (that is what refused it); failing both, the boxes of nodes that moved.
 */
function refusalRegions(
  pa: Pixels,
  pb: Pixels,
  losses: Array<Pick<ImportLoss, "box">>,
  unexplained: UnexplainedPixels,
  misses: string[],
  originalBoxes: Record<string, LossBox>,
  root: { x: number; y: number },
): LossBox[] {
  let regions = unexplainedRegionBoxes(unexplained);
  if (regions.length === 0) regions = unexplainedRegionBoxes(unexplainedPixels(pa, pb, losses, EXACT_TOLERANCE));
  if (regions.length === 0) {
    regions = misses
      .map((miss) => originalBoxes[miss.split(/[ :]/)[0]!])
      .filter((box): box is LossBox => Boolean(box))
      .slice(0, 5)
      .map((box) => ({ x: box.x - root.x, y: box.y - root.y, width: box.width, height: box.height, pixels: 0 }));
  }
  return regions.map(({ x, y, width, height }) => ({ x, y, width, height }));
}

/** The deepest converted node whose original box holds the region's centre. */
function deepestCovering(tree: DesignNode, boxes: Record<string, LossBox>, rootBox: PageBox | undefined, region: LossBox): string {
  const cx = region.x + region.width / 2 + (rootBox?.x ?? 0);
  const cy = region.y + region.height / 2 + (rootBox?.y ?? 0);
  let best: { node: DesignNode; depth: number } = { node: tree, depth: 0 };
  const visit = (node: DesignNode, depth: number) => {
    const box = boxes[node.id];
    if (box && cx >= box.x && cx <= box.x + box.width && cy >= box.y && cy <= box.y + box.height && depth >= best.depth) best = { node, depth };
    for (const child of node.children ?? []) visit(child, depth + 1);
  };
  visit(tree, 0);
  return nodeLabel(best.node);
}
