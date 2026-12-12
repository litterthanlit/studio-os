/**
 * Proof gate — PR 2 Wave A1: Canvas Performance (U-01) & Core Interaction Fixes
 * (B-08, U-05, U-06, U-08, B-18).
 *
 * Run: npx tsx scripts/canvas-interaction-fixes-proof.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canRedoState,
  canUndoState,
  canvasReducer,
  createInitialReducerState,
} from "../lib/canvas/canvas-reducer";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import { computeMemoizedPersistInputs } from "../lib/canvas/canvas-context";
import { decideConvexSaveAfterStateChange } from "../lib/canvas/canvas-save-policy";
import { isModalDialogOpen, planMultiSelectReorder } from "../app/canvas-v1/hooks/useCanvasKeyboard";
import {
  createEmptyCanvas,
  getEffectiveReferenceWeight,
  loadUnifiedCanvas,
  saveUnifiedCanvas,
  type ArtboardItem,
  type FrameItem,
  type NoteItem,
  type ReferenceItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import {
  findDesignNodeById,
  type ComponentMaster,
  type DesignNode,
} from "../lib/canvas/design-node";
import { Window } from "happy-dom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string): string {
  return readFileSync(join(root, relative), "utf8");
}

function makeArtboard(
  id: string,
  siteId: string,
  breakpoint: "desktop" | "mobile",
  children: DesignNode[],
): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: breakpoint === "desktop" ? 0 : 1600,
    y: 0,
    width: breakpoint === "desktop" ? 1440 : 390,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId,
    breakpoint,
    name: breakpoint === "desktop" ? "Desktop" : "Mobile",
    pageTree: {
      id: "root",
      type: "frame",
      name: "Root",
      style: {
        display: "flex",
        flexDirection: "column",
        width: breakpoint === "desktop" ? 1440 : 390,
        height: 900,
      },
      children,
    },
  };
}

function makeNote(id: string, x: number): NoteItem {
  return {
    id,
    kind: "note",
    x,
    y: 0,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text: id,
    color: "#FFFFFF",
  };
}

function persistHashOf(state: UnifiedCanvasState): string {
  return hashCanvasPersistState(computeMemoizedPersistInputs(state));
}

function testU01ZeroReserializationOnPanZoomSelection() {
  // The provider memoizes `hashCanvasPersistState(computeMemoizedPersistInputs(...))`.
  // Behavioral check of that pure pipeline: non-persisted slices never reach the hash,
  // persisted slices always do, and an unchanged hash never schedules a Convex save.
  // Not covered offline: the useMemo/useEffect dependency arrays in canvas-context.tsx
  // (they need a React render; manual check: pan/zoom with the network tab open).
  const base = createEmptyCanvas();
  const inputs = computeMemoizedPersistInputs(base);
  for (const key of ["viewport", "selection", "history"]) {
    assert.ok(!(key in inputs), `persist inputs must not carry ${key}`);
  }
  for (const key of ["isGenerating", "liveSections", "isOpen", "splitRatio"]) {
    assert.ok(!(key in inputs.prompt), `persist inputs must not carry prompt.${key}`);
  }

  const baseHash = persistHashOf(base);
  const panned: UnifiedCanvasState = {
    ...base,
    viewport: { pan: { x: 420, y: -180 }, zoom: 1.75 },
    selection: {
      activeItemId: "ab-1",
      selectedNodeId: "node-1",
      selectedNodeIds: ["node-1"],
      selectedItemIds: ["ab-1"],
    },
    prompt: {
      ...base.prompt,
      isGenerating: true,
      liveSections: [
        { id: "live-1", type: "frame", name: "Live", style: {}, children: [] },
      ],
    },
  };
  assert.equal(persistHashOf(panned), baseHash, "pan/zoom/selection/live sections must not change the hash");
  assert.equal(
    decideConvexSaveAfterStateChange({ source: "local", persistHash: persistHashOf(panned), lastSavedHash: baseHash }).schedule,
    false,
    "an unchanged persist hash must not schedule a Convex save",
  );

  const edited: UnifiedCanvasState = { ...panned, items: [makeNote("note-1", 0)] };
  assert.notEqual(persistHashOf(edited), baseHash, "an items change must change the hash");
  assert.notEqual(
    persistHashOf({ ...base, prompt: { ...base.prompt, value: "a landing page" } }),
    baseHash,
    "a prompt.value change must change the hash",
  );
  console.log("  ok  U-01: zero re-serialization on pan/zoom/selection");
}

function installLocalStorageShim(): () => void {
  const store = new Map<string, string>();
  const g = globalThis as { window?: unknown; localStorage?: unknown };
  const previous = { window: g.window, localStorage: g.localStorage };
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  g.window = { localStorage };
  g.localStorage = localStorage;
  return () => {
    g.window = previous.window;
    g.localStorage = previous.localStorage;
  };
}

function testB08EmptyCanvasPersistenceAndPagehideFlush() {
  // Behavioral: deleting the last item is a persisted change (new hash, schedules a save)
  // and an empty canvas round-trips through the local cache as empty.
  // Not covered offline: the hydration gate and the pagehide/visibilitychange listeners
  // live in CanvasProvider effects; they need a browser (manual check: delete every item,
  // close the tab within the debounce window, reopen).
  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("note-1", 0)],
  });
  const withItemHash = persistHashOf(state);
  state = canvasReducer(state, { type: "REMOVE_ITEM", itemId: "note-1" });
  assert.equal(state.items.length, 0);
  const emptyHash = persistHashOf(state);
  assert.notEqual(emptyHash, withItemHash, "deleting the last item must change the persist hash");
  assert.equal(
    decideConvexSaveAfterStateChange({ source: "local", persistHash: emptyHash, lastSavedHash: withItemHash }).schedule,
    true,
    "deleting the last item must schedule a Convex save",
  );

  const restore = installLocalStorageShim();
  try {
    saveUnifiedCanvas("proj-b08", { ...createEmptyCanvas(), items: [makeNote("note-1", 0)] });
    assert.equal(loadUnifiedCanvas("proj-b08").items.length, 1);
    saveUnifiedCanvas("proj-b08", { ...createEmptyCanvas(), items: [] });
    assert.equal(loadUnifiedCanvas("proj-b08").items.length, 0, "an empty canvas must load back empty");
  } finally {
    restore();
  }
  console.log("  ok  B-08: deleting all items persists (hash, save decision, local round-trip)");
}

function testU05SiteArtboardStructuralSync() {
  // Build desktop + mobile artboards sharing siteId "site-1", plus unrelated "site-2"
  const desktopSection: DesignNode = {
    id: "sec-hero",
    type: "frame",
    name: "Hero",
    style: { display: "flex", padding: { top: 80, right: 64, bottom: 80, left: 64 } },
    children: [
      {
        id: "hero-title",
        type: "text",
        name: "Title",
        content: { text: "Hello" },
        style: { fontSize: 56 },
      },
    ],
  };
  const mobileSection: DesignNode = {
    id: "sec-hero",
    type: "frame",
    name: "Hero",
    style: { display: "flex", padding: { top: 32, right: 16, bottom: 32, left: 16 } },
    children: [
      {
        id: "hero-title",
        type: "text",
        name: "Title",
        content: { text: "Hello" },
        style: { fontSize: 28 },
      },
    ],
  };
  const desktopBoxA: DesignNode = {
    id: "abs-a",
    type: "frame",
    name: "Box A",
    style: { position: "absolute", x: 100, y: 120, width: 200, height: 100, background: "#111111" },
  };
  const desktopBoxB: DesignNode = {
    id: "abs-b",
    type: "frame",
    name: "Box B",
    style: { position: "absolute", x: 340, y: 180, width: 160, height: 80, background: "#222222" },
  };
  const mobileBoxA: DesignNode = {
    id: "abs-a",
    type: "frame",
    name: "Box A",
    style: { position: "absolute", x: 16, y: 40, width: 120, height: 60, background: "#AA0000" },
  };
  const mobileBoxB: DesignNode = {
    id: "abs-b",
    type: "frame",
    name: "Box B",
    style: { position: "absolute", x: 150, y: 90, width: 140, height: 70, background: "#00AA00" },
  };

  const desktop = makeArtboard("ab-desktop", "site-1", "desktop", [
    desktopSection,
    desktopBoxA,
    desktopBoxB,
  ]);
  const mobile = makeArtboard("ab-mobile", "site-1", "mobile", [
    mobileSection,
    mobileBoxA,
    mobileBoxB,
  ]);
  const otherSite = makeArtboard("ab-other", "site-2", "desktop", [
    { id: "other-sec", type: "frame", name: "Other", style: {} },
  ]);

  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [desktop, mobile, otherSite],
    selection: {
      activeItemId: "ab-desktop",
      selectedNodeId: "sec-hero",
      selectedNodeIds: ["sec-hero"],
      selectedItemIds: [],
    },
  });

  const getBoard = (s: typeof state, id: string) =>
    s.items.find((i): i is ArtboardItem => i.kind === "artboard" && i.id === id)!;

  // 1. DUPLICATE_SECTION syncs across desktop & mobile, keeping identical new IDs + mobile overrides
  state = canvasReducer(state, {
    type: "DUPLICATE_SECTION",
    itemId: "ab-desktop",
    nodeId: "sec-hero",
  });
  const dAfterDup = getBoard(state, "ab-desktop").pageTree as DesignNode;
  const mAfterDup = getBoard(state, "ab-mobile").pageTree as DesignNode;
  const oAfterDup = getBoard(state, "ab-other").pageTree as DesignNode;

  assert.equal(dAfterDup.children?.length, 4, "desktop should have duplicated section");
  assert.equal(mAfterDup.children?.length, 4, "mobile should have duplicated section");
  assert.equal(oAfterDup.children?.length, 1, "other site artboard must remain untouched");

  const dDupNode = dAfterDup.children![1]!;
  const mDupNode = mAfterDup.children![1]!;
  assert.equal(mDupNode.id, dDupNode.id, "duplicated section ID must match across desktop & mobile");
  assert.equal(
    mDupNode.children?.[0]?.id,
    dDupNode.children?.[0]?.id,
    "duplicated descendant ID must match across desktop & mobile",
  );
  assert.equal(
    mDupNode.children?.[0]?.style.fontSize,
    28,
    "mobile duplicated section must preserve mobile responsive fontSize",
  );
  assert.equal(dDupNode.children?.[0]?.style.fontSize, 56);

  // 2. PASTE_DESIGN_NODES syncs across desktop & mobile with matching IDs and separate references
  const pastedNode: DesignNode = {
    id: "pasted-card",
    type: "frame",
    name: "Pasted Card",
    style: { display: "flex", gap: 12 },
    children: [],
  };
  state = canvasReducer(state, {
    type: "PASTE_DESIGN_NODES",
    itemId: "ab-desktop",
    nodes: [pastedNode],
    insertAfterId: "sec-hero",
  });
  const dAfterPaste = getBoard(state, "ab-desktop").pageTree as DesignNode;
  const mAfterPaste = getBoard(state, "ab-mobile").pageTree as DesignNode;
  const oAfterPaste = getBoard(state, "ab-other").pageTree as DesignNode;

  const dPasted = findDesignNodeById(dAfterPaste, "pasted-card");
  const mPasted = findDesignNodeById(mAfterPaste, "pasted-card");
  assert.ok(dPasted, "desktop must contain pasted node");
  assert.ok(mPasted, "mobile must contain pasted node");
  assert.notEqual(dPasted, mPasted, "sibling pasted node must be an independent clone");
  assert.equal(findDesignNodeById(oAfterPaste, "pasted-card"), null);

  // 3. GROUP_NODES syncs across desktop & mobile with matching groupId + preserved mobile styles/coords
  state = {
    ...state,
    selection: {
      ...state.selection,
      activeItemId: "ab-desktop",
      selectedNodeId: "abs-a",
      selectedNodeIds: ["abs-a", "abs-b"],
    },
  };
  state = canvasReducer(state, {
    type: "GROUP_NODES",
    itemId: "ab-desktop",
  });
  const groupId = state.selection.selectedNodeId!;
  assert.ok(groupId, "GROUP_NODES must select the created group");

  const dAfterGroup = getBoard(state, "ab-desktop").pageTree as DesignNode;
  const mAfterGroup = getBoard(state, "ab-mobile").pageTree as DesignNode;
  const dGroup = findDesignNodeById(dAfterGroup, groupId);
  const mGroup = findDesignNodeById(mAfterGroup, groupId);
  assert.ok(dGroup?.isGroup, "desktop must have the new group");
  assert.ok(mGroup?.isGroup, "mobile must have the new group with the SAME groupId");
  assert.equal(dGroup.style.x, 100);
  assert.equal(mGroup.style.x, 16, "mobile group must compute bounds from mobile coordinates");
  assert.equal(mGroup.style.y, 40);
  const mGroupedA = mGroup.children?.find((c) => c.id === "abs-a");
  assert.equal(
    mGroupedA?.style.background,
    "#AA0000",
    "mobile grouped child must preserve mobile background override",
  );
  assert.equal(mGroupedA?.style.x, 0);
  assert.equal(mGroupedA?.style.y, 0);

  // 4. UNGROUP_NODES syncs across desktop & mobile, restoring each breakpoint's own coordinates & styles
  state = canvasReducer(state, {
    type: "UNGROUP_NODES",
    itemId: "ab-desktop",
    nodeId: groupId,
  });
  const dAfterUngroup = getBoard(state, "ab-desktop").pageTree as DesignNode;
  const mAfterUngroup = getBoard(state, "ab-mobile").pageTree as DesignNode;
  assert.equal(findDesignNodeById(dAfterUngroup, groupId), null);
  assert.equal(findDesignNodeById(mAfterUngroup, groupId), null);

  const dUngroupedA = findDesignNodeById(dAfterUngroup, "abs-a");
  const mUngroupedA = findDesignNodeById(mAfterUngroup, "abs-a");
  const mUngroupedB = findDesignNodeById(mAfterUngroup, "abs-b");
  assert.equal(dUngroupedA?.style.x, 100);
  assert.equal(mUngroupedA?.style.x, 16, "mobile ungrouped child must restore mobile x");
  assert.equal(mUngroupedA?.style.y, 40, "mobile ungrouped child must restore mobile y");
  assert.equal(mUngroupedA?.style.background, "#AA0000");
  assert.equal(mUngroupedB?.style.x, 150);
  assert.equal(mUngroupedB?.style.y, 90);
  assert.equal(mUngroupedB?.style.background, "#00AA00");

  console.log("  ok  U-05: duplicate, paste, group, ungroup sync across desktop & mobile artboards");
}

function testU06SingleUndoForMultiSelectReorderAndMultiDuplicate() {
  const kb = read("app/canvas-v1/hooks/useCanvasKeyboard.ts");

  // 1. Source check: multi-duplicate pushes history ONCE before loop (never inside loop).
  const dupMatch = kb.match(
    /\/\/ Cmd\+D — Duplicate[\s\S]*?return;\s*\}/,
  );
  assert.ok(dupMatch, "Cmd+D handler must exist");
  const dupLoopIdx = dupMatch[0].indexOf("for (const itemId of state.selection.selectedItemIds)");
  const dupPushIdx = dupMatch[0].indexOf('type: "PUSH_HISTORY"');
  assert.ok(dupLoopIdx > 0 && dupPushIdx > 0, "Cmd+D must push history and iterate selected items");
  assert.ok(dupPushIdx < dupLoopIdx, "U-06: PUSH_HISTORY must happen BEFORE the duplicate loop");
  assert.doesNotMatch(
    dupMatch[0].slice(dupLoopIdx),
    /PUSH_HISTORY/,
    "U-06: PUSH_HISTORY must NOT be dispatched inside the duplicate loop",
  );

  // 2. Behavioral: the multi-select move planner returns no plan when nothing would move,
  // so the hook pushes no history entry; otherwise it plans moves applied under one entry.
  const planBoard = makeArtboard("ab-plan", "site-plan", "desktop", [
    { id: "p1", type: "frame", name: "P1", style: {} },
    { id: "p2", type: "frame", name: "P2", style: {} },
    { id: "p3", type: "frame", name: "P3", style: {} },
  ]);
  assert.equal(
    planMultiSelectReorder(planBoard, ["p2", "p3"], { isForward: true, isExtreme: true }),
    null,
    "U-06: bring-to-front on nodes already at the front must plan nothing",
  );
  assert.deepEqual(
    planMultiSelectReorder(planBoard, ["p1", "p2"], { isForward: true, isExtreme: false }),
    { parentNodeId: undefined, moves: [{ nodeId: "p2", newIndex: 2 }, { nodeId: "p1", newIndex: 1 }] },
  );

  // 3. Behavioral reducer test: batched reorder with skipHistory creates ONE undo entry.
  const board = makeArtboard("ab-1", "site-1", "desktop", [
    { id: "n1", type: "frame", name: "N1", style: {} },
    { id: "n2", type: "frame", name: "N2", style: {} },
    { id: "n3", type: "frame", name: "N3", style: {} },
    { id: "n4", type: "frame", name: "N4", style: {} },
  ]);
  let s = createInitialReducerState({ ...createEmptyCanvas(), items: [board] });
  const initialCursor = s.history.cursor;
  s = canvasReducer(s, { type: "PUSH_HISTORY", description: "Reordered elements" });
  s = canvasReducer(s, { type: "REORDER_NODE", itemId: "ab-1", nodeId: "n3", newIndex: 3, skipHistory: true });
  s = canvasReducer(s, { type: "REORDER_NODE", itemId: "ab-1", nodeId: "n2", newIndex: 2, skipHistory: true });
  assert.equal(s.history.cursor, initialCursor + 1, "batched reorder must add exactly 1 history entry");
  const movedIds = ((s.items[0] as ArtboardItem).pageTree as DesignNode).children!.map((c) => c.id);
  assert.deepEqual(movedIds, ["n1", "n4", "n2", "n3"]);
  s = canvasReducer(s, { type: "UNDO" });
  const undoneIds = ((s.items[0] as ArtboardItem).pageTree as DesignNode).children!.map((c) => c.id);
  assert.deepEqual(undoneIds, ["n1", "n2", "n3", "n4"], "single UNDO must restore original order");

  // 4. Behavioral reducer test: batched duplicate creates ONE undo entry.
  let sd = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("note-1", 0), makeNote("note-2", 250)],
  });
  sd = canvasReducer(sd, { type: "PUSH_HISTORY", description: "Duplicated items" });
  sd = canvasReducer(sd, { type: "DUPLICATE_ITEM", itemId: "note-1" });
  sd = canvasReducer(sd, { type: "DUPLICATE_ITEM", itemId: "note-2" });
  assert.equal(sd.items.length, 4);
  assert.equal(sd.history.cursor, 0, "batched multi-duplicate must add exactly 1 history entry");
  sd = canvasReducer(sd, { type: "UNDO" });
  assert.equal(sd.items.length, 2, "single UNDO must remove all duplicated items");

  console.log("  ok  U-06: single undo entry for multi-select reorder & multi-duplicate");
}

function makeScreen(id: string, name: string, children: DesignNode[]): ArtboardItem {
  return { ...makeArtboard(id, "site-app", "desktop", children), name, screenRole: name.toLowerCase() };
}

const boardTree = (s: { items: UnifiedCanvasState["items"] }, id: string) =>
  (s.items.find((i): i is ArtboardItem => i.kind === "artboard" && i.id === id)!.pageTree as DesignNode);

const childIds = (tree: DesignNode) => (tree.children ?? []).map((c) => c.id);

function testScreenSetStructuralEditsStayOnOneScreen() {
  // Multi-screen generation gives every screen the same siteId (lib/engine/steps/persist.ts).
  const home = makeScreen("ab-home", "Home", [{ id: "home-hero", type: "frame", name: "Hero", style: {} }]);
  const settings = makeScreen("ab-settings", "Settings", [{ id: "settings-form", type: "frame", name: "Form", style: {} }]);
  const profile = makeScreen("ab-profile", "Profile", [{ id: "profile-card", type: "frame", name: "Card", style: {} }]);
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [home, settings, profile] });

  state = canvasReducer(state, {
    type: "PASTE_DESIGN_NODES",
    itemId: "ab-home",
    nodes: [{ id: "pasted-banner", type: "frame", name: "Banner", style: {} }],
    insertAfterId: "home-hero",
  });
  assert.deepEqual(childIds(boardTree(state, "ab-home")), ["home-hero", "pasted-banner"]);
  assert.deepEqual(childIds(boardTree(state, "ab-settings")), ["settings-form"], "paste must not leak into Settings");
  assert.deepEqual(childIds(boardTree(state, "ab-profile")), ["profile-card"], "paste must not leak into Profile");

  state = canvasReducer(state, {
    type: "INSERT_SECTION",
    itemId: "ab-home",
    section: { id: "inserted-footer", type: "frame", name: "Footer", style: {} },
  });
  assert.deepEqual(childIds(boardTree(state, "ab-home")), ["home-hero", "pasted-banner", "inserted-footer"]);
  assert.deepEqual(childIds(boardTree(state, "ab-settings")), ["settings-form"], "insert must not leak into Settings");

  // Same rule without screen roles: two desktop boards on one site are a screen set.
  const a = makeArtboard("ab-a", "site-dup", "desktop", [{ id: "a-1", type: "frame", name: "A", style: {} }]);
  const b = makeArtboard("ab-b", "site-dup", "desktop", [{ id: "b-1", type: "frame", name: "B", style: {} }]);
  let dup = createInitialReducerState({ ...createEmptyCanvas(), items: [a, b] });
  dup = canvasReducer(dup, {
    type: "PASTE_DESIGN_NODES",
    itemId: "ab-a",
    nodes: [{ id: "pasted-x", type: "frame", name: "X", style: {} }],
    insertAfterId: "a-1",
  });
  assert.deepEqual(childIds(boardTree(dup, "ab-b")), ["b-1"], "paste must not leak between same-breakpoint boards");
  console.log("  ok  screen sets: paste and insert stay on the edited screen");
}

function testScreenSetDeleteAndDuplicateSectionStayOnOneScreen() {
  // Generated screens can share node ids (a common nav). Section edits on one screen
  // must not reach the same id on the other screens of the set.
  const nav = (): DesignNode => ({ id: "nav", type: "frame", name: "Nav", style: {} });
  const home = makeScreen("ab-home", "Home", [nav(), { id: "home-hero", type: "frame", name: "Hero", style: {} }]);
  const settings = makeScreen("ab-settings", "Settings", [nav(), { id: "settings-form", type: "frame", name: "Form", style: {} }]);
  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [home, settings],
    selection: { activeItemId: "ab-home", selectedNodeId: "nav", selectedNodeIds: ["nav"], selectedItemIds: [] },
  });

  state = canvasReducer(state, { type: "DUPLICATE_SECTION", itemId: "ab-home", nodeId: "nav" });
  assert.equal(boardTree(state, "ab-home").children?.length, 3, "Home gets the duplicated nav");
  assert.deepEqual(childIds(boardTree(state, "ab-settings")), ["nav", "settings-form"], "duplicate must not leak into Settings");

  state = canvasReducer(state, { type: "DELETE_SECTION", itemId: "ab-home", nodeId: "nav" });
  assert.ok(!childIds(boardTree(state, "ab-home")).includes("nav"), "Home loses its nav");
  assert.deepEqual(childIds(boardTree(state, "ab-settings")), ["nav", "settings-form"], "delete must not leak into Settings");
  console.log("  ok  screen sets: delete and duplicate section stay on the edited screen");
}

function testDuplicatedArtboardDoesNotBreakResponsivePair() {
  const desktop = makeArtboard("ab-d", "site-pair", "desktop", [{ id: "hero", type: "frame", name: "Hero", style: {} }]);
  const mobile = makeArtboard("ab-m", "site-pair", "mobile", [{ id: "hero", type: "frame", name: "Hero", style: {} }]);
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [desktop, mobile] });

  state = canvasReducer(state, { type: "DUPLICATE_ITEM", itemId: "ab-d" });
  const copy = state.items.find(
    (i): i is ArtboardItem => i.kind === "artboard" && i.id !== "ab-d" && i.id !== "ab-m"
  );
  assert.ok(copy, "DUPLICATE_ITEM adds an artboard copy");
  assert.notEqual(copy.siteId, "site-pair", "the copy is a standalone page with its own siteId");

  state = canvasReducer(state, {
    type: "INSERT_SECTION",
    itemId: "ab-d",
    section: { id: "inserted-cta", type: "frame", name: "CTA", style: {} },
  });
  assert.deepEqual(childIds(boardTree(state, "ab-d")), ["hero", "inserted-cta"]);
  assert.deepEqual(childIds(boardTree(state, "ab-m")), ["hero", "inserted-cta"], "the real pair must keep syncing");
  assert.deepEqual(childIds(boardTree(state, copy.id)), ["hero"], "the copy must not receive the edit");
  console.log("  ok  DUPLICATE_ITEM: an artboard copy leaves its desktop/mobile pair syncing");
}

async function testReferenceCardWeightSelectionAndUndo() {
  const ref = (confidence?: "high" | "low"): ReferenceItem => ({
    id: "ref-1",
    kind: "reference",
    x: 0,
    y: 0,
    width: 200,
    height: 150,
    zIndex: 1,
    locked: false,
    imageUrl: "data:image/png;base64,",
    ...(confidence
      ? {
          compositionAnalysis: {
            referenceType: "poster",
            referenceConfidence: confidence,
            era: "contemporary",
            analyzedAt: "2026-11-23T00:00:00.000Z",
          } as ReferenceItem["compositionAnalysis"],
        }
      : {}),
  });
  const React = await import("react");
  const { act, createElement } = React;
  const { createRoot } = await import("react-dom/client");
  const { CanvasStoreProvider } = await import("../lib/canvas/canvas-store");
  const { CanvasReference } = await import("../app/canvas-v1/components/CanvasReference");
  const { createStarterCanvasProject } = await import("../lib/canvas/starter-canvas");
  const starter = createStarterCanvasProject().canvasState.items.find(
    (item): item is ReferenceItem => item.kind === "reference" && !!item.isStyleRef,
  );
  assert.ok(starter, "the starter canvas includes a style reference");
  assert.doesNotMatch(decodeURIComponent(starter.imageUrl), /STYLE REF/, "the artwork must not repeat the style badge");
  const host = document.createElement("div");
  host.className = "editor-shell";
  document.body.appendChild(host);
  const root = createRoot(host);
  const options = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  const key = (key: string) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  });
  let state = createInitialReducerState(createEmptyCanvas());
  let drags = 0;
  const dispatch = (action: Parameters<typeof canvasReducer>[1]) => {
    state = canvasReducer(state, action);
  };
  for (const item of [ref(), ref("low"), ref("high"), { ...ref(), weight: "muted" as const }, starter]) {
    const initial = getEffectiveReferenceWeight(item);
    state = createInitialReducerState({ ...createEmptyCanvas(), items: [item] });
    await act(async () => {
      root.render(createElement(
        CanvasStoreProvider,
        { state, dispatch },
        createElement(CanvasReference, { item, onPointerDown: () => { drags += 1; } }),
      ));
    });
    if (item.isStyleRef) {
      assert.match(host.textContent, /Style/);
      assert.doesNotMatch(host.querySelector(".canvas-reference")!.textContent, /Style/, "the badge sits outside the image");
    }
    const button = host.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    const open = () => act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      button.click();
    });
    await open();
    assert.equal(drags, 0, "opening a menu must not start a drag");
    assert.deepEqual(options().map((option) => option.textContent), ["Default", "Primary", "Muted"]);
    const selected = options().find((option) => option.getAttribute("aria-checked") === "true");
    assert.equal(selected?.textContent?.toLowerCase(), initial);
    assert.ok(selected === document.activeElement, "opening focuses the effective weight");
    await key("ArrowDown");
    assert.ok(selected !== document.activeElement);
    await key("Escape");
    assert.equal(options().length, 0);
    assert.ok(button === document.activeElement, "Escape returns focus to the trigger");
    assert.equal(state.history.entries.length, 0, "opening and dismissing must not change weight");

    for (const choice of ["default", "primary", "muted"] as const) {
      await open();
      await act(async () => {
        const option = options().find((option) => option.textContent?.toLowerCase() === choice)!;
        option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        option.click();
      });
      assert.equal(drags, 0, "choosing a weight must not start a drag");
      assert.equal(options().length, 0);
      assert.equal(getEffectiveReferenceWeight(state.items[0] as ReferenceItem), choice, `${initial} → ${choice}`);
      assert.equal(canUndoState(state), initial !== choice, "only an actual change pushes history");
      if (choice === "default" && !item.compositionAnalysis) {
        assert.equal((state.items[0] as ReferenceItem).weight, undefined, "plain references clear redundant defaults");
      }
      if (choice !== initial) {
        dispatch({ type: "UNDO" });
        assert.equal((state.items[0] as ReferenceItem).weight, item.weight, "one undo restores the previous weight");
        assert.equal(canUndoState(state), false);
      }
    }
  }
  await act(async () => { root.unmount(); });
  host.remove();
  console.log("  ok  reference card: explicit choices override automatic weights and undo in one step");
}

function testModalDialogBlocksCanvasKeysSpacePanAndPaste() {
  const docWith = (selectors: string[]) => ({ querySelector: (q: string) => (selectors.includes(q) ? ({} as Element) : null) });
  assert.equal(isModalDialogOpen(docWith(['[role="dialog"][aria-modal="true"]'])), true, "aria-modal dialog counts");
  assert.equal(isModalDialogOpen(docWith([])), false, "no dialog");
  // Each window-level canvas input checks the guard before acting.
  const keyboard = read("app/canvas-v1/hooks/useCanvasKeyboard.ts");
  assert.match(keyboard, /if \(isModalDialogOpen\(document\)\)/, "shortcuts");
  const gestures = read("app/canvas-v1/hooks/useCanvasGestures.ts");
  assert.match(gestures, /e\.code === "Space"[\s\S]{0,400}isModalDialogOpen\(document\)\) return;[\s\S]{0,40}e\.preventDefault\(\);[\s\S]{0,20}spaceHeldRef\.current = true/, "Space-to-pan returns before arming the pan");
  const view = read("app/canvas-v1/components/UnifiedCanvasView.tsx");
  assert.match(view, /const handlePaste = async[\s\S]{0,400}isModalDialogOpen\(document\)\) return;[\s\S]{0,120}getData\("text\/plain"\)/, "native paste returns before reading the clipboard");
  console.log("  ok  aria-modal dialog: shortcuts, Space-to-pan and paste stay off the canvas");
}

function testResponsivePairPasteSyncsAndSkipsMissingAnchor() {
  const desktop = makeArtboard("ab-d", "site-pair", "desktop", [
    { id: "hero", type: "frame", name: "Hero", style: {} },
    { id: "features", type: "frame", name: "Features", style: {} },
  ]);
  const mobile = makeArtboard("ab-m", "site-pair", "mobile", [
    { id: "hero", type: "frame", name: "Hero", style: {} },
    { id: "features", type: "frame", name: "Features", style: {} },
  ]);
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [desktop, mobile] });
  state = canvasReducer(state, {
    type: "PASTE_DESIGN_NODES",
    itemId: "ab-d",
    nodes: [{ id: "pasted-1", type: "frame", name: "P", style: {} }],
    insertAfterId: "hero",
  });
  assert.deepEqual(childIds(boardTree(state, "ab-d")), ["hero", "pasted-1", "features"]);
  assert.deepEqual(childIds(boardTree(state, "ab-m")), ["hero", "pasted-1", "features"], "mobile counterpart must still sync");

  // Anchor exists only on desktop: the mobile counterpart is skipped, not appended to.
  const d2 = makeArtboard("ab-d2", "site-pair2", "desktop", [
    { id: "hero", type: "frame", name: "Hero", style: {} },
    { id: "desktop-only", type: "frame", name: "Desktop only", style: {} },
  ]);
  const m2 = makeArtboard("ab-m2", "site-pair2", "mobile", [{ id: "hero", type: "frame", name: "Hero", style: {} }]);
  let s2 = createInitialReducerState({ ...createEmptyCanvas(), items: [d2, m2] });
  s2 = canvasReducer(s2, {
    type: "PASTE_DESIGN_NODES",
    itemId: "ab-d2",
    nodes: [{ id: "pasted-2", type: "frame", name: "P", style: {} }],
    insertAfterId: "desktop-only",
  });
  assert.deepEqual(childIds(boardTree(s2, "ab-d2")), ["hero", "desktop-only", "pasted-2"]);
  assert.deepEqual(childIds(boardTree(s2, "ab-m2")), ["hero"], "missing anchor must skip the counterpart");
  console.log("  ok  responsive pair: paste syncs; counterpart without the anchor is skipped");
}

function testGroupSkipsCounterpartWhereSelectionIsInvalid() {
  const abs = (id: string, x: number, y: number, extra: Partial<DesignNode["style"]> = {}): DesignNode => ({
    id,
    type: "frame",
    name: id,
    style: { position: "absolute", x, y, width: 200, height: 100, ...extra },
  });
  const selection = {
    activeItemId: "ab-d",
    selectedNodeId: "box-a",
    selectedNodeIds: ["box-a", "box-b"],
    selectedItemIds: [],
  };

  // 1. Mobile nodes use fill/hug sizes: no measurable bounds there.
  const desktop = makeArtboard("ab-d", "site-g", "desktop", [abs("box-a", 100, 100), abs("box-b", 400, 200)]);
  const mobileFill = makeArtboard("ab-m", "site-g", "mobile", [
    abs("box-a", 0, 0, { width: "fill", height: "hug" }),
    abs("box-b", 0, 0, { width: "fill", height: "hug" }),
  ]);
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [desktop, mobileFill], selection });
  state = canvasReducer(state, { type: "GROUP_NODES", itemId: "ab-d" });
  const groupId = state.selection.selectedNodeId!;
  assert.ok(findDesignNodeById(boardTree(state, "ab-d"), groupId)?.isGroup, "desktop must be grouped");
  assert.equal(findDesignNodeById(boardTree(state, "ab-m"), groupId), null, "mobile without bounds must be skipped");
  assert.deepEqual(childIds(boardTree(state, "ab-m")), ["box-a", "box-b"]);

  // 2. Mobile nests box-b under another frame: not direct children of the same parent.
  const mobileNested = makeArtboard("ab-m", "site-g", "mobile", [
    abs("box-a", 10, 10),
    { id: "wrapper", type: "frame", name: "Wrapper", style: {}, children: [abs("box-b", 20, 20)] },
  ]);
  let s2 = createInitialReducerState({ ...createEmptyCanvas(), items: [desktop, mobileNested], selection });
  s2 = canvasReducer(s2, { type: "GROUP_NODES", itemId: "ab-d" });
  const mTree = boardTree(s2, "ab-m");
  assert.equal(findDesignNodeById(mTree, s2.selection.selectedNodeId!), null, "mobile with a nested node must be skipped");
  let boxBCount = 0;
  const walk = (n: DesignNode) => {
    if (n.id === "box-b") boxBCount++;
    n.children?.forEach(walk);
  };
  walk(mTree);
  assert.equal(boxBCount, 1, "grouping must not duplicate box-b on mobile");
  console.log("  ok  GROUP_NODES: counterpart skipped where the selection is invalid");
}

function testKeyboardReorderOnFrameItemPushesNoHistory() {
  const frame: FrameItem = {
    id: "frame-1",
    kind: "frame",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    zIndex: 1,
    locked: false,
    name: "Frame",
    style: { display: "flex" },
    children: [
      { id: "f1", type: "frame", name: "F1", style: {} },
      { id: "f2", type: "frame", name: "F2", style: {} },
      { id: "f3", type: "frame", name: "F3", style: {} },
    ],
  };
  // REORDER_NODE only reorders artboard trees, so the planner must return no plan for
  // a frame item; the hook then dispatches neither PUSH_HISTORY nor REORDER_NODE.
  assert.equal(
    planMultiSelectReorder(frame, ["f1", "f2"], { isForward: true, isExtreme: false }),
    null,
    "multi-select reorder on a frame item must plan nothing",
  );
  let state = createInitialReducerState({ ...createEmptyCanvas(), items: [frame] });
  const before = state;
  state = canvasReducer(state, { type: "REORDER_NODE", itemId: "frame-1", nodeId: "f2", newIndex: 2, skipHistory: true });
  assert.equal(state, before, "REORDER_NODE is a no-op on frame items (why the planner refuses them)");
  console.log("  ok  keyboard reorder on a frame item pushes no history");
}

function testU08ImeSafeTextEditingAndStableEffect() {
  const view = read("app/canvas-v1/components/ComposeDocumentViewV6.tsx");

  const keyDownMatch = view.match(
    /const handleKeyDown = \(e: KeyboardEvent\) => \{([\s\S]*?)if \(e\.key === "Enter"/,
  );
  assert.ok(keyDownMatch, "TextContent handleKeyDown must exist");
  assert.match(
    keyDownMatch[1],
    /e\.isComposing \|\| e\.keyCode === 229/,
    "U-08: handleKeyDown must ignore IME composition before committing on Enter",
  );

  // Edit effect depends ONLY on [isEditing] and reads callbacks through refs.
  assert.match(view, /const onCommitEditRef = React\.useRef\(onCommitEdit\)/);
  assert.match(view, /const onDiscardEditRef = React\.useRef\(onDiscardEdit\)/);
  const editEffectMatch = view.match(
    /\/\/ Enter edit mode[\s\S]*?React\.useEffect\(\(\) => \{[\s\S]*?\}, \[([^\]]+)\]\);/,
  );
  assert.ok(editEffectMatch, "TextContent edit-mode useEffect must exist");
  assert.equal(
    editEffectMatch[1].trim(),
    "isEditing",
    "U-08: edit-mode useEffect must depend ONLY on [isEditing] so unrelated renders do not reset selection",
  );

  console.log("  ok  U-08: IME-safe text editing & stable edit effect");
}

function testB18RestyleDoesNotPollutePromptBox() {
  const composer = read("app/canvas-v1/components/PromptComposerV2.tsx");

  const restyleMatch = composer.match(
    /const handleRestyle = React\.useCallback\(([\s\S]*?)\n  \);/,
  );
  assert.ok(restyleMatch, "handleRestyle callback must exist");
  const restyleBody = restyleMatch[1];

  assert.doesNotMatch(
    restyleBody,
    /prompt\.value/,
    "B-18: handleRestyle must NOT read or concatenate onto prompt.value",
  );
  assert.doesNotMatch(
    restyleBody,
    /type:\s*"SET_PROMPT"/,
    "B-18: handleRestyle must NOT mutate the prompt box via SET_PROMPT",
  );
  assert.match(
    restyleBody,
    /handleGenerate\(restylePrompt\)/,
    "B-18: handleRestyle must pass its dedicated restylePrompt directly to handleGenerate",
  );
  assert.match(
    restyleBody,
    /\.split\(" — restyle:"\)\[0\]/,
    "B-18: repeated Restyles must strip prior restyle suffix instead of chaining",
  );
  assert.match(
    composer,
    /const handleGenerate = React\.useCallback\(async \(promptOverride\?: string\)/,
    "B-18: handleGenerate must accept optional promptOverride",
  );

  console.log("  ok  B-18: Restyle runs with dedicated prompt without polluting prompt box");
}

function testP1Bug14LoadStateResetsHistory() {
  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("local-note", 10)],
  });

  // Make two local edits so undo/redo stack has pre-remote entries
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Move local note" });
  state = canvasReducer(state, { type: "MOVE_ITEM", itemId: "local-note", x: 120, y: 40 });
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Move local note again" });
  state = canvasReducer(state, { type: "MOVE_ITEM", itemId: "local-note", x: 260, y: 80 });
  assert.equal(canUndoState(state), true);
  assert.equal(state.history.entries.length, 2);

  // Adopt remote state via LOAD_STATE (no rebase)
  const remoteState: UnifiedCanvasState = {
    ...createEmptyCanvas(),
    items: [makeNote("remote-note", 500)],
  };
  state = canvasReducer(state, { type: "LOAD_STATE", state: remoteState });
  assert.equal(state.history.entries.length, 0, "LOAD_STATE must clear pre-remote history entries");
  assert.equal(state.history.cursor, -1, "LOAD_STATE must reset history cursor to -1");
  assert.equal(canUndoState(state), false, "Undo must be disabled immediately after LOAD_STATE");
  assert.equal(canRedoState(state), false, "Redo must be disabled immediately after LOAD_STATE");

  // Pressing Undo must NOT revert to stale pre-remote local state
  const afterUndo = canvasReducer(state, { type: "UNDO" });
  assert.deepEqual(
    afterUndo.items.map((i) => i.id),
    ["remote-note"],
    "UNDO after LOAD_STATE must keep remote items intact",
  );

  // Subsequent local edit after LOAD_STATE undoes cleanly back to the adopted remote baseline
  let postLoad = canvasReducer(afterUndo, { type: "PUSH_HISTORY", description: "Move remote note" });
  postLoad = canvasReducer(postLoad, { type: "MOVE_ITEM", itemId: "remote-note", x: 750, y: 30 });
  assert.equal((postLoad.items[0] as NoteItem).x, 750);
  postLoad = canvasReducer(postLoad, { type: "UNDO" });
  assert.equal((postLoad.items[0] as NoteItem).x, 500, "Undo after post-load edit restores remote baseline");
  assert.equal(canUndoState(postLoad), false);

  console.log("  ok  P1-14a: LOAD_STATE resets undo/redo history so Undo cannot restore pre-remote state");
}

async function withCanvasDom(run: () => Promise<void>) {
  const happyWindow = new Window({ url: "http://localhost:3000/canvas-v1" });
  const globalKeys = [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Text",
    "Event",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "EventTarget",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const;

  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  for (const key of [...globalKeys, "navigator", "IS_REACT_ACT_ENVIRONMENT"]) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  for (const key of globalKeys) {
    const value =
      key === "window" ? happyWindow : (happyWindow as unknown as Record<string, unknown>)[key];
    if (value === undefined) continue;
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, "navigator", {
    value: happyWindow.navigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });

  try {
    await run();
  } finally {
    for (const [key, desc] of savedGlobals) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    happyWindow.close();
  }
}

async function testP1Bug14UseDragThresholdAndCancelNoNoopHistory() {
  await withCanvasDom(async () => {
    const React = await import("react");
    const { act } = React;
    const { createRoot } = await import("react-dom/client");
    const { useDrag, DRAG_THRESHOLD_PX } = await import("../app/canvas-v1/hooks/useDrag");

    assert.ok(DRAG_THRESHOLD_PX >= 3, "useDrag must enforce a positive drag threshold");

    const makeRefItem = (id: string, x: number, y = 0): ReferenceItem => ({
      id,
      kind: "reference",
      x,
      y,
      width: 240,
      height: 160,
      zIndex: 2,
      locked: false,
      imageUrl: "https://example.com/ref.png",
    });

    let latestState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [makeNote("drag-note", 100), makeRefItem("drag-ref", 400, 20)],
    });
    let latestDispatch: React.Dispatch<Parameters<typeof canvasReducer>[1]> | null = null;
    let dragStartCalls = 0;
    let dragMoveCalls = 0;
    let dragEndCalls = 0;
    let dragCancelCalls = 0;
    let clickCalls = 0;

    function DragHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, latestState);
      latestState = state;
      latestDispatch = dispatch;
      const itemsRef = React.useRef(state.items);
      itemsRef.current = state.items;
      const selectedRef = React.useRef(state.selection.selectedItemIds);
      selectedRef.current = state.selection.selectedItemIds;
      const dragIsMultiRef = React.useRef(false);
      const dragAnchorStartRef = React.useRef<{ x: number; y: number } | null>(null);
      const dragStartPositionsRef = React.useRef<Array<{ itemId: string; x: number; y: number }> | null>(null);

      const drag = useDrag({
        zoom: 1,
        onClick: (itemId, e) => {
          clickCalls += 1;
          if (!e.shiftKey && !selectedRef.current.includes(itemId)) {
            dispatch({ type: "SELECT_ITEM", itemId });
          }
        },
        onDragStart: (itemId, startPos) => {
          dragStartCalls += 1;
          dragAnchorStartRef.current = startPos;
          if (selectedRef.current.includes(itemId) && selectedRef.current.length > 1) {
            const selectedSet = new Set(selectedRef.current);
            dragIsMultiRef.current = true;
            dragStartPositionsRef.current = itemsRef.current
              .filter((item) => selectedSet.has(item.id) && !item.locked)
              .map((item) => ({ itemId: item.id, x: item.x, y: item.y }));
          } else {
            dragIsMultiRef.current = false;
            dragStartPositionsRef.current = [{ itemId, x: startPos.x, y: startPos.y }];
            if (!selectedRef.current.includes(itemId)) {
              dispatch({ type: "SELECT_ITEM", itemId });
            }
          }
        },
        onDragMove: (itemId, pos) => {
          dragMoveCalls += 1;
          if (dragIsMultiRef.current && dragStartPositionsRef.current && dragAnchorStartRef.current) {
            const dx = pos.x - dragAnchorStartRef.current.x;
            const dy = pos.y - dragAnchorStartRef.current.y;
            dispatch({
              type: "SET_ITEM_POSITIONS",
              positions: dragStartPositionsRef.current.map((p) => ({
                itemId: p.itemId,
                x: p.x + dx,
                y: p.y + dy,
              })),
            });
            return;
          }
          dispatch({ type: "MOVE_ITEM", itemId, x: pos.x, y: pos.y });
        },
        onDragCancel: (itemId, originalPos) => {
          dragCancelCalls += 1;
          const startPositions = dragStartPositionsRef.current;
          dragIsMultiRef.current = false;
          dragAnchorStartRef.current = null;
          dragStartPositionsRef.current = null;
          if (startPositions && startPositions.length > 0) {
            dispatch({ type: "SET_ITEM_POSITIONS", positions: startPositions });
          } else {
            dispatch({ type: "MOVE_ITEM", itemId, x: originalPos.x, y: originalPos.y });
          }
        },
        onDragEnd: (itemId, finalPos) => {
          dragEndCalls += 1;
          const isMulti = dragIsMultiRef.current;
          const startPositions = dragStartPositionsRef.current;
          const anchorStart = dragAnchorStartRef.current;
          dragIsMultiRef.current = false;
          dragAnchorStartRef.current = null;
          dragStartPositionsRef.current = null;
          if (isMulti && startPositions && anchorStart) {
            const dx = finalPos.x - anchorStart.x;
            const dy = finalPos.y - anchorStart.y;
            dispatch({
              type: "COMMIT_ITEM_DRAG",
              description: "Moved items",
              startPositions,
              finalPositions: startPositions.map((p) => ({
                itemId: p.itemId,
                x: p.x + dx,
                y: p.y + dy,
              })),
            });
            return;
          }
          const startPos = startPositions?.[0] ?? { itemId, x: finalPos.x, y: finalPos.y };
          dispatch({
            type: "COMMIT_ITEM_DRAG",
            description: "Moved item",
            startPositions: [startPos],
            finalPositions: [{ itemId, x: finalPos.x, y: finalPos.y }],
          });
        },
      });

      const note = state.items.find((i) => i.id === "drag-note") as NoteItem;
      const refItem = state.items.find((i) => i.id === "drag-ref") as ReferenceItem;
      return React.createElement(
        "div",
        null,
        React.createElement("div", {
          "data-testid": "draggable",
          onPointerDown: (e: React.PointerEvent) => drag.onPointerDown(e, note.id, note.x, note.y),
        }),
        React.createElement("div", {
          "data-testid": "draggable-ref",
          onPointerDown: (e: React.PointerEvent) => drag.onPointerDown(e, refItem.id, refItem.x, refItem.y),
        }),
        React.createElement("button", {
          type: "button",
          "data-testid": "undo-btn",
          onClick: () => dispatch({ type: "UNDO" }),
        }),
        React.createElement("button", {
          type: "button",
          "data-testid": "redo-btn",
          onClick: () => dispatch({ type: "REDO" }),
        }),
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(DragHarness));
    });

    const target = container.querySelector('[data-testid="draggable"]') as HTMLElement;
    const refTarget = container.querySelector('[data-testid="draggable-ref"]') as HTMLElement;
    const undoBtn = container.querySelector('[data-testid="undo-btn"]') as HTMLButtonElement;
    const redoBtn = container.querySelector('[data-testid="redo-btn"]') as HTMLButtonElement;
    assert.ok(target && refTarget && undoBtn && redoBtn && latestDispatch);

    // 1. Simple click (0px movement) must NOT push history or fire drag callbacks, and selects item
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
    });
    assert.equal(dragStartCalls, 0, "simple click must not trigger onDragStart");
    assert.equal(dragMoveCalls, 0, "simple click must not trigger onDragMove");
    assert.equal(dragEndCalls, 0, "simple click must not trigger onDragEnd");
    assert.equal(clickCalls, 1, "simple click must invoke onClick");
    assert.deepEqual(latestState.selection.selectedItemIds, ["drag-note"]);
    assert.equal(latestState.history.entries.length, 0, "simple click must push 0 history entries");

    // 2. Micro-jitter below drag threshold (2px) must NOT push history
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 52, clientY: 51 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 52, clientY: 51 }));
    });
    assert.equal(dragStartCalls, 0, "sub-threshold jitter must not trigger onDragStart");
    assert.equal(latestState.history.entries.length, 0, "sub-threshold jitter must push 0 history entries");
    assert.equal((latestState.items[0] as NoteItem).x, 100);

    // 3. Cancelled drag via Escape after crossing threshold must snap back & leave 0 history entries
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 90, clientY: 70 }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(dragStartCalls, 1);
    assert.equal(dragCancelCalls, 1);
    assert.equal((latestState.items[0] as NoteItem).x, 100, "Escape cancel must restore original x");
    assert.equal((latestState.items[0] as NoteItem).y, 0, "Escape cancel must restore original y");
    assert.equal(
      latestState.history.entries.length,
      0,
      "Escape-cancelled drag must leave 0 history entries on undo stack",
    );

    // 4. Drag out past threshold and back to exact origin before drop leaves 0 no-op history entries
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 90, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
    });
    assert.equal((latestState.items[0] as NoteItem).x, 100);
    assert.equal(latestState.history.entries.length, 0, "drag returning to exact origin must drop no-op history");

    // 5. Real drag past threshold pushes 1 pre-drag snapshot; ONE Undo restores exact pre-drag position
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 110, clientY: 80 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 130, clientY: 95 }));
    });
    assert.equal((latestState.items[0] as NoteItem).x, 180);
    assert.equal((latestState.items[0] as NoteItem).y, 45);
    assert.equal(latestState.history.entries.length, 1, "real drag must push exactly 1 history entry");
    assert.equal(latestState.history.cursor, 0);

    await act(async () => {
      undoBtn.click();
    });
    assert.equal((latestState.items[0] as NoteItem).x, 100, "single Undo must restore exact pre-drag x");
    assert.equal((latestState.items[0] as NoteItem).y, 0, "single Undo must restore exact pre-drag y");
    assert.equal(canUndoState(latestState), false, "no extra phantom entries remain after undoing drag");
    assert.equal(canRedoState(latestState), true, "pending Redo is available after undoing drag");

    // 6. Codex P2 #4 (drag-to-origin): after Undo, dragging back to starting position preserves Redo
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 120, clientY: 90 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
    });
    assert.equal((latestState.items[0] as NoteItem).x, 100);
    assert.equal((latestState.items[0] as NoteItem).y, 0);
    assert.equal(canRedoState(latestState), true, "drag returning to starting position must preserve pending Redo");

    // 7. Codex P2 #3 & #4 (Escape cancel + mid-drag reference tags):
    //    async reference tags arriving mid-drag survive Escape AND pending Redo survives Escape
    await act(async () => {
      refTarget.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 200 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 280, clientY: 250 }));
      latestDispatch!({
        type: "UPDATE_ITEM",
        itemId: "drag-ref",
        changes: {
          extracted: {
            colors: ["#111111", "#F5F5F5"],
            fonts: ["Inter"],
            tags: ["editorial", "minimal"],
          },
        } as Partial<ReferenceItem>,
      });
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    const refAfterCancel = latestState.items.find((i) => i.id === "drag-ref") as ReferenceItem;
    assert.equal(refAfterCancel.x, 400, "Escape cancel must snap dragged reference back to start x");
    assert.equal(refAfterCancel.y, 20, "Escape cancel must snap dragged reference back to start y");
    assert.deepEqual(
      refAfterCancel.extracted?.tags,
      ["editorial", "minimal"],
      "Codex P2 #3: reference tags arriving during drag must survive Escape cancel",
    );
    assert.equal(canRedoState(latestState), true, "Codex P2 #4: Escape-cancelled drag must preserve pending Redo");

    // Verify Redo actually reapplies the undone note move (100,0 -> 180,45)
    await act(async () => {
      redoBtn.click();
    });
    assert.equal((latestState.items[0] as NoteItem).x, 180, "Redo must reapply the undone note move x");
    assert.equal((latestState.items[0] as NoteItem).y, 45, "Redo must reapply the undone note move y");

    // 8. Undo again, then commit a REAL drag (with more tags arriving mid-drag):
    //    Redo IS cleared on commit, and 1 Undo reverts the drag WITHOUT erasing the new tags.
    await act(async () => {
      undoBtn.click();
    });
    assert.equal(canRedoState(latestState), true);
    await act(async () => {
      refTarget.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 200 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 260, clientY: 240 }));
      latestDispatch!({
        type: "UPDATE_ITEM",
        itemId: "drag-ref",
        changes: {
          extracted: {
            colors: ["#000000"],
            fonts: ["Newsreader"],
            tags: ["editorial", "minimal", "serif"],
          },
        } as Partial<ReferenceItem>,
      });
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 290, clientY: 260 }));
    });
    const refAfterCommit = latestState.items.find((i) => i.id === "drag-ref") as ReferenceItem;
    assert.equal(refAfterCommit.x, 490);
    assert.equal(refAfterCommit.y, 80);
    assert.equal(canRedoState(latestState), false, "committing a real drag must clear prior pending Redo");
    assert.equal(canUndoState(latestState), true);
    await act(async () => {
      undoBtn.click();
    });
    const refAfterCommitUndo = latestState.items.find((i) => i.id === "drag-ref") as ReferenceItem;
    assert.equal(refAfterCommitUndo.x, 400, "Undo of committed drag restores pre-drag x");
    assert.equal(refAfterCommitUndo.y, 20, "Undo of committed drag restores pre-drag y");
    assert.deepEqual(
      refAfterCommitUndo.extracted?.tags,
      ["editorial", "minimal", "serif"],
      "Undo of committed drag must preserve mid-drag reference tags",
    );

    // 9. Multi-select drag: Escape preserves tags & pending Redo; drag-to-origin preserves Redo;
    //    real multi-select drag commits 1 undo entry preserving tags.
    await act(async () => {
      latestDispatch!({ type: "SELECT_ITEM", itemId: "drag-note" });
      latestDispatch!({ type: "SELECT_ITEM", itemId: "drag-ref", addToSelection: true });
    });
    assert.equal(canRedoState(latestState), true);
    await act(async () => {
      target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 90, clientY: 80 }));
      latestDispatch!({
        type: "UPDATE_ITEM",
        itemId: "drag-ref",
        changes: {
          extracted: {
            colors: ["#222222"],
            fonts: ["Newsreader"],
            tags: ["multi-drag-tag"],
          },
        } as Partial<ReferenceItem>,
      });
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal((latestState.items.find((i) => i.id === "drag-note") as NoteItem).x, 100);
    assert.equal((latestState.items.find((i) => i.id === "drag-ref") as ReferenceItem).x, 400);
    assert.deepEqual(
      (latestState.items.find((i) => i.id === "drag-ref") as ReferenceItem).extracted?.tags,
      ["multi-drag-tag"],
      "multi-select drag Escape must preserve mid-drag reference tags",
    );
    assert.equal(canRedoState(latestState), true, "multi-select drag Escape must preserve pending Redo");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  // Verify UnifiedCanvasView defers drag history to commit (SET_ITEM_POSITIONS on cancel,
  // COMMIT_ITEM_DRAG on end) and never pushes/reverts history snapshots inside useDrag.
  const viewSrc = read("app/canvas-v1/components/UnifiedCanvasView.tsx");
  const useDragBlock = viewSrc.match(/const dragHandlers = useDrag\(\{[\s\S]*?\n  \}\);/);
  assert.ok(useDragBlock, "UnifiedCanvasView must define dragHandlers via useDrag");
  assert.doesNotMatch(useDragBlock[0], /type:\s*"PUSH_HISTORY"/, "dragHandlers must not push history on drag start");
  assert.doesNotMatch(useDragBlock[0], /type:\s*"REVERT_HISTORY_SESSION"/, "dragHandlers must not snapshot-revert on cancel");
  assert.match(useDragBlock[0], /type:\s*"SET_ITEM_POSITIONS"/, "dragHandlers must restore only positions on cancel/multi-move");
  assert.match(useDragBlock[0], /type:\s*"COMMIT_ITEM_DRAG"/, "dragHandlers must commit drag history only on drag end");

  // Also verify REPARENT_TO_ARTBOARD with historyOrigin + dropPos preserves mid-drag tags on Undo
  const board = makeArtboard("ab-drop", "site-drop", "desktop", []);
  const looseFrame: FrameItem = {
    id: "loose-frame",
    kind: "frame",
    x: 20,
    y: 30,
    width: 120,
    height: 80,
    zIndex: 2,
    locked: false,
    name: "Loose",
    style: { display: "flex" },
    children: [],
  };
  const tagRef: ReferenceItem = {
    id: "ref-during-reparent",
    kind: "reference",
    x: 900,
    y: 0,
    width: 200,
    height: 150,
    zIndex: 1,
    locked: false,
    imageUrl: "https://example.com/r.png",
  };
  let reparentState = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [board, looseFrame, tagRef],
  });
  reparentState = canvasReducer(reparentState, { type: "MOVE_ITEM", itemId: "loose-frame", x: 150, y: 120 });
  reparentState = canvasReducer(reparentState, {
    type: "UPDATE_ITEM",
    itemId: "ref-during-reparent",
    changes: { extracted: { colors: ["#123456"], fonts: [], tags: ["reparent-safe"] } } as Partial<ReferenceItem>,
  });
  reparentState = canvasReducer(reparentState, {
    type: "REPARENT_TO_ARTBOARD",
    itemId: "loose-frame",
    artboardId: "ab-drop",
    parentNodeId: "root",
    index: -1,
    historyOrigin: { x: 20, y: 30 },
    dropPos: { x: 160, y: 130 },
  });
  assert.equal(reparentState.items.some((i) => i.id === "loose-frame"), false);
  const undoneReparent = canvasReducer(reparentState, { type: "UNDO" });
  const restoredFrame = undoneReparent.items.find((i) => i.id === "loose-frame") as FrameItem | undefined;
  assert.ok(restoredFrame, "Undo after reparent restores loose frame");
  assert.equal(restoredFrame.x, 20, "Undo after reparent restores pre-drag historyOrigin x");
  assert.equal(restoredFrame.y, 30, "Undo after reparent restores pre-drag historyOrigin y");
  assert.deepEqual(
    (undoneReparent.items.find((i) => i.id === "ref-during-reparent") as ReferenceItem).extracted?.tags,
    ["reparent-safe"],
    "Undo after reparent preserves mid-drag reference tags",
  );

  console.log("  ok  P1-14b: useDrag threshold, position-only cancel (tags preserved), and deferred commit preserve Redo");
}

function testP1Bug14MasterEditHistoryAlignment() {
  const makeMaster = (text: string, version = 1): ComponentMaster => ({
    id: "comp-card",
    name: "Card",
    category: "cards",
    source: "user",
    version,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    tree: {
      id: "m-root",
      type: "frame",
      name: "CardRoot",
      style: { display: "flex", background: "#FFFFFF" },
      children: [
        {
          id: "m-title",
          type: "text",
          name: "Title",
          style: { foreground: "#111111" },
          content: { text },
        },
      ],
    },
  });

  const masterTitle = (state: ReturnType<typeof createInitialReducerState>) => {
    const master = state.components.find((c) => c.id === "comp-card");
    assert.ok(master, "master comp-card must exist");
    return findDesignNodeById(master.tree, "m-title")?.content?.text;
  };
  const masterBg = (state: ReturnType<typeof createInitialReducerState>) => {
    const master = state.components.find((c) => c.id === "comp-card");
    assert.ok(master, "master comp-card must exist");
    return master.tree.style.background;
  };
  const masterVersion = (state: ReturnType<typeof createInitialReducerState>) => {
    const master = state.components.find((c) => c.id === "comp-card");
    assert.ok(master, "master comp-card must exist");
    return master.version;
  };

  // Start with one pre-session canvas edit on the history stack (cursor = 0)
  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("pre-note", 10)],
    components: [makeMaster("Original")],
  });
  state = canvasReducer(state, { type: "PUSH_HISTORY", description: "Pre-session note move" });
  state = canvasReducer(state, { type: "MOVE_ITEM", itemId: "pre-note", x: 60, y: 0 });
  assert.equal(state.history.entries.length, 1);
  assert.equal(state.history.cursor, 0);

  // 1. ENTER_MASTER_EDIT records historyBoundaryIndex = 0 without pushing a phantom entry
  state = canvasReducer(state, { type: "ENTER_MASTER_EDIT", masterId: "comp-card" });
  assert.ok(state.masterEditSession);
  assert.equal(state.masterEditSession.historyBoundaryIndex, 0);
  assert.equal(state.history.entries.length, 1, "ENTER_MASTER_EDIT must not push a phantom history entry");

  // Cannot undo past boundary while in master edit
  const blockedUndo = canvasReducer(state, { type: "UNDO" });
  assert.equal(blockedUndo, state, "UNDO inside master edit must not cross historyBoundaryIndex");

  // 2. Intermediate edits + undo/redo inside master edit, then CANCEL_MASTER_EDIT rewinds cleanly
  let cancelFlow = canvasReducer(state, { type: "PUSH_HISTORY", description: "Edit title 1" });
  cancelFlow = canvasReducer(cancelFlow, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Draft 1" } },
  });
  cancelFlow = canvasReducer(cancelFlow, { type: "PUSH_HISTORY", description: "Edit title 2" });
  cancelFlow = canvasReducer(cancelFlow, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Draft 2" } },
  });
  // Undo one step inside master edit (leaving Draft 2 in redo tail)
  cancelFlow = canvasReducer(cancelFlow, { type: "UNDO" });
  assert.equal(masterTitle(cancelFlow), "Draft 1", "in-session UNDO must work above boundary");
  assert.equal(canRedoState(cancelFlow), true);

  // Cancel must restore Original, drop ALL intermediate master entries (including redo tail), and leave pre-session history intact
  cancelFlow = canvasReducer(cancelFlow, { type: "CANCEL_MASTER_EDIT" });
  assert.equal(cancelFlow.masterEditSession, null);
  assert.equal(masterTitle(cancelFlow), "Original");
  assert.equal(masterVersion(cancelFlow), 1);
  assert.equal(cancelFlow.history.entries.length, 1, "CANCEL_MASTER_EDIT must drop all intermediate master entries");
  assert.equal(cancelFlow.history.cursor, 0);
  assert.equal(canRedoState(cancelFlow), false, "CANCEL_MASTER_EDIT must not leave undone master edits in redo stack");

  // Single Undo after cancel reverts the pre-session note move (no phantom no-op!)
  const afterCancelUndo = canvasReducer(cancelFlow, { type: "UNDO" });
  assert.equal((afterCancelUndo.items[0] as NoteItem).x, 10, "first Undo after cancel reverts pre-session edit");

  // 3. COMMIT_MASTER_EDIT with multiple edits collapses to ONE undo entry with pre-edit snapshotTree
  let commitFlow = canvasReducer(state, { type: "PUSH_HISTORY", description: "Edit title" });
  commitFlow = canvasReducer(commitFlow, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Committed Title" } },
  });
  commitFlow = canvasReducer(commitFlow, { type: "PUSH_HISTORY", description: "Edit bg" });
  commitFlow = canvasReducer(commitFlow, {
    type: "UPDATE_MASTER_NODE_STYLE",
    masterId: "comp-card",
    nodeId: "m-root",
    style: { background: "#111827" },
  });
  commitFlow = canvasReducer(commitFlow, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(commitFlow.masterEditSession, null);
  assert.equal(masterTitle(commitFlow), "Committed Title");
  assert.equal(masterBg(commitFlow), "#111827");
  assert.equal(masterVersion(commitFlow), 2);
  assert.equal(
    commitFlow.history.entries.length,
    2,
    "COMMIT_MASTER_EDIT must collapse intermediate edits into 1 commit entry (pre-session + commit)",
  );
  assert.equal(commitFlow.history.cursor, 1);

  // Single Undo reverts BOTH title and bg back to Original / #FFFFFF / v1 (no double-undo!)
  const afterSingleUndo = canvasReducer(commitFlow, { type: "UNDO" });
  assert.equal(masterTitle(afterSingleUndo), "Original", "single Undo must revert committed master title");
  assert.equal(masterBg(afterSingleUndo), "#FFFFFF", "single Undo must revert committed master style");
  assert.equal(masterVersion(afterSingleUndo), 1, "single Undo must revert committed master version");
  assert.equal(afterSingleUndo.history.cursor, 0);

  // Single Redo cleanly reapplies committed master edit
  const afterSingleRedo = canvasReducer(afterSingleUndo, { type: "REDO" });
  assert.equal(masterTitle(afterSingleRedo), "Committed Title", "single Redo must restore committed master title");
  assert.equal(masterBg(afterSingleRedo), "#111827", "single Redo must restore committed master style");
  assert.equal(masterVersion(afterSingleRedo), 2, "single Redo must restore committed master version");

  // Second Undo from committed state reverts pre-session note move cleanly
  const afterSecondUndo = canvasReducer(afterSingleUndo, { type: "UNDO" });
  assert.equal((afterSecondUndo.items[0] as NoteItem).x, 10);

  // 4. COMMIT_MASTER_EDIT with no net tree change (untouched or edited & undone) pushes 0 history entries
  const noopCommit = canvasReducer(state, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(noopCommit.masterEditSession, null);
  assert.equal(noopCommit.history.entries.length, 1, "no-op COMMIT_MASTER_EDIT must not push history");
  assert.equal(masterVersion(noopCommit), 1, "no-op COMMIT_MASTER_EDIT must not bump version");

  // 5. Empty initial history (cursor = -1) works cleanly for enter -> edit -> cancel and commit -> undo
  let emptyStart = createInitialReducerState({
    ...createEmptyCanvas(),
    components: [makeMaster("Fresh")],
  });
  emptyStart = canvasReducer(emptyStart, { type: "ENTER_MASTER_EDIT", masterId: "comp-card" });
  assert.equal(emptyStart.masterEditSession?.historyBoundaryIndex, -1);
  let emptyCancel = canvasReducer(emptyStart, { type: "PUSH_HISTORY", description: "Edit fresh" });
  emptyCancel = canvasReducer(emptyCancel, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Changed" } },
  });
  emptyCancel = canvasReducer(emptyCancel, { type: "CANCEL_MASTER_EDIT" });
  assert.equal(emptyCancel.history.entries.length, 0);
  assert.equal(emptyCancel.history.cursor, -1);
  assert.equal(masterTitle(emptyCancel), "Fresh");

  let emptyCommit = canvasReducer(emptyStart, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Saved" } },
  });
  emptyCommit = canvasReducer(emptyCommit, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(emptyCommit.history.entries.length, 1);
  assert.equal(emptyCommit.history.cursor, 0);
  const emptyCommitUndone = canvasReducer(emptyCommit, { type: "UNDO" });
  assert.equal(masterTitle(emptyCommitUndone), "Fresh");
  assert.equal(emptyCommitUndone.history.cursor, -1);

  // 6. Full history stack (maxEntries cap) overflow during master edit keeps boundary aligned
  let fullStack = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("cap-note", 0)],
    components: [makeMaster("Capped")],
  });
  for (let i = 1; i <= 50; i += 1) {
    fullStack = canvasReducer(fullStack, { type: "PUSH_HISTORY", description: `Step ${i}` });
    fullStack = canvasReducer(fullStack, { type: "MOVE_ITEM", itemId: "cap-note", x: i, y: 0 });
  }
  assert.equal(fullStack.history.entries.length, 50);
  assert.equal(fullStack.history.cursor, 49);

  fullStack = canvasReducer(fullStack, { type: "ENTER_MASTER_EDIT", masterId: "comp-card" });
  assert.equal(fullStack.masterEditSession?.historyBoundaryIndex, 49);
  fullStack = canvasReducer(fullStack, { type: "PUSH_HISTORY", description: "Master step 1" });
  fullStack = canvasReducer(fullStack, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Cap Edit 1" } },
  });
  assert.equal(
    fullStack.masterEditSession?.historyBoundaryIndex,
    48,
    "historyBoundaryIndex must shift down when history overflows maxEntries during master edit",
  );
  // Undo inside master edit still works at cap!
  const capInSessionUndo = canvasReducer(fullStack, { type: "UNDO" });
  assert.equal(masterTitle(capInSessionUndo), "Capped");
  assert.equal(capInSessionUndo.history.cursor, 48);
  // Cannot undo past shifted boundary 48
  assert.equal(canvasReducer(capInSessionUndo, { type: "UNDO" }), capInSessionUndo);

  // Cancel restores the full pre-session 50-entry history stack without losing evicted outer entries
  const capCancelled = canvasReducer(fullStack, { type: "CANCEL_MASTER_EDIT" });
  assert.equal(capCancelled.history.entries.length, 50);
  assert.equal(capCancelled.history.cursor, 49);
  assert.equal(masterTitle(capCancelled), "Capped");

  // 7. Codex P2 #4 (master-edit half): opening & closing/canceling master edit without committed
  //    changes preserves pending outer Redo (both zero-edit and edited-then-reverted flows),
  //    while committing a real master edit properly clears pending outer Redo.
  let pendingRedoBase = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [makeNote("redo-note", 10)],
    components: [makeMaster("SavedMaster")],
  });
  pendingRedoBase = canvasReducer(pendingRedoBase, { type: "PUSH_HISTORY", description: "Move note" });
  pendingRedoBase = canvasReducer(pendingRedoBase, { type: "MOVE_ITEM", itemId: "redo-note", x: 220, y: 35 });
  pendingRedoBase = canvasReducer(pendingRedoBase, { type: "UNDO" });
  assert.equal((pendingRedoBase.items[0] as NoteItem).x, 10);
  assert.equal(canUndoState(pendingRedoBase), false);
  assert.equal(canRedoState(pendingRedoBase), true, "baseline must have pending Redo after undoing a move");

  // 7a. Open master edit: while open with 0 edits, REDO must NOT redo the outer note move
  const openedMaster = canvasReducer(pendingRedoBase, { type: "ENTER_MASTER_EDIT", masterId: "comp-card" });
  assert.equal(canUndoState(openedMaster), false);
  assert.equal(canRedoState(openedMaster), false, "in-session Redo must not expose outer canvas Redo");
  assert.equal(canvasReducer(openedMaster, { type: "REDO" }), openedMaster);

  // 7b. Close master edit with 0 edits via CANCEL_MASTER_EDIT -> pending Redo preserved & reapplies move
  const zeroEditCancel = canvasReducer(openedMaster, { type: "CANCEL_MASTER_EDIT" });
  assert.equal(canRedoState(zeroEditCancel), true, "zero-edit CANCEL_MASTER_EDIT must preserve pending Redo");
  const redoAfterZeroCancel = canvasReducer(zeroEditCancel, { type: "REDO" });
  assert.equal((redoAfterZeroCancel.items[0] as NoteItem).x, 220, "Redo after zero-edit cancel reapplies undone move");

  // 7c. Close master edit with 0 edits via COMMIT_MASTER_EDIT -> pending Redo preserved & reapplies move
  const zeroEditCommit = canvasReducer(openedMaster, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(canRedoState(zeroEditCommit), true, "zero-edit COMMIT_MASTER_EDIT must preserve pending Redo");
  const redoAfterZeroCommit = canvasReducer(zeroEditCommit, { type: "REDO" });
  assert.equal((redoAfterZeroCommit.items[0] as NoteItem).x, 220, "Redo after zero-edit commit reapplies undone move");

  // 7d. Make master edits, then CANCEL_MASTER_EDIT -> pending Redo preserved & reapplies move
  let editedThenCancel = canvasReducer(openedMaster, { type: "PUSH_HISTORY", description: "Draft edit" });
  editedThenCancel = canvasReducer(editedThenCancel, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Temp Draft" } },
  });
  editedThenCancel = canvasReducer(editedThenCancel, { type: "CANCEL_MASTER_EDIT" });
  assert.equal(masterTitle(editedThenCancel), "SavedMaster");
  assert.equal(canRedoState(editedThenCancel), true, "edited CANCEL_MASTER_EDIT must preserve pending Redo");
  const redoAfterEditedCancel = canvasReducer(editedThenCancel, { type: "REDO" });
  assert.equal((redoAfterEditedCancel.items[0] as NoteItem).x, 220);

  // 7e. Make master edits, undo them in-session back to original, then COMMIT_MASTER_EDIT -> pending Redo preserved
  let editedThenRevertedCommit = canvasReducer(openedMaster, { type: "PUSH_HISTORY", description: "Draft edit" });
  editedThenRevertedCommit = canvasReducer(editedThenRevertedCommit, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Temp Draft" } },
  });
  editedThenRevertedCommit = canvasReducer(editedThenRevertedCommit, { type: "UNDO" });
  assert.equal(masterTitle(editedThenRevertedCommit), "SavedMaster");
  editedThenRevertedCommit = canvasReducer(editedThenRevertedCommit, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(masterVersion(editedThenRevertedCommit), 1);
  assert.equal(canRedoState(editedThenRevertedCommit), true, "reverted no-op COMMIT_MASTER_EDIT must preserve pending Redo");
  const redoAfterRevertedCommit = canvasReducer(editedThenRevertedCommit, { type: "REDO" });
  assert.equal((redoAfterRevertedCommit.items[0] as NoteItem).x, 220);

  // 7f. Make a REAL master edit and COMMIT_MASTER_EDIT -> pending Redo IS cleared, 1 Undo reverts commit
  let realMasterCommit = canvasReducer(openedMaster, { type: "PUSH_HISTORY", description: "Real edit" });
  realMasterCommit = canvasReducer(realMasterCommit, {
    type: "UPDATE_MASTER_NODE",
    masterId: "comp-card",
    nodeId: "m-title",
    changes: { content: { text: "Committed Master" } },
  });
  realMasterCommit = canvasReducer(realMasterCommit, { type: "COMMIT_MASTER_EDIT" });
  assert.equal(masterTitle(realMasterCommit), "Committed Master");
  assert.equal(masterVersion(realMasterCommit), 2);
  assert.equal(canRedoState(realMasterCommit), false, "committing a real master edit must clear prior pending Redo");
  assert.equal(canUndoState(realMasterCommit), true);
  const undoRealMaster = canvasReducer(realMasterCommit, { type: "UNDO" });
  assert.equal(masterTitle(undoRealMaster), "SavedMaster", "1 Undo reverts committed master edit");
  assert.equal(masterVersion(undoRealMaster), 1);
  assert.equal(canUndoState(undoRealMaster), false);

  console.log("  ok  P1-14c: Master edit history boundary, cancel rewind, commit single-undo, cap overflow, and Redo preservation aligned");
}

async function main() {
  console.log("Running canvas-interaction-fixes-proof (PR 2 Wave A1)...");
  testU01ZeroReserializationOnPanZoomSelection();
  testB08EmptyCanvasPersistenceAndPagehideFlush();
  testU05SiteArtboardStructuralSync();
  testU06SingleUndoForMultiSelectReorderAndMultiDuplicate();
  testScreenSetStructuralEditsStayOnOneScreen();
  testScreenSetDeleteAndDuplicateSectionStayOnOneScreen();
  testResponsivePairPasteSyncsAndSkipsMissingAnchor();
  testDuplicatedArtboardDoesNotBreakResponsivePair();
  await withCanvasDom(testReferenceCardWeightSelectionAndUndo);
  testModalDialogBlocksCanvasKeysSpacePanAndPaste();
  testGroupSkipsCounterpartWhereSelectionIsInvalid();
  testKeyboardReorderOnFrameItemPushesNoHistory();
  testU08ImeSafeTextEditingAndStableEffect();
  testB18RestyleDoesNotPollutePromptBox();
  testP1Bug14LoadStateResetsHistory();
  await testP1Bug14UseDragThresholdAndCancelNoNoopHistory();
  testP1Bug14MasterEditHistoryAlignment();
  console.log("proof:canvas-interaction-fixes passed (17/17)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
