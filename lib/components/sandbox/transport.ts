import { readFile } from "node:fs/promises";
import path from "node:path";
import { Sandbox, type Session } from "@vercel/sandbox";

const TOOL_ROOT = "/vercel/sandbox";
const JOB_ROOT = "/tmp/studio-job";
const REGISTRY = "registry.npmjs.org";
const MIB = 1024 * 1024;
const WORKER = "scripts/cold-preview/hosted-worker.mjs";

// Never walk the host directory, send a project .npmrc, or let a job name tool files.
const TOOLS = [
  "lib/components/live-component-preview.ts",
  "lib/components/live-component-workspace.ts",
  "lib/components/live-component-adapter.ts",
  "lib/components/live-component-types.ts",
  "lib/components/analyzer/types.ts",
  "lib/components/analyzer/posix-path.ts",
  "lib/components/analyzer/virtual-repo-fs.ts",
  "lib/components/analyzer/css-context-analyzer.ts",
  "lib/components/analyzer/ts-component-analyzer.ts",
  "scripts/cold-preview/locks.mjs",
  "scripts/cold-preview/styles.mjs",
  "scripts/cold-preview/workspace.mjs",
  WORKER,
];

const WORKER_ERRORS = new Set([
  "INVALID_COMPONENT",
  "INVALID_ARCHIVE",
  "WORKSPACE_UNSUPPORTED",
  "PACKAGE_UNSUPPORTED",
  "PREVIEW_FAILED",
  "RESULT_TOO_LARGE",
]);

export interface PreviewSandbox {
  write(path: string, bytes: Buffer): Promise<void>;
  run(phase: "plan" | "build"): Promise<void>;
  read(path: string, maxBytes: number): Promise<Buffer>;
}

// Provider errors, logs and filenames can include secrets or repository contents.
async function guarded<T>(
  code: string,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new Error(code);
  }
}

async function uploadTools(
  session: Session,
  files: string[],
  prefix: string,
  signal: AbortSignal,
) {
  const sources = await Promise.all(
    files.map(async (file) => ({
      path: TOOL_ROOT + "/" + file,
      content: await readFile(
        path.join(/* turbopackIgnore: true */ process.cwd(), prefix, file),
      ),
    })),
  );
  await session.writeFiles(sources, { signal });
}

// A foreground SDK command accumulates all stderr and stdout. Wait for the
// exit status only and read bounded artifacts from the same session.
async function execute(
  session: Session,
  cmd: "npm" | "node",
  args: string[],
  signal: AbortSignal,
) {
  const running = await session.runCommand({
    cwd: TOOL_ROOT,
    cmd,
    args,
    detached: true,
    timeoutMs: 60_000,
    signal,
  });
  return (await running.wait({ signal })).exitCode;
}

async function bootstrap(session: Session, signal: AbortSignal) {
  await guarded("SANDBOX_TOOLCHAIN_FAILED", async () => {
    await uploadTools(
      session,
      ["package.json", "package-lock.json"],
      "scripts/cold-preview/toolchain",
      signal,
    );
    const exitCode = await execute(
      session,
      "npm",
      [
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--registry=https://" + REGISTRY,
      ],
      signal,
    );
    if (exitCode !== 0) throw new Error();
  });

  // Apply the firewall to this running VM. Fail closed even on a successful
  // request if the provider did not confirm the requested policy.
  await guarded("SANDBOX_ISOLATION_FAILED", () =>
    session.update({ networkPolicy: "deny-all" }, { signal }),
  );
  if (session.networkPolicy !== "deny-all")
    throw new Error("SANDBOX_ISOLATION_FAILED");
  await guarded("SANDBOX_TOOLCHAIN_FAILED", () =>
    uploadTools(session, TOOLS, "", signal),
  );
}

function offlineJob(session: Session, signal: AbortSignal): PreviewSandbox {
  let packageBytes = 0;
  async function read(name: string, maxBytes: number): Promise<Buffer> {
    if (
      !["error.json", "plan.json", "result.json"].includes(name) ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes <= 0 ||
      maxBytes > 24 * MIB
    ) {
      throw new Error("SANDBOX_IO_FAILED");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    await guarded("SANDBOX_IO_FAILED", async () => {
      const file = await session.readFile(
        { path: JOB_ROOT + "/" + name },
        { signal },
      );
      if (!file) throw new Error();
      for await (const chunk of file) {
        if (!Buffer.isBuffer(chunk)) throw new Error();
        size += chunk.length;
        if (size > maxBytes) break;
        chunks.push(chunk);
      }
    });
    if (size > maxBytes) throw new Error("RESULT_TOO_LARGE");
    return Buffer.concat(chunks, size);
  }

  return {
    read,
    async write(name, bytes) {
      if (!Buffer.isBuffer(bytes)) throw new Error("SANDBOX_IO_FAILED");
      let limit = 0;
      if (name === "input.json") limit = MIB;
      else if (name === "source.tar.gz") limit = 128 * MIB;
      else if (/^packages\/(0|[1-9]\d{0,2})\.tgz$/.test(name)) {
        packageBytes += bytes.length;
        if (packageBytes <= 160 * MIB) limit = 32 * MIB;
      }
      if (!limit || bytes.length > limit) throw new Error("SANDBOX_IO_FAILED");
      await guarded("SANDBOX_IO_FAILED", () =>
        session.writeFiles([{ path: JOB_ROOT + "/" + name, content: bytes }], {
          signal,
        }),
      );
    },
    async run(phase) {
      if (phase !== "plan" && phase !== "build")
        throw new Error("SANDBOX_WORKER_FAILED");
      const exitCode = await guarded("SANDBOX_WORKER_FAILED", () =>
        execute(session, "node", ["--import", "tsx", WORKER, phase], signal),
      );
      if (exitCode === 0) return;
      const code = await read("error.json", 512)
        .then((bytes) => JSON.parse(bytes.toString("utf8"))?.code)
        .catch(() => undefined);
      throw new Error(WORKER_ERRORS.has(code) ? code : "SANDBOX_WORKER_FAILED");
    },
  };
}

/** A single-use VM. Only Studio's locked toolchain sees registry access. */
export async function withPreviewSandbox<T>(
  work: (sandbox: PreviewSandbox) => Promise<T>,
): Promise<T> {
  const signal = AbortSignal.timeout(180_000);
  const vm = await guarded("SANDBOX_UNAVAILABLE", () =>
    Sandbox.create({
      image: "vercel/sandbox/node:24",
      resources: { vcpus: 2 },
      persistent: false,
      timeout: 180_000,
      ports: [],
      networkPolicy: { allow: [REGISTRY] },
      signal,
    }),
  );
  try {
    // Sandbox helpers can implicitly resume a stopped VM. Pin one session so
    // an expired job cannot resume under the original registry policy.
    const session = vm.currentSession();
    const policy = session.networkPolicy;
    if (
      vm.persistent !== false ||
      session.routes.length ||
      !policy ||
      typeof policy === "string" ||
      policy.subnets?.allow?.length ||
      !Array.isArray(policy.allow) ||
      policy.allow.length !== 1 ||
      policy.allow[0] !== REGISTRY
    ) {
      throw new Error("SANDBOX_ISOLATION_FAILED");
    }
    await bootstrap(session, signal);
    return await work(offlineJob(session, signal));
  } finally {
    await guarded("SANDBOX_UNAVAILABLE", () =>
      vm.stop({ signal: AbortSignal.timeout(10_000) }),
    );
  }
}
