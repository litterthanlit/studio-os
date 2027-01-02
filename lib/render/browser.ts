import net, { type AddressInfo } from "node:net";
import type { Browser, HTTPRequest, Page } from "puppeteer-core";
import type { PublicFetchResult, PublicTransport } from "@/lib/render/public-fetch";
import type { AddressLookup } from "@/lib/security/public-address";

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

// Check the mirror before unpacking. A stale binary in /tmp would be reused
// for the rest of the instance's lifetime, even if we retried another URL.
export function chromiumPackUrl(override?: string): string {
  const version = "158.0.1";
  const name = `chromium-v${version}-pack.${process.arch}`;
  const mirror = override?.trim();
  if (mirror) {
    const url = URL.parse(mirror);
    const file = url?.pathname.split("/").pop();
    // Vercel Blob can append a random suffix before the extension.
    if (url?.protocol === "https:" && file?.endsWith(".tar") &&
        (file === name + ".tar" || file.startsWith(name + "-"))) return mirror;
    console.warn(`Ignoring CHROMIUM_PACK_URL. Expected an HTTPS mirror of ${name}.tar. Using the release pack.`);
  }
  return `https://github.com/Sparticuz/chromium/releases/download/v${version}/${name}.tar`;
}

async function unpackServerlessChromium(): Promise<string | null> {
  try {
    const chromium = await import("@sparticuz/chromium-min");
    return await chromium.default.executablePath(chromiumPackUrl(process.env.CHROMIUM_PACK_URL));
  } catch {
    return null;
  }
}

const BROWSER_CLOSE_TIMEOUT_MS = 2_000;

/**
 * Closes a Puppeteer browser, force-killing its child process with SIGKILL if `close()`
 * does not settle within `timeoutMs`.
 */
