/** Optional, offline: tsx --conditions=import scripts/cloud/moments-wavr-proof.ts <wavr checkout> [proof folder]
 * Read only the pinned shader sources. No project install, config, scripts, live
 * accounts or hosted runner. Every render uses a fresh process and browser context. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import sharp from "sharp";
import { digest } from "../../lib/cloud/edits";
import { seekableInstrument, suggestInstrument, type InstrumentProgram } from "../../lib/cloud/instrument";
import { capture } from "../../lib/cloud/runner/capture.mjs";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { playInSandbox } from "../../lib/cloud/runner/play";
import { sanitizeFrame } from "../../lib/cloud/runner/sandbox";
import { prepareScene } from "../../lib/cloud/runner/scene";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudAction, CloudFrame, CloudResponse, CloudValue, MarkPoint, RenderInput } from "../../lib/cloud/types";
import { screenHost } from "./hosts/screen";
import { testStore } from "./test-store";

export const baseSha = "45de5270e0ddbae2a53634ce2e70a99808d62e70";
export const preset = "packages/core/src/presets/light-fields.ts";
export const route = "/_studio/scene/halo";
const viewport = { width: 1280, height: 800 };

export async function fixture(checkout: string) {
  assert(checkout, "Pass a wavr checkout pinned to " + baseSha);
  const paths = [
    ...[
      "config",
      "engine",
      "hdr",
      "instrumentation",
      "layers",
      "math",
      "palette",
      "pointer",
      "presets/light-fields",
      "presets/light",
      "render-scale",
      "shader-sources",
      "types",
    ].map((p) => "packages/core/src/" + p + ".ts"),
    ...[
      "blend-modes",
      "bloom-down",
      "bloom-up",
      "common",
      "gradients",
      "hdr-pack",
      "hsl",
      "layer",
      "mouse",
      "post",
      "trail",
      "vertex",
    ].map((p) => "packages/core/src/shaders/" + p + ".glsl"),
    "packages/schema/package.json",
    "packages/schema/src/enums.ts",
  ].sort();
  const files: RenderInput["files"] = {};
  for (const p of paths) files[p] = await readFile(join(checkout, p));
  assert.equal(
    digest(paths.map((p) => [p, Buffer.from(files[p]).toString("base64")])),
    "5c129e672dc2bc508dc9ce8c8e6bf9f49b2f507f9a2778049b39486511fef999",
    "Unexpected fixture bytes",
  );
  return files;
}

export async function cold(browser: Browser, input: RenderInput) {
  const scene = prepareScene(input.files, "");
  assert(scene && input.route === route);
  const dir = await mkdtemp(join(tmpdir(), "studio-moment-"));
  try {
    await symlink(resolve("node_modules"), join(dir, "node_modules"), "dir");
    for (const file of scene.scene.paths) {
      await mkdir(join(dir, dirname(file)), { recursive: true });
      await writeFile(join(dir, file), input.files[file]);
    }
    const { path, content } = scene.scene.entry;
    // The Studio server only serves explicitly listed browser modules.
    await writeFile(
      join(dir, path),
      content.toString().replace(".listen(4137,", ".listen(0,") +
        '\nserver.on("listening", () => process.send(server.address().port));',
    );
    const child = fork(path, { cwd: dir, env: { NODE_ENV: "test" }, execArgv: [] });
    try {
      const [port] = await once(child, "message", { signal: AbortSignal.timeout(15000) });
      const frame = await capture(browser, "http://127.0.0.1:" + port, {
        route: "/halo",
        scene: true,
        theme: input.theme,
        reducedMotion: input.reducedMotion,
        runtime: input.runtime,
        scrollY: input.scrollY,
      });
      return sanitizeFrame(frame, input);
    } finally {
      child.kill();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type Host = typeof import("../../app/cloud/instrument-host");
type Shell = Window & {
  Studio: Host;
  machine: ReturnType<Host["startInstrument"]>;
  latest?: number;
};

async function liveFrame(
  browser: Browser,
  program: InstrumentProgram,
  controls: CloudValue[],
  values: CloudValue[],
  timeMs: number,
) {
  const script = await build({
    entryPoints: ["app/cloud/instrument-host.ts"],
    format: "iife",
    globalName: "Studio",
    bundle: true,
    write: false,
  });
  const page = await browser.newPage({ viewport });
  const requests: string[] = [];
  try {
    await page.route("**/*", (r) => {
      if (r.request().url() === "https://studio.test/play")
        return r.fulfill({
          contentType: "text/html",
          body: '<!doctype html><style>body,iframe{border:0;margin:0;display:block;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
        });
      requests.push(r.request().url());
      return r.abort();
    });
    await page.goto("https://studio.test/play");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate(
      ({ program, controls }) => {
        const w = window as unknown as Shell;
        w.machine = w.Studio.startInstrument(
          document.querySelector("iframe")!,
          program,
          { values: controls, timeMs: program.timeMs },
          false,
          {
            onFrame(tick) {
              w.latest = tick.timeMs;
            },
            onFailure() {
              w.latest = -1;
            },
          },
        );
      },
      { program, controls },
    );
    async function read(t: number) {
      await page.waitForFunction(
        (t) => {
          const w = window as unknown as Shell;
          if (w.latest === -1) throw Error("The live worker stopped");
          return w.latest === t;
        },
        t,
        { timeout: 18_000 },
      );
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      return page.screenshot();
    }
    const before = await read(program.timeMs);
    await page.evaluate(
      ({ values, timeMs }) => {
        const w = window as unknown as Shell;
        w.machine.update(values);
        w.machine.seek(timeMs);
      },
      { values, timeMs },
    );
    const after = await read(timeMs);
    await page.evaluate(() => (window as unknown as Shell).machine.stop());
    assert(!after.equals(before), "Moving the controls should change the playing artwork");
    assert.deepEqual(requests, []);
    return { before, after };
  } finally {
    await page.close();
  }
}

