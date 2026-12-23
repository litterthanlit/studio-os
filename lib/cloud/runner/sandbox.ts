import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Sandbox, Session } from "@vercel/sandbox";
import { z } from "zod";
import { CloudError, editable } from "../edits";
import type { CloudFrame, RenderInput } from "../types";
import { installArgs, port, previewRuntime, validPath } from "./plan";

const home = "/vercel/sandbox";
const project = home + "/project";
const tools = home + "/studio";
const incoming = home + "/incoming";
const registry = "registry.npmjs.org";
const maxFrame = 3_900_000;
const wallTime = 180_000;
const vmOptions = (signal: AbortSignal) => ({
  image: "vercel/sandbox/node:24" as const,
  persistent: false,
  resources: { vcpus: 2 },
  ports: [],
  timeout: wallTime,
  signal,
  networkPolicy: { allow: [registry] },
});
type Create = (
  options: ReturnType<typeof vmOptions>,
) => Promise<Pick<Sandbox, "persistent" | "currentSession" | "stop">>;

// The browser and the page are both untrusted. Never return arbitrary script, paths or HTML.
const png = z
  .string()
  .max(maxFrame)
  .regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/);
const frameSchema = z.object({
  width: z.literal(1280),
  height: z.literal(800),
  scrollY: z.number().int().min(0).max(40_000).optional(),
  scrollHeight: z.number().int().min(800).max(2_147_483_647).optional(),
  image: png,
  motion: z.array(z.object({
    ms: z.number().int().min(0).max(8000),
    image: z.string().max(96100).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/),
  })).min(3).max(12).optional(),
  pressImage: png.optional(),
  pressedScale: z.number().min(0).max(10).optional(),
  targets: z
    .array(
      z.object({
        selector: z.string().min(1).max(400),
        label: z.string().max(90),
        x: z.number().min(0).max(1280),
        y: z.number().min(0).max(800),
        width: z.number().min(1).max(1280),
        height: z.number().min(1).max(800),
        path: z.string().max(320).optional(),
      }),
    )
    .max(160),
});

export function sanitizeFrame(data: unknown, input: RenderInput): CloudFrame {
  const frame = frameSchema.parse(data);
  if (
    (frame.scrollY === undefined) !== (frame.scrollHeight === undefined) ||
    (frame.scrollY ?? 0) > (frame.scrollHeight ?? frame.height) - frame.height ||
    (input.scrollY && frame.scrollY === undefined)
  )
    throw new Error("Invalid captured viewport");
  if (frame.motion && (
    input.reducedMotion || input.pressSelector ||
    frame.motion.some((sample, i, all) => i > 0 && sample.ms <= all[i - 1].ms) ||
    Buffer.byteLength(JSON.stringify(frame.motion)) > 300000
  )) throw new Error("Invalid motion sample");
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  for (const target of frame.targets) {
    const path = prefix + target.path;
    if (input.route.startsWith("/_studio/static/")) delete target.path;
    else if (target.path && editable(path, input.rootPath) && Object.hasOwn(input.files, path)) target.path = path;
    else delete target.path;
    if (target.x + target.width > frame.width || target.y + target.height > frame.height) {
      throw new Error("Invalid geometry");
    }
  }
  return frame;
}

async function readFrame(session: Session, input: RenderInput, signal: AbortSignal) {
  const file = await session.readFile({ path: tools + "/frame.json" }, { signal });
  if (!file) throw new Error("Frame missing");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of file) {
    size += chunk.length;
    if (!Buffer.isBuffer(chunk) || size > maxFrame) throw new Error("Frame too large");
    chunks.push(chunk);
  }
  return sanitizeFrame(JSON.parse(Buffer.concat(chunks).toString("utf8")), input);
}

async function toolchain() {
  const base = join(process.cwd(), "lib/cloud/runner");
  return [
    { path: tools + "/package.json", content: await readFile(join(base, "tools/package.json")) },
    { path: tools + "/package-lock.json", content: await readFile(join(base, "tools/package-lock.json")) },
    { path: tools + "/capture.mjs", content: await readFile(join(base, "capture.mjs")) },
    { path: tools + "/launch.mjs", content: await readFile(join(base, "tools/launch.mjs")) },
  ];
}

function sourceFiles(input: RenderInput, prefix: string, styles: string[]) {
  const items = [];
  let size = 0;
  for (const [path, content] of Object.entries(input.files)) {
    if (!path.startsWith(prefix) && !styles.includes(path)) continue;
    const name = path;
    if (!validPath(name)) throw new CloudError("Invalid source path.");
    if (
      name
        .split("/")
        .some((part) =>
          /^(?:node_modules|\.git|\.next|\.env.*|\.npmrc|\.netrc|\.ssh|\.vercel|.*\.(?:pem|key|p12))$/i.test(
            part,
          ),
        )
    )
      continue;
    size += content.byteLength;
    if (items.length >= 5000 || size > 32_000_000 || content.byteLength > 4_000_000) {
      throw new CloudError("Choose a smaller app root for this preview.");
    }
    items.push({ path: incoming + "/" + name, content: Buffer.from(content), mode: 0o644 });
  }
  return items;
}

/**
 * The one-session pin and confirmed deny-all transition follow PR #187's sandbox
 * transport. A candidate gets no public port, previous filesystem or credentials.
 * Only dependency metadata goes to npm. The app code runs as a separate user.
 */
