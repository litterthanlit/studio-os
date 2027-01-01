/** Synthetic tarballs and a fake GitHub installation, no account or network. */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { buffer } from "node:stream/consumers";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { editorSource, unpack, unpackEditor } from "../../lib/cloud/github";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { withoutSecrets } from "../../lib/cloud/secret-files";
import { ownerMessage } from "../../lib/editor/cloud/owner-errors";
import { likelySecretPath, sampleEnv } from "../../lib/repo/repo-file-filter";

const root = "apps/shop", marker = "omitted-fixture-bytes";
const named = [
  "Secrets.JSON", "config/secrets.production.json", "serviceAccountKey.json", "gcp-service_account.dev.json",
  "server/client_secret_123.json", "tea-firebase-adminsdk-dev-123.json", "app.credentials.yaml",
  "GoogleCredentials.json", "creDentials", ".env.local", ".aws/credentials", ".ssh/id_ed25519",
  "keys/key.p8", "signing.pem", "private-key.json.bak", ".npmrc", "secrets/production.yml",
  "serviceAccountKey", "secrets.local.ts", ".git-credentials", "credentials.json.example",
];
const renamed = {
  "public/tea-123.json": JSON.stringify({ type: "service_account", client_email: marker }),
  "public/data": "\ufeff \n" + JSON.stringify({ private_key: marker }),
  "apps/config.yaml": "type: service_account\nproject_id: " + marker,
  "certs/config.ts": "-----BEGIN RSA PRIVATE KEY-----\n" + marker,
  "downloads/settings.json": JSON.stringify({ installed: { client_secret: marker } }),
  "local.ini": "api_key = " + marker,
};
// Files that only name settings. They were called possible credentials in nearly every project.
const samples = [".env.example", ".env.local.example", ".env.sample", ".env.template", "env.dist", "env.example.txt", "config/example.env"];
const keep = ["src/env.d.ts", "types/secrets.d.mts", "src/SecretCard.tsx", "src/CredentialsForm.jsx", "src/ServiceAccount.tsx", "tokens.css", "design-tokens.json", "public/secretary.json"];
const paths = [...named, ...Object.keys(renamed)].map(p => root + "/" + p).concat(["packages/labels/keys/credentials.json", "packages/content/.env"]).sort();
const files: Record<string, Buffer> = {};
for (const dir of ["", root + "/", "packages/content/", "packages/labels/"])
  files[dir + "package.json"] = readFileSync("scripts/editor/next-workspace/" + dir + "package.json");
files["package-lock.json"] = readFileSync("scripts/editor/next-workspace/package-lock.json");
for (const name of keep) files[root + "/" + name] = Buffer.from("{}");
const safe = Object.keys(files).sort();
for (const path of [...paths, "apps/other/secrets.json", "apps/shop-old/credentials.json", "private/secrets.json"])
  files[path] = Buffer.from(marker);
for (const [file, value] of Object.entries(renamed)) files[root + "/" + file] = Buffer.from(value);
for (const name of samples) files[root + "/" + name] = Buffer.from(`API_KEY=your-key-goes-here-1\nAUTH_SECRET="change_me_32_characters_long"\nSTRIPE_SECRET_KEY=sk_test_...\nNEXT_PUBLIC_SITE=https://shop.test/${marker}`);

function archive(more: Record<string, string> = {}) {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const [path, content] of Object.entries({ ...files, ...more }).reverse()) tar.entry({ name: "test-shop/" + path }, content);
  tar.finalize();
  return stream;
}

async function cache() {
  const previous = globalThis.fetch, env = process.env;
  const link = { repoKey: "test/editor", repoId: 31, installationId: 21, baseSha: "a".repeat(40), branch: "main", rootPath: root };
  const location = "https://codeload.github.com/" + link.repoKey + "/legacy.tar.gz/" + link.baseSha;
  let archives = 0, checks = 0, allowed = true, refused: ResponseInit | undefined;
  try {
    process.env = { ...env, GITHUB_APP_ID: "1", GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "fixture", GITHUB_APP_SLUG: "fixture",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString() };
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://api.github.com/app/installations/21/access_tokens")
        return Response.json({ token: "fixture", permissions: { contents: "read", metadata: "read" } });
      if (url === "https://api.github.com/repos/test/editor") {
        checks++;
        return Response.json({ id: 31, full_name: link.repoKey, default_branch: "main" }, { status: allowed ? 200 : 403 });
      }
      if (url === "https://api.github.com/repos/test/editor/tarball/" + link.baseSha)
        return new Response(null, refused ?? { status: 302, headers: { location } });
      assert.equal(url, location);
      assert(!init?.headers);
      archives++;
      return new Response(new Uint8Array(await buffer(archive())));
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const omitted: string[] = [];
      const snapshot = await editorSource(link, omitted);
      assert.deepEqual(Object.keys(snapshot).sort(), safe);
      assert.deepEqual(omitted, paths);
      omitted.length = 0;
      delete snapshot["package.json"];
    }
    // Work on a page is checked against the commit it was opened from. Only a commit that is gone means newer code.
    const earlier = { ...link, baseSha: "b".repeat(40) };
    const tarball = "https://api.github.com/repos/test/editor/tarball/";
    const answer = globalThis.fetch;
    globalThis.fetch = (input, init) => answer(String(input) === tarball + earlier.baseSha ? tarball + link.baseSha : input, init);
    for (const [reply, expected] of [
      [{ status: 502 }, /GitHub is unavailable.*Try again/],
      [{ status: 403, headers: { "x-ratelimit-remaining": "0" } }, /GitHub is unavailable.*Try again/],
      [{ status: 404 }, /newer code/],
    ] as const) {
      refused = reply;
      await assert.rejects(() => editorSource(earlier, []), (error: Error & { status: number }) => {
        assert.match(ownerMessage(error.message, error.status, "keep"), expected);
        return true;
      });
    }
    globalThis.fetch = answer;
    checks -= 3;
    allowed = false;
    const omitted: string[] = [];
    await assert.rejects(() => editorSource(link, omitted), /Reconnect/);
    assert.deepEqual(omitted, []);
    assert.deepEqual({ archives, checks }, { archives: 1, checks: 3 });
  } finally { globalThis.fetch = previous; process.env = env; }
}

