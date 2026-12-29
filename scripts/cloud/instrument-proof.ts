/** Chromium smoke + pixel tests. Optional checkout byte-pinned as in scene-proof.
 * Never pass a project script or a local path to a browser. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { applyEdits, digest, exactEdits } from "../../lib/cloud/edits";
import {
  prepareInstrument,
  seekableCanvas,
  seekableInstrument,
  suggestInstrument,
  type InstrumentProgram,
} from "../../lib/cloud/instrument";
import { prepareScene } from "../../lib/cloud/runner/scene";
import { capture } from "../../lib/cloud/runner/capture.mjs";
import type { CloudOption, RenderInput } from "../../lib/cloud/types";

type Files = RenderInput["files"];
type Values = Record<string, number>;
type Step = { values: Values; timeMs: number };
const options = { rootPath: "", activeId: null, options: [] };

// Read the actual framebuffer, including WebGL2 on OffscreenCanvas.
const pixels = `canvas => {
  const gl = canvas.getContext("webgl2");
  const ctx = gl ? null : canvas.getContext("2d");
  const { width, height } = canvas;
  const data = gl ? new Uint8Array(4 * width * height) : ctx.getImageData(0, 0, width, height).data;
  if (gl) gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
  if (!data.some((v, i) => v !== data[i%4])) throw Error("Expected artwork pixels");
  return data.buffer;
}`;

async function browserFrame(page: Page) {
  const url = await page.evaluate<string>(`new Promise(resolve => {
    const bytes = (${pixels})(document.querySelector("canvas"));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(new Blob([bytes]));
  })`);
  const raw = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  assert(raw.length > 1000);
  return createHash("sha256").update(raw).digest("hex");
}

async function render(browser: Browser, program: InstrumentProgram, steps: Step[]) {
  const page = await browser.newPage();
  const requests: string[] = [];
  await page.route(/.*/, (r) => {
    requests.push(r.request().url());
    return r.abort();
  });
  try {
    const source = `const mount = ${program.source};
      const pixels = ${pixels};
      const canvas = new OffscreenCanvas(${program.width}, ${program.height});
      const values = {};
      let draw;
      onmessage = ({ data }) => {
        Object.assign(values, data.values);
        draw ??= mount(canvas, values);
        function step() {
          if (draw(data.timeMs)) { const bytes = pixels(canvas); postMessage(bytes, [bytes]); }
          else setTimeout(step, 10);
        }
        step();
      };`;
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'">`;
    const host = "https://studio.invalid/";
    await page.route(host, (r) =>
      r.fulfill({ contentType: "text/html", body: '<iframe sandbox="allow-scripts"></iframe>' }),
    );
    await page.goto(host);
    await page.locator("iframe").evaluate(
      (frame, html) =>
        new Promise<void>((resolve) => {
          frame.addEventListener("load", () => resolve(), { once: true });
          (frame as HTMLIFrameElement).srcdoc = html;
        }),
      html,
    );
    const frame = page.frames()[1];
    const result = await frame.evaluate(
      async ({ source, steps }) => {
        if (self.origin !== "null") throw Error("Expected opaque frame");
        const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        const worker = new Worker(url);
        const frames: string[] = [];
        try {
          for (const step of steps) {
            const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
              const timeout = setTimeout(() => reject(Error("Worker timeout")), 20_000);
              worker.onmessage = (event) => {
                clearTimeout(timeout);
                resolve(event.data);
              };
              worker.onerror = (event) => {
                clearTimeout(timeout);
                reject(Error(event.message + " " + event.lineno));
              };
              worker.postMessage(step);
            });
            const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            frames.push(Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(""));
          }
          return frames;
        } finally {
          worker.terminate();
          URL.revokeObjectURL(url);
        }
      },
      { source, steps },
    );
    assert.equal(requests.length, 0, "A live preview attempted a network request");
    return result;
  } finally {
    await page.close();
  }
}

