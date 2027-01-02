// What a project's lockfile has installed, and the part of it one app needs. Every version is exact and every download
// is named by Studio and checked when the lockfile has a checksum, so an installer has no range, override or peer dependency left to settle.
import { z } from "zod";
import { CloudError } from "../edits";
import { packageName, validPath } from "./plan";
import { refusals } from "./refusals";

const wanted = z.record(z.string(), z.string()).optional();
const platforms = z.union([z.string().transform(it => [it]), z.array(z.string())]).optional();
/** One place in the `packages` map of an npm lockfile, or a package.json. Only these fields are ever read. */
const entry = z.object({
  name: z.string().optional(), version: z.string().optional(), resolved: z.string().optional(), integrity: z.string().optional(),
  link: z.boolean().optional(), inBundle: z.boolean().optional(),
  bundleDependencies: z.union([z.boolean(), z.array(z.string())]).optional(),
  dependencies: wanted, devDependencies: wanted, optionalDependencies: wanted, peerDependencies: wanted,
  peerDependenciesMeta: z.record(z.string(), z.object({ optional: z.boolean().optional() })).optional(),
  os: platforms, cpu: platforms, libc: platforms,
  yarnChecksum: z.string().optional(),
});
type Entry = z.infer<typeof entry>;
export type Manifest = Pick<Entry, "name" | "version" | "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies" | "peerDependenciesMeta">;

/** Where every package sits, in npm's own notation: `node_modules/a/node_modules/b`, or the folder of a linked package. */
export type Tree = Record<string, unknown>;

/** A package from the public registry. One that arrives inside another package has no download of its own. */
export type Installed = Pick<Entry, "os" | "cpu" | "libc"> & { name: string; version: string; url?: string; integrity?: string; bundles?: string[]; optional?: boolean;
  /** Yarn 4's checksum of its own zip. Empty when Yarn has none. yarn-packages.mjs checks it before the install. */ yarnChecksum?: string };
/** Why Studio can't install a package: the lockfile doesn't have it or has it for an older request, it isn't public,
 * it has no checksum, or it is a folder of the repository that the workspaces don't name. */
export type Why = "missing" | "outdated" | "private" | "unchecked" | "folder";
export type Gap = { name: string; why: Why; /** The folder or package that asks for it. */ by: string };
type Use = { path: string; optional: boolean; /** An optional peer, which the package only uses when the app does. */ extra?: boolean };
export type Layout = {
  /** The app's folder first, then the folders of the repository it links. "" is where the lockfile is. */
  folders: string[];
  packages: Map<string, Installed>;
  /** Places that are a folder of the repository. */
  links: Map<string, string>;
  /** What each folder and package asks for, by name. */
  uses: Map<string, Map<string, Use>>;
  gaps: Gap[];
};

export const readEntry = (value: unknown) => entry.safeParse(value).data;

/** The installation that Node finds from a folder or a package, with a copy of its own before a shared one. */
export function nearest(tree: Tree, from: string, name: string) {
  for (;;) {
    const path = (from ? from + "/" : "") + "node_modules/" + name;
    if (Object.hasOwn(tree, path)) return path;
    if (!from) return;
    const at = from.lastIndexOf("/node_modules/");
    from = at < 0 ? "" : from.slice(0, at);
  }
}

const nameAt = (path: string) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
const holderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/node_modules/")));

/** The public registry and the mirrors that Yarn and others write into a lockfile. */
const PUBLIC = /^https?:\/\/(?:registry\.npmjs\.org|registry\.yarnpkg\.com|registry\.npmmirror\.com|cdn\.npmmirror\.com|registry\.npm\.taobao\.org)\//;
export const publicRegistry = (url: string) => PUBLIC.test(url);
const VERSION = /^\d+\.\d+\.\d+[\w.+-]*$/;

