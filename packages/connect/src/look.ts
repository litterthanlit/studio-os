import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { BrowserContext, Dialog, Page } from "playwright-core";
import { appAddress } from "./args";
import { openWindow } from "./browser";
import { validSize } from "./capture";
import { helperPort, type PictureRequest } from "./protocol";
import type { CaptureManifest, ConnectEnv, LookOptions } from "./types";
import { normalizeApiUrl } from "./verify-server";

/** A sentence for the person at the screen. Anything else that goes wrong stays out of what they read. */
class Problem extends Error {}

const NO_WINDOW = "Studio couldn’t open a browser window here. Run this on the computer where you use Studio, with Google Chrome installed.";
const FROM_CLI = "x-studio-helper";
const MAX_PNG = 8 * 1024 * 1024;

// The text cursor blinks. Next.js draws its badge over every page it serves in development, and its error dialog stays visible.
const HIDE = "* { caret-color: transparent !important } [data-next-badge-root], [data-nextjs-dev-tools-button] { visibility: hidden !important }";

/** An alert stops a page from answering, and so does a page that hangs. Neither may hold up what comes next. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Problem("Your app isn’t answering. If it’s asking you something in its window, answer it, then try again.")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The browser cannot say which tab the person is looking at, so there has to be one. */
function onlyPage(context: BrowserContext): Page {
  const [page, ...others] = context.pages();
  if (!page || others.length) throw new Problem("Your app’s window has more than one tab. Close the others, then try again.");
  return page;
}

/** Makes the page hold still without changing its content. Returns how to put everything back. */
const holdStill = (page: Page) => page.evaluateHandle((css) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const [x, y] = [window.scrollX, window.scrollY];
  const scrolled: Array<{ element: Element; left: number; top: number }> = [];
  const moving = new Set<Animation>();
  // Components can keep their own scroll areas and animations in a shadow root. The list grows while it is read.
  const roots: DocumentOrShadowRoot[] & ParentNode[] = [document];
  for (const root of roots) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    root.getAnimations().forEach((animation) => moving.add(animation));
    root.querySelectorAll("*").forEach((element) => {
      const { scrollLeft: left, scrollTop: top, shadowRoot } = element;
      if (left || top) scrolled.push({ element, left, top });
      if (shadowRoot) roots.push(shadowRoot);
    });
  }
  // An animation without an end never holds still, so it waits at its start. The others are left to finish.
  const endless = Array.from(moving)
    .filter((animation) => animation.playState === "running" && animation.effect?.getComputedTiming().endTime === Infinity)
    .map((animation) => ({ animation, rate: animation.playbackRate, time: animation.currentTime }));
  // Unlike pause() and play(), this leaves a page that pauses its own animations in charge of them.
  endless.forEach(({ animation }) => Object.assign(animation, { playbackRate: 0, currentTime: 0 }));
  return () => {
    roots.forEach((root) => { root.adoptedStyleSheets = root.adoptedStyleSheets.filter((each) => each !== sheet); });
    endless.forEach(({ animation, rate, time }) => {
      if (animation.playState !== "idle") Object.assign(animation, { playbackRate: rate, currentTime: time });
    });
    window.scrollTo({ left: x, top: y, behavior: "instant" });
    scrolled.forEach(({ element, left, top }) => element.scrollTo({ left, top, behavior: "instant" }));
  };
}, HIDE);

type Size = { width: number; height: number; dpr?: number };

/** At a screen scale such as 125%, a page can report one pixel more than it was given. The picture itself is exact. */
const hasSize = ({ width, height, dpr }: Size) => Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1 &&
  (!dpr || Math.abs(devicePixelRatio - dpr) < 0.01);

