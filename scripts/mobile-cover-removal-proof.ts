/**
 * Proof gate: clearing a style key on a breakpoint survives a save and reload.
 *
 * The JSON codec drops `undefined`. UPDATE_NODE_STYLE and UPDATE_NODE_STYLE_BATCH therefore
 * use overridePatch to normalize cleared keys, including existing clears left by other writers.
 * A supported key over a set desktop value stores an explicit neutral value (`coverImage: ""`,
 * `opacity: 1`, `background: ""`). Other cleared keys are deleted so they inherit desktop.
 * The checks drive the real reducer and use the storage codec to test save and reload.
 *
 * 1. Removing a desktop cover on a mobile artboard, with the inspector's Remove patch, stores
 *    `coverImage: ""` and no undefined values; after the round trip the resolved mobile frame
 *    has no cover and the desktop frame keeps its cover.
 * 2. Clearing a key with no cleared value (fontSize) deletes it, so it inherits desktop after the
 *    round trip, and an emptied override leaves no `{}` behind; clearing opacity over a desktop
 *    opacity stores the neutral 1.
 * 3. Removing a cover on mobile when desktop has none (absent, "" or null) leaves no key.
 * 4. Removing a cover on desktop clears it from the base style as before.
 * 5. UPDATE_NODE_STYLE_BATCH on a node with a base cover and one without stores "" on the first
 *    and nothing on the second.
 * 6. An unrelated update preserves supported clears left by UPDATE_TEXT_STYLE_SITE through
 *    a save and reload and drops stale keys without a neutral or a desktop value.
 * 7. Clearing `background` on mobile stores what overridePatch (the inspector's rule) gives.
 * 8. RESET_NODE_STYLE_OVERRIDE still deletes the key and drops an emptied override.
 * 9. A padding side cleared on mobile leaves no undefined in the override.
 *
 * The HTML and TSX exports are verified separately by `proof:mobile-cover-export`.
 *
 * Run: npm run proof:mobile-cover-removal
 */
import assert from "node:assert/strict";
import type { DesignNode, DesignNodeStyle } from "../lib/canvas/design-node";
import { overridePatch } from "../lib/canvas/breakpoint-override";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { decodeStoredCanvasState, encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { createEmptyCanvas, type UnifiedCanvasState } from "../lib/canvas/unified-canvas-state";

const COVER = "https://images.example.com/hero.jpg";

/** The patch DesignNodeInspector's "Remove image fill" button sends. */
const REMOVE_COVER_PATCH: Partial<DesignNodeStyle> = {
  coverImage: undefined,
  coverSize: undefined,
  coverPosition: undefined,
  scrimEnabled: undefined,
};

const page = (heroStyle: DesignNode["style"]): DesignNode => ({
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", width: 1440 },
  children: [
    { id: "hero", type: "frame", name: "Hero", style: heroStyle, children: [] },
    { id: "plain", type: "frame", name: "Plain", style: { background: "#FFFFFF", opacity: 0.5 }, children: [] },
    { id: "title", type: "text", name: "Title", style: { fontSize: 48 }, content: { text: "Hello" } },
    { id: "button", type: "button", name: "Button", style: { opacity: 0.5, fontSize: 32 }, content: { label: "Continue" } },
  ],
});

const coverStyle = (): DesignNode["style"] => ({ coverImage: COVER, coverSize: "cover", scrimEnabled: true, minHeight: 400 });

function makeState() {
  return createInitialReducerState({
    ...createEmptyCanvas(),
    activeBreakpoint: "desktop",
    items: [
      { id: "ab-desktop", kind: "artboard", name: "Home", breakpoint: "desktop", pageTree: page(coverStyle()), x: 0, y: 0, width: 1440, height: 900, zIndex: 0, locked: false },
      { id: "ab-mobile", kind: "artboard", name: "Home", breakpoint: "mobile", pageTree: page(coverStyle()), x: 1600, y: 0, width: 375, height: 900, zIndex: 1, locked: false },
    ] as UnifiedCanvasState["items"],
  });
}

type State = ReturnType<typeof makeState>;

const treeOf = (items: UnifiedCanvasState["items"], itemId: string): DesignNode =>
  (items.find((item) => item.id === itemId) as { pageTree: DesignNode }).pageTree;
const childOf = (tree: DesignNode, nodeId: string): DesignNode => tree.children!.find((child) => child.id === nodeId)!;

/** Save and reload the canvas items through the stored-state codec. */
function roundTrip(state: State): UnifiedCanvasState["items"] {
  const decoded = decodeStoredCanvasState(encodeStoredCanvasState({ items: state.items })) as { items: UnifiedCanvasState["items"] };
  return decoded.items;
}

function assertNoUndefined(value: unknown, path: string) {
  if (value === undefined) assert.fail(`${path} is undefined`);
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) assertNoUndefined(child, `${path}.${key}`);
  }
}

