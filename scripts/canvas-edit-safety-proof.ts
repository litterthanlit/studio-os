/** Regression checks for nested layer edits, drag-and-drop, and full or blocked browser storage. */
import assert from "node:assert/strict";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { walkDesignTree, type DesignNode } from "../lib/canvas/design-node";
import {
  createEmptyCanvas, type ArtboardItem, type CanvasItem, type FrameItem,
} from "../lib/canvas/unified-canvas-state";

const title: DesignNode = {
  id: "title", name: "Title", type: "text", style: {}, content: { text: "Alpha", href: "/home" },
};
const hero: DesignNode = { id: "hero", name: "Hero", type: "frame", style: {}, children: [title] };
const footer: DesignNode = { ...title, id: "footer", name: "Footer", content: { text: "Beta" } };
const instance: DesignNode = {
  id: "instance", name: "Card", type: "frame", style: {},
  componentRef: { masterId: "card", masterVersion: 1, overrides: {} },
  children: [{ ...title, id: "protected" }],
};
const root: DesignNode = {
  id: "root", name: "Root", type: "frame", style: {},
  children: [hero, footer, instance],
};
const box = { x: 0, y: 0, width: 1440, height: 900, zIndex: 1, locked: false };
const desktop: ArtboardItem = {
  ...box, kind: "artboard", id: "desktop", siteId: "site", name: "Desktop 1440",
  breakpoint: "desktop", pageTree: root,
};
const mobile: ArtboardItem = {
  ...desktop, id: "mobile", name: "Mobile 375", breakpoint: "mobile", width: 375,
  pageTree: structuredClone(root),
};
const frame: FrameItem = {
  ...box, kind: "frame", id: "frame", name: "Frame", style: {}, children: [hero],
};

function initial(...items: CanvasItem[]) {
  return createInitialReducerState({ ...createEmptyCanvas(), items });
}

function tree(item: CanvasItem) {
  const node = getNodeTree(item);
  assert.ok(node);
  return node;
}

function ids(item: CanvasItem) {
  const result: string[] = [];
  walkDesignTree(tree(item), (node) => result.push(node.id));
  return result;
}

for (const item of [desktop, frame]) {
  const selected = canvasReducer(initial(item), { type: "SELECT_NODE", itemId: item.id, nodeId: title.id });
  const remove = { type: "DELETE_SECTION", itemId: item.id, nodeId: title.id } as const;
  const deleted = canvasReducer(selected, remove);
  assert.deepEqual(ids(deleted.items[0]), ids(item).filter((id) => id !== title.id));
  assert.equal(deleted.selection.selectedNodeId, null);
  assert.equal(deleted.history.entries.length, 1);
  assert.equal(canvasReducer(deleted, remove), deleted);
  const undone = canvasReducer(deleted, { type: "UNDO" });
  assert.deepEqual(undone.items, selected.items);
  assert.deepEqual(undone.selection, selected.selection);
  assert.deepEqual(canvasReducer(undone, { type: "REDO" }).items, deleted.items);
}

const multiple = canvasReducer(initial(desktop), {
  type: "SET_SELECTED_NODES", itemId: desktop.id, nodeIds: ["title", "footer", "protected", "instance::child"],
});
const removeTitle = { type: "DELETE_SECTION", itemId: desktop.id, nodeId: title.id } as const;
// Cut may only remove the subtrees that reached the clipboard.
const cut = canvasReducer(multiple, { ...removeTitle, nodeIds: ["title"] });
assert.deepEqual(ids(cut.items[0]), ["root", "hero", "footer", "instance", "protected"]);
const pruned = canvasReducer(multiple, removeTitle);
assert.deepEqual(ids(pruned.items[0]), ["root", "hero", "instance", "protected"]);
assert.equal(tree(pruned.items[0]).children?.[1], instance);
assert.equal(pruned.history.entries.length, 1);
for (const nodeId of ["missing", "root", "instance::child", "protected"]) {
  const selected = canvasReducer(initial(desktop), { type: "SELECT_NODE", itemId: desktop.id, nodeId });
  assert.equal(canvasReducer(selected, { ...removeTitle, nodeId }), selected);
}

