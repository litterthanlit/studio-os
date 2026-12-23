import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { BrowserContext, Dialog, Page } from "playwright-core";
import { appAddress } from "./args";
import { openWindow } from "./browser";
import { validSize } from "./capture";
import { projectIn } from "./idea-files";
import { Ideas, onThisComputer, putBack, Tabs, type AppPage, type AppWindow } from "./ideas";
import { Problem } from "./problem";
import { helperPort, type PictureRequest } from "./protocol";
import type { CaptureManifest, ConnectEnv, IdeasOptions, LookOptions } from "./types";
import { normalizeApiUrl } from "./verify-server";

const NO_WINDOW = "Studio couldn’t open a browser window here. Run this on the computer where you use Studio, with Google Chrome installed.";
const MAC_HAS_IT = "Your app is open in Studio’s Mac app. Close it there, then run this again.";
const NO_PICTURE = "Studio’s Mac app can’t take this picture yet. Close your app there, then copy the command from Studio and run it.";
const FROM_CLI = "x-studio-helper";
const MAX_PNG = 8 * 1024 * 1024;

// The text cursor blinks. Next.js draws its badge over every page it serves in development, and its error dialog stays visible.
const HIDE = "* { caret-color: transparent !important } [data-next-badge-root], [data-nextjs-dev-tools-button], [data-studio-os] { visibility: hidden !important }";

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

export type Helper = {
  open: (url: string) => Promise<void>;
  closed: Promise<void>;
  /** Puts the app's files back at once, for a program that is being closed. */
  stop: () => void;
  /** Says which address is the app's own, for a window that opens addresses itself. Call it before the address loads. */
  appAt: (url: string) => void;
  /** Settles on nothing once ideas can be tried here, or on the sentence that says why they can't. */
  ideas: Promise<string | null>;
  agent: () => "nothing" | "asked" | "working";
  /** Whether an agent is waiting on the command right now. */
  listening: () => boolean;
};

type ServeOptions = Omit<LookOptions, "url"> & {
  /** Only a program that can read this may ask for work that changes files. */
  key?: string;
  /** Keeps the last thing the agent still has to hear. */
  farewell?: (text: string) => void;
  /** The app's repo. With it, Studio's button is on the page before any agent runs. */
  root?: string;
  /** Why nothing is coming, from a window that can see the agent itself. */
  stuck?: () => string | null;
};

/** What only a browser can do for Studio. */
type Browsing<W> = {
  show: (window: W, url: string) => Promise<void>;
  photograph: (window: W, request: PictureRequest) => ReturnType<typeof photograph>;
};

const isKey = (given: unknown, key: string) => typeof given === "string" && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));

/** Runs until the app's window closes. Listens on this computer only. */
export const serve = (options: ServeOptions, launch: () => Promise<BrowserContext>): Promise<Helper> => listen<Page, BrowserContext>(options, async () => {
  const context = await launch();
  // Without a listener, alert() and confirm() are answered before the person sees them.
  context.on("dialog", () => undefined);
  return context;
}, { show, photograph: (context, request) => photograph(onlyPage(context), request) });

/** The same for a window that somebody else opened and loads, such as the Mac app's. */
export const serveWindow = (options: ServeOptions, window: AppWindow): Promise<Helper> => listen(options, async () => window);