function tuned(session: { rootPath: string; route: string; paths: string[] }, option: CloudOption) {
  return { ...session, options: [option], activeId: option.id };
}

async function standalone(browser: Browser) {
  const path = "art/dots.html";
  const prefix = '<!doctype html><style>body{margin:0}</style><canvas id="dots" width="1280" height="800"></canvas>';
  const script = `const context = document.getElementById("dots").getContext("2d");
    const spread = 12;
    function draw(ms) {
      context.fillStyle = "navy";
      context.fillRect(0,0,1280,800);
      context.fillStyle = "white";
      context.fillRect(50+ms/100,30,spread,18);
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);`;
  const html = prefix + "<script>" + script + "</script>";
  const files = { [path]: Buffer.from(html) };
  const session = { ...options, rootPath: "art", route: "/_studio/static/dots.html", paths: [path] };
  const option: CloudOption = {
    id: "dots",
    title: "Columns",
    summary: "Change width",
    controls: [{ id: "width", label: "Width", min: 1, max: 100, step: 1, unit: "px", value: 12 }],
    edits: [{ path, find: "const spread = 12;", replace: "const spread = {{width}};" }],
  };
  const active = tuned(session, option);
  const program = prepareInstrument(files, active);
  assert(program && program.canvasSelector === "#dots" && !program.isSeekable);
  assert.equal(prepareInstrument(files, { ...session, paths: [] }), null);
  const values = { width: 12 };
  const [a, b, c, d] = await render(browser, program, [
    { timeMs: 1000, values },
    { timeMs: 1000, values: { width: 82 } },
    { timeMs: 2000, values },
    { timeMs: 1000, values },
  ]);
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(a, d);
  option.controls[0].value = 82;
  const changed = applyEdits(files, session, exactEdits(option));
  const page = await browser.newPage();
  try {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await page.setContent(Buffer.from(changed[path]).toString("utf8"));
    await page.evaluate("draw(1000)");
    assert.equal(b, await browserFrame(page));
  } finally {
    await page.close();
  }
  for (const invalid of ["<script src='x'></script>", "<img>", "<canvas>", "<style>canvas{opacity:0}</style>"])
    assert.equal(prepareInstrument({ [path]: Buffer.from(html + invalid) }, active), null);
  const still = html.replace("requestAnimationFrame(draw);", "").replace("requestAnimationFrame(draw);", "draw(0);");
  const stillProgram = prepareInstrument({ [path]: Buffer.from(still) }, active);
  assert(stillProgram);
  const [e, f, g] = await render(browser, stillProgram, [
    { timeMs: 0, values },
    { timeMs: 0, values: { width: 82 } },
    { timeMs: 0, values },
  ]);
  assert.notEqual(e, f);
  assert.equal(e, g);
  console.log("Standalone canvas loop, static draw and exact browser source pixels passed.");
}