// Layer drag and drop supplies indices before the dragged node is removed.
const drag = {
  type: "REPARENT_NODE", itemId: desktop.id, nodeId: title.id,
  sourceParentId: hero.id, targetParentId: undefined, targetIndex: 1,
} as const;
const moved = canvasReducer(initial(desktop), drag);
assert.deepEqual(ids(moved.items[0]), ["root", "hero", "title", "footer", "instance", "protected"]);
assert.deepEqual(tree(moved.items[0]).children?.[0].children, []);
const back = canvasReducer(moved, { ...drag, sourceParentId: undefined, targetParentId: hero.id });
assert.deepEqual(back.items, [desktop]);
const twoLayers = canvasReducer(initial(desktop), {
  ...drag, nodeId: "footer", sourceParentId: undefined, targetParentId: hero.id,
});
const reorder = { ...drag, targetParentId: hero.id, targetIndex: 2 };
const reordered = canvasReducer(twoLayers, reorder);
assert.deepEqual(ids(reordered.items[0]), ["root", "hero", "footer", "title", "instance", "protected"]);
assert.equal(canvasReducer(reordered, reorder), reordered);
assert.deepEqual(canvasReducer(reordered, { type: "UNDO" }).items, twoLayers.items);
for (const targetParentId of ["missing", "footer", "instance"]) {
  assert.equal(canvasReducer(twoLayers, { ...drag, targetParentId }), twoLayers);
}
assert.equal(canvasReducer(twoLayers, {
  ...drag, nodeId: hero.id, sourceParentId: undefined, targetParentId: hero.id,
}), twoLayers);

// Generated screens can have the same site, node IDs and breakpoints.
// Only the original Desktop/Mobile generator pair shares structural edits.
for (const action of [removeTitle, drag]) {
  for (const sibling of [{ ...mobile, screenRole: "settings" }, { ...desktop, id: "second" }]) {
    const updated = canvasReducer(initial(desktop, sibling), action);
    assert.notEqual(updated.items[0], desktop, action.type);
    assert.equal(updated.items[1], sibling, action.type);
  }
  const linked = canvasReducer(initial(desktop, mobile), action);
  assert.notEqual(linked.items[1], mobile, action.type);
  assert.deepEqual(tree(linked.items[0]), tree(linked.items[1]), action.type);
}

// Frame copies can later live in the same tree. Deleting a nested child of
// the copy must never remove the matching child of the original.
const emptyBoard: ArtboardItem = { ...desktop, pageTree: { ...root, children: [] } };
let dropped = canvasReducer(initial(emptyBoard, frame), { type: "DUPLICATE_ITEM", itemId: frame.id });
const copy = dropped.items[2];
const copyTitle = tree(copy).children![0].children![0];
assert.notEqual(copyTitle.id, title.id);
for (const item of [frame, copy]) {
  dropped = canvasReducer(dropped, {
    type: "REPARENT_TO_ARTBOARD", itemId: item.id, artboardId: desktop.id, parentNodeId: root.id, index: -1,
  });
}
const dropIds = ids(dropped.items[0]);
assert.equal(new Set(dropIds).size, dropIds.length);
const afterDelete = canvasReducer(dropped, { ...removeTitle, nodeId: copyTitle.id });
assert.deepEqual(ids(afterDelete.items[0]), dropIds.filter((id) => id !== copyTitle.id));
assert.ok(ids(afterDelete.items[0]).includes(title.id));

