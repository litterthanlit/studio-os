/** A big app's page opens with the code it needs first. The rest is kept beside it and sent when the page asks.
 * Real Convex functions and exact changes. GitHub, the sandbox and how the bundler cuts an app up are simulated. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { newDoc, NO_LOOK, type EditorDoc } from "../../lib/editor/document";
import { designPart, readFile } from "../../lib/editor/source/read";
import { hashOf, type Change, type NoChange } from "../../lib/editor/source/write";
import { unpack, type LaterCode } from "../../lib/editor/workshop";
import { serveFiles, testStore } from "../cloud/test-store";

const first = "a".repeat(40), second = "b".repeat(40), third = "c".repeat(40);
const entry = { file: "src/App.jsx", name: "App" };
const title = "src/Settings.jsx#Settings.h1.1";
const config = Object.fromEntries(["package-lock.json"].map(p => [p, readFileSync("scripts/cloud/runner/vite/" + p, "utf8")]));
const pkg = JSON.parse(readFileSync("scripts/cloud/runner/vite/package.json", "utf8"));
const screen = (name: string, size: number, extra = "") => `export function ${name}() {
  return <section>
    <h1 style={{ fontSize: ${size} }}>${name}</h1>${extra}
  </section>;
}
`;
const app = {
  ...config, "package.json": JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, predev: "node scripts/sync.mjs" } }),
  "src/App.jsx": screen("App", 20), "src/Settings.jsx": screen("Settings", 30), "src/Help.jsx": screen("Help", 40),
  "src/prices.js": "export const price = 5;", "README.md": "An app",
  "scripts/sync.mjs": `import { cpSync } from "node:fs";\ncpSync("design/theme.css", "src/theme.css");`, "design/theme.css": ":root { --ink: #111 }",
};
/** Written by the step above, so it isn't in the repo. */
const written = "src/theme.css";
/** The app with one installed package at another version, as an update to it writes the lockfile. */
const updated = (name: string) => {
  const lock = JSON.parse(config["package-lock.json"]);
  Object.assign(lock.packages["node_modules/" + name], { version: "99.0.0", resolved: `https://registry.npmjs.org/${name}/-/${name}-99.0.0.tgz`, integrity: "sha512-" + "B".repeat(86) + "==" });
  return { "package-lock.json": JSON.stringify(lock) };
};

type Files = Record<string, string | undefined>;
type Piece = { name: string; text: string };
type Later = { code: Piece[]; missing: string[] };
type Again = { consent?: { key: string }; conflict?: { confirmation: string }; doc?: EditorDoc };

