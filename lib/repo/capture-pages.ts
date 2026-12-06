// lib/repo/capture-pages.ts
// Server-only: screenshots a repo's deployed pages so they land on the canvas as references.

import type { Browser, Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import type { LivePageResult } from "@/lib/import/live-page";
import type { PublicTransport } from "@/lib/render/public-fetch";
import type { AddressLookup } from "@/lib/security/public-address";
import { capturePageUrl, MAX_CAPTURE_PATHS } from "@/lib/repo/capture-paths";

export { capturablePaths, capturePageUrl, MAX_CAPTURE_PATHS } from "@/lib/repo/capture-paths";

export type CaptureMode = "image" | "image+design";

const VIEWPORT = { width: 1440, height: 900 } as const;
/** One page: the load event and network idle together, at most. */
const NAVIGATION_TIMEOUT_MS = 8_000;
/** One page from opening the tab to the JPEG, so a page whose scripts hang the tab cannot hold the run. */
const PAGE_DEADLINE_MS = 15_000;
/** Browser launch and all pages: inside the route's 60 s. Callers may ask for less. */
export const CAPTURE_DEADLINE_MS = 45_000;
export const MIN_CAPTURE_DEADLINE_MS = 5_000;

/** A client's requested deadline, clamped to [5 s, 45 s]; anything else gets the 45 s default. */
export function captureDeadlineMs(requested: unknown): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) return CAPTURE_DEADLINE_MS;
  return Math.min(CAPTURE_DEADLINE_MS, Math.max(MIN_CAPTURE_DEADLINE_MS, Math.round(requested)));
}
/**
 * Base64 characters of JPEG one response may carry, across all pages: under the 4.5 MB a
 * Vercel function may return, with room for the JSON around it.
 */
export const CAPTURE_RESPONSE_BUDGET = 3_500_000;
const JPEG_QUALITY = 80;
/** A page over its share of the budget is taken again at this quality before it is dropped. */
const JPEG_RETAKE_QUALITY = 60;
/** Captures one instance runs at once, across all users: each holds a browser for up to a minute. */
export const MAX_CAPTURES_PER_INSTANCE = 2;

export type CapturedPage =
  | { path: string; ok: true; jpegBase64: string; width: 1440; height: 900; tree?: DesignNode; losses?: number }
  | { path: string; ok: false; reason: "login_wall" | "http_error" | "timeout" };

const LOGIN_PATH = /login|signin|sign-in|sso/i;
const LOGIN_TITLE = /\b(log ?in|sign ?in|sign on)\b/i;

/**
 * True when the page is a login wall:
 * - a 401 or 403;
 * - a load that ended on another host or path whose path (login, signin, sso) or title (log in,
 *   sign in) names a login, a same-site redirect to /login included;
 * - a page that stayed put but shows a sign-in screen (a visible password field, or a login
 *   title), as a single-page app does, unless the requested path is itself a login route.
 */
export function isLoginWall(input: {
  status: number;
  requestedUrl: string;
  finalUrl: string;
  title: string;
  /** A visible `input[type=password]` on the page. */
  hasPasswordField?: boolean;
}): boolean {
  if (input.status === 401 || input.status === 403) return true;
  let requested: URL;
  let final: URL;
  try {
    requested = new URL(input.requestedUrl);
    final = new URL(input.finalUrl);
  } catch {
    return false;
  }
  const loginTitle = LOGIN_TITLE.test(input.title);
  const moved = final.host !== requested.host || final.pathname !== requested.pathname;
  if (moved && (LOGIN_PATH.test(final.pathname) || loginTitle)) return true;
  return !LOGIN_PATH.test(requested.pathname) && (Boolean(input.hasPasswordField) || loginTitle);
}

/**
 * What to do with one page's JPEG of `length` base64 characters, taken at `quality`, when
 * `used` characters of `budget` are spent and `pagesLeft` pages (this one included) remain:
 * "keep" it if it fits this page's even share of what is left, "retake" it at the lower
 * quality once, then "keep" it if it still fits what is left, else "drop" it.
 */
