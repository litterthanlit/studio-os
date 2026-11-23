/**
 * Proof: memoized canvas items skip re-renders on pan, zoom, other items' drags and
 * selection changes that do not involve them.
 *
 * PR #69 wrapped the canvas items in React.memo, but each item called useCanvas(), whose
 * context value changes on every reducer update, so every item re-rendered on every wheel
 * tick. Items now read slices through lib/canvas/canvas-store.tsx (useCanvasSelector) and
 * re-render only when a slice they use changes.
 *
 * Renders the real CanvasNote, CanvasArrow and CanvasCode with react-dom/client on a minimal
 * in-memory DOM, under CanvasStoreProvider fed by the real canvasReducer. The parent re-renders
 * on every dispatch, as UnifiedCanvasView does. A counter wrapped around each memo's inner
 * function counts real renders (a React.memo bail-out never calls it).
 * A control component that reads the whole state through a context (the old useCanvas shape)
 * must re-render on pan, which shows the counter would catch the old defect.
 *
 * Not covered here: CanvasArtboard, CanvasFrame, CanvasText and CanvasReference (their
 * renderers need a real browser DOM). They use the same hooks; see the source checks below.
 *
 * Run: npm run proof:canvas-memo
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ─── Minimal DOM (enough for react-dom/client to mount plain elements) ──────────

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
  constructor(tag: string, doc: FakeDocument, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = namespaceURI;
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
}

class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  defaultView: unknown = null;
  documentElement: FakeElement;
  body: FakeElement;
  constructor() {
    super(9, "#document", null);
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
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
const fakeWindow = { document, HTMLIFrameElement, event: undefined, addEventListener() {}, removeEventListener() {} };
document.defaultView = fakeWindow;
Object.assign(globalThis, { window: fakeWindow, document, IS_REACT_ACT_ENVIRONMENT: true });

function findByItemId(node: FakeNode, id: string): FakeElement | null {
  if (node instanceof FakeElement && node.getAttribute("data-canvas-item-id") === id) return node;
  for (const child of node.childNodes) {
    const hit = findByItemId(child, id);
    if (hit) return hit;
  }
  return null;
}

// ─── Harness ─────────────────────────────────────────────────────────────────

async function main() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const { createCodeItem, createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type UnifiedCanvasState = import("../lib/canvas/unified-canvas-state").UnifiedCanvasState;
  type NoteItem = import("../lib/canvas/unified-canvas-state").NoteItem;
  type ArrowItem = import("../lib/canvas/unified-canvas-state").ArrowItem;
  const { CanvasStoreProvider, useCanvasStateGetter } = await import("../lib/canvas/canvas-store");
  const { CanvasNote } = await import("../app/canvas-v1/components/CanvasNote");
  const { CanvasArrow } = await import("../app/canvas-v1/components/CanvasArrow");
  const { CanvasCode } = await import("../app/canvas-v1/components/CanvasCode");
  const { act } = React;

  const base = { y: 0, width: 160, height: 120, zIndex: 1, locked: false };
  const note = (id: string, x: number): NoteItem => ({ ...base, id, kind: "note", x, text: id, color: "#FFF7D6" });
  const arrow: ArrowItem = { ...base, id: "arrow-1", kind: "arrow", x: 600, color: "#1A1A1A" };
  const code = createCodeItem({ id: "code-1", x: 800, content: "const a = 1;" });
  const initial: UnifiedCanvasState = {
    ...createEmptyCanvas(),
    items: [note("note-1", 0), note("note-2", 200), note("note-3", 400), arrow, code],
  };
  const ids = initial.items.map((item) => item.id);

  const renders = new Map<string, number>();
  const bump = (id: string) => renders.set(id, (renders.get(id) ?? 0) + 1);
  // Count calls of each memoized component's inner function: that is a real re-render, while a
  // bail-out by React.memo never calls it. (React.Profiler would also fire on bail-outs.)
  type MemoObject = { type: (props: { item: { id: string } }) => React.ReactNode };
  for (const component of [CanvasNote, CanvasArrow, CanvasCode] as unknown as MemoObject[]) {
    const inner = component.type;
    assert.equal(typeof inner, "function", "item component is a React.memo object");
    component.type = (props) => {
      bump(props.item.id);
      return inner(props);
    };
  }
  const resetCounts = () => renders.clear();
  const count = (id: string) => renders.get(id) ?? 0;

  // The old shape: a consumer of a context whose value is the whole state.
  const FullStateContext = React.createContext<UnifiedCanvasState | null>(null);
  function FullStateControl() {
    React.useContext(FullStateContext);
    bump("control");
    return null;
  }
  const MemoControl = React.memo(FullStateControl);

  let dispatchRef: React.Dispatch<CanvasAction> = () => {
    throw new Error("not mounted");
  };
  let getterRef: () => UnifiedCanvasState = () => {
    throw new Error("not mounted");
  };
  function GetterProbe() {
    getterRef = useCanvasStateGetter();
    return null;
  }
  const MemoGetterProbe = React.memo(GetterProbe);

  const onPointerDown = () => {};
  function Harness() {
    const [reducerState, dispatch] = React.useReducer(
      canvasReducer as (state: CanvasReducerState, action: CanvasAction) => CanvasReducerState,
      initial,
      createInitialReducerState,
    );
    dispatchRef = dispatch;
    // CanvasProvider strips `history`; the items under test never read it.
    const state: UnifiedCanvasState = reducerState;
    const children = React.createElement(
      FullStateContext.Provider,
      { value: state },
      React.createElement(MemoControl),
      React.createElement(MemoGetterProbe),
      ...state.items.map((item) => {
        const props = { key: item.id, isDragging: false, onPointerDown };
        return item.kind === "note"
          ? React.createElement(CanvasNote, { ...props, item })
          : item.kind === "arrow"
            ? React.createElement(CanvasArrow, { ...props, item })
            : item.kind === "code"
              ? React.createElement(CanvasCode, { ...props, item })
              : null;
      }),
    );
    return React.createElement(CanvasStoreProvider, { state, dispatch }, children);
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const reactRoot = createRoot(container as unknown as HTMLElement);
  await act(async () => {
    reactRoot.render(React.createElement(Harness));
  });
  for (const id of ids) assert.equal(count(id), 1, `${id} mounts once`);

  const send = async (...actions: CanvasAction[]) => {
    resetCounts();
    await act(async () => {
      for (const action of actions) dispatchRef(action);
    });
  };
  const expectOnly = (label: string, rendered: string[]) => {
    for (const id of ids) {
      if (rendered.includes(id)) assert.ok(count(id) >= 1, `${label}: ${id} re-renders`);
      else assert.equal(count(id), 0, `${label}: ${id} must not re-render (rendered ${count(id)}x)`);
    }
  };

  // 1. Pan: three wheel ticks. No item re-renders; the full-state control does.
  for (let tick = 1; tick <= 3; tick += 1) {
    await send({ type: "SET_VIEWPORT", pan: { x: tick * 40, y: tick * -25 }, zoom: 1 });
    expectOnly(`pan tick ${tick}`, []);
    assert.ok(count("control") >= 1, "control: a full-state context consumer re-renders on pan");
  }
  assert.deepEqual(getterRef().viewport.pan, { x: 120, y: -75 }, "getter reads the latest state");

  // 2. Zoom: note, arrow and code render nothing zoom-dependent.
  await send({ type: "SET_VIEWPORT", pan: { x: 120, y: -75 }, zoom: 1.5 });
  expectOnly("zoom", []);

  // 3. Drag ticks on note-1 re-render note-1 only.
  await send({ type: "MOVE_ITEM", itemId: "note-1", x: 10, y: 10 });
  expectOnly("drag note-1", ["note-1"]);
  assert.equal(count("note-1"), 1, "drag note-1: one render per drag tick");
  await send({ type: "MOVE_ITEM", itemId: "note-1", x: 20, y: 20 });
  expectOnly("drag note-1 again", ["note-1"]);
  assert.equal(findByItemId(container, "note-1")?.style.left, "20px", "note-1 DOM follows the drag");

  // 4. Selection changes re-render only the items whose selected flag flips.
  await send({ type: "SELECT_ITEM", itemId: "note-2" });
  expectOnly("select note-2", ["note-2"]);
  assert.match(findByItemId(container, "note-2")?.className ?? "", /border-\[#4B57DB\]/, "note-2 shows selected");
  await send({ type: "SELECT_ITEM", itemId: "arrow-1" });
  expectOnly("select arrow-1", ["note-2", "arrow-1"]);
  assert.doesNotMatch(findByItemId(container, "note-2")?.className ?? "", /border-\[#4B57DB\]/, "note-2 deselected");
  assert.match(findByItemId(container, "arrow-1")?.className ?? "", /outline-\[#4B57DB\]/, "arrow-1 shows selected");
  await send({ type: "SELECT_ITEM", itemId: "code-1", addToSelection: true });
  expectOnly("shift-select code-1", ["code-1"]);

  // 5. One batch that moves and selects the same item: one consistent result.
  await send({ type: "MOVE_ITEM", itemId: "note-3", x: 444, y: 0 }, { type: "SELECT_ITEM", itemId: "note-3" });
  expectOnly("move + select note-3", ["note-3", "arrow-1", "code-1"]);
  // note-3 renders for its new item prop, then once more when the layout-effect notify sees its
  // selected flag changed since its last committed snapshot. Both renders read the new state.
  assert.ok(count("note-3") <= 2, `move + select note-3: note-3 renders at most twice (${count("note-3")}x)`);
  const note3 = findByItemId(container, "note-3");
  assert.equal(note3?.style.left, "444px");
  assert.match(note3?.className ?? "", /border-\[#4B57DB\]/, "note-3 selected after the batch");

  // 6. Panning while an item is selected still re-renders nothing.
  await send({ type: "SET_VIEWPORT", pan: { x: 0, y: 0 }, zoom: 1.5 });
  expectOnly("pan with selection", []);

  await act(async () => reactRoot.unmount());

  // ─── Source checks for the items this harness cannot mount ─────────────────
  const items = ["CanvasArtboard", "CanvasReference", "CanvasFrame", "CanvasText", "CanvasCode", "CanvasNote", "CanvasArrow"];
  for (const name of items) {
    const src = readFileSync(join(root, `app/canvas-v1/components/${name}.tsx`), "utf8");
    assert.match(src, /React\.memo\(function /, `${name} is memoized`);
    assert.doesNotMatch(src, /\buseCanvas\(\)/, `${name} must not subscribe to the whole canvas context`);
    assert.doesNotMatch(src, /\bstate\.(viewport|selection|items)\b/, `${name} reads state through selectors`);
    assert.match(src, /from "@\/lib\/canvas\/canvas-store"/, `${name} uses the canvas store hooks`);
  }
  // The V6 renderer's hooks would otherwise re-render every artboard/frame/text body on each update.
  for (const hook of ["useDragDesignNode", "useCanvasReparentAltDrag"]) {
    const src = readFileSync(join(root, `app/canvas-v1/hooks/${hook}.ts`), "utf8");
    assert.doesNotMatch(src, /useContext\(CanvasContext\)/, `${hook} must not subscribe to the canvas context`);
    assert.match(src, /useOptionalCanvasDispatch\(\)/, `${hook} reads dispatch only`);
  }
  const artboard = readFileSync(join(root, "app/canvas-v1/components/CanvasArtboard.tsx"), "utf8");
  assert.match(artboard, /getCanvasState\(\)\.items/, "artboard reads items at upload time, not from a render closure");
  const reference = readFileSync(join(root, "app/canvas-v1/components/CanvasReference.tsx"), "utf8");
  assert.match(reference, /lassoActive \? s\.viewport\.zoom : 1/, "references subscribe to zoom only while lassoing");

  console.log("canvas-memo proof: ok (pan, zoom, drag, selection; 7 items source-checked)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
