/** From a link to the page it names, by way of one question at most. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { hostedRequest, hostedSession, type Candidate, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { testStore } from "../cloud/test-store";
import { evidence, launchBrowser } from "./browser";
import { origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import Home from "./pages-app/app/page";
import { pageTitle } from "../../lib/editor/cloud/pages";

// Exercise all three app scopes. Only read their manifests and inspect the source text.
function appFiles(root: string): Record<string, Buffer> {
  const paths = ["package.json", "package-lock.json"];
  if (root === "apps/shop") {
    paths.push("apps/shop/package.json", "packages/content/package.json", "packages/labels/package.json");
    return Object.fromEntries(paths.map(path => [path, readFileSync("scripts/editor/next-workspace/" + path)]));
  }
  const prefix = root && root + "/";
  const files = Object.fromEntries(paths.map(path => [prefix + path, readFileSync("scripts/editor/fresh-next/" + path)]));
  if (root === "web") {
    const pkg = JSON.parse(files["web/package.json"].toString());
    pkg.scripts.predev = "node prepare.mjs";
    files["web/package.json"] = Buffer.from(JSON.stringify(pkg));
    files["web/prepare.mjs"] = Buffer.from('import fs from "node:fs"; fs.readFileSync("../styles/base.css");');
    files["styles/base.css"] = Buffer.from("body { color: black }");
  }
  return files;
}

const pixel = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
const candidate = (route: string, more: Partial<Candidate> = {}): Candidate =>
  ({ id: route, name: "default", file: "app" + route + "/page.tsx", route, props: [], ...more });
const listing = (candidates: Candidate[], more: Partial<Catalog> = {}): Catalog => ({
  key: "a".repeat(64), allowed: "no", repo: "studio/shop", root: "", commit: "b".repeat(40), install: "npm ci", next: true,
  prepare: [], workspaces: [], sharedFiles: [], omitted: [], skipped: [], candidates, more: false, ...more,
});

// A click would scroll the button into view and hide that it was out of sight.
async function firstRun(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent("<body style='margin:0'>" + renderToStaticMarkup(createElement(Home)));
  const image = "data:image/jpeg;base64," + (await page.screenshot({ type: "jpeg" })).toString("base64");
  const geist = readFileSync("prototypes/matter-editor/geist.woff2").toString("base64");
  const html = bundle.html + `<style>@font-face{font-family:GeistSans;src:url(data:font/woff2;base64,${geist});font-weight:100 900}</style>`;
  const builds: object[] = [];
  let answer = () => {};
  const { button, check } = await serveOwner(page, { ...bundle, html }, async body => {
    const { action } = body as { action: string };
    if (action === "screens") return { screens: [{ route: "/", image }] };
    assert.equal(action, "build");
    builds.push(body);
    await new Promise<void>(resolve => { answer = resolve; });
    return { catalog: listing([candidate("/", { file: "app/page.tsx" })], { requestedPage: "/", skipped: ["contentlayer dev"] }) };
  });
  const clipped: string[] = [];
  for (const [width, height] of [[1366, 850], [1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/cloud/editor?projectId=shop&canvas=demo&route=/");
    const picture = page.locator("main img"), run = button("Open my app");
    await page.getByText("Opening Home…").waitFor();
    await page.waitForFunction(() => document.querySelector("main[data-alone]") && !document.getAnimations().some(it => it instanceof CSSTransition));
    const place = await picture.boundingBox();
    answer();
    await run.waitFor();
    await page.getByRole("heading", { name: "Open Home" }).waitFor();
    assert.deepEqual(await picture.boundingBox(), place, "The page stays where it is, behind the question");
    assert(!await page.getByText(/^(Starting|Opening Home…)$/).first().isVisible(), "Nothing starts before they say yes");
    await picture.evaluate(el => (el as HTMLImageElement).decode());
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    if (evidence) await page.screenshot({ path: join(evidence, `permission-home-${width}.png`) });
    assert(await picture.isVisible());
    const words = await run.evaluate(el => document.getElementById(el.getAttribute("aria-describedby")!)!.textContent);
    assert.equal(words, "Opening it runs a private copy of your code. Your GitHub stays as it is.", "The button says what it allows");
    const box = (await run.boundingBox())!;
    if (box.y < 0 || box.y + box.height > height || box.x < 0 || box.x + box.width > width)
      clipped.push(`${width}×${height} Open my app ends at ${box.y + box.height}px`);
    // Everything that yes covers is one quiet step away, by keyboard too.
    const policy = page.getByRole("link", { name: "What Studio reads, runs and stores" });
    assert(!await policy.isVisible());
    await run.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.getByText("vite build", { exact: true }).waitFor();
    assert(await policy.isVisible());
    assert.deepEqual(await page.getByRole("list", { name: /^Also in your dev script/ }).getByRole("listitem").allTextContents(), ["contentlayer dev"]);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await page.screenshot({ path: join(evidence, `permission-home-what-runs-${width}.png`) });
  }
  check();
  await page.close();
  assert(builds.every(it => !("runs" in it)), "Reading the question never says yes to it");
  assert.deepEqual(clipped, []);
  console.log("PASS one question for Home fits on laptops and phones, with what runs a step away");
}

/** A static page always outranks a saved or approved detail page that would answer the same path. */
async function staticPages(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>) {
  const picker = origin + "/cloud/editor?projectId=shop";
  const fixed = "/orders/new", detail = candidate("/orders/[id]");
  const failures: string[] = [];
  const open = async (root: string, how: string) => {
    const { auth, project, projectId } = await testStore("a".repeat(40), "test/shop", root);
    const store = cloudStore(auth as never, project);
    const files = appFiles(root);
    const prefix = root && root + "/";
    const file = prefix + candidate(fixed).file;
    files[prefix + detail.file] = Buffer.from("export default function Detail() { return <h1>Order</h1> }");
    if (root) files["app/orders/42/page.mdx"] = Buffer.from("# Outside this app");
    if (how === "inline") files[file] = Buffer.from("'use client'; export default function New() { return <h1>New</h1> }");
    else if (how === "js") files[prefix + "app/orders/new/page.js"] = Buffer.from("export default function New() { return null }");
    else if (how === "no default") files[file] = Buffer.from("export function New() { return <h1>New</h1> }");
    else if (how !== "omitted") files[prefix + "app/orders/new/page.mdx"] = Buffer.from("# New order");
    const built: string[] = [];
    const draw = (commit: string) => ({ html: "<h1>Order</h1>", doc: newDoc({ repo: "test/shop", commit, root, entry: { file: detail.file, name: "default" },
      files: { [detail.file]: "0".repeat(64) }, look: NO_LOOK, route: detail.route }, { [detail.file + "#Detail.h1.1"]: { name: "Title", tag: "h1", file: detail.file, line: 1, parent: null } }) });
    const services: WorkshopServices = {
      store, origin, role: "owner", head: async link => link.baseSha,
      source: async (_, omitted) => {
        if (how === "omitted") omitted?.push(file);
        return files;
      },
      build: async ({ commit, wanted }) => { built.push(wanted.file); return draw(commit); },
    };
    if (how === "saved") await store.create(draw("a".repeat(40)), await store.link());
    const page = await browser.newPage();
    const { check, button } = await serveOwner(page, bundle, async body => {
      const { action } = body as { action: string };
      if (action === "screens") return { screens: [{ route: detail.route, image: pixel }] };
      if (action === "page") throw new Error("End of route test");
      const answer = await hostedSession(services, hostedRequest.parse({ ...body, projectId }));
      if ("catalog" in answer) {
        const { sharedFiles, workspaces } = answer.catalog as Catalog;
        assert.deepEqual(sharedFiles, root === "web" ? ["styles/base.css"] : []);
        assert.deepEqual(workspaces, root === "apps/shop" ? [root, "packages/content", "packages/labels"] : []);
      }
      return answer;
    });
    if (how === "approved") {
      // A genuine detail path asks the first time, and its yes covers the whole project.
      await page.goto(picker + "&route=/orders/42");
      await button("Open my app").click();
      await page.waitForURL(url => url.searchParams.has("designId"));
      await page.locator(".object iframe").waitFor();
      assert.deepEqual(built.splice(0), [detail.file]);
    }
    await page.route(origin + "/canvas", route => route.fulfill({ contentType: "text/html",
      body: `<iframe src="${picker}&canvas=demo&item=original&route=${fixed}"></iframe>` }));
    await page.goto(origin + "/canvas");
    const editor = page.frameLocator("iframe");
    if (how === "inline") {
      await editor.getByRole("button", { name: "Open my app" }).waitFor();
      const title = await editor.getByRole("heading", { level: 1 }).innerText();
      if (title !== "Open " + pageTitle(fixed)) failures.push("Inline page opened " + title);
    } else {
      const message = await editor.getByRole("alert").or(editor.getByRole("button", { name: "Open my app" })).first().innerText();
      if (built.length) failures.push("An earlier yes ran the detail page instead of " + fixed);
      if (page.frames().some(f => f.url().includes("designId="))) failures.push(how + " opened a different screen");
      if (!message.includes(fixed) || !/choose another page/i.test(message)) failures.push(how + " offered no way on from " + fixed);
      if (!await editor.getByRole("link", { name: "Back to canvas" }).isVisible()) failures.push(how + " lost Back to canvas");
    }
    check();
    await page.close();
  };
  for (const root of ["", "web", "apps/shop"])
    for (const how of ["saved", "approved", "omitted", "no default", "js", "inline"]) await open(root, how);
  assert.deepEqual(failures, []);
  console.log("PASS a static page always outranks a saved or previously approved detail page in root, shared and workspace apps");
}