export function budgetDecision(input: {
  length: number;
  quality: number;
  used: number;
  pagesLeft: number;
  budget?: number;
}): "keep" | "retake" | "drop" {
  const left = (input.budget ?? CAPTURE_RESPONSE_BUDGET) - input.used;
  const share = left / Math.max(1, input.pagesLeft);
  if (input.length <= share) return "keep";
  if (input.quality > JPEG_RETAKE_QUALITY) return "retake";
  return input.length <= left ? "keep" : "drop";
}

const running = new Set<string>();

/**
 * Claims a capture slot for `caller` on this instance: one capture per caller, and
 * `MAX_CAPTURES_PER_INSTANCE` across all callers. Call `release` when the capture ends.
 */
export function claimCaptureSlot(caller: string):
  | { ok: true; release: () => void }
  | { ok: false; status: 429 | 503; error: string } {
  if (running.has(caller)) return { ok: false, status: 429, error: "A capture is already running; wait for it to finish" };
  if (running.size >= MAX_CAPTURES_PER_INSTANCE) {
    return { ok: false, status: 503, error: "Page capture is busy; try again in a minute" };
  }
  running.add(caller);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      running.delete(caller);
    },
  };
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || /timed?\s*out/i.test(error.message));
}

/** True when the page shows a password field a person could type in. Runs in the page. */
const HAS_VISIBLE_PASSWORD_FIELD = `[...document.querySelectorAll('input[type="password"]')].some((el) => {
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
})`;

