import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { writePage } from "../../lib/editor/lock";
import type { openFrame, Live } from "../../lib/editor/frame";
import { launchBrowser } from "./browser";

type Owner = Window & { bridge: { openFrame: typeof openFrame }; line: Live; x: number; y: number; ready: boolean };
const bundle = (entry: string, globalName: string) => buildSync({
  entryPoints: [entry], globalName, format: "iife", bundle: true, write: false, minify: true,
}).outputFiles[0].text;

test("a swipe inside a scaled phone preview stops at the last touch", async () => {
  const html = writePage({
    html: "", body: "", scripts: [], styles: ["#root{height:900px}"],
    runtime: bundle("lib/editor/page/runtime.ts", "StudioEditable") + ";StudioEditable.start(true)",
    main: 'document.querySelector("#root").textContent="Pricing"',
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10_000);
    // Give the sealed frame an owner document, as in Studio. Chrome can
    // terminate when sandboxing srcdoc under a site-less about:blank tab.
    await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><iframe style="width:390px;height:900px;transform:scale(.913)"></iframe>' }));
    await page.goto("https://studio.invalid/");
    await page.addScriptTag({ content: bundle("lib/editor/frame.ts", "bridge") });
    await page.evaluate(html => {
      const w = window as unknown as Owner;
      w.x = w.y = 0;
      w.line = w.bridge.openFrame(document.querySelector("iframe")!, html, msg => {
        if (msg.type === "ready") w.ready = true;
        if (msg.type === "pan") { w.x += msg.x; w.y += msg.y; }
      });
    }, html);
    await page.waitForFunction(() => (window as unknown as Owner).ready);
    const drag = async (how: "swipe" | "cancel" | "tap" | "scroll" | "slider" | "carousel") => {
      await page.frameLocator("iframe").locator("#root").evaluate((root, how) => {
        if (how === "scroll") {
          root.setAttribute("style", "height:200px;overflow-y:auto");
          root.innerHTML = '<div style="height:600px"></div>';
        }
        const keep = new AbortController();
        const consumed = how === "slider" ? "touchmove" : how === "carousel" ? "touchstart" : null;
        if (consumed) root.addEventListener(consumed, event => event.preventDefault(), { passive: false, signal: keep.signal });
        // Chromium can combine events from two layouts as the frame moves.
        // On the 390 px test device only changedTouches carried its final point.
        const events: [string, number, number][] = [["touchstart", 337, 500]];
        if (how !== "tap") events.push(["touchmove", 337, 474], ["touchmove", 310, 357]);
        events.push([how === "cancel" ? "touchcancel" : "touchend", 337, 380]);
        for (const [type, screenX, screenY] of events) {
          const point = new Touch({ target: root, identifier: 4, screenX, screenY });
          const touches = type === "touchend" || type === "touchcancel" ? [] : [point];
          root.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: [point] }));
        }
        keep.abort();
      }, how);
      return page.evaluate(async () => {
        const w = window as unknown as Owner;
        await w.line.read({});
        const result = [w.x, w.y];
        w.x = w.y = 0;
        return result;
      });
    };
    assert.deepEqual(await drag("swipe"), [0, -120]);
    assert.deepEqual(await drag("cancel"), [-27, -143]);
    assert.deepEqual(await drag("tap"), [0, 0]);
    assert.deepEqual(await drag("slider"), [0, 0]);
    assert.deepEqual(await drag("carousel"), [0, 0]);
    assert.deepEqual(await drag("scroll"), [0, 0]);
  } finally { await browser.close(); }
});