function style(state: State, itemId: string, nodeId: string, patch: Partial<DesignNodeStyle>): State {
  return canvasReducer(state, { type: "UPDATE_NODE_STYLE", itemId, nodeId, style: patch });
}

function testMobileCoverRemovalSurvivesSave() {
  const state = style(makeState(), "ab-mobile", "hero", REMOVE_COVER_PATCH);
  const hero = childOf(treeOf(state.items, "ab-mobile"), "hero");
  assert.deepEqual(hero.responsiveOverrides, { mobile: { coverImage: "" } }, "the override stores an explicit empty cover and nothing else");
  assertNoUndefined(hero.responsiveOverrides, "hero.responsiveOverrides");
  assert.equal(hero.style.coverImage, COVER, "the base (desktop) style keeps its cover");

  const items = roundTrip(state);
  const reloaded = childOf(treeOf(items, "ab-mobile"), "hero");
  assert.deepEqual(reloaded.responsiveOverrides, { mobile: { coverImage: "" } }, "the override survives the save unchanged");
  const mobileHero = childOf(resolveBreakpointTree(treeOf(items, "ab-mobile"), "mobile"), "hero");
  assert.ok(!mobileHero.style.coverImage, "after reload the resolved mobile frame has no cover");
  const desktopHero = childOf(resolveBreakpointTree(treeOf(items, "ab-mobile"), "desktop"), "hero");
  assert.equal(desktopHero.style.coverImage, COVER, "after reload the desktop frame keeps its cover");
  assert.equal(childOf(treeOf(items, "ab-desktop"), "hero").style.coverImage, COVER, "the desktop artboard is untouched");

  // The URL input clears with `value || undefined`: same result.
  const viaInput = style(makeState(), "ab-mobile", "hero", { coverImage: undefined });
  assert.deepEqual(childOf(treeOf(viaInput.items, "ab-mobile"), "hero").responsiveOverrides, { mobile: { coverImage: "" } });
  console.log("[proof] 1. removing a desktop cover on mobile stores coverImage \"\" and stays removed after a save and reload");
}

function testClearedKeyInheritsDesktop() {
  let state = makeState();
  state = style(state, "ab-mobile", "plain", { opacity: 0.8 });
  state = style(state, "ab-mobile", "title", { fontSize: 24 });
  state = style(state, "ab-mobile", "plain", { background: "#000000" });
  assert.deepEqual(childOf(treeOf(state.items, "ab-mobile"), "plain").responsiveOverrides, { mobile: { opacity: 0.8, background: "#000000" } });

  state = style(state, "ab-mobile", "plain", { opacity: undefined });
  const plain = childOf(treeOf(state.items, "ab-mobile"), "plain");
  assert.deepEqual(plain.responsiveOverrides, { mobile: { opacity: 1, background: "#000000" } }, "opacity cleared over a desktop 0.5 stores the neutral 1");

  state = style(state, "ab-mobile", "title", { fontSize: undefined });
  const title = childOf(treeOf(state.items, "ab-mobile"), "title");
  assert.ok(!("responsiveOverrides" in title), "an emptied override drops the breakpoint and responsiveOverrides");

  const items = roundTrip(state);
  const mobile = resolveBreakpointTree(treeOf(items, "ab-mobile"), "mobile");
  assert.equal(childOf(mobile, "plain").style.opacity, 1, "after reload mobile keeps the cleared opacity");
  assert.equal(childOf(mobile, "plain").style.background, "#000000", "the untouched override survives");
  assert.equal(childOf(mobile, "title").style.fontSize, 48, "after reload mobile inherits desktop font size");
  const reloadedTitle = childOf(treeOf(items, "ab-mobile"), "title");
  assert.equal(reloadedTitle.responsiveOverrides, undefined, "no empty override is saved");
  assert.ok(!JSON.stringify(reloadedTitle).includes('"mobile":{}'), "no empty {} is saved");
  console.log("[proof] 2. a key with no cleared value is deleted and inherits desktop; opacity stores 1; an emptied override is dropped");
}