// Exercise the exact iframe/controller/worker bridge shipped to owners. Match
// what a person sees after compositing, in addition to the raw GPU bytes.
async function ownerView(browser: Browser, program: InstrumentProgram, steps: Step[], expected: string[]) {
  const script = await build({
    entryPoints: ["app/cloud/instrument-host.ts"],
    format: "iife",
    globalName: "StudioTest",
    bundle: true,
    minify: true,
    write: false,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests: string[] = [];
  try {
    await page.route(/.*/, (r) => {
      if (r.request().url() === "https://studio.invalid/")
        return r.fulfill({
          contentType: "text/html",
          body: '<!doctype html><style>body{margin:0}iframe{display:block;border:none}</style><iframe sandbox="allow-scripts" width="1280" height="800"></iframe>',
        });
      requests.push(r.request().url());
      return r.abort();
    });
    await page.goto("https://studio.invalid/");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    type API = typeof import("../../app/cloud/instrument-host");
    type Host = Window & { StudioTest: API; player: ReturnType<API["startInstrument"]>; ticks: number[] };
    for (const [i, step] of steps.entries()) {
      const values = Object.entries(step.values).map(([id, value]) => ({ id, value }));
      await page.evaluate(
        ({ i, program, tick }) => {
          const view = window as unknown as Host;
          if (i === 0) {
            view.ticks = [];
            view.player = view.StudioTest.startInstrument(document.querySelector("iframe")!, program, tick, false, {
              onFrame(frame) {
                view.ticks.push(frame.timeMs);
              },
              onFailure() {
                view.ticks.push(-1);
              },
            });
          } else {
            view.player.update(tick.values);
            view.player.seek(tick.timeMs);
          }
        },
        { i, program, tick: { values, timeMs: step.timeMs } },
      );
      await page.waitForFunction((n) => (window as unknown as Host).ticks.length > n, i, { timeout: 15_000 });
      assert.equal(await page.evaluate(() => (window as unknown as Host).ticks.at(-1)), step.timeMs);
      // OffscreenCanvas can present on the compositor after its JS draw returns.
      let actual = "";
      for (let attempt = 0; attempt < 4 && actual !== expected[i]; attempt++) {
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        actual = createHash("sha256")
          .update(await page.screenshot())
          .digest("hex");
      }
      assert.equal(actual, expected[i], "Owner preview must match cold browser pixels");
    }
    await page.evaluate(() => (window as unknown as Host).player.stop());
    assert.deepEqual(requests, []);
  } finally {
    await page.close();
  }
}

// Exercise the real screenshot path. Route all requests to in-memory fixture
// bytes and optionally replace the canvas during the screenshot.
async function timedCapture(browser: Browser, entry: Buffer, source: Uint8Array, expected: string) {
  const origin = "https://art.invalid";
  async function shot(body: string, scene = false, replaceCanvas = false) {
    const local: Browser = Object.create(browser);
    local.newContext = async options => {
      const context = await browser.newContext(options);
      const open = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await open();
        await page.route(/.*/, r => {
          if (r.request().url() === origin + "/") return r.fulfill({ contentType: "text/html", body });
          if (r.request().url() === origin + "/src/studio.live.js")
            return r.fulfill({ contentType: "application/javascript", body: Buffer.from(source) });
          return r.abort();
        });
        if (replaceCanvas) {
          const screenshot = page.screenshot.bind(page);
          page.screenshot = async options => {
            const png = await screenshot(options);
            await page.evaluate(() => {
              const canvas = document.querySelector("canvas")!;
              canvas.replaceWith(canvas.cloneNode());
            });
            return png;
          };
        }
        return page;
      };
      return context;
    };
    return capture(local, origin, {
      route: "/", theme: "light", reducedMotion: true, warm: true, scene,
      runtime: { timeMs: 2280 }, timedCanvas: scene ? "#studio-shader" : "#field",
    });
  }
  const frame = await shot(entry.toString());
  const png = Buffer.from(frame.image.split(",")[1], "base64");
  assert.equal(createHash("sha256").update(png).digest("hex"), expected,
    "A confirmed timed capture must match the independent mounted render");
  const page = '<!doctype html><style>body{margin:0}canvas,main{display:block;width:100vw;height:100vh}</style>';
  const field = '<canvas id="field" data-studio-time-ms="2280"></canvas>';
  for (const body of [
    '<canvas id="field"></canvas>',
    field.replace("2280", "2281"),
    field + '<div id="field"></div>',
    '<main id="field" data-studio-time-ms="2280">Loading</main>',
    field.replace("<canvas", '<canvas style="width:640px"'),
  ]) await assert.rejects(shot(page + body), /did not confirm the requested playhead/);
  await assert.rejects(shot(page + field, false, true), /did not confirm the requested playhead/);
  const scene = await shot(page + '<canvas id="studio-shader"></canvas>', true);
  assert.equal(scene.targets[0]?.selector, "#studio-shader");
  console.log("Mounted clock, full canvas, stable draw and Studio scene checks passed.");
}

async function mounted(browser: Browser) {
  const path = "art/src/studio.live.js";
  const root = resolve("scripts/cloud/instrument-fixture");
  const session = { ...options, rootPath: "art", route: "/", paths: [path] };
  const entry = await readFile(join(root, "index.html"));
  const text = await readFile(join(root, "src/studio.live.js"), "utf8");
  const files = { [path]: Buffer.from(text) };
  const option = suggestInstrument(files, session);
  assert(option);
  assert.deepEqual(
    option.controls.map((c) => c.id),
    ["turbulence", "gravity", "spread", "seed"],
  );
  assert.deepEqual(applyEdits(files, session, exactEdits(option)), files);
  const active = tuned(session, option);
  const program = prepareInstrument(files, active);
  assert(program?.isSeekable && program.canvasSelector === "#field");
  assert(seekableInstrument({ ...session, files, option }));
  assert.equal(prepareInstrument(files, { ...active, route: "/other" }), null);
  assert.equal(suggestInstrument(files, { ...session, paths: [] }), null);
  for (const bad of [
    text.replace('canvas: "#field"', 'canvas: "#field,body"'),
    text.replace("width: 1280", "width: 8192"),
    text.replace("turbulence: 0.62", "turbulence: 2"),
    text.replace("turbulence: 0.62", "turbulence: Math.random()"),
    text.replace("seekable: true", 'seekable: "true"'),
    'import other from "./other";\n' + text,
    text.replace("const gl =", "Math.random(); const gl ="),
  ]) {
    const rejected = { [path]: Buffer.from(bad) };
    assert.equal(suggestInstrument(rejected, session), null);
    assert.equal(prepareInstrument(rejected, active), null);
    assert(!seekableInstrument({ ...session, files: rejected, option }));
  }
  const altered = structuredClone(option);
  altered.edits.push({ path, find: "18_000", replace: "21_000" });
  assert.equal(prepareInstrument(files, tuned(session, altered)), null);
  const substituted = applyEdits(files, session, exactEdits(altered));
  assert(!seekableInstrument({ ...session, files: substituted, option: altered }));
  const feedback = { [path]: Buffer.from(text.replace("seekable: true", "seekable: false")) };
  assert.equal(prepareInstrument(feedback, active)?.isSeekable, false);
  assert(!seekableInstrument({ ...session, files: feedback, option }));
  const enlarged = structuredClone(option);
  enlarged.controls[0].max = 45;
  assert.equal(prepareInstrument(files, tuned(session, enlarged)), null);
  const values = Object.fromEntries(option.controls.map((c) => [c.id, c.value]));
  const tunedValues: Values = { turbulence: 0.34, gravity: 0.86, spread: 0.75, seed: 275 };
  const stages = [
    { timeMs: 1000, values },
    { timeMs: 1000, values: tunedValues },
    { timeMs: 2280, values: tunedValues },
    { timeMs: 1000, values },
  ];
  const [a, b, c, d] = await render(browser, program, stages);
  assert.notEqual(a, b);
  assert.notEqual(b, c);
  assert.equal(a, d);
  for (const control of option.controls) control.value = tunedValues[control.id];
  const changed = applyEdits(files, session, exactEdits(option));
  assert.equal(seekableCanvas({ ...session, files: changed, option }), "#field");
  const site = "https://art.invalid/";
  const expectedFrames: string[] = [];
  for (const [label, source, clock, expected] of [
    ["original", files[path], 1000, a],
    ["tuned", changed[path], 1000, b],
    ["captured", changed[path], 2280, c],
  ] as const) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.route(/.*/, (r) => {
        if (r.request().url() === site) return r.fulfill({ contentType: "text/html", body: entry });
        if (r.request().url() === site + "src/studio.live.js")
          return r.fulfill({
            contentType: "application/javascript",
            body: Buffer.from(source),
          });
        return r.abort();
      });
      await page.addInitScript((ms) => {
        Object.assign(globalThis, { __studioTimeMs: ms });
      }, clock);
      await page.goto(site);
      await page.waitForSelector('body[aria-busy="false"]');
      assert.equal(await browserFrame(page), expected, "Fresh " + label + " app did not match worker");
      const png = await page.screenshot();
      expectedFrames.push(createHash("sha256").update(png).digest("hex"));
      const dir = process.env.STUDIO_INSTRUMENT_EVIDENCE;
      if (dir) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "field-" + label + ".png"), png);
      }
    } finally {
      await page.close();
    }
  }
  await timedCapture(browser, entry, changed[path], expectedFrames[2]);
  await ownerView(browser, program, stages, [...expectedFrames, expectedFrames[0]]);
  console.log(
    "18,000 instanced WebGL2 particles, owner iframe pixels, explicit opt-in, changed seed, time and exact source replay passed.",
  );
}