/** Pictures the page as it stands, at the approved size and scroll position. */
async function photograph(page: Page, { width, height, scrollX, scrollY, stateKey }: PictureRequest) {
  if (!/^https?:/.test(page.url())) throw new Problem("Open your app in its window first, then try again.");
  const cdp = await page.context().newCDPSession(page);
  // The size below belongs to this session. Playwright's own screenshot would go back to the scale of the screen.
  const shoot = async () => Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png" })).data, "base64");
  const atSize = async (size: Size) => {
    const waited = page.waitForFunction(hasSize, size, { timeout: 3000, polling: 50 });
    // A busy page may only answer later.
    return waited.then(() => true, () => within(5000, page.evaluate(hasSize, size)));
  };
  const own = await within(5000, page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const release = await holdStill(page);
  try {
    await cdp.send("Emulation.setScrollbarsHidden", { hidden: true });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (!await atSize({ width, height, dpr: 1 })) throw new Problem("Set the zoom of your app’s window to 100%, then try again.");
    await page.evaluate(([left, top]) => {
      window.scrollTo({ left, top, behavior: "instant" });
      // After a resize, Chrome keeps the old rounding of some edges. Measuring once at another zoom clears it before anything is drawn.
      const { style } = document.documentElement;
      const zoom = style.zoom;
      style.zoom = "2";
      document.documentElement.getBoundingClientRect();
      style.zoom = zoom;
    }, [scrollX, scrollY] as const);
    // A page that never settles is pictured as it is.
    await Promise.allSettled([
      page.waitForLoadState("networkidle", { timeout: 3000 }),
      page.waitForFunction(() => document.fonts.status === "loaded" && Array.from(document.images).every((image) => {
        const { top, bottom } = image.getBoundingClientRect();
        return image.complete || bottom < 0 || top > innerHeight;
      }), undefined, { timeout: 3000, polling: 50 }),
    ]);
    let png = await shoot();
    for (let tries = 0; tries < 8; tries++) {
      await page.waitForTimeout(150);
      const next = await shoot();
      const still = next.equals(png);
      png = next;
      if (still) break;
    }
    const at = await page.evaluate(() => ({ x: Math.round(window.scrollX), y: Math.round(window.scrollY) }));
    if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) throw new Error("Unexpected picture size.");
    if (png.length > MAX_PNG) throw new Problem("This picture is too large to save. Approve a smaller size.");
    const metadata: CaptureManifest = {
      version: 1, sha256: createHash("sha256").update(png).digest("hex"), stateKey, scope: "viewport",
      width, height, dpr: 1, scrollX: at.x, scrollY: at.y, pixelWidth: width, pixelHeight: height,
    };
    return { png, metadata };
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    await cdp.send("Emulation.setScrollbarsHidden", { hidden: false }).catch(() => undefined);
    // Places inside the page can only be put back once it has its own size again.
    await atSize(own).catch(() => undefined);
    await release.evaluate((restore) => restore()).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
}

async function show(context: BrowserContext, url: string) {
  let page = context.pages().at(-1) ?? await context.newPage();
  // A page that hangs cannot be left, only replaced.
  if (!await within(2000, page.evaluate(() => true).catch(() => true)).catch(() => false)) {
    const stuck = page;
    page = await context.newPage();
    await stuck.close();
  }
  await page.bringToFront();
  // Only a page that is being replaced on purpose may skip its "Leave site?" question.
  const leave = (dialog: Dialog) => { if (dialog.type() === "beforeunload") void dialog.accept().catch(() => undefined); };
  page.on("dialog", leave);
  try {
    // Going to the same address again reloads it, except when only its #hash is there.
    if (page.url() === url) await page.reload({ waitUntil: "domcontentloaded" });
    else await page.goto(url, { waitUntil: "domcontentloaded" });
  } catch (error) {
    // Anything else, such as a slow first load or a certificate warning, is in the window for the person to see.
    if (/ERR_(CONNECTION|NAME|ADDRESS|EMPTY)/.test(String(error))) {
      throw new Problem("Nothing answered at that address. Start your app, then run this again.");
    }
  } finally {
    page.off("dialog", leave);
  }
}

function pictureRequest(value: unknown): PictureRequest {
  const r = value as PictureRequest;
  if (!r || typeof r.project !== "string" || !validSize(r.width, r.height) ||
      !Number.isSafeInteger(r.scrollX) || !Number.isSafeInteger(r.scrollY) ||
      typeof r.stateKey !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(r.stateKey)) {
    throw new Problem("Studio asked for a picture this helper can’t take. Copy the command from Studio again and run it.");
  }
  return r;
}

async function body(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 8192) throw new Error("Too large.");
  }
  return JSON.parse(text);
}

