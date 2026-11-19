/**
 * Proof gate — undo history, local view state, and pointer gesture hold survive
 * remote agent writes (plan 022).
 *
 * Run: npm run proof:undo-own-ops
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import { getNodeTree, withUpdatedTree } from "../lib/canvas/canvas-item-conversion";
import {
  keepLocalViewState,
  mergeCanvasItems,
  mergeCanvasStates,
  sanitizeSelection,
} from "../lib/canvas/canvas-merge";
import {
  canvasReducer,
  canUndoState,
  createInitialReducerState,
  type CanvasReducerState,
} from "../lib/canvas/canvas-reducer";
import {
  findDesignNodeById,
  type ComponentMaster,
  type DesignNode,
} from "../lib/canvas/design-node";
import { createHistoryStack, pushHistory } from "../lib/canvas/history";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type NoteItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import {
  createGestureHold,
  shouldSurfaceHeldRemoteFailure,
} from "../lib/sync/gesture-hold";
import { rebaseHistoryStack } from "../lib/sync/history-rebase";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string): string {
  return readFileSync(join(root, relative), "utf8");
}

// ─── Fixtures & Helpers ─────────────────────────────────────────────────────

const frame = (id: string, children: DesignNode[] = [], style: Record<string, unknown> = {}) =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;

const text = (id: string, value: string, style: Record<string, unknown> = {}) =>
  ({ id, type: "text", name: id, style, content: { text: value } }) as DesignNode;

function makeBaseTree(): DesignNode {
  return frame("root", [
    frame("hero", [text("h1", "Hello", { color: "red" }), text("sub", "Sub")]),
    frame("list", [text("a", "A"), text("b", "B")]),
  ]);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeArtboard(
  id: string,
  pageTree: DesignNode = makeBaseTree(),
  overrides: Partial<ArtboardItem> = {},
): ArtboardItem {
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
    pageTree,
    compiledCode: "/* v1 */",
    ...overrides,
  };
}

function makeNote(id: string, overrides: Partial<NoteItem> = {}): NoteItem {
  return {
    id,
    kind: "note",
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text: "initial",
    color: "#FFFFFF",
    ...overrides,
  };
}

function makeComponent(id: string, name: string): ComponentMaster {
  return {
    id,
    name,
    category: "general",
    source: "user",
    tree: frame(`comp-${id}`, [text(`comp-text-${id}`, name)]),
    version: 1,
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  };
}

function node(item: CanvasItem | undefined, id: string): DesignNode | null {
  if (!item) return null;
  const tree = getNodeTree(item);
  if (!tree) return null;
  return findDesignNodeById(tree, id);
}

function editItemNode(
  items: CanvasItem[],
  itemId: string,
  nodeId: string,
  fn: (target: DesignNode) => void,
): CanvasItem[] {
  const next = clone(items);
  const idx = next.findIndex((item) => item.id === itemId);
  assert.ok(idx >= 0, `item "${itemId}" not found`);
  const tree = getNodeTree(next[idx]!);
  assert.ok(tree, `item "${itemId}" has no design tree`);
  const target = findDesignNodeById(tree, nodeId);
  assert.ok(target, `node "${nodeId}" not found in "${itemId}"`);
  fn(target);
  next[idx] = withUpdatedTree(next[idx]!, tree);
  return next;
}

function canvas(items: CanvasItem[]): UnifiedCanvasState {
  return { ...createEmptyCanvas(), items };
}

function recordEdit(
  state: CanvasReducerState,
  description: string,
  editedItems: CanvasItem[],
): CanvasReducerState {
  const pushed = canvasReducer(state, { type: "PUSH_HISTORY", description });
  return { ...pushed, items: editedItems };
}

function applyRemote(
  state: CanvasReducerState,
  baseItems: CanvasItem[],
  remoteItems: CanvasItem[],
  localItems: CanvasItem[] = state.items,
): CanvasReducerState {
  const base = canvas(baseItems);
  const local = canvas(localItems);
  const remote = canvas(remoteItems);
  const merged = mergeCanvasStates({ base, local, remote }).state;
  return canvasReducer(state, {
    type: "APPLY_REMOTE_STATE",
    state: merged,
    rebase: {
      baseItems: base.items,
      remoteItems: remote.items,
      baseComponents: base.components,
      remoteComponents: remote.components,
    },
  });
}

