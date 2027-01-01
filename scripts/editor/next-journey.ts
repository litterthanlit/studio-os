import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, FrameLocator, Locator, Page } from "playwright";
import { applyEdits } from "../../lib/cloud/edits";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { testStore } from "../cloud/test-store";
import { evidence, selectInArtboard } from "./browser";
import { ownerPage } from "./owner-page";
import { testBuild } from "./test-build";

export type Checkout = {
  files: Record<string, Uint8Array>; root: string; repo: string; commit: string; folders: string[]; forbidden: RegExp;
  /** A later commit of the same app, to reopen the saved design on. */
  newer?: { files: Record<string, Uint8Array>; commit: string; text: string };
};
export type Example = {
  name: string; file: string; component?: string; /** Where the selected element is written, when another file draws it. */ drawnIn?: string; props?: Record<string, unknown>; selector: string; text: string; font?: string;
  size: number; edit: number; change: { file?: string; before: string; after: string };
  inspect?(frame: FrameLocator): Promise<void>;
};

async function sizeOf(element: Locator, px: number) {
  await element.evaluate(async (el, size) => {
    for (let i = 0; i < 120; i++) {
      if (getComputedStyle(el).fontSize === size) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw Error("Expected " + size + ", saw " + getComputedStyle(el).fontSize);
  }, px + "px");
}

// A declared family and a loaded font can still fall back for every glyph.
// Ask Chromium which font actually rendered the selected text.
async function renderedFonts(page: Page, selector: string) {
  let cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const frame = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".object iframe" });
    const { node } = await cdp.send("DOM.describeNode", { nodeId: frame.nodeId, pierce: true });
    let doc = node.contentDocument;
    if (!doc) {
      // Full Chromium can give an opaque sandbox its own renderer process.
      const child = await (await page.locator(".object iframe").elementHandle()).contentFrame();
      assert(child);
      const separate = await page.context().newCDPSession(child);
      await cdp.detach();
      cdp = separate;
      await cdp.send("DOM.enable");
      doc = (await cdp.send("DOM.getDocument")).root;
    }
    await cdp.send("CSS.enable");
    const text = await cdp.send("DOM.querySelector", { nodeId: doc.nodeId, selector });
    return (await cdp.send("CSS.getPlatformFontsForNode", text)).fonts;
  } finally { await cdp.detach(); }
}

/** The owner's real chooser, editor, selection, hand edit, save and draft
 * review. GitHub and account access are simulated against a pinned checkout. */
