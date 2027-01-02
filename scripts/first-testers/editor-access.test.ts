import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
import tailwind from "@tailwindcss/postcss";
import axe from "axe-core";
import { buildSync } from "esbuild";
import postcss from "postcss";
import type { Browser, Locator, Page } from "playwright";
import { cloudStore } from "../../lib/editor/cloud/store";
import { applyOps, newDoc, NO_LOOK, type EditorDoc } from "../../lib/editor/document";
import { writePage } from "../../lib/editor/lock";
import { designRequest, designSession } from "../../lib/editor/session";
import { testStore } from "../cloud/test-store";
import { launchBrowser } from "../editor/browser";
import { expectSize, origin, serveOwner } from "../editor/owner-browser";
import { ownerPage } from "../editor/owner-page";
import { overlay } from "./canvas-overlay";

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
const runtime = buildSync({
  entryPoints: ["lib/editor/page/runtime.ts"], bundle: true, globalName: "StudioEditable",
  format: "iife", write: false, minify: true,
}).outputFiles[0].text + ";StudioEditable.start(true)";
type Layout = "collapsed" | "long" | "visibility:hidden" | "opacity:0 ancestor" | "clipped" | "scrollable";
const screen = (heading: "Orders" | "Tea plans", faded = false, layout?: Layout) => writePage({
  html: "", body: "", scripts: [], styles: ["h1{font-size:32px}" + (faded ? "main{opacity:0.8}" : "")], runtime,
  main: `
    const root = document.querySelector("#root");
    const layout = "${layout ?? ""}";
    const items = '<span data-studio-part="${file}#Card.span.1"></span>'.repeat(layout === "long" ? 1499 : 0);
    const title = '<h1 data-studio-part="${headingId}">${heading}</h1>';
    const open = () => root.innerHTML='<main data-studio-part="${card}">'+items+title+'</main>';
    if (layout === "collapsed") {
      root.innerHTML='<main data-studio-part="${card}"><button>Open orders</button></main>';
      root.querySelector("button").onclick = open;
    } else if (layout && layout !== "long") {
      root.innerHTML='<main data-studio-part="${card}"><button>Open orders</button><section>'+title+'</section></main>';
      const hidden = root.querySelector(layout === "visibility:hidden" ? "h1" : "section");
      hidden.style.cssText = {
        "visibility:hidden": "visibility:hidden",
        "opacity:0 ancestor": "opacity:0",
        clipped: "height:0;overflow:hidden",
        scrollable: "height:12px;overflow:auto",
      }[layout];
      if (layout === "scrollable") root.querySelector("h1").style.marginTop = "40px";
      root.querySelector("button").onclick = () => hidden.removeAttribute("style");
    } else open();`,
});
const html = screen("Orders");

let browser: Browser;
let bundle: Awaited<ReturnType<typeof ownerPage>>;
before(async () => {
  bundle = await ownerPage(true);
  browser = await launchBrowser();
});
after(async () => browser?.close());

// Replay a saved page with the original code and the owner's edits separate.
// The real account-scoped store runs in memory. Keep's built page is local.
type Drawing = { places: { name: string; file: string }[]; change?: string };
async function savedScreen(page: Page, options: {
  edited?: boolean;
  partial?: boolean;
  layout?: Layout;
  baseline?: string;
  built?: string;
  shared?: boolean;
  screens?: (parts: string[]) => string[];
  reach?: (parts: string[]) => Promise<void>;
  draw?: (request: Drawing) => Promise<void | string>;
  onKeep?: (words: string | undefined) => void | Promise<void>;
  beforeSave?: () => Promise<void>;
  offline?: () => boolean;
  newer?: "page" | "source";
} = {}) {
  const { auth, project, projectId } = await testStore(doc.source.commit!, doc.source.repo!);
  const store = cloudStore(auth as never, project);
  const saved = structuredClone(doc);
  saved.parts[headingId].name = "“Orders”";
  if (options.edited) saved.variants[0].edits[headingId] = { style: {}, text: "Tea plans" };
  if (options.partial) saved.variants[0].edits[card] = { style: { fontSize: 24, states: { hover: { opacity: 0.6 } } } };
  const { designId } = await store.create({ doc: saved, html: options.layout ? screen("Orders", false, options.layout) : html }, await store.link());
  const post = async (body: object) => {
    const { action, parts, again } = body as { action: string; parts: string[]; again?: boolean };
    if (action === "page") {
      const current = await store.page(designId);
      if (again && options.newer) {
        const source = (current.doc as EditorDoc).source;
        source.commit = "d".repeat(40);
        source.files[file] = "c".repeat(64);
        if (options.newer === "page") current.text = gzipSync(screen("Orders", true)).toString("base64");
      }
      return current;
    }
    if (action === "sync") {
      if (options.offline?.()) throw new Error("Offline");
      const request = designRequest.parse(body);
      if (request.action === "sync" && request.steps?.length) await options.beforeSave?.();
      return designSession(store, request);
    }
    if (action === "reach") {
      await options.reach?.(parts);
      const title = parts.includes(card) ? "Billing" : "Pricing";
      const titles = options.screens?.(parts) ?? (options.shared ? [title] : []);
      const places = titles.map(title => ({
        id: title, title, file, uses: [{ part: headingId, name: "Card", file, line: 2 }],
        draw: { title, file, name: title },
      }));
      return { of: ["Card"], parts, places, clear: [] };
    }
    if (action === "draw" && options.draw) {
      const request = body as Drawing;
      const why = await options.draw(request);
      const built = request.change ? options.built ?? screen("Tea plans") : options.baseline ?? html;
      return { drawn: request.places.slice(0, 4).map(() => why
        ? { ok: false, why }
        : { ok: true, page: "", text: gzipSync(built).toString("base64") }) };
    }
    if (action === "newer") return { newer: false };
    if (action !== "keep") throw new Error("Unexpected request");
    const current = (await store.read(designId))!.doc as EditorDoc;
    await options.onKeep?.(current.variants[0].edits[headingId]?.text);
    const faded = current.variants[0].edits[card]?.style.opacity === 0.8;
    const find = "<main><h1>Orders</h1></main>";
    const replace = faded ? "<main style={{opacity: 0.8}}><h1>Tea plans</h1></main>" : "<main><h1>Tea plans</h1></main>";
    const kept = {
      ok: true, id: faded ? "second" : "first", edits: [{ path: file, find, replace }],
      diff: "-" + find + "\n+" + replace, notes: [], lines: [{ path: file, line: 2 }],
      unresolved: options.partial ? ["font-size", "opacity on hover"].map(field => ({
        part: card, name: "Card", field, why: "The app sets this style while it runs.",
      })) : [],
    };
    return { kept, page: "test", text: gzipSync(screen("Tea plans", faded, options.layout)).toString("base64") };
  };
  const owner = await serveOwner(page, bundle, post);
  await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, designId }));
  if (options.layout && options.layout !== "long") {
    // The test button is visible before the frame reports its height.
    // Click at its fitted position, then verify the app actually opened.
    await page.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    await owner.button("Use the app (I)").click();
    await page.frameLocator(".object iframe").getByRole("button", { name: "Open orders" }).click();
    await owner.title.waitFor();
    await owner.button("Edit (E)").click();
  }
  await owner.title.waitFor();
  return { ...owner, post, read: async () => (await store.read(designId))! };
}