async function capturePage(
  browser: Browser,
  path: string,
  url: string,
  budgetMs: number,
  options: {
    lookup?: AddressLookup;
    transport?: PublicTransport;
    mode: CaptureMode;
    extractDesign?: (page: Page) => Promise<LivePageResult>;
    remainingBudget: () => number;
    fit: (length: number, quality: number) => "keep" | "retake" | "drop";
  },
): Promise<CapturedPage> {
  const { lockDownPage } = await import("@/lib/render/browser");
  // Opening the tab counts against the page's deadline too.
  const opened = browser.newPage();
  opened.catch(() => undefined);
  // Once the JPEG succeeds, a slow or timing-out design extraction falls back to this screenshot instead of losing it.
  let completedScreenshot: Extract<CapturedPage, { ok: true }> | null = null;
  const work = (async (): Promise<CapturedPage> => {
    const page = await opened;
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    await lockDownPage(page, "public-site", { lookup: options.lookup, transport: options.transport });
    await page.setViewport({ ...VIEWPORT, deviceScaleFactor: 1 });
    const started = Date.now();
    let status: number;
    try {
      const response = await page.goto(url, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
      if (!response) return { path, ok: false, reason: "http_error" };
      status = response.status();
    } catch (error) {
      // A blocked load (private address, too many redirects) or a failed fetch is an http_error.
      return { path, ok: false, reason: isTimeoutError(error) ? "timeout" : "http_error" };
    }
    // Network idle within what is left of the 8 s; a page that never goes quiet is captured as it is.
    const left = NAVIGATION_TIMEOUT_MS - (Date.now() - started);
    if (left > 0) await page.waitForNetworkIdle({ idleTime: 500, timeout: left }).catch(() => undefined);
    // Checked after the wait: a script may have sent the page to a login screen.
    const title = await page.title().catch(() => "");
    const hasPasswordField = await page.evaluate(HAS_VISIBLE_PASSWORD_FIELD).then(Boolean, () => false);
    if (isLoginWall({ status, requestedUrl: url, finalUrl: page.url(), title, hasPasswordField })) {
      return { path, ok: false, reason: "login_wall" };
    }
    if (status >= 400) return { path, ok: false, reason: "http_error" };
    let quality = JPEG_QUALITY;
    let jpegBase64 = "";
    for (;;) {
      jpegBase64 = await page.screenshot({ type: "jpeg", quality, encoding: "base64" });
      const decision = options.fit(jpegBase64.length, quality);
      if (decision === "keep") break;
      // No room left in the response: reported as an http_error, the brief's union has no other reason.
      if (decision === "drop") return { path, ok: false, reason: "http_error" };
      quality = JPEG_RETAKE_QUALITY;
    }
    const baseResult: Extract<CapturedPage, { ok: true }> = { path, ok: true, jpegBase64, ...VIEWPORT };
    completedScreenshot = baseResult;
    if (options.mode === "image+design") {
      try {
        const runExtract =
          options.extractDesign ??
          (async (p: Page) => {
            const { capturePageAsDesign } = await import("@/lib/import/live-page");
            return capturePageAsDesign(p);
          });
        const designed = await runExtract(page);
        if (designed.ok) {
          const treeChars = JSON.stringify(designed.tree).length;
          if (jpegBase64.length + treeChars <= options.remainingBudget()) {
            return { ...baseResult, tree: designed.tree, losses: designed.losses.length };
          }
        }
      } catch {
        // Non-fatal: the page keeps its screenshot reference even when design extraction fails.
      }
    }
    return baseResult;
  })();
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CapturedPage>((resolve) => {
    timer = setTimeout(() => resolve(completedScreenshot ?? { path, ok: false, reason: "timeout" }), budgetMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } catch {
    return completedScreenshot ?? { path, ok: false, reason: "http_error" };
  } finally {
    clearTimeout(timer);
    void opened.then((page) => page.close()).catch(() => undefined);
  }
}

/**
 * Screenshots each path of `baseUrl` in one server-side browser, one page at a time: a
 * 1440×900 top-fold JPEG at quality 80. The page runs its scripts under the "public-site"
 * network policy: every request it makes, redirects included, is checked and fetched by the
 * server from public https addresses only. Login walls, HTTP errors and timeouts give no image.
 * All JPEGs together stay within `CAPTURE_RESPONSE_BUDGET` (see `budgetDecision`); a page that
 * does not fit even at quality 60 is an http_error.
 *
 * Callers check `baseUrl` with `isPublicHttpsUrl` and each path with `capturePageUrl` first.
 * `lookup` and `transport` replace name resolution and the GET, for proofs; the route passes neither.
 *
 * `deadlineMs` (default 45 s, from the start of the call) bounds the whole run: pages it does not
 * reach are `timeout` and the pages already taken come back, so a caller with a shorter wait still
 * gets them. `signal` (the request's, on a client disconnect) closes the browser at once; the
 * remaining pages are `timeout`.
 */
export async function capturePages(input: {
  baseUrl: string;
  paths: string[];
  mode?: CaptureMode;
  extractDesign?: (page: Page) => Promise<LivePageResult>;
  lookup?: AddressLookup;
  transport?: PublicTransport;
  budget?: number;
  deadlineMs?: number;
  signal?: AbortSignal;
}): Promise<CapturedPage[]> {
  const deadline = Date.now() + (input.deadlineMs ?? CAPTURE_DEADLINE_MS);
  const paths = input.paths.slice(0, MAX_CAPTURE_PATHS);
  const mode: CaptureMode = input.mode ?? "image+design";
  const totalBudget = input.budget ?? CAPTURE_RESPONSE_BUDGET;
  if (input.signal?.aborted) return paths.map((path) => ({ path, ok: false, reason: "timeout" }));
  const { launchRenderBrowser } = await import("@/lib/render/browser");
  const browser = await launchRenderBrowser();
  const closeOnAbort = () => void browser.close().catch(() => undefined);
  input.signal?.addEventListener("abort", closeOnAbort);
  const pages: CapturedPage[] = [];
  let used = 0;
  try {
    for (const [index, path] of paths.entries()) {
      const url = capturePageUrl(input.baseUrl, path);
      const left = deadline - Date.now();
      if (!url) pages.push({ path, ok: false, reason: "http_error" });
      else if (left <= 0 || input.signal?.aborted) pages.push({ path, ok: false, reason: "timeout" });
      else {
        const pagesLeft = paths.length - index;
        const page = await capturePage(browser, path, url, Math.min(PAGE_DEADLINE_MS, left), {
          lookup: input.lookup,
          transport: input.transport,
          mode,
          extractDesign: input.extractDesign,
          remainingBudget: () => Math.max(0, totalBudget - used),
          fit: (length, quality) => budgetDecision({ length, quality, used, pagesLeft, budget: totalBudget }),
        });
        if (page.ok) {
          used += page.jpegBase64.length + (page.tree ? JSON.stringify(page.tree).length : 0);
        }
        pages.push(input.signal?.aborted && !page.ok ? { path, ok: false, reason: "timeout" } : page);
      }
    }
  } finally {
    input.signal?.removeEventListener("abort", closeOnAbort);
    await browser.close().catch(() => undefined);
  }
  return pages;
}
