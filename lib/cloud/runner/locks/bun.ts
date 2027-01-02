import { z } from "zod";
import { rangesOf, type Tree } from "../locked";
import { packageName } from "../plan";
import type { Read } from "./index";
import { list, texts } from "./yaml";

const details = z.object({
  dependencies: texts.optional(), optionalDependencies: texts.optional(), peerDependencies: texts.optional(),
  optionalPeers: list, os: list, cpu: list, libc: list, bundled: z.boolean().optional(),
});
const folder = z.object({ dependencies: texts.optional(), devDependencies: texts.optional(), optionalDependencies: texts.optional() });
const lock = z.object({ lockfileVersion: z.number().int(), workspaces: z.record(z.string(), folder), packages: z.record(z.string(), z.array(z.unknown())),
  overrides: z.unknown().optional(), catalog: texts.optional(), catalogs: z.record(z.string(), texts).optional() });

/** Older versions of Bun leave out a rule that is only for some requests. So only those for a package everywhere are compared. */
export const everywhere = (rules: unknown) => Object.fromEntries(Object.entries(rules && typeof rules === "object" ? rules : {}).flatMap(([rule, it]) => {
  const name = rule.replace(/^(?:\*\*\/)+/, ""), to = typeof it === "string" ? it : it?.["."];
  return packageName.test(name) && typeof to === "string" ? [[name, to]] : [];
}));

/** `a/@scope/b` is the copy of @scope/b that only a finds. */
const names = (key: string) => key.match(/@[^/]+\/[^/]+|[^/]+/g) ?? [];

/** Bun writes down where every package goes, in the same layout as npm. */
export function bunTree(bytes: Uint8Array): Read {
  const text = Buffer.from(bytes).toString("utf8").replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, "$1");
  const { packages, workspaces, overrides, ...catalogs } = lock.parse(JSON.parse(text));
  const tree: Tree = Object.create(null), folders = new Map<string, string>();
  for (const [key, [id]] of Object.entries(packages)) {
    const folder = typeof id === "string" && /^.[^@]*@workspace:(.*)$/.exec(id)?.[1];
    if (typeof folder === "string") folders.set(key, folder);
  }
  const place = (key: string) => {
    const [first = key, ...rest] = names(key);
    const folder = rest.length ? folders.get(first) : undefined;
    return (folder === undefined ? ["", first, ...rest] : [folder, ...rest]).join("/node_modules/").replace(/^\//, "");
  };
  for (const [key, [id, ...rest]] of Object.entries(packages)) {
    const path = place(key), folder = folders.get(key);
    if (folder !== undefined) {
      tree[path] = { link: true, resolved: folder };
      continue;
    }
    if (typeof id !== "string") continue;
    const end = id.indexOf("@", 1), name = id.slice(0, end), version = id.slice(end + 1);
    // Only a package from a registry has four parts: what it is, which registry, its details and its checksum.
    const [registry, info, integrity] = rest, known = details.safeParse(info).data;
    const open = known && rest.length === 3 && typeof integrity === "string" && (registry === "" || registry === "https://registry.npmjs.org/");
    const { optionalPeers, bundled: marked, ...it } = known ?? {};
    const bundled = marked || (open && !integrity && path.includes("/node_modules/"));
    tree[path] = { ...it, name, version: open || bundled ? version : undefined, ...(bundled ? { inBundle: true } : { integrity: open ? integrity : undefined }),
      peerDependenciesMeta: Object.fromEntries((optionalPeers ?? []).map(peer => [peer, { optional: true }])) };
  }
  // A package that arrives inside another one is named by the one that holds it.
  for (const [path, it] of Object.entries(tree)) if ((it as { inBundle?: boolean }).inBundle) {
    const holder = tree[path.slice(0, Math.max(0, path.lastIndexOf("/node_modules/")))] as { bundleDependencies?: string[] } | undefined;
    if (holder) (holder.bundleDependencies ??= []).push(path.slice(path.lastIndexOf("node_modules/") + 13));
  }
  return { tree, catalogs, rules: everywhere(overrides), asked: new Map(Object.entries(workspaces).map(([path, it]) => [path, new Map(Object.entries(rangesOf(it)))])) };
}
