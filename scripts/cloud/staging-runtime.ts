/** Opt-in preview check. Disposable VMs, no GitHub connection or stored project.
 * The fixtures are checked in. Never accept a repository path, URL or untrusted
 * command here. Don't print any provider details or the private lease. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { applyEdits, CloudError, digest, exactEdits } from "../../lib/cloud/edits";
import { joinFrame, splitFrame } from "../../lib/cloud/frame-parts";
import { suggestInstrument } from "../../lib/cloud/instrument";
import type { LiveSurface } from "../../lib/cloud/live";
import { preparePlan, sandboxRunner } from "../../lib/cloud/runner";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { testStore } from "./test-store";
import { screenHost } from "./hosts/screen";
import { adaptiveFixture } from "./runner/adaptive-fixture";
import { createAdaptiveOption } from "../../lib/cloud/adaptive";
import type { CloudAction, CloudOption, CloudResponse, RenderInput } from "../../lib/cloud/types";

let step = "check environment";
const trace = (value: object) => console.log("STUDIO_RUNTIME", JSON.stringify({ step, ...value }));

async function desk(files: RenderInput["files"], route: string, option: CloudOption) {
  const identity = randomBytes(32).toString("hex");
  const owner = "isolated-staging-probe";
  const paths = [...new Set(option.edits.map(e => e.path))];
  const scope = digest([identity, route]);
  let ticket: string | undefined;
  let live: LiveSurface | undefined;
  const playback = sandboxRunner(owner, identity, surface => { live = surface; });
  const verifier = sandboxRunner(owner, identity);
  const input = (o: CloudOption): RenderInput => ({
    files: applyEdits(files, { rootPath: "", paths }, exactEdits(o)),
    rootPath: "", option: o, route, theme: "light", reducedMotion: true,
  });
  const edit = () => ({ scope, paths, ticket, retain(value: string) { ticket = value; } });
  try {
    step = "play-layout";
    const start = Date.now();
    const first = await playback.render({ ...input(option), before: files }, edit());
    assert(ticket && playback.canReuse?.(ticket, scope));
    assert(live && live.kind === "layout");
    const ids = live.layout.ids;
    assert.equal(ids.length, option.controls.length);
    trace({ elapsedMs: Date.now() - start, controls: ids.length, bytes: Buffer.byteLength(JSON.stringify(live)) });
    step = "warm-layout";
    const next = structuredClone(option);
    for (const control of next.controls) control.value = control.max === control.value ? control.min : control.max;
    const candidate = input(next);
    const then = Date.now();
    const saved = await verifier.render(candidate, edit());
    assert(digest(first.image) !== digest(saved.image));
    trace({ elapsedMs: Date.now() - then, different: true });
    // Reuse the same isolated static preview. Noise fills the complete
    // viewport so a real Chromium PNG exercises the largest payloads.
    step = "dense-frame";
    const grain = structuredClone(next);
    grain.edits[0].replace += `</style><canvas width="1280" height="800" style="position:fixed;inset:0"></canvas>
      <script>
      const c = document.querySelector("canvas").getContext("2d");
      const p = c.createImageData(1280, 800);
      let seed = 41;
      for (let i = 0; i < p.data.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        p.data[i] = (i % 4 === 3) ? 255 : (seed >>> 24);
      }
      c.putImageData(p, 0, 0);
      </script><style>`;
    const frame = JSON.stringify(await verifier.render(input(grain), edit()));
    const parts = splitFrame(frame);
    assert(parts && parts.length >= 5 && Buffer.byteLength(frame) > 4_000_000);
    assert.equal(joinFrame(parts), frame);
    trace({ bytes: Buffer.byteLength(frame), parts: parts.length, exact: true });
  } finally {
    if (ticket) {
      const start = Date.now();
      await verifier.release?.(ticket);
      trace({ stopped: true, shutdownMs: Date.now() - start });
    }
  }
}

// Same Play → Capture → resume → Keep → verify path as the real owner
// route. Sessions and identities are synthetic. Chromium and VMs are real.
async function artSession(files: RenderInput["files"], modulePath: string) {
  step = "start-agent";
  const sha = "b".repeat(40);
  const { projectId, store } = await testStore(sha, "test/orbit-field");
  const secret = randomBytes(32).toString("hex");
  let live: LiveSurface | undefined;
  const runner = sandboxRunner("isolated-session", secret);
  const player = sandboxRunner("isolated-session", secret, surface => { live = surface; });
  const calls: string[] = [];
  function track(target: typeof runner): typeof runner {
    return { ...target, render(input, edit) {
      calls.push(edit ? edit.ticket ? "warm" : "start" : "fresh");
      return target.render(input, edit);
    } };
  }
  const owner: CloudServices = {
    projectId, role: "owner", origin: "https://studio.test", store: store(false), runner: track(runner),
    plan: preparePlan, suggestInstrument, source: async () => files, head: async () => sha,
  };
  const host = await screenHost({ ...owner, role: "agent", store: store(true) });
  let id: string | undefined;
  try {
    const { data } = await host.call("open_cloud_session", {
      trigger: "explicit", intent: "Tune a particle study", taskId: "orbit", route: "/",
    });
    const sessionId: string = id = data.sessionId;
    async function send(req: CloudAction) {
      const current = (await owner.store.read(sessionId)).record!;
      const services = req.action === "play" ? { ...owner, runner: track(player) } : owner;
      return cloudSession(services, { projectId, sessionId, revision: current.session.revision, ...req }) as Promise<CloudResponse>;
    }
    const plan = await send({ action: "plan" });
    assert.equal(calls.length, 0);
    step = "start-art";
    const start = Date.now();
    const first = await send({ action: "consent", digest: plan.session.plan!.digest });
    assert.equal(first.session.playPath, modulePath);
    trace({ elapsedMs: Date.now() - start, session: "test", runner: "sandbox" });
    step = "play-art";
    const playing = await send({ action: "play", confirmPath: modulePath });
    assert(live && live.kind === "instrument");
    assert.deepEqual(calls, ["start"]);
    const controls = playing.session.options[0].controls;
    assert.equal(controls.length, live.program.controls.length);
    trace({ controls: controls.length, bytes: Buffer.byteLength(JSON.stringify(live)), extraRenders: 0 });
    step = "warm-playhead";
    const then = Date.now();
    const timeMs = 2280;
    const values = controls.map(c => ({ id: c.id, value: c.max === c.value ? c.min : c.max }));
    const saved = await send({ action: "capture", name: "Dusk", values, runtime: { timeMs } });
    assert.deepEqual(calls, ["start", "warm"]);
    assert(saved.frame && saved.frame.image !== first.frame?.image);
    trace({ elapsedMs: Date.now() - then, different: true, timeMs });
    step = "private-resume";
    const recalled = await send({ action: "resume" });
    const moment = recalled.captures![0];
    const original = await send({ action: "capture_image", id: moment.id });
    assert.equal(original.savedImage?.image, saved.frame.image);
    const inspected = await host.call("inspect_cloud_session", { sessionId });
    assert.deepEqual(inspected.data.captures[0].values, values);
    assert.deepEqual(inspected.data.captures[0].runtime, { timeMs });
    assert(!JSON.stringify(inspected).includes("data:image/"));
    assert.deepEqual(calls, ["start", "warm"]);
    trace({ archiveExact: true, settingsViaTestMcp: true, imageWithheld: true });
    const kept = await send({ action: "keep" });
    step = "fresh-verification";
    const cold = Date.now();
    const verified = await send({ action: "approve", digest: kept.session.draft!.digest });
    assert.deepEqual(calls, ["start", "warm", "fresh"]);
    assert(verified.session.approval?.dryRun && verified.frame?.image === saved.frame.image);
    trace({ elapsedMs: Date.now() - cold, exact: true, timeMs, pixels: verified.frame.width * verified.frame.height });
  } finally {
    const ticket = id && (await owner.store.read(id)).record?.previewTicket;
    if (ticket) await runner.release?.(ticket);
    await host.close();
  }
}

async function main() {
  if (process.env.VERCEL_ENV !== "preview" || process.env.STUDIO_TEST_AUTHORIZED !== "staging-only" ||
      ["1", "scoped"].includes(process.env.STUDIO_CLOUD_PUBLISH_ENABLED ?? "") ||
      process.env.STUDIO_CLOUD_RUNNER !== "vercel") {
    throw Error("Requires specifically authorized isolated preview.");
  }
  step = "discover-vite";
  const field = await adaptiveFixture();
  const paths = ["src/field.js", "src/style.css"];
  const runner = sandboxRunner("isolated-session", randomBytes(32).toString("hex"));
  const start = Date.now();
  const { sheet, cells, html } = await runner.adaptive!(field, paths);
  const idea = createAdaptiveOption({ files: field.files, rootPath: "", paths, id: "field", sheet, cells });
  assert(idea.controls.some(c => c.label === "Spread"));
  assert(exactEdits(idea).every(e => e.find === e.replace));
  trace({ elapsedMs: Date.now() - start, controls: sheet.controls.length, bytes: Buffer.byteLength(html) });
  const data = (file: string) => readFile("scripts/cloud/" + file);
  const path = "study.html";
  const title = "#title { font-size: 64px; }";
  const poster = '<!doctype html><meta charset="utf-8"><title>Fieldwork</title><style>body{background:#f6f7ed;color:#173427;padding:64px}' +
    title + '</style><h1 id="title">The geometry of seeds</h1><p>Botanical archive, 2026</p>';
  await desk({ [path]: Buffer.from(poster) }, "/_studio/static/study.html", {
    id: "field", title: "Fieldwork", summary: "Try a larger headline.",
    controls: [{ id: "size", label: "Headline size", min: 32, max: 96, step: 2, value: 64, unit: "px" }],
    edits: [{ path, find: title, replace: "#title { font-size: {{size}}px; }" }],
  });
  step = "build-art-proposal";
  const modulePath = "src/studio.live.js";
  const files = {
    "package.json": await data("runner/vite/package.json"),
    "package-lock.json": await data("runner/vite/package-lock.json"),
    "index.html": await data("instrument-fixture/index.html"),
    [modulePath]: await data("instrument-fixture/" + modulePath),
  };
  await artSession(files, modulePath);
  step = "passed";
  trace({ published: false });
}
main().catch(e => {
  const category = e instanceof Error && ["TimeoutError", "AbortError", "AssertionError", "TypeError"].includes(e.name)
    ? e.name : "other";
  trace({ failed: true, category, ...(e instanceof CloudError ? { reason: e.message.slice(0, 130) } : {}) });
  process.exitCode = 1;
});
