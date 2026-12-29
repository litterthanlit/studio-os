import { isDeepStrictEqual } from "node:util";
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
function declared(files: Files, locked: unknown) {
  const list = workspaceList.safeParse(readJson(files[manifest])?.workspaces);
  const pinned = workspaceList.safeParse((locked as { workspaces?: unknown } | undefined)?.workspaces);
  if (!list.success || !pinned.success || !isDeepStrictEqual(list.data, pinned.data)) throw invalidLink();
  const patterns = list.data.map(path => {
    const pattern = path.replace(/^\.\//, "").replace(/\/$/, "");
    const segments = pattern.split("/");
    if (!clean(pattern) || !segments.every(s => s === "*" || /^[\w@-][\w@.-]*$/.test(s))) throw invalidLink();
    return segments;
  });
  return (path: string) => {
    const parts = path.split("/");
    return clean(path) && parts.every(s => /^[\w@-][\w@.-]*$/.test(s)) &&
      patterns.some(p => p.length === parts.length && p.every((s, i) => s === "*" || s === parts[i]));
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

function workspace(files: Files, root: string, framework: string) {
  const lock = workspaceLock.safeParse(readJson(files[rootLock]));
  if (!lock.success || Object.keys(lock.data.packages).length > 4096) throw publicOnly();
  const { packages } = lock.data;
  const member = declared(files, packages[""]);
  const selected = new Set([root]);
  const external = new Set<string>();
  const entries: Metadata = {};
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
    .map(p => p.slice(0, -"/package.json".length)).filter(p => !selected.has(p) && member(p)));
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) => {
    if (!clean(path)) return false;
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at);
      if (excluded.has(dir)) return false;
      if (selected.has(dir)) return true;
    }
    return false;
  }));
  const fingerprint = workspaces.map(dir => Buffer.from(files[dir + "/" + manifest]).toString("base64"));
  return { metadata, workspaces, sources, fingerprint };
}

function standalone(files: Files, root: string) {
  const prefix = root ? root + "/" : "";
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(prefix) && clean(path)));
  if (readJson(sources[prefix + manifest])?.workspaces)
    throw new CloudError("Select the app folder inside this workspace.", 422);
  const { pkg, lock, plan } = prepare(sources, root);
  if (!lock.packages["node_modules/react"] || !lock.packages["node_modules/react-dom"])
    throw new CloudError("Choose a React app with Vite or Next.js in its npm lockfile.", 422);
  const metadata: Metadata = { [prefix + manifest]: pkg, [prefix + rootLock]: lock };
  return { metadata, workspaces: [] as string[], sources, fingerprint: plan.digest };
}

/** Shared by catalog, initial build, reopen and Keep. Only metadata goes into
 * the online install. Only sources may cross the offline upload boundary. */
export function prepareEditor(files: Files, root: string) {
  if (root && !clean(root)) throw new CloudError("Choose a valid app root.");
  const prefix = root ? root + "/" : "";
  const { pkg, dependency } = appPackage(files[prefix + manifest]);
  const { metadata, workspaces, sources, fingerprint } = root && !files[prefix + rootLock]
    ? workspace(files, root, dependency)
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
