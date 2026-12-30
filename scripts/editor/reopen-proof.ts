/** Owner consent for an exact set of edits on a particular design and source revision. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hostedRequest, hostedSession, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { newDoc, NO_LOOK, type EditorDoc } from "../../lib/editor/document";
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
  const open = (without?: string, role: WorkshopServices["role"] = "owner") => hostedSession({ ...services, role },
    hostedRequest.parse({ action: "page", projectId, designId, again: true, ...(without && { without }) })) as
      Promise<{ conflict?: Conflict; doc?: EditorDoc; revision?: number }>;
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
