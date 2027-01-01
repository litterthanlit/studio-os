/** Hand edits and agent edits on one saved design. Real rules and Convex functions, no network. */
import assert from "node:assert/strict";
import { openFrame, shownIn } from "../../lib/editor/frame";
import { PROTOCOL, type ToPage } from "../../lib/editor/page/protocol";
import { chatHost, type SyncReply } from "../../lib/editor/chat";
import { hasEditTargets } from "../../lib/editor/component";
import { afterWrite, newDoc, NO_LOOK, type BuiltDoc } from "../../lib/editor/document";
import type { EditorRemote } from "../../lib/editor/host";
import { serverHost } from "../../lib/editor/local";
import { fill, matter, strip, type MatterDoc } from "../../lib/editor/matter";
import { diff, patch, type Json } from "../../lib/editor/patch";
import { designRequest, designSession, type DesignRecord, type DesignRequest, type DesignStore } from "../../lib/editor/session";
import { testDesigns } from "./store";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = async (what: string, ready: () => unknown) => {
  for (let i = 0; i < 200; i++) { if (ready()) return; await wait(20); }
  assert.fail("Timed out: " + what);
};

/** Each pointer movement changes one immutable edit. Existing parts and the
 * panel that follows the immediate draw should reuse its declarations. */
function dragStyles() {
  const doc = newDoc({ entry: { file: "Page.tsx", name: "Page" }, files: {}, repo: null, commit: null, root: "", look: NO_LOOK }, {});
  const cache = new WeakMap();
  let reads = 0;
  const prior = Object.fromEntries(Array.from({ length: 60 }, (_, i) =>
    ["part" + i, { style: { get fontSize() { reads++; return 18; }, states: { hover: { opacity: 0.6 } } } }]));
  for (let px = 20; px < 40; px++) {
    const edits = { ...prior, dragged: { style: { fontSize: px }, text: "Size " + px } };
    const next = { ...doc, variants: [{ ...doc.variants[0], edits }] };
    const direct = shownIn(next, cache);
    assert.deepEqual(shownIn(next, cache), direct);
    assert.deepEqual(direct.find(it => it.part === "part0")?.states, [["hover", { opacity: "0.6" }]]);
    const part = direct.find(it => it.part === "dragged")!;
    assert.equal(part.css["font-size"], px + "px");
    assert.equal(part.text, "Size " + px);
  }
  assert.equal(reads, 60, "A drag kept rebuilding CSS for untouched parts");
}

/** A drag draws one picture per frame, whether the page is quick to answer or slow. */
async function pacing() {
  const view = new EventTarget(), contentWindow = {};
  const got: Extract<ToPage, { type: "show" }>[] = [];
  let page!: MessagePort;
  const live = openFrame({ contentWindow, setAttribute() {}, ownerDocument: { defaultView: view, head: { querySelector: () => true } } } as unknown as HTMLIFrameElement,
    "", () => {}, { hand: (_, __, [port]) => { page = port; } });
  view.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, data: { studio: "editable", protocol: PROTOCOL } }));
  page.onmessage = ({ data }) => { if (data.type === "show") got.push(data); };
  page.postMessage({ type: "ready", protocol: PROTOCOL });
  await wait(30);
  const drag = (n: number) => live.show([{ part: "p" + n, css: {}, states: [] }], true);
  const last = () => got.at(-1)?.shown[0]?.part;
  try {
    drag(0); drag(1); drag(2);
    await wait(8);
    assert.deepEqual([got.length, last()], [1, "p0"], "A second edit in the same frame waits for the answer");
    page.postMessage({ type: "drawn", seq: got[0]!.seq });
    await until("the newest edit follows the answer", () => got.length === 2);
    assert.equal(last(), "p2", "The edit between them is never drawn");

    // This page never answers again. The drag goes on, and stops at three.
    for (let n = 3; n < 30; n++) { drag(n); await wait(8); }
    assert.equal(got.length, 4, "No more than three edits wait for a slow page");
    page.postMessage({ type: "drawn", seq: got[1]!.seq });
    await until("the last edit is drawn", () => last() === "p29");
  } finally { live.close(); page.close(); }
}

