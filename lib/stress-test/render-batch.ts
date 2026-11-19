import type { Browser, Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import {
  collectDesignFontFamilies,
  SYMBOL_FALLBACK_FAMILIES,
  treeUsesUnicodeSymbols,
} from "@/lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage } from "@/lib/render/browser";
import { measureRenderedNodes, type RenderMetrics } from "@/lib/render/measure";
import { buildRenderDocument, withRenderCsp } from "@/lib/render/render";
import type { RenderedNode } from "@/lib/render/types";

const PER_RECIPE_TIMEOUT_MS = 10_000;
const MIN_REMAINING_MS = 1_500;

/**
 * `measureRenderedNodes` serialized into the page, measuring node boxes from `<body>` and
 * document dimensions from the scrolling element. Matches `lib/render/render.ts`.
 */
const MEASURE_IN_PAGE = `(() => {
  globalThis.__name = globalThis.__name || ((fn) => fn);
  const measured = (${measureRenderedNodes.toString()})(document.body, 1);
  const scroller = document.scrollingElement || document.documentElement;
  return { ...measured, document: { width: scroller.scrollWidth, height: scroller.scrollHeight } };
})()`;

export type StressRenderAttempt = {
  metrics: RenderMetrics | null;
  timedOut: boolean;
  unavailable: boolean;
};

export type StressRenderSession = {
  render: (
    tree: DesignNode,
    viewport: { width: number; height: number },
  ) => Promise<StressRenderAttempt>;
  close: () => Promise<void>;
  getLaunchCount: () => number;
};

/**
 * Single-browser locked-down render session for a stress-test matrix run.
 *
 * Lazily launches at most ONE Chromium instance via `launchRenderBrowser()`, opens a fresh
 * locked-down page (`lockDownPage(page, "design")` + `withRenderCsp(...)`) per recipe,
 * measures DOM node boxes without full-page PNG encoding, and enforces a hard deadline across
 * launch and every recipe render.
 */
export function createStressRenderSession(deadlineAt: number): StressRenderSession {
  let browser: Browser | null = null;
  let browserUnavailable = false;
  let expired = false;
  let launchCount = 0;

  const closeBrowser = async (): Promise<void> => {
    const active = browser;
    browser = null;
    if (!active) return;
    await active.close().catch(() => undefined);
  };

  const ensureBrowser = async (): Promise<
    { ok: true; browser: Browser } | { ok: false; timedOut: boolean; unavailable: boolean }
  > => {
    if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
      browserUnavailable = true;
      return { ok: false, timedOut: false, unavailable: true };
    }
    if (browserUnavailable) {
      return { ok: false, timedOut: false, unavailable: true };
    }
    const remaining = deadlineAt - Date.now();
    if (expired || remaining < MIN_REMAINING_MS) {
      expired = true;
      return { ok: false, timedOut: true, unavailable: false };
    }
    if (browser && browser.connected) {
      return { ok: true, browser };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadlineHit = false;
    const launchPromise = launchRenderBrowser().then(
      (b) => ({ kind: "launched" as const, browser: b }),
      (err: unknown) => ({ kind: "error" as const, err }),
    );
    const deadlinePromise = new Promise<{ kind: "timeout" }>((resolve) => {
      timer = setTimeout(() => {
        deadlineHit = true;
        resolve({ kind: "timeout" });
      }, Math.max(1, remaining));
    });

    try {
      const outcome = await Promise.race([launchPromise, deadlinePromise]);
      if (outcome.kind === "timeout") {
        expired = true;
        // If Chromium finishes launching after the deadline, close it immediately so no zombie process leaks.
        void launchPromise.then((late) => {
          if (late.kind === "launched") {
            void late.browser.close().catch(() => undefined);
          }
        });
        return { ok: false, timedOut: true, unavailable: false };
      }
      if (outcome.kind === "error") {
        browserUnavailable = true;
        console.warn(
          "[stress-test] Render browser unavailable:",
          outcome.err instanceof Error ? outcome.err.message : String(outcome.err),
        );
        return { ok: false, timedOut: false, unavailable: true };
      }
      if (deadlineHit || deadlineAt - Date.now() < MIN_REMAINING_MS) {
        expired = true;
        await outcome.browser.close().catch(() => undefined);
        return { ok: false, timedOut: true, unavailable: false };
      }
      browser = outcome.browser;
      launchCount += 1;
      return { ok: true, browser };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const render = async (
    tree: DesignNode,
    viewport: { width: number; height: number },
  ): Promise<StressRenderAttempt> => {
    if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
      return { metrics: null, timedOut: false, unavailable: true };
    }
    if (expired || deadlineAt - Date.now() < MIN_REMAINING_MS) {
      expired = true;
      await closeBrowser();
      return { metrics: null, timedOut: true, unavailable: false };
    }

    const ready = await ensureBrowser();
    if (!ready.ok) {
      return { metrics: null, timedOut: ready.timedOut, unavailable: ready.unavailable };
    }

    const remainingMs = deadlineAt - Date.now();
    if (expired || remainingMs < MIN_REMAINING_MS) {
      expired = true;
      await closeBrowser();
      return { metrics: null, timedOut: true, unavailable: false };
    }

    const activeBrowser = ready.browser;
    const pageTimeoutMs = Math.min(PER_RECIPE_TIMEOUT_MS, remainingMs);
    let page: Page | null = null;
    let cancelled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let perRecipeTimer: ReturnType<typeof setTimeout> | undefined;

    const work = async (): Promise<RenderMetrics | null> => {
      const opened = await activeBrowser.newPage();
      page = opened;
      if (cancelled) {
        await opened.close().catch(() => undefined);
        return null;
      }
      await lockDownPage(opened, "design");
      await opened.emulateTimezone("UTC");
      await opened.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await opened.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
      await opened.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1 });
      if (cancelled) return null;
      await opened.setContent(withRenderCsp(buildRenderDocument(tree), "design"), {
        waitUntil: "load",
        timeout: pageTimeoutMs,
      });

      if (cancelled) return null;
      const fontFamilies = [
        ...collectDesignFontFamilies(tree),
        ...(treeUsesUnicodeSymbols(tree) ? SYMBOL_FALLBACK_FAMILIES : []),
      ];
      await opened.evaluate(async (families: string[]) => {
        await Promise.all(families.map((family) => document.fonts.load(`16px "${family}"`).catch(() => [])));
        await document.fonts.ready;
      }, fontFamilies);
      if (cancelled) return null;
      await opened.evaluate(() =>
        Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null)))),
      );

      if (cancelled) return null;
      const measured = (await opened.evaluate(MEASURE_IN_PAGE)) as {
        nodes: Record<string, RenderedNode>;
        document: { width: number; height: number };
      };
      return {
        viewport: { width: viewport.width },
        document: measured.document,
        nodes: measured.nodes,
      };
    };

    const workPromise = work().then(
      (metrics) => ({ kind: "ok" as const, metrics }),
      (err: unknown) => ({ kind: "error" as const, err }),
    );
    const deadlinePromise = new Promise<{ kind: "deadline" }>((resolve) => {
      deadlineTimer = setTimeout(() => resolve({ kind: "deadline" }), Math.max(1, remainingMs));
    });
    const perRecipePromise = new Promise<{ kind: "recipe-timeout" }>((resolve) => {
      perRecipeTimer = setTimeout(() => resolve({ kind: "recipe-timeout" }), Math.max(1, pageTimeoutMs));
    });

    try {
      const outcome = await Promise.race([workPromise, deadlinePromise, perRecipePromise]);
      if (outcome.kind === "deadline") {
        expired = true;
        await closeBrowser();
        return { metrics: null, timedOut: true, unavailable: false };
      }
      if (outcome.kind === "recipe-timeout") {
        if (deadlineAt - Date.now() < MIN_REMAINING_MS) {
          expired = true;
          await closeBrowser();
          return { metrics: null, timedOut: true, unavailable: false };
        }
        return { metrics: null, timedOut: false, unavailable: true };
      }
      if (outcome.kind === "error") {
        if (expired || deadlineAt - Date.now() < MIN_REMAINING_MS) {
          expired = true;
          await closeBrowser();
          return { metrics: null, timedOut: true, unavailable: false };
        }
        console.warn(
          "[stress-test] Recipe render failed:",
          outcome.err instanceof Error ? outcome.err.message : String(outcome.err),
        );
        return { metrics: null, timedOut: false, unavailable: true };
      }
      if (!outcome.metrics) {
        return { metrics: null, timedOut: expired, unavailable: !expired };
      }
      return { metrics: outcome.metrics, timedOut: false, unavailable: false };
    } finally {
      cancelled = true;
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      if (perRecipeTimer !== undefined) clearTimeout(perRecipeTimer);
      const openedPage = page as Page | null;
      if (openedPage && !openedPage.isClosed()) {
        await openedPage.close().catch(() => undefined);
      }
      // Absorb any late settlement from workPromise if a timer won the race.
      void workPromise.catch(() => undefined);
    }
  };

  return {
    render,
    close: closeBrowser,
    getLaunchCount: () => launchCount,
  };
}
