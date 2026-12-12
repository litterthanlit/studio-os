/**
 * Proof: the layer rows and section order (inspector rebuild, step 3) keep their contracts.
 *
 * Mounts the real DesignNodeInspector with react-dom/client on the in-memory DOM from
 * scripts/lib/fake-inspector-dom.ts, under a CanvasContext whose state comes from the real
 * canvasReducer. Handlers are called through the props React stores on each DOM node, the same
 * functions a browser event would reach.
 *
 * Model facts the rows follow: the style holds ONE colour string per slot (`background`,
 * `foreground`, `borderColor`), opacity is that string's alpha, and there is no per-slot
 * visibility flag. So the `+` adds the slot's single value and disappears once it exists, and the
 * rows have no eye. Checks:
 *
 *   (a) hex and opacity: typing a hex into Fill, Text fill and Border writes "#RRGGBB" (keeping
 *       the alpha the row had), opacity writes rgba(r, g, b, a) and 100% writes the hex back; one
 *       history entry per edit burst, pushed before the change;
 *   (b) remove: Fill clears background and gradient, Border clears colour and width, Text fill
 *       clears foreground; each section collapses to its header with a `+`; history first;
 *   (c) add: `+` writes the default (fill #FFFFFF, also over "transparent", which reads as empty;
 *       border #E5E5E0 at 1px, text fill the nearest ancestor's colour, else #1A1A1A), and the
 *       `+` is gone while a value exists;
 *   (d) no eye on the Fill, Border and Text fill rows; Solid/Gradient sits right after the swatch;
 *   (e) mobile: hex, opacity, `+` and remove write responsiveOverrides.mobile only; remove over a
 *       base value stores "" (border: "" and 0) and, after a JSON save and load, the resolved
 *       mobile render has no fill or border; over an empty base it drops the override key; the
 *       empty header's dot resets; a desktop gradient cannot be removed on mobile and says why;
 *   (e2) desktop remove leaves no background after a save; an instance child's remove stores ""
 *       over the master's fill and still renders none after a save; over an empty master it drops
 *       the keys;
 *   (f) instance: overflow, object fit and scrim (fields an instance may not override) are
 *       disabled with the master title; the fill, text fill and border rows, the shadow + and the
 *       clip mask stay enabled; an instance child's fill edit lands in its override map;
 *   (g) order: a text node shows Typography first, then Position and Size, a Padding section and
 *       no Layout section; a frame shows Position, Size, Layout, Appearance, then Fill and Border;
 *       Selection colours is last for both;
 *   (h) Shadow and Effects: one header row with a `+` until used; `+` adds a drop shadow / layer
 *       blur with history first; the entries expose X, Y, blur, spread and colour, or the radius;
 *       inner shadow and background blur are reachable from the type menu; the eye writes the
 *       effect's enabled flag; remove collapses the section again;
 *   (j) on mobile, opacity, corner radius, blend, font size, line height, letter spacing and text
 *       align show the breakpoint's values;
 *   (k) multi-select: Mixed placeholder, a typed hex keeps each node's alpha, opacity applies per
 *       node, one history entry per edit; the mixed-effects note shows once;
 *   (l) hex input: live at six digits, three expand on commit, Escape reverts inside the burst;
 *       border width 0 writes 0; the width disclosure uses aria-expanded/controls; a CSS-named
 *       scrim colour shows as written;
 *   (m) one undo step each for a mobile + Border → Remove, a type → Escape (also across an
 *       expired burst), and the mobile and instance-child header dots; a no-op instance reset
 *       pushes nothing; per-corner radius mode follows undo and external writes;
 *   (n) on mobile, font Default, opacity 100%, radius 0, empty border width and empty font size
 *       survive a JSON save (stored "", 1, 0, 0, or the key dropped); no override holds undefined;
 *   (o) after a mobile Remove, the canvas, the HTML export and the TSX export agree;
 *   (p) on mobile, clearing grid columns stores ""; No clip mask over a desktop mask is disabled
 *       with a reason; a write that changes nothing pushes no undo step;
 *   (q) a canvas-level frame item on mobile: opacity 50 → 100 and + Border → Remove render
 *       right after a save, one undo step each;
 *   (r) mobile transform {}, effects [] and blend "normal" render neutral after a save; an
 *       instance child's opacity 100% over the master's 0.5 stores 1;
 *   (s) desktop parity: representative edits dispatch the same actions as before;
 *   (i) reachability: every field the old Styles, Effects and Layer blocks had is still reachable
 *       (listed in REACHABLE below).
 *
 * Run: npm run proof:inspector-layers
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
  const { resolveInstance } = await import("../lib/canvas/component-resolver");
  const { resolveBreakpointTree } = await import("../lib/canvas/responsive-tree");
  const { canvasItemToDesignNode } = await import("../lib/canvas/canvas-item-conversion");
  const { validateAndNormalizeDesignTree } = await import("../lib/canvas/design-tree-validator");
  const { designStyleToCSS } = await import("../lib/canvas/design-style-to-css");
  const { designNodeToHTML } = await import("../lib/canvas/design-node-to-html");
  const { designNodeToTSX } = await import("../lib/canvas/design-node-to-tsx");
  const { DesignNodeInspector } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;
  type DesignNodeStyle = import("../lib/canvas/design-node").DesignNodeStyle;
  type ComponentMaster = import("../lib/canvas/design-node").ComponentMaster;

  const artboard = (id: string, breakpoint: "desktop" | "mobile", children: DesignNode[]): ArtboardItem => ({
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: breakpoint === "mobile" ? 375 : 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: `site-${id}`,
    breakpoint,
    name: id,
    pageTree: { id: `${id}-root`, type: "frame", name: "Page", style: { width: "fill" }, children },
  });

  const master: ComponentMaster = {
    id: "master-1",
    name: "Card",
    category: "card",
    source: "user",
    tree: {
      id: "master-root",
      type: "frame",
      name: "Card",
      style: { background: "#F5F5F0" },
      children: [
        { id: "master-child", type: "frame", name: "Inner", style: { background: "#FFFFFF", opacity: 0.5 }, children: [] },
        { id: "master-pic", type: "image", name: "Picture", content: { src: "https://example.com/m.png" }, style: {} },
      ],
    },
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
        { id: "box", type: "frame", name: "Box", style: { background: "#FAFAF8", borderColor: "#E5E5E0", borderWidth: 2 }, children: [] },
        { id: "label", type: "text", name: "Label", content: { text: "Label" }, style: { foreground: "#222222", fontSize: 14 } },
        {
          id: "card",
          type: "frame",
          name: "Card",
          style: { foreground: "#334455" },
          children: [{ id: "title", type: "text", name: "Title", content: { text: "Hello" }, style: { fontSize: 32 } }],
        },
        { id: "bare", type: "text", name: "Bare", content: { text: "Bare" }, style: {} },
        {
          id: "grad",
          type: "frame",
          name: "Gradient",
          style: { background: "#000000", gradient: { type: "linear", angle: 90, stops: [{ color: "#000000", position: 0 }, { color: "#FFFFFF", position: 100 }] } },
          children: [],
        },
        { id: "named", type: "frame", name: "Named", style: { background: "white" }, children: [] },
        { id: "clear", type: "frame", name: "Clear", style: { background: "transparent" }, children: [] },
        {
          id: "gradShow",
          type: "frame",
          name: "Gradient (kept)",
          style: { gradient: { type: "linear", angle: 90, stops: [{ color: "#000000", position: 0 }, { color: "#FFFFFF", position: 100 }] } },
          children: [],
        },
        // A mixed multi-selection (different fills, alphas and effects).
        {
          id: "mA",
          type: "frame",
          name: "Multi A",
          style: { background: "rgba(17, 34, 51, 0.5)", effects: [{ id: "fx", type: "dropShadow", x: 0, y: 2, blur: 4, spread: 0, color: "#000000" }] },
          children: [],
        },
        { id: "rad", type: "frame", name: "Radius", style: { borderRadius: 4 }, children: [] },
        { id: "rad2", type: "frame", name: "Radius 2", style: { borderRadius: 4 }, children: [] },
        { id: "mB", type: "frame", name: "Multi B", style: { background: "#445566" }, children: [] },
        { id: "scrimNamed", type: "frame", name: "Scrim named", style: { coverImage: "https://example.com/s.png", scrimEnabled: true, scrimColor: "black" }, children: [] },
        // Plain frames for the reachability setups that add things.
        { id: "scrimHost", type: "frame", name: "Scrim host", style: {}, children: [] },
        { id: "fresh", type: "frame", name: "Fresh", style: {}, children: [] },
        { id: "pic", type: "image", name: "Picture", content: { src: "https://example.com/a.png" }, style: {} },
        { id: "rule", type: "divider", name: "Rule", style: {} },
        {
          id: "inst",
          type: "frame",
          name: "Card instance",
          style: { background: "#F5F5F0", coverImage: "https://example.com/b.png", scrimEnabled: true },
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
        {
          id: "inst2",
          type: "frame",
          name: "Card instance 2",
          style: {},
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
      ]),
      {
        id: "cf",
        kind: "frame",
        name: "Canvas frame",
        x: 4000,
        y: 0,
        width: 320,
        height: 200,
        zIndex: 5,
        locked: false,
        style: { background: "#FAFAF8" },
        children: [],
      } as unknown as ArtboardItem,
      artboard("mob", "mobile", [
        { id: "m-box", type: "frame", name: "Mobile box", style: { background: "#FAFAF8", borderColor: "#E5E5E0", borderWidth: 1 }, children: [] },
        { id: "m-bare", type: "frame", name: "Mobile bare", style: {}, children: [] },
        {
          id: "m-grad",
          type: "frame",
          name: "Mobile gradient",
          style: { gradient: { type: "linear", angle: 90, stops: [{ color: "#000000", position: 0 }, { color: "#FFFFFF", position: 100 }] } },
          children: [],
        },
        { id: "m-undo", type: "frame", name: "Mobile undo", style: {}, children: [] },
        { id: "m-legacy", type: "frame", name: "Mobile legacy blur", style: { blur: 4 }, children: [] },
        { id: "m-grid", type: "frame", name: "Mobile grid", style: { display: "grid", gridTemplate: "repeat(3, 1fr)" }, children: [] },
        { id: "m-clip", type: "frame", name: "Mobile clip", style: { clipPath: { type: "circle", circle: { radius: 40, cx: 50, cy: 50 } } }, children: [] },
        {
          id: "m-neutral",
          type: "frame",
          name: "Mobile neutral",
          style: {
            transform: { rotate: 10 },
            effects: [{ id: "fx-n", type: "dropShadow", x: 0, y: 4, blur: 8, spread: 0, color: "#000000" }],
            blendMode: "multiply",
          },
          children: [],
        },
        { id: "m-esc", type: "frame", name: "Mobile escape", style: { background: "#FAFAF8" }, children: [] },
        { id: "m-ink", type: "text", name: "Mobile ink", content: { text: "Ink" }, style: { foreground: "#AA0000" } },
        {
          id: "m-misc",
          type: "text",
          name: "Mobile misc",
          content: { text: "Misc" },
          style: { fontFamily: "Inter", opacity: 0.5, borderRadius: 8, borderWidth: 2, borderColor: "#000000", fontSize: 24 },
          responsiveOverrides: { mobile: { fontFamily: "Georgia", opacity: 0.7, borderRadius: 4, borderWidth: 3, fontSize: 18 } },
        },
        {
          id: "m-text",
          type: "text",
          name: "Mobile text",
          content: { text: "Hi" },
          style: { fontSize: 32, lineHeight: 1.1, letterSpacing: 0, textAlign: "left", opacity: 1, borderRadius: 2 },
          responsiveOverrides: {
            mobile: { fontSize: 20, lineHeight: 1.3, letterSpacing: 0.5, textAlign: "center", opacity: 0.4, borderRadius: 9, blendMode: "multiply" },
          },
        },
      ]),
    ],
  };

  const instanceNode = (masterNodeId: string) => (state: CanvasReducerState): DesignNode => {
    const item = state.items.find((i) => i.id === "desk") as ArtboardItem;
    const inst = findDesignNodeById(item.pageTree as DesignNode, "inst2")!;
    return findDesignNodeById(resolveInstance(inst, state.components[0]), `inst2::${masterNodeId}`)!;
  };
  const instanceChild = instanceNode("master-child");

  let current: CanvasReducerState = createInitialReducerState(initial);
  type Target = { itemId: string; nodeIds: string[]; resolve?: (state: CanvasReducerState) => DesignNode; mount: number };
  let target: Target = { itemId: "desk", nodeIds: ["box"], mount: 0 };
  let rerender: () => void = () => {};
  let dispatchRef: (action: CanvasAction) => void = () => {};

  /**
   * History pushes seen so far. The reducer keeps at most 50 entries, so the length stops growing;
   * a push is a new last entry.
   */
  let pushes = 0;
  /** History entries dropped as no-ops (an edit reverted inside its burst). */
  let drops = 0;
  /** Every action the inspector dispatched, for the desktop parity check. */
  const actionLog: CanvasAction[] = [];
  const countingReducer = (state: CanvasReducerState, action: CanvasAction): CanvasReducerState => {
    const next = canvasReducer(state, action) as CanvasReducerState;
    const moves = action.type === "UNDO" || action.type === "REDO" || action.type === "DROP_NOOP_HISTORY";
    if (!moves && next.history.entries.at(-1) !== state.history.entries.at(-1) && next.history.entries.length > 0) pushes += 1;
    if (action.type === "DROP_NOOP_HISTORY" && next.history !== state.history) drops += 1;
    actionLog.push(action);
    return next;
  };

  function Harness() {
    const [state, dispatch] = React.useReducer(countingReducer, current);
    current = state;
    const [, force] = React.useState(0);
    rerender = () => force((n) => n + 1);
    const found = state.items.find((i) => i.id === target.itemId)!;
    // Canvas-level frame/text items: a minimal artboard around the item's node, as InspectorPanelV3 builds.
    const item: ArtboardItem =
      found.kind === "frame" || found.kind === "text"
        ? ({ ...found, kind: "artboard", siteId: found.id, breakpoint: "desktop", pageTree: canvasItemToDesignNode(found as never) } as unknown as ArtboardItem)
        : (found as ArtboardItem);
    const nodes = target.resolve
      ? [target.resolve(state)]
      : target.nodeIds.map((id) => findDesignNodeById(item.pageTree as DesignNode, id)!);
    assert.ok(nodes.every(Boolean), `nodes ${target.nodeIds.join(", ")} exist`);
    dispatchRef = dispatch;
    const value = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value },
      React.createElement(DesignNodeInspector, {
        key: `${target.itemId}/${target.nodeIds.join(",")}/${target.mount}`,
        artboard: item,
        nodes,
        documentColors: [],
      }),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as globalThis.HTMLElement);
  await act(async () => root.render(React.createElement(Harness)));

  const show = async (itemId: string, nodeId: string | string[], resolve?: Target["resolve"]) => {
    target = { itemId, nodeIds: Array.isArray(nodeId) ? nodeId : [nodeId], resolve, mount: target.mount };
    await act(async () => rerender());
  };
  const nodeOf = (itemId: string, nodeId: string) => {
    const item = current.items.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const styleOf = (itemId: string, nodeId: string) => nodeOf(itemId, nodeId).style;
  const mobileOverride = (nodeId: string) => (nodeOf("mob", nodeId).responsiveOverrides?.mobile ?? {}) as Partial<DesignNodeStyle>;
  const historyBefore = (itemId: string, nodeId: string) => {
    const entry = current.history.entries.at(-1)!;
    const item = entry.stateBefore.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };

  const byLabel = (label: string) => (el: FakeElement) => el.getAttribute("aria-label") === label || reactProps(el)["aria-label"] === label;
  const find = (label: string, tag?: string) =>
    first(container, (el) => (!tag || el.tagName === tag) && Object.keys(el).some((k) => k.startsWith("__reactProps$")) && byLabel(label)(el));
  const need = (label: string, tag?: string) => {
    const el = find(label, tag);
    assert.ok(el, `"${label}" renders`);
    return el;
  };
  const section = (title: string) => first(container, byAttr("data-inspector-section", title));
  const isEmptySection = (title: string) => section(title)?.getAttribute("data-section-empty") === "true";
  const sectionOrder = () => all(container, byAttr("data-inspector-section")).map((el) => el.getAttribute("data-inspector-section")!);

  const fire = async (
    el: FakeElement,
    handler: "onChange" | "onClick" | "onBlur" | "onFocus" | "onKeyDown",
    value = "",
    extra: Record<string, unknown> = {},
  ) => {
    const t = { value, checked: false, blur() {} };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({ ...noopEvent, target: t, currentTarget: t, nativeEvent: {}, ...extra });
    });
  };
  const click = (label: string) => fire(need(label, "BUTTON"), "onClick");
  /** Types into an input and blurs it, as a designer does: one edit burst. */
  const typeInto = async (label: string, value: string) => {
    const input = need(label, "INPUT");
    if (typeof reactProps(input).onFocus === "function") await fire(input, "onFocus", value);
    await fire(need(label, "INPUT"), "onChange", value);
    await fire(need(label, "INPUT"), "onBlur", value);
  };
  /** Chooses an option the select really offers (a handler would accept any value). */
  const pick = async (label: string, value: string) => {
    const select = need(label, "SELECT");
    assert.ok(select.options.some((o) => o.value === value), `"${label}" offers ${value}`);
    await fire(select, "onChange", value);
  };
  const isDisabledButton = (label: string) => reactProps(need(label, "BUTTON")).disabled === true;
  const historyLength = () => pushes;

  const results: string[] = [];

  // ── (a) hex and opacity on each row ───────────────────────────────────────
  const rows = [
    { label: "Fill", nodeId: "box", key: "background" as const, start: "#FAFAF8" },
    { label: "Border", nodeId: "box", key: "borderColor" as const, start: "#E5E5E0" },
    { label: "Text fill", nodeId: "label", key: "foreground" as const, start: "#222222" },
  ];
  for (const row of rows) {
    await show("desk", row.nodeId);
    assert.equal(reactProps(need(`${row.label} colour`, "INPUT")).value, row.start.slice(1), `${row.label} shows its hex`);
    assert.equal(String(reactProps(need(`${row.label} opacity`, "INPUT")).value), "100", `${row.label} shows 100%`);
    let before = historyLength();
    await typeInto(`${row.label} colour`, "112233");
    assert.equal(styleOf("desk", row.nodeId)[row.key], "#112233", `${row.label} hex writes #112233`);
    assert.equal(historyLength(), before + 1, `${row.label} hex: one history entry`);
    assert.equal(historyBefore("desk", row.nodeId).style[row.key], row.start, `${row.label} hex: history holds the value before`);
    before = historyLength();
    await typeInto(`${row.label} opacity`, "50");
    assert.equal(styleOf("desk", row.nodeId)[row.key], "rgba(17, 34, 51, 0.5)", `${row.label} opacity 50 writes rgba alpha 0.5`);
    assert.equal(historyLength(), before + 1, `${row.label} opacity: one history entry`);
    await typeInto(`${row.label} colour`, "#abc");
    assert.equal(styleOf("desk", row.nodeId)[row.key], "rgba(170, 187, 204, 0.5)", `${row.label} hex keeps the row's 50% alpha`);
    await typeInto(`${row.label} opacity`, "100");
    assert.equal(styleOf("desk", row.nodeId)[row.key], "#AABBCC", `${row.label} opacity 100 writes the plain hex`);
    await typeInto(`${row.label} colour`, "12");
    assert.equal(styleOf("desk", row.nodeId)[row.key], "#AABBCC", `${row.label}: an incomplete hex writes nothing`);
  }
  results.push("(a) hex and opacity: Fill, Border and Text fill write #RRGGBB and rgba alpha (hex keeps the alpha), one history entry per edit, pushed first");

  // ── (b) remove clears the field ───────────────────────────────────────────
  await show("desk", "grad");
  let before = historyLength();
  await click("Remove Fill");
  assert.equal(styleOf("desk", "grad").background, undefined, "Remove Fill clears background");
  assert.equal(styleOf("desk", "grad").gradient, undefined, "Remove Fill clears the gradient too");
  assert.equal(historyLength(), before + 1, "remove: one history entry");
  assert.ok(historyBefore("desk", "grad").style.gradient, "remove: history holds the gradient before");
  assert.ok(find("Fill colour") === null && find("Add fill", "BUTTON") !== null, "after remove, Fill shows only its +");
  await show("desk", "box");
  await click("Remove Border");
  assert.equal(styleOf("desk", "box").borderColor, undefined, "Remove Border clears borderColor");
  assert.equal(styleOf("desk", "box").borderWidth, undefined, "Remove Border clears borderWidth");
  assert.ok(isEmptySection("Border"), "Border collapses to its header row");
  await show("desk", "label");
  await click("Remove Text fill");
  assert.equal(styleOf("desk", "label").foreground, undefined, "Remove Text fill clears foreground");
  assert.ok(isEmptySection("Text fill"), "Text fill collapses to its header row");
  results.push("(b) remove: Fill clears background + gradient, Border clears colour + width, Text fill clears foreground; each collapses to a + row; history first");

  // ── (c) + adds a default, and is gone while a value exists ────────────────
  await show("desk", "box");
  assert.ok(find("Add fill", "BUTTON") === null, "Fill has no + while a fill exists (one fill per node)");
  await click("Remove Fill");
  before = historyLength();
  await click("Add fill");
  assert.equal(styleOf("desk", "box").background, "#FFFFFF", "+ Fill writes #FFFFFF");
  assert.equal(historyLength(), before + 1, "+ Fill: one history entry");
  assert.equal(historyBefore("desk", "box").style.background, undefined, "+ Fill: history holds the empty fill");
  assert.ok(find("Add fill", "BUTTON") === null, "+ Fill disappears once the fill exists");
  await click("Add border");
  assert.deepEqual([styleOf("desk", "box").borderColor, styleOf("desk", "box").borderWidth], ["#E5E5E0", 1], "+ Border writes #E5E5E0 at 1px");
  assert.ok(find("Add border", "BUTTON") === null, "+ Border disappears once the border exists");
  await show("desk", "clear");
  assert.ok(find("Fill colour") === null, "a transparent fill reads as empty");
  await click("Add fill");
  assert.equal(styleOf("desk", "clear").background, "#FFFFFF", "+ Fill replaces transparent with #FFFFFF");
  await show("desk", "title");
  await click("Add text fill");
  assert.equal(styleOf("desk", "title").foreground, "#334455", "+ Text fill writes the parent's text colour");
  assert.ok(find("Add text fill", "BUTTON") === null, "+ Text fill disappears once set");
  await show("desk", "bare");
  await click("Add text fill");
  assert.equal(styleOf("desk", "bare").foreground, "#1A1A1A", "+ Text fill without an ancestor colour writes #1A1A1A");
  results.push("(c) add: + writes #FFFFFF, #E5E5E0 at 1px, the parent's text colour or #1A1A1A, with history first, and is gone while a value exists");

  // ── (d) no eye on the paint rows ──────────────────────────────────────────
  // The model has no per-slot visibility flag; remove and opacity cover the need. Shadow and
  // Effects keep their eye (the effect's own `enabled`, checked in (h)).
  const eyeButtons = () =>
    all(container, (el) => el.tagName === "BUTTON" && /^(Hide|Show) /.test(String(reactProps(el)["aria-label"] ?? "")));
  for (const nodeId of ["box", "label", "named"]) {
    await show("desk", nodeId);
    if (find("Add border", "BUTTON")) await click("Add border");
    if (find("Add fill", "BUTTON")) await click("Add fill");
    if (find("Add text fill", "BUTTON")) await click("Add text fill");
    for (const label of ["Fill", "Border", "Text fill"]) assert.ok(first(container, byAttr("data-layer-row", label)), `${nodeId}: ${label} row renders`);
    assert.deepEqual(eyeButtons().map((b) => reactProps(b)["aria-label"]), [], `${nodeId}: no eye on the Fill, Border or Text fill rows`);
  }
  await show("desk", "grad");
  await click("Add fill");
  await pick("Fill type", "gradient");
  assert.ok(styleOf("desk", "grad").gradient, "the kind menu switches the fill to a gradient");
  const fillField = first(container, byAttr("data-inspector-field", "Fill"))!;
  const fieldKids = fillField.childNodes.filter((n) => (n as FakeElement).tagName) as FakeElement[];
  const menuAt = fieldKids.findIndex((el) => first(el, byAttr("data-unit-menu")) !== null || el.hasAttribute("data-unit-menu"));
  const swatchAt = fieldKids.findIndex((el) => el.hasAttribute("data-field-leading"));
  assert.equal(menuAt, swatchAt + 1, "the Solid/Gradient menu sits right after the swatch");
  results.push("(d) no eye on Fill, Border or Text fill (frame, text, named colour); the Solid/Gradient menu sits right after the swatch");

  // ── (e) mobile overrides, and removes that survive a save ─────────────────
  /** The items after a JSON save and load (undefined keys are dropped, as Convex and localStorage do). */
  const saved = () => JSON.parse(JSON.stringify(current.items)) as ArtboardItem[];
  const renderedMobile = (nodeId: string) => {
    const item = saved().find((i) => i.id === "mob")!;
    return findDesignNodeById(resolveBreakpointTree(item.pageTree as DesignNode, "mobile"), nodeId)!.style;
  };
  await show("mob", "m-box");
  await typeInto("Fill colour", "102030");
  assert.equal(mobileOverride("m-box").background, "#102030", "mobile hex writes the mobile override");
  assert.equal(styleOf("mob", "m-box").background, "#FAFAF8", "mobile hex leaves the base fill");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "102030", "the row shows the mobile override");
  await typeInto("Border opacity", "40");
  assert.equal(mobileOverride("m-box").borderColor, "rgba(229, 229, 224, 0.4)", "mobile opacity writes the override");
  assert.equal(styleOf("mob", "m-box").borderColor, "#E5E5E0", "mobile opacity leaves the base border");
  await click("Reset Fill override");
  assert.ok(!("background" in mobileOverride("m-box")), "the override dot resets the mobile fill");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "FAFAF8", "after reset the row shows the base fill");
  // Remove over a base value stores "" (and width 0), which survives the save.
  before = historyLength();
  await click("Remove Fill");
  assert.equal(historyLength(), before + 1, "mobile remove: one history entry");
  assert.equal(mobileOverride("m-box").background, "", "mobile Remove Fill stores \"\" in the override");
  assert.equal(styleOf("mob", "m-box").background, "#FAFAF8", "mobile remove leaves the base fill");
  assert.equal(renderedMobile("m-box").background, "", "after a save and load, mobile still renders no fill");
  assert.equal(designStyleToCSS(renderedMobile("m-box")).backgroundColor, undefined, "the saved mobile render has no background colour");
  assert.ok(isEmptySection("Fill") === false && find("Add fill", "BUTTON"), "Fill shows its + after the mobile remove");
  assert.ok(find("Reset Fill override", "BUTTON"), "the collapsed Fill header shows the override dot");
  await click("Remove Border");
  assert.deepEqual([mobileOverride("m-box").borderColor, mobileOverride("m-box").borderWidth], ["", 0], "mobile Remove Border stores \"\" and 0");
  assert.deepEqual([renderedMobile("m-box").borderColor, renderedMobile("m-box").borderWidth], ["", 0], "after a save and load, mobile still renders no border");
  assert.ok(isEmptySection("Border") && find("Reset Border override", "BUTTON"), "the empty Border header shows the override dot");
  await click("Reset Border override");
  assert.ok(!("borderColor" in mobileOverride("m-box")) && !("borderWidth" in mobileOverride("m-box")), "the header dot resets both border keys");
  await click("Reset Fill override");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "FAFAF8", "the header dot brings the base fill back");
  // Base without a value: remove drops the override instead of storing "".
  await show("mob", "m-bare");
  await click("Add fill");
  assert.equal(mobileOverride("m-bare").background, "#FFFFFF", "mobile + writes the override");
  assert.equal(styleOf("mob", "m-bare").background, undefined, "mobile + leaves the base empty");
  await click("Remove Fill");
  assert.ok(!("background" in mobileOverride("m-bare")), "mobile remove with an empty base drops the override key");
  assert.equal(renderedMobile("m-bare").background, undefined, "and the saved render has no fill");
  // A gradient from desktop has no storable "none" on mobile: Remove and Solid say why.
  await show("mob", "m-grad");
  const removeGrad = need("Remove Fill", "BUTTON");
  assert.equal(reactProps(removeGrad).disabled, true, "mobile: Remove is disabled on a desktop gradient");
  assert.match(removeGrad.getAttribute("title") ?? "", /desktop/, "mobile: Remove says the gradient is set on desktop");
  const kind = need("Fill type", "SELECT");
  assert.equal(reactProps(kind).disabled, true, "mobile: Solid/Gradient is disabled on a desktop gradient");
  assert.match((kind.parentNode as FakeElement).getAttribute("title") ?? "", /desktop/, "mobile: the menu says why");
  // A mobile-only gradient switches back to solid by dropping its override.
  await show("mob", "m-bare");
  await click("Add fill");
  await pick("Fill type", "gradient");
  assert.ok(mobileOverride("m-bare").gradient, "mobile gradient lands in the override");
  await pick("Fill type", "solid");
  assert.ok(!("gradient" in mobileOverride("m-bare")), "mobile Solid drops a mobile-only gradient");
  results.push("(e) mobile: hex, opacity, + and remove write responsiveOverrides.mobile only; remove over a base value stores \"\" / 0 and still renders empty after a JSON save; an empty base drops the key; the empty header's dot resets; a desktop gradient cannot be removed on mobile and says why");

  // ── (e2) remove survives a save on desktop and on an instance child ───────
  await show("desk", "box");
  await click("Remove Fill");
  const savedBox = findDesignNodeById(saved().find((i) => i.id === "desk")!.pageTree as DesignNode, "box")!;
  assert.ok(!("background" in savedBox.style), "desktop Remove Fill: the saved node has no background");
  assert.equal(designStyleToCSS(savedBox.style).backgroundColor, undefined, "desktop: the saved render has no background colour");
  await click("Add fill");
  await show("desk", "inst2::master-child", instanceChild);
  const childOv = () => (nodeOf("desk", "inst2").componentRef!.overrides["master-child"]?.style ?? {}) as Partial<DesignNodeStyle>;
  before = historyLength();
  await click("Remove Fill");
  assert.equal(historyLength(), before + 1, "instance child remove: one history entry");
  assert.equal(childOv().background, "", "instance child Remove Fill stores \"\" over the master's #FFFFFF");
  const savedInst = findDesignNodeById(saved().find((i) => i.id === "desk")!.pageTree as DesignNode, "inst2")!;
  const renderedChild = findDesignNodeById(resolveInstance(savedInst, current.components[0]), "inst2::master-child")!.style;
  assert.equal(renderedChild.background, "", "after a save and load, the instance child still renders no fill");
  assert.equal(designStyleToCSS(renderedChild).backgroundColor, undefined, "the saved instance child render has no background colour");
  assert.equal(current.components[0].tree.children![0].style.background, "#FFFFFF", "the master keeps its fill");
  assert.ok(find("Reset Fill override", "BUTTON"), "instance child: the empty Fill header shows the override dot");
  await click("Add border");
  assert.equal(childOv().borderColor, "#E5E5E0", "instance child + Border writes the override");
  await click("Remove Border");
  assert.ok(!("borderColor" in childOv()) && !("borderWidth" in childOv()), "instance child: remove over an empty master drops the override keys");
  await click("Reset Fill override");
  assert.ok(!("background" in childOv()), "instance child: the header dot drops the \"\" override");
  results.push("(e2) remove after a JSON save: desktop has no background; an instance child stores \"\" over the master's fill and renders none; over an empty master it drops the keys");

  // ── (f) instance-forbidden fields ─────────────────────────────────────────
  const fieldDisabled = (label: string) => {
    const shell = first(container, byAttr("data-inspector-field", label));
    assert.ok(shell, `field "${label}" renders`);
    const controls = all(shell, (el) => el.tagName === "INPUT" || el.tagName === "SELECT");
    return (
      shell.getAttribute("data-disabled") === "true" &&
      shell.getAttribute("title") === "Controlled by master component" &&
      controls.every((c) => reactProps(c).disabled === true)
    );
  };
  await show("desk", "inst");
  assert.ok(fieldDisabled("Overflow"), "instance: Overflow is disabled with the master title");
  assert.ok(fieldDisabled("Scrim toggle") && fieldDisabled("Scrim"), "instance: the scrim toggle and its colour are disabled with the master title");
  for (const label of ["Fill", "Image URL", "Clip mask"]) assert.ok(!fieldDisabled(label), `instance: ${label} stays enabled`);
  assert.ok(!isDisabledButton("Add border") && !isDisabledButton("Add shadow") && !isDisabledButton("Add effect"), "instance: + Border, + Shadow, + Effect stay enabled");
  const fitDisabled = () => {
    const group = first(container, byAttr("data-inspector-segmented", "Image fit"));
    assert.ok(group, "Image fit renders");
    const buttons = all(group, (el) => el.tagName === "BUTTON");
    return group.getAttribute("data-disabled") === "true" && buttons.length === 4 && buttons.every((b) => reactProps(b).disabled === true);
  };
  await show("desk", "pic");
  assert.ok(!fitDisabled(), "Image fit is enabled outside an instance");
  await show("desk", "inst2::master-pic", instanceNode("master-pic"));
  assert.ok(fitDisabled(), "instance child image: Image fit is disabled");
  await show("desk", "inst2::master-child", instanceChild);
  assert.ok(fieldDisabled("Overflow"), "instance child: Overflow is disabled");
  assert.ok(!fieldDisabled("Fill"), "instance child: Fill stays enabled");
  await typeInto("Fill colour", "445566");
  const childOverride = () => nodeOf("desk", "inst2").componentRef!.overrides["master-child"]?.style as Partial<DesignNodeStyle> | undefined;
  assert.equal(childOverride()?.background, "#445566", "instance child: the fill edit lands in the override map");
  assert.equal(current.components[0].tree.children![0].style.background, "#FFFFFF", "instance child: the master is untouched");
  results.push("(f) instance: Overflow, Image fit and Scrim disabled with the master title; Fill, image, clip mask, + Border/Shadow/Effect enabled; a child's fill lands in its override map");

  // ── (g) section order by selection ────────────────────────────────────────
  await show("desk", "label");
  const textOrder = sectionOrder();
  assert.equal(textOrder[0], "Typography", `text: Typography comes first (got ${textOrder.join(", ")})`);
  assert.ok(textOrder.indexOf("Position") > 0 && textOrder.indexOf("Size") > textOrder.indexOf("Position"), "text: Position and Size follow");
  assert.ok(!textOrder.includes("Layout"), "text: no Layout section");
  assert.ok(textOrder.includes("Padding"), "text: padding stays reachable in a Padding section");
  assert.equal(textOrder.at(-1), "Selection colours", "text: Selection colours is last");
  await show("desk", "box");
  const frameOrder = sectionOrder();
  const expected = ["Position", "Size", "Layout", "Appearance", "Fill", "Border"];
  assert.deepEqual(frameOrder.slice(0, expected.length), expected, `frame: ${expected.join(", ")} (got ${frameOrder.join(", ")})`);
  assert.ok(!frameOrder.includes("Typography"), "frame: no Typography");
  assert.equal(frameOrder.at(-1), "Selection colours", "frame: Selection colours is last");
  results.push(`(g) order: text ${textOrder.join(" › ")}; frame ${frameOrder.join(" › ")}`);

  // ── (h) Shadow and Effects ────────────────────────────────────────────────
  await show("desk", "box");
  assert.ok(isEmptySection("Shadow") && isEmptySection("Effects"), "Shadow and Effects start as one row each");
  before = historyLength();
  await click("Add shadow");
  const effects = () => styleOf("desk", "box").effects ?? [];
  assert.deepEqual(effects().map((e) => e.type), ["dropShadow"], "+ Shadow adds a drop shadow");
  assert.equal(historyLength(), before + 1, "+ Shadow: one history entry");
  assert.equal(historyBefore("desk", "box").style.effects, undefined, "+ Shadow: history holds no effects");
  assert.ok(!isEmptySection("Shadow"), "Shadow opens once used");
  for (const label of ["drop shadow X", "drop shadow Y", "drop shadow blur", "drop shadow spread", "drop shadow colour"]) need(label, "INPUT");
  await typeInto("drop shadow Y", "12");
  assert.equal((effects()[0] as { y: number }).y, 12, "shadow Y writes");
  await pick("Shadow type", "innerShadow");
  assert.deepEqual(effects().map((e) => e.type), ["innerShadow"], "the type menu reaches inner shadow");
  await click("Hide inner shadow");
  assert.equal(effects()[0].enabled, false, "the shadow eye writes enabled: false");
  await click("Show inner shadow");
  assert.equal(effects()[0].enabled, true, "and back");
  await click("Add effect");
  assert.deepEqual(effects().map((e) => e.type), ["innerShadow", "layerBlur"], "+ Effects adds a layer blur");
  await typeInto("layer blur radius", "6");
  assert.equal((effects()[1] as { radius: number }).radius, 6, "blur radius writes");
  await pick("Effects type", "backgroundBlur");
  assert.equal(effects()[1].type, "backgroundBlur", "the type menu reaches background blur");
  await click("Add shadow");
  await click("Move drop shadow up");
  const shadowOrder = () => effects().filter((e) => e.type.endsWith("Shadow")).map((e) => e.type);
  assert.deepEqual(shadowOrder(), ["dropShadow", "innerShadow"], "move up reorders within Shadow");
  assert.equal(isDisabledButton("Move drop shadow up"), true, "the first shadow cannot move up");
  await click("Remove drop shadow");
  await click("Remove inner shadow");
  assert.ok(isEmptySection("Shadow"), "removing the last shadow collapses the section");
  await click("Remove background blur");
  assert.ok(isEmptySection("Effects"), "removing the last effect collapses the section");
  results.push("(h) Shadow and Effects: a + row until used; + adds a drop shadow / layer blur (history first); X/Y/blur/spread/colour and radius write; inner shadow and background blur via the type menu; eye writes enabled; reorder; remove collapses");

  // ── (j) Appearance and Typography read the breakpoint's values ────────────
  const fieldInput = (label: string) => {
    const shell = first(container, byAttr("data-inspector-field", label));
    assert.ok(shell, `field "${label}" renders`);
    const control = first(shell, (el) => el.tagName === "INPUT" || el.tagName === "SELECT");
    assert.ok(control, `field "${label}" has a control`);
    return control;
  };
  const shown = (label: string) => String(reactProps(fieldInput(label)).value);
  await show("mob", "m-text");
  assert.equal(shown("Opacity"), "40", "mobile: Opacity shows the override (40%), not the base 100%");
  assert.equal(shown("Corner radius"), "9", "mobile: Corner radius shows the override (9), not 2");
  assert.equal(shown("Blend mode"), "multiply", "mobile: Blend mode shows the override (multiply)");
  assert.equal(shown("Font size"), "20", "mobile: Font size shows the override (20), not 32");
  assert.equal(shown("Line height"), "1.3", "mobile: Line height shows the override (1.3), not 1.1");
  assert.equal(shown("Letter spacing"), "0.5", "mobile: Letter spacing shows the override (0.5), not 0");
  const alignGroup = first(container, byAttr("data-inspector-segmented", "Text align"))!;
  const pressedAlign = all(alignGroup, (el) => el.tagName === "BUTTON" && el.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(pressedAlign, ["Align centre"], "mobile: Text align shows the override (centre), not left");
  results.push("(j) mobile: opacity, corner radius, blend, font size, line height, letter spacing and text align show the breakpoint's values");

  // ── (k) multi-select: per-node alpha, Mixed, one history entry ────────────
  const multiHistory = async (what: string, act_: () => Promise<void>) => {
    const h = historyLength();
    await act_();
    assert.equal(historyLength(), h + 1, `${what}: one history entry`);
  };
  await show("desk", ["mA", "mB"]);
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "", "mixed fill: the hex is empty");
  assert.equal(reactProps(need("Fill colour", "INPUT")).placeholder, "Mixed", "mixed fill: the hex says Mixed");
  assert.notEqual(reactProps(need("Fill opacity", "INPUT")).disabled, true, "mixed fill: opacity stays enabled");
  await multiHistory("mixed hex", () => typeInto("Fill colour", "AABBCC"));
  assert.equal(styleOf("desk", "mA").background, "rgba(170, 187, 204, 0.5)", "mixed hex keeps mA's 50% alpha");
  assert.equal(styleOf("desk", "mB").background, "#AABBCC", "mixed hex keeps mB's 100%");
  await multiHistory("opacity across the selection", () => typeInto("Fill opacity", "30"));
  assert.deepEqual(
    [styleOf("desk", "mA").background, styleOf("desk", "mB").background],
    ["rgba(170, 187, 204, 0.3)", "rgba(170, 187, 204, 0.3)"],
    "opacity applies to each node",
  );
  const mixedNotes = all(container, (el) => el.childNodes.length === 1 && el.textContent === "Mixed effects across selection.");
  assert.equal(mixedNotes.length, 1, "the mixed-effects note shows once");
  await multiHistory("multi-select remove", () => click("Remove Fill"));
  assert.deepEqual([styleOf("desk", "mA").background, styleOf("desk", "mB").background], [undefined, undefined], "multi remove clears both");
  results.push("(k) multi-select: Mixed placeholder, hex keeps each node's alpha, opacity per node, one history entry per edit (no second push from the batch), the mixed-effects note once");

  // ── (l) hex input, border width, disclosure, named scrim ──────────────────
  await show("desk", "box");
  const hexInput = () => need("Fill colour", "INPUT");
  const startFill = styleOf("desk", "box").background;
  const h = historyLength();
  await fire(hexInput(), "onFocus");
  await fire(hexInput(), "onChange", "abc");
  assert.equal(styleOf("desk", "box").background, startFill, "three digits write nothing while typing");
  await fire(hexInput(), "onChange", "112233");
  assert.equal(styleOf("desk", "box").background, "#112233", "six digits write live");
  await fire(hexInput(), "onKeyDown", "", { key: "Escape" });
  await fire(hexInput(), "onBlur", "112233");
  assert.equal(styleOf("desk", "box").background, startFill, "Escape restores the value from before focus");
  assert.equal(historyLength(), h + 1, "the edit and its revert are one burst: the revert adds no undo step");
  await show("mob", "m-bare");
  await fire(hexInput(), "onFocus");
  await fire(hexInput(), "onChange", "445566");
  assert.equal(mobileOverride("m-bare").background, "#445566", "mobile: six digits write the override");
  await fire(hexInput(), "onKeyDown", "", { key: "Escape" });
  await fire(hexInput(), "onBlur", "445566");
  assert.equal(mobileOverride("m-bare").background, "#FFFFFF", "mobile: Escape restores the override from before focus");
  await show("desk", "box");
  const disclosure = () => need("Border width", "BUTTON");
  assert.equal(reactProps(disclosure())["aria-pressed"], undefined, "the border width disclosure has no aria-pressed");
  const wasOpen = reactProps(disclosure())["aria-expanded"];
  await fire(disclosure(), "onClick");
  assert.equal(reactProps(disclosure())["aria-expanded"], !wasOpen, "the disclosure toggles aria-expanded");
  if (!reactProps(disclosure())["aria-expanded"]) await fire(disclosure(), "onClick");
  const extras = first(container, byAttr("data-border-extras"))!;
  assert.equal(reactProps(disclosure())["aria-controls"], extras.getAttribute("id"), "aria-controls names the width row");
  await typeInto("Border width", "0");
  assert.equal(styleOf("desk", "box").borderWidth, 0, "border width 0 writes 0");
  await show("desk", "scrimNamed");
  assert.equal(reactProps(need("Scrim colour", "INPUT")).value, "black", "a CSS-named scrim colour shows as written");
  results.push("(l) hex writes at six digits, three expand on commit, Escape reverts without an undo step (desktop and mobile); border width 0 writes 0; the disclosure uses aria-expanded/controls; a named scrim colour shows as written");

  // ── (m) one Remove, one Escape, one dot: one undo step each ───────────────
  const undo = async () => act(async () => dispatchRef({ type: "UNDO" } as CanvasAction));
  // + Border then Remove on a mobile node whose base has no border.
  await show("mob", "m-undo");
  await click("Add border");
  assert.deepEqual(mobileOverride("m-undo"), { borderColor: "#E5E5E0", borderWidth: 1 }, "mobile + Border writes the override");
  let p0 = historyLength();
  await click("Remove Border");
  assert.equal(historyLength(), p0 + 1, "mobile Remove Border (empty base): exactly one history push");
  assert.ok(!("borderColor" in mobileOverride("m-undo")) && !("borderWidth" in mobileOverride("m-undo")), "the remove dropped both keys");
  await undo();
  assert.deepEqual(mobileOverride("m-undo"), { borderColor: "#E5E5E0", borderWidth: 1 }, "one undo returns to the bordered state");
  // Escape on a mobile node with a base fill and no override, then undo.
  await show("mob", "m-esc");
  const escHex = () => need("Fill colour", "INPUT");
  // The entry at the cursor (an undone entry after it is truncated by the next push).
  const lastBeforeEsc = current.history.entries[current.history.cursor]?.description;
  p0 = historyLength();
  await fire(escHex(), "onFocus");
  await fire(escHex(), "onChange", "112233");
  assert.equal(mobileOverride("m-esc").background, "#112233", "typing writes the override");
  await fire(escHex(), "onKeyDown", "", { key: "Escape" });
  await fire(escHex(), "onBlur", "112233");
  assert.ok(!("background" in mobileOverride("m-esc")), "Escape drops the override again");
  assert.equal(historyLength(), p0 + 1, "type + Escape: one history push (the burst's)");
  assert.equal(current.history.entries.at(-1)?.description, lastBeforeEsc, "Escape drops the burst's no-op entry: the newest entry is the one from before typing");
  await undo();
  assert.ok(!("background" in mobileOverride("m-esc")), "undo after Escape does not restore the typed hex");
  // Escape after the burst delay expired between two typings: still one push, nothing to restore.
  p0 = historyLength();
  await fire(escHex(), "onFocus");
  await fire(escHex(), "onChange", "112233");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
  await fire(escHex(), "onChange", "445566");
  await fire(escHex(), "onKeyDown", "", { key: "Escape" });
  await fire(escHex(), "onBlur", "445566");
  assert.equal(historyLength(), p0 + 1, "two typings 600ms apart then Escape: one history push");
  await undo();
  assert.ok(!("background" in mobileOverride("m-esc")), "and undo restores neither typed hex");
  // The header dot on mobile: one push, one undo.
  await click("Remove Fill");
  assert.equal(mobileOverride("m-esc").background, "", "mobile Remove over the base fill stores \"\"");
  p0 = historyLength();
  await click("Reset Fill override");
  assert.equal(historyLength(), p0 + 1, "the mobile header dot: one history push");
  assert.ok(!("background" in mobileOverride("m-esc")), "the dot drops the override");
  await undo();
  assert.equal(mobileOverride("m-esc").background, "", "one undo puts the removal back");
  // The header dot on an instance child, and a reset with nothing to reset.
  await show("desk", "inst2::master-child", instanceChild);
  await click("Remove Fill");
  const childStyle = () => (nodeOf("desk", "inst2").componentRef!.overrides["master-child"]?.style ?? {}) as Partial<DesignNodeStyle>;
  assert.equal(childStyle().background, "", "instance child remove stores \"\"");
  p0 = historyLength();
  await click("Reset Fill override");
  assert.equal(historyLength(), p0 + 1, "the instance child header dot: one history push");
  assert.ok(!("background" in childStyle()), "the dot drops the instance override");
  await undo();
  assert.equal(childStyle().background, "", "one undo puts the instance removal back");
  await click("Reset Fill override");
  // An override entry that exists but lacks the field: resetting it changes nothing.
  await click("Add border");
  assert.ok(childStyle().borderColor, "the instance child has an override entry");
  p0 = historyLength();
  await act(async () =>
    dispatchRef({ type: "RESET_INSTANCE_OVERRIDE_FIELD", itemId: "desk", instanceId: "inst2", masterNodeId: "master-child", category: "style", field: "letterSpacing" } as CanvasAction),
  );
  assert.equal(historyLength(), p0, "RESET_INSTANCE_OVERRIDE_FIELD with nothing to reset pushes nothing");
  await click("Remove Border");
  // Per-corner radius mode follows the value (undo, external writes), not only the selection.
  await show("desk", "rad");
  const radiusDisabled = () => reactProps(fieldInput("Corner radius")).disabled === true;
  assert.ok(!radiusDisabled(), "radius 4: one radius field");
  await click("Radius per corner");
  assert.equal(styleOf("desk", "rad").borderRadius, "4 4 4 4", "per corner writes four corners");
  assert.ok(radiusDisabled(), "per-corner mode is on");
  await undo();
  assert.equal(styleOf("desk", "rad").borderRadius, 4, "undo restores one radius");
  assert.ok(!radiusDisabled(), "after undo, per-corner mode is off again");
  await show("desk", "rad2");
  assert.ok(!radiusDisabled(), "radius 4 on another node: one radius field");
  await act(async () => dispatchRef({ type: "UPDATE_NODE_STYLE", itemId: "desk", nodeId: "rad2", style: { borderRadius: "1 2 3 4" } } as CanvasAction));
  assert.ok(radiusDisabled(), "an external write of unequal corners turns per-corner mode on");
  results.push("(m) one undo step each: mobile + Border → Remove (undo restores the border), type → Escape (undo restores nothing, also across an expired burst), the mobile and instance header dots; a no-op instance reset pushes nothing");

  // ── (n) other override fields never store undefined ───────────────────────
  const renderedMobileStyle = (nodeId: string) => {
    const item = saved().find((i) => i.id === "mob")!;
    return findDesignNodeById(resolveBreakpointTree(item.pageTree as DesignNode, "mobile"), nodeId)!.style;
  };
  const noUndefined = (nodeId: string) => Object.entries(mobileOverride(nodeId)).filter(([, v]) => v === undefined).map(([k]) => k);
  await show("mob", "m-misc");
  await pick("Font", "");
  assert.equal(mobileOverride("m-misc").fontFamily, "", "mobile font Default stores \"\" over the desktop Inter");
  assert.equal(renderedMobileStyle("m-misc").fontFamily, "", "after a save and load, mobile still inherits the font");
  await typeInto("Opacity", "100");
  assert.equal(renderedMobileStyle("m-misc").opacity, 1, "mobile opacity 100% saves as 1 over the desktop 0.5");
  await typeInto("Corner radius", "0");
  assert.equal(renderedMobileStyle("m-misc").borderRadius, 0, "mobile corner radius 0 saves as 0 over the desktop 8");
  await typeInto("Border width", "");
  assert.equal(renderedMobileStyle("m-misc").borderWidth, 0, "an empty mobile border width saves as 0 over the desktop 2");
  await typeInto("Font size", "");
  assert.ok(!("fontSize" in mobileOverride("m-misc")), "an empty mobile font size drops the override");
  assert.equal(renderedMobileStyle("m-misc").fontSize, 24, "and the saved render uses the desktop size");
  assert.deepEqual(noUndefined("m-misc"), [], "no override key holds undefined");
  // Base without a value: opacity 100% on mobile drops the override.
  await show("mob", "m-bare");
  await typeInto("Opacity", "50");
  assert.equal(mobileOverride("m-bare").opacity, 0.5, "mobile opacity 50 writes the override");
  await typeInto("Opacity", "100");
  assert.ok(!("opacity" in mobileOverride("m-bare")), "opacity 100% over an unset base drops the override");
  results.push("(n) mobile writes survive a JSON save: font Default stores \"\", opacity 100% stores 1, radius 0 and empty border width store 0, empty font size and opacity over an unset base drop the key; no override holds undefined");

  // ── (o) canvas, HTML and TSX agree after a mobile Remove ──────────────────
  // m-esc keeps the mobile Remove from (m) (undo put it back).
  assert.equal(mobileOverride("m-esc").background, "", "m-esc is removed on mobile");
  await show("mob", "m-ink");
  await click("Remove Text fill");
  const mobTree = saved().find((i) => i.id === "mob")!.pageTree as DesignNode;
  const resolvedMob = resolveBreakpointTree(mobTree, "mobile");
  assert.equal(designStyleToCSS(findDesignNodeById(resolvedMob, "m-esc")!.style).backgroundColor, undefined, "canvas: no mobile background");
  assert.equal(designStyleToCSS(findDesignNodeById(resolvedMob, "m-ink")!.style).color, undefined, "canvas: no mobile text colour (inherits)");
  const html = designNodeToHTML(mobTree);
  assert.match(html, /@media \(max-width: 767px\)[\s\S]*background-color: revert !important/, "HTML: the mobile rule reverts the background");
  assert.match(html, /@media \(max-width: 767px\)[\s\S]*color: revert !important/, "HTML: the mobile rule reverts the text colour");
  const tsx = designNodeToTSX(mobTree);
  const fontReset = "[@media(max-width:767px)]:![font-family:inherit]";
  assert.ok(tsx.includes(fontReset), "TSX exports the mobile family reset");
  const { compile } = await import("tailwindcss");
  const css = (await compile("@tailwind utilities;")).build([fontReset]);
  assert.match(css, /@media\s*\(max-width:\s*767px\)/, "font reset includes the mobile breakpoint itself");
  assert.match(css, /font-family:\s*inherit\s*!important/, "mobile font reset overrides the desktop inline family");
  assert.match(tsx, /bg-\[#FAFAF8\][^"]*\[@media\(max-width:767px\)\]:bg-transparent/, "TSX: the mobile class clears the background");
  assert.match(tsx, /text-\[#AA0000\][^"]*\[@media\(max-width:767px\)\]:text-inherit/, "TSX: the mobile class clears the text colour");
  results.push("(o) after a mobile Remove, the canvas render, the HTML export (revert) and the TSX export ([@media(max-width:767px)]:bg-transparent / text-inherit) agree");

  // ── (p) grid clear and clip mask in an override; no empty undo steps ──────
  await show("mob", "m-grid");
  let q0 = historyLength();
  await typeInto("Grid columns", "");
  assert.equal(historyLength(), q0 + 1, "mobile grid columns cleared: one history push");
  assert.equal(mobileOverride("m-grid").gridTemplate, "", "clearing grid columns over the desktop template stores \"\"");
  assert.equal(designStyleToCSS(renderedMobileStyle("m-grid")).gridTemplateColumns, undefined, "after a save and load mobile has no column template");
  const validated = validateAndNormalizeDesignTree(saved().find((i) => i.id === "mob")!.pageTree);
  assert.ok(validated.ok, "the mobile tree validates");
  const validatedGrid = findDesignNodeById(validated.tree, "m-grid")!;
  assert.equal(validatedGrid.responsiveOverrides?.mobile?.gridTemplate, "", "the tree validator keeps the \"\" grid override");
  await show("mob", "m-clip");
  const clipSelect = need("Clip mask", "SELECT");
  const noneOption = clipSelect.options.find((o) => o.value === "none")!;
  assert.equal(reactProps(noneOption).disabled, true, "mobile: No clip mask is disabled over a desktop mask");
  assert.match(first(container, byAttr("data-inspector-field", "Clip mask"))!.getAttribute("title") ?? "", /desktop/, "mobile: the clip field says why");
  q0 = historyLength();
  await fire(clipSelect, "onChange", "none");
  assert.equal(historyLength(), q0, "a blocked No clip mask pushes nothing");
  assert.ok(!("clipPath" in mobileOverride("m-clip")), "and writes nothing");
  await show("mob", "m-bare");
  q0 = historyLength();
  await typeInto("Opacity", "100");
  assert.equal(historyLength(), q0, "opacity 100% over an unset base with no override: no write, no empty undo step");
  q0 = historyLength();
  await pick("Clip mask", "none");
  assert.equal(historyLength(), q0, "No clip mask with no mask anywhere: no empty undo step (applyImmediate)");
  // Legacy blur on desktop: adding a shadow on mobile drops blur/shadow instead of storing blur 0.
  await show("mob", "m-legacy");
  await click("Add shadow");
  assert.ok(Array.isArray(mobileOverride("m-legacy").effects) && mobileOverride("m-legacy").effects!.length === 2, "the mobile effects list holds the converted blur and the new shadow");
  assert.ok(!("blur" in mobileOverride("m-legacy")) && !("shadow" in mobileOverride("m-legacy")), "no legacy blur/shadow is stored next to a non-empty effects list");
  results.push("(p) mobile: clearing grid columns stores \"\" (one push, saved render has no template); No clip mask over a desktop mask is disabled and says why; a write that changes nothing pushes no undo step");

  // ── (q) canvas-level frame item on mobile ─────────────────────────────────
  await act(async () => dispatchRef({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" } as CanvasAction));
  await show("cf", "cf");
  const cfItem = () => current.items.find((i) => i.id === "cf") as unknown as { style: DesignNodeStyle; responsiveOverrides?: { mobile?: Partial<DesignNodeStyle> } };
  const cfRendered = () => {
    const saved_ = saved().find((i) => i.id === "cf") as unknown as { style: DesignNodeStyle; responsiveOverrides?: { mobile?: Partial<DesignNodeStyle> } };
    return designStyleToCSS({ ...saved_.style, ...saved_.responsiveOverrides?.mobile });
  };
  q0 = historyLength();
  await typeInto("Opacity", "50");
  assert.equal(historyLength(), q0 + 1, "canvas frame, mobile opacity 50: one push");
  assert.equal(cfItem().responsiveOverrides?.mobile?.opacity, 0.5, "canvas frame: mobile opacity lands in its override");
  assert.equal(cfItem().style.opacity, undefined, "canvas frame: the base opacity is untouched");
  q0 = historyLength();
  await typeInto("Opacity", "100");
  assert.equal(historyLength(), q0 + 1, "canvas frame, mobile opacity 100: one push");
  assert.ok(!("opacity" in (cfItem().responsiveOverrides?.mobile ?? {})), "canvas frame: 100% over an unset base drops the override");
  assert.equal(cfRendered().opacity, undefined, "canvas frame: the saved mobile render is fully opaque");
  q0 = historyLength();
  await click("Add border");
  assert.equal(historyLength(), q0 + 1, "canvas frame + Border: one push");
  q0 = historyLength();
  await click("Remove Border");
  assert.equal(historyLength(), q0 + 1, "canvas frame Remove Border: one push");
  assert.ok(!("borderColor" in (cfItem().responsiveOverrides?.mobile ?? {})), "canvas frame: Remove drops the mobile border override");
  assert.equal(cfRendered().borderWidth, undefined, "canvas frame: the saved mobile render has no border");
  await undo();
  assert.equal(cfItem().responsiveOverrides?.mobile?.borderColor, "#E5E5E0", "canvas frame: one undo brings the border back");
  await act(async () => dispatchRef({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "desktop" } as CanvasAction));
  results.push("(q) canvas-level frame on mobile: opacity 50 → 100 renders opaque, + Border → Remove renders no border, one undo step each");

  // ── (r) mobile neutrals and an instance child over a master value ─────────
  await show("mob", "m-neutral");
  await typeInto("Rotation", "0");
  await click("Remove drop shadow");
  await pick("Blend mode", "normal");
  assert.deepEqual(mobileOverride("m-neutral").transform, {}, "mobile rotation 0 over a desktop rotate stores transform {}");
  assert.deepEqual(mobileOverride("m-neutral").effects, [], "removing the last effect stores effects []");
  assert.equal(mobileOverride("m-neutral").blendMode, "normal", "blend Normal stores \"normal\"");
  const neutralCss = designStyleToCSS(renderedMobileStyle("m-neutral"));
  assert.deepEqual(
    [neutralCss.transform, neutralCss.boxShadow, neutralCss.filter, neutralCss.mixBlendMode],
    [undefined, undefined, undefined, undefined],
    "after a save and load the mobile render has no transform, shadow, filter or blend",
  );
  await show("desk", "inst2::master-child", instanceChild);
  await typeInto("Opacity", "100");
  assert.equal(childStyle().opacity, 1, "instance child opacity 100% over the master's 0.5 stores 1");
  const savedInst2 = findDesignNodeById(saved().find((i) => i.id === "desk")!.pageTree as DesignNode, "inst2")!;
  assert.equal(findDesignNodeById(resolveInstance(savedInst2, current.components[0]), "inst2::master-child")!.style.opacity, 1, "after a save the instance child renders opaque");
  results.push("(r) mobile transform {}, effects [] and blend \"normal\" render neutral after a save; an instance child's 100% over the master's 0.5 stores 1");

  // ── (s) desktop writes dispatch what they did before ──────────────────────
  const capture = async (what: () => Promise<void>) => {
    actionLog.length = 0;
    await what();
    return actionLog.map((a) => ({ ...a }));
  };
  await show("desk", "box");
  let log = await capture(() => typeInto("Opacity", "40"));
  assert.deepEqual(log, [{ type: "PUSH_HISTORY", description: "Styled frame" }, { type: "UPDATE_NODE_STYLE", itemId: "desk", nodeId: "box", style: { opacity: 0.4 } }], "desktop opacity: PUSH_HISTORY then UPDATE_NODE_STYLE");
  if (find("Add fill", "BUTTON")) await click("Add fill");
  log = await capture(() => click("Remove Fill"));
  assert.deepEqual(log, [{ type: "PUSH_HISTORY", description: "Removed fill" }, { type: "UPDATE_NODE_STYLE", itemId: "desk", nodeId: "box", style: { background: undefined, gradient: undefined } }], "desktop Remove Fill: PUSH_HISTORY then UPDATE_NODE_STYLE with undefined");
  await click("Add fill");
  log = await capture(() => click("Horizontal stack"));
  assert.deepEqual(log.map((a) => a.type), ["PUSH_HISTORY", "UPDATE_NODE_STYLE"], "desktop layout mode: PUSH_HISTORY then UPDATE_NODE_STYLE");
  await show("desk", "label");
  log = await capture(() => typeInto("Font size", "20"));
  assert.deepEqual(log, [{ type: "PUSH_HISTORY", description: "Styled text" }, { type: "UPDATE_NODE_STYLE", itemId: "desk", nodeId: "label", style: { fontSize: 20 } }], "desktop font size: PUSH_HISTORY then UPDATE_NODE_STYLE");
  await show("desk", ["mA", "mB"]);
  log = await capture(() => typeInto("Opacity", "70"));
  assert.deepEqual(log, [{ type: "PUSH_HISTORY", description: "Styled 2 nodes" }, { type: "UPDATE_NODE_STYLE_BATCH", itemId: "desk", nodeIds: ["mA", "mB"], style: { opacity: 0.7 }, historyPushed: true }], "desktop multi-select opacity: PUSH_HISTORY then one batch");
  results.push("(s) desktop parity: opacity, Remove Fill, layout mode, font size and a multi-select edit dispatch PUSH_HISTORY then the same style action as before");

  // ── (i) every field that existed before is reachable ──────────────────────
  type Reach = { field: string; nodeId: string; setup?: () => Promise<void>; find: () => FakeElement | null };
  const REACHABLE: Reach[] = [
    { field: "Fill type (solid / gradient)", nodeId: "box", find: () => find("Fill type", "SELECT") },
    { field: "Fill colour (background)", nodeId: "box", find: () => find("Fill colour", "INPUT") },
    { field: "Gradient editor (stops)", nodeId: "gradShow", find: () => find("Pick color for stop 1", "BUTTON") },
    { field: "Text colour (foreground)", nodeId: "label", find: () => find("Text fill colour", "INPUT") },
    { field: "Object fit (image)", nodeId: "pic", find: () => first(container, byAttr("data-inspector-segmented", "Image fit")) },
    { field: "Cover image add", nodeId: "box", find: () => find("Add image fill", "BUTTON") },
    { field: "Cover image URL, size, position, remove", nodeId: "inst", find: () => (find("Image URL", "INPUT") && find("Image size", "SELECT") && find("Image position", "INPUT") && find("Remove image fill", "BUTTON")) },
    { field: "Scrim toggle", nodeId: "inst", find: () => find("Scrim", "INPUT") },
    { field: "Scrim colour and opacity", nodeId: "scrimHost", setup: async () => {
      await click("Add image fill");
      await typeInto("Image URL", "https://example.com/c.png");
      // the checkbox reads e.target.checked
      await act(async () => (reactProps(need("Scrim", "INPUT")).onChange as (e: unknown) => void)({ target: { checked: true } }));
    }, find: () => find("Scrim colour", "INPUT") && find("Scrim opacity", "INPUT") },
    { field: "Drop shadow / inner shadow (add, type)", nodeId: "box", find: () => find("Add shadow", "BUTTON") },
    { field: "Layer blur / background blur (add, type)", nodeId: "box", find: () => find("Add effect", "BUTTON") },
    { field: "Border add", nodeId: "fresh", find: () => find("Add border", "BUTTON") },
    { field: "Border colour, width, remove", nodeId: "fresh", setup: async () => {
      await click("Add border");
      await click("Border width");
    }, find: () => find("Border colour", "INPUT") && find("Border width", "INPUT") && find("Remove Border", "BUTTON") },
    { field: "Divider line colour", nodeId: "rule", find: () => find("Line colour", "INPUT") },
    { field: "Overflow (visible / clip)", nodeId: "box", setup: () => pick("Overflow", "hidden"), find: () => find("Overflow", "SELECT") },
    { field: "Clip mask circle (radius, centre)", nodeId: "box", setup: () => pick("Clip mask", "circle"), find: () => find("Clip radius", "INPUT") && find("Clip centre X", "INPUT") },
    { field: "Clip mask ellipse", nodeId: "box", setup: () => pick("Clip mask", "ellipse"), find: () => find("Clip radius X", "INPUT") && find("Clip radius Y", "INPUT") },
    { field: "Clip mask inset (sides, link, radius)", nodeId: "box", setup: () => pick("Clip mask", "inset"), find: () => find("Clip inset top", "INPUT") && (find("Same inset on all sides", "BUTTON") ?? find("Edit each inset side", "BUTTON")) && find("Clip inset radius", "INPUT") },
    { field: "Clip mask polygon (preset, points, add, remove)", nodeId: "box", setup: async () => {
      await pick("Clip mask", "polygon");
      await pick("Polygon preset", "diamond");
    }, find: () => find("Point 1 X", "INPUT") && find("Remove point 1", "BUTTON") && first(container, (el) => el.tagName === "BUTTON" && el.textContent.includes("Add point")) },
    { field: "Selection colours", nodeId: "box", find: () => section("Selection colours") },
    { field: "Transform scale and origin", nodeId: "box", setup: async () => {
      if (find("Add transform", "BUTTON")) await click("Add transform");
    }, find: () => (section("Transform") && first(section("Transform")!, (el) => el.tagName === "BUTTON" && el.getAttribute("title") === "Origin 0% 0%")) },
  ];
  for (const entry of REACHABLE) {
    await show("desk", entry.nodeId);
    if (entry.setup) await entry.setup();
    assert.ok(entry.find(), `reachable: ${entry.field}`);
  }
  assert.equal(nodeOf("desk", "box").style.clipPath?.type, "polygon", "the clip mask setups wrote clipPath");
  assert.equal(nodeOf("desk", "box").style.clipPath?.polygon?.length, 4, "the diamond preset wrote four points");
  results.push(`(i) reachable: ${REACHABLE.map((r) => r.field).join("; ")}`);

  for (const order of [["named", "grad"], ["grad", "named"]]) {
    await show("desk", "grad");
    await pick("Fill type", "gradient");
    const original = styleOf("desk", "grad").gradient;
    await show("desk", order);
    assert.equal(reactProps(need("Fill type", "SELECT")).value, "mixed");
    await pick("Fill type", "gradient");
    assert.deepEqual(styleOf("desk", "grad").gradient, original);
    assert.equal(styleOf("desk", "named").gradient?.stops[0].color, styleOf("desk", "named").background);
    await show("desk", "named");
    await pick("Fill type", "solid");
    await show("desk", order);
    await pick("Fill type", "solid");
    for (const id of order) assert.equal(styleOf("desk", id).gradient, undefined);
  }
  results.push("Mixed fill conversion works in either selection order and preserves existing gradients");

  await show("desk", "box");
  await click("Add shadow");
  for (const [id, label] of [["box", "drop shadow colour"], ["scrimNamed", "Scrim colour"], ["rule", "Line colour"]]) {
    await show("desk", id);
    const input = () => need(label, "INPUT");
    const before = JSON.stringify(styleOf("desk", id));
    await fire(input(), "onFocus");
    await fire(input(), "onChange", "891234");
    assert.notEqual(JSON.stringify(styleOf("desk", id)), before, label + " writes live");
    await fire(input(), "onKeyDown", "", { key: "Escape" });
    await fire(input(), "onBlur", "891234");
    assert.deepEqual(JSON.parse(JSON.stringify(styleOf("desk", id))), JSON.parse(before), label + " restores stored values");
  }
  results.push("Escape restores shadow, scrim and divider edits");

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log(`inspector-layers proof: ${results.length}/${results.length} checks passed`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-layers proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