const cases: Array<[string, () => void]> = [];
function proofCase(name: string, fn: () => void) {
  cases.push([name, fn]);
}

// ─── Cases (1–13) ───────────────────────────────────────────────────────────

proofCase("1. undo and redo step through the designer's edits", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  let state = createInitialReducerState(canvas(s0));

  // Edit A: h1 text -> "A"
  const afterA = editItemNode(state.items, "ab-1", "h1", (n) => {
    n.content = { ...n.content, text: "A" };
  });
  state = recordEdit(state, "Edit A", afterA);

  // Edit B: sub text -> "B"
  const afterB = editItemNode(state.items, "ab-1", "sub", (n) => {
    n.content = { ...n.content, text: "B" };
  });
  state = recordEdit(state, "Edit B", afterB);

  // Agent changes b.style.color to "blue" and adds a second artboard
  const agentItems: CanvasItem[] = [
    ...editItemNode(s0, "ab-1", "b", (n) => {
      (n.style as Record<string, unknown>).color = "blue";
    }),
    makeArtboard("ab-2", frame("root-2", [text("t2", "Second")])),
  ];

  state = applyRemote(state, s0, agentItems);
  assert.equal(canUndoState(state), true);

  // First UNDO: reverts Edit B, keeps Edit A and agent's changes
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.length, 2);
  assert.equal(node(state.items[0], "sub")?.content?.text, "Sub");
  assert.equal(node(state.items[0], "h1")?.content?.text, "A");
  assert.equal((node(state.items[0], "b")?.style as Record<string, unknown>).color, "blue");

  // Second UNDO: reverts Edit A, matches agent's canvas items
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.length, 2);
  assert.equal(node(state.items[0], "h1")?.content?.text, "Hello");
  assert.equal((node(state.items[0], "b")?.style as Record<string, unknown>).color, "blue");
  assert.equal(stableSerialize(state.items), stableSerialize(agentItems));

  // First REDO: brings back Edit A with agent's change intact
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(node(state.items[0], "h1")?.content?.text, "A");
  assert.equal((node(state.items[0], "b")?.style as Record<string, unknown>).color, "blue");

  // Second REDO: brings back Edit B with both artboards intact
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(node(state.items[0], "sub")?.content?.text, "B");
  assert.equal(state.items.length, 2);
});

proofCase("2. an edit the agent later overwrote", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  let state = createInitialReducerState(canvas(s0));

  const withGreen = editItemNode(state.items, "ab-1", "h1", (n) => {
    (n.style as Record<string, unknown>).color = "green";
  });
  state = recordEdit(state, "Set green", withGreen);

  // Treat green as saved (`base` = withGreen)
  const baseItems = clone(withGreen);
  let agentItems = editItemNode(baseItems, "ab-1", "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  agentItems = editItemNode(agentItems, "ab-1", "a", (n) => {
    n.content = { ...n.content, text: "R" };
  });

  state = applyRemote(state, baseItems, agentItems, baseItems);
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal((node(state.items[0], "h1")?.style as Record<string, unknown>).color, "blue");
  assert.equal(node(state.items[0], "a")?.content?.text, "R");
});

proofCase("3. a deleted item does not come back", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1"), makeNote("note-1", { x: 10 })];
  let state = createInitialReducerState(canvas(s0));

  const movedNote: CanvasItem[] = [makeArtboard("ab-1"), makeNote("note-1", { x: 99 })];
  state = recordEdit(state, "Move note", movedNote);

  // Treat moved note as saved (`base`), then agent deletes the note
  const baseItems = clone(movedNote);
  const agentItems: CanvasItem[] = [makeArtboard("ab-1")];

  state = applyRemote(state, baseItems, agentItems, baseItems);
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0]?.id, "ab-1");
});

proofCase("4. no rebase information, no undo", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  let state = createInitialReducerState(canvas(s0));
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Edit" });
  assert.equal(canUndoState(state), true);

  state = canvasReducer(state, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(s0),
  });
  assert.equal(canUndoState(state), false);
});