/** The address is always made from the name and version. A lockfile can't send Studio anywhere else. */
function download(it: Entry, installed: string, checked: boolean): Installed | Why {
  // An alias sits under the name the code uses, and is published under its own.
  const name = it.name ?? installed;
  if (!packageName.test(name) || !it.version || !VERSION.test(it.version) || (it.resolved !== undefined && !PUBLIC.test(it.resolved))) return "private";
  const hashes = it.integrity?.split(/\s+/) ?? [];
  // Old packages can have nothing better than SHA-1.
  const integrity = hashes.find(hash => /^sha512-[A-Za-z0-9+/]{86}==$/.test(hash)) ?? hashes.find(hash => /^sha1-[A-Za-z0-9+/]{27}=$/.test(hash));
  if (checked ? !integrity : it.yarnChecksum && !/^10(?:c\d)?\/[a-f0-9]{128}$/.test(it.yarnChecksum)) return "unchecked";
  const { os, cpu, libc, bundleDependencies } = it;
  return { name, version: it.version, integrity, os, cpu, libc, ...(!checked && { yarnChecksum: it.yarnChecksum ?? "" }),
    url: "https://registry.npmjs.org/" + name + "/-/" + name.split("/").at(-1) + "-" + it.version + ".tgz",
    ...(Array.isArray(bundleDependencies) && { bundles: bundleDependencies.filter(id => packageName.test(id)) }) };
}

/** What a folder asks for by itself. An optional dependency wins over a plain one. */
export const rangesOf = (it: Manifest): Record<string, string> => ({ ...it.devDependencies, ...it.dependencies, ...it.optionalDependencies });

/** By name, whether doing without it is fine. npm lists an optional package among the required ones too. */
function asks(it: Manifest, dev: boolean) {
  const found = new Map<string, { optional: boolean; peer: boolean }>();
  for (const name of Object.keys({ ...it.dependencies, ...(dev && it.devDependencies) })) found.set(name, { optional: false, peer: false });
  for (const name of Object.keys(it.peerDependencies ?? {}))
    if (!found.has(name)) found.set(name, { optional: !!it.peerDependenciesMeta?.[name]?.optional, peer: true });
  for (const name of Object.keys(it.optionalDependencies ?? {})) found.set(name, { optional: true, peer: false });
  return found;
}

/** The name of the folder that a dependency means: `workspace:@shop/ui@*` can go by another one. Any name when it gives a path. */
function folderName(it: Manifest, name: string) {
  const range = { ...it.peerDependencies, ...rangesOf(it) }[name] ?? "";
  return /^workspace:\.{1,2}(?:\/|$)/.test(range) ? undefined : /^workspace:((?:@[^/@]+\/)?[^/@]+)@/.exec(range)?.[1] ?? name;
}

const MOST_PACKAGES = 8000, MOST_FOLDERS = 128;
const tooManyPackages = () => new CloudError(refusals.tooManyPackages, 413);

/** Follows what the app asks for. Only the app and the folders it links can bring in another folder of the repository:
 * a package from the registry, or a link that nothing declares, never adds a file to what leaves it. */
