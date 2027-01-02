import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import { z } from "zod";
import { CloudError, digest } from "../edits";
import type { RenderInput } from "../types";
import { sharedImports } from "./shared";
import { startOf } from "./start";

export type LaunchPlan = { command: string; install: string; digest: string; basePath?: string; editablePaths?: string[]; fixedFrame?: true };
export const port = 4137;
export const installArgs = [
  "ci",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--registry=https://registry.npmjs.org",
];

const manifest = z.object({
  scripts: z.object({ dev: z.string(), predev: z.string().optional() }).catchall(z.string()),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
});
export const npmEntry = manifest.omit({ scripts: true }).extend({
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
  inBundle: z.boolean().optional(),
  bundleDependencies: z.array(z.string()).optional(),
  link: z.literal(false).optional(),
});
const lockSchema = z.object({ lockfileVersion: z.literal(3), packages: z.record(z.string(), npmEntry) });

export function readJson(bytes: Uint8Array | undefined) {
  if (!bytes || bytes.length > 4_000_000) return null;
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return null;
  }
}

export const packageName = /^(?:@[a-zA-Z0-9_-][\w.-]*\/)?[a-zA-Z0-9_-][\w.-]*$/;
const range = /^[\dA-Za-z*.x+|~^<>= -]{1,256}$/;
// npm aliases also occur in optional peer ranges with no installed entry.
// Only unwrap a single registry target. Tarball URLs and hashes are checked separately.
function registryRange(value: string) {
  if (!value.startsWith("npm:")) return range.test(value);
  const at = value.lastIndexOf("@");
  return at > 4 && packageName.test(value.slice(4, at)) && range.test(value.slice(at + 1));
}

export function supported(pkg: z.infer<typeof npmEntry>) {
  return [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.peerDependencies].every(
    (deps) => Object.entries(deps ?? {}).every(([id, value]) => packageName.test(id) && registryRange(value)),
  );
}

export function validPath(path: string) {
  return (
    path.length <= 512 &&
    path.split("/").every((part) => !!part && part !== "." && part !== ".." && !/[\\:\x00-\x1f]/.test(part))
  );
}

const configName = /^(?:next|vite)\.config\.[cm]?[jt]s$/;
const viteDev = /^vite(?: --host (?:127\.0\.0\.1|localhost))?$/;

