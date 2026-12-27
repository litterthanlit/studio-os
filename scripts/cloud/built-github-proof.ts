/** Synthetic GitHub App responses only. No account, writes or network. */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { builtEntry, pinBuild, readBuild, validateBuiltRef, type BuiltLink } from "../../lib/cloud/built/github";
import { computeGitBlobSha } from "../../lib/repo/github-app";
import { CloudError } from "../../lib/cloud/edits";

const link: BuiltLink = { repoKey: "test-owner/cards", repoId: 421, rootPath: "web", installationId: 63 };
const ref = "claude/cards/live";
const commit = "a".repeat(40);
const root = "b".repeat(40), web = "c".repeat(40), dist = "d".repeat(40);
const entry = "web/dist/index.html";
const files = [
  { path: "index.html", data: Buffer.from("<input><script src='scripts/main.js'></script>" + "x".repeat(1_800_000)) },
  { path: "scripts/main.js", data: Buffer.from("document.querySelector('input').value = 'ready'") },
  { path: "styles/tokens.css", data: Buffer.from(":root{--accent:#12c}") },
  { path: "fonts/regular.woff2", data: Buffer.from([0, 0x80, 0xff, 0x00]) },
  { path: "icons/logo.svg", data: Buffer.from("<svg></svg>") },
];
const blobs = files.map(({ data, path }) =>
  ({ path, sha: computeGitBlobSha(data), size: data.length, type: "blob", mode: "100644" }));
const folder = (path: string, sha: string) => ({ path, sha, type: "tree", mode: "040000" });
const excluded = [
  ".env", ".git/config", ".secrets/passwords.json", "credentials.json", "keys.pem", "id_ed25519.json",
  "node_modules/dep/main.js", "main.js.map", "vite.config.js", "src/main.js", "package.json", "tsconfig.json",
  "client.tsx", "../other.js", "x%2fother.js",
].map(path => ({ ...blobs[0], path, sha: "1".repeat(40), size: 5 }));