async function shader(browser: Browser) {
  const preset = "art/src/presets/hues.ts";
  const session = { ...options, rootPath: "art", route: "/_studio/scene/orange", paths: [preset] };
  const files: Files = {
    "art/src/engine.ts": Buffer.from(`import fragment from "./paint.glsl";
export class GradientEngine {
  constructor(canvas, options) {
    const gl = this.gl = canvas.getContext("webgl2", options);
    const program = gl.createProgram();
    function attach(type, code) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if(!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error("shader");
      gl.attachShader(program, shader);
    }
    attach(gl.VERTEX_SHADER, "#version 300 es\\nvoid main(){gl_Position = vec4(gl_VertexID == 1 ? 3. : -1.,gl_VertexID == 2 ? 3. : -1.,0.,1.);}");
    attach(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    gl.useProgram(program);
    this.phase = gl.getUniformLocation(program, "phase");
  }
  setElapsedTime(time:number){this.time=time}
  startLoop(){}
  resize(w:number,h:number){this.gl.viewport(0,0,w,h)}
  render(state){this.gl.uniform1f(this.phase, this.time * state.speed);this.gl.drawArrays(this.gl.TRIANGLES,0,3);return true;}
}`),
    "art/src/config.ts": Buffer.from("export function resolveConfig(scene) {return scene}"),
    "art/src/paint.glsl": Buffer.from(
      "#version 300 es\nprecision highp float; uniform float phase; out vec4 paint; void main(){paint=vec4(gl_FragCoord.x/640.,sin(phase)*.5+.5,0.,1.);}",
    ),
    [preset]: Buffer.from(
      "export const orange: GradientConfig = { speed: 0.4 };\nexport const red: GradientConfig = { speed: 0.8 };",
    ),
    "art/unrelated.ts": Buffer.from("NEVER_ATTACH_THIS"),
  };
  assert.equal(suggestInstrument(files, { ...session, paths: [] }), null);
  assert.equal(prepareInstrument(files, { ...session, paths: [] }), null);
  const option = suggestInstrument(files, session);
  assert(option);
  assert.deepEqual(
    option.controls.map((c) => c.id),
    ["speed"],
  );
  assert.deepEqual(applyEdits(files, session, exactEdits(option)), files);
  const active = tuned(session, option);
  const program = prepareInstrument(files, active);
  assert(program?.isSeekable);
  assert(!program.source.includes("NEVER_ATTACH_THIS"));
  assert.equal(prepareInstrument(files, { ...active, paths: [] }), null);
  assert.equal(prepareInstrument(files, { ...active, route: "/_studio/scene/red" }), null);
  assert.equal(prepareInstrument(files, { ...active, activeId: "missing" }), null);
  assert.equal(prepareInstrument(files, { ...active, rootPath: "../art" }), null);
  for (const replace of ['{ speed:"{{speed}}" }', "{ speed:0.4 /* {{speed}} */ }"]) {
    assert.equal(
      prepareInstrument(files, tuned(session, { ...option, edits: [{ ...option.edits[0], replace }] })),
      null,
    );
  }
  const values = { speed: 0.4 };
  const [a, b, c, d] = await render(browser, program, [
    { timeMs: 1000, values },
    { timeMs: 1000, values: { speed: 1.2 } },
    { timeMs: 2000, values },
    { timeMs: 1000, values },
  ]);
  assert.notEqual(a, b, "Knob should reach the actual WebGL uniform");
  assert.notEqual(a, c, "Scrubbing time should change the shader");
  assert.equal(a, d, "Returning to the saved instant must restore the pixels");
  const changed = structuredClone(option);
  changed.controls[0].value = 1.2;
  const bytes = applyEdits(files, session, exactEdits(changed));
  const cold = prepareInstrument(bytes, session);
  assert(cold);
  assert.equal((await render(browser, cold, [{ timeMs: 1000, values: {} }]))[0], b, "Code must match the tuned pixels");
  console.log("Live WebGL worker, source round-trip, seek, scope and binding checks passed.");
}

