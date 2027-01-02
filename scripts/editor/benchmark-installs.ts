/** Measure the owner clicking Run through the painted component. Each run
 * gets an empty npm cache, fresh project and empty simulated drive. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Browser } from "playwright";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore, installStore } from "../../lib/editor/cloud/store";
import { testDatabase, testStore } from "../cloud/test-store";
import { fixture, nextFixtures, type NextFixture } from "./benchmark-fixtures";
import { launchBrowser } from "./browser";
import { painted, probe } from "./measure-frame";
import { origin, serveOwner } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild, type BuildTimes } from "./test-build";

const { values } = parseArgs({ options: {
  runs: { type: "string", default: "10" }, rtt: { type: "string", default: "40" },
} });
const runs = Number(values.runs), rtt = Number(values.rtt);
assert(Number.isInteger(runs) && runs >= 1 && Number.isInteger(rtt) && rtt >= 0);

// Keep one scheduler for the whole run. Each fixture still gets a fresh
// owner, project and install. Replacing convex-test while its timers are
// pending would run an earlier project's expiry against the wrong database.
const db = testDatabase();

// Linux fields 16 and 17 count CPU for finished children, including the
// parallel npm jobs and tar. Browser and server stay alive outside this span.
const tickMs = process.platform === "linux" ? 1000 / Number(execFileSync("getconf", ["CLK_TCK"])) : 0;
function childCpuMs() {
  if (!tickMs) return 0;
  const stat = readFileSync("/proc/self/stat", "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
  return (Number(fields[13]) + Number(fields[14])) * tickMs;
}

async function measure(browser: Browser, bundle: Awaited<ReturnType<typeof ownerPage>>, name: NextFixture, cache: boolean) {
  process.env.STUDIO_EDITOR_SAVED_INSTALLS = cache ? "1" : "0";
  const { files, file, size, root } = fixture(name);
  const commit = "a".repeat(40);
  const { auth, project, projectId, ownerId } = await testStore(commit, "test/" + name, root, db);
  const builds: (BuildTimes & { cpuMs?: number })[] = [], cleanup: (() => Promise<void>)[] = [];
  const drives = mkdtempSync(join(tmpdir(), "studio-drives-"));
  const services: WorkshopServices = {
    store: cloudStore(auth as never, project), origin, role: "owner", source: async () => files, head: async () => commit,
    installs: pin => installStore(auth as never, project, ownerId, pin),
    build(input) {
      const start = childCpuMs();
      return testBuild(input, [root, "packages/content", "packages/labels"], /private-value|apps\/other/, {
        framework: "next", drives, cold: true, cleanup: fn => cleanup.push(fn),
        measure: times => builds.push({ ...times, cpuMs: tickMs ? childCpuMs() - start : undefined }),
      });
    },
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript(probe);
    let asked = 0;
    const { button, title, check } = await serveOwner(page, bundle, async body => {
      const input = hostedRequest.parse(body);
      if (input.action === "build") asked = Date.now();
      if (rtt) await delay(rtt);
      return hostedSession(services, input);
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
      if (!fresh) await button("Open").click();
      const openMs = await visible() - asked;
      assert.equal(builds.length, fresh ? 2 : 1);
      const build = builds.at(-1)!;
      assert.equal(build.hit, fresh, JSON.stringify(build));
      assert.equal(build.installWallMs === 0, fresh);
      assert(build.viteMs > 0 && build.protectMs > 0);
      return { openMs, ...build };
    };
    const first = await open(false);
    if (!cache) {
      assert(!first.saveMs && !first.archiveBytes);
      return { control: first };
    }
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
  const bundle = await ownerPage(true);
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
