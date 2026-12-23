import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { Sandbox } from "@vercel/sandbox";
import { applyEdits, exactEdits } from "../../../lib/cloud/edits";
import { preparePlan } from "../../../lib/cloud/runner";
import { runIsolated } from "../../../lib/cloud/runner/sandbox";
import type { CloudFrame, RenderInput } from "../../../lib/cloud/types";
import { fixtureRunner, loadFixture, sampleOptions, sampleRefinement } from "./index";

async function transport(input: RenderInput, fixture: CloudFrame) {
  // No SDK calls. Exercise the same upload/boot/read/stop code with recorded bytes.
  for (const test of ["ok", "ports", "egress", "exit", "cancel", "credential", "invalid frame"]) {
    let stops = 0,
      installs = 0,
      launches = 0;
    let privateCode = false;
    const controller = new AbortController();
    const vm = {
      persistent: false,
      currentSession() {
        return {
          networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
          routes: test === "ports" ? [3000] : [],
          async writeFiles(files: { path: string; content: Buffer }[]) {
            for (const file of files) {
              assert(!file.path.endsWith(".env"));
              if (file.path.includes("/incoming/")) {
                privateCode = true;
                assert.equal(this.networkPolicy, "deny-all");
              }
            }
          },
          async runCommand(job: { cmd: string; args: string[]; detached: boolean }) {
            if (job.args.includes("ci")) installs++;
            if (job.args.includes("studioapp") && job.args.includes("node")) {
              assert(privateCode);
              assert.equal(this.networkPolicy, "deny-all");
              launches++;
            }
            assert(job.detached);
            if (test === "credential") throw new Error("DO_NOT_RETURN");
            return { wait: async () => ({ exitCode: test === "exit" ? 1 : 0 }) };
          },
          async update({ networkPolicy }: { networkPolicy: string }) {
            assert.equal(networkPolicy, "deny-all");
            if (test === "cancel") {
              controller.abort();
              throw new Error();
            }
            if (test !== "egress") this.networkPolicy = networkPolicy;
          },
          async readFile() {
            const payload =
              test === "invalid frame" ? { ...fixture, image: "data:text/html;base64,QQ==" } : fixture;
            return Readable.from([Buffer.from(JSON.stringify(payload))]);
          },
        };
      },
      async stop() {
        stops++;
      },
    };
    const run = runIsolated({ ...input, signal: controller.signal }, async (options) => {
      assert.equal(options.persistent, false);
      assert.deepEqual(options.ports, []);
      assert.deepEqual(options.networkPolicy, { allow: ["registry.npmjs.org"] });
      return vm as unknown as Sandbox;
    });
    if (test === "ok") {
      const result = await run;
      assert.equal(result.pressedScale, fixture.pressedScale);
      assert.equal(result.pressImage, fixture.pressImage);
      assert.equal(installs, 2);
      assert.equal(launches, 1);
    } else {
      await assert.rejects(run, (error: Error) => !error.message.includes("DO_NOT_RETURN"));
      if (test !== "invalid frame") assert.equal(privateCode, false);
    }
    assert.equal(stops, 1);
  }
  console.log(
    "Sandbox SDK transport fixture passed. Seven simulated outcomes including cancellation and cleanup.",
  );
}

async function main() {
  const original = await loadFixture("vite");
  const bytes = original.files["package.json"];
  const plan = preparePlan(original.files, "");
  const files = { ...original.files, "package.json": Buffer.from(Buffer.from(bytes).toString() + "\n") };
  assert.notEqual(preparePlan(files, "").digest, plan.digest);
  await assert.rejects(fixtureRunner.render({ ...original, files }), /Not an offline fixture/);
  const lock = Buffer.from(original.files["package-lock.json"])
    .toString()
    .replace("registry.npmjs.org", "example.invalid");
  assert.throws(() => preparePlan({ ...files, "package-lock.json": Buffer.from(lock) }, ""), /tarballs/);
  assert.throws(() => preparePlan(files, "../"));
  let simulated = false;
  await assert.rejects(
    runIsolated({ ...original, route: "//invalid" }, async () => {
      simulated = true;
      throw new Error();
    }),
  );
  assert.equal(simulated, false);
  await assert.rejects(fixtureRunner.render({ ...original, signal: AbortSignal.abort() }));
  for (const name of ["vite", "next"] as const) {
    const input = await loadFixture(name);
    const plan = preparePlan(input.files, "");
    assert(plan.command.includes(name));
    const option = sampleOptions(name)[1];
    let last: CloudFrame | undefined;
    for (const value of [0.97, 0.94]) {
      option.controls[0].value = value;
      const edits = exactEdits(option);
      const files = applyEdits(input.files, { paths: ["src/Checkout.jsx"], rootPath: "" }, edits);
      const frame = await fixtureRunner.render({
        ...input,
        files,
        pressSelector: "#place-order",
        reducedMotion: true,
      });
      const target = frame.targets.find((t) => t.selector === "#place-order");
      assert.equal(target?.path, "src/Checkout.jsx");
      assert.equal(target.label, "Place order");
      assert(frame.pressImage?.startsWith("data:image/png;base64,"));
      assert.equal(frame.pressedScale, value);
      if (last) {
        assert.equal(frame.image === last.image, true, "Resting view should not change");
        assert.notEqual(frame.pressImage === last.pressImage, true, "Press feedback must be rendered");
      }
      last = frame;
      console.log("Local Chromium", name, target.label, value, "measured", frame.pressedScale);
    }
    if (name === "vite" && last) {
      await transport({ ...original, files: { ...original.files, ".env": Buffer.from("fake") } }, last);
      const refined = sampleRefinement(option, sampleOptions(name)[2]);
      assert.equal(option.edits[0].replace.includes("letter-spacing"), false);
      const files = applyEdits(
        input.files,
        { paths: ["src/Checkout.jsx"], rootPath: "" },
        exactEdits(refined),
      );
      const combined = await fixtureRunner.render({ ...input, files, pressSelector: "#place-order" });
      assert.equal(combined.pressedScale, 0.94);
      assert.notEqual(combined.image === last.image, true, "Spacing must also affect the resting label");
      console.log("Simulated refinement D preserved B at .94 while applying C’s spacing.");
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
