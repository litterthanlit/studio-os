/** Apps that pnpm, Yarn or Bun installs. Every lockfile here was written by the tool itself, for the same small repository. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { editorInput, prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { workspaces } from "../../lib/cloud/runner/locked";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hoist, type Target } from "../../lib/cloud/runner/locks/hoist";
import type { WorkshopServices } from "../../lib/editor/cloud/session";
import { ownerMessage } from "../../lib/editor/cloud/owner-errors";
import { launchBrowser } from "./browser";
import { journey } from "./next-journey";
import { testBuild } from "./test-build";

const root = "apps/shop", folders = [root, "packages/ui", "packages/words"];
const forbidden = /apps\/other|packages\/old|left-pad/;
const tools = ["pnpm", "pnpm-v6", "yarn-1", "yarn-4", "bun"] as const;
type Files = Record<string, Buffer>;
type Locked = Record<string, { version?: string; name?: string; integrity?: string; resolved?: string; link?: boolean; os?: string[]; optional?: boolean }>;

function read(dir: string, under = ""): Files {
  return Object.fromEntries(readdirSync(join(dir, under)).flatMap(name => {
    const path = posix.join(under, name);
    return statSync(join(dir, path)).isDirectory() ? Object.entries(read(dir, path)) : [[path, readFileSync(join(dir, path))]];
  }));
}
const repository = (tool: typeof tools[number]): Files => ({ ...read("scripts/editor/other-locks/repo"), ...read("scripts/editor/other-locks/" + tool) });
const lockOf = (files: Files) => Object.keys(files).find(path => /^(?:pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/.test(path))!;
const text = (files: Files, path: string, change: (text: string) => string): Files => {
  const before = files[path].toString(), after = change(before);
  assert.notEqual(after, before, "The change must be there: " + path);
  return { ...files, [path]: Buffer.from(after) };
};
const packagesOf = ({ metadata }: ReturnType<typeof prepareEditor>) => (metadata["package-lock.json"] as { packages: Locked }).packages;

/** What Node finds from a folder or a package. */
function found(packages: Locked, from: string, name: string): string {
  for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf("/node_modules/")))) {
    const path = (at ? at + "/" : "") + "node_modules/" + name;
    if (packages[path]) return path;
    assert(at, name + " can't be found from " + from);
  }
}

