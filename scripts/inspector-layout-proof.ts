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
 *   (e) the templates popover opens from its button, a thumbnail writes gridTemplate, the Columns
 *       field reads "2 cols" / "33 / 67" at rest and the raw template on focus, writes repeat(N, 1fr)
 *       for a count and fr tracks for a ratio, keeps the editable form after Enter / Escape, rounds
 *       ratios to 100 with equal tracks equal, and Escape closes the popover with focus back on the button;
 *   (f) on a component instance, mode, alignment, gap, wrap, space-between and template controls
 *       are disabled, while padding (an allowed override) stays enabled;
 *   (g) review cases: a justifyContent left on a grid is named and cleared (flex-start override on
 *       mobile); a multi-selection with mixed directions maps the cell per node; a cell keeps
 *       stretch (explicit or unset); on mobile only changed keys become overrides and a repeat click
 *       writes nothing; mobile gap 0 survives a JSON round trip and shows its override.
 *
 *   (h) re-review cases: clearing track alignment in a mixed selection touches only grids; an
 *       override over a base value offers "Reset to desktop"; a mobile multi-select shows and
 *       toggles the primary's mobile values; no-op cells carry a title and a description.
 *
 * Keyboard: keydowns bubble through the real React handlers (pressKey), then through the global
 * canvas keyboard scope (shouldCanvasHandleKey) under an inspector root, as useCanvasKeyboard does.
 * Tab, Escape, Backspace, Delete, Enter and Space from a cell, a toggle, a mode button, the clear
 * button or a thumbnail are not stopped by the section, never reach the canvas handler and keep
 * their browser default; arrows outside the grid are not stopped either, and Cmd+Z still reaches
 * the canvas. The popover focuses its first thumbnail on open, stays open on a blur with no
 * relatedTarget (a mouse click in Safari), and closes when focus moves to another control.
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
  const { STUDIO_INSPECTOR_ROOT_PROPS, shouldCanvasHandleKey } = await import("../app/canvas-v1/hooks/canvas-keyboard-scope");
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
        { id: "grid", type: "frame", name: "Grid", style: { display: "grid", gridTemplate: "repeat(3, 1fr)" }, children: [] },
        { id: "between", type: "frame", name: "Between", style: { display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, children: [] },
        { id: "rowA", type: "frame", name: "Row A", style: { gap: "8 4", display: "flex", flexDirection: "row", justifyContent: "center", alignItems: "center" }, children: [] },
        { id: "colB", type: "frame", name: "Column B", style: { gap: "24 12", display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center" }, children: [] },
        { id: "stretched", type: "frame", name: "Stretched", style: { display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "stretch" }, children: [] },
        { id: "gridJ", type: "frame", name: "Grid J", style: { display: "grid", justifyContent: "space-between" }, children: [] },
        { id: "stackJ", type: "frame", name: "Stack J", style: { display: "flex", flexDirection: "row", justifyContent: "space-between" }, children: [] },
        { id: "both", type: "frame", name: "Both", style: { display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "stretch" }, children: [] },
        { id: "unsetAlign", type: "frame", name: "Unset align", style: { display: "flex", flexDirection: "row" }, children: [] },
        {
          id: "inst",
          type: "frame",
          name: "Card instance",
          style: {},
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
      ]),
      artboard("mob", "mobile", [
        { id: "stack", type: "frame", name: "Stack", style: stackStyle(), children: [] },
        {
          id: "text-with-zero-padding",
          type: "text",
          name: "Text",
          style: { padding: { top: 8, right: 8, bottom: 8, left: 8 } },
          responsiveOverrides: { mobile: { padding: { top: 0, right: 0, bottom: 0, left: 0 } } },
          content: { text: "Text with a mobile padding override" },
        },
        { id: "mgrid", type: "frame", name: "Grid", style: { display: "grid", justifyContent: "space-between" }, children: [] },
        {
          id: "mgrid2",
          type: "frame",
          name: "Grid 2",
          style: { display: "grid", justifyContent: "center" },
          responsiveOverrides: { mobile: { justifyContent: "space-between" } },
          children: [],
        },
        ...["m1", "m2"].map((id) => ({
          id,
          type: "frame" as const,
          name: id,
          style: { display: "flex" as const, flexDirection: "row" as const, alignItems: "center" as const },
          responsiveOverrides: { mobile: { alignItems: "stretch" as const } },
          children: [],
        })),
      ]),
    ],
  };

  let current: CanvasReducerState = createInitialReducerState(initial);
  let target = { itemId: "desk", nodeIds: ["stack"] };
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
    const nodes = target.nodeIds.map((id) => findDesignNodeById(item.pageTree as DesignNode, id)!);
    const value = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value },
      // The inspector root, as InspectorPanelV3 renders it: the canvas keyboard scope reads it.
      React.createElement(
        "div",
        STUDIO_INSPECTOR_ROOT_PROPS,
        React.createElement(DesignNodeInspector, {
          key: `${target.itemId}/${target.nodeIds.join(",")}`,
          artboard: item,
          nodes,
          documentColors: [],
        }),
      ),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as globalThis.HTMLElement);
  await act(async () => root.render(React.createElement(Harness)));

  const show = async (itemId: string, nodeId: string | string[]) => {
    target = { itemId, nodeIds: Array.isArray(nodeId) ? nodeId : [nodeId] };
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

  type Handler = "onChange" | "onClick" | "onKeyDown" | "onBlur" | "onFocus";
  const inside = (el: FakeElement) => first(el, (e) => e.tagName === "BUTTON")!;
  /**
   * Bubbles a keydown from `el` through every ancestor's React onKeyDown, as the browser would,
   * until one stops it. `stoppedLocally` is true when a handler in the inspector stopped it. When
   * nothing did, the event reaches the canvas keyboard handler on window, which asks the global
   * scope (shouldCanvasHandleKey, the same function useCanvasKeyboard calls) whether to act:
   * `reachedCanvas` is that answer.
   */
  const pressKey = async (el: FakeElement, key: string, mods: { metaKey?: boolean } = {}) => {
    let stopped = false;
    let prevented = false;
    const event = {
      key,
      target: el,
      nativeEvent: {},
      preventDefault: () => (prevented = true),
      stopPropagation: () => (stopped = true),
    };
    await act(async () => {
      for (let n: FakeElement | null = el; n && !stopped; n = n.parentNode as FakeElement | null) {
        if (!(n as FakeElement).tagName) break;
        const handler = Object.keys(n).some((k) => k.startsWith("__reactProps$")) ? reactProps(n).onKeyDown : undefined;
        if (typeof handler === "function") (handler as (e: unknown) => void)({ ...event, currentTarget: n });
      }
    });
    const keyEvent = { key, metaKey: mods.metaKey ?? false, ctrlKey: false, altKey: false, shiftKey: false };
    const reachedCanvas =
      !stopped &&
      shouldCanvasHandleKey({ ...keyEvent, target: el as unknown as EventTarget }, document as unknown as Document);
    return { stoppedLocally: stopped, reachedCanvas, prevented };
  };
  const CANVAS_KEYS = ["Tab", "Escape", "Backspace", "Delete", "Enter", " "];
  const assertKeysStay = async (el: FakeElement, what: string) => {
    for (const key of CANVAS_KEYS) {
      const r = await pressKey(el, key);
      // No section-wide stop: the key bubbles to window and the global scope turns it away.
      assert.ok(!r.stoppedLocally, `${JSON.stringify(key)} on ${what} is not stopped inside the inspector`);
      assert.ok(!r.reachedCanvas, `${JSON.stringify(key)} on ${what} does not reach the canvas handler`);
      if (key !== "Escape") assert.ok(!r.prevented, `${JSON.stringify(key)} on ${what} keeps its browser default`);
    }
  };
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
  const modes = all(modeGroup, (e) => e.tagName === "BUTTON");
  assert.deepEqual(
    modes.map((b) => b.getAttribute("aria-label")),
    ["Vertical stack", "Horizontal stack", "Grid"],
    "mode row offers vertical, horizontal, grid (no Free)",
  );
  const assertActiveMode = (label: string) => {
    for (const mode of modes) {
      const active = mode.getAttribute("aria-label") === label;
      assert.equal(mode.getAttribute("aria-pressed"), String(active), `only ${label} is pressed`);
      assert.equal(mode.className.includes("--ed-accent-tint"), active, `only ${label} is tinted`);
    }
  };
  assertActiveMode("Vertical stack");
  let before = current.history.entries.length;
  await click(button("Horizontal stack"));
  assertActiveMode("Horizontal stack");
  assert.equal(nodeOf("desk", "stack").style.flexDirection, "row", "Horizontal stack writes flexDirection row");
  assert.equal(nodeOf("desk", "stack").style.display, "flex", "Horizontal stack writes display flex");
  assert.equal(current.history.entries.length, before + 1, "mode change pushes one history entry");
  assert.equal(historyBefore("desk", "stack").style.flexDirection, "column", "history holds the value before the change");
  await click(button("Grid"));
  assertActiveMode("Grid");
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
  assert.ok(document.activeElement === cells()[7], "ArrowRight moves focus to the next cell");
  await fire(grid, "onKeyDown", { key: "ArrowUp" });
  assert.ok(document.activeElement === cells()[4], "ArrowUp moves focus to the cell above");
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "flex-start", "arrow keys do not write");
  assert.equal(reactProps(cells()[4]).tabIndex, 0, "the focused cell is the tab stop");
  // Tab leaves the grid with the browser's default and never reaches the canvas handler, which
  // would walk the canvas selection; Backspace/Delete would delete the node.
  // Escape and Enter/Space too, from every kind of control in the section.
  await assertKeysStay(cells()[4], "a cell");
  await assertKeysStay(button("Stretch"), "the Stretch toggle");
  await assertKeysStay(button("Wrap"), "the Wrap toggle");
  await assertKeysStay(button("Horizontal stack"), "a mode button");
  // An arrow on a toggle is not the grid's: nothing in the inspector stops it, and the global scope
  // keeps it from nudging the node. Undo from a toggle still reaches the canvas.
  const arrow = await pressKey(button("Stretch"), "ArrowLeft");
  assert.ok(!arrow.stoppedLocally, "arrow keys outside the grid are not stopped inside the inspector");
  assert.ok(!arrow.reachedCanvas, "arrow keys from an inspector toggle do not nudge the node");
  assert.ok((await pressKey(button("Stretch"), "z", { metaKey: true })).reachedCanvas, "Cmd+Z from an inspector toggle reaches the canvas (undo)");
  assert.equal(nodeOf("desk", "stack").style.justifyContent, "flex-start", "Tab/Backspace/Delete do not write");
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
  assert.equal(nodeOf("desk", "grid").style.justifyContent, undefined, "grid cell never writes justifyContent");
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
  assert.ok(document.activeElement === templatesButton(), "focus returns to the Templates button");
  // Opening focuses the first thumbnail; Tab, Backspace and Delete stay away from the canvas
  // handler; focus leaving the popover closes it.
  await click(templatesButton());
  const panel2 = first(layout(), byAttr("data-grid-templates"))!;
  assert.ok(document.activeElement === first(panel2, (e) => e.tagName === "BUTTON"), "opening focuses the first thumbnail");
  for (const key of ["Tab", "Backspace", "Delete"]) {
    const r = await pressKey(inside(panel2), key);
    assert.ok(!r.reachedCanvas, `${key} on a thumbnail does not reach the canvas handler (it would ${key === "Tab" ? "walk" : "delete"} the selection)`);
    assert.ok(!r.prevented, `${key} on a thumbnail keeps its browser default`);
  }
  assert.ok(first(layout(), byAttr("data-grid-templates")), "Tab/Backspace/Delete leave the popover open");
  const wrapper = templatesButton().parentNode as FakeElement;
  await fire(wrapper, "onBlur", { relatedTarget: inside(panel2), currentTarget: wrapper });
  assert.ok(first(layout(), byAttr("data-grid-templates")), "focus moving inside the popover keeps it open");
  // Safari / Firefox-mac: a mouse click on a thumbnail blurs with relatedTarget null first.
  await fire(wrapper, "onBlur", { relatedTarget: null, currentTarget: wrapper });
  assert.ok(first(layout(), byAttr("data-grid-templates")), "a blur with no relatedTarget (mouse click in Safari) keeps the popover open");
  await click(first(first(layout(), byAttr("data-grid-templates"))!, (e) => e.tagName === "BUTTON" && e.getAttribute("title") === "1:2")!);
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "1fr 2fr", "a second thumbnail click applies its template");
  assert.equal(reactProps(first(layout(), byAttr("data-grid-templates"))!).tabIndex, -1, "the panel takes focus on padding clicks (tabIndex -1)");
  await fire(wrapper, "onBlur", { relatedTarget: cells()[0], currentTarget: wrapper });
  assert.ok(first(layout(), byAttr("data-grid-templates")) === null, "focus moving to another control closes the popover");
  const columnsLeading = () => first(field("Grid columns"), byAttr("data-field-leading"))!.textContent.trim();
  assert.equal(String(reactProps(input("Grid columns")).value), "33 / 67", "Columns reads fr tracks as a ratio at rest");
  assert.equal(columnsLeading(), "2 cols", "Columns leads with the track count");
  assert.equal(field("Grid columns").getAttribute("title"), "1fr 2fr", "the raw template stays in the title");
  await fire(input("Grid columns"), "onFocus");
  assert.equal(String(reactProps(input("Grid columns")).value), "1fr 2fr", "focus shows the template as written for editing");
  await type(input("Grid columns"), "4");
  await fire(input("Grid columns"), "onBlur");
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "repeat(4, 1fr)", "Columns = 4 writes repeat(4, 1fr)");
  assert.equal(String(reactProps(input("Grid columns")).value), "Equal", "repeat(4, 1fr) reads as Equal at rest");
  assert.equal(columnsLeading(), "4 cols", "and leads with 4 cols");
  await fire(input("Grid columns"), "onFocus");
  assert.equal(String(reactProps(input("Grid columns")).value), "4", "focus shows the count to edit");
  await type(input("Grid columns"), "40 / 60");
  await fire(input("Grid columns"), "onBlur");
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "40fr 60fr", "a typed ratio writes fr tracks");
  // Enter / Escape keep focus in the field: it must keep the editable form, never the display text.
  const columnsValue = () => String(reactProps(input("Grid columns")).value);
  await fire(input("Grid columns"), "onFocus");
  await type(input("Grid columns"), "4");
  await fire(input("Grid columns"), "onKeyDown", { key: "Enter" });
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "repeat(4, 1fr)", "Enter commits the count");
  assert.equal(columnsValue(), "4", "after Enter the focused field still holds the count, not Equal");
  await type(input("Grid columns"), "42");
  await fire(input("Grid columns"), "onBlur");
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "repeat(42, 1fr)", "typing on after Enter edits the count");
  assert.equal(columnsValue(), "Equal", "blur shows the display again");
  await fire(input("Grid columns"), "onFocus");
  await type(input("Grid columns"), "7");
  await fire(input("Grid columns"), "onKeyDown", { key: "Escape" });
  assert.equal(columnsValue(), "42", "Escape drops the draft and shows the editable count");
  await type(input("Grid columns"), "43");
  await fire(input("Grid columns"), "onBlur");
  assert.equal(nodeOf("desk", "grid").style.gridTemplate, "repeat(43, 1fr)", "typing on after Escape edits the count");
  // Ratios: whole percentages that add to 100, equal tracks equal.
  for (const [template, expected] of [
    ["3fr 3fr 1fr", "43 / 43 / 14"],
    ["1fr 1fr 1fr 3fr", "17 / 17 / 17 / 49"],
    ["0.85fr 1.15fr", "43 / 57"],
  ] as const) {
    await fire(input("Grid columns"), "onFocus");
    await type(input("Grid columns"), template);
    await fire(input("Grid columns"), "onBlur");
    assert.equal(nodeOf("desk", "grid").style.gridTemplate, template, `${template} is stored as typed`);
    assert.equal(columnsValue(), expected, `${template} reads ${expected}`);
    const parts = expected.split(" / ").map(Number);
    assert.equal(parts.reduce((a, b) => a + b, 0), 100, `${template}: the ratio adds to 100`);
  }
  assert.ok(!/[A-Za-z]{2,}/.test(String(nodeOf("desk", "grid").style.gridTemplate).replace(/fr|repeat/g, "")), "no display text reached the template");
  const largeTrack = `1${"0".repeat(308)}fr`;
  for (const [template, leading] of [
    ["[content-start] 1fr [content-end full-start] 2fr", "2 cols"],
    ["repeat(2, minmax(0, 1fr) 2fr)", "4 cols"],
    ["repeat(2, 1fr) repeat(3, 2fr)", "Cols"],
    ["none", "Cols"],
    [`${largeTrack} ${largeTrack} 1fr`, "3 cols"],
    [`1${"0".repeat(309)}fr 1fr`, "2 cols"],
  ] as const) {
    await fire(input("Grid columns"), "onFocus");
    await type(input("Grid columns"), template);
    await fire(input("Grid columns"), "onBlur");
    assert.equal(columnsLeading(), leading, `${template}: column summary reflects the actual tracks`);
    assert.equal(columnsValue(), template, `${template}: preserve CSS when it cannot be summarized as a ratio`);
  }
  results.push("(e) templates: the popover shows ten thumbnails, one writes gridTemplate with history first, Escape closes it and focus returns; Columns reads as count + ratio, focus edits the raw template, N writes repeat(N, 1fr), a ratio writes fr tracks, Enter/Escape keep the editable form, ratios add to 100 with equal tracks equal");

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


  // ── (g) review cases ───────────────────────────────────────────────────────
  // Grid with a justifyContent left from a stack: named, and clearable.
  await show("desk", "between");
  await click(button("Grid"));
  assert.equal(nodeOf("desk", "between").style.justifyContent, "space-between", "switching to grid keeps justifyContent");
  const note = () => first(layout(), byAttr("data-align-note"));
  assert.match(note()?.textContent ?? "", /space-between/, "the grid names the leftover justifyContent");
  await click(first(layout(), byAttr("data-clear-grid-justify"))!);
  assert.equal(nodeOf("desk", "between").style.justifyContent, undefined, "Clear removes it on desktop");
  assert.ok(first(layout(), byAttr("data-clear-grid-justify")) === null, "nothing left to clear");
  // On mobile, clearing a base value writes flex-start into the override (undefined would not save).
  await show("mob", "mgrid");
  assert.match(note()?.textContent ?? "", /space-between/, "mobile grid names the base justifyContent");
  await click(first(layout(), byAttr("data-clear-grid-justify"))!);
  assert.equal(nodeOf("mob", "mgrid").responsiveOverrides?.mobile?.justifyContent, "flex-start", "mobile clear writes flex-start into the override");
  assert.equal(nodeOf("mob", "mgrid").style.justifyContent, "space-between", "mobile clear leaves the base");
  assert.ok(first(layout(), byAttr("data-clear-grid-justify")) === null, "mobile: nothing left to clear");
  results.push("(g1) grid: a leftover justifyContent is named and cleared (undefined on desktop, flex-start override on mobile)");

  // Multi-select with mixed directions maps per node.
  await show("desk", ["rowA", "colB"]);
  before = current.history.entries.length;
  await click(cells()[2]); // top right on screen
  assert.deepEqual(
    [nodeOf("desk", "rowA").style.justifyContent, nodeOf("desk", "rowA").style.alignItems],
    ["flex-end", "flex-start"],
    "row node: top-right is justify end, align start",
  );
  assert.deepEqual(
    [nodeOf("desk", "colB").style.justifyContent, nodeOf("desk", "colB").style.alignItems],
    ["flex-start", "flex-end"],
    "column node: top-right is justify start, align end (not mirrored from the row node)",
  );
  assert.equal(current.history.entries.length, before + 1, "one history entry for the multi-select click");
  results.push("(g2) multi-select with mixed directions: each node gets its own mapping of the clicked cell, one history entry");

  await click(button("Horizontal stack"));
  assert.equal(nodeOf("desk", "colB").style.flexDirection, "row", "the primary mode applies to the other stack");
  before = current.history.entries.length;
  await click(button("Horizontal stack"));
  assert.equal(current.history.entries.length, before, "matching modes produce no history entry");

  await type(input("Row gap"), "10");
  assert.equal(nodeOf("desk", "rowA").style.gap, "10 4");
  assert.equal(nodeOf("desk", "colB").style.gap, "10 12", "row edits preserve different column gaps");
  await show("desk", "colB");
  await type(input("Row gap"), "24");
  await show("desk", ["rowA", "colB"]);
  await type(input("Column gap"), "6");
  assert.equal(nodeOf("desk", "rowA").style.gap, "10 6");
  assert.equal(nodeOf("desk", "colB").style.gap, "24 6", "column edits preserve different row gaps");

  // A cell keeps stretch: explicit and unset alignItems.
  await show("desk", "stretched");
  await click(cells()[6]); // bottom left, column stack
  assert.deepEqual(
    [nodeOf("desk", "stretched").style.justifyContent, nodeOf("desk", "stretched").style.alignItems],
    ["flex-end", "stretch"],
    "explicit stretch: a cell writes only justifyContent",
  );
  await show("desk", "unsetAlign");
  await click(cells()[4]);
  assert.equal(nodeOf("desk", "unsetAlign").style.justifyContent, "center", "unset align: a cell writes justifyContent");
  assert.ok(!("alignItems" in nodeOf("desk", "unsetAlign").style), "unset align: a cell does not write alignItems");
  results.push("(g3) stretch (explicit or unset) survives a cell click; only justifyContent is written");

  // Mobile: only the changed axis becomes an override; an unchanged click writes nothing.
  await show("mob", "stack");
  await click(cells()[5]); // column stack, row 1 (justify center = base), column 2
  const mobOv = () => nodeOf("mob", "stack").responsiveOverrides?.mobile ?? {};
  assert.equal(mobOv().alignItems, "flex-end", "mobile cross-axis change writes alignItems");
  assert.ok(!("justifyContent" in mobOv()), "mobile cross-axis change does not write justifyContent into the override");
  before = current.history.entries.length;
  await click(cells()[5]);
  assert.equal(current.history.entries.length, before, "clicking the lit cell again pushes no history");
  await click(button("Horizontal stack"));
  assert.equal(mobOv().flexDirection, "row", "mobile mode writes flexDirection");
  assert.ok(!("display" in mobOv()), "mobile mode does not copy an unchanged display into the override");
  // Gap 0 on mobile is a real override and survives a save.
  await type(input("Column gap"), "0");
  await type(input("Row gap"), "0");
  assert.equal(mobOv().gap, 0, "mobile gap 0 writes 0");
  const saved = JSON.parse(JSON.stringify(current.items)) as ArtboardItem[];
  const savedMob = findDesignNodeById(saved.find((i) => i.id === "mob")!.pageTree as DesignNode, "stack")!;
  assert.equal(savedMob.responsiveOverrides?.mobile?.gap, 0, "mobile gap 0 survives a JSON round trip");
  assert.ok(first(field("Column gap"), byAttr("data-override-reset")), "mobile gap 0 shows the override marker");
  await show("mob", "text-with-zero-padding");
  const paddingField = () => first(container, byAttr("data-inspector-field", "Padding, all sides"));
  const zeroPadding = paddingField();
  assert.ok(zeroPadding, "an explicit all-zero text padding override stays visible");
  const resetPadding = first(zeroPadding, byAttr("data-override-reset"));
  assert.ok(resetPadding, "the zero override keeps its Reset to desktop action");
  await click(resetPadding);
  assert.equal(nodeOf("mob", "text-with-zero-padding").responsiveOverrides?.mobile?.padding, undefined);
  assert.equal(String(reactProps(first(paddingField()!, (e) => e.tagName === "INPUT")!).value), "8", "reset restores desktop padding");
  results.push("(g4) mobile: a cross-axis click writes only alignItems, a repeat click writes nothing, mode writes only flexDirection, gap 0 saves and shows its override");

  // ── (h) re-review cases ────────────────────────────────────────────────────
  // Clearing track alignment in a mixed selection touches only grid nodes.
  await show("desk", ["gridJ", "stackJ"]);
  await assertKeysStay(first(layout(), byAttr("data-clear-grid-justify"))!, "the clear button");
  await click(first(layout(), byAttr("data-clear-grid-justify"))!);
  assert.equal(nodeOf("desk", "gridJ").style.justifyContent, undefined, "mixed clear: the grid loses its track alignment");
  assert.equal(nodeOf("desk", "stackJ").style.justifyContent, "space-between", "mixed clear: the stack keeps space-between");
  // On mobile, an override on top of a base value: the button resets to desktop.
  await show("mob", "mgrid2");
  const clearBtn = () => first(layout(), byAttr("data-clear-grid-justify"));
  assert.equal(clearBtn()?.getAttribute("title"), "Reset to desktop", "override over a base value: the button says Reset to desktop");
  await click(clearBtn()!);
  assert.ok(!("justifyContent" in (nodeOf("mob", "mgrid2").responsiveOverrides?.mobile ?? {})), "Reset to desktop removes the override");
  assert.equal(clearBtn()?.getAttribute("title"), "Clear track alignment", "the base value is then offered as a clear");
  // Mobile multi-select shows the primary's mobile values, so toggles write.
  await show("mob", ["m1", "m2"]);
  assert.equal(button("Stretch").getAttribute("aria-pressed"), "true", "mobile multi-select shows Stretch from the override");
  await click(button("Stretch"));
  for (const id of ["m1", "m2"]) {
    assert.equal(nodeOf("mob", id).responsiveOverrides?.mobile?.alignItems, "flex-start", `mobile multi-select: Stretch off writes ${id}'s override`);
    assert.equal(nodeOf("mob", id).style.alignItems, "center", `mobile multi-select: ${id}'s base is untouched`);
  }
  // No-op cells explain themselves.
  await show("desk", "both");
  assert.ok(cells().every((c) => c.getAttribute("title") === "Turn off Stretch or Space between to place items"), "stretch + space-between: every cell says why it does nothing");
  assert.ok(reactProps(cells()[0])["aria-describedby"], "the hint is also described for screen readers");
  await show("desk", "stretched");
  const titled = cells().filter((c) => c.getAttribute("title") === "Stretch fills the cross axis").length;
  const litCount = pressed().filter(Boolean).length;
  assert.ok(titled === litCount && titled === 3, "stretch only: the lit cross-axis line says Stretch fills the cross axis, the rest say nothing");
  results.push(
    "(h) clear touches only grids in a mixed selection; a mobile override reads Reset to desktop; mobile multi-select toggles write; " +
      "no-op cells carry hints; the clear button and toggles keep canvas keys",
  );

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log("inspector-layout proof: 11/11 checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-layout proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
