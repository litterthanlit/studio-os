import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "@babel/parser";
import { z } from "zod";
import { likelySecretPath } from "../../repo/repo-file-filter";
import { CloudError, digest } from "../edits";
import { withoutSecrets } from "../secret-files";
import type { RenderInput } from "../types";
import { readApp } from "./app";
import { importsOf } from "./editor-packages";
import { editorStyles, viteConfig } from "./editor-styles";
import { appPackage, cannotRun, checkTarball, installArgs, lockProblem, npmEntry, packageName, preparation, prepare, readJson, supported, validPath } from "./plan";

type Files = RenderInput["files"];
type Entry = z.infer<typeof npmEntry>;
type Metadata = Record<string, object>;
const rootLock = "package-lock.json";
const manifest = "package.json";
const publicOnly = () => new CloudError("This app needs an up-to-date npm lockfile with only public packages. Run npm install, commit package-lock.json and re-sync.", 422);
const noReact = () => new CloudError("Choose a React app with Vite or Next.js in its npm lockfile.", 422);
const invalidLink = () => new CloudError("Studio couldn’t match this app to the workspaces in the top package.json and npm lockfile. Run npm install at the top of the repository, commit both files and re-sync.", 422);
const sensitiveManifest = (path: string) => new CloudError(
  "Studio left out " + path + " because it may contain credentials. Remove them and re-sync the project.", 422,
);
const clean = (path: string) => validPath(path) && !/(^|\/)(?:\.|node_modules(?:\/|$))/i.test(path) && !likelySecretPath(path);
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

function workspace(files: Files, root: string, needs: string[], list: string[], skipped: string[]) {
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
        if (resolved !== "node_modules/" + name || !member(to)) throw invalidLink();
        const file = to + "/" + manifest;
        if (skipped.includes(file)) throw sensitiveManifest(file);
        if (readJson(files[file])?.name !== name) throw invalidLink();
        selected.add(to);
      }
    }
  }

  for (const name of needs) {
    const key = installed(packages, root, name);
    if (!key || !external.has(key))
      throw needs.length > 1 ? noReact() : publicOnly();
  }
  const tool = installed(packages, root, needs[0])!;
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
  const excluded = new Set([...Object.keys(files), ...skipped].filter(p => p.endsWith("/package.json"))
    .map(p => p.slice(0, -"/package.json".length)).filter(p => !selected.has(p) && matches(p)));
  const inScope = (path: string) => {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = path.slice(0, at);
      if (excluded.has(dir)) return false;
      if (selected.has(dir)) return true;
    }
    return false;
  };
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) =>
    clean(path) && !path.endsWith("/" + rootLock) && inScope(path)));
  return { metadata, workspaces, sources, inScope, tool };
}

/** The declared packages when npm installs this folder from the lock at the top
 * of the repository, or null for an app that stands alone. */
function workspaceOf(files: Files, root: string) {
  const parsed = workspaceList.optional().safeParse(root ? readJson(files[manifest])?.workspaces : undefined);
  if (!parsed.success) throw invalidLink();
  return parsed.data && declared(parsed.data)(root) ? parsed.data : null;
}

/** Play takes the same files, dependencies and exclusions from a workspace as
 * the editor. It also runs apps without React. */
export function previewWorkspace(input: Files, root: string) {
  if (!root || !clean(root)) return null;
  const skipped: string[] = [];
  const files = withoutSecrets(input, skipped);
  const list = workspaceOf(files, root);
  if (!list) return null;
  for (const path of [rootLock, root + "/" + manifest]) if (skipped.includes(path)) throw sensitiveManifest(path);
  const app = appPackage(files[root + "/" + manifest]);
  const linked = workspace(files, root, [app.dependency], list, skipped);
  return { ...linked, app, omitted: skipped.filter(linked.inScope).sort() };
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
    // create-next-app ships tooling imports in eslint.config.mjs. Lint and
    // formatting configs stay in the snapshot but aren't part of the preview.
    if (/(?:^|\/)(?:eslint|prettier|stylelint|oxlint|oxfmt)\.config\.[cm]?[jt]s$/.test(file)) continue;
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
  const inScope = (path: string) => path.startsWith(prefix);
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) => inScope(path) && clean(path)));
  // Validate *every* original registry URL, integrity and dependency first.
  // Keep the original files for the offline build.
  const full = prepare(sources, root, true);
  if (!full.lock.packages["node_modules/react"] || !full.lock.packages["node_modules/react-dom"]) throw noReact();
  const { pkg, lock } = clientInstall(full, sources) ?? full;
  const metadata: Metadata = { [prefix + manifest]: pkg, [prefix + rootLock]: lock };
  return { metadata, workspaces: [] as string[], sources, inScope };
}

