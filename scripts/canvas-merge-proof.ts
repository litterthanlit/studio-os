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
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { trimDirectionMessages, MAX_DIRECTION_MESSAGES, resolvePickedBrainstormOption } from "../lib/canvas/agent-direction";
import { hashCanvasPersistState, stableSerialize } from "../lib/canvas/canvas-content-hash";
import { reconcileCanvasSources } from "../lib/canvas/canvas-convex-sync";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import {
  CONFLICT_BACKUP_KEEP,
  conflictBackupEntry,
  createGestureHold,
  decideRemoteApply,
  describeMergeConflicts,
  flattenTree,
  initialSyncDecision,
  keepLocalViewState,
  mergeAgentDirections,
  mergeCanvasItems,
  mergeCanvasStates,
  mergeDesignTrees,
  mergeItemContents,
  nextConflictBackupValue,
  sanitizeSelection,
  syncedBaseFromRemote,
  type RemoteApplyDecision,
} from "../lib/canvas/canvas-merge";
import {
  canvasReducer,
  canRedoState,
  canUndoState,
  createInitialReducerState,
} from "../lib/canvas/canvas-reducer";
import { createHistoryStack, pushHistory, rebaseHistoryStack } from "../lib/canvas/history";
import {
  createEmptyCanvas,
  type AgentDirection,
  type ArtboardItem,
  type CanvasItem,
  type DirectionMessage,
  type FrameItem,
  type NoteItem,
  type PromptRun,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import type { ComponentMaster, DesignNode } from "../lib/canvas/design-node";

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

proofCase("3. both edit the same item field differently", () => {
  const base = canvas([note("n1")]);
  const local = withItems(base, [note("n1", 0, 0, "local edit")]);
  const remote = withItems(base, [note("n1", 0, 0, "agent edit")]);
  const result = mergeCanvasStates({ base, local, remote });
  assert.deepEqual(find(result.state, "n1"), note("n1", 0, 0, "agent edit"));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].kind, "both-edited");
  assert.equal(result.conflicts[0].itemId, "n1");
  assert.equal(result.conflicts[0].propertyConflicts, 1);
  assert.deepEqual(result.conflicts[0].localItem, note("n1", 0, 0, "local edit"));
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

proofCase("22. the same item field changed on both sides: the agent's version, one conflict", () => {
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

proofCase("28. a readable document keeps its applied revision", () => {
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
});

proofCase("28a. stale cache metadata cannot authorize an overwrite of the first agent revision", () => {
  const local = canvas([note("draft")]);
  // The cache belongs to a previous document. An agent could create revision 1
  // between the initial empty query and the designer's first save.
  for (const revision of [0, 1, 3]) {
    const reconcile = reconcileCanvasSources({
      localState: local,
      localMeta: { revision, savedAt: 2_000, source: "local" },
      remoteDoc: null,
    });
    const initial = initialSyncDecision({ remoteDoc: null, reconcile });
    assert.deepEqual(initial, { appliedRevision: 0, pushOnLoad: true });

    const agent = doc(1, canvas([artboard("agent")]));
    const update = applied(decide({
      localState: local,
      base: null,
      lastSavedHash: null,
      appliedRevision: initial.appliedRevision,
      remoteDoc: agent,
    }));
    assert.ok(find(update.nextState, "agent"));
    assert.ok(find(update.nextState, "draft"));
  }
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

// ─── Plan 021: Node-by-node design tree merge & item merge ──────────────────

const frameNode = (id: string, children: DesignNode[] = [], style: Record<string, unknown> = {}): DesignNode =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;

const textNode = (id: string, value: string, style: Record<string, unknown> = {}): DesignNode =>
  ({ id, type: "text", name: id, style, content: { text: value } }) as DesignNode;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function findNode(root: DesignNode, id: string): DesignNode | null {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

function editTree(tree: DesignNode, id: string, fn: (node: DesignNode) => void): DesignNode {
  const copy = clone(tree);
  const target = findNode(copy, id);
  assert.ok(target, `expected node ${id}`);
  fn(target);
  return copy;
}

function childIds(tree: DesignNode, id: string): string[] {
  const node = findNode(tree, id);
  assert.ok(node, `expected node ${id}`);
  return (node.children ?? []).map((child) => child.id);
}

function mergeTreeChecked(base: DesignNode, local: DesignNode, remote: DesignNode) {
  const before = [stableSerialize(base), stableSerialize(local), stableSerialize(remote)];
  const result = mergeDesignTrees({ base, local, remote });
  const after = [stableSerialize(base), stableSerialize(local), stableSerialize(remote)];
  assert.deepEqual(after, before, "mergeDesignTrees must not mutate its inputs");
  return result;
}

const treeBase = frameNode("root", [
  frameNode("hero", [textNode("h1", "Hello", { fontSize: 48, foreground: "#111" }), textNode("sub", "Sub")], {
    padding: { top: 24, right: 24, bottom: 24, left: 24 },
    background: "#fff",
  }),
  frameNode("features", [textNode("f1", "One"), textNode("f2", "Two"), textNode("f3", "Three")]),
  frameNode("footer", [textNode("legal", "Legal")]),
]);

proofCase("30. [P021-1] different nodes inside one artboard are both kept", () => {
  const local = editTree(treeBase, "h1", (n) => {
    n.content = { ...n.content, text: "Designer" };
  });
  const remote = editTree(treeBase, "f2", (n) => {
    n.style = { ...n.style, foreground: "red" };
  });
  const res = mergeTreeChecked(treeBase, local, remote)!;
  assert.ok(res);
  assert.equal(findNode(res.tree, "h1")?.content?.text, "Designer");
  assert.equal(findNode(res.tree, "f2")?.style.foreground, "red");
  assert.equal(res.conflicts, 0);
  assert.ok(res.localKept > 0);
});

proofCase("31. [P021-2] same node, different properties are both kept", () => {
  const local = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, fontSize: 64 };
  });
  const remote = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, foreground: "#00f" };
    n.content = { ...n.content, text: "Agent" };
  });
  const res = mergeTreeChecked(treeBase, local, remote)!;
  assert.deepEqual(findNode(res.tree, "h1")?.style, { fontSize: 64, foreground: "#00f" });
  assert.equal(findNode(res.tree, "h1")?.content?.text, "Agent");
  assert.equal(res.conflicts, 0);
});

proofCase("32. [P021-3] same property conflict keeps remote and counts 1 conflict", () => {
  const local = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, foreground: "green" };
  });
  const remote = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, foreground: "blue" };
  });
  const res = mergeTreeChecked(treeBase, local, remote)!;
  assert.equal(findNode(res.tree, "h1")?.style.foreground, "blue");
  assert.equal(res.conflicts, 1);
});