// Inspect the exported config without loading the app or evaluating its code.
// A deployment-only prefix (for example a build flag) is absent in dev.
function appBase(files: RenderInput["files"], prefix: string, next: boolean) {
  const extensions = next ? ["js", "mjs", "ts", "mts"] : ["js", "mjs", "ts", "cjs", "mts", "cts"];
  const config = extensions.map(ext => files[prefix + (next ? "next" : "vite") + ".config." + ext]).find(Boolean);
  if (!config || config.length > 256_000) return "";
  const field = next ? "basePath" : "base";
  try {
    const body = parse(Buffer.from(config).toString(), { sourceType: "unambiguous", plugins: ["typescript"] }).program.body;
    const constants = new Map<string, Node>();
    let value: Node | undefined;
    for (const statement of body) {
      if (statement.type === "VariableDeclaration" && statement.kind === "const") {
        for (const { id, init } of statement.declarations)
          if (id.type === "Identifier" && init) constants.set(id.name, init);
      }
      if (statement.type === "ExportDefaultDeclaration") value = statement.declaration;
      if (statement.type !== "ExpressionStatement") continue;
      const e = statement.expression;
      if (e.type === "AssignmentExpression" && e.operator === "=" && e.left.type === "MemberExpression" &&
          !e.left.computed && e.left.object.type === "Identifier" && e.left.object.name === "module" &&
          e.left.property.type === "Identifier" && e.left.property.name === "exports") value = e.right;
    }
    for (let depth = 0; value && depth < 8; depth++) {
      if (value.type === "Identifier") value = constants.get(value.name);
      else if (value.type === "TSAsExpression" || value.type === "TSSatisfiesExpression") value = value.expression;
      else if (!next && value.type === "CallExpression" && value.callee.type === "Identifier" &&
          value.callee.name === "defineConfig") value = value.arguments[0];
      else if (!next && value.type === "ArrowFunctionExpression" && value.body.type !== "BlockStatement") value = value.body;
      else break;
    }
    if (value?.type !== "ObjectExpression") return "";
    // A later spread or computed key could override an earlier literal.
    for (const prop of value.properties.toReversed()) {
      if (prop.type === "SpreadElement" || prop.computed) return "";
      const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : "";
      if (key !== field) continue;
      if (prop.type !== "ObjectProperty") return "";
      const node = prop.value.type === "Identifier" ? constants.get(prop.value.name) : prop.value;
      const literal = node?.type === "StringLiteral" ? node.value :
        node?.type === "TemplateLiteral" && !node.expressions.length ? node.quasis[0].value.cooked : null;
      if (!literal) return "";
      const base = literal.replace(/\/$/, "");
      if (base === "/_studio" || base.startsWith("/_studio/")) return "";
      return /^\/[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(base) && !base.split("/").includes("node_modules") ? base : "";
    }
  } catch {
    // Unrecognized syntax is not evidence of a dev-server prefix.
  }
  return "";
}

export function sharedModules(files: RenderInput["files"], root: string) {
  if (!root || !validPath(root)) return [];
  const dev = readJson(files[root + "/package.json"])?.scripts?.dev;
  return typeof dev === "string" && viteDev.test(dev.trim()) ? sharedImports(files, root) : [];
}

/** Some nested apps derive styles from a sibling token directory. Only take flat CSS
 * next to a literal relative style reference in the app config. Never import code,
 * follow links, read the host filesystem or expose these files for editing. */
export function sharedStyles(files: RenderInput["files"], root: string) {
  if (!root || !validPath(root)) return [];
  const prefix = root + "/";
  const dirs = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith(prefix) || !configName.test(path.slice(prefix.length))) continue;
    const source = Buffer.from(content).toString("utf8");
    for (const m of source.matchAll(/["'`]((?:\.\.\/)+[\w/-]+\.css)["'`]/g)) {
      const file = posix.join(root, m[1]);
      if (validPath(file) && !file.startsWith(prefix) && Object.hasOwn(files, file))
        dirs.add(posix.dirname(file));
    }
  }
  return Object.keys(files)
    .filter((p) => dirs.has(posix.dirname(p)) && /^[\w/-]+\.css$/.test(p))
    .sort();
}

// Translate a small declarative subset of predev to explicit Node argv. Never invoke
// npm run, a lifecycle hook, the shell, or an executable chosen by the repository.
export function preparation(
  scripts: z.infer<typeof manifest>["scripts"],
  files: RenderInput["files"],
  prefix: string,
) {
  if (!scripts.predev) return [];
  const steps = scripts.predev.trim().split(/\s*&&\s*/);
  if (steps.length > 6) throw cannotRun("Too many app preparation steps.");
  return steps.map((step) => {
    const alias = /^(?:npm|pnpm|yarn|bun) run (?:-s )?([\w:-]+)$/.exec(step);
    const command = alias ? scripts[alias[1]] : step;
    const script = /^node (?:\.\/)?([\w-]+(?:\/[\w.-]+)*\.[cm]?js)$/.exec(command ?? "")?.[1];
    if (
      !script ||
      script.startsWith("-") ||
      !validPath(script) ||
      script.split("/").some((part) => part.startsWith(".") || part === "node_modules") ||
      !Object.hasOwn(files, prefix + script)
    )
      throw cannotRun("App preparation requires direct Node scripts with no arguments.");
    return script;
  });
}

/** 422 means that this version of the app can't run here. Trying again won't help. */
export const cannotRun = (reason: string) => new CloudError(reason, 422);

/** `ranges`: pnpm, Yarn and Bun can name a version in ways of their own, such as `workspace:*`. Their lockfile says what it is.
 * `editor`: the editor never runs the dev script, so it can have more in it than Play can start. */
export function appPackage(pkgBytes: Uint8Array | undefined, { ranges = true, editor = false } = {}) {
  const pkg = manifest.safeParse(readJson(pkgBytes));
  if (!pkg.success)
    throw cannotRun("Studio found no app to start in this folder. Import the folder whose package.json has a dev script.");
  if (ranges && !supported(pkg.data))
    throw cannotRun("This app installs a package that isn’t on the public npm registry. Studio can only install public ones.");
  const dev = pkg.data.scripts.dev.trim();
  const start = editor ? startOf(pkg.data.scripts) : undefined;
  const next = editor ? start?.framework === "next" : /^next dev( --(turbo|turbopack|webpack))?$/.test(dev);
  const dependency = next ? "next" : "vite";
  if (editor ? !start : !next && !viteDev.test(dev)) {
    throw cannotRun((editor ? "Studio can open apps whose dev script starts Vite or Next.js in this folder." : "Studio can start apps whose dev script is plain “vite” or “next dev”.") +
      " This one runs “" + (dev.length > 60 ? dev.slice(0, 59) + "…" : dev) + "”.");
  }
  if (!pkg.data.dependencies?.[dependency] && !pkg.data.devDependencies?.[dependency])
    throw cannotRun("Add " + (next ? "Next.js" : "Vite") + " to this app’s package.json, then re-sync.");
  return { pkg: pkg.data, dev, next, dependency, skipped: start?.skipped ?? [] };
}

/** The same public npm checks apply to hoisted and workspace-local packages. */
export function checkTarball(path: string, dep: z.infer<typeof npmEntry>, parent?: z.infer<typeof npmEntry>) {
  const ids = path.replace(/^node_modules\//, "").split("/node_modules/");
  // npm installs an alias under its dependency key, but fetches the real
  // package. A bundled child is still declared under the installed key.
  const installed = ids.at(-1)!;
  const name = dep.name ?? installed;
  // Bundled children have no separate download. The enclosing tarball must be
  // integrity-checked and must explicitly declare this dependency by name.
  const bundled =
    dep.inBundle === true &&
    ids.length > 1 &&
    !parent?.inBundle &&
    parent?.bundleDependencies?.includes(installed) &&
    dep.resolved === undefined &&
    dep.integrity === undefined;
  const url =
    "https://registry.npmjs.org/" + name + "/-/" + name.split("/").at(-1) + "-" + dep.version + ".tgz";
  if (
    !path.startsWith("node_modules/") ||
    !ids.every((id) => packageName.test(id)) ||
    !packageName.test(name) ||
    !dep.version ||
    !/^[\w.+-]+$/.test(dep.version) ||
    (dep.bundleDependencies ?? []).some((id) => !packageName.test(id)) ||
    (dep.inBundle
      ? !bundled
      : dep.resolved !== url || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dep.integrity ?? "")) ||
    Object.entries(dep.bin ?? {}).some(
      ([bin, file]) => !/^[a-zA-Z0-9_-][\w.-]*$/.test(bin) || !validPath(file.replace(/^\.\//, "")),
    )
  ) {
    throw cannotRun("The package-lock.json has a package from outside the public npm registry, or one without a SHA-512 checksum. Studio can’t check what it would install.");
  }
}

export function lockProblem(bytes?: Uint8Array) {
  if (!bytes) return "Studio needs a package-lock.json to install this app. Run npm install, commit the file and re-sync.";
  const lock = readJson(bytes) as { lockfileVersion?: unknown; packages?: Record<string, { link?: unknown }> } | null;
  if (typeof lock?.lockfileVersion === "number" && lock.lockfileVersion !== 3)
    return "The package-lock.json is in an older format. Run npm install --lockfile-version 3, commit the file and re-sync.";
  if (Object.values(lock?.packages ?? {}).some(entry => entry?.link))
    return "This app installs another folder of the repository. Studio can open it once the top package.json lists both folders under workspaces.";
  return "Studio couldn’t read this package-lock.json. Run npm install, commit the file and re-sync.";
}

/** Only an app with its own complete public npm lock is eligible. No shell or install hooks. */
export function prepare(files: RenderInput["files"], rootPath: string, editor = false) {
  if (rootPath && !validPath(rootPath)) throw new CloudError("Choose a valid app root.");
  const prefix = rootPath ? rootPath + "/" : "";
  const pkgBytes = files[prefix + "package.json"];
  const lockBytes = files[prefix + "package-lock.json"];
  const app = appPackage(pkgBytes, { editor });
  const { pkg, dependency } = app;
  const lock = lockSchema.safeParse(readJson(lockBytes));
  if (
    !lock.success ||
    !lock.data.packages[""] ||
    !lock.data.packages["node_modules/" + dependency] ||
    Object.keys(lock.data.packages).length > 4096
  ) {
    throw cannotRun(lockProblem(lockBytes));
  }
  for (const [path, dep] of Object.entries(lock.data.packages)) {
    if (!supported(dep)) throw cannotRun("This app installs a package that isn’t on the public npm registry. Studio can only install public ones.");
    if (!path) {
      if (dep.inBundle) throw new CloudError("Invalid bundled root.");
      continue;
    }
    checkTarball(path, dep, lock.data.packages[path.slice(0, path.lastIndexOf("/node_modules/"))]);
  }
  // Only stripped dependency metadata is needed by npm. Keep all source and configuration
  // outside the VM until the registry rule is revoked.
  const { dependencies, devDependencies, optionalDependencies } = pkg;
  return {
    ...startup(files, rootPath, app, "node_modules/" + dependency, [], [
      Buffer.from(pkgBytes).toString("base64"),
      Buffer.from(lockBytes).toString("base64"),
    ]),
    lock: lock.data,
    pkg: { dependencies, devDependencies, optionalDependencies },
  };
}

/** Everything after the dependency checks, shared by an app with its own lock
 * and one in a workspace. `tool` is where npm puts Vite or Next.js, from the
 * app folder. `pins` are the reviewed manifests that the consent covers. */
export function startup(
  files: RenderInput["files"], rootPath: string, { pkg, dev, next, dependency }: ReturnType<typeof appPackage>,
  tool: string, notes: string[], pins: string[],
) {
  const prefix = rootPath ? rootPath + "/" : "";
  const args = next
    ? [tool + "/dist/bin/next", ...dev.split(" ").slice(1), "--hostname", "127.0.0.1"]
    : [tool + "/bin/vite.js", "--host", "127.0.0.1", "--strictPort"];
  args.push("--port", String(port));
  const generators = preparation(pkg.scripts, files, prefix);
  const styles = sharedStyles(files, rootPath);
  const modules = next ? [] : sharedImports(files, rootPath).filter((path) => !styles.includes(path));
  const shared = [...styles, ...modules];
  if (shared.length > 48 || shared.reduce((sum, p) => sum + p.length, 0) > 1600)
    throw new CloudError("Too many shared files for this preview.");
  // Instanced 3D scenes can saturate software graphics before the screenshot.
  // This is a startup choice, covered by the same consent as the dev command.
  const stepped = Object.entries(files).some(([path, bytes]) =>
    path.startsWith(prefix) && /\.[cm]?[jt]sx?$/.test(path) && bytes.length <= 1_000_000 &&
    /\b(?:InstancedBufferGeometry|InstancedMesh|drawElementsInstanced|drawArraysInstanced)\b/.test(Buffer.from(bytes).toString()),
  );
  const command = [
    ...notes,
    ...(stepped ? ["Start with reduced motion and a fixed animation frame for 3D."] : []),
    ...(styles.length ? ["Shared styles from repository: " + styles.join(", ")] : []),
    ...(modules.length ? ["Shared imports from repository: " + modules.join(", ")] : []),
    ...generators.map((script) => "node " + script),
    "node " + args.join(" "),
  ].join("\n");
  const install = "npm " + installArgs.join(" ");
  const configs = Object.keys(files)
    .filter(
      (path) =>
        shared.includes(path) ||
        (path.startsWith(prefix) &&
          (configName.test(path.slice(prefix.length)) ||
            generators.includes(path.slice(prefix.length)) ||
            (generators.length > 0 && /(?:\.[cm]js|(?:^|\/)scripts\/.*\.[jt]s)$/.test(path)))),
    )
    .sort()
    .map((path) => [path, digest(Buffer.from(files[path]).toString("base64"))]);
  const plan: LaunchPlan = {
    ...(stepped ? { fixedFrame: true } : {}),
    command,
    install,
    digest: digest([
      rootPath,
      command,
      install,
      configs,
      ...pins,
    ]),
  };
  return {
    plan,
    basePath: appBase(files, prefix, next),
    generators,
    styles,
    modules,
    args,
    prefix,
    framework: dependency,
    tool,
  };
}
