/** Keep compares two copies of a page, the edits drawn over the code as it is and the code with the change built in.
 * An app that is still arriving, or never stands still, differs from itself as well. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { buildSync } from "esbuild";
import type { Browser } from "playwright";
import type { checkPlace, Verdict } from "../../lib/editor/check";
import { writePage } from "../../lib/editor/lock";
import { launchBrowser } from "./browser";

const bundle = (file: string, globalName: string) => buildSync({
  entryPoints: [file], globalName, format: "iife", bundle: true, write: false, minify: true,
}).outputFiles[0].text;
const runtime = bundle("lib/editor/page/runtime.ts", "StudioEditable") + ";StudioEditable.start(true)";
const check = bundle("lib/editor/check.ts", "check");
let browser: Promise<Browser> | undefined;
after(async () => (await browser)?.close());

/** A heading with the size it has in the code, and what the app does below it. `slow` is how far this copy lags behind. */
const screen = (size: number, app: string, slow = 1) => writePage({
  html: "", body: "", scripts: [], styles: ["body,h1,p{margin:0} h1{line-height:1} li{list-style:none;min-height:40px}"], runtime, main: `
    const root = document.getElementById("root"), slow = ${slow};
    const add = (tag, part, words = "") => Object.assign(root.appendChild(document.createElement(tag)), { textContent: words }).setAttribute("data-studio-part", part);
    const drawn = (part) => root.querySelector('[data-studio-part="' + part + '"]');
    root.setAttribute("data-studio-part", "page");
    add("h1", "title", "Orders");
    drawn("title").style.fontSize = "${size}px";
    ${app}`,
});
const shown = [{ part: "title", css: { "font-size": "48px" }, states: [] }];

async function verdict(before: string, built: string): Promise<Verdict & { took: number }> {
  const page = await (await (browser ??= launchBrowser())).newPage({ viewport: { width: 1000, height: 900 } });
  try {
    await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.goto("https://studio.invalid/");
    await page.addScriptTag({ content: check });
    return await page.evaluate(async args => {
      const at = performance.now();
      const { check } = window as unknown as { check: { checkPlace: typeof checkPlace } };
      return { ...await check.checkPlace(args), took: performance.now() - at };
    }, { before, after: built, width: 1000, here: true, shown, parts: ["title"] });
  } finally {
    await page.close();
  }
}
const changes = /^Type size 32 to 48 px\. Height 32 to 48 px\. Things around it make room\.$/;

test("a screen that arrives in steps is compared once all of it is there", async () => {
  const app = `for (let i = 1; i < 6; i++) setTimeout(() => add("p", "tile" + i, "Order " + i), i * 200 * slow);`;
  const { state, words } = await verdict(screen(32, "add('p', 'intro', 'All of them');" + app), screen(48, "add('p', 'intro', 'All of them');" + app, 2));
  assert.equal(state, "changes", words);
  assert.match(words, changes);
});

test("a changed part that isn't there right away is waited for", async () => {
  const late = (size: number) => screen(20, `drawn("title").setAttribute("data-studio-part", "other");
    setTimeout(() => { add("h1", "title", "Orders"); drawn("title").style.fontSize = "${size}px"; }, 1200);`);
  const { state, words } = await verdict(late(32), late(48));
  assert.equal(state, "changes", words);
  assert.match(words, /Type size 32 to 48 px/);
});

test("what an app only draws near the screen is compared on a page longer than one", async () => {
  const far = (size: number) => screen(20, `drawn("title").setAttribute("data-studio-part", "other");
    add("p", "intro", "All of them"); drawn("intro").style.height = "2400px"; add("li", "tile");
    new IntersectionObserver(([it]) => { if (it.isIntersecting && !drawn("title")) { add("h1", "title", "Orders"); drawn("title").style.fontSize = "${size}px"; } }).observe(drawn("tile"));`);
  const { state, words } = await verdict(far(32), far(48));
  assert.equal(state, "changes", words);
  assert.match(words, /Type size 32 to 48 px/);
});

test("a screen that shows one thing after another is not taken for a different one", async () => {
  const app = `add("p", "intro", "All of them"); let at = slow;
    const next = () => { drawn("show" + at % 3)?.remove(); at++; add("p", "show" + at % 3, "Example " + at % 3); };
    next(); setInterval(next, 900);`;
  const { state, words } = await verdict(screen(32, app), screen(48, app, 2));
  assert.equal(state, "changes", words);
});

test("something the app only draws near the screen is there when the change brings it closer", async () => {
  const app = `add("p", "intro", "All of them"); drawn("intro").style.height = "828px"; add("li", "tile");
    new IntersectionObserver(([it]) => { if (it.isIntersecting && !drawn("order")) add("p", "order", "An order"); }).observe(drawn("tile"));`;
  const { state, words } = await verdict(screen(80, app), screen(48, app));
  assert.equal(state, "changes", words);
});

test("a built change that looks different is always told", async () => {
  const cycle = `add("p", "intro", "All of them"); let at = 0;
    const next = () => { drawn("show" + at % 3)?.remove(); at++; add("p", "show" + at % 3, "Example " + at % 3); };
    next(); setInterval(next, 400);`;
  const spin = `add("p", "intro", "All of them"); const turn = () => { drawn("intro").style.marginLeft = performance.now() / 10 % 50 + "px"; requestAnimationFrame(turn); }; turn();`;
  await Promise.all([`add("p", "intro", "All of them");`, cycle, spin].map(async app => {
    const { state, words } = await verdict(screen(32, app), screen(40, app));
    assert.equal(state, "differs", words);
    assert.match(words, /Type size 48 to 40 px/);
  }));
});

test("a screen that never stands still is compared without waiting for it", async () => {
  const app = `add("p", "intro", "All of them"); const turn = () => { drawn("intro").style.transform = "translateX(" + performance.now() / 10 % 50 + "px)"; requestAnimationFrame(turn); }; turn();`;
  const { state, words, took } = await verdict(screen(32, app), screen(48, app));
  assert.equal(state, "changes", words);
  assert.match(words, /keeps moving/);
  assert(took < 4_000, took + " ms");
});