proofCase("33. [P021-4] identical edits on both sides produce 0 conflicts", () => {
  const local = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, foreground: "blue" };
  });
  const remote = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, foreground: "blue" };
  });
  const res = mergeTreeChecked(treeBase, local, remote)!;
  assert.equal(res.conflicts, 0);
  assert.equal(stableSerialize(res.tree), stableSerialize(local));
});

proofCase("34. [P021-5/6] one-sided tree changes match that side exactly", () => {
  const remoteOnly = editTree(treeBase, "features", (n) => {
    n.children!.push(textNode("f4", "Four"));
  });
  const resRemote = mergeTreeChecked(treeBase, clone(treeBase), remoteOnly)!;
  assert.equal(stableSerialize(resRemote.tree), stableSerialize(remoteOnly));
  assert.equal(resRemote.conflicts, 0);
  assert.equal(resRemote.localKept, 0);

  const localOnly = editTree(treeBase, "features", (n) => {
    n.children!.splice(1, 0, textNode("mine", "Mine"));
  });
  const resLocal = mergeTreeChecked(treeBase, localOnly, clone(treeBase))!;
  assert.equal(stableSerialize(resLocal.tree), stableSerialize(localOnly));
  assert.equal(resLocal.conflicts, 0);
});

proofCase("35. [P021-7] both add under one parent: both kept in deterministic order", () => {
  const local = editTree(treeBase, "features", (n) => {
    n.children!.splice(1, 0, textNode("mine", "Mine"));
  });
  const remote = editTree(treeBase, "features", (n) => {
    n.children!.push(textNode("f4", "Four"));
  });
  const res = mergeTreeChecked(treeBase, local, remote)!;
  assert.deepEqual(childIds(res.tree, "features"), ["f1", "mine", "f2", "f3", "f4"]);
  assert.equal(res.conflicts, 0);
});

