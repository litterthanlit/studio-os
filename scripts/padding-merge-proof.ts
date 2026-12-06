/**
 * Proof gate: inspector padding edits merge per side with each node's own padding.
 *
 * 1. The inspector's payload (buildPaddingStylePatch) carries only the changed sides, and
 *    that payload through UPDATE_NODE_STYLE_BATCH on two nodes with different top/bottom sets
 *    left/right on both and keeps each node's own top/bottom.
 * 2. UPDATE_NODE_STYLE on a desktop artboard merges a one-side patch into the base padding;
 *    a side set to `undefined` is cleared (the renderer drops it).
 * 3. On a mobile artboard the patch merges into the existing mobile override and never copies
 *    desktop values over the override's sides; a node with no padding override starts from its
 *    base padding, so the resolved (rendered) tree keeps every untouched side.
 * 4. Non-padding keys still replace, and a patch with no `padding` leaves padding alone.
 * 5. The inspector's updatePaddingPatch builds basePatch = buildPaddingStylePatch(patch) and every
 *    style write sends basePatch (bare, or through withAutoDetachedBindings(basePatch, ...)); it
 *    never spreads the primary node's padding into the payload (source check; client-only component).
 *
 * Run: npm run proof:padding-merge
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { DesignNode } from "../lib/canvas/design-node";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { buildPaddingStylePatch, canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { createEmptyCanvas, type UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";

const page = (): DesignNode => ({
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", width: 1440 },
  children: [
    {
      id: "a",
      type: "frame",
      name: "A",
      style: { padding: { top: 10, right: 1, bottom: 20, left: 1 } },
      responsiveOverrides: { mobile: { padding: { top: 4, right: 2, bottom: 6, left: 2 } } },
      children: [],
    },
    {
      id: "b",
      type: "frame",
      name: "B",
      style: { padding: { top: 30, right: 3, bottom: 40, left: 3 } },
      children: [],
    },
  ],
});

function makeState() {
  return createInitialReducerState({
    ...createEmptyCanvas(),
    activeBreakpoint: "desktop",
    items: [
      { id: "ab-desktop", kind: "artboard", name: "Home", breakpoint: "desktop", pageTree: page(), x: 0, y: 0, width: 1440, height: 900, zIndex: 0, locked: false },
      { id: "ab-mobile", kind: "artboard", name: "Home", breakpoint: "mobile", pageTree: page(), x: 1600, y: 0, width: 375, height: 900, zIndex: 1, locked: false },
    ] as UnifiedCanvasState["items"],
  });
}

type State = ReturnType<typeof makeState>;
const nodeOf = (state: State, itemId: string, nodeId: string): DesignNode => {
  const tree = (state.items.find((item) => item.id === itemId) as { pageTree: DesignNode }).pageTree;
  return tree.children!.find((child) => child.id === nodeId)!;
};

function testBatchKeepsEachNodesSides() {
  const payload = buildPaddingStylePatch({ left: 16, right: 16 });
  assert.deepEqual(payload, { padding: { left: 16, right: 16 } }, "the inspector payload carries only the changed sides");
  assert.deepEqual(Object.keys(payload), ["padding"]);
  const cleared = buildPaddingStylePatch({ left: undefined });
  assert.ok("left" in cleared.padding! && cleared.padding!.left === undefined, "a cleared side stays in the payload as undefined");

  let state = makeState();
  state = canvasReducer(state, {
    type: "UPDATE_NODE_STYLE_BATCH",
    itemId: "ab-desktop",
    nodeIds: ["a", "b"],
    style: payload,
  });
  assert.deepEqual(nodeOf(state, "ab-desktop", "a").style.padding, { top: 10, right: 16, bottom: 20, left: 16 });
  assert.deepEqual(nodeOf(state, "ab-desktop", "b").style.padding, { top: 30, right: 16, bottom: 40, left: 16 });
  console.log("[proof] 1. the inspector payload holds only changed sides; through the batch action each node keeps its own top/bottom");
}

function testDesktopSingleMerges() {
  let state = makeState();
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-desktop", nodeId: "b", style: { padding: { top: 8 } } });
  assert.deepEqual(nodeOf(state, "ab-desktop", "b").style.padding, { top: 8, right: 3, bottom: 40, left: 3 });
  assert.equal(nodeOf(state, "ab-desktop", "b").responsiveOverrides, undefined, "desktop edit writes no override");

  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-desktop", nodeId: "b", style: { padding: { left: undefined } } });
  const cleared = nodeOf(state, "ab-desktop", "b");
  assert.equal(cleared.style.padding?.left, undefined, "an undefined side is cleared");
  assert.equal(cleared.style.padding?.right, 3);
  const css = designStyleToCSS(cleared.style);
  assert.equal(css.paddingLeft, undefined, "the renderer leaves a cleared side unset");
  assert.equal(css.paddingTop, 8);
  console.log("[proof] 2. single desktop patch merges into the base padding; an undefined side clears");
}

function testMobileMergesIntoOverride() {
  let state = makeState();
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-mobile", nodeId: "a", style: { padding: { left: 12 } } });
  const a = nodeOf(state, "ab-mobile", "a");
  assert.deepEqual(a.responsiveOverrides?.mobile?.padding, { top: 4, right: 2, bottom: 6, left: 12 }, "override sides are kept, desktop values are not copied");
  assert.deepEqual(a.style.padding, { top: 10, right: 1, bottom: 20, left: 1 }, "base padding is untouched");

  state = canvasReducer(state, {
    type: "UPDATE_NODE_STYLE_BATCH",
    itemId: "ab-mobile",
    nodeIds: ["a", "b"],
    style: { padding: { top: 0 } },
  });
  assert.deepEqual(nodeOf(state, "ab-mobile", "a").responsiveOverrides?.mobile?.padding, { top: 0, right: 2, bottom: 6, left: 12 });
  const b = nodeOf(state, "ab-mobile", "b");
  assert.deepEqual(b.responsiveOverrides?.mobile?.padding, { top: 0, right: 3, bottom: 40, left: 3 }, "a first override starts from the node's base padding");
  assert.deepEqual(b.style.padding, { top: 30, right: 3, bottom: 40, left: 3 });

  const tree = (state.items.find((item) => item.id === "ab-mobile") as { pageTree: DesignNode }).pageTree;
  const resolved = resolveBreakpointTree(tree, "mobile");
  assert.deepEqual(resolved.children![1]!.style.padding, { top: 0, right: 3, bottom: 40, left: 3 }, "rendered mobile padding keeps untouched sides");
  console.log("[proof] 3. mobile patch merges into the existing override without copying desktop sides");
}

function testOtherKeysUnchanged() {
  let state = makeState();
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE_BATCH", itemId: "ab-desktop", nodeIds: ["a", "b"], style: { gap: 12 } });
  assert.equal(nodeOf(state, "ab-desktop", "a").style.gap, 12);
  assert.deepEqual(nodeOf(state, "ab-desktop", "b").style.padding, { top: 30, right: 3, bottom: 40, left: 3 }, "no padding key, padding untouched");
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-desktop", nodeId: "a", style: { padding: undefined } });
  assert.equal(nodeOf(state, "ab-desktop", "a").style.padding, undefined, "padding: undefined still removes padding");
  console.log("[proof] 4. non-padding keys replace; padding: undefined removes padding");
}

function testInspectorUsesPayloadHelper() {
  const src = readFileSync(new URL("../app/canvas-v1/components/inspector/DesignNodeInspector.tsx", import.meta.url), "utf8");
  const start = src.indexOf("function updatePaddingPatch(");
  assert.ok(start >= 0, "updatePaddingPatch exists in DesignNodeInspector.tsx");
  const body = src.slice(start, src.indexOf("\n  }\n", start));
  assert.match(body, /const basePatch = buildPaddingStylePatch\(patch\);/, "updatePaddingPatch builds basePatch with buildPaddingStylePatch(patch)");
  // Every write goes out as basePatch, bare or wrapped by withAutoDetachedBindings(basePatch, ...).
  const writes = [...body.matchAll(/(?:batchUpdate\.updateStyle|writeNodeStyle)\(/g)];
  assert.ok(writes.length > 0, "updatePaddingPatch writes styles");
  for (const write of writes) {
    const args = body.slice(write.index + write[0].length);
    const payload = /^(?:node,\s*)?(?:basePatch\b|withAutoDetachedBindings\(basePatch,)/;
    assert.match(args, payload, `every ${write[0]}...) in updatePaddingPatch sends basePatch`);
  }
  assert.doesNotMatch(body, /style\.padding/, "updatePaddingPatch does not spread the primary node's padding");
  console.log("[proof] 5. the inspector sends buildPaddingStylePatch(patch), not the primary node's padding");
}

function main() {
  testBatchKeepsEachNodesSides();
  testDesktopSingleMerges();
  testMobileMergesIntoOverride();
  testOtherKeysUnchanged();
  testInspectorUsesPayloadHelper();
  console.log("proof:padding-merge passed (5/5)");
}

main();
