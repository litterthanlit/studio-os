import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import axe from "axe-core";
import { buildSync } from "esbuild";
import type { Browser, Locator, Page } from "playwright";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { writePage } from "../../lib/editor/lock";
import { launchBrowser } from "../editor/browser";
import { expectSize, origin, serveOwner } from "../editor/owner-browser";
import { ownerPage } from "../editor/owner-page";

// Use the signed-in Workshop, sealed frame and real controls. Only transport
// and the already-built, synthetic two-element page are supplied locally.
const file = "src/Card.tsx";
const card = file + "#Card.main.1";
const headingId = file + "#Card.h1.1";
const doc = newDoc({
  repo: "studio/sample", commit: "a".repeat(40), root: "", entry: { file, name: "Card" },
  files: { [file]: "b".repeat(64) }, look: NO_LOOK,
}, {
  [card]: { tag: "main", name: "Card", file, line: 1, parent: null },
  [headingId]: { tag: "h1", name: "Heading", file, line: 2, parent: card, words: true },
});
const html = writePage({
  html: "", body: "", scripts: [], styles: ["h1{font-size:32px}"],
  runtime: buildSync({
    entryPoints: ["lib/editor/page/runtime.ts"], bundle: true, globalName: "StudioEditable",
    format: "iife", write: false, minify: true,
  }).outputFiles[0].text + ";StudioEditable.start(true)",
  main: `document.querySelector("#root").innerHTML='<main data-studio-part="${card}"><h1 data-studio-part="${headingId}">Orders</h1></main>'`,
});

let browser: Browser;
let bundle: Awaited<ReturnType<typeof ownerPage>>;
before(async () => {
  bundle = await ownerPage(true);
  browser = await launchBrowser();
});
after(async () => browser?.close());

async function open(page: Page) {
  const unexpected: string[] = [];
  const owner = await serveOwner(page, bundle, async body => {
    const { action, revision, steps } = body as { action: string; revision: number; steps?: unknown[] };
    if (action === "page") return { doc, revision: 1, page: "test", text: gzipSync(html).toString("base64") };
    if (action === "sync") return { revision: steps?.length ? revision + 1 : revision };
    if (action === "reach") return { of: ["Card"], parts: [headingId], places: [], clear: [] };
    if (action === "keep") {
      // Keep is asynchronous. Let the editor enter its checking state before
      // the local response arrives, just as on a slower connection.
      await owner.button("Checking").waitFor();
      const find = "<h1>Orders</h1>";
      const replace = "<h1 style={{ fontSize: 42 }}>Orders</h1>";
      return { kept: {
        ok: true, id: "change", edits: [{ path: file, find, replace }], diff: "-" + find + "\n+" + replace,
        unresolved: [], notes: [], lines: [{ path: file, line: 2 }],
      } };
    }
    unexpected.push(action);
    throw new Error("Unexpected request");
  });
  await page.goto(origin + "/cloud/editor?projectId=shop&designId=orders1234");
  await owner.title.waitFor();
  return { ...owner, check: () => { owner.check(); assert.deepEqual(unexpected, []); } };
}

const focused = (target: Locator) => target.evaluateAll(els => els.some(el => el.matches(":focus-visible")));
async function ring(control: Locator) {
  const visible = await control.evaluate(el => {
    const surface = el.closest(".matter-tray, .value") ?? el;
    const style = getComputedStyle(surface);
    const box = surface.getBoundingClientRect();
    const above = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const outline = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
    const shadow = surface.matches(".value") && style.boxShadow !== "none";
    return el.matches(":focus-visible") && surface.contains(above) && (outline || shadow);
  });
  assert(visible, "Expected a visible focus ring on " + control);
}

