/** A real Workshop and owner HTTP client, with GitHub and sandbox transport replaced locally. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Browser, Locator } from "playwright";
import { applyEdits, CloudError } from "../../lib/cloud/edits";
import { editorInput } from "../../lib/cloud/runner/editor-plan";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { editorPath } from "../../lib/editor/cloud/link";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { component } from "../../lib/editor/component";
import { DesignError } from "../../lib/editor/session";
import { buildCaptureReferences } from "../../lib/repo/setup-steps";
import { checkImportExpiry, importProject } from "./journey-import";
import { checkPatch } from "./journey-patch";
import { launchBrowser, selectInArtboard } from "./browser";
import { editScreen } from "./journey-canvas";
import { apps, checkout, type ScreenCase } from "./journey-apps";
import { expectSize, origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild } from "./test-build";

const fixture: ScreenCase = {
  repo: "studio/checkout", commit: "a".repeat(40), route: "/", file: "src/Checkout.jsx",
  selector: "h1", text: "Spring sencha",
};
const fixtureFiles = () => Object.fromEntries(["package.json", "package-lock.json", "index.html", "src/main.jsx", "src/Checkout.jsx"]
  .map(file => [file, readFileSync("scripts/cloud/runner/vite/" + file)]));
const twice = (button: Locator) => button.evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click(); });
const deadline = { timeout: 175_000 };

async function journey(browser: Browser, app: ScreenCase) {
  const { repo, commit, root = "", route, file, selector, text } = app;
  const files = app === fixture ? fixtureFiles() : await checkout(app);
  const { plan } = editorInput(files, root, []);
  const { framework } = plan;
  assert(framework === "vite" || framework === "next");
  const path = root ? root + "/" + file : file;
  let head = { files, commit };
  let builds = 0, keeps = 0;
  const faults = app === fixture;
  let disconnected = faults, expired = faults, lostPage = faults, lostKeep = faults;
  let unavailable = false;
  const stalled = Promise.withResolvers<void>();
  const build: WorkshopServices["build"] = input => {
    builds++;
    return testBuild(input, plan.workspaces, /unrelated-sibling/, { framework, measure() {} });
  };
  const { resync, auth, project, projectId, items, slug } = await importProject(app, files, async () => {
    if (!route) return [];
    // The import captures a local render instead of visiting the public site.
    const copy = await build({ repo, commit, rootPath: root, files, wanted: { file, name: "default" } });
    const shot = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      // Like the real editor, commit a top-level site before creating an
      // opaque srcdoc frame. Chrome can abort in SiteInstance on about:blank.
      const captureUrl = origin + "/capture";
      await shot.route("**/*", req => req.request().url() === captureUrl
        ? req.fulfill({ contentType: "text/html", body: '<!doctype html><iframe width="1420" height="880" sandbox="allow-scripts"></iframe>' })
        : req.abort());
      await shot.goto(captureUrl);
      await shot.locator("iframe").evaluate((el, html) => { (el as HTMLIFrameElement).srcdoc = html; }, copy.html);
      await shot.frameLocator("iframe").locator(selector).waitFor({ timeout: 12_000 });
      const jpeg = await shot.screenshot({ type: "jpeg", quality: 60 });
      return buildCaptureReferences([{ path: route, imageUrl: "data:image/jpeg;base64," + jpeg.toString("base64"),
        width: 1440, height: 900 }], "https://fixture.invalid");
    } finally { await shot.close(); }
  });
  const store = cloudStore(auth as never, project);
  const services: WorkshopServices = {
    role: "owner", origin, store, head: async () => head.commit,
    source: async () => {
      if (unavailable) throw new CloudError("GitHub is unavailable. Try again.", 503);
      return head.files;
    },
    build: async input => {
      if (expired && builds === 1) {
        expired = false;
        await stalled.promise;
        throw new CloudError("The sandbox expired. Try again.", 503);
      }
      return build(input);
    },
  };
  const bundle = await ownerPage(true, true);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let offline = false;
  async function tab() {
    const page = await context.newPage();
    const ui = await serveOwner(page, bundle, async () => assert.fail("Expected HTTP"));
    await page.route(origin + "/api/cloud/editor", async request => {
      const body = hostedRequest.parse(request.request().postDataJSON());
      if (body.action === "build" && disconnected) { disconnected = false; return request.abort(); }
      if (offline && body.action === "sync") return request.abort();
      if (body.action === "page" && lostPage) { lostPage = false; return request.abort(); }
      if (body.action === "keep") keeps++;
      try {
        const json = await hostedSession(services, body);
        if (body.action === "keep" && lostKeep) { lostKeep = false; return request.abort(); }
        return request.fulfill({ json });
      } catch (error) {
        if (!(error instanceof DesignError || error instanceof CloudError)) throw error;
        return request.fulfill({ status: error.status, json: { error: error.message } });
      }
    });
    const frame = page.frameLocator(".object iframe");
    return { page, ...ui, frame, title: frame.locator(selector) };
  }

  const first = await tab();
  try {
    if (route) {
      const [screen] = await store.screens();
      assert.equal(screen.route, route);
      assert(screen.image === items[0].imageUrl, "The imported screen lost its picture");
      await editScreen(first.page, projectId, items[0], slug);
    } else await first.page.goto(origin + editorPath(projectId, { file, name: "default" }));
    if (faults) {
      await first.page.getByText(/Connection lost/).waitFor();
      await first.button("Try again").click();
    }
    await first.button(route ? "Open my app" : "Open").click();
    if (faults) {
      await first.page.getByText("Opening Home…").waitFor();
      stalled.resolve();
      await first.page.getByText(/preview expired.*Try again/i).waitFor();
      await first.button("Try again").click();
    }
    await first.page.locator(".object iframe, [role=alert]").first().waitFor(deadline);
    await first.title.waitFor();
    const url = first.page.url();
    const design = new URL(url).searchParams.get("designId")!;
    const record = async () => (await store.read(design))!;
    const part = await first.title.getAttribute("data-studio-part");
    assert(part && part.startsWith(file + "#"));
    assert.equal((await first.title.innerText()).trim().replace(/\s+/g, " "), text);
    if (app.layout) await first.frame.locator(app.layout).waitFor();
    const size = await first.title.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.notEqual(size, 43);
    await first.page.waitForTimeout(500);
    await selectInArtboard(first.page, first.title);
    offline = true;
    await first.field.fill("43");
    await first.field.press("Enter");
    await expectSize(first.title, 43);
    await first.button("Retry saving").waitFor();
    first.check();
    if (faults) {
      const other = await tab();
      await other.page.goto(url);
      await other.button("Retry opening").click();
      await expectSize(other.title, size); // Never steal a live tab’s pending changes.
      await other.page.close();
    }
    await first.page.close();

    offline = false;
    const second = await tab();
    await second.page.goto(url);
    await expectSize(second.title, 43);
    assert.equal(await second.title.getAttribute("data-studio-part"), part);
    const settled = () => second.page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("studio:pending:")));
    await settled();
    assert.deepEqual(await second.page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]
      .filter(key => key.startsWith("studio:unsaved:"))), [], "Acknowledgement removes both the journal and its pointer");
    const edited = await record();
    const doc = component.parse(edited.doc);
    assert.deepEqual(Object.keys(doc.variants[0].edits), [part]);
    assert.deepEqual(doc.variants[0].edits[part].style, { fontSize: 43 });
    assert.equal(edited.revision, 2, "Only one hand edit was saved");
    await second.page.reload();
    await expectSize(second.title, 43);
    await twice(second.button("Keep"));
    if (faults) {
      await second.button("Retry Keep").waitFor(deadline);
      assert.equal(keeps, 1);
      const lost = await store.draft(design);
      assert(lost);
      unavailable = true;
      await second.button("Retry Keep").click();
      await second.page.getByText(/GitHub is unavailable/).waitFor();
      await expectSize(second.title, 43);
      unavailable = false;
      await second.button("Retry Keep").click();
      await second.button("Copy for your coding agent").waitFor();
      assert.equal((await store.draft(design))?.change.id, lost.change.id);
    } else await second.button("Copy for your coding agent").waitFor(deadline);
    assert.equal(keeps, faults ? 3 : 1);
    const draft = (await store.draft(design))!;
    assert.equal(draft.revision, edited.revision);
    assert.deepEqual(draft.change.unresolved, []);
    assert.deepEqual(draft.change.edits.map(edit => edit.path), [path]);
    const after = applyEdits(files, { rootPath: root, paths: [path] }, draft.change.edits);
    checkPatch(path, doc.parts[part].line, files[path], after[path], draft.change.diff);
    const rebuilt = second.page.frameLocator('iframe[title="Built with the change"]').locator(selector);
    await expectSize(rebuilt, 43);
    assert.equal(await rebuilt.getAttribute("data-studio-part"), part);
    assert.equal(builds, route ? 3 : 2);
    console.log("Kept", repo, size, "→ 43", draft.change.lines);
    await second.button("Keep editing").click();

    // Hosted Keep only makes a patch. Simulate a separate source change and sync.
    const tip = "b".repeat(40);
    head = { files: { ...files, [path]: Buffer.concat([files[path], Buffer.from("\n// unrelated update\n")]) }, commit: tip };
    await resync(head.files, tip);
    assert.notDeepEqual(after[path], files[path]);
    assert.equal(draft.change.lines.length, 1, "The patch must touch only the selected source line");
    await second.page.reload();
    await expectSize(second.title, 43);
    await second.button("Keep").click();
    await second.button("Open it again").click();
    await second.page.locator(".object iframe").waitFor(deadline);
    await second.page.waitForFunction(() => !document.body.innerText.includes("Opening the code again"), undefined, deadline);
    await expectSize(second.title, 43);
    assert.equal(component.parse((await record()).doc).source.commit, tip);
    assert.equal(await second.title.getAttribute("data-studio-part"), part);
    const beforeUndo = await record();
    // A whole page keeps this in its menu, and a part of one has it in the first row.
    const menu = second.page.getByRole("button", { name: /, page menu$/ });
    if (await menu.count()) await menu.click();
    await twice(second.button("Undo all"));
    await expectSize(second.title, size);
    await settled();
    await second.page.reload();
    await expectSize(second.title, size);
    assert.equal((await record()).revision, beforeUndo.revision + 1);
    assert.deepEqual(component.parse((await record()).doc).variants[0].edits, {});
    second.check();
    console.log("PASS", repo, "edit, offline close, restore, reload, Keep, changed code, reopen and undo");
  } catch (error) {
    for (const page of context.pages()) console.error((await page.locator("body").innerText()).slice(0, 750));
    throw error;
  } finally { stalled.resolve(); await context.close(); }
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  const names = process.argv.slice(2);
  if (!names.length) await checkImportExpiry(fixture, fixtureFiles());
  await buildEditorRunner(process.cwd());
  const browser = await launchBrowser();
  const cases = names.length ? apps.filter(app => names.includes("--apps") || names.includes(app.repo.split("/")[1])) : [fixture];
  assert(cases.length && names.every(name => name === "--apps" || cases.some(app => app.repo.endsWith("/" + name))), "Unknown journey app");
  try {
    for (const app of cases) {
      console.log("Testing", app.repo);
      try { await journey(browser, app); } catch (error) { console.error(app.repo, error); process.exitCode = 1; }
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
