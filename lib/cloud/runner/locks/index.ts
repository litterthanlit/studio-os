import { z } from "zod";
import { publicRegistry, rangesOf, readEntry, workspaces, type Manifest, type Tree } from "../locked";
import { readJson } from "../plan";
import type { RenderInput } from "../../types";
import { bunTree, everywhere } from "./bun";
import { pnpmTree, ruled } from "./pnpm";
import { readYaml, texts } from "./yaml";
import { brought, yarnTree } from "./yarn";

type Files = RenderInput["files"];
const LARGEST = 20_000_000;
const members = z.array(z.string().max(512)).max(256);
const inManifest = z.object({ workspaces: z.union([members, z.object({ packages: members }).transform(it => it.packages)]) });
const inYaml = z.object({ packages: members });
const registries = z.object({
  npmRegistryServer: z.string().optional(),
  npmScopes: z.record(z.string(), z.object({ npmRegistryServer: z.string().optional() }).nullable().catch(null)).optional(),
});
const extensions = z.object({ packageExtensions: z.record(z.string(), z.object({ dependencies: texts, peerDependencies: texts }).partial().catch({})) });
const catalogs = z.object({ catalog: texts.optional(), catalogs: z.record(z.string(), texts).optional() });
const resolutions = z.object({ resolutions: z.record(z.string(), z.string()) });
const rules = z.object({ overrides: texts, resolutions: texts, pnpm: z.object({ overrides: texts }).catch({ overrides: {} }) }).partial();

export type Lock = {
  tool: "pnpm" | "Yarn" | "Bun"; file: string;
  /** The folder the lockfile is in, and what it declares as the repository's own packages. */
  base: string; declared: string[] | null;
  /** What was read to decide this, outside the app's own folder. */
  beside: string[];
};
const tools = { "pnpm-lock.yaml": "pnpm", "yarn.lock": "Yarn", "bun.lock": "Bun", "bun.lockb": "Bun" } as const;
type Name = keyof typeof tools;
const settings = { pnpm: ["pnpm-workspace.yaml"], Yarn: [".yarnrc.yml"], Bun: [] };

/** The lockfile that installs this folder, when that isn't npm's. The one at the top of the repository comes first if it covers the folder. */
export function findLock(files: Files, root: string): Lock | undefined {
  for (const base of root ? ["", root] : [""]) {
    const under = base && base + "/", manifest = readJson(files[under + "package.json"]);
    const said = String(manifest?.packageManager ?? "").split("@")[0];
    // An app that moved to another tool can have both lockfiles.
    const names = (Object.keys(tools) as Name[]).filter(name => files[under + name])
      .sort((a, b) => Number(tools[b].toLowerCase() === said) - Number(tools[a].toLowerCase() === said));
    const [name] = names;
    if (!name) continue;
    const tool = tools[name];
    const list = base ? undefined : tool === "pnpm" ? inYaml.safeParse(yaml(files["pnpm-workspace.yaml"])).data?.packages : inManifest.safeParse(manifest).data?.workspaces;
    const declared = list?.length ? list : null;
    if (!base && root && !(declared && workspaces(declared)(root))) continue;
    return { tool, file: under + name, base, declared,
      beside: [...new Set([under + "package.json", under + name, ...settings[tool].flatMap(it => [it, under + it])])] };
  }
}

function yaml(bytes: Uint8Array | undefined) {
  try { return bytes && readYaml(bytes); }
  catch { return; }
}

