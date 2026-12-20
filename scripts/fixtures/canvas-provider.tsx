import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CanvasProvider, useCanvas } from "../../lib/canvas/canvas-context";
import { useReferenceExtractor } from "../../app/canvas-v1/hooks/useReferenceExtractor";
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
  const { isAnalyzing } = useReferenceExtractor(slug, value.state.items, value.dispatch);
  useEffect(() => { current = value; }, [value]);
  return isAnalyzing("screen") ? <span data-analyzing /> : null;
}

async function publish(doc: RemoteCanvasDocument | null | undefined) {
  server.doc = server.published = doc;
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

function findButton(label: string) {
  return [...document.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);
}

async function click(label: string) {
  const button = findButton(label);
  if (!button) throw new Error(`Missing ${label} button`);
  await act(async () => button.click());
}

async function startHeldSave() {
  await publish(remote());
  let release!: () => void;
  server.hold = new Promise<void>((resolve) => { release = resolve; });
  await move(10);
  await advance(debounce);
  equal(server.writes.length, 1, "First save started");
  return async () => {
    server.hold = null;
    await act(async () => release());
  };
}

async function duringSave(secondEdit: () => Promise<void>, expected: number, hold = 100) {
  const acknowledge = await startHeldSave();
  await secondEdit();
  const due = now + Math.max(debounce, hold);
  await advance(hold);
  equal(server.writes.length, 1, "Only one save in flight");
  await acknowledge();
  await advance(due - now);
  saved(10, expected);
  equal(server.writes[1].at, due, "New edit keeps its original save deadline");
  equal(!!findButton("Reload"), false, "No false conflict after acknowledgement");
  equal(server.writes.map((save) => save.expectedRevision), [2, 3], "Save revisions");
}

function otherTabSaves(revision: number) {
  // Simulate another tab updating both the shared cache and the server before
  // this tab receives its subscription update.
  saveUnifiedCanvas(slug, canvas(80), { touchSyncMeta: false });
  saveCanvasSyncMetadata(slug, { revision, source: "remote", savedAt: 100 });
  server.doc = remote(80, revision);
}

const cases: Record<string, () => Promise<void>> = {
  async "screen analysis follows recaptures and ignores late responses"() {
    await publish(remote());
    const fetch = window.fetch;
    const calls: { signal: AbortSignal; finish: (tag: string) => void }[] = [];
    window.fetch = (url, init) => new Promise<Response>((resolve) => {
      equal(url, "/api/ai/tag", "Only the reference tagger is stubbed");
      calls.push({ signal: init!.signal!, finish: (tag) => resolve(Response.json({ tags: [tag] })) });
    });
    const busy = () => !!document.querySelector("[data-analyzing]");
    try {
      await dispatch({ type: "ADD_ITEM", item: {
        kind: "reference", id: "screen", referenceKind: "current-screen",
        imageUrl: "https://example.invalid/screen.png", contentHash: "v1",
        x: 0, y: 0, width: 720, height: 420, locked: false, zIndex: 2,
      } });
      await dispatch({ type: "MOVE_ITEM", itemId: "screen", x: 10, y: 15 });
      equal(calls.length, 1, "Moving the same image doesn't restart analysis");
      equal(busy(), true, "Busy indicator appears while analyzing");
      await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: { contentHash: "v2" } });
      equal(calls[0].signal.aborted, true, "Recapture cancels the previous request");
      equal(calls.length, 2, "Same URL with changed image bytes is analyzed");
      await act(async () => calls[1].finish("new"));
      await act(async () => calls[0].finish("stale"));
      const screen = current.state.items.find((item) => item.id === "screen");
      equal(screen?.kind === "reference" && screen.extracted?.tags, ["new"], "Only current tags survive");
      equal(busy(), false, "Busy indicator cleared after a response");
      await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: {
        imageUrl: "https://example.invalid/fresh.png", extracted: undefined,
      } });
      equal(calls.length, 3, "Changed URL starts a fresh request");
      await dispatch({ type: "REMOVE_ITEM", itemId: "screen" });
      equal(calls[2].signal.aborted, true, "Deleting a reference cancels analysis");
      await act(async () => calls[2].finish("deleted"));
      equal(current.state.items.some((item) => item.id === "screen"), false, "Deleted screen stays gone");
      equal(busy(), false, "No lingering busy indicator");
    } finally {
      window.fetch = fetch;
    }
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
  "undo during a save survives local flush": () => duringSave(() => dispatch({ type: "UNDO" }), 0, 600),
  "undo during a save survives cloud flush": () => duringSave(() => dispatch({ type: "UNDO" }), 0, debounce + 100),
  "edit during slow save writes promptly": () => duringSave(() => move(20), 20, debounce + 100),
  "own write arriving before its acknowledgement does not block undo": () => duringSave(async () => {
    await publish({ ...remote(10, 3), state: server.writes[0].state });
    await dispatch({ type: "UNDO" });
    equal(!!findButton("Reload"), false, "No false conflict during undo");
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
  async "late remote adoption rebases local history"() {
    await publish(undefined);
    await move(10);
    await advance(550);
    await publish(remote(60));
    equal(current.state.items[0].x, 60, "Concurrent remote move wins");
    await dispatch({ type: "UNDO" });
    await advance(debounce);
    equal(current.state.items[0].x, 60, "Remote position");
    saved();
  },
  async "initial remote arriving in master edit waits for the session to close"() {
    await publish(undefined);
    await dispatch({ type: "ENTER_MASTER_EDIT", masterId: "master" });
    await publish(remote(60));
    equal(current.state.masterEditSession?.masterId, "master", "Master edit stays open");
    equal(current.state.items[0].x, 0, "Previous canvas still visible");
    await dispatch({ type: "CANCEL_MASTER_EDIT" });
    equal(current.state.items[0].x, 60, "Remote position");
    await advance(debounce);
    saved();
  },
  async "reload waits for master editing to finish"() {
    await publish(remote());
    await dispatch({ type: "ENTER_MASTER_EDIT", masterId: "master" });
    equal(current.state.masterEditSession?.masterId, "master", "Master edit started");
    await publish(remote(70, 3));
    await click("Reload");
    equal(current.state.masterEditSession?.masterId, "master", "Master edit stays open");
    equal(loadCanvasSyncMetadata(slug)?.revision, 2, "Unapplied revision is not acknowledged");
    await dispatch({ type: "CANCEL_MASTER_EDIT" });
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
  async "panning and selecting avoid document serialization"() {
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
  async "concurrent moves adopt the remote position and back up the local change"() {
    await publish(remote());
    await move(4);
    await publish(remote(80, 3));
    await advance(debounce);
    equal(server.writes.length, 0, "Stale writes");
    equal(current.state.items[0].x, 80, "Remote position");
    const backups = JSON.parse(localStorage.getItem(`studio-os:canvas-conflict-backup:${slug}`) ?? "[]");
    equal(backups[0]?.items[0]?.x, 4, "Local position backed up");
    await click("OK");
    await move(9);
    await advance(debounce);
    saved(9);
    equal(server.writes[0].expectedRevision, 3, "Revision after merge");
  },
  async "an older tab cannot overwrite a newer revision in the shared cache"() {
    await publish(remote());
    await move(4);
    otherTabSaves(3);
    await advance(600);
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Other tab's cache before subscription");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Other tab's cache after pagehide");
    equal(loadCanvasSyncMetadata(slug)?.source, "remote", "Other tab's metadata after pagehide");
    equal(server.doc?.revision, 3, "Server rejected the stale pagehide flush");
    equal(server.writes[0]?.expectedRevision, 2, "Pagehide used this tab's applied revision");
    await publish(server.doc);
    await advance(debounce);
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Other tab's cache");
    equal(loadCanvasSyncMetadata(slug)?.source, "remote", "Other tab's metadata");
    saved(4); // Only the rejected attempt, no stale retry.
  },
  async "a lagging subscription preserves the other tab's newer cache"() {
    await publish(undefined);
    otherTabSaves(4);
    const newest = server.doc;
    await publish(remote(20, 2));
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Initial subscription leaves revision 4 intact");
    await publish(remote(30, 3));
    await advance(600);
    equal(loadCanvasSyncMetadata(slug)?.revision, 4, "Intermediate revision preserves metadata");
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Intermediate revision preserves body");
    await publish(newest);
    await advance(debounce);
    saved();
  },
  async "a delayed acknowledgement preserves a newer revision in the shared cache"() {
    const acknowledge = await startHeldSave();
    otherTabSaves(4);
    await acknowledge(); // This tab's save succeeded at revision 3.
    equal(loadUnifiedCanvas(slug).items[0].x, 80, "Other tab's cache after acknowledgement");
    equal(loadCanvasSyncMetadata(slug)?.revision, 4, "Other tab's revision after acknowledgement");
    await publish(server.doc);
    await advance(debounce);
    saved(10);
  },
  async "local storage failures warn before leaving and retry the latest edit"() {
    server.signedIn = false;
    await publish(undefined);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === `studio-os:canvas-v3:${slug}`) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
    const mayLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    try {
      await advance(debounce);
      equal(!!findButton("Retry"), false, "No warning on hydration alone");
      await move(12);
      await advance(debounce);
      equal(loadUnifiedCanvas(slug).items[0].x, 0, "Previous save survives");
      equal(!!findButton("Retry"), true, "Failed local save offers retry");
      await click("Dismiss");
      equal(!!findButton("Retry"), false, "Dismiss hides this warning");
      await move(22);
      await advance(debounce);
      equal(!!findButton("Retry"), true, "New edit offers retry again");
      await act(async () => equal(mayLeave(), false, "Warn before losing unsaved work"));
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await click("Retry");
    equal(!!findButton("Retry"), false, "Successful retry clears warning");
    equal(loadUnifiedCanvas(slug).items[0].x, 22, "Latest edit persisted");
    equal(mayLeave(), true, "No warning once saved");
    equal(server.writes.length, 0, "A local draft never writes to the cloud");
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
      equal(!!findButton("Retry"), false, "Cloud save needs no local retry");
      equal(localStorage.getItem(`studio-os:canvas-v3:${slug}`), null, "Stale cache cleared");
      equal(loadCanvasSyncMetadata(slug), null, "Stale metadata cleared");
      await act(async () => root.render(null));
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await publish(server.doc);
    equal(current.state.items[0].x, 12, "Reload adopted the successful cloud save");
    saved(12);
  },
  async "permanent save errors require manual retry"() {
    await publish(remote());
    server.failure = "PROJECT_FORBIDDEN";
    await move(40);
    await advance(60_000);
    equal(server.writes.length, 1, "No automatic retries");
    await click("Dismiss");
    equal(!!findButton("Retry"), false, "Notice can be dismissed");
    await move(42);
    await advance(debounce);
    equal(server.writes.length, 1, "Editing offers Retry without automatically sending");
    server.failure = "";
    await click("Retry");
    await advance(debounce);
    saved(40, 42);
  },
  async "clearing a failed embed pick reveals manual retry for later edits"() {
    const state = canvas();
    state.agentDirections = [{
      id: "dir-1",
      prompt: "Explore options",
      status: "options_ready",
      createdAt: state.updatedAt,
      updatedAt: state.updatedAt,
      messages: [{
        id: "msg-1",
        role: "agent",
        text: "Two options",
        createdAt: state.updatedAt,
        options: [{ id: "opt-b", label: "B", title: "Option B", summary: "Bolder" }],
      }],
    }];
    await publish({ ...remote(), state });
    server.failure = "PROJECT_FORBIDDEN";
    let notified = 0;
    const messageId = current.queueEmbedPick?.(
      { directionId: "dir-1", optionId: "opt-b", pickedOptionMessageId: "msg-1" },
      () => { notified += 1; },
    );
    equal(typeof messageId, "string", "Embed pick queued");
    await dispatch({
      type: "PICK_BRAINSTORM_OPTION",
      directionId: "dir-1",
      optionId: "opt-b",
      optionMessageId: "msg-1",
      messageId,
    });
    await advance(debounce);
    equal(server.writes.length, 1, "Failed pick attempted save");
    equal(notified, 0, "Failed pick must not notify host");
    equal(!!findButton("Retry"), false, "Failed pick UI suppresses duplicate Retry toast");
    await dispatch({ type: "REMOVE_AGENT_DIRECTION", directionId: "dir-1" });
    equal(!!findButton("Retry"), true, "Clearing the failed pick reveals the Retry toast");
    await move(45);
    await advance(debounce);
    equal(server.writes.length, 1, "Permanent block stays active until manual retry");
    server.failure = "";
    await click("Retry");
    await advance(debounce);
    saved(0, 45);
  },
  async "acknowledging merge conflicts after a permanent save error reveals retry instead of reload"() {
    await publish(remote());
    await move(4);
    await publish(remote(80, 3));
    await advance(debounce);
    equal(!!findButton("OK"), true, "Merge conflict notice is visible");
    server.failure = "PROJECT_FORBIDDEN";
    await move(50);
    await advance(debounce);
    equal(server.writes.length, 1, "Permanent save failure recorded while conflict toast is open");
    await click("OK");
    equal(!!findButton("Reload"), false, "Permanent save error does not masquerade as a remote reload");
    equal(!!findButton("Retry"), true, "Dismissing conflict toast reveals Retry");
    server.failure = "";
    await click("Retry");
    await advance(debounce);
    saved(50, 50);
  },
  async "failed saves back off, stop and allow manual retry"() {
    await publish(remote());
    server.failure = "Network error";
    await move(30);
    const start = now + debounce;
    await advance(90_000);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    equal(server.writes.map(({ at }) => at - start), [0, 1500, 4500, 10500, 22500, 46500], "Retry schedule");
    server.failure = "";
    await click("Retry");
    await advance(debounce);
    saved(30, 30, 30, 30, 30, 30, 30);
    equal(!!findButton("Retry"), false, "Successful save dismisses Retry");
  },
};

export async function run() {
  const failures: string[] = [];
  for (const [name, test] of Object.entries(cases)) {
    localStorage.clear();
    sessionStorage.clear();
    timers.clear();
    server.writes = [];
    server.signedIn = true;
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
