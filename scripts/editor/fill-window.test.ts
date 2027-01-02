/** A page's own 100vh is a laptop's. In a taller window, a page that is made to fill its window has to fill that one. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import type { Browser } from "playwright";
import { writePage } from "../../lib/editor/lock";
import type { openFrame, Live } from "../../lib/editor/frame";
import { launchBrowser } from "./browser";

type Owner = Window & { bridge: { openFrame: typeof openFrame }; line: Live; sizes: number[] };
const bundle = (entry: string, globalName: string) => buildSync({
  entryPoints: [entry], globalName, format: "iife", bundle: true, write: false, minify: true,
}).outputFiles[0].text;
const runtime = bundle("lib/editor/page/runtime.ts", "StudioEditable") + ";StudioEditable.start(true,{whole:true})";
const bridge = bundle("lib/editor/frame.ts", "bridge");
let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(() => browser.close());

/** A page that is already open in a window this tall, or that nobody has said anything to. */
async function open(body: string, room?: number, css = "") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><iframe style='width:1440px;height:900px;border:0'></iframe>" }));
  await page.goto("https://studio.invalid/");
  await page.addScriptTag({ content: bridge });
  const html = writePage({ html: "", body: "", scripts: [], runtime, styles: ["body,h1{margin:0}.screen{min-height:calc(var(--studio-vh, 9px) * 100)}" + css],
    main: `document.querySelector("#root").innerHTML=${JSON.stringify(body)}` });
  await page.evaluate(({ html, room }) => {
    const w = window as unknown as Owner, frame = document.querySelector("iframe")!;
    w.sizes = [];
    w.line = w.bridge.openFrame(frame, html, message => {
      if (message.type !== "size") return;
      w.sizes.push(message.height);
      frame.style.height = Math.max(message.height, room ?? 0) + "px";
    });
    if (room) w.line.fill(room);
  }, { html, room });
  await page.waitForFunction(() => (window as unknown as Owner).sizes.length);
  const app = page.frameLocator("iframe");
  const answer = () => page.evaluate(() => (window as unknown as Owner).line.read({}));
  const tall = async () => {
    await answer();
    // The page measures itself once in each of its own frames, and says so before it answers again.
    await app.locator("#root").evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await answer();
    return page.evaluate(() => (window as unknown as Owner).sizes.at(-1));
  };
  return {
    tall, close: () => page.close(),
    sizes: () => page.evaluate(() => (window as unknown as Owner).sizes),
    fill: async (height: number) => {
      await page.evaluate(height => (window as unknown as Owner).line.fill(height), height);
      return tall();
    },
    app,
  };
}

test("a page as tall as its window is as tall as the one around it, from its first size on", async () => {
  const page = await open('<main class="screen"><h1>Sign in</h1></main>', 1088);
  assert.deepEqual(await page.sizes(), [1088]);
  assert.equal(await page.fill(2022), 2022, "a taller window");
  assert.equal(await page.fill(950), 950, "a smaller one");
  assert.equal(await page.fill(900), 900);
  await page.close();
});

test("a page that fills its parents, up to the document, fills the window too", async () => {
  const css = "html,body,#root,main{height:100%}";
  const page = await open("<main><h1>Sign in</h1></main>", 1088, css);
  const main = () => page.app.locator("main").evaluate(el => el.getBoundingClientRect().height);
  assert.equal(await main(), 1088);
  assert.equal(await page.fill(1412), 1412);
  assert.equal(await main(), 1412);
  await page.close();
  const long = await open('<main><section style="height:2000px">Hello</section></main>', 1088, css);
  assert.equal(await long.tall(), 2000);
  assert.equal(await long.app.locator("main").evaluate(el => el.getBoundingClientRect().height), 900, "A longer page keeps the window it is pictured in");
  await long.close();
});

test("a page keeps the height of a laptop's window until Studio says how tall its own is", async () => {
  const page = await open('<main class="screen"><h1>Sign in</h1></main>');
  assert.equal(await page.tall(), 900);
  await page.close();
});

test("a header above the part that fills the window goes with it", async () => {
  const page = await open('<header style="height:64px">Shop</header><main class="screen">Orders</main>', 1412);
  assert.equal(await page.tall(), 1412 + 64);
  await page.close();
});

test("a page with more under its opening picture stays as it is pictured", async () => {
  const long = await open('<section class="screen">Hello</section><section style="height:2000px">More</section>', 1088);
  assert.deepEqual(await long.sizes(), [2900]);
  const short = await open('<section class="screen">Hello</section><section style="height:300px">More</section>', 1412);
  assert.deepEqual(await short.sizes(), [1200], "It isn't drawn taller first and then put back");
  await long.close();
  await short.close();
});

test("a box of a fixed height doesn't make a long page a short one", async () => {
  const page = await open('<div style="height:900px"><section class="screen">Hello</section><section style="height:2000px">More</section></div>', 1088);
  assert.equal(await page.app.locator(".screen").evaluate(el => el.getBoundingClientRect().height), 900);
  await page.close();
});

test("a page that grows past its window goes back to the height it is pictured with", async () => {
  const page = await open('<section class="screen">Hello</section>', 1088);
  await page.app.locator("#root").evaluate(el => el.insertAdjacentHTML("beforeend", '<section style="height:600px">More</section>'));
  assert.equal(await page.fill(1088), 1500);
  await page.app.locator("section").last().evaluate(el => el.remove());
  assert.equal(await page.fill(1088), 1088);
  await page.close();
});