function patches() {
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const value = (deep: number): Json => {
    const kind = pick(deep ? 6 : 4);
    if (kind === 0) return pick(9);
    if (kind === 1) return "s" + pick(4);
    if (kind === 2) return null;
    if (kind === 3) return [pick(3), pick(3)];
    if (kind === 4) return Object.fromEntries(Array.from({ length: pick(4) }, () => ["k" + pick(5), value(deep - 1)]));
    return [...new Set(Array.from({ length: 1 + pick(4) }, () => pick(6)))].map((id) => ({ id: "i" + id, v: value(deep - 1) }));
  };
  for (let i = 0; i < 3000; i++) {
    const [a, b] = [{ x: value(3), y: value(2) }, { x: value(3), y: value(2) }];
    assert.deepEqual(patch(a, diff(a, b)), b);
  }
  const poisoned = patch({ a: 1 }, [{ path: ["__proto__", "bad"], value: true }, { path: ["constructor", "prototype", "bad"], value: true }]);
  assert.equal(({} as { bad?: boolean }).bad, undefined);
  assert.deepEqual(poisoned, { a: 1 });
}

function resetEdits() {
  for (const list of ["variants", "captures"]) {
    const version = (edits: Json) => ({ [list]: [{ id: "a", edits }] });
    const before = version({ title: { style: { fontSize: 24 } } });
    const emptied = version({});
    const reset = diff(before, emptied);
    const subtitle = { style: { opacity: 0.6 } };
    const concurrent = version({ title: { style: { fontSize: 24, gap: 8 } }, subtitle });
    const expected = version({ title: { style: { gap: 8 } }, subtitle });
    assert.deepEqual(patch(concurrent, reset), expected, "Clearing the last edit preserves new properties and parts");
    assert.deepEqual(patch(emptied, diff(before, concurrent)), expected, "Either save can land first");
    assert.deepEqual(patch(before, reset), emptied, "An empty part edit disappears");
    const words = version({ title: { style: {}, text: "One" } });
    const styled = version({ title: { style: { gap: 8 }, text: "One" } });
    assert.deepEqual(patch(before, diff(before, words)), words);
    assert.deepEqual(patch(version({ title: { style: { gap: 8 } } }), diff(emptied, words)), styled);
    assert.deepEqual(patch(styled, diff(words, emptied)), version({ title: { style: { gap: 8 } } }));
    assert.deepEqual(patch(styled, diff(styled, words)), words, "Clearing a style preserves text");
    assert.deepEqual(patch(words, diff(words, emptied)), emptied);
  }
  console.log("PASS clearing the final property leaves concurrent part and style edits intact");
}

/** Another tab's save reaches this one after the person started editing a stale page. */
async function lateHandEdit() {
  for (const [otherSize, gap, byHand] of [[37, 10, "both"], [36, 10, "both"], [37, 10, "neither"],
    [32, 10, "both"], [32, 8, "size"], [32, 8, "gap"]] as const) {
    const doc = { size: 32, gap: 8 };
    const local = { ...doc, size: 36 };
    const poll = Promise.withResolvers<SyncReply>();
    let writes = 0;
    const host = chatHost({
      start: { doc, revision: 1 },
      document: { designId: "test", title: "Test", strip: d => d, fill: d => d, changes: () => [], property: path => path },
      link: {
        tell() {}, ask: async () => false,
        async sync(args) {
          if (args.steps) writes++;
          return args.revision === 1 ? poll.promise : { revision: args.revision + (args.steps ? 1 : 0) };
        },
      },
    });
    try {
      host.onRemote(update => host.commit(update.onto(host.current()!)));
      const request = host.retry();
      host.commit(local);
      assert.match(host.saved(), /saving/i, "The editor cannot claim a pending change is saved");
      // Another tab can edit and Undo before the poll returns, leaving the
      // same value or even the same whole document as before.
      poll.resolve({ revision: otherSize === doc.size ? 3 : 2, doc: { size: otherSize, gap },
        ...(byHand !== "neither" && { hand: byHand === "both" ? [["size"], ["gap"]] : [[byHand]] }) });
      await request;
      const sizeChanged = byHand === "size" || byHand === "both";
      if (sizeChanged && otherSize !== local.size) {
        await assert.rejects(host.settle(host.current()!), /another tab/i);
        assert.deepEqual(host.current(), local, "The unsaved hand edit stays on screen");
        assert.equal(writes, 0, "A late poll must not silently authorize overwriting another tab's edit");
      } else {
        await host.settle(host.current()!);
        assert.match(host.saved(), /is saved/i);
        assert.deepEqual(host.current(), { size: 36, gap }, "Merge unrelated edits and keep the hand edit over the agent's");
        assert.equal(writes, sizeChanged ? 0 : 1);
      }
    } finally { host.close(); }
  }
  console.log("PASS a late poll cannot hide a concurrent hand edit, matching values still converge");
}