export async function journey(browser: Browser, checkout: Checkout, example: Example,
  build: WorkshopServices["build"] = input => testBuild(input, checkout.folders, checkout.forbidden)) {
  const { root, repo, commit, files, folders, newer } = checkout;
  const { name, file, props = {}, selector, text, font, size, edit, change } = example;
  const path = (root ? root + "/" : "") + (change.file ?? file);
  const original = Buffer.from(files[path]).toString("utf8");
  assert.equal(original.split(change.before).length, 2, "Expected one precise source location");
  const { db, auth, project, projectId } = await testStore(commit, repo, root);
  const store = cloudStore(auth as never, project);
  const origin = "https://studio.invalid";
  const builds: string[] = [];
  let head = { files, commit };
  const services: WorkshopServices = {
    role: "owner", store, origin, source: async () => head.files, head: async () => head.commit,
    async build(input) {
      builds.push(input.wanted.file);
      return build(input);
    },
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  const shot = async (label: string) => {
    if (evidence) await page.screenshot({ path: join(evidence, name + "-" + label + ".png"), animations: "disabled" });
  };
  try {
    page.on("pageerror", e => errors.push(e.message));
    const { html, js } = await ownerPage();
    const geist = readFileSync("prototypes/matter-editor/geist.woff2").toString("base64");
    await page.route("**/*", route => {
      const url = route.request().url();
      if (url === origin + "/studio-os-mark.svg") return route.fulfill({ path: "public/studio-os-mark.svg" });
      if (url.startsWith(origin + "/cloud/editor?")) return route.fulfill({ contentType: "text/html",
        headers: { "Content-Security-Policy": "frame-src 'none'" },
        body: html + "<style>@font-face{font-family:Geist;src:url(data:font/woff2;base64," + geist + ");font-weight:100 900}</style>" });
      errors.push("Unexpected network request");
      return route.abort();
    });
    await page.exposeFunction("post", (body: object) => hostedSession(services, hostedRequest.parse(body)));
    await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, name: example.component ?? name, file, props: JSON.stringify(props) }));
    await page.addScriptTag({ content: js });
    const button = (label: string) => page.getByRole("button", { name: label, exact: true });
    const run = button("Run and open");
    await run.waitFor();
    assert.equal(builds.length, 0);
    if (folders.length > 1) await page.getByText("Included workspaces · " + folders.join(", "), { exact: true }).waitFor();
    await run.click();
    await page.locator(".object iframe, [role=alert]").first().waitFor({ timeout: 160_000 });
    if (await page.getByRole("alert").count()) assert.fail(await page.getByRole("alert").first().innerText());
    const design = new URL(page.url()).searchParams.get("designId")!;
    const frame = page.frameLocator(".object iframe");
    const title = frame.locator(selector);
    await title.waitFor();
    await title.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.equal((await title.innerText()).trim(), text);
    await sizeOf(title, size);
    const look = await title.evaluate(el => {
      const style = getComputedStyle(el);
      return { family: style.fontFamily, weight: style.fontWeight, size: style.fontSize, color: style.color,
        loaded: Array.from(document.fonts).filter(face => face.status === "loaded").map(face => face.family.replace(/["']/g, "")),
        part: el.getAttribute("data-studio-part"), rtc: typeof window.RTCPeerConnection };
    });
    const rendered = await renderedFonts(page, selector);
    if (font) {
      assert.equal(look.family.split(",")[0].replace(/["']/g, ""), font);
      assert(look.loaded.includes(font), "The font must actually load");
      assert(rendered.some(f => f.isCustomFont && f.glyphCount > 0 && f.familyName === font), JSON.stringify(rendered));
    }
    assert.equal(look.rtc, "undefined");
    assert(look.part?.startsWith((example.drawnIn ?? file) + "#"));
    await example.inspect?.(frame);
    await page.waitForTimeout(600); // let the artboard settle before picking the element
    await shot("opened");
    await selectInArtboard(page, title);
    const field = page.getByLabel("Type size value", { exact: true });
    await field.fill(String(edit));
    await sizeOf(title, edit); // live while typing, before Enter or Keep
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
    assert.equal((await store.read(design))?.selection?.id, look.part);
    await shot("edited");
    await page.reload();
    await page.addScriptTag({ content: js });
    await sizeOf(title, edit);
    assert.equal(new URL(page.url()).searchParams.get("designId"), design);
    assert.deepEqual(builds, [file]);
    await shot("reloaded");
    await button("Keep").click();
    await button("Copy for your coding agent").waitFor({ timeout: 160_000 });
    const draft = (await store.draft(design))!;
    assert.deepEqual(builds, [file, file]);
    assert.deepEqual(draft.change.unresolved, []);
    assert.deepEqual([...new Set(draft.change.edits.map(e => e.path))], [path]);
    const after = applyEdits(files, { rootPath: root, paths: [path] }, draft.change.edits);
    assert.equal(Buffer.from(after[path]).toString(), original.replace(change.before, change.after));
    assert.equal(Buffer.from(files[path]).toString(), original);
    await sizeOf(page.frameLocator('iframe[title="In the code now"]').locator(selector), size);
    await sizeOf(page.frameLocator('iframe[title="Built with the change"]').locator(selector), edit);
    await button("View code").click();
    assert.equal((await page.locator(".code-diff").textContent())!.trim(), draft.change.diff.trim());
    const line = original.split("\n").find(line => line.includes(change.before))!;
    assert.deepEqual(draft.change.diff.split("\n").filter(line => /^[+-]/.test(line)), [
      "--- a/" + path, "+++ b/" + path, "-" + line, "+" + line.replace(change.before, change.after),
    ]);
    await shot("keep");
    if (evidence && await page.locator(".code-diff").evaluate(el => {
      el.scrollLeft = el.scrollWidth;
      return el.scrollLeft > 0;
    })) await shot("diff");
    if (newer) {
      // The repo moves on. The saved size must land on the new words.
      head = newer;
      await db.run(async ctx => {
        const { linkedRepo } = (await ctx.db.get(projectId))!;
        await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: newer.commit } });
      });
      await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, designId: design }));
      await page.addScriptTag({ content: js });
      await sizeOf(title, edit);
      await button("Keep").click();
      await button("Open it again").click();
      await button("Run & share newer code").click();
      await frame.getByText(newer.text).waitFor({ timeout: 160_000 });
      await sizeOf(title, edit);
      assert.deepEqual(builds, [file, file, file]);
      await shot("reopened");
    }
    assert.deepEqual(errors, []);
    console.log("PASS", name, "opened, selected,", size, "→", edit, "px live and rebuilt, exact patch in", path, look.loaded);
    return { name, look, rendered, edit, path, lines: draft.change.lines, diff: draft.change.diff };
  } catch (error) {
    await shot("failed").catch(() => undefined);
    console.error(name, errors);
    throw error;
  } finally { await page.close(); }
}