proofCase("36. [P021-8/9/10] node deletions on local or remote follow rules", () => {
  // Designer deletes f2, agent edits h1 -> f2 stays deleted, 0 conflicts.
  const localDel = editTree(treeBase, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const remoteH1 = editTree(treeBase, "h1", (n) => {
    n.content = { text: "Agent" };
  });
  const r8 = mergeTreeChecked(treeBase, localDel, remoteH1)!;
  assert.equal(findNode(r8.tree, "f2"), null);
  assert.equal(findNode(r8.tree, "h1")?.content?.text, "Agent");
  assert.equal(r8.conflicts, 0);

  // Designer deletes f2, agent edits f2 -> agent wins, 1 conflict.
  const remoteF2 = editTree(treeBase, "f2", (n) => {
    n.content = { text: "Agent Two" };
  });
  const r9 = mergeTreeChecked(treeBase, localDel, remoteF2)!;
  assert.equal(findNode(r9.tree, "f2")?.content?.text, "Agent Two");
  assert.deepEqual(childIds(r9.tree, "features"), ["f1", "f2", "f3"]);
  assert.equal(r9.conflicts, 1);

  // Agent deletes f2: designer changed h1 -> 0 conflicts; designer changed f2 -> 1 conflict.
  const remoteDel = editTree(treeBase, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const localH1 = editTree(treeBase, "h1", (n) => {
    n.content = { text: "Designer" };
  });
  const r10a = mergeTreeChecked(treeBase, localH1, remoteDel)!;
  assert.equal(findNode(r10a.tree, "f2"), null);
  assert.equal(r10a.conflicts, 0);

  const localF2 = editTree(treeBase, "f2", (n) => {
    n.content = { text: "Designer Two" };
  });
  const r10b = mergeTreeChecked(treeBase, localF2, remoteDel)!;
  assert.equal(findNode(r10b.tree, "f2"), null);
  assert.equal(r10b.conflicts, 1);
});

proofCase("37. [P021-11/12] subtree delete vs edit or add inside deleted section", () => {
  // Designer deletes hero, agent edits sub inside it -> hero + [h1, sub] return.
  const localDelHero = editTree(treeBase, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const remoteSub = editTree(treeBase, "sub", (n) => {
    n.content = { text: "Agent Sub" };
  });
  const r11 = mergeTreeChecked(treeBase, localDelHero, remoteSub)!;
  assert.deepEqual(childIds(r11.tree, "root"), ["hero", "features", "footer"]);
  assert.deepEqual(childIds(r11.tree, "hero"), ["h1", "sub"]);
  assert.equal(findNode(r11.tree, "sub")?.content?.text, "Agent Sub");
  assert.ok(r11.conflicts >= 1);

  // Designer adds mine under hero, agent deletes hero -> neither hero nor mine present.
  const localAddUnderHero = editTree(treeBase, "hero", (n) => {
    n.children!.push(textNode("mine", "Mine"));
  });
  const remoteDelHero = editTree(treeBase, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const r12 = mergeTreeChecked(treeBase, localAddUnderHero, remoteDelHero)!;
  assert.equal(findNode(r12.tree, "hero"), null);
  assert.equal(findNode(r12.tree, "mine"), null);
  assert.ok(r12.conflicts >= 1);
});

proofCase("38. [P021-13/14] node moves: designer moves + agent restyles, and competing moves", () => {
  const localMove = clone(treeBase);
  const heroL = findNode(localMove, "hero")!;
  const sub = heroL.children!.splice(1, 1)[0]!;
  findNode(localMove, "footer")!.children!.unshift(sub);

  const remoteStyle = editTree(treeBase, "sub", (n) => {
    n.style = { ...n.style, foreground: "red" };
  });
  const r13 = mergeTreeChecked(treeBase, localMove, remoteStyle)!;
  assert.deepEqual(childIds(r13.tree, "hero"), ["h1"]);
  assert.deepEqual(childIds(r13.tree, "footer"), ["sub", "legal"]);
  assert.equal(findNode(r13.tree, "sub")?.style.foreground, "red");
  assert.equal(r13.conflicts, 0);

  // Both move sub to different parents -> agent parent wins, node count preserved.
  const localEndFooter = clone(treeBase);
  const subL = findNode(localEndFooter, "hero")!.children!.splice(1, 1)[0]!;
  findNode(localEndFooter, "footer")!.children!.push(subL);

  const remoteEndFeatures = clone(treeBase);
  const subR = findNode(remoteEndFeatures, "hero")!.children!.splice(1, 1)[0]!;
  findNode(remoteEndFeatures, "features")!.children!.push(subR);

  const r14 = mergeTreeChecked(treeBase, localEndFooter, remoteEndFeatures)!;
  assert.equal(childIds(r14.tree, "features").at(-1), "sub");
  assert.deepEqual(childIds(r14.tree, "footer"), ["legal"]);
  assert.ok(r14.conflicts >= 1);
  assert.equal(flattenTree(r14.tree)!.nodes.size, flattenTree(treeBase)!.nodes.size);
});

proofCase("39. [P021-15/16/16a/16b/16c] child list reordering vs edits, additions, removals", () => {
  // 15. Designer reverses features, agent edits f1 text.
  const localRev = editTree(treeBase, "features", (n) => {
    n.children!.reverse();
  });
  const remoteF1 = editTree(treeBase, "f1", (n) => {
    n.content = { text: "Agent One" };
  });
  const r15 = mergeTreeChecked(treeBase, localRev, remoteF1)!;
  assert.deepEqual(childIds(r15.tree, "features"), ["f3", "f2", "f1"]);
  assert.equal(findNode(r15.tree, "f1")?.content?.text, "Agent One");
  assert.equal(r15.conflicts, 0);

  // 16. Designer reverses features, agent appends f4 -> agent order wins, 1 conflict.
  const remoteApp = editTree(treeBase, "features", (n) => {
    n.children!.push(textNode("f4", "Four"));
  });
  const r16 = mergeTreeChecked(treeBase, localRev, remoteApp)!;
  assert.deepEqual(childIds(r16.tree, "features"), ["f1", "f2", "f3", "f4"]);
  assert.equal(r16.conflicts, 1);

  // 16a. Designer removes features from root, agent reverses root -> 0 conflicts.
  const localRemFeatures = editTree(treeBase, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "features");
  });
  const remoteRevRoot = editTree(treeBase, "root", (n) => {
    n.children!.reverse();
  });
  const r16a = mergeTreeChecked(treeBase, localRemFeatures, remoteRevRoot)!;
  assert.deepEqual(childIds(r16a.tree, "root"), ["footer", "hero"]);
  assert.equal(r16a.conflicts, 0);

  // 16b. Designer inserts mine at index 1 of features, agent reverses features -> 0 conflicts.
  const localIns = editTree(treeBase, "features", (n) => {
    n.children!.splice(1, 0, textNode("mine", "Mine"));
  });
  const remoteRevFeat = editTree(treeBase, "features", (n) => {
    n.children!.reverse();
  });
  const r16b = mergeTreeChecked(treeBase, localIns, remoteRevFeat)!;
  const featIds = childIds(r16b.tree, "features");
  assert.ok(featIds.includes("mine"));
  assert.deepEqual(
    featIds.filter((id) => id !== "mine"),
    ["f3", "f2", "f1"],
  );
  assert.equal(r16b.conflicts, 0);

  // 16c. Designer reverses features, agent swaps first two -> agent order wins, 1 conflict.
  const remoteSwap = editTree(treeBase, "features", (n) => {
    const [a, b, c] = n.children!;
    n.children = [b!, a!, c!];
  });
  const r16c = mergeTreeChecked(treeBase, localRev, remoteSwap)!;
  assert.deepEqual(childIds(r16c.tree, "features"), ["f2", "f1", "f3"]);
  assert.equal(r16c.conflicts, 1);
});

proofCase("40. [P021-17/18] cycles, duplicate ids, and different roots return null", () => {
  // Cycle: designer moves hero under footer, agent moves footer under hero.
  const localCycle = clone(treeBase);
  const hero = localCycle.children!.splice(0, 1)[0]!;
  findNode(localCycle, "footer")!.children!.push(hero);

  const remoteCycle = clone(treeBase);
  const footer = remoteCycle.children!.splice(2, 1)[0]!;
  findNode(remoteCycle, "hero")!.children!.push(footer);

  assert.equal(mergeTreeChecked(treeBase, localCycle, remoteCycle), null);

  // Duplicate id.
  const dupLocal = editTree(treeBase, "footer", (n) => {
    n.children!.push(textNode("f1", "Dup"));
  });
  assert.equal(mergeTreeChecked(treeBase, dupLocal, clone(treeBase)), null);

  // Different root id.
  const diffRoot = clone(treeBase);
  diffRoot.id = "other";
  assert.equal(mergeTreeChecked(treeBase, clone(treeBase), diffRoot), null);
});

proofCase("41. [P021-19/20/21/22] nested responsiveOverrides, style deletion, children shape, section replace", () => {
  // 19. Nested values.
  const nestedBase = {
    id: "a",
    type: "frame",
    name: "a",
    style: { gradient: { type: "linear", stops: [1, 2] }, padding: { top: 8 } },
    responsiveOverrides: { mobile: { padding: { top: 4 } } },
    hidden: {},
    children: [],
  } as unknown as DesignNode;
  const nestedLocal = clone(nestedBase);
  nestedLocal.responsiveOverrides = { mobile: { padding: { top: 4 }, fontSize: 12 } };
  nestedLocal.hidden = { mobile: true };
  (nestedLocal.style as Record<string, unknown>).gradient = { type: "radial", stops: [1, 2] };

  const nestedRemote = clone(nestedBase);
  nestedRemote.responsiveOverrides = { mobile: { padding: { top: 2 } }, desktop: { gap: 1 } };
  (nestedRemote.style as Record<string, unknown>).gradient = { type: "linear", stops: [3] };

  const r19 = mergeTreeChecked(nestedBase, nestedLocal, nestedRemote)!;
  assert.deepEqual(r19.tree.responsiveOverrides, {
    mobile: { padding: { top: 2 }, fontSize: 12 },
    desktop: { gap: 1 },
  });
  assert.deepEqual(r19.tree.hidden, { mobile: true });
  assert.deepEqual((r19.tree.style as Record<string, unknown>).gradient, { type: "linear", stops: [3] });
  assert.equal(r19.conflicts, 1);

  // 20. Removing a style key.
  const delColorLocal = editTree(treeBase, "h1", (n) => {
    delete n.style.foreground;
  });
  const setSizeRemote = editTree(treeBase, "h1", (n) => {
    n.style = { ...n.style, fontSize: 50 };
  });
  const r20 = mergeTreeChecked(treeBase, delColorLocal, setSizeRemote)!;
  assert.deepEqual(findNode(r20.tree, "h1")?.style, { fontSize: 50 });
  assert.equal(r20.conflicts, 0);

  // 21. Shape of `children` survives.
  const r21a = mergeTreeChecked(treeBase, clone(treeBase), clone(treeBase))!;
  assert.equal("children" in findNode(r21a.tree, "h1")!, false);
  const emptyFrameBase = frameNode("root", [frameNode("empty", [])]);
  const r21b = mergeTreeChecked(emptyFrameBase, clone(emptyFrameBase), clone(emptyFrameBase))!;
  assert.deepEqual(findNode(r21b.tree, "empty")?.children, []);

  // 22. Agent replaces a section.
  const localH1 = editTree(treeBase, "h1", (n) => {
    n.content = { text: "Designer" };
  });
  const remoteReplace = editTree(treeBase, "root", (n) => {
    n.children![0] = frameNode("hero2", [textNode("h1b", "New Hero")]);
  });
  const r22 = mergeTreeChecked(treeBase, localH1, remoteReplace)!;
  assert.deepEqual(childIds(r22.tree, "root"), ["hero2", "features", "footer"]);
  assert.equal(findNode(r22.tree, "h1"), null);
  assert.ok(r22.conflicts >= 1);
});

proofCase("42. [P021-23] 2,000 seeded randomized tree merges preserve all invariants", () => {
  let seed = 0x5f3759df;
  const nextInt = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const styleKeys = ["color", "background", "fontSize", "padding"] as const;
  const styleVals = ["red", "blue", "green", 12, 24, 36] as const;

  const isDescendant = (node: DesignNode, targetId: string): boolean => {
    if (node.id === targetId) return true;
    return (node.children ?? []).some((c) => isDescendant(c, targetId));
  };

  let addCounter = 0;
  const mutateSide = (root: DesignNode, prefix: string): DesignNode => {
    const tree = clone(root);
    for (let step = 0; step < 4; step++) {
      const map = flattenTree(tree);
      if (!map) break;
      const allIds = [...map.nodes.keys()];
      const nonRootIds = allIds.filter((id) => id !== tree.id);
      const frameIds = allIds.filter((id) => findNode(tree, id)?.type === "frame");
      const op = nextInt(5);
      if (op === 0) {
        const target = findNode(tree, allIds[nextInt(allIds.length)]!)!;
        const key = styleKeys[nextInt(styleKeys.length)]!;
        (target.style as Record<string, unknown>)[key] = styleVals[nextInt(styleVals.length)]!;
      } else if (op === 1 && frameIds.length > 0) {
        const parent = findNode(tree, frameIds[nextInt(frameIds.length)]!)!;
        parent.children ??= [];
        parent.children.splice(nextInt(parent.children.length + 1), 0, textNode(`${prefix}-${++addCounter}`, "New"));
      } else if (op === 2 && nonRootIds.length > 0) {
        const victim = nonRootIds[nextInt(nonRootIds.length)]!;
        const parentId = map.nodes.get(victim)!.parentId!;
        const parent = findNode(tree, parentId)!;
        parent.children = (parent.children ?? []).filter((c) => c.id !== victim);
      } else if (op === 3 && frameIds.length > 0) {
        const parent = findNode(tree, frameIds[nextInt(frameIds.length)]!)!;
        parent.children?.reverse();
      } else if (op === 4 && nonRootIds.length > 0 && frameIds.length > 0) {
        const moverId = nonRootIds[nextInt(nonRootIds.length)]!;
        const mover = findNode(tree, moverId)!;
        const targets = frameIds.filter((fid) => !isDescendant(mover, fid));
        if (targets.length > 0) {
          const oldParent = findNode(tree, map.nodes.get(moverId)!.parentId!)!;
          oldParent.children = (oldParent.children ?? []).filter((c) => c.id !== moverId);
          const newParent = findNode(tree, targets[nextInt(targets.length)]!)!;
          newParent.children ??= [];
          newParent.children.splice(nextInt(newParent.children.length + 1), 0, mover);
        }
      }
    }
    return tree;
  };

  const baseMap = flattenTree(treeBase)!;
  let nullCount = 0;
  const ROUNDS = 2000;
  for (let round = 0; round < ROUNDS; round++) {
    const local = mutateSide(treeBase, `l${round}`);
    const remote = mutateSide(treeBase, `r${round}`);
    const localMap = flattenTree(local);
    const remoteMap = flattenTree(remote);
    if (!localMap || !remoteMap) continue;

    const merged = mergeDesignTrees({ base: treeBase, local, remote });
    if (!merged) {
      nullCount += 1;
      continue;
    }
    const outMap = flattenTree(merged.tree);
    assert.ok(outMap, `round ${round}: merged tree had duplicate ids`);

    for (const id of outMap.nodes.keys()) {
      assert.ok(localMap.nodes.has(id) || remoteMap.nodes.has(id), `round ${round}: ghost node ${id}`);
    }
    for (const id of remoteMap.nodes.keys()) {
      if (!baseMap.nodes.has(id)) {
        assert.ok(outMap.nodes.has(id), `round ${round}: remote-added node ${id} lost`);
      }
    }
    for (const [id, outNode] of outMap.nodes) {
      const bNode = baseMap.nodes.get(id);
      const rNode = remoteMap.nodes.get(id);
      if (!bNode || !rNode) continue;
      const bStyle = (bNode.fields.style ?? {}) as Record<string, unknown>;
      const rStyle = (rNode.fields.style ?? {}) as Record<string, unknown>;
      const oStyle = (outNode.fields.style ?? {}) as Record<string, unknown>;
      for (const key of styleKeys) {
        if (stableSerialize(rStyle[key]) !== stableSerialize(bStyle[key])) {
          assert.equal(stableSerialize(oStyle[key]), stableSerialize(rStyle[key]), `round ${round}: agent style ${id}.${key} lost`);
        }
      }
    }
    const onlyRemote = mergeDesignTrees({ base: treeBase, local: treeBase, remote })!;
    assert.equal(stableSerialize(onlyRemote.tree), stableSerialize(remote));
    const onlyLocal = mergeDesignTrees({ base: treeBase, local, remote: treeBase })!;
    assert.equal(stableSerialize(onlyLocal.tree), stableSerialize(local));

    if (merged.conflicts === 0) {
      for (const id of localMap.nodes.keys()) {
        if (!baseMap.nodes.has(id)) {
          assert.ok(outMap.nodes.has(id), `round ${round}: designer-added node ${id} lost despite 0 conflicts`);
        }
      }
    }
  }
  assert.ok(nullCount / ROUNDS < 0.05, `too many null merges: ${nullCount}/${ROUNDS}`);
});

function artboardWithTree(id: string, tree: DesignNode, compiledCode = "/* v1 */"): ArtboardItem {
  return { ...artboard(id, compiledCode), pageTree: tree };
}

function frameItem(id: string, tree: DesignNode): FrameItem {
  return {
    id,
    kind: "frame",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    zIndex: 1,
    locked: false,
    name: tree.name,
    style: { ...tree.style, width: 400, height: 300 },
    children: tree.children ?? [],
  };
}

proofCase("43. [P021-24/25] artboard merge: disjoint changes kept; same-property conflict keeps remote + local backup", () => {
  const baseAb = artboardWithTree("ab-1", treeBase);
  const localAb: ArtboardItem = {
    ...baseAb,
    x: 250,
    pageTree: editTree(treeBase, "h1", (n) => {
      n.content = { text: "Designer Title" };
    }),
  };
  const remoteAb: ArtboardItem = {
    ...baseAb,
    name: "Agent Name",
    pageTree: editTree(treeBase, "f2", (n) => {
      n.style = { ...n.style, foreground: "purple" };
    }),
  };
  const r24 = mergeCanvasItems({ base: [baseAb], local: [localAb], remote: [remoteAb] });
  const merged24 = r24.items[0] as ArtboardItem;
  assert.equal(merged24.x, 250);
  assert.equal(merged24.name, "Agent Name");
  assert.equal(findNode(getNodeTree(merged24)!, "h1")?.content?.text, "Designer Title");
  assert.equal(findNode(getNodeTree(merged24)!, "f2")?.style.foreground, "purple");
  assert.deepEqual(r24.conflicts, []);
  assert.equal(r24.localChangesKept, 1);

  // 25. Same property conflict on h1.foreground, while designer's edit to sub.text survives.
  const localConflict: ArtboardItem = {
    ...baseAb,
    pageTree: editTree(
      editTree(treeBase, "h1", (n) => {
        n.style = { ...n.style, foreground: "green" };
      }),
      "sub",
      (n) => {
        n.content = { text: "Designer Sub" };
      },
    ),
  };
  const remoteConflict: ArtboardItem = {
    ...baseAb,
    pageTree: editTree(treeBase, "h1", (n) => {
      n.style = { ...n.style, foreground: "blue" };
    }),
  };
  const r25 = mergeCanvasItems({ base: [baseAb], local: [localConflict], remote: [remoteConflict] });
  const merged25 = r25.items[0] as ArtboardItem;
  assert.equal(findNode(getNodeTree(merged25)!, "h1")?.style.foreground, "blue");
  assert.equal(findNode(getNodeTree(merged25)!, "sub")?.content?.text, "Designer Sub");
  assert.equal(r25.conflicts.length, 1);
  assert.equal(r25.conflicts[0].kind, "both-edited");
  assert.equal(r25.conflicts[0].propertyConflicts, 1);
  assert.equal(stableSerialize(r25.conflicts[0].localItem), stableSerialize(localConflict));
});

proofCase("44. [P021-26/27/28/29/30/31] frame item, note fields, legacy fallback, compiledCode, drop mode, toast copy", () => {
  // 26. Canvas frame item.
  const baseFrame = frameItem("fr-1", frameNode("fr-1", [textNode("t1", "Hello")], { background: "#fff" }));
  const localFrame: FrameItem = {
    ...clone(baseFrame),
    x: 50,
    width: 300,
    style: { ...baseFrame.style, width: 300 },
  };
  const remoteFrame = clone(baseFrame);
  remoteFrame.style.background = "#111";
  remoteFrame.children[0]!.content = { text: "Agent" };
  const r26 = mergeCanvasItems({ base: [baseFrame], local: [localFrame], remote: [remoteFrame] });
  const mergedFrame = r26.items[0] as FrameItem;
  assert.equal(mergedFrame.x, 50);
  assert.equal(mergedFrame.width, 300);
  assert.equal(mergedFrame.style.width, 300);
  assert.equal(mergedFrame.style.background, "#111");
  assert.equal(mergedFrame.children[0]?.content?.text, "Agent");
  assert.deepEqual(r26.conflicts, []);

  // 27. Note without tree: disjoint fields merge.
  const r27 = mergeCanvasItems({
    base: [note("n1", 0, 0, "base")],
    local: [note("n1", 40, 0, "base")],
    remote: [note("n1", 0, 0, "agent")],
  });
  assert.deepEqual(r27.items[0], note("n1", 40, 0, "agent"));
  assert.deepEqual(r27.conflicts, []);

  // 28. Legacy PageNode fallback.
  const legacyBase = {
    ...artboard("ab-legacy"),
    pageTree: { id: "p1", type: "page", name: "Page", children: [] } as unknown as ArtboardItem["pageTree"],
  };
  const legacyLocal = { ...legacyBase, x: 20 };
  const legacyRemote = { ...legacyBase, name: "Agent Legacy" };
  assert.equal(mergeItemContents(legacyBase, legacyLocal, legacyRemote), null);
  const r28 = mergeCanvasItems({ base: [legacyBase], local: [legacyLocal], remote: [legacyRemote] });
  assert.equal((r28.items[0] as ArtboardItem).name, "Agent Legacy");
  assert.equal(r28.conflicts.length, 1);
  assert.equal(r28.conflicts[0].propertyConflicts, undefined);

  // 29. compiledCode takes remote's version.
  const baseAb = artboardWithTree("ab-c", treeBase, "/* base */");
  const localAb: ArtboardItem = { ...baseAb, x: 10, compiledCode: "/* local */" };
  const remoteAb: ArtboardItem = { ...baseAb, name: "Remote", compiledCode: "/* remote */" };
  const r29 = mergeCanvasItems({ base: [baseAb], local: [localAb], remote: [remoteAb] });
  assert.equal((r29.items[0] as ArtboardItem).compiledCode, "/* remote */");

  // 30. whenRemoteDeletedLocalEdited: "drop".
  const keepDel = mergeCanvasItems({
    base: [note("a"), note("b"), note("c")],
    local: [note("a", 50, 0), note("b"), note("c")],
    remote: [note("b"), note("c")],
  });
  assert.ok(keepDel.items.some((i) => i.id === "a"));
  assert.equal(keepDel.conflicts[0]?.kind, "remote-deleted-local-edited");
  const dropDel = mergeCanvasItems({
    base: [note("a"), note("b"), note("c")],
    local: [note("a", 50, 0), note("b"), note("c")],
    remote: [note("b"), note("c")],
    whenRemoteDeletedLocalEdited: "drop",
  });
  assert.equal(dropDel.items.some((i) => i.id === "a"), false);

  // 31. describeMergeConflicts sentences.
  assert.equal(describeMergeConflicts([]), "");
  assert.match(
    describeMergeConflicts([{ itemId: "a", kind: "both-edited", localItem: note("a"), propertyConflicts: 1 }]),
    /1 of your changes was replaced/,
  );
  assert.match(
    describeMergeConflicts([
      { itemId: "a", kind: "both-edited", localItem: note("a"), propertyConflicts: 2 },
      { itemId: "b", kind: "both-edited", localItem: note("b"), propertyConflicts: 1 },
    ]),
    /3 of your changes were replaced/,
  );
  assert.match(
    describeMergeConflicts([{ itemId: "a", kind: "both-edited", localItem: note("a") }]),
    /1 item you were editing was also changed by the agent/,
  );
  assert.match(
    describeMergeConflicts([{ itemId: "a", kind: "both-edited", localItem: note("a"), propertyConflicts: 1 }], false),
    /could not be backed up/,
  );
});

// ─── Plan 022: Undo rebase, view/prompt/variant preservation & gesture hold ──

const undoTreeBase = frameNode("root", [
  frameNode("hero", [textNode("h1", "Hello", { foreground: "red" }), textNode("sub", "Sub")]),
  frameNode("list", [textNode("a", "A"), textNode("b", "B")]),
]);

function patchArtboardNode(items: CanvasItem[], itemId: string, nodeId: string, fn: (node: DesignNode) => void): CanvasItem[] {
  return items.map((item) => {
    if (item.id !== itemId || item.kind !== "artboard") return item;
    return { ...item, pageTree: editTree(getNodeTree(item)!, nodeId, fn) };
  });
}

function getArtboardNode(items: CanvasItem[], itemId: string, nodeId: string): DesignNode | null {
  const item = items.find((entry) => entry.id === itemId);
  if (!item) return null;
  const tree = getNodeTree(item);
  return tree ? findNode(tree, nodeId) : null;
}

proofCase("45. [P022-1] undo and redo step through designer edits while agent edits survive every step", () => {
  const s0: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase)];
  let state = createInitialReducerState(canvas(s0));

  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Edit A" });
  state = { ...state, items: patchArtboardNode(state.items, "ab-1", "h1", (n) => { n.content = { text: "A" }; }) };

  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Edit B" });
  state = { ...state, items: patchArtboardNode(state.items, "ab-1", "sub", (n) => { n.content = { text: "B" }; }) };

  const remoteItems: CanvasItem[] = [
    ...patchArtboardNode(s0, "ab-1", "b", (n) => { n.style = { ...n.style, foreground: "blue" }; }),
    artboardWithTree("ab-2", frameNode("root2", [])),
  ];
  const baseCanvas = canvas(s0);
  const localCanvas = canvas(state.items);
  const remoteCanvas = canvas(remoteItems);
  const merged = mergeCanvasStates({ base: baseCanvas, local: localCanvas, remote: remoteCanvas });

  state = canvasReducer(state, {
    type: "APPLY_REMOTE_STATE",
    state: merged.state,
    rebase: {
      baseItems: baseCanvas.items,
      remoteItems: remoteCanvas.items,
      baseComponents: baseCanvas.components,
      remoteComponents: remoteCanvas.components,
    },
  });

  assert.equal(canUndoState(state), true);

  // First UNDO: reverts Edit B (sub), keeps Edit A (h1) + agent's b.foreground + ab-2.
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(getArtboardNode(state.items, "ab-1", "sub")?.content?.text, "Sub");
  assert.equal(getArtboardNode(state.items, "ab-1", "h1")?.content?.text, "A");
  assert.equal(getArtboardNode(state.items, "ab-1", "b")?.style.foreground, "blue");
  assert.equal(state.items.length, 2);

  // Second UNDO: reverts Edit A (h1), matches agent's canvas items exactly.
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(getArtboardNode(state.items, "ab-1", "h1")?.content?.text, "Hello");
  assert.equal(getArtboardNode(state.items, "ab-1", "b")?.style.foreground, "blue");
  assert.equal(state.items.length, 2);
  assert.equal(stableSerialize(state.items), stableSerialize(remoteItems));

  // REDO -> Edit A returns, agent's b.foreground stays.
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(getArtboardNode(state.items, "ab-1", "h1")?.content?.text, "A");
  assert.equal(getArtboardNode(state.items, "ab-1", "b")?.style.foreground, "blue");

  // REDO -> Edit B returns, both artboards stay.
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(getArtboardNode(state.items, "ab-1", "sub")?.content?.text, "B");
  assert.equal(state.items.length, 2);
});

