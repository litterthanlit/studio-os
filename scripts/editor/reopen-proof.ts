/** Owner consent for an exact set of edits on a particular design and source revision. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { changedFiles } from "../../lib/editor/source/rebuild";
import { changeFor, hashOf, type Change } from "../../lib/editor/source/write";
import type { FileChanges } from "../../lib/editor/source/change";
import { designPart, readFile as readParts } from "../../lib/editor/source/read";
import { openParts } from "../../lib/editor/source/open";
import { component } from "../../lib/editor/component";
import { serverHost } from "../../lib/editor/local";
import { fileStore } from "../../lib/editor/files";
import type { Json } from "../../lib/editor/patch";
import { designSession } from "../../lib/editor/session";
import { test } from "node:test";
import { hostedRequest, hostedSession, type Catalog, type Recent, type Runs, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { pageTitle, savedPageFor, savedRoute } from "../../lib/editor/cloud/pages";
import { carry, MAX_VARIANTS, newDoc, NO_LOOK, rememberKept, type EditorDoc } from "../../lib/editor/document";
import { testStore } from "../cloud/test-store";

const file = "src/Panel.jsx", first = "a".repeat(40), second = "b".repeat(40);
const source = { entry: { file, name: "Panel" }, files: { [file]: "0".repeat(64) }, look: NO_LOOK,
  repo: "test/reopen", commit: first, root: "" };
const files = Object.fromEntries(["package.json", "package-lock.json"].map(p => [p, readFileSync("scripts/cloud/runner/vite/" + p)]));
const title = { name: "Title", file, tag: "h1", line: 2, parent: null };
const gone = { name: "Subtitle", file, tag: "p", line: 3, parent: null };
const retained = { style: { fontSize: 45 } };
const missing = { text: "Small print", style: { opacity: 0.75 } };
type Conflict = { message: string; values: string; confirmation: string };

for (const captured of [false, true]) test("reopen after losing only a " + (captured ? "captured edit" : "version edit"), async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const saved = newDoc(source, { title, gone });
  saved.variants[0].edits = { title: retained };
  saved.captures.push({ id: "c1", at: 123, name: "First pass", edits: { title: retained } });
  (captured ? saved.captures : saved.variants)[0].edits.gone = missing;
  const { designId } = await store.create({ doc: saved, html: "<h1>Previous</h1>" }, await store.link());
  const pin = async (lastSyncedRef: string) => db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef } });
  });
  await pin(second);
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha,
    source: async () => ({ ...files, [file]: Buffer.from("export function Panel() { return <h1>New</h1> }") }),
    build: async ({ commit }) => ({ doc: newDoc({ ...source, commit }, { title }), html: "<h1>New</h1>" }),
  };
  const open = async (without?: string, role: WorkshopServices["role"] = "owner") => {
    const send = (runs?: string) => hostedSession({ ...services, role },
      hostedRequest.parse({ action: "page", projectId, designId, again: true, without, runs })) as
      Promise<{ consent?: { key: string }; conflict?: Conflict; doc?: EditorDoc; revision?: number }>;
    const first = await send();
    return first.consent ? send(first.consent.key) : first;
  };
  const before = await store.page(designId);
  const review = (await open()).conflict!;
  assert(review);
  assert.match(review.message, /Subtitle/);
  assert.match(review.values, captured ? /First pass/ : /Version A/);
  assert.match(review.values, /Subtitle/);
  assert.match(review.values, /Small print/);
  assert.match(review.values, /opacity.*0\.75/);
  assert.doesNotMatch(review.values, /Title|45/);
  assert.match(review.confirmation, /^[a-f0-9]{64}$/);
  await assert.rejects(open(review.confirmation, "agent"), /signed-in owner/);
  assert.deepEqual((await open("0".repeat(64))).conflict, review);
  assert.deepEqual(await store.page(designId), before);

  // A concurrent hand edit and a new checkout both require a fresh choice.
  const path = [captured ? "captures" : "variants", captured ? "c1" : "a", "edits", "gone", "text"];
  await hostedSession(services, { action: "sync", designId, projectId, revision: 1, steps: [{ path, value: "Newer words" }] });
  const changed = (await open(review.confirmation)).conflict!;
  assert.match(changed.values, /Newer words/);
  assert.notEqual(changed.confirmation, review.confirmation);
  await pin("c".repeat(40));
  const latest = (await open(changed.confirmation)).conflict!;
  assert.notEqual(latest.confirmation, changed.confirmation);
  assert.equal((await store.page(designId)).page, before.page);
  assert.equal((await store.read(designId))!.revision, 2);

  const opened = await open(latest.confirmation);
  assert.equal(opened.conflict, undefined);
  assert.equal(opened.revision, 3);
  assert.deepEqual(opened.doc!.variants[0].edits, { title: retained });
  assert.deepEqual(opened.doc!.captures, [{ id: "c1", at: 123, name: "First pass", edits: { title: retained } }]);
  assert.equal(opened.doc!.source.commit, "c".repeat(40));
  assert.deepEqual((await store.read(designId))!.doc, opened.doc);
  assert.notEqual((await store.page(designId)).page, before.page);
});

test("the one page of a Vite app keeps its path, on newer code too", async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const app: Record<string, Buffer> = { ...files, [file]: Buffer.from("export function Panel() { return <h1>New</h1> }\nexport function Other() { return <p>Part</p> }"),
    "index.html": Buffer.from('<div id="root"></div><script type="module" src="/src/main.jsx"></script>'),
    "src/main.jsx": Buffer.from('import { createRoot } from "react-dom/client";\nimport { Panel } from "./Panel";\ncreateRoot(document.getElementById("root")).render(<Panel />);') };
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha, source: async () => app,
    build: async ({ commit, wanted }) => ({ doc: newDoc({ ...source, commit, entry: wanted as typeof source.entry }, { title }), html: "<h1>New</h1>" }),
  };
  const send = (body: object) => hostedSession(services, hostedRequest.parse({ projectId, ...body }));
  const { candidates, key } = await send({ action: "catalog" }) as Catalog;
  for (const { name } of candidates.filter(it => it.file === file))
    await send({ action: "build", runs: key, entry: { file, name } });
  const routes = async () => Object.fromEntries((await store.recent()).map(it => [it.name, it.route]));
  assert.deepEqual(await routes(), { Panel: "/", Other: undefined });
  await db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: second } });
  });
  const designId = (await store.recent()).find(it => it.name === "Panel")!.designId;
  await send({ action: "page", designId, again: true });
  assert.equal((await store.read(designId))!.revision, 2);
  assert.deepEqual(await routes(), { Panel: "/", Other: undefined });
});

for (const { root, file, route, nextRoute } of [
  { root: "", file: "src/routes/pricing.tsx", route: "/pricing", nextRoute: "/pricing" },
  { root: "web", file: "src/pages/Home.tsx", route: "/", nextRoute: "/" },
  { root: "apps/shop", file: "src/shop/pages/01-info/02-pricing.tsx", route: "/info/pricing", nextRoute: "/" },
]) test("Vite edits stay on the catalog page after saving and reopening " + file, async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo, root);
  const store = cloudStore(auth as never, project);
  const entry = { file, name: "default" };
  const prefix = root ? root + "/" : "";
  let builds = 0;
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha,
    source: async link => {
      const current = link.baseSha === first ? route : nextRoute;
      const main = current === "/" ? file.slice(4) : "App.tsx";
      const app = {
        ...files,
        "index.html": Buffer.from('<div id="root"></div><script type="module" src="/src/main.tsx"></script>'),
        "src/main.tsx": Buffer.from('import { createRoot } from "react-dom/client";\nimport Page from "./' + main +
          '";\ncreateRoot(document.getElementById("root")!).render(<Page />);'),
        "src/App.tsx": Buffer.from("export default function App() { return <h1>App</h1> }"),
        [file]: Buffer.from("export default function Screen() { return <h1>Title</h1> }"),
      };
      return Object.fromEntries(Object.entries(app).map(([name, bytes]) => [prefix + name, bytes]));
    },
    build: async ({ commit, wanted }) => {
      builds++;
      assert.deepEqual(wanted, entry);
      const doc = newDoc({ ...source, entry, route: "/untrusted", root, commit, files: { [file]: "0".repeat(64) } }, { title: { ...title, file } });
      return { doc, html: "<h1>Title</h1>" };
    },
  };
  const send = (body: object) => hostedSession(services, hostedRequest.parse({ projectId, ...body }));
  const choose = async (path: string) => {
    const catalog = await send({ action: "catalog", route: path }) as Catalog;
    assert.equal(catalog.candidates.find(it => it.route === path)?.file, file);
    assert(catalog.candidates.find(it => it.id === catalog.requestedPage)?.app, "The app draws this page with all that it puts around it");
    return catalog.key;
  };
  const onCanvas = async (path: string) => {
    const [item] = await store.recent();
    const route = savedRoute(item);
    const saved = savedPageFor(route ? [{ ...item, route }] : [], path);
    const doc = (await store.read(item.designId))!.doc as unknown as EditorDoc;
    assert.deepEqual([component.title(doc), doc.source.route], [pageTitle(path), path]);
    return [route, saved?.designId, saved?.activeEdited ?? saved?.edited];
  };
  const { designId } = await send({ action: "build", runs: await choose(route), entry }) as { designId: string };
  await send({ action: "sync", designId, revision: 1, steps: [
    { path: ["variants", "a", "edits", "title", "style", "fontSize"], value: 45 },
  ] });
  const initial = await onCanvas(route);
  await db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: second } });
  });
  await choose(nextRoute);
  await send({ action: "page", designId, again: true });
  assert.equal(builds, 2, "A new revision with the same commands never asks again");
  assert.equal((await store.read(designId))!.revision, 3);
  assert.deepEqual([initial, await onCanvas(nextRoute)], [[route, designId, true], [nextRoute, designId, true]]);
});

/** An app with a page file, and what Studio has saved of both. */
async function shop(root = "<App />") {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const app = { file: "src/App.tsx", name: "default" }, orders = { file: "src/routes/orders.tsx", name: "default" };
  const drawn = (entry: typeof app, route?: string) => ({ html: "<h1>" + entry.file + "</h1>",
    doc: newDoc({ ...source, entry, ...(route && { route }), files: { [entry.file]: "0".repeat(64) } }, { title: { ...title, file: entry.file } }) });
  const built: string[] = [];
  let reads = 0;
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha,
    source: async () => (reads++, {
      ...files,
      "index.html": Buffer.from('<div id="root"></div><script type="module" src="/src/main.tsx"></script>'),
      "src/main.tsx": Buffer.from('import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(' + root + ");"),
      [app.file]: Buffer.from("export default function App() { return <h1>App</h1> }"),
      [orders.file]: Buffer.from("export default function Orders() { return <h1>Orders</h1> }"),
    }),
    build: async ({ wanted }) => { built.push(wanted.file); return drawn(wanted); },
  };
  const send = (body: object) => hostedSession(services, hostedRequest.parse({ projectId, ...body }));
  const { key } = await send({ action: "catalog" }) as Catalog;
  return {
    app, orders, built, reads: () => reads,
    recent: async () => (await send({ action: "recent" }) as { recent: Recent[] }).recent,
    visit: async (route: string) => (await send({ action: "build", route, runs: key }) as { designId: string }).designId,
    edit: (designId: string) => send({ action: "sync", designId, revision: 1, steps: [
      { path: ["variants", "a", "edits", "title", "style", "fontSize"], value: 45 },
    ] }),
    /** As a Studio saved it that didn't note what an app draws. */
    saved: async (entry: typeof app, route: string) => {
      const { designId } = await store.create(drawn(entry, route), await store.link());
      await db.run(async ctx => {
        const row = (await ctx.db.query("editorDesigns").collect()).find(it => it.designId === designId)!;
        await ctx.db.patch(row._id, { component: { ...row.component!, app: undefined } });
      });
      return designId;
    },
    read: async (designId: string) => (await store.read(designId))!.doc as unknown as EditorDoc,
  };
}

