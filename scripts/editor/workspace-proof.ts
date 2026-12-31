import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { unpack, unpackEditor } from "../../lib/cloud/github";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { checkTarball, prepare } from "../../lib/cloud/runner/plan";

// glob@10 installs aliases whose registry tarballs use the original name.
const aliasPath = "node_modules/string-width-cjs";
const aliasEntry = JSON.parse(readFileSync("scripts/editor/next-workspace/package-lock.json", "utf8")).packages[aliasPath];
assert.equal(aliasEntry.name, "string-width");
checkTarball(aliasPath, aliasEntry);
for (const patch of [
  { resolved: aliasEntry.resolved.replaceAll("string-width", "string-width-cjs") },
  { resolved: aliasEntry.resolved.replace("registry.npmjs.org", "example.invalid") },
  { resolved: aliasEntry.resolved + "?redirect=1" },
  { name: "../string-width", resolved: "https://registry.npmjs.org/../string-width/-/string-width-4.2.3.tgz" },
  { name: "different" }, { integrity: "sha512-wrong" }, { integrity: undefined },
]) assert.throws(() => checkTarball(aliasPath, { ...aliasEntry, ...patch }), /public npm tarballs/);
assert.throws(() => checkTarball("node_modules/../alias", aliasEntry), /public npm tarballs/);
checkTarball("node_modules/alias", { ...aliasEntry, name: "@scope/real",
  resolved: "https://registry.npmjs.org/@scope/real/-/real-4.2.3.tgz" });

const fixture = "scripts/cloud/runner/vite/";
const root = "apps/tea";
const workspaces = ["apps/*", "packages/*", "apps/tea/examples/*"];
const app = JSON.parse(readFileSync(fixture + "package.json", "utf8"));
app.dependencies["@shop/ui"] = "*";
app.scripts.postinstall = "never run this";
const ui = { name: "@shop/ui", version: "1.0.0", dependencies: { colors: "*" }, devDependencies: { unneeded: "*" } };
const colors = { name: "colors", version: "1.0.0", scripts: { prepare: "never run this" } };
const lock = JSON.parse(readFileSync(fixture + "package-lock.json", "utf8"));
const packages = lock.packages;
packages[""] = { workspaces };
for (const [dir, pkg] of [[root, app], ["packages/ui", ui], ["packages/colors", colors], ["packages/private", { name: "unneeded" }]] as const) {
  packages[dir] = pkg;
  packages["node_modules/" + pkg.name] = { link: true, resolved: dir };
}
// A nested dependency must win over the unused copy hoisted for another app.
packages[root + "/node_modules/react-dom"] = packages["node_modules/react-dom"];
packages["node_modules/react-dom"] = { resolved: "unrelated" };
packages["node_modules/unused"] = { resolved: "unrelated" };

const json = (it: unknown) => Buffer.from(JSON.stringify(it));
const secret = Buffer.from("unrelated");
const files: Record<string, Buffer> = {
  "packages/private/package.json": json({ name: "unneeded" }), "packages/private/source.ts": secret,
  "apps/tea/package.json": json(app), "apps/tea/src/Checkout.jsx": readFileSync(fixture + "src/Checkout.jsx"),
  "apps/tea/examples/private/package.json": secret, "apps/tea/examples/private/secret.ts": secret,
  "apps/tea/examples/unused example/package.json": secret, "apps/tea/examples/unused example/index.js": secret,
  "apps/other/package.json": secret, "apps/tea-old/file.ts": secret, "packages/ui-old/index.ts": secret,
  "packages/ui/package.json": json(ui), "packages/ui/index.ts": Buffer.from("export const Label = 1"),
  "packages/colors/package.json": json(colors), "packages/colors/token.css": Buffer.from(":root{--accent:red}"),
  "packages/ui/id_ecdsa": secret, "packages/ui/key.p8": secret, "packages/colors/.env": secret,
  "apps/tea/.npmrc": secret, "packages/colors/node_modules/foo/index.js": secret, "apps/tea/.data/key": secret,
  "keys.json": secret, "unrelated/styles.css": secret, "shared/tool.js": secret,
  "package.json": json({ workspaces, scripts: { install: "never run this" } }),
  "package-lock.json": json(lock),
};

function archive() {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const [name, content] of Object.entries(files)) tar.entry({ name: "repo-sha/" + name }, content);
  tar.finalize();
  return stream;
}

