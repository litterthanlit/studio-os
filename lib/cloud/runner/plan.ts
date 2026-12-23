import { z } from "zod";
import { CloudError, digest } from "../edits";
import type { RenderInput } from "../types";

export type LaunchPlan = { command: string; install: string; digest: string };
export const port = 4137;
export const installArgs = [
  "ci",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--registry=https://registry.npmjs.org",
];

const manifest = z.object({
  scripts: z.object({ dev: z.string() }),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
});
const entry = manifest.omit({ scripts: true }).extend({
  name: z.string().optional(),
  version: z.string().optional(),
  resolved: z.string().optional(),
  integrity: z.string().optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z.record(z.string(), z.object({ optional: z.boolean().optional() })).optional(),
  bin: z.record(z.string(), z.string()).optional(),
  os: z.array(z.string()).optional(),
  cpu: z.array(z.string()).optional(),
  libc: z.array(z.string()).optional(),
  dev: z.boolean().optional(),
  optional: z.boolean().optional(),
  devOptional: z.boolean().optional(),
  peer: z.boolean().optional(),
  link: z.literal(false).optional(),
});
const lockSchema = z.object({ lockfileVersion: z.literal(3), packages: z.record(z.string(), entry) });

function readJson(bytes: Uint8Array | undefined) {
  if (!bytes || bytes.length > 4_000_000) return null;
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return null;
  }
}

const packageName = /^(?:@[a-zA-Z0-9_-][\w.-]*\/)?[a-zA-Z0-9_-][\w.-]*$/;
const range = /^[\dA-Za-z*.x+|~^<>= -]{1,256}$/;
function supported(pkg: z.infer<typeof entry>) {
  return [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.peerDependencies].every(
    (deps) => Object.entries(deps ?? {}).every(([id, value]) => packageName.test(id) && range.test(value)),
  );
}

export function validPath(path: string) {
  return (
    path.length <= 512 &&
    path.split("/").every((part) => !!part && part !== "." && part !== ".." && !/[\\:\x00-\x1f]/.test(part))
  );
}

/** Only an app with its own complete public npm lock is eligible. No shell, predev or postdev. */
export function prepare(files: RenderInput["files"], rootPath: string) {
  if (rootPath && !validPath(rootPath)) throw new CloudError("Choose a valid app root.");
  const prefix = rootPath ? rootPath + "/" : "";
  const pkgBytes = files[prefix + "package.json"];
  const lockBytes = files[prefix + "package-lock.json"];
  const pkg = manifest.safeParse(readJson(pkgBytes));
  if (!pkg.success || !supported(pkg.data))
    throw new CloudError("Select an app with a dev script and public npm dependencies.");
  const dev = pkg.data.scripts.dev.trim();
  const next = /^next dev( --(turbo|turbopack|webpack))?$/.test(dev);
  const dependency = next ? "next" : "vite";
  if (
    (!next && dev !== "vite") ||
    !(pkg.data.dependencies?.[dependency] || pkg.data.devDependencies?.[dependency])
  ) {
    throw new CloudError("Choose a Vite or Next.js app with a standard dev script.");
  }
  const lock = lockSchema.safeParse(readJson(lockBytes));
  if (
    !lock.success ||
    !lock.data.packages[""] ||
    !lock.data.packages["node_modules/" + dependency] ||
    Object.keys(lock.data.packages).length > 4096
  ) {
    throw new CloudError("Select an app with its own npm v3 lockfile and no workspace links.");
  }
  for (const [path, dep] of Object.entries(lock.data.packages)) {
    if (!supported(dep)) throw new CloudError("Only public npm dependencies are supported.");
    if (!path) continue;
    const ids = path.replace(/^node_modules\//, "").split("/node_modules/");
    const name = ids.at(-1)!;
    const url =
      "https://registry.npmjs.org/" + name + "/-/" + name.split("/").at(-1) + "-" + dep.version + ".tgz";
    if (
      !path.startsWith("node_modules/") ||
      !ids.every((id) => packageName.test(id)) ||
      !dep.version ||
      !/^[\w.+-]+$/.test(dep.version) ||
      dep.resolved !== url ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dep.integrity ?? "") ||
      Object.entries(dep.bin ?? {}).some(
        ([bin, file]) => !/^[a-zA-Z0-9_-][\w.-]*$/.test(bin) || !validPath(file.replace(/^\.\//, "")),
      )
    ) {
      throw new CloudError("The lockfile needs public npm tarballs with exact SHA-512 integrity.");
    }
  }
  const args = next
    ? ["node_modules/next/dist/bin/next", ...dev.split(" ").slice(1), "--hostname", "127.0.0.1"]
    : ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--strictPort"];
  args.push("--port", String(port));
  const command = "node " + args.join(" ");
  const install = "npm " + installArgs.join(" ");
  const configs = Object.keys(files)
    .filter(
      (path) =>
        path.startsWith(prefix) && /^(?:next|vite)\.config\.[cm]?[jt]s$/.test(path.slice(prefix.length)),
    )
    .sort()
    .map((path) => [path, digest(Buffer.from(files[path]).toString("base64"))]);
  const plan: LaunchPlan = {
    command,
    install,
    digest: digest([
      rootPath,
      command,
      install,
      configs,
      Buffer.from(pkgBytes).toString("base64"),
      Buffer.from(lockBytes).toString("base64"),
    ]),
  };
  // Only stripped dependency metadata is needed by npm. Keep all source and configuration
  // outside the VM until the registry rule is revoked.
  const { dependencies, devDependencies, optionalDependencies } = pkg.data;
  return {
    plan,
    args,
    prefix,
    lock: lock.data,
    pkg: { dependencies, devDependencies, optionalDependencies },
  };
}

export function preparePlan(files: RenderInput["files"], rootPath: string): LaunchPlan {
  return prepare(files, rootPath).plan;
}
