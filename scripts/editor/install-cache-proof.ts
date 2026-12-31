/** Real npm, archive, mode bits and offline builds. Drives are simulated.
 * The predev proof also separates the helper and app uids in Linux CI. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import type { Sandbox } from "@vercel/sandbox";
import { buildHostedComponent } from "../../lib/cloud/runner/editor";
import { appEnvironment, builderFiles, editorInstall, installKey } from "../../lib/cloud/runner/editor-install";
import { choosePackages } from "../../lib/cloud/runner/editor-packages";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import type { InstallReceipt, InstallStore } from "../../lib/editor/cloud/install";
import { fixture } from "./benchmark-fixtures";
import { testBuild, type BuildTimes } from "./test-build";

process.env.STUDIO_CLOUD_RUNNER = "vercel";
process.env.STUDIO_EDITOR_SAVED_INSTALLS = "1";
const tools = "/vercel/sandbox/studio";
const drive = "studio-deps-" + "0".repeat(32);
const lock = "package-lock.json";
const commit = "a".repeat(40);
// The repo targets older Node types. This proof runs on Node 22.15+ in CI.
const { zstdDecompressSync } = zlib as typeof zlib & {
  zstdDecompressSync(data: Buffer, options: { maxOutputLength: number }): Buffer;
};

for (const framework of ["vite", "next"] as const) test(framework + " starts in a fresh VM with storage off, on save and on reuse", async t => {
  await buildEditorRunner(process.cwd());
  const { files, file } = fixture(framework === "vite" ? "vite" : "fresh-next");
  const drives = mkdtempSync(join(tmpdir(), "studio-opt-in-"));
  t.after(() => {
    process.env.STUDIO_EDITOR_SAVED_INSTALLS = "1";
    rmSync(drives, { recursive: true, force: true });
  });
  let reservations = 0, finishes = 0, ready: InstallReceipt | undefined;
  const installs: InstallStore = {
    async reserve() { reservations++; return { drive, ready }; },
    async finish(_, receipt) { finishes++; ready = receipt; },
  };
  const open = async () => {
    let stats!: BuildTimes;
    const page = await testBuild({ files, rootPath: "", repo: "test/shop", commit, wanted: { file }, installs },
      [], /private-value/, { framework, drives, measure: times => { stats = times; } });
    assert.match(page.html, framework === "vite" ? /Spring sencha/ : /To get started/);
    assert(stats.protectMs > 0 && stats.viteMs > 0);
    return stats;
  };
  const ordinary = async () => {
    const before = [reservations, finishes];
    const build = await open();
    assert(build.appMs > 0 && !build.hit && !build.saveMs && !build.restoreMs);
    assert.deepEqual([reservations, finishes], before);
  };
  delete process.env.STUDIO_EDITOR_SAVED_INSTALLS;
  await ordinary();
  assert.deepEqual(readdirSync(drives), []);

  process.env.STUDIO_EDITOR_SAVED_INSTALLS = "1";
  const first = await open();
  assert(first.appMs > 0 && first.saveMs > 0 && ready);
  assert.deepEqual(readdirSync(drives), [drive]);
  const repeat = await open();
  assert(repeat.hit && repeat.restoreMs > 0 && !repeat.installWallMs && !repeat.saveMs);
  assert.deepEqual([reservations, finishes], [2, 1]);

  for (const value of ["0", "true"]) {
    process.env.STUDIO_EDITOR_SAVED_INSTALLS = value;
    await ordinary();
  }
});

type Plan = ReturnType<typeof prepareEditor>;
const keyOf = (files: Parameters<typeof installKey>[0], plan: Plan, builder: Parameters<typeof installKey>[2]) => installKey(files, plan, builder, choosePackages(plan, "app/page.tsx")?.list);
test("the full lock, chosen tree, builder and install settings must match", async () => {
  const { files, file } = fixture("fresh-next");
  const builder = await builderFiles(tools);
  const plan = prepareEditor(files, "");
  const key = keyOf(files, plan, builder);
  const sourceEdit = { ...files, [file]: Buffer.from(files[file] + "\n// new source") };
  assert.equal(keyOf(sourceEdit, prepareEditor(sourceEdit, ""), builder), key);
  const full = { ...files, [file]: Buffer.from('import "next/server";\n' + files[file]) };
  assert.notEqual(keyOf(full, prepareEditor(full, ""), builder), key);
  const changed = JSON.parse(files[lock].toString());
  changed.packages["node_modules/next"].license = "another value";
  const edited = { ...files, [lock]: Buffer.from(JSON.stringify(changed)) };
  const elided = prepareEditor(edited, "");
  assert.deepEqual(elided.metadata, plan.metadata);
  assert.notEqual(keyOf(edited, elided, builder), key, "Even a change to an omitted entry invalidates the install");
  assert.notEqual(keyOf(files, plan, [builder[0], { ...builder[1], content: Buffer.from("changed") }]), key);
  appEnvironment.push("NPM_CONFIG_INCLUDE=dev");
  try { assert.notEqual(keyOf(files, plan, builder), key); }
  finally { appEnvironment.pop(); }
  const workspace = fixture("next-workspace");
  const before = prepareEditor(workspace.files, workspace.root);
  const newLock = { ...workspace.files, [lock]: Buffer.from(workspace.files[lock] + "\n") };
  assert.notEqual(keyOf(workspace.files, before, builder),
    keyOf(newLock, prepareEditor(newLock, workspace.root), builder));

  let reservations = 0, starts = 0;
  await assert.rejects(buildHostedComponent({ files: { ...files, [lock]: Buffer.from("{}") },
    repo: "owner/repo", commit, rootPath: "", wanted: { file },
    installs: { async reserve() { reservations++; return null; }, async finish() {} },
  }, async () => { starts++; throw Error(); }));
  assert.equal(reservations + starts, 0, "Validation precedes both cache access and sandbox creation");

  const published: (InstallReceipt | undefined)[] = [];
  const writer = await editorInstall(files, plan, builder, choosePackages(plan, "app/page.tsx")?.list, {
    async reserve() { return { drive }; },
    async finish(_, receipt) { published.push(receipt); },
  });
  writer.sealed({ sha256: "a".repeat(64), runtime: "b".repeat(64), bytes: 42 });
  await writer.finish(false);
  assert.deepEqual(published, [undefined], "Never publish after an unconfirmed stop");
});

test("a cancelled or refused start preserves a reader unless the Drive itself is missing", async t => {
  const { Drive, DriveAPIError, Sandbox } = await import("@vercel/sandbox");
  const { files, file } = fixture("vite");
  const ready = { sha256: "a".repeat(64), runtime: "b".repeat(64), bytes: 42 };
  const controller = new AbortController();
  const starts: boolean[] = [], lookups: string[] = [], retired: string[] = [];
  let fault = "cancel";
  const installs: InstallStore = {
    async reserve() {
      if (fault === "cancel") controller.abort();
      return { drive, ready };
    },
    async finish(name) { retired.push(name); },
  };
  t.mock.method(Sandbox, "create", async (options: { mounts?: unknown }) => {
    starts.push(!!options.mounts);
    throw new DriveAPIError(new Response(null, { status: 404 })); // A VM error is inconclusive.
  });
  t.mock.method(Drive, "get", async ({ name }: { name: string }) => {
    lookups.push(name);
    if (fault === "present") return { name };
    throw new DriveAPIError(new Response(null, { status: fault === "missing" ? 404 : 403 }));
  });
  const open = (signal?: AbortSignal) =>
    buildHostedComponent({ files, rootPath: "", repo: "test/shop", commit, wanted: { file }, installs, signal });
  await assert.rejects(open(controller.signal), /cancelled/);
  assert.deepEqual(starts, []);
  assert.deepEqual(retired, []);
  for (fault of ["present", "denied", "missing"]) {
    await assert.rejects(open(), /Private preview is unavailable/);
    assert.deepEqual(starts.splice(0), [true, false]);
    assert.deepEqual(lookups.splice(0), [drive]);
    assert.deepEqual(retired, fault === "missing" ? [drive] : []);
  }
});

test("an unexpected mount requires a confirmed stop and allows only one clean retry", async () => {
  const { files, file } = fixture("vite");
  for (const fault of ["still stopping", "cancel", "unexpected second mount"]) {
    const controller = new AbortController();
    const starts: boolean[] = [], stops: number[] = [], sessions: number[] = [];
    const finishes: (InstallReceipt | undefined)[] = [];
    const installs: InstallStore = {
      async reserve() { return { drive }; },
      async finish(_, ready) { finishes.push(ready); },
    };
    const retry = fault === "unexpected second mount";
    await assert.rejects(buildHostedComponent({ files, rootPath: "", repo: "test/shop", commit,
      wanted: { file }, installs, signal: controller.signal }, async options => {
      const attempt = starts.push(!!options.mounts);
      return {
        persistent: false,
        mounts: { ...options.mounts, "/extra": { drive, mode: "snapshot" } },
        currentSession() { sessions.push(attempt); return { routes: [] }; },
        async stop() {
          stops.push(attempt);
          if (fault === "cancel") controller.abort();
          return { status: fault === "still stopping" ? "stopping" : "stopped" };
        },
      } as unknown as Sandbox;
    }), retry ? /sandbox isolation/ : fault === "cancel" ? /cancelled/ : /shutdown unconfirmed/);
    assert.deepEqual(starts, retry ? [true, false] : [true]);
    assert.deepEqual(stops, retry ? [1, 2] : [1]);
    assert.deepEqual(sessions, retry ? [2] : []);
    assert.deepEqual(finishes, [undefined]);
  }
});

test("a stop that never acknowledges preserves the checked page but cannot publish its saved install", async t => {
  await buildEditorRunner(process.cwd());
  const { files, file } = fixture("vite");
  const drives = mkdtempSync(join(tmpdir(), "studio-stop-"));
  t.after(() => rmSync(drives, { recursive: true, force: true }));
  const finishes: (InstallReceipt | undefined)[] = [];
  const installs: InstallStore = {
    async reserve() { return { drive }; },
    async finish(_, ready) { finishes.push(ready); },
  };
  const stopping = Promise.withResolvers<AbortSignal>();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stats!: BuildTimes;
  const result = testBuild({ files, rootPath: "", repo: "test/shop", commit, wanted: { file }, installs },
    [], /private-value/, {
      framework: "vite", drives, measure: times => { stats = times; },
      stop(signal) {
        stopping.resolve(signal);
        return new Promise<never>(() => {}); // Deliberately ignore even an aborted SDK request.
      },
    });
  const signal = await Promise.race([stopping.promise, result.then(() => assert.fail("Missing shutdown"))]);
  t.mock.timers.tick(14_999);
  assert(!signal.aborted);
  assert.deepEqual(finishes, []);
  t.mock.timers.tick(1);
  assert(signal.aborted);
  assert.match((await result).html, /Spring sencha/);
  assert(stats.saveMs > 0 && stats.archiveBytes > 0);
  assert.deepEqual(finishes, [undefined]);
});

test("predev gets an empty, private .cache with storage off, on save and on restore", async t => {
  await buildEditorRunner(process.cwd());
  const { files, file } = fixture("vite");
  const manifest = JSON.parse(files["package.json"].toString());
  manifest.scripts.predev = "node prepare.mjs";
  files["package.json"] = Buffer.from(JSON.stringify(manifest));
  files["prepare.mjs"] = Buffer.from(`
    import assert from "node:assert/strict";
    import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
    const cache = "node_modules/.cache";
    assert.deepEqual(readdirSync(cache), []);
    assert.equal(statSync(cache).uid, process.getuid());
    assert.equal(statSync(cache).mode & 0o777, 0o700);
    mkdirSync(cache + "/predev");
    writeFileSync(cache + "/predev/message", "export const message = 'Prepared from scratch';");
    writeFileSync("src/prepared.js", readFileSync(cache + "/predev/message"));
  `);
  files[file] = Buffer.from('import { message } from "./prepared.js";\n' +
    files[file].toString().replace("<h1>Spring sencha</h1>", "<h1>{message}</h1>"));
  const drives = mkdtempSync(join(tmpdir(), "studio-predev-"));
  t.after(() => rmSync(drives, { recursive: true, force: true }));
  let ready: InstallReceipt | undefined;
  const store: InstallStore = {
    async reserve() { return { drive, ready }; },
    async finish(_, receipt) { assert(receipt && !ready); ready = receipt; },
  };
  const rootHelper = process.env.STUDIO_EDITOR_TEST_SUDO === "1";
  for (const mode of ["off", "save", "restore"]) {
    const result = await testBuild({ files, rootPath: "", repo: "test/shop", commit, wanted: { file },
      installs: mode === "off" ? undefined : store }, [], /private-value/, {
      framework: "vite", drives, rootHelper,
      measure(times) { assert.equal(times.hit, mode === "restore"); },
      inspect(temp) {
        if (!rootHelper) return;
        const modules = join(temp, "project/node_modules");
        const pkg = join(modules, "react/package.json");
        const app = process.getuid!();
        assert.notEqual(app, 0);
        assert.equal(statSync(modules).uid, 0);
        assert.equal(statSync(pkg).uid, 0);
        assert.equal(statSync(join(modules, ".cache")).uid, app);
        assert.throws(() => writeFileSync(pkg, "modified"), { code: "EACCES" });
        assert.throws(() => chmodSync(pkg, 0o644), { code: "EPERM" });
        assert.throws(() => renameSync(modules, modules + "-old"), /EPERM|EACCES/);
        t.diagnostic(mode + " Linux permissions: package uid 0, app and cache uid " + app);
      },
    });
    assert.match(result.html, /Prepared from scratch/);
    if (mode === "save") assert(ready);
  }
});

test("fresh VMs reuse only verified packages, including simultaneous reads and damage on disk", async () => {
  await buildEditorRunner(process.cwd());
  const { files, file } = fixture("fresh-next");
  const drives = mkdtempSync(join(tmpdir(), "studio-install-test-"));
  const path = join(drives, drive, "packages.tar.zst");
  const marker = "OnlyInTheComponentSource";
  files[file] = Buffer.from(files[file].toString().replace("To get started", marker));
  files[".env.local"] = Buffer.from("PRIVATE=only-in-dot-env");
  let expected: string, receipt: InstallReceipt | undefined, retired = 0;
  const writer: InstallStore = {
    async reserve(key) { expected = key; return { drive }; },
    async finish(name, ready) { assert.equal(name, drive); receipt = ready; },
  };
  const reader = (ready: InstallReceipt): InstallStore => ({
    async reserve(key) { assert.equal(key, expected); return { drive, ready }; },
    async finish(name, receipt) {
      assert.equal(name, drive);
      assert.equal(receipt, undefined, "Readers cannot publish an install");
      retired++;
    },
  });
  const build = async (installs: InstallStore, hit: boolean, mountReport?: "omitted" | "renamed") => {
    let stats!: BuildTimes;
    const result = await testBuild({ files, rootPath: "", repo: "test/shop", commit, wanted: { file }, installs },
      [], /only-in-dot-env|\.env\.local/, {
        framework: "next", drives, mountReport, measure: times => { stats = times; },
        inspect(temp) {
          assert.equal(statSync(join(temp, "project")).mode & 0o7777, 0o1775);
          for (const dir of ["project/node_modules/react", "studio/node_modules/vite"]) {
            for (const entry of [dir, dir + "/package.json"]) assert.equal(statSync(join(temp, entry)).mode & 0o222, 0);
          }
        },
      });
    assert.equal(stats.hit, hit, JSON.stringify(stats));
    assert.equal(stats.appMs === 0 && stats.toolsMs === 0, hit);
    if (!hit) assert(stats.appMs && stats.toolsMs);
    return result;
  };
  try {
    await build(writer, false);
    assert(receipt);
    assert.deepEqual(readdirSync(join(drives, drive)), ["packages.tar.zst"]);
    const data = readFileSync(path);
    assert.equal(data.length, receipt.bytes);
    const tar = zstdDecompressSync(data, { maxOutputLength: 180 * 2 ** 20 });
    assert(!tar.includes(marker) && !tar.includes("only-in-dot-env"));
    // Read through the last padded block, just as the real restore does.
    const names = execFileSync("tar", ["-tf", "-", "--ignore-zeros"], {
      input: tar, encoding: "utf8", maxBuffer: 8 * 2 ** 20,
    }).trim().split("\n");
    assert(names.length > 100 && names.every(name => /^(project|studio)\/node_modules\//.test(name)));
    assert(!names.some(name => name.includes("/node_modules/.cache/")));
    assert(!names.some(name => /\/(?:\.package-lock\.json|editor-runner\.mjs|result\.json)$/.test(name)));
    files[file] = Buffer.from(files[file].toString().replace(marker, "DifferentSourceForTheSecondOpen"));
    const [a, b] = await Promise.all([build(reader(receipt), true), build(reader(receipt), true)]);
    for (const item of [a, b]) assert.match(item.html, /DifferentSourceForTheSecondOpen/);
    assert.deepEqual(readFileSync(path), data);
    assert.equal(retired, 0);

    for (const report of ["omitted", "renamed"] as const) {
      const fallback = await build(reader(receipt), false, report);
      assert.match(fallback.html, /DifferentSourceForTheSecondOpen/);
    }
    assert.equal(retired, 0, "An open without a restore attempt cannot retire a reader");
    await build(reader(receipt), true);
    await build(reader({ ...receipt, runtime: "0".repeat(64) }), false);
    data[Math.floor(data.length / 2)] ^= 1;
    writeFileSync(path, data);
    await build(reader(receipt), false); // same size, changed bytes
    renameSync(path, path + ".partial");
    await build(reader(receipt), false);
    rmSync(join(drives, drive), { recursive: true });
    await build(reader(receipt), false);
    assert.equal(retired, 4, "Each damaged or missing generation was retired");
  } finally { rmSync(drives, { recursive: true, force: true }); }
});