/** The embedded editor has no browser draft. Keep its disputed value on
 * screen and stop instead of promoting a queued Undo past another save. */
async function lateMatchingSave() {
  for (const other of ["size", "gap"]) {
    const doc = { size: 32, gap: 8 };
    const reply = Promise.withResolvers<SyncReply>();
    let writes = 0;
    const host = chatHost({
      start: { doc, revision: 1 },
      document: { designId: "test", title: "Test", strip: d => d, fill: d => d, changes: () => [], property: path => path },
      link: {
        tell() {}, ask: async () => false,
        async sync(args) {
          if (args.steps) writes++;
          return args.revision === 1 ? reply.promise : { revision: args.revision + (args.steps ? 1 : 0) };
        },
      },
    });
    try {
      host.onRemote(update => host.commit(update.onto(host.current()!)));
      host.commit({ ...doc, size: 41 });
      const request = host.retry();
      host.commit(doc);
      reply.resolve({ revision: other === "size" ? 2 : 3, doc: { ...doc, size: 41 }, hand: [[other]] });
      await request;
      if (other === "size") {
        await assert.rejects(host.settle(host.current()!), /another tab/i);
        assert.equal(writes, 1, "The Undo must not erase the matching value from the other tab");
      } else {
        await host.settle(host.current()!);
        assert.equal(writes, 2, "A different property must not block Undo");
      }
      assert.deepEqual(host.current(), doc);
    } finally { host.close(); }
  }
  console.log("PASS a queued Undo cannot silently replace an identical edit from another panel");
}

async function missingTarget() {
  const reason = "The code or version changed. Reload to review your unsaved edits.";
  const local = { size: 31 };
  let writes = 0;
  const host = chatHost({
    start: { doc: { size: 20 }, revision: 1 },
    document: { designId: "test", title: "Test", strip: d => d, fill: d => d, changes: () => [], property: path => path },
    link: {
      tell() {}, ask: async () => false,
      async sync() { writes++; throw new Error(reason); },
    },
  });
  try {
    host.commit(local);
    await assert.rejects(host.settle(local), { message: reason });
    await host.retry();
    assert.equal(writes, 1, "A removed target cannot be fixed by retrying");
    assert.deepEqual(host.current(), local, "The unsaved value stays on screen");
    assert.equal(host.saved(), reason);
  } finally { host.close(); }
  console.log("PASS a removed target stops retries and leaves the unsaved value on screen");
}

async function lostReplyAfterDeletion() {
  const file = "Card.jsx", part = file + "#Card.span.0";
  const deleted = newDoc({ entry: { file, name: "Card" }, files: {}, repo: null, commit: null, root: "", look: NO_LOOK },
    { [part]: { name: "Label", tag: "span", file, parent: null, line: 1 } });
  for (const list of ["variants", "captures"] as const) for (const reply of ["lost", "late"]) {
    const doc = structuredClone(deleted);
    doc[list].push({ id: "b", name: "Version B", at: 1, edits: {} });
    const edit = (fontSize: number) => {
      const local = structuredClone(doc);
      local[list].at(-1)!.edits[part] = { style: { fontSize } };
      return local;
    };
    const answer = Promise.withResolvers<SyncReply>();
    let writes = 0, backup = "";
    const kind = { designId: "test", title: "Test", strip: (d: typeof doc) => d, fill: (d: typeof doc) => d,
      changes: () => [], property: (path: string[]) => path, hasEditTargets };
    const host = chatHost({
      start: { doc, revision: 1 }, document: kind,
      draft: { restore: d => d, save(base, current) {
        backup = JSON.stringify(diff(base as unknown as Json, current as unknown as Json));
      } },
      link: {
        tell() {}, ask: async () => false,
        async sync(args) {
          if (args.steps && ++writes === 1 && reply === "lost") throw new Error("Lost reply");
          return answer.promise;
        },
      },
    });
    try {
      host.onRemote(update => host.commit(update.onto(host.current()!)));
      host.commit(edit(35));
      const request = host.retry();
      if (reply === "lost") await request;
      const latest = edit(41);
      host.commit(latest);
      answer.resolve({ revision: 3, doc: deleted as unknown as Json });
      await (reply === "lost" ? host.retry() : request);
      assert.match(host.saved(), /version changed/i, list + " + " + reply);
      assert.deepEqual(host.current(), latest, "The unsaved value stays on its original version");
      assert.match(backup, /"value":41/);
      await host.retry();
      assert.equal(writes, 1, "The removed version must not be re-created");
    } finally { host.close(); }
  }
  console.log("PASS a lost or late save cannot clear the edit or recreate a removed version or capture");
}