for (const tool of tools) {
  test(tool + " puts every package where the code that asks for it finds the right one", () => {
    const files = repository(tool), { files: snapshot, plan } = editorInput(files, root, []);
    const packages = packagesOf(plan);
    const version = (from: string, name: string) => packages[found(packages, from, name)].version;
    assert.equal(version(root, "react"), "19.2.0");
    assert.equal(version(root, "react-dom"), "19.2.0");
    assert.equal(version(found(packages, root, "react-dom"), "scheduler"), "0.26.0", "An override counts");
    assert.equal(version(root, "ms"), "2.1.3");
    assert.equal(version(found(packages, root, "debug"), "ms"), "2.1.2");
    assert.equal(version("packages/ui", "ms"), "2.0.0");
    const alias = packages[found(packages, root, "old-ms")];
    assert.deepEqual([alias.version, alias.resolved], ["2.0.0", "https://registry.npmjs.org/ms/-/ms-2.0.0.tgz"]);
    const react = found(packages, root, "react");
    assert.equal(found(packages, "packages/ui", "react"), react, "One copy of React");
    assert.equal(found(packages, found(packages, "packages/ui", "use-sync-external-store"), "react"), react);
    const linux = packages[found(packages, found(packages, root, "vite"), "esbuild").replace("esbuild", "@esbuild/linux-x64")];
    assert.deepEqual([linux.os, linux.optional], [["linux"], true], "Packages for another computer can be passed over");

    assert.deepEqual(plan.workspaces, folders);
    assert.deepEqual(Object.keys(plan.sources).filter(path => !folders.some(folder => path.startsWith(folder + "/"))), []);
    assert(!Object.keys(packages).some(path => path.endsWith("/left-pad")), "Nothing uses it");
    for (const [path, it] of Object.entries(packages)) {
      if (!it.version) continue;
      assert.match(it.resolved!, /^https:\/\/registry\.npmjs\.org\//, path);
      // Yarn 4's are checked on the machine, and every package has to be among them.
      if (tool === "yarn-4") assert.match(plan.yarn![path], it.os ? /^(?:10c0\/[a-f0-9]{128})?$/ : /^10c0\/[a-f0-9]{128}$/, path);
      else assert.match(it.integrity!, /^sha512-/, path);
    }
    assert.doesNotMatch(JSON.stringify(plan.metadata), /never run this|workspace:/);
    // Opening, reopening and Keep read the files again after everything else is gone.
    const again = prepareEditor(snapshot, root);
    assert.deepEqual([again.metadata, again.sources, again.commands], [plan.metadata, plan.sources, plan.commands]);
  });
}

test("moving to another tool doesn't ask the owner again, and npm stays first", () => {
  const plans = tools.map(tool => prepareEditor(repository(tool), root));
  assert.equal(new Set(plans.map(plan => plan.commands)).size, 1);
  // A lockfile npm can't use here is npm's to explain.
  assert.throws(() => prepareEditor({ ...repository("yarn-1"), "package-lock.json": Buffer.from("{}") }, root), /npm/);
});

test("an app with a lockfile of its own stands alone", () => {
  for (const tool of ["pnpm", "yarn-1", "yarn-4", "bun"] as const) {
    const files = repository(tool), lock = lockOf(files);
    const app = { scripts: { dev: "vite" }, dependencies: { react: "19.2.0", "react-dom": "19.2.0" }, devDependencies: { vite: "^7.0.0" },
      resolutions: { scheduler: "0.26.0" } };
    const page = { "src/App.jsx": files[root + "/src/App.jsx"] };
    // The lockfile knows this app as one of its folders, and the folder's own lockfile calls it the top.
    const own = lock === "pnpm-lock.yaml" ? text(files, lock, it => it.replace(/^ {2}\.: \{\}\n/m, "").replace("  apps/shop:", "  .:"))[lock]
      : lock === "bun.lock" ? text(files, lock, it => it.replace(/"shop\//g, '"gone/').replace(/"": \{\n.*\n {4}\},\n/, "").replace('"apps/shop": {', '"": {'))[lock] : files[lock];
    for (const folder of ["", "site"]) {
      const under = folder && folder + "/";
      const plan = prepareEditor(Object.fromEntries(Object.entries({ "package.json": Buffer.from(JSON.stringify(app)), [lock]: own, ...page })
        .map(([path, bytes]) => [under + path, bytes])), folder);
      const { packages } = plan.metadata[under + "package-lock.json"] as { packages: Locked };
      assert.deepEqual([plan.workspaces, packages["node_modules/react"].version, packages["node_modules/react-dom"].version], [[], "19.2.0", "19.2.0"], tool);
      assert(!Object.values(packages).some(it => it.link));
    }
  }
});

test("an app at the top of a repository leaves the folders behind that the repository keeps away", () => {
  const before = repository("pnpm"), shop = JSON.parse(String(before[root + "/package.json"])), top = JSON.parse(String(before["package.json"]));
  const files: Files = { ...before, "package.json": Buffer.from(JSON.stringify({ ...shop, ...top, name: "shop" })), "src/App.jsx": before[root + "/src/App.jsx"], "demo/package.json": Buffer.from("{}"), "demo/part.js": Buffer.from("") };
  for (const path of Object.keys(files)) if (path.startsWith(root + "/")) delete files[path];
  const moved = text(files, "pnpm-lock.yaml", it => it.replace("  .: {}\n\n", "").replace("  apps/shop:", "  .:").replaceAll("link:../../packages/ui", "link:packages/ui"));
  const kept = (files: Files) => Object.keys(prepareEditor(files, "").sources).map(path => path.split("/").slice(0, 2).join("/"));
  const sources = kept(moved);
  for (const folder of ["src/App.jsx", "packages/ui", "packages/words", "demo/part.js"]) assert(sources.includes(folder), folder);
  for (const folder of ["packages/old", "apps/other"]) assert(!sources.includes(folder), folder);
});

test("an override for one package leaves the others alone", () => {
  // What Yarn 4 writes: the package it is for still asks for the old range, and both versions are there.
  const files = text(repository("yarn-4"), "package.json", it => it.replace('"scheduler": "0.26.0"', '"scheduler": "0.26.0", "debug/ms": "2.0.0"'));
  const packages = packagesOf(prepareEditor(files, root));
  const version = (from: string) => packages[found(packages, from, "ms")].version;
  assert.deepEqual([version(found(packages, root, "debug")), version(root)], ["2.0.0", "2.1.3"]);
  // It doesn't answer for a request of the app's own that the lockfile has never seen.
  assert.throws(() => prepareEditor(text(files, root + "/package.json", it => it.replace('"ms": "2.1.3"', '"ms": "^999.0.0"')), root), /was written before ms changed|is missing ms/);
});

test("a folder of the repository comes before a published package with its name", () => {
  // Yarn 1 has no entry for the folder. Here another package also asks for an older, published one.
  const files = text(repository("yarn-1"), "yarn.lock", it => it +
    '\n"@shop/words@^0.9.0":\n  version "0.9.0"\n  resolved "https://registry.yarnpkg.com/@shop/words/-/words-0.9.0.tgz#' + "0".repeat(40) + '"\n');
  const packages = packagesOf(prepareEditor(files, root));
  assert.deepEqual(packages[found(packages, "packages/ui", "@shop/words")], { link: true, resolved: "packages/words" });
});

test("an optional dependency wins over a plain one with its name", () => {
  const files = text(repository("yarn-1"), root + "/package.json", it => it.replace('"devDependencies"', '"optionalDependencies": { "ms": "2.0.0" },\n  "devDependencies"'));
  const packages = packagesOf(prepareEditor(files, root));
  assert.equal(packages[found(packages, root, "ms")].version, "2.0.0");
});

test("two folders can use one name for different packages", () => {
  const isNumber = 'same@npm:is-number@2.0.0:\n  version "2.0.0"\n  resolved "https://registry.yarnpkg.com/is-number/-/is-number-2.0.0.tgz#' + "0".repeat(40) + '"\n\n';
  let files = text(repository("yarn-1"), "yarn.lock", it => it.replace(/^("?)ms@2\.0\.0/m, isNumber + "$1same@npm:ms@2.0.0$1, $1ms@2.0.0"));
  files = text(files, root + "/package.json", it => it.replace('"debug"', '"same": "npm:ms@2.0.0",\n    "debug"'));
  files = text(files, "packages/ui/package.json", it => it.replace('"dependencies": {', '"dependencies": { "same": "npm:is-number@2.0.0",'));
  const packages = packagesOf(prepareEditor(files, root));
  assert.deepEqual([root, "packages/ui"].map(from => packages[found(packages, from, "same")].resolved!.split("/")[3]), ["ms", "is-number"]);
});

test("a package that takes its asker as a peer finds the version that asked", () => {
  const to = (...ids: string[]) => new Map(ids.map(id => [id.split("@")[0], { id }]));
  const packages = new Map([["a@1", ["b@1"]], ["a@2", ["b@1"]], ["other@1", ["a@2"]], ["b@1", []]].map(([id, needs]) =>
    [id as string, { version: (id as string).split("@")[1], needs: to(...needs), ...(id === "b@1" && { peers: ["a"] }) }]));
  const tree = hoist({ folders: new Map([["", to("a@1", "other@1")]]), packages }, "") as Locked;
  const asked = (from: string) => tree[found(tree, found(tree, found(tree, from, "a"), "b"), "a")].version;
  assert.deepEqual([asked(""), asked("node_modules/other")], ["1", "2"]);
});

test("a peer keeps the peers it was given", () => {
  const to = (react: string) => new Map([["react", { id: react }], ["a", { id: "a" }]]), none = new Map();
  const packages = new Map([["react@1", { version: "1", needs: none }], ["react@2", { version: "2", needs: none }],
    ["a", { needs: new Map([["b", { id: "b" }]]), peers: ["react"] }], ["b", { needs: none, peers: ["a"] }]]);
  const tree = hoist({ folders: new Map([["", new Map<string, Target>([...to("react@1"), ["two", { folder: "two" }]])], ["two", to("react@2")]]), packages }, "") as Locked;
  const react = (from: string) => tree[["a", "b", "a", "react"].reduce((at, name) => found(tree, at, name), from)].version;
  assert.deepEqual([react(""), react("two")], ["1", "2"]);
});

test("a repository can list its folders as alternatives", () => {
  const plan = prepareEditor(text(repository("pnpm"), "pnpm-workspace.yaml", it => it.replace("packages/*", "packages/{ui,words}")), root);
  assert.deepEqual(plan.workspaces, folders);
  const inside = workspaces(["{apps,packages/{ui,core-*}}/**", "!packages/ui/{old,tmp}", "tools/{one}"]);
  for (const path of ["apps/web", "packages/ui/new", "packages/core-a/x", "tools/{one}"]) assert(inside(path), path);
  for (const path of ["packages/words", "packages/ui/old", "packages/ui/tmp", "tools/one", "other"]) assert(!inside(path), path);
  for (const list of [["!packages/ui", "packages/*"], ["apps/*", "!packages/ui", "packages/*"]]) {
    assert(!workspaces(list)("packages/ui"));
    assert(workspaces(list)("packages/words"));
  }
  // Too many to read. Leaving some out could let in a folder that one of them keeps away.
  assert(!workspaces(["**", "!" + "{a,b}".repeat(40)])("apps/web"));
  for (const away of ["!packages/[ab]", "!packages/+(a|b)", "!packages/{1..3}", "!packages/\\\\a"]) assert(!workspaces(["packages/*", away])("packages/a"), away);
  const start = performance.now();
  workspaces(["{" + ",".repeat(200_000), "{".repeat(200_000)]);
  assert(performance.now() - start < 1000);
});

test("a folder with another React keeps its packages on that very copy", () => {
  for (const tool of ["pnpm", "yarn-1", "yarn-4"] as const) {
    // A folder without React shares what the app has.
    let files = text(repository(tool), "packages/words/package.json", it => it.replace('"name"', '"dependencies": { "debug": "4.3.4" }, "name"'));
    files = text(files, "packages/ui/package.json", it => it.replace('"ms": "2.0.0"', '"ms": "2.0.0", "react": "18.3.1"'));
    if (tool === "pnpm") files = text(files, "pnpm-lock.yaml", it => it
      .replace("specifier: '*'\n        version: 19.2.0", "specifier: 18.3.1\n        version: 18.3.1").replace("version: 1.6.0(react@19.2.0)", "version: 1.6.0(react@18.3.1)")
      .replace(/  packages\/words: \{\}\n/, "  packages/words:\n    dependencies:\n      debug:\n        specifier: 4.3.4\n        version: 4.3.4\n")
      .replace(/(snapshots:\n)/, "$1\n  use-sync-external-store@1.6.0(react@18.3.1):\n    dependencies:\n      react: 18.3.1\n"));
    const packages = packagesOf(prepareEditor(files, root)), hook = found(packages, "packages/ui", "use-sync-external-store");
    assert.equal(packages[found(packages, "packages/ui", "react")].version, "18.3.1", tool);
    assert.equal(found(packages, hook, "react"), found(packages, "packages/ui", "react"), tool);
    assert.equal(packages[found(packages, root, "react")].version, "19.2.0", tool);
    assert.equal(found(packages, found(packages, root, "react-dom"), "react"), found(packages, root, "react"), tool);
    assert.equal(found(packages, "packages/words", "debug"), found(packages, root, "debug"), tool);
  }
});

test("packages that take each other as peers in a circle still end", () => {
  const needs = (...ids: string[]) => new Map(ids.map(id => [id, { id }]));
  const packages = new Map([["x", { needs: needs("y"), peers: ["y", "z"] }], ["y", { needs: needs("x", "z"), peers: ["x"] }], ["z", { needs: needs("x"), peers: ["y", "x"] }]]);
  const tree = hoist({ folders: new Map([["", needs("x", "y")]]), packages }, "");
  assert(Object.keys(tree).length < 50, String(Object.keys(tree).length));
});

test("a folder can go by another name, and only as its package.json says", () => {
  const alias = (range: string, before = repository("pnpm")) => {
    const files = text(before, root + "/package.json", it => it.replace('"@shop/ui"', `"ui-alias": "${range}",\n    "@shop/ui"`));
    return text(files, "pnpm-lock.yaml", it => it.replace(/(  apps\/shop:\n    dependencies:\n)/, `$1      ui-alias:\n        specifier: ${range}\n        version: link:../../packages/ui\n`));
  };
  for (const range of ["workspace:@shop/ui@*", "workspace:../../packages/ui"]) {
    const packages = packagesOf(prepareEditor(alias(range), root));
    assert.deepEqual(packages[found(packages, root, "ui-alias")], { link: true, resolved: "packages/ui" }, range);
  }
  // Code that Vite's settings import is code the owner says yes to, under any name.
  const asked = (name: string, code: string) => prepareEditor(alias("workspace:@shop/ui@*", { ...repository("pnpm"), [root + "/vite.config.js"]: Buffer.from(`import "${name}";\nexport default {};`),
    "packages/ui/src/plugin.js": Buffer.from(code) }), root).commands;
  for (const name of ["@shop/ui", "ui-alias", "ui-alias/src/plugin.js"]) assert.notEqual(asked(name, "1"), asked(name, "2"), name);
  for (const range of ["workspace:*", "workspace:@shop/words@*"]) assert.throws(() => prepareEditor(alias(range), root), /workspaces don’t name: ui-alias/, range);
});

test("a rule for a version that changed after the lockfile is not opened with the old version", () => {
  for (const tool of tools) {
    const rules = (change: (it: string) => string) => () => prepareEditor(text(repository(tool), "package.json", change), root);
    assert.throws(rules(it => it.replace('"0.26.0"', '"0.25.0"')), /(?:is missing|was written before) scheduler/, tool + ", changed");
    // Yarn 1 lists the ranges themselves, so it still knows what each package gets.
    if (tool === "yarn-1") rules(it => it.replace('"scheduler": "0.26.0"', ""))();
    else assert.throws(rules(it => it.replace('"scheduler": "0.26.0"', "")), /(?:is missing|was written before) scheduler/, tool + ", removed");
    assert.throws(rules(it => it.replace('"scheduler"', '"ms": "3.0.0", "scheduler"')), /(?:is missing|was written before) ms/, tool + ", added");
  }
  // The first rule of a repository counts as much as a later one.
  for (const [tool, field, was] of [["pnpm", '"pnpm": { "overrides": { "ms": "2.0.0" } }', "overrides:\n  scheduler: 0.26.0\n"], ["bun", '"overrides": { "ms": "2.0.0" }', '  "overrides": {\n    "scheduler": "0.26.0",\n  },\n']] as const) {
    const none = text(text(repository(tool), lockOf(repository(tool)), it => it.replace(was, "")), "package.json", it => it.replace(/"(?:pnpm|resolutions)": \{.*\}(?= \})/, '"license": "MIT"'));
    prepareEditor(none, root);
    assert.throws(() => prepareEditor(text(none, "package.json", it => it.replace('"license": "MIT"', field)), root), /was written before ms changed/, tool);
  }
  // pnpm's own settings file can hold the rules too, and can point to the catalog.
  const files = text(text(repository("pnpm"), "package.json", it => it.replace('"pnpm"', '"was"')), "pnpm-workspace.yaml", it => it + "overrides:\n  scheduler: 'catalog:'\ncatalog:\n  scheduler: 0.26.0\n");
  prepareEditor(files, root);
  assert.throws(() => prepareEditor(text(files, "pnpm-workspace.yaml", it => it.replace("0.26.0", "0.25.0")), root), /was written before scheduler changed/);
});

test("a range from the repository's catalog counts as if the folder had written it", () => {
  const point = (files: Files, list = "") => text(files, root + "/package.json", it => it.replace('"debug": "4.3.4"', '"debug": "catalog:' + list + '"'));
  const pnpm = (now: string) => text(text(point(repository("pnpm"), "old"), "pnpm-lock.yaml", it => it.replace("specifier: 4.3.4", "specifier: catalog:old")
    .replace("\nimporters:", "\ncatalogs:\n  old:\n    debug:\n      specifier: 4.3.4\n      version: 4.3.4\n\nimporters:")), "pnpm-workspace.yaml", it => it + "catalogs:\n  old:\n    debug: " + now + "\n");
  const yarn = (now: string) => text(point(repository("yarn-4")), ".yarnrc.yml", it => it + "\ncatalog:\n  debug: " + now + "\n");
  const bun = (now: string) => text(text(point(repository("bun")), "bun.lock", it => it.replace('"debug": "4.3.4"', '"debug": "catalog:"')
    .replace('  "packages": {', '  "catalog": {\n    "debug": "4.3.4",\n  },\n  "packages": {')), "package.json", it => JSON.stringify({ ...JSON.parse(it), catalog: { debug: now } }));
  for (const [tool, files] of Object.entries({ pnpm, yarn, bun })) {
    assert.equal(packagesOf(prepareEditor(files("4.3.4"), root))["node_modules/debug"].version, "4.3.4", tool);
    assert.throws(() => prepareEditor(files("^9.0.0"), root), /(?:is missing debug|was written before debug changed)/, tool);
  }
  // The lockfile has two of this one, and the catalog says which.
  const two = text(text(repository("yarn-4"), root + "/package.json", it => it.replace('"ms": "2.1.3"', '"ms": "catalog:old"')), ".yarnrc.yml", it => it + "\ncatalogs:\n  old:\n    ms: 2.0.0\n");
  assert.equal(packagesOf(prepareEditor(two, root))["node_modules/ms"].version, "2.0.0");
});

test("a package that the lockfile asks for and doesn't have is never another version", () => {
  const without: Partial<Record<typeof tools[number], (it: string) => string>> = {
    pnpm: it => it.replace(/\n  ms@2\.1\.2:\n(?:    .*\n)+/, "\n").replace(/\n  ms@2\.1\.2: \{\}\n/, "\n"),
    "yarn-1": it => it.replace(/\n"?ms@2\.1\.2"?:\n(?:  .*\n)+/, "\n"),
    "yarn-4": it => it.replace(/\n"ms@npm:2\.1\.2":\n(?:  .*\n)+/, "\n"),
  };
  for (const [tool, change] of Object.entries(without)) {
    const files = text(repository(tool as "pnpm"), tool === "pnpm" ? "pnpm-lock.yaml" : "yarn.lock", change);
    assert.throws(() => prepareEditor(files, root), /is missing ms\./, tool);
  }
});

test("a package.json that changed after its lockfile is not opened with the old packages", () => {
  for (const tool of tools) {
    for (const [folder, from, to, why] of [
      [root, '"debug": "4.3.4"', '"debug": "^9.0.0"', /debug/], [root, '"old-ms": "npm:ms@2.0.0"', '"old-ms": "npm:ms@2.1.3"', /old-ms/],
      [root, '"debug": "4.3.4"', '"debug": "latest"', /debug/], [root, '"old-ms": "npm:ms@2.0.0"', '"old-ms": "npm:ms@latest"', /old-ms/],
      ["packages/ui", '"use-sync-external-store": "1.6.0"', '"use-sync-external-store": "^2.0.0"', /use-sync-external-store/],
      [root, tool.startsWith("pnpm") ? '"@shop/ui": "workspace:*"' : '"@shop/ui": "*"', '"@shop/ui": "^999.0.0"', /@shop\/ui/],
      ["packages/words", '"name"', '"dependencies": { "debug": "^9.0.0" },\n  "name"', /debug/],
    ] as const) {
      const files = text(repository(tool), folder + "/package.json", it => it.replace(from, to));
      assert.throws(() => prepareEditor(files, root), (error: Error) => {
        assert.match(error.message, /^This app’s (?:pnpm-lock\.yaml|yarn\.lock|bun\.lock) (?:is missing|was written before) /, tool + " " + to);
        assert.match(error.message, why);
        assert.match(ownerMessage(error.message, 422, "build"), /is out of date/);
        return true;
      }, tool + " " + to);
    }
    // Yarn has both versions of this one, and takes the one that is asked for now.
    const files = text(repository(tool), root + "/package.json", it => it.replace('"ms": "2.1.3"', '"ms": "2.0.0"'));
    if (!tool.startsWith("yarn")) assert.throws(() => prepareEditor(files, root), /was written before ms changed/, tool);
    else assert.equal(packagesOf(prepareEditor(files, root))["node_modules/ms"].version, "2.0.0");
  }
  // A tag that the lockfile has an answer for is fine.
  for (const [tool, key] of [["yarn-1", "debug@"], ["yarn-4", "debug@npm:"]] as const) {
    const files = text(text(repository(tool), root + "/package.json", it => it.replace('"debug": "4.3.4"', '"debug": "latest"')), "yarn.lock", it => it.replace(key + "4.3.4", key + "latest"));
    assert.equal(packagesOf(prepareEditor(files, root))["node_modules/debug"].version, "4.3.4", tool);
  }
  // Yarn 1 writes nothing about folders, so their version decides.
  const ranged = text(repository("yarn-1"), root + "/package.json", it => it.replace('"@shop/ui": "*"', '"@shop/ui": "^1.0.0"'));
  assert.deepEqual(packagesOf(prepareEditor(ranged, root))["node_modules/@shop/ui"], { link: true, resolved: "packages/ui" });
  // pnpm writes an override in place of the request it changes.
  const own = JSON.parse(String(repository("pnpm")[root + "/package.json"])).name;
  const forced = (rule: string, range: string) => prepareEditor(text(text(text(repository("pnpm"), "package.json", it => it.replace('"0.26.0"', '"0.26.0", "' + rule + '": "2.1.3"')), "pnpm-lock.yaml", it => it.replace("scheduler: 0.26.0", "scheduler: 0.26.0\n  '" + rule + "': 2.1.3")), root + "/package.json", it => it.replace('"ms": "2.1.3"', '"ms": "' + range + '"')), root);
  for (const [rule, range] of [["ms", "^999.0.0"], ["ms@2", "^2.0.0"], ["ms@>1", "^2.0.0"], [own + ">ms", "^999.0.0"], [own + "@1>ms@2", "^2.0.0"]])
    assert.equal(packagesOf(forced(rule, range))["node_modules/ms"].version, "2.1.3", rule);
  // A rule for other versions, or for another package's request, says nothing about this one.
  for (const [rule, range] of [["ms@2", "^999.0.0"], ["ms@<2", "^2.0.0"], ["debug>ms", "^2.0.0"], ["ms@2", "latest"]])
    assert.throws(() => forced(rule, range), /was written before ms changed/, rule);
});

test("only public packages and declared folders, each with a reason the owner can use", () => {
  const pnpm = repository("pnpm"), yarn = repository("yarn-4"), classic = repository("yarn-1"), bun = repository("bun");
  const native = '\n"acme-native@npm:1.0.0":\n  version: 1.0.0\n  resolution: "acme-native@npm:1.0.0"\n  conditions: os=linux\n  languageName: node\n  linkType: hard\n';
  const ms = /(ms@2\.1\.3:\n {4}resolution: \{)integrity: [^}]+\}/;
  for (const [what, files, why] of [
    ["a file from somewhere else", text(pnpm, "pnpm-lock.yaml", it => it.replace(ms, "$1tarball: https://example.invalid/ms.tgz}")), /isn’t on the public npm registry: ms/],
    ["a package without a checksum", text(pnpm, "pnpm-lock.yaml", it => it.replace(ms, "$1}")), /without a checksum: ms/],
    ["another registry in Yarn 1", text(classic, "yarn.lock", it => it.replace("https://registry.yarnpkg.com/ms/-/ms-2.1.3.tgz", "https://example.invalid/ms-2.1.3.tgz")), /public npm registry: ms/],
    ["a repository in Yarn 4", text(yarn, "yarn.lock", it => it.replace('resolution: "ms@npm:2.1.3"', 'resolution: "ms@https://example.invalid/ms.git#commit=1"')), /public npm registry: ms/],
    ["a company's registry for everything", { ...yarn, ".yarnrc.yml": Buffer.from("npmRegistryServer: https://npm.example.invalid\n") }, /public npm registry/],
    ["a repository in Bun", text(bun, "bun.lock", it => it.replace(/"shop\/ms": \[.*\],/, '"shop/ms": ["ms@github:vercel/ms#1c6264b", {}, "vercel-ms-1c6264b"],')), /public npm registry: ms/],
    ["a folder nobody declared", text(pnpm, "pnpm-workspace.yaml", it => it.replace("packages/*", "packages/ui")), /workspaces don’t name: @shop\/words/],
    ["a lockfile older than package.json", text(pnpm, "apps/shop/package.json", it => it.replace('"debug"', '"brand-new": "1.0.0",\n    "debug"')), /pnpm-lock\.yaml is missing brand-new/],
    ["a lockfile with a merge conflict", text(yarn, "yarn.lock", it => "<<<<<<< HEAD\n" + it), /can’t read this app’s yarn\.lock/],
    ["a lockfile from Yarn 3", text(yarn, "yarn.lock", it => it.replace("cacheKey: 10c0", "cacheKey: 8")), /comes from Yarn 2 or 3/],
    // Yarn can know a company's registry from outside the repository. Without a checksum, its package can't be told from a public one.
    ["a package that nothing public asks for, without a checksum", text(yarn, "yarn.lock", it => it.replace(/(resolution: "ms@npm:2\.1\.3"\n)  checksum: .*\n/, "$1")), /without a checksum: ms/],
    ["a rule that the lockfile doesn't have yet", text(yarn, "package.json", it => it.replace('"scheduler": "0.26.0"', '"scheduler": "0.26.0", "debug/ms": "2.1.1"')), /yarn\.lock is missing ms/],
    // A rule of the repository can put such a package under a public one.
    ["a package that a rule puts in a public one's place, without a checksum", text(text(yarn, "package.json", it => it.replace('"scheduler": "0.26.0"', '"scheduler": "0.26.0", "debug/ms": "npm:acme-native@1.0.0"')), "yarn.lock", it => it + native.replace("acme-native@npm:", "ms@npm:acme-native@")), /without a checksum: acme-native/],
    ["a package that an extension adds to a public one, without a checksum", { ...text(yarn, "yarn.lock", it => it.replace(/(resolution: "debug@npm:4\.3\.4"\n {2}dependencies:\n)/, '$1    acme-native: "npm:1.0.0"\n') + native),
      ".yarnrc.yml": Buffer.from('packageExtensions:\n  "debug@*":\n    dependencies:\n      acme-native: "1.0.0"\n') }, /without a checksum: acme-native/],
    ["a checksum Studio can't read", text(yarn, "yarn.lock", it => it.replace(/(resolution: "ms@npm:2\.1\.3"\n  checksum: )10c0/, (_, before) => before + "8")), /without a checksum: ms/],
    ["a pnpm lockfile Studio doesn't know", text(pnpm, "pnpm-lock.yaml", it => it.replace("'9.0'", "'5.4'")), /can’t read this app’s pnpm-lock\.yaml/],
    ["Bun's old lockfile", { ...Object.fromEntries(Object.entries(bun).filter(([path]) => path !== "bun.lock")), "bun.lockb": Buffer.from([0]) }, /can’t read bun\.lockb/],
    ["an app without React", text(classic, "apps/shop/package.json", it => it.replace(/.*"(?:react|@shop).*\n/g, "").replace('"npm:ms@2.0.0",', '"npm:ms@2.0.0"')), /React app/],
  ] as const) assert.throws(() => prepareEditor(files, root), (error: Error & { status?: number }) => {
    assert.match(error.message, why, what);
    assert.equal(error.status, 422, what);
    const said = ownerMessage(error.message, 422, "build");
    assert.notEqual(said, ownerMessage("something else", 422, "build"), what + " needs its own sentence");
    assert.doesNotMatch(said, /sandbox|lockfile|[<>]|example\.invalid|brand-new/, what);
    return true;
  }, what);
  // A scope of one's own only matters to the packages in it.
  prepareEditor({ ...yarn, ".yarnrc.yml": Buffer.from('npmScopes:\n  acme:\n    npmRegistryServer: "https://npm.example.invalid"\n') }, root);
});

test("Yarn 4 packages are checked before they are installed", async t => {
  await buildEditorRunner(process.cwd());
  const dir = mkdtempSync(join(tmpdir(), "studio-yarn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = prepareEditor(repository("yarn-4"), root), packages = packagesOf(plan), yarn = plan.yarn!;
  const ms = found(packages, root, "ms"), native = Object.keys(packages).find(path => path.endsWith("@esbuild/linux-x64"))!;
  /** Another package arrives in place of this one. */
  const swapped = (name: string) => "data:text/javascript," + encodeURIComponent(
    `const real = fetch; globalThis.fetch = (url, init) => real(String(url).includes(${JSON.stringify("/" + name + "/-/")}) ? "https://registry.npmjs.org/ms/-/ms-2.0.0.tgz" : url, init);`);
  const check = async (sums: Record<string, string>, swap?: string) => {
    const target = join(dir, "list.json");
    writeFileSync(target, JSON.stringify({ packages: [ms, native].map(path => ({ path, url: packages[path].resolved })), links: [] }));
    writeFileSync(join(dir, "sums.json"), JSON.stringify(sums));
    await promisify(execFile)(process.execPath, [...(swap ? ["--import", swapped(swap)] : []), "build/yarn-packages.mjs", target, join(dir, "sums.json")],
      { env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
    return (JSON.parse(readFileSync(target, "utf8")) as { packages: { integrity: string }[] }).packages.map(it => it.integrity);
  };
  const pnpm = Object.values(packagesOf(prepareEditor(repository("pnpm"), root)));
  assert.deepEqual(await check(yarn), [ms, native].map(path => pnpm.find(it => it.resolved === packages[path].resolved)!.integrity), "What pnpm's lockfile says about the same downloads");
  await assert.rejects(check({ ...yarn, [ms]: yarn[ms].replace(/.$/, last => last === "0" ? "1" : "0") }), /Wrong checksum for .*ms-2\.1\.3/);
  await assert.rejects(check(yarn, "ms"), /Wrong checksum for .*ms-2\.1\.3/);
  await assert.rejects(check(yarn, "@esbuild/linux-x64"), /Wrong checksum for .*linux-x64/, "npm's signature is for other bytes");
});

test("a design opens, changes and is kept in an app of every tool", { timeout: 400_000 }, async t => {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const build: WorkshopServices["build"] = input => testBuild(input, folders, forbidden, { framework: "vite", measure() {} });
  for (const tool of tools) await t.test(tool, async () => void await journey(browser, { files: repository(tool), root, repo: "test/" + tool, commit: "a".repeat(40), folders, forbidden }, {
    file: "src/App.jsx", name: "default", selector: "h1", text: "Ready in 1 minute", size: 32, edit: 48,
    change: { before: "<h1>", after: "<h1 style={{ fontSize: 48 }}>" },
    async inspect(frame) {
      // Only the older ms, which this folder asks for, doesn't know weeks.
      assert.equal(await frame.locator("p").innerText(), "Tea 1s old");
    },
  }, build));
});
