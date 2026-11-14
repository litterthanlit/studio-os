import type { Browser, HTTPRequest, Page } from "puppeteer-core";

async function resolveExecutablePath(): Promise<string | null> {
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (fromEnv) return fromEnv;

  const { access } = await import("node:fs/promises");
  for (const candidate of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"]) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }

  serverlessChromium ??= unpackServerlessChromium();
  const path = await serverlessChromium;
  if (!path) serverlessChromium = null;
  return path;
}

/**
 * One unpack per process. `executablePath()` reports `/tmp/chromium` as soon as that file
 * exists, but the file appears when unpacking starts, before the AL2023 libraries
 * (libnss3.so) are extracted. Concurrent renders on a cold instance would launch a
 * half-written browser, so every caller awaits the same unpack.
 */
let serverlessChromium: Promise<string | null> | null = null;

/**
 * `@sparticuz/chromium-min` ships no browser, keeping ~63 MB out of every function that renders.
 * The pack is downloaded to /tmp on a cold start; its version must match the package version.
 * Set CHROMIUM_PACK_URL to a copy on Vercel Blob for a faster, same-region download.
 */
const DEFAULT_CHROMIUM_PACK_URL =
  "https://github.com/Sparticuz/chromium/releases/download/v133.0.0/chromium-v133.0.0-pack.tar";

async function unpackServerlessChromium(): Promise<string | null> {
  try {
    const chromium = await import("@sparticuz/chromium-min");
    return await chromium.default.executablePath(
      process.env.CHROMIUM_PACK_URL?.trim() || DEFAULT_CHROMIUM_PACK_URL,
    );
  } catch {
    return null;
  }
}

function proxyLaunchArgs(): string[] {
  const proxy = process.env.HTTPS_PROXY?.trim() || process.env.https_proxy?.trim();
  return proxy ? [`--proxy-server=${proxy}`] : [];
}

/** Launches headless Chromium (system, PUPPETEER_EXECUTABLE_PATH, or the serverless build). Throws when none exists. */
export async function launchRenderBrowser(): Promise<Browser> {
  const executablePath = await resolveExecutablePath();
  if (!executablePath) throw new Error("No Chromium executable found");

  const puppeteer = await import("puppeteer-core");
  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--font-render-hinting=none",
    "--lang=en-US",
    ...proxyLaunchArgs(),
  ];
  if (executablePath.startsWith("/tmp/")) {
    const chromium = await import("@sparticuz/chromium-min");
    args.unshift(...chromium.default.args);
  }
  return puppeteer.default.launch({
    executablePath,
    headless: true,
    // DevTools over stdio, not a localhost WebSocket: proxy settings in the environment cannot intercept it.
    pipe: true,
    args,
  });
}

/** "design": fonts and images only. "public-assets": also any public https stylesheet. */
export type RenderNetworkPolicy = "design" | "public-assets";

const FONT_STYLESHEET_HOSTS = new Set(["fonts.googleapis.com", "api.fontshare.com"]);
/** How long one address check (DNS lookup) may take before the request is refused. */
const ADDRESS_CHECK_TIMEOUT_MS = 3_000;

/**
 * Before any content is loaded: no page scripts, and no request except data: URLs,
 * font stylesheets, fonts, and images from public https addresses.
 *
 * An address check that takes longer than 3 seconds counts as not public, so one slow
 * resolver cannot hold a render until its timeout.
 *
 * Limits of this filter:
 * - Request interception does not see every load (`<link rel="prefetch">` is one), so
 *   `renderDocument` also inserts a content policy `<meta>` into every page it loads, placed
 *   so that it becomes the first element of `<head>`.
 * - A policy delivered by `<meta>` is ignored outside `<head>`. It cannot set `sandbox`,
 *   `frame-ancestors` or `report-uri`, and it does not block navigation. This request filter
 *   is what stops navigation.
 * - Chromium can still open a bare TCP connection, with no HTTP request, for
 *   `<link rel="preconnect">`, a blocked `<iframe>`, `<object>`/`<embed>` or a meta refresh.
 *   Stopping that needs launch arguments, which this function does not change.
 * - The address check resolves a name in Node and the browser resolves it again, so a name
 *   that answers with a public address and then a private one (DNS rebinding) is not stopped
 *   here. Closing that needs the allowed image and font requests fetched in Node, with the
 *   connection pinned to the checked address.
 * - When `HTTPS_PROXY` is set, a host name that Node cannot resolve is allowed. The proxy is
 *   trusted to refuse private destinations.
 * - `sanitizeTreeStyles` is defence in depth, not the boundary: values such as
 *   `image-set(...)`, CSS escapes and extra declarations after a `;` pass it. It checks
 *   top-level string values only, so nested values (for example a gradient stop colour) are
 *   not checked. This lockdown is what stops the server's browser from acting on them.
 */
export async function lockDownPage(page: Page, policy: RenderNetworkPolicy = "design"): Promise<void> {
  const { isPublicHttpsUrl } = await import("@/lib/security/public-address");
  const verdicts = new Map<string, Promise<boolean>>();
  const checkWithTimeout = (url: string): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ADDRESS_CHECK_TIMEOUT_MS);
    });
    return Promise.race([isPublicHttpsUrl(url), timeout]).finally(() => clearTimeout(timer));
  };
  const isPublic = (url: string) => {
    const origin = (() => { try { return new URL(url).origin; } catch { return url; } })();
    if (!verdicts.has(origin)) verdicts.set(origin, checkWithTimeout(url));
    return verdicts.get(origin)!;
  };
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on("request", (request: HTTPRequest) => {
    void (async () => {
      const url = request.url();
      const type = request.resourceType();
      let allow = false;
      if (url.startsWith("data:") || url === "about:blank") allow = true;
      else if (type === "image" || type === "font") allow = await isPublic(url);
      else if (type === "stylesheet") {
        const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
        allow = (policy === "public-assets" || FONT_STYLESHEET_HOSTS.has(host)) && (await isPublic(url));
      }
      try {
        if (allow) await request.continue();
        else await request.abort("blockedbyclient");
      } catch {
        // The page closed while the verdict was pending.
      }
    })();
  });
}
