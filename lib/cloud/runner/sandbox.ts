import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Sandbox, SandboxMounts, Session } from "@vercel/sandbox";
import { z } from "zod";
import { issues } from "../../editor/source/issues";
import type { InstallStore } from "../../editor/cloud/install";
import { CloudError, editable } from "../edits";
import { likelySecretPath, privateCloudPath } from "@/lib/repo/repo-file-filter";
import { likelySecretContent } from "../secret-files";
import { maxCloudFrameBytes as maxFrame } from "../frame-parts";
import { seekableCanvas } from "../instrument";
import type { CloudFrame, CloudOption, EditRun, RenderInput } from "../types";
import { sandboxStopMs, type PrivatePool } from "./lease";
import { playbackTooLarge, prepareAdaptive, type AdaptiveRequest } from "./adaptive-plan";
export type { AdaptiveBuild, AdaptiveRequest } from "./adaptive-plan";
import { installArgs, port, validPath } from "./plan";
import { previewRuntime } from "./preview";
import { prepareEditor } from "./editor-plan";
import { choosePackages, packageList } from "./editor-packages";
import { appEnvironment, asBuilder, builderFiles, builderInstall, driveParent, editorInstall, installer, MissingInstallDrive, sandboxImage, yarnCheck, type EditorInstall } from "./editor-install";

const home = "/vercel/sandbox";
const project = home + "/project";
const tools = home + "/studio";
const incoming = home + "/incoming";
const registry = "registry.npmjs.org";
const wallTime = 180_000;
const vmOptions = (signal: AbortSignal) => ({
  image: sandboxImage,
  persistent: false,
  resources: { vcpus: 2 },
  ports: [],
  timeout: wallTime,
  signal,
  networkPolicy: { allow: [registry] },
});
export type Create = (
  options: ReturnType<typeof vmOptions> & { mounts?: SandboxMounts },
) => Promise<Pick<Sandbox, "persistent" | "currentSession" | "stop"> & { name?: string; mounts?: SandboxMounts }>;

type VM = Awaited<ReturnType<Create>>;
class CommandFailure extends Error {}
const unconfirmed = () => new CloudError("Sandbox shutdown unconfirmed. Wait for automatic expiry before retrying.", 503);

// Bound our wait even when the SDK ignores cancellation. The VM's original
// 180-second deadline is independent of the shutdown request.
async function stopSandbox(vm: VM, sessionOnly = false) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>(resolve => {
    timer = setTimeout(() => {
      resolve(false);
      controller.abort();
    }, sandboxStopMs);
  });
  try {
    const options = { signal: controller.signal };
    const stop = sessionOnly ? vm.currentSession().stop(options).then(reply => reply.session) : vm.stop(options);
    return await Promise.race([stop.then(reply => reply.status === "stopped"), deadline]);
  } catch {
    return false;
  } finally { clearTimeout(timer); }
}

// Frames contain only validated geometry and pixels. A live bundle travels
// separately to the owner’s opaque iframe on an explicit Play request.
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

