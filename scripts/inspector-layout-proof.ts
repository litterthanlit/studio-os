/**
 * Proof: the rebuilt Layout section (inspector rebuild, step 2) writes the right model fields.
 *
 * Mounts the real DesignNodeInspector on the real canvasReducer (same harness as
 * proof:inspector-rows) and checks:
 *
 *   (a) the mode row writes display + flexDirection (vertical, horizontal, grid), history first;
 *   (b) an alignment cell writes the mapped justifyContent/alignItems on desktop; on the mobile
 *       artboard it writes only responsiveOverrides.mobile, leaves the base and the desktop
 *       artboard alone, shows the override and resets it; arrow keys move focus between cells;
 *       space-between, stretch and wrap toggle their fields; on a grid a cell writes only alignItems;
 *   (c) the padding link writes all four sides from one field, and unlinked fields write one side;
 *   (d) a split gap "16 24" shows column 24 / row 16, edits keep "row column" exactly, and equal
 *       values collapse to one number;
 *   (e) the templates popover opens from its button, a thumbnail writes gridTemplate, the C field
 *       writes repeat(N, 1fr), and Escape closes the popover with focus back on the button;
 *   (f) on a component instance, mode, alignment, gap, wrap, space-between and template controls
 *       are disabled, while padding (an allowed override) stays enabled.
 *
 * Run: npm run proof:inspector-layout
 */
