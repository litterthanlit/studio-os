import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parse } from "@babel/parser";
import { z } from "zod";
import { KEY_FILE } from "../../repo/repo-file-filter";
import { CloudError, digest } from "../edits";
import type { RenderInput } from "../types";
import { appPackage, checkTarball, installArgs, npmEntry, packageName, preparation, prepare, readJson, supported, validPath } from "./plan";

type Files = RenderInput["files"];
type Entry = z.infer<typeof npmEntry>;
type Metadata = Record<string, object>;
const rootLock = "package-lock.json";
const manifest = "package.json";
const publicOnly = () => new CloudError("Use a public npm v3 lockfile with pinned dependencies for this app.", 422);
const invalidLink = () => new CloudError("Check the app’s workspace names and links in the root package.json and npm lockfile.", 422);
const clean = (path: string) => validPath(path) && !/(^|\/)(?:\.|node_modules(?:\/|$))/i.test(path) && !KEY_FILE.test(path);
const members = z.array(z.string().max(512)).min(1).max(256);
const workspaceList = z.union([members, z.object({ packages: members }).transform(it => it.packages)]);
const workspaceLock = z.object({ lockfileVersion: z.literal(3), packages: z.record(z.string(), z.unknown()) });
const link = z.object({ link: z.literal(true), resolved: z.string() });

/** A workspace is an explicit path or a path with whole-segment wildcards.
 * Never grant access based just on a link in a lockfile or an import in source. */
function declared(list: string[]) {
  const patterns = list.map(path => {
    const pattern = path.replace(/^\.\//, "").replace(/\/$/, "");
    const segments = pattern.split("/");
    if (!clean(pattern) || !segments.every(s => s === "*" || /^[\w@-][\w@.-]*$/.test(s))) throw invalidLink();
    return segments;
  });
  return (path: string) => {
    const parts = path.split("/");
    return patterns.some(p => p.length === parts.length && p.every((s, i) => s === "*" || s === parts[i]));
  };
}

function dependencyMetadata(value: unknown, dev: boolean) {
  const parsed = npmEntry.safeParse(value);
  if (!parsed.success || !supported(parsed.data)) throw publicOnly();
  const { name, version, dependencies, devDependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } = parsed.data;
  if ((name !== undefined && !packageName.test(name)) || (version !== undefined && !/^[\w.+-]+$/.test(version))) throw invalidLink();
  return { name, version, dependencies, ...(dev ? { devDependencies } : {}), optionalDependencies, peerDependencies, peerDependenciesMeta };
}

const required = (pkg: Entry) => Object.keys({
  ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies,
});

/** Resolve the same nearest installation as Node, including an app-local copy
 * shadowing a hoisted dependency. No paths from the host filesystem participate. */
function installed(packages: Record<string, unknown>, from: string, id: string) {
  for (;;) {
    const key = (from ? from + "/" : "") + "node_modules/" + id;
    if (Object.hasOwn(packages, key)) return key;
    if (!from) return;
    const at = from.lastIndexOf("/node_modules/");
    from = at < 0 ? "" : from.slice(0, at);
  }
}

function dependencies(packages: Record<string, unknown>, path: string, pkg: Entry) {
  return required(pkg).flatMap(name => {
    const key = installed(packages, path, name);
    if (key) return [{ name, key }];
    if (pkg.optionalDependencies?.[name] || pkg.peerDependenciesMeta?.[name]?.optional) return [];
    throw publicOnly();
  });
}

function workspace(files: Files, root: string, framework: string, list: string[]) {
  const lock = workspaceLock.safeParse(readJson(files[rootLock]));
  if (!lock.success || Object.keys(lock.data.packages).length > 4096) throw publicOnly();
  const { packages } = lock.data;
  const pinned = workspaceList.safeParse((packages[""] as { workspaces?: unknown } | undefined)?.workspaces);
  if (!pinned.success || !isDeepStrictEqual(list, pinned.data)) throw invalidLink();
  const matches = declared(list);
  const member = (path: string) => clean(path) && path.split("/").every(s => /^[\w@-][\w@.-]*$/.test(s)) && matches(path);
  const selected = new Set([root]);
  const external = new Set<string>();
  const entries: Metadata = Object.create(null);
  const metadata: Metadata = {};

  // Only dependencies declared by the app and its linked packages can expand
  // source access. A registry package, config, or transitive dev tool cannot.
  for (const path of selected) {
    if (!member(path) || selected.size > 64) throw invalidLink();
    const file = path + "/" + manifest;
    const pkg = dependencyMetadata(readJson(files[file]), path === root);
    const pinned = dependencyMetadata(packages[path], path === root);
    pinned.name ??= path.split("/").at(-1);
    if (!pkg.name || !isDeepStrictEqual(pinned, pkg)) throw invalidLink();
    const key = "node_modules/" + pkg.name;
    const target = link.safeParse(packages[key]);
    if (!target.success || target.data.resolved !== path) throw invalidLink();
    entries[key] = target.data;
    metadata[file] = entries[path] = pkg;
    for (const { name, key: resolved } of dependencies(packages, path, pkg)) {
      const local = link.safeParse(packages[resolved]);
      if (!local.success) external.add(resolved);
      else {
        const to = local.data.resolved;
        if (resolved !== "node_modules/" + name || !member(to) || readJson(files[to + "/" + manifest])?.name !== name)
          throw invalidLink();
        selected.add(to);
      }
    }
  }

  for (const name of [framework, "react", "react-dom"]) {
    const key = installed(packages, root, name);
    if (!key || !external.has(key)) throw new CloudError("Choose a React app with Vite or Next.js in its npm lockfile.", 422);
  }
  // Rebuild a minimal v3 lock. npm ci sees neither sibling manifests nor
  // unrelated registry dependencies. Keep the original hoisting and integrity.
  for (const path of external) {
    const parsed = npmEntry.safeParse(packages[path]);
    if (!parsed.success || !supported(parsed.data)) throw publicOnly();
    const dep = parsed.data;
    const parent = path.slice(0, path.lastIndexOf("/node_modules/"));
    checkTarball(path.slice(path.indexOf("node_modules/")), dep, entries[parent] as Entry | undefined);
    entries[path] = dep;
    for (const { key } of dependencies(packages, path, dep)) {
      if (!Object.hasOwn(entries, key)) external.add(key);
    }
  }
  const workspaces = [...selected];
  metadata[manifest] = entries[""] = { private: true, workspaces };
  metadata[rootLock] = { lockfileVersion: 3, packages: entries };

  // Exclude nested workspaces under a selected folder as well as siblings.
  const excluded = new Set(Object.keys(files).filter(p => p.endsWith("/package.json"))
    .map(p => p.slice(0, -"/package.json".length)).filter(p => !selected.has(p) && matches(p)));
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) => {
    if (!clean(path) || path.endsWith("/" + rootLock)) return false;
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at);
      if (excluded.has(dir)) return false;
      if (selected.has(dir)) return true;
    }
    return false;
  }));
  const fingerprint = Object.keys(sources).sort().map(path => [path, createHash("sha256").update(sources[path]).digest("hex")]);
  return { metadata, workspaces, sources, fingerprint };
}

