/** Where a card on Home leads: the page of the app that they left, in this browser or another one. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { testStore } from "../cloud/test-store";
import { homeFixture, origin } from "./home-fixture";

const DAY = 86_400_000;
const commit = "a".repeat(40);

test("Home hears where each app was left, and only from this person's own work on that app", async () => {
  const { db, auth, projectId, ownerId, otherId } = await testStore(commit);
  const add = (at: number, more: Partial<NonNullable<Doc<"editorDesigns">["component"]>>) => db.run(ctx =>
    ctx.db.insert("editorDesigns", { projectId, designId: String(at), kind: "component", revision: 1, selection: null, updatedAt: at, component: {
      ownerId, repoKey: "test/flora", baseSha: commit, rootPath: "", installationId: 17, repoId: 20, branch: "main", page: "page", name: "default", file: "app/page.tsx", ...more,
    } }));
  const asked = () => auth.query(api.editorDesigns.lastWork, {});
  assert.deepEqual(await asked(), [], "Nothing was opened yet");
  await add(10, { file: "app/cart/page.tsx", edited: true });
  await add(20, { file: "app/orders/page.tsx", edited: true, activeEdited: false });
  assert.deepEqual(await asked(), [{ projectId, page: { route: "/orders", at: 20 }, editedAt: 10 }], "Opening a page is later than the last change");
  await add(30, { file: "components/Price.tsx", name: "Price", edited: true });
  assert.deepEqual(await asked(), [{ projectId, page: { route: "/orders", at: 20 }, editedAt: 30 }], "A part has no page of its own to go back to");
  await add(40, { ownerId: otherId, edited: true });
  await add(50, { repoKey: "test/other", repoId: 21, edited: true });
  await add(60, { rootPath: "admin", edited: true });
  assert.deepEqual(await asked(), [{ projectId, page: { route: "/orders", at: 20 }, editedAt: 30 }]);
  assert.deepEqual(await db.withIdentity({ subject: otherId }).query(api.editorDesigns.lastWork, {}), []);
  assert.deepEqual(await db.query(api.editorDesigns.lastWork, {}), []);
  await add(70, { file: "src/App.tsx", route: "/", app: true, edited: true, pages: [{ at: "/team", parts: ["title"], edited: false }, { at: "/cart", parts: ["price"], edited: true }] });
  assert.deepEqual((await asked())[0].page, { route: "/cart", at: 70 }, "One design draws the whole app, and the last change shows on this page");
  // What somebody sees in a chat or in another app is about one project. It says nothing of the rest of the account.
  const sessionId = await db.run(async ctx => {
    const sessionId = await ctx.db.insert("authSessions", { userId: ownerId, expirationTime: Date.now() + DAY });
    await ctx.db.insert("embedSessionScopes", { sessionId, userId: ownerId, projectId, hostKind: "mcp-app", createdAt: 1, expiresAt: Date.now() + DAY });
    return sessionId;
  });
  assert.deepEqual(await db.withIdentity({ subject: ownerId + "|" + sessionId }).query(api.editorDesigns.lastWork, {}), []);
});

const drawing = (color: string) => `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900"><rect width="1440" height="900" fill="${color}"/></svg>`;
const home = drawing("teal"), cart = drawing("plum"), cover = drawing("gold");
const ago = (days: number) => Date.now() - days * DAY - 60_000;
const app = (more: object = {}) => ({
  _id: "cloud", ownerId: "owner", name: "Tea", slug: "studio", cloudEligible: true, createdAt: ago(9),
  linkedRepo: { source: "github", fullName: "flora/tea-shop", lastSyncedRef: commit }, ...more,
  preview: { rects: [], screenCount: 2, frameCount: 0, refCount: 0, coverImageUrl: cover, pages: [{ route: "/", image: home }, { route: "/cart", image: cart }] },
});

test("a card on Home opens the app on the page they left", async suite => {
  const fixture = await homeFixture(suite);
  const open = async (show: object) => {
    const page = (await fixture()).home;
    suite.after(() => page.context().close());
    await page.addInitScript("globalThis.__name = f => f");
    await page.evaluate(more => (window as never as { show(more: object): void }).show({ home: { editorEnabled: true }, ...more }), show);
    const card = page.getByRole("listitem");
    const main = card.locator("[data-open]");
    return { page, card, main, link: async (n = 0) => {
      const url = new URL((await main.nth(n).getAttribute("href"))!, origin);
      return [url.pathname, url.searchParams.get("project"), ...["projectId", "canvas", "route", "screen"].map(it => new URLSearchParams(url.searchParams.get("edit") ?? "").get(it))];
    }, picture: () => card.locator("img").getAttribute("src"), pushed: () => page.evaluate("window.pushed") as Promise<string[]> };
  };
  const leads = (route: string) => ["/canvas", "studio", "cloud", "studio", route, route];

  await suite.test("their newest work says which page that is, also in a browser that never saw the app", async () => {
    const it = await open({ projects: [app()], work: [{ projectId: "cloud", page: { route: "/cart", at: ago(3) }, editedAt: ago(3) }] });
    await it.page.getByRole("link", { name: "Open Tea, Cart", exact: true }).waitFor();
    assert.deepEqual(await it.link(), leads("/cart"));
    assert.equal(await it.picture(), cart, "The card shows the page that it opens");
    assert.match(await it.card.innerText(), /Cart · Edited 3 days ago, not in your code or this picture yet/);
    assert.equal(await it.page.getByRole("link", { name: "Canvas, Tea" }).getAttribute("href"), "/canvas?project=studio");
  });

  await suite.test("the page that was open later wins", async () => {
    const it = await open({ projects: [app()], work: [] });
    await it.main.waitFor();
    assert.deepEqual(await it.link(), leads("/"), "An app that was never opened starts at its home page");
    assert.equal(await it.picture(), home);
    assert.match(await it.card.innerText(), /Added 9 days ago/);
    await it.page.evaluate(at => localStorage.setItem("studio-os:opened:cloud", JSON.stringify({ route: "/cart", at })), ago(2));
    await it.page.evaluate("dispatchEvent(new Event('storage'))");
    await it.page.getByRole("link", { name: "Open Tea, Cart", exact: true }).waitFor();
    assert.match(await it.card.innerText(), /Cart · Opened 2 days ago/);
    const elsewhere = (days: number) => it.page.evaluate(work => (window as never as { show(more: object): void }).show({ work }),
      [{ projectId: "cloud", page: { route: "/orders", at: ago(days) } }]);
    await elsewhere(5);
    assert.deepEqual(await it.link(), leads("/cart"), "Older work in another browser doesn't move this one");
    await elsewhere(1);
    await it.page.getByRole("link", { name: "Open Tea, Orders", exact: true }).waitFor();
    assert.deepEqual(await it.link(), leads("/orders"));
  });

  await suite.test("a press leads on with the same picture, and a picture of another page promises nothing", async () => {
    for (const [route, title, face, next] of [["/cart", "Cart", cart, cart], ["/orders", "Orders", cover, undefined]] as const) {
      const it = await open({ projects: [app()], work: [{ projectId: "cloud", page: { route, at: ago(1) } }] });
      await it.main.waitFor();
      assert.equal(await it.picture(), face);
      await it.main.click();
      const window = it.page.locator("main").filter({ hasText: `Opening ${title}…` });
      await window.waitFor();
      assert.equal(await window.locator("img").count() ? await window.locator("img").getAttribute("src") : undefined, next);
      assert.match(await window.innerText(), /Tea/, "A browser that never saw the app still knows its name");
      await it.page.waitForFunction("window.pushed.length === 1");
      assert.deepEqual(await it.pushed(), [await it.main.getAttribute("href")]);
      assert.equal(await it.main.evaluate(link => !!link.closest("[inert]")), true, "A second press can't start it twice");
    }
  });

  await suite.test("a press with a key held is the browser's own", async () => {
    const it = await open({ projects: [app()], work: [] });
    const tab = it.page.context().waitForEvent("page");
    await it.main.click({ modifiers: ["ControlOrMeta"] });
    await (await tab).close();
    assert.deepEqual(await it.pushed(), []);
    assert.equal(await it.page.getByText("Opening Home…").count(), 0);
  });

  await suite.test("the last one they used comes first and large, and a search makes them all alike", async () => {
    const other = { ...app({ _id: "cake", slug: "cake", name: "Cake", createdAt: ago(1) }) };
    const plain = { _id: "plain", ownerId: "owner", name: "Moods", slug: "moods", createdAt: ago(4), preview: { rects: [], screenCount: 0, frameCount: 3, refCount: 1 } };
    const it = await open({ projects: [app(), plain, other], work: [] });
    const search = it.page.getByRole("textbox", { name: "Search projects" });
    const names = async () => (await it.card.locator("h2").allInnerTexts()).join(" ");
    await it.main.first().waitFor();
    assert.equal(await names(), "Cake Moods Tea");
    await it.page.evaluate(work => (window as never as { show(more: object): void }).show({ work }), [{ projectId: "cloud", page: { route: "/", at: Date.now() } }]);
    await it.page.waitForFunction(() => document.querySelector("li h2")?.textContent === "Tea");
    assert.equal(await names(), "Tea Cake Moods");
    const widths = async () => (await it.card.locator("h2").evaluateAll(all => all.map(name => name.closest("li")!.firstElementChild!.clientWidth)));
    assert.equal(Math.max(...await widths()), (await widths())[0]);
    assert.equal(await it.page.getByRole("link", { name: "Open Tea", exact: true }).innerText(), "Open");
    assert.deepEqual(await it.link(2), ["/canvas", "moods", null, null, null, null], "A project without an app opens its canvas");
    assert.match(await it.card.nth(2).innerText(), /Created 4 days ago · 3 frames · 1 reference/);
    assert.equal(await it.page.getByRole("link", { name: "Canvas, Moods" }).count(), 0);
    assert.equal(await search.count(), 0, "Three projects are all in sight");
    await it.page.evaluate(more => (window as never as { show(more: object): void }).show({ projects: more }),
      [app(), plain, other, { ...plain, _id: "more", slug: "more", name: "More" }]);
    await search.fill("tea-shop");
    await it.page.waitForFunction(() => document.querySelectorAll("li h2").length === 2);
    assert.equal(await it.card.getByText("Open", { exact: true }).and(it.page.getByRole("link")).count(), 0);
    await search.press("Enter");
    await it.page.getByText("Opening Home…").waitFor();
    await it.page.waitForFunction("window.pushed.length === 1");
    assert.deepEqual(await it.pushed(), [await it.main.first().getAttribute("href")]);
  });

  await suite.test("a picture that doesn't load gives way to the app's own wave", async () => {
    const it = await open({ projects: [app()], work: [] });
    await it.main.waitFor();
    const picture = it.card.locator("img");
    await picture.evaluate(image => (image as HTMLImageElement).decode());
    await picture.dispatchEvent("error");
    await picture.waitFor({ state: "detached" });
    assert.equal(await it.card.locator("svg path").count() > 30, true);
  });

  await suite.test("without the editor, a card opens the canvas as before", async () => {
    const it = await open({ home: {}, projects: [app()], work: undefined });
    await it.main.waitFor();
    assert.deepEqual(await it.link(), ["/canvas", "studio", null, null, null, null]);
    assert.equal(await it.picture(), cover);
    assert.match(await it.card.innerText(), /flora\/tea-shop\s+Created 9 days ago · 2 pages/);
  });
});