proofCase("46. [P022-2/3/4/5] undo respects agent overwrite, agent delete, missing rebase, and redo side", () => {
  // 2. Edit the agent later overwrote stays at agent's value after UNDO.
  const s0: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase)];
  let sOver = createInitialReducerState(canvas(s0));
  sOver = canvasReducer(sOver, { type: "PUSH_HISTORY", description: "h1 green" });
  const savedGreen = patchArtboardNode(sOver.items, "ab-1", "h1", (n) => { n.style = { ...n.style, foreground: "green" }; });
  sOver = { ...sOver, items: savedGreen };
  const agentBlue = patchArtboardNode(
    patchArtboardNode(savedGreen, "ab-1", "h1", (n) => { n.style = { ...n.style, foreground: "blue" }; }),
    "ab-1",
    "a",
    (n) => { n.content = { text: "R" }; },
  );
  sOver = canvasReducer(sOver, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(agentBlue),
    rebase: { baseItems: savedGreen, remoteItems: agentBlue, baseComponents: [], remoteComponents: [] },
  });
  sOver = canvasReducer(sOver, { type: "UNDO" });
  assert.equal(getArtboardNode(sOver.items, "ab-1", "h1")?.style.foreground, "blue");
  assert.equal(getArtboardNode(sOver.items, "ab-1", "a")?.content?.text, "R");

  // 3. Item deleted by agent does not resurrect on UNDO.
  const withNote: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase), note("n-del", 0, 0)];
  let sDel = createInitialReducerState(canvas(withNote));
  sDel = canvasReducer(sDel, { type: "PUSH_HISTORY", description: "move note" });
  const movedNote: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase), note("n-del", 99, 0)];
  sDel = { ...sDel, items: movedNote };
  const noNote: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase)];
  sDel = canvasReducer(sDel, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(noNote),
    rebase: { baseItems: movedNote, remoteItems: noNote, baseComponents: [], remoteComponents: [] },
  });
  sDel = canvasReducer(sDel, { type: "UNDO" });
  assert.equal(sDel.items.length, 1);

  // 4. APPLY_REMOTE_STATE without rebase resets undo history.
  let sNoRebase = createInitialReducerState(canvas(s0));
  sNoRebase = canvasReducer(sNoRebase, { type: "PUSH_HISTORY", description: "edit" });
  sNoRebase = canvasReducer(sNoRebase, { type: "APPLY_REMOTE_STATE", state: canvas(s0) });
  assert.equal(canUndoState(sNoRebase), false);

  // 5. Redo side of history stack is rebased too.
  let sRedo = createInitialReducerState(canvas(s0));
  sRedo = canvasReducer(sRedo, { type: "PUSH_HISTORY", description: "Edit A" });
  sRedo = { ...sRedo, items: patchArtboardNode(sRedo.items, "ab-1", "h1", (n) => { n.content = { text: "A" }; }) };
  sRedo = canvasReducer(sRedo, { type: "UNDO" });
  assert.equal(canRedoState(sRedo), true);
  const agentB = patchArtboardNode(s0, "ab-1", "b", (n) => { n.style = { ...n.style, foreground: "purple" }; });
  sRedo = canvasReducer(sRedo, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(agentB),
    rebase: { baseItems: s0, remoteItems: agentB, baseComponents: [], remoteComponents: [] },
  });
  sRedo = canvasReducer(sRedo, { type: "REDO" });
  assert.equal(getArtboardNode(sRedo.items, "ab-1", "h1")?.content?.text, "A");
  assert.equal(getArtboardNode(sRedo.items, "ab-1", "b")?.style.foreground, "purple");
});

