/** Test adapter for trusted fixtures only. Use the actual runner, npm ci and
 * the uploaded bytes. The SDK, users, permissions and firewall are simulated. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import type { Sandbox } from "@vercel/sandbox";
import { buildHostedComponent, type EditorBuildInput } from "../../lib/cloud/runner/editor";
import { installArgs } from "../../lib/cloud/runner/plan";

const home = "/vercel/sandbox";
const project = home + "/project";
const execute = promisify(execFile);
export type BuildTimes = { lockEntries: number; appMs: number; toolsMs: number; viteMs: number; installWallMs: number };
export async function testBuild(input: EditorBuildInput, folders: string[], forbidden: RegExp,
  options?: { framework: "vite" | "next"; measure(times: BuildTimes): void }) {
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  // As on Vercel, the workspace itself does not exist until something makes it.
  const temp = join(mkdtempSync(join(tmpdir(), "studio-next-")), "sandbox");
  const local = (path: string) => {
    const location = relative(home, path);
    assert(!location.startsWith(".."));
    return join(temp, location);
  };
  let stops = 0;
  const installs: string[] = [];
  let finished = 0;
  const times = { lockEntries: 0, appMs: 0, toolsMs: 0, viteMs: 0, installWallMs: 0 };
  let firstInstall = 0;
  const sources: string[] = [];
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    routes: [],
    async update({ networkPolicy }: { networkPolicy: string }) {
      assert.equal(networkPolicy, "deny-all");
      assert.deepEqual(installs, options?.framework === "vite" ? [!Object.hasOwn(input.files, "package-lock.json") ? project + "/" + input.rootPath : project] : [home + "/studio", project]);
      assert.equal(finished, installs.length, "Every install must finish before isolation and upload");
      this.networkPolicy = networkPolicy;
    },
    async writeFiles(files: { path: string; content: Buffer }[]) {
      for (const { path, content } of files) {
        assert.doesNotMatch(path, forbidden);
        if (this.networkPolicy !== "deny-all") {
          assert.match(path, /\/package(-lock)?\.json$/);
          assert.doesNotMatch(content.toString(), forbidden);
          assert.doesNotMatch(content.toString(), /"(scripts|postinstall)":/);
          if (path.startsWith(project + "/")) assert.doesNotMatch(content.toString(), /"hasInstallScript":/);
          if (path.startsWith(project + "/") && path.endsWith("/package-lock.json"))
            times.lockEntries = Object.keys(JSON.parse(content.toString()).packages).length;
        } else if (path.startsWith(home + "/incoming/")) {
          const file = relative(home + "/incoming", path);
          assert(Object.hasOwn(input.files, file), file);
          if (prefix) assert(folders.some(folder => file.startsWith(folder + "/")), file);
          assert.doesNotMatch(file, /(^|\/)(\.|node_modules\/)|\.(key|p8|jks|pem)$/);
          sources.push(file);
        }
        mkdirSync(dirname(local(path)), { recursive: true });
        writeFileSync(local(path), content);
      }
    },
    async runCommand(job: { cmd: string; args: string[]; cwd: string; detached: boolean }) {
      assert(job.detached);
      const { cmd, args, cwd } = job;
      if (cmd === "mkdir") {
        assert.deepEqual([args, cwd], [["-p", home], "/"]);
        mkdirSync(temp);
        return { wait: async () => ({ exitCode: 0 }) };
      }
      // Vercel refuses the command itself, before anything runs.
      if (!existsSync(local(cwd))) throw Error("chdir " + cwd + ": no such file or directory");
      const run = cmd === "runuser" ? args.slice(9) : [cmd, ...args];
      if (cmd === "runuser") assert.deepEqual(args.slice(0, 5), ["-u", "studioapp", "--", "env", "-i"]);
      if (run[0] === "npm") {
        assert.notEqual(this.networkPolicy, "deny-all");
        assert.deepEqual(run.slice(1), installArgs);
        installs.push(cwd);
        const start = performance.now();
        firstInstall ||= start;
        await execute("npm", installArgs, { cwd: local(cwd), timeout: 90_000 });
        finished++;
        times[cwd === project ? "appMs" : "toolsMs"] = performance.now() - start;
        times.installWallMs = performance.now() - firstInstall;
      } else if (run[0] === "cp") {
        assert.equal(this.networkPolicy, "deny-all");
        cpSync(join(temp, "incoming"), local(cwd), { recursive: true });
      } else if (run[0] === "node") {
        assert.equal(this.networkPolicy, "deny-all");
        assert.equal(cwd, input.rootPath ? project + "/" + input.rootPath : project);
        assert(sources.includes(prefix + input.wanted.file));
        const argv = run.slice(1).map(s => s.startsWith(home + "/") ? local(s) : s);
        // Optionally enforce OS-level network isolation in addition to the SDK assertions.
        const wrapper = process.env.STUDIO_EDITOR_BUILD_WRAPPER;
        const start = performance.now();
        await execute(wrapper || process.execPath, wrapper ? [process.execPath, ...argv] : argv, {
          cwd: local(cwd), env: { PATH: process.env.PATH, CI: "1", NODE_ENV: "production", HOME: temp, NEXT_TELEMETRY_DISABLED: "1" },
          timeout: 65_000,
        });
        times.viteMs = performance.now() - start;
      } else assert(["chmod", "chown", "useradd"].includes(cmd), cmd);
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile({ path }: { path: string }) {
      assert.equal(path, home + "/result.json");
      return createReadStream(local(path));
    },
  };
  try {
    return await buildHostedComponent(input, async options => {
      assert.equal(options.persistent, false);
      assert.deepEqual(options.ports, []);
      assert.deepEqual(options.networkPolicy, session.networkPolicy);
      return { persistent: false, currentSession: () => session, stop: async () => { stops++; } } as unknown as Sandbox;
    });
  } finally {
    rmSync(dirname(temp), { recursive: true, force: true });
    assert.equal(stops, 1);
    options?.measure(times);
  }
}