/** The folders of the repository under every name the code can use. One can be installed under a name that isn't its own. */
function foldersByName(metadata: Record<string, unknown>, workspaces: string[], sources: Files): [name: string, path: string][] {
  const links = z.object({ packages: z.record(z.string(), z.object({ link: z.boolean().optional(), resolved: z.string().optional() })) }).safeParse(metadata[rootLock]).data?.packages ?? {};
  return [...workspaces.map((path): [string, string] => [String(readJson(sources[path + "/" + manifest])?.name), path]),
    ...Object.entries(links).flatMap(([at, { link, resolved }]): [string, string][] => link && resolved ? [[at.slice(at.lastIndexOf("node_modules/") + 13), resolved]] : [])];
}

const ending = /\.[cm]?[jt]sx?$/;

/** What a script imports by name. One that doesn't parse here may still run there, so everything it quotes counts. */
function imported(path: string, code: string) {
  try { return importsOf(path, code, () => undefined); }
  catch { return Array.from(code.matchAll(/(?=(["'`])(.+?)\1)/g), ([, , id]) => id); }
}

/** The package.json that speaks for a file, which is the nearest one above it. */
function packageOf(sources: Files, path: string) {
  for (let home = posix.dirname(path); ; home = posix.dirname(home)) {
    const pkg = readJson(sources[posix.join(home, manifest)]);
    if (pkg || home === ".") return { home, pkg };
  }
}

/** What a name stands for in a package's own `imports` or `exports`. Each tool has its own conditions, so all of them count. */
function targets(map: object, name: string): string[] {
  const texts = (it: unknown): string[] => typeof it === "string" ? [it] : it && typeof it === "object" ? Object.values(it).flatMap(texts) : [];
  return Object.entries(map).flatMap(([key, to]) => {
    const [start, end] = key.split("*");
    if (end === undefined) return key === name ? texts(to) : [];
    if (name.length < start.length + end.length || !name.startsWith(start) || !name.endsWith(end)) return [];
    return texts(to).map(it => it.replaceAll("*", name.slice(start.length, name.length - end.length)));
  });
}

/** The owner's own code that the commands run: the preparation scripts, Vite's settings, and whatever those import.
 * A name can stand for several files, and each tool picks by its own rules. So every one of them counts. */
function scripts(sources: Files, prefix: string, framework: string, generators: string[], folders: [name: string, path: string][]) {
  const config = framework === "vite" ? viteConfig(sources, prefix) : undefined;
  const found = new Set([...generators.map(script => prefix + script), ...(config ? [config] : [])]);
  const code = Object.keys(sources).filter(path => ending.test(path));
  const named = new Map<string, string[]>();
  for (const path of code) {
    const name = path.replace(ending, "");
    named.set(name, [...named.get(name) ?? [], path]);
  }
  for (const path of found) {
    const { home, pkg } = packageOf(sources, path);
    const own = (id: string) => pkg?.exports && pkg.name && (id === pkg.name || id.startsWith(pkg.name + "/"));
    const mapped = (id: string) => {
      if (id.startsWith("#")) return targets(pkg?.imports ?? {}, id);
      const { exports } = pkg;
      return targets(Object.keys(exports).some(it => it.startsWith(".")) ? exports : { ".": exports }, "." + id.slice(pkg.name.length));
    };
    for (const id of imported(path, Buffer.from(sources[path]).toString())) {
      const names = id.startsWith("#") || own(id) ? mapped(id).map(it => [home, it]) : [[posix.dirname(path), id]];
      for (const [from, name] of names) {
        const meant = /^(?:@[^/]+\/)?[^/]+/.exec(name)?.[0];
        for (const at of name.startsWith(".") ? [posix.join(from, name)] : folders.filter(([it]) => it === meant).map(([, folder]) => folder)) {
          for (const it of [at, at.replace(ending, ""), at + "/index"]) named.get(it)?.forEach(file => found.add(file));
          // A package says itself which of its files it starts with.
          if (Object.hasOwn(sources, at + "/" + manifest)) for (const it of code) if (it.startsWith(at + "/")) found.add(it);
        }
      }
    }
  }
  return [...found].sort();
}

/** The app as npm installs it, or as pnpm, Yarn or Bun does when npm has no lockfile for it. */
function installation(files: Files, root: string, skipped: string[]) {
  const prefix = root ? root + "/" : "";
  const byNpm = files[prefix + rootLock] || (files[rootLock] && workspaceOf(files, root));
  const other = byNpm ? undefined : readApp(files, root, skipped);
  if (!other && readJson(files[prefix + manifest])?.workspaces)
    throw new CloudError("Select the app folder inside this workspace.", 422);
  const { pkg, dependency, skipped: left } = appPackage(files[prefix + manifest], { ranges: !other, editor: true });
  if (other) {
    if (![dependency, "react", "react-dom"].every(other.has)) throw noReact();
    return { ...other, pkg, dependency, left };
  }
  // npm ignores a leftover app lock when this folder is a root workspace.
  // An independent app elsewhere in the same repository still uses its own.
  const linked = workspaceOf(files, root);
  const lock = linked ? rootLock : prefix + rootLock;
  if (skipped.includes(lock)) throw sensitiveManifest(lock);
  if (!files[rootLock] && !files[prefix + rootLock]) throw cannotRun(lockProblem());
  if (root && !linked && !files[prefix + rootLock]) throw invalidLink();
  const { metadata, workspaces, sources, inScope } = linked
    ? workspace(files, root, [dependency, "react", "react-dom"], linked, skipped)
    : standalone(files, root);
  return { metadata, workspaces, sources, inScope, pkg, dependency, left, lock, linked: !!linked, yarn: undefined,
    beside: linked ? [manifest, rootLock] : [] };
}

/** Shared by catalog, initial build, reopen and Keep. Only metadata goes into
 * the online install. Only sources may cross the offline upload boundary. */
export function prepareEditor(input: Files, root: string, excluded: string[] = []) {
  if (root && !clean(root)) throw new CloudError("Choose a valid app root.");
  const prefix = root ? root + "/" : "";
  const skipped = [...excluded];
  const files = withoutSecrets(input, skipped);
  // A missing root manifest could turn a workspace into a standalone app.
  for (const path of [manifest, prefix + manifest]) if (skipped.includes(path)) throw sensitiveManifest(path);
  const { metadata, workspaces, sources, inScope, pkg, dependency, left, lock, linked, yarn, beside } = installation(files, root, skipped);
  const generators = preparation(pkg.scripts, sources, prefix);
  // A nested app with its own lock may read individual styles before the
  // build. Keep npm workspace access bound to declared packages.
  const styles = root && !linked ? editorStyles(files, root, dependency, generators, skipped) : undefined;
  const sharedFiles = styles?.included ?? [];
  for (const path of sharedFiles) sources[path] = files[path];
  const omitted = [...new Set(skipped.filter(path => validPath(path) && (inScope(path) || styles?.requested.has(path))))].sort();
  if (Buffer.byteLength(JSON.stringify(omitted)) > 1_000_000)
    throw new CloudError("Too many possible secret files to list. Choose a smaller app root before building.", 413);
  const npm = "npm " + installArgs.join(" ");
  const install = dependency !== "next" || generators.length ? npm
    : "Studio unpacks the public packages this page needs from your lockfile, checks each one and runs no install scripts.\nIf that can’t work: " + npm;
  // What the owner says yes to: the commands, the code they run, and the folders and files that come along.
  // Other commits don't change it, not even one to Tailwind's or PostCSS's settings. No package runs its own scripts, and the build has no network.
  const commands = digest([dependency, installArgs, generators, [...workspaces].sort(), sharedFiles, scripts(sources, prefix, dependency, generators, foldersByName(metadata, workspaces, sources))
    .map(path => [path, createHash("sha256").update(sources[path]).digest("hex")])]);
  return { kind: "component" as const, route: "/", prefix, framework: dependency, sources, workspaces, sharedFiles, omitted,
    metadata, generators, /** What the dev script also does, and Studio doesn't. */ skipped: left, install, commands, lock, yarn, beside };
}

/** Keep the root manifests on the server for revalidation, never in the
 * workspace source upload. The catalog and build must see the same scope. */
export function editorInput(files: Files, root: string, omitted: string[]) {
  const plan = prepareEditor(files, root, omitted);
  const snapshot = { ...plan.sources };
  for (const path of plan.beside) if (files[path]) snapshot[path] = files[path];
  return { files: snapshot, plan };
}

/** GitHub's archive can arrive in any order. Report only scoped omissions. */
export function editorSnapshot(files: Files, root: string, omitted: string[] = []): Files {
  const snapshot = editorInput(files, root, omitted);
  omitted.splice(0, omitted.length, ...snapshot.plan.omitted);
  return snapshot.files;
}