for (const restore of [false, true]) {
  test("a temporary tab copy needs a decision before replaying an undone edit, restore " + restore, async t => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => context.close());
    const original = await context.newPage();
    let offline = false;
    const { read, post, title, button, check } = await savedScreen(original, { offline: () => offline });
    const url = original.url();
    const { revision } = await read();
    await original.getByRole("treeitem").last().click();
    const words = original.getByRole("textbox", { name: "Words", exact: true });
    await original.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key.startsWith("studio:unsaved:")) throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    offline = true;
    await words.fill("Tea plans");
    await title.filter({ hasText: "Tea plans" }).waitFor();
    // Opening a tab with an opener clones sessionStorage. Hold the copy at
    // about:blank until the original has undone the preview and closed.
    const opened = original.waitForEvent("popup");
    await original.evaluate(() => { window.open("about:blank", "_blank"); });
    const copy = await opened;
    assert.match(await copy.evaluate(() => JSON.stringify(sessionStorage)), /Tea plans/);
    await words.press("Tab");
    await button("Undo (⌘Z)").click();
    await title.filter({ hasText: "Orders" }).waitFor();
    assert.equal((await read()).revision, revision);
    check();
    await original.close();
    offline = false;

    await copy.setViewportSize({ width: 390, height: 844 });
    const returned = await serveOwner(copy, bundle, post);
    await copy.goto(url);
    const question = copy.getByRole("heading", { name: "Restore edits from this tab?" });
    await question.or(copy.locator(".object iframe")).first().waitFor();
    assert(await question.isVisible(), "A copied preview must never silently undo Undo");
    assert.equal((await read()).revision, revision);
    assert.equal(await copy.evaluate(() => document.dispatchEvent(new Event("studio:check-close", { cancelable: true }))), false);
    await tabTo(copy, returned.button(restore ? "Restore edits" : "Use saved version"));
    await copy.keyboard.press("Enter");
    const heading = returned.title.filter({ hasText: restore ? "Tea plans" : "Orders" });
    await heading.waitFor();
    if (restore) {
      await copy.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith("studio:pending:")));
    } else {
      await copy.getByText("Unsaved values", { exact: true }).click();
      assert.match(await copy.locator("details pre").innerText(), /Tea plans/);
    }
    await copy.reload();
    await heading.waitFor();
    assert.equal((await read()).revision, revision + Number(restore));
    returned.check();
  });
}

for (const leave of ["reload", "browser Back", "Escape"]) {
  test("an offline screen with full storage protects edits on " + leave, async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    let offline = false;
    const { read, check } = await savedScreen(page, { offline: () => offline });
    const editor = await overlay(page);
    const layer = editor.getByRole("treeitem").last();
    await layer.click();
    const field = editor.getByRole("textbox", { name: "Words", exact: true });
    const title = editor.frameLocator(".object iframe").locator("h1");
    const canClose = () => field.evaluate(el => el.ownerDocument.defaultView!
      .dispatchEvent(new Event("beforeunload", { cancelable: true })));
    assert(await canClose(), "A clean page never blocks closing");
    await field.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("studio:pending:") || key.startsWith("studio:unsaved:"))
          throw new DOMException("Full", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    offline = true;
    await field.fill("Please keep this");
    await title.filter({ hasText: "Please keep this" }).waitFor();
    await field.press("Tab");
    await editor.getByText(/This tab can’t back up edits/).first().waitFor();
    const prompts: string[] = [];
    page.on("dialog", async dialog => { prompts.push(dialog.message()); await dialog.dismiss(); });
    if (leave === "reload") {
      assert.equal(await canClose(), false, "Warn before losing the only copy on reload");
      const [warning] = await Promise.all([
        page.waitForEvent("dialog"),
        page.evaluate(() => location.reload()),
      ]);
      assert.equal(warning.type(), "beforeunload");
      assert.equal(await title.innerText(), "Please keep this");
    } else {
      await page.evaluate(() => window.addEventListener("popstate", () => document.body.dataset.returned = "yes", { once: true }));
      if (leave === "Escape") await page.locator("dialog").evaluate(node =>
        node.dispatchEvent(new Event("cancel", { cancelable: true })));
      else await page.goBack();
      await page.waitForFunction(() => document.body.dataset.returned === "yes");
      assert.equal(prompts.length, 1, "Warn before removing a screen with no backup");
      assert.match(prompts[0], /lose|unsaved|aren’t saved/i);
      assert(new URL(page.url()).searchParams.has("edit"));
      assert.equal(await title.innerText(), "Please keep this");
    }
    await editor.getByRole("button", { name: "Retry saving" }).waitFor();
    offline = false;
    await editor.getByRole("button", { name: "Retry saving" }).click();
    await editor.getByText(/This tab can’t back up edits/).first().waitFor({ state: "hidden" });
    assert(await canClose(), "A confirmed server save releases the warning");
    assert.equal(((await read()).doc as EditorDoc).variants[0].edits[headingId].text, "Please keep this");
    await page.goBack();
    await page.locator('iframe[title="Screen editor"]').waitFor({ state: "detached" });
    assert.equal(prompts.length, 1, "No extra warning on Back after saving");
    check();
  });
}

test("Back to canvas after a confirmed save works offline without requesting another save", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  let disconnected = false;
  const { read, check } = await savedScreen(page, { offline: () => disconnected });
  const editor = await overlay(page);
  await editor.getByRole("treeitem").last().click();
  const words = editor.getByRole("textbox", { name: "Words", exact: true });
  await words.fill("Tea plans");
  await words.press("Tab");
  await editor.frameLocator(".object iframe").locator("h1").filter({ hasText: "Tea plans" }).waitFor();
  await page.waitForFunction(() => !Object.keys(sessionStorage).some(key => key.startsWith("studio:pending:")));
  assert.equal(((await read()).doc as EditorDoc).variants[0].edits[headingId].text, "Tea plans");
  disconnected = true;
  await editor.getByRole("link", { name: "Back to canvas" }).click();
  await page.waitForFunction(() => !document.querySelector("dialog") ||
    document.querySelector("iframe")?.contentDocument?.body.innerText.includes("haven’t saved"));
  assert(!new URL(page.url()).searchParams.has("edit"), "Back still requires a network connection after saving");
  await page.locator('iframe[title="Screen editor"]').waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-screen-editor"));
  assert(await page.getByRole("link", { name: "Edit" }).evaluate(el => el === document.activeElement));
  check();
});

