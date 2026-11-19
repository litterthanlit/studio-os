/**
 * Proof gate — three-way merge of canvas items (plan 003).
 *
 * When an agent writes to the canvas while the designer has unsaved edits,
 * the editor merges per canvas item instead of discarding the edits:
 * items only the designer changed are kept, items only the agent changed are
 * taken, and when both changed the same item the agent's version stays and
 * the designer's version is reported as a conflict (backed up by the editor).
 *
 * Run: npm run proof:canvas-merge
 */
import assert from "node:assert/strict";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import {
  CONFLICT_BACKUP_KEEP,
  conflictBackupEntry,
  decideRemoteApply,
  initialSyncDecision,
  mergeCanvasStates,
  nextConflictBackupValue,
  syncedBaseFromRemote,
  type RemoteApplyDecision,
} from "../lib/canvas/canvas-merge";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import { reconcileCanvasSources } from "../lib/canvas/canvas-convex-sync";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type NoteItem,
  type PromptRun,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";

const sampleTree: DesignNode = {
  id: "proof-root",
  type: "frame",
  name: "Root",
  style: { display: "flex", width: 1440, height: 900 },
  children: [],
};

function note(id: string, x = 0, y = 0, text = "note"): NoteItem {
  return {
    id,
    kind: "note",
    x,
    y,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text,
    color: "#FFFFFF",
  };
}

function artboard(id: string, compiledCode = "/* regenerated */"): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Desktop",
    pageTree: sampleTree,
    compiledCode,
  };
}

function canvas(items: CanvasItem[]): UnifiedCanvasState {
  return { ...createEmptyCanvas(), items };
}

function withItems(state: UnifiedCanvasState, items: CanvasItem[]): UnifiedCanvasState {
  return { ...state, items };
}

function find(state: UnifiedCanvasState, id: string): CanvasItem | undefined {
  return state.items.find((item) => item.id === id);
}

function ids(state: UnifiedCanvasState): string[] {
  return state.items.map((item) => item.id);
}

const cases: Array<[string, () => void]> = [];
function proofCase(name: string, fn: () => void) {
  cases.push([name, fn]);
}

proofCase("1. agent adds an artboard, designer moves a different item", () => {
  const base = canvas([note("n1", 0, 0)]);
  const local = withItems(base, [note("n1", 50, 60)]);
  const remote = withItems(base, [note("n1", 0, 0), artboard("ab-new")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 50, 60));
  assert.ok(find(result.state, "ab-new"));
  assert.equal(result.state.items.length, 2);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.localChangesKept, 1);
});

proofCase("2. designer adds an item, agent edits another", () => {
  const base = canvas([note("n1")]);
  const local = withItems(base, [note("n1"), note("n-added", 300, 0)]);
  const remote = withItems(base, [note("n1", 0, 0, "agent edit")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n-added"), note("n-added", 300, 0));
  assert.deepEqual(find(result.state, "n1"), note("n1", 0, 0, "agent edit"));
  assert.deepEqual(result.conflicts, []);
});

proofCase("3. both edit the same item differently", () => {
  const base = canvas([note("n1")]);
  const local = withItems(base, [note("n1", 10, 0)]);
  const remote = withItems(base, [note("n1", 25, 0)]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 25, 0));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].kind, "both-edited");
  assert.equal(result.conflicts[0].itemId, "n1");
  assert.equal(result.conflicts[0].propertyConflicts, 1);
  assert.deepEqual(result.conflicts[0].localItem, note("n1", 10, 0));
});

proofCase("4. both make the identical edit", () => {
  const base = canvas([note("n1")]);
  const local = withItems(base, [note("n1", 10, 10)]);
  const remote = withItems(base, [note("n1", 10, 10)]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 10, 10));
  assert.deepEqual(result.conflicts, []);
});

proofCase("5. agent deletes an item the designer did not touch", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local = withItems(base, [note("n1"), note("n2")]);
  const remote = withItems(base, [note("n2")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.equal(find(result.state, "n1"), undefined);
  assert.deepEqual(ids(result.state), ["n2"]);
  assert.deepEqual(result.conflicts, []);
});

proofCase("6. agent deletes an item the designer edited", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local = withItems(base, [note("n1", 70, 80), note("n2")]);
  const remote = withItems(base, [note("n2")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 70, 80));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].kind, "remote-deleted-local-edited");
  assert.deepEqual(result.conflicts[0].localItem, note("n1", 70, 80));
  assert.equal(result.localChangesKept, 1);
});

