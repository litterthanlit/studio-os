/** Regression checks for nested layer edits and drag-and-drop. */
import assert from "node:assert/strict";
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

testKeyboardCutAndPaste().then(() => console.log("Canvas edit safety proof passed"));