test("one design of an app that draws every address answers them all, with its edits", async () => {
  const { app, built, visit, edit, read } = await shop();
  const home = await visit("/");
  await edit(home);
  for (const route of ["/orders", "/orders/7", "/nowhere", "/"]) assert.equal(await visit(route), home, route);
  assert.deepEqual(built, [app.file]);
  const { source, variants } = await read(home);
  assert.deepEqual([source.app, source.route], [true, "/"]);
  assert.deepEqual(variants[0].edits.title, { style: { fontSize: 45 } });
});

test("an app whose router is in its entry file draws Home, and every other page is a design of its own", async () => {
  const { app, orders, built, visit, read, reads, recent } = await shop("<BrowserRouter><App /></BrowserRouter>");
  const home = await visit("/"), other = await visit("/orders");
  assert.notEqual(home, other);
  assert.deepEqual(built, [app.file, orders.file]);
  assert.deepEqual([(await read(home)).source.app, (await read(other)).source.route], [undefined, "/orders"]);
  const before = reads();
  assert.equal(await visit("/orders"), other);
  assert.equal(reads(), before, "A saved page opens without reading the app");
  assert.deepEqual((await recent()).map(it => it.route).sort(), ["/", "/orders"]);
});

test("a design of the app from before it drew every address gets one new build for that, and keeps its edits", async () => {
  const { app, built, visit, edit, saved, read } = await shop();
  const home = await saved(app, "/");
  await edit(home);
  assert.equal(await visit("/"), home);
  assert.deepEqual(built, [], "Home opens as it was left");
  assert.equal(await visit("/orders"), home);
  assert.equal(await visit("/orders"), home);
  assert.deepEqual(built, [app.file]);
  const { source, variants } = await read(home);
  assert.equal(source.app, true);
  assert.deepEqual(variants[0].edits.title, { style: { fontSize: 45 } });
});

