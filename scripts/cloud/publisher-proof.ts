/** In-memory tarballs, Convex handlers, synthetic frames and simulated GitHub. No account or network. */
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import sharp from "sharp";
import { pack, type Headers as TarHeader } from "tar-stream";
import { api } from "../../convex/_generated/api";
import { draftRequest } from "../../app/cloud/agent-draft";
import { publisher, unpack } from "../../lib/cloud/github";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudLink } from "../../lib/cloud/store";
import type { CloudAction, CloudResponse } from "../../lib/cloud/types";
import { testStore } from "./test-store";

const link: CloudLink = {
  repoKey: "test-owner/mock-project", repoId: 20, installationId: 17,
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

function fakeGitHub(digest = draft.digest) {
  const ref = "studio/" + digest;
  const state = {
    writes: [] as string[], createdRef: false, createdPr: false, stale: false, wrongName: false,
    wrongTree: false, wrongParent: false, wrongRef: false, wrongRepo: false, duplicate: false,
    truncated: false, extraChange: false, executable: false, ready: false, wrongBase: false,
    ambiguous: "" as "" | "branch" | "pull", close: false, invalidLink: false,
    prBase: link.baseSha,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const prefix = "/repos/" + link.repoKey;
    assert.equal(url.origin, "https://api.github.com");
    assert.ok(url.pathname === prefix || url.pathname.startsWith(prefix + "/"));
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
      case "GET ":
        return Response.json({
          id: state.wrongRepo ? 789 : repo.id,
          full_name: state.wrongName ? "other/repo" : repo.full_name,
          default_branch: state.wrongBase ? "other" : link.branch,
        });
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

async function exerciseApproval(dry = false) {
  const { projectId, auth, store } = await testStore(link.baseSha, link.repoKey, link.rootPath);
  process.env.STUDIO_CLOUD_PUBLISH_PROJECT_ID = projectId;
  const decisions = () => auth.query(api.approvals.list, { projectId });
  const owner: CloudServices = {
    role: "owner", projectId, origin: "https://studio.invalid", store: store(false),
    source: async () => ({ [file]: Buffer.from("button { padding: 12px; scale: .97 }\n") }),
    head: async () => link.baseSha,
    plan: () => ({ digest: "a".repeat(64), command: "Fixture", install: "" }),
    runner: { async render({ files: input }) {
      const background = Buffer.from(input[file]).equals(files[file]) ? "#000" : "#fff";
      const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background } }).png().toBuffer();
      return { width: 1280, height: 800, targets: [], image: "data:image/png;base64," + png.toString("base64") };
    } },
    publisherFor: target => dry ? undefined : publisher(target, projectId),
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true) };
  let result = await cloudSession(agent, {
    projectId, action: "open", taskId: "draft", explicit: true, intent: "Adjust spacing",
  }) as CloudResponse;
  const { sessionId } = result.session;
  async function send(action: CloudAction, actor = owner) {
    result = await cloudSession(actor, { ...action, sessionId, projectId, revision: result.session.revision }) as CloudResponse;
    return result;
  }
  const before = fakeGitHub();
  await send({ action: "plan" });
  await send({ action: "consent", digest: result.session.plan!.digest });
  await send({ action: "select", selector: ":screen", scope: "screen", paths: [file] });
  await send({ action: "submit", options: [{
    id: "spacing", title: "More space", summary: "Room to press",
    controls: [{ id: "space", label: "Space", min: 8, max: 20, step: 1, unit: "px", value: 16 }],
    edits: [{ ...draft.edits[0], replace: "{{space}}px" }, draft.edits[1]],
  }] }, agent);
  await send({ action: "switch", optionId: "spacing" });
  await send({ action: "tune", controlId: "space", value: 14 });
  const saved = await send({ action: "capture", name: "Desired spacing" });
  await send({ action: "tune", controlId: "space", value: 18 });
  const resumed = await send({ action: "resume" }, { ...agent, store: store(true) });
  assert.equal(resumed.captures?.[0].id, saved.captures![0].id);
  assert.equal(resumed.captures?.[0].image, undefined);
  await send({ action: "restore_capture", id: saved.captures![0].id });
  const kept = await send({ action: "keep" });
  const digest = kept.session.draft!.digest;
  const approve = { action: "approve", digest } as const;
  await assert.rejects(send(approve, agent), /owner access/i);
  assert.equal(draftRequest(kept.session), undefined);
  if (dry) {
    const { session } = await send({ ...approve, reason: "Private reason" });
    const request = draftRequest(session)!;
    assert.ok(request);
    assert.doesNotMatch(request, /Private reason|unrelated|Desired spacing/);
    const data = JSON.parse(request.split("\n").at(-1)!);
    assert.equal(data.decision, digest);
    assert.equal(data.baseSha, link.baseSha);
    assert.equal(data.repoKey, link.repoKey);
    assert.deepEqual(data.edits, draft.edits);
    assert.equal(draftRequest({ ...session, approval: { ...session.approval!, digest: "wrong" } }), undefined);
    assert.equal(draftRequest({ ...session, paths: [] }), undefined);
    assert.deepEqual(before.writes, []);
    return;
  }
  await assert.rejects(send(approve, { ...owner, publisherFor: () => undefined }), /publishing mode/i);
  assert.deepEqual(before.writes, []);
  assert.deepEqual(await decisions(), []);
  const state = fakeGitHub(digest);
  const apiFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    if (!state.writes.length) assert.deepEqual((await decisions()).map(d => d.pickedOptionMessageId), [digest]);
    return apiFetch(...args);
  };
  const published = await send(approve);
  assert.equal(draftRequest(published.session), undefined);
  assert.equal(published.session.approval?.prUrl, expectedUrl, published.session.error);
  await send(approve);
  assert.deepEqual((await decisions()).map(d => d.pickedOptionMessageId), [digest]);
  assert.deepEqual(state.writes, ["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
  console.log("PASS · agent option, hand tuning, restore, owner-only approval and one draft with the exact captured edit");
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
  const scoped = {
    ...settings,
    STUDIO_CLOUD_PUBLISH_ENABLED: "scoped",
    STUDIO_CLOUD_PUBLISH_PROJECT_ID: "only-this-project",
    STUDIO_CLOUD_PUBLISH_ROOT: link.rootPath,
  };
  try {
    delete process.env.STUDIO_CLOUD_PUBLISH_ROOT;
    delete process.env.STUDIO_CLOUD_PUBLISH_PROJECT_ID;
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
    const project = scoped.STUDIO_CLOUD_PUBLISH_PROJECT_ID;
    Object.assign(process.env, scoped);
    for (const name of Object.keys(scoped)) {
      delete process.env[name];
      assert.equal(publisher(link, project), undefined, name);
      Object.assign(process.env, scoped);
    }
    process.env.STUDIO_CLOUD_PUBLISH_ENABLED = "1";
    assert.equal(publisher(link, project), undefined);
    Object.assign(process.env, scoped);
    assert.equal(publisher(link), undefined);
    assert.equal(publisher(link, "other-project"), undefined);
    for (const different of [{ rootPath: "" }, { rootPath: "app-copy" }, { repoKey: "other/repo" },
      { repoId: 77 }, { installationId: 22 }]) {
      assert.equal(publisher({ ...link, ...different }, project), undefined);
    }
    const publishScoped = publisher(link, project)!;
    for (const flag of ["wrongRepo", "wrongName", "wrongBase"] as const) {
      const state = fakeGitHub();
      state[flag] = true;
      await assert.rejects(() => publishScoped(link, draft, files), /scope/i);
      assert.deepEqual(state.writes, []);
    }
    const state = fakeGitHub();
    await assert.rejects(() => publishScoped({ ...link, rootPath: "other" }, draft, files), /scope/i);
    for (const path of ["app-copy/shared.js", "app/../shared.js", "app/.hidden.js", "shared.js"]) {
      const outside = { ...draft, edits: [{ ...draft.edits[0], path }] };
      await assert.rejects(() => publishScoped(link, outside, { ...files, [path]: files[file] }), /scope/i);
    }
    assert.deepEqual(state.writes, []);
    assert.equal(await publishScoped(link, draft, files), expectedUrl);
    console.log("PASS · scoped mode confines publication to the authenticated project, repository, branch and app");
    await exerciseApproval(true);
    await exerciseApproval();
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of [...Object.keys(scoped), "CONVEX_INTERNAL_API_SECRET"]) {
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
