import net, { type AddressInfo } from "node:net";
import type { Browser, HTTPRequest, Page } from "puppeteer-core";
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

/**
 * Launches headless Chromium (system, PUPPETEER_EXECUTABLE_PATH, or the serverless build). Throws when none exists.
 * The browser has no network: all of its traffic goes to a local port this process owns, where every
 * connection is dropped. `lockDownPage` hands the page the few files it may load.
 */
export async function launchRenderBrowser(): Promise<Browser> {
  const executablePath = await resolveExecutablePath();
  if (!executablePath) throw new Error("No Chromium executable found");

  const puppeteer = await import("puppeteer-core");
  // Every connection the browser opens goes here and is dropped. The server owns the port.
  const sink = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    sink.once("error", reject);
    sink.listen(0, "127.0.0.1", resolve);
  });
  const sinkPort = (sink.address() as AddressInfo).port;
  try {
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
    ];
    if (executablePath.startsWith("/tmp/")) {
      const chromium = await import("@sparticuz/chromium-min");
      args.unshift(...chromium.default.args);
    }
    const browser = await puppeteer.default.launch({
      executablePath,
      headless: true,
      // DevTools over stdio, not a localhost WebSocket: proxy settings in the environment cannot intercept it.
      pipe: true,
      args,
    });
    browser.once("disconnected", () => sink.close());
    return browser;
  } catch (error) {
    sink.close();
    throw error;
  }
}

/** "design": fonts and images only. "public-assets": also any public https stylesheet. */
export type RenderNetworkPolicy = "design" | "public-assets";

const FONT_STYLESHEET_HOSTS = new Set(["fonts.googleapis.com", "api.fontshare.com"]);
/** How long one address check (DNS lookup) may take before the request is refused. */
const ADDRESS_CHECK_TIMEOUT_MS = 3_000;

/** Fetches one page may have in flight at once. */
const MAX_FETCHES_IN_FLIGHT = 6;
/** Files one page may be handed, counted when each fetch starts. */
const MAX_RESOURCES_PER_PAGE = 200;
/** Bytes one page may reserve in total, and one file at most. */
const PAGE_BYTE_BUDGET = 40 * 1024 * 1024;
const RESOURCE_BYTE_CAP = 8 * 1024 * 1024;
/** Redirects one load may follow. */
const MAX_REDIRECTS = 3;

/**
 * Before any content is loaded: no page scripts, and no request except data: URLs,
 * font stylesheets, fonts, and images from public https addresses.
 *
 * The browser itself has no network (`launchRenderBrowser` points all of its traffic at a
 * port where every connection is dropped, loopback included). For each request this filter
 * allows, the server fetches the file with `fetchPublicResource` and hands the bytes to the
 * page; a redirect is handed back as a redirect, so the browser's next request comes through
 * this filter again. Loads the filter never sees (prerender, preconnect, meta refresh, a
 * blocked frame) have nowhere to go. The content policy `renderDocument` inserts is a second
 * layer, not the boundary.
 *
 * Per page: at most 6 fetches in flight, 200 files, 3 redirects per load, 8 MB per file and
 * 40 MB reserved in total. A fetch waits while running fetches hold the whole byte budget, and
 * gets back the unused part of their reservations when they end.
 *
 * An address check that takes longer than 3 seconds counts as not public, so one slow
 * resolver cannot hold a render until its timeout.
 *
 * Limits:
 * - A policy delivered by `<meta>` is ignored outside `<head>`. It cannot set `sandbox`,
 *   `frame-ancestors` or `report-uri`, and it does not block navigation. This request filter
 *   is what stops navigation.
 * - DNS rebinding (finding S-18): the address check resolves a name and the fetch resolves it
 *   again, so a name that answers with a public address and then a private one is not
 *   stopped. `fetchPublicResource` is the one place to pin the connection to the checked address.
 * - Node's `fetch` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set. On a network
 *   where a proxy is the only way out and that variable is unset, fonts and images are missing
 *   from renders, without an error. With it set, `fetchPublicResource` still refuses names it
 *   cannot resolve.
 * - An image with `crossorigin="use-credentials"` does not load (it did not before either).
 * - Only `content-type`, `location` and `access-control-allow-origin: *` (which fonts need)
 *   reach the page; no other upstream header, and never `content-encoding`, since the body is
 *   already decoded.
 * - `sanitizeTreeStyles` is defence in depth, not the boundary: values such as
 *   `image-set(...)`, CSS escapes and extra declarations after a `;` pass it. It checks
 *   top-level string values only, so nested values (for example a gradient stop colour) are
 *   not checked. This lockdown is what stops the server's browser from acting on them.
 *
 * `options.lookup` replaces name resolution for the address check and the fetch. Proofs pass
 * a stub; no production caller does.
 */
export async function lockDownPage(
  page: Page,
  policy: RenderNetworkPolicy = "design",
  options: { lookup?: AddressLookup } = {},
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

  /** Fetch one allowed file in Node and hand it to the page. Returns the bytes it used. */
  const deliver = async (request: HTTPRequest, maxBytes: number): Promise<number> => {
    if (page.isClosed()) return 0;
    const headers = request.headers();
    const result = await fetchPublicResource(request.url(), {
      userAgent: headers["user-agent"],
      accept: headers["accept"],
      maxBytes,
      lookup: options.lookup,
    });
    if (result.ok && "body" in result) {
      await settle(() =>
        request.respond({
          status: result.status,
          contentType: result.contentType,
          headers: { "access-control-allow-origin": "*" },
          body: result.body,
        }),
      );
      return result.body.byteLength;
    }
    if (result.ok) {
      await settle(() => request.respond({ status: result.status, headers: { location: result.location } }));
    } else {
      await settle(() => request.abort("failed"));
    }
    return 0;
  };

  let inFlight = 0;
  let started = 0;
  let reserved = 0;
  const waiting: HTTPRequest[] = [];
  const pump = () => {
    while (waiting.length > 0 && inFlight < MAX_FETCHES_IN_FLIGHT) {
      const remaining = PAGE_BYTE_BUDGET - reserved;
      if (started >= MAX_RESOURCES_PER_PAGE || (remaining <= 0 && inFlight === 0)) {
        const request = waiting.shift()!;
        void settle(() => request.abort("failed"));
        continue;
      }
      // Running fetches hold the rest of the budget; one of them ending gives some back.
      if (remaining <= 0) return;
      const request = waiting.shift()!;
      const maxBytes = Math.min(RESOURCE_BYTE_CAP, remaining);
      started++;
      inFlight++;
      reserved += maxBytes;
      void deliver(request, maxBytes)
        .catch(() => 0)
        .then((used) => {
          reserved -= maxBytes - used;
          inFlight--;
          pump();
        });
    }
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
        if (!allow) await request.abort("blockedbyclient");
        else if (url.startsWith("data:") || url === "about:blank") await request.continue();
        else if (request.redirectChain().length >= MAX_REDIRECTS) await request.abort("failed");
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
