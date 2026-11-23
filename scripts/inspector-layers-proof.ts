/**
 * Proof: the layer rows and section order (inspector rebuild, step 3) keep their contracts.
 *
 * Mounts the real DesignNodeInspector with react-dom/client on the in-memory DOM from
 * scripts/lib/fake-inspector-dom.ts, under a CanvasContext whose state comes from the real
 * canvasReducer. Handlers are called through the props React stores on each DOM node, the same
 * functions a browser event would reach.
 *
 * Model facts the rows follow: the style holds ONE colour string per slot (`background`,
 * `foreground`, `borderColor`), opacity is that string's alpha, and there is no visibility flag.
 * So the `+` adds the slot's single value and disappears once it exists, and the eye writes the
 * same colour at alpha 0 (and back to the alpha it had). Checks:
 *
 *   (a) hex and opacity: typing a hex into Fill, Text fill and Border writes "#RRGGBB" (keeping
 *       the alpha the row had), opacity writes rgba(r, g, b, a) and 100% writes the hex back; one
 *       history entry per edit burst, pushed before the change;
 *   (b) remove: Fill clears background and gradient, Border clears colour and width, Text fill
 *       clears foreground; each section collapses to its header with a `+`; history first;
 *   (c) add: `+` writes the default (fill #FFFFFF, also over "transparent", which reads as empty;
 *       border #E5E5E0 at 1px, text fill the nearest
 *       ancestor's colour, else #1A1A1A), and the `+` is gone while a value exists;
 *   (d) eye: hiding writes the same colour at alpha 0 (hex unchanged, row says Show); showing
 *       restores the alpha it had (50% here); after a remount it restores 100%; a gradient fill
 *       has no eye; a colour that is not hex/rgb has a disabled eye;
 *   (e) mobile: hex, opacity, eye, remove and add on a mobile artboard write
 *       responsiveOverrides.mobile only (base untouched); the row shows the override and its dot
 *       resets it;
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
        { id: "master-child", type: "frame", name: "Inner", style: { background: "#FFFFFF" }, children: [] },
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
      artboard("mob", "mobile", [
        { id: "m-box", type: "frame", name: "Mobile box", style: { background: "#FAFAF8", borderColor: "#E5E5E0", borderWidth: 1 }, children: [] },
        { id: "m-bare", type: "frame", name: "Mobile bare", style: {}, children: [] },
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

  function Harness() {
    const [state, dispatch] = React.useReducer(
      canvasReducer as (state: CanvasReducerState, action: CanvasAction) => CanvasReducerState,
      current,
    );
    current = state;
    const [, force] = React.useState(0);
    rerender = () => force((n) => n + 1);
    const item = state.items.find((i) => i.id === target.itemId) as ArtboardItem;
    const nodes = target.resolve
      ? [target.resolve(state)]
      : target.nodeIds.map((id) => findDesignNodeById(item.pageTree as DesignNode, id)!);
    assert.ok(nodes.every(Boolean), `nodes ${target.nodeIds.join(", ")} exist`);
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

  const show = async (itemId: string, nodeId: string, resolve?: Target["resolve"]) => {
    target = { itemId, nodeIds: [nodeId], resolve, mount: target.mount };
    await act(async () => rerender());
  };
  /** Same selection, fresh component: what a reload or reselect does to UI-only memory. */
  const remount = async () => {
    target = { ...target, mount: target.mount + 1 };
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

  const fire = async (el: FakeElement, handler: "onChange" | "onClick" | "onBlur", value = "") => {
    const t = { value, checked: false };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({ ...noopEvent, target: t, currentTarget: t, nativeEvent: {} });
    });
  };
  const click = (label: string) => fire(need(label, "BUTTON"), "onClick");
  /** Types into an input and blurs it, as a designer does: one edit burst. */
  const typeInto = async (label: string, value: string) => {
    const input = need(label, "INPUT");
    await fire(input, "onChange", value);
    await fire(need(label, "INPUT"), "onBlur");
  };
  /** Chooses an option the select really offers (a handler would accept any value). */
  const pick = async (label: string, value: string) => {
    const select = need(label, "SELECT");
    assert.ok(select.options.some((o) => o.value === value), `"${label}" offers ${value}`);
    await fire(select, "onChange", value);
  };
  const isDisabledButton = (label: string) => reactProps(need(label, "BUTTON")).disabled === true;
  const historyLength = () => current.history.entries.length;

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

  // ── (d) eye: alpha 0 and back ─────────────────────────────────────────────
  await show("desk", "box");
  await typeInto("Fill opacity", "50");
  assert.equal(styleOf("desk", "box").background, "rgba(255, 255, 255, 0.5)", "fill at 50%");
  before = historyLength();
  await click("Hide Fill");
  assert.equal(styleOf("desk", "box").background, "rgba(255, 255, 255, 0)", "Hide writes the same colour at alpha 0");
  assert.equal(historyLength(), before + 1, "Hide: one history entry");
  assert.equal(historyBefore("desk", "box").style.background, "rgba(255, 255, 255, 0.5)", "Hide: history holds the visible colour");
  assert.ok(find("Show Fill", "BUTTON") !== null && find("Hide Fill", "BUTTON") === null, "the eye now offers Show");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "FFFFFF", "the hex stays while hidden");
  await click("Show Fill");
  assert.equal(styleOf("desk", "box").background, "rgba(255, 255, 255, 0.5)", "Show restores the 50% it had");
  await click("Hide Fill");
  await remount();
  assert.ok(find("Show Fill", "BUTTON") !== null, "after a remount the row still reads hidden (alpha 0 is in the model)");
  await click("Show Fill");
  assert.equal(styleOf("desk", "box").background, "#FFFFFF", "after a remount Show restores 100%");
  await click("Hide Border");
  assert.equal(styleOf("desk", "box").borderColor, "rgba(229, 229, 224, 0)", "Hide Border writes alpha 0");
  assert.equal(styleOf("desk", "box").borderWidth, 1, "Hide Border keeps the width");
  await click("Show Border");
  await show("desk", "label");
  await click("Add text fill");
  await click("Hide Text fill");
  assert.equal(styleOf("desk", "label").foreground, "rgba(26, 26, 26, 0)", "Hide Text fill writes alpha 0");
  await click("Show Text fill");
  assert.equal(styleOf("desk", "label").foreground, "#1A1A1A", "Show Text fill restores it");
  await show("desk", "grad");
  await click("Add fill");
  await pick("Fill type", "gradient");
  assert.ok(styleOf("desk", "grad").gradient, "the kind menu switches the fill to a gradient");
  assert.ok(find("Hide Fill", "BUTTON") === null && find("Show Fill", "BUTTON") === null, "a gradient fill has no eye");
  await show("desk", "named");
  assert.equal(isDisabledButton("Hide Fill"), true, "a named colour (white) has a disabled eye");
  results.push("(d) eye: hide writes alpha 0 (hex kept, history first), show restores the alpha it had or 100% after a remount; no eye on a gradient; disabled on a named colour");

  // ── (e) mobile overrides ──────────────────────────────────────────────────
  await show("mob", "m-box");
  await typeInto("Fill colour", "102030");
  assert.equal(mobileOverride("m-box").background, "#102030", "mobile hex writes the mobile override");
  assert.equal(styleOf("mob", "m-box").background, "#FAFAF8", "mobile hex leaves the base fill");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "102030", "the row shows the mobile override");
  await typeInto("Border opacity", "40");
  assert.equal(mobileOverride("m-box").borderColor, "rgba(229, 229, 224, 0.4)", "mobile opacity writes the override");
  assert.equal(styleOf("mob", "m-box").borderColor, "#E5E5E0", "mobile opacity leaves the base border");
  await click("Hide Fill");
  assert.equal(mobileOverride("m-box").background, "rgba(16, 32, 48, 0)", "mobile eye writes the override");
  assert.equal(styleOf("mob", "m-box").background, "#FAFAF8", "mobile eye leaves the base fill");
  await click("Reset Fill override");
  assert.ok(!("background" in mobileOverride("m-box")), "the override dot resets the mobile fill");
  assert.equal(reactProps(need("Fill colour", "INPUT")).value, "FAFAF8", "after reset the row shows the base fill");
  await click("Remove Border");
  assert.ok("borderColor" in mobileOverride("m-box") && mobileOverride("m-box").borderColor === undefined, "mobile remove writes the override key");
  assert.equal(styleOf("mob", "m-box").borderColor, "#E5E5E0", "mobile remove leaves the base border");
  await show("mob", "m-bare");
  await click("Add fill");
  assert.equal(mobileOverride("m-bare").background, "#FFFFFF", "mobile + writes the override");
  assert.equal(styleOf("mob", "m-bare").background, undefined, "mobile + leaves the base empty");
  results.push("(e) mobile: hex, opacity, eye, remove and + write responsiveOverrides.mobile only; the row shows the override; its dot resets it");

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
    { field: "Transform scale and origin", nodeId: "box", find: () => (section("Transform") && first(section("Transform")!, (el) => el.tagName === "BUTTON" && el.getAttribute("title") === "Origin 0% 0%")) },
  ];
  for (const entry of REACHABLE) {
    await show("desk", entry.nodeId);
    if (entry.setup) await entry.setup();
    assert.ok(entry.find(), `reachable: ${entry.field}`);
  }
  assert.equal(nodeOf("desk", "box").style.clipPath?.type, "polygon", "the clip mask setups wrote clipPath");
  assert.equal(nodeOf("desk", "box").style.clipPath?.polygon?.length, 4, "the diamond preset wrote four points");
  results.push(`(i) reachable: ${REACHABLE.map((r) => r.field).join("; ")}`);

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log("inspector-layers proof: 9/9 checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-layers proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
