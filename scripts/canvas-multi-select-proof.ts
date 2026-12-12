/** Run with npm run proof:canvas-multi-select. Add -- --benchmark for reducer timings. */
import assert from "node:assert/strict";
import { canvasReducer, createInitialReducerState, type CanvasAction } from "../lib/canvas/canvas-reducer";
import { designNodeToCanvasItem, getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { type DesignNode } from "../lib/canvas/design-node";
import { allSameParent, normalizeSelection } from "../lib/canvas/multi-select-helpers";
import { createEmptyCanvas, type ArtboardItem, type CanvasItem } from "../lib/canvas/unified-canvas-state";

function box(id: string, x: number, children?: DesignNode[]): DesignNode {
  return {
    id, type: "frame", name: id,
    style: { position: "absolute", x, y: x, width: 10, height: 10 },
    children,
  };
}

function board(pageTree: ArtboardItem["pageTree"]): ArtboardItem {
  return {
    kind: "artboard", id: "board", siteId: "site", name: "Desktop", breakpoint: "desktop",
    x: 0, y: 0, width: 1440, height: 900, locked: false, zIndex: 0, pageTree,
  };
}

function initial(items: CanvasItem[], ids: string[]) {
  return createInitialReducerState({
    ...createEmptyCanvas(),
    items,
    selection: {
      selectedItemIds: [items[0].id], activeItemId: items[0].id,
      selectedNodeIds: ids, selectedNodeId: ids[0],
    },
  });
}

function styleBatch(itemId: string, nodeIds: string[]): CanvasAction {
  return { type: "UPDATE_NODE_STYLE_BATCH", itemId, nodeIds, style: { width: 42 } };
}

const child = box("child", 3);
const parent = box("parent", 20, [child]);
const first = box("first", 0);
const last = box("last", 100);
const root = box("root", 0, [first, parent, last]);
const otherSite = { ...board(root), id: "other", siteId: "other" };
const sibling = { ...board(root), id: "sibling" };
const ids = ["last", "child", "parent", "first"];
const state = initial([board(root), sibling, otherSite], ids);
assert.deepEqual(normalizeSelection(ids, root), ["last", "parent", "first"]);
assert.equal(allSameParent(["first", "last"], root), root);
assert.equal(allSameParent(["child", "last"], root), null);

// Styling a parent and child must update both, sharing unaffected branches.
const edited = canvasReducer(state, styleBatch("board", ["child", "parent"]));
const children = getNodeTree(edited.items[0])!.children!;
assert.equal(children[0], first);
assert.equal(children[1].style.width, 42);
assert.equal(children[1].children![0].style.width, 42);
assert.equal(child.style.width, 10);
assert.equal(edited.items[1], sibling);
assert.equal(edited.history.entries.length, 1);
const undone = canvasReducer(edited, { type: "UNDO" });
assert.equal(undone.items, state.items);
assert.equal(canvasReducer(undone, { type: "REDO" }).items, edited.items);
assert.equal(canvasReducer(state, styleBatch("board", ["missing"])), state);

// Geometry edits affect same-site siblings and exclude selected descendants.
const aligned = canvasReducer(state, { type: "ALIGN_NODES", itemId: "board", direction: "right" });
const distributed = canvasReducer(state, { type: "DISTRIBUTE_NODES", itemId: "board", axis: "horizontal" });
for (const index of [0, 1]) {
  const alignedNodes = getNodeTree(aligned.items[index])!.children!;
  assert.deepEqual(alignedNodes.map((n) => n.style.x), [100, 100, 100]);
  assert.equal(alignedNodes[1].children![0], child);
  const distributedNodes = getNodeTree(distributed.items[index])!.children!;
  assert.deepEqual(distributedNodes.map((n) => n.style.x), [0, 50, 100]);
  assert.deepEqual(distributedNodes.map((n) => n.style.y), [0, 20, 100]);
}
assert.equal(distributed.items[2], otherSite);
assert.equal(distributed.history.entries.length, 1);
const mixed = initial([board(box("root", 0, [first, { ...last, style: {} }]))], ["first", "last"]);
assert.equal(canvasReducer(mixed, { type: "ALIGN_NODES", itemId: "board", direction: "left" }), mixed);

// A legacy artboard still accepts inspector style edits.
const legacy = initial([board({ type: "page", id: "page", name: "Old" })], ["page"]);
const legacyEdit = canvasReducer(legacy, styleBatch("board", ["page"]));
const legacyItem = legacyEdit.items[0];
assert.ok(legacyItem.kind === "artboard");
assert.equal(legacyItem.pageTree.style?.width, 42);

// The inline canvas item shape and mobile override semantics are shared with single edits.
const frame = designNodeToCanvasItem(parent, 5, 6);
const text = designNodeToCanvasItem({ ...child, type: "text" }, 7, 8);
const inline = initial([frame, text], ["child"]);
const mobile = canvasReducer({ ...inline, activeBreakpoint: "mobile" }, styleBatch(frame.id, ["parent", "child"]));
const mobileTree = getNodeTree(mobile.items[0])!;
assert.equal(mobileTree.responsiveOverrides?.mobile?.width, 42);
assert.equal(mobileTree.children![0].responsiveOverrides?.mobile?.width, 42);
assert.equal(mobile.items[0].width, 10);
const single = canvasReducer(inline, {
  type: "UPDATE_NODE_STYLE", itemId: text.id, nodeId: text.id, style: { width: 42 },
});
assert.equal(single.items[1].width, 42);
assert.equal(single.history, inline.history);

// Bound tree work without relying on machine speed or a wall-clock threshold.
function exerciseSelection(count: number, measure: boolean) {
  let reads = 0;
  const nodes = Array.from({ length: count }, (_, i) => {
    const node = box(String(i), i);
    if (!measure) Object.defineProperty(node, "id", { get() { reads++; return String(i); } });
    return node;
  });
  const selectedIds = nodes.map((node) => node.id);
  const large = initial([board(box("root", 0, nodes))], selectedIds);
  const actions: CanvasAction[] = [
    styleBatch("board", selectedIds),
    { type: "ALIGN_NODES", itemId: "board", direction: "left" },
    { type: "DISTRIBUTE_NODES", itemId: "board", axis: "horizontal" },
  ];
  for (const action of actions) {
    reads = 0;
    const updated = canvasReducer(large, action);
    assert.equal(updated.history.entries.length, 1);
    assert.ok(reads < count * 12, `${action.type} read ${reads} IDs for ${count} nodes`);
    if (measure) {
      const samples = Array.from({ length: 11 }, () => {
        const start = performance.now();
        canvasReducer(large, action);
        return performance.now() - start;
      });
      const median = samples.slice(2).sort((a, b) => a - b)[4];
      console.log(`${action.type}: ${count} frames, median ${median.toFixed(2)} ms`);
    }
  }
}

exerciseSelection(200, false);
if (process.argv.includes("--benchmark")) exerciseSelection(2000, true);
console.log("Canvas multi-selection checks passed");
