/** Times a first open on real Vercel Sandbox, from an authorized Preview build: Studio's own installer against npm,
 * in turn, three times each. The runner is the shipped one. For npm, the quick installer is made to give up at once.
 * `--rehearse` starts local stand-ins. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Sandbox } from "@vercel/sandbox";
import { buildHostedComponent } from "../../lib/cloud/runner/editor";
import type { Create } from "../../lib/cloud/runner/sandbox";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { testBuild } from "./test-build";

const rehearse = process.argv.includes("--rehearse");
const ROUNDS = rehearse ? 1 : 3, MOST = ROUNDS * 2;
let started = 0;

/** An app of ordinary size. Its lockfile is made here, so that the repository needn't carry hundreds of entries. */
function standIn() {
  const from = "scripts/editor/stand-in", dir = mkdtempSync(join(tmpdir(), "stand-in-"));
  const files: Record<string, Buffer> = {};
  for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name), key = relative(from, path).replace(/\.fixture$/, "");
    files[key] = readFileSync(path);
    mkdirSync(dirname(join(dir, key)), { recursive: true });
    writeFileSync(join(dir, key), files[key]);
  }
  execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org"],
    { cwd: dir, stdio: "ignore", timeout: 120_000 });
  files["package-lock.json"] = readFileSync(join(dir, "package-lock.json"));
  return files;
}

/** The real SDK with a note of how long each step took. */
function timed(npm: boolean, steps: Record<string, number>, stops: unknown[]): Create {
  return async options => {
    assert(++started <= MOST, "Every machine this run may start has been used");
    const clock = async <T>(step: string, work: () => Promise<T>) => {
      const from = performance.now();
      try { return await work(); } finally { steps[step] = Math.round(performance.now() - from); }
    };
    const vm = await clock("create", () => Sandbox.create(options));
    const session = new Proxy(vm.currentSession(), {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "runCommand") return typeof value === "function" ? value.bind(target) : value;
        return async (job: { cmd: string; args: string[] }) => {
          const quick = job.args.some(it => it.endsWith("/packages.mjs")), install = quick || job.args.includes("ci");
          if (quick && npm) return { wait: async () => ({ exitCode: 1 }) };
          const step = install ? (job.cmd === "runuser" ? "app packages" : "builder packages") : job.args.some(it => it.endsWith(".mjs")) ? "build" : "";
          const command = await target.runCommand(job as never) as unknown as { wait(o: object): Promise<{ exitCode: number }> };
          return { wait: async (o: object) => {
            const done = step ? await clock(step, () => command.wait(o)) : await command.wait(o);
            if (done.exitCode) steps["failed " + (step || job.cmd)] = done.exitCode;
            return done;
          } };
        };
      },
    });
    return {
      persistent: vm.persistent, name: vm.name, currentSession: () => session,
      async stop(o: Parameters<typeof vm.stop>[0]) {
        const stopped = await vm.stop(o);
        stops.push(stopped?.status);
        return stopped;
      },
    } as unknown as Awaited<ReturnType<Create>>;
  };
}

async function main() {
  if (!rehearse) {
    assert.equal(process.env.STUDIO_TEST_AUTHORIZED, "staging-only", "Run only with the owner's authorization");
    assert.equal(process.env.VERCEL_ENV, "preview");
  }
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const files = standIn();
  const input = { files, rootPath: "web", repo: "test/stand-in", commit: "a".repeat(40), wanted: { file: "app/page.tsx" } };
  console.log("STUDIO_TIMING", JSON.stringify({ entries: Object.keys(JSON.parse(files["package-lock.json"].toString()).packages).length }));
  for (let round = 1; round <= ROUNDS; round++) for (const npm of [false, true]) {
    const steps: Record<string, number> = {}, stops: unknown[] = [], from = performance.now();
    let page: string | undefined, error: string | undefined;
    try {
      const { html } = rehearse ? await testBuild(input, ["web"], /\0never/, { framework: "next", npm, cold: true, measure(times) { Object.assign(steps, times); } })
        : await buildHostedComponent(input, timed(npm, steps, stops));
      page = createHash("sha256").update(html).digest("hex").slice(0, 12);
    } catch (reason) {
      error = String(reason).slice(0, 300);
    }
    console.log("STUDIO_TIMING", JSON.stringify({ round, install: npm ? "npm" : "quick", ms: Math.round(performance.now() - from), page, error, steps, stops }));
  }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
