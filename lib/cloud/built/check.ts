// Server-only. Opens a pinned build the way the owner will, before the agent hears that it is ready.
import type { Browser } from "puppeteer-core";
import { closeBrowserForcefully, launchRenderBrowser } from "@/lib/render/browser";
import { prepare, type BuiltFile } from "./prepare";
import { bootstrap, frameSandbox } from "./runtime";

/**
 * `problems` change what the owner sees. `notes` are limits of the preview the owner may meet later.
 * `drawn` counts the pixels on the first screen that stand out from its background.
 */
export type BuildCheck = { problems: string[]; notes: string[]; drawn?: number };

const base = "https://build.invalid/";
const shell = `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src 'none'">
<style>*{margin:0}iframe{display:block;width:100vw;height:100vh;border:0;background:#fff}</style>
<iframe sandbox="${frameSandbox}" referrerpolicy="no-referrer"></iframe>`;

type Report = { kind: string; detail: string };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function localPath(url: string) {
  try {
    const { href, pathname } = new URL(url, base);
    return href.startsWith(base) ? decodeURIComponent(pathname.slice(1)) : undefined;
  } catch { return undefined; }
}

function describe({ kind, detail }: Report, files: BuiltFile[], omitted: string[]) {
  if (kind === "error") return "A script failed: " + (detail || "unknown error");
  if (/eval$/.test(detail)) return "The page builds code from text at run time, which the preview blocks.";
  const path = localPath(detail);
  if (path === undefined) return "Blocked from outside the build: " + detail + ". Include it in the build folder.";
  if (files.some(file => file.path === path)) return path + " is in the build, but the page loads it in a way the preview cannot follow.";
  return omitted.includes(path)
    ? path + " was left out because of its name or folder. Rename or bundle it."
    : path + " is missing from the build folder.";
}

export const blankBelow = 8;

/**
 * Pixels of an RGB image that stand out from its most common colour in any one channel.
 * Chrome can tint the edge of text that matches its background by up to 20 of 255. Nobody can read that.
 */
export function drawnPixels(rgb: Uint8Array) {
  const counts = [0, 1, 2].map(() => new Uint32Array(256));
  for (let i = 0; i < rgb.length; i++) counts[i % 3][rgb[i]]++;
  return Math.max(...counts.map(count => {
    const background = count.indexOf(Math.max(...count));
    return count.reduce((sum, n, value) => Math.abs(value - background) > 24 ? sum + n : sum, 0);
  }));
}

async function look(browser: Browser, files: BuiltFile[], omitted: string[]): Promise<BuildCheck> {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  const reports: Report[] = [];
  let loaded = () => {};
  const load = new Promise<boolean>(resolve => { loaded = () => resolve(true); });
  await page.exposeFunction("studioReport", (report: Report) => {
    // The page can post its own messages to its parent. Those are not reports.
    if (report?.kind === "loaded") loaded();
    else if ((report?.kind === "blocked" || report?.kind === "error") && reports.length < 200)
      reports.push({ kind: report.kind, detail: String(report.detail) });
  });
  await page.setContent(shell);
  await page.evaluate((srcdoc, message) => {
    const frame = document.querySelector("iframe")!;
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow) return;
      if (event.data === "studio-build-ready") event.ports[0].postMessage(message);
      else (window as unknown as { studioReport(report: unknown): void }).studioReport(event.data);
    });
    frame.srcdoc = srcdoc;
  }, bootstrap, { files: files.map(prepare), theme: "light", report: true });

  const notes: string[] = [], extra: string[] = [];
  let drawn: number | undefined;
  if (!await Promise.race([load, wait(10_000).then(() => false)])) {
    extra.push("The page did not finish loading within 10 seconds.");
  } else {
    // Late chunks, images and entrance animations arrive after load.
    await wait(1_000);
    const { default: sharp } = await import("sharp");
    const measure = async () => drawnPixels(await sharp(await page.screenshot()).removeAlpha().raw().toBuffer());
    drawn = await measure();
    if (drawn < blankBelow) {
      await wait(2_000);
      drawn = await measure();
      if (drawn < blankBelow) extra.push("The page is blank on a phone.");
    }
    const frame = await (await page.$("iframe"))?.contentFrame();
    const links = await frame?.evaluate(() => [...document.querySelectorAll("a[href]")].map(a => a.getAttribute("href")!)) ?? [];
    const pages = new Set(links.flatMap(link => {
      const path = link.startsWith("#") ? "" : localPath(link);
      return path && path !== "index.html" ? [path.slice(0, 120)] : [];
    }));
    if (pages.size) notes.push("Links to other pages do nothing in the preview: " + [...pages].slice(0, 10).join(", "));
  }
  const problems = [...new Set([...extra, ...reports.map(report => describe(report, files, omitted))])].slice(0, 20);
  return { problems, notes, drawn };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * One browser at a time per server, since an agent may open several designs at once.
 * Returns undefined when the page could not be opened in time, which says nothing about the page.
 */
export async function checkBuild(files: BuiltFile[], omitted: string[] = [], deadlineMs = 35_000): Promise<BuildCheck | undefined> {
  const abort = new AbortController();
  let browser: Browser | undefined;
  const run = queue.then(async () => {
    abort.signal.throwIfAborted();
    browser = await launchRenderBrowser({ signal: abort.signal });
    try { return await look(browser, files, omitted); }
    finally { await closeBrowserForcefully(browser); }
  });
  queue = run.catch(() => undefined);
  const timer = setTimeout(() => {
    abort.abort();
    if (browser) void closeBrowserForcefully(browser);
  }, deadlineMs);
  const late = new Promise<undefined>(resolve => abort.signal.addEventListener("abort", () => resolve(undefined)));
  try { return await Promise.race([run, late]); }
  catch { return undefined; }
  finally { clearTimeout(timer); }
}
