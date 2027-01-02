/** A big app's page in the editor. It opens with the code it needs first, and gets the rest as the app asks for it.
 * Real Vite builds, sealed page, editor and Convex functions. Identity, GitHub and the owner's machine are simulated. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Browser } from "playwright";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import type { EditorDoc } from "../../lib/editor/document";
import { serveFiles, testStore } from "../cloud/test-store";
import { evidence, launchBrowser, selectInArtboard } from "./browser";
import { entry, files, laterApp, laterTitle } from "./later-app";
import { expectSize, origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";

const commit = "a".repeat(40);
const { build, remove } = laterApp();
const site = ownerPage(true).then(({ html, ...rest }) => ({ ...rest, html: html + `<style>
  /* The few utilities the page picture is placed with. */
  .absolute{position:absolute}.left-0{left:0}.top-0{top:0}.inset-0{inset:0}.origin-top-left{transform-origin:top left}.border-0{border:0}
  [data-testid=saved-screen][data-drawn]{opacity:1}</style>` }));
let browser: Promise<Browser> | undefined;
after(async () => {
  await (await browser)?.close();
  remove();
});

type Body = { action: string; later?: string[]; about?: string[]; steps?: unknown[] };
async function studio(wanted = entry) {
  const { db, auth, project, projectId } = await testStore(commit, "test/tea-shop");
  serveFiles(db);
  const owner = cloudStore(auth as never, project);
  const services: WorkshopServices = { store: owner, origin, role: "owner", head: async () => commit, source: async () => files, build };
  const send = (body: object) => hostedSession(services, hostedRequest.parse({ projectId, ...body }));
  const { key } = await send({ action: "catalog" }) as Catalog;
  const { designId } = await send({ action: "build", entry: wanted, runs: key }) as { designId: string };
  const page = await (await (browser ??= launchBrowser())).newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const asked: string[] = [];
  const wire: { answer?: (body: Body) => unknown } = {};
  const ui = await serveOwner(page, await site, async body => {
    const answer = await wire.answer?.(body as Body);
    if (answer !== undefined) return answer;
    asked.push(...(body as Body).later ?? []);
    return send(body);
  });
  const app = page.frameLocator(".object iframe");
  return {
    page, app, asked, wire, designId, owner, ...ui,
    settings: app.getByRole("heading", { name: "Delivery settings" }),
    visit: (params: Record<string, string> = { designId }) => page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, ...params })),
    async resize(size: number) {
      await selectInArtboard(page, app.getByRole("heading", { name: "Delivery settings" }));
      await ui.field.fill(String(size));
      await page.keyboard.press("Enter");
    },
    /** What Studio holds for the heading that came later. */
    async saved(size: number | undefined) {
      const edit = async () => ((await owner.read(designId))!.doc as unknown as EditorDoc).variants[0].edits[laterTitle]?.style?.fontSize;
      for (let i = 0; i < 100 && await edit() !== size; i++) await page.waitForTimeout(50);
      assert.equal(await edit(), size);
    },
    shot: (name: string) => evidence ? page.screenshot({ path: join(evidence, name + ".png") }) : undefined,
  };
}

test("the page opens with what it needs first, and the rest can be edited as soon as the app shows it", async () => {
  const { page, app, asked, settings, designId, owner, button, visit, resize, saved, shot, check } = await studio();
  const first = (await owner.read(designId))!.doc as unknown as EditorDoc;
  assert(Object.hasOwn(first.parts, "src/App.jsx#App.h1.1") && !Object.hasOwn(first.parts, laterTitle));
  await visit();
  await settings.waitFor();
  await app.getByRole("heading", { name: "Ask about your order" }).waitFor();
  assert.equal(new Set(asked).size, asked.length, "Each piece is asked for once");
  assert.equal(asked.length, 2, "Nobody opened the orders yet");
  await page.locator("header").getByText("Home", { exact: true }).waitFor();
  assert.equal(await app.locator("html").evaluate(() => innerWidth), 1440, "An app's own page is as wide as a laptop");
  await shot("later-page");

  await button("Layers (L)").click();
  await page.getByRole("treeitem", { name: "Settings", exact: true, expanded: false }).click();
  await page.getByRole("treeitem", { name: "“Delivery settings”" }).waitFor();
  await resize(30);
  await expectSize(settings, 30);
  await saved(30);
  await button("Undo (⌘Z)").click();
  await expectSize(settings, 24);
  await button("Redo (⇧⌘Z)").click();
  await expectSize(settings, 30);
  await saved(30);

  await page.reload();
  await settings.waitFor();
  await expectSize(settings, 30);
  await button("Keep").click();
  await button("Copy for your coding agent").waitFor();
  const built = page.frameLocator('iframe[title="Built with the change"]');
  await expectSize(built.getByRole("heading", { name: "Delivery settings" }), 30);
  await built.getByRole("heading", { name: "Ask about your order" }).waitFor();
  const { change } = (await owner.draft(designId))!;
  assert.match(change.diff, /src\/Settings\.jsx[\s\S]*-.*fontSize: 24[\s\S]*\+.*fontSize: 30/);
  await page.getByText("Built and compared with what you made.", { exact: false }).waitFor();
  await shot("later-page-kept");

  // The picker shows the page as it was left, without the editor around it.
  await visit({});
  const picture = page.frameLocator('iframe[title="Your saved edits"]').frameLocator("iframe");
  await expectSize(picture.getByRole("heading", { name: "Delivery settings" }), 30);
  await shot("later-page-picture");
  check();
});

test("an edit to a part that came later is back after a reload, even when Studio never got it", async () => {
  const { page, settings, wire, visit, resize, saved, check } = await studio();
  await visit();
  await settings.waitFor();
  wire.answer = ({ action }) => { if (action === "sync") throw new Error("offline"); };
  await resize(30);
  await page.getByText("Not saved yet").waitFor();
  await saved(undefined);
  // Without that answer the edit would be lost on a page it still fits, so nothing opens until it's there.
  wire.answer = ({ action, about }) => { if (action === "sync" || about) throw new Error("offline"); };
  await page.reload({ waitUntil: "commit" });
  await page.getByRole("heading", { name: "Couldn’t open this design" }).waitFor();
  wire.answer = undefined;
  await page.getByRole("button", { name: "Retry opening" }).click();
  await settings.waitFor();
  await expectSize(settings, 30);
  await saved(30);
  assert.equal(await page.getByText("no longer fit").count(), 0);
  check();
});

test("the keyboard can't reach the editor until its page is there to see", async () => {
  const { page, settings, wire, visit, check } = await studio();
  let send = () => {};
  const slow = new Promise<void>(done => { send = done; });
  wire.answer = async ({ later }) => { if (later) await slow; };
  await visit();
  await page.locator(".object iframe").waitFor({ state: "attached" });
  await page.getByText("Opening your page…").waitFor();
  const reached = async () => {
    const places = new Set<string>();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      places.add(await page.evaluate(() => document.activeElement?.closest("[data-component-editor]") ? "editor" : document.activeElement!.textContent!.trim()));
    }
    return places;
  };
  const covered = await reached();
  assert(covered.has("Back to project") && !covered.has("editor"), [...covered].join(", "));
  send();
  await settings.waitFor();
  await page.getByText("Opening your page…").waitFor({ state: "hidden" });
  assert((await reached()).has("editor"));
  check();
});

test("the cover stays until there is something to see, and nothing moves after it", async () => {
  const { page, app, visit, check } = await studio({ file: "src/Delivery.jsx", name: "default" });
  await page.addInitScript(`
    window.places = [];
    requestAnimationFrame(function look() {
      const it = document.querySelector("main[data-done]") && document.querySelector(".object iframe")?.getBoundingClientRect();
      if (it) places.push([it.x, it.y, it.width, it.height].map(Math.round).join(" "));
      requestAnimationFrame(look);
    });
  `);
  await visit();
  await app.getByRole("heading", { name: "Next delivery on Tuesday" }).waitFor();
  await page.getByText("Opening your page…").waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  assert.equal(new Set(await page.evaluate<string[]>("places")).size, 1);
  check();
});

test("the page says when more code is on its way and when it isn't coming", async () => {
  const { page, app, settings, wire, button, visit, shot, check } = await studio();
  const all = app.getByRole("button", { name: "Show every order" }), last = app.getByText("Order 820", { exact: true });
  await visit();
  await settings.waitFor();
  await app.getByRole("heading", { name: "Ask about your order" }).waitFor();
  await button("Use the app (I)").click();
  wire.answer = ({ later }) => later && { code: [], missing: later };
  await selectInArtboard(page, all);
  await page.getByRole("alert").getByText("Studio couldn’t load part of this page.").waitFor();
  assert(await app.getByText("Loading orders").isVisible() && await settings.isVisible());
  await shot("later-page-missing");

  let send = () => {};
  const slow = new Promise<void>(done => { send = done; });
  wire.answer = async ({ later }) => { if (later) await slow; };
  await button("Retry preview").click();
  await app.getByText("Loading settings").waitFor();
  const waiting = page.getByRole("status").getByText("Loading more of your app…");
  await waiting.waitFor();
  await shot("later-page-waiting");
  send();
  await settings.waitFor();
  await waiting.waitFor({ state: "detached" });
  await selectInArtboard(page, all);
  await last.waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  check();
});
