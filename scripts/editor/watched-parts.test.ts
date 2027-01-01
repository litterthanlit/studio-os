import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { writePage } from "../../lib/editor/lock";
import type { openFrame, Live } from "../../lib/editor/frame";
import { PROTOCOL, type Box } from "../../lib/editor/page/protocol";
import { launchBrowser } from "./browser";

type Owner = Window & { bridge: { openFrame: typeof openFrame }; line: Live; boxes: Record<string, Box[]> };
type Counter = Window & { queries: number; frames: number };
const bundle = (file: string, globalName: string) => buildSync({
  entryPoints: [file], globalName, format: "iife", bundle: true, write: false, minify: true,
}).outputFiles[0].text;

test("a late greeting from a removed comparison cannot reopen its message channel", async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><iframe></iframe>" }));
  await page.goto("https://studio.invalid/");
  await page.addScriptTag({ content: bundle("lib/editor/frame.ts", "bridge") });
  const messages = await page.evaluate(protocol => {
    const frame = document.querySelector("iframe")!;
    let attempts = 0;
    const line = (window as unknown as Owner).bridge.openFrame(frame, "", () => {}, { hand() { attempts++; } });
    frame.remove();
    // Both the queued greeting's source and contentWindow can now be null.
    window.dispatchEvent(new MessageEvent("message", { source: null, data: { studio: "editable", protocol } }));
    line.close();
    return attempts;
  }, PROTOCOL);
  assert.equal(messages, 0);
});

test("a gap drag tracks all watched copies without a page query per flex child", async () => {
  const parts = Array.from({ length: 200 }, (_, i) => "p" + i);
  const html = writePage({
    html: "", body: "", scripts: [], styles: ["#root{display:flex;flex-direction:column}div>div{height:10px}"],
    runtime: bundle("lib/editor/page/runtime.ts", "StudioEditable") + ";StudioEditable.start(true)",
    main: `
      const root = document.getElementById("root");
      root.dataset.studioPart = "stack";
      for (const id of ${JSON.stringify(parts)}) {
        const row = document.createElement("div");
        row.dataset.studioPart = id;
        root.append(row);
      }
      root.children[0].dataset.studioUse = "p0";
      root.children[1].dataset.studioUse = "p0";
      root.children[2].dataset.studioLent = "p0";
      root.children[3].hidden = true;
      window.queries = window.frames = 0;
      Document.prototype.querySelectorAll = new Proxy(Document.prototype.querySelectorAll, {
        apply(query, target, args) {
          window.queries++;
          return Reflect.apply(query, target, args);
        }
      });
      requestAnimationFrame(function tick() { window.frames++; requestAnimationFrame(tick); });
    `,
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    // Give the sealed frame an owner document, as in Studio. Chrome can
    // terminate when sandboxing srcdoc under a site-less about:blank tab.
    await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><iframe></iframe>" }));
    await page.goto("https://studio.invalid/");
    await page.addScriptTag({ content: bundle("lib/editor/frame.ts", "bridge") });
    await page.evaluate(({ html, parts }) => {
      const w = window as unknown as Owner;
      w.line = w.bridge.openFrame(document.querySelector("iframe")!, html, message => {
        if (message.type === "watched") w.boxes = message.boxes;
      });
      w.line.watch(parts);
      w.line.send({ type: "select", spot: { part: "stack", copy: 0 }, state: null });
    }, { html, parts });
    await page.waitForFunction(() => (window as unknown as Owner).boxes?.p199);
    const root = page.frameLocator("iframe").locator("#root");
    const stats = () => root.evaluate(() => {
      const w = window as unknown as Counter;
      return { queries: w.queries, frames: w.frames };
    });
    const before = await stats();
    for (let gap = 1; gap <= 12; gap++) {
      await page.evaluate(gap => (window as unknown as Owner).line.show([
        { part: "stack", css: { gap: gap + "px" }, states: [] },
      ], true), gap);
      await page.waitForFunction(gap => (window as unknown as Owner).boxes.p199[0].y === (10 + gap) * 198, gap);
    }
    const after = await stats();
    const frames = after.frames - before.frames, queries = after.queries - before.queries;
    const boxes = await page.evaluate(() => (window as unknown as Owner).boxes);
    assert.deepEqual(Object.keys(boxes), parts.filter(id => id !== "p3"));
    assert.deepEqual(boxes.p0.map(b => b.y), [0, 22, 44], "One box per element in DOM order, including use and lent IDs");
    assert.deepEqual(boxes.p1, [boxes.p0[1]]);
    assert.deepEqual(boxes.p2, [boxes.p0[2]]);
    // Attribute-only changes must be visible even when the page doesn't resize.
    await root.evaluate(el => el.children[1].setAttribute("data-studio-use", "p2"));
    await page.waitForFunction(() => (window as unknown as Owner).boxes.p2.length === 2);
    await root.evaluate(el => el.prepend(el.children[2]));
    await page.waitForFunction(() => (window as unknown as Owner).boxes.p2[0].y === 0);
    const reordered = await page.evaluate(() => (window as unknown as Owner).boxes);
    assert.deepEqual(reordered.p2.map(b => b.y), [0, 44]);
    // Switching to a short selection must give the same visible copies.
    await page.evaluate(() => (window as unknown as Owner).line.watch(["p2", "p1", "p3", "p0"]));
    await page.waitForFunction(() => !(window as unknown as Owner).boxes.p199);
    const small = await page.evaluate(() => (window as unknown as Owner).boxes);
    assert.deepEqual(Object.keys(small), ["p2", "p1", "p0"]);
    for (const id of Object.keys(small)) assert.deepEqual(small[id], reordered[id]);
    console.log(`200 watched parts, ${queries} document queries in ${frames} frames (${(queries / frames).toFixed(1)} per frame)`);
    assert(frames >= 12);
    assert(queries <= frames * 3, "The preview scanned the whole page per watched child");
  } finally { await browser.close(); }
});