async function largeReset() {
  const designId = "large-reset", projectId = "test", file = "List.jsx";
  const ids = Array.from({ length: 81 }, (_, i) => file + "#List.span." + i);
  const doc = newDoc({ entry: { file, name: "List" }, files: {}, repo: null, commit: null, root: "", look: NO_LOOK },
    Object.fromEntries(ids.map(id => [id, { name: "Item", tag: "span", file, parent: null, line: 1 }])));
  const reset = structuredClone(doc);
  for (const id of ids) doc.variants[0].edits[id] = { style: {
    fontSize: 24, gap: 8, opacity: 0.6, borderRadius: 4, padding: { left: 3 },
  } };
  let record: DesignRecord = { designId, revision: 1, kind: "component", selection: null,
    hand: {}, agent: {}, notes: [], doc: doc as unknown as Json };
  const store: DesignStore = {
    latest: async () => designId, read: async () => record, head: async () => record, async select() {},
    async write(next) { record = next; return true; },
  };
  const sync = (args: object) => designSession(store, designRequest.parse({ action: "sync", designId, projectId, ...args })) as Promise<SyncReply>;
  const batches: number[] = [];
  let pending = 0, dropReply = true;
  const host = chatHost<typeof doc>({
    start: { doc, revision: 1 },
    document: { designId, title: "List", strip: d => d, fill: d => d, changes: () => [], property: path => path },
    draft: { restore: d => d, save(base, current) { pending = diff(base as unknown as Json, current as unknown as Json).length; } },
    link: {
      tell() {}, ask: async () => false,
      async sync(args) {
        batches.push(args.steps?.length ?? 0);
        const reply = await sync(args);
        if (dropReply) { dropReply = false; throw new Error("Lost reply"); }
        return reply;
      },
    },
  });
  try {
    host.onRemote(update => host.commit(update.onto(host.current()!)));
    host.commit(reset);
    await host.retry();
    assert.equal(batches[0], 400, "Reset must fit the sync request limit");
    assert.equal(pending, 405, "A lost reply keeps the entire backup");
    const last = ids.at(-1)!;
    await sync({ revision: 1, steps: [{ path: ["variants", "a", "edits", last, "style", "fontWeight"], value: 700 }] });
    await host.retry();
    assert.equal(pending, 5, "Only acknowledged deletions leave the backup");
    await host.settle(host.current()!);
    assert.deepEqual(batches, [400, 400, 5]);
    assert.equal(pending, 0);
    assert.deepEqual(host.current()!.variants[0].edits, { [last]: { style: { fontWeight: 700 } } });
    assert.deepEqual(record.doc, host.current());
    const restored = structuredClone(doc);
    restored.variants[0].edits[last].style.fontWeight = 700;
    host.commit(restored);
    assert.equal(pending, 405, "Undo restores every property cleared by Reset");
    await host.settle(restored);
    assert.deepEqual(batches.slice(3), [400, 5]);
    assert.equal(pending, 0);
    assert.deepEqual(record.doc, restored, "Undo reaches the server with the concurrent edit intact");
    // A real Undo after a lost response needs a read first. Another
    // property can have changed since that response was sent.
    dropReply = true;
    const resized = structuredClone(restored);
    resized.variants[0].edits[last].style.fontSize = 39;
    host.commit(resized);
    await host.retry();
    await sync({ revision: record.revision, steps: [{ path: ["variants", "a", "edits", last, "style", "opacity"], value: 0.4 }] });
    host.commit(restored);
    await host.retry();
    await host.settle(host.current()!);
    const final = host.current()!.variants[0].edits[last].style;
    assert.equal(final.fontSize, 24, "Polling after a lost reply must not reverse Undo");
    assert.equal(final.opacity, 0.4);
    assert.deepEqual(record.doc, host.current());
    console.log("PASS large reset and Undo fit sync limits and preserve a concurrent edit across a lost reply");
  } finally { host.close(); }
}

