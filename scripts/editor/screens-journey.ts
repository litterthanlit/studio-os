/** Runs only in the local app smoke test. A designer clicks a screen on their
 * canvas, edits that page and returns to it. Sign-in, the canvas, Convex and
 * the owner controller are real. GitHub and the sandbox are a fixture. */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { NextRequest } from "next/server";
import type { FrameLocator, Page, Route } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { withDecodedCanvasState } from "../../lib/canvas/canvas-state-codec";
import { createEmptyCanvas } from "../../lib/canvas/unified-canvas-state";
import { editorRoute } from "../../lib/editor/http";
import { openComponent } from "../../lib/editor/source/open";
import { buildCaptureReferences } from "../../lib/repo/setup-steps";
import { evidence, selectInArtboard } from "./browser";

const app = "scripts/editor/pages-app";
const site = "https://flora.invalid";

/** What an import saves: a picture of each page of the running app. */
async function capture(page: Page) {
  const pages = { "/": "page", "/pricing": "pricing/page", "/wholesale": "wholesale/page" };
  const tab = await page.context().newPage();
  await tab.setViewportSize({ width: 1440, height: 900 });
  const shots = [];
  for (const [path, file] of Object.entries(pages)) {
    const drawn = (await import(resolve(app, "app", file + ".tsx"))).default;
    await tab.setContent("<body style='margin:0'>" + renderToStaticMarkup(createElement(drawn)));
    const jpeg = await tab.screenshot({ type: "jpeg", quality: 70 });
    shots.push({ path, imageUrl: "data:image/jpeg;base64," + jpeg.toString("base64"), width: 1440, height: 900 });
  }
  await tab.close();
  return buildCaptureReferences(shots, site);
}

/** The same app, with a script of its own that runs before every build. */
function withScript(text: string) {
  const manifest = JSON.parse(readFileSync("scripts/editor/fresh-next/package.json", "utf8"));
  return {
    "package.json": Buffer.from(JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, predev: "node scripts/prices.mjs" } })),
    "scripts/prices.mjs": Buffer.from(text),
  };
}

async function asOwner(page: Page, convexUrl: string) {
  const auth = await page.evaluate(() =>
    Object.entries(localStorage).find(([key]) => key.startsWith("__convexAuthJWT"))?.[1]);
  return new ConvexHttpClient(convexUrl, { auth });
}

export async function screenFixture(page: Page, base: string, projectId: string, convexUrl: string, pictured = true) {
  const db = await asOwner(page, convexUrl);
  const commit = "a".repeat(40);
  const { _id, slug } = (await db.query(api.projects.listMine, {})).find(project => project._id === projectId)!;
  const saved = await db.query(api.projects.loadCanvas, { projectId: _id });
  const items = pictured ? await capture(page) : [];
  await db.mutation(api.projects.saveCanvas, {
    projectId: _id as Id<"projects">, expectedRevision: saved?.revision ?? 0, state: JSON.stringify({ ...createEmptyCanvas(), items }),
  });

  const folder = mkdtempSync(join(tmpdir(), "studio-pages-"));
  cpSync("scripts/cloud/runner/vite", folder, { recursive: true });
  cpSync(app, folder, { recursive: true });
  symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
  const files = Object.fromEntries([
    ...["package.json", "package-lock.json"].map(name => [name, readFileSync("scripts/editor/fresh-next/" + name)]),
    ...readdirSync(app, { recursive: true, withFileTypes: true }).filter(it => it.isFile())
      .map(it => join(it.parentPath, it.name)).map(path => [relative(app, path), readFileSync(path)]),
  ]);
  const built: string[] = [];
  const control: { tip: string; files?: Record<string, Buffer>; hold?: Promise<void>; reading?: Promise<void>; recalling?: Promise<void>; picture?: Promise<void> } =
    { tip: commit };
  const endpoint = base + "/api/cloud/editor";
  await page.unrouteAll();
  await page.route(endpoint, async route => {
    const req = route.request();
    const { action, again } = req.postDataJSON();
    if (action === "recent") await control.recalling;
    if (action === "page" && !again) await control.picture;
    if (!again && !["catalog", "build", "reach"].includes(action)) return route.continue();
    await (action === "build" ? control.hold : action === "catalog" ? control.reading : undefined);
    const response = await editorRoute(new NextRequest(req.url(), {
      method: "POST", headers: await req.allHeaders(), body: req.postData(),
    }), {
      head: async () => control.tip, source: async () => ({ ...files, ...control.files }),
      build: async ({ wanted, repo, commit }) => {
        built.push(wanted.file);
        return openComponent({ folder, ...wanted, repo, commit, next: true });
      },
    });
    await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
  });
  const canvas = async () => JSON.stringify(withDecodedCanvasState(await db.query(api.projects.loadCanvas, { projectId: _id })));
  return { slug, folder, built, control, canvas };
}

