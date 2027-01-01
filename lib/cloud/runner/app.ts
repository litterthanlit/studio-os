// One app of a repository: the folder someone chose, the folders it links, and the packages its lockfile gives it.
// Play and the editor read it here, so both install the same packages and neither sends more files than the other.
import { posix } from "node:path";
import { z } from "zod";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";
import { layOut, nearest, npmFiles, packageName, readEntry, workspaces, type Layout, type Manifest, type Tree } from "./locked";
import { cannotRun, readJson, validPath } from "./plan";
import { refusals } from "./refusals";

type Files = RenderInput["files"];
export const manifestName = "package.json", lockName = "package-lock.json";
const LOCK_BYTES = 20_000_000;

/** A folder that may leave the server. The files in it are still checked one by one. */
export const folderPath = (path: string) => validPath(path) && !/(^|\/)(?:\.|node_modules(?:\/|$))/i.test(path);

export const sensitiveManifest = (path: string) => cannotRun(
  "Studio left out " + path + " because it may contain credentials. Remove them and re-sync the project.");

const scripts = z.record(z.string(), z.string()).catch({});
const members = z.array(z.string().max(512)).max(256);
const list = z.union([members, z.object({ packages: members }).transform(it => it.packages)]);

export type Package = Manifest & { scripts: Record<string, string> };
export function readPackage(bytes: Uint8Array | undefined): Package | undefined {
  const json = readJson(bytes), it = readEntry(json);
  return it && { ...it, scripts: scripts.parse(json.scripts) };
}

/** The workspaces the repository declares, when they install this folder. Without them an app stands alone. */
export function workspacesOf(files: Files, root: string) {
  const declared = list.safeParse(readJson(files[manifestName])?.workspaces).data;
  return declared?.length && (!root || workspaces(declared)(root)) ? declared : null;
}

function readLock(bytes: Uint8Array | undefined): Tree {
  if (!bytes) throw cannotRun(refusals.noVersions);
  const lock = readJson(bytes, LOCK_BYTES);
  // Version 2 holds the same map as version 3, next to a copy for older tools.
  const tree = z.object({ lockfileVersion: z.union([z.literal(2), z.literal(3)]), packages: z.record(z.string(), z.unknown()) }).safeParse(lock);
  if (!tree.success) throw cannotRun(refusals.unreadableVersions);
  return tree.data.packages;
}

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

export type App = {
  layout: Layout;
  /** package.json and package-lock.json files for npm, with nothing in them for it to decide. */
  metadata: Record<string, object>;
  /** The linked folders, and the app when it is one of them. None for an app that stands alone. */
  workspaces: string[];
  sources: Files;
  inScope(path: string): boolean;
  lock: string;
  /** What this was read from, outside the app and the folders it links. */
  top: string[];
  /** Where the app itself finds a package. */
  find(name: string): string | undefined;
};

/** `only` narrows what the app asks for, when nothing in it needs the rest. */
export function readApp(files: Files, root: string, { declared, pkg, skipped = [], only }: {
  declared: string[] | null; pkg: Manifest; skipped?: string[]; only?: Manifest;
}): App {
  const base = declared ? "" : root, home = declared ? root : "";
  const under = base ? base + "/" : "";
  const lock = under + lockName;
  if (skipped.includes(lock)) throw sensitiveManifest(lock);
  const tree = readLock(files[lock]);
  const member = declared && workspaces(declared);
  const names = new Map<string, string>();
  const named = (path: string, it: Manifest) => {
    names.set(path, it.name && packageName.test(it.name) ? it.name : "studio-folder-" + names.size);
    return it;
  };
  const layout = layOut(tree, home, {
    manifest(path, name) {
      if (path === home) return named(path, only ?? pkg);
      if (!member || !folderPath(path) || !member(path)) return;
      const file = path + "/" + manifestName;
      if (skipped.includes(file)) throw sensitiveManifest(file);
      const own = readEntry(readJson(files[file]));
      return own && own.name === name ? named(path, own) : undefined;
    },
    mentions: declared ? path => mentions(files, path) : undefined,
  });
  const linked = layout.folders.filter(Boolean);

  // A folder of the repository that this app doesn't link stays behind, even inside one that it does.
  const selected = new Set(declared ? layout.folders : [root]);
  const excluded = new Set(!member ? [] : [...Object.keys(files), ...skipped].filter(path => path.endsWith("/" + manifestName))
    .map(path => posix.dirname(path)).filter(path => !selected.has(path) && member(path)));
  const inScope = (path: string) => {
    for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
      const folder = dir === "." ? "" : dir;
      if (excluded.has(folder)) return false;
      if (selected.has(folder)) return true;
      if (!folder) return false;
    }
  };
  const sources = Object.fromEntries(Object.entries(files).filter(([path]) =>
    folderPath(path) && inScope(path) && (!declared || path === lock || !path.endsWith("/" + lockName))));
  return { layout, metadata: npmFiles(layout, under, names), workspaces: linked, sources, inScope, lock,
    top: [under + manifestName, lock], find: name => nearest(tree, home, name) };
}

/** Too many names for one line of a consent card. */
export const tooManyOmissions = () => new CloudError("Too many possible secret files to list. Choose a smaller app root before building.", 413);
