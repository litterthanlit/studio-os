// lib/repo/capture-pages.ts
// Server-only: screenshots a repo's deployed pages so they land on the canvas as references.

import type { Browser, Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import { hostedEditorEnabled } from "@/lib/editor/cloud/enabled";
import type { LivePageResult } from "@/lib/import/live-page";
import { closeBrowserForcefully } from "@/lib/render/browser";
import type { PublicTransport } from "@/lib/render/public-fetch";
import type { AddressLookup } from "@/lib/security/public-address";
import {
  capturePageUrl,
  MAX_CAPTURE_PATHS,
  MAX_FALLBACK_CAPTURE_PATHS,
  mergeDiscoveredNavigationPaths,
  siteRelativePath,
  type DiscoveredNavLink,
} from "@/lib/repo/capture-paths";

export {
  capturablePaths,
  capturePageUrl,
  MAX_CAPTURE_PATHS,
  MAX_FALLBACK_CAPTURE_PATHS,
  mergeDiscoveredNavigationPaths,
  prioritizeCapturablePaths,
  siteRelativePath,
  splitCaptureCandidates,
  type DiscoveredNavLink,
} from "@/lib/repo/capture-paths";

export type CaptureMode = "image" | "image+design";

/** Where the editor opens the real page, a copy drawn from its HTML is only a worse second one. */
export const captureMode = (asked: CaptureMode = "image+design", installed: boolean): CaptureMode =>
  installed && hostedEditorEnabled() ? "image" : asked;

const VIEWPORT = { width: 1440, height: 900 } as const;
/** One page: the load event and network idle together, at most. */
const NAVIGATION_TIMEOUT_MS = 8_000;
/** Extra grace for hydration or a splash screen, still inside the page and run deadlines. */
const CONTENT_TIMEOUT_MS = 3_000;
/** One page from opening the tab to the JPEG, so a page whose scripts hang the tab cannot hold the run. */
const PAGE_DEADLINE_MS = 15_000;
/** Maximum page navigations attempted when live navigation discovery + redirect deduplication runs. */
const MAX_DISCOVERY_ATTEMPTS = 10;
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
  | {
      path: string;
      /** Present when a redirect landed on a different canonical path than originally requested. */
      requestedPath?: string;
      ok: true;
      jpegBase64: string;
      width: 1440;
      height: 900;
      tree?: DesignNode;
      losses?: number;
      viewportOnly?: boolean;
    }
  | { path: string; ok: false; reason: "login_wall" | "http_error" | "timeout" };

const LOGIN_GATE_PATH =
  /(?:^|\/)(?:login|log-in|signin|sign-in|sso)(?:\/|$)|^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:oauth2?(?:\/|$)|auth$)/i;
const SIGNUP_PATH = /(?:^|\/)(?:signup|sign-up|register)(?:\/|$)/i;
const LOGIN_TITLE = /\b(log ?in|sign ?in|sign on)\b/i;

function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

function isLoginGatePath(pathname: string): boolean {
  if (SIGNUP_PATH.test(pathname)) return false;
  return LOGIN_GATE_PATH.test(pathname);
}

/**
 * Visible non-form text characters at or above which a non-redirected page with a password input
 * is treated as a content-rich marketing/landing page rather than a bare login wall.
 */
export const LOGIN_WALL_CONTENT_THRESHOLD = 250;

/**
 * True when the page is a login wall:
 * - a 401 or 403;
 * - a load that ended on another host or path (ignoring trailing-slash-only differences) whose
 *   path names a sign-in/login/SSO/OAuth gate (excluding signup/register routes and docs paths) or
 *   whose title (log in, sign in) names a login, a same-site redirect to /login included;
 * - a page that stayed put on a non-auth/non-signup route and shows a login title or a bare
 *   auth-only screen (visible password field with minimal non-form content). Content-rich
 *   marketing/landing pages with an inline signup form or auth widget are not flagged.
 */