async function twoEditors(t: TestContext, edited = false, beforeSave?: () => Promise<void>) {
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    return page;
  };
  const a = await open(), b = await open();
  const first = await savedScreen(a, { edited, beforeSave });
  const second = await serveOwner(b, bundle, first.post);
  await b.goto(a.url());
  for (const page of [a, b]) await page.getByRole("treeitem").last().click();
  const words = (page: Page) => page.getByRole("textbox", { name: "Words", exact: true });
  const rename = async (text: string) => {
    await words(b).fill(text);
    await words(b).press("Enter");
    await first.title.filter({ hasText: text }).waitFor();
  };
  const saved = (page = a) => page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("studio:pending:")));
  return { a, b, first, second, words: words(a), rename, saved };
}

for (const action of ["Undo", "typing a new size"]) {
  test("a delayed matching save leaves the other tab's size intact after " + action, { timeout: 45_000 }, async t => {
    const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let writes = 0;
    const { a, b, first, second, saved } = await twoEditors(t, false, async () => {
      if (++writes === 1) { sent.resolve(); await release.promise; }
    });
    t.after(() => release.resolve());
    await first.field.fill("41");
    await first.field.press("Enter");
    await sent.promise;
    if (action === "Undo") await first.button("Undo (⌘Z)").click();
    else await first.field.fill("49"); // Leave the number focused across the reply.
    await expectSize(first.title, action === "Undo" ? 32 : 49);
    await second.field.fill("41");
    await second.field.press("Enter");
    await saved(b);
    assert.equal((await first.read()).revision, 2);
    release.resolve();
    const review = a.getByText("Unsaved values", { exact: true });
    await review.waitFor();
    await expectSize(first.title, 41);
    if (action !== "Undo") assert(await first.field.evaluate(el => el === document.activeElement));
    const visible = await first.field.inputValue();
    await review.click();
    if (action !== "Undo") assert.match(await a.locator("details pre").innerText(), /fontSize[\s\S]*49/);
    await a.reload();
    await review.waitFor();
    await expectSize(first.title, 41);
    await expectSize(second.title, 41);
    assert.equal(visible, "41", "The number must follow the actual heading before blur");
    assert.equal(writes, 2, "Leaving the field resubmitted a disputed value");
    assert.equal((await first.read()).revision, 2);
    first.check();
    second.check();
  });
}

test("a focused dial follows the other tab before the next arrow key", async t => {
  const { first, second, saved } = await twoEditors(t);
  await first.field.focus();
  await second.field.fill("46");
  await second.field.press("Enter");
  await expectSize(first.title, 46);
  await first.field.press("ArrowUp");
  await saved();
  await expectSize(first.title, 47);
  assert.equal(await first.field.inputValue(), "47");
  first.check();
  second.check();
});