proofCase("5. the redo side is carried too", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  let state = createInitialReducerState(canvas(s0));

  const afterA = editItemNode(state.items, "ab-1", "h1", (n) => {
    n.content = { ...n.content, text: "A" };
  });
  state = recordEdit(state, "Edit A", afterA);
  state = canvasReducer(state, { type: "UNDO" });

  const agentItems = editItemNode(s0, "ab-1", "b", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  state = applyRemote(state, s0, agentItems, s0);

  state = canvasReducer(state, { type: "REDO" });
  assert.equal(node(state.items[0], "h1")?.content?.text, "A");
  assert.equal((node(state.items[0], "b")?.style as Record<string, unknown>).color, "blue");
});

proofCase("6. snapshot selection is cleaned", () => {
  const noteId = "note-1";
  const s0: CanvasItem[] = [makeArtboard("ab-1"), makeNote(noteId)];
  let state = createInitialReducerState(canvas(s0));
  state = {
    ...state,
    selection: {
      ...state.selection,
      activeItemId: noteId,
      selectedItemIds: [noteId],
    },
  };
  state = recordEdit(state, "Edit note", [makeArtboard("ab-1"), makeNote(noteId, { x: 50 })]);

  const agentItems: CanvasItem[] = [makeArtboard("ab-1")];
  state = applyRemote(state, s0, agentItems);

  assert.equal(state.history.entries.length, 1);
  const entry = state.history.entries[0]!;
  assert.equal(entry.selectionBefore.activeItemId, null);
  assert.equal(entry.selectionBefore.selectedItemIds.includes(noteId), false);
});

proofCase("7. components", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  const compA = makeComponent("c-a", "Button A");
  const compB = makeComponent("c-b", "Button B");
  const compLocal = makeComponent("c-local", "Local Card");
  const emptySelection = createEmptyCanvas().selection;

  let stack = createHistoryStack(50);
  stack = pushHistory(stack, "e1", s0, emptySelection, [compLocal]);
  stack = pushHistory(stack, "e2", s0, emptySelection, []);

  // When remoteComponents differs from baseComponents, every entry takes remoteComponents
  const changed = rebaseHistoryStack(stack, {
    baseItems: s0,
    remoteItems: s0,
    baseComponents: [compA],
    remoteComponents: [compA, compB],
  });
  for (const entry of changed.entries) {
    assert.deepEqual(entry.componentsBefore, [compA, compB]);
  }

  // When remoteComponents equals baseComponents, every entry keeps its componentsBefore
  const unchanged = rebaseHistoryStack(stack, {
    baseItems: s0,
    remoteItems: s0,
    baseComponents: [compA],
    remoteComponents: [clone(compA)],
  });
  assert.deepEqual(unchanged.entries[0]?.componentsBefore, [compLocal]);
  assert.deepEqual(unchanged.entries[1]?.componentsBefore, []);
});

proofCase("8. shape and immutability", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  const emptySelection = createEmptyCanvas().selection;
  let stack = createHistoryStack(25);
  stack = pushHistory(stack, "e1", s0, emptySelection, []);
  stack = pushHistory(
    stack,
    "e2",
    editItemNode(s0, "ab-1", "h1", (n) => {
      n.content = { ...n.content, text: "Edited" };
    }),
    emptySelection,
    [],
  );

  const before = stableSerialize(stack);
  const agentItems = editItemNode(s0, "ab-1", "b", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const rebased = rebaseHistoryStack(stack, {
    baseItems: s0,
    remoteItems: agentItems,
    baseComponents: [],
    remoteComponents: [],
  });

  assert.equal(rebased.entries.length, stack.entries.length);
  assert.equal(rebased.cursor, stack.cursor);
  assert.equal(rebased.maxEntries, stack.maxEntries);
  assert.equal(stableSerialize(stack), before, "input HistoryStack must not be mutated");
});

