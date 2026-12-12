/** npm run proof:canvas-multi-select -- --benchmark also prints local reducer timings. */
import assert from "node:assert/strict";
import { canvasReducer, createInitialReducerState, type CanvasAction } from "../lib/canvas/canvas-reducer";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import type { DesignNode } from "../lib/canvas/design-node";
import { normalizeSelection, resolveNodeLayoutRects } from "../lib/canvas/multi-select-helpers";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";

function box(id: string, x: number, children?: DesignNode[]): DesignNode {
  return {
    id, type: "frame", name: id,
    style: { position: "absolute", x, y: x, width: 10, height: 10 },
    children,
  };
}

function initial(tree: DesignNode, ids: string[]) {
  const item: ArtboardItem = {
    kind: "artboard", id: "board", siteId: "site", name: "Desktop", breakpoint: "desktop",
    x: 0, y: 0, width: 1440, height: 900, locked: false, zIndex: 0, pageTree: tree,
  };
  return createInitialReducerState({
    ...createEmptyCanvas(),
    items: [item],
    selection: {
      selectedItemIds: [item.id], activeItemId: item.id,
      selectedNodeIds: ids, selectedNodeId: ids[0],
    },
  });
}

const child = box("child", 3);
const parent = box("parent", 20, [child]);
const first = box("first", 0);
const last = box("last", 100);
const root = box("root", 0, [first, parent, last]);
const ids = ["last", "child", "parent", "first"];
const state = initial(root, ids);
assert.deepEqual(normalizeSelection(ids, root), ["last", "parent", "first"]);
const align = { type: "ALIGN_NODES", itemId: "board", direction: "right" } as const;
const aligned = canvasReducer(state, align);
const alignedNodes = getNodeTree(aligned.items[0])!.children!;
assert.deepEqual(alignedNodes.map((n) => n.style.x), [100, 100, 100]);
assert.equal(alignedNodes[1].children![0], child);
assert.equal(canvasReducer(aligned, align), aligned);
assert.equal(canvasReducer(state, { ...align, itemId: "missing" }), state);
const stale = initial(root, ["first", "last", "missing"]);
assert.equal(canvasReducer(stale, align), stale);

// Retain mobile sizing and measured dimensions for non-numeric widths.
first.responsiveOverrides = { mobile: { width: "fill" } };
last.responsiveOverrides = { mobile: { width: "hug" } };
root.style.width = 300;
root.style.padding = { left: 10, right: 20 };
const rects = resolveNodeLayoutRects(ids, root, "mobile", { last: { width: 33, height: 10 } });
assert.deepEqual(rects.map((rect) => rect.width), [33, 10, 10, 270]);

// Count node ID reads to guard against a tree scan per selected element.
function exerciseSelection(count: number, measure: boolean) {
  let reads = 0;
  const nodes = Array.from({ length: count }, (_, i) => {
    const node = box(String(i), i * 10 + (i % 3));
    if (!measure) Object.defineProperty(node, "id", { get() { reads++; return String(i); } });
    return node;
  });
  const selectedIds = nodes.map((node) => node.id);
  const large = initial(box("root", 0, nodes), selectedIds);
  const actions: CanvasAction[] = [
    align,
    { type: "DISTRIBUTE_NODES", itemId: "board", axis: "horizontal" },
    { type: "TIDY_UP_NODES", itemId: "board", nodeIds: selectedIds, gap: 7 },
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

if (process.argv.includes("--benchmark")) exerciseSelection(2000, true);
exerciseSelection(200, false);
console.log("Canvas multi-selection checks passed");