async function proof() {
  const savedFetch = globalThis.fetch;
  const config = {
    GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "fixture", GITHUB_CLIENT_SECRET: "fixture", GITHUB_CLIENT_ID: "fixture",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      .export({ type: "pkcs8", format: "pem" }).toString(),
  };
  const saved = { ...process.env };
  Object.assign(process.env, config);
  const permissions = { metadata: "read", contents: "read" };
  const responses = new Map<string, unknown>([
    ["", { id: link.repoId, full_name: "Test-Owner/Cards", default_branch: "main", private: true }],
    ["/git/ref/heads/" + ref, { ref: "refs/heads/" + ref, object: { type: "commit", sha: commit } }],
    ["/git/commits/" + commit, { sha: commit, tree: { sha: root } }],
    ["/git/trees/" + root, { sha: root, truncated: false, tree: [folder("web", web)] }],
    ["/git/trees/" + web, { sha: web, truncated: false, tree: [folder("dist", dist), { ...blobs[0], path: "other.js" }] }],
    ["/git/trees/" + dist + "?recursive=1", { sha: dist, truncated: false, tree: [...blobs, ...excluded] }],
  ]);
  blobs.forEach((b, i) => responses.set("/git/blobs/" + b.sha, {
    sha: b.sha, size: b.size, encoding: "base64", content: files[i].data.toString("base64").replace(/.{60}/g, "$&\n"),
  }));
  const requests: string[] = [];
  let wrongPermissions = false;
  const prefix = "https://api.github.com/repos/" + link.repoKey;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.github.com/app/installations/63/access_tokens") {
      assert.equal(init?.method, "POST");
      assert.deepEqual(JSON.parse(String(init?.body)), { permissions });
      requests.push("mint");
      return Response.json({ token: "trial-only", permissions: wrongPermissions ? { ...permissions, issues: "write" } : permissions });
    }
    assert.ok(url.startsWith(prefix));
    assert.equal(init?.method ?? "GET", "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer trial-only");
    const path = url.slice(prefix.length);
    requests.push(path);
    return responses.has(path) ? Response.json(responses.get(path)) : new Response(null, { status: 404 });
  };
  try {
    assert.equal(builtEntry("."), "index.html");
    assert.equal(builtEntry("./web/dist/"), entry);
    assert.equal(builtEntry("./" + entry), entry);
    assert.equal(validateBuiltRef("refs/heads/" + ref), ref);
    for (const bad of ["", "/", "/tmp/app", "web/../sibling", "web/%2e%2e", "web\\tmp", "web/.git", "web//dist"])
      assert.throws(() => builtEntry(bad), CloudError);
    for (const bad of ["", "HEAD", "refs/tags/v1", "feat/../dev", "topic//test", "x%2fy", "main~1", "x#?"])
      assert.throws(() => validateBuiltRef(bad), CloudError);
    await assert.rejects(() => pinBuild(link, ref, "web-other/dist"), /linked app/);
    await assert.rejects(() => readBuild(link, commit, "web-other/dist/index.html"), /linked app/);
    await assert.rejects(() => readBuild(link, ref, entry), /pinned/);
    assert.equal(requests.length, 0);
    const pinned = await pinBuild(link, ref, "./web/dist");
    assert.deepEqual(pinned, { sha: commit, entry, omitted: excluded.map(file => file.path) });
    assert.ok(!requests.some(r => r.includes("/blobs/")));
    responses.delete("/git/ref/heads/" + ref); // The branch no longer exists.
    requests.length = 0;
    assert.deepEqual(await readBuild(link, pinned.sha, pinned.entry), files);
    assert.deepEqual(requests.slice(0, 2), ["mint", ""]);
    assert.ok(!requests.some(r => r.includes("/ref/")));
    assert.equal(requests.filter(r => r.includes("/blobs/")).length, files.length);
    assert.deepEqual(await pinBuild(link, commit.toUpperCase(), entry), pinned);
    console.log("PASS · private branch, immutable commit, scoped folder, 1.8 MB HTML, JS, CSS, SVG and binary font");

    const read = () => readBuild(link, commit, entry);
    const tree = "/git/trees/" + dist + "?recursive=1";
    const original = responses.get(tree);
    for (const entries of [[], [...blobs, blobs[0]], [...blobs, { ...blobs[1], path: "big.js", size: 2_000_000 }],
      [...blobs, { ...blobs[1], path: "link", mode: "120000" }], [...blobs, { ...folder("nested", web), mode: "160000", type: "commit" }],
      [...blobs, ...Array.from({ length: 128 }, (_, i) => ({ ...blobs[1], path: i + ".js" }))]]) {
      responses.set(tree, { sha: dist, truncated: false, tree: entries });
      requests.length = 0;
      await assert.rejects(read, CloudError);
      assert.ok(!requests.some(r => r.includes("/blobs/")));
    }
    responses.set(tree, { sha: dist, truncated: true, tree: blobs });
    await assert.rejects(read, /matching/);
    responses.set(tree, original);
    const broken = blobs[1];
    responses.set("/git/blobs/" + broken.sha, {
      sha: broken.sha, size: broken.size, encoding: "base64", content: Buffer.alloc(broken.size).toString("base64"),
    });
    await assert.rejects(read, /matching/);
    responses.set("/git/trees/" + web, { sha: web, truncated: false, tree: [{ ...blobs[0], path: "dist", mode: "120000" }] });
    await assert.rejects(read, /matching/);
    console.log("PASS · reject symlinks, gitlinks, missing or duplicate entry, oversize, truncation and wrong blob bytes");

    for (const meta of [{ id: 1, full_name: link.repoKey }, { id: link.repoId, full_name: "someone-else/cards" }, undefined]) {
      if (meta) responses.set("", meta);
      else responses.delete("");
      requests.length = 0;
      await assert.rejects(read, /read-only/);
      assert.deepEqual(requests, ["mint", ""]);
    }
    wrongPermissions = true;
    requests.length = 0;
    await assert.rejects(read, /read-only/);
    assert.deepEqual(requests, ["mint"]);
    console.log("PASS · recheck identity, revocation and forbidden write permissions before serving bytes");
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(config)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