proofCase("7. designer deletes an item the agent did not touch", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local = withItems(base, [note("n2")]);
  const remote = withItems(base, [note("n1"), note("n2"), artboard("ab-new")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.equal(find(result.state, "n1"), undefined);
  assert.deepEqual(ids(result.state), ["n2", "ab-new"]);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.localChangesKept, 1);
});

proofCase("8. designer deletes an item the agent edited", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local = withItems(base, [note("n2")]);
  const remote = withItems(base, [note("n1", 0, 0, "agent edit"), note("n2")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 0, 0, "agent edit"));
  assert.deepEqual(result.conflicts, []);
});

proofCase("9. nothing changed locally", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local = withItems(base, [note("n1"), note("n2")]);
  const remote = withItems(base, [note("n2", 5, 5), artboard("ab-new")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.equal(stableSerialize(result.state.items), stableSerialize(remote.items));
  assert.equal(result.localChangesKept, 0);
  assert.deepEqual(result.conflicts, []);
});

proofCase("10. order: remote order first, then local-only items", () => {
  const base = canvas([note("a"), note("b"), note("c")]);
  const local = withItems(base, [note("a"), note("d"), note("b"), note("c")]);
  const remote = withItems(base, [note("a"), note("b"), note("c")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(ids(result.state), ["a", "b", "c", "d"]);
});

proofCase("11. view state: local viewport kept, dangling activeItemId cleared", () => {
  const base = canvas([note("n1"), note("n2")]);
  const local: UnifiedCanvasState = {
    ...withItems(base, [note("n1"), note("n2", 40, 40)]),
    viewport: { pan: { x: 321, y: -45 }, zoom: 1.5 },
    selection: {
      selectedItemIds: ["n1", "n2"],
      activeItemId: "n1",
      selectedNodeId: "node-x",
      selectedNodeIds: ["node-x"],
    },
  };
  const remote = withItems(base, [note("n2")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(result.state.viewport, { pan: { x: 321, y: -45 }, zoom: 1.5 });
  assert.equal(find(result.state, "n1"), undefined);
  assert.equal(result.state.selection.activeItemId, null);
  assert.equal(result.state.selection.selectedNodeId, null);
  assert.deepEqual(result.state.selection.selectedNodeIds, []);
  assert.deepEqual(result.state.selection.selectedItemIds, ["n2"]);
});

proofCase("12. prompt: per-key merge of value and history", () => {
  const run: PromptRun = {
    id: "run-1",
    createdAt: "2026-11-13T00:00:00.000Z",
    prompt: "agent run",
    siteType: createEmptyCanvas().prompt.siteType,
    referenceItemIds: [],
    siteId: "site-1",
    label: "Agent run",
  };
  const base = canvas([note("n1")]);
  const local: UnifiedCanvasState = {
    ...base,
    prompt: { ...base.prompt, value: "designer typed this" },
  };
  const remote: UnifiedCanvasState = {
    ...base,
    prompt: { ...base.prompt, history: [run] },
  };
  const result = mergeCanvasStates({ base, local, remote });
  assert.equal(result.state.prompt.value, "designer typed this");
  assert.deepEqual(result.state.prompt.history, [run]);
});

proofCase("13. inputs are not mutated", () => {
  const base = canvas([note("n1"), note("n2"), note("n3")]);
  const local: UnifiedCanvasState = {
    ...withItems(base, [note("n1", 9, 9), note("n3", 1, 1), note("n4")]),
    selection: {
      selectedItemIds: ["n2", "n4"],
      activeItemId: "n2",
      selectedNodeId: "x",
      selectedNodeIds: ["x"],
    },
    prompt: { ...base.prompt, value: "local" },
  };
  const remote = withItems(base, [note("n1", 0, 0, "agent"), note("n2"), artboard("ab-new")]);
  const before = [stableSerialize(base), stableSerialize(local), stableSerialize(remote)];
  mergeCanvasStates({ base, local, remote });
  const after = [stableSerialize(base), stableSerialize(local), stableSerialize(remote)];
  assert.deepEqual(after, before);
});

proofCase("14. compiledCode is ignored when comparing artboards", () => {
  const base = canvas([artboard("ab-1", "/* v1 */")]);
  const local = withItems(base, [artboard("ab-1", "/* v2 recompiled */")]);
  const remote = withItems(base, [{ ...artboard("ab-1", "/* v1 */"), name: "Agent renamed" }]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.localChangesKept, 0);
  assert.equal((find(result.state, "ab-1") as ArtboardItem).name, "Agent renamed");
});

// ─── Provider decisions ─────────────────────────────────────────────────────

/** A Convex document as the reactive query delivers it (state decoded to an object). */
function doc(revision: number, state: UnifiedCanvasState) {
  return { revision, state: JSON.parse(JSON.stringify(state)) as unknown, lastSavedAt: 1_000, updatedAt: 1_000 };
}

function applied(decision: RemoteApplyDecision) {
  assert.equal(decision.apply, true, `expected an apply, got ${JSON.stringify(decision)}`);
  return decision as Extract<RemoteApplyDecision, { apply: true }>;
}

proofCase("15. reload with an unsynced draft: base is the remote, the draft is dirty", () => {
  const remote = canvas([note("a"), note("b")]);
  const draft = withItems(remote, [note("a", 90, 90), note("b")]);
  const remoteDoc = doc(5, remote);
  const result = reconcileCanvasSources({
    localState: draft,
    localMeta: { revision: 5, savedAt: 2_000, source: "local" },
    remoteDoc,
  });
  // The reconcile keeps the draft in the editor and pushes it...
  assert.equal(result.pushLocalToRemote, true);
  assert.equal(result.appliedRevision, 5);
  assert.equal(stableSerialize(result.state.items), stableSerialize(draft.items));
  // ...but what describes Convex is the remote document, not the draft.
  const synced = syncedBaseFromRemote(remoteDoc);
  assert.ok(synced.syncedState);
  assert.equal(stableSerialize(synced.syncedState!.items), stableSerialize(remote.items));
  assert.equal(synced.syncedHash, hashCanvasPersistState(remote));
  assert.notEqual(hashCanvasPersistState(draft), synced.syncedHash, "the draft must be seen as dirty");
  // An agent revision then merges the draft instead of replacing it.
  const agent = withItems(remote, [note("a"), note("b"), artboard("ab-new")]);
  const decision = applied(
    decideRemoteApply({
      remoteDoc: doc(6, agent),
      appliedRevision: 5,
      saveInFlight: false,
      masterEditOpen: false,
      localState: draft,
      base: synced.syncedState,
      lastSavedHash: synced.syncedHash,
    }),
  );
  assert.deepEqual(find(decision.nextState, "a"), note("a", 90, 90));
  assert.ok(find(decision.nextState, "ab-new"));
  assert.equal(decision.needsSave, true);
});

proofCase("16. no remote document: null base and hash", () => {
  assert.deepEqual(syncedBaseFromRemote(null), { syncedState: null, syncedHash: null });
  assert.deepEqual(syncedBaseFromRemote(undefined), { syncedState: null, syncedHash: null });
  assert.deepEqual(syncedBaseFromRemote({ revision: 1, state: { nope: true } }), {
    syncedState: null,
    syncedHash: null,
  });
});

function decide(overrides: Partial<Parameters<typeof decideRemoteApply>[0]> = {}) {
  const base = canvas([note("a"), note("b")]);
  return decideRemoteApply({
    remoteDoc: doc(6, withItems(base, [note("a"), note("b"), artboard("ab-new")])),
    appliedRevision: 5,
    saveInFlight: false,
    masterEditOpen: false,
    localState: base,
    base,
    lastSavedHash: hashCanvasPersistState(base),
    ...overrides,
  });
}

proofCase("17. a save in flight: no apply", () => {
  assert.deepEqual(decide({ saveInFlight: true }), { apply: false, reason: "save-in-flight" });
});

proofCase("18. a master edit open: no apply", () => {
  assert.deepEqual(decide({ masterEditOpen: true }), { apply: false, reason: "master-edit" });
});

proofCase("19. a document at or below the applied revision: no apply", () => {
  assert.deepEqual(decide({ appliedRevision: 6 }), { apply: false, reason: "not-newer" });
  assert.deepEqual(decide({ appliedRevision: 7 }), { apply: false, reason: "not-newer" });
  assert.deepEqual(decide({ remoteDoc: null }), { apply: false, reason: "no-document" });
});

proofCase("20. no local changes: the remote as it is, needsSave false", () => {
  const base = canvas([note("a"), note("b")]);
  const agent = withItems(base, [note("a"), note("b", 0, 0, "agent"), artboard("ab-new")]);
  const decision = applied(decide({ remoteDoc: doc(6, agent) }));
  assert.equal(stableSerialize(decision.nextState), stableSerialize(decision.remoteState));
  assert.equal(stableSerialize(decision.nextState.items), stableSerialize(agent.items));
  assert.equal(decision.needsSave, false);
  assert.equal(decision.remoteHash, hashCanvasPersistState(agent));
  assert.deepEqual(decision.conflicts, []);
});

proofCase("21. local changes on other items: merged, needsSave true, no conflicts", () => {
  const base = canvas([note("a"), note("b")]);
  const local = withItems(base, [note("a", 40, 40), note("b")]);
  const agent = withItems(base, [note("a"), note("b", 0, 0, "agent")]);
  const decision = applied(decide({ localState: local, remoteDoc: doc(6, agent) }));
  assert.deepEqual(find(decision.nextState, "a"), note("a", 40, 40));
  assert.deepEqual(find(decision.nextState, "b"), note("b", 0, 0, "agent"));
  assert.equal(decision.needsSave, true);
  assert.deepEqual(decision.conflicts, []);
});

proofCase("22. the same item changed on both sides: the agent's version, one conflict", () => {
  const base = canvas([note("a"), note("b")]);
  const local = withItems(base, [note("a", 0, 0, "designer"), note("b")]);
  const agent = withItems(base, [note("a", 0, 0, "agent"), note("b")]);
  const decision = applied(decide({ localState: local, remoteDoc: doc(6, agent) }));
  assert.deepEqual(find(decision.nextState, "a"), note("a", 0, 0, "agent"));
  assert.equal(decision.conflicts.length, 1);
  assert.equal(decision.conflicts[0].kind, "both-edited");
  assert.equal(decision.conflicts[0].propertyConflicts, 1);
  assert.deepEqual(decision.conflicts[0].localItem, note("a", 0, 0, "designer"));
  assert.equal(decision.needsSave, false, "nothing local is left once the agent's version wins");
});

proofCase("23. remote-deleted-local-edited keeps the designer's item", () => {
  const base = canvas([note("a"), note("b")]);
  const local = withItems(base, [note("a", 40, 40), note("b")]);
  const agent = withItems(base, [note("b")]);
  const decision = applied(decide({ localState: local, remoteDoc: doc(6, agent) }));
  assert.deepEqual(find(decision.nextState, "a"), note("a", 40, 40));
  assert.equal(decision.conflicts.length, 1);
  assert.equal(decision.conflicts[0].kind, "remote-deleted-local-edited");
  assert.equal(decision.needsSave, true);
});

proofCase("24. no Convex document yet: local items are kept, not replaced", () => {
  const local = canvas([note("a", 40, 40)]);
  const agent = canvas([artboard("ab-new")]);
  const decision = applied(
    decide({ localState: local, base: null, lastSavedHash: null, appliedRevision: null, remoteDoc: doc(1, agent) }),
  );
  assert.deepEqual(find(decision.nextState, "a"), note("a", 40, 40));
  assert.ok(find(decision.nextState, "ab-new"));
  assert.equal(decision.needsSave, true);
});

proofCase("25. backup: appended, capped, compiledCode stripped", () => {
  const conflict = { itemId: "ab-1", kind: "both-edited" as const, localItem: artboard("ab-1", "/* big */") };
  const entry = conflictBackupEntry(7, [conflict], 123);
  assert.equal(entry.remoteRevision, 7);
  assert.equal(entry.savedAt, 123);
  assert.equal("compiledCode" in entry.items[0], false);
  assert.equal("compiledCode" in conflict.localItem, true, "the conflict item is not mutated");

  const first = nextConflictBackupValue(null, entry);
  assert.deepEqual(first, [entry]);
  const second = nextConflictBackupValue(JSON.stringify(first), { ...entry, savedAt: 124 });
  assert.deepEqual(second.map((e) => e.savedAt), [123, 124]);

  let stored: string | null = null;
  for (let i = 0; i < CONFLICT_BACKUP_KEEP + 5; i++) {
    stored = JSON.stringify(nextConflictBackupValue(stored, { ...entry, savedAt: i }));
  }
  const capped = JSON.parse(stored!) as Array<{ savedAt: number }>;
  assert.equal(capped.length, CONFLICT_BACKUP_KEEP);
  assert.equal(capped[0].savedAt, 5);
  assert.equal(capped[capped.length - 1].savedAt, CONFLICT_BACKUP_KEEP + 4);

  assert.deepEqual(nextConflictBackupValue("not json", entry), [entry]);
  assert.deepEqual(nextConflictBackupValue(JSON.stringify(entry), { ...entry, savedAt: 9 }).length, 2);
  assert.deepEqual(nextConflictBackupValue(stored, entry, 1), [entry]);
});

proofCase("26. no remote document and no local metadata: applied revision 0, seed on load", () => {
  const local = canvas([note("a")]);
  const result = reconcileCanvasSources({ localState: local, localMeta: null, remoteDoc: null });
  assert.equal(result.appliedRevision, null);
  assert.deepEqual(initialSyncDecision({ remoteDoc: null, reconcile: result }), {
    appliedRevision: 0,
    pushOnLoad: true,
  });
  // With applied revision 0 an agent document that arrives first is newer and gets merged.
  const decision = applied(
    decide({ localState: local, base: null, lastSavedHash: null, appliedRevision: 0, remoteDoc: doc(1, canvas([artboard("ab-new")])) }),
  );
  assert.deepEqual(find(decision.nextState, "a"), note("a"));
  assert.ok(find(decision.nextState, "ab-new"));
});

proofCase("27. a remote document with no applied revision: null", () => {
  const remoteDoc = doc(4, canvas([note("a")]));
  assert.equal(
    initialSyncDecision({ remoteDoc, reconcile: { appliedRevision: null, pushLocalToRemote: false } }).appliedRevision,
    null,
  );
});

proofCase("28. an applied revision from the reconcile is passed through", () => {
  const remoteDoc = doc(4, canvas([note("a")]));
  const result = reconcileCanvasSources({
    localState: canvas([note("a", 9, 9)]),
    localMeta: { revision: 4, savedAt: 2_000, source: "local" },
    remoteDoc,
  });
  assert.equal(result.appliedRevision, 4);
  assert.deepEqual(initialSyncDecision({ remoteDoc, reconcile: result }), {
    appliedRevision: 4,
    pushOnLoad: true,
  });
  assert.equal(
    initialSyncDecision({ remoteDoc: null, reconcile: { appliedRevision: 3, pushLocalToRemote: true } }).appliedRevision,
    3,
  );
});

proofCase("29. an existing document this client cannot read does not seed on load", () => {
  const unreadable = { revision: 7, state: { schemaVersion: 99, items: [] }, lastSavedAt: 1_000, updatedAt: 1_000 };
  const result = reconcileCanvasSources({ localState: canvas([note("a")]), localMeta: null, remoteDoc: unreadable });
  assert.equal(result.pushLocalToRemote, true, "the reconcile alone would seed over it");
  assert.equal(initialSyncDecision({ remoteDoc: unreadable, reconcile: result }).pushOnLoad, false);
  const unparsed = { revision: 7, state: "{not json", lastSavedAt: 1_000, updatedAt: 1_000 };
  assert.equal(
    initialSyncDecision({
      remoteDoc: unparsed,
      reconcile: reconcileCanvasSources({ localState: canvas([note("a")]), localMeta: null, remoteDoc: unparsed }),
    }).pushOnLoad,
    false,
  );
});

function main() {
  let passed = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      passed += 1;
      console.log(`  ok  ${name}`);
    } catch (error) {
      console.error(`  FAIL ${name}`);
      throw error;
    }
  }
  console.log(`proof:canvas-merge passed (${passed}/${cases.length})`);
}

main();