async function testKeyboardCutAndPaste() {
  const { Window } = await import("happy-dom");
  const browser = new Window();
  for (const key of ["window", "document", "Node", "HTMLElement", "Element", "KeyboardEvent", "navigator"] as const) {
    Object.defineProperty(globalThis, key, { value: browser[key], configurable: true });
  }
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useCanvasKeyboard } = await import("../app/canvas-v1/hooks/useCanvasKeyboard");
  const { getMemoryDesignClip } = await import("../lib/canvas/design-clipboard");

  let current = canvasReducer(initial(desktop), {
    type: "SET_SELECTED_NODES", itemId: desktop.id, nodeIds: ["title", "footer"],
  });
  function Harness() {
    const [state, dispatch] = React.useReducer(canvasReducer, current);
    useCanvasKeyboard({
      state, dispatch, onToggleLayers() {}, onToggleInspector() {}, onFocusPrompt() {},
    });
    React.useEffect(() => { current = state; }, [state]);
    return null;
  }

  const mounted = createRoot(document.createElement("div"));
  const press = (key: string) => React.act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true }));
  });
  try {
    await React.act(() => mounted.render(React.createElement(Harness)));
    await press("x");
    assert.deepEqual(getMemoryDesignClip()?.map((node) => node.id), ["title", "footer"]);
    assert.deepEqual(ids(current.items[0]), ["root", "hero", "instance", "protected"]);
    await press("v");
    const pasted = tree(current.items[0]).children!.slice(-2);
    assert.deepEqual(pasted.map((node) => node.content), [title.content, footer.content]);
    assert.equal(new Set(pasted.map((node) => node.id)).size, 2);
    await press("z");
    await press("z");
    assert.deepEqual(current.items, [desktop]);
  } finally {
    await React.act(() => mounted.unmount());
    await browser.happyDOM.close();
  }
}

