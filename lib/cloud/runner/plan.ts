import { posix } from "node:path";
import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import { z } from "zod";
import { CloudError, digest } from "../edits";
import type { RenderInput } from "../types";
import { prepareScene } from "./scene";
import { staticEntry, staticPreview } from "./static";
import { sharedImports } from "./shared";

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
  if (steps.length > 6) throw new CloudError("Too many app preparation steps.");
  return steps.map((step) => {
    const alias = /^npm run (?:-s )?([\w:-]+)$/.exec(step);
    const command = alias ? scripts[alias[1]] : step;
    const script = /^node (?:\.\/)?([\w-]+(?:\/[\w.-]+)*\.[cm]?js)$/.exec(command ?? "")?.[1];
    if (
      !script ||
      script.startsWith("-") ||
      !validPath(script) ||
      script.split("/").some((part) => part.startsWith(".") || part === "node_modules") ||
      !Object.hasOwn(files, prefix + script)
    )
      throw new CloudError("App preparation requires direct Node scripts with no arguments.");
    return script;
  });
}

export function appPackage(pkgBytes: Uint8Array | undefined) {
  const pkg = manifest.safeParse(readJson(pkgBytes));
  if (!pkg.success || !supported(pkg.data))
    throw new CloudError("Select an app with a dev script and public npm dependencies.");
  const dev = pkg.data.scripts.dev.trim();
  const next = /^next dev( --(turbo|turbopack|webpack))?$/.test(dev);
  const dependency = next ? "next" : "vite";
  if (
    (!next && !viteDev.test(dev)) ||
    !(pkg.data.dependencies?.[dependency] || pkg.data.devDependencies?.[dependency])
  ) {
    throw new CloudError("Choose a Vite or Next.js app with a standard dev script.");
  }
  return { pkg: pkg.data, dev, next, dependency };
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
    throw new CloudError("The lockfile needs public npm tarballs with exact SHA-512 integrity.");
  }
}

/** Only an app with its own complete public npm lock is eligible. No shell or install hooks. */
export function prepare(files: RenderInput["files"], rootPath: string) {
  if (rootPath && !validPath(rootPath)) throw new CloudError("Choose a valid app root.");
  const prefix = rootPath ? rootPath + "/" : "";
  const pkgBytes = files[prefix + "package.json"];
  const lockBytes = files[prefix + "package-lock.json"];
  const { pkg, dev, next, dependency } = appPackage(pkgBytes);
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
    if (!path) {
      if (dep.inBundle) throw new CloudError("Invalid bundled root.");
      continue;
    }
    checkTarball(path, dep, lock.data.packages[path.slice(0, path.lastIndexOf("/node_modules/"))]);
  }
  const args = next
    ? ["node_modules/next/dist/bin/next", ...dev.split(" ").slice(1), "--hostname", "127.0.0.1"]
    : ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--strictPort"];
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
      Buffer.from(pkgBytes).toString("base64"),
      Buffer.from(lockBytes).toString("base64"),
    ]),
  };
  // Only stripped dependency metadata is needed by npm. Keep all source and configuration
  // outside the VM until the registry rule is revoked.
  const { dependencies, devDependencies, optionalDependencies } = pkg;
  return {
    plan,
    basePath: appBase(files, prefix, next),
    generators,
    styles,
    modules,
    args,
    prefix,
    lock: lock.data,
    pkg: { dependencies, devDependencies, optionalDependencies },
  };
}

// Special entries are opt-in. A file named index.html or a repository with
// a shader engine must never change how a normal route starts.
export function previewRuntime(files: RenderInput["files"], rootPath: string, route: string) {
  if (rootPath && !validPath(rootPath)) throw new CloudError("Choose a valid app root.");
  const path = staticEntry(rootPath, route);
  if (path) return { kind: "static" as const, path, ...staticPreview(files, path), route: "/" };
  if (route.startsWith("/_studio/scene/")) {
    const name = route.slice("/_studio/scene/".length);
    const prepared = prepareScene(files, rootPath);
    if (!prepared || (name && !prepared.presets.includes(name)))
      throw new CloudError("Choose a supported gradient preset from this workspace.");
    return { kind: "scene" as const, ...prepared, route: "/" + name };
  }
  // Keep the session and capture app-relative. Only the server URL needs the mount point.
  if (!route.startsWith("/") || route.startsWith("//")) throw new CloudError("Choose a local app route.");
  const app = prepare(files, rootPath);
  return { kind: "app" as const, ...app, route: app.basePath + route };
}

export function preparePlan(files: RenderInput["files"], rootPath: string, route = "/"): LaunchPlan {
  const runtime = previewRuntime(files, rootPath, route);
  if (runtime.kind === "scene") return { ...runtime.plan, editablePaths: runtime.scene.paths };
  if (runtime.kind === "static") return { ...runtime.plan, editablePaths: [runtime.path] };
  return runtime.basePath ? { ...runtime.plan, basePath: runtime.basePath } : runtime.plan;
}
