import { satisfies, validRange } from "semver";
import { z } from "zod";
import { CloudError } from "../../edits";
import { rangesOf, type Manifest } from "../locked";
import { refusals } from "../refusals";
import { hoist, type Graph, type Locked, type Target } from "./hoist";
import { optionals, readYaml, texts } from "./yaml";

/** The name of a package, and the real one behind an alias: `npm:string-width@^4.2.0`. */
const realName = (range: string) => /^npm:((?:@[^/@]+\/)?[^/@]+)@/.exec(range)?.[1];
const nameOf = (descriptor: string) => descriptor.slice(0, descriptor.indexOf("@", 1));

/** Packages that the repository's own rules put among those a public package asks for. So a public package can't vouch for them. */
export const brought = (rules: Record<string, string> = {}, extensions: Record<string, string>[] = []) => new Set([
  ...Object.entries(rules).flatMap(([rule, to]) => {
    const name = /^(?:npm|patch):((?:@[^/@]+\/)?[^/@]+)@/.exec(to)?.[1];
    return name && !("/" + rule.replace(/(?<=[^/])@.*$/, "")).endsWith("/" + name) ? [name] : [];
  }),
  ...extensions.flatMap(added => Object.entries(added).flatMap(([name, range]) => [name, realName(range) ?? name])),
]);

type Asker = { name?: string; version?: string };
/** Finds the entry a range leads to. An override in package.json puts it under another range. Its rule ends in
 * `name` or `name@range`, and can start with the package it is meant for, such as `debug/ms`. */
function finder(entries: Map<string, string>, overrides: Record<string, string>) {
  const forced = new Map<string, { range: string; to: string; by?: string; version?: string }[]>();
  const plain = (range = "") => range.replace(/^npm:/, "");
  for (const [rule, to] of Object.entries(overrides)) {
    const [, by, version, name, range] = /(?:((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?\/)?((?:@[^/@]+\/)?[^/@]+)(?:@(.+))?$/.exec(rule.replace(/^(?:\*\*\/)+/, "")) ?? [];
    if (name) forced.set(name, [...forced.get(name) ?? [], { range: plain(range), to, by, version: version && plain(version) }]);
  }
  return (name: string, range: string, asker: Asker) => {
    const meant = (forced.get(name) ?? []).filter(it => (!it.range || it.range === plain(range))
      && (!it.by || it.by === asker.name && (!it.version || it.version === asker.version)))
      .sort((a, b) => Number(!!b.by) - Number(!!a.by));
    // Without an entry for what the rule says, the rule is newer than the lockfile.
    const it = meant[0]?.to ?? range;
    return entries.get(name + "@" + it) ?? entries.get(name + "@npm:" + it);
  };
}

const PLATFORM = /(?:^|[-/])(aix|android|darwin|freebsd|linux|linuxmusl|netbsd|openbsd|openharmony|sunos|win32|windows|wasm32)[-_](arm64|arm|aarch64|x64|x86_64|ia32|x32|riscv64|loong64|ppc64(?:le)?|s390x|mips64el|universal|wasi|wasm32)(?:[-_]?(gnu|musl|msvc|eabi|gnueabihf|musleabihf))?/;
/** Yarn 1 doesn't write down which computers a package is for. Packages made for one of them say so in their name. */
function platform(name: string): Pick<Locked, "os" | "cpu" | "libc"> {
  const [, os, cpu, abi = ""] = PLATFORM.exec(name) ?? [];
  if (!os) return {};
  const system = os.replace("linuxmusl", "linux").replace("windows", "win32");
  return { os: [system], cpu: [cpu.replace("aarch64", "arm64").replace("x86_64", "x64").replace("x32", "ia32").replace("ppc64le", "ppc64")],
    ...(system === "linux" && (abi || os === "linuxmusl") && { libc: [/musl/.test(os + abi) ? "musl" : "glibc"] }) };
}

/** Yarn 1 has a format of its own: names at the edge, fields two spaces in, and the names a package asks for four in. */
function classic(text: string) {
  const entries = new Map<string, string>();
  const found: { ids: string[]; version?: string; resolved?: string; integrity?: string; dependencies: Record<string, string>; optionalDependencies: Record<string, string> }[] = [];
  let group: "dependencies" | "optionalDependencies" | undefined;
  const words = (line: string) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s",:][^\s",]*)/g)].map(it => it[1] ?? it[2]);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const it = found.at(-1);
    if (!line.startsWith(" ")) {
      // A range can hold spaces and commas only inside quotes.
      const ids = words(line.replace(/:\s*$/, ""));
      found.push({ ids, dependencies: {}, optionalDependencies: {} });
      group = undefined;
    } else if (!it) throw new Error("Not a Yarn lockfile");
    else if (line.startsWith("    ")) {
      const [name, range] = words(line);
      if (group && name) it[group][name] = range ?? "";
    } else {
      const [field, value] = words(line.replace(/:\s*$/, ""));
      group = field === "dependencies" || field === "optionalDependencies" ? field : undefined;
      if (field === "version" || field === "resolved" || field === "integrity") it[field] = value;
    }
  }
  const packages = found.map(({ ids, resolved, integrity, ...it }) => {
    const installed = nameOf(ids[0]), name = realName(ids[0].slice(installed.length + 1)) ?? installed;
    // Two folders can give the same name to different packages.
    const id = name + "@" + it.version + " " + (resolved ?? "");
    for (const key of ids) entries.set(key, id);
    const [url, sha1] = resolved?.split("#") ?? [];
    return { id, ...it, name, resolved: url, ...platform(name),
      integrity: integrity ?? (/^[a-f0-9]{40}$/.test(sha1) ? "sha1-" + Buffer.from(sha1, "hex").toString("base64") : undefined) };
  });
  return { entries, packages };
}