test("a page that was opened alone gives way to the app, unless someone has worked on it", async () => {
  const { app, orders, visit, edit, saved } = await shop();
  const alone = await saved(orders, "/orders");
  assert.equal(await visit("/orders"), alone, "It is all there is so far");
  const home = await saved(app, "/");
  await visit("/orders");
  assert.equal(await visit("/orders"), home);
  await edit(alone);
  assert.equal(await visit("/orders"), alone);
  assert.equal(await visit("/"), home);
});

test("legacy Next.js designs without a saved route still identify the page and exclude named parts", () => {
  const file = "src/pages/Home.tsx";
  assert.equal(savedRoute({ file, name: "default" }), "/Home");
  assert.equal(savedRoute({ file, name: "Title" }), undefined);
  assert.equal(savedRoute({ file: "app/(shop)/orders/page.tsx", name: "default" }), "/orders");
});

async function viteHome(folder: string, appFile = "src/App.tsx", beforeBuild?: () => Promise<void>) {
  const { auth, project, projectId } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const app = { file: appFile, name: "default" };
  const body = { file: "src/" + folder + "/index.tsx", name: "default" };
  const archive = {
    ...files,
    "index.html": Buffer.from('<div id="root"></div><script type="module" src="/src/main.tsx"></script>'),
    "src/main.tsx": Buffer.from('import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);'),
    [body.file]: Buffer.from("export default function Home() { return <article>Body</article> }"),
    [app.file]: Buffer.from('import Home from "./' + folder + '";\nexport default function App() { return <><header>Title</header><Home /></> }'),
  };
  const drawn = (entry: typeof app) => ({
    doc: newDoc({ ...source, entry, files: { [entry.file]: "0".repeat(64) } }, { title: { ...title, file: entry.file } }),
    html: entry.file === app.file ? "<header>Title</header><article>Body</article>" : "<article>Body</article>",
  });
  let reads = 0;
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha,
    source: async () => { reads++; return archive; }, build: async ({ wanted }) => {
      await beforeBuild?.();
      return drawn(wanted);
    },
  };
  const send = (args: object) => hostedSession(services, hostedRequest.parse({ projectId, ...args }));
  const catalog = (words = "") => send({ action: "catalog", route: "/", words }) as Promise<Catalog>;
  const open = async (entry: typeof app, list: Catalog) => {
    const selected = list.candidates.find(it => it.file === entry.file && it.name === entry.name);
    assert(selected);
    return (await send({ action: "build", entry, runs: list.key }) as { designId: string }).designId;
  };
  const edit = (designId: string) => send({ action: "sync", designId, revision: 1, steps: [
    { path: ["variants", "a", "edits", "title", "style", "fontSize"], value: 45 },
  ] });
  const recent = async () => {
    const before = reads;
    const result = await send({ action: "recent" }) as { recent: Awaited<ReturnType<typeof store.recent>> };
    assert.equal(reads, before, "The canvas only needs saved metadata");
    return result.recent;
  };
  const previous = async (entry: typeof app) => {
    const { doc, html } = drawn(entry);
    return (await store.create({ doc: { ...doc, source: { ...doc.source, route: "/" } }, html }, await store.link())).designId;
  };
  return { app, body, store, send, catalog, open, edit, recent, previous };
}

test("A slower first build in another tab cannot hide a saved edit or open its unedited build", async () => {
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let builds = 0;
  const { app, catalog, store, edit, send, recent } = await viteHome("pages", undefined, async () => {
    if (++builds === 1) {
      started.resolve();
      await finish.promise;
    }
  });
  const { key } = await catalog();
  const build = { action: "build", entry: app, runs: key };
  const slower = send(build);
  await Promise.race([started.promise, slower.then(() => assert.fail("Expected a first build"))]);
  const first = await send(build) as { designId: string; initial?: unknown };
  assert(first.initial);
  await edit(first.designId);
  finish.resolve();
  const later = await slower as { designId: string; initial?: unknown };
  assert.equal(later.designId, first.designId, "Both tabs should open the same saved design");
  assert.equal(later.initial, undefined, "A discarded build must never supply the starting page");
  assert.deepEqual((await recent()).map(it => [it.designId, it.edited]), [[first.designId, true]]);
  const record = await store.read(later.designId);
  assert.equal(record?.revision, 2);
  assert.equal((record.doc as unknown as EditorDoc).variants[0].edits.title.style.fontSize, 45);
  const separate = await send({ ...build, fresh: true }) as { designId: string; initial?: unknown };
  assert.notEqual(separate.designId, first.designId, "An explicit fresh start must still be independent");
  assert(separate.initial);
  assert.equal((await recent()).length, 2);
});

for (const folder of ["routes", "pages"]) {
  test("Vite Home keeps the whole app after opening its " + folder + "/index body separately", async () => {
    const { app, body, store, catalog, open, edit, recent, send } = await viteHome(folder);
    const list = await catalog();
    const id = await open(app, list);
    await edit(id);
    const filtered = await catalog(body.file);
    const part = await open(body, filtered);
    const visible = async () => (await recent()).filter(it => savedRoute(it) === "/")
      .map(it => [it.designId, it.activeEdited ?? it.edited]);
    const after = await visible();
    await send({ action: "page", designId: part, again: true });
    assert.deepEqual([after, await visible()], [[[id, true]], [[id, true]]]);
    assert.equal(list.candidates.find(it => it.id === list.requestedPage)?.file, app.file);
    assert.deepEqual(list.candidates.filter(it => it.route === "/").map(it => it.file), [app.file]);
    assert.deepEqual(filtered.candidates.map(it => [it.file, it.route]), [[body.file, undefined]]);
    assert.equal(filtered.requestedPage, null);
    assert.equal((await store.read(id))!.revision, 2);
    assert.equal((await store.read(part))!.revision, 2);
  });

  test("Vite Home restores existing header edits when an old " + folder + "/index was opened later", async () => {
    const { app, body, previous, edit, recent, store, catalog, open, send } = await viteHome(folder);
    const header = await previous(app);
    await edit(header);
    const part = await previous(body);
    assert.equal(await open(body, await catalog(body.file)), part, "Keep the old component design accessible");
    const saved = await recent();
    assert.deepEqual(saved.map(it => it.designId), [part, header]);
    assert.equal(saved.find(it => savedRoute(it) === "/")?.designId, header);
    const doc = (await store.read(header))!.doc as unknown as EditorDoc;
    assert.equal(doc.variants[0].edits.title.style.fontSize, 45);
    const fresh = await previous(app);
    assert.equal((await recent()).find(it => savedRoute(it) === "/")?.designId, fresh,
      "A fresh design of the same component still takes precedence");
    await edit(part);
    await send({ action: "page", designId: part, again: true });
    const updated = (await store.read(part))!.doc as unknown as EditorDoc;
    assert.equal(updated.variants[0].edits.title.style.fontSize, 45);
    assert.equal((await recent()).find(it => savedRoute(it) === "/")?.designId, fresh,
      "Reopening an old body as a component must retain its edits without taking over Home");
  });

  test("Vite Home prefers the whole app when it and an old " + folder + "/index have the same edit status", async () => {
    const { app, body, previous, edit, recent, store } = await viteHome(folder);
    const header = await previous(app);
    const part = await previous(body);
    const home = async () => (await recent()).find(it => savedRoute(it) === "/")?.designId;
    const original = await home();
    await edit(part);
    assert.equal(await home(), part, "Keep existing edits visible when only the old index has them");
    await edit(header);
    const later = await previous(body);
    await edit(later);
    const items = await recent();
    assert.equal(items[0].designId, later);
    assert.deepEqual(items.map(it => it.designId), (await store.recent()).map(it => it.designId));
    assert.deepEqual(new Set(items.map(it => it.designId)), new Set([header, part, later]));
    assert(items.every(it => it.edited));
    assert.deepEqual([original, await home()], [header, header]);
  });
}