proofCase("47. [P022-6/7/8] snapshot selection sanitized, componentsBefore rebased, history stack immutable", () => {
  // 6. Snapshot selection cleaned when remote deletes the selected note.
  const baseItems: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase), note("n-sel")];
  let st = createInitialReducerState(canvas(baseItems));
  st = {
    ...st,
    selection: { ...st.selection, activeItemId: "n-sel", selectedItemIds: ["n-sel"] },
  };
  st = canvasReducer(st, { type: "PUSH_HISTORY", description: "selected note edit" });
  const remoteNoNote: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase)];
  st = canvasReducer(st, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(remoteNoNote),
    rebase: { baseItems, remoteItems: remoteNoNote, baseComponents: [], remoteComponents: [] },
  });
  assert.equal(st.history.entries[0]?.selectionBefore.activeItemId, null);
  assert.deepEqual(st.history.entries[0]?.selectionBefore.selectedItemIds, []);

  // 7 & 8. Components & immutability.
  const compA = { id: "c1", name: "Button", category: "ui", tree: frameNode("c1-root") } as unknown as ComponentMaster;
  const compB = { id: "c1", name: "Button v2", category: "ui", tree: frameNode("c1-root") } as unknown as ComponentMaster;
  let stack = createHistoryStack(50);
  stack = pushHistory(stack, "edit 1", baseItems, canvas(baseItems).selection, [compA]);
  const stackSnapshotBefore = stableSerialize(stack);

  const rebasedSame = rebaseHistoryStack(stack, {
    baseItems,
    remoteItems: baseItems,
    baseComponents: [compA],
    remoteComponents: [compA],
  });
  assert.deepEqual(rebasedSame.entries[0]?.componentsBefore, [compA]);
  assert.equal(rebasedSame.entries.length, stack.entries.length);
  assert.equal(rebasedSame.cursor, stack.cursor);
  assert.equal(rebasedSame.maxEntries, stack.maxEntries);

  const rebasedChanged = rebaseHistoryStack(stack, {
    baseItems,
    remoteItems: baseItems,
    baseComponents: [compA],
    remoteComponents: [compB],
  });
  assert.deepEqual(rebasedChanged.entries[0]?.componentsBefore, [compB]);
  assert.equal(stableSerialize(stack), stackSnapshotBefore, "rebaseHistoryStack must not mutate input stack");
});

