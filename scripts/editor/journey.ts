/** A real Workshop and owner HTTP client, with GitHub and sandbox transport replaced locally. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Browser } from "playwright";
import { CloudError } from "../../lib/cloud/edits";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { DesignError } from "../../lib/editor/session";
import { testStore } from "../cloud/test-store";
import { launchBrowser, selectInArtboard } from "./browser";
import { expectSize, origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild } from "./test-build";

const fixture = {
  repo: "studio/checkout", commit: "a".repeat(40), root: "", route: "/", file: "src/Checkout.jsx",
  files: Object.fromEntries(["package.json", "package-lock.json", "index.html", "src/main.jsx", "src/Checkout.jsx"]
    .map(file => [file, readFileSync("scripts/cloud/runner/vite/" + file)])),
};

async function journey(browser: Browser, app: typeof fixture) {
  const { repo, commit, root, route, file, files } = app;
  const { auth, project, projectId } = await testStore(commit, repo, root);
  const store = cloudStore(auth as never, project);
  const services: WorkshopServices = {
    role: "owner", origin, store, head: async () => commit, source: async () => files,
    build: input => testBuild(input, [], /unrelated-sibling/, { framework: "vite", measure() {} }),
  };
  const bundle = await ownerPage(true, true);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let offline = false;
  async function tab() {
    const page = await context.newPage();
    const ui = await serveOwner(page, bundle, async () => assert.fail("Expected HTTP"));
    await page.route(origin + "/api/cloud/editor", async request => {
      const body = hostedRequest.parse(request.request().postDataJSON());
      if (offline && body.action === "sync") return request.abort();
      try {
        return request.fulfill({ json: await hostedSession(services, body) });
      } catch (error) {
        if (!(error instanceof DesignError || error instanceof CloudError)) throw error;
        return request.fulfill({ status: error.status, json: { error: error.message } });
      }
    });
    return { page, ...ui };
  }

  const first = await tab();
  try {
    await first.page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, route, canvas: "flora" }));
    await first.button("Run and open").click();
    await first.title.waitFor({ timeout: 100_000 });
    const url = first.page.url();
    const part = await first.title.getAttribute("data-studio-part");
    assert(part?.startsWith(file + "#"));
    await first.page.waitForTimeout(500);
    await selectInArtboard(first.page, first.title);
    offline = true;
    await first.field.fill("43");
    await first.field.press("Enter");
    await expectSize(first.title, 43);
    await first.button("Retry saving").waitFor();
    first.check();
    await first.page.close();

    offline = false;
    const second = await tab();
    await second.page.goto(url);
    await expectSize(second.title, 43);
    assert.equal(await second.title.getAttribute("data-studio-part"), part);
    second.check();
    console.log("PASS", repo, "offline edit survived closing the tab");
  } finally { await context.close(); }
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const browser = await launchBrowser();
  try { await journey(browser, fixture); } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