proofCase("9. the variant comparison", () => {
  const abId = "ab-1";
  const s0: CanvasItem[] = [makeArtboard(abId)];
  const start = canvasReducer(createInitialReducerState(canvas(s0)), {
    type: "SET_VARIANT_PREVIEW",
    itemId: abId,
    variants: [],
  });
  assert.ok(start.variantPreview);

  // Remote adds a note (leaves ab-1 untouched) -> variantPreview kept
  const withNote: CanvasItem[] = [...s0, makeNote("note-1")];
  const kept = applyRemote(start, s0, withNote, s0);
  assert.notEqual(kept.variantPreview, null);

  // Remote patches a node in ab-1 -> variantPreview cleared
  const patchedAb = editItemNode(s0, abId, "h1", (n) => {
    n.content = { ...n.content, text: "Agent" };
  });
  const clearedByPatch = applyRemote(start, s0, patchedAb, s0);
  assert.equal(clearedByPatch.variantPreview, null);

  // Remote removes ab-1 -> variantPreview cleared
  const clearedByRemove = applyRemote(start, s0, [], s0);
  assert.equal(clearedByRemove.variantPreview, null);

  // Apply without rebase -> variantPreview cleared
  const clearedWithoutRebase = canvasReducer(start, {
    type: "APPLY_REMOTE_STATE",
    state: canvas(withNote),
  });
  assert.equal(clearedWithoutRebase.variantPreview, null);
});

proofCase("10. the designer's view is kept", () => {
  const abId = "ab-1";
  const ab = makeArtboard(abId);
  const local: UnifiedCanvasState = {
    ...canvas([ab]),
    viewport: { pan: { x: 5, y: 6 }, zoom: 2 },
    selection: {
      selectedItemIds: [abId],
      activeItemId: abId,
      selectedNodeId: "h1",
      selectedNodeIds: ["h1"],
    },
    prompt: { ...createEmptyCanvas().prompt, isOpen: true },
  };
  const next: UnifiedCanvasState = {
    ...canvas([ab, makeNote("note-1")]),
    viewport: { pan: { x: 999, y: 999 }, zoom: 0.5 },
    selection: {
      selectedItemIds: ["note-1"],
      activeItemId: null,
      selectedNodeId: null,
      selectedNodeIds: [],
    },
    prompt: { ...createEmptyCanvas().prompt, isOpen: false },
  };

  const kept = keepLocalViewState(next, local);
  assert.deepEqual(kept.viewport, { pan: { x: 5, y: 6 }, zoom: 2 });
  assert.deepEqual(kept.selection, local.selection);
  assert.equal(kept.prompt.isOpen, true);
  assert.equal(kept.items, next.items);

  // When next has no artboard: activeItemId/selectedNodeId null, selectedNodeIds []
  const noArtboard = keepLocalViewState(canvas([makeNote("note-1")]), local);
  assert.equal(noArtboard.selection.activeItemId, null);
  assert.equal(noArtboard.selection.selectedNodeId, null);
  assert.deepEqual(noArtboard.selection.selectedNodeIds, []);

  // When next has the artboard without h1: activeItemId stays, selectedNodeId becomes null
  const withoutH1 = makeArtboard(
    abId,
    frame("root", [
      frame("hero", [text("sub", "Sub")]),
      frame("list", [text("a", "A"), text("b", "B")]),
    ]),
  );
  const missingNode = keepLocalViewState(canvas([withoutH1]), local);
  assert.equal(missingNode.selection.activeItemId, abId);
  assert.equal(missingNode.selection.selectedNodeId, null);

  // Direct sanitizeSelection checks
  const promoted = sanitizeSelection(
    {
      selectedItemIds: [abId],
      activeItemId: abId,
      selectedNodeId: "h1",
      selectedNodeIds: ["h1", "sub"],
    },
    [withoutH1],
  );
  assert.equal(promoted.selectedNodeId, "sub");
  assert.deepEqual(promoted.selectedNodeIds, ["sub"]);

  const instanceSelection = {
    selectedItemIds: [abId],
    activeItemId: abId,
    selectedNodeId: "hero::title",
    selectedNodeIds: ["hero::title"],
  };
  assert.deepEqual(sanitizeSelection(instanceSelection, [ab]), instanceSelection);

  const rootSelection = {
    selectedItemIds: [abId],
    activeItemId: abId,
    selectedNodeId: "root",
    selectedNodeIds: ["root"],
  };
  assert.deepEqual(sanitizeSelection(rootSelection, [ab]), rootSelection);
});