/** The list can end before the page someone asked for, or not be there yet. */
async function exactPage(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>, how: "retry" | "early picture" | "new search") {
  const target = "/orders/custom-checkout";
  const first = [candidate("/orders/[id]"), ...Array.from({ length: 59 }, (_, i) => candidate("/p" + i))];
  const page = await browser.newPage();
  const loading = Promise.withResolvers<void>();
  const asked: (string | undefined)[] = [];
  const { check, button } = await serveOwner(page, bundle, async body => {
    const { action, route } = body as { action: string; route?: string };
    if (action === "recent") return { recent: [] };
    if (action === "screens") return { screens: [{ route: target, image: pixel }] };
    if (action === "catalog") {
      if (how === "early picture") await loading.promise;
      return listing(first, { more: true });
    }
    assert.equal(action, "build");
    asked.push(route);
    if (how !== "early picture" && asked.length === 1) throw new Error("Connection failed");
    return { catalog: listing([...first, candidate(target)], { more: true, requestedPage: target }) };
  });
  await page.goto(origin + "/cloud/editor?projectId=shop" + (how === "early picture" ? "" : "&route=" + encodeURIComponent(target)));
  const pages = page.getByRole("region", { name: "Pages" }).getByRole("button");
  if (how === "early picture") {
    await pages.click();
    loading.resolve();
  } else if (how === "retry") await button("Try again").click();
  else {
    await button("Choose another page").click();
    await page.getByRole("search").getByRole("textbox").fill("p5");
    await button("Find").click();
  }
  if (how === "new search") {
    await pages.first().waitFor();
    assert.equal(await button("Open my app").count(), 0, "A new search leaves the old page behind");
    assert.equal(asked.length, 1);
  } else {
    await button("Open my app").waitFor();
    assert.equal(await page.locator("h1").innerText(), "Open " + pageTitle(target), how + " chose the wrong page");
    assert.equal(asked.at(-1), target);
  }
  check();
  await page.close();
  console.log("PASS exact page despite a partial list · " + how);
}