async function mixedPadding(t: TestContext) {
  const { a, b, first, second, saved } = await twoEditors(t);
  const set = async (side: string, value: string) => {
    const field = b.getByLabel(side + " padding value", { exact: true });
    await field.fill(value);
    await field.press("Enter");
    await saved(b);
  };
  await second.button("Each side").click();
  await set("Left", "8");
  await set("Right", "12");
  const right = (px: number) => first.title.evaluate(async (el, wanted) => {
    for (let frame = 0; frame < 360; frame++) {
      if (getComputedStyle(el).paddingRight === wanted) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Expected right padding " + wanted + ", saw " + getComputedStyle(el).paddingRight);
  }, px + "px");
  await right(12);
  await first.button("Each side").click();
  const sides = a.getByLabel("Sides padding value", { exact: true });
  assert.equal(await sides.inputValue(), "–");
  const padding = () => first.read().then(record => (record.doc as EditorDoc).variants[0].edits[headingId].style.padding);
  return { a, first, second, saved, sides, set, right, padding };
}

test("a mixed padding dial cannot erase a newer edit to just the right side", async t => {
  const { a, first, second, saved, sides, set, right, padding } = await mixedPadding(t);
  await sides.fill("49");
  await set("Right", "20");
  const conflict = a.getByText(/Another tab saved a different value/).first();
  await Promise.race([right(20), conflict.waitFor()]);
  assert(await sides.evaluate(el => el === document.activeElement));
  await sides.press("Tab");
  await Promise.race([saved(), conflict.waitFor()]);
  assert.equal((await padding())?.right, 20, "Blur overwrote the latest right padding");
  await a.reload();
  await a.getByText("Unsaved values", { exact: true }).click();
  assert.match(await a.locator("details pre").innerText(), /right[\s\S]*49/);
  await right(20);
  assert.equal((await padding())?.right, 20);
  first.check();
  second.check();
});

test("a mixed padding dial cannot clamp stale input after the other side changes", async t => {
  const { first, second, saved, sides, set, right, padding } = await mixedPadding(t);
  await sides.fill("490");
  await set("Right", "20");
  await right(20);
  await sides.press("Tab");
  await saved();
  assert.deepEqual(await padding(), { left: 8, right: 20 });
  await sides.fill("35");
  await sides.press("Escape");
  await right(20);
  await sides.fill("8");
  await sides.press("Enter");
  await saved();
  assert.deepEqual(await padding(), { left: 8, right: 8 });
  first.check();
  second.check();
});

test("a typed dial keeps unfinished input, units, clamping and Escape", async t => {
  const { first, saved } = await twoEditors(t);
  const { field, title } = first;
  await field.fill("4");
  assert.equal(await field.inputValue(), "4");
  await expectSize(title, 32);
  await field.press("End");
  await field.press("2");
  await expectSize(title, 42);
  await field.fill("42 px");
  assert.equal(await field.inputValue(), "42 px");
  await field.press("Enter");
  await saved();
  await field.fill("51");
  await expectSize(title, 51);
  await field.press("Escape");
  await expectSize(title, 42);
  await field.fill("3");
  await field.press("Tab");
  await saved();
  await expectSize(title, 8);
  first.check();
});

for (const state of ["focused", "typed", "replaced remotely"]) {
  test("Escape in All properties preserves a second editor’s change when Font size is " + state, async t => {
    const { a, first, second, rename, saved } = await twoEditors(t);
    const { button, title, read } = first;
    await button("All properties").click();
    const size = a.getByLabel("Font size", { exact: true });
    await size.focus();
    if (state !== "focused") {
      await size.fill("44");
      await expectSize(second.title, 44);
    }
    if (state === "replaced remotely") {
      await second.field.fill("50");
      await second.field.press("Enter");
      await expectSize(title, 50);
    }
    await rename("Coffee");
    const before = await read();
    assert(await size.evaluate(el => el === document.activeElement));
    await a.keyboard.press("Escape");
    // Let the inspector leave the field and run its cancellation before checking storage.
    await a.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    await saved();
    const after = await read();
    const px = state === "replaced remotely" ? 50 : 32;
    assert.deepEqual((after.doc as EditorDoc).variants[0].edits[headingId],
      { text: "Coffee", style: px === 32 ? {} : { fontSize: px } });
    if (state !== "typed") assert.equal(after.revision, before.revision, "Escape sent an unnecessary write");
    await expectSize(title, px);
    assert.equal(await size.inputValue(), String(px));
    assert.equal(await title.innerText(), "Coffee");
    await button("Undo (⌘Z)").click();
    await title.filter({ hasText: "Orders" }).waitFor();
    await expectSize(title, px);
    await button("Redo (⇧⌘Z)").click();
    await title.filter({ hasText: "Coffee" }).waitFor();
    await saved();
    await a.reload();
    await title.filter({ hasText: "Coffee" }).waitFor();
    await expectSize(title, px);
    first.check();
    second.check();
  });
}

test("typing in focused Words continues from a second editor’s saved heading", async t => {
  const { a, first, second, words, rename, saved } = await twoEditors(t, true);
  await words.press("End");
  assert.equal(await words.inputValue(), "Tea plans");
  await rename("Coffee");
  assert(await words.evaluate(el => el === document.activeElement));
  await a.keyboard.type("!");
  await a.keyboard.press("Enter");
  await saved();
  assert.equal(((await first.read()).doc as EditorDoc).variants[0].edits[headingId].text, "Coffee!");
  await a.reload();
  await first.title.filter({ hasText: "Coffee!" }).waitFor();
  first.check();
  second.check();
});

test("the Words limit accepts 2,000 characters and explains an overlong edit", () => {
  const text = "a".repeat(2000);
  const edit = { op: "text", part: headingId, text };
  const first = applyOps(doc, edit).doc;
  assert.equal(first.variants[0].edits[headingId].text, text);
  const next = applyOps(first, { ...edit, text: text + "b" });
  assert.equal(next.doc, first);
  assert.match(next.refused[0].why, /2,000 characters/);
});

for (const width of [390, 1366]) {
  test("an overlong paste stays available and blocks Keep until resolved at " + width + "px", async t => {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const kept: (string | undefined)[] = [];
    const { title, button, check } = await savedScreen(page, { onKeep: value => { kept.push(value); } });
    if (width === 390) await button("Layers").click();
    await page.getByRole("treeitem").last().click();
    const words = page.getByRole("textbox", { name: "Words", exact: true });
    const previous = width === 390 ? "Tea plans" : "First edit";
    await words.fill(previous);
    await title.filter({ hasText: previous }).waitFor();
    await words.press("Control+a");
    const paste = "a".repeat(2000) + "b";
    await page.keyboard.insertText(paste);
    const dialog = page.getByRole("dialog", { name: "Unsaved words" });
    assert(await dialog.isVisible(), await page.locator("[data-code]").innerText());
    assert.match(await dialog.innerText(), /2,000 characters/);
    const draft = dialog.getByRole("textbox");
    assert.equal(await draft.inputValue(), paste);
    assert.equal(await draft.getAttribute("aria-invalid"), "true");
    assert(await button("Keep").isDisabled());
    const apply = button("Use words");
    assert(await apply.isDisabled());
    await button("Discard").focus();
    await page.keyboard.press("k");
    assert.equal(await draft.inputValue(), paste);
    assert.equal(await title.innerText(), previous);
    assert.deepEqual(kept, []);
    if (width === 390) {
      await button("Discard").click();
    } else {
      await draft.press("End");
      await draft.press("Backspace");
      assert.equal((await draft.inputValue()).length, 2000);
      assert(await apply.isEnabled());
      await draft.fill("Tea plans");
      await apply.click();
    }
    await dialog.waitFor({ state: "detached" });
    assert.equal(await words.inputValue(), "Tea plans");
    await title.filter({ hasText: "Tea plans" }).waitFor();
    await button("Keep").click();
    await button("Keep editing").waitFor();
    assert.deepEqual(kept, ["Tea plans"]);
    check();
  });
}

test("a late Keep response cannot dismiss an overlong paste", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  const release = Promise.withResolvers<void>();
  t.after(() => { release.resolve(); return page.close(); });
  const { button, check } = await savedScreen(page, { edited: true, onKeep: () => release.promise });
  await page.getByRole("treeitem").last().click();
  await button("Keep").click();
  await button("Checking").waitFor();
  const paste = "a".repeat(2001);
  await page.getByRole("textbox", { name: "Words", exact: true }).fill(paste);
  const dialog = page.getByRole("dialog", { name: "Unsaved words" });
  await dialog.waitFor();
  release.resolve();
  await button("Checking").waitFor({ state: "detached" });
  assert(await dialog.isVisible(), await page.getByRole("dialog").innerText());
  assert.equal(await dialog.getByRole("textbox").inputValue(), paste);
  check();
});

test("Keep marks a text-only edit unchecked when the heading only appears after a click", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { title, button, check } = await savedScreen(page, { layout: "collapsed" });
  await page.getByRole("treeitem").last().click();
  const words = page.getByRole("textbox", { name: "Words", exact: true });
  await words.fill("Tea plans");
  await words.press("Tab");
  await title.filter({ hasText: "Tea plans" }).waitFor();
  await button("Keep").click();
  const review = page.getByRole("dialog");
  await review.locator('.else-review[aria-busy="false"]').waitFor();
  const copy = await review.innerText();
  assert.match(copy, /Not checked\s+Card\s+It isn’t on screen when this opens, so look at it yourself\./);
  assert.doesNotMatch(copy, /Built and compared with what you made|Compared at|Doesn’t match your edit/);
  check();
});

test("Keep identifies the scan limit when a visible text-only edit falls beyond 1,500 elements", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { title, button, check } = await savedScreen(page, { layout: "long", edited: true });
  await title.filter({ hasText: "Tea plans" }).waitFor();
  assert.equal(await page.frameLocator(".object iframe").locator("[data-studio-part]").count(), 1501);
  await button("Keep").click();
  const review = page.getByRole("dialog");
  await review.locator('.else-review[aria-busy="false"]').waitFor({ timeout: 40_000 });
  const copy = await review.innerText();
  assert.match(copy, /Not checked\s+Card\s+Only the first 1,500 elements were compared\./);
  assert.match(copy, /Check your edit in the app/);
  assert.doesNotMatch(copy, /isn’t on screen|Built and compared with what you made|Doesn’t match your edit/);
  check();
});

