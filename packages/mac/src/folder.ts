import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Problem } from "../../connect/src/problem";

/** What opening a folder runs, to know it again. `install` is there only when packages are missing. */
export type Plan = { run: string; install?: string };
/** `scripts` is what stands behind the command in package.json, by name. */
export type Run = { command: string; shell: string[]; scripts: Array<[string, string]>; plan: Plan };
export type Folder = { path: string; name: string; root: string | null; project: string; run: Run | null };

type Manifest = { scripts?: unknown; packageManager?: unknown; dependencies?: unknown; devDependencies?: unknown; workspaces?: unknown };

const BROKEN = "Studio can’t read package.json in this folder. Fix it, then try again.";
export const LARGEST = 2 * 1024 * 1024;
const LOCKS = [
  ["pnpm-lock.yaml", "pnpm"], ["bun.lock", "bun"], ["bun.lockb", "bun"], ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"], ["npm-shrinkwrap.json", "npm"],
] as const;

const realFolder = (chosen: string): string => {
  try {
    const real = realpathSync.native(chosen);
    if (!statSync(real).isDirectory()) throw new Problem("That is a file. Choose your app’s folder.");
    return real;
  } catch (error) {
    if (error instanceof Problem) throw error;
    const { code } = error as NodeJS.ErrnoException;
    throw new Problem(code === "EACCES" || code === "EPERM"
      ? "Studio isn’t allowed to open that folder. Check who has access to it."
      : "That folder isn’t there anymore.");
  }
};

/** What to tell the person about a folder that can't be used. */
export const whyNot = (error: unknown) => (error instanceof Problem ? error.message : "Check that the folder is still there, then try again.");

/** The home folder never counts, the same as for the command the agent runs. */
function repoRoot(folder: string): string | null {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  try {
    const found = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).replace(/\r?\n$/, "");
    const root = realpathSync.native(found);
    return root === realpathSync.native(homedir()) ? null : root;
  } catch {
    return null;
  }
}

function manifest(folder: string): Manifest | null {
  const file = path.join(folder, "package.json");
  try {
    const found = statSync(file);
    if (!found.isFile() || found.size > LARGEST) throw new Problem(BROKEN);
    const value: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Problem(BROKEN);
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Problem(BROKEN);
  }
}

/** A broken file further up is not the app's, so it only loses its say in which package manager runs. */
const managerNamed = (folder: string): string | undefined => {
  try {
    const name = manifest(folder)?.packageManager;
    return typeof name === "string" ? /^(npm|pnpm|yarn|bun)(@|$)/.exec(name)?.[1] : undefined;
  } catch {
    return undefined;
  }
};

/** `top` is where packages are installed. */
type Found = { command: string; shell: string[]; manager: string; script: string; installs: boolean; top: string };

export function howToRun(folder: string, root: string | null): Found | null {
  const app = manifest(folder);
  if (!app) return null;
  const scripts = (app.scripts ?? {}) as Record<string, unknown>;
  const script = (["dev", "start"] as const).find((name) => typeof scripts[name] === "string" && scripts[name]);
  if (!script) return null;

  const up = [folder];
  while (root && up.at(-1) !== root && path.dirname(up.at(-1)!) !== up.at(-1)) up.push(path.dirname(up.at(-1)!));
  const locked = up.find((at) => LOCKS.some(([file]) => existsSync(path.join(at, file))));
  const manager = up.map(managerNamed).find(Boolean)
    ?? LOCKS.find(([file]) => locked && existsSync(path.join(locked, file)))?.[1]
    ?? "npm";

  const installed = [folder, locked ?? folder].some((at) => ["node_modules", ".pnp.cjs"].some((name) => existsSync(path.join(at, name))));
  const installs = !installed && [app.dependencies, app.devDependencies, app.workspaces].some((list) => list && Object.keys(list).length);
  const run = `${manager} run ${script}`;
  const top = locked ?? folder;
  return installs
    ? { manager, script, installs, top, command: `${manager} install, then ${run}`, shell: ["/bin/sh", "-c", `${manager} install && ${run}`] }
    : { manager, script, installs, top, command: run, shell: [manager, "run", script] };
}

/** What package managers run around an install. */
const INSTALLING = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];

/**
 * The scripts that `names` run in this folder's package.json, by name. A word in a script that names another script, or a
 * folder with a package.json of its own, leads on to it, which covers `npm run x`, `run-p dev:*` and `cd web && npm run x`.
 * It may take in one that never runs. It can't see what a tool such as Turborepo picks by itself.
 */
function scriptsOf(folder: string, names: string[], within: string): Array<[string, string]> {
  const found = new Map<string, string>();
  const follow = (at: string, wanted: string[]) => {
    let scripts: Record<string, unknown>;
    try {
      scripts = (manifest(at)?.scripts ?? {}) as Record<string, unknown>;
    } catch {
      return;
    }
    const called = Object.keys(scripts).filter((name) => wanted.some((word) => (word.includes("*") ? name.startsWith(word.split("*")[0]!) : name === word)));
    for (const name of called.flatMap((each) => [`pre${each}`, each, `post${each}`])) {
      const text = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
      const key = path.join(path.relative(folder, at), name);
      if (typeof text !== "string" || found.has(key)) continue;
      found.set(key, text);
      const words = text.split(/[\s"'`;&|()=,]+/).map((word) => word.replace(/^(npm|pnpm|yarn|bun):/, "")).filter(Boolean);
      follow(at, words);
      for (const word of words) {
        const inside = path.resolve(at, word);
        if (inside !== at && inside.startsWith(within + path.sep)) follow(inside, words);
      }
    }
  };
  follow(folder, names);
  return [...found];
}

const fingerprint = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function planned(folder: string, root: string | null): Run | null {
  const found = howToRun(folder, root);
  if (!found) return null;
  const { command, shell, manager, script, installs, top } = found;
  const runs = scriptsOf(folder, [script], root ?? folder);
  const hooks = installs ? [...new Set([top, folder])].flatMap((at) => scriptsOf(at, INSTALLING, at)) : [];
  return {
    command, shell, scripts: [...hooks, ...runs],
    plan: { run: fingerprint(manager, script, runs), ...(installs && { install: fingerprint(manager, hooks) }) },
  };
}

export function readFolder(chosen: string): Folder {
  const folder = realFolder(chosen);
  const root = repoRoot(folder);
  return {
    path: folder,
    name: path.basename(folder) || folder,
    root,
    project: `mac${createHash("sha256").update(root ?? folder).digest("hex").slice(0, 12)}`,
    run: planned(folder, root),
  };
}
