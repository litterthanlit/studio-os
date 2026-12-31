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
  } finally { await browser.close(); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