for (const layout of ["collapsed", "visibility:hidden", "opacity:0 ancestor", "clipped", "scrollable", "long", undefined] as const) {
  test("a visible opacity change cannot mask a missing text comparison, " + (layout ?? "both visible"), async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const { title, button, check } = await savedScreen(page, { layout });
    await page.getByRole("treeitem").last().click();
    const words = page.getByRole("textbox", { name: "Words", exact: true });
    await words.fill("Tea plans");
    await words.press("Tab");
    await title.filter({ hasText: "Tea plans" }).waitFor();
    await page.getByRole("treeitem", { name: "Card" }).click();
    const opacity = page.getByRole("textbox", { name: "Opacity value" });
    await opacity.fill("80");
    await opacity.press("Tab");
    await button("Keep").click();
    const review = page.getByRole("dialog");
    const results = review.locator('.else-review[aria-busy="false"]');
    await results.waitFor({ timeout: 40_000 });
    const copy = await review.innerText();
    assert.match(copy, /Opacity/);
    assert.doesNotMatch(copy, /Not in this change|Doesn’t match your edit/);
    if (layout && layout !== "scrollable") {
      const notice = await results.innerText();
      assert.match(notice, /Not checked\s+Card[\s\S]*Tea plans/);
      assert.match(notice, layout === "long" ? /1,500 elements/ : /isn’t on screen/);
      assert.doesNotMatch(copy, /Built and compared with what you made/);
    } else {
      assert.doesNotMatch(copy, /Not checked/);
      assert.match(copy, /Built and compared with what you made/);
    }
    check();
  });
}

for (const width of [390, 1366]) {
  test("Keep warns about a partial draft before the previews and beside Copy at " + width + "px", async t => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const { button, check } = await savedScreen(page, { edited: true, partial: true, shared: true });
    await button("Keep").click();
    const dialog = page.getByRole("dialog");
    const copy = button("Copy for your coding agent");
    await copy.waitFor();
    const visible = await dialog.evaluate(review => {
      const notice = review.querySelector(".code-left")!.getBoundingClientRect();
      const preview = review.querySelector(".pair")!.getBoundingClientRect();
      return notice.top >= 0 && notice.bottom <= Math.min(preview.top, review.querySelector(".foot")!.getBoundingClientRect().top);
    });
    assert(visible, "Show which edits are missing before the previews, without scrolling");
    const note = await dialog.locator(".code-left").innerText();
    assert.match(note, /Card.*Type size/);
    assert.match(note, /Opacity on hover/);
    assert.match(note, /Keep editing/);
    assert.match(await dialog.locator("#draft-status").innerText(), /partial draft.*repository.*unchanged/i);
    assert.equal(await dialog.locator(".diffrow").count(), 1, "Do not count omitted state changes");
    assert.doesNotMatch(await dialog.innerText(), /Built and compared with what you made/);
    await button("View code").click();
    await dialog.evaluate(element => element.scrollTop = element.scrollHeight);
    const reminder = dialog.locator(".foot").getByText(/2 edits need attention/i);
    const rect = await reminder.boundingBox();
    assert(rect && rect.y >= 0 && rect.y + rect.height <= 844 && rect.x >= 0 && rect.x + rect.width <= width);
    assert.equal(await copy.getAttribute("aria-describedby"), await reminder.getAttribute("id"));
    await copy.focus();
    await audit(page);
    check();
  });
}

for (const blocked of [false, true]) {
  test("Copy feedback belongs only to its open review, blocked " + blocked, async t => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const { button, check } = await savedScreen(page, { edited: true, partial: true });
    await page.evaluate(blocked => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText() {
        return new Promise<void>((done, reject) =>
          window.addEventListener("reply", () => blocked ? reject(Error("Unavailable")) : done(), { once: true }));
      } } });
    }, blocked);
    const reply = () => page.evaluate(async () => {
      window.dispatchEvent(new Event("reply"));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await button("Keep").click();
    const copy = button("Copy for your coding agent");
    const message = page.getByText(blocked ? /blocks copying/ : /Copied/);
    await copy.click();
    await button("Keep editing").click();
    await button("Review").click();
    await copy.waitFor();
    await reply();
    assert.equal(await message.count(), 0, "A late clipboard response cannot speak for another review");
    assert(await button("View code").isVisible(), "A late failure cannot open the next review's code");
    await copy.click();
    await reply();
    assert(await page.getByRole("dialog").getByRole("status").filter({ hasText: blocked ? /blocks copying/ : /Copied/ }).isVisible());
    if (blocked) assert(await button("Summary").isVisible());
    await button("Keep editing").click();
    assert.equal(await message.count(), 0, "A previous copy must not cover the next edit");
    check();
  });
}

test("Keep leaves a shared screen unchecked when only that screen hides the edited heading", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { button, check } = await savedScreen(page, {
    edited: true, shared: true, draw: async () => {},
    baseline: screen("Orders", false, "opacity:0 ancestor"),
    built: screen("Tea plans", false, "opacity:0 ancestor"),
  });
  await button("Keep").click();
  await button("Check these places").click();
  const review = page.locator('.else-review[aria-busy="false"]');
  const row = review.locator("li").filter({ hasText: "Tea plans" });
  assert.equal(await row.getAttribute("data-state"), "unchecked");
  assert.match(await review.innerText(), /Not checked\s+Pricing[\s\S]*couldn’t compare/);
  assert.doesNotMatch(await review.innerText(), /Not checked\s+Card/);
  check();
});

test("a visible shared style cannot verify words beyond that screen’s scan limit", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { button, check } = await savedScreen(page, {
    edited: true, shared: true, draw: async () => {},
    baseline: screen("Orders", false, "long"),
    built: screen("Tea plans", true, "long"),
  });
  await page.getByRole("treeitem", { name: "Card" }).click();
  const opacity = page.getByRole("textbox", { name: "Opacity value" });
  await opacity.fill("80");
  await opacity.press("Tab");
  await button("Keep").click();
  await button("Check these places").click();
  const review = page.locator('.else-review[aria-busy="false"]');
  const row = review.locator("li").filter({ hasText: "1,500 elements" });
  assert.equal(await row.getAttribute("data-state", { timeout: 40_000 }), "unchecked");
  assert.match(await review.innerText(), /Not checked\s+Billing[\s\S]*couldn’t compare “Tea plans”/);
  assert.doesNotMatch(await review.innerText(), /Changes too|Not checked\s+Card/);
  check();
});

test("the shared preview discloses an incomplete comparison at the scan limit", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { button, check } = await savedScreen(page, {
    edited: true, shared: true, draw: async () => {},
    baseline: screen("Orders", false, "long"),
  });
  await page.getByRole("treeitem").last().click();
  await button("Show before and after").click();
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.locator(".else-place .else-says").waitFor({ timeout: 40_000 });
  assert.match(await panel.innerText(), /Only the first 1,500 elements were compared/);
  assert.doesNotMatch(await panel.innerText(), /stays as it is|changes too|Studio checked/i);
  check();
});