proofCase("11. the gesture hold", () => {
  let clock = 0;
  const hold = createGestureHold({ now: () => clock, maxHoldMs: 100 });

  assert.equal(hold.active(), false);
  assert.equal(hold.isDown(), false);

  hold.press();
  assert.equal(hold.active(), true);
  assert.equal(hold.isDown(), true);

  hold.hold();
  assert.equal(hold.release(), true);
  assert.equal(hold.release(), false);
  assert.equal(hold.isDown(), false);

  clock = 0;
  hold.press();
  clock = 90;
  hold.touch();
  clock = 150;
  assert.equal(hold.active(), true);

  clock = 300;
  assert.equal(hold.active(), false);
  assert.equal(hold.isDown(), true);
});

proofCase("12. wiring", () => {
  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /rebase:/);
  assert.match(context, /keepLocalViewState\(/);
  assert.match(context, /gestureHoldRef\.current\.active\(\)/);
  assert.match(context, /window\.clearTimeout\(heldApplyTimerRef\.current\)/);

  const reducer = read("lib/canvas/canvas-reducer.ts");
  assert.match(reducer, /rebaseHistoryStack\(state\.history, action\.rebase\)/);
});

proofCase("13. master edit", () => {
  const s0: CanvasItem[] = [makeArtboard("ab-1")];
  const baseState = createInitialReducerState(canvas(s0));
  const inMasterEdit: CanvasReducerState = {
    ...baseState,
    masterEditSession: {
      masterId: "m",
      snapshotTree: makeBaseTree(),
      historyBoundaryIndex: 0,
      dirty: false,
      returnTo: null,
    },
  };
  const after = canvasReducer(inMasterEdit, {
    type: "APPLY_REMOTE_STATE",
    state: canvas([]),
    rebase: {
      baseItems: s0,
      remoteItems: [],
      baseComponents: [],
      remoteComponents: [],
    },
  });
  assert.equal(after, inMasterEdit);

  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /masterEditSession\) return false/);
});