export async function screensJourney(page: Page, base: string, projectId: string, convexUrl: string) {
  const { slug, folder, built, control } = await screenFixture(page, base, projectId, convexUrl);
  const shot = async (name: string) => {
    if (!evidence) return;
    mkdirSync(evidence, { recursive: true });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(evidence, name + ".png") });
  };
  // The opening logo plays once in a tab. Seen again on the way to the editor or back, it hides the work for a moment.
  let covered = 0;
  await page.exposeFunction("logoSeen", () => { covered++; });
  // Text, because a function here can lose the names its compiler gave it.
  await page.addInitScript(`if (window === window.top) requestAnimationFrame(function look() {
    const logo = document.querySelector('.fixed.inset-0[class*="z-[99999]"]');
    if (logo && getComputedStyle(logo).display !== "none") window.logoSeen(); else requestAnimationFrame(look);
  })`);
  const consent = page.getByRole("button", { name: "Open my app" });
  const editor = page.frameLocator('iframe[title="Screen editor"]');
  const overlayConsent = editor.getByRole("button", { name: "Open my app" });
  const heading = editor.frameLocator(".object iframe").locator("h1");
  const editLink = page.getByTestId("edit-selected-screen").first();
  const screen = (path: string) => page.getByRole("img", { name: path, exact: true }).first();
  // A whole page keeps the way to everything else in its menu.
  const chooseAnother = async (root: Page | FrameLocator) => {
    await root.getByRole("button", { name: /, page menu$/ }).click();
    await root.locator(".menu").getByRole("link", { name: "All pages and parts" }).click();
  };
  try {
    // In a new tab the logo plays, which also proves that it would be noticed below.
    await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "dark" });
    await page.evaluate(() => sessionStorage.removeItem("studio-os:preloader-shown"));
    await page.goto(base + "/canvas?project=" + slug);
    await page.waitForFunction(() => sessionStorage.getItem("studio-os:preloader-shown"));
    assert.equal(covered, 1);
    for (const path of ["/cloud/editor?" + new URLSearchParams({ projectId, canvas: slug }), "/canvas?project=" + slug]) {
      await page.goto(base + path);
      await page.waitForLoadState("networkidle");
    }
    assert.equal(covered, 1, "The logo covered a page after it had played");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.setViewportSize({ width: 1440, height: 900 });
    const canvas = base + "/canvas?project=" + slug;
    await page.goto(canvas);
    await screen("/pricing").waitFor();
    await screen("/pricing").click();
    await editLink.waitFor();
    assert.equal(await page.getByRole("button", { name: "Redesign screen" }).count(), 0, "One way to edit a screen");
    assert.equal(await page.getByRole("group", { name: /Roles for/ }).count(), 0, "A screen is not a reference");
    await shot("canvas-screen");
    await page.getByRole("button", { name: "Use as inspiration" }).click();
    await page.getByRole("group", { name: /Roles for/ }).waitFor();
    await page.getByRole("button", { name: "Use as inspiration" }).click();

    // They allowed this app's commands when they opened Checkout. Another one is theirs to allow too.
    control.files = withScript("console.log('Spring prices')");
    const startingView = await screen("/pricing").boundingBox();
    await editLink.click();
    await page.getByRole("dialog", { name: "Screen editor" }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/canvas");
    assert.equal(await page.evaluate(() => document.querySelector("[data-testid=edit-selected-screen]")?.isConnected), true);
    await page.goBack();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.matches("[data-testid=edit-selected-screen]"));
    assert.equal(await editLink.evaluate(el => document.activeElement === el), true);
    assert.deepEqual(await screen("/pricing").boundingBox(), startingView, "Browser Back preserves the exact canvas view");
    await editLink.press("Enter");
    await overlayConsent.waitFor();
    await page.reload();
    await overlayConsent.waitFor();
    assert.deepEqual(built, [], "Edit cannot start the first run by itself");
    await editor.getByRole("heading", { name: "What runs has changed" }).waitFor();
    await editor.getByText("node scripts/prices.mjs", { exact: true }).waitFor();
    await shot("confirm-page");
    const gate = Promise.withResolvers<void>();
    control.hold = gate.promise;
    await overlayConsent.click();
    await editor.getByText("Opening Pricing…").waitFor();
    await shot("building-page");
    gate.resolve();
    control.hold = undefined;
    await heading.waitFor();
    assert.equal(await heading.innerText(), "Pick your pace");
    assert.deepEqual(built, ["app/pricing/page.tsx"]);
    const currentEditor = (url: URL) => new URLSearchParams(url.searchParams.get("edit") ?? "");
    await page.waitForURL(url => currentEditor(url).has("designId"));
    const design = currentEditor(new URL(page.url())).get("designId")!;
    const reopened = (url: URL) => currentEditor(url).get("designId") === design;
    await editor.locator(".code-starting").waitFor({ state: "detached" });
    const artboard = editor.locator(".object iframe");
    await page.waitForTimeout(500);
    const at = await artboard.boundingBox();
    await selectInArtboard(page, heading, 1, editor);
    await editor.getByLabel("Type size value", { exact: true }).waitFor();
    assert.deepEqual(await artboard.boundingBox(), at, "Choosing something must not move the page");
    const size = editor.getByLabel("Type size value", { exact: true });
    await size.fill("80");
    await size.press("Enter");
    await shot("page-editor");

    // The way back leads to the same screen on the canvas, not to a list of projects.
    const summary = Promise.withResolvers<void>();
    control.recalling = summary.promise;
    const picture = Promise.withResolvers<void>();
    control.picture = picture.promise;
    const coversPage = (el: HTMLElement | SVGElement) => {
      const image = el.closest(".canvas-reference")!.querySelector("img")!;
      const cover = el.getBoundingClientRect(), original = image.getBoundingClientRect();
      const style = getComputedStyle(el);
      return image.alt === "/pricing" && style.pointerEvents === "none" && style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        cover.left <= original.left + 1 && cover.top <= original.top + 1 &&
        cover.right >= original.right - 1 && cover.bottom >= original.bottom - 1;
    };
    const checking = page.getByText("Checking saved edits…", { exact: true });
    try {
      const read = page.waitForRequest(request => request.url() === base + "/api/cloud/editor" && request.postDataJSON()?.action === "recent");
      await editor.getByRole("link", { name: "Back to canvas" }).click();
      await page.waitForURL(url => url.pathname === "/canvas" && !url.searchParams.has("edit"));
      await editLink.waitFor();
      await read;
      await page.waitForFunction(() => document.activeElement?.matches("[data-testid=edit-selected-screen]"));
      assert(await checking.isVisible(), "Back must not show the old picture as current while looking up saved edits");
      assert(await checking.evaluate(coversPage), "Only the page we left should be covered, without blocking clicks");
      await shot("checking-edits");
    } finally {
      summary.resolve();
      control.recalling = undefined;
    }
    // The picture is of the published page, so it has to say that there is a newer version.
    await page.getByText("Edited in Studio, not in your code yet").first().waitFor();
    assert.equal(await checking.count(), 0, "The saved picture takes over as soon as the edit is known");
    assert.equal(await editLink.innerText(), "Continue editing");
    const bar = (await editLink.boundingBox())!;
    assert(await editLink.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [bar.x + bar.width / 2, bar.y + bar.height / 2]), "Edit is on top");
    // And it shows that version over the picture, without a build and without its rules reaching the canvas.
    const savedPage = page.getByTestId("saved-screen");
    const loading = page.getByText("Loading saved page…", { exact: true });
    try {
      await loading.waitFor();
      assert(await loading.evaluate(coversPage), "The original picture stays covered while the saved edit opens, without blocking clicks");
    } finally {
      picture.resolve();
      control.picture = undefined;
    }
    await page.locator("[data-testid=saved-screen][data-drawn]").waitFor();
    assert.equal(await loading.count(), 0, "Remove the cover when the edited page is drawn");
    assert.equal(await savedPage.count(), 1, "Only the edited screen is drawn again");
    // With reduced motion a change still takes a frame, and a look before that would see the old value.
    assert.equal(await savedPage.evaluate(async el => {
      await Promise.all(el.getAnimations().map(it => it.finished));
      return getComputedStyle(el).opacity;
    }), "1", "Only the updated picture is visible");
    assert.equal(await savedPage.contentFrame().locator("iframe").contentFrame().locator("h1").evaluate(el => getComputedStyle(el).fontSize), "80px");
    assert.equal(await page.locator("meta[data-studio-frames]").count(), 0);
    assert.equal(built.length, 1);
    await shot("canvas-edited");
    assert.match((await editLink.getAttribute("href"))!, /route=%2Fpricing/, "The screen they left is selected");

    // Newer work on a part of that file, or on a page that could answer the same path, isn't this page.
    const others = async (route: Route) => {
      if (route.request().postDataJSON()?.action !== "recent") return route.fallback();
      const response = await route.fetch();
      const { recent } = await response.json();
      const newer = { edited: false, updatedAt: Date.now() };
      await route.fulfill({ response, json: { recent: [{ ...newer, file: "app/pricing/page.tsx", name: "Plans", designId: "a-part" },
        { ...newer, file: "app/[slug]/page.tsx", name: "default", designId: "another-page" }, ...recent] } });
    };
    await page.route("**/api/cloud/editor", others);
    await page.reload();
    await page.getByText("Edited in Studio, not in your code yet").first().waitFor();
    assert.equal(new URL(base + await editLink.getAttribute("href")).searchParams.get("designId"), design);
    const nextScreen = screen("/wholesale");
    assert(await nextScreen.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === el;
    }), "The inspector must not cover the next screen after returning");
    await nextScreen.click();
    await page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("wholesale"));
    assert(!(await editLink.getAttribute("href"))!.includes("designId"), "Another page's work never opens in its place");
    await screen("/pricing").click();
    await page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("pricing"));
    await page.unroute("**/api/cloud/editor", others);

    // The same page comes back with its edits, without a build and without waiting for the code to be read again.
    const code = Promise.withResolvers<void>();
    control.reading = code.promise;
    await editLink.click();
    await page.waitForURL(reopened);
    await heading.waitFor();
    for (let i = 0; i < 100 && await heading.evaluate(el => getComputedStyle(el).fontSize) !== "80px"; i++) await page.waitForTimeout(30);
    assert.equal(await heading.evaluate(el => getComputedStyle(el).fontSize), "80px");
    assert.equal(built.length, 1);
    code.resolve();
    control.reading = undefined;
    console.log("ok  canvas screen → Edit → its own page → edit → back to that screen → reopened with the edit");

    // Browser Back can remove the editor before Words loses focus or a save
    // reaches Studio. The server still has the old picture in either case.
    const words = editor.getByRole("textbox", { name: "Words" });
    const backup = page.getByText("Edits in this browser");
    for (const [text, enter] of [["Choose a plan", false], ["Find your plan", true]] as const) {
      const offline = (route: Route) => {
        if (route.request().postDataJSON().action !== "sync") return route.fallback();
        return route.abort("internetdisconnected");
      };
      await page.route("**/api/cloud/editor", offline);
      await selectInArtboard(page, heading, 2, editor);
      await words.fill(text);
      await heading.getByText(text).waitFor();
      if (enter) {
        const sending = page.waitForRequest(req => req.url() === base + "/api/cloud/editor" &&
          req.postDataJSON().action === "sync" && req.postData()?.includes(text) === true);
        await words.press("Enter");
        await sending;
      }
      const returned = page.waitForResponse(reply => reply.url() === base + "/api/cloud/editor" &&
        reply.request().postDataJSON()?.action === "recent" && reply.ok());
      await page.goBack();
      await page.getByRole("dialog", { name: "Screen editor" }).waitFor({ state: "detached" });
      await returned;
      await page.unroute("**/api/cloud/editor", offline);
      await page.waitForFunction(id => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes(id), design);
      assert(await page.evaluate(id => Object.keys(localStorage).some(key =>
        key.startsWith("studio:unsaved:") && key.includes(id)), design), "Browser Back retained the local words");
      assert(await backup.isVisible(), "A current server reply cannot hide a local edit after browser Back");
      assert(await backup.evaluate(coversPage), "The last server picture would show the wrong words");
      assert.equal(await savedPage.count(), 0);
      if (!enter) {
        await shot("browser-edits");
        await page.reload();
        await backup.waitFor();
        await screen("/pricing").click();
      }
      assert.equal(new URL(base + await editLink.getAttribute("href")).searchParams.get("designId"), design);
      await editLink.click();
      await page.waitForURL(reopened);
      await heading.getByText(text).waitFor();
      await editor.getByRole("link", { name: "Back to canvas" }).click();
      await page.locator("[data-testid=saved-screen][data-drawn]").waitFor();
      assert.equal(await backup.count(), 0, "A confirmed save removes the browser reminder");
      await savedPage.contentFrame().locator("iframe").contentFrame().locator("h1").getByText(text).waitFor();
      await editLink.click();
      await page.waitForURL(reopened);
      await heading.getByText(text).waitFor();
    }

    // Everything the owner allowed is the same, so another page opens on a double-click with nothing to confirm.
    // The pictures are there before the project is, and a double-click in between still counts.
    let late = 1500;
    await page.routeWebSocket(url => url.host === new URL(convexUrl).host, socket => {
      const server = socket.connectToServer();
      server.onMessage(message => { setTimeout(() => socket.send(message), late); });
    });
    await editor.getByRole("link", { name: "Back to canvas" }).click();
    // The canvas behind the dialog stays mounted. Seeing its next picture
    // alone cannot tell us whether the asynchronous Back has finished.
    await page.waitForURL(url => url.pathname === "/canvas" && !url.searchParams.has("edit"));
    await page.getByRole("dialog", { name: "Screen editor" }).waitFor({ state: "detached" });
    await screen("/wholesale").waitFor();
    // Re-open the cold canvas separately. A normal Back now preserves the loaded project.
    await page.goto(canvas);
    await screen("/wholesale").waitFor();
    assert.equal(await editLink.count(), 0, "The project is still on its way");
    await screen("/wholesale").dblclick();
    await heading.waitFor();
    late = 0;
    assert.equal(await heading.innerText(), "Tea for your counter");
    assert.equal(built.length, 2);
    await page.waitForTimeout(500);
    await selectInArtboard(page, heading, 2, editor);
    const typed = editor.getByRole("textbox", { name: "Words" });
    await typed.waitFor();
    await page.keyboard.type("Tea by the kilo");
    assert.equal(await typed.inputValue(), "Tea by the kilo");
    await heading.getByText("Tea by the kilo").waitFor();
    await typed.press("Enter");

    // Two clicks reach the words from anywhere, so what someone types is never taken for a shortcut.
    await editor.getByRole("button", { name: "Layers (L)" }).click();
    await editor.getByRole("treeitem").first().click();
    await typed.waitFor({ state: "detached" });
    await selectInArtboard(page, heading, 2, editor);
    await typed.waitFor();
    await page.keyboard.type("Tea to take home");
    await heading.getByText("Tea to take home").waitFor();
    // The page still scrolls while the words are open.
    const down = async () => (await editor.locator(".object").boundingBox())!.y;
    const unscrolled = await down();
    await page.mouse.wheel(0, 40);
    for (let i = 0; i < 50 && await down() === unscrolled; i++) await page.waitForTimeout(30);
    assert(await down() < unscrolled, "The page scrolls while its words are being typed over");
    assert.equal(await typed.inputValue(), "Tea to take home");
    await page.mouse.wheel(0, -40);
    await typed.press("Enter");

    // Undoing everything leaves nothing to continue.
    const undo = editor.getByRole("button", { name: "Undo (⌘Z)" });
    for (let i = 0; i < 50 && await undo.isEnabled(); i++) await undo.click();
    await heading.getByText("Tea for your counter").waitFor();

    // Choosing from the editor: pages by their picture, parts by name.
    const read = Promise.withResolvers<void>();
    control.reading = read.promise;
    await chooseAnother(editor);
    const pages = editor.getByRole("region", { name: "Pages" });
    // The pictures are there before the code is read.
    await pages.locator("img").nth(2).waitFor();
    await editor.getByText("Finding components…").waitFor();
    read.resolve();
    control.reading = undefined;
    await pages.getByRole("button", { name: /Orders/ }).waitFor();
    // One that can't open says so on its card, and its parts are one press away.
    assert.deepEqual(await pages.getByRole("listitem").evaluateAll(cards => cards.map(card => card.querySelector("button > span:not([aria-hidden])")!.firstChild!.textContent)),
      ["Home", "Pricing", "Wholesale", "Orders detail", "Account"]);
    assert.doesNotMatch(await pages.innerText(), /\[/);
    const account = pages.getByRole("button", { name: /Account/ });
    assert.match(await account.innerText(), /content comes from your server/);
    await account.click();
    await editor.getByRole("list", { name: "Parts of Account" }).getByRole("button", { name: /Address/ }).waitFor();
    // A page with edits shows them here too.
    await pages.getByRole("button", { name: /Pricing/ }).locator("[data-testid=saved-screen][data-drawn]").waitFor();
    assert.equal(await pages.locator("img").count(), 3);
    assert.match(await pages.getByRole("button", { name: /Pricing/ }).innerText(), /Continue editing/);
    assert.doesNotMatch(await pages.getByRole("button", { name: /Wholesale/ }).innerText(), /Continue editing/);
    assert.equal(await editor.getByRole("region", { name: "Recent" }).getByRole("link", { name: /Pricing/ }).count(), 0, "A page is listed once");
    await editor.getByRole("region", { name: "All components" }).getByRole("button", { name: /Shell/ }).waitFor();
    await shot("pages-picker");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await editor.locator("html").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await shot("pages-picker-phone");
    await page.setViewportSize({ width: 1440, height: 900 });
    // Pressed before the list knows about the saved work, a page opens that instead of a fresh copy.
    const recalled = Promise.withResolvers<void>();
    control.recalling = recalled.promise;
    await page.reload();
    await editor.getByRole("region", { name: "All components" }).getByRole("button", { name: /Shell/ }).waitFor();
    await pages.getByRole("button", { name: /Pricing/ }).click();
    await page.waitForURL(reopened);
    await heading.waitFor();
    recalled.resolve();
    control.recalling = undefined;
    assert.equal(built.length, 2, "A page with saved work reopens it");
    // They came from Wholesale and chose Pricing, so Pricing is the screen they go back to.
    // Both screens could have changed since this canvas last saw them,
    // including the Undo all on the page they left first.
    const switched = Promise.withResolvers<void>();
    control.recalling = switched.promise;
    try {
      await editor.getByRole("link", { name: "Back to canvas" }).click();
      await page.getByRole("dialog", { name: "Screen editor" }).waitFor({ state: "detached" });
      await page.waitForFunction(() => document.querySelector("[data-testid=edit-selected-screen]")?.getAttribute("href")?.includes("pricing"));
      await editLink.waitFor();
      assert.match((await editLink.getAttribute("href"))!, /route=%2Fpricing/, "The page they were editing is selected");
      await page.waitForFunction(() => document.activeElement?.getAttribute("href")?.includes("pricing"));
      const covered = await checking.evaluateAll(labels => labels.map(label =>
        label.closest(".canvas-reference")!.querySelector("img")!.alt).sort());
      assert.deepEqual(covered, ["/pricing", "/wholesale"], "Check every page visited in the editor while keeping focus on the last one");
    } finally {
      switched.resolve();
      control.recalling = undefined;
    }
    await checking.first().waitFor({ state: "detached" });
    assert.equal(await checking.count(), 0, "One current read clears both covers");
    await editLink.click();
    await page.waitForURL(reopened);
    await heading.waitFor();
    console.log("ok  second page without asking again, pages chosen by picture, saved work reopened");

    // By finger, a swipe moves the page and a tap chooses, both while editing and while using the app.
    await page.setViewportSize({ width: 390, height: 844 });
    await editor.locator("main.mobile").waitFor();
    // A slow machine is still moving the page into place.
    const top = async () => (await editor.locator(".object").boundingBox())!.y;
    for (let was = NaN; was !== (was = await top()) || await editor.locator(".code-starting").count();) await page.waitForTimeout(500);
    const fingers = await page.context().newCDPSession(page);
    const touch = (type: string, touchPoints: { x: number; y: number }[]) => fingers.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints });
    const swipe = async (from: number, to: number) => {
      const before = await top();
      await touch("touchStart", [{ x: 300, y: from }]);
      // Steps of 24 px, because the browser keeps a first move of up to 15 px to itself.
      for (let i = 1; i <= 5; i++) {
        await touch("touchMove", [{ x: 300, y: from + (to - from) * i / 5 }]);
        await page.waitForTimeout(16);
      }
      // Held still before letting go, so it doesn't glide on.
      await page.waitForTimeout(100);
      await touch("touchEnd", []);
      await page.waitForTimeout(100);
      // The app's page is its own process, and a slow machine takes a while to pass a swipe on.
      for (let i = 0; i < 50 && Math.abs(await top() - before - (to - from)) > 12; i++) await page.waitForTimeout(100);
      await page.waitForTimeout(100);
      return await top() - before;
    };
    const near = (moved: number, asked: number) => assert(Math.abs(moved - asked) <= 12, `Swiped ${asked} px and the page moved ${moved}`);
    const modes = editor.getByLabel("Mode", { exact: true });
    near(await swipe(380, 260), -120);
    near(await swipe(260, 380), 120);
    const rested = await top();
    // Pulled hard and let go at once, too.
    await swipe(260, 380);
    await page.waitForTimeout(700);
    near(await top() - rested, 0);
    await touch("touchStart", [{ x: 300, y: 200 }]);
    for (const y of [240, 300, 360, 400]) await touch("touchMove", [{ x: 300, y }]);
    await touch("touchEnd", []);
    // It comes straight back. A glide past the edge would hold it down for a second or more.
    await page.waitForTimeout(700);
    near(await top() - rested, 0);
    assert.equal(await editor.getByLabel("Type size value", { exact: true }).count(), 0, "A swipe chooses nothing");
    await modes.getByText("Use the app", { exact: true }).click();
    await editor.locator(".code-hit").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    near(await swipe(380, 260), -120);
    // A row in the app that scrolls sideways keeps that for itself, and lets go at its end.
    const app = editor.locator(".object iframe").contentFrame().locator("body");
    await app.evaluate(body => body.insertAdjacentHTML("afterbegin", '<div id="row" style="position:fixed;inset:0;z-index:99;overflow-x:auto"><div style="width:calc(100% + 40px);height:9px"></div></div>'));
    const side = async () => (await editor.locator(".object").boundingBox())!.x;
    const still = await side();
    await page.mouse.move(300, 300);
    await page.mouse.wheel(10, 0);
    await page.mouse.wheel(60, 0);
    await page.waitForTimeout(400);
    assert.equal(await side(), still, "The page stays put while a row in it scrolls");
    assert((await app.locator("#row").evaluate(row => row.scrollLeft)) > 30);
    await page.mouse.wheel(60, 0);
    await page.waitForTimeout(400);
    assert(await side() < still, "Past the end of the row, the page moves");
    await app.locator("#row").evaluate(row => row.remove());
    await modes.getByText("Edit", { exact: true }).click();
    await page.waitForTimeout(300);
    await shot("page-phone");
    await fingers.detach();
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log("ok  the page follows a finger on a phone");

    // A link that starts over waits for a press every time, because each one makes another design.
    const startOver = async (route: string) => {
      const before = built.length;
      await page.goto(base + "/cloud/editor?" + new URLSearchParams({ projectId, route, fresh: "1" }));
      const press = page.getByRole("button", { name: "Open", exact: true });
      await press.waitFor();
      assert.equal(built.length, before, "A link alone never starts a new design");
      await press.click();
    };
    // Newer code that runs the same commands is covered by the yes they gave.
    const standaloneHeading = page.frameLocator(".object iframe").locator("h1");
    control.tip = "b".repeat(40);
    await startOver("/pricing");
    await standaloneHeading.waitFor();
    assert.equal(built.length, 3);
    // Once a script they run says something else, neither a link nor a click starts anything.
    control.tip = "c".repeat(40);
    control.files = withScript("console.log('Autumn prices')");
    const link = base + "/cloud/editor?" + new URLSearchParams({ projectId, route: "/" });
    await page.goto(link);
    await consent.waitFor();
    await page.goto(canvas);
    await screen("/").click();
    await page.getByTestId("edit-selected-screen").last().click();
    await overlayConsent.waitFor();
    assert.equal(built.length, 3);
    await page.goto(base + "/cloud/editor?" + new URLSearchParams({ projectId, route: "/account" }));
    await page.getByText(/Account gets its content from your server/).waitFor();
    await page.getByRole("list", { name: "Parts of Account" }).getByRole("button", { name: /Address/ }).waitFor();
    await shot("server-page");
    await page.goto(base + "/cloud/editor?" + new URLSearchParams({ projectId, route: "/gone" }));
    await page.getByText(/couldn’t find the code that draws \/gone/).waitFor();
    assert.equal(built.length, 3);

    // On a phone the first screen fills the view, with Edit big enough to press.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(canvas);
    await screen("/").click();
    await editLink.waitFor();
    const press = (await editLink.boundingBox())!;
    assert(press.x >= 0 && press.x + press.width <= 390 && press.y + press.height <= 844 && press.height >= 32, JSON.stringify(press));
    await shot("canvas-phone");
    console.log("ok  the same commands never ask twice, and other ones or a page that can't open never start a run");

    // A page that stops says so, and the list says so next time. Once Studio can show it, opening it is enough.
    await page.setViewportSize({ width: 1440, height: 900 });
    const home = join(folder, "app/page.tsx"), good = readFileSync(home, "utf8");
    writeFileSync(home, "export default function Home() { if (Date.now()) throw Error('No key'); return <h1>Never</h1>; }");
    const standalonePages = page.getByRole("region", { name: "Pages" });
    await page.goto(link);
    await consent.click();
    await page.getByRole("button", { name: "Build it again" }).waitFor();
    await shot("page-stopped");
    await chooseAnother(page);
    await standalonePages.getByRole("button", { name: /Home/ }).getByText("Didn’t open last time").waitFor();

    // While the code stays the same, one new build is all it gets, however often it is opened.
    await page.evaluate(() => localStorage.removeItem("studio:stopped"));
    const tried = built.length;
    for (let attempt = 0; attempt < 3; attempt++) {
      await standalonePages.getByRole("button", { name: /Home/ }).click();
      await page.getByRole("button", { name: "Build it again" }).waitFor();
      await chooseAnother(page);
      await standalonePages.getByRole("button", { name: /Home/ }).getByText("Didn’t open last time").waitFor();
    }
    assert.equal(built.length, tried + 1, "A page that stopped is rebuilt once, not on every opening");
    writeFileSync(home, good);
    await page.evaluate(() => localStorage.removeItem("studio:stopped"));
    const before = built.length;
    await standalonePages.getByRole("button", { name: /Home/ }).click();
    await standaloneHeading.waitFor();
    assert.equal(built.length, before + 1);
    assert.equal(await page.getByRole("button", { name: "Build it again" }).count(), 0);
    console.log("ok  a page that stopped says so and is built again when Studio can show it");

    // The same repair asks first when the newer code runs something else. Opening saved work never starts commands nobody has seen.
    writeFileSync(home, "export default function Home() { if (Date.now()) throw Error('No key'); return <h1>Never</h1>; }");
    await startOver("/");
    await page.getByRole("button", { name: "Build it again" }).waitFor();
    const saved = page.url(), newer = "d".repeat(40);
    writeFileSync(home, good);
    control.tip = newer;
    control.files = withScript("console.log('Winter prices')");
    await page.evaluate(() => localStorage.removeItem("studio:stopped"));
    const ran = built.length;
    await page.goto(saved);
    const review = page.getByRole("dialog", { name: "What runs has changed" });
    await review.getByText(newer.slice(0, 8)).waitFor();
    await page.waitForTimeout(1500);
    assert.equal(built.length, ran, "Nothing runs until the owner has seen the new commands");
    await shot("page-stopped-newer");
    await review.getByRole("button", { name: "Keep editing" }).click();
    await page.getByRole("button", { name: "Build it again" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0, "Saying no isn’t followed by another question");
    await shot("page-stopped-declined");
    assert.equal(built.length, ran, "Saying no runs nothing");
    await page.goto(saved);
    await review.getByRole("button", { name: "Update" }).click();
    await standaloneHeading.waitFor();
    assert.equal(built.length, ran + 1);
    console.log("ok  repairing a stopped page asks first when other commands would run");

    // Something small that is there isn't a stopped page, even when a request of its own fails.
    writeFileSync(home, `"use client";
import { useEffect } from "react";
export default function Home() { useEffect(() => { setTimeout(() => Promise.reject(Error("No price")), 700); }, []); return <button>Buy tea</button>; }`);
    await startOver("/");
    const buy = page.frameLocator(".object iframe").getByRole("button", { name: "Buy tea" });
    await buy.waitFor();
    const small = page.url(), once = built.length;
    await page.goto(small);
    await buy.waitFor();
    await page.getByRole("button", { name: "Retry preview" }).waitFor();
    await page.waitForTimeout(1500);
    assert.equal(built.length, once, "A small page that works is never rebuilt by itself");
    assert.equal(await page.getByRole("button", { name: "Build it again" }).count(), 0);
    console.log("ok  a small page that works isn't taken for a stopped one");
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

/** An app without a public address comes without pictures. Studio's own server takes them of the page it built, and that part is real here too. */
export async function emptyCanvasJourney(page: Page, base: string, convexUrl: string) {
  const projectId = await (await asOwner(page, convexUrl)).mutation(api.projects.upsertBySlug, {
    slug: "seed-shop", name: "Flora Seeds", linkedRepo: {
      source: "github", fullName: "flora/seed-shop", githubRepoId: 21, installationId: 17,
      defaultBranch: "main", lastSyncedRef: "a".repeat(40), rootPath: "",
    },
  });
  const { slug, folder, built, control, canvas } = await screenFixture(page, base, projectId, convexUrl, false);
  control.tip = "e".repeat(40);
  const editor = page.frameLocator('iframe[title="Screen editor"]');
  const heading = editor.frameLocator(".object iframe").locator("h1"), consent = editor.getByRole("button", { name: "Open my app" });
  const start = page.getByRole("link", { name: "Open my app" }), home = page.getByRole("img", { name: "/", exact: true });
  const coming = page.getByRole("status", { name: "Studio is taking pictures of your pages" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + "/canvas?project=" + slug);
    await start.waitFor();
    assert.deepEqual(await start.locator("xpath=..").locator("a, button").allInnerTexts(), ["Open my app", "Choose another page"], "One next step");
    await start.click();
    await consent.click();
    await heading.waitFor();
    assert.deepEqual(built, ["app/page.tsx"]);
    await editor.getByText(/^(Opening|Still opening) /).waitFor({ state: "hidden" });
    // They go back before the picture is there. Its place is.
    await editor.getByRole("link", { name: "Back to canvas" }).click();
    await coming.or(home).first().waitFor();
    assert.equal(await start.count(), 0);
    await home.waitFor({ timeout: 60_000 });
    await coming.waitFor({ state: "detached" });
    const picture = await home.evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight, new URL(image.src).protocol];
    });
    assert.deepEqual(picture, [2048, 1280, new URL(convexUrl).protocol], "A sharp picture, kept with the project");
    const { entropy } = await sharp(await home.screenshot()).stats();
    assert(entropy > 0.2, "The picture shows the page");
    if (evidence) await page.screenshot({ path: join(evidence, "canvas-filled.png") });
    for (let i = 0; i < 100 && !(await canvas()).includes(control.tip); i++) await page.waitForTimeout(100);
    await page.reload();
    await home.waitFor();
    assert.equal(await start.count(), 0, "It is saved with the canvas");
    assert.equal(built.length, 1, "A picture needs no build of its own");
    console.log("ok  an empty canvas opens the app and fills with its picture");

    const seen = await home.getAttribute("src");
    await page.goto(base + "/home");
    const card = page.getByRole("link", { name: "Open Flora Seeds", exact: true });
    await card.waitFor();
    assert.equal(await page.getByRole("listitem").first().locator("img").getAttribute("src"), seen, "Home starts with the app used last");
    await card.click();
    await heading.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("project"), slug);
    assert.equal(built.length, 1, "It goes on where they left it");
    await editor.getByText(/^(Opening|Still opening) /).waitFor({ state: "hidden" });
    await editor.getByRole("link", { name: "Back to canvas" }).click();
    await home.waitFor();
    console.log("ok  a project on Home opens the app where they left it");
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