export function isLoginWall(input: {
  status: number;
  requestedUrl: string;
  finalUrl: string;
  title: string;
  /** A visible `input[type=password]` on the page. */
  hasPasswordField?: boolean;
  /** Visible text characters outside `<form>` elements, measured when a password field is present. */
  nonFormTextLength?: number;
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
  const requestedPath = normalizePathname(requested.pathname);
  const finalPath = normalizePathname(final.pathname);
  const loginTitle = LOGIN_TITLE.test(input.title);
  const moved = final.host !== requested.host || finalPath !== requestedPath;
  if (moved && (isLoginGatePath(finalPath) || loginTitle)) return true;
  if (isLoginGatePath(requestedPath) || SIGNUP_PATH.test(requestedPath)) {
    return false;
  }
  if (loginTitle) return true;
  if (!input.hasPasswordField) return false;
  if (typeof input.nonFormTextLength === "number" && input.nonFormTextLength >= LOGIN_WALL_CONTENT_THRESHOLD) {
    return false;
  }
  return true;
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
 * `MAX_CAPTURES_PER_INSTANCE` across all callers. Call `release` when the capture ends;
 * any cleanup registered via `holdUntil` keeps the slot occupied until that cleanup settles.
 */
export function claimCaptureSlot(caller: string):
  | { ok: true; release: () => void; holdUntil: (pending: Promise<unknown>) => void }
  | { ok: false; status: 429 | 503; error: string } {
  if (running.has(caller)) return { ok: false, status: 429, error: "A capture is already running; wait for it to finish" };
  if (running.size >= MAX_CAPTURES_PER_INSTANCE) {
    return { ok: false, status: 503, error: "Page capture is busy; try again in a minute" };
  }
  running.add(caller);
  let released = false;
  const pendingCleanups: Promise<unknown>[] = [];
  return {
    ok: true,
    holdUntil: (pending: Promise<unknown>) => {
      if (released) return;
      pendingCleanups.push(pending.catch(() => undefined));
    },
    release: () => {
      if (released) return;
      released = true;
      if (pendingCleanups.length === 0) {
        running.delete(caller);
        return;
      }
      void Promise.allSettled(pendingCleanups).finally(() => {
        running.delete(caller);
      });
    },
  };
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || /timed?\s*out/i.test(error.message));
}

/**
 * Runs in Chromium. Network idle can precede hydration, and innerText includes content
 * under opacity:0. Inspect the visible viewport, limiting the search to the foreground
 * when a full-screen overlay covers the app. A logo or spinner alone isn't a page.
 */
function hasVisiblePageContent(): boolean {
  const body = document.body;
  if (!body) return false;
  let root: Element = body;
  for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el && el !== body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "absolute") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width >= innerWidth * 0.9 && rect.height >= innerHeight * 0.9 && Number(style.opacity) > 0) {
      root = el;
      break;
    }
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = root;
  for (let i = 0; node && i < 6000; i++, node = walker.nextNode()) {
    const text = node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : null;
    if (node.nodeType === Node.TEXT_NODE && (!text || /^loading[.\s…]*$/i.test(text))) continue;
    const el = node instanceof Element ? node : node.parentElement;
    if (!el || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0 || rect.top >= innerHeight ||
        rect.right <= 0 || rect.left >= innerWidth) continue;
    if (text || el.matches("input,textarea,select,button")) return true;
    const coverage = (rect.width * rect.height) / (innerWidth * innerHeight);
    if (coverage < 0.05) continue;
    const style = getComputedStyle(el);
    // checkVisibility becomes true on the first frame of a fade. Don't freeze a
    // viewport-sized app in a partially transparent state, or wait on looping effects.
    if (coverage >= 0.5 && style.opacity !== "1" && el.getAnimations().some((animation) =>
      animation.playState === "running" && animation.effect?.getTiming().iterations !== Infinity
    )) return false;
    if (el.matches("canvas,video,svg,iframe") || (el instanceof HTMLImageElement && el.naturalWidth)) return true;
    if (style.backgroundImage !== "none") return true;
    // CSS-only artwork can be a painted block. The body's or a splash's fill alone isn't enough.
    if (root === body && el !== body && !el.hasChildNodes() &&
        !["rgba(0, 0, 0, 0)", "rgb(255, 255, 255)"].includes(style.backgroundColor)) return true;
  }
  return false;
}

