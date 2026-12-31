import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { Sandbox } from "@vercel/sandbox";
import { createAdaptiveOption, readAppFromFiles } from "../../../lib/cloud/adaptive";
import { controlsAt, hitGrid } from "../../../lib/cloud/adaptive/point";
import { suggestDrawing } from "../../../lib/cloud/adaptive/suggest";
import { applyEdits, exactEdits } from "../../../lib/cloud/edits";
import { candidates } from "../../../lib/cloud/runner/adaptive-controls";
import { prepareAdaptive, type AdaptiveBuild } from "../../../lib/cloud/runner/adaptive-plan";
import { runIsolated } from "../../../lib/cloud/runner/sandbox";
import type { RenderInput } from "../../../lib/cloud/types";
import { adaptiveFixture, localAdaptive, paintedPoster } from "./adaptive-fixture";

const paths = ["src/field.js", "src/style.css"];

// Observe what goes into the VM and what can come back. Execute no app code.
async function transport(input: RenderInput, ids: string[], deny: boolean, oversized?: "build" | "response") {
  let started = false, delivered = false, stopped = false, adaptiveFrame = false;
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    routes: [],
    async update(policy: { networkPolicy: string }) {
      if (deny) this.networkPolicy = policy.networkPolicy;
    },
    async writeFiles(files: { path: string; content: Buffer }[]) {
      for (const { path, content } of files) {
        if (/\/(?:modules\.json|adaptive-build\.mjs|request\.json|src\/field\.js)$/.test(path))
          assert.equal(this.networkPolicy, "deny-all");
        if (path.endsWith("/request.json"))
          adaptiveFrame = JSON.parse(content.toString()).adaptiveFrame === true;
        if (path.endsWith("/modules.json")) {
          assert.deepEqual(JSON.parse(content.toString()).map((m: { file: string }) => m.file).sort(), paths);
          delivered = true;
        }
      }
    },
    async runCommand({ cmd, args }: { cmd: string; args: string[] }) {
      if (args.includes("/vercel/sandbox/adaptive-build.mjs")) {
        assert(delivered);
        assert.equal(this.networkPolicy, "deny-all");
        assert.equal(cmd, "runuser");
        assert.deepEqual(args.slice(0, 5), ["-u", "studioapp", "--", "env", "-i"]);
        started = true;
        if (oversized === "build") return { wait: async () => ({ exitCode: 65 }) };
      }
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      if (input.option) return Readable.from([Buffer.from(JSON.stringify({
        width: 1280, height: 800, targets: [], image: "data:image/png;base64,iVBORw0KGgoA",
      }))]);
      if (oversized === "response") return Readable.from([Buffer.alloc(6_100_001)]);
      const adaptive = { html: "<canvas></canvas>", ids };
      return Readable.from([Buffer.from(JSON.stringify(adaptive))]);
    },
  };
  let build: AdaptiveBuild | undefined;
  const create = async () => ({
    persistent: false, currentSession: () => session, stop: async () => { stopped = true; return { status: "stopped" }; },
  }) as unknown as Sandbox;
  if (input.option) {
    await runIsolated(input, create);
    assert(adaptiveFrame && stopped && !delivered, "Cold approval needs a seeded frame without probe code");
    return;
  }
  const work = runIsolated(input, create, undefined, undefined, { paths, receive: result => { build = result; } });
  if (oversized) {
    await assert.rejects(work, { status: 422, message: /too large for interactive playback/ });
    assert(!build);
  } else if (deny) {
    assert.equal(await work, undefined);
    assert(build);
    assert.deepEqual(build.sheet.controls.map(c => c.id), ids);
  } else {
    await assert.rejects(work, /isolation/);
    assert(!build);
  }
  assert.equal(delivered, deny);
  assert.equal(adaptiveFrame, false);
  assert.equal(started, deny);
  assert(stopped);
}

