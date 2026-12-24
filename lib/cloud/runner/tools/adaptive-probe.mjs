// Trusted browser user in a disposable, offline VM. Never import project code here.
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";

async function readBuild(path) {
  // The parent of the project is not writable by the app. Never follow links
  // or trust the size of an app-owned file, even after the build process exits.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 5_400_000) throw new Error();
    const data = Buffer.alloc(stat.size);
    if ((await file.read(data)).bytesRead !== stat.size) throw new Error();
    return data.toString("utf8");
  } finally {
    await file.close();
  }
}

async function trustedScript(file) {
  // Node 24 strips types without installing a compiler in the sandbox. These
  // files come from Studio's protected tools directory, never the project.
  const source = await readFile(join(import.meta.dirname, file + ".ts"), "utf8");
  return stripTypeScriptTypes(source).replace(/^import .*?from ["']\.\.\/protocol["'];?$/m, "").replace("export function ", "function ");
}

// Serialized ahead of app scripts. There is deliberately no fallback to
// network fetch. Even absolute URLs to the editor are rejected.
function localAssets(entries) {
  const available = new Map(entries);
  Object.defineProperty(globalThis, "fetch", { configurable: false, writable: false, value: async (target, options) => {
    options?.signal?.throwIfAborted();
    if (typeof target !== "string" || !/^(?:\.\/|\/)?data\//.test(target) ||
        (options?.method ?? "GET") !== "GET") throw new TypeError("Only bundled data is available");
    const path = target.replace(/^(?:\.\/|\/)?/, "/").split(/[?#]/)[0];
    const payload = available.get(path);
    if (payload === undefined) return new Response(null, { status: 404 });
    const data = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    return new Response(data, { headers: { "Content-Type": path.endsWith(".json") ? "application/json" : "application/octet-stream" } });
  }});
}

const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
const size = { width: 1280, height: 800 };

export async function inspectAdaptive(browser, settings, path) {
  const { setup, protocol, tests } = settings.adaptive;
  const source = await readBuild(path);
  const runtime = await trustedScript("runtime");
  const encoded = JSON.stringify(setup).replace(/</g, "\\u003c");
  const inline = "(" + localAssets.toString() + ")(" + JSON.stringify(settings.adaptive.assets) + ");(()=>{const PROTOCOL=" + protocol + ";\n" + runtime + "\nstart({..."+encoded+",workshop:!!globalThis.__studioProbe})})()";
  const html = '<!doctype html><meta charset="utf-8"><script>' + inline.replace(/<\/script/gi,"<\\/script") +
    "</script>" + source.replace(/^\s*<!doctype html>/i, "");
  const ids = [];
  if (!tests.length) return { html, ids }; // Reopen a recipe from this exact revision.

  // Use Chromium screenshots, not app-reported effects. Hold time and chance
  // at one moment to keep an animation from passing every candidate.
  const freeze = "(function(){\n" + await trustedScript("still") + "\nstill();globalThis.__studioProbe=true})();";
  const url = "https://play.invalid" + settings.route;
  const begin = Date.now();
  async function scene(changes) {
    const page = await browser.newPage({
      viewport: size, deviceScaleFactor: 0.5,
      colorScheme: settings.theme, reducedMotion: settings.reducedMotion ? "reduce" : "no-preference",
      serviceWorkers: "block",
    });
    try {
      page.setDefaultTimeout(5000);
      let failed = false;
      page.on("pageerror", () => { failed = true; });
      await page.routeWebSocket("**/*", ws => ws.close());
      await page.route("**/*", route => {
        if (route.request().url() === url && route.request().isNavigationRequest())
          return route.fulfill({ contentType: "text/html", body: html, headers: { "content-security-policy": policy } });
        failed = true;
        return route.abort();
      });
      await page.addInitScript({ content: freeze + "globalThis.__studioGiven=" + JSON.stringify(changes) + ";" });
      await page.goto(url);
      await page.evaluate(async () => {
        await globalThis.__still.step(6);
        globalThis.workshop().hold(true);
      });
      async function draw(values) {
        const usable = await page.evaluate(async next => {
          const shop = globalThis.workshop();
          if (!next.every(([slot]) => shop.known().has(slot))) return false;
          shop.set(next);
          shop.redraw();
          await document.fonts.ready;
          return !shop.problems.length;
        }, values);
        return usable && !failed ? page.screenshot({ animations: "disabled" }) : null;
      }
      return { draw, close: () => page.close() };
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  const live = await scene([]);
  try {
    const base = await live.draw([]);
    if (!base || !(await live.draw([]))?.equals(base)) return { html, ids };
    for (const test of tests) {
      if (ids.length >= 5 || Date.now() - begin > 27_000) break;
      const low = await live.draw(test.low);
      const high = await live.draw(test.high);
      const reset = await live.draw(test.reset);
      if (!low || !high || !reset || !reset.equals(base) || low.equals(high) || low.equals(base) || high.equals(base)) continue;
      // A value can be cached in a second place on startup. A live-only
      // effect that disagrees with a fresh initialization isn't a safe knob.
      const fresh = await scene(test.high);
      try {
        const started = await fresh.draw([]);
        if (started?.equals(high)) ids.push(test.id);
      } finally {
        await fresh.close();
      }
    }
    return { html, ids };
  } finally {
    await live.close();
  }
}
