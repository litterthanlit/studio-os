/** A page chosen by its picture must win over the first 60 search results. */
import assert from "node:assert/strict";
import { launchBrowser } from "./browser";
import { origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { pageTitle } from "../../lib/editor/cloud/pages";

async function proof() {
  const bundle = await ownerPage(true);
  const browser = await launchBrowser();
  try {
    const target = "/orders/custom-checkout";
    const picker = origin + "/cloud/editor?projectId=shop";
    const candidate = (route: string) => ({
      name: "default", file: "app" + route + "/page.tsx", pin: route, route, props: [],
    });
    const first = [candidate("/orders/[id]"), ...Array.from({ length: 59 }, (_, i) => candidate("/p" + i))];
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
