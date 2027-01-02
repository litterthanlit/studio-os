// Chooses which of the lockfile's packages one page needs, from the code alone. The lock has already been validated
// in full, so this can only leave something out. Whatever it can't follow, it answers with every package.
import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import { resolver, type Sources } from "../../editor/source/places";
import type { prepareEditor } from "./editor-plan";
import { npmEntry } from "./plan";
import type { z } from "zod";

type Plan = Pick<ReturnType<typeof prepareEditor>, "prefix" | "framework" | "sources" | "workspaces" | "metadata" | "generators">;
type Entry = z.infer<typeof npmEntry>;
type Locked = Record<string, Entry | { link: true; resolved: string }>;
type Package = { path: string; url: string; integrity: string } & Pick<Entry, "os" | "cpu" | "libc" | "optional">;
/** What packages.mjs reads. A link points at a folder, both from the folder that gets node_modules. */
export type PackageList = { packages: Package[]; links: [path: string, target: string][] };
export type Chosen = { list: PackageList; /** Installed paths that were left out, from the app's own folder. */ left: string[] };

const isLink = (it: Locked[string]): it is { link: true; resolved: string } => it.link === true;

export function packageList(locked: Locked, keep: (path: string) => boolean = () => true): PackageList {
  const packages: Package[] = [], links: PackageList["links"] = [];
  for (const [path, it] of Object.entries(locked)) {
    if (!/(?:^|\/)node_modules\//.test(path)) continue;
    if (isLink(it)) links.push([path, it.resolved]);
    // A bundled package arrives inside the one that holds it.
    else if (!it.inBundle && keep(path)) packages.push({ path, url: it.resolved!, integrity: it.integrity!, os: it.os, cpu: it.cpu, libc: it.libc, optional: it.optional || it.devOptional });
  }
  return { packages, links };
}

const TEXT = /\.(?:[cm]?[jt]sx?|json|css)$/;
/** Languages a package compiles, which can name more packages in their own way. */
const OTHER = /\.(?:s[ac]ss|less|styl|mdx?|vue|svelte)$/;
const CODE = /\.[cm]?[jt]sx?$/;
const ASIDE = /\.(?:test|spec|stories|d)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|__mocks__)\//;
/** Files Next.js puts around a page without the page importing them. */
const FRAME = /^(?:src\/)?(?:app\/(?:.*\/)?(?:layout|template)|pages\/_app)\.[jt]sx?$/;
const STYLES = /(?:^|\/)(?:postcss|tailwind)\.config\.[cm]?[jt]s$/;
const STYLING = /^(?:postcss|tailwind)\.config\.[cm]?[jt]s$/;
/** The builder looks for these by name, whether or not the page mentions them. */
const ALWAYS = /^(?:react|react-dom|next|postcss|autoprefixer|tailwindcss|@tailwindcss\/.+|@fontsource(?:-variable)?\/.+)$/;
/** Next.js's own compiler and image server. The page is built by Vite and never runs them. */
const COMPILER = /^(?:@next\/swc-.+|sharp|@img\/.+)$/;
const packageOf = (id: string) => id.split("/").slice(0, id[0] === "@" ? 2 : 1).join("/");

class Unknown extends Error {}

/** The names a file imports. `computed` runs for one that is put together while the code runs. */
export function importsOf(file: string, code: string, computed = (): void => { throw new Unknown(); }): string[] {
  const found: string[] = [];
  const text = (it: Node | null | undefined) => it?.type === "StringLiteral" ? it.value
    : it?.type === "TemplateLiteral" && !it.expressions.length ? it.quasis[0].value.cooked ?? undefined : undefined;
  const isRequire = (it: Node): boolean => it.type === "Identifier" ? it.name === "require"
    : it.type === "MemberExpression" && (isRequire(it.object) || isRequire(it.property));
  const visit = (it: Node) => {
    if ((it.type === "ImportDeclaration" || it.type === "ExportNamedDeclaration" || it.type === "ExportAllDeclaration") && it.source) {
      if (("importKind" in it && it.importKind === "type") || ("exportKind" in it && it.exportKind === "type")) return;
      found.push(it.source.value);
    }
    const asked = it.type === "ImportExpression" ? it.source
      : it.type === "TSExternalModuleReference" ? it.expression
      : it.type === "CallExpression" && (it.callee.type === "Import" || isRequire(it.callee)) ? it.arguments[0] : undefined;
    if (asked) {
      const id = text(asked);
      if (id === undefined) computed();
      else found.push(id);
    }
    for (const value of Object.values(it)) for (const child of Array.isArray(value) ? value : [value])
      if (child && typeof child.type === "string") visit(child);
  };
  for (const [, id] of code.matchAll(/@jsxImportSource\s+([\w@/.-]+)/g)) found.push(id);
  visit(parse(code, { sourceType: "unambiguous", plugins: /\.[cm]?ts$/.test(file) ? ["typescript"] : ["typescript", "jsx"] }).program);
  return found;
}

