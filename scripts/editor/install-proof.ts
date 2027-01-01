/** Validate the full lock before minimizing a standalone Next client install. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Sandbox } from "@vercel/sandbox";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { installArgs } from "../../lib/cloud/runner/plan";
import { runIsolated } from "../../lib/cloud/runner/sandbox";

const prefix = "apps/demo/";
const read = (file: string) => readFileSync("scripts/editor/fresh-next/" + file);
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const manifest = prefix + "package.json", lockfile = prefix + "package-lock.json";
const pkg = JSON.parse(read("package.json").toString()), lock = JSON.parse(read("package-lock.json").toString());
const files = {
  [manifest]: json(pkg), [lockfile]: json(lock),
  [prefix + "app/page.tsx"]: read("app/page.tsx"),
  [prefix + "app/layout.tsx"]: read("app/layout.tsx.fixture"),
  [prefix + "app/globals.css"]: read("app/globals.css"),
  [prefix + "next.config.ts"]: read("next.config.ts"),
};
const plan = (more: Record<string, Buffer> = {}) => prepareEditor({ ...files, ...more }, "apps/demo");
const packages = (extra = {}) => (plan(extra).metadata[lockfile] as typeof lock).packages;
const chosen = packages();
assert.equal(Object.keys(chosen).length, 51);
const eslint = { [prefix + "eslint.config.mjs"]: read("eslint.config.mjs") };
assert.equal(Object.keys(packages(eslint)).length, 51, "The generated ESLint config must not pull in the full toolchain");
assert.deepEqual(packages(eslint), chosen);
assert(plan(eslint).sources[prefix + "eslint.config.mjs"]);
assert.deepEqual(packages({ [prefix + "prettier.config.cjs"]: Buffer.from('module.exports = require("style-guide")') }), chosen);
assert(plan().install.endsWith("npm " + installArgs.join(" ")));
assert(installArgs.includes("--ignore-scripts"));
assert.equal(plan().sources[lockfile], files[lockfile]);
assert.equal(plan().sources[manifest], files[manifest]);
assert(!chosen["node_modules/next"] && !chosen["node_modules/typescript"]);
assert(chosen["node_modules/react-dom"] && chosen["node_modules/scheduler"]);
assert(chosen["node_modules/@tailwindcss/oxide"] && chosen["node_modules/@tailwindcss/turbopack"]);
for (const [path, entry] of Object.entries(chosen)) {
  if (!path) continue;
  const original = lock.packages[path];
  assert.equal((entry as {integrity: string}).integrity, original.integrity);
  assert.equal((entry as {resolved: string}).resolved, original.resolved);
}
const full = (extra: Record<string, Buffer>) => assert.equal(Object.keys(packages(extra)).length, Object.keys(lock.packages).length);
for (const text of ['import dynamic from "next/dynamic"', 'import "./a"; import("next")', 'require("next")',
  'export * from "typescript"', 'import { parse } from "parser"', "invalid source!"]) {
  full({ [prefix + "lib.ts"]: Buffer.from(text) });
}
full({ [prefix + "postcss.config.js"]: Buffer.from("export default {}") });
full({ [prefix + "src/formatter.ts"]: Buffer.from('import prettier from "prettier"') });
full({ [prefix + "app/card.css"]: Buffer.from('@plugin "daisyui"') });
full({ [manifest]: json({ ...pkg, scripts: { ...pkg.scripts, predev: "node generate.mjs" } }), [prefix + "generate.mjs"]: Buffer.from("") });
full({ [manifest]: json({ ...pkg, dependencies: { ...pkg.dependencies, lodash: "1.0.0" } }) });
full({ [manifest]: json({ ...pkg, dependencies: { ...pkg.dependencies, next: "15.0.0" } }) });
const changed = structuredClone(lock);
changed.packages["node_modules/typescript"].integrity = "sha512-" + "A".repeat(86) + "==";
assert.equal(plan({ [lockfile]: json(changed) }).commands, plan().commands, "A package update never asks again. Its own scripts don’t run");
changed.packages["node_modules/typescript"].resolved = "https://example.invalid/typescript.tgz";
assert.throws(() => plan({ [lockfile]: json(changed) }), /public npm registry/);
console.log("PASS full Next lock validated, pinned client dependency closure, full install on uncertainty");

// Make either concurrent install fail while the other one is still working.
// The SDK is simulated. The command order and arguments come from the runner.
async function failedInstalls() {
  for (const failed of ["app", "builder"]) {
    const events: string[] = [], uploads: string[] = [];
    const session = {
      routes: [], networkPolicy: { allow: ["registry.npmjs.org"] },
      async update() { events.push("network change"); },
      async writeFiles(files: { path: string }[]) { uploads.push(...files.map(file => file.path)); },
      async runCommand({ cmd, args, cwd }: { cmd: string; args: string[]; cwd: string }) {
        // Studio's own installer has already given up on both.
        if (args.includes("/vercel/sandbox/packages.mjs")) return { wait: async () => ({ exitCode: 1 }) };
        if (!args.includes("ci")) return { wait: async () => ({ exitCode: 0 }) };
        const job = cwd.endsWith("/studio") ? "builder" : "app";
        assert.equal(cmd, job === "app" ? "runuser" : "env");
        if (job === "builder") assert.deepEqual(args.slice(0, -installArgs.length), [
          "-i", "HOME=" + cwd, "TMPDIR=" + cwd, "PATH=/usr/local/bin:/usr/bin:/bin", "NEXT_TELEMETRY_DISABLED=1", "CI=1", "npm",
        ]);
        assert.deepEqual(args.slice(-installArgs.length), installArgs);
        events.push(job);
        return { wait: async () => {
          if (job === failed) return { exitCode: 1 };
          await delay(25);
          events.push("finished");
          return { exitCode: 0 };
        } };
      },
    };
    const build = runIsolated({ files, rootPath: "apps/demo", route: "/", theme: "light", reducedMotion: true },
      async () => ({ persistent: false, currentSession: () => session,
        stop: async () => { events.push("stop"); return { status: "stopped" }; } } as unknown as Sandbox),
      undefined, undefined, { component: { file: "app/page.tsx" }, accept: () => assert.fail() });
    await assert.rejects(build, failed === "app" ? /Install failed/ : /offline component builder/);
    assert.deepEqual(events, ["builder", "app", "finished", "stop"]);
    assert.deepEqual(uploads.splice(4), ["packages.mjs", "packages.json", "builder.json"].map(name => "/vercel/sandbox/" + name));
    assert(uploads.every(path => /\/package(-lock)?\.json$/.test(path)));
  }
  console.log("PASS either Next install failing drains both jobs, sends no source and stops one sandbox");
}
failedInstalls().catch(error => { console.error(error); process.exitCode = 1; });