proofCase("48. [P022-9/10] variantPreview, viewport, selection, and prompt survive agent writes", () => {
  const baseItems: CanvasItem[] = [artboardWithTree("ab-1", undoTreeBase)];
  let st = createInitialReducerState({
    ...canvas(baseItems),
    viewport: { pan: { x: 120, y: -40 }, zoom: 1.75 },
    selection: {
      selectedItemIds: ["ab-1"],
      activeItemId: "ab-1",
      selectedNodeId: "h1",
      selectedNodeIds: ["h1"],
    },
    prompt: {
      ...createEmptyCanvas().prompt,
      isOpen: true,
      splitRatio: 0.42,
      value: "draft prompt",
      isGenerating: true,
      agentSteps: ["Composing layout..."],
    },
  });
  st = canvasReducer(st, { type: "SET_VARIANT_PREVIEW", itemId: "ab-1", variants: [] });

  // Remote adds an unrelated note -> variantPreview, camera, selection, prompt all preserved.
  const remoteAddNote: CanvasItem[] = [...baseItems, note("n-agent")];
  const mergedAdd = mergeCanvasStates({
    base: canvas(baseItems),
    local: st,
    remote: canvas(remoteAddNote),
  });
  const afterUnrelated = canvasReducer(st, {
    type: "APPLY_REMOTE_STATE",
    state: mergedAdd.state,
    rebase: { baseItems, remoteItems: remoteAddNote, baseComponents: [], remoteComponents: [] },
  });
  assert.ok(afterUnrelated.variantPreview !== null);
  assert.deepEqual(afterUnrelated.viewport, { pan: { x: 120, y: -40 }, zoom: 1.75 });
  assert.equal(afterUnrelated.selection.selectedNodeId, "h1");
  assert.equal(afterUnrelated.prompt.value, "draft prompt");
  assert.equal(afterUnrelated.prompt.isOpen, true);
  assert.equal(afterUnrelated.prompt.splitRatio, 0.42);
  assert.equal(afterUnrelated.prompt.isGenerating, true);
  assert.deepEqual(afterUnrelated.prompt.agentSteps, ["Composing layout..."]);

  // Remote patches a node in that same artboard -> variantPreview cleared.
  const remotePatchAb = patchArtboardNode(baseItems, "ab-1", "h1", (n) => { n.content = { text: "Agent" }; });
  const afterPatched = canvasReducer(st, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(remotePatchAb),
    rebase: { baseItems, remoteItems: remotePatchAb, baseComponents: [], remoteComponents: [] },
  });
  assert.equal(afterPatched.variantPreview, null);

  // Remote removes the artboard -> variantPreview cleared and selection sanitized.
  const afterRemoved = canvasReducer(st, {
    type: "APPLY_REMOTE_STATE",
    state: canvas([]),
    rebase: { baseItems, remoteItems: [], baseComponents: [], remoteComponents: [] },
  });
  assert.equal(afterRemoved.variantPreview, null);
  assert.equal(afterRemoved.selection.activeItemId, null);
  assert.equal(afterRemoved.selection.selectedNodeId, null);
  assert.deepEqual(afterRemoved.selection.selectedNodeIds, []);

  // Without rebase -> variantPreview cleared.
  const afterNoRebase = canvasReducer(st, { type: "APPLY_REMOTE_STATE", state: canvas(remoteAddNote) });
  assert.equal(afterNoRebase.variantPreview, null);

  // Direct keepLocalViewState & sanitizeSelection edge cases.
  const localView = {
    ...canvas(baseItems),
    viewport: { pan: { x: 5, y: 6 }, zoom: 2 },
    selection: { selectedItemIds: ["ab-1"], activeItemId: "ab-1", selectedNodeId: "h1", selectedNodeIds: ["h1"] },
    prompt: { ...createEmptyCanvas().prompt, isOpen: !createEmptyCanvas().prompt.isOpen },
  };
  const kept = keepLocalViewState(canvas(remoteAddNote), localView);
  assert.deepEqual(kept.viewport, { pan: { x: 5, y: 6 }, zoom: 2 });
  assert.equal(kept.selection.selectedNodeId, "h1");
  assert.equal(kept.prompt.isOpen, localView.prompt.isOpen);
  assert.equal(kept.items.length, 2);

  // Primary node removed while another selected node survives -> primary promotes to survivor.
  const withoutH1: CanvasItem[] = [
    artboardWithTree(
      "ab-1",
      editTree(undoTreeBase, "hero", (n) => {
        n.children = n.children!.filter((c) => c.id !== "h1");
      }),
    ),
  ];
  const promoted = sanitizeSelection(
    { selectedItemIds: ["ab-1"], activeItemId: "ab-1", selectedNodeId: "h1", selectedNodeIds: ["h1", "sub"] },
    withoutH1,
  );
  assert.equal(promoted.activeItemId, "ab-1");
  assert.equal(promoted.selectedNodeId, "sub");
  assert.deepEqual(promoted.selectedNodeIds, ["sub"]);

  // Composite instance child id (`hero::title`) and root id survive sanitization.
  const compositeSel = sanitizeSelection(
    { selectedItemIds: ["ab-1"], activeItemId: "ab-1", selectedNodeId: "hero::title", selectedNodeIds: ["hero::title"] },
    baseItems,
  );
  assert.equal(compositeSel.selectedNodeId, "hero::title");

  const rootSel = sanitizeSelection(
    { selectedItemIds: ["ab-1"], activeItemId: "ab-1", selectedNodeId: "root", selectedNodeIds: ["root"] },
    baseItems,
  );
  assert.equal(rootSel.selectedNodeId, "root");
});

