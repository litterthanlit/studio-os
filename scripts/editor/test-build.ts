/** Test adapter for trusted fixtures only. Use the actual runner, npm ci and
 * the uploaded bytes. The SDK and firewall are simulated. The Linux proof
 * runs the install helper as root and the app as the unprivileged runner. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import type { Sandbox } from "@vercel/sandbox";
import { buildHostedComponent, type EditorBuildInput } from "../../lib/cloud/runner/editor";
import { appEnvironment, asBuilder, builderInstall, driveParent, MissingInstallDrive } from "../../lib/cloud/runner/editor-install";
import { installArgs } from "../../lib/cloud/runner/plan";

const home = "/vercel/sandbox";
const project = home + "/project";
const execute = promisify(execFile);
const node = process.env.STUDIO_EDITOR_TEST_NODE || process.execPath;
export type BuildTimes = {
  lockEntries: number; appMs: number; toolsMs: number; viteMs: number; installWallMs: number;
  hit: boolean; saveMs: number; restoreMs: number; protectMs: number; archiveBytes: number;
};
export async function testBuild(input: EditorBuildInput, folders: string[], forbidden: RegExp,
  options?: { framework: "vite" | "next"; measure(times: BuildTimes): void; drives?: string; cold?: boolean;
    rootHelper?: boolean; /** Studio's own installer gives up at once. */ npm?: boolean; /** Called for each machine. */ started?(machine: number): void; mountReport?: "omitted" | "renamed"; stop?(signal: AbortSignal): Promise<void>;
    cleanup?: (remove: () => Promise<void>) => void; inspect?(dir: string): void }) {
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  // As on Vercel, the workspace itself does not exist until something makes it.
  const base = mkdtempSync(join(tmpdir(), "studio-next-"));
  // A page that needed a package Studio left out is built again in a machine of its own.
  let machines = 0;
  let temp = join(base, "sandbox");
  const local = (path: string) => {
    const location = relative(home, path);
    assert(!location.startsWith(".."));
    return join(temp, location);
  };
  let stops = 0;
  const installs: string[] = [];
  const fallback = new Set<string>();
  const checkedYarn: string[] = [];
  let finished = 0;
  const times: BuildTimes = { lockEntries: 0, appMs: 0, toolsMs: 0, viteMs: 0, installWallMs: 0,
    hit: false, saveMs: 0, restoreMs: 0, protectMs: 0, archiveBytes: 0 };
  let drive: string | undefined, writer = false, guarded = false, locked = false;
  let firstInstall = 0;
  const sources: string[] = [];
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
    routes: [],
    async update({ networkPolicy }: { networkPolicy: string }) {
      assert.equal(networkPolicy, "deny-all");
      const top = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"].some(lock => Object.hasOwn(input.files, lock));
      const appInstall = top ? project : project + "/" + input.rootPath;
      const expected = options?.framework === "vite" ? [appInstall] : [home + "/studio", appInstall];
      assert.deepEqual(installs, times.hit ? [] : expected);
      assert.equal(fallback.size, 0, "A failed quick install must finish through npm before upload");
      assert.equal(finished, installs.length, "Every install must finish before isolation and upload");
      if (/^__metadata:/m.test(input.files["yarn.lock"]?.toString() ?? "")) assert(checkedYarn.length, "Nothing from Yarn 4 is used unchecked");
      this.networkPolicy = networkPolicy;
    },
    async writeFiles(files: { path: string; content: Buffer }[]) {
      for (const { path, content } of files) {
        assert.doesNotMatch(path, forbidden);
        if (this.networkPolicy !== "deny-all") {
          if (path === home + "/packages.mjs" || path === home + "/yarn-packages.mjs") {
            writeFileSync(local(path), content);
            continue;
          }
          assert.match(path, /\/(?:package|package-lock|packages|builder|checksums)\.json$/);
          assert.doesNotMatch(content.toString(), forbidden);
          assert.doesNotMatch(content.toString(), /"(scripts|postinstall)":/);
          if (path.startsWith(project + "/")) assert.doesNotMatch(content.toString(), /"hasInstallScript":/);
          if (path.startsWith(project + "/") && path.endsWith("/package-lock.json"))
            times.lockEntries = Object.keys(JSON.parse(content.toString()).packages).length;
        } else if (path.startsWith(home + "/incoming/")) {
          assert(locked);
          if (drive) assert(guarded, "The mounted drive must be inaccessible");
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
    async runCommand(job: { cmd: string; args: string[]; cwd: string; detached: boolean; sudo: boolean }) {
      assert(job.detached);
      const { cmd, args, cwd } = job;
      if (cmd === "mkdir") {
        assert.deepEqual([args, cwd], [["-p", home], "/"]);
        mkdirSync(temp);
        return { wait: async () => ({ exitCode: 0 }) };
      }
      // Vercel refuses the command itself, before anything runs.
      if (!statSync(local(cwd), { throwIfNoEntry: false })?.isDirectory())
        throw Error("chdir " + cwd + ": no such file or directory");
      const builder = cmd === "env" && !job.sudo;
      const quick = args.at(-2) === home + "/packages.mjs";
      if (builder) assert.deepEqual(args, quick ? asBuilder(cwd, ["node", ...args.slice(-2)]) : builderInstall(cwd));
      const run = cmd === "runuser" ? args.slice(9) : builder ? args.slice(6) : [cmd, ...args];
      if (cmd === "runuser") assert.deepEqual(args.slice(0, 5), ["-u", "studioapp", "--", "env", "-i"]);
      if (cmd === "install") {
        assert(job.sudo && drive);
        assert.deepEqual(args, ["-d", "-m", "0700", "-o", "root", "-g", "root", driveParent]);
        guarded = true;
      } else if (cmd === "env" && job.sudo) {
        assert(job.sudo && !sources.length && !locked);
        const prefix = ["-i", ...appEnvironment, "node"];
        assert.deepEqual(args.slice(0, prefix.length), prefix);
        const [type, evaluate, script, action, settings] = args.slice(prefix.length);
        const config = JSON.parse(settings);
        assert.equal(cwd, home);
        assert.equal(config.drive, driveParent + "/data");
        assert.deepEqual([type, evaluate], ["--input-type=module", "-e"]);
        assert.equal(action !== "restore", this.networkPolicy === "deny-all");
        if (action !== "protect") {
          assert(guarded && drive);
          assert.equal(action, writer ? "save" : "restore");
        }
        // The mount is local. Only the fixed helper needs a separate uid.
        config.drive = drive ?? temp;
        const start = performance.now();
        try {
          const argv = [type, evaluate, script, action, JSON.stringify(config)];
          const opts = { cwd: temp, timeout: 65_000 };
          if (options?.rootHelper) {
            await execute("sudo", ["-n", "--", "/usr/bin/env", "-i", ...appEnvironment,
              "PATH=" + dirname(process.execPath) + ":/usr/bin:/bin", process.execPath, ...argv], opts);
          } else {
            await execute(node, argv, { ...opts, env: { ...Object.fromEntries(appEnvironment.map(pair => pair.split("="))),
              PATH: process.env.PATH, NODE_ENV: "test" } });
          }
        } catch (error) {
          if (process.env.STUDIO_INSTALL_DEBUG) console.error(action, (error as { stderr: string }).stderr);
          if (action === "protect") throw error;
          return { wait: async () => ({ exitCode: 1 }) };
        } finally {
          const elapsed = performance.now() - start;
          if (action === "save") times.saveMs = elapsed;
          else if (action === "restore") times.restoreMs = elapsed;
          else times.protectMs = elapsed;
        }
        if (action === "restore") times.hit = true;
        if (action === "protect") {
          locked = true;
          for (const root of config.roots) {
            const dir = join(temp, root, "node_modules");
            if (existsSync(dir)) assert.equal(statSync(dir).mode & 0o222, 0);
          }
          options?.inspect?.(temp);
        } else times.archiveBytes = statSync(join(config.drive, "packages.tar.zst")).size;
      } else if (run[0] === "npm" || quick) {
        assert.notEqual(this.networkPolicy, "deny-all");
        if (!quick) assert.deepEqual(run.slice(1), installArgs);
        if (quick || !fallback.delete(cwd)) installs.push(cwd);
        const start = performance.now();
        firstInstall ||= start;
        // The runner starts both installs from a clean environment. npm leaves packages out when this one says production.
        const env = { ...process.env, NODE_ENV: "test" as const, ...(options?.cold && { npm_config_cache: local(cwd) + "-cache" }) };
        if (quick) {
          // Exercise the same process exit in forced-fallback tests as a real installer timeout.
          const args = options?.npm ? ["-e", "process.exit(1)"] : run.slice(1).map(local);
          try {
            await execute(node, args, { cwd: local(cwd), env: { ...env, NODE_USE_ENV_PROXY: "1" }, timeout: 65_000 });
          } catch (error) {
            // execFile rejects on exit. The Sandbox SDK reports it through wait().
            // A refused start or killed process still has to fail the build.
            const { code, killed } = error as { code?: string | number; killed?: boolean };
            if (killed || typeof code !== "number" || code <= 0) throw error;
            fallback.add(cwd);
            return { wait: async () => ({ exitCode: code }) };
          }
        } else await execute("npm", installArgs, { cwd: local(cwd), env, timeout: 90_000 });
        finished++;
        times[cwd === project ? "appMs" : "toolsMs"] = performance.now() - start;
        times.installWallMs = performance.now() - firstInstall;
      } else if (run[1] === home + "/yarn-packages.mjs") {
        assert.notEqual(this.networkPolicy, "deny-all");
        await execute(node, run.slice(1).map(local), { cwd: local(cwd), env: { ...process.env, NODE_ENV: "test", NODE_USE_ENV_PROXY: "1" }, timeout: 65_000 });
        checkedYarn.push(run[2]);
      } else if (run[0] === "cp") {
        assert.equal(this.networkPolicy, "deny-all");
        if (options?.rootHelper) await execute("cp", ["-R", join(temp, "incoming") + "/.", "."], { cwd: local(cwd) });
        else cpSync(join(temp, "incoming"), local(cwd), { recursive: true });
      } else if (run[0] === "node") {
        assert.equal(this.networkPolicy, "deny-all");
        assert.equal(cwd, input.rootPath ? project + "/" + input.rootPath : project);
        assert(sources.includes(prefix + input.wanted.file));
        const argv = run.slice(1).map(s => s.startsWith(home + "/") ? local(s) : s);
        // Optionally enforce OS-level network isolation in addition to the SDK assertions.
        const wrapper = process.env.STUDIO_EDITOR_BUILD_WRAPPER;
        const start = performance.now();
        await execute(wrapper || node, wrapper ? [node, ...argv] : argv, {
          cwd: local(cwd), env: { PATH: process.env.PATH, CI: "1", NODE_ENV: "production", HOME: temp, NEXT_TELEMETRY_DISABLED: "1" },
          timeout: 65_000,
        });
        times.viteMs = performance.now() - start;
      } else assert(["chmod", "chown", "useradd"].includes(cmd), cmd);
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile({ path }: { path: string }) {
      assert.equal(path, home + (locked ? "/result.json" : "/receipt.json"));
      return createReadStream(local(path));
    },
  };
  try {
    return await buildHostedComponent(input, async config => {
      assert.equal(config.persistent, false);
      assert.equal(config.timeout, 180_000);
      assert.deepEqual(config.ports, []);
      if (machines) {
        temp = join(base, "sandbox" + (machines + 1));
        session.networkPolicy = { allow: ["registry.npmjs.org"] };
        installs.length = sources.length = finished = firstInstall = 0;
        fallback.clear();
        guarded = locked = false;
      }
      assert.deepEqual(config.networkPolicy, session.networkPolicy);
      const path = driveParent + "/data";
      const mount = config.mounts?.[path];
      let report = config.mounts;
      if (mount) {
        assert(options?.drives && "mode" in mount);
        if (options.mountReport) {
          assert.equal(stops, 0, "Never retry a mounted start");
          report = options.mountReport === "omitted" ? undefined : { [path]: { ...mount, drive: "provider-id" } };
        } else {
          const saved = join(options.drives, mount.drive);
          writer = mount.mode === "read-write";
          if (writer) mkdirSync(saved);
          else if (!existsSync(saved)) throw new MissingInstallDrive();
          drive = saved;
        }
      } else if (options?.mountReport) {
        assert.equal(stops, 1, "The unrecognized VM must stop before retrying without storage");
        assert.equal(config.mounts, undefined);
      }
      machines++;
      options?.started?.(machines);
      return { persistent: false, mounts: report,
        currentSession() {
          assert(!mount || !options?.mountReport, "Never use a session with an unrecognized mount");
          return session;
        },
        stop: async ({ signal }: { signal: AbortSignal }) => {
          stops++;
          await options?.stop?.(signal);
          return { status: "stopped" };
        } } as unknown as Sandbox;
    });
  } finally {
    const cleanup = async () => {
      if (options?.rootHelper) await execute("sudo", ["-n", "--", "/usr/bin/chown", "-hR",
        process.getuid!() + ":" + process.getgid!(), "--", base]);
      await execute("chmod", ["-R", "u+w", base]);
      rmSync(base, { recursive: true, force: true });
    };
    if (options?.cleanup) options.cleanup(cleanup);
    else await cleanup();
    assert.equal(stops, machines);
    options?.measure(times);
  }
}