/** Yarn's newer lockfiles have no checksum for a public download. So a name that belongs to a company's own registry must never be looked up in the public one. */
function ownRegistry(files: Files, { beside }: Lock) {
  const found = beside.filter(path => path.endsWith(".yarnrc.yml") && files[path]).map(path => registries.parse(yaml(files[path]) ?? {}));
  const elsewhere = (server: string | undefined) => server !== undefined && !publicRegistry(server.replace(/\/*$/, "/"));
  return (name: string) => found.some(({ npmRegistryServer, npmScopes }) => {
    const scope = name.startsWith("@") ? npmScopes?.[name.slice(1).split("/")[0]] : undefined;
    return elsewhere(scope?.npmRegistryServer ?? npmRegistryServer);
  });
}

/** `catalog:` and `catalog:old` stand for a range that the repository keeps in one place for all its folders. */
function catalog(from: unknown) {
  const lists = catalogs.safeParse(from).data;
  return (name: string, range = "") => {
    const list = /^catalog:\s*(.*?)\s*$/.exec(range)?.[1];
    if (list === undefined) return;
    return (!list || list === "default" ? { ...lists?.catalogs?.default, ...lists?.catalog } : lists?.catalogs?.[list])?.[name];
  };
}

/** The package of a rule that changed since the lockfile was written. Each version of a tool reads the rules from other
 * places, so the lockfile has to match one of them. A place without rules says nothing while another one has some. */
function changedRule(then: Record<string, string> = {}, now: Record<string, string>[], plain: (name: string, to: string) => string) {
  const differ = now.filter((rules, i) => !i || Object.keys(rules).length).map(rules => Object.keys({ ...then, ...rules }).find(rule => {
    const { name } = ruled(rule);
    return then[rule] === undefined || rules[rule] === undefined || plain(name, then[rule]) !== plain(name, rules[rule]);
  }));
  return differ[0] && differ.every(Boolean) ? ruled(differ[0]).name : undefined;
}

/** A catalog or a rule can change while every package.json that asks for the package stays the same. */
function recorded(read: Read, now: ReturnType<typeof catalog>, top: unknown, forced: Record<string, string>[]): Read {
  const then = catalog(read.catalogs);
  for (const asked of read.asked?.values() ?? []) for (const [name, range] of asked) {
    const before = then(name, range);
    if (before !== undefined && before !== now(name, range)) asked.set(name, before);
  }
  const direct = rangesOf(readEntry(top) ?? {});
  // `$react` is the range that the top package.json has for React.
  const plain = (name: string, to: string) => {
    const range = to.startsWith("$") ? direct[to.slice(1)] ?? to : to;
    return now(name, range) ?? range;
  };
  return { ...read, stale: changedRule(read.rules, forced, plain) };
}

export type Read = { tree: Tree;
  /** What each folder asked for when the lockfile was written. A range is missing when the lockfile can't tell. */
  asked?: Map<string, Map<string, string | undefined>>;
  /** The repository's catalogs when the lockfile was written, as `catalog` and `catalogs`. */
  catalogs?: unknown;
  /** The rules for versions when the lockfile was written, and the package of one that changed since. */
  rules?: Record<string, string>; stale?: string;
  /** What the repository's own rules add to public packages. */
  brought?: Set<string>;
  /** Whether a rule of the repository put `written` in the lockfile in place of what the package called `by` asks for. */
  forced?(by: string | undefined, name: string, range: string, written: string): boolean };

/** Where everything the app asks for goes, as if npm had installed it. Throws when the file isn't what its name says. */
export function readLock(files: Files, lock: Lock, root: string): Read & { checked: boolean } {
  const { base, declared, tool } = lock, bytes = files[lock.file];
  if (bytes.length > LARGEST) throw new Error("Too large");
  // An app with a lockfile of its own is the top of what that file describes.
  const home = base === root ? "" : root, under = base && base + "/", top = readJson(files[under + "package.json"]);
  if (tool === "pnpm") {
    const settings = yaml(files[under + "pnpm-workspace.yaml"]);
    const { resolutions, pnpm } = rules.safeParse(top).data ?? {}, own = { ...resolutions, ...pnpm?.overrides }, beside = rules.safeParse(settings).data?.overrides ?? {};
    return { ...recorded(pnpmTree(bytes, home), catalog(settings), top, [{ ...own, ...beside }, own, beside]), checked: true };
  }
  if (tool === "Bun") {
    const own = everywhere(top?.overrides), other = everywhere(top?.resolutions);
    return { ...recorded(bunTree(bytes), catalog({ ...top, ...top?.workspaces as object }), top, [{ ...other, ...own }, own, other]), checked: true };
  }
  const settings = yaml(files[under + ".yarnrc.yml"]), shared = catalog(settings);
  const added = Object.values(extensions.safeParse(settings).data?.packageExtensions ?? {}).flatMap(it => [it.dependencies ?? {}, it.peerDependencies ?? {}]);
  const plain = (ranges?: Record<string, string>) => ranges && Object.fromEntries(Object.entries(ranges).map(([name, range]) => [name, shared(name, range) ?? range]));
  const at = (folder: string) => [base, folder, "package.json"].filter(Boolean).join("/");
  const manifest = (folder: string): Manifest & { resolutions?: Record<string, string> } => {
    const json = readJson(files[at(folder)]), it = readEntry(json);
    return { ...it, dependencies: plain(it?.dependencies), devDependencies: plain(it?.devDependencies), optionalDependencies: plain(it?.optionalDependencies),
      ...resolutions.safeParse(json).data };
  };
  const member = declared && workspaces(declared);
  return { brought: brought(manifest("").resolutions, added), ...yarnTree(bytes, home, manifest, () => new Map(!member ? [] : Object.keys(files).filter(path => path.endsWith("/package.json")).flatMap(path => {
    const folder = path.slice(0, -"/package.json".length), name = member(folder) && readJson(files[path])?.name;
    return typeof name === "string" ? [[name, folder] as const] : [];
  })), ownRegistry(files, lock)) };
}