/** The app's packages a page is built from: what its code and its layouts import, and everything those packages need. */
function needed(plan: Plan, file: string, locked: Locked): Set<string> {
  const { sources, workspaces } = plan;
  const home = plan.prefix.slice(0, -1), root = workspaces.length ? home : "";
  const folders = workspaces.length ? workspaces : [home];
  const texts = new Map(folders.map(folder => {
    const under = folder ? folder + "/" : "", files: Sources = {};
    for (const [path, bytes] of Object.entries(sources))
      if (path.startsWith(under)) files[path.slice(under.length)] = TEXT.test(path) ? Buffer.from(bytes).toString() : "";
    return [folder, { files, resolve: resolver(files) }];
  }));
  // Two packages can hold the same path, so everything is kept as [package folder, path in it].
  const seen = new Set<string>(), queue: [folder: string, file: string][] = [];
  const open = (folder: string, path: string) => {
    if (seen.has(folder + ":" + path)) return;
    seen.add(folder + ":" + path);
    queue.push([folder, path]);
  };
  const roots = new Map<string, Set<string>>(folders.map(folder => [folder, new Set<string>()]));

  const find = (from: string, id: string): string | undefined => {
    for (;;) {
      const path = (from ? from + "/" : "") + "node_modules/" + id;
      if (Object.hasOwn(locked, path)) return path;
      if (!from) return;
      const at = from.lastIndexOf("/node_modules/");
      from = at < 0 ? "" : from.slice(0, at);
    }
  };
  /** A folder's place in the lock. Without workspaces, the app is the lock's root. */
  const placeOf = (folder: string) => workspaces.length ? folder : root;
  const openAll = (folder: string) => {
    for (const path of Object.keys(texts.get(folder)!.files))
      if ((CODE.test(path) || path.endsWith(".css")) && !ASIDE.test(path) && (STYLES.test(path) || !/\.config\.[cm]?[jt]s$/.test(path))) open(folder, path);
  };
  const ask = (folder: string, from: string, id: string, style = false) => {
    id = id.replace(/[?#].*$/, "");
    if (!id || isBuiltin(id) || /^(?:https?:|data:|\/\/)/.test(id)) return;
    if (OTHER.test(id)) throw new Unknown();
    const { files, resolve } = texts.get(folder)!;
    if (style || id.startsWith(".") || id.startsWith("/")) {
      const near = posix.join(id.startsWith("/") ? "" : posix.dirname(from), id);
      const path = [near, near + ".css"].find(it => Object.hasOwn(files, it) && it.endsWith(".css"));
      if (path) return open(folder, path);
    }
    const own = resolve(from, id);
    if (own) return open(folder, own);
    // An image, a font or a missing file. The build says so if it matters.
    if (id.startsWith(".") || id.startsWith("/")) return;
    const name = packageOf(id), path = find(placeOf(folder), name);
    if (!path) throw new Unknown();
    const it = locked[path];
    if (!isLink(it)) return void roots.get(folder)!.add(name);
    if (!texts.has(it.resolved)) throw new Unknown();
    openAll(it.resolved);
  };

  open(home, file);
  const app = texts.get(home)!;
  for (const path of Object.keys(app.files)) if (FRAME.test(path) || STYLING.test(path)) open(home, path);
  for (const [folder, { files }] of texts) {
    // A config can name a package in any string, and a missing one is not always an error.
    for (const path of Object.keys(files)) if (STYLING.test(path)) for (const [, id] of files[path].matchAll(/["'`]((?:@[\w-][\w.-]*\/)?[\w-][\w.-]*)(?:\/[\w./-]+)?["'`]/g))
      if (find(placeOf(folder), id)) roots.get(folder)!.add(id);
    for (const path of ["tsconfig.json", "jsconfig.json"]) if (files[path]) {
      for (const [, id] of files[path].matchAll(/"jsxImportSource"\s*:\s*"([^"]+)"/g)) ask(folder, path, id);
      if (/"extends"/.test(files[path])) for (const [, id] of files[path].matchAll(/"((?:@[\w-][\w.-]*\/)?[\w-][\w.-]*)[^"]*"/g)) if (find(placeOf(folder), id)) roots.get(folder)!.add(id);
    }
  }
  if (/"postcss"\s*:\s*\{/.test(app.files["package.json"] ?? "")) throw new Unknown();

  for (const [folder, path] of queue) {
    const { files } = texts.get(folder)!;
    const code = files[path];
    if (code === undefined) continue;
    if (path.endsWith(".css")) {
      // Tailwind can read class names out of a package, and only the full install is sure to have it.
      if (/@source\b[^;]*(?:node_modules|\.\.)/.test(code)) throw new Unknown();
      for (const [, id] of code.matchAll(/@(?:import|plugin|config|reference)\s+(?:url\(\s*)?["']?([^"'\s;)]+)/g)) ask(folder, path, id, true);
      for (const [, id] of code.matchAll(/\bcomposes\s*:[^;]*\bfrom\s+["']([^"']+)["']/g)) ask(folder, path, id, true);
      for (const [, id] of code.matchAll(/\burl\(\s*["']?~?((?:@[\w-][\w.-]*\/)?[\w-][\w.-]*)\//g)) if (find(placeOf(folder), id)) roots.get(folder)!.add(id);
    } else if (CODE.test(path)) {
      if (code.includes("node_modules")) throw new Unknown();
      for (const id of importsOf(path, code)) ask(folder, path, id);
    }
  }

  const kept = new Set<string>();
  const take = (from: string, id: string) => {
    const path = find(from, id);
    if (path && !kept.has(path) && !isLink(locked[path])) kept.add(path);
  };
  for (const path of Object.keys(locked)) {
    const id = /^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)?.[1];
    // Only the copies the app itself would find.
    if (id && ALWAYS.test(id)) for (const folder of folders) take(placeOf(folder), id);
  }
  for (const [folder, names] of roots) for (const id of names) take(placeOf(folder), id);
  for (const path of kept) {
    const it = locked[path] as Entry;
    const next = path.endsWith("node_modules/next");
    for (const id of Object.keys({ ...it.dependencies, ...it.optionalDependencies, ...it.peerDependencies })) {
      // Next.js lists test and style tools it only uses when the app asks for them.
      if (COMPILER.test(id) || (next && it.peerDependenciesMeta?.[id]?.optional)) continue;
      take(path, id);
    }
  }
  return kept;
}

/** The packages to install for one page of a Next.js app, or all of them when the page can't be followed.
 * Nothing when only npm will do: preparation scripts and a Vite config run the app's own tools, which can look for anything. */
export function choosePackages(plan: Plan, file: string): Chosen | undefined {
  if (plan.framework !== "next" || plan.generators.length) return;
  const lock = plan.metadata[(plan.workspaces.length ? "" : plan.prefix) + "package-lock.json"] as { packages: Locked };
  const locked = lock.packages;
  const every = { list: packageList(locked), left: [] };
  let kept: Set<string>;
  try {
    kept = needed(plan, file, locked);
  } catch {
    // Code that can't be read or followed. Every package is always a right answer.
    return every;
  }
  const list = packageList(locked, path => kept.has(path));
  const have = new Set(list.packages.map(({ path }) => path));
  const home = plan.workspaces.length ? plan.prefix.slice(0, -1) : "";
  return { list, left: every.list.packages.flatMap(({ path }) => have.has(path) ? [] : [posix.relative(home, path)]) };
}