test("Vite Home does not infer a page from a separately opened pages/index component", async () => {
  const { body, open, catalog, store, recent, send } = await viteHome("pages");
  const part = await open(body, await catalog(body.file));
  const [created] = await store.recent();
  await send({ action: "page", designId: part, again: true });
  const [reopened] = await recent();
  assert.deepEqual([created.route, reopened.route], ["", ""]);
  assert.equal(savedRoute(reopened), undefined);
});

test("Vite Home still uses the available index when the mounted component cannot be opened", async () => {
  const { body, catalog } = await viteHome("routes", "src/App.ts");
  const list = await catalog();
  assert.equal(list.candidates.find(it => it.id === list.requestedPage)?.file, body.file);
});

for (const scope of ["script", "workspace", "revision"]) test("reopening after a changed " + scope + " asks only for what nobody said yes to", async () => {
  const root = "apps/shop";
  const { db, auth, project, projectId } = await testStore(first, source.repo, root);
  const store = cloudStore(auth as never, project);
  const drawn = (commit: string) => ({ doc: newDoc({ ...source, root, commit }, { title }), html: "<h1>Panel</h1>" });
  const { designId } = await store.create(drawn(first), await store.link());
  const pin = (lastSyncedRef: string) => db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef } });
  });
  const archive: Record<string, Buffer> = { [root + "/" + file]: Buffer.from("export function Panel(){return <h1>New</h1>}") };
  if (scope === "workspace") {
    for (const dir of ["", "apps/shop/", "packages/content/", "packages/labels/"]) {
      archive[dir + "package.json"] = readFileSync("scripts/editor/next-workspace/" + dir + "package.json");
    }
    archive["package-lock.json"] = readFileSync("scripts/editor/next-workspace/package-lock.json");
  } else {
    const pkg = JSON.parse(files["package.json"].toString());
    if (scope === "script") {
      pkg.scripts.predev = "node generate.js";
      archive[root + "/generate.js"] = Buffer.from("console.log('prepare')");
    }
    archive[root + "/package.json"] = Buffer.from(JSON.stringify(pkg));
    archive[root + "/package-lock.json"] = files["package-lock.json"];
  }
  let starts = 0, builds = 0;
  const services: WorkshopServices = {
    store: { ...store, start: async () => { starts++; } }, role: "owner", origin: "https://studio.invalid",
    head: async link => link.baseSha, source: async () => archive,
    build: async ({ commit }) => { builds++; return drawn(commit); },
  };
  const page = (runs?: string) => hostedSession(services, hostedRequest.parse({
    action: "page", projectId, designId, again: true, runs,
  })) as Promise<{ consent?: Runs }>;
  await pin(second);
  const { consent } = await page();
  assert.equal(starts, 0, "No build charge before the first yes");
  assert.equal(builds, 0);
  assert.deepEqual([consent?.commit, consent?.allowed], [second, "no"]);
  assert.deepEqual(consent!.prepare, scope === "script" ? ["generate.js"] : []);
  assert.deepEqual(consent!.workspaces, scope === "workspace" ? [root, "packages/content", "packages/labels"] : []);
  // The branch moves on while the question is open.
  await pin("c".repeat(40));
  if (scope === "script") archive[root + "/generate.js"] = Buffer.from("console.log('something else')");
  if (scope === "workspace") archive["packages/labels/index.ts"] = Buffer.from("export const label = 'Moved on'");
  const next = await page(consent!.key);
  assert.equal(!!next.consent, scope === "script", "A commit alone never makes the answer old, another script does");
  if (next.consent) {
    assert.notEqual(next.consent.key, consent!.key);
    assert.deepEqual([starts, builds], [0, 0]);
    await page(next.consent.key);
  }
  assert.deepEqual([starts, builds], [1, 1]);
  await hostedSession(services, { action: "page", projectId, designId, at: 0 });
  assert.equal(starts, 1, "Opening saved work never starts a build");
});

test("owner reopens A without editing after B, hosted handoff cannot silently resume B", async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const actingUserId = (await db.run(ctx => ctx.db.get(projectId)))!.ownerId;
  const store = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId });
  const create = (name: string) => store.link().then(link => store.create({
    doc: newDoc({ ...source, entry: { file, name } }, { title }), html: "<h1>" + name + "</h1>",
  }, link));
  const services: WorkshopServices = {
    store, origin: "https://studio.invalid", role: "owner", head: async link => link.baseSha,
    source: async () => ({ ...files, [file]: Buffer.from("export function Panel(){return <h1>Panel</h1>}") }),
    build: async () => assert.fail("A saved design at this commit needs no build"),
  };
  const chat = (args: object) => hostedSession({ ...services, role: "agent", store: agent },
    hostedRequest.parse({ projectId, ...args })) as Promise<{ designId?: string; sessionUrl?: string }>;
  const a = await create("Panel");
  assert.equal((await chat({ action: "open" })).designId, a.designId);
  const b = await create("Other");
  assert.equal(await agent.latest(), b.designId);
  const catalog = await hostedSession(services, { action: "catalog", projectId, words: "Panel" }) as Catalog;
  const chosen = await hostedSession(services, { action: "build", projectId, entry: source.entry, runs: catalog.key, props: {} }) as { designId: string };
  assert.equal(chosen.designId, a.designId);
  await assert.rejects(chat({ action: "open" }), /designId/);
  await assert.rejects(chat({ action: "read" }), /designId/);
  assert.equal((await chat({ action: "open", component: source.entry })).designId, a.designId);
  await create("Panel");
  await assert.rejects(chat({ action: "open", component: source.entry }), /designId/);
  const exact = await chat({ action: "open", designId: chosen.designId });
  assert.equal(exact.designId, a.designId);
  assert.equal(new URL(exact.sessionUrl!).searchParams.get("designId"), a.designId);
});

