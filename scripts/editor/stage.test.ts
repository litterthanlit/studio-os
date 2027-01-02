/** A whole page fills Studio's window, and the app's other pages stand beside it.
 * Real Vite builds, sealed page, editor and Convex functions. Identity, GitHub, the page pictures and the owner's machine are simulated. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { Browser } from "playwright";
import { CANVAS_PAGES, type CanvasPages } from "../../app/cloud/editor/CanvasBridge";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import type { EditorDoc } from "../../lib/editor/document";
import { serveFiles, testStore } from "../cloud/test-store";
import { launchBrowser, selectInArtboard } from "./browser";
import { laterApp } from "./later-app";
import { expectSize, origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";

const commit = "a".repeat(40);
const fixture = (path: string) => readFileSync("scripts/cloud/runner/vite/" + path, "utf8");
const code = (files: Record<string, string>) => Object.fromEntries(Object.entries({
  "package.json": fixture("package.json"), "package-lock.json": fixture("package-lock.json"), "index.html": fixture("index.html"), ...files,
}).map(([path, text]) => [path, Buffer.from(text)]));
const screen = (title: string, more = "") => `(
    <main style={{ fontFamily: "system-ui" }}>
      <h2 style={{ margin: 0, padding: 24, fontSize: 20 }}>Tea shop</h2>
      <h1 style={{ margin: 24, fontSize: 48 }}>${title}</h1>${more}
      <div style={{ height: 3000 }} />
      <p style={{ margin: 24 }}>Open until six</p>
    </main>
  )`;
/** It draws each of its addresses itself. */
const routed = code({
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);
`,
  "src/Badge.jsx": "export function Badge() { return <span style={{ padding: 8, fontSize: 14 }}>New this week</span>; }\n",
  "src/App.jsx": `import { Badge } from "./Badge";
const titles = { "/": "Fresh tea every week", "/orders": "Your orders" };
export default function App() {
  return ${screen("{titles[location.pathname] ?? \"No such page\"}", `
      <Badge />
      {location.pathname === "/orders" && <h3 style={{ margin: 24, fontSize: 16 }}>Delivered on Friday</h3>}`)};
}
`,
});
/** Its own buttons lead from page to page, as a router does. One address only leads to another. */
const moving = code({
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);
`,
  "src/App.jsx": `import { useEffect, useState } from "react";
export default function App() {
  const [path, go] = useState(location.pathname);
  useEffect(() => { if (path === "/") { history.replaceState(null, "", "/today"); go("/today"); } }, [path]);
  return (
    <main style={{ fontFamily: "system-ui" }}>
      {path === "/orders" ? <h1 style={{ margin: 24, fontSize: 48 }}>Your orders</h1> : <h1 style={{ margin: 24, fontSize: 48 }}>Fresh tea every week</h1>}
      <button style={{ margin: 24 }} onClick={() => { history.pushState(null, "", "/orders"); go("/orders"); }}>See your orders</button>
    </main>
  );
}
`,
});
/** Nobody has a picture of this one. Its links say which pages it has. */
const linked = code({
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);
`,
  "src/App.jsx": `const titles = { "/": "Fresh tea every week", "/team": "Who makes it" };
export default function App() {
  return (
    <>
      <nav><a href="/">Tea shop</a> <a href="/orders">Orders</a> <a href="/team#top">Team</a> <a href="https://else.invalid/map">Map</a> <a href="/login">Sign in</a></nav>
      <main style={{ minHeight: 1200 }}>
        <h1>{titles[location.pathname] ?? "No such page"}</h1>
        <a href="/teas/green">Green</a> <a href="/teas/black">Black</a>
      </main>
      <footer><a href="/orders">Orders</a> <a href="/shops">Shops</a></footer>
    </>
  );
}
`,
});
/** Its entry file holds the router, which Studio starts at Home. So each other page is a design of its own. */
const split = code({
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
import { BrowserRouter } from "./router";
createRoot(document.getElementById("root")).render(<BrowserRouter><App /></BrowserRouter>);
`,
  "src/router.jsx": "export function BrowserRouter({ children }) { return children; }\n",
  "src/App.jsx": `export default function App() {\n  return ${screen("Fresh tea every week")};\n}\n`,
  "src/pages/orders.jsx": `export default function Orders() {\n  return ${screen("Your orders")};\n}\n`,
});
const home = { file: "src/App.jsx", name: "default" };
const picture = "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='1440' height='900'><rect width='1440' height='900' fill='tan'/></svg>");

