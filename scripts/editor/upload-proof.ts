/** Owner file selection, upload boundary and failed imports. All values here are synthetic. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createGzip } from "node:zlib";
import type { Sandbox } from "@vercel/sandbox";
import { pack } from "tar-stream";
import { editable } from "../../lib/cloud/edits";
import { unpack, unpackEditor } from "../../lib/cloud/github";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { runIsolated } from "../../lib/cloud/runner/sandbox";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { testStore } from "../cloud/test-store";
import { testBuild } from "./test-build";

const app = Object.fromEntries(["package.json", "package-lock.json", "index.html", "src/Checkout.jsx"].map(path =>
  [path, readFileSync("scripts/cloud/runner/vite/" + path)]));
const marker = "Fictitious-7xR4pQ83vZ2";
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
function archive(files: Record<string, Buffer>) {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const [path, data] of Object.entries(files)) tar.entry({ name: "test-shop/" + path }, data);
  tar.finalize();
  return stream;
}

const pkg = JSON.parse(app["package.json"].toString());
const lock = JSON.parse(app["package-lock.json"].toString());
lock.packages[""].dependencies["api-key"] = "^1.2.3";
lock.packages["node_modules/api-key"] = {
  version: "1.2.3", resolved: "https://registry.npmjs.org/api-key/-/api-key-1.2.3.tgz",
  integrity: "sha512-" + Buffer.alloc(64).toString("base64"),
};
const normal = {
  "src/env.ts": Buffer.from("export const mode = 'light'"),
  "src/env.js": Buffer.from("export const mode = 'dark'"),
  "env.mjs": Buffer.from("export const production = true"),
  "src/Credentials.tsx": Buffer.from("export function Credentials() { return <form/> }"),
  "src/Secrets.jsx": Buffer.from("export function Secrets() { return <aside/> }"),
  "credentials.module.css": Buffer.from(".label { color: red }"),
  "secrets.module.scss": Buffer.from(".form { display: grid }"),
  "locales/en.json": json({ apiKey: "API key" }),
  "openapi.json": json({ properties: { access_token: { type: "string", description: "Access token" } } }),
  "paths.yaml": Buffer.from("properties:\n  access_token:\n    type: string\n"),
  "package.json": json({ ...pkg, scripts: { ...pkg.scripts, test: "API_KEY=test node test.js" } }),
  "package-lock.json": json(lock),
  "versions.json": json({ apiKey: "^12.34.56", refresh_token: null, private_key: false, token: ["header"] }),
  "labels.json": json({ access_token: "access_token", secretKey: "Secret key", password: "Password", token: "Token" }),
  "tokens.json": json([{ token: "color.bg.primary" }, { token: "color.surface.primary.hover" }]),
  "locales/de.json": json({ apiKey: "API-Schlüssel" }),
  "locales/fr.json": json({ password: "Mot-de-passe" }),
  "form.json": json({ password: "current-password" }),
  "paths.json": json({ token: "/account/token", privateKey: "./certs/local.pem",
    secretKey: "../keys/app.json", password: "config/LoginForm.tsx", clientSecret: "C:\\config\\client.txt" }),
  "aliases.json": json({ dependencies: { "api-key": "npm:@example/helper@^1.2.3", token: "npm:tokens@2.3.4" } }),
  "public/terraform.tfvars": Buffer.from("region = \"us-east-1\"\n"),
  "help/passwords.txt": Buffer.from("How to reset your password\n"),
};
for (const [path, bytes] of Object.entries(normal)) test("keep " + path, async () => {
  const files = { ...app, [path]: bytes };
  assert.deepEqual(prepareEditor(files, "").sources[path], bytes);
  const omitted: string[] = [];
  assert.deepEqual((await unpackEditor(archive(files), "", omitted))[path], bytes);
  assert.deepEqual(omitted, []);
});

const sensitive = {
  "private/a.json": json({ secretKey: marker }),
  "private/b.json": json({ auth: { secretAccessKey: marker } }),
  "private/c.json": json({ password: marker }),
  "private/d.json": json([{ token: marker }]),
  "private/billing.json": json({ stripeSecretKey: marker }),
  "private/repo.json": json({ settings: { githubToken: marker } }),
  "private/checkout.json": json({ unrelated: "sk_live_" + marker }),
  "private/palette.json": json([{ color: "ghp_" + marker }]),
  "private/list.json": json(["github_pat_" + marker]),
  "private/auth.json": json({ accessToken: "a1b2c3d4/FakeOnly8yHl0A==" }),
  "private/config.yaml": Buffer.from("githubToken: " + marker),
  "passwords.txt": Buffer.from("owner:" + marker),
  "terraform.tfvars": Buffer.from('db_password = "' + marker + '"'),
};
for (const [path, bytes] of Object.entries(sensitive)) test("omit " + path, async () => {
  const files = { ...app, [path]: bytes };
  const plan = prepareEditor(files, "");
  assert.deepEqual(plan.omitted, [path]);
  assert(!plan.sources[path]);
  const omitted: string[] = [];
  assert(!(await unpackEditor(archive(files), "", omitted))[path]);
  assert.deepEqual(omitted, [path]);
});

// Play has no omission notice. Keep its original filter both before the
// source cache and at the final SDK write, including the old key exclusions.
const play = { ...app, "config/credentials.json": json({ prompt: "Sign in" }),
  "config/.env.local": Buffer.from(marker), "config/signing.p8": Buffer.from(marker) };
const expected = [...Object.keys(app), "config/credentials.json"].sort();
test("Play archive preserves its existing scope", async () => {
  assert.deepEqual(Object.keys(await unpack(archive(play), "")).sort(), expected);
});
test("Play transfers the same files after network isolation", async () => {
  const paths: string[] = [];
  const session = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown, routes: [],
    async update(policy: { networkPolicy: string }) { this.networkPolicy = policy.networkPolicy; },
    async writeFiles(files: { path: string; content: Buffer }[]) {
      for (const { path, content } of files) {
        assert(!content.includes(marker));
        if (!path.includes("/incoming/")) continue;
        assert.equal(this.networkPolicy, "deny-all");
        paths.push(path.split("/incoming/")[1]);
      }
    },
    async runCommand() { return { wait: async () => ({ exitCode: 0 }) }; },
    async readFile() {
      return Readable.from([json({ image: "data:image/png;base64,iVBORw0KGgoAAA==", width: 1280, height: 800, targets: [] })]);
    },
  };
  await runIsolated({ files: play, rootPath: "", route: "/", theme: "light", reducedMotion: true },
    async () => ({ persistent: false, currentSession: () => session, stop: async () => ({ status: "stopped" }) }) as unknown as Sandbox);
  assert.deepEqual(paths.sort(), expected);
});

// A nested app needs one stylesheet in its Vite config and a second one
// in the predev script. There is no workspace or parent lockfile.
const shared = ["design/assets/scale.css", "design/assets/tokens.css"];
const nested: Record<string, Buffer> = {
  [shared[0]]: Buffer.from(":root{--space:6px}"),
  "design/assets/unused.css": Buffer.from(marker),
  "design/assets/tool.js": Buffer.from(marker),
  "other/package.json": json({ name: "unrelated" }),
  "other/private.css": Buffer.from(marker),
  "web/package.json": json({ ...pkg, scripts: { dev: "vite", predev: "npm run -s sync", sync: "node scripts/sync.mjs" } }),
  "web/package-lock.json": app["package-lock.json"],
  "web/src/Checkout.jsx": app["src/Checkout.jsx"],
  "web/vite.config.ts": Buffer.from(`
    import fs from "node:fs";
    import { fileURLToPath } from "node:url";
    const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
    const theme = fs.readFileSync(here("../design/assets/tokens.css"), "utf8");
    if (!theme.includes("--ink") || !fs.readFileSync("scale.css", "utf8").includes("--space")) throw Error();
    export default {};
  `),
  "web/scripts/sync.mjs": Buffer.from(`
    import fs from "node:fs";
    import path from "node:path";
    import { fileURLToPath } from "node:url";
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const repo = path.resolve(process.env.THEME_PATH || path.join(root, ".."));
    const assets = path.join(repo, "design", "assets");
    const css = "/* generated */" + fs.readFileSync(path.join(assets, "scale.css"), "utf8");
    fs.writeFileSync("scale.css", css);
  `),
  [shared[1]]: Buffer.from(":root{--ink:black}"),
};

test("whatever the Vite config and the preparation import counts as part of the commands", () => {
  const ask = (files: Record<string, string>) =>
    prepareEditor({ ...nested, ...Object.fromEntries(Object.entries(files).map(([path, text]) => ["web/" + path, Buffer.from(text)])) }, "web").commands;
  const counts = (from: string, name: string, file: string, more: Record<string, string> = {}) => {
    const now = (text: string) => ask({ ...more, [from]: `import it from "${name}";\nexport default it;`, [file]: text });
    return now("export default 1") !== now("export default 2");
  };
  for (const [name, file] of [
    ["./build/parts.tsx", "build/parts.tsx"], ["./build/parts.jsx", "build/parts.jsx"], ["./build/parts.mjs", "build/parts.mjs"],
    ["./build/parts", "build/parts.tsx"], ["./build/parts", "build/parts.jsx"], ["./build/parts", "build/parts.ts"],
    ["./build/parts.js", "build/parts.ts"], ["./build/parts.js", "build/parts.tsx"], ["./build", "build/index.jsx"],
  ]) for (const from of ["vite.config.ts", "scripts/sync.mjs"])
    assert(counts(from, from.startsWith("scripts") ? "." + name : name, file), `${from} imports ${name}, which is ${file}`);
  // Each tool picks one of these by its own rules.
  for (const file of ["build/parts.js", "build/parts.tsx"])
    assert(counts("vite.config.ts", "./build/parts", file, { "build/parts.js": "", "build/parts.tsx": "" }), file);
  assert(counts("vite.config.ts", "./build/plugin", "build/plugin/lib/start.js", { "build/plugin/package.json": '{"main":"lib/start.js"}' }), "a folder that is a package");
  assert(counts("build/parts.tsx", "./more", "build/more.jsx", { "vite.config.ts": 'import "./build/parts";' }), "an import of an import");
  const manifest = JSON.parse(nested["web/package.json"].toString());
  const maps = (more: object) => ({ "package.json": JSON.stringify({ ...manifest, name: "@acme/web", ...more }) });
  for (const [name, more] of [
    ["#parts", { imports: { "#parts": "./build/parts.js" } }], ["#build/parts", { imports: { "#build/*": "./build/*.js" } }],
    ["#parts", { imports: { "#parts": { node: ["./build/parts.js"], default: "./build/other.js" } } }],
    ["@acme/web/parts", { exports: { "./parts": { import: "./build/parts.js" } } }], ["@acme/web", { exports: "./build/parts.js" }],
  ] as const) for (const from of ["vite.config.ts", "scripts/sync.mjs"])
    assert(counts(from, name, "build/parts.js", maps(more)), `${from} imports ${name}, as package.json has it`);
  assert(counts("build/start.js", "#parts", "build/parts.js", { "vite.config.ts": 'import "./build/start.js";', "build/package.json": '{"imports":{"#parts":"./parts.js"}}' }), "the nearest package.json");
  assert(!counts("vite.config.ts", "#parts", "build/other.js", maps({ imports: { "#parts": "./build/parts.js", "#other": "./build/other.js" } })), "Nothing imports it by that name");
  assert(!counts("vite.config.ts", "@acme/web/parts", "src/Row.jsx", maps({ exports: { "./parts": "./build/parts.js" } })), "The app's own name isn't all of the app");
  assert(!counts("src/Checkout.jsx", "./Row", "src/Row.jsx"), "Pages are drawn, not run");
  assert(!counts("vite.config.ts", "./build/parts", "build/other.tsx"), "Nothing imports it");

  const runs = (code: string, from = "vite.config.ts") => {
    const now = (text: string) => ask({ [from]: code, "build/parts.js": text });
    return now("export default 1") !== now("export default 2");
  };
  for (const code of [
    'import it from /* a helper */ "./build/parts.js";', 'import it from // a helper\n"./build/parts.js";',
    'export * from /* all of it */ "./build/parts.js";', 'const it = await import(/* @vite-ignore */ `./build/parts.js`);',
    'const it = require(/* as before */ "./build/parts.js");', 'const it = module.require("./build/parts.js");',
    'import it = require(/* as before */ "./build/parts.js");', 'import it from "./build\\u002fparts.js";',
    // Newer than the parser. Whatever runs the code may know it.
    'import defer * as it from "./build/parts.js";', "/* Don't wait */ import defer * as it from \"./build/parts.js\"; // It's large",
  ]) assert(runs(code), code);
  assert(runs('const it = <b/>; import("./build/parts.js");', "vite.config.js"), "JSX in a .js file");
  for (const code of ['// import it from "./build/parts.js";', 'import type { It } from "./build/parts.js";', 'const from = "./build/parts.js";'])
    assert(!runs(code), code);
});

test("nested Vite config and predev read only the named styles after network isolation", async () => {
  const files = await unpackEditor(archive(nested), "web");
  assert.deepEqual(Object.keys(files).filter(p => !p.startsWith("web/")).sort(), shared);
  const plan = prepareEditor(files, "web");
  assert.deepEqual(plan.sharedFiles, shared);
  assert.deepEqual(plan.workspaces, []);
  assert.deepEqual(plan.generators, ["scripts/sync.mjs"]);
  assert.doesNotMatch(JSON.stringify(plan.metadata), /design|--space|--ink/);
  assert(shared.every(path => !editable(path, "web")));
  const commands = (path: string, text: string) => prepareEditor({ ...nested, [path]: Buffer.from(text) }, "web").commands;
  for (const path of [...shared, "design/assets/unused.css"]) assert.equal(commands(path, "changed"), plan.commands, "Styles are read, never run");
  const { [shared[1]]: _, ...fewer } = nested;
  assert.notEqual(prepareEditor(fewer, "web").commands, plan.commands, "A file from outside the app is copied along only after the owner saw it");
  const script = nested["web/scripts/sync.mjs"] + "\nconsole.log('more');";
  assert.notEqual(commands("web/scripts/sync.mjs", script), plan.commands);

  const commit = "b".repeat(40), repo = "test/nested";
  const { auth, project, projectId } = await testStore(commit, repo, "web");
  let source = nested;
  const services: WorkshopServices = {
    store: cloudStore(auth as never, project), origin: "https://studio.invalid", role: "owner", head: async () => commit,
    source: async () => source,
    build(input) {
      assert.deepEqual(Object.keys(input.files).sort(), Object.keys(files).sort());
      return testBuild(input, ["web", "design/assets"], /unused\.css|tool\.js|private\.css|Fictitious-/,
        { framework: "vite", measure() {} });
    },
  };
  const catalog = await hostedSession(services, { action: "catalog", projectId, words: "Checkout" }) as Catalog;
  assert.deepEqual(catalog.sharedFiles, shared);
  assert.doesNotMatch(catalog.install, /#|\.css/, "The npm command stays exactly what runs");
  const { name, file } = catalog.candidates[0];
  const request = hostedRequest.parse({ action: "build", projectId, entry: { name, file }, runs: catalog.key });
  source = { ...nested, "web/scripts/sync.mjs": Buffer.from(script) };
  const asked = (await hostedSession(services, request) as { catalog: Catalog }).catalog;
  assert(asked.allowed === "changed" && asked.key !== catalog.key, "Another script is shown before anything runs");
  assert.equal(await services.store.latest(), undefined);
  source = nested;
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  await hostedSession(services, request);
  assert(await services.store.latest());
});

test("extra styles use the editor secret filter and cannot expand into other files or folders", async () => {
  const read = 'import { readFileSync as read } from "node:fs";\n';
  const files = {
    ...nested,
    "web/vite.config.js": Buffer.from(read + `
      read("../design/assets/tokens.css");
      read("../design/assets/id_rsa.css");
      read("../design/assets/key.css");
      read("../design/assets/renamed.css");
      read("../design/assets/tool.js");
      read("../other/private.css");
      read("../other/key.css");
      read("../node_modules/unused.css");
      read("../design/.hidden/theme.css");
      read("/design/assets/unused.css");
      read("../../design/assets/unused.css");
      read("../design/assets/" + process.env.NAME);
      if (false) read("../design/assets/unused.css");
      // read("../design/assets/unused.css");
      const text = 'read("../design/assets/unused.css")';
      function unused() { read("../design/assets/unused.css") }
    `),
    "web/vite.config.ts": Buffer.from(read + 'read("../design/assets/unused.css");'),
    "web/scripts/not-run.mjs": Buffer.from(read + 'read("../design/assets/unused.css");'),
    "design/assets/id_rsa.css": Buffer.from(marker),
    "design/assets/key.css": Buffer.from("-----BEGIN PRIVATE KEY-----\n" + marker),
    "design/assets/renamed.css": json({ type: "service_account", private_key: marker }),
    "other/key.css": json({ api_key: marker }),
    "node_modules/unused.css": Buffer.from(marker),
    "design/.hidden/theme.css": Buffer.from(marker),
    "design/assets/unrelated.key": Buffer.from(marker),
  };
  const omitted: string[] = [];
  const snapshot = await unpackEditor(archive(files), "web", omitted);
  assert.deepEqual(omitted, ["design/assets/id_rsa.css", "design/assets/key.css", "design/assets/renamed.css"]);
  assert.deepEqual(Object.keys(snapshot).filter(p => !p.startsWith("web/")).sort(), shared);
  assert.deepEqual(prepareEditor(files, "web").omitted, omitted);
  assert.deepEqual(prepareEditor(snapshot, "web", omitted).omitted, omitted);
  assert.deepEqual(prepareEditor(files, "web"), prepareEditor(snapshot, "web", omitted));
});

test("top-level config reads resolve from the config, predev reads from the app or script", () => {
  const files = {
    ...nested,
    "web/package.json": json({ ...pkg, scripts: { dev: "vite", predev: "node scripts/sync.cjs" } }),
    "web/scripts/sync.cjs": Buffer.from(
      'const {readFileSync: read} = require("node:fs"); const path = require("path");' +
      'read(path.resolve(__dirname, "../../design/assets/scale.css"));' +
      'read(process.env.HOME || "../design/assets/unused.css");'),
  };
  for (const [ext, config] of [
    ["ts", 'import { readFileSync } from "fs"; export default { css: { value: readFileSync(new URL("../design/assets/tokens.css", import.meta.url)) } };'],
    ["js", 'import * as fs from "node:fs"; export default defineConfig({ value: fs.readFileSync("../design/assets/tokens.css", "utf8").trim() });'],
    ["mjs", 'import {join} from "node:path"; import fs from "fs"; fs.readFileSync(join(process.cwd(), "..", "design/assets/tokens.css"));'],
    ["cjs", 'const fs = require("fs"); module.exports = { value: fs.readFileSync("../design/assets/tokens.css") };'],
  ]) {
    const app: Record<string, Buffer> = { ...files, ["web/vite.config." + ext]: Buffer.from(config) };
    if (ext === "cjs") delete app["web/vite.config.ts"];
    assert.deepEqual(prepareEditor(app, "web").sharedFiles, shared, ext);
  }
});

test("a standalone Next app only gets the stylesheet its predev reads, even with a Vite config", () => {
  const next = JSON.parse(readFileSync("scripts/cloud/runner/next/package.json", "utf8"));
  const plan = prepareEditor({
    ...nested,
    "web/package.json": json({ ...next, scripts: { ...next.scripts, predev: "node scripts/sync.mjs" } }),
    "web/package-lock.json": readFileSync("scripts/cloud/runner/next/package-lock.json"),
  }, "web");
  assert.equal(plan.framework, "next");
  assert.deepEqual(plan.sharedFiles, [shared[0]]);
  assert.equal(plan.sources[shared[1]], undefined);
});

test("an invalid path, fake read or oversized group cannot expand the upload", () => {
  const plan = (config: string, extra: Record<string, Buffer> = {}) => prepareEditor({
    ...nested, ...extra, "web/package.json": app["package.json"], "web/vite.config.ts": Buffer.from(config),
  }, "web");
  assert.deepEqual(plan('import fs from "./fixture"; fs.readFileSync("../design/assets/unused.css");').sharedFiles, []);
  const read = 'import fs from "node:fs"; ';
  assert.deepEqual(plan(read + 'import URL from "./local"; fs.readFileSync(new URL("../design/assets/unused.css", import.meta.url));').sharedFiles, []);
  assert.deepEqual(plan('const require = fake; require("fs").readFileSync("../design/assets/unused.css");').sharedFiles, []);
  assert.deepEqual(plan('const { load: require } = fake; require("fs").readFileSync("../design/assets/unused.css");').sharedFiles, []);
  assert.deepEqual(plan(read + 'fs.readFileSync("../design/assets/unused.css"').sharedFiles, []);
  const many = Array.from({ length: 17 }, (_, i) => "design/" + i + ".css");
  const config = read + many.map(p => 'fs.readFileSync("../' + p + '");').join("");
  assert.throws(() => plan(config, Object.fromEntries(many.map(p => [p, Buffer.from("body{}")]))), /Too many shared/);
  assert.throws(() => plan(config, { [many[0]]: Buffer.alloc(2_000_001, 65) }), /Too many shared/);
});

test("a real failed import names the omitted file without disclosing its contents", async () => {
  const commit = "a".repeat(40), file = "src/Panel.jsx";
  const { auth, project, projectId } = await testStore(commit, "test/omitted");
  const files = { ...app, "config/secrets.json": json({ secretKey: marker }),
    [file]: Buffer.from('import data from "../config/secrets.json";\nexport default function Panel() { return <p>{data.title}</p> }') };
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  const services: WorkshopServices = {
    store: cloudStore(auth as never, project), origin: "https://studio.invalid", role: "owner", head: async () => commit,
    source: async () => files,
    build(input) {
      assert(!input.files["config/secrets.json"]);
      return testBuild(input, [], /Fictitious-|secrets\.json/, { framework: "vite", measure() {} });
    },
  };
  const result = await hostedSession(services, hostedRequest.parse({ action: "catalog", projectId, words: "Panel" })) as Catalog;
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.omitted, ["config/secrets.json"]);
  const body = hostedRequest.parse({ projectId, action: "build", entry: { file, name: result.candidates[0].name }, runs: result.key });
  await assert.rejects(hostedSession(services, body), (e: Error) => {
    assert.match(e.message, /config\/secrets\.json/);
    assert.doesNotMatch(e.message, /Fictitious-|\.studio-|node_modules|\/tmp\//);
    return true;
  });
  assert.equal(await services.store.latest(), undefined);
});
