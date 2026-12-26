/** In-memory tarballs and fetch only. No account, git commands, environment credentials or network. */
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { pack, type Headers as TarHeader } from "tar-stream";
import { publisher, unpack } from "../../lib/cloud/github";
import type { CloudLink } from "../../lib/cloud/store";

const link: CloudLink = {
  repoKey: "test-owner/mock-project", repoId: 123, installationId: 456,
  baseSha: "1".repeat(40), branch: "main", rootPath: "app",
};
const file = "app/app.css";
const files = {
  [file]: Buffer.from("button { padding: 14px; scale: .94 }\n"),
  "app/unrelated.tsx": Buffer.from("This file must never be published"),
};
const draft = {
  optionId: "B", digest: "b".repeat(64),
  edits: [
    { path: file, find: "12px", replace: "14px" },
    { path: file, find: ".97", replace: ".94" },
  ],
};
const ref = "studio/" + draft.digest;
const commit = "2".repeat(40);
const tree = "3".repeat(40);
const baseTree = "4".repeat(40);
const expectedUrl = "https://github.com/" + link.repoKey + "/pull/1";
const secret = crypto.randomUUID();

function tar(entries: TarHeader[]) {
  const packed = pack();
  const stream = packed.pipe(createGzip());
  for (const header of entries) packed.entry(header, header.type ? "" : "sample");
  packed.finalize();
  return stream;
}

async function archives() {
  const entries = [
    { name: "source/", type: "directory" as const },
    { name: "source/app/src/pages/[...slug].tsx" }, { name: "source/another/package.json" },
    ...[".env", ".env.local", ".git/config", ".npmrc", ".ssh/id_ed25519", "nested/tls.key",
      "node_modules/sample/index.js", "nested/.netrc"].map(name => ({ name: "source/app/" + name })),
  ];
  const accepted = await unpack(tar(entries), "app");
  assert.deepEqual(Object.keys(accepted), ["app/src/pages/[...slug].tsx"]);
  assert.equal(Buffer.from(Object.values(accepted)[0]).toString(), "sample");
  const invalid: TarHeader[][] = [
    [{ name: "source/app/src", type: "symlink", linkname: "other" }],
    [{ name: "source/app/src", type: "link", linkname: "other" }],
    [{ name: "source/app/src", type: "fifo" }],
    [{ name: "source/app/../other.js" }],
    [{ name: "source/app/./bad.css" }],
    [{ name: "source/app//file" }],
    [{ name: "source/app/dir\\file.js" }],
    [{ name: "/absolute/path" }],
    [{ name: "source/app/x.ts" }, { name: "source/app/x.ts" }],
  ];
  for (const test of invalid) {
    await assert.rejects(() => unpack(tar(test), "app"), /archive path|repository entry/i, test[0].name);
  }
  await assert.rejects(() => unpack(Readable.from([Buffer.from("invalid archive")]), "app"));
  console.log("PASS · archive root, secrets, dynamic routes, links, traversal, collisions and malformed archive");
}

function fakeGitHub() {
  const state = {
    writes: [] as string[], createdRef: false, createdPr: false, stale: false,
    wrongTree: false, wrongParent: false, wrongRef: false, wrongRepo: false, duplicate: false,
    truncated: false, extraChange: false, executable: false, ready: false, wrongBase: false,
    ambiguous: "" as "" | "branch" | "pull", close: false, invalidLink: false,
    prBase: link.baseSha,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const prefix = "/repos/" + link.repoKey;
    assert.equal(url.origin, "https://api.github.com");
    assert.ok(url.pathname.startsWith(prefix + "/"));
    assert.equal(init?.redirect, "manual");
    assert.ok(new Headers(init?.headers).get("authorization") === "Bearer " + secret);
    const endpoint = url.pathname.slice(prefix.length);
    const method = init?.method ?? "GET";
    assert.ok(method === "GET" || method === "POST");
    const data = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (method === "POST") state.writes.push(endpoint);
    const branch = { ref: "refs/heads/" + ref, object: { sha: commit, type: "commit" } };
    const repo = { id: link.repoId, full_name: link.repoKey };
    const tip = state.stale ? "5".repeat(40) : link.baseSha;
    const pr = {
      number: 1, draft: !state.ready, state: state.close ? "closed" : "open",
      head: { sha: commit, ref: state.wrongRef ? "different" : ref, repo: state.wrongRepo ? { ...repo, id: 789 } : repo },
      base: { sha: state.wrongBase ? commit : state.prBase, ref: link.branch, repo },
      html_url: state.invalidLink ? "https://invalid.example/link" : expectedUrl,
    };
    switch (method + " " + endpoint) {
      case "GET /commits/" + link.branch:
        return Response.json({ sha: tip });
      case "GET /git/commits/" + link.baseSha:
        return Response.json({ sha: link.baseSha, tree: { sha: baseTree } });
      case "GET /git/trees/" + baseTree:
      case "GET /git/trees/" + tree: {
        assert.equal(url.searchParams.get("recursive"), "1");
        const changed = endpoint.endsWith(tree);
        return Response.json({
          sha: changed ? tree : baseTree, truncated: state.truncated, tree: [
            { path: "app", mode: "040000", type: "tree", sha: (changed ? "8" : "7").repeat(40) },
            { path: file, mode: changed && state.executable ? "100755" : "100644", type: "blob",
              // git hash-object on the exact approved CSS bytes above
              sha: changed ? "f44367e7c28ab4824da310a246aa47fd5752b60a" : "6".repeat(40) },
            { path: "app/unrelated.tsx", mode: "100644", type: "blob",
              sha: (changed && state.extraChange ? "a" : "9").repeat(40) },
          ],
        });
      }
      case "POST /git/trees":
        assert.deepEqual(data, { base_tree: baseTree, tree: [
          { path: file, type: "blob", mode: "100644", content: files[file].toString() },
        ] });
        return Response.json({ sha: tree });
      case "GET /git/ref/heads/" + ref:
        return state.createdRef ? Response.json(branch) : Response.json({}, { status: 404 });
      case "POST /git/commits":
        assert.deepEqual(data.parents, [link.baseSha]);
        assert.equal(data.tree, tree);
        return Response.json({ sha: commit });
      case "POST /git/refs":
        assert.equal(state.createdRef, false, "never replace an existing branch");
        assert.deepEqual(data, { ref: branch.ref, sha: commit });
        state.createdRef = true;
        if (state.ambiguous === "branch") throw new Error("Response lost after creation");
        return Response.json(branch);
      case "GET /git/commits/" + commit:
        return Response.json({ sha: commit, tree: { sha: state.wrongTree ? baseTree : tree },
          parents: [{ sha: state.wrongParent ? commit : link.baseSha }] });
      case "GET /pulls":
        assert.equal(url.searchParams.get("head"), "test-owner:" + ref);
        assert.equal(url.searchParams.get("base"), link.branch);
        assert.equal(url.searchParams.get("state"), "all");
        return Response.json(state.duplicate ? [pr, pr] : state.createdPr ? [pr] : []);
      case "POST /pulls":
        assert.equal(state.createdPr, false, "one draft per decision");
        assert.equal(data.draft, true);
        assert.equal(data.head, ref);
        assert.equal(data.base, link.branch);
        state.createdPr = true;
        state.prBase = pr.base.sha = tip;
        if (state.ambiguous === "pull") throw new Error("Response lost after creation");
        return Response.json(pr);
      default: throw new Error("Unexpected request " + method + " " + endpoint);
    }
  };
  globalThis.fetch = fetch;
  return state;
}