const { build, remove } = laterApp();
/** Studio's own font. The names and buttons in its top row are as wide as they are because of it. */
const font = readFileSync("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2").toString("base64");
const site = ownerPage(true).then(({ html, ...rest }) => ({ ...rest, html: html +
  `<style>@font-face { font-family: GeistSans; font-weight: 100 900; src: url(data:font/woff2;base64,${font}) format("woff2") }</style>` }));
let browser: Promise<Browser> | undefined;
after(async () => {
  await (await browser)?.close();
  remove();
});

async function studio({ files = routed, routes = ["/", "/orders", "/gone"], entry = home } = {}) {
  const { db, auth, project, projectId } = await testStore(commit, "test/tea-shop");
  serveFiles(db);
  const owner = cloudStore(auth as never, project), built: string[] = [];
  const services: WorkshopServices = { store: owner, origin, role: "owner", head: async () => commit, source: async () => files,
    build: async input => { built.push(input.wanted.file); return build(input); } };
  const send = (body: object) => hostedSession(services, hostedRequest.parse({ projectId, ...body }));
  const { key } = await send({ action: "catalog" }) as Catalog;
  const { designId } = await send({ action: "build", entry, runs: key }) as { designId: string };
  const page = await (await (browser ??= launchBrowser())).newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const wire: { answer?: (action: string) => unknown } = {};
  const ui = await serveOwner(page, await site, async body => {
    const { action } = body as { action: string };
    await wire.answer?.(action);
    return action === "screens" ? { screens: routes.map(route => ({ route, image: picture })) } : send(body);
  });
  const app = page.frameLocator(".object iframe");
  const heading = (name: string) => app.getByRole("heading", { name });
  const pages = page.getByRole("navigation", { name: "Pages" });
  const box = async (it = page.locator(".object iframe")) => {
    const { x, y, width, height } = (await it.boundingBox())!;
    return [x, y, x + width, y + height].map(Math.round);
  };
  return {
    page, app, wire, built, designId, projectId, owner, pages, heading, box, ...ui,
    link: (name: string) => pages.getByRole("link", { name }),
    visit: async (params: Record<string, string> = { designId, route: "/" }) => {
      await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, ...params }));
      await app.locator("h1, span").first().waitFor();
      await page.locator("main[data-done]").waitFor({ state: "attached" });
    },
    at: () => Object.fromEntries(new URL(page.url()).searchParams),
    async resize(size: number, part = heading("Tea shop")) {
      await selectInArtboard(page, part);
      await ui.field.fill(String(size));
      await page.keyboard.press("Enter");
      await expectSize(part, size);
    },
    /** The size that Studio holds for the name of the shop, in this design. */
    async saved(id = designId) {
      const edits = ((await owner.read(id))!.doc as unknown as EditorDoc).variants[0].edits;
      return Object.values(edits)[0]?.style?.fontSize;
    },
    until: async (what: string, read: () => Promise<unknown>, expected: unknown) => {
      for (let i = 0; i < 100 && JSON.stringify(await read()) !== JSON.stringify(expected); i++) await page.waitForTimeout(50);
      assert.deepEqual(await read(), expected, what);
    },
  };
}

test("a page opens in the window exactly where its picture was, with and without other pages beside it", async () => {
  for (const routes of [["/", "/orders"], ["/"]]) {
    const { page, pages, visit, until, check } = await studio({ routes });
    await visit();
    for (const [width, height] of [[1440, 900], [1280, 800], [1920, 1080], [1280, 720], [1000, 800], [820, 1180]]) {
      await page.setViewportSize({ width, height });
      const beside = routes.length > 1 && width >= 1180;
      await until("The other pages are beside it", () => pages.isVisible(), beside);
      const window = [20, height <= 750 ? 56 : 64, width - 20 - (beside ? 320 : 0)];
      await until(`the window, the page and its picture at ${width} by ${height}${beside ? " beside other pages" : ""}`, () => page.evaluate(() => {
        // The cover goes when the page is there. Here it comes back to be compared with it.
        const cover = document.querySelector<HTMLElement>("main[data-whole]")!;
        cover.removeAttribute("data-done");
        const boxes = [".window", ".object iframe", "main[data-whole] > div img"].map(it => document.querySelector(it)!.getBoundingClientRect());
        cover.setAttribute("data-done", "true");
        return [...boxes.map(({ left, top, right }) => [left, top, right].map(n => Math.round(n * 10) / 10)), innerHeight - boxes[0].bottom];
      }), [window, window, window, 20]);
    }
    check();
    await page.close();
  }
});