async function project(extra: LaterCode[] = []) {
  const { db, auth, project, projectId } = await testStore(first, "test/later");
  serveFiles(db);
  const ownerId = await db.run(async ctx => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const code: Record<string, Record<string, Buffer>> = {};
  const main = { tip: first };
  const built: string[] = [];
  function push(commit: string, changes: Files) {
    const next = { ...code[main.tip] };
    for (const [path, text] of Object.entries(changes)) {
      if (text === undefined) delete next[path];
      else next[path] = Buffer.from(text);
    }
    code[commit] = next;
    main.tip = commit;
  }
  push(first, app);
  const services: WorkshopServices = {
    store: owner, origin: "https://studio.invalid", role: "owner", head: async () => main.tip,
    source: async link => ({ ...code[link.baseSha] }),
    build: async ({ files, repo, commit, rootPath, wanted, large }) => {
      assert(large);
      built.push(commit);
      const facts = (file: string) => {
        const text = Buffer.from(files[file]).toString();
        return { text, files: { [file]: hashOf(text) }, classes: {},
          parts: Object.fromEntries(readFile(text, file).parts.map(part => [part.id, designPart(part, false)])) };
      };
      const screens = ["src/App.jsx", "src/Settings.jsx", "src/Help.jsx"].filter(file => file in files);
      const start = facts(wanted.file);
      const doc = newDoc({ repo, commit, root: rootPath, entry: { file: wanted.file, name: wanted.name },
        files: start.files, look: NO_LOOK }, start.parts);
      return { doc, html: start.text, reads: [...screens, "src/prices.js", written, "node_modules/react"],
        later: [...screens.filter(file => file !== wanted.file).map(file => {
          const { text: script, ...rest } = facts(file);
          return { name: file.slice(4, -1), script, ...rest };
        }), ...extra] };
    },
  };
  const send = async <T>(body: object, role: WorkshopServices["role"] = "owner") => hostedSession(
    { ...services, role, store: role === "owner" ? owner : agent },
    hostedRequest.parse({ projectId, ...body })) as Promise<T>;
  const open = async () => {
    const { key } = await send<Catalog>({ action: "catalog" });
    return (await send<{ designId: string }>({ action: "build", entry, runs: key })).designId;
  };
  const docOf = async (designId: string) => (await owner.read(designId))!.doc as unknown as EditorDoc;
  const resize = async (designId: string, part: string, value: number, role?: WorkshopServices["role"]) =>
    send({ action: "sync", designId, revision: (await owner.read(designId))!.revision,
      steps: [{ path: ["variants", "a", "edits", part, "style", "fontSize"], value }] }, role);
  const keep = async (designId: string) => send<{ kept: Change | NoChange; page?: string }>({ action: "keep", designId, revision: (await owner.read(designId))!.revision });
  const again = async (designId: string, without?: string) => {
    const request = { action: "page", designId, again: true, without };
    const { consent } = await send<Again>(request);
    return send<Again>({ ...request, ...(consent && { runs: consent.key }) });
  };
  const ask = (designId: string, later: string[], role?: WorkshopServices["role"], page?: string) =>
    send<Later>({ action: "page", designId, later, ...(page && { page }) }, role);
  /** How many pieces each stored file holds, and every file there is. */
  const stored = () => db.run(async ctx => ({
    files: (await ctx.db.system.query("_storage").collect()).length,
    pieces: (await ctx.db.query("editorCode").collect()).map(row => Object.keys(JSON.parse(row.pieces ?? "{}"))),
  }));
  return { db, auth, projectId, services, owner, agent, built, push, send, open, docOf, resize, keep, again, ask, stored };
}
const read = async ({ text }: { text: string }) => JSON.parse(await unpack([text])) as LaterCode;
const packedSize = (bytes: number): string => randomBytes(bytes * 3 / 4).toString("base64");

test("a page is sent the code it asks for, for its owner and for their agent", async () => {
  const { open, ask, docOf, agent } = await project();
  const designId = await open();
  assert.deepEqual(Object.keys((await docOf(designId)).source.files), ["src/App.jsx"]);
  for (const role of ["owner", "agent"] as const) {
    const { code: [settings, ...others], missing } = await ask(designId, ["Settings.js", "nothing.js"], role);
    assert.deepEqual([settings.name, others, missing], ["Settings.js", [], ["nothing.js"]]);
    const { script, parts, files } = await read(settings);
    assert.equal(script, app["src/Settings.jsx"]);
    assert(Object.hasOwn(parts, title));
    assert.deepEqual(files, { "src/Settings.jsx": hashOf(script) });
  }
  await assert.rejects(ask(designId, ["../Settings.js"]), /later/);
  await assert.rejects(ask(designId, []), /later/);
  await assert.rejects(ask("someone-elses", ["Settings.js"]), /DESIGN_MISSING/);
  await assert.rejects(ask(designId, ["Settings.js"], "agent", crypto.randomUUID()), /DESIGN_MISSING/);
  await assert.rejects(agent.reopen((await agent.read(designId))!, { doc: await docOf(designId), html: "x" }, await agent.link()), /FORBIDDEN/);
});

test("what doesn't fit in one reply is asked for again, and what never fits is said to be missing", async () => {
  const big = (name: string, bytes: number): LaterCode => ({ name: name + ".js", script: packedSize(bytes), parts: {}, files: {}, classes: {} });
  const { open, ask } = await project([big("one", 60_000), big("two", 60_000), big("huge", 120_000), big("never", 4_000_000)]);
  const designId = await open();
  const reply = async (names: string[], role: "owner" | "agent") => {
    const { code, missing } = await ask(designId, names.map(it => it + ".js"), role);
    return [code.map(it => it.name), missing].map(it => it.map(name => name.slice(0, -3)));
  };
  assert.deepEqual(await reply(["one", "two"], "agent"), [["one"], []]);
  assert.deepEqual(await reply(["two"], "agent"), [["two"], []]);
  assert.deepEqual(await reply(["huge", "one"], "agent"), [["one"], ["huge"]]);
  assert.deepEqual(await reply(["one", "two", "huge", "never"], "owner"), [["one", "two", "huge"], ["never"]]);
});

test("a part that arrived later is edited, kept and carried to newer code like any other", async () => {
  const { open, resize, docOf, send, keep, push, again } = await project();
  const designId = await open();
  await resize(designId, title, 44);
  const doc = await docOf(designId);
  assert.deepEqual(Object.keys(doc.source.files), ["src/App.jsx", "src/Settings.jsx"], "The design learns about that file, and only that file");
  assert.equal(doc.parts[title].tag, "h1");
  await assert.rejects(resize(designId, "src/Settings.jsx#Settings.h1.9", 44), /no longer|changed|gone/i);
  await resize(designId, title, 45, "agent");
  assert.match(JSON.stringify(await send({ action: "read", designId }, "agent")), /Settings\.h1\.1/);

  const { kept } = await keep(designId);
  assert(kept.ok, JSON.stringify(kept));
  assert.match(kept.diff, /src\/Settings\.jsx[\s\S]*-.*fontSize: 30[\s\S]*\+.*fontSize: 45/);

  push(second, { "src/App.jsx": screen("App", 20, "<p>New</p>") });
  const { doc: newer } = await again(designId);
  assert.deepEqual(newer!.variants[0].edits, { [title]: { style: { fontSize: 45 } } });
  assert.deepEqual(Object.keys(newer!.source.files), ["src/App.jsx", "src/Settings.jsx"]);
  assert.equal(newer!.source.commit, second);
});

test("what the owner has selected is described to their agent, even when it arrived later", async () => {
  const { open, send, docOf } = await project();
  const designId = await open();
  await send({ action: "sync", designId, revision: 1, selection: { id: title, label: "Title" } });
  assert.match(JSON.stringify(await send({ action: "read", designId }, "agent")), /Settings\.h1\.1/);
  assert(!Object.hasOwn((await docOf(designId)).parts, title), "Looking at it saves nothing");
});

test("a kept change stores only the code it changed, and a page that goes takes its code along", async () => {
  const { db, open, resize, keep, push, again, stored, ask, docOf } = await project();
  const designId = await open();
  const script = async (name: string, page?: string) => (await read((await ask(designId, [name], "owner", page)).code[0])).script;
  assert.deepEqual(await stored(), { files: 1, pieces: [["Settings.js", "Help.js"]] });

  push(second, { "src/Help.jsx": screen("Help", 41) });
  await again(designId);
  assert.deepEqual(await stored(), { files: 1, pieces: [["Settings.js", "Help.js"]] });
  assert.equal(await script("Help.js"), screen("Help", 41));

  await resize(designId, title, 50);
  const { page } = await keep(designId);
  assert.deepEqual(await stored(), { files: 2, pieces: [["Settings.js", "Help.js"], ["Settings.js"]] });
  assert.equal(await script("Settings.js", page), screen("Settings", 50));
  assert.equal(await script("Settings.js"), screen("Settings", 30));
  assert.equal(await script("Help.js", page), screen("Help", 41));
  await assert.rejects(ask(designId, ["Help.js"], "agent", page), /DESIGN_MISSING/);

  await resize(designId, title, 51);
  await assert.rejects(ask(designId, ["Help.js"], "owner", page), /DESIGN_MISSING/, "An older kept change is gone");
  await db.run(async ctx => {
    const row = (await ctx.db.query("editorCode").collect())[0];
    await ctx.db.patch(row._id, { pieces: row.pieces!.replace(/("Help.js":\[")./, "$1!") });
  });
  const { page: next } = await keep(designId);
  assert.deepEqual((await stored()).pieces, [["Settings.js", "Help.js"], ["Settings.js", "Help.js"]], "A piece that differs is kept beside the change");
  assert.equal(await script("Help.js", next), screen("Help", 41));

  push(third, { "src/Settings.jsx": undefined });
  const { conflict } = await again(designId);
  assert(conflict, "The owner is asked before an edit to a deleted screen is left behind");
  await again(designId, conflict.confirmation);
  assert.deepEqual(Object.keys((await docOf(designId)).source.files), ["src/App.jsx"]);
  assert.deepEqual(await stored(), { files: 1, pieces: [["Help.js"]] });
  const left = await db.run(ctx => ctx.db.query("editorPages").collect());
  assert.equal(new Set(left.map(row => row.page)).size, 1, "Nothing of an earlier page stays behind");
});

test("a push to anything the page is made of is noticed, and nothing else", async () => {
  const { open, push, send, resize, keep, owner, built } = await project();
  const designId = await open();
  const newer = async () => (await send<{ newer: boolean }>({ action: "newer", designId })).newer;
  for (const changes of [{ "README.md": "A better app" }, updated("vite")]) {
    push(second, { ...app, ...changes });
    assert.equal(await newer(), false, Object.keys(changes)[0]);
  }
  await resize(designId, title, 44);
  assert((await keep(designId)).kept.ok);
  const draft = (await owner.draft(designId))?.change.id;
  assert(draft);
  await open();
  assert.equal((await owner.draft(designId))?.change.id, draft, "A push elsewhere leaves the kept change");

  for (const changes of [{ "src/prices.js": "export const price = 6;" }, { "src/Help.jsx": screen("Help", 41) },
    { "design/theme.css": ":root { --ink: #222 }" }, { "scripts/sync.mjs": "" }, updated("react")]) {
    push(third, { ...app, ...changes });
    assert.equal(await newer(), true, Object.keys(changes)[0]);
  }
  const builds = built.length;
  await open();
  assert.equal(built.length, builds + 1, "Choosing the page again draws the newest code");
  assert.equal(await newer(), false);
});

test("an app is pictured at each of its addresses, with the code that each one needs", async () => {
  const { services, open, push, send } = await project();
  push(second, { "index.html": '<div id="root"></div><script type="module" src="/src/main.jsx"></script>', "src/main.jsx": `import { createRoot } from "react-dom/client";
import { App } from "./App";
createRoot(document.getElementById("root")).render(<App />);
` });
  const designId = await open(), jpeg = Buffer.from("a picture");
  const picture = (routes: string[], role?: WorkshopServices["role"]) => send({ action: "picture", designId, routes }, role);
  await assert.rejects(picture(["/"]), /can’t take pictures/, "The editor's own address has no browser");

  const went = ["/help/", "/help", undefined], asked: unknown[] = [];
  services.pictures = async ({ html, later }, at) => {
    asked.push([html, at, await later(["Settings.js"])]);
    return { taken: at.map((_, i) => went[i] === undefined ? undefined : { jpeg, at: went[i] }), width: 2048, height: 1280 };
  };
  const shot = { ok: true, jpegBase64: jpeg.toString("base64"), width: 2048, height: 1280 };
  assert.deepEqual(await picture(["/help", "/", "/orders"]), { commit: second, pages: [
    { path: "/help", ...shot }, { path: "/help", requestedPath: "/", ...shot }, { path: "/orders", ok: false, reason: "timeout" },
  ] });
  assert.deepEqual(asked, [[app["src/App.jsx"], ["/help", "/", "/orders"], [app["src/Settings.jsx"]]]]);
  for (const routes of [["//else.where"], ["https://else.where/"], [], ["/a", "/b", "/c", "/d"]]) await assert.rejects(picture(routes));
  await assert.rejects(picture(["/"], "agent"), /signed-in owner/);
  assert.equal(asked.length, 1);
});

test("a page that is built by itself is pictured at its own address only", async () => {
  const { services, push, send } = await project();
  push(second, { "src/pages/orders.jsx": "export default function Orders() { return <h1>Orders</h1>; }\n" });
  const { key } = await send<Catalog>({ action: "catalog" });
  const { designId } = await send<{ designId: string }>({ action: "build", entry: { file: "src/pages/orders.jsx", name: "default" }, runs: key });
  const asked: unknown[] = [];
  services.pictures = async (_, at) => {
    asked.push(at);
    return { taken: [{ jpeg: Buffer.from("x"), at: "/" }], width: 2048, height: 1280 };
  };
  const { pages } = await send<{ pages: { path: string; requestedPath?: string }[] }>({ action: "picture", designId, routes: ["/orders"] });
  assert.deepEqual([asked, pages.map(it => [it.path, it.requestedPath])], [[[undefined]], [["/orders", undefined]]]);
  await assert.rejects(send({ action: "picture", designId, routes: ["/"] }), /doesn’t draw that page/);
  await assert.rejects(send({ action: "picture", designId, routes: ["/orders", "/help"] }), /doesn’t draw that page/);
});

test("what a build said about the code is never rewritten", async () => {
  const { open, owner, docOf, agent, send } = await project();
  const designId = await open();
  const record = (await owner.read(designId))!;
  const facts = (await owner.facts(designId, [title]))!;
  assert.deepEqual(Object.keys(facts.files), ["src/Settings.jsx"]);
  const save = (change: (doc: EditorDoc) => void, store = agent) => {
    const doc = structuredClone(record.doc) as unknown as EditorDoc;
    change(doc);
    return store.write({ ...record, doc: doc as never, revision: 2 }, 1);
  };
  const part = Object.keys((await docOf(designId)).parts)[0];
  await assert.rejects(save(doc => { doc.parts[part].line = 99; }), /LINK_CHANGED/);
  await assert.rejects(save(doc => { delete doc.parts[part]; }), /LINK_CHANGED/);
  await assert.rejects(save(doc => { doc.source.files["src/App.jsx"] = "0".repeat(64); }), /LINK_CHANGED/);
  await assert.rejects(save(doc => { doc.source.commit = second; }), /LINK_CHANGED/);
  await send({ action: "sync", designId, revision: 1, steps: [{ path: ["parts", part, "line"], value: 99 }] });
  assert.deepEqual(await docOf(designId), record.doc);
  assert.equal(await save(doc => { Object.assign(doc.parts, facts.parts); Object.assign(doc.source.files, facts.files); }), true);
});

test("deleting the project deletes its code", async () => {
  const { auth, projectId, open, resize, keep, stored } = await project();
  const designId = await open();
  await resize(designId, title, 44);
  await keep(designId);
  assert.equal((await stored()).files, 2);
  await auth.mutation(api.projects.deleteProject, { projectId });
  assert.deepEqual(await stored(), { files: 0, pieces: [] });
});
