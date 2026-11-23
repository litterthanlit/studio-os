/**
 * Proof: the rebuilt inspector rows (inspector rebuild, step 1) keep their contracts.
 *
 * Mounts the real DesignNodeInspector with react-dom/client on a minimal in-memory DOM, under a
 * CanvasContext whose state comes from the real canvasReducer (dispatches re-render the tree, as
 * CanvasProvider does). Handlers are called through the props React stores on each DOM node, the
 * same functions a browser event would reach. Checks:
 *
 *   (a) every numeric field, select and text input in Position, Size, Appearance and Typography
 *       renders a leading glyph or letter, for a frame (breakout, per-corner radius, min/max open)
 *       and a text node;
 *   (b) the W/H unit menus write `width`/`height` as "hug", "fill" or a measured number through the
 *       reducer, typing a number writes a number, each menu change pushes history BEFORE the
 *       mutation, Hug/Fill fields show the measured size as placeholder, and on a mobile artboard
 *       the menu writes `responsiveOverrides.mobile` only;
 *   (c) override resets clear exactly their own override: width, font size, font family and font
 *       weight on mobile, rotate without the scale beside it; the weight select's "Inherit" clears
 *       the weight back to undefined;
 *   (d) fields an instance may not override (X, Y, W, H, Z, position mode) render disabled with the
 *       "Controlled by master component" title, while allowed ones stay enabled; on an instance
 *       child, edits land in the instance's override map (filtered by filterAllowedOverrides) and
 *       the override reset clears them;
 *   (e) Typography offers no vertical-align control, and no control in Position, Size, Appearance
 *       or Typography writes display / flexDirection / justifyContent on a text node.
 *
 * Run: npm run proof:inspector-rows
 */
import assert from "node:assert/strict";

// ─── Minimal DOM (enough for react-dom/client: elements, text, inputs, selects) ─