function testNoBaseCoverLeavesNoKey() {
  let state = makeState();
  state = style(state, "ab-mobile", "plain", REMOVE_COVER_PATCH);
  const plain = childOf(treeOf(state.items, "ab-mobile"), "plain");
  assert.equal(plain.responsiveOverrides, undefined, "no cover on desktop: nothing is stored");

  state = style(state, "ab-mobile", "plain", { coverImage: COVER, coverSize: "contain" });
  state = style(state, "ab-mobile", "plain", REMOVE_COVER_PATCH);
  const cleared = childOf(treeOf(state.items, "ab-mobile"), "plain");
  assert.equal(cleared.responsiveOverrides, undefined, "a mobile-only cover removed: no coverImage key and no empty override");
  for (const emptyBase of ["", null]) {
    const node = { id: "n", type: "frame", name: "N", style: { coverImage: emptyBase } } as unknown as DesignNode;
    const tree: DesignNode = { id: "root", type: "frame", name: "Root", style: {}, children: [node] };
    let s2 = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [{ id: "m", kind: "artboard", name: "M", breakpoint: "mobile", pageTree: tree, x: 0, y: 0, width: 375, height: 800, zIndex: 0, locked: false }] as UnifiedCanvasState["items"],
    });
    s2 = style(s2, "m", "n", { coverImage: "https://images.example.com/m.jpg" });
    s2 = style(s2, "m", "n", { coverImage: undefined });
    assert.equal(childOf(treeOf(s2.items, "m"), "n").responsiveOverrides, undefined, `base cover ${JSON.stringify(emptyBase)}: the key is deleted`);
  }
  console.log("[proof] 3. removing a mobile cover when desktop has none (absent, \"\" or null) leaves no coverImage key");
}

function testDesktopRemovalUnchanged() {
  const state = style(makeState(), "ab-desktop", "hero", REMOVE_COVER_PATCH);
  const hero = childOf(treeOf(state.items, "ab-desktop"), "hero");
  assert.equal(hero.style.coverImage, undefined, "desktop removal clears the base cover");
  assert.ok("coverImage" in hero.style, "desktop still spreads the patch into style as before");
  assert.equal(hero.style.minHeight, 400, "other desktop keys stay");
  assert.equal(hero.responsiveOverrides, undefined, "desktop removal writes no override");
  const reloaded = childOf(treeOf(roundTrip(state), "ab-desktop"), "hero");
  assert.ok(!reloaded.style.coverImage, "after reload the desktop frame has no cover");
  console.log("[proof] 4. removing a cover on desktop clears the base style as before");
}

function testBatchMixedBases() {
  const state = canvasReducer(makeState(), {
    type: "UPDATE_NODE_STYLE_BATCH",
    itemId: "ab-mobile",
    nodeIds: ["hero", "plain"],
    style: REMOVE_COVER_PATCH,
  });
  const tree = treeOf(state.items, "ab-mobile");
  assert.deepEqual(childOf(tree, "hero").responsiveOverrides, { mobile: { coverImage: "" } }, "batch: the node with a desktop cover stores \"\"");
  assert.equal(childOf(tree, "plain").responsiveOverrides, undefined, "batch: the node without a cover stores nothing");
  const mobile = resolveBreakpointTree(treeOf(roundTrip(state), "ab-mobile"), "mobile");
  assert.ok(!childOf(mobile, "hero").style.coverImage, "batch: no cover on mobile after reload");
  console.log("[proof] 5. the batch action applies the same rule per node");
}