async function exercisePublisher() {
  const settings = {
    STUDIO_CLOUD_PUBLISHER_TOKEN: secret,
    STUDIO_CLOUD_PUBLISH_REPO: link.repoKey,
    STUDIO_CLOUD_PUBLISH_REPO_ID: String(link.repoId),
    STUDIO_CLOUD_PUBLISH_INSTALLATION: String(link.installationId),
    STUDIO_CLOUD_PUBLISH_ENABLED: "1",
  };
  const previous = { ...process.env };
  const originalFetch = globalThis.fetch;
  try {
    Object.assign(process.env, settings);
    for (const name of Object.keys(settings)) {
      delete process.env[name];
      assert.equal(publisher(link), undefined);
      Object.assign(process.env, settings);
    }
    const publish = publisher(link);
    assert.ok(publish);
    const send = () => publish(link, draft, files);
    for (const ambiguous of ["", "branch", "pull"] as const) {
      const state = fakeGitHub();
      state.ambiguous = ambiguous;
      if (ambiguous) await assert.rejects(send);
      assert.equal(await send(), expectedUrl);
      assert.equal(await send(), expectedUrl);
      assert.deepEqual(state.writes.filter(p => p !== "/git/trees"), ["/git/commits", "/git/refs", "/pulls"]);
    }
    console.log("PASS · approved content only, one draft, branch and PR timeouts with safe retries");
    const lost = fakeGitHub();
    lost.ambiguous = "pull";
    await assert.rejects(send, /response lost/i);
    lost.stale = true;
    const originalWrites = lost.writes.slice();
    assert.equal(lost.prBase, link.baseSha, "the draft remembers its creation base");
    assert.equal(await send(), expectedUrl);
    assert.deepEqual(lost.writes, originalWrites);
    // A reply reporting the current base is also valid for this exact patch.
    lost.prBase = "5".repeat(40);
    assert.equal(await send(), expectedUrl);
    assert.deepEqual(lost.writes, originalWrites);
    for (const field of ["wrongTree", "wrongParent", "close", "wrongRef", "wrongRepo", "invalidLink", "duplicate",
      "truncated", "extraChange", "executable", "ready", "wrongBase", "missing"] as const) {
      const state = fakeGitHub();
      state.stale = state.createdRef = true;
      if (field !== "missing") state.createdPr = state[field] = true;
      await assert.rejects(send, /branch|pull request|publication|draft/i, field);
      assert.deepEqual(state.writes, [], field);
    }
    console.log("PASS · moved base recovers only the exact existing draft, without any GitHub write");
    const stale = fakeGitHub();
    stale.stale = true;
    await assert.rejects(send, /branch|sync/i);
    assert.deepEqual(stale.writes, []);
    await assert.rejects(() => publish({ ...link, repoId: 999 }, draft, files), /scope/i);
    assert.deepEqual(stale.writes, []);
    for (const field of ["wrongTree", "wrongParent", "close", "wrongRef", "wrongRepo", "invalidLink", "duplicate"] as const) {
      const state = fakeGitHub();
      state.createdRef = true;
      state.createdPr = !["wrongTree", "wrongParent"].includes(field);
      state[field] = true;
      await assert.rejects(send, /branch|pull request|publication|draft/i, field);
      assert.ok(state.writes.every(p => p === "/git/trees"));
    }
    console.log("PASS · scope, stale base, incorrect existing branch, closed or mismatched prior PR");
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of Object.keys(settings)) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

async function main() {
  await exercisePublisher();
  await archives();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