/** Studio opens this page in a small window. Studio's own page is the only one it answers. */
function relayPage(studio: string, nonce: string) {
  const origin = JSON.stringify(studio).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Taking the picture</title>
<style nonce="${nonce}">:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:13px/1.45 system-ui,sans-serif}</style>
<p role="status">Taking the picture…</p>
<script nonce="${nonce}">
const studio = ${origin};
const tell = (message, transfer = []) => opener && opener.postMessage(message, studio, transfer);
let asked = false;
addEventListener("message", async (event) => {
  if (asked || !opener || event.source !== opener || event.origin !== studio) return;
  asked = true;
  try {
    const response = await fetch("/picture", { method: "POST", body: JSON.stringify(event.data) });
    if (!response.ok) return tell({ helper: "problem", message: await response.text() });
    const png = await response.arrayBuffer();
    tell({ helper: "picture", png, metadata: JSON.parse(response.headers.get("x-picture")) }, [png]);
  } catch {
    tell({ helper: "closed" });
  }
});
if (opener) tell({ helper: "ready" });
else document.querySelector("p").textContent = "Studio uses this page to take pictures. You can close it.";
</script></html>`;
}

export type Helper = { open: (url: string) => Promise<void>; closed: Promise<void> };

/** Runs until the app's window closes. Listens on this computer only. */
export async function serve(options: Omit<LookOptions, "url">, launch: () => Promise<BrowserContext>): Promise<Helper> {
  const { project } = options;
  const open = (url: string) => inTurn((context) => show(context, url));
  const port = helperPort(project);
  const self = `http://127.0.0.1:${port}`;
  let studio = options.studio;
  let windowClosed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let opened!: (context: BrowserContext) => void;
  let failed!: (error: unknown) => void;
  const ready = new Promise<BrowserContext>((resolve, reject) => { opened = resolve; failed = reject; });
  ready.catch(() => undefined);
  // One thing at a time in the window. A failure does not stop the next one.
  const inTurn = <T>(work: (context: BrowserContext) => Promise<T>): Promise<T> => {
    const next = queue.then(() => ready).then((context) => within(40_000, work(context)));
    queue = next.catch(() => undefined);
    return next;
  };

  async function answer(req: IncomingMessage, res: ServerResponse) {
    // Another site can point its own name at this computer. Its requests carry that name.
    if (req.headers.host !== `127.0.0.1:${port}`) return res.writeHead(403).end();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && req.url === "/") {
      const nonce = randomBytes(16).toString("base64");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
      return res.end(relayPage(studio, nonce));
    }
    if (req.method === "GET" && req.url === "/status" && req.headers[FROM_CLI]) return res.end(JSON.stringify({ project }));
    if (req.method === "POST" && req.url === "/open" && req.headers[FROM_CLI] && !req.headers.origin) {
      const next = await body(req) as LookOptions;
      const url = appAddress(next.url);
      studio = normalizeApiUrl(next.studio);
      await open(url);
      return res.end();
    }
    if (req.method === "POST" && req.url === "/picture" && req.headers.origin === self) {
      const request = pictureRequest(await body(req));
      if (request.project !== project) {
        throw new Problem("Another project’s app is open. Copy this project’s command from Studio and run it.");
      }
      const { png, metadata } = await inTurn((context) => photograph(onlyPage(context), request));
      res.setHeader("Content-Type", "image/png");
      res.setHeader("X-Picture", JSON.stringify(metadata));
      return res.end(png);
    }
    return res.writeHead(404).end();
  }

  const server = createServer((req, res) => {
    void answer(req, res).catch((error) => {
      // Studio's small window reads a dropped connection as a closed app.
      if (res.headersSent || windowClosed) return res.destroy();
      res.writeHead(error instanceof Problem ? 409 : 500, { "Content-Type": "text/plain; charset=utf-8" })
        .end(error instanceof Problem ? error.message : "Studio couldn’t take the picture. Bring your app’s window to the front, then try again.");
    });
  });
  // The port is the lock. A second helper for the same project never opens a second window.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  try {
    const context = await launch();
    const closed = new Promise<void>((resolve) => context.on("close", () => {
      server.close(() => resolve());
      server.closeAllConnections();
    }));
    // Closing the last window on a Mac leaves the browser running.
    const watch = (page: Page) => page.on("close", () => {
      if (context.pages().length) return;
      windowClosed = true;
      void context.close();
    });
    context.pages().forEach(watch);
    // Without a listener, alert() and confirm() are answered before the person sees them.
    context.on("dialog", () => undefined);
    context.on("page", watch);
    opened(context);
    return { open, closed };
  } catch (error) {
    failed(error);
    server.close();
    server.closeAllConnections();
    throw error;
  }
}