export async function runIsolated(input: RenderInput, create: Create): Promise<CloudFrame> {
  const runtime = previewRuntime(input.files, input.rootPath, input.route);
  const { route } = runtime;
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  const upload = (path: string, content: Buffer) => ({ path: incoming + "/" + path, content, mode: 0o644 });
  const files = runtime.kind === "static" ? [
    upload(prefix + "index.html", runtime.content),
    upload(prefix + "static.mjs", await readFile(join(process.cwd(), "lib/cloud/runner/tools/static.mjs"))),
  ] : runtime.kind === "scene" ? [
    ...sourceFiles({ ...input, files: Object.fromEntries(runtime.scene.paths.map(p => [p, input.files[p]])) }, prefix, []),
    upload(runtime.scene.entry.path, runtime.scene.entry.content),
  ] : sourceFiles(input, prefix, [...runtime.styles, ...runtime.modules]);
  const args = runtime.kind === "static" ? ["static.mjs"] : runtime.args;
  const generators = runtime.kind === "app" ? runtime.generators : [];
  const app = input.rootPath ? project + "/" + input.rootPath : project;
  if (!/^\/(?!\/)[\w/.-]{0,255}$/.test(input.route)) throw new CloudError("Choose a local app route.");
  const scrollY = input.scrollY ?? 0;
  if (!Number.isInteger(scrollY) || scrollY < 0 || scrollY > 40_000)
    throw new CloudError("Invalid scroll position.");
  const timeout = AbortSignal.timeout(wallTime);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let vm: Awaited<ReturnType<Create>> | undefined;
  let reason = "Private preview is unavailable.";
  try {
    signal.throwIfAborted();
    const trusted = await toolchain();
    vm = await create(vmOptions(signal));
    const session = vm.currentSession();
    const policy = session.networkPolicy;
    reason = "Could not confirm private sandbox isolation.";
    if (
      vm.persistent !== false ||
      session.routes.length ||
      !policy ||
      typeof policy === "string" ||
      policy.subnets?.allow?.length ||
      !Array.isArray(policy.allow) ||
      policy.allow.length !== 1 ||
      policy.allow[0] !== registry
    )
      throw new Error();

    // Detached commands do not buffer untrusted logs in a serverless function.
    async function run(cmd: string, args: string[], cwd = home, sudo = false, detach = false) {
      const job = await session.runCommand({
        cmd,
        args,
        cwd,
        sudo,
        detached: true,
        signal,
        timeoutMs: 65_000,
        env: { NEXT_TELEMETRY_DISABLED: "1", ...(cwd === tools ? { TMPDIR: tools } : {}) },
      });
      if (!detach && (await job.wait({ signal })).exitCode !== 0) throw new Error();
    }
    const asApp = (command: string[], launch = false, cwd = app) =>
      run(
        "runuser",
        [
          "-u",
          "studioapp",
          "--",
          "env",
          "-i",
          "HOME=/home/studioapp",
          "PATH=/usr/local/bin:/usr/bin:/bin",
          "NEXT_TELEMETRY_DISABLED=1",
          "CI=1",
          ...command,
        ],
        cwd,
        true,
        launch,
      );

    reason = "Unable to install the isolated browser.";
    await session.writeFiles(trusted, { signal });
    await run("chmod", ["700", tools]);
    // The app account needs traversal on the VM workspace, never on the browser profile.
    await run("chmod", ["a+x", home], home, true);
    await run("npm", installArgs, tools);
    await run("useradd", ["--create-home", "studioapp"], home, true);
    reason = "Install failed. Check the app’s npm lockfile and target platform.";
    if (runtime.kind === "static") {
      await run("mkdir", ["-p", app]);
    } else {
      await session.writeFiles(
        [
          { path: app + "/package.json", content: Buffer.from(JSON.stringify(runtime.pkg)) },
          { path: app + "/package-lock.json", content: Buffer.from(JSON.stringify(runtime.lock)) },
        ],
        { signal },
      );
    }
    await run("chown", ["-R", "studioapp", project], home, true);
    if (runtime.kind !== "static") await asApp(["npm", ...installArgs]);
    reason = "Could not confirm private sandbox isolation.";
    await session.update({ networkPolicy: "deny-all" }, { signal });
    if (session.networkPolicy !== "deny-all" || session.routes.length) throw new Error();
    reason = "Could not transfer the pinned app.";
    for (let i = 0; i < files.length; i += 100) {
      await session.writeFiles(files.slice(i, i + 100), { signal });
    }
    await run("chmod", ["-R", "a+rX", incoming]);
    await asApp(["cp", "-R", incoming + "/.", "."], false, project);
    reason = "The app's asset preparation failed. Check the reviewed Node scripts.";
    for (const script of generators) await asApp(["node", script]);
    const { theme, reducedMotion, pressSelector } = input;
    await session.writeFiles(
      [
        {
          path: tools + "/request.json",
          content: Buffer.from(JSON.stringify({ port, theme, route, reducedMotion, pressSelector, scrollY, scene: runtime.kind === "scene" })),
        },
      ],
      { signal },
    );
    reason =
      "The app did not render. Check the route and whether it requires login, environment variables or external services.";
    await asApp(["node", ...args], true);
    await run("node", ["launch.mjs"], tools);
    return await readFrame(session, input, signal);
  } catch {
    // Provider errors can contain commands, source text or confidential metadata.
    throw new CloudError(signal.aborted ? "Private preview expired or was cancelled." : reason, 503);
  } finally {
    if (vm) {
      try {
        await vm.stop({ signal: AbortSignal.timeout(10_000) });
      } catch {
        throw new CloudError("Sandbox shutdown unconfirmed. Wait for automatic expiry before retrying.", 503);
      }
    }
  }
}
