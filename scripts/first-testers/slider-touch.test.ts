import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { buildSync } from "esbuild";
import type { Page } from "playwright";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { writePage } from "../../lib/editor/lock";
import { launchBrowser } from "../editor/browser";
import { origin, serveOwner } from "../editor/owner-browser";
import { ownerPage } from "../editor/owner-page";

const file = "src/Card.tsx";
const main = file + "#Card.main.1";
const heading = file + "#Card.h1.1";
const doc = newDoc({
  repo: "studio/sample", commit: "a".repeat(40), root: "", entry: { file, name: "Card" },
  files: { [file]: "b".repeat(64) }, look: NO_LOOK,
}, {
  [main]: { tag: "main", name: "Card", file, line: 1, parent: null },
  [heading]: { tag: "h1", name: "Heading", file, line: 2, parent: main, words: true },
});
const html = writePage({
  html: "", body: "", scripts: [], styles: ["h1{padding:8px 0;font-size:32px}"],
  runtime: buildSync({
    entryPoints: ["lib/editor/page/runtime.ts"], bundle: true, globalName: "StudioEditable",
    format: "iife", write: false, minify: true,
  }).outputFiles[0].text + ";StudioEditable.start(true)",
  main: `document.querySelector("#root").innerHTML='<main data-studio-part="${main}"><h1 data-studio-part="${heading}">Orders</h1></main>'`,
});

// Use Chromium's input pipeline so scroll, pointer capture and cancellation
// are decided by the browser. DOM events alone never scroll the inspector.
async function swipe(page: Page, x: number, y: number, path: number[][]) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (const [dx, dy] of path) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y: y + dy }] });
      await page.waitForTimeout(33);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally { await cdp.detach(); }
}

test("390 px inspector lets a finger scroll across a padding slider without editing", async t => {
  const bundle = await ownerPage(true);
  bundle.html = bundle.html.replace("<meta charset", '<meta name="viewport" content="width=device-width, initial-scale=1"><meta charset');
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let writes = 0;
  const owner = await serveOwner(page, bundle, async body => {
    const { action, revision, steps } = body as { action: string; revision: number; steps?: unknown[] };
    if (action === "page") return { doc, revision: 1, page: "test", text: gzipSync(html).toString("base64") };
    if (action === "sync") {
      if (steps?.length) writes++;
      return { revision: steps?.length ? revision + 1 : revision };
    }
    if (action === "newer") return { newer: false };
    if (action === "reach") return { of: ["Card"], parts: [heading], places: [], clear: [] };
    throw new Error("Unexpected request");
  });
  await page.goto(origin + "/cloud/editor?projectId=shop&designId=orders1234");
  await owner.title.waitFor();
  await owner.select();
  const field = page.getByLabel("Top, bottom padding value", { exact: true });
  const slider = page.getByRole("slider", { name: "Top, bottom", exact: true });
  const tray = page.locator(".tune .matter-tray").filter({ has: slider });
  const panel = page.locator(".inspector .inspectscroll");
  const words = panel.getByRole("textbox", { name: "Words", exact: true });
  const scope = panel.getByText(/Size changes apply .*preview.*phones/i);
  const hint = await scope.innerText();
  for (const control of [slider, field, panel.getByRole("slider", { name: "Type size" }), owner.field]) {
    const description = await control.evaluate(el => el.getAttribute("aria-describedby")?.split(" ")
      .map(id => document.getElementById(id)?.innerText).join(" "));
    assert(description?.includes(hint), "A keyboard user needs the cross-device scope on both the dial and its number");
  }
  assert((await words.boundingBox())!.y < (await scope.boundingBox())!.y,
    "Keep the size guidance with the dials, below the text input");
  const start = () => panel.evaluate(el => el.scrollTo({ top: 0, behavior: "instant" }));
  await start();
  const { x, y, width, height } = (await tray.boundingBox())!;
  assert.equal(await page.evaluate(() => innerWidth), 390);
  assert.equal(height, 24, "The approved tray size stays the same");
  const center = y + height / 2;
  const undo = owner.button("Undo (⌘Z)");
  async function expectPadding(value: number) {
    assert.equal(await field.inputValue(), String(value));
    assert.equal(await slider.getAttribute("aria-valuenow"), String(value));
    await owner.title.evaluate(async (el, wanted) => {
      for (let n = 0; n < 120; n++) {
        const style = getComputedStyle(el);
        if (style.paddingTop === wanted && style.paddingBottom === wanted) return;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      throw new Error("The preview should have " + wanted + " of vertical padding");
    }, value + "px");
  }
  await expectPadding(8);
  // The left end of the track would set 0 instead of 8 if treated as a tap.
  const up = Array.from({ length: 14 }, (_, i) => [0, -12 * (i + 1)]);
  await swipe(page, x + 14, center, up);
  await expectPadding(8);
  const scrolled = await panel.evaluate(el => el.scrollTop);
  assert(scrolled > 30, "The inspector must actually scroll");
  // A short vertical move can end in pointerup before native scrolling starts.
  await start();
  await swipe(page, x + 14, center, [[1, -7]]);
  await expectPadding(8);
  // A little sideways drift during the first few pixels is not a drag.
  await swipe(page, x + 14, center, [[6, -4], ...up]);
  await expectPadding(8);
  assert(await panel.evaluate(el => el.scrollTop > 30));
  assert(await undo.isDisabled(), "Scrolling must not add an undo step");
  assert.equal(writes, 0);
  t.diagnostic(`Inspector scrolled ${scrolled}px, padding stayed at 8px, no edits sent`);

  await start();
  const middle = x + width / 2;
  await page.touchscreen.tap(middle, center);
  await expectPadding(32);
  await swipe(page, middle, center, [[10, 0], [20, 1], [(width - 28) / 4, 1]]);
  await expectPadding(48);
  await undo.click();
  await expectPadding(32);
  await page.mouse.click(x + width - 14, center);
  await expectPadding(64);
  await page.mouse.down();
  await page.mouse.move(x + 14, center, { steps: 4 });
  await page.mouse.up();
  await expectPadding(0);
  await slider.press("ArrowRight");
  await expectPadding(1);
  owner.check();
});
