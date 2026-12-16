/** Exercise editing, reload and undo against the canvas reducer. */
import assert from "node:assert/strict";
import { getNodeTree } from "../lib/canvas/canvas-item-conversion";
import { stripCanvasForPersistence } from "../lib/canvas/canvas-persistence";
import {
  canvasReducer, canRedoState, canUndoState, createInitialReducerState, type CanvasAction,
} from "../lib/canvas/canvas-reducer";
import { findDesignNodeById, walkDesignTree, type DesignNode } from "../lib/canvas/design-node";
import {
  createEmptyCanvas, type ArtboardItem, type CanvasItem, type FrameItem, type TextItem,
} from "../lib/canvas/unified-canvas-state";

const title: DesignNode = {
  id: "title", name: "Title", type: "text", style: {}, content: { text: "Alpha", href: "/home" },
};
const hero: DesignNode = { id: "hero", name: "Hero", type: "frame", style: {}, children: [title] };
const instance: DesignNode = {
  id: "instance", name: "Card", type: "frame", style: {},
  componentRef: { masterId: "card", masterVersion: 1, overrides: {} },
  children: [{ ...title, id: "protected" }],
};
const root: DesignNode = {
  id: "root", name: "Root", type: "frame", style: {},
  children: [hero, { ...title, id: "footer" }, instance],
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
const text: TextItem = {
  ...box, kind: "text", id: "text", name: "Text", style: {}, content: title.content,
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

for (const item of [desktop, frame, text]) {
  const nodeId = item.kind === "text" ? item.id : title.id;
  const edit = { type: "UPDATE_TEXT_CONTENT_SITE", itemId: item.id, nodeId, text: "Beta" } as const;
  const edited = canvasReducer(initial(item), edit);
  const saved = stripCanvasForPersistence(edited);
  const node = findDesignNodeById(tree(saved.items[0]), nodeId);
  assert.deepEqual(node?.content, { text: "Beta", href: "/home" }, item.kind);
  assert.equal(canvasReducer(edited, edit), edited);
  assert.equal(findDesignNodeById(tree(item), nodeId)?.content?.text, "Alpha");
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

  const duplicate = canvasReducer(initial(item), { type: "DUPLICATE_ITEM", itemId: item.id });
  const copy = duplicate.items[1];
  const originals = new Set(ids(item));
  assert.equal(ids(copy).length, originals.size);
  for (const id of ids(copy)) assert.ok(!originals.has(id));
  if (copy.kind === "artboard") {
    assert.notEqual(copy.siteId, desktop.siteId);
    assert.deepEqual(tree(copy).children?.[2].componentRef, instance.componentRef);
  }
  const section = tree(copy).children![0];
  const changed = canvasReducer(duplicate, { type: "DELETE_SECTION", itemId: copy.id, nodeId: section.id });
  assert.equal(changed.items[0], item);
  assert.equal(findDesignNodeById(tree(changed.items[1]), section.id), null);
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
const makeMaster = {
  type: "CREATE_MASTER", itemId: desktop.id, nodeId: hero.id, name: "Hero", category: "Section",
} as const;
const edits: CanvasAction[] = [
  removeTitle, makeMaster, drag,
  { type: "INSERT_SECTION", itemId: desktop.id, section: { ...hero, id: "new", children: [] } },
  { type: "REORDER_NODE", itemId: desktop.id, nodeId: hero.id, newIndex: 1 },
];
for (const action of edits) {
  for (const sibling of [{ ...mobile, screenRole: "settings" }, { ...desktop, id: "second" }]) {
    const updated = canvasReducer(initial(desktop, sibling), action);
    assert.notEqual(updated.items[0], desktop, action.type);
    assert.equal(updated.items[1], sibling, action.type);
  }
  const linked = canvasReducer(initial(desktop, mobile), action);
  assert.notEqual(linked.items[1], mobile, action.type);
  assert.deepEqual(tree(linked.items[0]), tree(linked.items[1]), action.type);
}

const created = canvasReducer(initial(desktop), makeMaster);
const masterId = created.components[0].id;
const editing = canvasReducer(created, { type: "ENTER_MASTER_EDIT", masterId });
const draft = canvasReducer(editing, {
  type: "UPDATE_MASTER_NODE", masterId, nodeId: title.id, changes: { name: "Draft" },
});
assert.ok(draft.masterEditSession?.dirty);
assert.ok(canUndoState(draft));
assert.equal(canvasReducer(draft, removeTitle), draft);
const remote = { ...createEmptyCanvas(), items: [text] };
const reloaded = canvasReducer(draft, { type: "APPLY_REMOTE_STATE", state: remote });
assert.equal(reloaded.masterEditSession, null);
assert.deepEqual(reloaded.items, remote.items);
assert.deepEqual(reloaded.components, remote.components);
assert.equal(canUndoState(reloaded), false);
assert.equal(canRedoState(reloaded), false);
assert.equal(canvasReducer(reloaded, { type: "UNDO" }), reloaded);

console.log("Canvas edit safety proof passed");
