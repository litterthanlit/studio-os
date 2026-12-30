/** Compare an empty npm cache, a warm one and a pre-installed tree.
 * Trusted fixtures only. No provider, accounts or credentials. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { installArgs } from "../../lib/cloud/runner/plan";
import { fixture, nextFixtures, type NextFixture } from "./benchmark-fixtures";

const execute = promisify(execFile);
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const round = (n: number) => Math.round(n * 10) / 10;

async function install(temp: string, dir: string, mode: string) {
  const cwd = join(temp, mode, dir), logs = join(temp, mode, dir + "-logs");
  const start = performance.now();
  await execute("npm", installArgs, {
    cwd, timeout: 90_000, maxBuffer: 4_000_000,
    env: { ...process.env, npm_config_cache: join(temp, dir + "-cache"),
      npm_config_timing: "true", npm_config_logs_dir: logs },
  });
  const ms = round(performance.now() - start);
  const log = readdirSync(logs).find(path => path.endsWith("-timing.json"));
  assert(log);
  const unpack = json(join(logs, log)).timers["reify:unpack"];
  assert(Number.isFinite(unpack));
  return { ms, unpack };
}

// npm overlaps downloads and extraction. Measure download alone separately,
// for exactly the registry tarballs installed on this machine, including tools.
async function download(temp: string) {
  const packages = new Map<string, string>();
  for (const dir of ["project", "studio"]) {
    const root = join(temp, "cold", dir);
    const lock = json(join(root, "package-lock.json")).packages;
    for (const path of Object.keys(json(join(root, "node_modules/.package-lock.json")).packages)) {
      const { resolved, integrity, link } = lock[path];
      if (link || !resolved) continue;
      assert.equal(new URL(resolved).origin, "https://registry.npmjs.org");
      assert(integrity.startsWith("sha512-"));
      packages.set(resolved, integrity);
    }
  }
  const args = [...packages.keys()].flatMap((url, i) => ["-o", String(i), url]);
  const start = performance.now();
  await execute("curl", ["-fsS", "--parallel", "--parallel-max", "15", "--proto", "=https", ...args],
    { cwd: temp, timeout: 90_000 });
  const downloadMs = round(performance.now() - start);
  let downloadBytes = 0;
  for (const [i, expected] of [...packages.values()].entries()) {
    const file = join(temp, String(i));
    downloadBytes += statSync(file).size;
    assert.equal("sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64"), expected);
  }
  return { downloadMs, downloadBytes };
}

// Optimistic local snapshot model. Time a full integrity read of an already
// present tree, including link targets and modes. No boot or storage latency.
async function inspectTree(dir: string, paths: string[]) {
  const start = performance.now();
  const archive = spawn("tar", ["--sort=name", "-cf", "-", "--", ...paths], { cwd: dir });
  const exit = new Promise((resolve, reject) => archive.on("error", reject).on("close", resolve));
  const hash = createHash("sha256");
  let tarBytes = 0;
  for await (const chunk of archive.stdout) {
    hash.update(chunk);
    tarBytes += chunk.length;
  }
  assert.equal(await exit, 0);
  hash.digest();
  return { treeReadMs: round(performance.now() - start), tarBytes };
}

async function profile(name: NextFixture) {
  const { files, root } = fixture(name);
  const { metadata, workspaces } = prepareEditor(files, root);
  const temp = mkdtempSync(join(tmpdir(), "studio-profile-"));
  try {
    async function run(mode: string) {
      for (const [file, value] of Object.entries(metadata)) {
        const path = join(temp, mode, "project", file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(value));
      }
      mkdirSync(join(temp, mode, "studio"));
      for (const file of ["package.json", "package-lock.json"])
        writeFileSync(join(temp, mode, "studio", file), readFileSync(join("lib/cloud/runner/tools/editor", file)));
      const [tools, app] = await Promise.all([install(temp, "studio", mode), install(temp, "project", mode)]);
      return { app, tools, wallMs: Math.max(app.ms, tools.ms) };
    }
    const cold = await run("cold");
    const warm = await run("warm");
    const dirs = ["project", "studio", ...workspaces.map(path => "project/" + path)]
      .map(path => path + "/node_modules")
      .filter(path => statSync(join(temp, "warm", path), { throwIfNoEntry: false })?.isDirectory());
    return { name, cold, warm, ...await inspectTree(join(temp, "warm"), dirs), ...await download(temp) };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

async function main() {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "1" } } });
  const runs = Number(values.runs);
  assert(Number.isInteger(runs) && runs >= 1);
  for (let i = 1; i <= runs; i++) {
    for (const name of nextFixtures) console.log(JSON.stringify({ run: i, ...await profile(name) }));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
