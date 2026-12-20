/** Offline SDK double. This test never provisions a Vercel sandbox. */
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { Sandbox, type NetworkPolicy } from "@vercel/sandbox";
import { withPreviewSandbox } from "../lib/components/sandbox/transport";

function fakeVM() {
  const events: string[] = [];
  const files = new Map<string, Buffer>();
  let stopped = 0;
  const session = {
    routes: [] as string[],
    networkPolicy: { allow: ["registry.npmjs.org"] } as NetworkPolicy,
    async update(policy: { networkPolicy: NetworkPolicy }) {
      events.push("policy");
      session.networkPolicy = policy.networkPolicy;
    },
    async writeFiles(batch: { path: string; content: Buffer }[]) {
      for (const { path, content } of batch) {
        if (session.networkPolicy !== "deny-all") {
          assert.match(path, /^\/vercel\/sandbox\/package(-lock)?\.json$/);
        }
        files.set(path, content);
      }
    },
    async runCommand({
      cmd,
      args,
      cwd,
      detached,
      env,
    }: {
      cmd: string;
      args: string[];
      cwd: string;
      detached: boolean;
      env: unknown;
    }) {
      events.push(cmd);
      assert.equal(cwd, "/vercel/sandbox");
      assert.equal(env, undefined);
      assert.ok(detached);
      if (cmd === "npm") {
        assert.deepEqual(args, [
          "ci",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--registry=https://registry.npmjs.org",
        ]);
      } else {
        assert.equal(session.networkPolicy, "deny-all");
        assert.deepEqual(args.slice(0, 3), [
          "--import",
          "tsx",
          "scripts/cold-preview/hosted-worker.mjs",
        ]);
        assert.ok(["plan", "build"].includes(args[3]!));
      }
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile({ path }: { path: string }) {
      return files.has(path) ? Readable.from([files.get(path)!]) : null;
    },
  };
  return {
    session,
    events,
    files,
    currentSession: () => session,
    persistent: false,
    get stopped() {
      return stopped;
    },
    async stop() {
      stopped++;
      events.push("stop");
    },
  };
}

test("deliver only locked tools while online, then use one ephemeral isolated session", async (t) => {
  const vm = fakeVM();
  t.mock.method(Sandbox, "create", async (options: Record<string, unknown>) => {
    assert.equal(options.persistent, false);
    assert.deepEqual(options.ports, []);
    assert.equal(options.timeout, 180_000);
    assert.deepEqual(options.networkPolicy, { allow: ["registry.npmjs.org"] });
    assert.equal(options.env, undefined);
    assert.equal(options.source, undefined);
    return vm;
  });
  const result = await withPreviewSandbox(async (job) => {
    assert.equal(vm.session.networkPolicy, "deny-all");
    const lock = JSON.parse(
      vm.files.get("/vercel/sandbox/package-lock.json")!.toString(),
    );
    for (const [name, record] of Object.entries<{
      resolved: string;
      integrity: string;
      inBundle?: boolean;
    }>(lock.packages)) {
      // Bundled children inherit the integrity of their parent's tarball.
      if (!name || record.inBundle) continue;
      assert.equal(
        new URL(record.resolved).origin,
        "https://registry.npmjs.org",
      );
      assert.match(record.integrity, /^sha512-/);
    }
    assert.ok(
      vm.files.has("/vercel/sandbox/scripts/cold-preview/hosted-worker.mjs"),
    );
    assert.ok(lock.packages["node_modules/typescript"]);
    for (const file of ["types", "posix-path", "virtual-repo-fs", "css-context-analyzer", "ts-component-analyzer"]) {
      assert.ok(vm.files.has(`/vercel/sandbox/lib/components/analyzer/${file}.ts`));
    }
    await job.write("input.json", Buffer.from("{}"));
    await job.write("source.tar.gz", Buffer.from("source"));
    await job.run("plan");
    await job.write("packages/0.tgz", Buffer.from("archive"));
    await job.run("build");
    vm.files.set("/tmp/studio-job/result.json", Buffer.from("ok"));
    return job.read("result.json", 2);
  });
  assert.equal(result.toString(), "ok");
  assert.deepEqual(vm.events, ["npm", "policy", "node", "node", "stop"]);
  assert.ok(vm.files.has("/tmp/studio-job/packages/0.tgz"));
});

test("reject unsafe bootstrap, stale network policy and failed commands before job upload", async (t) => {
  for (const kind of [
    "persistent",
    "ports",
    "initial",
    "unchanged",
    "failed",
    "install",
  ]) {
    const vm = fakeVM();
    if (kind === "persistent") vm.persistent = true;
    if (kind === "ports") vm.session.routes.push("public");
    if (kind === "initial") vm.session.networkPolicy = "allow-all";
    if (kind === "unchanged") vm.session.update = async () => {};
    if (kind === "failed")
      vm.session.update = async () => {
        throw new Error("private provider details");
      };
    if (kind === "install")
      vm.session.runCommand = async () => ({
        wait: async () => ({ exitCode: 1 }),
      });
    const mock = t.mock.method(Sandbox, "create", async () => vm);
    await assert.rejects(
      withPreviewSandbox(async () =>
        assert.fail("Job invoked before isolation"),
      ),
      {
        message:
          kind === "install"
            ? "SANDBOX_TOOLCHAIN_FAILED"
            : "SANDBOX_ISOLATION_FAILED",
      },
    );
    assert.equal(vm.stopped, 1);
    mock.mock.restore();
  }
});

test("reject traversal and excessive reads, redact unexpected worker errors and stop on failure", async (t) => {
  const vm = fakeVM();
  t.mock.method(Sandbox, "create", async () => vm);
  await assert.rejects(
    withPreviewSandbox(async (job) => {
      for (const name of [
        "../input.json",
        "/etc/passwd",
        "packages/../archive.tgz",
        "package.json",
      ]) {
        await assert.rejects(
          job.write(name, Buffer.from("x")),
          /SANDBOX_IO_FAILED/,
        );
        await assert.rejects(job.read(name, 1024), /SANDBOX_IO_FAILED/);
      }
      await assert.rejects(job.read("plan.json", 512), /SANDBOX_IO_FAILED/);
      vm.files.set("/tmp/studio-job/result.json", Buffer.alloc(64));
      await assert.rejects(job.read("result.json", 63), /RESULT_TOO_LARGE/);
      vm.session.runCommand = async () => ({
        wait: async () => ({ exitCode: 1 }),
      });
      const error = "/tmp/studio-job/error.json";
      vm.files.set(
        error,
        Buffer.from(JSON.stringify({ code: "private details" })),
      );
      await assert.rejects(job.run("build"), {
        message: "SANDBOX_WORKER_FAILED",
      });
      vm.files.set(
        error,
        Buffer.from(
          JSON.stringify({ code: "INVALID_ARCHIVE", details: "hidden" }),
        ),
      );
      await job.run("plan");
    }),
    { message: "INVALID_ARCHIVE" },
  );
  assert.equal(vm.stopped, 1);
});