const png = (frame: CloudFrame) => Buffer.from(frame.image.split(",")[1], "base64");
async function samePixels(expected: Buffer, frame: CloudFrame) {
  const rgb = (bytes: Buffer) => sharp(bytes).removeAlpha().raw().toBuffer();
  const actual = await rgb(png(frame));
  assert.equal(actual.length, viewport.width * viewport.height * 3);
  assert(actual.equals(await rgb(expected)), "Independent shader build must match the worker at every pixel");
}

async function proof() {
  const files = await fixture(process.argv[2]);
  const { projectId, store } = await testStore(baseSha, "test/wavr");
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const programs: InstrumentProgram[] = [];
  let renders = 0;
  const owner: CloudServices = {
    role: "owner",
    projectId,
    origin: "https://studio.test",
    store: store(false),
    plan: preparePlan,
    source: async () => files,
    head: async () => baseSha,
    suggestInstrument,
    runner: {
      supportsRuntime: (input) => !input.pressSelector && input.runtime?.seed === undefined && seekableInstrument(input),
      async render(input) {
        const run = () => {
          renders++;
          return cold(browser, input);
        };
        if (!input.before) return run();
        return playInSandbox(input, run, (live) => {
          assert(live.kind === "instrument");
          programs.push(live.program);
        });
      },
    },
  };
  const host = await screenHost({ ...owner, role: "agent", store: store(true) });
  try {
    const { data } = await host.call("open_cloud_session", {
      trigger: "explicit",
      taskId: "scene",
      intent: "Try a halo",
      route,
    });
    const { sessionId } = data;
    const send = async (req: CloudAction) => {
      const current = await store(false).read(sessionId);
      return cloudSession(
        { ...owner, store: store(false) },
        {
          projectId,
          sessionId,
          revision: current.record!.session.revision,
          ...req,
        },
      ) as Promise<CloudResponse>;
    };
    const plan = await send({ action: "plan" });
    assert.equal(renders, 0);
    await send({ action: "consent", digest: plan.session.plan!.digest });
    await send({ action: "view", reducedMotion: true });
    await send({ action: "select", selector: ":screen", scope: "screen", paths: [preset] });
    const ready = await send({ action: "play" });
    assert.equal(ready.untouchedInstrument, true);
    assert.equal(programs.length, 1);
    const [option] = ready.session.options;
    const [program] = programs;
    assert(program.isSeekable);
    const initial = option.controls.map(({ id, value }) => ({ id, value }));
    const values = initial.map((c) =>
      c.id === "layer1-distortion"
        ? { ...c, value: 0.75 }
        : c.id === "layer1-speed"
          ? { ...c, value: 1.75 }
          : c,
    );
    assert.equal(values.filter((v, i) => v.value !== initial[i].value).length, 2);
    const runtime = { timeMs: 2350 };
    const live = await liveFrame(browser, program, initial, values, runtime.timeMs);
    await samePixels(live.before, ready.frame!);
    const prior = renders;
    const point: MarkPoint = [512, 398];
    const focus = { point, axes: ["layer1-distortion", "layer1-speed"] };
    const saved = await send({ action: "capture", name: "Orbit", values, runtime, focus });
    assert.equal(renders, prior + 1);
    await samePixels(live.after, saved.frame!);
    const moment = saved.captures![0];
    assert.deepEqual(moment.runtime, runtime);
    assert.deepEqual(moment.values, values);
    assert.deepEqual(moment.focus, focus);
    await send({ action: "tune_many", values: [], runtime, annotation: {
      mark: { kind: "pin", points: [point] }, text: "Soften the edge at this instant.",
    } });
    assert.equal(renders, prior + 1, "The saved frame is already paused at the requested instant");
    const inspected = await host.call("inspect_cloud_session", { sessionId });
    assert.deepEqual(inspected.data.captures[0].values, values);
    assert.deepEqual(inspected.data.captures[0].runtime, runtime);
    assert.equal(inspected.data.captures[0].focus, undefined);
    const [pin] = inspected.data.annotations;
    assert.deepEqual(pin.points, [point]);
    assert.deepEqual(pin.values, values);
    assert.deepEqual(pin.runtime, runtime);
    assert.equal(pin.current, true);
    assert(!JSON.stringify(inspected.raw).includes("data:image/"));
    const later = await send({ action: "tune_many", values: [], runtime: { timeMs: 5900 } });
    assert.notEqual(later.capture, moment.capture, "A seek alone should change the picture");
    const [past] = (await host.call("inspect_cloud_session", { sessionId })).data.annotations;
    assert.equal(past.current, false);
    assert.deepEqual(past.runtime, runtime);
    const fresh = await send({ action: "resume" });
    assert.deepEqual(fresh.captures, [moment]);
    const variation = await send({ action: "restore_capture", id: moment.id, fork: true });
    assert.notEqual(variation.session.activeId, moment.optionId);
    assert.deepEqual(variation.session.playFocus, focus);
    assert.equal(variation.capture, moment.capture);
    await samePixels(live.after, variation.frame!);
    const kept = await send({ action: "keep" });
    const verified = await send({ action: "approve", digest: kept.session.draft!.digest });
    assert(verified.session.approval?.dryRun && verified.session.approval.verified);
    assert.equal(verified.capture, moment.capture);
    assert.equal(verified.pastChoices?.choices.length, 1);
    await samePixels(live.after, verified.frame!);
    if (process.argv[3]) {
      await mkdir(process.argv[3], { recursive: true, mode: 0o700 });
      for (const [name, bytes] of Object.entries({
        original: live.before,
        live: live.after,
        saved: png(saved.frame!),
        later: png(later.frame!),
        restored: png(variation.frame!),
        verified: png(verified.frame!),
      }))
        await writeFile(join(process.argv[3], name + ".png"), bytes, { mode: 0o600 });
    }
    console.log(
      "PASS wavr · real WebGL, opaque worker, Studio sessions, Convex test handlers, in-memory MCP; simulated accounts, GitHub and sandbox",
    );
    console.log({
      baseSha,
      controls: initial.length,
      timeMs: runtime.timeMs,
      renders,
      matchedPixels: viewport.width * viewport.height,
    });
  } finally {
    await host.close();
    await browser.close();
  }
}
if (process.argv[1]?.endsWith("moments-wavr-proof.ts")) void proof().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