async function coldFrame(browser: Browser, files: Files, timeMs: number) {
  const scene = prepareScene(files, "");
  assert(scene);
  const dir = await mkdtemp(join(tmpdir(), "studio-instrument-"));
  try {
    await symlink(resolve("node_modules"), join(dir, "node_modules"), "dir");
    for (const path of scene.scene.paths) {
      await mkdir(join(dir, dirname(path)), { recursive: true });
      await writeFile(join(dir, path), files[path]);
    }
    const { path, content } = scene.scene.entry;
    await writeFile(
      join(dir, path),
      content.toString().replace(".listen(4137,", ".listen(0,") +
        '\nserver.on("listening", () => process.send(server.address().port));',
    );
    const child = fork(path, { cwd: dir, env: { NODE_ENV: "test" }, execArgv: [] });
    try {
      const [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
      const page = await browser.newPage();
      try {
        const origin = "http://127.0.0.1:" + port;
        await page.route(/.*/, (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
        await page.addInitScript((ms) => {
          Object.assign(globalThis, { __studioTimeMs: ms });
        }, timeMs);
        await page.goto(origin + "/halo");
        await page.waitForSelector('body[aria-busy="false"]');
        return await browserFrame(page);
      } finally {
        await page.close();
      }
    } finally {
      child.kill();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function pinnedScene(browser: Browser, checkout: string) {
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
  const files: Files = {};
  for (const p of paths) files[p] = await readFile(join(checkout, p));
  assert.equal(
    digest(paths.map((p) => [p, Buffer.from(files[p]).toString("base64")])),
    "5c129e672dc2bc508dc9ce8c8e6bf9f49b2f507f9a2778049b39486511fef999",
    "Unexpected fixture bytes",
  );
  const session = { ...options, route: "/_studio/scene/halo", paths: ["packages/core/src/presets/light-fields.ts"] };
  const option = suggestInstrument(files, session);
  assert(option && option.controls.length >= 5);
  assert.deepEqual(applyEdits(files, session, exactEdits(option)), files);
  const program = prepareInstrument(files, tuned(session, option));
  assert(program?.isSeekable);
  const values = Object.fromEntries(option.controls.map((c) => [c.id, c.value]));
  const controls: Values = { ...values, "layer1-distortion": 0.75, "layer1-speed": 1.75, grain: 0.1 };
  const [a, b, c, d] = await render(browser, program, [
    { timeMs: 1000, values },
    { timeMs: 1000, values: controls },
    { timeMs: 1600, values: controls },
    { timeMs: 1000, values },
  ]);
  assert.notEqual(a, b);
  assert.notEqual(b, c);
  assert.equal(a, d);
  for (const control of option.controls) control.value = controls[control.id];
  const changed = applyEdits(files, session, exactEdits(option));
  const cold = await coldFrame(browser, changed, 1600);
  assert.equal(c, cold, "Actual app cold shader and tuned worker at a saved time must match");
  console.log(
    "Pinned wavr shader: " +
      option.controls.length +
      " live controls, play, restore and independent cold app frame match.",
  );
}

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    await shader(browser);
    await standalone(browser);
    await mounted(browser);
    if (process.argv[2]) await pinnedScene(browser, process.argv[2]);
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