import assert from "node:assert/strict";
import {
  type FakeElement,
  all,
  byAttr,
  document,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

async function main() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { findDesignNodeById } = await import("../lib/canvas/design-node");
  const { DesignNodeInspector } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;
  type DesignNodeStyle = import("../lib/canvas/design-node").DesignNodeStyle;
  type ComponentMaster = import("../lib/canvas/design-node").ComponentMaster;

  const stackStyle = (): DesignNodeStyle => ({
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "center",
    gap: 16,
    padding: { top: 8, right: 12, bottom: 8, left: 12 },
  });
  const artboard = (id: string, breakpoint: "desktop" | "mobile", children: DesignNode[]): ArtboardItem => ({
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: breakpoint === "mobile" ? 375 : 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint,
    name: id,
    pageTree: { id: `${id}-root`, type: "frame", name: "Page", style: { width: "fill" }, children },
  });
  const master: ComponentMaster = {
    id: "master-1",
    name: "Card",
    category: "card",
    source: "user",
    tree: { id: "master-root", type: "frame", name: "Card", style: { display: "flex" }, children: [] },
    version: 1,
    createdAt: "2026-11-23T00:00:00.000Z",
    updatedAt: "2026-11-23T00:00:00.000Z",
  };
  const initial = {
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    components: [master],
    items: [
      artboard("desk", "desktop", [
        { id: "stack", type: "frame", name: "Stack", style: stackStyle(), children: [] },
        { id: "split", type: "frame", name: "Split gap", style: { display: "flex", flexDirection: "row", gap: "16 24" }, children: [] },
        { id: "grid", type: "frame", name: "Grid", style: { display: "grid", gridTemplate: "repeat(3, 1fr)", justifyContent: "center" }, children: [] },
        {
          id: "inst",
          type: "frame",
          name: "Card instance",
          style: {},
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
      ]),
      artboard("mob", "mobile", [{ id: "stack", type: "frame", name: "Stack", style: stackStyle(), children: [] }]),
    ],
  };

  let current: CanvasReducerState = createInitialReducerState(initial);
  let target = { itemId: "desk", nodeId: "stack" };
  let rerender: () => void = () => {};

  function Harness() {
    const [state, dispatch] = React.useReducer(
      canvasReducer as (state: CanvasReducerState, action: CanvasAction) => CanvasReducerState,
      current,
    );
    current = state;
    const [, force] = React.useState(0);
    rerender = () => force((n) => n + 1);
    const item = state.items.find((i) => i.id === target.itemId) as ArtboardItem;
    const node = findDesignNodeById(item.pageTree as DesignNode, target.nodeId)!;
    const value = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value },
      React.createElement(DesignNodeInspector, {
        key: `${target.itemId}/${target.nodeId}`,
        artboard: item,
        nodes: [node],
        documentColors: [],
      }),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as globalThis.HTMLElement);
  await act(async () => root.render(React.createElement(Harness)));

  const show = async (itemId: string, nodeId: string) => {
    target = { itemId, nodeId };
    await act(async () => rerender());
  };
  const nodeOf = (itemId: string, nodeId: string) => {
    const item = current.items.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const historyBefore = (itemId: string, nodeId: string) => {
    const entry = current.history.entries.at(-1)!;
    const item = entry.stateBefore.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const layout = () => {
    const el = first(container, byAttr("data-inspector-section", "Layout"));
    assert.ok(el, "Layout section renders");
    return el;
  };
  const button = (label: string) => {
    const el = first(layout(), (e) => e.tagName === "BUTTON" && e.getAttribute("aria-label") === label);
    assert.ok(el, `button "${label}" renders`);
    return el;
  };
  const field = (label: string) => {
    const el = first(layout(), byAttr("data-inspector-field", label));
    assert.ok(el, `field "${label}" renders`);
    return el;
  };
  const input = (label: string) => first(field(label), (e) => e.tagName === "INPUT")!;
  const cells = () => all(layout(), byAttr("data-align-cell"));
  const pressed = () => cells().map((c) => c.getAttribute("aria-pressed") === "true");

  type Handler = "onChange" | "onClick" | "onKeyDown" | "onBlur";
  const fire = async (el: FakeElement, handler: Handler, extra: Record<string, unknown> = {}) => {
    const t = { value: (extra.value as string) ?? "", checked: false };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({ ...noopEvent, target: t, currentTarget: t, nativeEvent: {}, ...extra });
    });
  };
  const click = (el: FakeElement) => fire(el, "onClick");
  const type = (el: FakeElement, value: string) => fire(el, "onChange", { value });

  const results: string[] = [];

  // ── (a) mode row ───────────────────────────────────────────────────────────
  await show("desk", "stack");
  const modeGroup = first(layout(), byAttr("data-inspector-segmented", "Layout mode"));
  assert.ok(modeGroup, "mode row renders");
  assert.deepEqual(
    all(modeGroup, (e) => e.tagName === "BUTTON").map((b) => b.getAttribute("aria-label")),
    ["Vertical stack", "Horizontal stack", "Grid"],
    "mode row offers vertical, horizontal, grid (no Free)",
  );
  let before = current.history.entries.length;
  await click(button("Horizontal stack"));
  assert.equal(nodeOf("desk", "stack").style.flexDirection, "row", "Horizontal stack writes flexDirection row");
  assert.equal(nodeOf("desk", "stack").style.display, "flex", "Horizontal stack writes display flex");
  assert.equal(current.history.entries.length, before + 1, "mode change pushes one history entry");
  assert.equal(historyBefore("desk", "stack").style.flexDirection, "column", "history holds the value before the change");
  await click(button("Grid"));
  assert.equal(nodeOf("desk", "stack").style.display, "grid", "Grid writes display grid");
  await click(button("Vertical stack"));
  assert.deepEqual(
    [nodeOf("desk", "stack").style.display, nodeOf("desk", "stack").style.flexDirection],
    ["flex", "column"],
    "Vertical stack writes display flex + flexDirection column",
  );
  results.push("(a) mode row: vertical/horizontal/grid write display + flexDirection, one history entry each, pushed before the change");

  // ── (b) alignment grid ─────────────────────────────────────────────────────
  // Column stack, justify center + align center → the middle cell only.
  assert.deepEqual(pressed(), [false, false, false, false, true, false, false, false, false], "center/center lights the middle cell");
  assert.equal(cells().length, 9, "nine cells");
  assert.ok(cells().every((c) => /^Align /.test(c.getAttribute("aria-label") ?? "")), "every cell has an aria-label");
  before = current.history.entries.length;
  await click(cells()[2]); // top right
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "flex-start", "column stack, top-right cell: justify start (row 0)");
  assert.equal(nodeOf("desk", "stack").style.alignItems, "flex-end", "column stack, top-right cell: align end (column 2)");
  assert.equal(current.history.entries.length, before + 1, "cell click pushes one history entry");
  assert.equal(historyBefore("desk", "stack").style.justifyContent, "center", "history recorded the alignment before the click");
  assert.ok(pressed()[2] && pressed().filter(Boolean).length === 1, "the clicked cell is now the lit one");
  await click(button("Horizontal stack"));
  await click(cells()[6]); // bottom left in a row
  assert.deepEqual(
    [nodeOf("desk", "stack").style.justifyContent, nodeOf("desk", "stack").style.alignItems],
    ["flex-start", "flex-end"],
    "row stack, bottom-left cell: justify start (column 0), align end (row 2)",
  );
  // Keyboard: arrows move focus, not the value.
  const grid = first(layout(), byAttr("data-alignment-grid"))!;
  await fire(cells()[6], "onFocus" as Handler);
  let arrowStopped = false;
  await fire(grid, "onKeyDown", { key: "ArrowRight", stopPropagation: () => (arrowStopped = true) });
  assert.ok(arrowStopped, "arrow keys stop at the grid (the canvas handler would nudge the node)");
  assert.equal(document.activeElement, cells()[7], "ArrowRight moves focus to the next cell");
  await fire(grid, "onKeyDown", { key: "ArrowUp" });
  assert.equal(document.activeElement, cells()[4], "ArrowUp moves focus to the cell above");
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "flex-start", "arrow keys do not write");
  assert.equal(reactProps(cells()[4]).tabIndex, 0, "the focused cell is the tab stop");
  // Toggles.
  await click(button("Space between"));
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "space-between", "Space between writes space-between");
  assert.deepEqual(pressed(), [false, false, false, false, false, false, true, true, true], "space-between lights the bottom row in a row stack");
  await click(cells()[1]);
  assert.deepEqual(
    [nodeOf("desk", "stack").style.justifyContent, nodeOf("desk", "stack").style.alignItems],
    ["space-between", "flex-start"],
    "with space-between a cell writes only alignItems",
  );
  await click(button("Space between"));
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "flex-start", "Space between off writes flex-start");
  await click(button("Stretch"));
  assert.equal(nodeOf("desk", "stack").style.alignItems, "stretch", "Stretch writes alignItems stretch");
  assert.deepEqual(pressed(), [true, false, false, true, false, false, true, false, false], "stretch lights the cross-axis line");
  await click(button("Wrap"));
  assert.equal(nodeOf("desk", "stack").style.flexWrap, "wrap", "Wrap writes flexWrap wrap");
  await click(button("Wrap"));
  assert.equal(nodeOf("desk", "stack").style.flexWrap, "nowrap", "Wrap off writes nowrap");

  // Mobile: only the override.
  await show("mob", "stack");
  const deskBefore = JSON.stringify(nodeOf("desk", "stack"));
  await click(cells()[8]); // bottom right, column stack
  const mob = nodeOf("mob", "stack");
  assert.equal(mob.responsiveOverrides?.mobile?.justifyContent, "flex-end", "mobile click writes the mobile justify override");
  assert.equal(mob.responsiveOverrides?.mobile?.alignItems, "flex-end", "mobile click writes the mobile align override");
  assert.equal(mob.style.justifyContent, "center", "mobile click leaves the base justify");
  assert.equal(mob.style.alignItems, "center", "mobile click leaves the base align");
  assert.equal(JSON.stringify(nodeOf("desk", "stack")), deskBefore, "mobile click leaves the desktop artboard untouched");
  assert.ok(pressed()[8] && pressed().filter(Boolean).length === 1, "the grid shows the mobile override, not the base");
  const resetBtn = first(layout(), (e) => e.getAttribute("aria-label") === "Reset alignment override");
  assert.ok(resetBtn, "overridden alignment shows its reset");
  await click(resetBtn);
  assert.equal(nodeOf("mob", "stack").responsiveOverrides?.mobile?.justifyContent, undefined, "reset clears the justify override");
  assert.equal(nodeOf("mob", "stack").responsiveOverrides?.mobile?.alignItems, undefined, "reset clears the align override");
  assert.ok(pressed()[4], "after reset the grid shows the base centre again");

  // Grid container: a cell writes only alignItems.
  await show("desk", "grid");
  assert.equal(first(layout(), byAttr("data-alignment-grid"))?.getAttribute("data-alignment-grid"), "grid", "grid mode grid renders");
  assert.ok(first(layout(), (e) => e.getAttribute("aria-label") === "Space between") === null, "no space-between on a grid");
  await click(cells()[5]); // middle row, right column
  assert.equal(nodeOf("desk", "grid").style.alignItems, "center", "grid cell writes alignItems from its row");
  assert.equal(nodeOf("desk", "grid").style.justifyContent, "center", "grid cell leaves justifyContent as it was");
  assert.deepEqual(pressed(), [false, false, false, true, true, true, false, false, false], "grid lights the whole row");
  results.push(
    "(b) alignment: cells write justify/align by direction with history first; arrows move focus only; space-between, stretch " +
      "and wrap toggle their fields; mobile writes only the mobile override (desktop untouched) and resets; grid writes alignItems only",
  );

  // ── (c) padding link ───────────────────────────────────────────────────────
  await show("desk", "stack");
  assert.equal(first(layout(), byAttr("data-layout-padding"))?.getAttribute("data-layout-padding"), "sides", "unequal sides start unlinked");
  await type(input("Top padding"), "5");
  assert.deepEqual(nodeOf("desk", "stack").style.padding, { top: 5, right: 12, bottom: 8, left: 12 }, "Top padding writes only top");
  await click(button("Same padding on all sides"));
  assert.equal(first(layout(), byAttr("data-layout-padding"))?.getAttribute("data-layout-padding"), "linked", "link toggle shows one field");
  assert.equal(nodeOf("desk", "stack").style.padding?.top, 5, "toggling the link writes nothing");
  assert.equal(reactProps(input("Padding, all sides")).placeholder, "Mixed", "linked field says Mixed for unequal sides");
  await type(input("Padding, all sides"), "20");
  assert.deepEqual(nodeOf("desk", "stack").style.padding, { top: 20, right: 20, bottom: 20, left: 20 }, "linked field writes all four sides");
  results.push("(c) padding: one side writes one side; the link toggle writes nothing; the linked field writes all four sides");

  // ── (d) split gap ──────────────────────────────────────────────────────────
  await show("desk", "split");
  assert.equal(String(reactProps(input("Column gap")).value), "24", '"16 24" shows column gap 24');
  assert.equal(String(reactProps(input("Row gap")).value), "16", '"16 24" shows row gap 16');
  await type(input("Column gap"), "30");
  assert.equal(nodeOf("desk", "split").style.gap, "16 30", 'column edit keeps "row column"');
  await type(input("Row gap"), "30");
  assert.equal(nodeOf("desk", "split").style.gap, 30, "equal gaps collapse to one number");
  await type(input("Column gap"), "24");
  await type(input("Row gap"), "16");
  assert.equal(nodeOf("desk", "split").style.gap, "16 24", '"16 24" round-trips exactly');
  results.push('(d) gap: "16 24" shows column 24 / row 16; edits keep "row column"; equal values write one number');

  // ── (e) templates popover ──────────────────────────────────────────────────
  await show("desk", "grid");
  const templatesButton = () => first(layout(), byAttr("data-grid-templates-button"))!;
  assert.ok(first(layout(), byAttr("data-grid-templates")) === null, "popover starts closed");
  await click(templatesButton());
  const panel = first(layout(), byAttr("data-grid-templates"));
  assert.ok(panel, "Templates opens the popover");
  assert.equal(all(panel, (e) => e.tagName === "BUTTON").length, 10, "popover shows the ten template thumbnails");
  before = current.history.entries.length;
  await click(first(panel, (e) => e.tagName === "BUTTON" && e.getAttribute("title") === "2:1")!);
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "2fr 1fr", "the 2:1 thumbnail writes gridTemplate");
  assert.equal(current.history.entries.length, before + 1, "a thumbnail pushes one history entry");
  assert.equal(historyBefore("desk", "grid").style.gridTemplate, "repeat(3, 1fr)", "history holds the template before");
  // The key bubbles from the button or a thumbnail to the popover's wrapper.
  let escStopped = false;
  await fire(templatesButton().parentNode as FakeElement, "onKeyDown", { key: "Escape", stopPropagation: () => (escStopped = true) });
  assert.ok(first(layout(), byAttr("data-grid-templates")) === null, "Escape closes the popover");
  assert.ok(escStopped, "Escape stops at the popover (the canvas handler would deselect the node)");
  assert.equal(document.activeElement, templatesButton(), "focus returns to the Templates button");
  assert.equal(String(reactProps(input("Grid columns")).value), "2fr 1fr", "C shows a custom template as written");
  await type(input("Grid columns"), "4");
  await fire(input("Grid columns"), "onBlur");
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "repeat(4, 1fr)", "C = 4 writes repeat(4, 1fr)");
  assert.equal(String(reactProps(input("Grid columns")).value), "4", "C shows the count back");
  results.push("(e) templates: the popover shows ten thumbnails, one writes gridTemplate with history first, Escape closes it and focus returns; C writes repeat(N, 1fr)");

  // ── (f) instance-forbidden fields ──────────────────────────────────────────
  await show("desk", "inst");
  const modeButtons = all(first(layout(), byAttr("data-inspector-segmented", "Layout mode"))!, (e) => e.tagName === "BUTTON");
  assert.ok(modeButtons.every((b) => reactProps(b).disabled === true), "instance: mode buttons are disabled");
  assert.ok(cells().every((c) => reactProps(c).disabled === true), "instance: alignment cells are disabled");
  assert.equal(first(layout(), byAttr("data-alignment-grid"))?.getAttribute("title"), "Controlled by master component", "instance: grid says why");
  for (const label of ["Space between", "Stretch", "Wrap"]) {
    assert.equal(reactProps(button(label)).disabled, true, `instance: ${label} is disabled`);
  }
  for (const label of ["Column gap", "Row gap", "Flex grow", "Flex shrink"]) {
    assert.equal(field(label).getAttribute("data-disabled"), "true", `instance: ${label} is disabled`);
  }
  const padLabels = all(layout(), byAttr("data-inspector-field")).map((f) => f.getAttribute("data-inspector-field")!).filter((l) => /padding/i.test(l));
  assert.ok(padLabels.length > 0 && padLabels.every((l) => field(l).getAttribute("data-disabled") !== "true"), "instance: padding stays enabled");
  results.push("(f) instance: mode, alignment cells, space-between, stretch, wrap, gap and grow/shrink are disabled with the master title; padding stays enabled");

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log("inspector-layout proof: 6/6 checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-layout proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
