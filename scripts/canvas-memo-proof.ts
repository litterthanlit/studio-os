/**
 * Proof: memoized canvas items skip re-renders on pan, zoom, other items' drags and
 * selection changes that do not involve them.
 *
 * PR #69 wrapped the canvas items in React.memo, but each item called useCanvas(), whose
 * context value changes on every reducer update, so every item re-rendered on every wheel
 * tick. Items now read slices through lib/canvas/canvas-store.tsx (useCanvasSelector) and
 * re-render only when a slice they use changes.
 *
 * Renders the real CanvasNote, CanvasArrow, CanvasCode and CanvasArtboard (V6 tree) with
 * react-dom/client on a minimal in-memory DOM, under CanvasStoreProvider fed by the real
 * canvasReducer. The parent re-renders on every dispatch, as UnifiedCanvasView does, and like it
 * provides CanvasAssetUploadContext from the real useCanvasAssetUpload hook: a provider value
 * rebuilt on each shell render re-renders every consumer, memo or not. A counter wrapped around each memo's inner
 * function counts real renders (a React.memo bail-out never calls it).
 * A control component that reads the whole state through a context (the old useCanvas shape)
 * must re-render on pan, which shows the counter would catch the old defect.
 *
 * Not mounted here: CanvasFrame, CanvasText and CanvasReference. They use the same hooks; see
 * the source checks below.
 *
 * Run: npm run proof:canvas-memo
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
  remove() {
    this.parentNode?.removeChild(this);
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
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
const fakeWindow = {
  document,
  HTMLIFrameElement,
  event: undefined,
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (callback: (time: number) => void) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
};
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
  const { CanvasStoreProvider, useCanvasSelector, useCanvasStateGetter } = await import("../lib/canvas/canvas-store");
  const { CanvasNote } = await import("../app/canvas-v1/components/CanvasNote");
  const { CanvasArrow } = await import("../app/canvas-v1/components/CanvasArrow");
  const { CanvasCode } = await import("../app/canvas-v1/components/CanvasCode");
  const { CanvasArtboard } = await import("../app/canvas-v1/components/CanvasArtboard");
  const { CanvasAssetUploadContext, useCanvasAssetUpload, useCanvasImageUploader } = await import(
    "../lib/canvas/use-canvas-asset-upload"
  );
  // The CommonJS instance, the one lib/ resolves under tsx (an ESM import would get a second
  // copy with its own ConvexContext).
  const { ConvexProvider } = createRequire(import.meta.url)("convex/react") as typeof import("convex/react");
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type CanvasImageUploader = import("../lib/canvas/use-canvas-asset-upload").CanvasImageUploader;
  const { act } = React;

  const base = { y: 0, width: 160, height: 120, zIndex: 1, locked: false };
  const note = (id: string, x: number): NoteItem => ({ ...base, id, kind: "note", x, text: id, color: "#FFF7D6" });
  const arrow: ArrowItem = { ...base, id: "arrow-1", kind: "arrow", x: 600, color: "#1A1A1A" };
  const code = createCodeItem({ id: "code-1", x: 800, content: "const a = 1;" });
  const artboardItem: ArtboardItem = {
    ...base,
    id: "artboard-1",
    kind: "artboard",
    x: 1200,
    width: 1440,
    height: 900,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Home",
    pageTree: {
      id: "root",
      type: "frame",
      name: "Page",
      style: { width: "fill" },
      children: [{ id: "hero-text", type: "text", name: "Hero", content: { text: "Hello" }, style: {} }],
    },
  };
  const initial: UnifiedCanvasState = {
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    items: [note("note-1", 0), note("note-2", 200), note("note-3", 400), arrow, code, artboardItem],
  };
  const ids = initial.items.map((item) => item.id);

  const renders = new Map<string, number>();
  const bump = (id: string) => renders.set(id, (renders.get(id) ?? 0) + 1);
  // Count calls of each memoized component's inner function: that is a real re-render, while a
  // bail-out by React.memo never calls it. (React.Profiler would also fire on bail-outs.)
  type MemoObject = { type: (props: { item: { id: string } }) => React.ReactNode };
  for (const component of [CanvasNote, CanvasArrow, CanvasCode, CanvasArtboard] as unknown as MemoObject[]) {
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

  // Not memoized: renders in every pass. Its layout effect must see, through the getter, the
  // state it was rendered with (the store commits before any layout effect runs).
  const layoutMismatches: string[] = [];
  function LayoutEffectProbe() {
    const pan = useCanvasSelector((s) => s.viewport.pan);
    const getState = useCanvasStateGetter();
    React.useLayoutEffect(() => {
      if (getState().viewport.pan !== pan) layoutMismatches.push(JSON.stringify(pan));
    });
    return null;
  }

  // Suspends while `suspended` is set and the gate is pending: used to make React discard a render.
  let gate: Promise<void> = Promise.resolve();
  function Suspender({ suspended }: { suspended: boolean }) {
    if (suspended) React.use(gate);
    return null;
  }
  let setSuspendedRef: (value: boolean) => void = () => {
    throw new Error("not mounted");
  };
  const renderedPans: number[] = [];

  // Every value the editor shell puts on CanvasAssetUploadContext, in render order. The shell
  // (UnifiedCanvasView) calls the real useCanvasAssetUpload on each of its renders, like Harness.
  const uploaderValues: CanvasImageUploader[] = [];
  function UploaderProbe() {
    useCanvasImageUploader();
    bump("uploader-probe");
    return null;
  }
  const MemoUploaderProbe = React.memo(UploaderProbe);
  // ConvexProvider only puts the client on context. Signed out (no NEXT_PUBLIC_CONVEX_URL) the
  // hook skips its query and never calls the mutations, so a stub client is enough.
  const convexStub = {} as unknown as import("convex/react").ConvexReactClient;

  const onPointerDown = () => {};
  function Harness() {
    const [reducerState, dispatch] = React.useReducer(
      canvasReducer as (state: CanvasReducerState, action: CanvasAction) => CanvasReducerState,
      initial,
      createInitialReducerState,
    );
    dispatchRef = dispatch;
    const [suspended, setSuspended] = React.useState(false);
    setSuspendedRef = setSuspended;
    const imageUploader = useCanvasAssetUpload("canvas-memo-proof");
    uploaderValues.push(imageUploader);
    // CanvasProvider strips `history`; the items under test never read it.
    const state: UnifiedCanvasState = reducerState;
    renderedPans.push(state.viewport.pan.x);
    const children = React.createElement(
      FullStateContext.Provider,
      { value: state },
      React.createElement(MemoControl),
      React.createElement(MemoGetterProbe),
      React.createElement(MemoUploaderProbe),
      React.createElement(LayoutEffectProbe),
      React.createElement(React.Suspense, { fallback: null }, React.createElement(Suspender, { suspended })),
      ...state.items.map((item) => {
        const props = { key: item.id, isDragging: false, onPointerDown };
        return item.kind === "note"
          ? React.createElement(CanvasNote, { ...props, item })
          : item.kind === "arrow"
            ? React.createElement(CanvasArrow, { ...props, item })
            : item.kind === "code"
              ? React.createElement(CanvasCode, { ...props, item })
              : item.kind === "artboard"
                ? React.createElement(CanvasArtboard, { ...props, item, tokens: null })
                : null;
      }),
    );
    return React.createElement(
      CanvasAssetUploadContext.Provider,
      { value: imageUploader },
      React.createElement(CanvasStoreProvider, { state, dispatch }, children),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const reactRoot = createRoot(container as unknown as HTMLElement);
  await act(async () => {
    reactRoot.render(React.createElement(ConvexProvider, { client: convexStub }, React.createElement(Harness)));
  });
  const sameUploader = (label: string) =>
    assert.ok(
      uploaderValues.every((value) => value === uploaderValues[0]),
      `${label}: useCanvasAssetUpload must return the same object across renders with the same inputs (got ${new Set(uploaderValues).size} distinct)`,
    );
  sameUploader("mount");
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
    // The shell re-rendered, so it called useCanvasAssetUpload again. Same inputs must give the
    // same object, or every artboard (a CanvasAssetUploadContext consumer) re-renders on pan.
    assert.equal(count("uploader-probe"), 0, `pan tick ${tick}: CanvasAssetUploadContext consumers must not re-render`);
  }
  assert.ok(uploaderValues.length >= 4, "the shell re-rendered on each pan tick");
  sameUploader("pan");
  assert.deepEqual(getterRef().viewport.pan, { x: 120, y: -75 }, "getter reads the latest state");

  // 2. Zoom: note, arrow and code render nothing zoom-dependent. The artboard passes zoom to
  // the V6 renderer (counter-scaled chrome), so it re-renders, once.
  await send({ type: "SET_VIEWPORT", pan: { x: 120, y: -75 }, zoom: 1.5 });
  expectOnly("zoom", ["artboard-1"]);
  assert.equal(count("artboard-1"), 1, "zoom: artboard renders once");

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

  // 7. Editing inside the artboard: selecting a node re-renders the artboard; panning while it
  // is the active item with a selected node re-renders nothing.
  await send({ type: "SELECT_NODE", itemId: "artboard-1", nodeId: "hero-text" });
  assert.ok(count("artboard-1") >= 1, "select node: artboard-1 re-renders");
  await send({ type: "SET_VIEWPORT", pan: { x: 30, y: 30 }, zoom: 1.5 });
  expectOnly("pan with an active artboard", []);
  assert.equal(count("uploader-probe"), 0, "pan with an active artboard: upload context consumers skip");

  // 8. Layout effects read, through the getter, the state their render used.
  assert.deepEqual(layoutMismatches, [], "getter in a layout effect returns the state just committed");

  // 9. A render React discards never reaches the getter. Canvas dispatches never run in a
  // transition (source check below); this forces one, with a suspending sibling, so React
  // renders the provider with the new state and then throws that render away.
  const panBefore = getterRef().viewport.pan;
  let release: () => void = () => {};
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  renderedPans.length = 0;
  await act(async () => {
    React.startTransition(() => {
      dispatchRef({ type: "SET_VIEWPORT", pan: { x: 999, y: 999 }, zoom: 1.5 });
      setSuspendedRef(true);
    });
  });
  assert.ok(renderedPans.includes(999), "the discarded render did render the provider with the new state");
  assert.equal(getterRef().viewport.pan, panBefore, "getter returns committed state, not a discarded render's");
  await act(async () => {
    release();
    await gate;
  });
  assert.deepEqual(getterRef().viewport.pan, { x: 999, y: 999 }, "getter returns the state once React commits it");
  await act(async () => setSuspendedRef(false));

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
  // Children the items render (legacy renderer, variant tabs, the insertion quick picker) would
  // re-render on every update through useCanvas() even when the item itself bails out.
  for (const child of ["ComposeDocumentView", "VariantCarousel", "ComponentQuickPicker"]) {
    const src = readFileSync(join(root, `app/canvas-v1/components/${child}.tsx`), "utf8");
    assert.doesNotMatch(src, /\buseCanvas\(\)/, `${child} must not subscribe to the whole canvas context`);
  }
  // canvas-store.tsx writes the render's state during the provider's render; that is sound only
  // while canvas state never changes in a render React can yield or discard (a transition).
  // Scan the editor dirs plus every file anywhere that touches canvas dispatch or context.
  const trackedSources = execFileSync("git", ["ls-files", "app", "lib", "components"], { cwd: root, encoding: "utf8" })
    .split("\n")
    // canvas-store.tsx states the rule in its comments.
    .filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        file !== "lib/canvas/canvas-store.tsx" &&
        // Built pages contain React itself, which defines these names.
        !file.startsWith("lib/mcp-apps/") &&
        existsSync(join(root, file)),
    );
  const inEditorDirs = (file: string) => file.startsWith("app/canvas-v1/") || file.startsWith("lib/canvas/");
  const touchesCanvasState =
    /lib\/canvas\/canvas-(context|store)["']|\b(useCanvas|useCanvasDispatch|useOptionalCanvasDispatch)\b/;
  const transitionPattern = /\b(startTransition|useTransition|useDeferredValue)\b/;
  let scanned = 0;
  for (const file of trackedSources) {
    const src = readFileSync(join(root, file), "utf8");
    if (!inEditorDirs(file) && !touchesCanvasState.test(src)) continue;
    scanned += 1;
    assert.doesNotMatch(
      src,
      transitionPattern,
      `${file}: canvas dispatches must not run inside a transition (startTransition / useTransition / useDeferredValue). ` +
        "canvas-store.tsx selectors read in-render state, which is tear-free only while canvas state never changes in a " +
        "discarded render. A transition used only for non-canvas local state is safe, but move it to a file that does not " +
        "touch canvas state, or update this guard deliberately.",
    );
  }
  assert.ok(scanned > 20, `transition guard scanned ${scanned} files; the file discovery is broken`);
  const artboard = readFileSync(join(root, "app/canvas-v1/components/CanvasArtboard.tsx"), "utf8");
  assert.match(artboard, /getCanvasState\(\)\.items/, "artboard reads items at upload time, not from a render closure");
  const reference = readFileSync(join(root, "app/canvas-v1/components/CanvasReference.tsx"), "utf8");
  assert.match(reference, /lassoActive \? s\.viewport\.zoom : 1/, "references subscribe to zoom only while lassoing");

  console.log("canvas-memo proof: ok (pan, zoom, drag, selection, upload context; 7 items source-checked)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