function contextualControls() {
  const files: Record<string, Buffer> = {
    "drawing.js": Buffer.from(`const particles = {count: 128, drift: 0.6};
const layer = { uniforms: { uBlur: { value: 4 } } };
const fragmentShader = \`void main() {
  float glow = pow(1.0 - dist, 1.6);
  gl_FragColor = vec4(color * (glow * 2.8), 1.0);
}\`;`),
    "layout.css": Buffer.from(".card {padding: 8px 12px; opacity: 0.95} .row {gap: 16px} .card {padding: 5px}"),
  };
  const paths = Object.keys(files);
  const app = readAppFromFiles(files, "", paths);
  const sheet = candidates(app, file => files[file].toString());
  const labels = sheet.controls.map(c => c.label);
  assert.equal(labels[0], "Glow");
  assert.equal(app.cells.get("drawing.js#fragmentShader.gl_FragColor")!.value, 2.8);
  assert.equal(sheet.controls[0].id, "c" + app.cells.get("drawing.js#fragmentShader.gl_FragColor")!.slot);
  assert.deepEqual(labels.sort(), ["Card opacity", "Card padding", "Glow", "Layer blur", "Particles drift", "Row spacing"]);
  const opacity = sheet.controls.find(c => c.label === "Card opacity")!.parts[0];
  assert("cell" in opacity && opacity.low > 0 && opacity.high === 1);
  const padding = sheet.controls.find(c => c.label === "Card padding")!;
  assert.equal(padding.parts.length, 2);
  const option = createAdaptiveOption({
    files, paths, rootPath: "", id: "card", sheet, cells: Object.keys(sheet.bindings).map(id => app.cells.get(id)!),
  });
  option.controls.find(c => c.id === padding.id)!.value = 1;
  const edited = applyEdits(files, { rootPath: "", paths }, exactEdits(option));
  assert.equal(Buffer.from(edited["layout.css"]).toString(), files["layout.css"].toString().replace("8px 12px", "11.6px 17.4px"));

  const styles = 'input, textarea {width: 100px; height: 48px; border: 1px solid #999} button {padding-left: 1rem; width: 120px}' +
    '[role="tab"] {color: #ac1515} [role="tabpanel"] {padding: 20px} [data-name="private"] {height: 20px}';
  const file = "form page.html";
  const page = { rootPath: "", route: "/_studio/static/" + file, availablePaths: [file] };
  const html = `<head><style>${styles}</style></head><body><input><button>Send</button></body>`;
  const formFiles = { [file]: Buffer.from(html) };
  assert.equal(suggestDrawing(formFiles, page), file);
  assert.equal(suggestDrawing(formFiles, { ...page, availablePaths: [] }), undefined);
  assert.equal(suggestDrawing(formFiles, { ...page, scrollY: 10 }), undefined);
  assert.equal(suggestDrawing({ [file]: Buffer.from(html + "<style>body{padding:10px}</style>") }, page), undefined);
  const form = readAppFromFiles(formFiles, "", [file]);
  const fields = candidates(form, () => html).controls.map(c => c.label);
  for (const label of ["Field width", "Field border lightness", "Button left padding", "Tab text hue", "Tab panel padding"])
    assert(fields.includes(label), label);
  assert(!fields.join(" ").includes("private"));
  assert(fields.indexOf("Button width") >= 0 && fields.indexOf("Button width") < fields.indexOf("Field height"));
}

function pointChecks(live: AdaptiveBuild) {
  const { columns, rows } = hitGrid;
  const ids = live.sheet.controls.map(c => c.id);
  assert.deepEqual(Object.keys(live.hitMap!), ids);
  assert(JSON.stringify(live.hitMap).length < 5120);
  const labels = (x: number, y: number) => controlsAt(live, x / 1280, y / 800)
    .map(id => live.sheet.controls.find(c => c.id === id)!.label);
  // Only the left disc has a tunable radius. Both share fill and position.
  assert.equal(labels(350, 380)[0], "Radius");
  assert(labels(420, 380).includes("Radius"));
  assert(!labels(860, 380).includes("Radius"));
  for (const x of [420, 860]) {
    assert(labels(x, 380).includes("Paint hue"));
    assert(labels(x, 380).includes("Spread"));
  }
  assert.deepEqual(labels(640, 600), []);

  // No invented target in gaps, for a global change, or on an old recipe.
  const length = columns * rows;
  const global = "f".repeat(length);
  const corners = "f" + "0".repeat(length - 2) + "f";
  const sheet = live.sheet;
  const sample = { sheet, hitMap: {
    [ids[0]]: global, [ids[1]]: corners, [ids[2]]: "f" + "2".repeat(length - 1),
    [ids[3]]: "malformed", unknown: corners,
  } };
  assert.deepEqual(controlsAt(sample, 0, 0), [ids[1], ids[2]]);
  assert.deepEqual(controlsAt(sample, 1, 1), [ids[1]]);
  assert.deepEqual(controlsAt(sample, .5, .5), []);
  assert.deepEqual(controlsAt(sample, -.001, 0), []);
  assert.deepEqual(controlsAt(sample, NaN, 0), []);
  assert.deepEqual(controlsAt({ sheet }, 0, 0), []);
}

