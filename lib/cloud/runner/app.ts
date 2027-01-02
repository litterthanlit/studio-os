// One app of a repository that pnpm, Yarn or Bun installs: the folder someone chose, the folders it links,
// and the packages its lockfile gives it. Nothing else is read, and nothing else leaves the server.
import { posix } from "node:path";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";
import { keptAway, layOut, nearest, npmFiles, readEntry, workspaces, type Gap, type Layout, type Manifest } from "./locked";
import { findLock, readLock } from "./locks";
import { cannotRun, packageName, readJson, validPath } from "./plan";
import { refusals } from "./refusals";

type Files = RenderInput["files"];
const manifestName = "package.json";

/** A folder that may leave the server. The files in it are still checked one by one. */
const folderPath = (path: string) => validPath(path) && !/(^|\/)(?:\.|node_modules(?:\/|$))/i.test(path);

const TEXT = /\.(?:[cm]?[jt]sx?|json|s?css|mdx?)$/;
/** The packages a folder's files could be asking for: every quoted name. Few of them are packages. */
function mentions(files: Files, folder: string) {
  const under = folder ? folder + "/" : "", found = new Set<string>();
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.startsWith(under) || !TEXT.test(path) || path === under + manifestName || bytes.length > 400_000) continue;
    for (const [, name] of Buffer.from(bytes).toString().matchAll(/["'`]((?:@[\w-][\w.-]*\/)?[\w-][\w.-]*)(?=["'`/])/g)) found.add(name);
  }
  return found;
}

/** A package that Yarn 4 has no checksum for is only known by its name, and a company can have a private package of that name.
 * It is the public one when a package with a checksum asks for it, because that one is what the public registry has.
 * A rule of the repository can change what such a package asks for, so what a rule brings in doesn't count. */
function unvouched({ packages, uses }: Layout, brought?: Set<string>): Gap[] {
  const vouched = new Set<string>();
  for (const [path, it] of packages) if (it.yarnChecksum) for (const { path: to } of uses.get(path)?.values() ?? []) vouched.add(to);
  return [...packages].filter(([path, it]) => it.url && !it.yarnChecksum && (!vouched.has(path) || brought?.has(it.name))).map(([by, { name }]) => ({ name, why: "unchecked", by }));
}

/** Nothing when npm installs the app, or when nobody can tell what does. */
export function readApp(files: Files, root: string, skipped: string[]) {
  const lock = findLock(files, root);
  if (!lock) return;
  const { base, declared, tool, file } = lock;
  const sensitive = lock.beside.find(path => skipped.includes(path));
  if (sensitive) throw cannotRun("Studio left out " + sensitive + " because it may contain credentials. Remove them and re-sync the project.");
  if (file.endsWith(".lockb")) throw cannotRun(refusals.binary);
  const under = base && base + "/", home = base === root ? "" : root;
  let read: ReturnType<typeof readLock>;
  try { read = readLock(files, lock, root); }
  catch (error) {
    if (error instanceof CloudError) throw error;
    throw cannotRun(refusals.unreadable[tool]);
  }

  const member = declared && workspaces(declared), away = declared && keptAway(declared), names = new Map<string, string>();
  const named = (path: string, it: Manifest) => {
    names.set(path, it.name && packageName.test(it.name) ? it.name : "studio-folder");
    return it;
  };
  const layout: Layout = layOut(read.tree, home, {
    checked: read.checked,
    manifest(path, name) {
      if (path !== home && !(member && folderPath(path) && member(path))) return;
      const at = posix.join(base, path, manifestName);
      if (skipped.includes(at)) throw cannotRun("Studio left out " + at + " because it may contain credentials. Remove them and re-sync the project.");
      const own = readEntry(readJson(files[at]));
      return own && (path === home || name === undefined || own.name === name) ? named(path, own) : undefined;
    },
    changed: read.asked && ((path, name, range) => {
      const then = read.asked!.get(path), written = then?.get(name);
      if (!then?.has(name)) return "missing";
      return written === undefined || written === range || read.forced?.(names.get(path), name, range, written) ? undefined : "outdated";
    }),
    mentions: declared ? path => mentions(files, path) : undefined,
  });
  if (!read.checked) layout.gaps.push(...unvouched(layout, read.brought));
  if (read.stale) layout.gaps.push({ name: read.stale, why: "outdated", by: "" });
  const gap = layout.gaps[0];
  if (gap) throw cannotRun(refusals.gaps[gap.why](gap.name, tool));

  // A folder of the repository that this app doesn't link stays behind, even inside one that it does. So does one the repository keeps away.
  const selected = new Set(layout.folders.map(folder => posix.join(base, folder)).map(folder => folder === "." ? "" : folder));
  const excluded = new Set(!member ? [] : [...Object.keys(files), ...skipped].filter(path => path.endsWith("/" + manifestName))
    .map(path => posix.dirname(path)).filter(path => !selected.has(path) && (member(path) || away!(path))));
  const inScope = (path: string) => {
    for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
      const folder = dir === "." ? "" : dir;
      if (excluded.has(folder)) return false;
      if (selected.has(folder)) return true;
      if (!folder) return false;
    }
  };
  return {
    metadata: npmFiles(layout, under, names),
    workspaces: layout.folders.filter(Boolean),
    sources: Object.fromEntries(Object.entries(files).filter(([path]) => folderPath(path) && inScope(path))) as Files,
    inScope, lock: file, linked: !!declared,
    /** What to check before the install, by place. */
    yarn: read.checked ? undefined : Object.fromEntries([...layout.packages].flatMap(([path, it]) => it.url ? [[path, it.yarnChecksum!]] : [])),
    /** What has to be there to read all of this again, outside the sources. */
    beside: lock.beside,
    has: (name: string) => layout.packages.has(nearest(read.tree, home, name) ?? ""),
  };
}