class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument: FakeDocument;
  nodeType: number;
  nodeName: string;
  constructor(nodeType: number, nodeName: string, doc: FakeDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = (doc ?? this) as FakeDocument;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  appendChild(child: FakeNode) {
    child.parentNode?.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    if (!before) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  addEventListener() {}
  removeEventListener() {}
  remove() {
    this.parentNode?.removeChild(this);
  }
  contains(other: FakeNode | null): boolean {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.appendChild(new FakeText(value, this.ownerDocument));
  }
}

class FakeText extends FakeNode {
  nodeValue: string;
  constructor(value: string, doc: FakeDocument) {
    super(3, "#text", doc);
    this.nodeValue = value;
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(value: string) {
    this.nodeValue = value;
  }
}

class FakeElement extends FakeNode {
  attributes = new Map<string, string>();
  style: Record<string, string> & { setProperty: (k: string, v: string) => void } = Object.assign(
    Object.create(null) as Record<string, string>,
    { setProperty(this: Record<string, string>, key: string, value: string) { this[key] = value; } },
  );
  namespaceURI: string;
  tagName: string;
  private valueProp: string | undefined;
  selected = false;
  defaultSelected = false;
  constructor(tag: string, doc: FakeDocument, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get value(): string {
    if (this.tagName === "SELECT") return this.options.find((o) => o.selected)?.value ?? "";
    if (this.valueProp !== undefined) return this.valueProp;
    const attr = this.attributes.get("value");
    if (attr !== undefined) return attr;
    return this.tagName === "OPTION" ? this.textContent : "";
  }
  set value(next: string) {
    this.valueProp = String(next);
  }
  /** react-dom walks `select.options` to mark the selected one. */
  get options(): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement && c.tagName === "OPTION") out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  setAttributeNS(_ns: string, name: string, value: string) {
    this.setAttribute(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  get className() {
    return this.getAttribute("class") ?? "";
  }
  set className(value: string) {
    this.setAttribute("class", value);
  }
  /** Popovers look for the editor shell to portal into; none here, so they fall back to body. */
  closest() {
    return null;
  }
}

/**
 * Rendered sizes the fake DOM reports, per canvas item: what the inspector reads when switching
 * W/H to Fixed (rect / zoom) and what its ResizeObserver reports for the Hug/Fill placeholder.
 * Desktop and mobile artboards share node ids, so different sizes per item prove the lookup is
 * scoped to the inspected artboard. "title" is wider so a multi-select of box + title differs.
 */
const MEASURED = { width: 321, height: 123 };
const MEASURED_MOBILE = { width: 343, height: 80 };
function measuredFor(itemId: string, nodeId: string) {
  const base = itemId === "mob" ? MEASURED_MOBILE : MEASURED;
  return nodeId === "title" ? { ...base, width: 500 } : base;
}
type FakeRendered = { itemId: string; nodeId: string; getBoundingClientRect: () => { width: number; height: number } };
const SCOPED_NODE = /^\[data-canvas-item-id="([^"]+)"\] \[data-node-id="([^"]+)"\]$/;

/** ResizeObserver stub: reports the fake rendered size of each observed node once, on observe. */
class FakeResizeObserver {
  constructor(private callback: (entries: unknown[]) => void) {}
  observe(target: FakeRendered) {
    const size = measuredFor(target.itemId, target.nodeId);
    queueMicrotask(() => this.callback([{ target, borderBoxSize: [{ inlineSize: size.width, blockSize: size.height }] }]));
  }
  unobserve() {}
  disconnect() {}
}

class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  defaultView: unknown = null;
  documentElement: FakeElement;
  head: FakeElement;
  body: FakeElement;
  constructor() {
    super(9, "#document", null);
    this.documentElement = new FakeElement("html", this);
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  getElementById() {
    return null;
  }
  /** Only the artboard-scoped node lookup resolves; an unscoped `[data-node-id]` query finds nothing. */
  querySelector(selector: string): FakeRendered | null {
    const match = SCOPED_NODE.exec(selector);
    if (!match) return null;
    const [, itemId, nodeId] = match;
    return { itemId, nodeId, getBoundingClientRect: () => ({ ...measuredFor(itemId, nodeId) }) };
  }
  querySelectorAll() {
    return [];
  }
  createElement(tag: string) {
    return new FakeElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new FakeElement(tag, this, ns);
  }
  createTextNode(value: string) {
    return new FakeText(value, this);
  }
}

const document = new FakeDocument();
class HTMLIFrameElement {}
class HTMLElement {}
const fakeWindow = {
  document,
  HTMLIFrameElement,
  HTMLElement,
  event: undefined,
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (callback: (time: number) => void) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
document.defaultView = fakeWindow;
Object.assign(globalThis, {
  window: fakeWindow,
  document,
  HTMLElement,
  ResizeObserver: FakeResizeObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
});

// ─── DOM helpers ─────────────────────────────────────────────────────────────

function* walk(node: FakeNode): Generator<FakeElement> {
  for (const child of node.childNodes) {
    if (child instanceof FakeElement) {
      yield child;
      yield* walk(child);
    }
  }
}
const all = (root: FakeNode, pred: (el: FakeElement) => boolean) => [...walk(root)].filter(pred);
const first = (root: FakeNode, pred: (el: FakeElement) => boolean) => all(root, pred)[0] ?? null;
const byAttr = (name: string, value?: string) => (el: FakeElement) =>
  value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value;

function closest(el: FakeElement, pred: (el: FakeElement) => boolean): FakeElement | null {
  for (let n: FakeNode | null = el; n; n = n.parentNode) if (n instanceof FakeElement && pred(n)) return n;
  return null;
}

/** react-dom sets an input's type as a property, not an attribute. */
const inputType = (el: FakeElement) => (el as unknown as { type?: string }).type ?? el.getAttribute("type");

type Props = Record<string, unknown>;
function reactProps(el: FakeElement): Props {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  assert.ok(key, `<${el.tagName.toLowerCase()}> has React props`);
  return (el as unknown as Record<string, Props>)[key];
}
const noopEvent = { preventDefault() {}, stopPropagation() {} };

// ─── Harness ─────────────────────────────────────────────────────────────────

async function main() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { findDesignNodeById } = await import("../lib/canvas/design-node");
  const { resolveBreakpointTree } = await import("../lib/canvas/responsive-tree");
  const { resolveInstance } = await import("../lib/canvas/component-resolver");
  const { DesignNodeInspector } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;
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
      style: {},
      children: [
        {
          id: "master-child",
          type: "text",
          name: "Label",
          content: { text: "Label" },
          style: { fontSize: 16, transform: { rotate: 10 } },
        },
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
        {
          id: "box",
          type: "frame",
          name: "Box",
          style: {
            position: "absolute",
            x: 10,
            y: 20,
            width: 400,
            height: 200,
            minWidth: 50,
            borderRadius: "8 8 0 0",
            opacity: 0.5,
          },
          children: [],
        },
        {
          id: "title",
          type: "text",
          name: "Title",
          content: { text: "Hello" },
          style: { fontSize: 32, lineHeight: 1.1, fontWeight: 700 },
        },
        {
          id: "inst",
          type: "frame",
          name: "Card instance",
          style: { position: "absolute", x: 0, y: 0, width: 300, height: 100 },
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
        {
          id: "inst2",
          type: "frame",
          name: "Card instance 2",
          style: {},
          componentRef: {
            masterId: "master-1",
            masterVersion: 1,
            overrides: { "master-child": { style: { opacity: 0.5 } } },
          },
        },
      ]),
      artboard("mob", "mobile", [
        { id: "box", type: "frame", name: "Box (mobile)", style: { width: "fill", height: 120 }, children: [] },
        {
          id: "m-box",
          type: "frame",
          name: "Mobile box",
          style: { width: 400, height: 200, transform: { rotate: 5 } },
          responsiveOverrides: { mobile: { width: 100, transform: { rotate: 15, scale: { x: 2, y: 2 } } } },
        },
        {
          id: "m-title",
          type: "text",
          name: "Mobile title",
          content: { text: "Hi" },
          style: { fontSize: 32 },
          responsiveOverrides: { mobile: { width: 150, fontSize: 20, fontFamily: "Inter", fontWeight: 600 } },
        },
      ]),
    ],
  };

  /** The resolved instance child, as the inspector panel sees it (composite id, from the resolver). */
  const instanceChild = (state: CanvasReducerState): DesignNode => {
    const item = state.items.find((i) => i.id === "desk") as ArtboardItem;
    const inst = findDesignNodeById(item.pageTree as DesignNode, "inst2")!;
    const resolved = resolveInstance(inst, state.components[0]);
    return findDesignNodeById(resolved, "inst2::master-child")!;
  };

  let current: CanvasReducerState = createInitialReducerState(initial);
  type Target = {
    itemId: string;
    nodeIds: string[];
    /** Builds the node(s) from state instead of looking them up in the item's tree. */
    resolve?: (state: CanvasReducerState) => DesignNode;
  };
  let target: Target = { itemId: "desk", nodeIds: ["box"] };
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
      // key: remount per node, as the inspector panel does when the selection changes
      React.createElement(DesignNodeInspector, {
        key: `${target.itemId}/${target.nodeIds.join(",")}`,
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
    target = { itemId, nodeIds: Array.isArray(nodeId) ? nodeId : [nodeId], resolve };
    await act(async () => rerender());
  };
  const nodeOf = (itemId: string, nodeId: string) => {
    const item = current.items.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const field = (label: string) => {
    const el = first(container, byAttr("data-inspector-field", label));
    assert.ok(el, `field "${label}" renders`);
    return el;
  };
  const section = (title: string) => {
    const el = first(container, byAttr("data-inspector-section", title));
    assert.ok(el, `section "${title}" renders`);
    return el;
  };

  const results: string[] = [];

  const fire = async (el: FakeElement, handler: "onChange" | "onClick", value = "") => {
    const target = { value, checked: false };
    await act(async () => {
      (reactProps(el)[handler] as (e: unknown) => void)({
        ...noopEvent,
        target,
        currentTarget: target,
        nativeEvent: {},
      });
    });
  };
  const resetIn = (label: string) => first(field(label), byAttr("data-override-reset"));
  const clickReset = async (label: string) => {
    const btn = resetIn(label);
    assert.ok(btn, `"${label}" shows its override reset control`);
    await fire(btn, "onClick");
  };

  // ── (a) every field carries a glyph or a letter ──────────────────────────
  const isFieldControl = (el: FakeElement) =>
    el.tagName === "SELECT" ||
    (el.tagName === "INPUT" && (inputType(el) === "number" || inputType(el) === "text"));
  const checkGlyphs = (label: string, sections: string[], minimum: { number: number; select: number; text: number }) => {
    const counts = { number: 0, select: 0, text: 0 };
    for (const title of sections) {
      const sec = section(title);
      for (const control of all(sec, isFieldControl)) {
        const kind = control.tagName === "SELECT" ? "select" : (inputType(control) as "number" | "text");
        counts[kind] += 1;
        const name = control.getAttribute("aria-label") ?? reactProps(control)["aria-label"] ?? "(unnamed)";
        const shell = closest(control, byAttr("data-inspector-field"));
        assert.ok(shell && sec.contains(shell), `${label} › ${title}: ${kind} "${name}" sits in a glyph field`);
        const leading = first(shell, byAttr("data-field-leading"));
        assert.ok(leading, `${label} › ${title}: ${kind} "${name}" renders a leading glyph or letter`);
        const hasGlyph = all(leading, (el) => el.tagName === "SVG").length > 0 || leading.textContent.trim().length > 0;
        assert.ok(hasGlyph, `${label} › ${title}: ${kind} "${name}" leading slot is not empty`);
      }
    }
    for (const kind of ["number", "select", "text"] as const) {
      assert.ok(counts[kind] >= minimum[kind], `${label}: found ${counts[kind]} ${kind} fields, expected at least ${minimum[kind]}`);
    }
    return counts;
  };
  await show("desk", "box");
  // number: X Y rot Z W H opacity radius TL TR BR BL; select: W/H menus, ratio, blend; text: min W, min H, max W
  const frameCount = checkGlyphs("frame", ["Position", "Size", "Appearance"], { number: 12, select: 4, text: 3 });
  await show("desk", "title");
  // number: X Y rot W H opacity radius size lh ls; select: W/H menus, blend, font, weight
  const textCount = checkGlyphs("text", ["Position", "Size", "Appearance", "Typography"], { number: 10, select: 5, text: 0 });
  results.push(
    `(a) glyphs: frame ${frameCount.number} numeric / ${frameCount.select} select / ${frameCount.text} text fields, ` +
      `text node ${textCount.number} / ${textCount.select} / ${textCount.text}, each with a glyph or letter`,
  );

  // ── (b) W/H unit menus write through the reducer, history first ──────────
  await show("desk", "box");
  const unitMenu = (label: string) => {
    const select = first(field(label), byAttr("data-unit-menu"));
    assert.ok(select, `${label} has a unit menu`);
    return select;
  };
  const chooseUnit = async (label: string, value: string) => {
    const before = current.history.entries.length;
    await fire(unitMenu(label), "onChange", value);
    assert.equal(current.history.entries.length, before + 1, `${label} → ${value}: one history entry`);
  };
  const lastHistoryValue = (axis: "width" | "height") => {
    const entry = current.history.entries.at(-1)!;
    const item = entry.stateBefore.find((i) => i.id === "desk") as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, "box")!.style[axis];
  };
  const numberInput = (label: string) => {
    const input = first(field(label), (el) => el.tagName === "INPUT");
    assert.ok(input, `${label} has an input`);
    return input;
  };
  for (const [label, axis] of [["Width", "width"], ["Height", "height"]] as const) {
    const start = nodeOf("desk", "box").style[axis];
    await chooseUnit(label, "hug");
    assert.equal(nodeOf("desk", "box").style[axis], "hug", `${label} menu "Hug" writes "hug"`);
    assert.equal(lastHistoryValue(axis), start, `${label} → hug: history recorded the value before the change`);
    assert.equal(
      reactProps(numberInput(label)).placeholder,
      String(MEASURED[axis]),
      `${label} in Hug shows the measured size as placeholder`,
    );
    await chooseUnit(label, "fill");
    assert.equal(nodeOf("desk", "box").style[axis], "fill", `${label} menu "Fill" writes "fill"`);
    assert.equal(lastHistoryValue(axis), "hug", `${label} → fill: history recorded "hug" first`);
    await chooseUnit(label, "fixed");
    assert.equal(nodeOf("desk", "box").style[axis], MEASURED[axis], `${label} menu "Fixed" writes the measured number`);
    assert.equal(lastHistoryValue(axis), "fill", `${label} → fixed: history recorded "fill" first`);
    assert.equal(unitMenu(label).value, "fixed", `${label} menu shows Fixed after the switch`);
  }
  // Typing a number while Hug writes a number (Fixed).
  await chooseUnit("Width", "hug");
  await fire(numberInput("Width"), "onChange", "250");
  assert.equal(nodeOf("desk", "box").style.width, 250, "typing 250 into W writes the number 250");
  // The Size + cannot hide min/max while a value is set (box has minWidth).
  const sizePlus = first(section("Size"), (el) => el.tagName === "BUTTON" && /min, max and ratio/i.test(el.getAttribute("aria-label") ?? ""));
  assert.ok(sizePlus, "Size has a min/max toggle");
  assert.equal(reactProps(sizePlus).disabled, true, "Size + is disabled while a min/max/ratio value is set");
  assert.match(sizePlus.getAttribute("title") ?? "", /stay open while/, "Size + says why it is disabled");
  assert.match(sizePlus.getAttribute("aria-label") ?? "", /stay open while set/, "Size + names its disabled state");
  // Multi-select with different rendered widths: the Hug placeholder says Mixed.
  await show("desk", ["box", "title"]);
  await fire(unitMenu("Width"), "onChange", "hug");
  assert.equal(reactProps(numberInput("Width")).placeholder, "Mixed", "multi-select Hug with different widths shows Mixed");
  await show("desk", "box");
  await chooseUnit("Width", "fixed");
  // On a mobile artboard the menu writes the mobile override only.
  await show("mob", "m-box");
  await chooseUnit("Height", "hug");
  assert.equal(nodeOf("mob", "m-box").responsiveOverrides?.mobile?.height, "hug", "mobile H → hug writes responsiveOverrides.mobile.height");
  assert.equal(nodeOf("mob", "m-box").style.height, 200, "mobile H → hug leaves the base height untouched");
  // The mobile artboard has its own "box" (same id as the desktop one) at Fill width.
  await show("mob", "box");
  assert.equal(
    reactProps(numberInput("Width")).placeholder,
    String(MEASURED_MOBILE.width),
    "mobile Fill placeholder reads the mobile artboard's node, not the desktop one with the same id",
  );
  await chooseUnit("Width", "fixed");
  assert.equal(nodeOf("mob", "box").responsiveOverrides?.mobile?.width, MEASURED_MOBILE.width, "mobile Fixed writes the mobile node's measured width");
  await show("mob", "m-box");
  results.push(
    `(b) unit menus: W and H write "hug", "fill" and a measured number (${MEASURED.width}/${MEASURED.height}); ` +
      "Hug shows the measured placeholder; typing writes a number; history is pushed before each change; " +
      "on mobile only the override changes",
  );

  // ── (c) override reset clears exactly its own override ───────────────────
  await show("mob", "m-box");
  assert.equal(resetIn("Height") !== null, true, "mobile H now overridden (from (b))");
  await clickReset("Width");
  assert.equal(nodeOf("mob", "m-box").responsiveOverrides?.mobile?.width, undefined, "reset clears the mobile width override");
  assert.equal(nodeOf("mob", "m-box").style.width, 400, "base width untouched by the reset");
  assert.deepEqual(
    nodeOf("mob", "m-box").responsiveOverrides?.mobile?.transform,
    { rotate: 15, scale: { x: 2, y: 2 } },
    "resetting width leaves the transform override alone",
  );
  assert.ok(resetIn("Width") === null, "W reset control disappears once the override is gone");
  await clickReset("Rotation");
  // Overrides merge shallowly: the resolved transform must keep the base rotate and the mobile scale.
  const resolvedMobile = () =>
    findDesignNodeById(resolveBreakpointTree((current.items.find((i) => i.id === "mob") as ArtboardItem).pageTree as DesignNode, "mobile"), "m-box")!;
  assert.deepEqual(
    resolvedMobile().style.transform,
    { rotate: 5, scale: { x: 2, y: 2 } },
    "after the rotation reset the mobile box renders at the desktop rotation (5) with the mobile scale (2)",
  );
  assert.deepEqual(nodeOf("mob", "m-box").style.transform, { rotate: 5 }, "rotation reset leaves the base transform alone");
  assert.ok(resetIn("Rotation") === null, "rotation reset control disappears once rotate is no longer overridden");

  await show("mob", "m-title");
  await clickReset("Font size");
  const titleOverride = () => nodeOf("mob", "m-title").responsiveOverrides?.mobile;
  assert.equal(titleOverride()?.fontSize, undefined, "reset clears the mobile font size override");
  assert.equal(titleOverride()?.width, 150, "resetting font size leaves the mobile width override");
  await clickReset("Font");
  assert.equal(titleOverride()?.fontFamily, undefined, "reset clears the mobile font family override");
  await clickReset("Font weight");
  assert.equal(titleOverride()?.fontWeight, undefined, "reset clears the mobile font weight override");
  assert.equal(titleOverride()?.width, 150, "font resets leave the mobile width override");
  // Weight Inherit on mobile drops the override; it never stores a hidden fontWeight: undefined.
  const mobileWeight = () => first(field("Font weight"), (el) => el.tagName === "SELECT")!;
  const inheritOption = () => mobileWeight().options.find((o) => o.value === "")!;
  assert.equal(reactProps(inheritOption()).disabled, true, "mobile weight Inherit is unavailable without an override");
  await fire(mobileWeight(), "onChange", "");
  assert.ok(!("fontWeight" in (titleOverride() ?? {})), "mobile Inherit without an override writes nothing");
  await fire(mobileWeight(), "onChange", "700");
  assert.equal(titleOverride()?.fontWeight, 700, "mobile weight writes the mobile override");
  assert.equal(reactProps(inheritOption()).disabled, false, "mobile weight Inherit is offered once overridden");
  await fire(mobileWeight(), "onChange", "");
  assert.ok(!("fontWeight" in (titleOverride() ?? {})), "mobile Inherit removes the fontWeight override key");
  assert.equal(titleOverride()?.width, 150, "mobile Inherit leaves the width override");

  // Weight "Inherit" clears an explicit weight back to undefined.
  await show("desk", "title");
  const weightSelect = first(field("Font weight"), (el) => el.tagName === "SELECT");
  assert.ok(weightSelect);
  assert.ok(weightSelect.options.some((o) => o.value === "" && /^Inherit/.test(o.textContent)), "weight select offers Inherit");
  await fire(weightSelect, "onChange", "");
  assert.equal(nodeOf("desk", "title").style.fontWeight, undefined, "weight Inherit writes undefined");
  await fire(first(field("Font weight"), (el) => el.tagName === "SELECT")!, "onChange", "500");
  assert.equal(nodeOf("desk", "title").style.fontWeight, 500, "weight select writes a number");
  results.push(
    "(c) override reset: width, rotate (base rotate restored, scale kept), font size (width kept), font family and " +
      "font weight clear only their own mobile override; weight Inherit writes undefined on desktop and drops the override on mobile",
  );

  // ── (d) forbidden fields and instance children ───────────────────────────
  await show("desk", "inst");
  const isDisabled = (label: string) => {
    const shell = field(label);
    const controls = all(shell, (el) => el.tagName === "INPUT" || el.tagName === "SELECT");
    return (
      shell.getAttribute("data-disabled") === "true" &&
      shell.getAttribute("title") === "Controlled by master component" &&
      controls.length > 0 &&
      controls.every((c) => reactProps(c).disabled === true)
    );
  };
  for (const label of ["X", "Y", "Z-index", "Width", "Height"]) {
    assert.ok(isDisabled(label), `instance: "${label}" is disabled and titled "Controlled by master component"`);
  }
  const modeSeg = first(container, byAttr("data-inspector-segmented", "Position mode"));
  assert.equal(modeSeg?.getAttribute("data-disabled"), "true", "instance: Flow/Breakout is marked disabled");
  const modeButtons = all(modeSeg!, (el) => el.tagName === "BUTTON");
  assert.ok(modeButtons.length === 2 && modeButtons.every((btn) => reactProps(btn).disabled === true), "instance: Flow/Breakout buttons are disabled");
  for (const label of ["Rotation", "Opacity", "Corner radius"]) {
    assert.ok(!isDisabled(label), `instance: allowed field "${label}" stays enabled`);
  }

  await show("desk", "inst2::master-child", instanceChild);
  const instOverrides = () => {
    const inst = nodeOf("desk", "inst2");
    return inst.componentRef!.overrides["master-child"]?.style as Record<string, unknown> | undefined;
  };
  assert.ok(isDisabled("Width"), "instance child: W is disabled");
  await fire(numberInput("Font size"), "onChange", "22");
  assert.equal(instOverrides()?.fontSize, 22, "instance child: font size lands in the instance's override map");
  assert.equal(
    (current.components[0].tree.children![0].style as Record<string, unknown>).fontSize,
    16,
    "instance child: the master tree in state is untouched",
  );
  // A forbidden key sent through the same path is dropped by filterAllowedOverrides.
  // The reducer warns "[Track3] Rejected override for forbidden field"; keep it out of the proof's output.
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
  try {
    await fire(unitMenu("Width"), "onChange", "fill");
  } finally {
    console.warn = warn;
  }
  assert.ok(warnings.some((w) => /forbidden field: width/.test(String(w))), "instance child: the forbidden width write was rejected");
  assert.equal(instOverrides()?.width, undefined, "instance child: a forbidden width write is filtered out");
  await clickReset("Opacity");
  assert.equal(instOverrides()?.opacity, undefined, "instance child: opacity reset clears that override");
  assert.equal(instOverrides()?.fontSize, 22, "instance child: opacity reset keeps the font size override");

  // Rotation on an instance child: master rotate 10. A scale edit copies the resolved rotate into
  // the override; that is not a rotate override.
  const scaleX = first(section("Transform"), (el) => el.tagName === "INPUT" && inputType(el) === "number");
  assert.ok(scaleX, "Transform has a scale input");
  await fire(scaleX, "onChange", "2");
  assert.deepEqual(instOverrides()?.transform, { rotate: 10, scale: { x: 2, y: 2 } }, "instance child: scale edit stores the full transform");
  assert.ok(resetIn("Rotation") === null, "instance child: a scale edit shows no rotate-override marker");
  await fire(numberInput("Rotation"), "onChange", "30");
  assert.equal((instOverrides()?.transform as { rotate?: number }).rotate, 30, "instance child: rotation writes the override");
  await clickReset("Rotation");
  const resolvedChild = instanceChild(current).style.transform;
  assert.deepEqual(resolvedChild, { rotate: 10, scale: { x: 2, y: 2 } }, "instance child: rotation reset keeps the master's 10 and the scale");
  assert.ok(resetIn("Rotation") === null, "instance child: rotate marker gone after reset");

  // Weight Inherit on an instance child drops the override key.
  const childWeight = () => first(field("Font weight"), (el) => el.tagName === "SELECT")!;
  await fire(childWeight(), "onChange", "700");
  assert.equal(instOverrides()?.fontWeight, 700, "instance child: weight writes the override");
  await fire(childWeight(), "onChange", "");
  assert.ok(!("fontWeight" in (instOverrides() ?? {})), "instance child: Inherit removes the fontWeight override key");
  results.push(
    "(d) forbidden fields: X, Y, Z, W, H and position mode disabled in an instance; rotation, opacity, radius enabled; " +
      "instance child edits land in its override map, a forbidden write is filtered, reset clears one override, " +
      "rotation reset keeps the master rotate, Inherit drops the weight override",
  );

  // ── (e) no vertical align for text, and nothing writes flex keys on text ──
  await show("desk", "title");
  const typography = section("Typography");
  // Compare booleans, not elements: printing a DOM node with its React fiber in an assertion
  // message runs out of memory.
  const verticalAlignControl = first(typography, (el) =>
    /vertical align|text to (top|middle|bottom)/i.test(el.getAttribute("aria-label") ?? ""),
  );
  assert.ok(verticalAlignControl === null, "Typography offers no vertical-align control");
  const FLEX_KEYS = ["display", "flexDirection", "justifyContent"] as const;
  const flexKeysOn = (nodeStyle: Record<string, unknown>) => FLEX_KEYS.filter((key) => key in nodeStyle);
  let exercised = 0;
  for (const title of ["Position", "Size", "Appearance", "Typography"]) {
    // Re-query after each action: the tree re-renders.
    const controlsNow = () =>
      all(section(title), (el) => el.tagName === "BUTTON" || el.tagName === "SELECT" || el.tagName === "INPUT");
    const total = controlsNow().length;
    for (let i = 0; i < total; i += 1) {
      const el = controlsNow()[i];
      if (!el) break;
      const props = reactProps(el);
      if (props.disabled === true) continue;
      if (el.tagName === "SELECT") {
        for (const option of el.options) if (option.value !== "__mixed") await fire(el, "onChange", option.value);
      } else if (el.tagName === "INPUT" && typeof props.onChange === "function") {
        await fire(el, "onChange", "12");
      } else if (typeof props.onClick === "function") {
        await fire(el, "onClick");
      } else continue;
      exercised += 1;
      const offending = flexKeysOn(nodeOf("desk", "title").style as Record<string, unknown>);
      assert.deepEqual(offending, [], `${title} control "${el.getAttribute("aria-label") ?? el.textContent}" wrote ${offending.join(", ")} on a text node`);
    }
  }
  assert.ok(exercised >= 20, `exercised ${exercised} controls on the text node, expected at least 20`);
  results.push(`(e) no vertical-align control; ${exercised} controls on a text node never wrote display, flexDirection or justifyContent`);

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log("inspector-rows proof: 5/5 checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-rows proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
