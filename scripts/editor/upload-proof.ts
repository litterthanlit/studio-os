/** Owner file selection, upload boundary and failed imports. All values here are synthetic. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createGzip } from "node:zlib";
import type { Sandbox } from "@vercel/sandbox";
import { pack } from "tar-stream";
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
  const { pin, name } = result.candidates[0];
  const body = hostedRequest.parse({ projectId, action: "build", entry: { file, name }, pin });
  await assert.rejects(hostedSession(services, body), (e: Error) => {
    assert.match(e.message, /config\/secrets\.json/);
    assert.doesNotMatch(e.message, /Fictitious-|\.studio-|node_modules|\/tmp\//);
    return true;
  });
  assert.equal(await services.store.latest(), undefined);
});
