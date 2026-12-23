/**
 * The apps on this computer, for the first run to offer. It only reads names, dates and package.json files: it runs
 * nothing, follows no link and tells no one.
 */
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { howToRun, LARGEST } from "./folder";
import type { Found } from "./shared";

/** macOS asks the person before a program may open these, or they hold no code. Only the home folder's own. */
const LEFT_ALONE = new Set(["desktop", "documents", "downloads", "library", "pictures", "movies", "music", "public", "applications"]);
const DEPTH = 3;
const MOST = 8;
const LIMITS = { folders: 4000, ms: 1500 };

const WEB = ["next", "vite", "react-scripts", "astro", "nuxt", "@sveltejs/kit", "svelte", "gatsby", "@angular/core", "vue", "react", "preact", "solid-js", "parcel", "@11ty/eleventy"];
const WEB_FAMILIES = ["@remix-run/", "@react-router/"];
const PHONE = ["expo", "react-native"];

type Manifest = { scripts?: Record<string, unknown>; dependencies?: object; devDependencies?: object; workspaces?: unknown };

async function manifest(file: string): Promise<Manifest | null> {
  try {
    const found = await lstat(file);
    if (!found.isFile() || found.size > LARGEST) return null;
    const value: unknown = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function isApp({ scripts, dependencies, devDependencies }: Manifest): boolean {
  if (!["dev", "start"].some((name) => typeof scripts?.[name] === "string" && scripts[name])) return false;
  const uses = Object.keys({ ...dependencies, ...devDependencies });
  // A phone app has React too.
  const phone = uses.some((name) => PHONE.includes(name));
  return uses.some((name) => !(phone && name === "react") && (WEB.includes(name) || WEB_FAMILIES.some((family) => name.startsWith(family))));
}

const isThere = (file: string) => stat(file).then((found) => found.isFile(), () => false);

/** The repo's root as Git would give it, without running Git in a folder nobody has chosen. */
async function rootOf(folder: string, home: string): Promise<string | null> {
  for (let at = folder; ; at = path.dirname(at)) {
    // A `.git` file points elsewhere. An empty `.git` folder is not a repo.
    const git = path.join(at, ".git");
    if (await isThere(git) || await isThere(path.join(git, "HEAD"))) return at === home ? null : at;
    if (path.dirname(at) === at) return null;
  }
}

const changedAt = (file: string) => lstat(file).then((found) => found.mtimeMs, () => 0);

async function lastWorkedOn(folder: string, root: string | null): Promise<number> {
  const files = [folder, path.join(folder, "package.json")];
  // A `.git` that is a link would be followed by looking inside it.
  if (root && await lstat(path.join(root, ".git")).then((git) => git.isDirectory(), () => false)) {
    files.push(path.join(root, ".git", "index"), path.join(root, ".git", "logs", "HEAD"));
  }
  return Math.max(...await Promise.all(files.map(changedAt)));
}

/** Breadth first, so what is cut short by a limit is what lies deepest. */
async function walk(home: string, limits: typeof LIMITS, stop: () => boolean, found: (folder: string) => void) {
  let opened = 0;
  const seen = new Set<string>();
  const queue: Array<{ folder: string; depth: number }> = [{ folder: home, depth: 0 }];

  /** A folder's own entries. Links are neither files nor folders here, so none is followed. */
  const open = async (folder: string) => {
    if (opened >= limits.folders || stop()) return [];
    opened++;
    return readdir(folder, { withFileTypes: true }).catch(() => []);
  };
  const childrenOf = (folder: string, entries: Awaited<ReturnType<typeof open>>) => entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules" && !(folder === home && LEFT_ALONE.has(entry.name.toLowerCase())))
    .map((entry) => path.join(folder, entry.name));

  const look = async (folder: string, depth: number) => {
    if (seen.has(folder)) return;
    seen.add(folder);
    const entries = await open(folder);
    const has = (name: string) => entries.some((entry) => entry.name === name && entry.isFile());
    const read = depth && has("package.json") ? await manifest(path.join(folder, "package.json")) : null;
    const app = Boolean(read && isApp(read));
    if (app) found(folder);
    if (depth && (read?.workspaces || has("pnpm-workspace.yaml"))) {
      for (const name of ["apps", "packages"]) {
        if (!entries.some((entry) => entry.name === name && entry.isDirectory())) continue;
        const group = path.join(folder, name);
        // Deeper than the rest may go, so these don't open what is inside them.
        for (const child of childrenOf(group, await open(group))) queue.push({ folder: child, depth: DEPTH });
      }
    }
    if (!app && depth < DEPTH) queue.push(...childrenOf(folder, entries).map((child) => ({ folder: child, depth: depth + 1 })));
  };

  for (let next = 0; next < queue.length && opened < limits.folders && !stop(); next++) {
    await look(queue[next]!.folder, queue[next]!.depth);
  }
}

/** Most recently worked on first. */
export async function findApps(home: string, limits = LIMITS): Promise<Found[]> {
  try {
    const own = await realpath(home);
    const folders: string[] = [];
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One folder on a disk that doesn't answer must not hold up the rest.
    await Promise.race([
      walk(own, limits, () => late, (folder) => folders.push(folder)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, limits.ms); }),
    ]).finally(() => clearTimeout(timer));
    late = true;

    const dated = await Promise.all(folders.map(async (folder) => {
      const root = await rootOf(folder, own);
      return { folder, root, at: await lastWorkedOn(folder, root) };
    }));
    const apps: Found[] = [];
    for (const { folder, root } of dated.sort((one, other) => other.at - one.at)) {
      try {
        const run = howToRun(folder, root);
        if (run) apps.push({ folder, name: path.basename(folder), command: run.command });
      } catch { /* A package.json that changed since it was read. */ }
      if (apps.length === MOST) break;
    }
    return apps;
  } catch {
    return [];
  }
}
