/** Offline proof only. Point this at a checkout of litterthanlit/wavr
 * 45de5270e0ddbae2a53634ce2e70a99808d62e70. Never evaluate project scripts.
 * Verify every source byte before opening a browser, even for the local test. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { Sandbox } from "@vercel/sandbox";
import { chromium } from "playwright";
import { applyEdits, digest, exactEdits, parseCloudRequest } from "../../../lib/cloud/edits";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { preparePlan } from "../../../lib/cloud/runner/preview";
import { runIsolated, sanitizeFrame } from "../../../lib/cloud/runner/sandbox";
import { prepareScene } from "../../../lib/cloud/runner/scene";
import type { CloudOption, RenderInput } from "../../../lib/cloud/types";

const preset = "packages/core/src/presets/light-fields.ts";
const inputs = [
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

// Exercise the real sandbox transport against a recording SDK, never a VM.
async function transport(input: RenderInput, expectedPaths: string[], hint: string) {
  const { files, route, rootPath } = input;
  const plan = preparePlan(files, rootPath, route);
  assert.deepEqual([...(plan.editablePaths ?? [])].sort(), [...expectedPaths].sort());
  assert.match(plan.command, /isolated WebGL/);
  assert.match(plan.install, /TypeScript/);
  assert.throws(() => preparePlan(files, rootPath, "/"));
  assert.throws(() => preparePlan(files, rootPath, route + "/unknown"));
  const prefix = rootPath ? rootPath + "/" : "";
  const uploaded: string[] = [];
  let stopped = 0,
    installs = 0,
    launches = 0,
    requests = 0;
  const session = {
    routes: [],
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    async update(policy: { networkPolicy: string }) {
      assert.equal(policy.networkPolicy, "deny-all");
      this.networkPolicy = policy.networkPolicy;
    },
    async writeFiles(batch: { path: string; content: Buffer }[]) {
      for (const { path, content } of batch) {
        if (path.includes("/incoming/")) {
          assert.equal(this.networkPolicy, "deny-all");
          uploaded.push(path.split("/incoming/")[1]);
        } else if (path.endsWith("/request.json")) {
          requests++;
          const settings = JSON.parse(content.toString());
          assert.equal(settings.scene, true);
          assert.equal(settings.route, "/" + route.split("/").at(-1));
        } else if (path.includes("/project/") && path.endsWith("/package.json")) {
          assert.deepEqual(JSON.parse(content.toString()), { dependencies: { typescript: "5.9.3" } });
        }
      }
    },
    async runCommand(job: { args: string[] }) {
      if (job.args.includes("ci")) {
        installs++;
        assert(job.args.includes("--ignore-scripts"));
      }
      if (job.args.includes("studioapp") && job.args.includes("node")) {
        launches++;
        assert.equal(this.networkPolicy, "deny-all");
        assert.deepEqual(job.args.slice(-2), ["node", "studio-scene.mjs"]);
      }
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      return Readable.from([
        Buffer.from(
          JSON.stringify({
            width: 1280,
            height: 800,
            image: "data:image/png;base64,iVBORw0KGgoA",
            targets: [
              {
                label: "Shader",
                selector: "#studio-shader",
                x: 0,
                y: 0,
                width: 1280,
                height: 800,
                path: hint,
              },
            ],
          }),
        ),
      ]);
    },
  };
  const frame = await runIsolated(
    input,
    async () =>
      ({
        persistent: false,
        currentSession: () => session,
        async stop() {
          stopped++;
          return { status: "stopped" };
        },
      }) as unknown as Sandbox,
  );
  assert.equal(frame.targets[0].path, prefix + hint);
  assert.deepEqual(uploaded.sort(), [...expectedPaths, prefix + "studio-scene.mjs"].sort());
  assert.deepEqual([stopped, installs, launches, requests], [1, 2, 1, 1]);
}

async function run() {
  const fixture = {
    "art/src/engine.ts": Buffer.from(
      'import fragment from "./paint.glsl";\nexport class GradientEngine {setElapsedTime(){} render(){} startLoop(){} resize(){}}',
    ),
    "art/src/config.ts": Buffer.from("export function resolveConfig(scene) {return scene}"),
    "art/src/paint.glsl": Buffer.from("void main(){}"),
    "art/src/presets/hues.ts": Buffer.from("export const orange: GradientConfig = {};"),
  };
  const input: RenderInput = {
    route: "/_studio/scene/orange",
    rootPath: "art",
    theme: "light",
    reducedMotion: false,
    files: {
      ...fixture,
      "art/.env": Buffer.from("secret"),
      "art/unrelated.ts": Buffer.from("not requested"),
    },
  };
  await transport(input, Object.keys(fixture), "src/presets/hues.ts");
  assert.throws(() =>
    prepareScene({ ...fixture, "art/src/engine.ts": Buffer.from("export class Other{}") }, "../art"),
  );
  assert.throws(() => prepareScene({ ...fixture, "art/src/paint.glsl": Buffer.alloc(1_000_001) }, "art"));
  assert.equal(
    prepareScene({ ...fixture, "art/src/engine.ts": Buffer.from("export class Other{}") }, "art"),
    null,
  );
  console.log("Opt-in WebGL plan, source allowlist and simulated sandbox transport passed.");
  const checkout = process.argv[2];
  if (!checkout) return;
  const files: RenderInput["files"] = {};
  for (const p of inputs) files[p] = await readFile(join(checkout, p));
  assert.equal(
    digest(inputs.map((p) => [p, Buffer.from(files[p]).toString("base64")])),
    "5c129e672dc2bc508dc9ce8c8e6bf9f49b2f507f9a2778049b39486511fef999",
    "Unexpected fixture bytes",
  );
  files[".env.local"] = Buffer.from("never copied");
  files["package.json"] = Buffer.from('{"scripts":{"dev":"never run"}}');
  const prepared = prepareScene(files, "");
  assert(prepared && prepared.presets.includes("halo") && prepared.presets.length === 26);
  assert.deepEqual(
    prepared.scene.paths,
    inputs.filter((p) => !p.endsWith(".json")),
  );
  assert.deepEqual(prepared.generators, []);
  await transport(
    { files, route: "/_studio/scene/halo", rootPath: "", theme: "light", reducedMotion: false },
    prepared.scene.paths,
    preset,
  );
  assert.throws(() => prepareScene({ ...files, "studio-scene.mjs": Buffer.from("bad") }, ""));
  assert.throws(() =>
    prepareScene(
      {
        ...files,
        [preset]: Buffer.concat([
          files[preset],
          Buffer.from('\nimport { secret } from "../../../../.env.local";'),
        ]),
      },
      "",
    ),
  );
  assert.equal(prepareScene(files, "apps/editor"), null);
  const scope = { rootPath: "", paths: [preset] };
  const find = Buffer.from(files[preset])
    .toString()
    .match(/^export const halo: GradientConfig = \{[\s\S]+?^\};/m)![0];
  const idea: CloudOption = {
    id: "A",
    title: "Lime halo",
    summary: "Rotate the palette and reshape the ring.",
    edits: [
      {
        path: preset,
        find,
        replace: find
          .replace("grain: 0.08,", "grain: 0.08,\n  hueShift: {{hue}},")
          .replace("complexity: 3,", "complexity: {{complexity}},")
          .replace("distortion: 0.3,", "distortion: {{distortion}},"),
      },
    ],
    controls: [
      { id: "hue", label: "Palette hue", unit: "deg", min: -180, max: 180, step: 1, value: 95 },
      { id: "complexity", label: "Complexity", unit: "number", min: 1, max: 8, step: 1, value: 6 },
      { id: "distortion", label: "Distortion", unit: "number", min: 0, max: 1, step: 0.01, value: 0.72 },
    ],
  };
  parseCloudRequest({ action: "submit", projectId: "test", options: [idea] });
  const tuned = applyEdits(files, scope, exactEdits(idea));
  const resumed = applyEdits(files, scope, JSON.parse(JSON.stringify(exactEdits(idea))));
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--use-gl=angle", "--use-angle=swiftshader"],
  });
  async function render(source: RenderInput["files"], reducedMotion: boolean) {
    const plan = prepareScene(source, "");
    assert(plan && plan.plan.digest === prepared?.plan.digest);
    const dir = await mkdtemp(join(tmpdir(), "studio-shader-"));
    try {
      await symlink(resolve("node_modules"), join(dir, "node_modules"), "dir");
      for (const p of plan.scene.paths) {
        await mkdir(join(dir, dirname(p)), { recursive: true });
        await writeFile(join(dir, p), source[p]);
      }
      const { path, content } = plan.scene.entry;
      // Use a private random test port. Only the trusted entry runs in Node.
      await writeFile(
        join(dir, path),
        content.toString().replace(".listen(4137,", ".listen(0,") +
          '\nserver.on("listening", () => process.send(server.address().port));',
      );
      const child = fork(path, { cwd: dir, env: { NODE_ENV: "test" }, execArgv: [] });
      try {
        const [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
        const origin = "http://127.0.0.1:" + port;
        for (const url of [
          "/.env.local",
          "/studio-scene.mjs",
          "/node_modules/typescript/package.json",
          "/unknown",
        ])
          assert.equal((await fetch(origin + url)).status, 404);
        const input = {
          files: source,
          route: "/halo",
          rootPath: "",
          theme: "light" as const,
          reducedMotion,
          pressSelector: undefined,
          scene: true,
        };
        const frame = sanitizeFrame(await capture(browser, origin, input), input);
        const bytes = Buffer.byteLength(JSON.stringify(frame));
        console.log({ bytes, motion: frame.motion?.length, digest: digest(frame.image) });
        assert.equal(frame.targets[0]?.path, preset);
        assert(bytes <= 940000);
        if (!reducedMotion) assert(frame.motion && frame.motion.length >= 3);
        else assert.equal(frame.motion, undefined);
        return frame;
      } finally {
        child.kill();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  try {
    const before = await render(files, true);
    const after = await render(tuned, true);
    const replay = await render(resumed, false);
    assert(before.image !== after.image, "Shader tuning should change the picture");
    assert(after.image === replay.image, "Motion must start after the deterministic capture");
    const output = process.argv[3];
    if (output) {
      await mkdir(output, { mode: 0o700 });
      const save = (name: string, image: string) =>
        writeFile(join(output, name), Buffer.from(image.split(",")[1], "base64"));
      await save("original.png", before.image);
      await save("tuned.png", after.image);
      for (const [index, frame] of replay.motion!.entries())
        await save("motion" + String(index).padStart(2, "0") + ".jpg", frame.image);
      await writeFile(
        join(output, "controls.json"),
        JSON.stringify(
          {
            route: "/_studio/scene/halo",
            original: { hue: 0, complexity: 3, distortion: 0.3 },
            tuned: idea.controls,
            milliseconds: replay.motion!.map((f) => f.ms),
          },
          null,
          2,
        ),
      );
    }
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