test("same-kind JSX insertions and reorders never move saved edits to a different element", async () => {
  const folder = mkdtempSync(join(tmpdir(), "studio-carry-"));
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fetch = globalThis.fetch;
  try {
    mkdirSync(join(folder, "src"));
    symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
    for (const [path, bytes] of Object.entries(files)) writeFileSync(join(folder, path), bytes);
    const render = async (rows: string[], commit: string, extra = "", heading = "a") => {
      const jsx = extra + `export function Panel({a,b,c}) {return <main><strong>{${heading}}</strong>` +
        rows.map(key => `<img src={${key}}/><input name="${key}"/><div><i>{${key}}</i></div>` +
          `<button onClick={${key}}>{${key}}</button><span>{${key}}</span><section data-key="${key}"><input/></section>`).join("") +
        '<footer>Still here</footer></main>}';
      writeFileSync(join(folder, file), jsx);
      const { doc } = await openParts({ folder, file, name: "Panel", repo: source.repo, commit }, "void 0");
      return { doc, jsx, html: "<main>Preview</main>" };
    };
    const original = await render(["a", "b"], first);
    const id = (tag: string) => file + "#Panel." + tag;
    const edited = ["img.1", "input.1", "div.1", "button.1", "span.1", "input.2"].map(id);
    const stable = id("footer.1");
    const edits = Object.fromEntries([...edited, stable].map(part => [part, retained]));
    original.doc.variants[0].edits = edits;
    original.doc.captures.push({ name: "Start", id: "c", at: 1, edits });
    const inserted = await render(["c", "a", "b"], second);
    const swapped = await render(["b", "a"], second);
    const unrelated = await render(["a", "b"], second, '// Moved\nexport const Other = () => <img src="logo"/>;\n', "b");
    const { db, auth, project, projectId } = await testStore(first, source.repo);
    const store = cloudStore(auth as never, project);
    const { designId } = await store.create(original, await store.link());
    const previous = await store.read(designId);
    await db.run(async ctx => {
      const { linkedRepo } = (await ctx.db.get(projectId))!;
      await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: second } });
    });
    let stored = JSON.stringify(original.doc);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: () => stored, setItem: (_: string, value: string) => { stored = value; },
    } });
    const local = serverHost("local");
    globalThis.fetch = async () => Response.json(original);
    await local.load();
    let without: string | undefined;
    for (const built of [inserted, swapped]) {
      const moved = carry(built.doc, original.doc);
      assert.deepEqual(Object.keys(moved.doc.variants[0].edits), [stable], "Only the unchanged footer still matches");
      assert.deepEqual(Object.keys(moved.doc.captures[0].edits), [stable]);
      assert.match(moved.conflict!, /45px/);
      globalThis.fetch = async () => Response.json(built);
      await assert.rejects(local.load(true, without), error => {
        const { conflict } = error as { conflict?: Conflict };
        assert.ok(conflict, "Local reopen asks before dropping unmatched edits");
        assert.match(conflict.values, /45px/);
        assert.notEqual(conflict.confirmation, without, "An older choice cannot confirm a different rebuild");
        without = conflict.confirmation;
        return true;
      });
      assert.deepEqual(JSON.parse(stored), original.doc, "Local draft kept for review");
      const services: WorkshopServices = {
        store, role: "owner", origin: "https://studio.invalid", head: async link => link.baseSha,
        source: async () => ({ ...files, [file]: Buffer.from(built.jsx) }), build: async () => built,
      };
      const reopen = (runs?: string) => hostedSession(services, hostedRequest.parse({
        action: "page", designId, projectId, again: true, runs,
      })) as Promise<{ consent?: Runs; conflict?: Conflict }>;
      const first = await reopen();
      const { conflict } = first.consent ? await reopen(first.consent.key) : first;
      assert.match(conflict!.values, /Capture “Start”/);
      assert.match(conflict!.values, /Version A/);
      assert.doesNotMatch(conflict!.values, /Still here/);
      assert.deepEqual(await store.read(designId), previous, "Hosted conflict preserves the original revision");
    }
    assert.deepEqual(Object.keys((await local.load(true, without)).doc.variants[0].edits), [stable]);
    assert.deepEqual(Object.keys(JSON.parse(stored).captures[0].edits), [stable]);
    stored = JSON.stringify(original.doc);
    globalThis.fetch = async () => Response.json(unrelated);
    assert.deepEqual((await local.load(true)).doc.variants[0].edits, edits, "Unrelated same-file code does not prompt");
  } finally {
    globalThis.fetch = fetch;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    rmSync(folder, { recursive: true, force: true });
  }
});

test("identical fields between labels in a root fragment can't switch roles", () => {
  function form(a: string, b: string) {
    const { parts } = readParts(`export function Panel(){return <><label>${a}</label><input/><label>${b}</label><input/></>}`, file);
    return newDoc(source, Object.fromEntries(parts.map(part => [part.id, part])));
  }
  const doc = form("Email", "Phone");
  doc.variants[0].edits = { [file + "#Panel.input.1"]: retained };
  assert.match(carry(form("Phone", "Email"), doc).conflict ?? "", /45px/);
});

test("reordering identical field fragments bound to different variables needs review", () => {
  function form(first: string, last: string, extra = "") {
    const field = (name: string) => `const ${name} = <><input/><small>Required</small></>;`;
    const jsx = `export function Panel(){${extra}${field(first)}${field(last)}
      return <form><label>Email{email}</label><label>Phone{phone}</label></form>}`;
    const { parts } = readParts(jsx, file);
    return newDoc(source, Object.fromEntries(parts.map(part => [part.id, part])));
  }
  const doc = form("email", "phone");
  doc.variants[0].edits = { [file + "#Panel.input.1"]: retained };
  assert.match(carry(form("phone", "email"), doc).conflict ?? "", /45px/);
  assert.equal(carry(form("email", "phone", "const other = 1;"), doc).conflict, undefined);
});

const partId = (tag: string) => file + "#Panel." + tag + ".1";
const heading = partId("h1");
const original = 'export function Panel(){return <section><h1>Plan</h1><p>One word</p></section>}';
function fromCode(jsx: string, commit = first) {
  const { parts } = readParts(jsx, file);
  return newDoc({ ...source, commit, files: { [file]: hashOf(jsx) } },
    Object.fromEntries(parts.map(part => [part.id, designPart(part, false)])));
}
function styleAll(doc: EditorDoc, part: string) {
  doc.variants[0].edits = { [part]: retained };
  doc.variants.push({ id: "b", name: "Other", edits: { [part]: { style: { opacity: 0.6 } } } });
  doc.captures.push({ id: "c", name: "Saved", at: 1, edits: { [part]: { style: { fontSize: 22 } } } });
  return doc;
}

test("a unique container keeps all versions and captures when its paragraph changes", () => {
  const saved = styleAll(fromCode(original), partId("section"));
  saved.variants[0].edits[partId("section")] = { style: { padding: { top: 16 } } };
  const moved = carry(fromCode(original.replace("One word", "Another word"), second), saved);
  assert.equal(moved.conflict, undefined);
  assert.deepEqual(moved.doc.variants, saved.variants);
  assert.deepEqual(moved.doc.captures, saved.captures);
});