// Scoped to a single owner response. Never part of CloudFrame, storage, or a lease.
export type LayoutRequest = { option: CloudOption; receive: (raw: unknown) => void };
async function readBytes(session: Session, signal: AbortSignal, path: string, limit: number, adaptive = false) {
  const file = await session.readFile({ path }, { signal });
  if (!file) throw new Error("Frame missing");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of file) {
    size += chunk.length;
    if (adaptive && size > limit) throw playbackTooLarge();
    if (!Buffer.isBuffer(chunk) || size > limit) throw new Error("Frame too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const readResult = async (...from: Parameters<typeof readBytes>) => JSON.parse((await readBytes(...from)).toString("utf8"));

async function toolchain() {
  const base = join(process.cwd(), "lib/cloud/runner");
  return [
    { path: tools + "/package.json", content: await readFile(join(base, "tools/package.json")) },
    { path: tools + "/package-lock.json", content: await readFile(join(base, "tools/package-lock.json")) },
    { path: tools + "/capture.mjs", content: await readFile(join(base, "capture.mjs")) },
    { path: tools + "/launch.mjs", content: await readFile(join(base, "tools/launch.mjs")) },
  ];
}

function sourceFiles(input: RenderInput, prefix: string, styles: string[], editor = false) {
  const items = [];
  let size = 0;
  for (const [path, content] of Object.entries(input.files)) {
    if (!path.startsWith(prefix) && !styles.includes(path)) continue;
    const name = path;
    if (!validPath(name)) throw new CloudError("Invalid source path.");
    if (/(?:^|\/)(?:node_modules|\.git|\.next|\.vercel)(?:\/|$)/i.test(name)) continue;
    if (editor ? likelySecretPath(name) || likelySecretContent(name, content) : privateCloudPath(name)) continue;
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
 * transport. Editing may reuse its private VM. Approval always starts clean.
 * Only dependency metadata goes to npm. The app code runs as a separate user.
 */
type Editing = { pool: PrivatePool; edit: EditRun };
type ComponentRequest = {
  component: { file: string; name?: string; props?: Record<string, unknown>; large?: boolean };
  installs?: InstallStore;
  /** Lets npm install every package, for a page that turned out to need more than its code shows. */
  npm?: boolean;
  accept: (result: unknown, files: RenderInput["files"]) => void;
};
export function runIsolated(input: RenderInput, create: Create, editing?: Editing, layout?: LayoutRequest): Promise<CloudFrame>;
export function runIsolated(input: RenderInput, create: Create, editing: undefined, layout: undefined, request: AdaptiveRequest | ComponentRequest): Promise<void>;
export async function runIsolated(
  input: RenderInput,
  create: Create,
  editing?: Editing,
  layout?: LayoutRequest,
  request?: AdaptiveRequest | ComponentRequest,
): Promise<CloudFrame | void> {
  const editor = request && "component" in request ? request : undefined;
  const runtime = editor ? prepareEditor(input.files, input.rootPath) : previewRuntime(input.files, input.rootPath, input.route);
  const { route } = runtime;
  const nextComponent = runtime.kind === "component" && runtime.framework === "next";
  if (request && (editing || layout || input.runtime || input.pressSelector ||
      !(runtime.kind === "component" || runtime.kind === "static" || runtime.kind === "app" && runtime.framework === "vite")))
    throw new CloudError("Open a fresh drawing or Vite screen to play its values.", 422);
  const adaptive = request && "paths" in request ? prepareAdaptive(input, request) : undefined;
  const timedCanvas = input.runtime ? seekableCanvas(input) : null;
  if (input.runtime && (!timedCanvas || input.pressSelector || input.runtime.seed !== undefined ||
      !Number.isInteger(input.runtime.timeMs) || input.runtime.timeMs < 0 || input.runtime.timeMs > 86_400_000))
    throw new CloudError("This preview cannot restore the requested playhead.");
  const prefix = input.rootPath ? input.rootPath + "/" : "";
  const upload = (path: string, content: Buffer) => ({ path: incoming + "/" + path, content, mode: 0o644 });
  const files = runtime.kind === "static" && adaptive ? [
    // Nothing to install or execute. The sole confirmed page goes to the same
    // offline browser probe as a bundled app, only after network isolation.
    upload(".studio-page", Buffer.from(adaptive.modules[0].code)),
  ] : runtime.kind === "static" ? [
    upload(prefix + "index.html", runtime.content),
    upload(prefix + "static.mjs", await readFile(join(process.cwd(), "lib/cloud/runner/tools/static.mjs"))),
  ] : runtime.kind === "scene" ? [
    ...sourceFiles({ ...input, files: Object.fromEntries(runtime.scene.paths.map(p => [p, input.files[p]])) }, prefix, []),
    upload(runtime.scene.entry.path, runtime.scene.entry.content),
  ] : runtime.kind === "component" || runtime.sources ? sourceFiles({ ...input, files: runtime.sources! }, "", [], true)
    : sourceFiles(input, prefix, [...runtime.styles, ...runtime.modules]);
  const generators = runtime.kind === "app" || runtime.kind === "component" ? runtime.generators : [];
  const app = input.rootPath ? project + "/" + input.rootPath : project;
  if (!/^\/(?!\/)[\w/.-]{0,255}$/.test(route)) throw new CloudError("Choose a local app route.");
  const scrollY = input.scrollY ?? 0;
  if (!Number.isInteger(scrollY) || scrollY < 0 || scrollY > 40_000)
    throw new CloudError("Invalid scroll position.");
  const timeout = AbortSignal.timeout(wallTime);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let vm: VM | undefined;
  let packages: EditorInstall | undefined;
  const chosen = editor && !editor.npm && runtime.kind === "component" ? choosePackages(runtime, editor.component.file) : undefined;
  let left = chosen?.left ?? [];
  let componentAccepted = false;
  let mounted = false;
  const previous = editing?.edit.ticket && editing.pool.valid(editing.edit.ticket, editing.edit.scope);
  // A warm miss must not spin up a new VM without a new usage reservation.
  if (editing?.edit.ticket && !previous) throw new CloudError("Preview expired. Retry to restart.", 409);
  const started = Date.now();
  let retain = false;
  let clipDeadline: AbortSignal | undefined;
  let recoveringStill = false;
  const suffix = editing ? "-" + randomBytes(16).toString("hex") : "";
  let reason = "Private preview is unavailable.";
  try {
    signal.throwIfAborted();
    const builder = nextComponent ? await builderFiles(tools) : [];
    if (runtime.kind === "component") packages = await editorInstall(input.files, runtime, builder, chosen?.list, editor?.installs);
    signal.throwIfAborted();
    if (previous && editing) {
      reason = "The warm preview expired. Retry to start a new one.";
      vm = await editing.pool.lookup(previous, signal);
    } else {
      if (packages?.mounts) {
        try {
          vm = await create({ ...vmOptions(signal), mounts: packages.mounts });
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof MissingInstallDrive) packages.invalidate();
        }
        // Never send a command or file to a VM whose mount we cannot identify.
        // Confirm shutdown before spending a second start on an ordinary install.
        if (vm && !packages.mounted(vm.mounts)) {
          const rejected = vm;
          vm = undefined;
          if (!await stopSandbox(rejected)) throw unconfirmed();
        }
        mounted = !!vm;
      }
      if (!vm) {
        signal.throwIfAborted();
        vm = await create(vmOptions(signal));
      }
    }
    const session = vm.currentSession();
    reason = "Could not confirm private sandbox isolation.";
    if (vm.persistent !== false || session.routes.length || Object.keys(vm.mounts ?? {}).length !== Number(mounted))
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
        timeoutMs: detach ? wallTime : 65_000,
        env: { NEXT_TELEMETRY_DISABLED: "1", ...(cwd === tools ? { TMPDIR: tools } : {}) },
      });
      if (detach) return;
      const wait = clipDeadline ? AbortSignal.any([signal, clipDeadline]) : signal;
      const done = await job.wait({ signal: wait }).catch(error => {
        // Only our clip deadline may fall back to the private frame file.
        // Cancellation and unrelated command failures must still fail closed.
        if (!clipDeadline?.aborted || signal.aborted) throw error;
        recoveringStill = true;
        return null;
      });
      if (!done) return;
      const { exitCode } = done;
      if (exitCode === 65 && adaptive && args.includes(home + "/adaptive-build.mjs")) throw playbackTooLarge();
      if (exitCode !== 0) throw new CommandFailure();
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
          ...appEnvironment,
          ...command,
        ],
        cwd,
        true,
        launch,
      );

    if (previous && editing) {
      if (session.networkPolicy !== "deny-all") throw new Error();
      // Revert paths absent from the new direction as well as applying its
      // changes. All bytes come from the server-validated, pinned candidate.
      const paths = [...new Set([...previous.paths, ...editing.edit.paths])];
      if (paths.length) {
        if (runtime.kind === "static" && paths.some(path => path !== runtime.path))
          throw new Error("Unconfirmed static path");
        const names = runtime.kind === "static" ? [prefix + "index.html"] : paths;
        const uploads = names.map(name => {
          const data = files.find(item => item.path === incoming + "/" + name);
          if (!data || !editable(name, input.rootPath)) throw new Error("Unconfirmed edit");
          return data;
        });
        reason = "Could not refresh the preview. Retry to start a new one.";
        await session.writeFiles(uploads, { signal });
        await asApp(["node", home + "/refresh.mjs", ...names], false, project);
        // Give the Vite/Next watcher a chance to invalidate its import graph.
        if (runtime.kind === "app") await new Promise(resolve => setTimeout(resolve, 125));
      }
    } else {
      const policy = session.networkPolicy;
      if (!policy || typeof policy === "string" || policy.subnets?.allow?.length ||
          !Array.isArray(policy.allow) || policy.allow.length !== 1 || policy.allow[0] !== registry)
        throw new Error();
      // The image starts in /vercel. A command whose working folder is missing is refused.
      await run("mkdir", ["-p", home], "/");
      // Protect the confirmed mount's parent before any unprivileged work.
      if (mounted) await run("install", ["-d", "-m", "0700", "-o", "root", "-g", "root", driveParent], home, true);
      if (nextComponent) {
        // A Next project may have no Vite, or a different copy used only by tests.
        // Keep the editor tools under a separate lock outside the app's resolution tree.
        reason = "Unable to install the offline component builder.";
        await session.writeFiles(builder, { signal });
      } else if (!editor) {
        const trusted: { path: string; content: Buffer; mode?: number }[] = await toolchain();
        if (editing) trusted.push({
          path: home + "/refresh.mjs",
          mode: 0o644,
          content: await readFile(join(process.cwd(), "lib/cloud/runner/tools/refresh.mjs")),
        });
        reason = "Unable to install the isolated browser.";
        await session.writeFiles(trusted, { signal });
        await run("chmod", ["700", tools]);
      }
      // The app account needs traversal on the VM workspace, never on the browser profile.
      await run("chmod", ["go-w,a+x", home], home, true);
      if (!editor) await run("npm", installArgs, tools);
      await run("useradd", ["--create-home", ...(editor ? ["--user-group"] : []), "studioapp"], home, true);
      reason = "Install failed. Check the app’s npm lockfile and target platform.";
      if (runtime.kind === "static") {
        await run("mkdir", ["-p", app]);
      } else if (runtime.kind !== "scene") {
        await session.writeFiles(Object.entries(runtime.metadata).map(([path, value]) => ({
          path: project + "/" + path, content: Buffer.from(JSON.stringify(value)),
        })), { signal });
      } else {
        await session.writeFiles(
          [
            { path: app + "/package.json", content: Buffer.from(JSON.stringify(runtime.pkg)) },
            { path: app + "/package-lock.json", content: Buffer.from(JSON.stringify(runtime.lock)) },
          ],
          { signal },
        );
      }
      await run("chown", ["-R", editor ? "studioapp:studioapp" : "studioapp", project], home, true);
      let restored = false;
      if (mounted && packages?.reader) {
        try {
          await run("env", packages.args("restore"), home, true);
          restored = true;
        } catch (error) {
          signal.throwIfAborted();
          // A refused command or interrupted wait does not prove corruption.
          if (error instanceof CommandFailure) packages.invalidate();
        }
      }
      if (runtime.kind !== "static" && !restored) {
        const from = runtime.kind !== "scene" && runtime.workspaces.length ? project : app;
        const quick = home + "/packages.mjs", wanted = home + "/packages.json", ours = home + "/builder.json";
        const check = home + "/yarn-packages.mjs", checksums = home + "/checksums.json";
        const yarn = runtime.kind === "component" ? runtime.yarn : undefined;
        if (yarn) await session.writeFiles([
          { path: check, content: await yarnCheck(), mode: 0o644 },
          { path: checksums, content: Buffer.from(JSON.stringify(yarn)), mode: 0o644 },
        ], { signal });
        /** The check writes what it found into the file that the installer reads, so that one can't take anything else. */
        const checked = async (file: string, next: () => Promise<void>) => {
          if (yarn) {
            const before = reason;
            reason = "Studio couldn’t match this app’s packages to its yarn.lock.";
            await asApp(["node", check, file, checksums], false, from);
            reason = before;
          }
          await next();
        };
        const npm = () => checked(from + "/package-lock.json", () => asApp(["npm", ...installArgs], false, from));
        if (chosen) await session.writeFiles([
          { path: quick, content: await installer(), mode: 0o644 },
          // The check runs as the app's own user, and writes into it.
          { path: wanted, content: Buffer.from(JSON.stringify(chosen.list)), mode: yarn ? 0o666 : 0o644 },
          { path: ours, mode: 0o644, content: Buffer.from(JSON.stringify(
            packageList(JSON.parse(builder.find(it => it.path.endsWith("package-lock.json"))!.content.toString()).packages))) },
        ], { signal });
        /** npm starts over in the same folder when Studio's own installer meets something it doesn't know. */
        const orNpm = async (first: () => Promise<void>, npm: () => Promise<void>) => {
          try {
            await first();
            return true;
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof CommandFailure)) throw error;
            await npm();
            return false;
          }
        };
        const install = async () => {
          if (!chosen) return npm();
          if (!await orNpm(() => checked(wanted, () => asApp(["node", quick, wanted], false, from)), npm)) left = [];
        };
        const builderNpm = () => run("env", builderInstall(tools), tools);
        if (nextComponent) {
          // Separate accounts, directories and lockfiles. Both jobs must finish
          // before we revoke registry access, upload any source or stop the VM.
          const [builder, client] = await Promise.allSettled([
            chosen ? orNpm(() => run("env", asBuilder(tools, ["node", quick, ours]), tools), builderNpm) : builderNpm(), install(),
          ]);
          if (client.status === "rejected") throw client.reason;
          reason = "Unable to install the offline component builder.";
          if (builder.status === "rejected") throw builder.reason;
        } else await install();
      }
      if (nextComponent) await run("chmod", ["go-w,a+rX", tools], home, true);
      reason = "Could not confirm private sandbox isolation.";
      await session.update({ networkPolicy: "deny-all" }, { signal });
      if (session.networkPolicy !== "deny-all" || session.routes.length) throw new Error();
      signal.throwIfAborted();
      if (packages) {
        if (mounted && packages.writer) {
          try {
            await run("env", packages.args("save"), home, true);
            packages.sealed(await readResult(session, signal, home + "/receipt.json", 512));
          } catch { signal.throwIfAborted(); }
        }
        // Mandatory even on an uncached install. Failure stops before source
        // upload, app preparation or a component build can run.
        await run("env", packages.args("protect"), home, true);
        signal.throwIfAborted();
      }
      reason = "Could not transfer the pinned app.";
      for (let i = 0; i < files.length; i += 100) {
        await session.writeFiles(files.slice(i, i + 100), { signal });
      }
      await run("chmod", ["-R", "go-w,a+rX", incoming]);
      await asApp(["cp", "-R", incoming + "/.", "."], false, project);
      reason = "The app's asset preparation failed. Check the reviewed Node scripts.";
      for (const script of generators) await asApp(["node", script]);
      if (runtime.kind === "component") {
        if (!editor) throw new Error();
        // The build runs as studioapp. Give it one writable
        // result file in a directory it cannot modify or swap out for a symlink.
        reason = issues.build;
        const bundle = (nextComponent ? tools : home) + "/editor-runner.mjs";
        const target = home + "/component.json";
        const result = home + "/result.json";
        const opening = {
          ...editor.component, next: nextComponent,
          // Only the validated directories we actually uploaded may supply local fonts.
          ...(nextComponent && { packages: runtime.workspaces.filter(dir => dir !== input.rootPath)
            .map(dir => posix.relative(input.rootPath, dir)) }),
          ...(left.length ? { left } : {}),
        };
        await session.writeFiles([
          { path: bundle, content: await readFile(join(process.cwd(), "build/editor-runner.mjs")), mode: 0o644 },
          { path: target, content: Buffer.from(JSON.stringify(opening)), mode: 0o644 },
          { path: result, content: Buffer.alloc(0), mode: 0o644 },
        ], { signal });
        await run("chown", ["studioapp", result], home, true);
        await asApp(["node", bundle, target, result]);
        const packed = await readBytes(session, signal, result, 9_000_000);
        const built = JSON.parse(gunzipSync(packed, { maxOutputLength: 30_000_000 }).toString("utf8"));
        signal.throwIfAborted();
        await editor.accept(built, runtime.sources);
        componentAccepted = true;
        return;
      }
      if (adaptive) {
        // Only now, after verified deny-all. The app user can read the
        // transforms but cannot change the probe, settings or browser tools.
        reason = "The app could not be prepared as a self-contained preview.";
        const base = join(process.cwd(), "lib/cloud/runner/tools");
        const page = join(process.cwd(), "packages/instrument/src/page");
        await session.writeFiles([
          ...runtime.kind === "static" ? [] : [
            { path: home + "/adaptive-build.mjs", content: await readFile(join(base, "adaptive-build.mjs")), mode: 0o644 },
            { path: home + "/modules.json", content: Buffer.from(JSON.stringify(adaptive.modules)), mode: 0o644 },
          ],
          { path: tools + "/adaptive-probe.mjs", content: await readFile(join(base, "adaptive-probe.mjs")) },
          { path: tools + "/runtime.ts", content: await readFile(join(page, "runtime.ts")) },
          { path: tools + "/still.ts", content: await readFile(join(page, "still.ts")) },
        ], { signal });
        if (runtime.kind !== "static")
          await asApp(["node", home + "/adaptive-build.mjs", home + "/modules.json", project + "/.studio-page",
            ...(runtime.kind === "app" ? [runtime.tool] : [])]);
      } else {
        const args = runtime.kind === "static" ? ["static.mjs"] : runtime.args;
        await asApp(["node", ...args], true);
      }
    }
    if (runtime.kind === "component") throw new Error("Component builds require a fresh sandbox.");
    // Load the extractor only for an explicit layout request.
    if (layout) await session.writeFiles([{
      path: home + "/layout-live/extract.mjs",
      content: await readFile(join(process.cwd(), "lib/cloud/layout-live/extract.mjs")),
    }], { signal });
    const { theme, reducedMotion, pressSelector } = input;
    await session.writeFiles(
      [
        {
          path: tools + "/request" + suffix + ".json",
          content: Buffer.from(JSON.stringify({
            port, theme, route, reducedMotion, pressSelector, scrollY, scene: runtime.kind === "scene",
            ...(input.runtime ? { runtime: input.runtime, timedCanvas } : {}),
            ...(layout ? { live: layout.option } : {}),
            ...(adaptive ? { adaptive: adaptive.probe } : {}),
            ...(input.option?.adaptive ? { adaptiveFrame: true } : {}),
            ...(runtime.plan.fixedFrame ? { frozenWebGL: true } : {}),
            ...(previous ? { warm: true } : {}),
          })),
        },
      ],
      { signal },
    );
    reason = timedCanvas && runtime.kind === "app"
      ? "Could not capture this playhead. After drawing, set data-studio-time-ms on the full-screen canvas to the requested time."
      : "The app did not render. Check the route and whether it requires login, environment variables or external services.";
    if (adaptive) reason = "The app did not render or its live controls could not be checked in time.";
    // Leave time to collect a completed PNG if optional sampling or browser
    // shutdown stalls. Read and validate this request's result as usual.
    if (!adaptive && !layout && !input.runtime && !pressSelector && !reducedMotion)
      clipDeadline = AbortSignal.timeout(64_000);
    await run("node", suffix ? ["launch.mjs", suffix] : ["launch.mjs"], tools);
    const limit = adaptive ? 6_100_000 : layout ? maxFrame + 2_500_000 : maxFrame;
    const raw = await readResult(session, signal, tools + "/frame" + suffix + ".json", limit, !!adaptive);
    if (adaptive) {
      // The pinned original already has a frame. Avoid a second dev server
      // and WebGL capture while checking its self-contained build.
      signal.throwIfAborted();
      return adaptive.accept(raw);
    }
    const frame = sanitizeFrame(raw, input);
    layout?.receive(raw.liveLayout);
    if (timedCanvas && (frame.scrollY || !frame.targets.some(t => t.selector === timedCanvas &&
        t.x === 0 && t.y === 0 && t.width === frame.width && t.height === frame.height))) {
      reason = "The timed artwork no longer fills the screen. Return to the regular preview.";
      throw new Error();
    }
    signal.throwIfAborted();
    if (!recoveringStill && editing && vm.name && session.sessionId) {
      const expiresAt = previous ? previous.expiresAt : started + wallTime;
      if (expiresAt > Date.now() + 20_000) {
        editing.edit.retain(editing.pool.seal({
          version: 1, name: vm.name, sessionId: session.sessionId,
          scope: editing.edit.scope, expiresAt, paths: editing.edit.paths,
        }));
        retain = true;
      }
    }
    return frame;
  } catch (error) {
    if (error instanceof CloudError) throw error;
    // Provider errors can contain commands, source text or confidential metadata.
    if (editor && (timeout.aborted || (error instanceof Error && error.name === "TimeoutError")))
      throw new CloudError("The sandbox timed out. Try building the component again.", 504);
    throw new CloudError(signal.aborted ? "Private preview expired or was cancelled." : reason, 503);
  } finally {
    const stopped = vm && !retain ? await stopSandbox(vm, !!previous) : false;
    // The checked component is independent of shutdown. A Drive write is
    // durable only after a confirmed stop, even if the page was accepted.
    await packages?.finish(stopped);
    if (vm && !retain && !stopped && !componentAccepted) throw unconfirmed();
  }
}