test("four unchanged previews cannot speak for an unchecked fifth screen", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const attempts: string[][] = [];
  const names = ["Shop", "Menu", "Pricing", "Support", "Billing"];
  const { button, check } = await savedScreen(page, {
    edited: true, screens: () => names, baseline: screen("Tea plans"),
    draw: async ({ places }) => { attempts.push(places.map(p => p.name)); },
  });
  await page.getByRole("treeitem").last().click();
  await button("Show before and after").click();
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.getByText("Studio only draws the first 4 places here.", { exact: false }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".else-place .else-says").length === 4);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const status = await panel.getByRole("status").innerText();
  assert.match(status, /5 other places\. Studio checked 4 places\. None of them change/);
  assert.match(await panel.innerText(), /Not checked\s+Billing/);
  assert.deepEqual(attempts, [names]);
  check();
});

test("one review draws a shared screen just once before and once after, even with a slow reply", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  const { button, check } = await savedScreen(page, { edited: true, shared: true, draw: async ({ places, change }) => {
    calls.push(...places.map(p => p.name + " " + (change ?? "before")));
    if (!change) await release.promise;
  } });
  await button("Keep").click();
  await button("Check these places").waitFor();
  assert.deepEqual(calls, [], "Listing screens must never build one");
  await button("Check these places").click();
  await page.locator('.else-review[aria-busy="true"]').waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  release.resolve();
  await page.locator('.else-review[aria-busy="false"]').waitFor();
  assert.deepEqual(calls, ["Pricing before", "Pricing first"]);
  check();
});

for (const same of [true, false]) {
  test("Keep uses inspector consent only for the approved screens, " + (same ? "same set" : "different set"), async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const calls: string[] = [];
    const { button, check } = await savedScreen(page, {
      edited: true, shared: true, draw: async ({ places, change }) => {
        calls.push(...places.map(p => p.name + " " + (change ?? "before")));
      },
    });
    // The edit belongs to the heading. Selecting its parent includes Billing
    // in the inspector but Keep only needs to check Pricing.
    await page.getByRole("treeitem").nth(same ? 1 : 0).click();
    const ask = button("Show before and after");
    await ask.waitFor();
    const notice = await page.locator(".inspector .else").innerText();
    await ask.click();
    await page.locator(".else-place iframe").first().waitFor({ state: "attached" });
    await button("Keep").click();
    let reviewNotice = "";
    if (!same) {
      const approve = button("Check these places");
      await approve.waitFor();
      assert.deepEqual(calls, ["Billing before"]);
      reviewNotice = await page.locator(".else-review").innerText();
      await approve.click();
    }
    await page.locator('.else-review[aria-busy="false"]').waitFor();
    assert.deepEqual(calls, [...(same ? [] : ["Billing before"]), "Pricing before", "Pricing first"]);
    assert.match(notice, /Keep may use another run per screen/);
    if (!same) assert.match(reviewNotice, /two previews per screen/);
    check();
  });
}

for (const next of ["selection", "page", "source"] as const) {
  test("building one shared screen never approves a different " + next, async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const calls: string[] = [];
    const { button, check } = await savedScreen(page, {
      edited: true, shared: true, newer: next === "selection" ? undefined : next,
      draw: async ({ places }) => { calls.push(...places.map(p => p.name)); },
    });
    const layer = page.getByRole("treeitem").last();
    await layer.click();
    const ask = button("Show before and after");
    await ask.click();
    await page.locator(".else-place iframe").first().waitFor({ state: "attached" });
    assert.deepEqual(calls, ["Pricing"]);
    if (next === "selection") {
      await page.getByRole("treeitem", { name: "Card" }).click();
    } else {
      const previous = await page.locator(".object iframe").elementHandle();
      await button("Studio OS · Project menu").click();
      await button("Open the code again").click();
      await page.waitForFunction(frame => !frame.isConnected, previous);
      await page.frameLocator(".object iframe").locator("h1").waitFor();
      await layer.click();
    }
    const screen = next === "selection" ? "Billing" : "Pricing";
    await page.locator(".inspector .else").getByText(screen, { exact: false }).first().waitFor();
    assert.deepEqual({ calls, asked: await ask.isVisible() }, { calls: ["Pricing"], asked: true });
    await ask.click();
    await page.locator(".else-place iframe").first().waitFor({ state: "attached" });
    assert.deepEqual(calls, ["Pricing", screen]);
    check();
  });
}

for (const reason of ["Hourly preview limit reached. Try again next hour.", "Studio took too long to open the preview. Try again."]) {
  test("a changed screen that could not be built is unchecked: " + reason, async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const calls: string[] = [];
    const { button, check } = await savedScreen(page, {
      edited: true, shared: true, draw: async ({ change }) => {
        calls.push(change ?? "before");
        if (change && calls.length === 2) return reason;
      },
    });
    await button("Keep").click();
    await button("Check these places").click();
    const review = page.locator('.else-review[aria-busy="false"]');
    await review.getByText(reason, { exact: false }).waitFor();
    assert.equal(await review.locator("li").getAttribute("data-state"), "unchecked");
    assert.match(await review.innerText(), /Not checked\s+Pricing/);
    assert.doesNotMatch(await review.innerText(), /Doesn’t match your edit/);
    const retry = review.getByRole("button", { name: "Retry unchecked previews" });
    assert(await retry.isVisible(), await review.innerText());
    assert.deepEqual(calls, ["before", "first"]);
    await retry.click();
    await review.locator('li[data-state="changes"]').waitFor();
    assert.deepEqual(calls, ["before", "first", "first"]);
    check();
  });
}

test("a fifth preview can be requested on its own without rebuilding the other four", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const attempts: string[][] = [];
  const names = ["Shop", "Menu", "Pricing", "Support", "Billing"];
  const { button, check } = await savedScreen(page, {
    screens: parts => parts.includes(card) ? ["Billing"] : names,
    draw: async ({ places }) => { attempts.push(places.map(p => p.name)); },
  });
  const ask = button("Show before and after");
  await page.getByRole("treeitem").last().click();
  await ask.click();
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.getByText("Studio only draws the first 4 places here.", { exact: false }).waitFor();
  assert.deepEqual(attempts, [names]);
  await page.getByRole("treeitem", { name: "Card" }).click();
  await panel.getByText(/1 other place/).waitFor();
  assert.deepEqual(attempts, [names], "A different selection requires permission");
  assert(await ask.isVisible(), await panel.innerText());
  await ask.click();
  await panel.locator('iframe[title="Billing, before"]').waitFor({ state: "attached" });
  assert.deepEqual(attempts, [names, ["Billing"]]);
  check();
});