const READY = [
  "Your app is open in its own window. Sign in if you need to, and leave it open.",
  "Then go back to Studio and take the picture.",
];

async function askRunning({ project, studio, url }: LookOptions, fetcher: typeof fetch): Promise<boolean> {
  const at = `http://127.0.0.1:${helperPort(project)}`;
  const headers = { [FROM_CLI]: "1" };
  let status: Response;
  try {
    status = await fetcher(`${at}/status`, { headers, signal: AbortSignal.timeout(3000) });
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") return false;
    throw new Problem("Another program is using the connection Studio needs. Close it, then run this again.");
  }
  const running = await status.json().catch(() => null) as { project?: string } | null;
  if (running?.project !== project) {
    throw new Problem(running?.project
      ? "Another project’s app is open. Close its window, then run this again."
      : "Another program is using the connection Studio needs. Close it, then run this again.");
  }
  const response = await fetcher(`${at}/open`, { method: "POST", headers, body: JSON.stringify({ project, studio, url }) });
  if (!response.ok) throw new Problem(await response.text());
  return true;
}

const CHILD = "STUDIO_OS_LOOK_CHILD";

/** Opens the app in the background, so an agent that runs this gets its prompt back. */
export async function look(env: Pick<ConnectEnv, "home" | "log" | "fetch" | "getEnv">, options: LookOptions): Promise<boolean> {
  if (env.getEnv(CHILD)) {
    await runInBackground(env.home, options);
    return true;
  }
  try {
    if (!await askRunning(options, env.fetch)) {
      // Another run of the same command may have opened the window in the meantime.
      await startInBackground().catch(async (error) => { if (!await askRunning(options, env.fetch)) throw error; });
    }
    READY.forEach((line) => env.log(line));
    return true;
  } catch (error) {
    env.log(error instanceof Problem ? error.message : NO_WINDOW);
    return false;
  }
}

function startInBackground(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
      detached: true, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"], env: { ...process.env, [CHILD]: "1" },
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("The helper stopped.")));
    child.once("message", ({ problem }: { problem?: string }) => {
      child.disconnect();
      child.unref();
      if (problem) reject(new Problem(problem));
      else resolve();
    });
  });
}

async function runInBackground(home: string, { url, ...options }: LookOptions) {
  const report = (problem?: string) => { if (process.connected) process.send!({ problem }); };
  const profile = path.join(home, ".studio-os", "browser", options.project);
  try {
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const helper = await serve(options, () => openWindow(profile));
    await helper.open(url).then(() => report(), (error) => report(error instanceof Problem ? error.message : NO_WINDOW));
    await helper.closed;
  } catch {
    report(NO_WINDOW);
  }
}