// Poll from Node. Puppeteer's in-page waitForFunction poller can time out even
// on a painted page when a WebGL loop keeps the renderer busy. A direct check
// needs just one round trip. The outer page deadline still bounds a hung tab.
async function waitForVisiblePageContent(page: Page): Promise<boolean> {
  const deadline = Date.now() + CONTENT_TIMEOUT_MS;
  while (!page.isClosed() && Date.now() < deadline) {
    // A client-side redirect can replace the execution context between checks.
    if (await page.evaluate(hasVisiblePageContent).catch(() => false)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
  }
  return false;
}

/** A screenshot can be valid even when conversion drops all the visible content (e.g. fixed UI). */
function hasVisibleDesignContent(node: DesignNode): boolean {
  if (node.hidden?.desktop || node.style.opacity === 0) return false;
  if (node.type !== "frame" || node.style.coverImage || node.style.gradient) return true;
  return node.children?.some(hasVisibleDesignContent) ?? false;
}

/**
 * Checks whether the page shows a visible password field and, if so, measures how much visible
 * non-form text surrounds it so content-rich marketing pages with inline signup forms are not
 * mistaken for bare login walls. Runs in the page.
 */
const INSPECT_LOGIN_WALL_DOM = `(() => {
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
  };
  const hasPasswordField = [...document.querySelectorAll('input[type="password"]')].some(isVisible);
  if (!hasPasswordField) return { hasPasswordField: false, nonFormTextLength: 0 };
  const body = document.body;
  if (!body) return { hasPasswordField: true, nonFormTextLength: 0 };
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let length = 0;
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest("form, script, style, noscript, template, svg")) continue;
    if (!isVisible(parent)) continue;
    const value = (node.textContent || "").trim();
    if (value) length += (length > 0 ? 1 : 0) + value.length;
    if (length >= 1000) break;
  }
  return { hasPasswordField: true, nonFormTextLength: length };
})()`;

/**
 * Extracts visible same-page navigation links from the entry screen so capture can follow the
 * app's real navigation (`<header>`, `<nav>`, overview links) instead of arbitrary alphabetical
 * filenames. Runs in Chromium only on the first captured page when navigation discovery is enabled.
 */
const INSPECT_NAV_LINKS_DOM = `(() => {
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
  };
  const links = [];
  const anchors = document.querySelectorAll("a[href]");
  for (let i = 0; i < anchors.length && i < 160 && links.length < 48; i += 1) {
    const a = anchors[i];
    const rawAttr = (a.getAttribute("href") || "").trim();
    if (!rawAttr || rawAttr.startsWith("#")) continue;
    const href = a.href;
    if (!href || !/^https?:/i.test(href)) continue;
    if (!isVisible(a)) continue;
    const tier = a.closest('header, nav, [role="navigation"], [role="banner"]')
      ? "nav"
      : a.closest('footer, [role="contentinfo"]')
        ? "footer"
        : "main";
    const isActive = a.getAttribute("aria-current") === "page";
    const label = (a.textContent || a.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 60);
    links.push({ href, tier, label, order: i, isActive });
  }
  return links;
})()`;

type CapturePageOutcome = {
  page: CapturedPage;
  finalPath: string | null;
  duplicateOf?: string;
  navLinks?: DiscoveredNavLink[];
};

async function capturePage(
  browser: Browser,
  path: string,
  url: string,
  budgetMs: number,
  options: {
    baseUrl?: string;
    canonicalizePath?: boolean;
    extractNavLinks?: boolean;
    isDuplicateFinalPath?: (finalPath: string) => boolean;
    lookup?: AddressLookup;
    transport?: PublicTransport;
    mode: CaptureMode;
    extractDesign?: (page: Page) => Promise<LivePageResult>;
    remainingBudget: () => number;
    fit: (length: number, quality: number) => "keep" | "retake" | "drop";
  },
): Promise<CapturePageOutcome> {
  const { lockDownPage } = await import("@/lib/render/browser");
  // Opening the tab counts against the page's deadline too.
  const opened = browser.newPage();
  opened.catch(() => undefined);
  // Once the JPEG succeeds, a slow or timing-out design extraction falls back to this screenshot instead of losing it.
  let completedOutcome: CapturePageOutcome | null = null;
  const work = (async (): Promise<CapturePageOutcome> => {
    const page = await opened;
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    await lockDownPage(page, "public-site", { lookup: options.lookup, transport: options.transport });
    await page.setViewport({ ...VIEWPORT, deviceScaleFactor: 1 });
    const started = Date.now();
    let status: number;
    try {
      const response = await page.goto(url, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
      if (!response) return { page: { path, ok: false, reason: "http_error" }, finalPath: null };
      status = response.status();
    } catch (error) {
      // A blocked load (private address, too many redirects) or a failed fetch is an http_error.
      return { page: { path, ok: false, reason: isTimeoutError(error) ? "timeout" : "http_error" }, finalPath: null };
    }
    // Network idle within what is left of the 8 s; a page that never goes quiet is captured as it is.
    const left = NAVIGATION_TIMEOUT_MS - (Date.now() - started);
    if (left > 0) await page.waitForNetworkIdle({ idleTime: 500, timeout: left }).catch(() => undefined);
    // Wait before BOTH the JPEG and the computed styles. Never unhide a page's private
    // or intentionally hidden layers to compensate for an early capture.
    const ready = status < 400 && await waitForVisiblePageContent(page);
    // Checked after the wait: a script may have sent the page to a login screen.
    const finalUrl = page.url();
    const finalPath = options.baseUrl ? siteRelativePath(options.baseUrl, finalUrl) : null;
    const title = await page.title().catch(() => "");
    const domCheck = await page
      .evaluate(INSPECT_LOGIN_WALL_DOM)
      .then(
        (result) => {
          const r = result as { hasPasswordField?: unknown; nonFormTextLength?: unknown } | null;
          return {
            hasPasswordField: Boolean(r?.hasPasswordField),
            nonFormTextLength: typeof r?.nonFormTextLength === "number" ? r.nonFormTextLength : undefined,
          };
        },
        () => ({ hasPasswordField: false, nonFormTextLength: undefined }),
      );
    if (
      isLoginWall({
        status,
        requestedUrl: url,
        finalUrl,
        title,
        hasPasswordField: domCheck.hasPasswordField,
        nonFormTextLength: domCheck.nonFormTextLength,
      })
    ) {
      return { page: { path, ok: false, reason: "login_wall" }, finalPath };
    }
    if (status >= 400) return { page: { path, ok: false, reason: "http_error" }, finalPath };
    if (!ready) return { page: { path, ok: false, reason: "timeout" }, finalPath };
    if (finalPath && options.isDuplicateFinalPath?.(finalPath)) {
      return { page: { path, ok: false, reason: "http_error" }, finalPath, duplicateOf: finalPath };
    }
    let navLinks: DiscoveredNavLink[] | undefined;
    if (options.extractNavLinks) {
      navLinks = await page
        .evaluate(INSPECT_NAV_LINKS_DOM)
        .then((raw) => (Array.isArray(raw) ? (raw as DiscoveredNavLink[]) : []))
        .catch(() => []);
    }
    let quality = JPEG_QUALITY;
    let jpegBase64 = "";
    for (;;) {
      jpegBase64 = await page.screenshot({ type: "jpeg", quality, encoding: "base64" });
      const decision = options.fit(jpegBase64.length, quality);
      if (decision === "keep") break;
      // No room left in the response: reported as an http_error, the brief's union has no other reason.
      if (decision === "drop") return { page: { path, ok: false, reason: "http_error" }, finalPath, navLinks };
      quality = JPEG_RETAKE_QUALITY;
    }
    const canonicalPath = options.canonicalizePath && finalPath ? finalPath : path;
    const baseResult: Extract<CapturedPage, { ok: true }> = {
      path: canonicalPath,
      ...(canonicalPath !== path ? { requestedPath: path } : {}),
      ok: true,
      jpegBase64,
      ...VIEWPORT,
    };
    completedOutcome = { page: baseResult, finalPath, navLinks };
    if (options.mode === "image+design") {
      try {
        const runExtract =
          options.extractDesign ??
          (async (p: Page) => {
            const { capturePageAsDesign } = await import("@/lib/import/live-page");
            return capturePageAsDesign(p);
          });
        const designed = await runExtract(page);
        if (designed.ok && hasVisibleDesignContent(designed.tree)) {
          const treeChars = JSON.stringify(designed.tree).length;
          if (jpegBase64.length + treeChars <= options.remainingBudget()) {
            return {
              page: { ...baseResult, tree: designed.tree, losses: designed.losses.length, ...(designed.viewportOnly ? { viewportOnly: true } : {}) },
              finalPath,
              navLinks,
            };
          }
        }
      } catch {
        // Non-fatal: the page keeps its screenshot reference even when design extraction fails.
      }
    }
    return completedOutcome;
  })();
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CapturePageOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve(completedOutcome ?? { page: { path, ok: false, reason: "timeout" }, finalPath: null }),
      budgetMs,
    );
  });
  try {
    return await Promise.race([work, deadline]);
  } catch {
    return completedOutcome ?? { page: { path, ok: false, reason: "http_error" }, finalPath: null };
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
/**
 * Launches a browser bounded by `deadline` and `signal`. If abort or the deadline fires while the
 * launch is still in flight (e.g. a cold start downloading or starting Chromium), this settles
 * promptly with `browser: null` and returns `pendingCleanup`, which resolves only once the
 * in-flight launch settles and any launched browser is closed/killed — so callers can keep the
 * capture concurrency slot held until the child process exits.
 */
async function launchBrowserWithBudget(
  launch: (options?: { signal?: AbortSignal }) => Promise<Browser>,
  deadline: number,
  signal?: AbortSignal,
): Promise<{ browser: Browser | null; pendingCleanup: Promise<void> | null }> {
  const remaining = deadline - Date.now();
  if (signal?.aborted || remaining <= 0) return { browser: null, pendingCleanup: null };

  const launchAbort = new AbortController();
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const launched = Promise.resolve().then(() => launch({ signal: launchAbort.signal }));
  // Prevent unhandled rejections and close/kill any browser that finishes launching after abort/deadline.
  const lateCleanup = launched.then(
    async (browser) => {
      if (cancelled) {
        await closeBrowserForcefully(browser);
      }
    },
    () => undefined,
  );

  let onAbort: (() => void) | undefined;
  const stop = new Promise<null>((resolve) => {
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      launchAbort.abort();
      resolve(null);
    };
    timer = setTimeout(cancel, remaining);
    if (signal) {
      onAbort = cancel;
      signal.addEventListener("abort", cancel, { once: true });
    }
  });

  try {
    const browser = await Promise.race([launched, stop]);
    if (!browser) return { browser: null, pendingCleanup: lateCleanup };
    if (signal?.aborted || deadline - Date.now() <= 0) {
      cancelled = true;
      await closeBrowserForcefully(browser);
      return { browser: null, pendingCleanup: null };
    }
    return { browser, pendingCleanup: null };
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function capturePages(input: {
  baseUrl: string;
  paths: string[];
  /** Additional ranked static paths used only when `discoverNavigation` is true and redirects/errors free slots. */
  fallbackPaths?: string[];
  /** When true, inspects the entry screen's live navigation links and deduplicates post-redirect canonical URLs. */
  discoverNavigation?: boolean;
  mode?: CaptureMode;
  extractDesign?: (page: Page) => Promise<LivePageResult>;
  launchBrowser?: (options?: { signal?: AbortSignal }) => Promise<Browser>;
  lookup?: AddressLookup;
  transport?: PublicTransport;
  budget?: number;
  deadlineMs?: number;
  signal?: AbortSignal;
  onCleanupPending?: (cleanup: Promise<void>) => void;
}): Promise<CapturedPage[]> {
  const deadline = Date.now() + (input.deadlineMs ?? CAPTURE_DEADLINE_MS);
  const paths = input.paths.slice(0, MAX_CAPTURE_PATHS);
  const mode: CaptureMode = input.mode ?? "image+design";
  const totalBudget = input.budget ?? CAPTURE_RESPONSE_BUDGET;
  if (input.signal?.aborted || deadline - Date.now() <= 0) {
    return paths.map((path) => ({ path, ok: false, reason: "timeout" }));
  }
  const launch =
    input.launchBrowser ??
    (async (options?: { signal?: AbortSignal }) => {
      const { launchRenderBrowser } = await import("@/lib/render/browser");
      return launchRenderBrowser(options);
    });
  const { browser, pendingCleanup } = await launchBrowserWithBudget(launch, deadline, input.signal);
  if (pendingCleanup) input.onCleanupPending?.(pendingCleanup);
  if (!browser) return paths.map((path) => ({ path, ok: false, reason: "timeout" }));
  const closeOnAbort = () => void closeBrowserForcefully(browser);
  input.signal?.addEventListener("abort", closeOnAbort);
  const pages: CapturedPage[] = [];
  let used = 0;
  try {
    if (!input.discoverNavigation) {
      for (const [index, path] of paths.entries()) {
        const url = capturePageUrl(input.baseUrl, path);
        const left = deadline - Date.now();
        if (!url) pages.push({ path, ok: false, reason: "http_error" });
        else if (left <= 0 || input.signal?.aborted) pages.push({ path, ok: false, reason: "timeout" });
        else {
          const pagesLeft = paths.length - index;
          const outcome = await capturePage(browser, path, url, Math.min(PAGE_DEADLINE_MS, left), {
            lookup: input.lookup,
            transport: input.transport,
            mode,
            extractDesign: input.extractDesign,
            remainingBudget: () => Math.max(0, totalBudget - used),
            fit: (length, quality) => budgetDecision({ length, quality, used, pagesLeft, budget: totalBudget }),
          });
          const page = outcome.page;
          if (page.ok) {
            used += page.jpegBase64.length + (page.tree ? JSON.stringify(page.tree).length : 0);
          }
          pages.push(input.signal?.aborted && !page.ok ? { path, ok: false, reason: "timeout" } : page);
        }
      }
      return pages;
    }

    // Navigation-aware discovery mode: capture the entry route first, inspect rendered navigation
    // links, deduplicate post-redirect canonical URLs, and fill up to MAX_CAPTURE_PATHS screens.
    const staticCandidates: string[] = [];
    const requestedSet = new Set<string>();
    const addStatic = (raw: string, isRequested: boolean) => {
      const resolvedUrl = capturePageUrl(input.baseUrl, raw);
      const norm = resolvedUrl ? siteRelativePath(input.baseUrl, resolvedUrl) : null;
      if (!norm) return;
      if (isRequested) requestedSet.add(norm);
      if (!staticCandidates.includes(norm)) staticCandidates.push(norm);
    };
    for (const raw of paths) addStatic(raw, true);
    for (const raw of (input.fallbackPaths ?? []).slice(0, MAX_FALLBACK_CAPTURE_PATHS)) addStatic(raw, false);
    if (staticCandidates.length === 0) addStatic("/", true);

    // Ensure "/" is attempted first when present so we discover the app's primary navigation.
    const rootIndex = staticCandidates.indexOf("/");
    if (rootIndex > 0) {
      staticCandidates.splice(rootIndex, 1);
      staticCandidates.unshift("/");
    }

    const visitedRequested = new Set<string>();
    const capturedFinalPaths = new Set<string>();
    const failedPages: CapturedPage[] = [];
    let queue = [...staticCandidates];
    let discoveredNav = false;
    let attempts = 0;
    let succeeded = 0;

    while (queue.length > 0 && succeeded < MAX_CAPTURE_PATHS && attempts < MAX_DISCOVERY_ATTEMPTS) {
      const path = queue.shift()!;
      if (visitedRequested.has(path) || capturedFinalPaths.has(path)) continue;
      visitedRequested.add(path);

      const url = capturePageUrl(input.baseUrl, path);
      const left = deadline - Date.now();
      if (!url) {
        if (requestedSet.has(path)) failedPages.push({ path, ok: false, reason: "http_error" });
        continue;
      }
      if (left <= 0 || input.signal?.aborted) {
        if (requestedSet.has(path)) failedPages.push({ path, ok: false, reason: "timeout" });
        break;
      }

      attempts += 1;
      const pagesLeft = Math.max(1, MAX_CAPTURE_PATHS - succeeded);
      const outcome = await capturePage(browser, path, url, Math.min(PAGE_DEADLINE_MS, left), {
        baseUrl: input.baseUrl,
        canonicalizePath: true,
        extractNavLinks: !discoveredNav,
        isDuplicateFinalPath: (finalPath) => capturedFinalPaths.has(finalPath),
        lookup: input.lookup,
        transport: input.transport,
        mode,
        extractDesign: input.extractDesign,
        remainingBudget: () => Math.max(0, totalBudget - used),
        fit: (length, quality) => budgetDecision({ length, quality, used, pagesLeft, budget: totalBudget }),
      });

      if (outcome.duplicateOf) {
        // Redirected to a canonical route already captured; skip without consuming a capture slot.
        continue;
      }

      const page = outcome.page;
      if (page.ok) {
        succeeded += 1;
        used += page.jpegBase64.length + (page.tree ? JSON.stringify(page.tree).length : 0);
        capturedFinalPaths.add(page.path);
        visitedRequested.add(page.path);
        if (outcome.finalPath) {
          capturedFinalPaths.add(outcome.finalPath);
          visitedRequested.add(outcome.finalPath);
        }
        pages.push(page);
        if (!discoveredNav) {
          discoveredNav = true;
          queue = mergeDiscoveredNavigationPaths({
            baseUrl: input.baseUrl,
            navLinks: outcome.navLinks ?? [],
            staticPaths: staticCandidates,
            visitedPaths: visitedRequested,
            capturedFinalPaths,
            maxAdditional: MAX_CAPTURE_PATHS - succeeded,
          });
        }
      } else {
        const failed = input.signal?.aborted ? ({ path, ok: false, reason: "timeout" } as const) : page;
        if (requestedSet.has(path)) failedPages.push(failed);
        if (input.signal?.aborted) break;
      }
    }

    // Include failed requested routes when no pages succeeded (so login-wall warnings work)
    // or for explicitly requested paths that were not superseded by a canonical capture.
    if (pages.length === 0) {
      return failedPages.length > 0 ? failedPages : paths.map((path) => ({ path, ok: false, reason: "timeout" }));
    }
    const capturedOrRequested = new Set<string>();
    for (const page of pages) {
      capturedOrRequested.add(page.path);
      if (page.ok && page.requestedPath) capturedOrRequested.add(page.requestedPath);
    }
    for (const failed of failedPages) {
      if (!capturedOrRequested.has(failed.path) && pages.length < MAX_CAPTURE_PATHS) {
        pages.push(failed);
      }
    }
  } finally {
    input.signal?.removeEventListener("abort", closeOnAbort);
    await closeBrowserForcefully(browser);
  }
  return pages;
}
