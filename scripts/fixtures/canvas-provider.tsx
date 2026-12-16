import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useCanvasKeyboard, type ClipboardEntry } from "../../app/canvas-v1/hooks/useCanvasKeyboard";
import { CanvasProvider, useCanvas } from "../../lib/canvas/canvas-context";
import { hashCanvasPersistState } from "../../lib/canvas/canvas-content-hash";
import type { RemoteCanvasDocument } from "../../lib/canvas/canvas-convex-sync";
import { loadCanvasSyncMetadata, saveCanvasSyncMetadata } from "../../lib/canvas/canvas-persistence";
import type { CanvasAction } from "../../lib/canvas/canvas-reducer";
import { CONVEX_SAVE_DEBOUNCE_MS as debounce } from "../../lib/canvas/canvas-save-policy";
import {
  createCodeItem, createEmptyCanvas, loadUnifiedCanvas, saveUnifiedCanvas,
} from "../../lib/canvas/unified-canvas-state";
import { server } from "./canvas-provider-convex";

// This script runs once in a disposable browser page. React.act drains effects
// and promises after each event before the next timer is allowed to fire.
let now = 1_000;
let nextId = 0;
const timers = new Map<number, { at: number; fire: () => void }>();
Date.now = () => now;
Object.assign(window, {
  IS_REACT_ACT_ENVIRONMENT: true,
  setTimeout(fire: () => void, delay = 0) {
    timers.set(++nextId, { at: now + delay, fire });
    return nextId;
  },
  clearTimeout(id: number) {
    timers.delete(id);
  },
});

async function advance(ms: number) {
  const end = now + ms;
  for (let count = 0; ; count++) {
    const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!next || next[1].at > end) break;
    if (count > 100) throw new Error("Runaway save timers");
    timers.delete(next[0]);
    now = next[1].at;
    await act(async () => next[1].fire());
  }
  now = end;
}

function equal(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function canvas(x = 0) {
  const state = createEmptyCanvas();
  state.items = [createCodeItem({ id: "item", x, y: 0 })];
  state.components = [{
    id: "master", name: "Master", category: "test", source: "user", version: 1,
    tree: { id: "root", name: "Root", type: "frame", style: {} },
    createdAt: state.updatedAt, updatedAt: state.updatedAt,
  }];
  return state;
}

function remote(x = 0, revision = 2): RemoteCanvasDocument {
  return { revision, state: canvas(x), lastSavedAt: 100, updatedAt: 100 };
}

const slug = "provider-test";
let root: Root;
let current: ReturnType<typeof useCanvas>;
function Probe() {
  const value = useCanvas();
  const [clipboard, setClipboard] = useState<ClipboardEntry | null>(null);
  useCanvasKeyboard({
    state: value.state, dispatch: value.dispatch, clipboard, setClipboard,
    onFocusPrompt() {}, onToggleLayers() {}, onToggleInspector() {},
  });
  useEffect(() => { current = value; }, [value]);
  return null;
}

async function publish(doc: RemoteCanvasDocument | null | undefined) {
  server.doc = doc;
  await act(async () => root.render(<CanvasProvider projectId={slug}><Probe /></CanvasProvider>));
}

async function dispatch(...actions: CanvasAction[]) {
  await act(async () => actions.forEach(current.dispatch));
}

function move(x: number) {
  return dispatch({ type: "PUSH_HISTORY", description: "Move" }, { type: "MOVE_ITEM", itemId: "item", x, y: 0 });
}

function saved(...positions: (number | null)[]) {
  equal(server.writes.map(({ state }) => state.items[0]?.x ?? null), positions, "Saved positions");
  const visible = hashCanvasPersistState(current.state);
  equal(hashCanvasPersistState(loadUnifiedCanvas(slug)), visible, "Cache must match the editor");
  equal(hashCanvasPersistState(server.doc?.state), visible, "Remote must match the editor");
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!button) throw new Error(`Missing ${label} button`);
  await act(async () => button.click());
}

