/** Real cloud editor mutations and queries. Simulated identities, GitHub link and built pages. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { testStore } from "../cloud/test-store";
import { chatHost, type SyncReply } from "../../lib/editor/chat";
import { chatCodeHost } from "../../lib/editor/chat-code";
import { component, hasEditTargets } from "../../lib/editor/component";
import { ownerDraft, type DraftWarning } from "../../lib/editor/cloud/draft";
import { editedPages } from "../../lib/editor/cloud/pages";
import { cloudStore, designStore } from "../../lib/editor/cloud/store";
import { activeOf, applyOps, newDoc, NO_LOOK, type EditorDoc } from "../../lib/editor/document";
import { accept, group, rename, tidied, ungroup } from "../../lib/editor/groups";
import { HAND_CHANGED } from "../../lib/editor/host";
import { designRequest, designSession, refreshed, type DesignStore } from "../../lib/editor/session";
import { unpack, PIECE } from "../../lib/editor/workshop";
import type { Change } from "../../lib/editor/source/change";
import { diff, type Json } from "../../lib/editor/patch";

async function recoveryAfterUndo() {
  const { auth, db, project, projectId, ownerId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const pin = await store.link();
  const file = "src/Card.tsx";
  const doc = newDoc({ entry: { file, name: "Card" }, files: {}, look: NO_LOOK,
    root: "", repo: pin.repoKey, commit: pin.baseSha },
    { title: { name: "Title", file, tag: "h1", line: 1, parent: null } });
  const styled = (set: Record<string, number>) => applyOps(doc, { op: "style", part: "title", set }).doc;
  const changed = styled({ fontSize: 41 });
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  try {
    const unsafe: string[] = [];
    for (const scenario of ["Undo in B", "independent edits", "same save", "not sent", "Undo in A", "same value in B", "back to 41 in B",
      "live same value", "partial live", "partial reload", "late Undo", "late value", "late mixed", "late reload",
      "late disjoint", "late retry", "late match"]) {
      storage.clear();
      const late = scenario.startsWith("late");
      const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const base = scenario === "live same value" ? styled({ fontSize: 52 }) : doc;
      const { designId } = await store.create({ doc: base, html: "<h1>Title</h1>" }, pin);
      let lost = true, writes = 0;
      const warnings: (DraftWarning | undefined)[] = [];
      const open = async () => {
        const host = chatCodeHost(chatHost<EditorDoc>({
          document: { designId, title: "Card", strip: d => d, fill: tidied, property: component.property, changes: component.changes, hasEditTargets },
          draft: ownerDraft(ownerId, projectId, designId, warning => warnings.push(warning)),
          link: {
            tell() {}, ask: async () => false,
            async sync(args) {
              const input = designRequest.parse({ action: "sync", designId, projectId, ...args });
              if (args.steps?.length) writes++;
              if (late && args.steps?.length && writes === (scenario === "late retry" ? 2 : 1)) {
                lost = false;
                arrived.resolve();
                await release.promise;
              }
              if (lost && args.steps?.length) {
                lost = false;
                if (!["not sent", "same value in B", "live same value"].includes(scenario)) await designSession(store, input);
                throw new Error("Lost reply");
              }
              return designSession(store, input) as Promise<SyncReply>;
            },
          },
        }), async () => store.page(designId), { reviewOnly: true });
        host.onRemote(update => host.commit(update.onto(host.current()!)));
        await host.load();
        return host;
      };
      const inB = async (target: EditorDoc) => {
        const current = (await store.read(designId))!;
        await designSession(store, { action: "sync", designId, projectId, revision: current.revision,
          steps: diff(current.doc, target as unknown as Json) });
      };
      let host = await open();
      try {
        if (late) {
          // A normal successful request can arrive after B saves the same
          // value. Its reply must not authorize a queued change to B's work.
          const mixed = scenario === "late mixed" || scenario === "late reload";
          const retry = scenario === "late retry";
          const disjoint = scenario === "late disjoint";
          const match = scenario === "late match";
          host.commit(mixed ? styled({ fontSize: 41, gap: 8 }) : changed);
          if (retry) await host.retry(); // A's first save landed but its reply was lost.
          const saving = host.retry();
          await arrived.promise;
          if (!match) host.commit(scenario === "late value" ? styled({ fontSize: 49 }) : doc);
          if (!retry) await inB(disjoint ? styled({ gap: 20 }) : changed);
          if (scenario === "late reload") host.close();
          release.resolve();
          await saving;
          if (scenario === "late reload") host = await open();
          await host.settle(host.current()!);
          const after = (await store.read(designId))!;
          const wanted = retry ? doc : disjoint ? styled({ gap: 20 }) : changed;
          const disputed = !retry && !disjoint && !match;
          const why = warnings.at(-1)?.pending ?? "";
          if (diff(after.doc, wanted as unknown as Json).length) unsafe.push(scenario + " overwrote another tab");
          if (diff(host.current()! as unknown as Json, wanted as unknown as Json).length) unsafe.push(scenario + " showed the wrong value");
          if (after.revision !== (mixed || disjoint ? 4 : retry ? 3 : 2)) unsafe.push(scenario + " wrote an extra revision");
          if (writes !== (retry ? 3 : mixed || disjoint ? 2 : 1)) unsafe.push(scenario + " sent " + writes + " writes");
          if (disputed ? !why.includes("fontSize") || why.includes("gap") || (scenario === "late value" && !why.includes("49"))
            : why || storage.size) unsafe.push(scenario + " did not retain only the disputed edit for review");
          host.close();
          host = await open();
          if (diff(host.current()! as unknown as Json, wanted as unknown as Json).length ||
            (warnings.at(-1)?.pending ?? "") !== why) unsafe.push(scenario + " changed after reload");
          continue;
        }
        if (scenario === "live same value" || scenario.startsWith("partial")) {
          const mixed = scenario.startsWith("partial");
          host.commit(styled(mixed ? { fontSize: 41, gap: 8 } : { fontSize: 43 }));
          await host.retry();
          host.commit(base); // A undoes all while its original write is still uncertain.
          await inB(styled(mixed ? { fontSize: 41, gap: 20 } : { fontSize: 43 }));
          if (scenario === "partial reload") { host.close(); host = await open(); }
          await host.retry();
          await host.settle(host.current()!);
          const after = (await store.read(designId))!;
          const wanted = styled(mixed ? { gap: 20 } : { fontSize: 43 });
          const why = warnings.at(-1)?.pending ?? "";
          if (diff(after.doc, wanted as unknown as Json).length) unsafe.push(scenario + " changed the wrong value: " + JSON.stringify(component.parse(after.doc).variants[0].edits));
          if (diff(host.current()! as unknown as Json, wanted as unknown as Json).length) unsafe.push(scenario + " showed the wrong value");
          if (writes !== (mixed ? 2 : 1)) unsafe.push(scenario + " sent " + writes + " writes");
          if (!(mixed ? /gap[\s\S]*8/.test(why) && !why.includes("fontSize") : /fontSize[\s\S]*43/.test(why)))
            unsafe.push(scenario + " did not retain only the disputed value for review");
          continue;
        }
        host.commit(changed);
        await host.retry();
        if (scenario === "Undo in B") {
          assert.equal((await store.read(designId))!.revision, 2);
          await inB(doc);
          assert.equal((await store.read(designId))!.revision, 3);
        }
        if (scenario === "independent edits") {
          host.commit(styled({ fontSize: 41, gap: 8 }));
          await inB(styled({ opacity: 0.6 }));
        }
        if (scenario === "same save" || scenario === "Undo in A") await inB(styled({ fontSize: 41, opacity: 0.6 }));
        if (scenario === "not sent") await inB(styled({ opacity: 0.6 }));
        if (["Undo in A", "same value in B", "back to 41 in B"].includes(scenario)) host.commit(doc);
        if (scenario === "back to 41 in B") { await inB(styled({ fontSize: 45 })); await inB(changed); }
        if (scenario === "same value in B") await inB(changed);
        const before = (await store.read(designId))!;
        host.close();
        assert.equal(storage.size, 1, scenario + " needs the original unsaved journal");
        host = await open();
        const expected = scenario === "independent edits" ? styled({ opacity: 0.6, gap: 8 })
          : scenario === "not sent" ? styled({ opacity: 0.6, fontSize: 41 })
          : scenario === "Undo in A" ? styled({ opacity: 0.6 }) : component.parse(before.doc);
        assert.deepEqual(host.current(), expected, "Restore only safe values • " + scenario);
        await host.settle(host.current()!);
        const after = (await store.read(designId))!;
        const extra = Number(["independent edits", "not sent", "Undo in A"].includes(scenario));
        assert.deepEqual(after.doc, expected, scenario);
        assert.equal(after.revision, before.revision + extra, scenario + " can only write the unrelated local change");
        assert.equal(writes, 1 + extra, scenario + " must never resend an edit that B undid");
        if (["Undo in B", "independent edits", "same value in B", "back to 41 in B"].includes(scenario)) {
          assert.match(warnings.at(-1)?.pending ?? "", /fontSize[\s\S]*41/, "Offer a copy of the rejected value • " + scenario);
          host.close();
          host = await open();
          assert.deepEqual(host.current(), expected);
          assert.match(warnings.at(-1)?.pending ?? "", /fontSize[\s\S]*41/, "Review survives another reload");
        } else {
          assert.equal(storage.size, 0, "A safely recovered journal clears • " + scenario);
          assert(!warnings.at(-1));
        }
        assert(!("handHistory" in await agent.page(designId)), "Keep recovery history in the owner’s page only");
      } finally { release.resolve(); host.close(); }
    }
    assert.deepEqual(unsafe, []);
    console.log("PASS a delayed success protects another tab’s matching edit and leaves only disputed values for review");
    console.log("PASS a lost reply cannot reverse another tab’s Undo, including equal values and partial receipts live and after reload");
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

async function checkRebuild(owner: DesignStore, agent: DesignStore, projectId: string, designId: string) {
  const before = (await owner.read(designId))!;
  const { revision } = before;
  const hand = (at: number, fontSize: number) => designSession(owner, {
    action: "sync", projectId, designId, revision: at, selection: { id: "notice", label: "Title" },
    steps: [{ path: ["variants", "a", "edits", "notice", "style", "fontSize"], value: fontSize }],
  });
  const edit = (at: number, gap: number) => designSession(agent, {
    action: "edit", projectId, designId, revision: at, note: "Roomier", ops: [{ op: "style", part: "notice", set: { gap } }],
  });
  const stale = await Promise.allSettled([hand(revision - 1, 24), edit(revision - 1, 8)]);
  assert.deepEqual(stale.map(it => it.status === "rejected" && it.reason.status), [409, 409],
    "A reused part ID cannot receive hand or agent edits from the previous source");
  assert.deepEqual(await owner.read(designId), before, "A rejected edit also leaves the selection alone");
  const poll = await designSession(owner, { action: "sync", projectId, designId, revision: revision - 1 }) as SyncReply;
  assert.deepEqual(poll.doc, before.doc);
  await hand(revision, 21);
  const updated = (await owner.read(designId))!;
  await hand(revision, 21); // A lost response can be retried.
  assert.equal((await owner.read(designId))!.revision, updated.revision);
  await assert.rejects(hand(revision, 42), /another tab/i, "A stale tab must not silently overwrite the same property");
  assert.deepEqual(await owner.read(designId), updated);
  await edit(revision, 12);
  const crossed = await designSession(owner, { action: "sync", projectId, designId, revision });
  const sizePath = ["variants", "a", "edits", "notice", "style", "fontSize"];
  assert.deepEqual("hand" in crossed ? crossed.hand : undefined, [sizePath],
    "A poll crossing a gesture must distinguish another tab's hand edits from agent suggestions");
  await hand(updated.revision, 26); // Saw 21, but the concurrent agent gap is still unseen.
  const saved = (await owner.read(designId))!;
  assert.deepEqual(component.parse(saved.doc).variants[0].edits.notice.style, { fontSize: 26, gap: 12 });
  await assert.rejects(edit(revision - 1, 13), { status: 409 });
  await assert.rejects(hand(revision - 1, 28), { status: 409 });
  await assert.rejects(hand(saved.revision + 1, 28), { status: 409 });
  assert.deepEqual(await owner.read(designId), saved);
  const merged = await designSession(owner, { action: "sync", projectId, designId, revision: updated.revision,
    steps: [{ path: ["variants", "a", "edits", "notice", "style", "opacity"], value: 0.75 }] });
  assert.deepEqual("hand" in merged ? merged.hand : undefined, [sizePath], "Exclude this request's own writes");
}

async function longSession() {
  const { auth, project, projectId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project);
  const pin = await store.link();
  const file = "src/List.tsx";
  const parts = Array.from({ length: 201 }, (_, i) => "item" + i);
  const doc = newDoc({ entry: { file, name: "List" }, files: {}, look: NO_LOOK,
    root: "", repo: pin.repoKey, commit: pin.baseSha },
    Object.fromEntries(parts.map(id => [id, { name: id, tag: "span", file, parent: null, line: 4 }])));
  const { designId } = await store.create({ doc, html: "<main>List</main>" }, pin);
  const changes = parts.flatMap(part => Object.entries({ fontSize: 24, gap: 8, opacity: 0.6, borderRadius: 4 })
    .map(([key, value]) => ({ path: ["variants", "a", "edits", part, "style", key], value })));
  const sync = (revision: number, steps: typeof changes) => designSession(store, {
    action: "sync", designId, projectId, revision, steps,
  });
  // The hand history is capped at 800 entries. A disconnected tab and a
  // stale agent can both still have a copy from before that window.
  await sync(1, changes.slice(0, 4));
  await sync(2, changes.slice(4, 404));
  await sync(3, changes.slice(404));
  const after = (await store.read(designId))!;
  assert(Object.keys(after.hand).length <= 800);
  await assert.rejects(sync(1, [{ ...changes[0], value: 42 }]), /another tab/i);
  await designSession(store, { action: "edit", projectId, designId, revision: 1, note: "Old copy",
    ops: [{ op: "style", part: parts[0], set: { fontSize: 64 } }] });
  assert.deepEqual(await store.read(designId), after);
  await sync(after.revision, [{ ...changes[0], value: 42 }]);
  assert.equal((await store.read(designId))!.revision, after.revision + 1);
  console.log("PASS stale writes cannot replace hand edits after 800 fields");
}

async function delayedSave() {
  const { auth, project, projectId, ownerId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project);
  const pin = await store.link();
  const file = "src/Card.tsx";
  const doc = newDoc({ entry: { file, name: "Card" }, files: {}, look: NO_LOOK,
    root: "", repo: pin.repoKey, commit: pin.baseSha },
    { title: { name: "Title", file, tag: "h1", line: 1, parent: null } });
  const changed = applyOps(doc, { op: "style", part: "title", set: { fontSize: 41 } }).doc;
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  try {
    for (const restart of ["stay", "before undo", "after undo", "lost reply"]) {
      const { designId } = await store.create({ doc, html: "<h1>Title</h1>" }, pin);
      const reached = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
      const paused = { ...store, async write(...args: Parameters<DesignStore["write"]>) {
        reached.resolve();
        await finish.promise;
        return store.write(...args);
      } };
      let delayed: Promise<unknown> | undefined;
      let loseReply = restart === "lost reply";
      const open = () => {
        const host = chatHost<EditorDoc>({
          document: { designId, title: "Card", strip: d => d, fill: tidied, property: component.property, changes: component.changes },
          draft: ownerDraft(ownerId, projectId, designId, warning => assert(!warning)),
          link: {
            tell() {}, ask: async () => false,
            async sync(args) {
              const input = designRequest.parse({ action: "sync", designId, projectId, ...args });
              if (!delayed && args.steps?.length) {
                delayed = designSession(paused, input).catch(error => error);
                await reached.promise;
                throw new Error("Save timed out before the write");
              }
              const reply = await designSession(store, input) as SyncReply;
              if (args.fence && loseReply) {
                loseReply = false;
                throw new Error("Undo saved but the reply was lost");
              }
              return reply;
            },
          },
        });
        host.restart(doc, 1);
        host.onRemote(update => host.commit(update.onto(host.current()!)));
        return host;
      };
      let host = open();
      try {
        host.commit(changed);
        await host.retry();
        if (restart === "before undo") { host.close(); host = open(); }
        host.commit(doc);
        if (restart === "after undo") { host.close(); host = open(); }
        await host.retry();
        if (restart === "lost reply") {
          assert.equal(storage.size, 1, "The journal survives an uncertain Undo");
          await host.retry();
        }
        finish.resolve();
        await delayed;
        await host.retry();
        assert.deepEqual((await store.read(designId))!.doc, doc, "A late save cannot reverse Undo • " + restart);
        assert.equal((await store.read(designId))!.revision, 2, "Undo protects a field exactly once");
        assert.deepEqual(host.current(), doc);
        assert.equal(storage.size, 0, "A confirmed Undo clears only its own journal");
        await designSession(store, { action: "sync", designId, projectId, revision: 1,
          steps: [{ path: ["variants", "a", "edits", "title", "style", "opacity"], value: 0.6 }] });
        assert.deepEqual(component.parse((await store.read(designId))!.doc).variants[0].edits.title.style, { opacity: 0.6 });
      } finally { finish.resolve(); host.close(); await delayed; }
    }
    console.log("PASS a timed-out save cannot reverse Undo after a poll or reload");
    for (const otherEdit of [true, false]) for (const arrivedFirst of [false, true]) {
      // The browser has only a temporary backup. A reload overtakes A's first
      // request. Try both orders at the store, with and without B changing the
      // gap. Just reading the same revision cannot identify a copied tab.
      const { designId } = await store.create({ doc, html: "<h1>Title</h1>" }, pin);
      const saveId = crypto.randomUUID();
      const delayed = { action: "sync" as const, designId, projectId, revision: 1, saveId,
        steps: diff(doc as unknown as Json, changed as unknown as Json) };
      const before = ownerDraft(ownerId, projectId, designId, () => {});
      const previous = new AbortController();
      await before.reserve(previous.signal);
      before.save(doc, doc, 1, changed, saveId);
      previous.abort();
      const gap = otherEdit ? applyOps(doc, { op: "style", part: "title", set: { gap: 20 } }).doc : doc;
      if (otherEdit) await designSession(store, { action: "sync", designId, projectId, revision: 1,
        steps: diff(doc as unknown as Json, gap as unknown as Json) });
      let warning: DraftWarning | undefined;
      const draft = ownerDraft(ownerId, projectId, designId, issue => { warning = issue; });
      const reload = new AbortController();
      await draft.reserve(reload.signal);
      const requests: string[] = [];
      const recovered = chatCodeHost(chatHost<EditorDoc>({
        document: { designId, title: "Card", strip: d => d, fill: tidied, property: component.property, changes: component.changes, hasEditTargets },
        draft,
        link: {
          tell() {}, ask: async () => false,
          async sync(args) {
            if (args.steps?.length || args.fence?.length) requests.push(args.steps?.length ? "edit" : "protect Undo");
            return designSession(store, designRequest.parse({ action: "sync", designId, projectId, ...args })) as Promise<SyncReply>;
          },
        },
      }), async () => {
        const page = await store.page(designId);
        assert.equal(page.revision, otherEdit ? 2 : 1, "The page read must precede the delayed save");
        await draft.confirmRecovery(page.doc as EditorDoc, page.revision, async () => assert.fail("No preview to restore"));
        return page;
      }, { reviewOnly: true });
      try {
        recovered.onRemote(update => recovered.commit(update.onto(recovered.current()!)));
        await recovered.load();
        if (arrivedFirst) await designSession(store, delayed);
        await recovered.retry();
        if (arrivedFirst) {
          // The temporary copy may be a duplicate whose Undo is older than
          // the original owner's decision to save. Never reverse a landed edit.
          await recovered.settle(recovered.current()!);
          const newer = applyOps(gap, { op: "style", part: "title", set: { fontSize: 41 } }).doc;
          assert.deepEqual((await store.read(designId))!.doc, newer, "The duplicate cannot reverse a newer save");
          assert.deepEqual(recovered.current(), newer);
          assert.match(warning?.pending ?? "", /fontSize/);
          assert.deepEqual(requests, ["protect Undo"]);
          continue;
        }
        assert.deepEqual(recovered.current(), gap);
        await assert.rejects(designSession(store, delayed), { message: HAND_CHANGED });
        assert.deepEqual(requests, ["protect Undo"]);
        assert.deepEqual((await store.read(designId))!.doc, gap, "The late size edit cannot reverse Undo or touch the other tab's gap");
      } finally { recovered.close(); reload.abort(); }
    }
    console.log("PASS Undo still blocks a late save after an unrelated edit and a temporary-only restore");
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

async function proof() {
  await recoveryAfterUndo();
  await delayedSave();
  await longSession();
  const sha = "a".repeat(40);
  const { db, auth, project, projectId, installId, otherId } = await testStore(sha, "owner/demo", "client");
  const ownerId = (await db.run(ctx => ctx.db.get(projectId)))!.ownerId;
  const acting = { ...project, actingUserId: ownerId };
  const owner = () => cloudStore(auth as never, project);
  const agent = () => cloudStore(db as never, acting);
  const pin = await owner().link();
  const file = "src/Alert.tsx";
  const entry = { file, name: "Alert" };
  const doc = newDoc({ entry, files: { [file]: "b".repeat(64) }, look: NO_LOOK,
    repo: pin.repoKey, commit: pin.baseSha, root: pin.rootPath },
    { notice: { name: "Notice", file, tag: "p", line: 12, parent: null } });
  // Make a multi-piece page even after compression. Each request gets a new store instance.
  const html = "<p>" + randomBytes(160000).toString("base64") + "</p>";
  const built = { doc, html };
  await assert.rejects(agent().start(pin), /FORBIDDEN/);
  await assert.rejects(agent().create(built, pin), /FORBIDDEN/);
  await assert.rejects(owner().start({ ...pin, repoId: 99 }), /LINK_CHANGED/);
  await owner().start(pin);
  const { designId } = await owner().create(built, pin);
  const another = await owner().create({ ...built, doc: { ...doc, source: {
    ...doc.source, entry: { file, name: "Other" },
  } } }, pin);
  assert.deepEqual((await owner().recent()).map(item => item.designId), [another.designId, designId]);
  await assert.rejects(agent().recent(), /FORBIDDEN/);
  // Sharing the canvas must not grant access to this project's code or saved pages.
  await db.run(ctx => ctx.db.patch(projectId, { visibility: "shared" }));
  const visitor = cloudStore(db.withIdentity({ subject: otherId }) as never, project);
  await assert.rejects(visitor.recent(), /FORBIDDEN/);
  await assert.rejects(visitor.link(), /FORBIDDEN/);
  await assert.rejects(visitor.page(designId), /FORBIDDEN/);
  await db.run(ctx => ctx.db.patch(projectId, { visibility: "private" }));
  assert.equal(await agent().latest(), another.designId);
  assert.equal(await agent().latest(entry), designId);
  assert.equal(await owner().latest({ file: "Other.tsx" }), undefined);
  const first = await agent().page(designId);
  assert.equal(first.next, PIECE);
  assert.equal(first.revision, 1);
  assert.deepEqual(first.doc, doc);
  const pieces = [first.text];
  for (let at: number | undefined = first.next; at !== undefined;) {
    const piece = await agent().page(designId, first.page, at);
    assert.equal(piece.doc, undefined);
    pieces.push(piece.text);
    at = piece.next;
  }
  assert.equal(await unpack(pieces), html);
  await assert.rejects(owner().page(another.designId, first.page, PIECE), /DESIGN_MISSING/);
  await assert.rejects(owner().page(designId, first.page, -PIECE), /DESIGN_MISSING/);
  await assert.rejects(cloudStore(db as never, project).page(designId), /UNAUTHENTICATED/);
  await assert.rejects(cloudStore(db as never, { ...project, actingUserId: otherId }).read(designId), /FORBIDDEN/);
  const sample = designStore(db as never, acting);
  assert.equal(await sample.latest(), undefined);
  await assert.rejects(sample.read(designId), /LINK_CHANGED/);
  const record = (await owner().read(designId))!;
  const forged = structuredClone(record);
  (forged.doc as unknown as EditorDoc).source.root = "other";
  await assert.rejects(agent().write({ ...forged, revision: 2 }, 1), /LINK_CHANGED/);
  // The same component with other values is another design. Without values, the latest of either will do.
  const drawnWith = (props: Record<string, unknown>) => ({ ...built, doc: { ...doc, source: { ...doc.source, drawn: { props } } } });
  const { designId: filled } = await owner().create(drawnWith({ tone: "calm", at: { x: 1, y: 2 } }), pin);
  // A concurrent first build joins only the same export, source and values.
  await assert.rejects(agent().create(built, pin, true), /FORBIDDEN/);
  await assert.rejects(owner().create(built, { ...pin, repoId: 99 }, true), /LINK_CHANGED/);
  const duplicate = await owner().create(drawnWith({ at: { y: 2, x: 1 }, tone: "calm" }), pin, true);
  assert.equal(duplicate.designId, filled);
  assert.equal(duplicate.initial, undefined);
  assert.equal((await owner().create(built, pin, true)).designId, designId);
  assert.equal(await agent().latest({ ...entry, props: { at: { y: 2, x: 1 }, tone: "calm" } }), filled);
  assert.equal(await agent().latest({ ...entry, props: { tone: "loud" } }), undefined);
  assert.equal(await agent().latest({ ...entry, props: {} }), designId);
  assert.equal(await agent().latest(entry), filled);
  const { designId: money } = await designSession(sample, { projectId, action: "open", fresh: true }) as { designId: string };
  assert.deepEqual((await owner().recent()).map(item => item.designId), [filled, another.designId, designId]);
  await assert.rejects(owner().read(money), /SAMPLE_DESIGN/);
  console.log("PASS a new server resumes the named export, document and compressed page under the same owner and pin");

  const draft: Change = { ok: true, id: "c".repeat(64), edits: [{ path: "client/" + file, find: "a", replace: "b" }],
    diff: "-a\n+b", lines: [{ path: "client/" + file, line: 12 }], unresolved: [], notes: [] };
  const changed = { ...draft, html: html + "<p>Change</p>" };
  await assert.rejects(agent().keep(designId, 1, changed), /FORBIDDEN/);
  const next = structuredClone(record.doc);
  (next as unknown as EditorDoc).variants[0].edits.notice = { style: { gap: 8 } };
  await designSession(owner(), { projectId, action: "sync", designId, revision: 1, steps: diff(record.doc, next) });
  const [last, previous] = await owner().recent();
  assert.deepEqual(last, { ...entry, app: false, designId, updatedAt: last.updatedAt, edited: true });
  assert.equal(previous.edited, false, "Opening something isn't editing it");
  const { revision, doc: edited } = (await owner().read(another.designId))!;
  const more = structuredClone(edited);
  (more as unknown as EditorDoc).variants[0].edits.notice = { style: {}, text: "Closed" };
  await designSession(owner(), { projectId, action: "sync", designId: another.designId, revision, steps: diff(edited, more) });
  const about = async (id: string) => (await owner().recent()).find(item => item.designId === id)?.edited;
  assert.equal(await about(another.designId), true);
  await designSession(owner(), { projectId, action: "sync", designId: another.designId, revision: revision + 1, steps: diff(more, edited) });
  assert.equal(await about(another.designId), false, "Undoing everything leaves nothing to continue");
  const moment = structuredClone(edited);
  (moment as unknown as EditorDoc).captures = [{ id: "c1", name: "Calm", at: 1, edits: {} }];
  await designSession(owner(), { projectId, action: "sync", designId: another.designId, revision: revision + 2, steps: diff(edited, moment) });
  assert.equal(await about(another.designId), true, "A saved moment is worth going back to");
  const savedMoment = (await owner().recent()).find(item => item.designId === another.designId)!;
  assert.equal(savedMoment.activeEdited ?? savedMoment.edited, false, "Saved moments survive Undo all without a misleading Edited badge");
  await designSession(owner(), { projectId, action: "sync", designId: another.designId, revision: revision + 3, steps: diff(moment, edited) });
  assert.equal(previous.designId, filled, "The same export with other values still has its own link");
  console.log("PASS recent exports follow edits, exclude samples, and require the signed-in owner even on a shared project");
  await assert.rejects(owner().keep(designId, 1, changed), /REVISION_CONFLICT/);
  const kept = await owner().keep(designId, 2, changed);
  assert.deepEqual(await owner().draft(designId), { revision: 2, change: draft, page: kept.page });
  await assert.rejects(agent().draft(designId), /FORBIDDEN/);
  await assert.rejects(agent().page(designId, kept.page, PIECE), /DESIGN_MISSING/);
  assert.equal((await owner().page(designId, kept.page)).text, kept.text);
  // An oversized replacement must leave the previous draft and its page intact.
  await assert.rejects(owner().keep(designId, 2, { ...changed, diff: "🎨".repeat(180_000) }), /DESIGN_LIMIT/);
  assert.equal((await owner().draft(designId))?.page, kept.page);
  const replaced = await owner().keep(designId, 2, changed);
  await assert.rejects(owner().page(designId, kept.page), /DESIGN_MISSING/);
  await designSession(agent(), { action: "edit", projectId, designId, revision: 1, note: "Roomier",
    ops: [{ op: "style", part: "notice", set: { gap: 10, fontSize: 20 } }] });
  assert.equal(await owner().draft(designId), undefined);
  await assert.rejects(owner().page(designId, replaced.page), /DESIGN_MISSING/);
  const resumed = await owner().page(designId);
  assert.equal(resumed.revision, 3);
  assert.deepEqual((resumed.doc as unknown as EditorDoc).variants[0].edits.notice.style, { gap: 8, fontSize: 20 });
  assert.equal((await db.run(ctx => ctx.db.query("approvals").collect())).length, 0);
  console.log("PASS Keep binds to one revision, only the owner can read it, no approval, stale edits preserve hand values");

  // A full project makes room with the oldest component nobody touched. Work is never removed.
  const all = () => db.run(ctx => ctx.db.query("editorDesigns").collect());
  const small = { ...built, html: "<p></p>" };
  while ((await all()).length < 100) await owner().create(small, pin);
  const [oldest] = (await all()).filter(row => row.revision === 1 && row.component).sort((a, b) => a.updatedAt - b.updatedAt);
  await owner().create(small, pin);
  const now = await all();
  assert.equal(now.length, 100);
  assert.ok(!now.some(row => row.designId === oldest.designId) && now.some(row => row.designId === designId));
  assert.equal((await db.run(ctx => ctx.db.query("editorPages").collect())).filter(row => row.designId === oldest.designId).length, 0);
  await db.run(async ctx => { for (const row of now) if (row.component && row.revision === 1) await ctx.db.patch(row._id, { revision: 2 }); });
  await assert.rejects(owner().create(small, pin), /DESIGN_LIMIT/);
  await db.run(async ctx => { for (const row of now) if (![designId, another.designId].includes(row.designId)) await ctx.db.delete(row._id); });
  console.log("PASS a full project gives up an untouched component, never one with edits");

  await db.run(ctx => ctx.db.patch(installId, { suspendedAt: Date.now() }));
  await assert.rejects(owner().recent(), /RECONNECT_REQUIRED/);
  await assert.rejects(agent().head(designId), /RECONNECT_REQUIRED/);
  await assert.rejects(owner().page(designId, first.page, PIECE), /RECONNECT_REQUIRED/);
  await db.run(async ctx => {
    await ctx.db.patch(installId, { suspendedAt: undefined });
    const repo = (await ctx.db.get(projectId))!.linkedRepo!;
    await ctx.db.patch(projectId, { linkedRepo: { ...repo, lastSyncedRef: "d".repeat(40) } });
    const usage = await ctx.db.query("cloudUsage").unique();
    assert(usage);
    assert.equal(usage.starts, 1);
    await ctx.db.patch(usage._id, { starts: 20, hour: Math.floor(Date.now() / 3600000) });
  });
  assert.equal(await agent().latest(entry), designId, "Syncing the project takes no work from the agent");
  await assert.rejects(owner().start(await owner().link()), /START_LIMIT/);
  await assert.rejects(owner().start({ ...pin, rootPath: "other" }), /LINK_CHANGED/);
  for (const store of [owner(), agent()]) {
    assert.equal((await store.read(designId))!.revision, 3);
    assert.equal((await store.page(designId, first.page, PIECE)).text, pieces[1]);
  }
  // A build belongs to the commit it was made from, whatever the project was synced to meanwhile.
  assert.equal((await owner().create(built, pin, true)).designId, designId);
  await assert.rejects(owner().create(built, await owner().link()), /LINK_CHANGED/);
  const later = await owner().keep(designId, 3, changed);
  assert.equal((await owner().draft(designId))?.page, later.page);

  const moved = await owner().link();
  const newer = { doc: { ...doc, source: { ...doc.source, commit: moved.baseSha } }, html: "<p>Newer</p>" };
  const mine = (await owner().read(designId))!;
  await assert.rejects(agent().reopen(mine, newer, moved), /FORBIDDEN/);
  await assert.rejects(owner().reopen(mine, built, moved), /LINK_CHANGED/);
  await assert.rejects(owner().reopen(mine, { ...newer, doc: { ...newer.doc, source: { ...newer.doc.source, entry: { file, name: "Other" } } } }, moved), /FORBIDDEN/);
  assert.equal(await owner().reopen({ ...mine, revision: 2 }, newer, moved), undefined, "An edit that landed meanwhile isn't overwritten");
  assert.deepEqual(await owner().read(designId), mine);
  const { doc: carried } = refreshed(mine, newer.doc);
  assert.equal((await owner().reopen(mine, { ...newer, doc: carried }, moved))?.revision, 4);
  const back = (await agent().read(designId))!;
  assert.deepEqual((back.doc as unknown as EditorDoc).variants[0].edits.notice.style, { gap: 8, fontSize: 20 });
  assert.deepEqual([back.hand, back.agent], [mine.hand, mine.agent]);
  assert.equal(await unpack([(await agent().page(designId)).text]), newer.html);
  await assert.rejects(owner().page(designId, first.page, PIECE), /DESIGN_MISSING/);
  assert.equal(await agent().latest(), designId);
  console.log("PASS the owner puts saved edits on the new commit, once. Until then they stay usable on the old one");
  console.log("PASS revoked installation, other code and exhausted shared Play quota all fail closed");
  const replacement = component.parse(newDoc(newer.doc.source, { notice: { ...doc.parts.notice, name: "Delete" } }));
  assert(await owner().reopen(back, { doc: replacement, html: "<p>Delete</p>" }, moved));
  await checkRebuild(owner(), agent(), projectId, designId);
  console.log("PASS stale component writes rejected after rebuild, independent hand and agent edits still merge");
}

/** The design of a whole app has many pages, and a change belongs to those that show it. */
async function pagesWithChanges() {
  const { db, auth, project, ownerId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project), agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const pin = await store.link(), file = "src/App.tsx";
  const part = { name: "Words", file, tag: "p", line: 4, parent: null };
  const source = { entry: { file, name: "default" }, files: {}, look: NO_LOOK, root: pin.rootPath, repo: pin.repoKey, commit: pin.baseSha };
  const whole = newDoc({ ...source, app: true, route: "/" }, { title: part, header: { ...part, line: 9 } });
  const { designId } = await store.create({ doc: whole, html: "<p>Hello</p>" }, pin);
  const { designId: alone } = await store.create({ doc: newDoc({ ...source, entry: { file, name: "Header" } }, { title: part }), html: "<p>Hello</p>" }, pin);
  const row = async (id = designId) => (await store.recent()).find(it => it.designId === id)!;
  let doc: EditorDoc = whole;
  const save = async (next: EditorDoc) => {
    const { revision } = (await store.read(designId))!;
    await designSession(store, { projectId: project.projectId, action: "sync", designId, revision, steps: diff(doc as never, next as never) });
    doc = next;
  };
  const sized = (from: EditorDoc, id: string, fontSize?: number) => {
    const next = structuredClone(from), { edits } = activeOf(next);
    if (fontSize) edits[id] = { style: { fontSize } };
    else delete edits[id];
    return next;
  };

  await assert.rejects(agent.seen(designId, "/orders", ["title"]), /FORBIDDEN/);
  await store.seen(alone, "/orders", ["title"]);
  assert.equal((await row(alone)).pages, undefined, "A page on its own has nowhere else to show a change");

  await save(sized(doc, "title", 30));
  const before = await row();
  assert.deepEqual([editedPages(before), before.pages], [["/"], undefined], "Until somebody has seen it, a change counts for the first page");
  await store.seen(designId, "/orders", ["title"]);
  assert.deepEqual(await row(), { ...before, pages: ["/orders"] }, "Seeing a change is no work of its own");
  assert.equal((await store.read(designId))!.revision, 2);
  await store.seen(designId, "/", ["title"]);
  assert.deepEqual(editedPages(await row()), ["/", "/orders"], "The page that was open last comes first");

  // The page can say it has a part before the change to it is saved.
  await store.seen(designId, "/team", ["header"]);
  assert.deepEqual(editedPages(await row()), ["/", "/orders"]);
  await save(sized(doc, "header", 12));
  assert.deepEqual(editedPages(await row()), ["/team", "/", "/orders"]);
  await save(sized(doc, "title"));
  assert.deepEqual(editedPages(await row()), ["/team"], "Undo counts on a page that isn't open");

  await save({ ...doc, active: "b", variants: [...doc.variants, { id: "b", name: "Calm", edits: {} }] });
  const calm = await row();
  assert.deepEqual([editedPages(calm), calm.edited], [[], true], "The other version is still worth going back to, and no page shows it");
  await save({ ...doc, active: "a" });
  assert.deepEqual(editedPages(await row()), ["/team"]);

  const mine = (await store.read(designId))!;
  assert(await store.reopen(mine, { doc: mine.doc as never, html: "<p>Newer</p>" }, pin));
  assert.deepEqual(editedPages(await row()), ["/team"], "A new build of the app keeps what is known of its pages");

  const long = Array.from({ length: 40 }, (_, i) => ("src/" + "deep/".repeat(40) + i).padEnd(240, "x"));
  for (let i = 0; i < 5; i++) await store.seen(designId, "/long/" + i, ["header", ...long]);
  const kept = editedPages(await row());
  assert.deepEqual([kept[0], kept.includes("/team")], ["/long/4", false], "What was seen longest ago makes room");
  const stored = (await db.run(ctx => ctx.db.query("editorDesigns").collect())).find(it => it.designId === designId)!;
  assert(JSON.stringify(stored.component!.pages).length < 31_000);
  console.log("PASS a change belongs to the pages of the app that show it, through Undo, versions and a new build");
}