function testLegacyClearsSurviveAnUnrelatedWrite() {
  let state = canvasReducer(makeState(), { type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" });
  state = canvasReducer(state, {
    type: "UPDATE_TEXT_STYLE_SITE",
    itemId: "ab-mobile",
    nodeId: "button",
    style: { opacity: undefined, fontSize: undefined, coverImage: undefined, foreground: "#111111" },
  });
  const resolvedButton = (items: UnifiedCanvasState["items"]) =>
    childOf(resolveBreakpointTree(treeOf(items, "ab-mobile"), "mobile"), "button");
  assert.equal(resolvedButton(state.items).style.opacity ?? 1, 1, "the legacy clear renders at full opacity");

  state = style(state, "ab-mobile", "button", { background: "#FFFFFF" });
  assert.equal(resolvedButton(state.items).style.opacity, 1, "changing the background preserves full opacity");
  const override = childOf(treeOf(state.items, "ab-mobile"), "button").responsiveOverrides?.mobile;
  assert.deepEqual(override, { opacity: 1, foreground: "#111111", background: "#FFFFFF" }, "unsupported and no-base clears are dropped");

  const items = roundTrip(state);
  assert.equal(resolvedButton(items).style.opacity, 1, "the clear survives reload");
  assert.equal(resolvedButton(items).style.fontSize, 32, "the unsupported clear inherits desktop");
  assert.equal(childOf(treeOf(items, "ab-mobile"), "button").style.opacity, 0.5, "desktop opacity is unchanged");
  console.log("[proof] 6. an unrelated update preserves a legacy opacity clear through save and reload");
}

function testBackgroundAgreesWithInspectorRule() {
  const state = style(makeState(), "ab-mobile", "plain", { background: undefined });
  const plain = childOf(treeOf(state.items, "ab-mobile"), "plain");
  const { set, drop } = overridePatch({ background: undefined }, plain.style);
  assert.deepEqual(set, { background: "" });
  assert.deepEqual(drop, []);
  assert.deepEqual(plain.responsiveOverrides, { mobile: set }, "the reducer stores what overridePatch gives");
  assert.equal(childOf(resolveBreakpointTree(treeOf(roundTrip(state), "ab-mobile"), "mobile"), "plain").style.background, "", "mobile background stays cleared after reload");
  console.log("[proof] 7. clearing background on mobile stores \"\", the same as the inspector's rule");
}

function testResetStillCleansUp() {
  let state = style(makeState(), "ab-mobile", "hero", REMOVE_COVER_PATCH);
  state = style(state, "ab-mobile", "hero", { gap: 12 });
  state = canvasReducer(state, { type: "RESET_NODE_STYLE_OVERRIDE", itemId: "ab-mobile", nodeId: "hero", breakpoint: "mobile", property: "coverImage" });
  assert.deepEqual(childOf(treeOf(state.items, "ab-mobile"), "hero").responsiveOverrides, { mobile: { gap: 12 } }, "reset deletes only its key");
  state = canvasReducer(state, { type: "RESET_NODE_STYLE_OVERRIDE", itemId: "ab-mobile", nodeId: "hero", breakpoint: "mobile", property: "gap" });
  const hero = childOf(treeOf(state.items, "ab-mobile"), "hero");
  assert.ok(!("responsiveOverrides" in hero), "the last reset drops responsiveOverrides");
  assert.equal(childOf(resolveBreakpointTree(treeOf(state.items, "ab-mobile"), "mobile"), "hero").style.coverImage, COVER, "the desktop cover shows again");
  console.log("[proof] 8. RESET_NODE_STYLE_OVERRIDE deletes the key and drops an emptied override");
}

function testPaddingSideClearedLeavesNoUndefined() {
  let state = style(makeState(), "ab-mobile", "plain", { padding: { top: 8, right: 8, bottom: 8, left: 8 } });
  state = style(state, "ab-mobile", "plain", { padding: { left: undefined } });
  const override = childOf(treeOf(state.items, "ab-mobile"), "plain").responsiveOverrides;
  assertNoUndefined(override, "plain.responsiveOverrides");
  assert.deepEqual(override, { mobile: { padding: { top: 8, right: 8, bottom: 8 } } }, "the cleared side is left out");
  const desktop = style(makeState(), "ab-desktop", "plain", { padding: { left: undefined } });
  assert.ok("left" in childOf(treeOf(desktop.items, "ab-desktop"), "plain").style.padding!, "desktop padding merge is unchanged");
  console.log("[proof] 9. a padding side cleared on mobile leaves no undefined in the override");
}

function main() {
  testMobileCoverRemovalSurvivesSave();
  testClearedKeyInheritsDesktop();
  testNoBaseCoverLeavesNoKey();
  testDesktopRemovalUnchanged();
  testBatchMixedBases();
  testLegacyClearsSurviveAnUnrelatedWrite();
  testBackgroundAgreesWithInspectorRule();
  testResetStillCleansUp();
  testPaddingSideClearedLeavesNoUndefined();
  console.log("proof:mobile-cover-removal passed (9/9)");
}

main();