// Storage that is full or blocked may cost a preference, never the open canvas or its stored copy.
async function testUnavailableStorage() {
  const { installHappyDom } = await import("./lib/happy-dom-globals");
  const browser = installHappyDom("http://localhost:3000/canvas?project=storage");
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { CanvasProvider, useCanvas } = await import("../lib/canvas/canvas-context");
  const { loadUnifiedCanvas, saveUnifiedCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { markFitOnOpen } = await import("../lib/canvas/fit-on-open");
  const { UnifiedCanvasView } = await import("../app/canvas-v1/components/UnifiedCanvasView");
  const { OnboardingHint } = await import("../app/canvas-v1/components/OnboardingHint");
  const { ComposeDocumentView } = await import("../app/canvas-v1/components/ComposeDocumentView");
  const { Preloader } = await import("../components/preloader");
  const { defaultDesignTokens } = await import("../lib/agent/default-design-tokens");
  type CanvasState = ReturnType<typeof useCanvas>;

  // Its canceled animations reject a promise nobody reads.
  Reflect.deleteProperty(browser.Element.prototype, "animate");

  const { localStorage } = browser;
  const { setItem } = localStorage;
  /** Refuses writes to matching keys, as a full browser does. The value already stored stays. */
  const fill = (matches: (key: string) => boolean = () => true) =>
    Object.defineProperty(localStorage, "setItem", {
      configurable: true,
      value(key: string, value: string) {
        if (matches(key)) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        setItem.call(localStorage, key, value);
      },
    });
  const free = () => Object.defineProperty(localStorage, "setItem", { configurable: true, value: setItem });
  /** Refuses even the `window.localStorage` read, as a browser with site data turned off does. */
  const block = () => {
    const get = () => { throw new DOMException("Access is denied.", "SecurityError"); };
    Object.defineProperty(browser, "localStorage", { configurable: true, get });
    Object.defineProperty(browser, "sessionStorage", { configurable: true, get });
  };

  // The one-time layout migration.
  const done = "studio-os:migration-v2-hug";
  const legacyRoot = { ...root, style: { width: "auto" } } as unknown as DesignNode;
  const stored: [string, object][] = [
    ["studio-os:canvas-v3:storage", { ...createEmptyCanvas(), items: [{ ...desktop, pageTree: legacyRoot }] }],
    ["studio-os:compose-workspace:legacy", { artboards: [{ pageTree: legacyRoot }] }],
    ["studio-os:component-library", [{ id: "saved", node: legacyRoot }]],
  ];
  for (const [failing] of [...stored, [""]] as [string][]) {
    localStorage.clear();
    for (const [key, value] of stored) localStorage.setItem(key, JSON.stringify(value));
    fill((key) => key.startsWith(failing));
    assert.deepEqual(ids(loadUnifiedCanvas("storage").items[0]), ids(desktop), "the saved canvas opens");
    assert.equal(localStorage.getItem(done), null, `a failed write to ${failing || "any key"} leaves the migration to run again`);
    const original = stored.find(([key]) => key === failing);
    if (original) assert.equal(localStorage.getItem(failing), JSON.stringify(original[1]), "and the stored copy as it was");
    free();
    loadUnifiedCanvas("storage");
    for (const [key] of stored) assert.match(localStorage.getItem(key)!, /"width":"hug"/, `${key} migrates once there is room`);
    assert.ok(localStorage.getItem(done));
  }

  // The mounted editor.
  let crash: unknown = null;
  let canvas!: CanvasState;
  class Boundary extends React.Component<{ children?: React.ReactNode }> {
    state = { crashed: false };
    static getDerivedStateFromError() { return { crashed: true }; }
    componentDidCatch(error: unknown) { crash = error; }
    render() { return this.state.crashed ? null : this.props.children; }
  }
  const Probe = () => { canvas = useCanvas(); return null; };
  const client = {
    watchQuery: () => ({ onUpdate: () => () => {}, localQueryResult: () => null, localQueryLogs: () => undefined }),
    mutation: async () => null,
  } as unknown as ConvexReactClient;
  const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} } as unknown as
    React.ContextType<typeof AppRouterContext>;
  const mount = async (...children: React.ReactNode[]) => {
    crash = null;
    const mounted = createRoot(browser.document.createElement("div") as unknown as HTMLElement);
    await React.act(async () => mounted.render(
      React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(ConvexProvider, { client },
        React.createElement(Boundary, null, React.createElement(CanvasProvider, { projectId: "storage" } as never,
          React.createElement(Probe), ...children))))));
    return { act: (run: () => void) => React.act(async () => run()), close: () => React.act(async () => mounted.unmount()) };
  };
  const view = () => React.createElement(UnifiedCanvasView, { projectId: "storage" });
  const saved = { ...createEmptyCanvas(), items: [desktop], viewport: { pan: { x: 0, y: 0 }, zoom: 1 } };
  const { error } = console;
  console.error = () => {};
  try {
    localStorage.clear();
    localStorage.setItem("studio-os:onboarding-complete", "true");
    saveUnifiedCanvas("storage", saved);
    fill();
    let editor = await mount(view());
    await editor.act(() => canvas.dispatch({ type: "ADD_ITEM", item: { ...frame, id: "unsaved" } }));
    await editor.act(() => canvas.dispatch({ type: "SET_VIEWPORT", pan: { x: 0, y: 0 }, zoom: 0.7 }));
    assert.equal(crash, null, "zooming a canvas with unsaved edits keeps it open when storage is full");
    assert.equal(canvas.state.viewport.zoom, 0.48, "and still settles on the comfortable zoom");
    assert.ok(canvas.state.items.some((item) => item.id === "unsaved"));
    await editor.close();

    free();
    markFitOnOpen("storage");
    fill();
    editor = await mount(view());
    assert.equal(crash, null, "a canvas that fits itself on open opens when storage is full");
    await editor.close();
    free();

    block();
    editor = await mount(
      React.createElement(Preloader, null, "page"),
      React.createElement(OnboardingHint, { hintKey: "proof", text: "Hint" }),
      React.createElement(ComposeDocumentView, {
        pageTree: { ...root, type: "page", children: [{ ...title, type: "heading" }] }, tokens: defaultDesignTokens(),
        breakpoint: "desktop", selectedNodeId: title.id, onSelectNode() {}, interactive: true,
      }),
    );
    assert.equal(crash, null, "blocked storage does not close the canvas over a hint or the opening animation");
    assert.deepEqual(loadUnifiedCanvas("storage").items, [], "or stop a project from opening without its browser copy");
    await editor.close();
  } finally {
    console.error = error;
    await browser.happyDOM.close();
  }
}

testKeyboardCutAndPaste()
  .then(testUnavailableStorage)
  .then(() => console.log("Canvas edit safety proof passed"));