proofCase("14. undo keeps locally-edited items that survived remote deletion", () => {
  const s0: CanvasItem[] = [
    makeArtboard("ab-1"),
    makeNote("note-a", { x: 10 }),
    makeNote("note-b", { x: 10 }),
  ];
  let state = createInitialReducerState(canvas(s0));

  // Designer makes two unsaved edits to note-a, then edits unrelated note-b.
  state = recordEdit(state, "Edit A1", [
    makeArtboard("ab-1"),
    makeNote("note-a", { x: 50 }),
    makeNote("note-b", { x: 10 }),
  ]);
  state = recordEdit(state, "Edit A2", [
    makeArtboard("ab-1"),
    makeNote("note-a", { x: 70 }),
    makeNote("note-b", { x: 10 }),
  ]);
  state = recordEdit(state, "Edit B", [
    makeArtboard("ab-1"),
    makeNote("note-a", { x: 70 }),
    makeNote("note-b", { x: 80 }),
  ]);

  // Agent deletes note-a from base (`s0`). Live merge keeps note-a (x: 70).
  const agentItems: CanvasItem[] = [makeArtboard("ab-1"), makeNote("note-b", { x: 10 })];
  const mergedLive = mergeCanvasStates({
    base: canvas(s0),
    local: canvas(state.items),
    remote: canvas(agentItems),
  }).state;
  assert.ok(mergedLive.items.some((i) => i.id === "note-a"), "live merge must keep locally edited note-a");

  // (a) With explicit liveItemIds (the exact path canvas-context.tsx sends).
  let withExplicit = canvasReducer(state, {
    type: "APPLY_REMOTE_STATE",
    state: mergedLive,
    rebase: {
      baseItems: s0,
      remoteItems: agentItems,
      baseComponents: [],
      remoteComponents: [],
      liveItemIds: mergedLive.items.map((i) => i.id),
    },
  });

  // First UNDO: reverts note-b edit AND keeps note-a (x: 70).
  withExplicit = canvasReducer(withExplicit, { type: "UNDO" });
  assert.equal((withExplicit.items.find((i) => i.id === "note-b") as NoteItem | undefined)?.x, 10);
  assert.equal((withExplicit.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 70);

  // Second UNDO: steps back note-a from 70 to 50 AND keeps note-a.
  withExplicit = canvasReducer(withExplicit, { type: "UNDO" });
  assert.equal((withExplicit.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 50);

  // Third UNDO: reverts all local edits to note-a -> matches agent's deletion.
  withExplicit = canvasReducer(withExplicit, { type: "UNDO" });
  assert.equal(withExplicit.items.some((i) => i.id === "note-a"), false);

  // REDO brings note-a (x: 50) back cleanly.
  withExplicit = canvasReducer(withExplicit, { type: "REDO" });
  assert.equal((withExplicit.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 50);

  // (b) Even when APPLY_REMOTE_STATE omits liveItemIds, the reducer derives them from action.state.items.
  let derived = applyRemote(state, s0, agentItems);
  derived = canvasReducer(derived, { type: "UNDO" });
  assert.equal((derived.items.find((i) => i.id === "note-b") as NoteItem | undefined)?.x, 10);
  assert.equal((derived.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 70);

  // (c) Direct rebaseHistoryStack without liveItemIds remains backward-compatible ("drop").
  const dropped = rebaseHistoryStack(state.history, {
    baseItems: s0,
    remoteItems: agentItems,
    baseComponents: [],
    remoteComponents: [],
  });
  for (const entry of dropped.entries) {
    assert.equal(entry.stateBefore.some((i) => i.id === "note-a"), false);
  }
});

proofCase("15. variant comparison stays open when compiledCode differs on untouched artboard", () => {
  const abA = makeArtboard("ab-a", makeBaseTree(), {
    siteId: "site-a",
    compiledCode: "<div>cached</div>",
  });
  const abB = makeArtboard("ab-b", frame("root-b", [text("b1", "Before")]), {
    siteId: "site-b",
    compiledCode: "<div>cached-b</div>",
  });
  const baseItems: CanvasItem[] = [abA, abB];

  const start = canvasReducer(createInitialReducerState(canvas(baseItems)), {
    type: "SET_VARIANT_PREVIEW",
    itemId: "ab-a",
    variants: [],
  });
  assert.ok(start.variantPreview);

  // Convex strips compiledCode to null; agent modifies only ab-b.
  const remoteItems: CanvasItem[] = [
    { ...clone(abA), compiledCode: null },
    {
      ...editItemNode([abB], "ab-b", "b1", (n) => {
        n.content = { ...n.content, text: "After" };
      })[0]!,
      compiledCode: null,
    } as ArtboardItem,
  ];

  const after = applyRemote(start, baseItems, remoteItems, baseItems);
  assert.ok(after.variantPreview, "variantPreview on untouched ab-a must stay open");
  assert.equal(after.variantPreview.itemId, "ab-a");

  // Also verify canvas-context stores stripped payload.state in lastSyncedStateRef.
  const context = read("lib/canvas/canvas-context.tsx");
  assert.match(context, /lastSyncedStateRef\.current\s*=\s*payload\.state/);
});

proofCase("16. rebaseHistoryStack perf and equivalence (50 entries x 600 nodes)", () => {
  const ARTBOARDS = 5;
  const NODES_PER_ARTBOARD = 120; // 1 root + 119 descendants = 120 nodes each -> 600 nodes total

  function buildLargeTree(prefix: string): DesignNode {
    const sections: DesignNode[] = [];
    // 10 sections x 11 children + 10 section frames + 1 root = 121 -> trim last section to hit 120.
    let count = 1; // root
    for (let s = 0; s < 10 && count < NODES_PER_ARTBOARD; s++) {
      const children: DesignNode[] = [];
      count += 1; // section frame
      for (let c = 0; c < 11 && count < NODES_PER_ARTBOARD; c++) {
        children.push(
          text(`${prefix}-s${s}-t${c}`, `Copy ${s}-${c}`, {
            fontSize: 16,
            color: "#222",
            padding: 8,
          }),
        );
        count += 1;
      }
      sections.push(frame(`${prefix}-s${s}`, children, { gap: 12, padding: 24 }));
    }
    return frame(`${prefix}-root`, sections, { display: "flex", flexDirection: "column" });
  }

  const baseItems: CanvasItem[] = [];
  for (let i = 0; i < ARTBOARDS; i++) {
    baseItems.push(
      makeArtboard(`ab-${i}`, buildLargeTree(`ab-${i}`), {
        siteId: `site-${i}`,
        name: `Screen ${i}`,
        compiledCode: null,
      }),
    );
  }

  // Build 50 history entries sharing untouched item references across consecutive steps.
  let currentItems = baseItems;
  let stack = createHistoryStack(50);
  const baseSelection = createEmptyCanvas().selection;
  for (let step = 0; step < 50; step++) {
    const targetIdx = step % ARTBOARDS;
    const targetId = `ab-${targetIdx}`;
    const nodeId = `${targetId}-s${step % 5}-t0`;
    const sel =
      step % 3 === 0
        ? {
            selectedItemIds: [targetId],
            activeItemId: targetId,
            selectedNodeId: nodeId,
            selectedNodeIds: [nodeId],
          }
        : baseSelection;
    stack = pushHistory(stack, `Edit ${step}`, currentItems, sel, []);
    // Mutate only the edited artboard; keep untouched artboard references identical.
    const editedTree = clone(getNodeTree(currentItems[targetIdx]!)!);
    const targetNode = findDesignNodeById(editedTree, nodeId)!;
    targetNode.content = { ...targetNode.content, text: `Designer step ${step}` };
    currentItems = currentItems.map((item, idx) =>
      idx === targetIdx ? withUpdatedTree(item, editedTree) : item,
    );
  }

  // Agent edits 2 nodes on 1 artboard (ab-2).
  let remoteItems = editItemNode(baseItems, "ab-2", "ab-2-s9-t0", (n) => {
    n.content = { ...n.content, text: "Agent updated headline" };
  });
  remoteItems = editItemNode(remoteItems, "ab-2", "ab-2-s8-t1", (n) => {
    (n.style as Record<string, unknown>).color = "#0055ff";
  });

  const liveItemIds = remoteItems.map((i) => i.id);
  const startedAt = performance.now();
  const rebased = rebaseHistoryStack(stack, {
    baseItems,
    remoteItems,
    baseComponents: [],
    remoteComponents: [],
    liveItemIds,
  });
  const elapsedMs = performance.now() - startedAt;
  assert.ok(
    elapsedMs < 150,
    `expected rebaseHistoryStack on 50 entries x 600 nodes to finish in < 150ms, took ${elapsedMs.toFixed(1)}ms`,
  );

  // Exact equivalence check against full mergeCanvasItems across all 50 entries.
  const keepSet = new Set(liveItemIds);
  for (let i = 0; i < stack.entries.length; i++) {
    const original = stack.entries[i]!;
    const expectedItems = mergeCanvasItems({
      base: baseItems,
      local: original.stateBefore,
      remote: remoteItems,
      whenRemoteDeletedLocalEdited: "drop",
      keepRemoteDeletedIds: keepSet,
    }).items;
    const expectedSelection = sanitizeSelection(original.selectionBefore, expectedItems);
    assert.equal(
      stableSerialize(rebased.entries[i]!.stateBefore),
      stableSerialize(expectedItems),
      `entry ${i} stateBefore diverged from mergeCanvasItems`,
    );
    assert.deepEqual(
      rebased.entries[i]!.selectionBefore,
      expectedSelection,
      `entry ${i} selectionBefore diverged`,
    );
  }

  // Fast 0-change exit returns the exact same stack object.
  const noOp = rebaseHistoryStack(stack, {
    baseItems,
    remoteItems: baseItems,
    baseComponents: [],
    remoteComponents: [],
  });
  assert.equal(noOp, stack);
});

proofCase("17. held remote updates surface external notice when post-hold apply fails", () => {
  assert.equal(
    shouldSurfaceHeldRemoteFailure({ stillNewer: true, applied: false, saveInFlight: false }),
    true,
  );
  assert.equal(
    shouldSurfaceHeldRemoteFailure({ stillNewer: true, applied: true, saveInFlight: false }),
    false,
  );
  assert.equal(
    shouldSurfaceHeldRemoteFailure({ stillNewer: true, applied: false, saveInFlight: true }),
    false,
  );
  assert.equal(
    shouldSurfaceHeldRemoteFailure({ stillNewer: false, applied: false, saveInFlight: false }),
    false,
  );
  assert.equal(
    shouldSurfaceHeldRemoteFailure({ stillNewer: false, applied: true, saveInFlight: false }),
    false,
  );

  // Verify canvas-context wires shouldSurfaceHeldRemoteFailure in all 3 deferred-apply sites:
  // flushConvexSave post-save check, applyHeldRemote, and the masterEditActive release effect.
  const context = read("lib/canvas/canvas-context.tsx");
  const matches = context.match(/shouldSurfaceHeldRemoteFailure\(/g) ?? [];
  assert.ok(
    matches.length >= 3,
    `expected at least 3 shouldSurfaceHeldRemoteFailure call sites in canvas-context.tsx, found ${matches.length}`,
  );
  assert.match(context, /const applyHeldRemote = useCallback\([\s\S]*?shouldSurfaceHeldRemoteFailure\([\s\S]*?setExternalUpdateVisible\(true\)/);
  assert.match(context, /if \(masterEditActive \|\| !hasInitialReconciledRef\.current\) return;[\s\S]*?shouldSurfaceHeldRemoteFailure\([\s\S]*?setExternalUpdateVisible\(true\)/);
});

proofCase("18. pre-save undo snapshots never resurrect a remotely-deleted item past base", () => {
  const s0: CanvasItem[] = [makeNote("note-a", { x: 10 })];
  let state = createInitialReducerState(canvas(s0));

  // Edit 1: 10 -> 50 (auto-saved as `base`)
  const savedBase: CanvasItem[] = [makeNote("note-a", { x: 50 })];
  state = recordEdit(state, "Move to 50", savedBase);

  // Edit 2: 50 -> 70 (unsaved)
  const unsaved: CanvasItem[] = [makeNote("note-a", { x: 70 })];
  state = recordEdit(state, "Move to 70", unsaved);

  // Agent deletes note-a from savedBase (`x: 50`). Live merge keeps unsaved `note-a@70`.
  const agentItems: CanvasItem[] = [];
  state = applyRemote(state, savedBase, agentItems);
  assert.equal((state.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 70);

  // Undo 1 crosses back to base -> note-a is dropped ([]).
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.length, 0);

  // Undo 2 goes to pre-save entry (note-a@10) -> must stay dropped ([]), NEVER resurrect!
  state = canvasReducer(state, { type: "UNDO" });
  assert.equal(state.items.length, 0);

  // Redo steps forward cleanly: Entry 0 -> [] (at base), Entry 1 -> note-a@70.
  state = canvasReducer(state, { type: "REDO" });
  assert.equal(state.items.length, 0);
  state = canvasReducer(state, { type: "REDO" });
  assert.equal((state.items.find((i) => i.id === "note-a") as NoteItem | undefined)?.x, 70);
});

proofCase("19. variant comparison closes when a same-siteId sibling artboard changes remotely", () => {
  const desktopBase = makeArtboard("ab-desktop", makeBaseTree(), {
    siteId: "site-shared",
    breakpoint: "desktop",
    compiledCode: null,
  });
  const mobileBase = makeArtboard("ab-mobile", makeBaseTree(), {
    siteId: "site-shared",
    breakpoint: "mobile",
    width: 390,
    compiledCode: null,
  });
  const baseItems: CanvasItem[] = [desktopBase, mobileBase];

  const start = canvasReducer(createInitialReducerState(canvas(baseItems)), {
    type: "SET_VARIANT_PREVIEW",
    itemId: "ab-mobile",
    variants: [],
  });
  assert.ok(start.variantPreview);

  // Agent adds a section to desktop only; mobile is untouched in remoteItems,
  // but site reconciliation updates ab-mobile and same-siteId desktop changed remotely.
  const desktopWithNewSection = editItemNode([desktopBase], "ab-desktop", "root", (n) => {
    n.children!.push(frame("pricing", [text("p1", "Pricing")]));
  })[0]!;
  const remoteItems: CanvasItem[] = [desktopWithNewSection, clone(mobileBase)];

  const after = applyRemote(start, baseItems, remoteItems, baseItems);
  assert.equal(
    after.variantPreview,
    null,
    "variantPreview on mobile must close when same-siteId desktop sibling changed remotely",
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
  console.log(`proof:undo-own-ops passed (${passed}/${cases.length})`);
  console.log("[proof:undo-own-ops] ok");
}

main();
