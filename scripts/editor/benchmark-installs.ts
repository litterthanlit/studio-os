/** Measure the owner clicking Run through the painted component. Each run
 * gets an empty npm cache, fresh project and empty simulated drive. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Browser } from "playwright";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore, installStore } from "../../lib/editor/cloud/store";
import { testStore } from "../cloud/test-store";
import { fixture, nextFixtures, type NextFixture } from "./benchmark-fixtures";
import { launchBrowser } from "./browser";
import { painted, probe, type Probe } from "./measure-frame";
import { origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild, type BuildTimes } from "./test-build";

const { values } = parseArgs({ options: {
  runs: { type: "string", default: "10" }, rtt: { type: "string", default: "40" },
} });
const runs = Number(values.runs), rtt = Number(values.rtt);
assert(Number.isInteger(runs) && runs >= 1 && Number.isInteger(rtt) && rtt >= 0);

async function measure(browser: Browser, bundle: ReturnType<typeof ownerPage>, name: NextFixture, cache: boolean) {
  const { files, file, size, root } = fixture(name);
  const commit = "a".repeat(40);
  const { auth, project, projectId, ownerId } = await testStore(commit, "test/" + name, root);
  const builds: BuildTimes[] = [], cleanup: (() => Promise<void>)[] = [];
  const drives = mkdtempSync(join(tmpdir(), "studio-drives-"));
  const services: WorkshopServices = {
    store: cloudStore(auth as never, project), origin, role: "owner", source: async () => files, head: async () => commit,
    installs: cache ? pin => installStore(auth as never, project, ownerId, pin) : undefined,
    build: input => testBuild(input, [root, "packages/content", "packages/labels"], /private-value|apps\/other/, {
      framework: "next", drives, cold: true, measure: times => builds.push(times), cleanup: fn => cleanup.push(fn),
    }),
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript(probe);
    const { button, title, check } = await serveOwner(page, bundle, async body => {
      if (rtt) await delay(rtt);
      return hostedSession(services, hostedRequest.parse(body));
    });
    const visible = async () => {
      await page.locator(".object iframe, [role=alert]").first().waitFor({ timeout: 200_000 });
      if (await page.getByRole("alert").count()) assert.fail(await page.getByRole("alert").first().innerText());
      const at = await painted(title, size);
      assert.equal(await title.innerText(), root ? "Spring harvest" : "To get started, edit the page.tsx file.");
      const frame = page.frameLocator(".object iframe");
      if (name === "next-common") await frame.locator("svg.book.size-4").waitFor();
      if (root) await frame.getByText("Line 800", { exact: true }).waitFor({ state: "attached" });
      check();
      return at;
    };
    const open = async (fresh: boolean) => {
      const query = new URLSearchParams({ projectId, file, ...(fresh ? { fresh: "1" } : {}) });
      await page.goto(origin + "/cloud/editor?" + query);
      await button("Run & share in Studio").click();
      const openMs = await visible() - await page.evaluate(() => (window as unknown as Probe).clickAt);
      assert.equal(builds.length, fresh ? 2 : 1);
      const build = builds.at(-1)!;
      assert.equal(build.hit, fresh, JSON.stringify(build));
      assert.equal(build.installWallMs === 0, fresh);
      assert(build.viteMs > 0 && build.protectMs > 0);
      return { openMs, ...build };
    };
    const first = await open(false);
    if (!cache) return { control: first };
    assert(first.saveMs && first.archiveBytes, JSON.stringify(first));
    await page.reload();
    const reloadMs = await visible() - await page.evaluate(() => performance.timeOrigin);
    assert.equal(builds.length, 1, "Reload should use the existing saved page");
    const repeat = await open(true);
    assert(repeat.restoreMs && repeat.archiveBytes === first.archiveBytes);
    return { first, repeat, reloadMs };
  } finally {
    await page.close();
    for (const remove of cleanup) await remove();
    rmSync(drives, { recursive: true, force: true });
  }
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  process.env.SITE_URL = origin;
  // The fake project's cleanup callback must stay local even on a failed assertion.
  globalThis.fetch = async url => {
    assert.equal(url, origin + "/api/cloud/editor/expire");
    return new Response(null, { status: 204 });
  };
  await buildEditorRunner(process.cwd());
  const bundle = ownerPage(true);
  const browser = await launchBrowser();
  try {
    console.error({ node: process.version, browser: browser.version(), rtt, runs,
      offlineBuild: !!process.env.STUDIO_EDITOR_BUILD_WRAPPER });
    for (let run = 1; run <= runs; run++) {
      for (const name of nextFixtures) {
        const one = (cache: boolean) => measure(browser, bundle, name, cache);
        const row = { name, run, ...await one(run % 2 === 0), ...await one(run % 2 !== 0) };
        console.log(JSON.stringify(row, (_, v) => typeof v === "number" ? Math.round(v * 10) / 10 : v));
      }
    }
  } finally { await browser.close(); }
}

// The simulated Convex scheduler still has 24-hour expiry timers.
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