test("matching a box still requires a unique address on both sides or matching contents", () => {
  const panel = (body: string) => fromCode(`export function Panel(){return <main>${body}</main>}`);
  const first = "<section><p>A</p></section>", last = first.replace(">A", ">B");
  for (const [before, after] of [[first, last + first], [first + last, last], [first + last, last + first],
    [first, first.replace("<section>", '<section id="other">')]]) {
    assert.match(carry(panel(after), styleAll(panel(before), partId("section"))).conflict ?? "", /45px/);
  }
  const row = (key: string) => `<article data-key="${key}"><section><p>${key}</p></section></article>`;
  assert.match(carry(panel(row("b") + row("a")), styleAll(panel(row("a") + row("b")), partId("section"))).conflict ?? "", /45px/);
  const title = styleAll(fromCode(original), heading);
  assert.match(carry(fromCode(original.replace("Plan", "Delete")), title).conflict ?? "", /45px/);
});

test("unchanged words inside a different action or keyed row require review", () => {
  const screen = (row: string, handler: string, description = "Summary") =>
    fromCode(`export function Panel(){return <main><section data-key="${row}">
      <button onClick={${handler}}><span>Apply</span></button><p>${description}</p>
    </section></main>}`);
  const saved = styleAll(screen("shipping", "applyShipping"), partId("span"));
  for (const newer of [screen("billing", "applyShipping"), screen("shipping", "cancelOrder")]) {
    const result = carry(newer, saved);
    assert.match(result.conflict ?? "", /45px/);
    assert.deepEqual(result.doc.variants.map(item => item.edits), [{}, {}]);
    assert.deepEqual(result.doc.captures[0].edits, {});
  }
  const unrelated = carry(screen("shipping", "applyShipping", "Order summary"), saved);
  assert.equal(unrelated.conflict, undefined);
  assert.deepEqual(unrelated.doc.variants, saved.variants);
});

test("an expired Keep can neither save nor release its replacement", async () => {
  const { db, auth, project } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const pin = await store.link();
  const doc = styleAll(fromCode(original), heading);
  const { designId } = await store.create({ doc, html: "<h1>Plan</h1>" }, pin);
  const changed = changeFor(doc, { [file]: original }, []);
  assert(changed.ok);
  const build = { ...changed, html: "<h1>Changed</h1>" };
  const claim = (attempt: string) => store.start(pin, { designId, revision: 1, attempt });
  await claim("expired");
  await db.run(async ctx => {
    const body = (await ctx.db.query("editorDesignStates").unique())!;
    const state = JSON.parse(body.state);
    state.buildingKeep.until = Date.now() - 1;
    await ctx.db.patch(body._id, { state: JSON.stringify(state) });
  });
  await assert.rejects(store.keep(designId, 1, build, true, "expired"), /REVISION_CONFLICT/);
  await claim("retry");
  await store.releaseKeep(designId, "expired");
  await assert.rejects(store.keep(designId, 1, build, true, "expired"), /REVISION_CONFLICT/);
  assert.equal(await store.draft(designId), undefined);
  const current = await store.keep(designId, 1, build, true, "retry");
  assert.equal((await store.draft(designId))!.page, current.page);
});

test("overlapping Keep requests reserve one build and one draft across servers", async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const store = () => cloudStore(auth as never, project);
  const doc = styleAll(fromCode(original), heading);
  const { designId } = await store().create({ doc, html: "<h1>Plan</h1>" }, await store().link());
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let builds = 0;
  const keep = () => hostedSession({
    store: store(), role: "owner", origin: "https://studio.invalid", head: async link => link.baseSha,
    source: async () => ({ ...files, [file]: Buffer.from(original) }),
    async build({ files }) {
      builds++;
      if (builds === 1) throw new Error("Build failed");
      if (builds === 2) {
        started.resolve();
        await finish.promise;
      }
      return { doc: fromCode(Buffer.from(files[file]).toString()), html: "<h1>Changed</h1>" };
    },
  }, { action: "keep", projectId, designId, revision: 1, lost: [] });
  const before = await store().read(designId);
  await assert.rejects(keep(), /Build failed/);
  assert.deepEqual(await store().read(designId), before, "A failed build releases the reservation for retry");
  const pending = keep();
  await started.promise;
  const duplicate = async () => {
    await assert.rejects(keep(), /already preparing/i);
    assert.equal(await store().draft(designId), undefined);
  };
  const [kept] = await Promise.all([pending, duplicate().finally(() => finish.resolve())]);
  assert.equal(builds, 2, "Another tab must not run a duplicate build");
  const retried = await keep();
  assert("page" in kept && "page" in retried && kept.page === retried.page, "Retry reuses the saved page");
  assert.equal(builds, 2);
  assert.equal((await db.run(ctx => ctx.db.query("cloudUsage").unique()))!.starts, 2);
});

for (const scenario of ["after sync", "after a further edit", "after a concurrent reopen", "with another edit in the same file"]) test("hosted reopen recognizes the exact Keep patch " + scenario, async () => {
  const { db, auth, project, projectId } = await testStore(first, source.repo);
  const store = cloudStore(auth as never, project);
  const saved = styleAll(fromCode(original), heading);
  const { designId } = await store.create({ doc: saved, html: "<h1>Plan</h1>" }, await store.link());
  let jsx = original;
  const services: WorkshopServices = {
    store, role: "owner", origin: "https://studio.invalid", head: async link => link.baseSha,
    source: async () => ({ ...files, [file]: Buffer.from(jsx) }),
    build: async ({ files, commit }) => ({ doc: fromCode(Buffer.from(files[file]).toString(), commit), html: "<h1>Plan</h1>" }),
  };
  const request = (args: object) => hostedSession(services, hostedRequest.parse({ projectId, designId, ...args }));
  const earlier = await store.read(designId);
  const { kept } = await request({ action: "keep", revision: 1, lost: [] }) as { kept: Change };
  assert(kept.ok);
  if (scenario === "after a concurrent reopen") {
    assert(await store.reopen(earlier!, { doc: saved, html: "<h1>Plan</h1>" }, await store.link()));
  }
  if (scenario === "after a further edit") {
    await request({ action: "sync", revision: 1, steps: [{ path: ["captures", "c", "edits", heading, "style", "fontSize"], value: 25 }] });
    saved.captures[0].edits[heading].style.fontSize = 25;
    assert.equal(await store.draft(designId), undefined, "A stale draft never becomes current again");
  }
  const exact = changedFiles({ [file]: original }, kept, "").get(file)!;
  assert.match(exact, /fontSize: 45/);
  await db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: second } });
  });
  const reopen = async () => {
    const ask = (runs?: string) => request({ action: "page", again: true, runs }) as
      Promise<{ consent?: Runs; conflict?: Conflict; doc?: EditorDoc }>;
    const first = await ask();
    return first.consent ? ask(first.consent.key) : first;
  };
  jsx = exact.replace("Plan", "Another heading");
  assert.match((await reopen()).conflict!.values, /45px/);
  assert.deepEqual((await store.read(designId))!.doc, saved);
  jsx = scenario === "with another edit in the same file" ? exact.replace("One word", "A different paragraph") : exact;
  const result = await reopen();
  assert.equal(result.conflict, undefined, "The kept change itself is safe");
  assert.deepEqual(result.doc!.variants[1], saved.variants[1]);
  assert.deepEqual(result.doc!.captures, saved.captures);
  assert.equal(result.doc!.source.commit, second);
});

