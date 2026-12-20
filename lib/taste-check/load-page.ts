import type { Browser } from "puppeteer-core";
import { launchRenderBrowser, lockDownPage } from "@/lib/render/browser";
import { withRenderCsp } from "@/lib/render/render";
import { collectPageFacts, MAX_ELEMENTS } from "./collect-in-page";
import { TasteCheckRefusal, type PageFacts } from "./types";

const LOAD_TIMEOUT_MS = 15_000;
const CHECK_DEADLINE_MS = 40_000;
const MAX_DOCUMENT_HEIGHT_PX = 20_000;
const VIEWPORT_HEIGHT_PX = 900;

export type OverflowEntry = {
  width: number;
  overflowPx: number;
  element?: string;
};

/**
 * Self-contained in-page overflow check. Must not reference anything outside its own body.
 */
function measureOverflowInPage(viewportWidth: number): { overflowPx: number; element?: string } | null {
  const scroller = document.scrollingElement || document.documentElement;
  const scrollWidth = scroller.scrollWidth;
  if (scrollWidth <= viewportWidth + 1) return null;

  const EXCLUDED_TAGS = new Set(["script", "style", "template", "noscript"]);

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

  const isVisiblePast = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase();
    if (EXCLUDED_TAGS.has(tag)) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility !== "visible") return false;
    const opacity = parseFloat(cs.opacity);
    if (!Number.isFinite(opacity) || opacity <= 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > viewportWidth + 0.5;
  };

  let culprit: string | undefined;
  const walk = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase();
    if (EXCLUDED_TAGS.has(tag)) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none") return false;
    const opacity = parseFloat(cs.opacity);
    if (!Number.isFinite(opacity) || opacity <= 0) return false;

    let anyChildPast = false;
    const children = el.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (isVisiblePast(child)) anyChildPast = true;
    }

    if (el !== document.body && isVisiblePast(el) && !anyChildPast) {
      culprit = keyFor(el);
      return true;
    }

    for (let i = 0; i < children.length; i++) {
      if (walk(children[i]!)) return true;
    }
    return false;
  };

  if (document.body) walk(document.body);

  const overflowPx = Math.round(scrollWidth - viewportWidth);
  return culprit ? { overflowPx, element: culprit } : { overflowPx };
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || /timed?\s*out/i.test(error.message);
}

/**
 * Load an HTML document in a locked-down headless Chromium page, collect DOM/style facts
 * at `widths[0]`, and check horizontal overflow at any additional widths.
 */
export async function measurePage(input: {
  html: string;
  rootSelector: string;
  mode: "html" | "artboard";
  widths: number[];
}): Promise<{ facts: PageFacts; overflow: OverflowEntry[] }> {
  let browser: Browser | null = null;
  let timedOut = false;

  const closeBrowser = async () => {
    const b = browser;
    browser = null;
    if (b) await b.close().catch(() => undefined);
  };

  const run = async (): Promise<{ facts: PageFacts; overflow: OverflowEntry[] }> => {
    const launched = await launchRenderBrowser();
    if (timedOut) {
      await launched.close().catch(() => undefined);
      throw new TasteCheckRefusal("the check timed out");
    }
    browser = launched;

    const page = await launched.newPage();
    await lockDownPage(page, "design");
    await page.emulateTimezone("UTC");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    await page.setViewport({ width: input.widths[0]!, height: VIEWPORT_HEIGHT_PX, deviceScaleFactor: 1 });

    try {
      await page.setContent(withRenderCsp(input.html, "design"), {
        waitUntil: "load",
        timeout: LOAD_TIMEOUT_MS,
      });
      // The design policy disables page scripts. Measure once the static page
      // and the fonts used by its layout are ready.
      await page.evaluate(async () => { await document.fonts.ready; });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new TasteCheckRefusal("the page timed out while loading");
      }
      throw error;
    }

    if (page.url() !== "about:blank") {
      throw new TasteCheckRefusal("the page navigated away from about:blank");
    }

    // tsx-compiled functions reference __name; define a no-op helper before evaluating any function.
    await page.evaluate("globalThis.__name = globalThis.__name || ((fn) => fn)");

    const rawFacts = await page.evaluate(
      collectPageFacts,
      input.rootSelector,
      MAX_ELEMENTS,
      input.mode,
    );

    if ("error" in rawFacts) {
      if (rawFacts.error === "invalid-selector") {
        throw new TasteCheckRefusal("rootSelector is not a valid selector");
      }
      throw new TasteCheckRefusal("no element matches rootSelector");
    }

    if (rawFacts.truncated) {
      throw new TasteCheckRefusal("the page has more than 5,000 visible elements");
    }
    if (rawFacts.document.height > MAX_DOCUMENT_HEIGHT_PX) {
      throw new TasteCheckRefusal("the page is taller than 20,000 px");
    }
    if (!rawFacts.elements.some((el) => el.textLength > 0 || el.isImage)) {
      throw new TasteCheckRefusal(
        "the page rendered empty; scripts do not run here, so send the built HTML with its CSS inline",
      );
    }

    const overflow: OverflowEntry[] = [];
    for (const width of input.widths.slice(1)) {
      await page.setViewport({ width, height: VIEWPORT_HEIGHT_PX, deviceScaleFactor: 1 });
      const check = await page.evaluate(measureOverflowInPage, width);
      if (check) {
        const entry: OverflowEntry = { width, overflowPx: check.overflowPx };
        if (check.element !== undefined) entry.element = check.element;
        overflow.push(entry);
      }
    }

    return { facts: rawFacts, overflow };
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new TasteCheckRefusal("the check timed out"));
    }, CHECK_DEADLINE_MS);
  });

  const work = run();
  // Prevent an unhandled rejection if the deadline fires while work is still settling.
  work.catch(() => undefined);

  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    await closeBrowser();
  }
}