async function groupRecovery() {
  const { auth, project, projectId, ownerId, otherId } = await testStore("a".repeat(40));
  const store = cloudStore(auth as never, project);
  const pin = await store.link();
  const file = "src/Card.tsx";
  const part = { name: "Original words", file, tag: "p", line: 4, parent: "card" };
  const doc = newDoc({ entry: { file, name: "Card" }, files: {}, look: NO_LOOK,
    root: "", repo: pin.repoKey, commit: pin.baseSha, drawn: { props: { caption: "Private prop" } } },
    { title: part, subtitle: part, price: part, total: part });
  doc.suggested = { sum: { name: "Summary", parts: ["price", "total"] } };
  const { designId } = await store.create({ doc, html: "<p>Private page</p>" }, pin);
  const storage = new Map<string, string>();
  Reflect.set(globalThis, "sessionStorage", {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  let online = false;
  let warning: DraftWarning | undefined;
  const draft = (user = ownerId) => ownerDraft(user, projectId, designId, issue => { warning = issue; });
  let requests = 0;
  const open = () => {
    const host = chatHost<EditorDoc>({
      document: { designId, title: "Card", strip: d => d, fill: tidied, property: component.property, changes: component.changes },
      draft: draft(),
      link: {
        tell() {}, ask: async () => false,
        async sync(args) {
          requests++;
          if (!online) throw new Error("Offline");
          return designSession(store, { projectId, designId, action: "sync", ...args }) as Promise<SyncReply>;
        },
      },
    });
    host.restart(doc, 1);
    return host;
  };
  const grouped = group(doc, ["title", "subtitle"], "Heading", "heading");
  let host = open();
  try {
    const left = applyOps(doc, { op: "text", part: "title", text: "Offline tab" }).doc;
    const right = applyOps(doc, { op: "text", part: "title", text: "Already saved" }).doc;
    draft().save(doc, left, 1);
    assert.deepEqual(draft().restore(right), right, "Reload cannot bypass a same-field conflict");
    assert.match(warning?.pending ?? "", /Offline tab/);
    storage.clear();
    host.commit(left);
    const sending = host.retry();
    host.commit(doc); // Undo before the save returns.
    host.close();
    await sending;
    assert.deepEqual(draft().restore(left), doc, "Undo cannot disappear if the first write landed before close");
    assert.deepEqual(draft().restore(doc), doc, "Undo is a no-op if the first write never landed");
    storage.clear();
    host = open();
    host.commit(grouped);
    await host.retry();
    host.close();
    assert.equal(storage.size, 1, "A group-only change survives going offline");
    const [backup] = storage.values();
    assert.doesNotMatch(backup, /Private prop|Original words|Private page/);
    assert.equal(draft(otherId).restore(doc), doc, "A second account cannot see the owner's pending group");
    host = open();
    assert.deepEqual(host.current(), grouped);
    online = true;
    await host.retry();
    assert.deepEqual((await store.read(designId))!.doc, grouped);
    assert.equal((await store.recent()).find(it => it.designId === designId)!.edited, true, "So is a group someone made");
    assert.equal(storage.size, 0, "Only acknowledgement clears the pending group");
    host.close();
    for (const edited of [rename(grouped, "sum", "Totals"), accept(grouped, ["sum"]), ungroup(grouped, ["sum"])]) {
      draft().save(grouped, edited);
      assert.deepEqual(draft().restore(grouped), edited, "Suggestion edits survive reload");
    }
    draft().save(doc, grouped);
    const missing = { ...doc, parts: { ...doc.parts } };
    delete missing.parts.subtitle;
    assert.equal(draft().restore(missing), missing);
    assert.match(warning?.pending ?? "", /Heading/, "An invalid group stays available for review");
    console.log("PASS offline groups, account switch, authorized reload, reconnect, suggestions and missing parts");

    storage.clear();
    const replacement = component.parse({ ...doc, parts: { ...doc.parts, title: { ...part, name: "Delete" } } });
    const current = (await store.read(designId))!;
    assert(await store.reopen(current, { doc: replacement, html: "<p>Delete</p>" }, pin));
    const fresh = await store.page(designId);
    const edited = applyOps(doc, { op: "text", part: "title", text: "Old heading" }).doc;
    for (const duringPoll of [false, true]) {
      storage.clear();
      host = open();
      host.onRemote(update => update.onto(host.current()!));
      const poll = duringPoll ? host.retry() : undefined;
      host.commit(edited);
      await (poll ?? host.retry());
      assert.deepEqual(host.current(), edited, "Keep unsaved values with their original source");
      const sent = requests;
      await assert.rejects(host.settle(edited), /code changed/i);
      assert.equal(requests, sent, "Do not repeat a save that cannot succeed");
      host.close();
      assert.equal(draft().restore(replacement, fresh.sourceRevision), replacement);
      assert.match(warning?.pending ?? "", /Old heading/, "Offer a copy on reload, even at the same commit");
      assert.deepEqual((await store.read(designId))!.doc, replacement);
    }
    console.log("PASS stale saves and late polls keep pending hand edits recoverable without resubmitting them");
  } finally {
    host.close();
    Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

proof().then(groupRecovery).then(pagesWithChanges).catch(e => { console.error(e); process.exitCode = 1; });