/** Back leads to the screen they left, or to the one they chose instead. */
async function canvasReturn(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>, how: "saved" | "build" | "same") {
  const page = await browser.newPage();
  const fixed = candidate("/orders/new", { problem: "Its content comes from your server." }), detail = candidate("/orders/[id]");
  const { check, button } = await serveOwner(page, bundle, async body => {
    const { action, words, route, runs } = body as { action: string; words?: string; route?: string; runs?: string };
    if (action === "recent") return { recent: how === "saved" ? [{ ...detail, designId: "orders1234", edited: false, updatedAt: 1 }] : [] };
    if (action === "catalog") return listing(words ? [detail] : [fixed, detail], { more: true });
    if (action === "screens") return { screens: [] };
    if (action === "build") return route === fixed.route || !runs
      ? { catalog: listing([fixed, detail], { more: true, requestedPage: route === fixed.route ? fixed.id : detail.id }) } : { designId: "orders1234" };
    if (action === "page") throw new Error("End of route test");
    assert.fail("Unexpected action " + action);
  });
  const asked = how === "same" ? "/orders/42" : fixed.route!;
  await page.goto(origin + "/cloud/editor?projectId=shop&canvas=demo&item=original&route=" + encodeURIComponent(asked));
  if (how !== "same") {
    await page.getByRole("alert").waitFor();
    const row = page.getByRole("region", { name: "Pages" }).getByRole("button", { name: pageTitle(detail.route!) });
    if (how === "build") {
      await page.getByRole("search").getByRole("textbox").fill("orders");
      await button("Find").click();
      await page.getByRole("button", { name: pageTitle(fixed.route!) }).waitFor({ state: "detached" });
    }
    await row.click();
  }
  if (how !== "saved") await button("Open my app").click();
  await page.waitForURL(url => url.searchParams.has("designId"));
  const address = new URL(page.url()).searchParams;
  assert.deepEqual([address.get("item"), address.get("screen")], how === "same"
    ? ["original", null] : [null, detail.route], "Wrong canvas target after " + how);
  check();
  await page.close();
  console.log("PASS exact canvas return · " + how);
}