async function audit(page: Page) {
  // Only test Studio's own UI. No code is injected into the sealed preview.
  await page.addScriptTag({ content: axe.source });
  const { violations, moving } = await page.evaluate(async () => {
    const editor = document.querySelector("[data-code]")!;
    const { violations } = await (window as typeof window & { axe: typeof axe }).axe.run(editor, {
      iframes: false, resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    const moving = [...editor.querySelectorAll("button, .layer-row, .matter-tray, .matter-slab, input")]
      .filter(el => getComputedStyle(el).transitionDuration.split(",").some(s => parseFloat(s) > 0.001))
      .map(el => el.getAttribute("aria-label") ?? el.className);
    return { moving, violations: violations.map(v => ({
      rule: v.id, nodes: v.nodes.map(n => [n.target, n.failureSummary]),
    })) };
  });
  assert.deepEqual(violations, []);
  assert.deepEqual(moving, [], "Controls should respect reduced motion");
}
async function tabTo(page: Page, target: Locator, surface = target, key = "Tab") {
  await surface.waitFor();
  for (let n = 0; n < 48; n++) {
    if (await focused(target)) return;
    await page.keyboard.press(key);
  }
  assert.fail("Cannot tab to " + target);
}

test("Escape returns focus to the project menu after using it or opening Help", async t => {
  const page = await browser.newPage({ viewport: { width: 1360, height: 844 } });
  t.after(() => page.close());
  const { button, check } = await open(page);
  const menu = button("Studio OS · Project menu");
  await tabTo(page, menu);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  assert(await focused(button("Capture this moment")));
  await page.keyboard.press("Escape");
  const closedMenu = await focused(menu);
  await tabTo(page, menu);
  await page.keyboard.press("Enter");
  await tabTo(page, button("How it works"));
  await page.keyboard.press("Enter");
  const help = page.getByRole("dialog", { name: "How it works" });
  await help.waitFor();
  await page.keyboard.press("Escape");
  await help.waitFor({ state: "detached" });
  assert.deepEqual({ closedMenu, closedHelp: await focused(menu) }, { closedMenu: true, closedHelp: true });
  check();
});

test("Keep, review code and return to editing without losing keyboard focus", async t => {
  const page = await browser.newPage({ viewport: { width: 1360, height: 844 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { button, field, title, check } = await open(page);
  await tabTo(page, page.getByRole("treeitem").first());
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await tabTo(page, field);
  await page.keyboard.type("42");
  const keep = button("Keep");
  await tabTo(page, keep, keep, "Shift+Tab");
  await expectSize(title, 42);
  await page.keyboard.press("Enter");
  const review = page.getByRole("dialog", { name: "Review the change" });
  await review.waitFor();
  assert(await focused(button("Close")));
  await page.keyboard.press("Shift+Tab");
  assert(await focused(button("Copy for your coding agent")));
  await page.keyboard.press("Tab");
  assert(await focused(button("Close")));
  await tabTo(page, button("View code"));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const namedCode = await focused(review.getByRole("region", { name: "Code changes" }));
  await ring(review.getByRole("region", { name: "Code changes" }));
  await audit(page);
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "detached" });
  assert.deepEqual({ namedCode, returned: await focused(button("Review")) }, { namedCode: true, returned: true });
  await expectSize(title, 42);
  check();
});

test("the Layers button and shortcut move focus in and out of the list", async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  const { button, check } = await open(page);
  const layers = button("Layers");
  await tabTo(page, layers);
  await ring(layers);
  await page.keyboard.press("Enter");
  const row = page.getByRole("treeitem").first();
  await row.waitFor();
  assert(await focused(row), "opening Layers should focus its current row");
  await page.keyboard.press("l");
  assert(await focused(layers), "closing Layers should return focus to the button");
  await page.keyboard.press("l");
  assert(await focused(row), "the shortcut should focus the list too");
  await page.keyboard.press("Shift+Tab");
  assert(await focused(button("Hide layers (L)")));
  await page.keyboard.press("Enter");
  assert(await focused(layers));
  check();
});

for (const width of [390, 768, 1360]) {
  test("select and change a heading using only the keyboard at " + width + "px", async t => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const { button, field, title, check } = await open(page);
    if (width === 768) {
      await page.keyboard.press("t");
      await page.locator("[data-code].dark").waitFor();
    }
    const row = page.getByRole("treeitem").first();
    if (width < 1100) {
      await tabTo(page, button(width === 390 ? "Layers" : "Layers (L)"));
      await page.keyboard.press("Enter");
    }
    await tabTo(page, row);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("End");
    const heading = page.getByRole("treeitem", { name: "Heading" });
    assert(await focused(heading), "Heading should be reachable in the tree");
    await ring(heading);
    await page.keyboard.press("Enter");
    if (width < 980) {
      assert(await button("Select part").isVisible(), "Layers must give way to the inspector");
      assert(await focused(button("Select part")), "focus should follow the selection into the inspector");
    }
    const words = page.getByRole("textbox", { name: "Words", exact: true });
    await tabTo(page, words);
    await ring(words);
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Recent orders");
    await page.keyboard.press("Tab");
    await title.filter({ hasText: "Recent orders" }).waitFor();
    // The accessible thumb lives inside the matte track that shows its position.
    const size = page.getByRole("slider", { name: "Type size", exact: true });
    await tabTo(page, size, page.locator(".tune .matter-tray").filter({ has: size }));
    await ring(size);
    await page.keyboard.press("ArrowRight");
    await expectSize(title, 33);
    await tabTo(page, field);
    await ring(field);
    await page.keyboard.type("42");
    await page.keyboard.press("Tab");
    await expectSize(title, 42);
    assert.equal(await title.innerText(), "Recent orders");
    await audit(page);
    check();
  });
}