proofCase("49. [P022-11/12/13] gesture hold, inline-text wait, provider/reducer wiring, and master-edit guard", () => {
  // 11. Gesture hold with fake clock.
  let nowMs = 0;
  const hold = createGestureHold({ now: () => nowMs, maxHoldMs: 100 });
  assert.equal(hold.active(), false);
  assert.equal(hold.isDown(), false);

  hold.press();
  assert.equal(hold.active(), true);
  assert.equal(hold.isDown(), true);

  hold.hold();
  assert.equal(hold.isWaiting(), true);
  assert.equal(hold.release(), true);
  assert.equal(hold.release(), false);
  assert.equal(hold.isDown(), false);

  nowMs = 0;
  hold.press();
  nowMs = 90;
  hold.touch();
  nowMs = 150;
  assert.equal(hold.active(), true);
  nowMs = 300;
  assert.equal(hold.active(), false);
  assert.equal(hold.isDown(), true);
  hold.release();

  // Inline text edit waiting without pointer down.
  hold.hold();
  assert.equal(hold.isWaiting(), true);
  assert.equal(hold.consumeWaiting(), true);
  assert.equal(hold.consumeWaiting(), false);

  // 12. Wiring checks.
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const contextSrc = readFileSync(join(repoRoot, "lib/canvas/canvas-context.tsx"), "utf8");
  assert.match(contextSrc, /rebase:/);
  assert.match(contextSrc, /keepLocalViewState\(/);
  assert.match(contextSrc, /gestureHoldRef\.current\.active\(\)/);
  assert.match(contextSrc, /isContentEditable/);
  assert.match(contextSrc, /window\.clearTimeout\(heldApplyTimerRef\.current\)/);
  assert.match(contextSrc, /masterEditSession\) return false/);

  const reducerSrc = readFileSync(join(repoRoot, "lib/canvas/canvas-reducer.ts"), "utf8");
  assert.match(reducerSrc, /rebaseHistoryStack\(state\.history, action\.rebase\)/);

  // 13. Master edit guard returns the exact same state object.
  const sMaster = {
    ...createInitialReducerState(canvas([artboardWithTree("ab-1", undoTreeBase)])),
    masterEditSession: {
      masterId: "m",
      snapshotTree: undoTreeBase,
      historyBoundaryIndex: 0,
      dirty: false,
      returnTo: null,
    },
  };
  const afterMaster = canvasReducer(sMaster, {
    type: "APPLY_REMOTE_STATE",
    state: canvas([]),
  });
  assert.equal(afterMaster, sMaster);
});