export async function closeBrowserForcefully(
  browser: Pick<Browser, "close"> & {
    process?: () => { kill?: (signal?: NodeJS.Signals | number) => boolean } | null;
  },
  timeoutMs = BROWSER_CLOSE_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const closePromise = Promise.resolve()
    .then(() => browser.close())
    .catch(() => undefined)
    .finally(() => {
      settled = true;
    });
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      if (!settled) {
        try {
          browser.process?.()?.kill?.("SIGKILL");
        } catch {
          // Process already exited.
        }
      }
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([closePromise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Launches headless Chromium (system, PUPPETEER_EXECUTABLE_PATH, or the serverless build). Throws when none exists.
 * The browser has no network: all of its traffic goes to a local port this process owns, where every
 * connection is dropped, and WebRTC may not send UDP outside a proxy. `lockDownPage` hands the page
 * the few files it may load.
 */
export async function launchRenderBrowser(options?: { signal?: AbortSignal }): Promise<Browser> {
  const signal = options?.signal;
  const throwIfAborted = () => {
    if (signal?.aborted) {
      const err = new Error("Browser launch aborted");
      err.name = "AbortError";
      throw err;
    }
  };
  throwIfAborted();
  const executablePath = await resolveExecutablePath();
  throwIfAborted();
  if (!executablePath) throw new Error("No Chromium executable found");

  const puppeteer = await import("puppeteer-core");
  throwIfAborted();
  // Every connection the browser opens goes here and is dropped. The server owns the port.
  const sink = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    sink.once("error", reject);
    sink.listen(0, "127.0.0.1", resolve);
  });
  const sinkPort = (sink.address() as AddressInfo).port;
  try {
    throwIfAborted();
    const args = [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--font-render-hinting=none",
      "--lang=en-US",
      `--proxy-server=http://127.0.0.1:${sinkPort}`,
      // Removes Chromium's default rule that loopback addresses skip the proxy.
      "--proxy-bypass-list=<-loopback>",
      // Desktop Chrome and the packaged headless shell consume different switches.
      // The shell ignores the first one and can otherwise send ICE traffic directly.
      "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ];
    const packaged = executablePath.startsWith("/tmp/");
    if (packaged) {
      const chromium = await import("@sparticuz/chromium-min");
      // Keep the packaged graphics and process setup. Its full defaults also
      // disable web security and site isolation, which public pages must retain.
      const required = new Set([
        "--no-zygote", "--no-pings", "--ignore-gpu-blocklist", "--in-process-gpu",
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
      ]);
      args.unshift(...chromium.default.args.filter((arg) => required.has(arg)));
    }
    throwIfAborted();
    const browser = await puppeteer.default.launch({
      executablePath,
      headless: packaged ? "shell" : true,
      // DevTools over stdio, not a localhost WebSocket: proxy settings in the environment cannot intercept it.
      pipe: true,
      args,
    });
    browser.once("disconnected", () => sink.close());
    if (signal?.aborted) {
      await closeBrowserForcefully(browser);
      sink.close();
      throwIfAborted();
    }
    return browser;
  } catch (error) {
    sink.close();
    throw error;
  }
}

// Puppeteer 25 separates setContent from network-idle detection. Keep one
// timeout for both phases, including the final 500 ms with no requests.
export async function setContentAndWaitForIdle(page: Page, html: string, timeout: number) {
  const deadline = performance.now() + timeout;
  await page.setContent(html, { waitUntil: "load", timeout });
  await page.waitForNetworkIdle({ timeout: Math.max(1, deadline - performance.now()) });
}

/**
 * "design": fonts and images only. "public-assets": also any public https stylesheet.
 * "public-site": a real site loaded by URL, with its scripts on: GET requests for documents,
 * scripts, stylesheets, images, fonts, XHR and fetch, each from a public https address.
 * "sealed": a page that has everything it needs, with its scripts on. Nothing is fetched for it.
 */
export type RenderNetworkPolicy = "design" | "public-assets" | "public-site" | "sealed";

const FONT_STYLESHEET_HOSTS = new Set(["fonts.googleapis.com", "api.fontshare.com"]);
/** How long one address check (DNS lookup) may take before the request is refused. */
const ADDRESS_CHECK_TIMEOUT_MS = 3_000;

/** Fetches one page may have in flight at once. */
const MAX_FETCHES_IN_FLIGHT = 6;
/** Files one page may be handed, counted when each fetch starts. */
const MAX_RESOURCES_PER_PAGE = 200;
/**
 * Under "public-site" the page's own scripts choose what to request, cross-origin included: a
 * lower cap bounds how many GETs one captured page can make the server send.
 */
const MAX_RESOURCES_PER_SITE_PAGE = 120;
/** Bytes one page may receive in total, counted as they stream in, and one file at most. */
const PAGE_BYTE_BUDGET = 40 * 1024 * 1024;
const RESOURCE_BYTE_CAP = 8 * 1024 * 1024;
/** A request may follow at most this many redirects before being refused. */
export const MAX_REDIRECT_CHAIN = 6;
/** What a "public-site" page may load. Media, beacons, event streams and sockets are not page content. */
const SITE_RESOURCE_TYPES = new Set(["document", "script", "stylesheet", "image", "font", "xhr", "fetch"]);

/** One request the page made, as the filter sees it. `redirects` is the length of its redirect chain. */
export type RequestFacts = { url: string; resourceType: string; method: string; redirects: number };
/**
 * "continue": a data: or about:blank load the browser handles itself. "fetch": the server fetches
 * it with `fetchPublicResource`. "block": refused. "redirect-limit": too many redirects.
 */
export type RequestDecision = "continue" | "fetch" | "block" | "redirect-limit";

/**
 * The request filter of `lockDownPage`, without the page. `isPublic` is the address check
 * (`isPublicHttpsUrl`): it refuses anything but https, credentials in the URL, and hosts that are
 * or resolve to loopback, private, link-local or metadata addresses. Each redirect hop is a new
 * request and is decided again.
 */
export async function decideRequest(
  policy: RenderNetworkPolicy,
  request: RequestFacts,
  isPublic: (url: string) => Promise<boolean>,
): Promise<RequestDecision> {
  const { url, resourceType: type } = request;
  const local = url.startsWith("data:") || url === "about:blank";
  let allow = false;
  if (policy === "public-site" || policy === "sealed") {
    // No data: documents: a page or frame of the site's own making, outside every check.
    if (local) allow = url === "about:blank" || type !== "document";
    // `fetchPublicResource` sends a GET with no body: any other method is refused, not rewritten.
    else allow = policy === "public-site" && request.method === "GET" && SITE_RESOURCE_TYPES.has(type) && (await isPublic(url));
  } else if (local) allow = true;
  else if (type === "image" || type === "font") allow = await isPublic(url);
  else if (type === "stylesheet") {
    const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
    allow = (policy === "public-assets" || FONT_STYLESHEET_HOSTS.has(host)) && (await isPublic(url));
  }
  if (!allow) return "block";
  if (local) return "continue";
  if (request.redirects > MAX_REDIRECT_CHAIN) return "redirect-limit";
  return "fetch";
}

/**
 * Before any content is loaded: no page scripts, and no request except data: URLs,
 * font stylesheets, fonts, and images from public https addresses. Under "public-site", page
 * scripts run and the page may also load documents, scripts, XHR and fetch (GET only) from
 * public https addresses; no data: documents. Under "sealed", page scripts run and nothing but
 * data: URLs loads. `decideRequest` is the filter.
 *
 * The browser itself has no network (`launchRenderBrowser` points all of its traffic at a
 * port where every connection is dropped, loopback included). For each request this filter
 * allows, the server fetches the file with `fetchPublicResource` and hands the bytes to the
 * page; a redirect is handed back as a redirect, so the browser's next request comes through
 * this filter again. Loads the filter never sees (prerender, preconnect, meta refresh, a
 * blocked frame) have nowhere to go. The content policy `renderDocument` inserts is a second
 * layer, not the boundary.
 *
 * Per page: at most 6 fetches in flight, 200 files (120 under "public-site"), 6 redirects per load, 8 MB per file and
 * 40 MB in total. Bytes are counted against the page total as they stream in, so a slow or
 * stalled file holds one of the 6 slots and nothing else; a fetch that would take the page
 * past 40 MB stops, and its bytes are given back since the page never gets them.
 *
 * An address check that takes longer than 3 seconds counts as not public, so one slow
 * resolver cannot hold a render until its timeout.
 *
 * Limits:
 * - A policy delivered by `<meta>` is ignored outside `<head>`. It cannot set `sandbox`,
 *   `frame-ancestors` or `report-uri`, and it does not block navigation. This request filter
 *   is what stops navigation.
 * - DNS rebinding (finding S-18): `fetchPublicResource` connects through a `lookup` that
 *   refuses private addresses, so the address checked at connect time is the one dialled.
 * - `fetchPublicResource` connects directly and never through `HTTPS_PROXY`. On a network
 *   where a proxy is the only way out, fonts and images are missing from renders (and captured
 *   pages fail), without an error.
 * - An image with `crossorigin="use-credentials"` does not load (it did not before either).
 * - "public-site": requests the filter never sees (WebSocket, workers, service workers, popups)
 *   go to the dead proxy and fail. Service workers are bypassed so page loads stay visible to the
 *   filter. Cookies are never sent or kept, so a site behind a login shows its login page.
 *   Downloads are denied.
 * - Only `content-type`, `location` and `access-control-allow-origin: *` reach the page. Fonts
 *   load in CORS mode and need that header on the file and on every redirect before it; no other upstream header, and never `content-encoding`, since the body is
 *   already decoded.
 * - `sanitizeTreeStyles` is defence in depth, not the boundary: values such as
 *   `image-set(...)`, CSS escapes and extra declarations after a `;` pass it. It checks
 *   top-level string values only, so nested values (for example a gradient stop colour) are
 *   not checked. This lockdown is what stops the server's browser from acting on them.
 *
 * `options.lookup` replaces name resolution for the address check and the fetch, and
 * `options.transport` the GET itself. Proofs pass stubs; no production caller does.
 */
export async function lockDownPage(
  page: Page,
  policy: RenderNetworkPolicy = "design",
  options: { lookup?: AddressLookup; transport?: PublicTransport } = {},
): Promise<void> {
  const { isPublicHttpsUrl } = await import("@/lib/security/public-address");
  const { fetchPublicResource } = await import("@/lib/render/public-fetch");
  const verdicts = new Map<string, Promise<boolean>>();
  const checkWithTimeout = (url: string): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ADDRESS_CHECK_TIMEOUT_MS);
    });
    return Promise.race([isPublicHttpsUrl(url, options.lookup), timeout]).finally(() => clearTimeout(timer));
  };
  const isPublic = (url: string) => {
    const origin = (() => { try { return new URL(url).origin; } catch { return url; } })();
    if (!verdicts.has(origin)) verdicts.set(origin, checkWithTimeout(url));
    return verdicts.get(origin)!;
  };

  const settle = async (verdict: () => Promise<void>) => {
    try {
      await verdict();
    } catch {
      // The page closed while the verdict was pending.
    }
  };

  let inFlight = 0;
  let started = 0;
  /** Bytes received for this page so far, including fetches still streaming. */
  let received = 0;
  const waiting: HTTPRequest[] = [];

  /** Fetch one allowed file in Node and hand it to the page. */
  const deliver = async (request: HTTPRequest): Promise<void> => {
    if (page.isClosed()) return;
    const headers = request.headers();
    let taken = 0;
    const result = await fetchPublicResource(request.url(), {
      userAgent: headers["user-agent"],
      accept: headers["accept"],
      maxBytes: Math.min(RESOURCE_BYTE_CAP, PAGE_BYTE_BUDGET - received),
      lookup: options.lookup,
      transport: options.transport,
      takeBytes: (bytes) => {
        if (received + bytes > PAGE_BYTE_BUDGET) return false;
        received += bytes;
        taken += bytes;
        return true;
      },
    }).catch((): PublicFetchResult => ({ ok: false, reason: "failed" }));
    if (result.ok && "body" in result) {
      await settle(() =>
        request.respond({
          status: result.status,
          contentType: result.contentType,
          headers: { "access-control-allow-origin": "*" },
          body: result.body,
        }),
      );
      return;
    }
    // The page gets none of this fetch's bytes: give them back.
    received -= taken;
    if (result.ok) {
      // Fonts load in CORS mode: a redirect without this header stops the font.
      await settle(() =>
        request.respond({ status: result.status, headers: { location: result.location, "access-control-allow-origin": "*" } }),
      );
    } else {
      await settle(() => request.abort("failed"));
    }
  };

  const pump = () => {
    while (waiting.length > 0 && inFlight < MAX_FETCHES_IN_FLIGHT) {
      const request = waiting.shift()!;
      if (started >= (policy === "public-site" ? MAX_RESOURCES_PER_SITE_PAGE : MAX_RESOURCES_PER_PAGE) || received >= PAGE_BYTE_BUDGET) {
        void settle(() => request.abort("failed"));
        continue;
      }
      started++;
      inFlight++;
      void deliver(request).finally(() => {
        inFlight--;
        pump();
      });
    }
  };

  const scripts = policy === "public-site" || policy === "sealed";
  await page.setJavaScriptEnabled(scripts);
  if (scripts) {
    await page.setBypassServiceWorker(true);
    // A response the page would save as a file is refused, not written to the server's disk.
    const session = await page.createCDPSession();
    await session.send("Browser.setDownloadBehavior", { behavior: "deny" });
  }
  await page.setRequestInterception(true);
  page.on("request", (request: HTTPRequest) => {
    void (async () => {
      const decision = await decideRequest(
        policy,
        {
          url: request.url(),
          resourceType: request.resourceType(),
          method: request.method(),
          redirects: request.redirectChain().length,
        },
        isPublic,
      );
      try {
        if (decision === "block") await request.abort("blockedbyclient");
        else if (decision === "continue") await request.continue();
        else if (decision === "redirect-limit") await request.abort("failed");
        else {
          // The browser has no network: the server fetches the file and hands it over.
          waiting.push(request);
          pump();
        }
      } catch {
        // The page closed while the verdict was pending.
      }
    })();
  });
}