for (const baselineReady of [false, true]) {
  test(`Keep can finish the fifth shared screen without repeating a successful build (baseline ready: ${baselineReady})`, async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const names = ["Shop", "Menu", "Pricing", "Support", "Billing"];
    const starts: string[] = [];
    const { button, check } = await savedScreen(page, {
      edited: true, screens: () => names,
      draw: async ({ places, change }) => {
        // The real endpoint only starts four builds per request.
        starts.push(...places.slice(0, 4).map(p => p.name + " " + (change ?? "before")));
      },
    });
    if (baselineReady) {
      await page.getByRole("treeitem").last().click();
      await button("Show before and after").click();
      await button("Retry unchecked previews").click();
      await page.locator(".inspector .else-not").waitFor({ state: "hidden" });
      assert.equal(starts.length, 5);
    }
    await button("Keep").click();
    if (!baselineReady) await button("Check these places").click();
    const review = page.locator('.else-review[aria-busy="false"]');
    await review.locator('li[data-state="unchecked"]').getByText("Billing", { exact: true }).waitFor();
    assert.equal(starts.length, baselineReady ? 9 : 8);
    assert.equal(await review.locator('li[data-state="changes"]').count(), 4);
    const retry = review.getByRole("button", { name: "Retry unchecked previews" });
    assert(await retry.isVisible(), await review.innerText());
    assert.match(await review.innerText(), /counts as a run/);
    await retry.click();
    await review.locator('li[data-state="changes"]').getByText("Billing", { exact: true }).waitFor();
    assert.equal(await review.locator('li[data-state="changes"]').count(), 5);
    assert.deepEqual(starts.sort(), names.flatMap(n => [n + " before", n + " first"]).sort());
    assert.equal(await retry.count(), 0);
    check();
  });
}

test("a failed shared preview offers another attempt and never starts it on its own", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  let tries = 0;
  const why = "Hourly preview limit reached. Try again next hour.";
  const { button, check } = await savedScreen(page, { shared: true,
    draw: async () => ++tries === 1 ? why : undefined,
  });
  await page.getByRole("treeitem").last().click();
  await button("Show before and after").click();
  const panel = page.getByRole("region", { name: "What else changes?" });
  await panel.getByText(why, { exact: false }).waitFor();
  assert.equal(tries, 1);
  const retry = panel.getByRole("button", { name: "Retry unchecked previews" });
  assert(await retry.isVisible(), await panel.innerText());
  assert.match(await panel.innerText(), /counts as a run/);
  await retry.click();
  await panel.locator('iframe[title="Pricing, before"]').waitFor({ state: "attached" });
  assert.equal(tries, 2);
  assert.doesNotMatch(await panel.innerText(), /Hourly preview limit/);
  check();
});

test("quoted layer and inspector names follow typing, Undo, Redo and reload", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { title, button, check } = await savedScreen(page);
  const layer = page.getByRole("treeitem").last();
  assert.equal(await layer.getAttribute("aria-label"), "“Orders”");
  await layer.click();
  const names = async () => [await layer.innerText(), await layer.getAttribute("aria-label"), await button("Select part").innerText()];
  const words = page.getByRole("textbox", { name: "Words", exact: true });
  await words.fill("Tea plans");
  await words.press("Tab");
  await title.filter({ hasText: "Tea plans" }).waitFor();
  const changed = await names();
  await button("Undo (⌘Z)").click();
  await title.filter({ hasText: "Orders" }).waitFor();
  const undone = await names();
  await button("Redo (⇧⌘Z)").click();
  await title.filter({ hasText: "Tea plans" }).waitFor();
  const redone = await names();
  await button("Keep").click();
  await button("Keep editing").waitFor();
  await page.reload();
  await title.filter({ hasText: "Tea plans" }).waitFor();
  await layer.click();
  const reopened = await names();
  assert.deepEqual({ changed, undone, redone, reopened }, {
    changed: Array(3).fill("“Tea plans”"), undone: Array(3).fill("“Orders”"),
    redone: Array(3).fill("“Tea plans”"), reopened: Array(3).fill("“Tea plans”"),
  });
  check();
});

test("Review keeps the actual comparison width after resizing or changing device", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  let builds = 0;
  const { button, check } = await savedScreen(page, { edited: true, onKeep: () => { builds++; } });
  await button("Keep").click();
  const review = page.locator('.else-review[aria-busy="false"]');
  const dimensions = async () => {
    await review.waitFor();
    const compared = Number((await review.innerText()).match(/Compared at (\d+) px/)?.[1]);
    const widths = await Promise.all([0, 1].map(i => page.frameLocator(".pair iframe").nth(i)
      .locator("h1").evaluate(() => innerWidth)));
    return { compared, widths };
  };
  const original = await dimensions();
  assert.deepEqual(original, { compared: 816, widths: [816, 816] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".quiet.widths").waitFor({ state: "detached" });
  const resized = await dimensions();
  await button("Keep editing").click();
  await page.setViewportSize({ width: 1366, height: 850 });
  await button("Phone · 390 px").click();
  await button("Review").click();
  const reopened = await dimensions();
  assert.deepEqual({ resized, reopened, builds }, { resized: original, reopened: original, builds: 1 });
  check();
});

test("review waits for the other screens check and replaces an earlier failure after reload", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  let calls = 0;
  const release = Promise.withResolvers<void>();
  const { title, button, check } = await savedScreen(page, { edited: true, reach: async () => {
    if (++calls === 1) throw new Error("Studio couldn’t check your account. Check your connection and try again.");
    await release.promise;
  } });
  await title.filter({ hasText: "Tea plans" }).waitFor();
  await page.getByRole("treeitem").last().click();
  const panel = page.locator(".inspector .else");
  await panel.getByText(/couldn’t/).waitFor();
  await button("Keep").click();
  const review = page.getByRole("dialog").getByRole("region", { name: "What else changes?" });
  await review.waitFor();
  const pending = await review.innerText();
  release.resolve();
  await review.getByText("Nothing else in your app uses this.").waitFor();
  await button("Keep editing").click();
  const final = await panel.innerText();
  assert.deepEqual({
    calls, premature: pending.includes("Nothing else"), checked: final.includes("Only Card uses this"), failed: final.includes("couldn’t"),
  }, { calls: 2, premature: false, checked: true, failed: false });
  check();
});

test("the inspector offers another check after a failed lookup without requiring Keep", async t => {
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  let calls = 0;
  const { check } = await savedScreen(page, { reach: async () => {
    if (++calls === 1) throw new TypeError("Offline");
  } });
  await page.getByRole("treeitem").last().click();
  const panel = page.locator(".inspector .else");
  await panel.getByText(/couldn’t/).waitFor();
  const retry = panel.getByRole("button", { name: "Check again" });
  assert(await retry.isVisible(), "A failed lookup needs a way to try again");
  await retry.click();
  await panel.getByText(/Only Card uses this/).waitFor();
  assert.equal(calls, 2);
  check();
});

