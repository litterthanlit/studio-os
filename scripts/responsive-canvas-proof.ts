/**
 * Mobile artboards show their mobile overrides, and edits on them land there.
 *
 * 1. resolveBreakpointTree merges responsiveOverrides.mobile over style (what export HTML's
 *    media query does); desktop returns the same tree; untouched subtrees keep identity.
 * 2. Server-rendered canvas markup for a mobile artboard uses the override values.
 * 3. UPDATE_NODE_STYLE on a mobile artboard writes responsiveOverrides.mobile even when the
 *    editor toggle is on desktop; on a desktop artboard it writes the base style.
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
  const { canvasReducer } = await import("../lib/canvas/canvas-reducer");
  const base = createEmptyCanvas();
  let state: UnifiedCanvasState = {
    ...base,
    activeBreakpoint: "desktop",
    items: [
      { id: "ab-desktop", kind: "artboard", siteId: "site-1", name: "Home", breakpoint: "desktop", pageTree: structuredClone(page), x: 0, y: 0, width: 1440, height: 900, rotation: 0, zIndex: 0, locked: false },
      { id: "ab-mobile", kind: "artboard", siteId: "site-1", name: "Home", breakpoint: "mobile", pageTree: structuredClone(page), x: 1600, y: 0, width: 375, height: 900, rotation: 0, zIndex: 1, locked: false },
    ] as UnifiedCanvasState["items"],
  } as UnifiedCanvasState;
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

  console.log("responsive-canvas proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