async function listen<P extends AppPage, W extends AppWindow<P>>(options: ServeOptions, launch: () => Promise<W>, browsing?: Browsing<W>): Promise<Helper> {
  const { project } = options;
  const apps = new Set<string>();
  const appAt = (url: string) => { apps.add(new URL(url).hostname); };
  const open = async (url: string) => {
    if (!browsing) throw new Problem(MAC_HAS_IT);
    appAt(url);
    await inTurn((window) => browsing.show(window, url));
  };
  /** Someone signing in leaves the app for a moment. Studio adds nothing to other websites. */
  const isApp = (address: string) => {
    const { protocol, hostname } = URL.canParse(address) ? new URL(address) : { protocol: "", hostname: "" };
    return /^https?:$/.test(protocol) && (apps.has(hostname) || onThisComputer(hostname));
  };
  let tabs: Tabs | undefined;
  let ideas: Promise<Ideas> | undefined;
  let session: Ideas | undefined;
  const port = helperPort(project);
  const self = `http://127.0.0.1:${port}`;
  let studio = options.studio;
  let windowClosed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let opened!: (window: W) => void;
  let failed!: (error: unknown) => void;
  const ready = new Promise<W>((resolve, reject) => { opened = resolve; failed = reject; });
  ready.catch(() => undefined);
  // One thing at a time in the window. A failure does not stop the next one.
  const inTurn = <T>(work: (window: W) => Promise<T>): Promise<T> => {
    const next = queue.then(() => ready).then((window) => within(40_000, work(window)));
    queue = next.catch(() => undefined);
    return next;
  };

  const openIdeas = (root: string) => {
    ideas ??= ready.then(() => alone(root, async () => {
      // Nobody would be left to put the files back.
      if (windowClosed) throw new Problem(CLOSED);
      const other = await triedBy(root, fetch);
      if (other && other !== project) throw new Problem("Another Studio window is trying ideas in this folder. Close that window, then open your app here again.");
      return Ideas.open(tabs!, { root, project, allowed: isApp, stuck: options.stuck });
    }));
    return ideas.then((open) => (session = open), (error) => { ideas = undefined; throw error; });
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
    // Ideas change files, so this takes more than running on the same computer.
    if (req.method === "POST" && req.url === "/ideas" && !req.headers.origin && options.key && isKey(req.headers[FROM_CLI], options.key)) {
      const { root: given, wait } = await body(req) as { root: string; wait: number };
      // One folder has one name here, whatever way led to it.
      const root = realpathSync.native(given);
      const session = await openIdeas(root);
      if (session.root !== root) throw new Problem("Your app is open for another folder. Run this in the folder it was opened from, or close its window first.");
      const work = await session.next(Math.min(240, wait) * 1000, () => res.destroyed);
      return res.end(JSON.stringify({ work, waiting: session.waiting() }));
    }
    if (req.method === "POST" && req.url === "/picture" && req.headers.origin === self) {
      const request = pictureRequest(await body(req));
      if (request.project !== project) {
        throw new Problem("Another project’s app is open. Copy this project’s command from Studio and run it.");
      }
      if (!browsing) throw new Problem(NO_PICTURE);
      if (session?.open) throw new Problem("Your app is showing ideas. Keep one or put everything back there, then try again.");
      const { png, metadata } = await inTurn((window) => browsing.photograph(window, request));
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
    const window = await launch();
    const closed = new Promise<void>((resolve) => window.on("close", () => void (async () => {
      windowClosed = true;
      // It may still be opening.
      const last = await (session ?? await ideas?.catch(() => undefined))?.close();
      try { if (last) options.farewell?.(last); } catch { /* Nowhere to keep it. The window still closes. */ }
      server.close(() => resolve());
      server.closeAllConnections();
    })()));
    // Closing the last window on a Mac leaves the browser running.
    const watch = (page: P) => page.on("close", () => {
      if (window.pages().length) return;
      windowClosed = true;
      void window.close();
    });
    window.pages().forEach(watch);
    window.on("page", watch);
    if (options.key || options.root) tabs = await Tabs.open(window);
    opened(window);
    const { root } = options;
    // Git names a folder by where it really is, and so does the command the agent runs.
    const early = root
      ? Promise.resolve().then(() => openIdeas(realpathSync(root))).then(() => null, (error) =>
        (error instanceof Problem ? error.message : "Studio couldn’t set up ideas in your app’s folder. Check that you can save files there."))
      : Promise.resolve(null);
    return {
      open, closed, appAt, ideas: early,
      stop: () => { const last = session?.stop(); if (last) options.farewell?.(last); },
      agent: () => session?.owed() ?? "nothing",
      listening: () => session?.waitedOn ?? false,
    };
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

const addressOf = (project: string) => `http://127.0.0.1:${helperPort(project)}`;

async function isRunning(project: string, fetcher: typeof fetch): Promise<boolean> {
  let status: Response;
  try {
    status = await fetcher(`${addressOf(project)}/status`, { headers: { [FROM_CLI]: "1" }, signal: AbortSignal.timeout(3000) });
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "ECONNREFUSED") return false;
    // A sandbox that keeps commands off the network refuses the connection itself.
    if (code === "EPERM" || code === "EACCES") {
      throw new Problem("This command isn’t allowed to reach Studio’s window on this computer. Ask the builder to let it use the network, then run it again.");
    }
    throw new Problem("Another program is using the connection Studio needs. Close it, then run this again.");
  }
  const running = await status.json().catch(() => null) as { project?: string } | null;
  if (running?.project !== project) {
    throw new Problem(running?.project
      ? "Another project’s app is open. Close its window, then run this again."
      : "Another program is using the connection Studio needs. Close it, then run this again.");
  }
  return true;
}

async function askRunning({ project, studio, url }: LookOptions, fetcher: typeof fetch): Promise<boolean> {
  if (!await isRunning(project, fetcher)) return false;
  const response = await fetcher(`${addressOf(project)}/open`, { method: "POST", headers: { [FROM_CLI]: "1" }, body: JSON.stringify({ project, studio, url }) });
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

/** The project whose window is trying ideas in this repo right now. One that is too busy to answer still counts. */
async function triedBy(root: string, fetcher: typeof fetch): Promise<string | null> {
  const project = projectIn(root);
  if (!project) return null;
  try {
    const status = await fetcher(`${addressOf(project)}/status`, { headers: { [FROM_CLI]: "1" }, signal: AbortSignal.timeout(3000) });
    const running = await status.json().catch(() => null) as { project?: string } | null;
    return running?.project === project ? project : null;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED" ? null : project;
  }
}

/**
 * Decides who tries ideas in a folder one window at a time, so two that open at the same moment never both find it free.
 * The port is the lock, as for a project. The system lets go of it whatever happens to this program.
 */
async function alone<T>(root: string, work: () => Promise<T>): Promise<T> {
  // One folder has one lock, whatever way led to it.
  const port = helperPort(realpathSync.native(root)) + 2000;
  const lock = createServer((_, res) => res.end());
  for (const until = Date.now() + 10_000; ;) {
    const taken = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      lock.once("error", resolve);
      lock.listen(port, "127.0.0.1", () => { lock.off("error", resolve); resolve(null); });
    });
    if (!taken) break;
    if (taken.code !== "EADDRINUSE") throw taken;
    if (Date.now() > until) throw new Problem("Another program is using the connection Studio needs. Close it, then run this again.");
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  try {
    return await work();
  } finally {
    lock.close();
  }
}

/**
 * For a window that opens a folder before the app in it runs, since the app may not even start with half an idea in it.
 * Leaves the folder alone while another window is trying ideas there.
 */
export const recoverFolder = (root: string): Promise<ReturnType<typeof putBack>> =>
  alone(root, async () => (await triedBy(root, fetch) ? null : putBack(root)));

const browserFolder = (home: string) => path.join(home, ".studio-os", "browser");
const keyFile = (home: string, project: string) => path.join(browserFolder(home), `${project}.key`);
const lastFile = (home: string, project: string) => path.join(browserFolder(home), `${project}.last`);

/** What whoever serves a window leaves for the agent's command: the private key, and the last words. */
export function agentFiles(home: string, project: string) {
  const key = randomBytes(24).toString("hex");
  const write = (file: string, text: string) => {
    mkdirSync(browserFolder(home), { recursive: true, mode: 0o700 });
    rmSync(file, { force: true });
    writeFileSync(file, text, { mode: 0o600 });
  };
  return {
    key,
    /** Only once the server is up, so a second one never replaces the first one's key. */
    save: () => write(keyFile(home, project), key),
    farewell: (text: string) => write(lastFile(home, project), text),
  };
}

function repoAt(env: Pick<ConnectEnv, "home" | "cwd">): string {
  let root = "";
  try {
    root = path.resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: env.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch { /* Not a repo, or no Git. */ }
  if (!root || root === path.resolve(env.home)) throw new Problem("Run this in your app’s folder. It has to be a Git repo, so nothing of yours can get lost.");
  return root;
}

const CLOSED = "The app’s window is closed. Stop here, unless the builder asks for more. Run this with the address to open it again.";

/** Waits until the builder wants something in the running app, then tells the agent what. */
export async function ideas(env: Pick<ConnectEnv, "home" | "cwd" | "log" | "fetch" | "getEnv">, { url, wait, ...options }: IdeasOptions): Promise<boolean> {
  if (env.getEnv(CHILD) && url) {
    await runInBackground(env.home, { ...options, url });
    return true;
  }
  const { project } = options;
  try {
    const root = repoAt(env);
    const other = await triedBy(root, env.fetch);
    if (other && other !== project) {
      throw new Problem("Another Studio project is trying ideas in this folder. Close its window, then run this again.");
    }
    // Nobody may have been waiting when the window closed. If it was killed, an idea can still be in the app.
    const owed = async (running: boolean) => {
      const last = await readFile(lastFile(env.home, project), "utf8").catch(() => "");
      const back = running ? "" : (await recoverFolder(root))?.agent;
      await rm(lastFile(env.home, project), { force: true });
      return [last, back].filter(Boolean).join("\n\n");
    };
    const running = await isRunning(project, env.fetch);
    const last = await owed(running);
    if (!running && !url) { env.log(last || CLOSED); return true; }
    if (last) env.log(`${last}\n`);
    if (!running) {
      await startInBackground().catch(async (error) => { if (!await isRunning(project, env.fetch)) throw error; });
      env.log("The app is open in its own window. The builder can choose Change something there and point at anything.\n");
    }
    const key = await readFile(keyFile(env.home, project), "utf8").catch(() => "");
    let nothing = "";
    for (const until = Date.now() + wait * 1000; ;) {
      const left = Math.ceil((until - Date.now()) / 1000);
      const response = left > 0 ? await env.fetch(`${addressOf(project)}/ideas`, {
        method: "POST", headers: { [FROM_CLI]: key }, body: JSON.stringify({ root, wait: left }),
      }).catch(() => null) : undefined;
      if (response === undefined) { env.log(nothing); return true; }
      if (!response) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (await isRunning(project, env.fetch)) continue;
        env.log(await owed(false) || CLOSED);
        return true;
      }
      if (response.status === 404) throw new Problem("Your app’s window was opened by an older version of Studio. Close it, then run this again with the address.");
      if (!response.ok) throw new Problem(await response.text());
      const { work, waiting } = await response.json() as { work: string | null; waiting: string };
      if (work) { env.log(work); return true; }
      nothing = waiting;
    }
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
  const profile = path.join(browserFolder(home), options.project);
  const { key, save, farewell } = agentFiles(home, options.project);
  try {
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const helper = await serve({ ...options, key, farewell }, () => openWindow(profile));
    save();
    process.on("exit", helper.stop);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1));
    await helper.open(url).then(() => report(), (error) => report(error instanceof Problem ? error.message : NO_WINDOW));
    await helper.closed;
  } catch {
    report(NO_WINDOW);
  }
}
