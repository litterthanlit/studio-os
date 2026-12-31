/** Offline: tsx --conditions=import scripts/cloud/play-art-journey.ts [pinned wavr checkout]
 * The real React editor and real WebGL, with the Convex test store, loopback
 * renderers, and an in-memory MCP client. No repo installs or live accounts. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { CloudError, exactEdits, parseCloudRequest } from "../../lib/cloud/edits";
import { seekableCanvas, seekableInstrument, suggestInstrument } from "../../lib/cloud/instrument";
import type { LiveSurface } from "../../lib/cloud/live";
import { capture } from "../../lib/cloud/runner/capture.mjs";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { attachArtwork, playInSandbox } from "../../lib/cloud/runner/play";
import { sanitizeFrame } from "../../lib/cloud/runner/sandbox";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudAction, CloudRequest, CloudResponse, RenderInput } from "../../lib/cloud/types";
import { screenHost } from "./hosts/screen";
import * as wavr from "./moments-wavr-proof";
import { loadFixture } from "./runner";
import { testStore } from "./test-store";
import { viewerHtml } from "./viewer/harness";

const mount = "src/studio.live.js";
async function particles(): Promise<RenderInput["files"]> {
  const { files } = await loadFixture("vite");
  const read = (file: string) => readFile(join("scripts/cloud/instrument-fixture", file));
  return {
    "package.json": files["package.json"],
    "package-lock.json": files["package-lock.json"],
    "index.html": await read("index.html"),
    [mount]: await read(mount),
  };
}

// Only the bundled particle fixture is ever passed to Vite. Its real ES
// module and a fresh Chromium context render independently of the live worker.
async function orbit(browser: Browser, input: RenderInput) {
  const { createServer } = await import("vite");
  const root = await mkdtemp(join(tmpdir(), "studio-orbit-"));
  try {
    assert.equal(input.route, "/");
    await mkdir(join(root, "src"));
    for (const path of ["index.html", mount]) await writeFile(join(root, path), input.files[path]);
    const server = await createServer({
      root, configFile: false, envFile: false, logLevel: "silent",
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    });
    try {
      await server.listen();
      const addr = server.httpServer?.address();
      assert(addr && typeof addr !== "string");
      const timedCanvas = input.runtime ? seekableCanvas(input) : undefined;
      assert(!input.runtime || timedCanvas === "#field");
      const frame = await capture(browser, "http://127.0.0.1:" + addr.port, {
        route: input.route, theme: input.theme, reducedMotion: input.reducedMotion,
        runtime: input.runtime, timedCanvas: timedCanvas ?? undefined, scrollY: input.scrollY, warm: true,
        frozenWebGL: true,
      });
      return sanitizeFrame(frame, input);
    } finally { await server.close(); }
  } finally { await rm(root, { force: true, recursive: true }); }
}

async function journey() {
  const checkout = process.argv[2];
  const output = process.env.STUDIO_CLOUD_EVIDENCE;
  if (output) await mkdir(output, { recursive: true, mode: 0o700 });
  const baseSha = checkout ? wavr.baseSha : "b".repeat(40);
  const files = checkout ? await wavr.fixture(checkout) : await particles();
  const repo = checkout ? "test/wavr" : "test/orbit-field";
  const { store, projectId } = await testStore(baseSha, repo);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(55_000);
  const errors: string[] = [];
  const traffic: string[] = [];
  const writes: string[] = [];
  const failed: number[] = [];
  let holdCapture: Promise<void> | undefined;
  let failRender = false;
  let renders = 0;
  let live: LiveSurface | undefined;
  const services: CloudServices = {
    projectId, role: "owner", store: store(false), origin: "https://studio.test",
    source: async () => files, head: async () => baseSha, plan: preparePlan, suggestInstrument,
    runner: {
      attachArtwork: (input, frame) => attachArtwork(input, frame, surface => { live = surface; }),
      supportsRuntime: input => !input.pressSelector && input.runtime?.seed === undefined && seekableInstrument(input),
      async render(input) {
        if (failRender) {
          failRender = false;
          throw new CloudError("Test render unavailable", 503);
        }
        const run = () => {
          renders++;
          return checkout ? wavr.cold(browser, input) : orbit(browser, input);
        };
        return input.before ? playInSandbox(input, run, surface => { live = surface; }) : run();
      },
    },
  };
  const host = await screenHost({ ...services, role: "agent", store: store(true) });
  const shot = async (name: string) => {
    if (output) await page.screenshot({ path: join(output, name + ".png") });
  };
  const release = Promise.withResolvers<void>();
  const rapid = Promise.withResolvers<void>();
  const apply = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  const submitted = Promise.withResolvers<CloudRequest>();
  try {
    const { data } = await host.call("open_cloud_session", {
      trigger: "explicit", intent: "Explore the movement and capture one instant.",
      taskId: "art-journey", route: checkout ? wavr.route : "/",
    });
    const sessionId = data.sessionId;
    const owner = async (action: CloudAction = { action: "resume" }) => cloudSession(services, {
      projectId, sessionId, revision: (await services.store.read(sessionId)).record!.session.revision, ...action,
    }) as Promise<CloudResponse>;
    const html = await viewerHtml(projectId, sessionId);
    page.on("pageerror", e => errors.push(e.message));
    page.on("websocket", ws => traffic.push(ws.url()));
    page.on("console", message => { if (message.type() === "error") console.error(message.text().slice(0, 130)); });
    await page.route("**/*", async r => {
      const url = new URL(r.request().url());
      if (url.origin !== services.origin) { traffic.push(url.origin); return r.abort(); }
      if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
      if (url.pathname !== "/api/cloud") { traffic.push(url.pathname); return r.abort(); }
      const body: CloudRequest = parseCloudRequest(r.request().postDataJSON());
      try {
        if (!["resume", "status", "capture_image"].includes(body.action)) writes.push(body.action);
        if (body.action === "capture") {
          if (holdCapture) await holdCapture;
          if (body.name === "Late") submitted.resolve(body);
          if (body.name === "Wake") await rapid.promise;
          await (body.name === "Late" ? stale : release).promise;
        }
        if (body.action === "tune_many") await apply.promise;
        const result = await cloudSession(services, body) as CloudResponse;
        if (body.action === "status" && body.revision === result.session.revision) return r.fulfill({ status: 204 });
        if (body.action === "capture" && result.captures?.length === 1) {
          // Simulate incomplete or stale recipes in the response only. No
          // malformed controls should get into local history or a later save.
          const [item] = result.captures;
          const rest = item.values.slice(1);
          result.captures.push(
            { ...item, id: "missing", values: rest },
            { ...item, id: "mismatched", values: [{ id: "other", value: 0 }, ...rest] },
            { ...item, id: "invalid", values: [{ ...item.values[0], value: 10001 }, ...rest] },
            { ...item, id: "wrong-source", baseSha: "0".repeat(40) },
          );
        }
        return r.fulfill({ json: body.action === "play" ? { ...result, live } : result });
      } catch (e) {
        const status = e instanceof CloudError ? e.status : 500;
        failed.push(status);
        if (status !== 409) console.error("API", body.action, (e as Error).message);
        return r.fulfill({ status, json: { error: (e as Error).message } });
      }
    });
    const ui = (id: string) => page.getByTestId(id);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const stable = () => page.locator('[data-testid="cloud-editor"][aria-busy=false]').waitFor();
    const player = () => page.locator('[data-testid="live-player"][data-state="ready"]').waitFor();
    const playhead = page.getByLabel("Playhead in milliseconds");
    const at = async (ms: number) => {
      await page.waitForFunction(t => document.querySelector(".ce-transport output")?.textContent === t,
        (ms / 1000).toFixed(3) + " s");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(Number(await playhead.inputValue()), ms);
    };
    const seek = async (ms: number) => {
      await playhead.fill(String(ms - 1));
      await playhead.press("ArrowRight");
      await at(ms);
    };
    await page.goto(services.origin + "/cloud");
    await ui("cloud-consent").waitFor();
    assert.equal(renders, 0);
    await ui("cloud-consent").click();
    await stable();
    const confirmed = checkout ? wavr.preset : mount;
    const direct = process.env.STUDIO_PLAY_FROM_BRIEF !== "1";
    const expected = ["plan", "consent"];
    assert.equal((await owner()).session.playPath, confirmed);
    await assert.rejects(owner({ action: "play", confirmPath: "src/other.js" }), /Review the artwork/);
    assert.equal((await owner()).session.selection, undefined);
    if (!direct) {
      await ui("cloud-screen").click();
      assert.equal(await ui("cloud-path").inputValue(), confirmed);
      await ui("cloud-path").selectOption(confirmed);
      await ui("cloud-confirm").click();
      expected.push("select");
    }
    const startButton = ui(direct ? "cloud-play-original" : "cloud-play");
    await startButton.click();
    await ui("cloud-start-live").waitFor();
    if (direct) await page.getByRole("dialog").getByText(confirmed, { exact: true }).waitFor();
    await shot("01-consent");
    await button("Cancel").click();
    assert.equal(renders, 1);
    assert.deepEqual(writes, expected);
    assert.equal((await owner()).session.options.length, 0);
    if (direct) assert.equal((await owner()).session.selection, undefined);
    assert.equal(await page.locator("iframe").count(), 0);
    if (direct && !checkout) {
      // Same link, plan and file names but stale source bytes. Never attach a
      // fresh program to the old screen. A failed rebuild shares no selection.
      const state = await owner();
      const changed = { ...files, "index.html": Buffer.concat([files["index.html"], Buffer.from(" ")]) };
      assert.equal(preparePlan(changed, "").digest, state.session.plan!.digest);
      let requested = false;
      await assert.rejects(cloudSession({
        ...services,
        source: async () => changed,
        runner: {
          ...services.runner,
          attachArtwork() { assert.fail("attached a program to a stale frame"); },
          async render() { requested = true; throw new CloudError("Independent render required", 422); },
        },
      }, { sessionId, projectId, action: "play", confirmPath: confirmed, revision: state.session.revision }),
      /Independent render required/);
      assert(requested);
      const still = await owner();
      assert.equal(still.session.selection, undefined);
      assert.equal(still.session.options.length, 0);
      assert.equal(still.capture, state.capture);
      await page.reload();
      await stable();
    }
    await startButton.click();
    await ui("cloud-start-live").click();
    await player();
    const opened = await owner();
    assert.equal(opened.untouchedInstrument, true);
    assert.equal(opened.session.options.length, 1);
    assert.equal(renders, 1, "an unchanged artwork should not launch a second VM to play");
    assert.equal(opened.session.status, "ready");
    assert.deepEqual(opened.session.paths, [confirmed]);
    assert.equal(opened.session.scope, "screen");
    const controls = opened.session.options[0].controls;
    assert.equal(controls.length, checkout ? 6 : 4);
    assert.equal(await page.locator('iframe[title="Live artwork"]').getAttribute("sandbox"), "allow-scripts");
    if (opened.session.reducedMotion) {
      await at(1000);
      await button("Play artwork").click();
    }
    await page.waitForFunction(() => Number(document.querySelector<HTMLInputElement>(".ce-transport input")?.value) > 1000);
    await button("Pause artwork").click();
    await seek(1000);
    await shot("02-original");
    const original = await ui("live-screen").screenshot();
    const start = renders;
    const knob = (id: string) => ui("cloud-control-" + id);
    const settings = () => Promise.all(controls.map(async ({ id }) => ({ id, value: Number(await knob(id).inputValue()) })));
    const a = knob(checkout ? "layer1-distortion" : "turbulence");
    const b = knob(checkout ? "layer1-speed" : "gravity");
    const pad = (await ui("live-surface-drag").boundingBox())!;
    const prior = await settings();
    await page.mouse.click(pad.x + pad.width * .4, pad.y + pad.height * .6);
    await ui("play-target").waitFor();
    assert.match(await ui("play-target").innerText(), /1\.000 s/);
    await button("Add note for agent").click();
    await page.getByLabel("Request for your agent").fill("Keep this motion");
    await shot("02-note");
    await page.keyboard.press("Escape");
    await button("Clear point").click();
    await page.mouse.move(pad.x + pad.width * .4, pad.y + pad.height * .6);
    await page.mouse.down();
    await page.mouse.move(pad.x + pad.width * .75, pad.y + pad.height * .3, { steps: 10 });
    await page.mouse.up();
    const dragged = await settings();
    assert.notDeepEqual(dragged.slice(0, 2), prior.slice(0, 2));
    assert.deepEqual(dragged.slice(2), prior.slice(2));
    await shot("02-drag");
    await button("Undo adjustment").click();
    assert.deepEqual(await settings(), prior);
    assert.deepEqual(writes, [...expected, "play"]);
    assert.equal(renders, start);
    for (let i = 0; i < 4; i++) {
      await a.press("Home"); await a.press("End");
      await b.press("End"); await b.press("Home");
    }
    await button("Undo adjustment").click();
    assert.equal(await b.inputValue(), checkout ? "2" : "1");
    await button("Redo adjustment").click();
    assert.equal(await b.inputValue(), "0");
    await a.press("PageDown");
    await b.press("PageUp");
    const timeMs = 2350;
    await seek(timeMs);
    const values = await settings();
    const name = checkout ? "Halo at dusk" : "Solar tide";
    await page.getByLabel("Moment name").fill(name);
    await shot("03-tuned");
    assert(!(await ui("live-screen").screenshot()).equals(original), "Artwork should change before save");
    if (direct && !checkout) {
      // Interrupt only this disposable drawing worker. The frame watchdog
      // should stop playback without throwing away the owner's edits.
      const worker = page.workers().find(w => w.url().startsWith("blob:"));
      assert(worker, "drawing worker is present");
      await worker.evaluate("self.close()");
      await a.press("Home");
      await button("Retry live view").waitFor();
      assert(await ui("live-capture").isDisabled());
      await button("Retry live view").click();
      await player();
      await at(timeMs);
      assert.equal(await a.inputValue(), "0");
      await button("Undo adjustment").click();
      await at(timeMs);
      assert.deepEqual(await settings(), values);
      assert.equal(await page.getByLabel("Moment name").inputValue(), name);
    }
    assert.equal(renders, start);
    assert.deepEqual(writes, [...expected, "play"]);

    // Keep the response pending until after another real adjustment and seek.
    await page.mouse.click(pad.x + pad.width * .4, pad.y + pad.height * .6);
    await ui("play-target").waitFor();
    await ui("live-capture").click();
    const saving = page.getByText("Saving 2.350 s. Keep playing.");
    await saving.waitFor();
    await a.press("Home");
    await seek(5900);
    assert(await saving.isVisible(), "The saving indicator must stay at the clicked time");
    await shot("04-saving");
    release.resolve();
    await ui("live-recall").first().waitFor();
    assert.equal(await ui("live-recall").count(), 1, "Only complete recipes for this artwork can be recalled");
    assert.equal(await ui("live-recall").getAttribute("title"), "Try " + name);
    assert.equal(await a.inputValue(), "0", "Late capture replaced subsequent edits");
    await at(5900);
    const saved = await owner();
    const [moment] = saved.captures!;
    assert.equal(moment.name, name);
    assert.deepEqual(moment.values, values);
    assert.deepEqual(moment.runtime, { timeMs });
    assert.match(moment.image!, /^data:image\/jpeg;base64,/);
    assert.equal(moment.capture, saved.capture);
    assert.notEqual(saved.capture, opened.capture);
    const inspected = await host.call("inspect_cloud_session", { sessionId });
    assert.deepEqual(inspected.data.captures[0].values, values);
    assert.deepEqual(inspected.data.captures[0].runtime, { timeMs });
    assert.doesNotMatch(JSON.stringify(inspected.raw), /data:image|liveLayout|"program":/);
    await ui("live-recall").click();
    await at(timeMs);
    assert.deepEqual(await settings(), values);
    assert.equal(renders, start + 1);
    assert.deepEqual(writes.slice(-2), ["play", "capture"]);
    await shot("05-recalled");
    await ui("play-target").waitFor();
    await page.keyboard.press("Escape");
    await at(5900);
    assert.equal(await ui("live-my-edits").count(), 0, "One Escape returns from a pointed moment");
    await ui("live-recall").click();
    await at(timeMs);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot("06-phone");
    await page.setViewportSize({ width: 1440, height: 900 });

    await seek(5900);
    await ui("live-apply").click();
    await button("Applying…").waitFor();
    assert(await ui("live-recall").isDisabled(), "Applying must freeze recall along with the sliders");
    apply.resolve();
    await stable();
    const later = await owner();
    assert.deepEqual(later.session.runtime, { timeMs: 5900 });
    assert.notEqual(later.capture, saved.capture);
    await page.reload();
    await stable();
    const previousRenders = renders;
    await ui("cloud-capture-item").click();
    await ui("cloud-capture-image").waitFor();
    assert.equal(await ui("cloud-capture-image").getAttribute("src"), saved.frame?.image);
    await shot("07-reopened");
    async function download(id: string) {
      const [file] = await Promise.all([page.waitForEvent("download"), ui(id).click()]);
      const bytes = await readFile(await file.path());
      await file.delete();
      return bytes;
    }
    assert((await download("cloud-download-png")).equals(Buffer.from(saved.frame!.image.split(",")[1], "base64")));
    const exported = JSON.parse((await download("cloud-download-settings")).toString());
    assert.deepEqual(exported.values, moment.values);
    assert.equal(exported.capture, moment.capture);
    assert.equal(exported.runtime.timeMs, timeMs);
    assert.equal(exported.sourceDigest, moment.sourceDigest);
    assert(!JSON.stringify(exported).includes("data:image/"));
    assert.equal(renders, previousRenders);
    assert.equal((await owner()).capture, later.capture);
    await page.setViewportSize({ width: 360, height: 800 });
    assert(await page.getByRole("dialog").evaluate(node => node.scrollWidth <= node.clientWidth));
    await shot("07-phone-archive");
    await page.setViewportSize({ width: 1440, height: 900 });
    await ui("cloud-restore").click();
    await stable();
    const restored = await owner();
    assert.equal(restored.capture, saved.capture);
    assert.deepEqual(restored.session.runtime, { timeMs });
    assert.equal(restored.session.approval, undefined);
    assert.equal(restored.pastChoices, undefined);
    await shot("08-restored");

    // Queue two poses and an exit while the first capture is still on the
    // wire. Each pose has its own time and controls, even after more edits.
    await ui("cloud-play").click();
    await ui("cloud-start-live").click();
    await player();
    await at(timeMs);
    const beforeRapid = writes.length;
    await page.getByLabel("Moment name").fill("Wake");
    await ui("live-capture").click();
    await ui("pending-moment").waitFor();
    await a.press("Home");
    await seek(4400);
    const next = await settings();
    assert.notDeepEqual(next, values);
    assert.equal(await page.getByLabel("Moment name").getAttribute("placeholder"), "Moment 3");
    await page.keyboard.press("c");
    assert.equal(await ui("pending-moment").count(), 2);
    assert.equal(await ui("pending-moment").locator("img").count(), 0, "A pending recipe has no verified thumbnail");
    await ui("pending-moment").last().click();
    await at(timeMs);
    assert.deepEqual(await settings(), values);
    await page.keyboard.press("Escape");
    await at(4400);
    assert.deepEqual(await settings(), next);
    await button("Reset to opening values").click();
    await at(timeMs);
    await ui("live-apply").click();
    assert(await ui("live-capture").isDisabled());
    assert.deepEqual(writes.slice(beforeRapid), ["capture"]);
    rapid.resolve();
    await stable();
    const flushed = await owner();
    assert.deepEqual(writes.slice(beforeRapid), ["capture", "capture", "tune_many"]);
    assert.deepEqual(flushed.captures?.slice(0, 2).map(c => [c.name, c.runtime?.timeMs, c.values]),
      [["Moment 3", 4400, next], ["Wake", timeMs, values]]);
    assert.equal(flushed.session.runtime?.timeMs, timeMs);
    assert.equal(flushed.capture, saved.capture);
    for (const item of flushed.captures!.slice(0, 2)) await owner({ action: "remove_capture", id: item.id });
    await page.reload();
    await stable();

    // Neither a rollback nor an incoming idea changes what the owner is playing.
    // Both advance the session while two different moments are waiting.
    const still = { id: "still", title: "Fixed pose", summary: "A still without sliders",
      edits: exactEdits(opened.session.options[0]), controls: [] };
    const retry = button("Retry pending saves");
    for (const cause of ["rollback", "idea"]) {
      await ui("cloud-play").click();
      await ui("cloud-start-live").click();
      await player();
      await at(timeMs);
      const before = await owner();
      const gate = Promise.withResolvers<void>();
      holdCapture = gate.promise;
      const start = writes.length;
      try {
        await a.press("Home");
        await seek(4400);
        await page.getByLabel("Moment name").fill("First");
        const request = page.waitForRequest(r => r.url().endsWith("/api/cloud") && r.postDataJSON().action === "capture");
        await ui("live-capture").click();
        await request;
        await button("Reset to opening values").click();
        await at(timeMs);
        await page.getByLabel("Moment name").fill("Second");
        await ui("live-capture").click();
        assert.equal(await ui("pending-moment").count(), 2);
        if (cause === "rollback") failRender = true;
        else await host.call("submit_cloud_options", { sessionId, revision: before.session.revision, options: [still] });
      } finally {
        holdCapture = undefined;
        gate.resolve();
      }
      await page.getByText(/Save paused/).waitFor();
      const paused = await owner();
      assert(paused.session.revision > before.session.revision);
      assert.equal(paused.session.activeId, before.session.activeId);
      assert.deepEqual(writes.slice(start), ["capture"], "No implicit retry");
      assert.equal(await retry.count(), 1, "Offer retry after " + cause);
      await retry.click();
      await ui("pending-moment").first().waitFor({ state: "detached" });
      const recovered = await owner();
      assert.deepEqual(writes.slice(start), ["capture", "capture", "capture"]);
      assert.deepEqual(recovered.captures?.map(c => [c.name, c.runtime?.timeMs, c.values]),
        [["Second", timeMs, values], ["First", 4400, next], [moment.name, timeMs, values]]);
      for (const item of recovered.captures!.slice(0, 2)) await owner({ action: "remove_capture", id: item.id });
      await page.reload();
      await stable();
    }
    assert.deepEqual(failed, [503, 409]);

    // A second tab changes the saved playhead while this capture is in flight.
    await ui("cloud-play").click();
    await ui("cloud-start-live").click();
    await player();
    await at(timeMs);
    assert.deepEqual(await settings(), values);
    await a.press("Home");
    await seek(3600);
    await page.getByLabel("Moment name").fill("Late");
    // The last rendered frame is intentionally different from the requested
    // pose. Send both inputs and the click before Chromium can draw again.
    await a.press("End");
    await seek(3100);
    await a.evaluate(async (knob: HTMLInputElement) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const inputs: [HTMLInputElement, string][] = [
        [knob, "0"],
        [document.querySelector<HTMLInputElement>(".ce-transport input")!, "3600"],
      ];
      for (const [input, value] of inputs) {
        set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        input.dispatchEvent(new KeyboardEvent("keyup", { key: "Home", bubbles: true }));
        await Promise.resolve();
      }
      document.querySelector<HTMLButtonElement>('[data-testid="live-capture"]')!.click();
    });
    await page.getByText("Saving 3.600 s. Keep playing.").waitFor();
    const request = await submitted.promise;
    assert(request.action === "capture");
    assert.deepEqual(request.values, await settings(), "Capture used an earlier control value");
    assert.equal(request.runtime?.timeMs, 3600, "Capture used an earlier paused frame");
    const capturesBeforeConflict = writes.length;
    await ui("live-capture").click();
    assert.equal(await ui("pending-moment").count(), 2);
    const other = await owner({ action: "tune_many", values: [], runtime: { timeMs: 8400 } });
    const beforeStale = renders;
    stale.resolve();
    await page.getByRole("alert").filter({ hasText: "changed in another session" }).waitFor();
    assert(await ui("live-capture").isDisabled());
    await at(3600);
    assert.equal(await a.inputValue(), "0");
    const final = await owner();
    assert.equal(final.capture, other.capture);
    assert.deepEqual(final.captures, [moment]);
    assert.equal(renders, beforeStale);
    assert.deepEqual(failed, [503, 409, 409]);
    const pending = page.getByRole("link", { name: "Download pending settings" });
    const settingsUrl = (await pending.getAttribute("href"))!;
    assert.equal(JSON.parse(decodeURIComponent(settingsUrl.split(",")[1])).queue.length, 2);
    assert.equal(writes.length, capturesBeforeConflict, "A conflict must stop the queue");
    assert.equal(await retry.count(), 0, "Retry would overwrite the changed playhead");
    assert.deepEqual(errors, []);
    assert.deepEqual(traffic, []);
    await shot("09-conflict");
    // The other tab switches to a saved idea with no controls. This player
    // must keep its own control set and cannot accept that idea's recipe.
    await owner({ action: "switch", optionId: still.id });
    const switched = await owner({ action: "capture", name: "Other idea" });
    assert.equal(switched.captures?.[0].optionId, still.id);
    assert.deepEqual(switched.captures?.[0].values, []);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator('[data-testid="live-player"][data-revision="' + switched.session.revision + '"]').waitFor();
    assert.equal(await retry.count(), 0, "Never move queued saves to another idea");
    assert.equal(await ui("live-recall").count(), 0, "A different idea took over the live recall strip");
    assert(await ui("live-capture").isDisabled());
    await at(3600);
    assert.deepEqual(await settings(), request.values, "A remote option switch displaced local adjustments");
    assert.deepEqual(errors, []);
    assert.deepEqual(traffic, []);
    await shot("10-other-idea");
    const stats = {
      fixture: repo, simulated: ["accounts", "Convex test store", "MCP transport", "sandbox"],
      controls: controls.length, timeMs, values, gesturesBeforeCapture: 18, rendersForPlay: 0, rendersDuringGestures: 0,
      rendersDuringCaptureAndRecall: 1, renders, writes, staleStatus: failed.at(-1), savedDigest: saved.capture,
      restoredDigest: restored.capture, privateThumbnailsWithheld: true, prematureApprovals: 0,
      captureBeforeRedraw: true, exactImageDownload: true, exactSettingsDownload: true, archiveRenders: 0,
      invalidRecipesHidden: true, recallFrozenDuringApply: true, remoteSwitchPreservedSettings: true,
      ...(direct && !checkout ? { workerRestartPreservedSettings: true } : {}),
    };
    console.log("PASS", stats);
    if (output) await writeFile(join(output, "art-ui.json"), JSON.stringify(stats, null, 2));
  } catch (error) {
    console.error({ writes, renders, failed, errors, traffic }, (await page.locator("body").innerText()).slice(0, 950));
    await shot("failure");
    throw error;
  } finally {
    release.resolve();
    rapid.resolve();
    apply.resolve();
    stale.resolve();
    await browser.close();
    await host.close();
  }
}

void journey().catch(error => { console.error(error); process.exitCode = 1; });