export function layOut(tree: Tree, home: string, folder: {
  /** The folder's own package.json, or nothing when this app may not use the folder, or it has another name. */
  manifest(path: string, name?: string): Manifest | undefined;
  /** Names its files mention. They count when they are installed, as they do for the app itself. */
  mentions?(path: string): Iterable<string>;
  /** What is wrong when the folder asked for something else, or not for this, at the time the lockfile was written. */
  changed?(path: string, name: string, range: string): Why | undefined;
  /** Whether this kind of lockfile has checksums of the public downloads. Yarn 4's are of something else. */
  checked: boolean;
}): Layout {
  const packages = new Map<string, Installed>(), links = new Map<string, string>();
  const uses = new Map<string, Map<string, Use>>(), gaps: Gap[] = [];
  const folders = new Map([[home, folder.manifest(home) ?? {}]]);
  const entries = new Map<string, Entry | undefined>();
  const at = (path: string) => {
    if (!entries.has(path)) entries.set(path, readEntry(tree[path]));
    return entries.get(path);
  };
  /** The package whose own download holds a bundled one. */
  const bundler = (path: string) => {
    for (let up = holderOf(path); up; up = holderOf(up)) {
      const it = at(up);
      if (!it?.inBundle) return !!it?.bundleDependencies && packages.has(up);
    }
    return false;
  };

  const place = (path: string, from: string): Why | undefined => {
    const it = at(path), name = nameAt(path);
    if (tree[path] === null) return "missing";
    if (!it) return "private";
    if (it.link) {
      if (links.has(path)) return;
      if (!folders.has(from) || !it.resolved) return "folder";
      const manifest = folders.get(it.resolved) ?? folder.manifest(it.resolved, folderName(folders.get(from)!, name));
      if (!manifest) return "folder";
      links.set(path, it.resolved);
      folders.set(it.resolved, manifest);
      if (folders.size > MOST_FOLDERS) throw tooManyPackages();
      return;
    }
    if (packages.has(path)) return;
    const found = !packageName.test(name) ? "private"
      : it.inBundle ? bundler(path) && it.version && VERSION.test(it.version) ? { name: it.name ?? name, version: it.version } : "unchecked"
      : download(it, name, folder.checked);
    if (typeof found === "string") return found;
    packages.set(path, found);
    if (packages.size > MOST_PACKAGES) throw tooManyPackages();
  };

  const follow = (from: string, wants: Map<string, { optional: boolean; peer: boolean }>, declared: boolean) => {
    const own = uses.get(from) ?? uses.set(from, new Map()).get(from)!;
    for (const [name, { optional, peer }] of wants) {
      if (own.has(name)) continue;
      const path = nearest(tree, from, name);
      const range = folders.has(from) ? rangesOf(folders.get(from)!)[name] : undefined;
      const changed = declared && range !== undefined && folder.changed?.(from, name, range);
      if (changed) {
        gaps.push({ name, why: changed, by: from });
        continue;
      }
      const why = path ? place(path, from) : "missing";
      if (!why) own.set(name, { path: path!, optional, ...(peer && optional && { extra: true }) });
      // npm can be told to ignore a missing peer, so the lockfile is right to go without it.
      else if (declared && !optional && !(peer && why === "missing")) gaps.push({ name, why, by: from });
    }
  };
  for (const [path, manifest] of folders) {
    follow(path, asks(manifest, path === home), true);
    if (!folder.mentions) continue;
    const names = [...folder.mentions(path)].filter(name => packageName.test(name) && name !== manifest.name).sort();
    const dev = new Map(names.filter(name => Object.hasOwn(manifest.devDependencies ?? {}, name)).map(name => [name, { optional: false, peer: false }]));
    follow(path, dev, true);
    // What another folder's packages happen to put within reach. Never another folder.
    follow(path, new Map(names.filter(name => { const to = nearest(tree, path, name); return to && !at(to)?.link; })
      .map(name => [name, { optional: true, peer: false }])), false);
  }
  for (const path of packages.keys()) follow(path, asks(at(path)!, false), true);

  // A package for another platform can only be passed over when nothing needs it.
  const firm = new Set<string>(folders.keys());
  for (const path of firm) for (const { path: to, optional } of uses.get(path)?.values() ?? []) if (!optional) firm.add(to);
  for (const [path, it] of packages) if (!firm.has(path)) it.optional = true;
  return { folders: [...folders.keys()], packages, links, uses, gaps };
}

