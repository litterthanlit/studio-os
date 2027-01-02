import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { unpack, unpackEditor } from "../../lib/cloud/github";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { checkTarball } from "../../lib/cloud/runner/plan";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { runIsolated } from "../../lib/cloud/runner/sandbox";
import type { Sandbox } from "@vercel/sandbox";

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
]) assert.throws(() => checkTarball(aliasPath, { ...aliasEntry, ...patch }), /public npm registry/);
assert.throws(() => checkTarball("node_modules/../alias", aliasEntry), /public npm registry/);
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

function archive(entries = Object.entries(files)) {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const [name, content] of entries) tar.entry({ name: "repo-sha/" + name }, content);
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
  /** What the machine would get. The list of files left out stays with the owner. */
  const sent = (app: Record<string, Uint8Array>) => {
    const { omitted: _, sources, ...rest } = prepareEditor(app, root);
    return { ...rest, sources: Object.fromEntries(Object.entries(sources).map(([path, bytes]) => [path, Buffer.from(bytes).toString()])) };
  };
  for (const same of [files, structuredClone(snapshot), { ...files, [root + "/package-lock.json"]: secret }, { ...files, "apps/other/index.ts": secret }])
    assert.deepEqual(sent(same), sent(snapshot));
  const linked = sent({ ...files, "packages/ui/index.ts": secret });
  assert.notDeepEqual(linked, sent(files));
  assert.equal(linked.commands, plan.commands, "A change to a linked package is an ordinary commit");
  const withDependencies = (names: string[]) => {
    const pkg = { ...ui, dependencies: Object.fromEntries(names.map(name => [name, "*"])) };
    return prepareEditor({ ...files, "packages/ui/package.json": json(pkg),
      "package-lock.json": json({ ...lock, packages: { ...packages, "packages/ui": pkg } }) }, root);
  };
  const wider = withDependencies(["unneeded", "colors"]);
  assert.deepEqual(wider.workspaces, [root, "packages/ui", "packages/private", "packages/colors"]);
  assert.notEqual(wider.commands, plan.commands, "Another folder is copied along only after the owner saw it");
  assert.equal(withDependencies(["colors", "unneeded"]).commands, wider.commands, "The same folders in another order are no news");
  const configured = (path: string, text: string) => prepareEditor({ ...files, [root + "/vite.config.js"]: Buffer.from('import ui from "@shop/ui/vite"; export default ui;'),
    "packages/ui/vite.jsx": Buffer.from('import "colors";'), "packages/colors/index.js": Buffer.from("1"), [path]: Buffer.from(text) }, root).commands;
  const asked = configured("packages/colors/token.css", ":root{}");
  assert.equal(configured("packages/colors/token.css", ":root{--accent:blue}"), asked, "Its styles are read, never run");
  for (const path of ["packages/ui/vite.jsx", "packages/colors/index.js"])
    assert.notEqual(configured(path, "2"), asked, "The Vite config runs " + path);
  const objectList = prepareEditor({ ...files, "package.json": json({ workspaces: { packages: workspaces } }) }, root);
  assert.deepEqual(objectList.workspaces, plan.workspaces);
  const online = JSON.stringify(plan.metadata);
  assert.doesNotMatch(online, /unrelated|unneeded|never run this|scripts|packages\/private|\.npmrc|token\.css/);
  assert.match(online, /apps\/tea\/node_modules\/react-dom/);
  assert.match(online, /packages\/colors/);
  assert.match(plan.install, /ci --ignore-scripts/);
  await play(plan);

  const changed = (at: string, value: unknown) => ({
    ...files, "package-lock.json": json({ ...lock, packages: { ...packages, [at]: value } }),
  });
  const bad = (entries: Record<string, Buffer>) => {
    assert.throws(() => prepareEditor(entries, root), /npm|workspace|app root/i);
    assert.throws(() => preparePlan(entries, root), { status: 422 });
  };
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

