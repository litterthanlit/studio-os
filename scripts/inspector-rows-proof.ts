/**
 * Proof: the rebuilt inspector rows (inspector rebuild, step 1) keep their contracts.
 *
 * Mounts the real DesignNodeInspector with react-dom/client on a minimal in-memory DOM, under a
 * CanvasContext whose state comes from the real canvasReducer (dispatches re-render the tree, as
 * CanvasProvider does). Handlers are called through the props React stores on each DOM node, the
 * same functions a browser event would reach. Checks:
 *
 *   (a) every numeric field in Position, Size, Appearance and Typography renders a leading glyph or
 *       letter, for a frame (breakout, per-corner radius) and a text node;
 *   (b) the W/H unit menus write `width`/`height` as "hug", "fill" or a measured number through the
 *       reducer, typing a number writes a number, and each menu change pushes history BEFORE the
 *       mutation (the history entry holds the value from before the change);
 *   (c) a breakpoint override's reset control clears the override (width, font size);
 *   (d) fields an instance may not override (X, Y, W, H, Z, position mode) render disabled with the
 *       "Controlled by master component" title, while allowed ones (rotation, opacity) stay enabled.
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

/** Measured size the inspector reads when switching W/H to Fixed (`[data-node-id]` rect / zoom). */
const MEASURED = { width: 321, height: 123 };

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
  querySelector(selector: string) {
    if (selector.startsWith("[data-node-id=")) return { getBoundingClientRect: () => ({ ...MEASURED }) };
    return null;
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
Object.assign(globalThis, { window: fakeWindow, document, HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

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
    tree: { id: "master-root", type: "frame", name: "Card", style: {} },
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
          style: { position: "absolute", x: 10, y: 20, width: 400, height: 200, borderRadius: "8 8 0 0", opacity: 0.5 },
          children: [],
        },
        { id: "title", type: "text", name: "Title", content: { text: "Hello" }, style: { fontSize: 32, lineHeight: 1.1 } },
        {
          id: "inst",
          type: "frame",
          name: "Card instance",
          style: { position: "absolute", x: 0, y: 0, width: 300, height: 100 },
          componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} },
        },
      ]),
      artboard("mob", "mobile", [
        {
          id: "m-box",
          type: "frame",
          name: "Mobile box",
          style: { width: 400, height: 200 },
          responsiveOverrides: { mobile: { width: 100 } },
        },
        {
          id: "m-title",
          type: "text",
          name: "Mobile title",
          content: { text: "Hi" },
          style: { fontSize: 32 },
          responsiveOverrides: { mobile: { fontSize: 20 } },
        },
      ]),
    ],
  };

  let current: CanvasReducerState = createInitialReducerState(initial);
  let target = { itemId: "desk", nodeId: "box" };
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
    const node = findDesignNodeById(item.pageTree as DesignNode, target.nodeId);
    assert.ok(node, `node ${target.nodeId} exists`);
    const value = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value },
      // key: remount per node, as the inspector panel does when the selection changes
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

  // ── (a) every numeric field carries a glyph or a letter ──────────────────
  const checkGlyphs = (label: string, sections: string[], minimum: number) => {
    let numeric = 0;
    for (const title of sections) {
      const sec = section(title);
      for (const input of all(sec, (el) => el.tagName === "INPUT" && inputType(el) === "number")) {
        numeric += 1;
        const name = input.getAttribute("aria-label") ?? "(unnamed)";
        const shell = closest(input, byAttr("data-inspector-field"));
        assert.ok(shell && sec.contains(shell), `${label} › ${title}: numeric field "${name}" sits in a glyph field`);
        const leading = first(shell, byAttr("data-field-leading"));
        assert.ok(leading, `${label} › ${title}: field "${name}" renders a leading glyph or letter`);
        const hasGlyph = all(leading, (el) => el.tagName === "SVG").length > 0 || leading.textContent.trim().length > 0;
        assert.ok(hasGlyph, `${label} › ${title}: field "${name}" leading slot is not empty`);
      }
    }
    assert.ok(numeric >= minimum, `${label}: found ${numeric} numeric fields, expected at least ${minimum}`);
    return numeric;
  };
  await show("desk", "box");
  const frameCount = checkGlyphs("frame", ["Position", "Size", "Appearance"], 12); // X Y rot Z W H opacity radius TL TR BR BL
  await show("desk", "title");
  const textCount = checkGlyphs("text", ["Position", "Size", "Appearance", "Typography"], 10); // X Y rot W H opacity radius size lh ls
  results.push(`(a) glyphs: ${frameCount} numeric fields on a frame, ${textCount} on a text node, each with a glyph or letter`);

  // ── (b) W/H unit menus write through the reducer, history first ──────────
  await show("desk", "box");
  const unitMenu = (label: string) => {
    const select = first(field(label), byAttr("data-unit-menu"));
    assert.ok(select, `${label} has a unit menu`);
    return select;
  };
  const chooseUnit = async (label: string, value: string) => {
    const before = current.history.entries.length;
    const select = unitMenu(label);
    await act(async () => {
      (reactProps(select).onChange as (e: unknown) => void)({ target: { value }, currentTarget: { value } });
    });
    assert.equal(current.history.entries.length, before + 1, `${label} → ${value}: one history entry`);
  };
  const lastHistoryValue = (axis: "width" | "height") => {
    const entry = current.history.entries.at(-1)!;
    const item = entry.stateBefore.find((i) => i.id === "desk") as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, "box")!.style[axis];
  };
  for (const [label, axis] of [["Width", "width"], ["Height", "height"]] as const) {
    const start = nodeOf("desk", "box").style[axis];
    await chooseUnit(label, "hug");
    assert.equal(nodeOf("desk", "box").style[axis], "hug", `${label} menu "Hug" writes "hug"`);
    assert.equal(lastHistoryValue(axis), start, `${label} → hug: history recorded the value before the change`);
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
  const widthInput = first(field("Width"), (el) => el.tagName === "INPUT");
  assert.ok(widthInput);
  await act(async () => {
    (reactProps(widthInput).onChange as (e: unknown) => void)({ target: { value: "250" }, currentTarget: { value: "250" } });
  });
  assert.equal(nodeOf("desk", "box").style.width, 250, "typing 250 into W writes the number 250");
  results.push(`(b) unit menus: W and H write "hug", "fill" and a measured number (${MEASURED.width}/${MEASURED.height}); typing writes a number; history is pushed before each change`);

  // ── (c) override reset clears the override ───────────────────────────────
  await show("mob", "m-box");
  const resetIn = (label: string) => first(field(label), byAttr("data-override-reset"));
  assert.ok(resetIn("Width"), "mobile W shows its override reset control");
  assert.equal(resetIn("Height"), null, "mobile H (not overridden) shows no reset control");
  await act(async () => (reactProps(resetIn("Width")!).onClick as (e: unknown) => void)(noopEvent));
  assert.equal(nodeOf("mob", "m-box").responsiveOverrides?.mobile?.width, undefined, "reset clears the mobile width override");
  assert.equal(nodeOf("mob", "m-box").style.width, 400, "base width untouched by the reset");
  assert.equal(resetIn("Width"), null, "W reset control disappears once the override is gone");
  await show("mob", "m-title");
  assert.ok(resetIn("Font size"), "mobile font size shows its override reset control");
  await act(async () => (reactProps(resetIn("Font size")!).onClick as (e: unknown) => void)(noopEvent));
  assert.equal(nodeOf("mob", "m-title").responsiveOverrides?.mobile?.fontSize, undefined, "reset clears the mobile font size override");
  results.push("(c) override reset: W and font size reset controls clear their mobile overrides");

  // ── (d) forbidden fields stay disabled inside an instance ────────────────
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
  assert.equal(modeSeg?.getAttribute("data-disabled"), "true", "instance: Flow/Breakout is disabled");
  for (const label of ["Rotation", "Opacity", "Corner radius"]) {
    assert.ok(!isDisabled(label), `instance: allowed field "${label}" stays enabled`);
  }
  results.push("(d) forbidden fields: X, Y, Z, W, H and position mode disabled in an instance; rotation, opacity, radius enabled");

  await act(async () => root.unmount());
  for (const line of results) console.log(line);
  console.log("inspector-rows proof: 4/4 checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("inspector-rows proof FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
