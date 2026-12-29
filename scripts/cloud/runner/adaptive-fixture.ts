// Test-only adapter for the fixed, reviewed fixtures below. Never execute
// caller-supplied app code, Vite plugins, configs or packages on this machine.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, copyFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { prepareAdaptive, type AdaptiveBuild } from "../../../lib/cloud/runner/adaptive-plan";
import type { CloudOption, RenderInput } from "../../../lib/cloud/types";
import { launchBrowser } from "./browser";
import { loadFixture } from "./index";

export async function adaptiveFixture(): Promise<RenderInput> {
  const vite = await loadFixture("vite");
  const files = {
    "package.json": vite.files["package.json"],
    "package-lock.json": vite.files["package-lock.json"],
    "index.html": Buffer.from('<!doctype html><html><head><title>Field</title></head><body><canvas id="field" width="1280" height="800"></canvas><script type="module" src="/src/field.js"></script></body></html>'),
    "public/data/field.json": Buffer.from('{"height":380}'),
    "public/data/radii.bin": Buffer.from([150, 100]),
    "src/style.css": Buffer.from("body {margin:0;background:#142135} canvas {display:block;border-radius:120px}"),
    "src/field.js": Buffer.from(`import "./style.css";
const spread = 220;
const radius = 72;
const paint = "#3de9cc";
const c = document.querySelector("canvas");
const ctx = c.getContext("2d");
// Model a WebGL camera using a deterministic 2D projection in this fixture.
let cameraYaw = 0, cameraZ = 0, from;
c.addEventListener("pointerdown", e => {
  c.setPointerCapture(e.pointerId);
  if (!e.isTrusted && c.hasPointerCapture(e.pointerId)) from = e.clientX;
});
c.addEventListener("pointermove", e => {
  if (from != null) cameraYaw += (e.clientX - from) / 150;
});
c.addEventListener("pointerup", () => { from = undefined; });
c.addEventListener("wheel", e => { cameraZ += e.deltaY; });
c.addEventListener("click", () => { throw Error("Unexpected native click"); });
async function run() {
  const config = await (await fetch(import.meta.env.BASE_URL+"data/field.json")).json();
  const radii = new Uint8Array(await (await fetch("/data/radii.bin")).arrayBuffer());
  function draw() {
    ctx.fillStyle = "#0e1219";
    ctx.fillRect(0,0,c.width,c.height);
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.arc(640-spread*Math.cos(cameraYaw),config.height,radius-cameraZ*.1,0,Math.PI*2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(640+spread,config.height,radii[1],0,Math.PI*2);
    ctx.fill();
    requestAnimationFrame(draw);
  }
  draw();
}
void run();`),
  };
  return { ...vite, files };
}

export async function localAdaptive(input: RenderInput, paths: string[], recipe?: CloudOption["adaptive"]): Promise<AdaptiveBuild> {
  const reviewed = await adaptiveFixture();
  assert.equal(input.rootPath, "");
  assert.equal(input.route, "/");
  assert.deepEqual(Object.keys(input.files).sort(), Object.keys(reviewed.files).sort());
  for (const [file, bytes] of Object.entries(reviewed.files)) assert(Buffer.from(bytes).equals(input.files[file]));
  return inspectFixture(reviewed, paths, recipe);
}

/** `extra` is markup written by a test in this repo. It runs beside the drawing. */
export async function paintedPoster(extra = "") {
  const file = "painted poster.html";
  const poster = `<!doctype html>${extra}<canvas width="840" height="480"></canvas><script>
function draw(ctx) {
  const core = {radius: 60};
  const halo = {radius: 140};
  const hidden = {radius: 42};
  ctx.clearRect(0,0,840,480);
  ctx.fillStyle = "#4955ef";
  ctx.beginPath();
  ctx.arc(420,240,halo.radius,0,Math.PI*2);
  ctx.fill();
  ctx.fillStyle = "#eb8721";
  ctx.beginPath();
  ctx.arc(420,240,core.radius,0,Math.PI*2);
  ctx.fill();
}
draw(document.querySelector("canvas").getContext("2d"));
</script>`;
  const input = { ...await adaptiveFixture(), route: "/_studio/static/" + file, files: { [file]: Buffer.from(poster) } };
  return { input, file, live: await inspectFixture(input, [file]) } as const;
}

async function inspectFixture(reviewed: RenderInput, paths: string[], recipe?: CloudOption["adaptive"]) {
  let result: AdaptiveBuild | undefined;
  const planned = prepareAdaptive(reviewed, { paths, recipe, receive: build => { result = build; } });
  const dir = await mkdtemp(join(tmpdir(), "studio-adaptive-"));
  const app = join(dir, "project");
  const tools = resolve("lib/cloud/runner/tools");
  const page = resolve("packages/instrument/src/page");
  try {
    await Promise.all(Object.entries(reviewed.files).map(async ([name, data]) => {
      const file = join(app, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
    }));
    await symlink(resolve("node_modules"), join(app, "node_modules"), "dir");
    for (const name of ["runtime.ts", "still.ts"]) await copyFile(join(page, name), join(dir, name));
    await copyFile(join(tools, "adaptive-probe.mjs"), join(dir, "adaptive-probe.mjs"));
    const file = join(app, ".studio-page");
    if (reviewed.route === "/") {
      await writeFile(join(dir, "modules.json"), JSON.stringify(planned.modules));
      await promisify(execFile)(process.execPath, [join(tools, "adaptive-build.mjs"), join(dir, "modules.json"), file], {
        cwd: app, timeout: 45_000, env: { NODE_ENV: "production", HOME: dir, PATH: process.env.PATH },
      });
    } else await writeFile(file, planned.modules[0].code);
    const probe = await import(pathToFileURL(join(dir, "adaptive-probe.mjs")).href);
    if (reviewed.route === "/" && !recipe) {
      // Both inputs fit separately. Their encoded combination must be
      // rejected before the first visual check, even without a browser.
      const large = join(dir, "large.html");
      await writeFile(large, "x".repeat(3_600_000));
      const adaptive = { ...planned.probe, assets: [["/data/field.bin", Buffer.alloc(1_500_000).toString("base64")]] };
      assert.deepEqual(await probe.inspectAdaptive(null, { adaptive, route: "/" }, large), { tooLarge: true });
    }
    const browser = await launchBrowser();
    try {
      planned.accept(await probe.inspectAdaptive(browser, {
        adaptive: planned.probe, route: reviewed.route, theme: reviewed.theme, reducedMotion: false,
      }, file));
    } finally { await browser.close(); }
    assert(result);
    return result;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