/** Under the owner's yes a link opens what it leads to. Starting over, or values somebody put in it, still wait for a press. */
async function linkAsks(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>, what: "page" | "page's file" | "part" | "only match", brings: "nothing" | "a new design" | "values") {
  const page = await browser.newPage();
  const routed = what.startsWith("page");
  const it = routed ? candidate("/pricing")
    : { id: "panel", name: "Panel", file: "src/Panel.tsx", props: what === "part" ? [{ name: "title", kind: "text", required: false }] : [] } satisfies Candidate;
  const target = routed ? { route: "/pricing" } : { entry: { file: it.file, name: it.name } };
  const leads: Record<typeof what, Record<string, string>> = { page: { route: "/pricing" }, "page's file": { file: it.file },
    part: { file: it.file, name: it.name }, "only match": brings === "values" ? { file: it.file } : { words: "Panel" } };
  const link = { projectId: "shop", ...leads[what],
    ...(brings === "a new design" ? { fresh: "1" } : brings === "values" ? { props: '{"title":"Sale"}' } : {}) };
  const builds: object[] = [];
  const { check, button } = await serveOwner(page, bundle, async body => {
    const { action } = body as { action: string };
    if (action === "screens") return { screens: [] };
    if (action === "page") throw new Error("End of link test");
    if (action === "catalog") return listing([it], { allowed: "yes", requestedPage: routed ? it.id : undefined });
    assert.equal(action, "build");
    builds.push(body);
    return { designId: "orders1234" };
  });
  await page.goto(origin + "/cloud/editor?" + new URLSearchParams(link));
  if (brings !== "nothing") {
    await button("Open").waitFor();
    if (brings === "values") assert.equal(await page.getByLabel("title").inputValue(), "Sale");
    else assert(await page.getByText("This link starts a new design. The ones you have stay as they are.").isVisible());
    assert.deepEqual(builds, [], "A link alone starts nothing");
    if (evidence) await page.screenshot({ path: join(evidence, `link-${what.replace(/\W+/g, "-")}-${brings.split(" ").at(-1)}.png`) });
    await button("Open").click();
  }
  await page.waitForURL(url => url.searchParams.has("designId"));
  assert.deepEqual(builds, [{ action: "build", projectId: "shop", ...target,
    ...(brings === "a new design" ? { fresh: true } : {}),
    ...(brings === "nothing" ? {} : { runs: "a".repeat(64), props: brings === "values" ? { title: "Sale" } : {} }) }]);
  check();
  await page.close();
  console.log(`PASS a link to ${what === "only match" ? "the" : "a"} ${what} that brings ${brings}`);
}

/** A long wait says what it is waiting for and how to leave, and never starts a second build. */
async function slowBuild(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>, routed: boolean) {
  const target = "/orders/custom-checkout";
  const page = await browser.newPage();
  await page.clock.install();
  const waiting = Promise.withResolvers<void>();
  const part: Candidate = { id: "panel", name: "Panel", file: "src/Panel.tsx", props: [] };
  let builds = 0;
  const { check, button } = await serveOwner(page, bundle, async body => {
    const { action, runs } = body as { action: string; runs?: string };
    if (action === "screens") return { screens: [] };
    assert.equal(action, "build");
    if (!runs) return { catalog: listing([routed ? candidate(target) : part], { requestedPage: routed ? target : undefined }) };
    builds++;
    await waiting.promise;
    throw new Error("The sandbox timed out.");
  });
  await page.goto(origin + "/cloud/editor?projectId=shop" + (routed ? "&canvas=shop&route=" + encodeURIComponent(target) : "&file=src%2FPanel.tsx&name=Panel"));
  await button(routed ? "Open my app" : "Open").click();
  const name = routed ? pageTitle(target) : "Panel", status = page.getByRole("status");
  const says = async (text: string) => assert.equal(await status.innerText(), text);
  await page.getByText(`Opening ${name}…`).waitFor();
  await page.clock.fastForward(16_000);
  await says(`Still opening ${name}. The first time takes longest.`);
  await page.clock.fastForward(45_000);
  await says("This is taking longer than usual. You can go back and open it again later.");
  assert(await page.getByRole("link", { name: routed ? "Back to canvas" : "Back to project" }).isVisible());
  assert.equal(builds, 1, "A slow build does not start another");
  waiting.resolve();
  await button("Try again").waitFor();
  assert.equal(await page.getByText(/longer than usual/).count(), 0);
  // The next try has a clock of its own.
  await button("Try again").click();
  await button("Try again").waitFor();
  check();
  await page.close();
  console.log("PASS slow preview · one request, honest progress, exit and retry");
}

async function proof() {
  const bundle = await ownerPage(true);
  const browser = await launchBrowser();
  try {
    await firstRun(browser, bundle);
    await staticPages(browser, bundle);
    await Promise.all([
      ...(["retry", "early picture", "new search"] as const).map(how => exactPage(browser, bundle, how)),
      ...(["saved", "build", "same"] as const).map(how => canvasReturn(browser, bundle, how)),
      ...[true, false].map(routed => slowBuild(browser, bundle, routed)),
    ]);
    await Promise.all((["page", "page's file", "part", "only match"] as const).flatMap(what =>
      (["nothing", "a new design", "values"] as const).map(brings => linkAsks(browser, bundle, what, brings))));
  } finally { await browser.close(); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
