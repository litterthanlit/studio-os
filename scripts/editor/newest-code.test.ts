/** Opening a page reads the code on GitHub now. Work on a page stays on the commit it was opened from.
 * Real Convex functions and exact changes. GitHub and the sandbox are simulated. */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { head } from "../../lib/cloud/github";
import { ownerMessage } from "../../lib/editor/cloud/owner-errors";
import { hostedRequest, hostedSession, type Catalog, type Runs, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { newDoc, NO_LOOK, type EditorDoc } from "../../lib/editor/document";
import { designPart, readFile } from "../../lib/editor/source/read";
import { hashOf, type Change, type NoChange } from "../../lib/editor/source/write";
import { answerFetch, testStore } from "../cloud/test-store";

const file = "src/Panel.jsx", entry = { file, name: "Panel" };
const first = "a".repeat(40), second = "b".repeat(40), third = "c".repeat(40);
const config = Object.fromEntries(["package.json", "package-lock.json"].map(p => [p, readFileSync("scripts/cloud/runner/vite/" + p)]));
const panel = (note: string) => `export function Panel() {
  return <section>
    <h1 style={{ fontSize: 20 }}>Total</h1>
    <p>${note}</p>
  </section>;
}
`;

/** What the browser starts with. */
const starts = (root: string) => ({ "index.html": '<div id="root"></div><script type="module" src="/src/main.jsx"></script>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport { Panel } from "./Panel";\ncreateRoot(document.getElementById("root")).render(' + root + ');' });

type Files = Record<string, string | undefined>;
type Kept = { kept: Change | NoChange };
type Opened = { designId: string; catalog?: Catalog; initial?: { page: string; text: string } };
type Again = { consent?: Runs; doc?: EditorDoc };

async function app() {
  const { db, auth, project, projectId } = await testStore(first, "test/newest");
  const ownerId = await db.run(async ctx => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const code: Record<string, Record<string, Buffer>> = {};
  const main = { tip: first };
  const builds: string[] = [];
  const during: { push?: () => void } = {};
  function push(commit: string, changes: Files) {
    const next = { ...code[main.tip] ?? config };
    for (const [path, text] of Object.entries(changes)) {
      if (text === undefined) delete next[path];
      else next[path] = Buffer.from(text);
    }
    code[commit] = next;
    main.tip = commit;
  }
  push(first, { [file]: panel("Due today"), "src/Other.jsx": "export function Other() { return <p>Other</p>; }" });
  const services: WorkshopServices = {
    store: owner, origin: "https://studio.invalid", role: "owner", head: async () => main.tip,
    source: async link => ({ ...code[link.baseSha] }),
    build: async ({ files, repo, commit, rootPath, wanted }) => {
      builds.push(commit);
      during.push?.();
      const text = Buffer.from(files[wanted.file]).toString();
      const parts = Object.fromEntries(readFile(text, wanted.file).parts.map(part => [part.id, designPart(part, false)]));
      const doc = newDoc({ repo, commit, root: rootPath, entry: { file: wanted.file, name: wanted.name },
        files: { [wanted.file]: hashOf(text) }, look: NO_LOOK }, parts);
      return { doc, html: `<main>${text}</main>` };
    },
  };
  const send = <T>(body: object, role: WorkshopServices["role"] = "owner") => hostedSession(
    { ...services, role, store: role === "owner" ? owner : agent },
    hostedRequest.parse({ projectId, ...body })) as Promise<T>;
  const list = () => send<Catalog>({ action: "catalog" });
  const run = async ({ key }: Runs, more: object = {}) => send<Opened>({ action: "build", entry, runs: key, ...more });
  const resize = async (designId: string, size: number, role?: WorkshopServices["role"]) => {
    const { revision, doc } = (await owner.read(designId))!;
    const [part] = Object.entries((doc as unknown as EditorDoc).parts).find(([, { tag }]) => tag === "h1")!;
    await send({ action: "sync", designId, revision, steps: [
      { path: ["variants", "a", "edits", part, "style", "fontSize"], value: size }] }, role);
  };
  const keep = async (designId: string) => (await send<Kept>({ action: "keep", designId, revision: (await owner.read(designId))!.revision })).kept;
  const commitOf = async (designId: string) => ((await owner.read(designId))!.doc as unknown as EditorDoc).source.commit;
  return { db, projectId, owner, agent, main, builds, during, push, send, list, run, resize, keep, commitOf };
}

test("a project opens the code on GitHub now, without syncing it first", async () => {
  const { db, projectId, push, list, run, builds, commitOf } = await app();
  push(second, { "src/Fresh.jsx": "export function Fresh() { return <p>New</p>; }" });
  const catalog = await list();
  assert.equal(catalog.commit, second);
  assert(catalog.candidates.some(it => it.name === "Fresh"), "A page added since the last sync can be chosen");
  const { designId } = await run(catalog);
  assert.deepEqual(builds, [second]);
  assert.equal(await commitOf(designId), second);
  const synced = await db.run(async ctx => (await ctx.db.get(projectId))!.linkedRepo!.lastSyncedRef);
  assert.equal(synced, first, "Opening a page doesn't change what the rest of Studio shows");
});

test("the owner agrees to what runs once for a project, and pushes to the app itself never ask again", async () => {
  const { push, run, builds, send, owner } = await app();
  const { catalog, designId } = await send<Opened>({ action: "build", entry });
  assert.equal(designId, undefined);
  assert.deepEqual(builds, [], "Nothing runs before the first yes");
  assert(catalog?.allowed === "no" && catalog.commit === first && catalog.install.includes("npm ci"), "The owner sees what would run");

  push(second, { [file]: panel("Due tomorrow"), "src/styles.css": "h1 { color: teal }", "tailwind.config.js": "export default {};",
    "package-lock.json": config["package-lock.json"].toString() + "\n" });
  assert((await run(catalog)).designId);
  assert.deepEqual(builds, [second]);
  assert.equal(await owner.allowed(), catalog.key);
  assert((await send<Opened>({ action: "build", entry, fresh: true })).designId, "Another browser doesn't ask again");
  assert.deepEqual(builds, [second, second]);

  push(third, { [file]: undefined });
  await assert.rejects(run(catalog, { fresh: true }), /component changed/);
  await assert.rejects(send({ action: "build", entry, runs: catalog.key }, "agent"), /signed-in owner/);
  assert.deepEqual(builds, [second, second]);
});

test("only the owner can say what runs, and can say so before choosing a page", async () => {
  const { agent, owner, list, send, builds } = await app();
  const { key } = await list();
  await assert.rejects(agent.allow(key), /FORBIDDEN/);
  await assert.rejects(agent.allowed(), /FORBIDDEN/);
  await assert.rejects(send({ action: "allow", runs: key }, "agent"), /signed-in owner/);
  assert.equal(await owner.allowed(), null);
  await send({ action: "allow", runs: key });
  assert.deepEqual(builds, [], "Saying yes runs nothing by itself");
  assert((await send<Opened>({ action: "build", entry })).designId);
});

test("one request goes from a page's address to the page, or to what has to be settled first", async () => {
  const { push, list, builds, send, resize } = await app();
  push(second, starts("<Panel />"));
  const home = (more: object = {}) => send<Opened>({ action: "build", route: "/", ...more });
  const asked = await home();
  assert.equal(asked.catalog?.requestedPage, file + "#Panel");
  const { designId, initial } = await home({ runs: asked.catalog.key });
  assert(designId && initial?.text, "The page comes with the answer");
  await resize(designId, 32);
  assert.deepEqual(await send<Opened>({ action: "build", route: "/gone" }), { designId }, "The app itself says what is at any other address");
  push(third, { [file]: panel("Due tomorrow") });
  assert.deepEqual(await home(), { designId }, "Work on a page opens as it was left");
  assert.deepEqual(builds, [second]);
  for (const wrong of [{}, { entry, route: "/" }, { route: "/", runs: "yes" }])
    assert(!hostedRequest.safeParse({ action: "build", projectId: "p", ...wrong }).success, JSON.stringify(wrong));
  assert.equal((await list()).allowed, "yes");

  const inFiles = await app();
  inFiles.push(second, starts("<BrowserRouter><Panel /></BrowserRouter>"));
  const { catalog } = await inFiles.send<Opened>({ action: "build", route: "/gone" });
  assert(catalog?.candidates.length && !catalog.requestedPage, "With a file for each page, one that isn't there leads to the ones that are");
});

test("a change to the scripts Studio runs asks once more", async () => {
  const { push, list, run, builds, send } = await app();
  let commits = 0;
  const change = (changes: Files) => { const commit = String(++commits).padStart(40, "0"); push(commit, changes); return commit; };
  const scripts = { ...JSON.parse(config["package.json"].toString()), scripts: { predev: "node tools/icons.js", dev: "vite" } };
  let agreed: Runs = await list();
  for (const [what, changes] of Object.entries<Files>({
    "a preparation script": { "package.json": JSON.stringify(scripts), "tools/icons.js": 'import { draw } from "./draw";' },
    "a file that script uses": { "tools/draw.ts": "export const draw = 1;" },
    "the settings of Vite": { "vite.config.ts": 'import plugin from "./tools/plugin.js";\nexport default { plugins: [plugin] };' },
    "a plugin of its own": { "tools/plugin.ts": "export default { name: 'own' };" },
    "a change to that plugin": { "tools/plugin.ts": "export default { name: 'changed' };" },
  })) {
    const commit = change(changes);
    const { catalog } = await run(agreed, { fresh: true });
    assert.equal(catalog?.allowed, "changed", what + " asks");
    assert(!builds.includes(commit), what + " doesn't run yet");
    agreed = catalog;
    assert((await run(agreed, { fresh: true })).designId);
    assert.equal(builds.at(-1), commit, what + " runs after a yes");
  }
  assert.deepEqual(agreed.prepare, ["tools/icons.js"]);
  change({ [file]: panel("Due tomorrow"), "tools/notes.md": "Draws the icons", "src/icons.js": "export const icons = [];" });
  assert((await run(agreed, { fresh: true })).designId, "Nothing that runs has changed");
});

test("a push while a page is being built doesn't throw the build away", async () => {
  const { push, during, list, run, builds, commitOf } = await app();
  during.push = () => push(second, { [file]: panel("Due tomorrow") });
  const { designId } = await run(await list());
  assert.deepEqual(builds, [first]);
  assert.equal(await commitOf(designId), first);
});

test("a push elsewhere leaves the work on a page as it was, for its owner and their agent", async () => {
  const { push, list, run, resize, keep, builds, send, owner, commitOf } = await app();
  const { designId } = await run(await list());
  await resize(designId, 32);
  push(second, { "src/Other.jsx": "export function Other() { return <p>Changed</p>; }" });
  assert.equal((await send<Opened>({ action: "read", designId }, "agent")).designId, designId);
  await resize(designId, 33, "agent");
  assert.deepEqual(await send({ action: "newer", designId }), { newer: false });
  const kept = await keep(designId);
  assert(kept.ok, JSON.stringify(kept));
  assert.match(kept.diff, /-.*fontSize: 20[\s\S]*\+.*fontSize: 33/);
  assert.deepEqual(builds, [first, first], "Keep checks the code this page was opened from");
  assert.equal(await commitOf(designId), first);
  const draft = (await owner.draft(designId))?.change.id;
  assert(draft);

  assert.equal((await run(await list())).designId, designId);
  assert.equal((await owner.draft(designId))?.change.id, draft, "Choosing the page again doesn't throw its kept change away");
  assert.deepEqual(builds, [first, first]);
  await resize(designId, 34);
  await run(await list());
  assert.deepEqual(builds, [first, first, second], "With nothing kept, choosing it again draws the newest code");
});

test("a push to the page itself is offered, and never mixed with an edit by itself", async () => {
  const { push, list, run, resize, keep, builds, send, commitOf } = await app();
  const { designId } = await run(await list());
  await resize(designId, 32);
  assert.deepEqual(await send({ action: "newer", designId }), { newer: false });
  await assert.rejects(send({ action: "newer", designId }, "agent"), /signed-in owner/);
  push(second, { [file]: panel("Due tomorrow") });
  assert.deepEqual(await send({ action: "newer", designId }), { newer: true });
  const refused = await keep(designId);
  assert(!refused.ok);
  assert.match(refused.why, /newer code.*edits are saved.*Open it again/);
  assert.deepEqual(builds, [first]);

  const again = { action: "page", designId, again: true };
  const { doc } = await send<Again>({ ...again, runs: (await list()).key });
  assert.deepEqual(Object.values(doc!.variants[0].edits), [{ style: { fontSize: 32 } }]);
  assert.equal(await commitOf(designId), second);
  assert.deepEqual(await send({ action: "newer", designId }), { newer: false });
  const kept = await keep(designId);
  assert(kept.ok, JSON.stringify(kept));
  assert.match(kept.diff, /-.*fontSize: 20[\s\S]*\+.*fontSize: 32[\s\S]* {5}<p>Due tomorrow/);

  push(third, { [file]: undefined });
  assert.deepEqual(await send({ action: "newer", designId }), { newer: true }, "A page that is gone has newer code too");
});

test("another repository, folder, branch or installation is never just newer code", async () => {
  const { db, projectId, list, run, owner, agent, send } = await app();
  const { designId } = await run(await list());
  const relink = (change: object) => db.run(async ctx => {
    const linkedRepo = { ...(await ctx.db.get(projectId))!.linkedRepo!, ...change };
    await ctx.db.patch(projectId, { linkedRepo });
  });
  const pin = await owner.link();
  const linked = await db.run(async ctx => (await ctx.db.get(projectId))!.linkedRepo!);
  for (const change of [{ githubRepoId: 99 }, { fullName: "test/other" }, { rootPath: "web" }, { defaultBranch: "next" }]) {
    await relink(change);
    for (const store of [owner, agent]) await assert.rejects(store.read(designId), /LINK_CHANGED/, JSON.stringify(change));
    await assert.rejects(owner.start(pin), /LINK_CHANGED/);
    await assert.rejects(send({ action: "newer", designId }), /LINK_CHANGED/);
    await relink(linked);
  }
  assert((await owner.read(designId))!.doc);
});

test("when GitHub won't name the newest commit, the person hears why and what helps", async context => {
  const link = { repoKey: "test/newest", repoId: 20, installationId: 17, baseSha: first, branch: "main", rootPath: "" };
  const meta = { id: 20, full_name: "Test/Newest", default_branch: "main" };
  const before = process.env;
  context.after(() => { process.env = before; });
  process.env = { ...before, GITHUB_APP_ID: "1", GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "fixture", GITHUB_APP_SLUG: "fixture",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString() };
  let repository = () => Response.json(meta), commits = () => Response.json({ sha: second });
  const asked: string[] = [];
  answerFetch(context, async (input: string | URL) => {
    const path = new URL(input).pathname;
    asked.push(path);
    if (path === "/app/installations/17/access_tokens")
      return Response.json({ token: "fixture", permissions: { contents: "read", metadata: "read" } });
    return path === "/repos/test/newest" ? repository() : commits();
  });
  assert.equal(await head(link), second);
  assert(!asked.includes("/repos/test/newest"), "The usual answer takes one question");
  commits = () => new Response(null, { status: 404 });
  const refused = (status: number, headers?: HeadersInit) => () => new Response(null, { status, headers });
  for (const [reply, expected] of [
    [refused(404), /can’t access this project on GitHub.*Reconnect/],
    [() => Response.json({ ...meta, default_branch: "trunk" }), /renamed.*Re-sync/],
    [() => Response.json({ ...meta, full_name: "test/other" }), /renamed.*Re-sync/],
    [refused(503), /GitHub is unavailable.*Try again/],
    [refused(403, { "x-ratelimit-remaining": "0" }), /GitHub is unavailable.*Try again/],
    [() => Response.json(meta), /GitHub is unavailable.*Try again/],
  ] as const) {
    repository = reply;
    await assert.rejects(head(link), (error: Error & { status: number }) => {
      assert.match(ownerMessage(error.message, error.status, "catalog"), expected);
      return true;
    });
  }
});

test("what the owner kept is still there after a design of the app learns its other addresses", async () => {
  const { db, push, owner, send, list, resize, keep, builds, commitOf } = await app();
  push(second, starts("<Panel />"));
  const { key } = await list();
  const { designId } = await send<Opened>({ action: "build", route: "/", runs: key });
  // As a Studio that only showed Home saved it.
  await db.run(async ctx => {
    const row = (await ctx.db.query("editorDesigns").collect())[0], body = (await ctx.db.query("editorDesignStates").collect())[0];
    await ctx.db.patch(row._id, { component: { ...row.component!, app: undefined } });
    const state = JSON.parse(body.state);
    delete state.doc.source.app;
    await ctx.db.patch(body._id, { state: JSON.stringify(state) });
  });
  await resize(designId, 32);
  assert((await keep(designId)).ok);
  const { change } = (await owner.draft(designId))!;
  push(third, { "src/Other.jsx": "export function Other() { return <p>New</p>; }" });
  builds.length = 0;
  for (let i = 0; i < 2; i++) assert.equal((await send<Opened>({ action: "build", route: "/orders" })).designId, designId);
  assert.deepEqual(builds, [second], "One new build, of the code it was opened from");
  assert.equal(await commitOf(designId), second);
  assert.deepEqual((await owner.draft(designId))!.change, change);

  // An edit makes it a draft of something else, as always.
  await resize(designId, 40);
  assert(!await owner.draft(designId));
});
