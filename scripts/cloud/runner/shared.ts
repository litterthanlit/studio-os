import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import type { Sandbox } from "@vercel/sandbox";
import { pack } from "tar-stream";
import { applyEdits, editable } from "../../../lib/cloud/edits";
import { unpack } from "../../../lib/cloud/github";
import { sharedModules } from "../../../lib/cloud/runner/plan";
import { preparePlan } from "../../../lib/cloud/runner/preview";
import { runIsolated } from "../../../lib/cloud/runner/sandbox";
import type { RenderInput } from "../../../lib/cloud/types";
import { loadFixture } from "./index";

const root = "projects/sculpture";
const entry = root + "/src/main.js";
const expected = ["shared/Frame.js", "shared/Orbit.js", "shared/Scene.js", "shared/frame.css"];

// Observe the upload boundary without starting a VM or executing repository code.
async function transport(input: RenderInput) {
  const uploaded: string[] = [];
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    routes: [],
    async update(policy: { networkPolicy: string }) {
      this.networkPolicy = policy.networkPolicy;
    },
    async writeFiles(files: { path: string }[]) {
      for (const { path } of files) {
        if (path.includes("/shared/")) {
          assert.equal(this.networkPolicy, "deny-all");
          assert(path.startsWith("/vercel/sandbox/incoming/"));
          uploaded.push(path.slice("/vercel/sandbox/incoming/".length));
        }
      }
    },
    async runCommand() {
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      const frame = { image: "data:image/png;base64,iVBORw0KGgoAAA==", width: 1280, height: 800, targets: [] };
      return Readable.from([Buffer.from(JSON.stringify(frame))]);
    },
  };
  await runIsolated(
    input,
    async () =>
      ({ persistent: false, currentSession: () => session, stop: async () => ({ status: "stopped" }) }) as unknown as Sandbox,
  );
  assert.deepEqual(uploaded.sort(), expected);
}

async function main() {
  const app = await loadFixture("vite");
  const source = `
    import { Frame } from "../../../shared/Frame.js";
    import "./scene/art.js";
    // import "../../../shared/comment.js";
    const text = 'import "../../../shared/string.js";';
    import("../../../shared/dynamic.js");
    import "../../../../shared/outside.js";
    import "../../../private/data.js";
    import "../../../shared/nested/other.js";
    import "../../../shared/id_rsa.js";
    import "../../../shared/.env.js";
    import "../../../shared/raw.js?raw";
    import "shared/bare.js";
    throw new Error("never execute this file");
  `;
  const archive = pack();
  const stream = archive.pipe(createGzip());
  // Dependencies may precede the entry and manifest in the pinned archive.
  for (const [path, content] of Object.entries({
    "shared/Frame.js": 'import "./frame.css"; export class Frame {}',
    "shared/frame.css": "body {}",
    "shared/Scene.js": 'export * from "./Orbit.js";',
    "shared/Orbit.js": 'import "./Scene.js"; import "../private/data.js";',
    "shared/unused.js": "",
    "shared/unused.css": "",
    "shared/comment.js": "",
    "shared/string.js": "",
    "shared/dynamic.js": "",
    "shared/outside.js": "",
    "shared/id_rsa.js": "",
    "shared/.env.js": "",
    "shared/raw.js": "",
    "shared/bare.js": "",
    "shared/nested/other.js": "",
    "private/data.js": "",
    [root + "/src/unused.js"]: 'import "../../../shared/unused.js";',
    [root + "/src/scene/art.js"]: 'export { Scene } from "../../../../shared/Scene.js";',
    [entry]: source,
    [root + "/package.json"]: Buffer.from(app.files["package.json"]),
    [root + "/package-lock.json"]: Buffer.from(app.files["package-lock.json"]),
  }))
    archive.entry({ name: "repo/" + path }, content);
  archive.finalize();

  const files = await unpack(stream, root);
  assert.deepEqual(
    Object.keys(files)
      .filter((p) => !p.startsWith(root + "/"))
      .sort(),
    expected,
  );
  const plan = preparePlan(files, root);
  assert(plan.command.includes(expected.join(", ")));
  const changed = (path: string, value: string) =>
    preparePlan({ ...files, [path]: Buffer.from(value) }, root);
  assert.notEqual(changed("shared/Orbit.js", "export const spin = 1;").digest, plan.digest);
  assert.notEqual(changed("shared/frame.css", "body { color: red }").digest, plan.digest);
  assert.notEqual(changed(entry, 'import "./scene/art.js";').digest, plan.digest);
  assert.equal(changed(entry, source + "\nconst tilt = 1;").digest, plan.digest);
  assert.equal(changed("shared/unused.js", "throw 1;").digest, plan.digest);
  assert.deepEqual(sharedModules({ ...files, [entry]: Buffer.from("import {") }, root), []);
  assert.deepEqual(sharedModules({ ...files, [root + "/package.json"]: Buffer.from("{}") }, root), []);
  assert.throws(() => changed("shared/Frame.js", " ".repeat(512001)), /Too many modules/);
  assert(!editable("shared/Frame.js", root));
  const edits = [{ path: "shared/Frame.js", find: "class Frame", replace: "class Other" }];
  assert.throws(() => applyEdits(files, { rootPath: root, paths: [edits[0].path] }, edits), /outside/);
  await transport({
    ...app,
    rootPath: root,
    files: { ...files, "shared/unused.js": Buffer.from("throw 1;") },
  });
  console.log("Pinned static shared imports, launch review, edit scope and isolated upload passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