proofCase("50. Concurrent replies at the message limit preserve the winning pick's round", () => {
  const message = (i: number): DirectionMessage => ({
    id: String(i), role: "agent", text: "Reply", createdAt: new Date(i * 1000).toISOString(),
  });
  const messages = Array.from({ length: MAX_DIRECTION_MESSAGES }, (_, i) => message(i));
  messages[0]!.options = [{ id: "B", label: "B", title: "Original", summary: "First round" }];
  const picked = { status: "picked", pickedOptionId: "B", pickedOptionMessageId: "0" } as const;
  for (const alreadyPicked of [true, false]) {
    const base: AgentDirection = {
      id: "billing", kind: "brainstorm", prompt: "Choose", messages,
      createdAt: messages[0]!.createdAt, updatedAt: messages.at(-1)!.createdAt,
      ...(alreadyPicked ? picked : { status: "options_ready" }),
    };
    const localReply = message(MAX_DIRECTION_MESSAGES);
    const remoteReply = message(MAX_DIRECTION_MESSAGES + 1);
    const local = { ...base, ...picked, updatedAt: localReply.createdAt,
      messages: trimDirectionMessages([...messages, localReply], picked.pickedOptionMessageId) };
    const remote = { ...base, updatedAt: remoteReply.createdAt,
      messages: trimDirectionMessages([...messages, remoteReply], base.pickedOptionMessageId) };
    const merged = mergeAgentDirections({ base: [base], local: [local], remote: [remote] }).directions![0]!;
    assert.equal(merged.messages?.length, MAX_DIRECTION_MESSAGES);
    assert.deepEqual(merged.messages?.slice(-2), [localReply, remoteReply]);
    assert.equal(resolvePickedBrainstormOption(merged)?.messageId, "0");
  }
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
