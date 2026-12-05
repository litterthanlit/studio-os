// lib/repo/capture-pages.ts
// Server-only: screenshots a repo's deployed pages so they land on the canvas as references.

import type { Browser } from "puppeteer-core";
import type { RepoRouteSummary } from "@/lib/repo/repo-types";
import type { AddressLookup } from "@/lib/security/public-address";

export const MAX_CAPTURE_PATHS = 6;
const VIEWPORT = { width: 1440, height: 900 } as const;
/** One page: the load event and network idle together, at most. */
const NAVIGATION_TIMEOUT_MS = 8_000;
/** One page from opening the tab to the JPEG, so a page whose scripts hang the tab cannot hold the run. */
const PAGE_DEADLINE_MS = 15_000;
/** Browser launch and all pages: inside the route's 60 s. */
const CAPTURE_DEADLINE_MS = 45_000;

export type CapturedPage =
  | { path: string; ok: true; jpegBase64: string; width: 1440; height: 900 }
  | { path: string; ok: false; reason: "login_wall" | "http_error" | "timeout" };

/** Static page paths worth capturing: no dynamic segments, no /api, route groups removed, in order. */
export function capturablePaths(routes: RepoRouteSummary[], limit: number = MAX_CAPTURE_PATHS): string[] {
  const paths: string[] = [];
  for (const route of routes) {
    if (paths.length >= limit) break;
    if (route.path.includes("[")) continue;
    const segments = route.path.split("/").filter((segment) => segment && !/^\(.*\)$/.test(segment));
    if (segments[0] === "api") continue;
    const path = `/${segments.join("/")}`;
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

const LOGIN_PATH = /login|signin|sign-in|sso/i;
const LOGIN_TITLE = /\b(log ?in|sign ?in)\b/i;

/**
 * True when the page is a login wall: a 401 or 403, or a load that ended on another host or path
 * whose path (login, signin, sso) or title (log in, sign in) names a login. A same-site redirect
 * to /login counts too; the app's own /login route, requested as such, does not.
 */
export function isLoginWall(input: { status: number; requestedUrl: string; finalUrl: string; title: string }): boolean {
  if (input.status === 401 || input.status === 403) return true;
  let requested: URL;
  let final: URL;
  try {
    requested = new URL(input.requestedUrl);
    final = new URL(input.finalUrl);
  } catch {
    return false;
  }
  const moved = final.host !== requested.host || final.pathname !== requested.pathname;
  return moved && (LOGIN_PATH.test(final.pathname) || LOGIN_TITLE.test(input.title));
}

/**
 * The absolute URL of `path` on `baseUrl`'s origin, or null when `path` is not a plain
 * site path: it must start with one `/`, have no backslash or control character, and stay on
 * the same origin (`//host` and `/\host` would leave it).
 */
export function capturePageUrl(baseUrl: string, path: unknown): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 2048) return null;
  if (path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  try {
    const base = new URL(baseUrl);
    const url = new URL(path, base.origin);
    return url.origin === base.origin ? url.href : null;
  } catch {
    return null;
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || /timed?\s*out/i.test(error.message));
}

async function capturePage(
  browser: Browser,
  path: string,
  url: string,
  budgetMs: number,
  lookup: AddressLookup | undefined,
): Promise<CapturedPage> {
  const { lockDownPage } = await import("@/lib/render/browser");
  const page = await browser.newPage();
  const work = (async (): Promise<CapturedPage> => {
    await lockDownPage(page, "public-site", { lookup });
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
    if (isLoginWall({ status, requestedUrl: url, finalUrl: page.url(), title })) return { path, ok: false, reason: "login_wall" };
    if (status >= 400) return { path, ok: false, reason: "http_error" };
    const jpegBase64 = await page.screenshot({ type: "jpeg", quality: 80, encoding: "base64" });
    return { path, ok: true, jpegBase64, ...VIEWPORT };
  })();
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CapturedPage>((resolve) => {
    timer = setTimeout(() => resolve({ path, ok: false, reason: "timeout" }), budgetMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } catch {
    return { path, ok: false, reason: "http_error" };
  } finally {
    clearTimeout(timer);
    void page.close().catch(() => undefined);
  }
}

/**
 * Screenshots each path of `baseUrl` in one server-side browser, one page at a time: a
 * 1440×900 top-fold JPEG at quality 80. The page runs its scripts under the "public-site"
 * network policy: every request it makes, redirects included, is checked and fetched by the
 * server from public https addresses only. Login walls, HTTP errors and timeouts give no image.
 *
 * Callers check `baseUrl` with `isPublicHttpsUrl` and each path with `capturePageUrl` first.
 * `lookup` replaces name resolution, for proofs; the route never passes it.
 */
export async function capturePages(input: { baseUrl: string; paths: string[]; lookup?: AddressLookup }): Promise<CapturedPage[]> {
  const deadline = Date.now() + CAPTURE_DEADLINE_MS;
  const { launchRenderBrowser } = await import("@/lib/render/browser");
  const browser = await launchRenderBrowser();
  const pages: CapturedPage[] = [];
  try {
    for (const path of input.paths.slice(0, MAX_CAPTURE_PATHS)) {
      const url = capturePageUrl(input.baseUrl, path);
      const left = deadline - Date.now();
      if (!url) pages.push({ path, ok: false, reason: "http_error" });
      else if (left <= 0) pages.push({ path, ok: false, reason: "timeout" });
      else pages.push(await capturePage(browser, path, url, Math.min(PAGE_DEADLINE_MS, left), input.lookup));
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return pages;
}