test("a kept label and container survive an independent edit to the paragraph in the same file", () => {
  const saved = styleAll(fromCode(original), heading);
  saved.variants[0].edits[heading] = { style: { fontSize: 45 }, text: "Subscription" };
  saved.variants[0].edits[partId("section")] = { style: { opacity: 0.8 } };
  const change = changeFor(saved, { [file]: original });
  assert(change.ok);
  const exact = changedFiles({ [file]: original }, change, "").get(file)!;
  const fresh = fromCode(exact.replace("One word", "New copy"), second);
  assert.match(carry(fresh, saved).conflict ?? "", /Subscription/, "The address alone does not prove a match");
  const { before, after } = change.keptFiles![file];
  const legacy = { [file]: { before, after } };
  assert.equal(carry(fromCode(exact), saved, legacy).conflict, undefined);
  assert.match(carry(fresh, saved, legacy).conflict ?? "", /Subscription/, "Old proofs still require an exact file");
  const result = carry(fresh, saved, change.keptFiles);
  assert.equal(result.conflict, undefined);
  assert.deepEqual(result.doc.variants, saved.variants);
  assert.deepEqual(result.doc.captures, saved.captures);
  assert.doesNotMatch(JSON.stringify(change.keptFiles), /Plan|Subscription|One word|fontSize/);
  saved.variants[1].edits[partId("p")] = { style: { fontSize: 13 } };
  const mixed = carry(fresh, saved, change.keptFiles);
  assert.match(mixed.conflict ?? "", /13px/);
  assert.doesNotMatch(mixed.conflict!, /Subscription|45px|22px/);
  assert.deepEqual(mixed.doc.variants[1].edits, { [heading]: saved.variants[1].edits[heading] });
  const damaged = structuredClone(change.keptFiles!);
  Object.assign(damaged[file].parts![heading], { box: {} });
  assert.match(carry(fromCode(exact.replace("Subscription", "Cancel")), saved, damaged).conflict ?? "", /Subscription/,
    "An incomplete local receipt cannot establish a match");
});

test("an element receipt never follows moved, duplicated or repurposed actions", () => {
  const before = `export function Panel(){return <section data-key="plan"><button onClick={save}><span>Apply</span></button><p>Review</p></section>}`;
  const saved = styleAll(fromCode(before), partId("span"));
  const change = changeFor(saved, { [file]: before });
  assert(change.ok);
  const exact = changedFiles({ [file]: before }, change, "").get(file)!;
  const button = exact.match(/<button.*?<\/button>/)![0];
  for (const other of [
    exact.replace("save", "erase"),
    exact.replace('"plan"', '"billing"'),
    exact.replace("Apply", "Delete"),
    exact.replace(button, button + button),
    exact.replace(button, button + "<button onClick={save}><span>Apply</span></button>"),
    exact.replace(button, button + "<button onClick={save}><span>Apply</span></button>".repeat(2)),
  ]) {
    const result = carry(fromCode(other, second), saved, change.keptFiles);
    assert.match(result.conflict ?? "", /45px/, other);
    assert.deepEqual(result.doc.variants.map(item => item.edits), [{}, {}]);
    assert.deepEqual(result.doc.captures[0].edits, {});
  }
  assert.equal(carry(fromCode(exact.replace("Review", "Summary"), second), saved, change.keptFiles).conflict, undefined);
});

