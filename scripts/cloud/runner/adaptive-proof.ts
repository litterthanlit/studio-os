import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { Sandbox } from "@vercel/sandbox";
import { createAdaptiveOption } from "../../../lib/cloud/adaptive";
import { prepareAdaptive, type AdaptiveBuild } from "../../../lib/cloud/runner/adaptive-plan";
import { runIsolated } from "../../../lib/cloud/runner/sandbox";
import type { RenderInput } from "../../../lib/cloud/types";
import { adaptiveFixture, localAdaptive } from "./adaptive-fixture";

const paths = ["src/field.js", "src/style.css"];

// Observe what goes into the VM and what can come back. Execute no app code.
async function transport(input: RenderInput, ids: string[], deny: boolean) {
  let started = false, delivered = false, stopped = false;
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
      }
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      const adaptive = { html: "<canvas></canvas>", ids };
      return Readable.from([Buffer.from(JSON.stringify(adaptive))]);
    },
  };
  let build: AdaptiveBuild | undefined;
  const create = async () => ({
    persistent: false, currentSession: () => session, stop: async () => { stopped = true; },
  }) as unknown as Sandbox;
  const work = runIsolated(input, create, undefined, undefined, { paths, receive: result => { build = result; } });
  if (deny) {
    assert.equal(await work, undefined);
    assert(build);
    assert.deepEqual(build.sheet.controls.map(c => c.id), ids);
  } else {
    await assert.rejects(work, /isolation/);
    assert(!build);
  }
  assert.equal(delivered, deny);
  assert.equal(started, deny);
  assert(stopped);
}

async function main() {
  const input = await adaptiveFixture();
  const fail = () => { throw new Error("Unexpected bundle"); };
  const plan = prepareAdaptive(input, { paths, receive: fail });
  assert.throws(() => plan.accept({ ids: ["unconfirmed"], html: "<canvas>" }), /visual check/);
  assert.throws(() => plan.accept({ ids: ["c0"], html: "<canvas>", controls: [] }));
  assert.throws(() => prepareAdaptive(input, { paths: ["../x.js"], receive: fail }), /confirmed files/);
  assert.deepEqual(plan.probe.assets.map(([path]) => path).sort(), ["/data/field.json", "/data/radii.bin"]);
  await transport(input, [plan.probe.tests[0].id], false);
  await transport(input, [plan.probe.tests[0].id], true);

  const live = await localAdaptive(input, paths);
  assert(live.sheet.controls.some(c => c.label === "Spread"));
  assert(live.cells.some(c => c.lang === "css"));
  assert(live.cells.every(c => c.code === ""));
  const option = createAdaptiveOption({ ...input, paths, id: "field", cells: live.cells, sheet: live.sheet });
  assert(option.adaptive);
  const resumed = prepareAdaptive(input, { paths, recipe: option.adaptive, receive: fail });
  assert.deepEqual(resumed.probe.tests, []);
  assert.notEqual(resumed.probe.setup.key, live.key);
  assert.throws(() => prepareAdaptive({
    ...input, files: { ...input.files, [paths[0]]: Buffer.from(Buffer.from(input.files[paths[0]]).toString().replace("220", "230")) },
  }, { paths, recipe: option.adaptive, receive: fail }), /changed/);
  console.log("Adaptive Vite build, real Chromium checks, pinned resume and simulated private transport passed.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