for (const timing of ["ready", "late"]) {
  test("a failed check on the second Keep cannot offer to build places from the first, " + timing, async t => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const release = Promise.withResolvers<void>();
    if (timing === "ready") release.resolve();
    const { button, check } = await savedScreen(page, { edited: true, shared: true, reach: async parts => {
      if (parts.includes(card)) throw new TypeError("Offline");
      await release.promise;
    } });
    await button("Keep").click();
    const review = page.getByRole("dialog").getByRole("region", { name: "What else changes?" });
    await review.waitFor();
    const build = button("Check these places");
    if (timing === "ready") await build.waitFor();
    else assert.equal(await review.getAttribute("aria-busy"), "true");
    await button("Keep editing").click();
    await page.getByRole("treeitem", { name: "Card" }).click();
    const opacity = page.getByRole("textbox", { name: "Opacity value" });
    await opacity.fill("80");
    await opacity.press("Tab");
    await button("Keep").click();
    await review.getByText("The rest of your app").waitFor();
    release.resolve();
    // Let the first lookup's pending continuation and React render finish.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await build.count(), 0, "A new review must not use a previous change's build request");
    check();
  });
}

const picture = "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='1440' height='900'><rect width='1440' height='900' fill='tan'/></svg>");
/** With `routes` it is the home page of an app that has pictures of these. Only /orders has code of its own. */
async function open(page: Page, routes: string[] = []) {
  const unexpected: string[] = [], whole = routes.length > 0;
  const owner = await serveOwner(page, bundle, async body => {
    const { action, revision, steps } = body as { action: string; revision: number; steps?: unknown[] };
    if (action === "page") return { doc: whole ? { ...doc, source: { ...doc.source, route: "/" } } : doc, revision: 1, page: "test", text: gzipSync(html).toString("base64") };
    if (action === "screens") return { screens: routes.map(route => ({ route, image: picture })) };
    if (action === "recent") return { recent: [] };
    if (action === "catalog" && whole) return { candidates: [{ file: "src/pages/orders.jsx", name: "default", id: "orders", route: "/orders", props: [] }], more: false };
    if (action === "sync") return { revision: steps?.length ? revision + 1 : revision };
    if (action === "newer") return { newer: false };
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
  await page.goto(origin + "/cloud/editor?projectId=shop&designId=orders1234" + (whole ? "&route=%2F" : ""));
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
/** Every text of Studio's own that has less than 4.5:1 against what is painted behind it. The audit can't tell where a text has another
 * layer under it, which here is nearly everywhere. */
const faint = (page: Page) => page.evaluate(() => {
  const paint = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  const found: string[] = [];
  for (const el of document.querySelectorAll("[data-code] *")) {
    if (el.closest(":disabled") || !el.checkVisibility({ visibilityProperty: true }) || ![...el.childNodes].some(it => it.nodeType === 3 && it.textContent!.trim())) continue;
    const behind: string[] = [];
    let opacity = 1;
    for (let at: Element | null = el; at; at = at.parentElement) {
      behind.unshift(getComputedStyle(at).backgroundColor);
      opacity *= Number(getComputedStyle(at).opacity);
    }
    const [back, text] = [["#fff", ...behind], [getComputedStyle(el).color]].map((colors, i) => {
      for (const color of colors) {
        paint.globalAlpha = i ? opacity : 1;
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map(n => n / 255).map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    });
    const ratio = Math.max(back, text) / Math.min(back, text);
    if (ratio < 4.5) found.push(el.textContent!.trim().slice(0, 40) + " " + ratio.toFixed(2));
  }
  return found;
});
async function tabTo(page: Page, target: Locator, surface = target, key = "Tab") {
  await surface.waitFor();
  for (let n = 0; n < 48; n++) {
    if (await focused(target)) return;
    await page.keyboard.press(key);
  }
  assert.fail("Cannot tab to " + target);
}

test("the project menu and comparison controls stay reachable at each header breakpoint", async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  const { button, check } = await open(page);
  // The Workshop fixture normally omits the app utilities used by Send feedback.
  const css = await postcss([tailwind({ optimize: false })]).process(
    '@import "tailwindcss" source(none); @source "../components/modals/send-feedback.tsx";',
    { from: resolve("app/globals.css") });
  await page.addStyleTag({ content: css.css });
  const blocked: Record<number, (string | null)[]> = {};
  for (const width of [390, 559, 560, 640, 768, 819, 820, 1024, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator(width < 560 ? "main.mobile" : width < 820 ? "main.snug" : "main.wide:not(.snug)").waitFor();
    await button("Studio OS · Project menu").waitFor();
    await button("Hold for the original (O)").waitFor();
    const clipped = await page.locator("header :is(a, button:enabled):visible").evaluateAll(controls => controls.filter(el => {
      const { left, right, width, top, height } = el.getBoundingClientRect();
      return left < 0 || right > innerWidth || width < 24 ||
        !el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    }).map(el => el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent));
    if (clipped.length) blocked[width] = clipped;
  }
  assert.deepEqual(blocked, {}, "Header controls hidden by viewport width");
  check();
});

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

for (const dark of [false, true]) {
  test("a whole page and the pages beside it can be read and used without a mouse" + (dark ? ", in the dark" : ""), async t => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    const { button, field, select, check } = await open(page, ["/", "/orders", "/gone"]);
    const pages = page.getByRole("navigation", { name: "Pages" });
    await pages.getByText("Can’t open yet").waitFor();
    await page.locator("main[data-done]").waitFor({ state: "attached" });
    if (dark) {
      await page.keyboard.press("t");
      await page.locator("[data-code].dark").waitFor();
    }
    const order = [];
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      const at = page.locator(":focus");
      order.push(await at.evaluate(el => el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.textContent));
      await ring(at);
    }
    assert.deepEqual(order, ["Back to project", "Home, page menu", "Layers (L)", "Edit (E)", "Use the app (I)", "Desktop · 1440 px", "Phone · 390 px",
      "Keep", "Orders", "All pages and parts"], "From the left to the right, and then down the pages");
    assert.equal(await pages.getByRole("link", { name: /Gone/ }).count(), 0, "What can’t open is no link");
    const fine = async (when: string) => {
      const small = await page.locator("[data-code] :is(a[href], button:enabled):visible").evaluateAll(all => all.filter(el => {
        const { width, height } = el.getBoundingClientRect();
        return width < 24 || height < 24;
      }).map(el => el.getAttribute("aria-label") ?? el.textContent));
      assert.deepEqual(small, [], "Too small to hit, " + when);
      assert.deepEqual(await faint(page), [], "Hard to read, " + when);
      await audit(page);
    };
    await fine("at first");
    await button("Home, page menu").click();
    await button("Capture this moment").waitFor();
    await fine("with the menu open");
    await page.keyboard.press("Escape");
    for (const width of [1440, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      await select();
      await field.waitFor();
      await fine("with the controls open at " + width);
      await button("Close").click();
    }
    check();
  });
}