async function main() {
  contextualControls();
  const input = await adaptiveFixture();
  const fail = () => { throw new Error("Unexpected bundle"); };
  const plan = prepareAdaptive(input, { paths, receive: fail });
  for (const oversized of [{ tooLarge: true }, { ids: [], html: "a".repeat(5_500_001) }]) {
    assert.throws(() => plan.accept(oversized), { status: 422, message: /too large for interactive playback/ });
  }
  assert.throws(() => plan.accept({ ids: ["unconfirmed"], html: "<canvas>" }), /visual check/);
  assert.throws(() => plan.accept({ ids: ["c0"], html: "<canvas>", controls: [] }));
  assert.throws(() => plan.accept({ ids: [plan.probe.tests[0].id], html: "<canvas>", grids: ["private source"] }), /invalid_format/);
  assert.throws(() => prepareAdaptive(input, { paths: ["../x.js"], receive: fail }), /confirmed files/);
  assert.deepEqual(plan.probe.assets.map(([path]) => path).sort(), ["/data/field.json", "/data/radii.bin"]);
  await transport(input, [plan.probe.tests[0].id], false);
  await transport(input, [plan.probe.tests[0].id], true);
  await transport(input, [], true, "build");
  await transport(input, [], true, "response");

  const live = await localAdaptive(input, paths);
  pointChecks(live);
  assert(live.sheet.controls.some(c => c.label === "Spread"));
  assert(live.cells.some(c => c.lang === "css"));
  assert(live.cells.every(c => c.code === ""));
  const hits = { context: "test", hitMap: live.hitMap! };
  const option = createAdaptiveOption({ ...input, paths, id: "field", cells: live.cells, sheet: live.sheet, hits });
  assert(option.adaptive);
  await transport({ ...input, option }, [], true);
  assert.deepEqual(option.adaptive.hits, hits);
  const resumed = prepareAdaptive(input, { paths, recipe: option.adaptive, receive: fail });
  assert.deepEqual(resumed.probe.tests, []);
  assert.notEqual(resumed.probe.setup.key, live.key);
  assert.throws(() => prepareAdaptive({
    ...input, files: { ...input.files, [paths[0]]: Buffer.from(Buffer.from(input.files[paths[0]]).toString().replace("220", "230")) },
  }, { paths, recipe: option.adaptive, receive: fail }), /changed/);
  const poster = await paintedPoster();
  const drawing = poster.live;
  assert.deepEqual(drawing.sheet.controls.map(c => c.label), ["Core radius", "Fill hue", "Halo radius"]);
  assert.deepEqual(controlsAt(drawing, 428 / 1280, 248 / 800), [drawing.sheet.controls[0].id]);
  assert.deepEqual(controlsAt(drawing, 620 / 1280, 248 / 800), [drawing.sheet.controls[2].id]);
  assert(drawing.cells.every(c => drawing.sheet.bindings[c.id].how === "replay" && !c.name.startsWith("hidden")));
  const saved = createAdaptiveOption({
    ...poster.input, paths: [poster.file], id: "poster", cells: drawing.cells, sheet: drawing.sheet,
  });
  saved.controls.find(c => c.label === "Halo radius")!.value = 1;
  const changed = applyEdits(poster.input.files, { rootPath: "", paths: [poster.file] }, exactEdits(saved));
  assert.equal(Buffer.from(changed[poster.file]).toString(), poster.input.files[poster.file].toString().replace("140", "203"));
  const replay = prepareAdaptive(poster.input, { paths: [poster.file], recipe: saved.adaptive, receive: fail });
  assert.equal(saved.adaptive?.hits, undefined);
  assert.deepEqual(replay.probe.tests, []);
  assert.equal(replay.probe.setup.replays.length, drawing.cells.length);
  console.log("Contextual shader gain, grouped CSS, verified canvas replay and exact inline edits passed.");
  console.log("Verified localized control hits, shared effects, global and empty fallbacks, and saved hints passed.");
  console.log("Adaptive Vite build, real Chromium checks, pinned resume and simulated private transport passed.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