/** The package.json and package-lock.json files npm needs to put the same packages in the same places. */
export function npmFiles({ folders, packages, links, uses }: Layout, prefix: string, names: Map<string, string>) {
  const exact = (name: string, path: string) => {
    const it = packages.get(path);
    return !it ? "*" : it.name === name ? it.version : "npm:" + it.name + "@" + it.version;
  };
  const asksOf = (path: string) => {
    const kinds: Record<"dependencies" | "optionalDependencies", Record<string, string>> = { dependencies: {}, optionalDependencies: {} };
    for (const [name, { path: to, optional }] of uses.get(path) ?? []) kinds[optional ? "optionalDependencies" : "dependencies"][name] = exact(name, to);
    const extras = [...uses.get(path) ?? []].filter(([, it]) => it.extra).map(([name]) => [name, { optional: true }]);
    return { ...Object.fromEntries(Object.entries(kinds).filter(([, it]) => Object.keys(it).length)),
      ...(extras.length && { peerDependenciesMeta: Object.fromEntries(extras) }) };
  };
  const members = folders.filter(Boolean);
  const root = { private: true, ...(members.length && { workspaces: members }), ...(uses.has("") && asksOf("")) };
  const files: Record<string, object> = {}, locked: Record<string, object> = { "": root };
  members.forEach((path, i) => {
    // npm links every folder under its own name. Another folder or a public package can have that name already.
    const own = names.get(path)!, at = "node_modules/" + own;
    const name = packages.has(at) || (links.get(at) ?? path) !== path || Object.hasOwn(locked, at) ? "studio-folder-" + i : own;
    files[path + "/package.json"] = locked[path] = { name, ...asksOf(path) };
    locked["node_modules/" + name] = { link: true, resolved: path };
  });
  for (const [path, resolved] of links) locked[path] = { link: true, resolved };
  for (const [path, { name, version, url, integrity, bundles, os, cpu, libc, optional }] of packages) locked[path] = {
    ...(name !== nameAt(path) && { name }), version, ...(url ? { resolved: url, integrity } : { inBundle: true }),
    ...asksOf(path), ...(bundles && { bundleDependencies: bundles }), os, cpu, libc, ...(optional && { optional }),
  };
  files[prefix + "package.json"] = root;
  files[prefix + "package-lock.json"] = { lockfileVersion: 3, packages: locked };
  return files;
}

/** `*` and `?` inside one folder name. It only ever goes back to the last star, so no pattern can stall it. */
function fits<T>(pattern: readonly T[], value: readonly T[], star: (it: T) => boolean, same: (pattern: T, value: T) => boolean) {
  let p = 0, v = 0, back = -1, from = 0;
  while (v < value.length) {
    if (p < pattern.length && star(pattern[p])) { back = p++; from = v; }
    else if (p < pattern.length && same(pattern[p], value[v])) { p++; v++; }
    else if (back >= 0) { p = back + 1; v = ++from; }
    else return false;
  }
  while (p < pattern.length && star(pattern[p])) p++;
  return p === pattern.length;
}
const inName = (pattern: string, name: string) => fits([...pattern], [...name], it => it === "*", (a, b) => a === "?" || a === b);

/** `packages/{ui,words}` is two patterns. Past the limit there are none, because a pattern that is left out could be one
 * that keeps a folder away. */
function alternatives(list: string[], limit = 1000) {
  const out: string[] = [], left = [...list].reverse();
  for (let it = left.pop(); it !== undefined; it = left.pop()) {
    const found = [...it.matchAll(/\{([^{}]*)\}/g)].find(group => group[1].includes(","));
    if (!found) out.push(it);
    else for (const part of found[1].split(",").reverse()) left.push(it.slice(0, found.index) + part + it.slice(found.index + found[0].length));
    if (out.length + left.length > limit) return [];
  }
  return out;
}

/** Reads the folders a repository declares as its workspaces, such as `apps/*`, `packages/**` and `!packages/old`. */
function patterns(list: string[]) {
  const all = alternatives(list).map(it => {
    const out = it.startsWith("!"), pattern = it.slice(Number(out)).replace(/^\.?\//, "").replace(/\/+$/, "");
    return { out, parts: pattern.split("/"), valid: validPath(pattern) };
  });
  return {
    // `!packages/[ab]` keeps folders away in a way this can't read, so it can't tell which ones are left.
    unclear: all.some(({ out, parts, valid }) => out && (!valid || /[[({]/.test(parts.join("/")))),
    named: (path: string) => all.filter(it => it.valid && fits(it.parts, path.split("/"), part => part === "**", inName)),
  };
}

export function workspaces(list: string[]) {
  const { unclear, named } = patterns(list);
  return (path: string) => {
    const found = unclear ? [] : named(path);
    // Keeping a folder away counts wherever it stands in the list, as it does for pnpm.
    return !!found.length && !found.some(it => it.out);
  };
}

/** Whether the repository says that a folder is none of its workspaces. It may be, when that can't be read. */
export function keptAway(list: string[]) {
  const { unclear, named } = patterns(list);
  return (path: string) => unclear || named(path).some(it => it.out);
}