async function duringSave(secondEdit: () => Promise<void>, expected: number) {
  await publish(remote());
  let release!: () => void;
  server.hold = new Promise<void>((resolve) => { release = resolve; });
  await move(10);
  await advance(debounce);
  equal(server.writes.length, 1, "First save started");
  await secondEdit();
  await advance(100);
  server.hold = null;
  await act(async () => release());
  await advance(debounce);
  saved(10, expected);
  equal(server.writes.map((save) => save.expectedRevision), [2, 3], "Save revisions");
}

const cases: Record<string, () => Promise<void>> = {
  async "cut and paste preserve each selected layer and undo cancels both changes"() {
    const state = canvas();
    const text = (id: string) => ({ id, name: id, type: "text" as const, style: {}, content: { text: id } });
    state.items = [{
      kind: "frame", id: "frame", name: "Frame", style: {}, x: 0, y: 0,
      width: 400, height: 300, locked: false, zIndex: 1,
      children: [{ id: "nested", name: "Nested", type: "frame", style: {}, children: [text("A"), text("B")] }, text("C")],
    }];
    await publish({ ...remote(), state });
    const select = (...nodeIds: string[]) => dispatch({ type: "SET_SELECTED_NODES", itemId: "frame", nodeIds });
    const shortcut = (key: string) => act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
    });
    const children = () => {
      const item = current.state.items[0];
      if (item.kind !== "frame") throw new Error("Missing frame");
      return item.children;
    };
    await select("C");
    await shortcut("c");
    await select("A", "B");
    await shortcut("x");
    equal(children()[0].children, [], "Cut removed both nested nodes");
    await shortcut("v");
    equal(children().map((node) => node.name), ["Nested", "C", "A", "B"], "Paste used cut instead of stale copy");
    await shortcut("z");
    await shortcut("z");
    await advance(debounce);
    saved();
  },
  async "local edits coalesce, remote updates do not echo"() {
    await publish(remote());
    await move(1);
    await advance(100);
    await move(2);
    await advance(debounce - 1);
    equal(server.writes.length, 0, "Early write");
    await advance(1);
    saved(2);
    await publish(remote(40, 4));
    await advance(debounce);
    equal(current.state.items[0].x, 40, "Applied remote change");
    saved(2);
  },
  async "undo cancels a queued save"() {
    await publish(remote());
    await move(6);
    await advance(600);
    await dispatch({ type: "UNDO" });
    await advance(debounce);
    saved();
  },
  "edit during a save survives its acknowledgement": () => duringSave(() => move(20), 20),
  "undo during a save sends a compensating save": () => duringSave(() => dispatch({ type: "UNDO" }), 0),
  "own write arriving before its acknowledgement does not block undo": () => duringSave(async () => {
    await publish({ ...remote(10, 3), state: server.writes[0].state });
    await dispatch({ type: "UNDO" });
  }, 0),
  async "seed a missing document"() {
    await publish(null);
    await advance(debounce);
    saved(0);
  },
  async "upload a newer draft of the same revision"() {
    saveUnifiedCanvas(slug, canvas(7), { touchSyncMeta: false });
    saveCanvasSyncMetadata(slug, { source: "local", revision: 2, savedAt: 150 });
    await publish(remote());
    await advance(debounce);
    saved(7);
    equal(server.writes[0].expectedRevision, 2, "Draft revision");
  },
  async "delete the last item"() {
    await publish(remote());
    await dispatch({ type: "REMOVE_ITEM", itemId: "item" });
    await advance(debounce);
    saved(null);
  },
  async "leaving before debounce flushes a deletion"() {
    await publish(remote());
    await dispatch({ type: "REMOVE_ITEM", itemId: "item" });
    await act(async () => root.render(null));
    saved(null);
  },
  async "a hard reload before the local debounce keeps the deletion"() {
    await publish(remote());
    await dispatch({ type: "REMOVE_ITEM", itemId: "item" });
    window.dispatchEvent(new Event("pagehide"));
    equal(loadUnifiedCanvas(slug).items, [], "Draft cached on pagehide");
    equal(loadCanvasSyncMetadata(slug)?.source, "local", "Draft ready for recovery");
    await advance(debounce);
    saved(null);
  },
  async "initial remote adoption clears local history"() {
    await publish(undefined);
    await move(10);
    await advance(550);
    await publish(remote(60));
    equal(current.canUndo, false, "Undo after initial adoption");
    await dispatch({ type: "UNDO" });
    await advance(debounce);
    equal(current.state.items[0].x, 60, "Remote position");
    saved();
  },
  async "reload during master editing installs the advertised revision"() {
    await publish(remote());
    await dispatch({ type: "ENTER_MASTER_EDIT", masterId: "master" });
    equal(current.state.masterEditSession?.masterId, "master", "Master edit started");
    await publish(remote(70, 3));
    await click("Reload");
    equal(current.state.masterEditSession, null, "Master edit closed");
    equal(current.state.items[0].x, 70, "Remote position");
    equal(loadCanvasSyncMetadata(slug)?.revision, 3, "Adopted revision");
    await advance(debounce);
    saved();
  },
  async "pan does not delay a pending write"() {
    await publish(remote());
    await move(4);
    await advance(debounce - 1000);
    await dispatch({ type: "SET_VIEWPORT", pan: { x: 50, y: 0 }, zoom: 0.6 });
    await advance(1000);
    saved(4);
  },
  async "panning and selecting skip document serialization"() {
    // Count reads of a persisted field without changing the production hash.
    let reads = 0;
    const state = canvas();
    state.items = [{ ...createCodeItem({ id: "item" }), get content() { reads++; return "content"; } }];
    await publish({ ...remote(), state });
    reads = 0;
    for (let x = 1; x <= 10; x++) {
      await dispatch({ type: "SET_VIEWPORT", pan: { x, y: 0 }, zoom: 1 });
    }
    await dispatch({ type: "SELECT_ITEM", itemId: "item" });
    equal(reads, 0, "Content reads during interaction");
    hashCanvasPersistState(current.state);
    equal(reads > 0, true, "Control hash reads the watched item");
    await advance(debounce);
    saved();
  },
  async "conflicts block stale writes until reload"() {
    await publish(remote());
    await move(4);
    await publish(remote(80, 3));
    await advance(debounce);
    equal(server.writes.length, 0, "Stale writes");
    await click("Reload");
    await move(9);
    await advance(debounce);
    saved(9);
    equal(server.writes[0].expectedRevision, 3, "Revision after reload");
  },
  async "an older tab cannot overwrite a newer revision in the shared cache"() {
    await publish(remote());
    await move(4);
    const newer = remote(80, 3);
    saveUnifiedCanvas(slug, canvas(80), { touchSyncMeta: false });
    saveCanvasSyncMetadata(slug, { revision: 3, source: "remote", savedAt: 100 });
    await publish(newer);
    await advance(debounce);
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Other tab's cache");
    equal(loadCanvasSyncMetadata(slug)?.source, "remote", "Other tab's metadata");
    await click("Reload");
    saved();
  },
  async "failed cache writes never mark stale content as synced"() {
    await publish(remote());
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === `studio-os:canvas-v3:${slug}`) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
    try {
      await move(12);
      await advance(debounce);
      equal(server.doc?.revision, 3, "Remote save still succeeded");
      equal(loadUnifiedCanvas(slug).items[0].x, 0, "Previous cache preserved");
      equal(loadCanvasSyncMetadata(slug)?.revision, 2, "Previous revision preserved");
      await act(async () => root.render(null));
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await publish(server.doc);
    equal(current.state.items[0].x, 12, "Reload adopted the successful cloud save");
    saved(12);
  },
  async "failed saves back off, stop and allow manual retry"() {
    await publish(remote());
    server.failure = "Network error";
    await move(30);
    const start = now + debounce;
    await advance(60_000);
    equal(server.writes.map(({ at }) => at - start), [0, 1500, 4500, 10500], "Retry schedule");
    server.failure = "";
    await click("Retry");
    await advance(debounce);
    saved(30, 30, 30, 30, 30);
  },
};

export async function run() {
  const failures: string[] = [];
  for (const [name, test] of Object.entries(cases)) {
    localStorage.clear();
    timers.clear();
    server.writes = [];
    server.failure = "";
    server.hold = null;
    saveUnifiedCanvas(slug, canvas(), { touchSyncMeta: false });
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    try {
      await test();
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(`${name} — ${error}`);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  }
  return failures;
}