async function proof() {
  const snapshot = await unpackEditor(archive(), root);
  const plan = prepareEditor(snapshot, root);
  assert.deepEqual(plan.workspaces, [root, "packages/ui", "packages/colors"]);
  const config = Buffer.from('import fs from "node:fs"; fs.readFileSync("../../unrelated/styles.css")');
  const scoped = prepareEditor({ ...files, [root + "/vite.config.js"]: config }, root);
  assert.deepEqual(scoped.sharedFiles, []);
  assert.equal(scoped.sources["unrelated/styles.css"], undefined);
  assert.deepEqual(Object.keys(plan.sources).sort(), [
    "apps/tea/package.json", "apps/tea/src/Checkout.jsx", "packages/colors/package.json",
    "packages/colors/token.css", "packages/ui/index.ts", "packages/ui/package.json",
  ]);
  assert.deepEqual(Object.keys(snapshot).sort(), [...Object.keys(plan.sources), "package.json", "package-lock.json"].sort());
  assert.equal(prepareEditor(files, root).pin, prepareEditor(structuredClone(snapshot), root).pin);
  assert.equal(prepareEditor(files, root).pin, plan.pin);
  assert.equal(prepareEditor({ ...files, [root + "/package-lock.json"]: secret }, root).pin, plan.pin);
  assert.equal(prepareEditor({ ...files, "apps/other/index.ts": secret }, root).pin, plan.pin);
  assert.notEqual(prepareEditor({ ...files, "packages/ui/index.ts": secret }, root).pin, plan.pin);
  const objectList = prepareEditor({ ...files, "package.json": json({ workspaces: { packages: workspaces } }) }, root);
  assert.deepEqual(objectList.workspaces, plan.workspaces);
  const online = JSON.stringify(plan.metadata);
  assert.doesNotMatch(online, /unrelated|unneeded|never run this|scripts|packages\/private|\.npmrc|token\.css/);
  assert.match(online, /apps\/tea\/node_modules\/react-dom/);
  assert.match(online, /packages\/colors/);
  assert.match(plan.install, /ci --ignore-scripts/);
  const legacy = await unpack(archive(), root);
  assert(!legacy["package-lock.json"] && !legacy["packages/ui/index.ts"]);
  assert.throws(() => prepare(files, root), /own npm v3 lockfile/);

  const changed = (at: string, value: unknown) => ({
    ...files, "package-lock.json": json({ ...lock, packages: { ...packages, [at]: value } }),
  });
  const bad = (entries: Record<string, Buffer>) => assert.throws(() => prepareEditor(entries, root), /npm|workspace|app root/i);
  const alias = (value: string) => changed("node_modules/react", {
    ...packages["node_modules/react"], peerDependencies: { native: value },
    peerDependenciesMeta: { native: { optional: true } },
  });
  for (const value of ["npm:typescript@>=7.1.2 <7.2.0", "npm:@scope/lib@^1.0.0"])
    assert.equal(prepareEditor(alias(value), root).framework, "vite");
  for (const value of ["npm:../lib@1", "npm:x@file:../x", "npm:x@https://example.invalid/x", "npm:x@npm:y@1",
    "npm:@scope/lib@", "npm:git+ssh://host/x@1", "npm:x@" + "1".repeat(257)]) bad(alias(value));
  for (const target of ["../packages/ui", "/packages/ui", "packages/private", "packages/ui/..", "shared", "packages/.hidden"])
    bad(changed("node_modules/@shop/ui", { link: true, resolved: target }));
  bad(changed("node_modules/react", { ...packages["node_modules/react"], resolved: "https://example.invalid/react.tgz" }));
  bad(changed("node_modules/react", { ...packages["node_modules/react"], integrity: "sha512-wrong" }));
  bad(changed("node_modules/react", { ...packages["node_modules/react"], dependencies: { unneeded: "*" } }));
  bad(changed("packages/ui", { ...ui, dependencies: { unneeded: "*" } }));
  bad({ ...files, "packages/ui/package.json": json({ ...ui, name: "other" }) });
  bad({ ...files, "apps/tea/package.json": json({ ...app, dependencies: { ...app.dependencies, other: "file:../other" } }) });
  bad({ ...files, "package.json": json({ workspaces: ["apps/*"] }) });
  bad({ ...files, "package-lock.json": json({ ...lock, lockfileVersion: 2 }) });
  assert.throws(() => prepareEditor(files, "../apps/tea"), /valid app root/);
  assert.throws(() => prepareEditor(files, ""), /app folder inside this workspace/);
  console.log("PASS workspace archive, transitive links, nested install, sibling and key exclusion, lock and path validation");
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