const metadata = z.object({ cacheKey: z.string() });
const berry = z.record(z.string(), z.object({
  version: z.string(), resolution: z.string(), checksum: z.string().optional(), conditions: z.string().optional(),
  dependencies: texts.optional(), dependenciesMeta: optionals, peerDependencies: texts.optional(), peerDependenciesMeta: optionals,
}));
/** `os=linux & (cpu=x64 | cpu=arm64) & libc=glibc` */
const conditions = (text: string, field: string) => {
  const found = [...text.matchAll(new RegExp("\\b" + field + "=([\\w!-]+)", "g"))].map(it => it[1]);
  return found.length ? found : undefined;
};

/** Yarn 4. Its checksums are of the zips that Yarn makes from the public downloads. */
function modern(bytes: Uint8Array) {
  const { __metadata, ...raw } = readYaml(bytes) as Record<string, unknown>;
  // Yarn 2 and 3 made their zips in another way, which Studio can't repeat.
  if (!/^10(?:c\d)?$/.test(metadata.parse(__metadata).cacheKey)) throw new CloudError(refusals.oldYarn, 422);
  const entries = new Map<string, string>();
  const locked = berry.parse(raw), sums = new Map(Object.values(locked).map(it => [it.resolution, it.checksum]));
  const packages = Object.entries(locked).flatMap(([keys, { version, resolution, dependenciesMeta, dependencies = {}, conditions: only = "", checksum: _, ...it }]) => {
    for (const key of keys.split(", ")) entries.set(key.replace(/::.*$/, ""), resolution);
    const installed = nameOf(resolution), from = resolution.slice(installed.length + 1);
    if (from.startsWith("workspace:")) return [];
    // A patch changes a public package. Studio installs the package as it was published.
    const patched = /^patch:(.+?)@(?:npm(?::|%3A))?([^#@]+)#/.exec(from);
    const plain = patched ? decodeURIComponent(patched[1]) : /^npm:[^:]+$/.test(from) ? installed : undefined;
    const optional = (name: string) => !!dependenciesMeta?.[name]?.optional;
    return [{ id: resolution, name: plain, version: plain && version, yarnChecksum: sums.get(plain + "@npm:" + version), ...it,
      dependencies: Object.fromEntries(Object.entries(dependencies).filter(([name]) => !optional(name))),
      optionalDependencies: Object.fromEntries(Object.entries(dependencies).filter(([name]) => optional(name))),
      os: conditions(only, "os"), cpu: conditions(only, "cpu"), libc: conditions(only, "libc") }];
  });
  return { entries, packages };
}

export function yarnTree(bytes: Uint8Array, home: string, manifest: (folder: string) => Manifest & { resolutions?: Record<string, string> },
  members: () => Map<string, string>, elsewhere: (name: string) => boolean) {
  const text = Buffer.from(bytes).toString("utf8"), old = /^# yarn lockfile v1$/m.test(text);
  const lock = old ? classic(text) : modern(bytes);
  const named = members(), find = finder(lock.entries, manifest("").resolutions ?? {});
  /** Yarn 1 doesn't write down that a request leads to a folder. It does when the folder's version fits, like for any package. */
  const folderFor = (name: string, range: string) => {
    const folder = named.get(name), version = folder !== undefined && manifest(folder).version;
    return version && validRange(range) !== null && !satisfies(version, range, { includePrerelease: true }) ? undefined : folder;
  };
  const target = (name: string, range: string, asker: Asker): Target => {
    const id = find(name, range, asker), folder = id ? /@workspace:(.+)$/.exec(id)?.[1] : folderFor(name, range);
    if (folder !== undefined) return { folder: folder.replace(/^\.$/, "") };
    // A bare name is never an entry. With its range it can be one that a rule has just ruled out.
    return { id: id ?? name };
  };
  const targets = (deps: Record<string, string>, asker: Asker) => new Map(Object.entries(deps).map(([name, range]) => [name, target(name, range, asker)]));
  /** Yarn writes a plain range or a tag such as `latest` down as it is. Without an entry for it, the package.json has changed since. */
  const asked = (folder: string) => new Map<string, undefined>(Object.entries(rangesOf(manifest(folder))).filter(([name, range]) =>
    (old && folderFor(name, range) !== undefined) || !/^(?:npm:(?:(?:@[^/@]+\/)?[^/@:]+@)?)?[\^~<>=\w*][^:/]*$/.test(range) || find(name, range, manifest(folder))).map(([name]) => [name, undefined]));
  const graph: Graph = {
    folders: new Map(["", home, ...named.values()].map(folder => [folder, targets(rangesOf(manifest(folder)), manifest(folder))])),
    packages: new Map(lock.packages.map(({ id, ...it }) => [id, { ...it, needs: targets({ ...it.dependencies, ...it.optionalDependencies }, it),
      ...("peerDependencies" in it && { peers: Object.keys(it.peerDependencies ?? {}) }) }])),
  };
  // Yarn 1 doesn't write down which packages take React from whoever asks for them. Any of them could, and a package
  // with another React than the code around it can't draw. A folder without a React of its own finds the app's.
  const react = old && graph.folders.get(home)?.get("react");
  if (react) {
    for (const needs of graph.folders.values()) if (!needs.has("react")) needs.set("react", react);
    for (const it of graph.packages.values()) if (it.name !== "react" && !it.needs.has("react")) it.peers = ["react"];
  }
  if (!old) for (const it of graph.packages.values()) if (it.name && elsewhere(it.name)) it.version = undefined;
  return { tree: hoist(graph, home), asked: new Map([...graph.folders.keys()].map(folder => [folder, asked(folder)])), checked: old };
}