test("long names end before what comes after them, and stay where they are when the page is there", async () => {
  const route = "/customers/account-settings-and-billing-history";
  const { page, projectId, designId, visit, until, check } = await studio({ routes: ["/", route] });
  for (const name of ["The quarterly revenue workspace", "Tea"]) {
    await page.addInitScript(([name, convexProjectId]) => {
      if (window === window.top) localStorage.setItem("studio-os:projects", JSON.stringify([{ id: "shop", name, convexProjectId }]));
    }, [name, projectId]);
    await visit({ designId, route });
    for (const width of [1440, 1280, 1100, 1000, 820]) {
      await page.setViewportSize({ width, height: 800 });
      const names = () => page.evaluate(() => {
        const parts = [".app", ".brand", ".live-dot", "[data-layers-toggle]", innerWidth < 1100 ? ".actions" : ".ways",
          "main[data-whole] strong", "main[data-whole] strong + span", "main[data-whole] strong + span + span"].map(it => document.querySelector(it));
        // The row follows the window a moment later.
        if (parts.includes(null)) return;
        const cover = document.querySelector<HTMLElement>("main[data-whole]")!;
        cover.removeAttribute("data-done");
        const [app, title, dot, layers, next, soon, later, starting] = parts.map(it => it!.getBoundingClientRect());
        cover.setAttribute("data-done", "true");
        const moves = [[app, soon], [title, later]].flatMap(([a, b]) => [a.left - b.left, a.right - b.right]).concat(dot.left - starting.left);
        return { apart: next.left - layers.right >= 12, moved: moves.some(it => Math.abs(it) > 1) && moves };
      });
      await until(`${name} at ${width}`, names, { apart: true, moved: false });
    }
  }
  check();
  await page.close();
});