/** Play opens the same workspace with the same bytes, and nothing more. */
async function play(editor: ReturnType<typeof prepareEditor>) {
  const snapshot = await unpack(archive(), root);
  assert.deepEqual(Object.keys(snapshot).filter(path => !path.startsWith(root + "/")).sort(), [
    "package-lock.json", "package.json", "packages/colors/package.json", "packages/colors/token.css",
    "packages/ui/index.ts", "packages/ui/package.json",
  ]);
  const plan = preparePlan(snapshot, root);
  assert.equal(plan.command, "Linked packages from repository: packages/ui, packages/colors\n" +
    "node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort --port 4137");
  assert.equal(preparePlan({ ...snapshot, [root + "/src/Checkout.jsx"]: Buffer.from("export default null") }, root).digest, plan.digest);
  assert.notEqual(preparePlan({ ...snapshot, "packages/ui/package.json": json({ ...ui, version: "1.0.1" }),
    "package-lock.json": json({ ...lock, packages: { ...packages, "packages/ui": { ...ui, version: "1.0.1" } } }) }, root).digest, plan.digest);
  assert.match(preparePlan({ ...snapshot, "packages/ui/api-keys.json": json({}) }, root).command,
    /^Linked packages.*\nLeft out because they may hold keys: packages\/ui\/api-keys\.json\nnode /);

  // Observe the upload boundary without starting a VM or running repository code.
  const online: Record<string, string> = {};
  const uploaded: string[] = [];
  const commands: string[] = [];
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown, routes: [],
    async update(policy: { networkPolicy: string }) { this.networkPolicy = policy.networkPolicy; },
    async writeFiles(batch: { path: string; content: Buffer }[]) {
      for (const { path, content } of batch) {
        const [, name] = path.split("/vercel/sandbox/incoming/");
        if (name) {
          assert.equal(this.networkPolicy, "deny-all");
          uploaded.push(name);
        } else if (path.startsWith("/vercel/sandbox/project/")) {
          assert.notEqual(this.networkPolicy, "deny-all");
          online[path.slice("/vercel/sandbox/project/".length)] = content.toString();
        }
      }
    },
    async runCommand({ args, cwd }: { args: string[]; cwd: string }) {
      if (args.includes("studioapp") && args.includes("--")) commands.push(cwd + "> " + args.slice(args.indexOf("CI=1") + 1).join(" "));
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      return Readable.from([Buffer.from(JSON.stringify({ image: "data:image/png;base64,iVBORw0KGgoAAA==", width: 1280, height: 800, targets: [] }))]);
    },
  };
  await runIsolated({ files: { ...snapshot, "packages/ui/api-keys.json": secret }, rootPath: root, route: "/", theme: "light", reducedMotion: false },
    async () => ({ persistent: false, currentSession: () => session, stop: async () => ({ status: "stopped" }) }) as unknown as Sandbox);
  assert.deepEqual(uploaded.sort(), Object.keys(editor.sources).sort());
  assert.deepEqual(online, Object.fromEntries(Object.entries(editor.metadata).map(([path, value]) => [path, JSON.stringify(value)])));
  assert.deepEqual(commands, [
    "/vercel/sandbox/project> npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org",
    "/vercel/sandbox/project> cp -R /vercel/sandbox/incoming/. .",
    "/vercel/sandbox/project/apps/tea> node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort --port 4137",
  ]);

  // An app that Play can't start gets the real cause, from the same archive filter.
  const refusal = async (change: Record<string, Buffer | undefined>, reason: RegExp) => {
    const kept = Object.entries({ ...files, ...change }).filter((entry): entry is [string, Buffer] => !!entry[1]);
    const source = await unpack(archive(kept), root);
    assert.throws(() => preparePlan(source, root), (error: Error & { status?: number }) => reason.test(error.message) && error.status === 422);
  };
  await refusal({ "package-lock.json": undefined, "pnpm-lock.yaml": secret }, /uses pnpm.*npm for now/);
  await refusal({ "package-lock.json": undefined }, /match this app to the workspaces|needs a package-lock/);
  await refusal({ "apps/tea/package.json": json({ ...app, scripts: { dev: "turbo dev" } }) }, /This one runs “turbo dev”/);
  await refusal({ "packages/ui/package.json": json({ ...ui, name: "other" }) }, /match this app to the workspaces/);
  // An app with a good lock of its own keeps it, as before.
  const own = await unpack(archive(Object.entries({ ...files,
    "apps/tea/package.json": readFileSync(fixture + "package.json"), "apps/tea/package-lock.json": readFileSync(fixture + "package-lock.json"),
  })), root);
  assert(Object.keys(own).every(path => path.startsWith(root + "/")));
  assert.equal(preparePlan(own, root).command, "node node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort --port 4137");
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
