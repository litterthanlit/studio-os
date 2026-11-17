/**
 * Proof gate 2.7 — strip fixes are one undoable step.
 *
 * 1. fixActions puts PUSH_HISTORY before every mutation it records.
 * 2. Applying them through the canvas reducer clears the fixable issues.
 * 3. One UNDO restores the artboard exactly.
 * 4. The heatmap groups issues per node, errors over warnings.
 *
 * Run: npm run proof:verify-fix-history
 */
import assert from "node:assert/strict";
import type { DesignNode } from "../lib/canvas/design-node";
import { createEmptyCanvas, type UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";
import { fixActions } from "../lib/verify/fix-actions";
import { runChecks } from "../lib/verify/scan";
import { heatByNode } from "../app/canvas-v1/components/verify/IssueHeatmap";

const tree: DesignNode = {
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", gap: 24, padding: { top: 48, right: 48, bottom: 48, left: 48 }, background: "#FFFFFF", width: 1440 },
  children: [
    { id: "caption", type: "text", name: "Caption", style: { fontSize: 14, foreground: "#C4C4C4" }, content: { text: "Photographed in Zurich" } },
    { id: "photo", type: "image", name: "Studio at dusk", style: { width: 320, height: 200 }, content: { src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" } },
    { id: "card", type: "frame", name: "Card", style: { padding: { top: 13, right: 24, bottom: 24, left: 24 } }, children: [] },
  ],
};

async function main() {
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const report = runChecks({ tree, breakpoint: "desktop" });
  assert.deepEqual(report.issues.map((issue) => issue.id).sort(), ["alt:photo", "contrast:caption", "spacing:card"]);

  // 1. Order.
  const actions = fixActions("ab1", tree, report.issues);
  assert.equal(actions[0]!.type, "PUSH_HISTORY", "history is pushed before any fix mutates the tree");
  assert.equal(actions.filter((action) => action.type === "PUSH_HISTORY").length, 1, "one history entry for the whole fix set");
  assert.deepEqual(actions.slice(1).map((action) => action.type), ["UPDATE_NODE_STYLE", "UPDATE_NODE", "UPDATE_NODE_STYLE"]);
  console.log(`[proof] 1. ${actions.length} actions: PUSH_HISTORY, then ${actions.slice(1).map((a) => a.type).join(", ")}`);

  // 2. Apply.
  const canvas = createEmptyCanvas();
  let state = createInitialReducerState({
    ...canvas,
    items: [{ id: "ab1", kind: "artboard", siteId: "site-1", name: "Home", breakpoint: "desktop", pageTree: structuredClone(tree), x: 0, y: 0, width: 1440, height: 900, zIndex: 0, locked: false }] as UnifiedCanvasState["items"],
  });
  const before = structuredClone((state.items[0] as { pageTree: DesignNode }).pageTree);
  for (const action of actions) state = canvasReducer(state, action);
  const fixed = (state.items[0] as { pageTree: DesignNode }).pageTree;
  assert.deepEqual(runChecks({ tree: fixed, breakpoint: "desktop" }).issues, [], "fixed artboard passes the checks");
  assert.equal(fixed.children![1]!.content?.alt, "Studio at dusk", "alt fix keeps the image src");
  assert.equal(fixed.children![1]!.content?.src, tree.children![1]!.content?.src);
  console.log("[proof] 2. applied through the reducer: no issues remain; content fixes keep other fields");

  // 3. Undo.
  state = canvasReducer(state, { type: "UNDO" });
  assert.deepEqual((state.items[0] as { pageTree: DesignNode }).pageTree, before, "one UNDO restores the artboard");
  console.log("[proof] 3. one undo restores the artboard exactly");

  // 4. Heatmap grouping.
  const heat = heatByNode([
    { id: "contrast:x", check: "contrast", severity: "error", nodeId: "x", message: "a" },
    { id: "spacing:x", check: "spacing", severity: "warning", nodeId: "x", message: "b" },
    { id: "spacing:y", check: "spacing", severity: "warning", nodeId: "y", message: "c" },
  ]);
  assert.deepEqual(heat.map((h) => [h.nodeId, h.severity, h.issues.length]), [["x", "error", 2], ["y", "warning", 1]]);
  console.log("[proof] 4. heatmap: one box per node, errors win over warnings");

  console.log("verify-fix-history proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