for (const combined of [false, true]) test("a standalone editor restart recognizes a kept patch without a Write receipt" +
  (combined ? " alongside a sibling edit" : ""), async () => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fetch = globalThis.fetch;
  try {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
    } });
    const saved = styleAll(fromCode(original), heading);
    const change = changeFor(saved, { [file]: original });
    assert(change.ok);
    let doc = fromCode(original);
    globalThis.fetch = async path => Response.json(path === "/keep" ? change : { doc, html: "<h1>Plan</h1>" });
    const host = serverHost("local");
    await host.load();
    host.commit(saved);
    assert((await host.keep(saved)).ok);
    const exact = changedFiles({ [file]: original }, change, "").get(file)!;
    doc = fromCode(exact.replace("Plan", "Delete"));
    await assert.rejects(serverHost("other").load(), /45px/);
    doc = fromCode(combined ? exact.replace("One word", "A different paragraph") : exact);
    const restarted = (await serverHost("next").load()).doc;
    assert.deepEqual(restarted.variants[1], saved.variants[1]);
    assert.deepEqual(restarted.captures, saved.captures);
    const stored = [...values.values()].map(text => JSON.parse(text)).find(value => value.source);
    assert.equal(stored.source.files[file], doc.source.files[file],
      "The next local reopen uses the newly recognized code");
    doc = fromCode("// unrelated change after reopen\n" + exact);
    assert.deepEqual((await serverHost("again").load()).doc.captures, saved.captures);
  } finally {
    globalThis.fetch = fetch;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

for (const extra of ["", "export const footer = 'Updated';\n"]) test("an earlier Keep inside a shared button lands after a second Keep" +
  (extra ? " with another change in the file" : ""), () => {
  const before = "export function Panel(){return <button onClick={save}><span>Apply</span><em>Now</em></button>}";
  const a = fromCode(before);
  a.variants[0].edits = { [partId("span")]: { style: { fontSize: 41 } } };
  a.variants.push({ id: "b", name: "Other", edits: { [partId("em")]: { style: { fontSize: 19 } } } });
  const b = { ...a, active: "b" };
  const left = changeFor(a, { [file]: before }), right = changeFor(b, { [file]: before });
  assert(left.ok && right.ok && left.keptFiles && right.keptFiles);
  const firstOnly = extra + changedFiles({ [file]: before }, left, "").get(file)!;
  const lastOnly = extra + changedFiles({ [file]: before }, right, "").get(file)!;
  const previous = rememberKept(a, undefined, left.keptFiles);
  assert.equal(carry(fromCode(firstOnly, second), b, previous).conflict, undefined);
  const proofs = rememberKept(b, previous, right.keptFiles);
  for (const jsx of [firstOnly, lastOnly]) {
    const reopened = carry(fromCode(jsx, second), b, proofs);
    assert.equal(reopened.conflict, undefined);
    assert.deepEqual(reopened.doc.variants, b.variants);
    const changed = carry(fromCode(jsx.replace("save", "erase"), second), b, proofs);
    assert.match(changed.conflict ?? "", /41px/);
    assert.match(changed.conflict ?? "", /19px/);
  }
  assert.deepEqual(rememberKept(b, proofs, right.keptFiles), proofs, "A repeated Keep adds no new evidence");
});

test("earlier Keep hashes are bounded and apply only to the base they were checked against", () => {
  const saved = styleAll(fromCode(original), heading);
  const fresh: EditorDoc[] = [];
  let proofs: FileChanges | undefined;
  for (let i = 0; i <= MAX_VARIANTS; i++) {
    saved.variants[0].edits[heading] = { style: { fontSize: 24 + i } };
    const change = changeFor(saved, { [file]: original });
    assert(change.ok && change.keptFiles);
    proofs = rememberKept(saved, proofs, change.keptFiles);
    fresh.push(fromCode(changedFiles({ [file]: original }, change, "").get(file)!, second));
  }
  assert(proofs);
  assert.equal(proofs[file].earlier?.length, MAX_VARIANTS - 1);
  assert.equal(proofs[file].parts![heading].earlier?.length, MAX_VARIANTS - 1);
  assert.ok(carry(fresh[0], saved, proofs).conflict, "Expired evidence requires review");
  assert.equal(carry(fresh[1], saved, proofs).conflict, undefined);
  const { before, after, earlier } = proofs[file];
  assert.equal(carry(fresh[1], saved, { [file]: { before, after, earlier } }).conflict, undefined);
  const rebased = styleAll(fromCode("// Different base\n" + original), heading);
  assert.ok(carry(fresh[1], rebased, proofs).conflict);
});

for (const mode of ["hosted", "folder", "standalone"]) test("separate Keeps from two versions land together in one file • " + mode, async () => {
  const a = styleAll(fromCode(original), heading);
  a.variants[0].edits[partId("section")] = { style: { opacity: 0.8 } };
  a.variants[1].edits = { [partId("p")]: { style: {}, text: "Two words" } };
  const b = { ...a, active: "b" };
  const firstKeep = changeFor(a, { [file]: original }), lastKeep = changeFor(b, { [file]: original });
  assert(firstKeep.ok && lastKeep.ok && firstKeep.keptFiles && lastKeep.keptFiles);
  const together = changedFiles({ [file]: original }, firstKeep, "").get(file)!.replace("One word", "Two words");
  const fresh = fromCode(together, second);
  let reopened: EditorDoc;
  if (mode === "standalone") {
    const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), fetch = globalThis.fetch;
    const values = new Map<string, string>();
    try {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
        getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
      } });
      let doc = a;
      globalThis.fetch = async path => Response.json(path === "/keep" ? (doc === a ? firstKeep : lastKeep) : { doc, html: "<h1>Plan</h1>" });
      const host = serverHost("local");
      await host.load();
      host.commit(doc);
      assert((await host.keep(doc)).ok);
      doc = b;
      host.commit(doc);
      assert((await host.keep(doc)).ok);
      doc = fresh;
      reopened = (await serverHost("next").load()).doc;
    } finally {
      globalThis.fetch = fetch;
      if (storage) Object.defineProperty(globalThis, "localStorage", storage);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  } else {
    let proofs;
    if (mode === "hosted") {
      const { auth, project, projectId } = await testStore(first, source.repo);
      const store = cloudStore(auth as never, project);
      const html = "<h1>Plan</h1>";
      const { designId } = await store.create({ doc: a, html }, await store.link());
      await store.keep(designId, 1, { ...firstKeep, html });
      await designSession(store, { action: "sync", designId, projectId, revision: 1, steps: [{ path: ["active"], value: "b" }] });
      await store.keep(designId, 2, { ...lastKeep, html });
      assert.deepEqual((await store.draft(designId))!.change, lastKeep, "The review still covers only the latest Keep");
      proofs = (await store.read(designId))!.keptFiles;
    } else {
      const home = mkdtempSync(join(tmpdir(), "studio-keeps-"));
      try {
        const store = fileStore("project", home), designId = "twoKeeps";
        const record = { designId, kind: "component" as const, selection: null, hand: {}, agent: {}, notes: [] };
        assert(await store.write({ ...record, doc: a as unknown as Json, revision: 1 }, 0));
        assert(await store.rememberKeep!(designId, 1, firstKeep.keptFiles));
        assert(await store.write({ ...record, doc: b as unknown as Json, revision: 2 }, 1));
        assert(await store.rememberKeep!(designId, 2, lastKeep.keptFiles));
        proofs = (await fileStore("project", home).read(designId))!.keptFiles;
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    const result = carry(fresh, b, proofs);
    assert.equal(result.conflict, undefined);
    reopened = result.doc;
    assert.match(carry(fromCode(together.replace("Plan", "Delete")), b, proofs).conflict ?? "", /45px/);
  }
  assert.deepEqual(reopened.variants, b.variants);
  assert.deepEqual(reopened.captures, b.captures);
});

test("an original box moved inside a new wrapper or between parents cannot lend its style to a replacement", () => {
  const panel = (body: string) => fromCode(`export function Panel(){return <main>${body}</main>}`);
  const a = "<div><p>A</p></div>", b = "<div><p>B</p></div>";
  const nested = `<div><h1>B</h1>${a}</div>`;
  const rows = (left: string, right: string) => `<section>${left}</section><aside>${right}</aside>`;
  for (const [before, after] of [
    [a, nested], [nested, a], [rows(a, b), rows(b, a)], [a, `<div>${a}${a}</div>`],
    [rows(a, a), rows(nested, a)],
  ]) {
    const saved = styleAll(panel(before), partId("div"));
    assert.match(carry(panel(after), saved).conflict ?? "", /45px/, after);
  }
});

test("a box’s own editable words are distinct from its children", () => {
  const panel = (words: string, label: string) => fromCode(`export function Panel(){return <div>${words}<small>${label}</small></div>}`);
  const saved = panel("Plan", "Version");
  saved.variants[0].edits = { [partId("div")]: { style: {}, text: "Subscribe" } };
  assert.match(carry(panel("Cancel", "Version"), saved).conflict ?? "", /Subscribe/);
  assert.equal(carry(panel("Plan", "Revision"), saved).conflict, undefined);
});

test("lost local Write reply clears only the values in the receipt before Undo", async () => {
  const part = file + "#Panel.h1.1";
  const original = newDoc(source, { [part]: title });
  const reviewed = structuredClone(original);
  reviewed.variants[0].edits[part] = { style: { fontSize: 43, opacity: 0.6 } };
  const draft = structuredClone(reviewed);
  draft.variants[0].edits[part].style.opacity = 0.8;
  const before = source.files[file], after = "1".repeat(64);
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fetch = globalThis.fetch;
  try {
    let saved = JSON.stringify(draft);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => key.endsWith(":keep") ? null : saved,
      setItem: (_: string, value: string) => { saved = value; },
    } });
    globalThis.fetch = async () => Response.json({
      doc: { ...original, source: { ...source, files: { [file]: after } }, approvedFiles: { [file]: { before, after } } },
      written: { receipt: "once", what: "Saved" }, applied: { reviewed, unresolved: [{ part, property: "opacity" }] },
    });
    const reopened = await serverHost("local").load();
    assert.equal(reopened.written?.receipt, "once");
    assert.deepEqual(reopened.doc.variants[0].edits[part].style, { opacity: 0.8 });
    globalThis.fetch = async () => Response.json({ doc: { ...original, approvedFiles: { [file]: { before: after, after: before } } } });
    const undone = await serverHost("local").load();
    assert.deepEqual(undone.doc.variants[0].edits[part].style, { opacity: 0.8 });
  } finally {
    globalThis.fetch = fetch;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