async function proof() {
  for (const path of named) assert(likelySecretPath(path.replaceAll("/", "\\")), path);
  for (const path of keep) assert(!likelySecretPath(path), path);
  for (const path of samples) assert(likelySecretPath(path) && sampleEnv(path) && sampleEnv(path.replaceAll("/", "\\")), path);
  const real = { ".env.example": "export API_KEY=q7Zt0vRk2LmW9sXd4Bn6", ".env.sample": 'STRIPE_SECRET_KEY="sk_live_51Hq7Zt0vRk2LmW9s"', "config/example.env": renamed["certs/config.ts"] };
  for (const [path, text] of Object.entries(real)) {
    const left: string[] = [];
    assert.deepEqual(withoutSecrets({ [path]: Buffer.from(text), "tokens.css": files[root + "/tokens.css"] }, left), { "tokens.css": files[root + "/tokens.css"] });
    assert.deepEqual(left, [path], "A real key in a file of samples is still worth a warning");
  }
  for (const path of [".env", ".env.production", ".env.examples/live", "environment.sample", "credentials.json.example"]) assert(!sampleEnv(path), path);
  const omitted: string[] = [];
  const snapshot = await unpackEditor(archive(), root, omitted);
  assert.deepEqual(omitted, paths);
  assert.deepEqual(Object.keys(snapshot).sort(), safe);
  const warned: string[] = [];
  assert.deepEqual(Object.keys(await unpackEditor(archive(Object.fromEntries(Object.entries(real).map(([path, text]) => [root + "/" + path, text]))), root, warned)).sort(), safe);
  assert.deepEqual(warned, [...paths, ...Object.keys(real).map(path => root + "/" + path)].sort(), "An archive is checked for real keys too");
  // Passing the omission list selects the editor's filtering at extraction.
  const extracted: string[] = [];
  assert.deepEqual(Object.keys(await unpack(archive(), "", extracted)).sort(), safe);
  assert(paths.every(path => extracted.includes(path)));
  const plan = prepareEditor(files, root);
  assert.deepEqual(plan.omitted, paths);
  assert.deepEqual(prepareEditor(snapshot, root), { ...plan, omitted: [] });
  assert(!JSON.stringify(plan.metadata).includes(marker));
  for (const [path, bytes] of Object.entries(plan.sources)) {
    assert(safe.includes(path), path);
    assert(!Buffer.from(bytes).includes(marker), path);
  }
  // An excluded nested workspace stays out even if its own manifest is
  // sensitive and has already been removed from the byte map.
  const pkg = JSON.parse(files["package.json"].toString());
  const lock = JSON.parse(files["package-lock.json"].toString());
  pkg.workspaces.push("apps/shop/examples/*");
  lock.packages[""].workspaces = pkg.workspaces;
  const nested = prepareEditor({
    ...files, "package.json": Buffer.from(JSON.stringify(pkg)), "package-lock.json": Buffer.from(JSON.stringify(lock)),
    "apps/shop/examples/private/package.json": Buffer.from(JSON.stringify({ private_key: marker })),
    "apps/shop/examples/private/secrets.json": Buffer.from(marker),
    "apps/shop/examples/private/source.js": Buffer.from(marker),
  }, root);
  assert.deepEqual(nested.omitted, paths);
  assert(!nested.sources["apps/shop/examples/private/source.js"]);
  for (const path of ["package.json", "package-lock.json", "apps/shop/package.json", "packages/content/package.json"]) {
    assert.throws(() => prepareEditor({ ...files, [path]: Buffer.from(JSON.stringify({ private_key: marker })) }, root),
      (error: Error) => error.message.includes("left out " + path) && !error.message.includes(marker));
  }
  const vite = Object.fromEntries(["package.json", "package-lock.json"].map(p => [p, readFileSync("scripts/cloud/runner/vite/" + p)]));
  assert.deepEqual(prepareEditor({ ...vite, "secrets.json": Buffer.from(marker), "public/key": Buffer.from(renamed["public/data"]) }, "").omitted,
    ["public/key", "secrets.json"]);
  await cache();
  console.log("PASS · secret names and renamed keys omitted before caching, scoped paths, safe manifests, access rechecked on cache hits");
}
proof().catch(error => { console.error(error); process.exitCode = 1; });
