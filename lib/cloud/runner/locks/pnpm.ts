import { posix } from "node:path";
import { z } from "zod";
import { hoist, type Locked, type Target } from "./hoist";
import type { Read } from "./index";
import { list, optionals, readYaml, texts } from "./yaml";

const pkg = z.object({
  resolution: z.object({ integrity: z.string().optional(), tarball: z.string().optional(), type: z.string().optional(), directory: z.string().optional() }).catch({}),
  peerDependencies: texts.optional(), peerDependenciesMeta: optionals, os: list, cpu: list, libc: list, bundledDependencies: list,
  dependencies: texts.optional(), optionalDependencies: texts.optional(),
});
const asked = z.record(z.string(), z.union([z.string().transform(version => ({ version, specifier: undefined })), z.object({ version: z.string(), specifier: z.string().optional() })])).optional();
const importer = z.object({ dependencies: asked, devDependencies: asked, optionalDependencies: asked });
const lock = importer.extend({
  lockfileVersion: z.string().regex(/^(?:6|9)\.\d+$/),
  overrides: z.record(z.string(), z.unknown()).optional(), pnpmfileChecksum: z.string().optional(),
  importers: z.record(z.string(), importer).optional(),
  packages: z.record(z.string(), pkg).optional(),
  snapshots: z.record(z.string(), z.object({ dependencies: texts.optional(), optionalDependencies: texts.optional() })).optional(),
});

/** `@scope/name@1.0.0(react@19.0.0)` is one installation of a package, for one set of peers. */
function parts(id: string) {
  const bare = id.split("(")[0], end = bare.indexOf("@", 1);
  return { bare, name: bare.slice(0, end), version: bare.slice(end + 1) };
}

export function pnpmTree(bytes: Uint8Array, home: string): Read {
  const { importers, packages = {}, snapshots, ...top } = lock.parse(readYaml(bytes));
  const slashless = (it: string) => it.replace(/^\//, "");
  const known = new Map(Object.entries(packages).map(([id, it]) => [slashless(id), it]));
  const installed = new Map(Object.entries(snapshots ?? packages).map(([id, it]) => [slashless(id), it]));
  const targets = (deps: Record<string, string>, from = ""): Map<string, Target> => new Map(Object.entries(deps).map(([name, version]): [string, Target] => {
    if (version.startsWith("link:")) return [name, { folder: posix.join(from, version.slice(5)).replace(/^\.$/, "") }];
    const alias = slashless(version);
    return [name, { id: installed.has(alias) ? alias : name + "@" + version }];
  }));
  const wants = new Map(Object.entries(importers ?? { ".": top }).map(([path, it]) =>
    [path === "." ? "" : path, Object.entries({ ...it.devDependencies, ...it.dependencies, ...it.optionalDependencies })]));
  const graph = {
    folders: new Map([...wants].map(([folder, it]) => [folder, targets(Object.fromEntries(it.map(([name, { version }]) => [name, version])), folder)])),
    packages: new Map<string, Locked>(),
  };
  for (const [id, { dependencies = {}, optionalDependencies }] of installed) {
    const { bare, name, version } = parts(id), it = known.get(id) ?? known.get(bare);
    if (!it) continue;
    const peers = it.peerDependencies ?? {};
    const { integrity, tarball, type, directory } = it.resolution;
    graph.packages.set(id, {
      // A tarball, a repository or a folder has no version of its own here, and so no place in the public registry.
      name, version: type || directory || tarball && !/^https:\/\/registry\.npmjs\.org\//.test(tarball) ? undefined : version, integrity,
      dependencies: Object.fromEntries(Object.entries(dependencies).filter(([dep]) => !Object.hasOwn(peers, dep))),
      optionalDependencies, peerDependencies: peers, peerDependenciesMeta: it.peerDependenciesMeta, os: it.os, cpu: it.cpu, libc: it.libc,
      needs: targets({ ...dependencies, ...optionalDependencies }),
    });
  }
  // An override is written down in place of the request it changes, and a script of the repository can change any of them.
  const rules = Object.keys(top.overrides ?? {});
  const changed = (name: string) => rules.some(rule => rule === name || rule.startsWith(name + "@") || rule.endsWith(">" + name) || rule.includes(">" + name + "@"));
  return { tree: hoist(graph, home), asked: top.pnpmfileChecksum ? undefined : new Map([...wants].map(([folder, it]) =>
    [folder, new Map(it.map(([name, { specifier }]) => [name, changed(name) ? undefined : specifier]))])) };
}
