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
  canvasReducer,
  createInitialReducerState,
} from "../lib/canvas/canvas-reducer";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type NoteItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import {
  findDesignNodeById,
  type DesignNode,
} from "../lib/canvas/design-node";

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

function testU01ZeroReserializationOnPanZoomSelection() {
  const ctx = read("lib/canvas/canvas-context.tsx");

  // 1. Exported pure helper exists and omits non-persisted slices.
  assert.match(ctx, /export function computeMemoizedPersistInputs\(/);

  // 2. persistHash is memoized strictly over persisted slices.
  const memoMatch = ctx.match(
    /const persistHash = useMemo\(\s*\(\) =>\s*hashCanvasPersistState\([\s\S]*?\),\s*\[([\s\S]*?)\],\s*\);/,
  );
  assert.ok(memoMatch, "persistHash must be memoized with useMemo");
  const memoDeps = memoMatch[1];
  for (const requiredDep of [
    "reducerState.items",
    "reducerState.components",
    "reducerState.prompt.value",
    "reducerState.prompt.siteType",
    "reducerState.activeBreakpoint",
  ]) {
    assert.ok(memoDeps.includes(requiredDep), `persistHash memo must include ${requiredDep}`);
  }
  for (const forbiddenDep of [
    "viewport",
    "selection",
    "isGenerating",
    "liveSections",
    "history",
  ]) {
    if (forbiddenDep === "history") {
      // prompt.history is persisted; top-level reducerState.history is NOT.
      assert.doesNotMatch(
        memoDeps,
        /reducerState\.history\b/,
        "persistHash memo must NOT depend on reducerState.history",
      );
    } else {
      assert.ok(
        !memoDeps.includes(forbiddenDep),
        `persistHash memo must NOT depend on ${forbiddenDep}`,
      );
    }
  }

  // 3. Convex save effect depends on persistHash & projectId, NOT full reducerState or viewport.
  const convexEffectMatch = ctx.match(
    /\/\/ Convex save:[\s\S]*?useEffect\(\(\) => \{([\s\S]*?)\}, \[([^\]]+)\]\);/,
  );
  assert.ok(convexEffectMatch, "Convex save useEffect must exist");
  const convexBody = convexEffectMatch[1];
  const convexDeps = convexEffectMatch[2];
  assert.doesNotMatch(
    convexBody,
    /hashCanvasPersistState\(/,
    "Convex save effect must reuse memoized persistHash instead of re-hashing",
  );
  assert.ok(convexDeps.includes("persistHash"), "Convex save effect must depend on persistHash");
  assert.ok(convexDeps.includes("projectId"), "Convex save effect must depend on projectId");
  assert.doesNotMatch(
    convexDeps,
    /\breducerState\b/,
    "Convex save effect must NOT depend on full reducerState or reducerState.viewport",
  );

  // 4. LocalStorage debounced save timer does not re-call hashCanvasPersistState.
  const localEffectMatch = ctx.match(
    /\/\/ Debounced localStorage cache\.[\s\S]*?useEffect\(\(\) => \{([\s\S]*?)\}, \[([^\]]+)\]\);/,
  );
  assert.ok(localEffectMatch, "Debounced localStorage save effect must exist");
  assert.doesNotMatch(
    localEffectMatch[1],
    /hashCanvasPersistState\(/,
    "LocalStorage save timer must read memoized persistHashRef instead of re-hashing",
  );

  // 5. Hash stability check: viewport/selection/liveSections mutations leave hash unchanged.
  const base = createEmptyCanvas();
  const baseHash = hashCanvasPersistState(base);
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
  assert.equal(hashCanvasPersistState(panned), baseHash);
  console.log("  ok  U-01: zero re-serialization on pan/zoom/selection");
}

function testB08EmptyCanvasPersistenceAndPagehideFlush() {
  const ctx = read("lib/canvas/canvas-context.tsx");

  assert.doesNotMatch(
    ctx,
    /loadedItemCountRef\.current === 0 \|\| reducerState\.items\.length > 0/,
    "B-08: must not gate hydration on reducerState.items.length > 0",
  );
  assert.doesNotMatch(
    ctx,
    /current >= loaded/,
    "B-08: unmount flush must not skip when items were deleted",
  );
  assert.match(ctx, /hasHydratedRef/, "B-08: explicit hasHydratedRef must track load commit");
  assert.match(ctx, /hydratedProjectRef/, "B-08: hydratedProjectRef must scope hydration per project");
  assert.match(
    ctx,
    /window\.addEventListener\("pagehide"/,
    "B-08: must register pagehide flush listener",
  );
  assert.match(
    ctx,
    /document\.addEventListener\("visibilitychange"/,
    "B-08: must register visibilitychange flush listener",
  );
  assert.match(
    ctx,
    /document\.visibilityState === "hidden"/,
    "B-08: visibilitychange must flush when hidden",
  );
  console.log("  ok  B-08: deleting all items persists + pagehide/visibilitychange flush");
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

  // 2. Source check: multi-select reorder computes moves first, bails on 0 moves, pushes once, passes skipHistory.
  const reorderMatch = kb.match(
    /\/\/ Multi-select z-order[\s\S]*?\/\/ Single-select z-order/,
  );
  assert.ok(reorderMatch, "Multi-select z-order block must exist");
  const reorderBlock = reorderMatch[0];
  const emptyGuardIdx = reorderBlock.indexOf("if (moves.length === 0) return;");
  const reorderPushIdx = reorderBlock.indexOf('type: "PUSH_HISTORY"');
  const reorderLoopIdx = reorderBlock.indexOf("for (const move of moves)");
  assert.ok(emptyGuardIdx > 0, "U-06: must guard against empty moves before pushing history");
  assert.ok(reorderPushIdx > emptyGuardIdx, "U-06: PUSH_HISTORY must come AFTER empty moves guard");
  assert.ok(reorderLoopIdx > reorderPushIdx, "U-06: PUSH_HISTORY must come BEFORE reorder dispatch loop");
  assert.match(reorderBlock, /skipHistory:\s*true/, "U-06: batched REORDER_NODE calls must pass skipHistory: true");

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

function main() {
  console.log("Running canvas-interaction-fixes-proof (PR 2 Wave A1)...");
  testU01ZeroReserializationOnPanZoomSelection();
  testB08EmptyCanvasPersistenceAndPagehideFlush();
  testU05SiteArtboardStructuralSync();
  testU06SingleUndoForMultiSelectReorderAndMultiDuplicate();
  testU08ImeSafeTextEditingAndStableEffect();
  testB18RestyleDoesNotPollutePromptBox();
  console.log("proof:canvas-interaction-fixes passed (6/6)");
}

main();
