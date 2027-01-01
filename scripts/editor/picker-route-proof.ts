/** A page chosen by its picture must win over the first 60 search results. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hostedSession, type Catalog } from "../../lib/editor/cloud/session";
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

// A click would scroll the button into view and hide a clipped permission question.
async function firstRun(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent("<body style='margin:0'>" + renderToStaticMarkup(createElement(Home)));
  const image = "data:image/jpeg;base64," + (await page.screenshot({ type: "jpeg" })).toString("base64");
  const geist = readFileSync("prototypes/matter-editor/geist.woff2").toString("base64");
  const html = bundle.html + `<style>@font-face{font-family:GeistSans;src:url(data:font/woff2;base64,${geist});font-weight:100 900}</style>`;
  const unexpected: string[] = [];
  const { button, check } = await serveOwner(page, { ...bundle, html }, async body => {
    const { action } = body as { action: string };
    if (action === "screens") return { screens: [{ route: "/", image }] };
    if (action === "recent") return { recent: [] };
    if (action === "catalog") return {
      repo: "flora/tea-shop", root: "", commit: "a".repeat(40), install: "npm ci", next: true,
      prepare: [], workspaces: [], omitted: [], candidates: [{ route: "/", file: "app/page.tsx", name: "default", pin: "home", props: [] }],
    };
    unexpected.push(action);
    throw new Error("No run before consent");
  });
  const clipped: string[] = [];
  for (const [width, height] of [[1366, 850], [1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/cloud/editor?projectId=shop&canvas=demo&route=/");
    const run = button("Run and open");
    await run.waitFor();
    await page.getByRole("heading", { name: "Home" }).waitFor();
    const picture = page.locator("main img");
    await picture.evaluate(el => (el as HTMLImageElement).decode());
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    if (evidence) await page.screenshot({ path: join(evidence, `permission-home-${width}.png`) });
    assert(await picture.isVisible());
    assert(await page.getByRole("link", { name: "What Studio reads, runs and stores" }).isVisible());
    if (width === 390) {
      await page.getByText("What runs", { exact: true }).press("Space");
      await page.getByText("vite build", { exact: true }).waitFor();
      await page.keyboard.press("Tab");
      assert(await run.evaluate(el => document.activeElement === el), "Reach Run after reading the details");
    }
    const box = (await run.boundingBox())!;
    if (box.y < 0 || box.y + box.height > height || box.x < 0 || box.x + box.width > width)
      clipped.push(`${width}×${height} Run and open ends at ${box.y + box.height}px`);
  }
  check();
  await page.close();
  assert.deepEqual(unexpected, [], "Reviewing the question never runs the page");
  assert.deepEqual(clipped, []);
  console.log("PASS Home permission fits on laptops and remains reachable after expanding details on a phone");
}

async function proof() {
  const bundle = await ownerPage(true);
  const browser = await launchBrowser();
  try {
    await firstRun(browser, bundle);
    const target = "/orders/custom-checkout";
    const picker = origin + "/cloud/editor?projectId=shop";
    const candidate = (route: string) => ({
      name: "default", file: "app" + route + "/page.tsx", pin: route, route, props: [],
    });
    const first = [candidate("/orders/[id]"), ...Array.from({ length: 59 }, (_, i) => candidate("/p" + i))];
    // The catalog comes from the actual in-scope source list. A missing export must never
    // let the neighboring detail page inherit this click or an earlier permission.
    const fixed = "/orders/new";
    const dynamicPage = candidate("/orders/[id]");
    const failures: string[] = [];
    for (const root of ["", "web", "apps/shop"]) for (const how of ["saved", "approved", "omitted", "no default", "js", "inline"]) {
      const { auth, project, projectId } = await testStore("a".repeat(40), "test/shop", root);
      const store = cloudStore(auth as never, project);
      const files = appFiles(root);
      const prefix = root && root + "/";
      const file = prefix + candidate(fixed).file;
      files[prefix + dynamicPage.file] = Buffer.from("export default function Detail() { return <h1>Order</h1> }");
      if (root) files["app/orders/42/page.mdx"] = Buffer.from("# Outside this app");
      if (how === "inline") files[file] = Buffer.from("'use client'; export default function New() { return <h1>New</h1> }");
      else if (how === "js") files[prefix + "app/orders/new/page.js"] = Buffer.from("export default function New() { return null }");
      else if (how === "no default") files[file] = Buffer.from("export function New() { return <h1>New</h1> }");
      else if (how !== "omitted") files[prefix + "app/orders/new/page.mdx"] = Buffer.from("# New order");
      const page = await browser.newPage();
      const denied = async (): Promise<never> => assert.fail("Route discovery cannot run a build");
      let builds = 0;
      const { check, button } = await serveOwner(page, bundle, async body => {
        const { action, route } = body as { action: string; route?: string };
        if (action === "catalog") {
          const catalog = await hostedSession({
            store, origin, role: "owner", head: async link => link.baseSha, build: denied,
            source: async (_, omitted) => {
              if (how === "omitted") omitted?.push(file);
              return files;
            },
          }, { action, projectId, words: "", route }) as Catalog;
          assert.deepEqual(catalog.sharedFiles, root === "web" ? ["styles/base.css"] : []);
          assert.deepEqual(catalog.workspaces, root === "apps/shop" ? [root, "packages/content", "packages/labels"] : []);
          return catalog;
        }
        if (action === "screens") return { screens: [{ route: dynamicPage.route, image: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" }] };
        if (action === "recent") return { recent: how === "saved" ? [{
          ...dynamicPage, designId: "orders1234", edited: false, updatedAt: 1,
        }] : [] };
        if (action === "build") { builds++; return { designId: "orders1234" }; }
        if (action === "page") throw new Error("End of route test");
        assert.fail("Unexpected action " + action);
      });
      if (how === "approved") {
        // A genuine detail path still opens and asks the first time.
        await page.goto(picker + "&route=/orders/42");
        await button("Run and open").click();
        await page.waitForURL(url => url.searchParams.has("designId"));
        assert.equal(builds, 1);
        builds = 0;
      }
      await page.route(origin + "/canvas", route => route.fulfill({ contentType: "text/html",
        body: `<iframe data-open-page='${JSON.stringify(["shop", fixed])}' src="${picker}&canvas=demo&item=original&route=${fixed}"></iframe>` }));
      await page.goto(origin + "/canvas");
      const editor = page.frameLocator("iframe");
      if (how === "inline") {
        await editor.getByRole("button", { name: "Run and open" }).waitFor();
        const title = await editor.getByRole("heading", { level: 1 }).innerText();
        if (title !== pageTitle(fixed)) failures.push("Inline page opened " + title);
      } else {
        const alert = editor.getByRole("alert");
        const result = how === "saved" || how === "approved" ? alert : alert.or(editor.getByRole("button", { name: "Run and open" }));
        const message = await result.first().innerText();
        if (builds) failures.push("Earlier consent ran the detail page instead of " + fixed);
        if (page.frames().some(f => f.url().includes("designId="))) failures.push(how + " opened a different screen");
        if (!message.includes(fixed) || !/choose another page/i.test(message)) failures.push(how + " offered no recovery for " + fixed);
        if (!await editor.getByRole("link", { name: "Back to canvas" }).isVisible()) failures.push(how + " lost Back to canvas");
      }
      check();
      await page.close();
    }
    assert.deepEqual(failures, []);
    console.log("PASS a static page always outranks a saved or previously approved detail page in root, shared and workspace apps");
    for (const how of ["retry", "early picture", "new search"]) {
      const page = await browser.newPage();
      const loading = Promise.withResolvers<void>();
      const requests: (string | undefined)[] = [];
      const { check, button } = await serveOwner(page, bundle, async body => {
        const { action, route } = body as { action: string; route?: string };
        if (action === "recent") return { recent: [] };
        if (action === "screens") return { screens: [{ route: target, image: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" }] };
        assert.equal(action, "catalog", "No page runs before consent");
        requests.push(route);
        if (requests.length === 1) {
          if (how === "early picture") await loading.promise;
          else throw new Error("Connection failed");
        }
        return { repo: "studio/shop", root: "", commit: "a".repeat(40), install: "npm ci", prepare: [], workspaces: [],
          omitted: [], candidates: route === target ? [...first, candidate(target)] : first, more: !route };
      });
      await page.goto(picker + (how === "early picture" ? "" : "&route=" + encodeURIComponent(target)));
      if (how === "early picture") {
        await page.getByRole("region", { name: "Pages" }).getByRole("button").click();
        loading.resolve();
      } else {
        const retry = button("Try again to load all components");
        await retry.waitFor();
        if (how === "retry") await retry.click();
        else {
          await page.getByRole("search").getByRole("textbox").fill("p5");
          await button("Find").click();
        }
      }
      if (how === "new search") {
        await page.getByRole("region", { name: "Pages" }).getByRole("button").first().waitFor();
        assert.equal(await button("Run and open").count(), 0, "A new search cancels the old request");
      } else {
        await button("Run and open").waitFor();
        assert.equal(await page.locator("h1").innerText(), pageTitle(target), how + " selected the wrong page");
        assert.equal(requests.at(-1), target);
      }
      check();
      await page.close();
      console.log("PASS exact page despite a partial catalog · " + how);
    }

    // A dynamic matcher alone also answers the static path. Choosing it
    // explicitly should go back to a different capture, including after search.
    for (const how of ["saved", "build", "same"]) {
      const page = await browser.newPage();
      const fixed = candidate("/orders/new");
      const dynamic = candidate("/orders/[id]");
      const { check, button } = await serveOwner(page, bundle, async body => {
        const { action, words } = body as { action: string; words?: string };
        if (action === "recent") return { recent: how === "saved" ? [{
          ...dynamic, designId: "orders1234", edited: false, updatedAt: 1,
        }] : [] };
        if (action === "catalog") return {
          repo: "studio/shop", root: "", commit: "a".repeat(40), install: "npm ci", prepare: [], workspaces: [],
          omitted: [], candidates: words ? [dynamic] : [fixed, dynamic],
        };
        if (action === "screens") return { screens: [] };
        if (action === "build") return { designId: "orders1234" };
        if (action === "page") throw new Error("End of route test");
        assert.fail("Unexpected action " + action);
      });
      const asked = how === "same" ? "/orders/42" : fixed.route;
      await page.goto(picker + "&canvas=demo&item=original&route=" + encodeURIComponent(asked));
      await button("Run and open").waitFor();
      if (how !== "same") {
        await button("Components").click();
        if (how === "build") {
          await page.getByRole("search").getByRole("textbox").fill("orders");
          await button("Find").click();
          await page.getByRole("region", { name: "Pages" }).getByRole("button").nth(1).waitFor({ state: "detached" });
        }
        await page.getByRole("region", { name: "Pages" }).getByRole("button")
          .filter({ hasText: pageTitle(dynamic.route) }).click();
      }
      if (how !== "saved") await button("Run and open").click();
      await page.waitForURL(url => url.searchParams.has("designId"));
      const address = new URL(page.url()).searchParams;
      assert.deepEqual([address.get("item"), address.get("screen")], how === "same"
        ? ["original", null] : [null, dynamic.route], "Wrong canvas target after " + how);
      check();
      await page.close();
      console.log("PASS exact canvas return · " + how);
    }

    // A long wait must say what is pending and where to find the result.
    for (const routed of [true, false]) {
      const page = await browser.newPage();
      await page.clock.install();
      const waiting = Promise.withResolvers<void>();
      let builds = 0;
      const { check, button } = await serveOwner(page, bundle, async body => {
        const { action } = body as { action: string };
        if (action === "recent") return { recent: [] };
        if (action === "screens") return { screens: [] };
        if (action === "build") {
          builds++;
          await waiting.promise;
          throw new Error("The sandbox timed out.");
        }
        assert.equal(action, "catalog");
        return { repo: "studio/shop", root: "", commit: "a".repeat(40), install: "npm ci", prepare: [], workspaces: [],
          omitted: [], candidates: [routed ? candidate(target) : { name: "Panel", file: "src/Panel.tsx", pin: "panel", props: [] }] };
      });
      await page.goto(picker + (routed ? "&canvas=shop&route=" + encodeURIComponent(target) : "&file=src%2FPanel.tsx"));
      await button("Run and open").click();
      await page.getByText(/^Building /).waitFor();
      const help = page.getByText(routed ? /open this page again/ : /If the preview finishes, you’ll find it in Recent/);
      assert.equal(await help.count(), 0, "Stay quiet on a quick build");
      await page.clock.fastForward(16_000);
      assert(await help.isVisible(), "A slow build should explain how to leave and where to find the result");
      const back = routed ? "Back to canvas" : "Back to project";
      assert(await page.getByRole("link", { name: back }).isEnabled());
      assert((await help.innerText()).includes(back));
      assert.equal(builds, 1, "A slow build does not start another");
      waiting.resolve();
      await button("Try again").waitFor();
      assert.equal(await help.count(), 0);
      check();
      await page.close();
      console.log("PASS slow preview · one request, honest progress, exit and retry");
    }
  } finally { await browser.close(); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
