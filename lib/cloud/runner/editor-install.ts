import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { SandboxMounts } from "@vercel/sandbox";
import { z } from "zod";
import { driveName, maxArchiveBytes, type InstallReceipt, type InstallSlot, type InstallStore } from "../../editor/cloud/install";
import { digest } from "../edits";
import type { RenderInput } from "../types";
import type { PackageList } from "./editor-packages";
import type { prepareEditor } from "./editor-plan";
import { installArgs } from "./plan";

type Plan = ReturnType<typeof prepareEditor>;
type BuilderFile = { path: string; content: Buffer };
export const sandboxImage = "vercel/sandbox/node:24";
// Pin the command search path and clear inherited npm settings for both
// accounts. The verifier then observes the very same Node and npm as the app.
const env = ["PATH=/usr/local/bin:/usr/bin:/bin", "NEXT_TELEMETRY_DISABLED=1", "CI=1"];
export const appEnvironment = ["HOME=/home/studioapp", ...env];
export const asBuilder = (dir: string, command: string[]) => ["-i", "HOME=" + dir, "TMPDIR=" + dir, ...env, ...command];
export const builderInstall = (dir: string) => asBuilder(dir, ["npm", ...installArgs]);
export const driveParent = "/studio-install";
export class MissingInstallDrive extends Error {}
const drive = driveParent + "/data";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const receipt = z.strictObject({ runtime: hash, sha256: hash, bytes: z.number().int().positive().max(maxArchiveBytes) });
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const base = () => join(process.cwd(), "lib/cloud/runner/tools/editor");

// An unavailable optional store must not consume the sandbox's time budget.
// Late reservations are reclaimed by the same timer as a crashed writer.
async function optional<T>(call: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2000); });
    return await Promise.race([call(), deadline]);
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}

/** Studio's own installer, which takes the place of npm for a lock that has already been checked. */
export const installer = () => readFile(join(base(), "packages.mjs"));

/** Checks what a Yarn 4 lockfile installs, before either of them runs. */
export const yarnCheck = () => readFile(join(process.cwd(), "build/yarn-packages.mjs"));

export async function builderFiles(tools: string) {
  return Promise.all(["package.json", "package-lock.json"].map(async name => ({
    path: tools + "/" + name, content: await readFile(join(base(), name)),
  })));
}

// Keep both the original lock (including elided entries) and the precise
// metadata selected after all validation. The consent pin additionally covers
// sources and is deliberately independent of the install.
export function installKey(files: RenderInput["files"], plan: Plan, builder: BuilderFile[], chosen: PackageList | undefined) {
  return digest(["editor-npm-v2", chosen ?? null, sandboxImage, plan.prefix, plan.framework, plan.workspaces, sha(files[plan.lock]),
    plan.metadata, installArgs, appEnvironment, builder.length && builderInstall(posix.dirname(builder[0].path)),
    builder.map(file => [file.path, sha(file.content)])]);
}

export async function editorInstall(files: RenderInput["files"], plan: Plan, builder: BuilderFile[], chosen: PackageList | undefined, store?: InstallStore) {
  // Only an explicit web-server opt-in can reserve storage. Package protection
  // still runs on ordinary installs, even when a previous generation exists.
  const key = store && process.env.STUDIO_EDITOR_SAVED_INSTALLS === "1" ? installKey(files, plan, builder, chosen) : undefined;
  const roots = plan.workspaces.length ? ["project", ...plan.workspaces.map(dir => "project/" + dir)]
    : ["project" + (plan.prefix ? "/" + plan.prefix.slice(0, -1) : "")];
  if (builder.length) roots.push("studio");
  const script = await readFile(join(base(), "install.mjs"), "utf8");
  let slot: InstallSlot | null = store && key ? await optional(() => store.reserve(key)) : null;
  let saved: InstallReceipt | undefined;
  let retire = false;
  if (slot && (!driveName.test(slot.drive) || (slot.ready && !receipt.safeParse(slot.ready).success))) slot = null;
  const mode = slot?.ready ? "snapshot" : "read-write";
  const mounts: SandboxMounts | undefined = slot ? { [drive]: { drive: slot.drive, mode } } : undefined;
  const args = (action: "restore" | "save" | "protect") =>
    ["-i", ...appEnvironment, "node", "--input-type=module", "-e", script, action,
      JSON.stringify({ roots, drive, key: digest([key, slot?.drive]), ready: slot?.ready, limit: maxArchiveBytes })];

  return {
    mounts,
    mounted(actual: SandboxMounts | undefined) {
      const mount = actual?.[drive];
      return !!(slot && mount && typeof mount === "object" && "mode" in mount &&
        mount.drive === slot.drive && mount.mode === mode && Object.keys(actual ?? {}).length === 1);
    },
    get reader() { return !!slot?.ready; },
    get writer() { return !!slot && !slot.ready; },
    args,
    invalidate() { retire = true; },
    sealed(raw: unknown) { saved = receipt.parse(raw); },
    async finish(stopped: boolean) {
      // Vercel saves a drive on unmount. Publish only after stop succeeds.
      // Unacknowledged writes expire even if this process never comes back.
      // An interrupted open or a refused VM says nothing about a ready drive.
      // Only a confirmed absence or a failed restore may retire a reader.
      if (!store || !slot || (slot.ready && !retire)) return;
      const { drive } = slot;
      await optional(() => store.finish(drive, stopped && !slot.ready ? saved : undefined));
    },
  };
}

export type EditorInstall = Awaited<ReturnType<typeof editorInstall>>;