// A standalone client preview runs Vite, never the Next compiler, linter or
// type checker. Only elide those tools when nothing in the project needs them.
// Unknown dependencies, generators, loaders and non-static imports take the
// original install path. This decision never grants access to additional files.
const client = new Set(["react", "react-dom", "tailwindcss", "@tailwindcss/turbopack"]);
const tooling = new Set(["next", "eslint", "eslint-config-next", "typescript", "@types/node", "@types/react", "@types/react-dom"]);
function clientOnly(sources: Files) {
  let total = 0;
  for (const [file, bytes] of Object.entries(sources)) {
    if (/(^|\/)(?:postcss|tailwind)\.config\.|\.(?:scss|sass|less|styl|mdx)$/.test(file)) return false;
    if (!/\.(?:[cm]?[jt]sx?|css)$/.test(file)) continue;
    if ((total += bytes.length) > 400_000) return false;
    const code = Buffer.from(bytes).toString();
    if (file.endsWith(".css")) {
      if (/@(?:plugin|config)\b|@import\s+(?!["'](?:tailwindcss["']|\.))/i.test(code)) return false;
      continue;
    }
    if (/\brequire\b|\bimport\s*[(\/]|\bnode_modules\b/.test(code)) return false;
    const { body } = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }).program;
    for (const node of body) {
      if (node.type === "ImportDeclaration" && node.importKind === "type") continue;
      if (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration" && node.type !== "ExportAllDeclaration") continue;
      const id = node.source?.value;
      if (id && !/^(?:\.\.?\/|@\/|react(?:-dom)?(?:\/|$)|next\/(?:link|image|navigation|font\/(?:local|google))$)/.test(id)) return false;
    }
  }
  return true;
}

function clientInstall({ pkg, lock, generators }: ReturnType<typeof prepare>, sources: Files) {
  const all = lock.packages, pinned = all[""];
  if (!pkg.dependencies?.next || !pkg.dependencies.react || !pkg.dependencies["react-dom"] ||
      generators.length || pkg.optionalDependencies || pinned.optionalDependencies || pinned.peerDependencies ||
      pkg.dependencies.next !== all["node_modules/next"]?.version ||
      !isDeepStrictEqual(pkg.dependencies, pinned.dependencies) || !isDeepStrictEqual(pkg.devDependencies, pinned.devDependencies) ||
      required(pkg).some(name => (!client.has(name) && !tooling.has(name)) || !all["node_modules/" + name])) return;
  try {
    if (!clientOnly(sources)) return;
    const keep = (deps: Entry["dependencies"]) => Object.fromEntries(Object.entries(deps ?? {}).filter(([name]) => client.has(name)));
    const root = { dependencies: keep(pkg.dependencies), devDependencies: keep(pkg.devDependencies) };
    const packages: Record<string, Entry> = { "": root };
    const paths = new Set([""]);
    for (const path of paths) {
      for (const { key } of dependencies(all, path, packages[path])) {
        packages[key] = all[key];
        paths.add(key);
      }
    }
    return { pkg: root, lock: { lockfileVersion: 3, packages } };
  } catch {
    // A parse error or incomplete dependency graph leaves npm ci in charge.
    return;
  }
}

function standalone(files: Files, root: string) {
  const prefix = root ? root + "/" : "";
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(prefix) && clean(path)));
  // Validate *every* original registry URL, integrity and dependency first.
  // Keep the full consent fingerprint and original files for the offline build.
  const full = prepare(sources, root);
  if (!full.lock.packages["node_modules/react"] || !full.lock.packages["node_modules/react-dom"])
    throw new CloudError("Choose a React app with Vite or Next.js in its npm lockfile.", 422);
  const { pkg, lock } = clientInstall(full, sources) ?? full;
  const metadata: Metadata = { [prefix + manifest]: pkg, [prefix + rootLock]: lock };
  return { metadata, workspaces: [] as string[], sources, fingerprint: full.plan.digest };
}

/** Shared by catalog, initial build, reopen and Keep. Only metadata goes into
 * the online install. Only sources may cross the offline upload boundary. */
export function prepareEditor(files: Files, root: string) {
  if (root && !clean(root)) throw new CloudError("Choose a valid app root.");
  const prefix = root ? root + "/" : "";
  if (readJson(files[prefix + manifest])?.workspaces)
    throw new CloudError("Select the app folder inside this workspace.", 422);
  const { pkg, dependency } = appPackage(files[prefix + manifest]);
  // npm ignores a leftover app lock when this folder is a root workspace.
  // An independent app elsewhere in the same repository still uses its own.
  const parsed = workspaceList.optional().safeParse(root ? readJson(files[manifest])?.workspaces : undefined);
  if (!parsed.success) throw invalidLink();
  const linked = parsed.data && declared(parsed.data)(root) ? parsed.data : null;
  if (!files[rootLock] && !files[prefix + rootLock]) throw publicOnly();
  if (root && !linked && !files[prefix + rootLock]) throw invalidLink();
  const { metadata, workspaces, sources, fingerprint } = linked
    ? workspace(files, root, dependency, linked)
    : standalone(files, root);
  const generators = preparation(pkg.scripts, sources, prefix);
  const install = "npm " + installArgs.join(" ");
  const pin = digest([root, dependency, install, generators, metadata, fingerprint]);
  return { kind: "component" as const, route: "/", prefix, framework: dependency, sources, workspaces,
    metadata, generators, install, pin };
}

/** GitHub's archive can arrive in any order. Keep the root manifests on the
 * server for revalidation, never in the workspace source upload. */
export function editorSnapshot(files: Files, root: string): Files {
  const { sources, workspaces } = prepareEditor(files, root);
  return workspaces.length ? { ...sources, [manifest]: files[manifest], [rootLock]: files[rootLock] } : sources;
}
