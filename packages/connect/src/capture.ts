import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import type { Browser, Page } from "playwright";
import type { CaptureManifest, CaptureOptions, ConnectEnv } from "./types";

type LocalEnv = Pick<ConnectEnv, "home" | "log">;
type Ask = (prompt: string) => Promise<string>;

function validSize(width: number, height: number) {
  return Number.isInteger(width) && width >= 320 && width <= 2560 &&
    Number.isInteger(height) && height >= 240 && height <= 2000;
}

// A resume file is untrusted. Never spread its fields into an export or navigate from it.
async function resumeManifest(file: string): Promise<CaptureManifest> {
  const info = await stat(file);
  if (!info.isFile() || info.size > 4096) throw new Error("Invalid manifest.");
  const m = JSON.parse(await readFile(file, "utf8")) as CaptureManifest;
  if (m?.version !== 1 || m.scope !== "viewport" || m.dpr !== 1 ||
      !validSize(m.width, m.height) || m.width !== m.pixelWidth || m.height !== m.pixelHeight ||
      !Number.isSafeInteger(m.scrollX) || !Number.isSafeInteger(m.scrollY) ||
      typeof m.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(m.sha256) ||
      typeof m.stateKey !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.stateKey)) {
    throw new Error("Invalid manifest.");
  }
  return m;
}

async function measure(page: Page) {
  return page.evaluate(() => ({
    width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio,
    scrollX: window.scrollX, scrollY: window.scrollY,
  }));
}

/** The CLI has no Studio transport. The local browser exclusively owns the app session. */
export async function captureSession(browser: Browser, env: LocalEnv, options: CaptureOptions, ask: Ask) {
  let baseline = options.resume ? await resumeManifest(options.resume) : undefined;
  const { width, height } = baseline ?? options.viewport ?? { width: 1440, height: 900 };
  if (!validSize(width, height)) throw new Error("Invalid viewport.");
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, acceptDownloads: false });
  const preview = await browser.newContext({ offline: true, javaScriptEnabled: false, viewport: { width, height } });
  let route: string | undefined;
  try {
    const page = await context.newPage();
    env.log("Navigate in the original tab, sign in and stage the screen. App credentials stay in this temporary browser.");
    env.log("A preview stays in memory. An export saves local files only. Close this session with Enter.");
    if (baseline || options.stateKey) {
      env.log("Recreate the original route, account, data, filters and modal. The state key contains no URL.");
    }
    while (!page.isClosed()) {
      const action = await ask(route
        ? "Type preview, recapture, reload or Enter to exit > "
        : "Type preview, reload or Enter to exit > ");
      if (!action) break;
      if (action === "reload") {
        await page.reload({ waitUntil: "domcontentloaded" });
        env.log("Restage the original account, data, filters and modal before previewing.");
        continue;
      }
      if (action !== "preview" && action !== "recapture") continue;
      const url = page.url();
      if (!/^https?:\/\//.test(url) || (route && url !== route) || (action === "recapture" && !route)) {
        env.log("Return to the original app route or start a new capture session.");
        continue;
      }
      if (action === "recapture") {
        await page.setViewportSize({ width, height });
        if (page.url() === url) await page.reload({ waitUntil: "domcontentloaded" });
        if (page.url() !== url) {
          env.log("The app redirected. Return to the original app route before recapturing.");
          continue;
        }
        env.log("Restore the account, data, filters and modal in the original tab. Scroll will be restored before preview.");
        if (await ask("Type ready to preview the restaged screen, or Enter to cancel > ") !== "ready") continue;
        if (page.url() !== url) {
          env.log("Return to the original app route before recapturing.");
          continue;
        }
      }
      if (baseline) {
        await page.setViewportSize({ width, height });
        await page.evaluate(([left, top]) => window.scrollTo({ left, top, behavior: "instant" }),
          [baseline.scrollX, baseline.scrollY] as const);
      }
      const before = await measure(page);
      const png = await page.screenshot({ type: "png", fullPage: false, scale: "device" });
      const now = await measure(page);
      const { scrollX, scrollY } = now;
      if (page.url() !== url || JSON.stringify(now) !== JSON.stringify(before) ||
          now.width !== width || now.height !== height || now.dpr !== 1 ||
          !Number.isSafeInteger(scrollX) || !Number.isSafeInteger(scrollY) ||
          (baseline && (scrollX !== baseline.scrollX || scrollY !== baseline.scrollY))) {
        env.log("Screen state changed. Restage it and try again.");
        continue;
      }
      if (png.length > 8 * 1024 * 1024 || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
        env.log("PNG exceeds 8 MiB or has unexpected dimensions. Restart with a smaller viewport.");
        continue;
      }

      // Never inject the captured bytes into the application page.
      const tab = await preview.newPage();
      try {
        await tab.setContent(`<body style="margin:0"><img alt="Local capture preview" src="data:image/png;base64,${png.toString("base64")}">`);
        await tab.bringToFront();
        env.log("Check the preview for secrets. Confirm the route, account, data, filters and modal match the intended state.");
        const reuseKey = baseline?.stateKey ?? options.stateKey;
        if (reuseKey && await ask("Type same to confirm the same staged state, or Enter to restage > ") !== "same") continue;
        if (await ask("Type export to save this image locally, or Enter to discard > ") !== "export") continue;
        if (tab.isClosed() || page.url() !== url) {
          env.log("Preview closed or app route changed. Preview again.");
          continue;
        }
        const manifest: CaptureManifest = {
          version: 1, sha256: createHash("sha256").update(png).digest("hex"),
          stateKey: reuseKey ?? randomUUID(), scope: "viewport",
          width, height, dpr: 1, scrollX, scrollY, pixelWidth: width, pixelHeight: height,
        };
        const root = path.join(env.home, ".studio-os", "captures");
        await mkdir(root, { recursive: true, mode: 0o700 });
        const folder = await mkdtemp(path.join(root, "screen-"));
        await writeFile(path.join(folder, "screen.png"), png, { mode: 0o600, flag: "wx" });
        await writeFile(path.join(folder, "screen.json"), JSON.stringify(manifest), { mode: 0o600, flag: "wx" });
        baseline = manifest;
        route = url;
        env.log(`Saved screen.png and screen.json in ${folder}. Keep this session open to recapture.`);
      } finally {
        await tab.close();
        if (!page.isClosed()) await page.bringToFront();
      }
    }
  } finally {
    await Promise.all([preview.close(), context.close()]);
  }
}

export async function capture(env: LocalEnv, options: CaptureOptions) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: false, chromiumSandbox: true });
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController();
  input.on("SIGINT", () => stop.abort());
  input.on("close", () => stop.abort());
  browser.on("disconnected", () => stop.abort());
  try {
    await captureSession(browser, env, options, async (prompt) => {
      if (stop.signal.aborted) return "";
      return (await input.question(prompt, { signal: stop.signal })).trim();
    });
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    input.close();
    await browser.close();
  }
}
