/** Simulated tabs share a durable store and exclusive locks, but have independent session quotas. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ownerDraft, type DraftWarning } from "../../lib/editor/cloud/draft";
import { newDoc, NO_LOOK } from "../../lib/editor/document";

const doc = newDoc({
  repo: null, root: "", commit: "a".repeat(40), files: {}, entry: { file: "Title.jsx", name: "Title" }, look: NO_LOOK,
}, { title: { tag: "h1", name: "Title", parent: null, file: "Title.jsx", line: 1 } });
function size(fontSize: number) {
  const edited = structuredClone(doc);
  edited.variants[0].edits.title = { style: { fontSize } };
  return edited;
}
const scope = JSON.stringify(["owner", "project", "design"]);
const pending = "studio:pending:" + scope;
const prefix = "studio:unsaved:" + scope + ":";

function storage() {
  let blocked = "";
  const values: Record<string, string> = Object.create({
    getItem: (key: string) => values[key] ?? null,
    setItem(key: string, value: string) {
      if (blocked && key.startsWith(blocked)) throw new DOMException("Full", "QuotaExceededError");
      values[key] = value;
    },
    removeItem(key: string) { delete values[key]; },
  });
  return { values, full: (start = "studio:") => { blocked = start; }, allow: () => { blocked = ""; } };
}

function fixture(t: TestContext) {
  const local = storage();
  const locked = new Set<string>();
  const signals: AbortController[] = [];
  const original = ["navigator", "localStorage", "sessionStorage", "window"].map(key =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const signal of signals) signal.abort();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const install = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value });
  install("window", {});
  install("localStorage", local.values);
  install("navigator", { locks: {
    async request(key: string, options: { ifAvailable: boolean }, run: (lock: object | null) => Promise<void>) {
      assert.equal(options.ifAvailable, true);
      if (locked.has(key)) return run(null);
      locked.add(key);
      try { await run({}); } finally { locked.delete(key); }
    },
  } });
  async function open(session = storage(), user = "owner") {
    install("sessionStorage", session.values);
    let warning: DraftWarning | undefined;
    const draft = ownerDraft(user, "project", "design", next => { warning = next; });
    const signal = new AbortController();
    signals.push(signal);
    await draft.reserve(signal.signal);
    return {
      draft, warning: () => warning, session,
      async close() { signal.abort(); await Promise.resolve(); },
    };
  }
  return { open, local, journals: () => Object.keys(local.values).filter(key => key.startsWith(prefix)) };
}

for (const reject of [pending, prefix, "studio:"]) {
  test("a full session store never blocks durable recovery when it refuses " + reject, async t => {
    const { open, local, journals } = fixture(t);
    const session = storage();
    session.full(reject);
    const first = await open(session);
    first.draft.save(doc, size(41), 1);
    assert.equal(journals().length, 1, "The browser can still save the edit durably");
    assert.equal(first.draft.atRisk(), false);
    assert.equal(first.warning(), undefined);
    const [journal] = journals();
    const duplicate = storage();
    Object.assign(duplicate.values, session.values);
    const second = await open(duplicate);
    assert.deepEqual(second.draft.restore(doc), doc, "A live tab owns the edit");
    await second.close();
    await first.close();
    const visitor = await open(storage(), "visitor");
    assert.deepEqual(visitor.draft.restore(doc), doc);
    await visitor.close();
    const recovered = await open(session);
    assert.deepEqual(recovered.draft.restore(doc), size(41), "The session store is still full");
    assert.equal(recovered.warning(), undefined);
    recovered.draft.save(doc, size(47), 1);
    assert.match(local.values[journal], /47/);
    await recovered.close();
    const fresh = await open();
    assert.deepEqual(fresh.draft.restore(doc), size(47));
    fresh.draft.save(size(47), size(47), 2);
    assert.deepEqual(journals(), []);
    await fresh.close();
    const back = await open(session);
    assert.deepEqual(back.draft.restore(doc), doc, "A returned tab must not revive the acknowledged edit");
  });
}

test("a stale session fallback cannot undo a later durable edit or its acknowledgement", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1);
  assert(first.draft.atRisk());
  assert.match(first.session.values[pending], /41/);
  assert(first.session.values[prefix].startsWith("session:"));
  local.allow();
  first.session.full();
  first.draft.save(doc, size(47), 1);
  await first.close();
  const next = await open(first.session);
  assert.deepEqual(next.draft.restore(doc), size(47));
  await next.close();
  const other = await open();
  assert.deepEqual(other.draft.restore(doc), size(47));
  other.draft.save(size(47), size(47), 2);
  await other.close();
  assert.deepEqual((await open(first.session)).draft.restore(doc), doc);
});

test("a delayed duplicate must keep the owner's newer durable edit and offer the older fallback for review", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  local.allow();
  first.draft.save(doc, size(47), 1);
  assert.equal(first.warning(), undefined);
  await first.close();
  const returned = await open(duplicate);
  assert.deepEqual(returned.draft.restore(doc), size(47), "The inherited value cannot replace the later edit");
  assert.match(returned.warning()?.pending ?? "", /"value": 41/);
  assert.equal(journals().length, 1);
  assert.match(local.values[journals()[0]], /"value":47/);
  assert.match(local.values[journals()[0]], /"value":41/);
  await returned.close();
  const fresh = await open();
  assert.deepEqual(fresh.draft.restore(doc), size(47));
  assert.match(fresh.warning()?.pending ?? "", /"value": 41/);
});

test("a fallback can supersede its own previous durable version, but cannot supersede a later one", async t => {
  const { open, local } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(37), 1);
  local.full();
  first.draft.save(doc, size(41), 1);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  await first.close();
  local.allow();
  const recovered = await open(first.session);
  assert.deepEqual(recovered.draft.restore(doc), size(41), "The fallback really is newer than 37");
  assert.equal(recovered.warning(), undefined);
  recovered.draft.save(doc, size(47), 1);
  await recovered.close();
  const returned = await open(duplicate);
  assert.deepEqual(returned.draft.restore(doc), size(47), "The fallback was made against 37, not 47");
  assert.match(returned.warning()?.pending ?? "", /"value": 41/);
});

test("returning to the previous value still supersedes an inherited fallback", async t => {
  const { open, local } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(37), 1);
  local.full();
  first.draft.save(doc, size(41), 1);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  local.allow();
  first.draft.save(doc, size(37), 1);
  await first.close();
  const returned = await open(duplicate);
  assert.deepEqual(returned.draft.restore(doc), size(37), "Equal bytes can still be a newer write");
  assert.match(returned.warning()?.pending ?? "", /"value": 41/);
});

test("an inherited fallback cannot reapply an edit after another tab's save and Undo", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1);
  const afterSave = storage(), afterUndo = storage();
  Object.assign(afterSave.values, first.session.values);
  Object.assign(afterUndo.values, first.session.values);
  local.allow();
  first.draft.save(doc, size(47), 1);
  first.draft.save(size(47), size(47), 2);
  assert.deepEqual(journals(), []);
  await first.close();
  const path = ["variants", "a", "edits", "title", "style", "fontSize"];
  const saved = await open(afterSave);
  assert.deepEqual(saved.draft.restore(size(47), 1, undefined, { revision: 2, hand: [{ path, revision: 2 }] }), size(47));
  assert.match(saved.warning()?.pending ?? "", /"value": 41/);
  await saved.close();
  const undone = await open(afterUndo);
  assert.deepEqual(undone.draft.restore(doc, 1, undefined, { revision: 3, hand: [{ path, revision: 3 }] }), doc);
  assert.match(undone.warning()?.pending ?? "", /"value": 41/);
  await undone.close();
  assert.deepEqual((await open()).draft.restore(doc), doc);
});

const fontPath = ["variants", "a", "edits", "title", "style", "fontSize"];
const saveId = "10ed7381-0e91-43bd-af34-22aeeca84a96";
const receipt = { revision: 2, hand: [{ path: fontPath, revision: 2, saveId }] };

test("a duplicate can't resend an edit that the first tab fenced off with Undo using the same save ID", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1, size(41), saveId);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  first.draft.save(doc, doc, 2);
  assert.deepEqual(journals(), []);
  await first.close();
  local.allow();
  const stale = await open(duplicate);
  let retries = 0;
  const retry = () => { retries++; };
  assert.deepEqual(stale.draft.restore(doc, 1, retry, receipt), doc, "Keep the original tab’s Undo");
  assert.equal(retries, 0, "The original save can no longer land");
  assert.match(stale.warning()?.pending ?? "", /"value": 41/);
  await stale.close();
  const next = await open();
  assert.deepEqual(next.draft.restore(doc, 1, retry, receipt), doc);
  assert.equal(retries, 0);
  assert.match(next.warning()?.pending ?? "", /"value": 41/);
});

test("a delayed duplicate never autosaves a discarded follow-up to a confirmed edit", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(47), 1, size(41), saveId);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  first.draft.save(size(41), size(41), 2);
  await first.close();
  assert.deepEqual(journals(), []);
  let retries = 0;
  const retry = () => { retries++; };
  const delayed = await open(duplicate);
  assert.deepEqual(delayed.draft.restore(size(41), 1, retry, receipt), size(41));
  assert.equal(retries, 0);
  assert.match(delayed.warning()?.pending ?? "", /"value": 47/);
  await delayed.close();
  local.allow();
  const restored = await open(duplicate);
  assert.deepEqual(restored.draft.restore(size(41), 1, retry, receipt), size(41));
  assert.match(restored.warning()?.pending ?? "", /"value": 47/);
  assert(!restored.warning()?.unavailable);
  await restored.close();
  const fresh = await open();
  assert.deepEqual(fresh.draft.restore(size(41), 1, retry, receipt), size(41));
  assert.match(fresh.warning()?.pending ?? "", /"value": 47/);
  assert.equal(retries, 0);
});

for (const locks of [true, false]) {
  test("a temporary copy cannot revive a discarded edit on a newer unrelated revision • locks " + locks, async t => {
    const { open, local } = fixture(t);
    if (!locks) Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    local.full();
    const first = await open();
    first.draft.save(doc, size(47), 1);
    const duplicate = storage();
    Object.assign(duplicate.values, first.session.values);
    first.draft.save(doc, doc, 1);
    await first.close();
    local.allow();
    const other = structuredClone(doc);
    other.variants[0].edits.title = { style: { gap: 20 } };
    const hand = [{ path: [...fontPath.slice(0, -1), "gap"], revision: 2 }];
    const delayed = await open(duplicate);
    assert.deepEqual(delayed.draft.restore(other, 1, undefined, { revision: 2, hand }), other);
    assert.match(delayed.warning()?.pending ?? "", /"value": 47/);
  });
}

test("a temporary request can only resume against its original server revision", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(47), 1, size(41), saveId);
  const original = storage(), newer = storage();
  Object.assign(original.values, first.session.values);
  Object.assign(newer.values, first.session.values);
  await first.close();
  const retry: unknown[] = [];
  const resume = (sent: unknown, id?: string) => { retry.push([sent, id]); };
  const same = await open(original);
  assert.deepEqual(same.draft.restore(doc, 1, resume, { revision: 1, hand: [] }), size(47));
  assert.deepEqual(retry, [[size(41), saveId]]);
  await same.close();
  retry.length = 0;
  const uncertain = await open(newer);
  assert.deepEqual(uncertain.draft.restore(doc, 1, resume, { revision: 2, hand: [] }), doc);
  assert.deepEqual(retry, [], "Do not resend or fence a request inherited from a stale tab");
  assert.match(uncertain.warning()?.pending ?? "", /"value": 47/);
});

test("a temporary Undo blocks its in-flight request after another tab saves an independent field", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  const pendingGap = structuredClone(doc);
  pendingGap.variants[0].edits.title = { style: { gap: 8 } };
  first.draft.save(doc, pendingGap, 1, size(41), saveId);
  await first.close();
  const other = structuredClone(doc);
  other.variants[0].edits.title = { style: { opacity: 0.6 } };
  const hand = [{ path: [...fontPath.slice(0, -1), "opacity"], revision: 2 }];
  const restored = await open(first.session);
  const waiting: unknown[] = [];
  const value = restored.draft.restore(other, 1, (sent, id) => waiting.push([sent, id]), { revision: 2, hand });
  assert.deepEqual(value, other, "Do not replay the unconfirmed gap edit");
  assert.match(restored.warning()?.pending ?? "", /"gap"/);
  const original = size(41);
  original.variants[0].edits.title.style.opacity = 0.6;
  assert.deepEqual(waiting, [[original, saveId]], "Keep just the undone size request for the safety check");
});

test("a version awaiting review cannot drop protection for an independent Undo", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  const duplicate = structuredClone(doc);
  duplicate.variants.push({ ...duplicate.variants[0], id: "b", name: "Version B" });
  duplicate.active = "b";
  first.draft.save(doc, duplicate, 1, size(41), saveId);
  await first.close();
  const other = structuredClone(doc);
  other.variants[0].edits.title = { style: { opacity: 0.6 } };
  const hand = [{ path: [...fontPath.slice(0, -1), "opacity"], revision: 2 }];
  const restored = await open(first.session);
  const waiting: unknown[] = [];
  assert.deepEqual(restored.draft.restore(other, 1, (sent, id) => waiting.push([sent, id]), { revision: 2, hand }), other);
  assert.match(restored.warning()?.pending ?? "", /Version B/);
  const fence = size(41);
  fence.variants[0].edits.title.style.opacity = 0.6;
  assert.deepEqual(waiting, [[fence, saveId]], "Keep an undone field protected even when the version cannot be applied");
});

test("choosing the saved version keeps a second tab’s unsaved changes for review too", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  first.draft.save(doc, doc, 1);
  await first.close();
  local.allow();
  const other = await open();
  other.draft.save(doc, size(47), 1);
  await other.close();

  const delayed = await open(duplicate);
  let decisions = 0;
  await delayed.draft.confirmRecovery(doc, 1, async () => { decisions++; return false; });
  assert.equal(decisions, 1);
  const current = { revision: 1, hand: [] };
  for (const tab of [delayed, undefined]) {
    const visit = tab ?? await open();
    assert.deepEqual(visit.draft.restore(doc, 1, () => assert.fail("Unexpected save"), current), doc);
    assert.match(visit.warning()?.pending ?? "", /"value": 41/);
    assert.match(visit.warning()?.pending ?? "", /"value": 47/);
    await visit.close();
  }
});

test("an uncertain session copy never blocks independent edits from a durable journal", async t => {
  const { open, local } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(47), 1, size(41), saveId);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  first.draft.save(size(41), size(41), 2);
  await first.close();
  local.allow();
  const other = await open();
  const gap = structuredClone(doc);
  gap.variants[0].edits.title = { style: { gap: 8 } };
  other.draft.save(doc, gap, 1);
  await other.close();
  const expected = size(41);
  expected.variants[0].edits.title.style.gap = 8;
  const delayed = await open(duplicate);
  assert.deepEqual(delayed.draft.restore(size(41), 1, undefined, receipt), expected);
  assert.match(delayed.warning()?.pending ?? "", /"value": 47/);
  assert.doesNotMatch(delayed.warning()?.pending ?? "", /gap/);
});

test("a matching durable backup still confirms the pending edit if its tab pointer is missing", async t => {
  const { open } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(47), 1, size(41), saveId);
  await first.close();
  delete first.session.values[prefix];
  const recovered = await open(first.session);
  assert.deepEqual(recovered.draft.restore(size(41), 1, undefined, receipt), size(47));
  assert.equal(recovered.warning(), undefined);
});

test("an inherited copy with exactly the saved value needs no review or new write", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1, size(41), saveId);
  const duplicate = storage();
  Object.assign(duplicate.values, first.session.values);
  first.draft.save(size(41), size(41), 2);
  await first.close();
  local.allow();
  const delayed = await open(duplicate);
  let retries = 0;
  assert.deepEqual(delayed.draft.restore(size(41), 1, () => { retries++; }, receipt), size(41));
  assert.equal(retries, 0);
  assert.equal(delayed.warning(), undefined);
  assert.deepEqual(journals(), []);
});

for (const [action, current] of [["unchanged", size(41)], ["Undo", doc], ["further edit", size(47)]] as const) {
  test("recovering a saved edit after a lost reply and reload • " + action, async t => {
    const { open, journals } = fixture(t);
    const first = await open();
    first.draft.save(doc, current, 1, size(41), saveId);
    await first.close();
    const recovered = await open();
    let retries = 0;
    const retry = () => { retries++; };
    assert.deepEqual(recovered.draft.restore(size(41), 1, retry, receipt), current);
    assert.equal(retries, 0, "No retry of the original request is needed");
    assert.equal(recovered.warning(), undefined);
    assert.equal(journals().length, action === "unchanged" ? 0 : 1);
    recovered.draft.save(current, current, 3);
    assert.deepEqual(journals(), []);
  });
}

test("a shared receipt only permits Undo on fields whose values actually landed", async t => {
  const { open } = fixture(t);
  const sent = size(41);
  sent.variants[0].edits.title.style.gap = 8;
  const mine = structuredClone(doc);
  mine.variants[0].edits.title = { style: { gap: 8 } };
  const first = await open();
  first.draft.save(doc, mine, 1, sent, saveId);
  await first.close();
  const recovered = await open();
  const hand = [{ path: fontPath.slice(0, -1), revision: 2, saveId }];
  let retries = 0;
  const retry = () => { retries++; };
  assert.deepEqual(recovered.draft.restore(size(41), 1, retry, { revision: 2, hand }), doc);
  assert.equal(retries, 0, "The missing gap value is already fenced off");
  assert.match(recovered.warning()?.pending ?? "", /gap[\s\S]*"value": 8/);
  assert.doesNotMatch(recovered.warning()?.pending ?? "", /fontSize/);
});

test("two abandoned edits to the same field stay reviewable when session writes fail", async t => {
  const { open, local, journals } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(41), 1);
  const second = await open();
  assert.deepEqual(second.draft.restore(doc), doc);
  second.draft.save(doc, size(47), 1);
  await first.close();
  await second.close();
  assert.equal(journals().length, 2);
  const session = storage();
  session.full();
  const review = await open(session);
  assert.deepEqual(review.draft.restore(doc), size(41));
  assert.match(review.warning()?.pending ?? "", /47/);
  assert(!review.warning()?.unavailable);
  assert.equal(journals().length, 1);
  assert.match(local.values[journals()[0]], /41/);
  assert.match(local.values[journals()[0]], /47/);
  await review.close();
  const returned = await open(session);
  assert.deepEqual(returned.draft.restore(doc), size(41));
  assert.match(returned.warning()?.pending ?? "", /47/);
});

test("two full stores keep unsaved values visible until a successful retry", async t => {
  const { open, local, journals } = fixture(t);
  const tab = await open();
  local.full();
  tab.session.full();
  tab.draft.save(doc, size(41), 1);
  assert(tab.draft.atRisk());
  assert(tab.warning()?.unavailable);
  assert.match(tab.warning()?.pending ?? "", /41/);
  assert.equal(journals().length, 0);
  local.allow();
  tab.draft.save(doc, size(41), 1);
  assert.equal(tab.draft.atRisk(), false);
  assert.equal(tab.warning(), undefined);
  assert.equal(journals().length, 1);
});

test("a session-only backup migrates to newly available durable space on restore", async t => {
  const { open, local, journals } = fixture(t);
  local.full();
  const first = await open();
  first.draft.save(doc, size(41), 1);
  await first.close();
  const limited = await open(first.session);
  assert.deepEqual(limited.draft.restore(doc), size(41));
  assert(limited.draft.atRisk(), "A session-only backup can be lost when closing a tab");
  assert(limited.warning()?.unavailable);
  await limited.close();
  local.allow();
  first.session.full();
  const restored = await open(first.session);
  assert.deepEqual(restored.draft.restore(doc), size(41));
  assert.equal(restored.draft.atRisk(), false);
  assert.equal(restored.warning(), undefined);
  assert.equal(journals().length, 1);
  await restored.close();
  assert.deepEqual((await open()).draft.restore(doc), size(41));
});

test("a legacy session entry without a pointer never hides another tab’s journal", async t => {
  const { open, local, journals } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(41), 1);
  await first.close();
  const session = storage();
  session.values[pending] = first.session.values[pending].replace("41", "47");
  session.full();
  const returned = await open(session);
  const restored = returned.draft.restore(doc);
  assert.deepEqual(restored, size(47));
  assert.match(returned.warning()?.pending ?? "", /41/);
  assert.equal(journals().length, 1);
  assert.match(local.values[journals()[0]], /47/);
  assert.match(local.values[journals()[0]], /41/);
});

test("a broken session entry cannot suppress the healthy durable copy", async t => {
  const { open } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(41), 1);
  await first.close();
  const session = storage();
  session.values[pending] = '[{"value":"old words"';
  session.full();
  const returned = await open(session);
  assert.deepEqual(returned.draft.restore(doc), size(41));
  assert.match(returned.warning()?.pending ?? "", /old words/);
  returned.draft.save(doc, size(47), 1);
  assert.equal(returned.draft.atRisk(), false);
  assert.equal(session.values[pending], '[{"value":"old words"');
  await returned.close();
  assert.deepEqual((await open()).draft.restore(doc), size(47));
});

test("a temporary copy restored without Web Locks still needs a warning", async t => {
  const { open } = fixture(t);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  const first = await open();
  first.draft.save(doc, size(41), 1);
  assert(first.draft.atRisk());
  await first.close();
  const returned = await open(first.session);
  assert.deepEqual(returned.draft.restore(doc), size(41));
  assert(returned.draft.atRisk());
  assert(returned.warning()?.unavailable);
});

test("a damaged first claim cannot block the next edit or inject a new source", async t => {
  const { open, local, journals } = fixture(t);
  const broken = prefix + "broken";
  const raw = JSON.stringify([{ commit: doc.source.commit, steps: [{ path: ["source", "commit"], value: "invalid" }] }]);
  local.values[broken] = raw;
  const session = storage();
  session.full();
  const first = await open(session);
  assert.deepEqual(first.draft.restore(doc), doc);
  assert.match(first.warning()?.pending ?? "", /invalid/);
  first.draft.save(doc, size(47), 1);
  assert.equal(first.draft.atRisk(), false);
  assert.equal(journals().length, 2);
  assert.equal(local.values[broken], raw);
  await first.close();
  const second = await open(session);
  assert.deepEqual(second.draft.restore(doc), size(47));
  assert.match(second.warning()?.pending ?? "", /invalid/);
  second.draft.save(size(47), size(47), 2);
  assert.deepEqual(journals(), [broken]);
});

test("damage to one old journal never hides a second edit or overwrites the damaged bytes", async t => {
  const { open, local } = fixture(t);
  const first = await open();
  first.draft.save(doc, size(41), 1);
  await first.close();
  const broken = prefix + "broken";
  local.values[broken] = '[{"value":"old words"';
  const session = storage();
  session.full();
  const next = await open(session);
  assert.deepEqual(next.draft.restore(doc), size(41));
  assert.match(next.warning()?.pending ?? "", /old words/);
  next.draft.save(doc, size(47), 1);
  assert.equal(next.draft.atRisk(), false);
  await next.close();
  assert.equal(local.values[broken], '[{"value":"old words"');
  const fresh = await open(session);
  assert.deepEqual(fresh.draft.restore(doc), size(47));
  assert.match(fresh.warning()?.pending ?? "", /old words/);
});