// Replies are read loosely here, the way an agent would.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = Record<string, any>;

async function localRename() {
  const file = "Panel.jsx", part = file + "#Panel.h1.1";
  const fresh = (name: string, hash: string): BuiltDoc => newDoc({
    repo: null, root: "", entry: { file, name: "default" }, commit: null, files: { [file]: hash }, look: NO_LOOK,
  }, { [part]: { name, file, tag: "h1", line: 1, parent: null, words: true } });
  let page = fresh("Title", "a");
  let stored: string | null = null;
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalFetch = globalThis.fetch;
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: () => stored, setItem: (_: string, value: string) => { stored = value; },
    } });
    globalThis.fetch = async () => Response.json({ doc: page, html: "<h1>Preview</h1>" });
    const host = serverHost("local");
    const { doc } = await host.load();
    doc.variants[0].edits = { [part]: { style: {}, text: "New" } };
    const edits = { [part]: { style: { fontSize: 35 } } };
    doc.variants.push({ id: "b", name: "Other", edits });
    doc.captures.push({ id: "c", name: "Backup", at: 1, edits });
    host.commit(afterWrite(doc, doc, []));
    for (const [name, before, after] of [["New", "a", "b"], ["Title", "b", "a"]]) {
      page = { ...fresh(name, after), approvedFiles: { [file]: { before, after } } };
      await host.load(true);
      // The next process has no in-memory Write or Undo receipt.
      page = fresh(name, after);
      const resumed = (await serverHost("restart").load()).doc;
      assert.deepEqual([resumed.variants[1].edits, resumed.captures[0].edits], [edits, edits]);
      assert.equal(resumed.parts[part].name, name);
    }
    console.log("PASS local drafts survive restart after an approved rename and Undo");
  } finally {
    globalThis.fetch = originalFetch;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

async function main() {
  await localRename();
  dragStyles();
  await pacing();
  patches();
  resetEdits();
  await lateHandEdit();
  await lateMatchingSave();
  await missingTarget();
  await lostReplyAfterDeletion();
  await largeReset();
  const { store, as, ownerId, otherId, projectId } = await testDesigns();
  const run = async (input: Record<string, unknown>) =>
    designSession(store, designRequest.parse({ projectId, ...input }) as DesignRequest) as Promise<Reply>;

  const opened = await run({ action: "open" });
  const { designId } = opened;
  assert.equal((await run({ action: "open" })).designId, designId, "opening again resumes");
  assert.equal(JSON.stringify(opened.doc).includes('"form"'), false, "typed sample values stay on the device");
  const id = opened.doc.boards[0].id as string;
  const saved = async () => (await store.read(designId))!.doc as unknown as MatterDoc;
  const described = async (part: string) => (await run({ action: "read" })).design.parts.find((p: { id: string }) => p.id === part);
  const pad = (n: number) => ({ top: n, right: n, bottom: n, left: n });

  // The agent reads, the person changes padding, then the agent writes from its older read.
  const read = await run({ action: "read" });
  await run({ action: "sync", designId, revision: read.revision, selection: { id: "person", label: "Recipient" },
    steps: [{ path: ["boards", id, "style", "person", "pad"], value: 30 }] });
  const mixed = await run({ action: "edit", designId, revision: read.revision, note: "Calmer recipient", ops: [
    { op: "style", part: "person", set: { padding: 8, background: "#E3EBFF" } },
    { op: "style", part: "person", set: { background: "url(https://evil.invalid)" } },
    { op: "style", part: "nope", set: { gap: 1 } },
    { op: "text", part: "send-label", text: "Send it" },
  ] });
  assert.deepEqual(mixed.keptHandEdits, ["Recipient padding"]);
  assert.equal(mixed.refused.length, 2, "one bad op leaves the good ones standing");
  assert.equal(mixed.design.selected.id, "person", "the agent can read what is selected");
  const person = await described("person");
  assert.deepEqual([person.style.padding, person.style.background], [pad(30), "#E3EBFF"]);
  assert.equal((await described("send-label")).text, "Send it");

  // After seeing it, the agent may change it. The person then drags without having seen that yet. The person wins.
  const before = mixed.revision;
  const seen = await run({ action: "edit", designId, revision: before, note: "Tighter", ops: [{ op: "style", part: "person", set: { padding: { left: 12 } } }] });
  assert.equal(seen.keptHandEdits, undefined);
  assert.deepEqual((await described("person")).style.padding, { ...pad(30), left: 12 });
  const late = await run({ action: "sync", designId, revision: before, steps: [{ path: ["boards", id, "style", "person", "pad"], value: 26 }] });
  assert.ok(late.doc, "the panel hears about the agent's edit in the same reply");
  assert.equal(late.note, "Tighter");
  assert.deepEqual((await described("person")).style.padding, pad(26));

  // A lost reply is sent again. Nothing changes twice.
  const again = await run({ action: "sync", designId, revision: before, steps: [{ path: ["boards", id, "style", "person", "pad"], value: 26 }] });
  assert.equal(again.revision, late.revision);
  assert.equal((await run({ action: "sync", designId, revision: again.revision })).doc, undefined, "a quiet poll carries no document");

  // Ten saves at once all land.
  await Promise.all(Array.from({ length: 5 }, (_, i) => run({ action: "sync", designId, revision: again.revision,
    steps: [{ path: ["boards", id, "style", ["card", "wallet", "amount", "person", "send"][i]!, "opacity"], value: 90 - i }] })));
  const all = (await saved()).boards[0]!.style;
  assert.deepEqual([all.card!.opacity, all.wallet!.opacity, all.amount!.opacity, all.person!.opacity, all.send!.opacity], [90, 89, 88, 87, 86]);

  // A separate idea keeps the first one intact.
  const latest = await run({ action: "read" });
  await run({ action: "edit", designId, revision: latest.revision, note: "Another idea", ops: [
    { op: "variant", id: "calm", name: "Calm" }, { op: "layout", order: ["person", "wallet", "amount", "activity"], gap: 24, columns: 1 },
  ] }).catch((error) => assert.fail(error));
  const two = await saved();
  assert.deepEqual([two.boards.length, two.index, two.boards[1]!.layout.gap, two.boards[0]!.layout.gap], [2, 1, 24, 16]);

  await assert.rejects(run({ action: "sync", designId, revision: 1, steps: [{ path: ["boards"], value: 4 }] }), /can open/);
  await assert.rejects(designSession(as(otherId), { action: "read", projectId }), /FORBIDDEN/);
  await assert.rejects(designSession(as(ownerId, "wrong"), { action: "read", projectId }));
  assert.throws(() => designRequest.parse({ action: "edit", projectId, designId, revision: 1, note: "", ops: [] }));
  const fresh = await run({ action: "open", fresh: true });
  assert.notEqual(fresh.designId, designId);
  assert.equal((await run({ action: "open", designId })).revision, (await run({ action: "read", designId })).revision);

  await panel(run, designId, id);
  await duringGesture();
  console.log("PASS · hand and agent edits, stale reads, lost replies, races, refusals and access · real Convex functions in memory");
}
/** A request started before a drag can finish in the middle of it. Neither
 * the remote edit nor a queued model notification may interrupt the hand. */
async function duringGesture() {
  const events = new EventTarget();
  const pointer = (type: string, pointerId: number) => events.dispatchEvent(Object.assign(new Event(type), { pointerId }));
  Reflect.set(globalThis, "window", events);
  Reflect.set(globalThis, "document", new EventTarget());
  let release!: () => void;
  const reply = new Promise<void>(done => { release = done; });
  let calls = 0, tells = 0, received = 0;
  const doc = { size: 12, color: "red" };
  const host = chatHost({
    start: { doc, revision: 1 },
    document: { designId: "test", title: "Test", strip: d => d, fill: d => d, changes: () => [], property: path => path },
    link: {
      async sync() {
        if (++calls === 1) {
          await reply;
          return { revision: 2, doc: { size: 18, color: "blue" } };
        }
        return { revision: 3 };
      },
      tell() { tells++; }, ask: async () => assert.fail("Asked during a drag"),
    },
  });
  try {
    host.onRemote(update => { received++; update.onto(host.current()!); });
    host.mention("Queued just before pointerdown");
    host.commit({ ...doc, size: 14 });
    await until("request in flight", () => calls);
    pointer("pointerdown", 1);
    pointer("pointerdown", 2);
    release();
    pointer("pointerup", 2);
    assert.equal(await host.ask("Hello"), false);
    await wait(600);
    assert.deepEqual([calls, tells, received], [1, 0, 0]);
    pointer("pointerup", 1);
    host.commit({ ...doc, size: 27 });
    await until("delayed reply and notification", () => received && tells && calls >= 2);
    assert.deepEqual(host.current(), { size: 27, color: "blue" });
    console.log("PASS in-flight edit and model context wait for the last pointer, hand wins");
  } finally {
    host.close();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  }
}

/** The panel's side, against the same server, with replies that arrive late or never. */
async function panel(run: (input: Record<string, unknown>) => Promise<Reply>, designId: string, id: string) {
  let fail = 0, gate: Promise<void> | undefined, savedRevision = 0;
  const told: string[] = [];
  const heard: EditorRemote<MatterDoc>[] = [];
  const host = chatHost<MatterDoc>({
    document: { designId, title: "Send money", strip, fill, changes: matter.changes, property: matter.property },
    link: {
      async sync(args) {
        const reply = await run({ action: "sync", designId, ...args });
        if (args.steps?.length) {
          savedRevision = reply.revision;
          await gate;
        }
        if (fail-- > 0) throw new Error("lost");
        return reply as SyncReply;
      },
      tell: (text) => told.push(text), ask: async () => true,
    },
  });
  const change = (doc: MatterDoc, edit: (board: MatterDoc["boards"][0]) => void) => {
    const next = structuredClone(doc);
    edit(next.boards.find((b) => b.id === id)!);
    return next;
  };
  try {
    let screen = (await host.load()).doc;
    assert.ok(screen.boards[0]!.form, "sample values come back on this device");
    screen = { ...change(screen, (b) => { b.style.wallet!.radius = 33; }), index: 0 };
    host.commit(screen);
    host.select({ id: "wallet", label: "Wallet card" });
    await until("the agent hears about the hand edit", () => told.some((t) => /Selected: Wallet/.test(t) && /since your last edit:\n- Balance card, radius: 17px to 33px/.test(t)));

    // The agent changes the screen while a save is in flight and the person keeps going.
    let open!: () => void;
    gate = new Promise((done) => { open = done; });
    const at = (await run({ action: "read", designId })).revision;
    host.onRemote((update) => heard.push(update));
    screen = change(screen, (b) => { b.layout.gap = 20; });
    host.commit(screen);
    // The agent can only read a committed revision. Hold its acknowledgement
    // in flight, without racing the database write or trapping a quiet poll.
    await until("the save commits before its reply", () => savedRevision === at + 1);
    await run({ action: "edit", designId, revision: at + 1, note: "Bluer", ops: [{ op: "style", part: "wallet", variant: id, set: { background: "#B8CBFF", padding: 40 } }] });
    screen = change(screen, (b) => { b.style.wallet!.pad = 11; });
    host.commit(screen);
    open(); gate = undefined;
    await until("the edit reaches the panel", () => heard.length);
    assert.equal(heard[0]!.note, "Bluer");
    screen = heard[0]!.onto(screen);
    const mine = screen.boards.find((b) => b.id === id)!;
    assert.deepEqual([mine.style.wallet!.fill, mine.style.wallet!.pad, mine.deep?.wallet?.style.padding, mine.layout.gap], ["#B8CBFF", 11, undefined, 20]);
    host.commit(screen);

    // Two lost replies. The edit is retried until it is saved, and the person is told meanwhile.
    fail = 2;
    const states: string[] = [];
    host.onStatus((s) => states.push(s));
    screen = change(screen, (b) => { b.style.wallet!.opacity = 72; });
    host.commit(screen);
    await wait(50);
    for (let i = 0; i < 500 && states.at(-1) !== "saved"; i++) await wait(20);
    assert.ok(states.includes("offline"));
    assert.equal(states.at(-1), "saved");
    const wallet = (await run({ action: "read", designId })).design;
    assert.ok(wallet);
    const end = (await run({ action: "open", designId })).doc as MatterDoc;
    assert.deepEqual(diff(end as unknown as Json, strip(screen) as unknown as Json), [], "screen and server agree");
  } finally { host.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
