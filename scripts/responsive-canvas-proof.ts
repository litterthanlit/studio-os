/**
 * Mobile artboards show their mobile overrides, and edits on them land there.
 *
 * 1. resolveBreakpointTree merges responsiveOverrides.mobile over style (what export HTML's
 *    media query does); desktop returns the same tree; untouched subtrees keep identity.
 * 2. Server-rendered canvas markup for a mobile artboard uses the override values.
 * 3. UPDATE_NODE_STYLE on a mobile artboard writes responsiveOverrides.mobile even when the
 *    editor toggle is on desktop; on a desktop artboard it writes the base style.
 * 4. UPDATE_NODE with siteContentPatch mirrors only those content fields to same-siteId artboards;
 *    one undo restores both; artboards without a siteId never sync.
 *
 * Run: npm run proof:responsive-canvas
 */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DesignNode } from "../lib/canvas/design-node";
import { artboardBreakpoint, resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { createEmptyCanvas, type UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";
import { ComposeDocumentViewV6 } from "../app/canvas-v1/components/ComposeDocumentViewV6";

const cards: DesignNode = {
  id: "cards",
  type: "frame",
  name: "Cards",
  style: { display: "flex", flexDirection: "row", gap: 24 },
  responsiveOverrides: { mobile: { flexDirection: "column", gap: 12 } },
  children: [
    { id: "card-title", type: "text", name: "Title", style: { fontSize: 40 }, responsiveOverrides: { mobile: { fontSize: 28 } }, content: { text: "Country sourdough" } },
    { id: "card-body", type: "text", name: "Body", style: { fontSize: 16 }, content: { text: "Baked before sunrise." } },
  ],
};
const page: DesignNode = {
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", width: 1440 },
  responsiveOverrides: { mobile: { width: 375 } },
  children: [{ id: "nav", type: "frame", name: "Nav", style: { display: "flex" }, children: [] }, cards],
};

async function main() {
  // 1. Resolution.
  assert.equal(resolveBreakpointTree(page, "desktop"), page, "desktop is the tree itself");
  const mobile = resolveBreakpointTree(page, "mobile");
  assert.equal(mobile.style.width, 375);
  const mobileCards = mobile.children![1]!;
  assert.equal(mobileCards.style.flexDirection, "column");
  assert.equal(mobileCards.style.gap, 12);
  assert.equal(mobileCards.children![0]!.style.fontSize, 28);
  assert.equal(mobile.children![0], page.children![0], "a subtree without overrides keeps its identity");
  assert.equal(mobileCards.children![1], cards.children![1], "a leaf without overrides keeps its identity");
  assert.equal(page.style.width, 1440, "the input is not mutated");
  assert.equal(artboardBreakpoint({ breakpoint: "mobile" }, "desktop"), "mobile");
  assert.equal(artboardBreakpoint({ breakpoint: "desktop" }, "mobile"), "mobile");
  assert.equal(artboardBreakpoint({ breakpoint: "desktop" }, undefined), "desktop");
  console.log("[proof] 1. mobile overrides merge over style; desktop and untouched subtrees keep identity");

  // 2. What the canvas draws for a mobile artboard.
  const markup = renderToStaticMarkup(React.createElement(ComposeDocumentViewV6, { tree: mobile, interactive: false }));
  assert.match(markup, /data-node-id="cards"[^>]*flex-direction:column/, "cards stack on mobile");
  assert.match(markup, /data-node-id="card-title"[^>]*font-size:28px/, "mobile title size");
  console.log("[proof] 2. canvas markup for the mobile artboard uses the override values");

  // 3. Edits land where the artboard reads them.
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const base = createEmptyCanvas();
  let state = createInitialReducerState({
    ...base,
    activeBreakpoint: "desktop",
    items: [
      { id: "ab-desktop", kind: "artboard", siteId: "site-1", name: "Home", breakpoint: "desktop", pageTree: structuredClone(page), x: 0, y: 0, width: 1440, height: 900, zIndex: 0, locked: false },
      { id: "ab-mobile", kind: "artboard", siteId: "site-1", name: "Home", breakpoint: "mobile", pageTree: structuredClone(page), x: 1600, y: 0, width: 375, height: 900, zIndex: 1, locked: false },
    ] as UnifiedCanvasState["items"],
  });
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-mobile", nodeId: "card-body", style: { fontSize: 14 } });
  const mobileTree = (state.items.find((item) => item.id === "ab-mobile") as { pageTree: DesignNode }).pageTree;
  const mobileBody = mobileTree.children![1]!.children![1]!;
  assert.equal(mobileBody.responsiveOverrides?.mobile?.fontSize, 14, "mobile artboard edit → mobile override");
  assert.equal(mobileBody.style.fontSize, 16, "the base style is untouched");
  state = canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId: "ab-desktop", nodeId: "card-body", style: { fontSize: 18 } });
  const desktopBody = (state.items.find((item) => item.id === "ab-desktop") as { pageTree: DesignNode }).pageTree.children![1]!.children![1]!;
  assert.equal(desktopBody.style.fontSize, 18, "desktop artboard edit → base style");
  assert.equal(desktopBody.responsiveOverrides, undefined);
  console.log("[proof] 3. a mobile artboard edit writes its mobile override; a desktop edit writes the base style");

  // 4. UPDATE_NODE mirrors only siteContentPatch fields to same-site artboards.
  const formTree = (placeholder: string): DesignNode => ({
    id: "form",
    type: "frame",
    name: "Form",
    style: { display: "flex", flexDirection: "column" },
    children: [{ id: "email", type: "input", name: "Email", style: { fontSize: 16 }, content: { inputType: "email", placeholder } }],
  });
  const artboard = (id: string, siteId: string | undefined, breakpoint: "desktop" | "mobile", placeholder: string, x: number) =>
    ({ id, kind: "artboard", siteId, name: "Form", breakpoint, pageTree: formTree(placeholder), x, y: 0, width: breakpoint === "mobile" ? 375 : 1440, height: 900, zIndex: 0, locked: false });
  let syncState = createInitialReducerState({
    ...base,
    activeBreakpoint: "desktop",
    items: [
      artboard("f-desktop", "site-f", "desktop", "Your work email", 0),
      artboard("f-mobile", "site-f", "mobile", "Email", 1600),
      artboard("f-other", "site-g", "mobile", "Other", 3200),
      artboard("f-loose-a", undefined, "desktop", "Loose A", 0),
      artboard("f-loose-b", undefined, "mobile", "Loose B", 1600),
    ] as UnifiedCanvasState["items"],
  });
  const emailOf = (s: typeof syncState, id: string) =>
    (s.items.find((item) => item.id === id) as { pageTree: DesignNode }).pageTree.children![0]!;

  // Plain UPDATE_NODE (no patch) stays on its artboard.
  syncState = canvasReducer(syncState, { type: "UPDATE_NODE", itemId: "f-desktop", nodeId: "email", changes: { content: { ...emailOf(syncState, "f-desktop").content, value: "a@b.co" } } });
  assert.equal(emailOf(syncState, "f-desktop").content?.value, "a@b.co");
  assert.equal(emailOf(syncState, "f-mobile").content?.value, undefined, "plain UPDATE_NODE stays on its artboard");

  // Change only inputState with a patch: sibling keeps its diverged placeholder, value does not leak.
  const beforeSync = syncState;
  syncState = canvasReducer(syncState, { type: "PUSH_HISTORY", description: "Changed input state" });
  syncState = canvasReducer(syncState, {
    type: "UPDATE_NODE",
    itemId: "f-desktop",
    nodeId: "email",
    changes: { content: { ...emailOf(syncState, "f-desktop").content, inputState: "error" }, style: { fontSize: 20 } },
    siteContentPatch: { inputState: "error" },
  });
  assert.equal(emailOf(syncState, "f-desktop").content?.inputState, "error");
  assert.equal(emailOf(syncState, "f-mobile").content?.inputState, "error", "patch mirrors to the same-site artboard");
  assert.equal(emailOf(syncState, "f-mobile").content?.placeholder, "Email", "sibling keeps its diverged placeholder");
  assert.equal(emailOf(syncState, "f-mobile").content?.value, undefined, "fields outside the patch are not copied");
  assert.equal(emailOf(syncState, "f-mobile").style.fontSize, 16, "only content syncs, not style");
  assert.equal(emailOf(syncState, "f-other").content?.inputState, undefined, "a different site is untouched");

  // One undo restores both artboards.
  syncState = canvasReducer(syncState, { type: "UNDO" });
  for (const id of ["f-desktop", "f-mobile"]) {
    assert.deepEqual(emailOf(syncState, id), emailOf(beforeSync, id), `one undo restores ${id}`);
  }

  // Artboards without a siteId never sync.
  syncState = canvasReducer(syncState, {
    type: "UPDATE_NODE",
    itemId: "f-loose-a",
    nodeId: "email",
    changes: { content: { ...emailOf(syncState, "f-loose-a").content, inputState: "focus" } },
    siteContentPatch: { inputState: "focus" },
  });
  assert.equal(emailOf(syncState, "f-loose-a").content?.inputState, "focus");
  assert.equal(emailOf(syncState, "f-loose-b").content?.inputState, undefined, "no sync without a siteId");
  console.log("[proof] 4. UPDATE_NODE siteContentPatch mirrors only the patched content fields to same-site artboards; one undo restores both");

  console.log("responsive-canvas proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