test("the controls take the place of the other pages, and the page doesn't move for them", async () => {
  const { page, pages, heading, box, visit, until, button, link, check } = await studio();
  await visit();
  const hint = page.getByText("Click anything to change it");
  await hint.waitFor();
  const before = await box(), [left, top, right] = await box(link("Orders"));
  await selectInArtboard(page, heading("Tea shop"));
  await pages.waitFor({ state: "hidden" });
  const controls = page.locator("aside.full-rail");
  const at = await box(controls);
  assert.deepEqual([at[0], at[1], at[2]], [left, top, right]);
  assert(at[3] <= 880, "They end with the window");
  assert.deepEqual(await box(), before);
  assert.equal(await hint.count(), 0, "Someone who has chosen something knows how");
  await button("Close").press("Enter");
  await pages.waitFor();
  assert.equal(await controls.count(), 0);
  assert.deepEqual(await box(), before);
  await until("The keyboard goes on at the layers", () => page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Layers (L)");
  await page.reload();
  await heading("Tea shop").waitFor();
  await page.locator("main[data-done]").waitFor({ state: "attached" });
  assert.equal(await hint.count(), 0);
  check();
  await page.close();
});

test("another page of an app that draws them all opens from the same build, with the edits made so far", async () => {
  const { page, built, heading, pages, link, button, visit, resize, saved, at, until, designId, check } = await studio();
  await visit();
  await resize(30);
  await button("Close").click();
  const entries = await page.evaluate(() => history.length);
  await link("Orders").click();
  await heading("Your orders").waitFor();
  await expectSize(heading("Tea shop"), 30);
  assert.equal(at().route, "/orders");
  assert.equal(at().designId, designId);
  assert.equal(await page.evaluate(() => history.length), entries, "One entry stands for all of them");
  await link("Home").waitFor();
  assert.equal(await link("Orders").count(), 0, "The open page isn't beside itself");
  await until("Studio has the edit", saved, 30);

  await page.reload();
  await heading("Your orders").waitFor();
  await expectSize(heading("Tea shop"), 30);

  await link("Home").press("Enter");
  await heading("Fresh tea every week").waitFor();
  await until("The keyboard goes with the page", () => page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Home, page menu");
  assert.equal(at().route, "/");
  assert.equal(await pages.getByText("Can’t open yet").count(), 0);
  assert.deepEqual(built, [home.file], "One build draws every address");
  check();
  await page.close();
});

test("a change belongs to the pages that show it", async () => {
  const { page, wire, owner, heading, link, button, visit, resize, until, designId, check } = await studio();
  const edited = async () => (await owner.recent())[0].pages;
  const turn = async (to: string, title: string) => {
    await link(to).click();
    await heading(title).waitFor();
  };
  await visit({ designId, route: "/orders" });
  wire.answer = action => action === "sync" ? page.waitForTimeout(1500) : undefined;
  await resize(26, heading("Delivered on Friday"));
  await button("Close").click();
  // Nobody waits for an edit to be saved before they look at another page.
  await turn("Home", "Fresh tea every week");
  await link("Orders").getByText("Edited").waitFor();
  wire.answer = undefined;
  assert.deepEqual(await edited(), ["/orders"], "Only this page has the heading");
  await page.keyboard.press("ControlOrMeta+z");
  await until("Undo counts wherever they are", edited, []);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await until("and so does Redo", edited, ["/orders"]);

  await resize(30);
  await until("The name of the shop is on both, and nobody has looked at the other one yet", edited, ["/", "/orders"]);
  await button("Close").click();
  await turn("Orders", "Your orders");
  await until("The page they see it on comes first", edited, ["/orders", "/"]);
  await link("Home").getByText("Edited").waitFor();

  await page.keyboard.press("ControlOrMeta+z");
  await until("The name is as it was", edited, ["/orders"]);
  await link("All pages and parts").click();
  const orders = page.getByRole("button", { name: /^Orders/ });
  await orders.getByText("Continue editing").waitFor();
  assert.equal(await page.getByRole("button", { name: /^Home/ }).innerText(), "Home\n/");
  await expectSize(orders.frameLocator("iframe").frameLocator("iframe").getByText("Delivered on Friday"), 26);
  check();
  await page.close();
});

test("a change is on the page that the app went to, and a page that only leads to another keeps its name", async () => {
  const { page, app, owner, heading, button, visit, resize, until, designId, check } = await studio({ files: moving });
  const edited = async () => (await owner.recent())[0].pages;
  await visit();
  await resize(40, heading("Fresh tea every week"));
  await until("It opened as Home, and that is the card it came from", edited, ["/"]);
  await page.keyboard.press("ControlOrMeta+z");
  await until("Undo", edited, []);
  await button("Close").click();
  await button("Use the app (I)").click();
  await selectInArtboard(page, app.getByRole("button", { name: "See your orders" }));
  await heading("Your orders").waitFor();
  await button("Edit (E)").click();
  await resize(40, heading("Your orders"));
  await until("They went on to another page inside the app", edited, ["/orders"]);
  assert.equal(designId, (await owner.recent())[0].designId);
  check();
  await page.close();
});

test("an app that nobody has pictures of names its pages, and each keeps its place when its picture comes", async () => {
  const { page, built, pages, link, heading, box, visit, until, check } = await studio({ files: linked, routes: [] });
  await visit();
  const rows = pages.getByRole("listitem").getByRole("link");
  await until("its navigation, then one of each kind", () => rows.allInnerTexts(), ["Orders", "Team", "Teas green", "Shops"]);
  for (const [, top, , bottom] of await Promise.all((await rows.all()).map(box))) assert(bottom - top >= 44, "Large enough for a finger");

  const tell = async (pictures: string[], coming: string[]) => {
    const detail: CanvasPages = { pictures: pictures.map(route => [route, picture]), coming };
    await page.evaluate(([name, detail]) => document.dispatchEvent(new CustomEvent(name, { detail })), [CANVAS_PAGES, detail] as const);
  };
  const places = async () => Promise.all((await rows.all()).map(box));
  await tell([], ["/orders", "/team", "/teas/green"]);
  await until("A picture that is on its way has its place", async () => (await places()).map(([, top, , bottom]) => bottom - top > 100), [true, true, true, false]);
  const before = await places();
  await tell(["/", "/team"], ["/orders", "/teas/green"]);
  await link("Team").locator("img").waitFor();
  assert.deepEqual(await places(), before, "Nothing moves when it comes");
  assert.equal(await link("Orders").locator("img").count(), 0);

  await link("Team").click();
  await heading("Who makes it").waitFor();
  await until("The page they came from is beside it now", () => rows.allInnerTexts(), ["Home", "Orders", "Teas green", "Shops"]);
  assert.deepEqual(built, [home.file]);
  check();
  await page.close();
});

test("a page saved before it could name its pages has the window to itself", async () => {
  const { page, pages, visit, box, until, check } = await studio({ files: linked, routes: [] });
  await page.addInitScript(() => {
    const { postMessage } = MessagePort.prototype;
    MessagePort.prototype.postMessage = function (message, ...rest: []) {
      if (message?.type !== "links") postMessage.call(this, message, ...rest);
    };
  });
  await visit();
  await until("The page is as wide as the window", async () => (await box()).filter((_, i) => i !== 1 && i !== 3), [20, 1420]);
  assert.equal(await pages.count(), 0);
  check();
  await page.close();
});

test("Keep checks a change on the page it was made on", async () => {
  const { page, heading, button, visit, resize, designId, check } = await studio();
  await visit({ designId, route: "/orders" });
  await resize(26, heading("Delivered on Friday"));
  await button("Keep").click();
  await page.getByText("Built and compared with what you made.", { exact: false }).or(page.getByText("It isn’t on screen when this opens", { exact: false })).waitFor();
  await page.getByText("Checking", { exact: false }).first().waitFor({ state: "hidden" });
  assert.equal(await page.getByText("It isn’t on screen when this opens", { exact: false }).count(), 0);
  assert(await page.getByText("Built and compared with what you made.", { exact: false }).isVisible());
  check();
  await page.close();
});

test("a page with a design of its own opens once the edits on this one are saved", async () => {
  const { page, built, wire, heading, pages, link, button, visit, resize, saved, at, until, designId, check } = await studio({ files: split });
  await visit();
  await pages.getByText("Can’t open yet").waitFor();
  assert.equal(await link("Gone").count(), 0, "A page without code leads nowhere");
  wire.answer = action => { if (action === "sync") throw new Error("offline"); };
  await resize(30);
  await button("Close").click();
  await link("Orders").click();
  await page.getByText("Your edits haven’t saved yet. Check your connection and try again.").waitFor();
  assert(await heading("Fresh tea every week").isVisible());
  assert.equal(at().designId, designId);
  assert.equal(await saved(), undefined);

  wire.answer = undefined;
  await link("Orders").click();
  await heading("Your orders").waitFor();
  assert.equal(await saved(), 30);
  await expectSize(heading("Tea shop"), 20);
  const orders = at().designId;
  assert.notEqual(orders, designId);
  assert.deepEqual(built, [home.file, "src/pages/orders.jsx"]);
  await resize(26);
  await button("Close").click();
  await until("Studio has this edit too", () => saved(orders), 26);

  await link("Home").getByText("Edited").waitFor();
  await link("Home").click();
  await heading("Fresh tea every week").waitFor();
  await expectSize(heading("Tea shop"), 30);
  await link("Orders").getByText("Edited").waitFor();
  assert.equal(built.length, 2, "Both are there already");
  check();
  await page.close();
});

test("a page scrolls in its window with the keys it scrolls with in a browser", async () => {
  const { page, box, visit, until, check } = await studio();
  await visit();
  const top = async () => (await box())[1], end = async () => (await box())[3];
  assert.equal(await top(), 64);
  await page.keyboard.press("PageDown");
  await until("almost a window further", top, Math.round(64 - 816 * 0.9));
  await page.keyboard.press("PageUp");
  await until("and back", top, 64);
  await page.keyboard.press("End");
  await until("its end is at the end of the window", end, 880);
  await page.keyboard.press("Home");
  await until("its start", top, 64);
  check();
  await page.close();
});

test("one press on Before keeps the original, and held down it shows for only as long as that", async () => {
  const { page, heading, button, visit, resize, check } = await studio();
  await visit();
  const before = button("Before (O)"), name = heading("Tea shop");
  assert(await before.isDisabled(), "There is nothing to go back to yet");
  await resize(30);
  await before.click();
  await expectSize(name, 20);
  assert.equal(await before.getAttribute("aria-pressed"), "true");
  await before.click();
  await expectSize(name, 30);
  const { x, y, width, height } = (await before.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await expectSize(name, 20);
  await page.waitForTimeout(350);
  await page.mouse.up();
  await expectSize(name, 30);
  await before.press("Enter");
  await expectSize(name, 20);
  await before.press(" ");
  await expectSize(name, 30);
  check();
  await page.close();
});

test("phones and single parts keep their bench", async () => {
  const phone = await studio();
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await phone.visit();
  assert.equal(await phone.page.locator("[data-page]").count(), 0);
  assert(!await phone.pages.isVisible());
  phone.check();
  await phone.page.close();

  const part = await studio({ entry: { file: "src/Badge.jsx", name: "Badge" } });
  await part.visit({ designId: part.designId });
  await part.app.getByText("New this week").waitFor();
  assert.equal(await part.page.locator("[data-page]").count(), 0);
  assert(!await part.pages.isVisible());
  part.check();
  await part.page.close();
});
