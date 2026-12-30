/** npm run benchmark:editor -- --runs=5 --out=build/editor-stats.json
 * Real owner UI, Convex functions, pinned npm installs, sealed components and Keep.
 * Identity, GitHub, provider, firewall and per-request latency are local test doubles.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import type { Browser, Locator, Page } from "playwright";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { STUDIO_EDITOR_APP_HTML } from "../../lib/mcp-apps/studio-editor-app-html";
import { testStore } from "../cloud/test-store";
import { launchBrowser } from "./browser";
import common from "./next-common.json";
import { origin, serveOwner, expectSize } from "./owner-browser";
import { ownerPage } from "./owner-page";
import { testBuild, type BuildTimes } from "./test-build";

const { values } = parseArgs({ options: {
  runs: { type: "string", default: "3" }, rtt: { type: "string", default: "40" }, out: { type: "string" },
} });
const runs = Number(values.runs), rtt = Number(values.rtt);
assert(Number.isInteger(runs) && runs >= 1 && Number.isInteger(rtt) && rtt >= 0);
const bytes = (s: string) => ({ raw: Buffer.byteLength(s), gzip: gzipSync(s).length });
const round = (n: number) => Math.round(n * 10) / 10;
const percentile = (ns: number[], p: number) => [...ns].sort((a, b) => a - b)[Math.ceil(ns.length * p) - 1];
const fixtures = ["vite", "fresh-next", "next-common", "large"] as const;
type Fixture = typeof fixtures[number];

function fixture(name: Fixture) {
  const next = name === "fresh-next" || name === "next-common";
  const dir = next ? "scripts/editor/fresh-next" : "scripts/cloud/runner/vite";
  const file = next ? "app/page.tsx" : "src/Checkout.jsx";
  const files: Record<string, Buffer> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const key = relative(dir, path).replaceAll("\\", "/").replace(/\.fixture$/, "");
    if (entry.isFile() && !/(^|\/)(node_modules|\.)/.test(key)) files[key] = readFileSync(path);
  }
  if (next) assert(files["eslint.config.mjs"], "Use the generated Next.js lint config");
  if (name === "next-common") {
    // The exact npm --save-exact additions to the starter lock. Keep one
    // copy of the other 442 entries and actually render both dependencies.
    const pkg = JSON.parse(files["package.json"].toString());
    const lock = JSON.parse(files["package-lock.json"].toString());
    for (const [id, entry] of Object.entries(common)) {
      pkg.dependencies[id] = lock.packages[""].dependencies[id] = entry.version;
      lock.packages["node_modules/" + id] = entry;
    }
    files["package.json"] = Buffer.from(JSON.stringify(pkg, null, 2));
    files["package-lock.json"] = Buffer.from(JSON.stringify(lock, null, 2));
    files[file] = Buffer.from('import { BookOpen } from "lucide-react";\nimport clsx from "clsx";\n' +
      files[file].toString().replace("Documentation", '<BookOpen className={clsx("book", "size-4")} /> Documentation'));
  }
  // Distinct editable source parts plus a repeated list, both in the live frame.
  if (name === "large") files[file] = Buffer.from(`import React from "react";
export default function Report() {
  return <main style={{ padding: 24 }}>
    <h1 style={{ fontSize: 32 }}>Quarterly results</h1>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(6,1fr)" }}>
      ${Array.from({ length: 800 }, (_, n) => `<span>Line ${n + 1}</span>`).join("\n")}
      {Array.from({length: 1500}, (_, i) => <div key={i}><b>{i}</b><span> units</span></div>)}
    </div>
  </main>;
}`);
  return { next, files, file, size: next ? 30 : name === "large" ? 32 : 52 };
}

// One clock across the owner and its opaque frame. Count distinct *computed*
// sizes at animation frames, not pointer events or the slider's label.
type Sample = { at: number; px: number };
type Probe = Window & { samples: Sample[]; inputs: Sample[]; clickAt: number; downAt: number; upAt: number; writes: number };
function probe() {
  const w = window as unknown as Probe;
  w.samples = [];
  w.inputs = [];
  if (window === window.top) {
    addEventListener("click", () => { w.clickAt = performance.timeOrigin + performance.now(); }, true);
    addEventListener("pointerdown", () => { w.writes = 0; w.downAt = performance.timeOrigin + performance.now(); }, true);
    addEventListener("pointerup", () => { w.upAt = performance.timeOrigin + performance.now(); }, true);
    for (const method of ["setItem", "removeItem", "clear"] as const) {
      Reflect.set(Storage.prototype, method, new Proxy(Storage.prototype[method], {
        apply(original, self, args) {
          if (w.downAt > (w.upAt ?? 0)) w.writes++;
          return Reflect.apply(original, self, args);
        },
      }));
    }
    addEventListener("input", e => {
      const field = e.target as HTMLInputElement;
      if (field.getAttribute("aria-label") === "Type size value")
        w.inputs.push({ at: performance.timeOrigin + performance.now(), px: Number(field.value) });
    }, true);
  } else {
    void (async () => {
      for (;;) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const el = document.querySelector("h1");
        if (el && el.offsetHeight && document.fonts.status === "loaded") {
          const px = parseFloat(getComputedStyle(el).fontSize);
          if (w.samples.at(-1)?.px !== px) w.samples.push({ at: performance.timeOrigin + performance.now(), px });
        }
      }
    })();
  }
}
async function painted(title: Locator, px: number) {
  return title.evaluate(async (_, px) => {
    for (let i = 0; i < 180; i++) {
      const last = (window as unknown as Probe).samples.at(-1);
      if (last?.px === px) return last.at;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Missing frame at " + px + "px. Saw " + JSON.stringify((window as unknown as Probe).samples.slice(-5)));
  }, px);
}

async function heapMiB(page: Page) {
  // A cross-process frame has a different JS heap. Count each isolate once.
  const owner = await page.context().newCDPSession(page);
  try {
    await owner.send("HeapProfiler.collectGarbage");
    let total = (await owner.send("Runtime.getHeapUsage")).usedSize;
    await owner.send("DOM.enable");
    const { root } = await owner.send("DOM.getDocument", { depth: -1, pierce: true });
    const frame = await owner.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".object iframe" });
    if (!(await owner.send("DOM.describeNode", frame)).node.contentDocument) {
      const child = await (await page.locator(".object iframe").elementHandle()).contentFrame();
      assert(child);
      const cdp = await page.context().newCDPSession(child);
      try {
        await cdp.send("HeapProfiler.collectGarbage");
        total += (await cdp.send("Runtime.getHeapUsage")).usedSize;
      } finally { await cdp.detach(); }
    }
    return total / 2 ** 20;
  } finally { await owner.detach(); }
}

async function measure(browser: Browser, bundle: ReturnType<typeof ownerPage>, name: Fixture) {
  const { next, files, file, size } = fixture(name);
  const commit = "a".repeat(40);
  const { auth, project, projectId } = await testStore(commit, "test/" + name);
  const store = cloudStore(auth as never, project);
  const builds: BuildTimes[] = [], calls: string[] = [];
  const services: WorkshopServices = {
    store, origin, role: "owner", source: async () => files, head: async () => commit,
    build: input => testBuild(input, [], /private-value/, {
      framework: next ? "next" : "vite", measure: times => builds.push(times),
    }),
  };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript(probe);
    let saves = 0;
    const { button, field, title, select, loaded, check } = await serveOwner(page, bundle, async body => {
      const input = hostedRequest.parse(body);
      calls.push(input.action);
      if (rtt) await delay(rtt);
      const result = await hostedSession(services, input);
      if (input.action === "sync" && input.steps?.length) saves++;
      return result;
    });
    const saved = async (count: number) => {
      for (let i = 0; i < 500 && saves < count; i++) await delay(10);
      assert.equal(saves, count, "Each edit should save exactly once");
    };
    const start = () => page.evaluate(() => (window as unknown as Probe).clickAt);
    const timeout = 200_000;
    await page.goto(origin + "/cloud/editor?" + new URLSearchParams({ projectId, file }));
    await button("Run & share in Studio").click();
    await page.locator(".object iframe, [role=alert]").first().waitFor({ timeout });
    if (await page.getByRole("alert").count()) assert.fail(await page.getByRole("alert").first().innerText());
    const firstMs = await painted(title, size) - await start();
    if (name === "next-common") await page.frameLocator(".object iframe").locator("svg.book.size-4").waitFor();
    const initial = [bundle.html, ...Array.from(loaded, path => bundle.scripts.get(path)!)].map(bytes);
    const initialBytes = initial.reduce((sum, b) => sum + b.raw, 0);
    const initialGzip = initial.reduce((sum, b) => sum + b.gzip, 0);
    const design = new URL(page.url()).searchParams.get("designId")!;
    const component = bytes((await page.locator(".object iframe").getAttribute("srcdoc"))!);
    const parts = Object.keys(((await store.read(design))!.doc as { parts: object }).parts).length;
    if (name === "large") assert(parts >= 800);
    calls.length = 0;
    await page.reload();
    const repeatMs = await painted(title, size) - await page.evaluate(() => performance.timeOrigin);
    const repeatCalls = calls.filter(c => c === "page").length;
    assert.equal(builds.length, 1, "Reload must reuse the saved page");
    await select();
    await page.waitForTimeout(600);
    const box = (await page.locator("#s-font").boundingBox())!;
    const move = (fraction: number, steps: number) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps });
    await move(0.1, 1);
    calls.length = 0;
    await page.mouse.down();
    for (const end of [0.9, 0.1, 0.9]) await move(end, 40);
    assert.deepEqual(calls, [], "A request left during the drag");
    await page.mouse.up();
    await saved(1);
    const [down, up, writes] = await page.evaluate(() => {
      const w = window as unknown as Probe;
      return [w.downAt, w.upAt, w.writes];
    });
    assert.equal(writes, 0, "Browser storage was written during the drag");
    const frames = await title.evaluate(() => (window as unknown as Probe).samples);
    const visible = frames.filter(f => f.at >= down && f.at <= up);
    assert(visible.length > 10, "The component must change under the pointer");
    const dragFps = 1000 * visible.length / (up - down);
    const frameP95Ms = percentile(visible.slice(1).map((v, i) => v.at - visible[i].at), 0.95);
    const beforeMiB = await heapMiB(page);
    const typing: number[] = [];
    for (let n = 0; n < 50; n++) {
      const px = 24 + n % 20;
      await field.selectText();
      await page.keyboard.type(String(px));
      const at = await painted(title, px); // before Enter
      const input = await page.evaluate(() => (window as unknown as Probe).inputs.at(-1)!);
      assert.equal(input.px, px);
      assert(at >= input.at);
      typing.push(at - input.at);
      await page.keyboard.press("Enter");
      await saved(n + 2);
    }
    const afterMiB = await heapMiB(page);
    await button("Keep").click();
    await button("Copy the patch").waitFor({ timeout });
    const rebuilt = page.frameLocator('iframe[title="Built with the change"]').locator("h1");
    const original = page.frameLocator('iframe[title="In the code now"]').locator("h1");
    const keepMs = Math.max(await painted(original, size), await painted(rebuilt, 33)) - await start();
    await expectSize(title, 33);
    assert.equal(builds.length, 2, "Keep must check a fresh build");
    const draft = (await store.draft(design))!;
    assert.equal(draft.change.unresolved.length, 0);
    assert.match(draft.change.diff, /fontSize.*33/);
    check();
    const [first, keep] = builds;
    assert(first.lockEntries > 0 && first.lockEntries === keep.lockEntries);
    return Object.fromEntries(Object.entries({ firstMs, repeatMs, repeatCalls, dragFps, frameP95Ms,
      typingP50Ms: percentile(typing, 0.5), typingP95Ms: percentile(typing, 0.95),
      keepMs, beforeMiB, afterMiB, growthMiB: afterMiB - beforeMiB,
      parts, initialBytes, initialGzip, componentBytes: component.raw, componentGzip: component.gzip,
      lockEntries: first.lockEntries, installMs: first.installWallMs, appMs: first.appMs, toolsMs: first.toolsMs, viteMs: first.viteMs,
      keepInstallMs: keep.installWallMs, keepViteMs: keep.viteMs,
    }).map(([key, n]) => [key, round(n)]));
  } finally { await page.close(); }
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const bundle = ownerPage(true);
  const browser = await launchBrowser();
  try {
    const environment = { cpu: cpus()[0].model, node: process.version, browser: browser.version(),
      platform: process.platform, runs, rtt, wrapper: !!process.env.STUDIO_EDITOR_BUILD_WRAPPER,
      workshop: [bundle.html, ...bundle.scripts.values()].map(bytes).reduce((a, b) =>
        ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip })), chat: bytes(STUDIO_EDITOR_APP_HTML) };
    console.log(environment);
    const samples: Record<string, Record<string, number>[]> = {};
    const medians: Record<string, Record<string, number>> = {};
    for (const name of fixtures) {
      const rows: Record<string, number>[] = [];
      samples[name] = rows;
      for (let i = runs === 1 ? 1 : 0; i <= runs; i++) {
        const row = await measure(browser, bundle, name);
        console.log(name, i || "warm-up", JSON.stringify(row));
        if (i) rows.push(row);
      }
      medians[name] = Object.fromEntries(Object.keys(rows[0]).map(k => [k, percentile(rows.map(r => r[k]), 0.5)]));
    }
    console.table(medians);
    if (values.out) writeFileSync(values.out, JSON.stringify({ environment, medians, samples }, null, 2) + "\n");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
