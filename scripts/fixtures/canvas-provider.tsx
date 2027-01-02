import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { HomeClient } from "../../app/(dashboard)/home/home-client";
import { ScreenEditor, ScreenEditorHost } from "../../app/canvas-v1/components/ScreenEditor";
import { UnifiedCanvasPage } from "../../app/canvas-v1/canvas-client";
import { UnifiedCanvasView } from "../../app/canvas-v1/components/UnifiedCanvasView";
import { NewProjectModalProvider } from "../../components/new-project-modal";
import { useReferenceExtractor } from "../../app/canvas-v1/hooks/useReferenceExtractor";
import { CanvasProvider, useCanvas } from "../../lib/canvas/canvas-context";
import { hashCanvasPersistState } from "../../lib/canvas/canvas-content-hash";
import type { RemoteCanvasDocument } from "../../lib/canvas/canvas-convex-sync";
import { loadCanvasSyncMetadata, saveCanvasSyncMetadata } from "../../lib/canvas/canvas-persistence";
import type { CanvasAction } from "../../lib/canvas/canvas-reducer";
import { CONVEX_SAVE_DEBOUNCE_MS as debounce } from "../../lib/canvas/canvas-save-policy";
import { STARTER_CANVAS_PROJECT_ID } from "../../lib/canvas/starter-canvas";
import {
  createCodeItem, createEmptyCanvas, loadUnifiedCanvas, clearLocalCanvasCache, saveUnifiedCanvas, type ReferenceItem,
} from "../../lib/canvas/unified-canvas-state";
import { ownerDraft } from "../../lib/editor/cloud/draft";
import { newDoc, NO_LOOK } from "../../lib/editor/document";
import { clearUserSessionStorage, LOCAL_PROJECT_SAVE_ERROR, saveProject, SESSION_CLEARED_KEY } from "../../lib/project-store";
import { server, session } from "./canvas-provider-convex";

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
function projectCard(convexProjectId?: string) {
  saveProject({ id: slug, name: "Import", brief: "", color: "#4B57DB", createdAt: "2026-01-01", convexProjectId });
}

let root: Root;
let current: ReturnType<typeof useCanvas>;
function Probe() {
  const value = useCanvas();
  useEffect(() => { current = value; }, [value]);
  return <span data-canvas-probe>{value.state.items[0]?.x}</span>;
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

async function signInOverLocalCopy(withCard: boolean, beforeRevisit?: () => void, beforeClose?: () => void) {
  if (withCard) projectCard();
  server.signedIn = false; // The token arrived before its account.
  await publish(undefined);
  const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "0";
  server.signedIn = true;
  server.ownerId = "visitor";
  server.projectId = "visitor-project";
  await publish(null);
  await advance(debounce);
  const uploaded = server.writes.some(write => write.state.items.length > 0);
  equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "The previous canvas stays private");
  equal(loadUnifiedCanvas(slug).items[0]?.x, 0, "The original browser copy survives");
  const online = server.doc;
  beforeClose?.();
  await act(async () => root.render(null));
  sessionStorage.clear();
  beforeRevisit?.();
  await publish(undefined);
  equal(document.querySelector("[data-canvas-probe]")?.textContent === "0", false, "A fresh visit still keeps the copy private");
  await publish(online);
  await advance(debounce);
  equal(loadUnifiedCanvas(slug).items[0]?.x, 0, "Opening the online copy never replaces the local one");
}

async function legacyBrowserOnly(key: string, value: unknown, pending = false) {
  localStorage.clear();
  localStorage.setItem(`studio-os:${key}:${slug}`, JSON.stringify(value));
  const contains = (state: unknown) => JSON.stringify(state).includes("Previous visitor");
  equal(contains(loadUnifiedCanvas(slug)), true, "The original browser still has the old canvas");
  if (pending) {
    server.signedIn = false;
    await publish(undefined);
  }
  const before = pending && !!document.querySelector("[data-canvas-probe]") && contains(current.state);
  server.signedIn = true;
  server.ownerId = "visitor";
  server.projectId = "visitor-project";
  await publish(undefined);
  const after = contains(current.state);
  await publish(null);
  await advance(debounce);
  equal({ before, after, sent: contains(server.writes) }, { before: false, after: false, sent: false },
    "A same-name visitor cannot see or upload old browser work");
  await act(async () => root.render(null));
  equal(contains(loadUnifiedCanvas(slug)), true, "The local copy is still available for migration");
  server.signedIn = false;
  session.token = null;
  await publish(undefined);
  equal(contains(current.state), true, "The original signed-out editor can migrate the older canvas");
  await advance(1500);
  await act(async () => root.render(null));
  sessionStorage.clear();
  session.token = "second";
  server.signedIn = true;
  await publish(null);
  await advance(debounce);
  equal(contains(server.writes), false, "A new account cannot inherit the migrated guest copy");
  equal(contains(loadUnifiedCanvas(slug)), true, "The migrated work stays available locally");
}

async function migratedAtQuota(edit: boolean) {
  localStorage.clear();
  localStorage.setItem(`studio-os:canvas-session:${slug}`, JSON.stringify({ componentPrompt: "Local words" }));
  server.signedIn = false;
  session.token = null;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage && key === `studio-os:canvas-v3-sync:${slug}`) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  };
  try {
    await publish(undefined);
    equal(current.state.prompt.value, "Local words", "The browser can read the original");
    if (edit) await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "local", x: 51, y: 0 }) });
    await advance(1500);
    equal(await closeTab(), !edit, "An edit without a confirmed marker keeps the exit warning");
    await act(async () => root.render(null));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  sessionStorage.clear();
  const copy = loadUnifiedCanvas(slug);
  equal(copy.prompt.value, "Local words", "A rejected marker cannot erase the original work");
  if (edit) equal(copy.items[0]?.x, 51, "Keep the copy that already fit with its embedded guest flag");
  server.signedIn = true;
  session.token = "second";
  await publish(null);
  await advance(debounce);
  equal(JSON.stringify(server.writes).includes("Local words"), false, "Online project cannot seed from the fallback");
  equal(loadUnifiedCanvas(slug).prompt.value, "Local words", "The old prompt remains local");
}

async function unlistedCopyAtQuota(block: "marker" | "growth" | "all" | "recover", signedIn = false) {
  const setItem = Storage.prototype.setItem;
  const original = hashCanvasPersistState(loadUnifiedCanvas(slug));
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage && (block === "all" || block === "recover" ||
        (block === "marker" && key === `studio-os:canvas-v3-sync:${slug}`) ||
        (block === "growth" && value.length > (this.getItem(key)?.length ?? 0)))) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  };
  try {
    if (signedIn) {
      await publish(undefined);
      const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "0";
      await publish(null);
      await advance(debounce);
      const uploaded = server.writes.some(write => write.state.items.length > 0);
      equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "An unwritable unlisted copy stays private");
      const warned = /protect an older local copy/i.test(document.body.innerText);
      const canClose = await closeTab();
      equal({ warned, canClose }, { warned: true, canClose: false }, "Warn before leaving a copy with no durable protection");
      await click("Dismiss");
      equal(await closeTab(), false, "Dismissing the warning cannot remove the exit guard");
      await act(async () => equal(current.flushLocalDraft?.(), false, "Home also protects the older copy"));
      Storage.prototype.setItem = setItem;
      await click("Retry");
      equal(!!findButton("Retry"), false, "Durable protection clears the warning");
      equal(loadCanvasSyncMetadata(slug)?.guest, true, "The older copy is protected from a fresh visit");
      equal(await closeTab(), true, "It is safe to leave after protection succeeds");
    } else {
      await signInOverLocalCopy(false, () => {
        if (block !== "all") Storage.prototype.setItem = setItem;
      }, () => {
        if (block === "recover") Storage.prototype.setItem = setItem;
      });
    }
    const restored = loadUnifiedCanvas(slug);
    equal(hashCanvasPersistState(restored), original, "Every saved item survived");
    equal("browserGuest" in restored, false, "Local ownership is never included in the editor state");
    equal(server.writes.some(write => "browserGuest" in write.state), false, "Local ownership never leaves the browser");
  } finally {
    Storage.prototype.setItem = setItem;
  }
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

/** Reload after the first write commits but before this tab gets its reply. */
async function reloadDuringSave(next: "move" | "undo", remoteRevision = 3) {
  const release = await startHeldSave();
  if (next === "move") await move(16);
  else await dispatch({ type: "UNDO" });
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => root.render(null));
  equal(loadUnifiedCanvas(slug).items[0]?.x, next === "move" ? 16 : 0, "The newer draft reached this browser");
  equal(server.writes.length, 1, "The original request is still in flight");
  server.hold = null;
  // Use the entire sent payload, including the component timestamps.
  await publish({ ...remote(10, remoteRevision), state: server.writes[0].state });
  return release;
}

async function competingDraft(storageFull = false) {
  const release = await startHeldSave();
  await move(16);
  await act(async () => root.render(null));
  equal(loadUnifiedCanvas(slug).items[0]?.x, 16, "The later edit reached the cache");
  server.failure = "CANVAS_REVISION_CONFLICT";
  await release();
  server.failure = "";
  const key = `studio-os:canvas-conflict-backup:${slug}`;
  const setItem = Storage.prototype.setItem;
  try {
    if (storageFull) Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, name, value);
    };
    await publish(remote(22, 3));
    await advance(debounce);
  } finally {
    Storage.prototype.setItem = setItem;
  }
  equal(current.state.items[0]?.x, 22, "The competing edit is visible");
  saved(10);
  if (storageFull) {
    equal(/before (leaving|closing)/i.test(document.body.innerText), true, "Warn that the draft needs saving now");
    equal(await closeTab(), false, "Ask before closing the only copy");
    equal(!!findButton("I saved it"), false, "No file has been requested yet");
    await click("Dismiss");
    equal(!!findButton("Download draft"), false, "The reminder can be dismissed");
    equal(await closeTab(), false, "Dismissing a reminder never discards the only copy");
  } else {
    equal(!!localStorage.getItem(key), true, "A disputed draft has a browser backup");
    await act(async () => root.render(null));
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(remote(63, 1));
    equal(!!findButton("Download draft"), false, "A different account cannot download the backup");
    await act(async () => root.render(null));
    server.ownerId = "user";
    session.token = "renewed";
    server.projectId = "project";
    await publish(remote(22, 3));
  }
  const clickLink = HTMLAnchorElement.prototype.click;
  const makeUrl = URL.createObjectURL;
  const copies: Blob[] = [];
  let name = "";
  try {
    HTMLAnchorElement.prototype.click = function () { name = this.download; };
    URL.createObjectURL = (body) => {
      if (body instanceof Blob) copies.push(body);
      return makeUrl(body);
    };
    await click("Download draft");
    equal(copies.length, 1, "One draft");
    if (storageFull) {
      // The stubbed link click writes nothing, just like cancelling Save As.
      equal(await closeTab(), false, "A download request is not confirmation of a saved copy");
      await click("Dismiss");
      let canNavigate: boolean | undefined;
      await act(async () => { canNavigate = current.flushLocalDraft?.(); });
      equal(canNavigate, false, "Leaving for Home must still ask first");
      await click("Download draft");
      equal(copies.length, 2, "The owner can retry after cancelling");
      equal(await closeTab(), false, "The retry also needs confirmation");
      await click("I saved it");
      equal(current.flushLocalDraft?.(), true, "Saved file permits navigating Home");
    }
  } finally {
    HTMLAnchorElement.prototype.click = clickLink;
    URL.createObjectURL = makeUrl;
  }
  equal(name.endsWith(".json"), true, "Local draft file");
  equal(JSON.parse(await copies[0].text()).items[0].x, 16, "The local file contains the disputed edit");
  equal(server.writes.length, 1, "Downloading never sends the disputed change");
  equal(await closeTab(), true, "A downloaded copy no longer blocks leaving");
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

/** Another tab closed at x=16 before learning what happened to its x=10 save. */
function otherTabDraft(sent?: ReturnType<typeof canvas>) {
  const state = canvas(16);
  saveUnifiedCanvas(slug, state, { touchSyncMeta: false });
  saveCanvasSyncMetadata(slug, {
    cloudId: "project", revision: 2, source: "local", savedAt: now,
    contentHash: hashCanvasPersistState(state),
    ...(sent ? { pendingHash: hashCanvasPersistState(sent) } : {}),
  });
  return loadCanvasSyncMetadata(slug);
}

async function twoEditingTabs(backupFull: boolean) {
  await publish(remote());
  const sent = canvas(10);
  const metadata = otherTabDraft(sent);
  await publish({ ...remote(10, 3), state: sent });
  await advance(debounce);
  equal(loadCanvasSyncMetadata(slug), metadata, "The first tab's edit is still pending");
  equal(await closeTab(), true, "A clean tab is free to leave");
  equal(current.flushLocalDraft?.(), true, "A clean tab is free to navigate");
  equal(!!findButton("Retry"), false, "A clean tab has no failed save");

  const key = `studio-os:canvas-conflict-backup:${slug}`;
  const setItem = Storage.prototype.setItem;
  let release!: () => void;
  server.hold = new Promise<void>(resolve => { release = resolve; });
  try {
    if (backupFull) Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, name, value);
    };
    await move(22);
    await advance(debounce);
    equal(server.writes.map(write => write.state.items[0]?.x), [22], "The second tab sent its first edit");
    await move(33);
    if (backupFull) {
      await advance(550);
      equal(!!findButton("Retry"), true, "Explain that the newer edit still needs saving");
      equal(await closeTab(), false, "Warn before losing this tab's only copy");
      await click("Dismiss");
      await act(async () => equal(current.flushLocalDraft?.(), false, "Home asks too"));
      equal(loadCanvasSyncMetadata(slug), metadata, "Leave the first draft intact if it cannot be backed up");
      equal(loadUnifiedCanvas(slug).items[0]?.x, 16, "The first tab's draft is safe");
    }
  } finally {
    Storage.prototype.setItem = setItem;
  }
  if (backupFull) {
    await click("Retry");
    equal(await closeTab(), true, "Leaving is safe once both drafts are stored");
  }
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => root.render(null));
  equal(server.writes.length, 1, "The first save is still in flight");
  server.hold = null;
  await publish({ ...remote(22, 4), state: server.writes[0].state });
  equal(current.state.items[0]?.x, 33, "The second tab's edit survived reload");
  equal(!!findButton("Download draft"), true, "The owner can still download the first draft");
  const entries = JSON.parse(localStorage.getItem(key) ?? "[]");
  equal(entries.at(-1)?.draft?.items[0]?.x, 16, "The earlier draft is intact");
  await advance(debounce);
  await act(async () => release());
  saved(22, 33);
  equal(server.writes.map(write => write.expectedRevision), [3, 4], "Each new edit follows its own base");
}

async function guestBecomesVisitor(doc: RemoteCanvasDocument | null, reloadFirst = false) {
  localStorage.clear();
  await publish(null);
  await act(async () => root.render(null));
  server.projectId = "";
  server.signedIn = false;
  session.token = null;
  await publish(undefined);
  await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "guest", x: 51, y: 0 }) });
  if (reloadFirst) await act(async () => root.render(null));
  else await advance(550);
  server.signedIn = true;
  server.ownerId = "visitor";
  session.token = "second";
  server.projectId = "visitor-project";
  await publish(doc);
  await advance(debounce);
  const uploaded = () => server.writes.some(write =>
    write.projectId === "visitor-project" && write.state.items.some(item => item.id === "guest"));
  equal(uploaded(), false, "Signing in never authorizes uploading guest work");
  equal(document.querySelector("[data-canvas-probe]")?.textContent === "51", false, "The visitor cannot see the guest item");
  await act(async () => root.render(null));
  await publish(doc);
  await advance(debounce);
  equal(uploaded(), false, "Reopening never authorizes uploading guest work");
  equal(loadUnifiedCanvas(slug).items.some(item => item.id === "guest"), true, "The local guest edit remains recoverable");
}

async function guestDuringSignIn(identityWasKnown: boolean) {
  localStorage.clear();
  server.signedIn = false;
  session.token = null;
  server.projectId = "";
  await publish(undefined);
  await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "guest", x: 51, y: 0 }) });
  // Sign-in starts before the local save timer. The account query can
  // temporarily return no user, either before or after identifying them.
  session.token = "second";
  server.projectId = "visitor-project";
  server.ownerId = "visitor";
  if (identityWasKnown) {
    server.signedIn = true;
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "The guest tab closed on sign-in");
  }
  server.signedIn = false;
  await publish(undefined);
  equal(document.querySelector("[data-canvas-probe]")?.textContent === "51", false, "Unverified access exposed the guest item");
  server.signedIn = true;
  await publish(null);
  await advance(debounce);
  equal(server.writes.length, 0, "A fresh identity is not consent to upload the draft");
  equal(loadUnifiedCanvas(slug).items[0]?.x, 51, "The old tab flushed the guest edit before closing");
}

async function blockedDraftBinding(guest: boolean) {
  localStorage.clear();
  if (guest) {
    server.signedIn = false;
    session.token = null;
    server.projectId = "";
  }
  await publish(undefined);
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    // The canvas fits but its project binding does not. A fallback in this
    // tab's sessionStorage cannot tell a fresh tab who owns the body.
    if (this === localStorage && key === `studio-os:canvas-v3-sync:${slug}`) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  };
  let allowed: boolean;
  try {
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "private", x: 51, y: 0 }) });
    await advance(550);
    allowed = await closeTab();
    await act(async () => root.render(null));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  sessionStorage.clear();
  server.signedIn = true;
  session.token = "second";
  server.ownerId = "visitor";
  server.projectId = "visitor-project";
  await publish(null);
  await advance(debounce);
  equal(server.writes.some(write => write.state.items.some(item => item.id === "private")), false,
    "A different account must never receive the unbound draft");
  equal(current.state.items.some(item => item.id === "private"), false, "The private draft is hidden");
  equal(allowed, false, "Warn the original editor before losing an edit that cannot be stored safely");
}

async function staleTabBinding(guest: boolean) {
  const state = canvas(51);
  saveUnifiedCanvas(slug, state, { draftBase: guest
    ? { revision: 0, guest: true }
    : { revision: 2, cloudId: "another-project" },
  });
  // This tab kept an acknowledgement in sessionStorage while storage
  // was full. Another visit has since replaced the shared cache.
  sessionStorage.setItem(`studio-os:canvas-v3-sync:${slug}`, JSON.stringify({
    revision: 12, source: "remote", savedAt: now, cloudId: "project",
  }));
  await publish(undefined);
  const exposed = current.state.items.some(item => item.x === 51);
  await publish(null);
  await advance(debounce);
  const sent = server.writes.some(write => write.state.items.some(item => item.x === 51));
  equal({ exposed, sent }, { exposed: false, sent: false }, "The stale tab must honor the shared binding");
}

async function blockedBindingDuringLoad(legacy: boolean) {
  const original = { ...remote(), state: loadUnifiedCanvas(slug) };
  if (legacy) {
    saveCanvasSyncMetadata(slug, { source: "remote", revision: 2, savedAt: 100 });
    await publish(undefined);
    await move(16);
  } else localStorage.clear();
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage && key === `studio-os:canvas-v3-sync:${slug}`) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  };
  try {
    await publish(legacy ? original : remote(55));
    if (legacy) equal(loadUnifiedCanvas(slug).items[0]?.x === 16, false, "The first read cannot leave a private copy unbound");
    if (!legacy) await dispatch({ type: "SET_VIEWPORT", pan: { x: 52, y: 0 }, zoom: 0.6 });
    await advance(550);
    equal(current.state.items[0]?.x, legacy ? 16 : 55, "The verified editor keeps its canvas");
    equal(loadUnifiedCanvas(slug).items[0]?.x === (legacy ? 16 : 55), false,
      "No private content in the shared cache without the project binding");
    equal(await closeTab(), !legacy, "Only unsaved edits need an exit warning");
  } finally {
    Storage.prototype.setItem = setItem;
  }
}

async function offlineDraftWithBlockedMarker(priorDraft: boolean, denySession: boolean) {
  const original = { ...remote(), state: loadUnifiedCanvas(slug) };
  if (priorDraft) saveUnifiedCanvas(slug, canvas(7), { touchSyncMeta: false });
  saveCanvasSyncMetadata(slug, {
    revision: 2, source: priorDraft ? "local" : "remote", savedAt: 100,
    contentHash: hashCanvasPersistState(loadUnifiedCanvas(slug)), cloudId: "project",
  });
  await publish(undefined);
  const setItem = Storage.prototype.setItem;
  const syncKey = `studio-os:canvas-v3-sync:${slug}`;
  Storage.prototype.setItem = function (key, value) {
    if ((denySession || this === localStorage) && key === syncKey) {
      throw new DOMException("Full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  };
  try {
    equal(await closeTab(), true, "No new work to lose");
    await move(12);
    await advance(550);
    equal(server.writes.length, 0, "The project is still offline");
    if (!denySession) {
      equal(loadCanvasSyncMetadata(slug)?.source, "local", "A same-tab reload keeps its fallback");
      equal(loadUnifiedCanvas(slug).items[0]?.x, 12, "The same tab can still recover its edit");
    }
    equal(await closeTab(), false, "A session-only marker cannot protect a fresh tab");
    equal(!!findButton("Retry"), true, "Explain that this edit still needs saving");
    await click("Dismiss");
    await act(async () => equal(current.flushLocalDraft?.(), false, "Home asks before losing the draft"));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  await click("Retry");
  equal(await closeTab(), true, "A confirmed shared marker makes it safe to leave");
  await act(async () => root.render(null));
  sessionStorage.clear();
  await publish(original);
  equal(current.state.items[0]?.x, 12, "A fresh tab recovers the edit without sessionStorage");
  await advance(debounce);
  saved(12);
}

// Another tab has removed the copies, but its storage event can arrive
// after this tab's pagehide or a save acknowledgement.
function otherTabSignsOut() {
  clearLocalCanvasCache(slug);
  const marker = crypto.randomUUID();
  localStorage.setItem(SESSION_CLEARED_KEY, marker);
  return () => act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: SESSION_CLEARED_KEY, newValue: marker }));
  });
}

function visitorCache() {
  const state = canvas(75);
  saveUnifiedCanvas(slug, state, { touchSyncMeta: false });
  saveCanvasSyncMetadata(slug, {
    revision: 1, savedAt: now, cloudId: "visitor-project", source: "local", contentHash: hashCanvasPersistState(state),
  });
}

async function openDuringSignOut(cloud: boolean) {
  await publish(remote(40));
  await act(async () => root.render(null));
  const marker = clearUserSessionStorage();
  if (!marker) throw new Error("The first sign-out pass did not clear the session");
  server.signedIn = cloud;
  server.ownerId = "visitor";
  session.token = cloud ? "second" : null;
  server.projectId = cloud ? "visitor-project" : "";
  await publish(cloud ? remote(70, 1) : undefined);
  if (cloud) await move(75);
  else await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "item", x: 75, y: 0 }) });
  await advance(550);
  equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The new visit cached a change");
  const metadata = loadCanvasSyncMetadata(slug);
  equal(metadata?.cloudId, cloud ? "visitor-project" : undefined, "The new visit has the right binding");
  await act(async () => { clearUserSessionStorage(marker); });
  equal(localStorage.getItem(SESSION_CLEARED_KEY), marker, "The late cleanup did not close the new visit");
  equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The new visit kept its change");
  equal(loadCanvasSyncMetadata(slug), metadata, "The new visit kept its binding and revision");
  await move(76);
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  equal(loadUnifiedCanvas(slug).items[0]?.x, 76, "The new visit can still save");
}

/** False when the page asks before closing. */
async function closeTab() {
  let allowed = true;
  await act(async () => { allowed = window.dispatchEvent(new Event("beforeunload", { cancelable: true })); });
  return allowed;
}

/** Move the item in a synced canvas that opened without reaching the cloud, then leave. */
async function editWithoutCloud({ signedIn = true, contentHash = hashCanvasPersistState(loadUnifiedCanvas(slug)) } = {}) {
  saveCanvasSyncMetadata(slug, { revision: 2, source: "remote", savedAt: 100, contentHash, cloudId: "project" });
  // Expiry can interrupt a verified project before the document arrives.
  // A cold visit with a token alone must never get an editor for this cache.
  if (!signedIn) await publish(undefined);
  server.signedIn = signedIn;
  await publish(undefined);
  await move(12);
  await advance(debounce);
  await act(async () => root.render(null));
  equal(loadUnifiedCanvas(slug).items[0].x, 12, "Edit stored in the browser");
  server.signedIn = true;
}

/** The whole editor, as a visit to /canvas mounts it. */
async function openEditor(projectId: string, doc: RemoteCanvasDocument | null | undefined, direction: string | null = null) {
  server.doc = server.published = doc;
  await act(async () => root.render(
    <AppRouterContext value={{} as AppRouterInstance}>
      <CanvasProvider projectId={projectId}>
        <UnifiedCanvasView projectId={projectId} initialFocusDirectionId={direction} />
      </CanvasProvider>
    </AppRouterContext>,
  ));
}

/** What the editor says to a newcomer, or puts in the way of the canvas. */
function covers() {
  const text = document.body.innerText;
  return [
    document.querySelector("dialog, [aria-modal=true]") && "dialog",
    /Drop references or connect a coding agent/.test(text) && "empty",
    /shaped this example site/.test(text) && "starter",
  ].filter(Boolean);
}

/** What the editor says about a canvas it does not have yet. */
function opening() {
  return [...document.querySelectorAll("[role=status]")]
    .map((region) => region.textContent?.match(/Opening your canvas…|taking a while|didn’t open/)?.[0])
    .filter(Boolean);
}

/** Words that make a project look new or empty, in the panels as well. */
function claims() {
  return document.body.textContent?.match(/Untitled|No refs yet|No references yet|0 screens|Drop references or connect/g) ?? [];
}

function withIdeas(count: number) {
  const state = canvas();
  state.items = Array.from({ length: count }, (_, i) => createCodeItem({ id: `idea-${i}`, x: i * 400, y: 0 }));
  state.agentDirections = [{
    id: "dir-1", prompt: "Three takes", status: "options_ready", createdAt: state.updatedAt, updatedAt: state.updatedAt,
    messages: [{
      id: "msg-1", role: "agent", text: "Three ideas", createdAt: state.updatedAt,
      options: ["A", "B", "C"].map((label, i) => ({
        id: `opt-${label}`, label, title: `Idea ${label}`, summary: "One take", artifactItemId: count ? `idea-${i}` : null,
      })),
    }],
  }];
  return { ...remote(), state };
}

const ideasShown = () => document.querySelectorAll("[data-canvas-item-id]").length;

type TagCall = { image: string; signal: AbortSignal; respond: (tag: string, ok?: boolean) => void };
const tagCalls: TagCall[] = [];
const shotUrl = (name: string) => `https://example.invalid/${name}.png`;

/** The canvas's screens with image analysis on, as UnifiedCanvasView mounts it. */
function Analysis() {
  const { state, dispatch } = useCanvas();
  const { isAnalyzing } = useReferenceExtractor(state.items, dispatch);
  return state.items.map((item) => item.kind === "reference" && isAnalyzing(item) && <i key={item.id} data-busy={item.id} />);
}

async function openScreen(projectId: string, name: string) {
  const state = createEmptyCanvas();
  state.items = [{
    kind: "reference", id: "screen", referenceKind: "current-screen", imageUrl: shotUrl(name),
    x: 0, y: 0, width: 720, height: 420, locked: false, zIndex: 1,
  }];
  saveUnifiedCanvas(projectId, state, { touchSyncMeta: false });
  server.doc = server.published = { ...remote(), state };
  await act(async () => root.render(<CanvasProvider projectId={projectId}><Probe /><Analysis /></CanvasProvider>));
}

/** Open a screen named "old" with a tagger that answers only when told to. */
async function withTagger(test: () => Promise<void>) {
  const fetch = window.fetch;
  tagCalls.length = 0;
  window.fetch = (url, init) => new Promise((resolve) => {
    equal(url, "/api/ai/tag", "Only the tagger is called");
    tagCalls.push({
      image: JSON.parse(init!.body as string).imageUrl,
      signal: init!.signal!,
      respond: (tag, ok = true) => resolve({ ok, json: async () => ({ tags: [tag] }) } as Response),
    });
  });
  try {
    await openScreen(slug, "old");
    analysis({ calls: ["old"], tags: undefined, busy: true });
    await test();
  } finally {
    window.fetch = fetch;
  }
}

function analysis(expected: { calls: string[]; tags: string[] | undefined; busy: boolean }) {
  const screen = current.state.items.find((item): item is ReferenceItem => item.id === "screen");
  equal(screen?.extracted?.tags, expected.tags, "Tags on the screen");
  equal(tagCalls.map((call) => call.image), expected.calls.map(shotUrl), "Images sent for analysis");
  equal(!!document.querySelector("[data-busy=screen]"), expected.busy, "Analyzing indicator");
}

function respond(call: number, tag: string, ok?: boolean) {
  return act(async () => tagCalls[call].respond(tag, ok));
}

function resync(name: string): CanvasAction[] {
  return [
    { type: "PUSH_HISTORY", description: "Re-sync from repo" },
    { type: "UPDATE_ITEM", itemId: "screen", changes: { imageUrl: shotUrl(name), extracted: undefined } },
  ];
}

/** The open editor, once its page has loaded. A load that came later would change the state outside act. */
async function editorFrame() {
  const frame = document.querySelector<HTMLIFrameElement>("dialog[open] iframe");
  if (!frame) throw new Error("The screen editor is open");
  const doc = frame.contentDocument;
  if (doc?.URL === "about:blank" || doc?.readyState !== "complete")
    await act(async () => { await new Promise(resolve => frame.addEventListener("load", resolve, { once: true })); });
  return frame;
}

async function returnAfterSignOut(change: "none" | "owner" | "project" | "unverified" | "delayed" | "lookup" | "replaced" | "signed out again") {
  const url = location.href;
  const render = () => act(async () => root.render(
    <ScreenEditorHost canvas={slug}>
      <CanvasProvider projectId={slug}><ScreenEditor projectId="project" /><Probe /></CanvasProvider>
    </ScreenEditorHost>,
  ));
  try {
    const edit = new URLSearchParams({ canvas: slug, projectId: "project", designId: "design" });
    history.replaceState(null, "", "?" + new URLSearchParams({ edit: edit.toString() }));
    server.doc = server.published = remote(40);
    await render();
    const frame = await editorFrame();
    const doc = frame.contentDocument!;
    const hold = (event: Event) => event.preventDefault();
    doc.addEventListener("studio:check-close", hold);
    if (change !== "delayed") doc.addEventListener("studio:lock-draft", hold);
    await otherTabSignsOut()();
    equal(frame.isConnected, true, "The only copy is still open");
    if (change === "delayed") {
      equal(frame.classList.contains("hidden"), true, "An unacknowledged lock hides the draft");
      doc.addEventListener("studio:lock-draft", hold);
      const retry = Array.from(document.querySelectorAll("dialog button")).find(button => button.textContent === "Try again");
      equal(!!retry, true, "A delayed lock can be retried without leaving the tab");
      await act(async () => (retry as HTMLButtonElement).click());
      equal(frame.classList.contains("hidden"), false, "The original frame can show the sign-in question");
      equal(frame.contentDocument === doc, true, "Retry never reloads the document");
    }
    session.token = "renewed";
    if (change === "owner") server.ownerId = "visitor";
    if (change === "project") server.projectId = "replacement";
    server.waitingForProject = change === "lookup" || change === "replaced" || change === "signed out again";
    if (change !== "unverified") doc.addEventListener("studio:check-owner", hold);
    server.doc = server.published = remote(65, 3);
    await render();
    equal(!!document.querySelector("[data-canvas-probe]"), false, "A new token alone cannot resume a closed canvas");
    doc.removeEventListener("studio:check-close", hold);
    await act(async () => {
      history.replaceState(null, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    equal(frame.isConnected, false, "Back closed the protected editor");
    if (server.waitingForProject) {
      equal(!!document.querySelector("[data-canvas-probe]"), false, "Wait for the project lookup");
      equal(opening(), ["Opening your canvas…"], "The editor returned before the project arrived");
      await advance(12_000);
      equal(opening(), ["taking a while"], "The owner can still leave a delayed lookup");
      if (change === "signed out again") await otherTabSignsOut()();
      if (change === "replaced") server.projectId = "replacement";
      server.waitingForProject = false;
      await render();
    }
    const sameProject = change === "none" || change === "delayed" || change === "lookup";
    equal(document.querySelector("[data-canvas-probe]")?.textContent, sameProject ? "65" : undefined,
      "Only the verified original owner can return to the same project, loaded fresh");
    equal(server.writes.length, 0, "Never restore the signed-out canvas over the new one");
  } finally { history.replaceState(null, "", url); }
}

const cases: Record<string, () => Promise<void>> = {
  "image analysis restarts when a re-sync swaps the image": () => withTagger(async () => {
    await dispatch(...resync("new"));
    await respond(0, "old");
    analysis({ calls: ["old", "new"], tags: undefined, busy: true });
    equal(tagCalls[0].signal.aborted, true, "Old image's request cancelled");
    await respond(1, "new");
    analysis({ calls: ["old", "new"], tags: ["new"], busy: false });
    // Same URL, new bytes.
    await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: { contentHash: "v2", extracted: undefined } });
    analysis({ calls: ["old", "new", "new"], tags: undefined, busy: true });
  }),
  "an image swapped in the same update as an answer stays untagged": () => withTagger(async () => {
    await act(async () => {
      resync("new").forEach(current.dispatch);
      tagCalls[0].respond("old");
    });
    analysis({ calls: ["old", "new"], tags: undefined, busy: true });
  }),
  "moving, resizing or annotating a screen keeps its analysis running": () => withTagger(async () => {
    await dispatch({ type: "MOVE_ITEM", itemId: "screen", x: 10, y: 15 });
    await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: { width: 360, height: 210 } });
    await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: { annotation: "Keep" } });
    equal(tagCalls[0].signal.aborted, false, "Request still running");
    analysis({ calls: ["old"], tags: undefined, busy: true });
    await respond(0, "old");
    analysis({ calls: ["old"], tags: ["old"], busy: false });
  }),
  "a failed analysis stops the indicator and is not retried by edits": () => withTagger(async () => {
    await respond(0, "error", false);
    analysis({ calls: ["old"], tags: undefined, busy: false });
    await dispatch({ type: "MOVE_ITEM", itemId: "screen", x: 10, y: 15 });
    analysis({ calls: ["old"], tags: undefined, busy: false });
  }),
  "deleting a screen cancels its analysis and undo starts it again": () => withTagger(async () => {
    await dispatch({ type: "PUSH_HISTORY", description: "Delete" }, { type: "REMOVE_ITEM", itemId: "screen" });
    equal(tagCalls[0].signal.aborted, true, "Deleted screen's request cancelled");
    await respond(0, "old");
    equal(current.state.items, [], "Deleted screen stays gone");
    await dispatch({ type: "UNDO" });
    analysis({ calls: ["old", "old"], tags: undefined, busy: true });
    await respond(1, "again");
    analysis({ calls: ["old", "old"], tags: ["again"], busy: false });
  }),
  "undo past an answer restores the tags without paying for them again": () => withTagger(async () => {
    await dispatch({ type: "PUSH_HISTORY", description: "Move" }, { type: "MOVE_ITEM", itemId: "screen", x: 10, y: 15 });
    await respond(0, "old");
    await dispatch({ type: "UNDO" });
    equal(current.state.items[0].x, 0, "Move undone");
    analysis({ calls: ["old"], tags: ["old"], busy: false });
    await dispatch(...resync("new"));
    await respond(1, "new");
    await dispatch({ type: "UNDO" });
    analysis({ calls: ["old", "new"], tags: ["old"], busy: false });
    await dispatch({ type: "REDO" });
    analysis({ calls: ["old", "new"], tags: ["new"], busy: false });
  }),
  "an answer does not replace tags the screen already has": () => withTagger(async () => {
    await dispatch({ type: "UPDATE_ITEM", itemId: "screen", changes: { extracted: { colors: [], fonts: [], tags: ["mine"] } } });
    await respond(0, "old");
    analysis({ calls: ["old"], tags: ["mine"], busy: false });
  }),
  "switching project mid-analysis leaves the other project's screen alone": () => withTagger(async () => {
    await openScreen("other-project", "other");
    await respond(0, "old");
    analysis({ calls: ["old", "other"], tags: undefined, busy: true });
    equal(tagCalls[0].signal.aborted, true, "Previous project's request cancelled");
    await respond(1, "other");
    analysis({ calls: ["old", "other"], tags: ["other"], busy: false });
  }),
  "a new sign-in token restarts running and failed analyses": () => withTagger(async () => {
    session.token = "second";
    await openScreen(slug, "old");
    equal(tagCalls[0].signal.aborted, true, "Previous session's request cancelled");
    await respond(0, "stale");
    analysis({ calls: ["old", "old"], tags: undefined, busy: true });
    await respond(1, "error", false);
    session.token = "third";
    await openScreen(slug, "old");
    await respond(2, "old");
    analysis({ calls: ["old", "old", "old"], tags: ["old"], busy: false });
  }),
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
    equal(server.writes[0].expectedRevision, 0, "Says it expects no document");
  },
  async "an edit saves over a document this browser cannot read"() {
    await publish({ ...remote(), state: { schemaVersion: 99, items: [] } } as unknown as RemoteCanvasDocument);
    await advance(debounce);
    equal(server.writes.length, 0, "Nothing is sent before an edit");
    await move(10);
    await advance(debounce);
    saved(10);
    equal(server.writes.map((save) => save.expectedRevision), [2], "One save, at the revision it replaces");
  },
  async "upload a newer draft of the same revision"() {
    saveUnifiedCanvas(slug, canvas(7), { touchSyncMeta: false });
    saveCanvasSyncMetadata(slug, { source: "local", revision: 2, savedAt: 150 });
    await publish(remote());
    await advance(debounce);
    saved(7);
    equal(server.writes[0].expectedRevision, 2, "Draft revision");
  },
  async "an edit made while signed out uploads after signing in"() {
    await editWithoutCloud({ signedIn: false });
    await publish(remote());
    await advance(debounce);
    saved(12);
    equal(server.writes[0].expectedRevision, 2, "Draft revision");
  },
  async "an edit made before the cloud answers uploads on the next visit"() {
    await editWithoutCloud();
    await publish(remote());
    await advance(debounce);
    saved(12);
  },
  async "a slow device clock does not discard an edit made without the cloud"() {
    await editWithoutCloud();
    const ahead = now + 60_000;
    await publish({ ...remote(), lastSavedAt: ahead, updatedAt: ahead });
    await advance(debounce);
    saved(12);
  },
  async "an edit on a cache the cloud never confirmed does not replace the cloud copy"() {
    await editWithoutCloud({ contentHash: "another-canvas" });
    await publish(remote(60));
    await advance(debounce);
    equal(current.state.items[0].x, 60, "Cloud copy kept");
    saved();
  },
  async "an offline draft never replaces another project with the same name"() {
    await editWithoutCloud();
    server.projectId = "recreated";
    await publish(remote(60));
    await advance(debounce);
    equal(current.state.items[0].x, 60, "The other project's canvas");
    saved();
  },
  async "an explicit sign-out hides a cloud canvas before the account subscription catches up"() {
    await openEditor(slug, withIdeas(2));
    equal(ideasShown(), 2, "The owner's canvas starts open");
    const notify = otherTabSignsOut();
    await notify();
    equal(ideasShown(), 0, "Sign-out hides the private canvas");
    equal(!!document.querySelector('a[href="/home"]'), true, "The old tab offers a safe exit");
    server.signedIn = false;
    session.token = null;
    await openEditor(slug, undefined);
    await advance(debounce);
    equal(ideasShown(), 0, "The private canvas stays hidden");
    equal(localStorage.getItem(`studio-os:canvas-v3:${slug}`), null, "Sign-out left no browser copy");
  },
  "a new account's direct cloud canvas survives the previous account's late cleanup": () => openDuringSignOut(true),
  "a new guest's direct local canvas survives the previous account's late cleanup": () => openDuringSignOut(false),
  async "pagehide and unmount cannot restore signed-out cloud drafts before the storage event"() {
    await publish(remote(40));
    await move(14);
    otherTabSignsOut();
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => root.render(null));
    equal(localStorage.getItem(`studio-os:canvas-v3:${slug}`) === null, true, "The old tab repopulated the cache");
    equal(loadCanvasSyncMetadata(slug), null, "The old tab repopulated sync metadata");
    equal(server.writes.length, 0, "The old tab sent an edit after sign-out");
  },
  async "a delayed save reply cannot restore signed-out work or send the next edit"() {
    const release = await startHeldSave();
    await move(16);
    otherTabSignsOut();
    await release();
    await advance(debounce);
    equal(localStorage.getItem(`studio-os:canvas-v3:${slug}`) === null, true, "The acknowledgement repopulated the cache");
    equal(server.writes.length, 1, "Only the original save was sent");
  },
  async "a different account cannot see an open canvas while the project lookup changes"() {
    await publish(remote(40));
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "40", "The owner sees their work");
    server.ownerId = "visitor";
    session.token = "second";
    await publish(server.doc);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "Even a stale project lookup must hide the old view");
    server.projectId = "";
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "Losing the lookup cannot turn it into a guest canvas");
  },
  async "a different account's project with the same slug keeps its own draft and revision"() {
    await publish(remote(40));
    await move(14);
    visitorCache();
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(remote(70, 1));
    await advance(debounce);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => root.render(null));
    equal(server.writes.map(write => write.projectId), [], "No part of the old canvas may be saved after account replacement");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The visitor's draft survived");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "visitor-project", "The visitor's cache retained its project");
  },
  async "a sleeping tab's last write respects another project's new cache under the same slug"() {
    await publish(remote(40));
    await move(14);
    visitorCache();
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => root.render(null));
    equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The old tab replaced a different project's cache");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "visitor-project", "The visitor's binding survived");
  },
  async "opening a different project by the same slug never displays or seeds it from the previous account"() {
    await publish(remote(40));
    await act(async () => root.render(null));
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(undefined);
    const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "40";
    await publish(null);
    await advance(debounce);
    const uploaded = server.writes.some(write => write.state.items.some(item => item.x === 40));
    equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "The previous account's item");
  },
  async "an edit before the first cloud read is private to the verified project on a later visit"() {
    localStorage.clear();
    await publish(undefined);
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "private", x: 41, y: 0 }) });
    await advance(550);
    await act(async () => root.render(null));
    equal(loadUnifiedCanvas(slug).items[0]?.x, 41, "The owner's early edit is stored");
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(undefined);
    const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "41";
    await publish(null);
    await advance(debounce);
    const uploaded = server.writes.some(write => write.state.items.some(item => item.x === 41));
    equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "The original edit is private");
  },
  async "reload keeps the edit made after a save whose acknowledgement never arrived"() {
    const release = await reloadDuringSave("move");
    equal(current.state.items[0]?.x, 16, "The editor recovered the newer edit");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 16, "The cache kept the newer edit");
    await advance(debounce);
    saved(10, 16);
    equal(server.writes.map(write => write.expectedRevision), [2, 3], "Each edit replaces only its actual base");
    await release();
    await advance(debounce);
    saved(10, 16);
  },
  async "reload keeps an undo even if the request it undid committed without an acknowledgement"() {
    const release = await reloadDuringSave("undo");
    equal(current.state.items[0]?.x, 0, "The editor recovered Undo");
    await advance(debounce);
    await release();
    saved(10, 0);
    equal(server.writes.map(write => write.expectedRevision), [2, 3], "The undo follows the lost acknowledgement");
  },
  async "the same content at a later revision does not prove which save committed"() {
    const release = await reloadDuringSave("move", 4);
    await advance(debounce);
    await release();
    equal(current.state.items[0]?.x, 10, "A later revision wins");
    equal(server.writes.length, 1, "No unverified draft can replace it");
  },
  async "a clean tab receiving another tab's in-flight save preserves its later draft for reload"() {
    await publish(remote());
    const sent = canvas(10);
    const metadata = otherTabDraft(sent);
    const committed = { ...remote(10, 3), state: sent };
    await publish(committed);
    equal(current.state.items[0]?.x, 10, "The clean editor follows the subscription");
    await advance(debounce);
    await act(async () => root.render(null));
    equal(server.writes.length, 0, "A clean tab never sends another tab's edit");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 16, "The newer shared draft survived");
    equal(loadCanvasSyncMetadata(slug), metadata, "The evidence for the missing acknowledgement survived");
    await publish(committed);
    await advance(debounce);
    saved(16);
    equal(server.writes[0].expectedRevision, 3, "The returning owner saves against the confirmed revision");
  },
  async "a clean tab cannot replace another tab's same-revision draft just by panning or closing"() {
    const prior = remote();
    await publish(prior);
    const metadata = otherTabDraft();
    await dispatch({ type: "SET_VIEWPORT", pan: { x: 52, y: 0 }, zoom: 0.6 });
    await advance(550);
    equal(loadUnifiedCanvas(slug).items[0]?.x, 16, "Panning preserved another tab's edit");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug), metadata, "Pagehide and unmount preserved the draft binding");
    await publish(prior);
    await advance(debounce);
    saved(16);
  },
  "when the second tab also edits, reloading during a save keeps both drafts": () => twoEditingTabs(false),
  "when the first draft cannot be backed up, warn before leaving the new edit": () => twoEditingTabs(true),
  async "an online edit that cannot be cached warns until the cloud saves it"() {
    await publish(remote());
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === `studio-os:canvas-v3:${slug}`) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, name, value);
    };
    try {
      let release!: () => void;
      server.hold = new Promise<void>(resolve => { release = resolve; });
      await move(44);
      await advance(debounce);
      equal(!!findButton("Retry"), true, "Explain that the edit is unsaved");
      equal(await closeTab(), false, "Ask while there is no stored copy");
      await act(async () => equal(current.flushLocalDraft?.(), false, "Ask before in-app navigation"));
      await act(async () => release());
      equal(!!findButton("Retry"), false, "A confirmed cloud save clears the warning");
      equal(await closeTab(), true, "Cloud confirmation makes leaving safe");
      equal(hashCanvasPersistState(server.doc?.state), hashCanvasPersistState(current.state), "The edit reached the cloud");
    } finally {
      Storage.prototype.setItem = setItem;
    }
  },
  async "a competing subscription in a clean tab preserves the other tab's recoverable draft"() {
    await publish(remote());
    otherTabDraft(canvas(10));
    const competitor = remote(22, 3);
    await publish(competitor);
    await act(async () => root.render(null));
    await publish(competitor);
    await advance(debounce);
    equal(current.state.items[0]?.x, 22, "The remote edit wins");
    equal(server.writes.length, 0, "The disputed draft cannot replace the competing edit");
    equal(!!findButton("Download draft"), true, "The owner can still recover the disputed edit");
  },
  "a competing revision stays online and the owner can recover the disputed draft after reload": () => competingDraft(),
  "a full browser keeps the disputed draft available until the owner can download it": () => competingDraft(true),
  async "a canvas without sync metadata waits for project identity before accepting edits"() {
    // A fresh import stores a body without a revision. The project list may be missing too.
    server.waitingForProject = true;
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "Cannot drag an item with no verified owner");
    await advance(15_000);
    equal(opening(), ["taking a while"], "The wait has an explanation and a retry");
    equal(!!findButton("Try again"), true, "The project lookup can be retried");
    equal(loadCanvasSyncMetadata(slug), null, "Waiting never guesses a revision");
    server.waitingForProject = false;
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "0", "Can edit while the document loads");
    await move(41);
    await advance(550);
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "project", "The first drag belongs to the verified project");
    equal(await closeTab(), true, "The draft is safe to leave");
    await act(async () => root.render(null));
    await publish(remote());
    equal(!!findButton("Download draft"), true, "An edit without a confirmed revision is recoverable");
    const backups = JSON.parse(localStorage.getItem(`studio-os:canvas-conflict-backup:${slug}`) ?? "[]");
    equal(backups[0]?.draft.items[0]?.x, 41, "Reload kept the original move");
    equal(server.writes.length, 0, "The disputed edit cannot overwrite the cloud copy");
  },
  async "a freshly imported canvas stays private during sign-in and on a reused slug"() {
    projectCard("project");
    server.signedIn = false;
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "A token alone does not grant access");
    server.signedIn = true;
    server.ownerId = "visitor";
    server.projectId = "visitor-project";
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent === "0", false, "The visitor cannot see the import");
    await publish(null);
    await advance(debounce);
    equal(server.writes.some(write => write.state.items.length > 0), false, "The visitor cannot inherit the import");
  },
  async "a browser-only card remains editable when its lookup stalls after a confirmed miss"() {
    projectCard();
    server.projectId = "";
    await publish(undefined);
    server.waitingForProject = true;
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "0", "Local work opens immediately");
    await move(41);
    await act(async () => root.render(null));
    server.waitingForProject = false;
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "41", "The browser kept the edit");
    equal(server.writes.length, 0, "Local work did not upload");
  },
  async "a signed-in lookup never imports the contents of a browser-only card with the same name"() {
    projectCard();
    server.waitingForProject = true;
    await publish(undefined);
    const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "0";
    server.waitingForProject = false;
    await publish(null);
    await advance(debounce);
    const uploaded = server.writes.some(write => write.state.items.length > 0);
    equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "The browser-only canvas stayed private");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 0, "The browser-only canvas remains available locally");
  },
  async "a new edit on a blank canvas is protected while the project lookup is pending"() {
    localStorage.clear();
    server.waitingForProject = true;
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), true, "A new canvas can still accept input");
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "item", x: 41, y: 0 }) });
    await advance(550);
    equal(await closeTab(), false, "Warn before closing the only copy");
    equal(loadUnifiedCanvas(slug).items.length, 0, "No private edit cached without a project");
    server.waitingForProject = false;
    await publish(undefined);
    equal(await closeTab(), true, "A verified project can keep a draft");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "project", "The draft belongs to this project");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 41, "The new edit survived the lookup");
  },
  "a token arriving before the account cannot expose a browser-only card": () => signInOverLocalCopy(true),
  "a token arriving before the account cannot expose an unlisted local canvas": () => signInOverLocalCopy(false),
  async "an unedited browser visit cannot seed a different project after sign-in"() {
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    await advance(1500);
    equal(current.state.items[0]?.x, 0, "The original browser can read the canvas");
    session.token = "second";
    await publish(undefined);
    server.signedIn = true;
    server.ownerId = "visitor";
    server.projectId = "visitor-project";
    await publish(null);
    await act(async () => root.render(null));
    sessionStorage.clear();
    await publish(null);
    await advance(debounce);
    equal(server.writes.some(write => write.state.items.length > 0), false, "No guest content sent");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 0, "The original canvas is still available");
  },
  "an older reference stays private during sign-in": () => legacyBrowserOnly("references", [{
    id: "item", imageUrl: "https://image.invalid/previous.gif", title: "Previous visitor", source: "url",
    projectId: slug, addedAt: "2025-01-01",
  }], true),
  "an online project cannot inherit an old browser workspace": () => legacyBrowserOnly("compose-workspace", {
    overlays: [{ id: "note", type: "note", text: "Previous visitor", x: 15, y: 30, width: 120, height: 50 }],
  }),
  "a legacy prompt stays private during sign-in": () =>
    legacyBrowserOnly("canvas-session", { componentPrompt: "Previous visitor" }, true),
  "an online project cannot inherit an unlisted project prompt": () =>
    legacyBrowserOnly("project-state", { canvas: { componentPrompt: "Previous visitor" } }),
  "a rejected shared guest marker cannot expose an unlisted canvas on a fresh visit": () => unlistedCopyAtQuota("marker"),
  "a rejected guest marker cannot erase the only copy of a migrated prompt": () => migratedAtQuota(false),
  "a rejected guest marker keeps both the migrated prompt and the new local edit": () => migratedAtQuota(true),
  "a full browser protects an unlisted canvas even after more space becomes available": () => unlistedCopyAtQuota("growth"),
  "a fresh visit keeps an unlisted canvas private when all writes are denied": () => unlistedCopyAtQuota("all"),
  "an unlisted canvas stays private if writes resume before the first tab closes": () => unlistedCopyAtQuota("recover"),
  "an already signed-in account cannot claim an unwritable unlisted canvas": () => unlistedCopyAtQuota("all", true),
  async "an unlisted local save with a revision but no project stays private when writes are blocked"() {
    saveUnifiedCanvas(slug, canvas());
    equal(loadCanvasSyncMetadata(slug)?.source, "local", "This browser saved an unbound local revision");
    await unlistedCopyAtQuota("all", true);
  },
  async "an unlisted copy with an old remote revision cannot seed another project when storage is denied"() {
    saveCanvasSyncMetadata(slug, { source: "remote", revision: 2, savedAt: 100 });
    await unlistedCopyAtQuota("all", true);
  },
  async "an edit on a blank canvas cannot be considered saved on a token alone"() {
    localStorage.clear();
    server.signedIn = false;
    await publish(undefined);
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "item", x: 41, y: 0 }) });
    await advance(550);
    equal(await closeTab(), false, "The browser must protect this edit until the account is known");
    equal(loadUnifiedCanvas(slug).items.length, 0, "Nothing private was written without an owner");
    server.signedIn = true;
    server.waitingForProject = true;
    await publish(undefined);
    equal(await closeTab(), false, "An account alone cannot identify the project");
    server.waitingForProject = false;
    await publish(undefined);
    equal(await closeTab(), true, "The checked project can protect the edit");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "project", "The draft belongs to this project");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 41, "The edit survived sign-in");
  },
  async "an early edit on a legacy unbound cache is private to the verified project"() {
    saveCanvasSyncMetadata(slug, { source: "remote", revision: 2, savedAt: 100 });
    await publish(undefined);
    await move(41);
    await act(async () => root.render(null));
    equal(loadUnifiedCanvas(slug).items[0]?.x, 41, "The owner's edit survived");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "project", "The edit has an owner");
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent === "41", false, "The visitor cannot see the edit");
  },
  async "a new edit on a blank browser canvas never inherits a missing cloud project's identity"() {
    localStorage.clear();
    await publish(null);
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "project", "The empty online copy was cached");
    server.projectId = "";
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "guest", x: 51, y: 0 }) });
    await advance(550);
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "51", "An account refresh leaves the guest canvas open");
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug)?.cloudId, undefined, "The guest edit has no online binding");
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "51", "The guest can recover the edit");
  },
  "signing in cannot seed a visitor's new online project from a guest edit": () => guestBecomesVisitor(null),
  "signing in cannot merge a guest edit into the visitor's existing project": () => guestBecomesVisitor(remote(22)),
  "a later sign-in cannot seed the visitor's project from a closed guest tab": () => guestBecomesVisitor(null, true),
  "a sign-in token arriving before the account hides the guest edit": () => guestDuringSignIn(false),
  "a visitor's account refresh cannot reopen the previous guest's draft": () => guestDuringSignIn(true),
  "a rejected guest marker cannot expose a draft to a later account": () => blockedDraftBinding(true),
  "a rejected project binding cannot expose an early edit to a later account": () => blockedDraftBinding(false),
  "a stale tab's higher revision cannot claim another account's shared draft": () => staleTabBinding(false),
  "a stale tab's higher revision cannot claim a shared guest draft": () => staleTabBinding(true),
  "panning a clean online canvas cannot leave it unbound when metadata is blocked": () => blockedBindingDuringLoad(false),
  "the first cloud read cannot leave a legacy edit unbound when metadata is blocked": () => blockedBindingDuringLoad(true),
  async "an acknowledgement cannot cache a newer private edit without shared ownership metadata"() {
    localStorage.clear();
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === `studio-os:canvas-v3-sync:${slug}`) {
        throw new DOMException("Full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
    try {
      const release = await startHeldSave();
      await move(16);
      await release();
      equal(server.writes.length, 1, "The later edit has yet to reach the cloud");
      equal(loadUnifiedCanvas(slug).items.length, 0, "Other tabs have no unbound copy");
      equal(await closeTab(), false, "The original tab still protects the unsent edit");
    } finally {
      Storage.prototype.setItem = setItem;
    }
  },
  async "an unrelated guest draft cannot close a verified visitor's canvas during temporary expiry"() {
    localStorage.clear();
    server.signedIn = false;
    session.token = null;
    server.projectId = "";
    await publish(undefined);
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "guest", x: 51, y: 0 }) });
    await act(async () => root.render(null));
    server.signedIn = true;
    session.token = "second";
    server.ownerId = "visitor";
    server.projectId = "visitor-project";
    const original = remote(22);
    await publish(original);
    equal(current.state.items[0]?.x, 22, "The visitor starts with the online canvas");
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    await move(33);
    server.signedIn = true;
    session.token = "renewed";
    await publish(original);
    await advance(debounce);
    equal(document.querySelector("[data-canvas-probe]")?.textContent, "33", "The visitor kept their edit");
    equal(server.writes.map(write => write.state.items[0]?.x), [33], "Only the visitor's work was sent");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 51, "The guest draft remained private");
  },
  async "a verified visitor's early edit survives expiry on a reused slug"() {
    await publish(remote(40));
    await act(async () => root.render(null));
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "visitor-project";
    await publish(undefined);
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "visitor", x: 51, y: 0 }) });
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "visitor-project", "The new edit has the visitor's binding");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 51, "The visitor's draft survived expiry");
    server.signedIn = true;
    session.token = "renewed";
    await publish(null);
    await advance(debounce);
    saved(51);
    equal(server.writes[0].projectId, "visitor-project", "Only the new project receives the visitor's edit");
  },
  async "a missing lookup in another account cannot turn the previous cloud canvas into a guest canvas"() {
    await publish(remote(40));
    await act(async () => root.render(null));
    server.ownerId = "visitor";
    session.token = "second";
    server.projectId = "";
    await publish(undefined);
    equal(document.querySelector("[data-canvas-probe]")?.textContent === "40", false, "The previous account's cache was visible");
  },
  async "a cloud card alone cannot block a blank visit or claim a new edit"() {
    localStorage.clear();
    projectCard("first");
    server.projectId = "";
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), true, "No private content to unlock");
    equal(current.state.items.length, 0, "A fresh local canvas");
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "local", x: 51, y: 0 }) });
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug)?.guest, true, "A separate browser copy");
    server.projectId = "first";
    await publish(null);
    await advance(debounce);
    equal(server.writes.some(write => write.state.items.length > 0), false, "An old card cannot send the new edit");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 51, "The local edit survived");
  },
  async "a cloud card with older references still needs its own account"() {
    localStorage.clear();
    projectCard("first");
    localStorage.setItem(`studio-os:canvas-session:${slug}`, JSON.stringify({ componentPrompt: "Previous visitor" }));
    server.projectId = "";
    await publish(undefined);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "A missing lookup cannot open private data");
    equal(loadUnifiedCanvas(slug).prompt.value, "Previous visitor", "Previous content is preserved");
  },
  async "work started signed out stays open in this browser after signing in"() {
    server.signedIn = false;
    server.projectId = "";
    session.token = null;
    await publish(undefined);
    await move(77);
    await advance(debounce);
    await act(async () => root.render(null));
    equal(loadCanvasSyncMetadata(slug)?.guest, true, "The edit belongs to this browser");
    server.signedIn = true;
    session.token = "first";
    await publish(null);
    await advance(1500);
    equal(current.projectUnavailable, false, "Never call this browser's own canvas missing");
    equal(current.state.items[0]?.x, 77, "The edit is still on the canvas");
    await move(88);
    await advance(debounce);
    equal(loadUnifiedCanvas(slug).items[0]?.x, 88, "A later edit is kept in this browser");
    equal(server.writes.length, 0, "Signing in uploads nothing");
  },
  async "an unavailable project link offers a way back instead of an editable blank page"() {
    localStorage.clear();
    projectCard("first");
    server.projectId = "";
    await act(async () => root.render(
      <AppRouterContext value={{} as AppRouterInstance}>
        <UnifiedCanvasPage projectId={slug} />
      </AppRouterContext>,
    ));
    await advance(1500);
    equal(document.querySelector('main[role="alert"] a[href="/home"]')?.textContent,
      "View my projects", "Offer the current account’s projects");
    equal(document.body.innerText.includes("This project isn’t available"), true, "Explain the missing project");
    equal(!!findButton("Add images"), false, "Never invite edits to a missing online project");
    await act(async () => root.render(null));
    equal(localStorage.getItem(`studio-os:canvas-v3:${slug}`), null, "A stale link cannot create a new empty cache");
  },
  async "the way into the editor never covers why its canvas can't open"() {
    const edit = new URLSearchParams({ canvas: slug, projectId: "another", route: "/" }).toString();
    const arrive = () => act(async () => root.render(
      <AppRouterContext value={{} as AppRouterInstance}>
        <UnifiedCanvasPage projectId={slug} cloudEnabled editorEnabled edit={edit} />
      </AppRouterContext>,
    ));
    const shown = () => [...document.querySelectorAll("main:not([inert] *)")].map(it => it.querySelector("h1")?.textContent ?? it.textContent);
    await publish(remote(40));
    await act(async () => root.render(null));
    server.signedIn = false;
    session.token = null;
    await arrive();
    await advance(1500);
    equal(shown(), ["This canvas is private"], "Signed out");
    await act(async () => root.render(null));
    localStorage.clear();
    projectCard("first");
    server.signedIn = true;
    session.token = "first";
    server.projectId = "";
    await arrive();
    await advance(1500);
    equal(shown(), ["This project isn’t available"], "Not in this account");
  },
  async "a token alone cannot expose a cached canvas, and its owner can return to an offline edit"() {
    await editWithoutCloud();
    server.signedIn = false;
    await publish(undefined);
    await advance(15_000);
    equal(!!document.querySelector("[data-canvas-probe]"), false, "The token does not establish who is here");
    equal(server.writes.length, 0, "Nothing sent before verification");
    equal(loadUnifiedCanvas(slug).items[0].x, 12, "Waiting left the original draft intact");
    server.signedIn = true;
    session.token = "renewed";
    await publish(remote());
    equal(current.state.items[0].x, 12, "The owner recovered the draft");
    await advance(debounce);
    saved(12);
    await move(16);
    await advance(debounce);
    saved(12, 16);
    equal(server.writes.map(write => write.expectedRevision), [2, 3], "Recovered draft and next edit use the right revisions");
  },
  async "a stale lookup cannot read another project's new cache or send its content to the previous account"() {
    await publish(remote(40));
    await act(async () => root.render(null));
    server.waitingForProject = true;
    await publish(undefined);
    visitorCache();
    server.waitingForProject = false;
    await publish(undefined);
    const displayed = document.querySelector("[data-canvas-probe]")?.textContent === "75";
    await publish(null);
    await advance(debounce);
    await act(async () => root.render(null));
    const uploaded = server.writes.some(write => write.state.items.some(item => item.x === 75));
    equal({ displayed, uploaded }, { displayed: false, uploaded: false }, "The new owner's private item");
    equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The new owner's draft survived the stale lookup");
    equal(loadCanvasSyncMetadata(slug)?.cloudId, "visitor-project", "The binding survived the stale lookup");
  },
  async "a stalled project lookup offers a way out without displaying or sending a private copy"() {
    await publish(remote(40));
    await act(async () => root.render(null));
    server.waitingForProject = true;
    await publish(undefined);
    equal(opening(), ["Opening your canvas…"], "Opening with a cached project");
    await advance(15_000);
    equal(opening(), ["taking a while"], "The wait ends with an explanation");
    equal(!!document.querySelector('a[href="/home"]'), true, "The visitor can get back to their own projects");
    equal(!!document.querySelector("[data-canvas-probe]"), false, "No private content while waiting");
    server.waitingForProject = false;
    server.projectId = "visitor-project";
    await publish(null);
    await advance(debounce);
    equal(server.writes.some(write => write.state.items.some(item => item.x === 40)), false, "Never seed the new project from the old copy");
  },
  "after recovering a locked edit Back reopens the original canvas": () => returnAfterSignOut("none"),
  "a delayed editor lock can be retried without losing the only copy": () => returnAfterSignOut("delayed"),
  "return from the recovered editor waits for the project lookup": () => returnAfterSignOut("lookup"),
  "a late lookup of a replacement project cannot resume a closed canvas": () => returnAfterSignOut("replaced"),
  "a second sign-out cancels a return while waiting for the project": () => returnAfterSignOut("signed out again"),
  "after sign-out Back waits for the editor to verify its owner": () => returnAfterSignOut("unverified"),
  "after sign-out Back never opens a replacement project with the same slug": () => returnAfterSignOut("project"),
  "after sign-out Back never opens a new owner's canvas": () => returnAfterSignOut("owner"),
  async "closing the signed-out canvas protects an embedded edit with no backup"() {
    const url = location.href;
    try {
      const edit = new URLSearchParams({ canvas: slug, projectId: "project", designId: "design" });
      history.replaceState(null, "", "?" + new URLSearchParams({ edit: edit.toString() }));
      server.doc = server.published = remote(40);
      await act(async () => root.render(
        <ScreenEditorHost canvas={slug}>
          <CanvasProvider projectId={slug}><ScreenEditor projectId="project" /><Probe /></CanvasProvider>
        </ScreenEditorHost>,
      ));
      const frame = await editorFrame();
      // The fixture only serves a blank document. Stand in for the Workshop's
      // unsaved-work guard and the sign-in lock that keeps its contents private.
      const page = frame.contentDocument!;
      let locked = false;
      page.addEventListener("studio:check-close", event => event.preventDefault());
      page.addEventListener("studio:lock-draft", event => {
        event.preventDefault();
        locked = true;
      });
      const notify = otherTabSignsOut();
      await notify();
      equal(!!document.querySelector("[data-canvas-probe]"), false, "The old canvas was removed");
      equal(frame.isConnected && frame.contentDocument === page, true, "The only copy is still in the original frame");
      equal(locked, true, "The editor requires a new owner check");
      equal(server.writes.length, 0, "Sign-out cannot send a canvas change");
    } finally { history.replaceState(null, "", url); }
  },
  async "sign-out cancels an offline retry and leaves the owner's hosted recovery journal alone"() {
    const url = location.href;
    const controller = new AbortController();
    try {
      // The iframe receives an empty, intercepted fixture page. Use its real
      // account-scoped draft API here, with a local document and no project code.
      const edit = new URLSearchParams({ canvas: slug, projectId: "project", designId: "design" });
      history.replaceState(null, "", "?" + new URLSearchParams({ edit: edit.toString() }));
      server.doc = server.published = remote(40);
      await act(async () => root.render(
        <ScreenEditorHost canvas={slug}>
          <CanvasProvider projectId={slug}><ScreenEditor projectId="project" /><Probe /></CanvasProvider>
        </ScreenEditorHost>,
      ));
      await editorFrame();
      const doc = newDoc({
        repo: null, commit: "a", root: "", entry: { file: "page.tsx", name: "Page" }, files: {}, look: NO_LOOK,
      }, { title: { name: "Title", tag: "h1", file: "page.tsx", line: 1, parent: null, words: true } });
      const draft = (owner: string) => ownerDraft(owner, "project", "design", () => {});
      const owner = draft("user");
      await owner.reserve(controller.signal);
      owner.save(doc, { ...doc, variants: [{ ...doc.variants[0], edits: { title: { style: {}, text: "private change" } } }] }, 1);
      server.failure = "offline";
      await move(16);
      await advance(debounce);
      equal(server.writes.length, 1, "Save failed offline");
      await act(async () => { clearUserSessionStorage(); });
      equal(!!document.querySelector("dialog, iframe"), false, "Sign-out closes the overlay");
      controller.abort();
      visitorCache();
      await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      await act(async () => root.render(null));
      await advance(90_000);
      equal(server.writes.length, 1, "No retry on unmount or later");
      equal(loadUnifiedCanvas(slug).items[0]?.x, 75, "The new owner's cache survived");
      const journal = Object.keys(localStorage).find(key => key.startsWith('studio:unsaved:["user","project","design"]:'));
      equal(!!journal && localStorage.getItem(journal)?.includes("private change"), true, "Hosted recovery journal");
      equal(sessionStorage.getItem('studio:pending:["user","project","design"]')?.includes("private change"), true, "Pending hosted change");
      equal(draft("visitor").restore(doc).variants[0].edits.title, undefined, "The visitor cannot restore the change");
      equal(draft("user").restore(doc).variants[0].edits.title?.text, "private change", "The owner can restore the change");
    } finally {
      controller.abort();
      history.replaceState(null, "", url);
    }
  },
  async "an expired session without a sign-out marker keeps the owner's unsaved changes"() {
    await publish(remote(40));
    await move(14);
    server.failure = "offline";
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    await advance(600);
    equal(loadUnifiedCanvas(slug).items[0].x, 14, "The local draft survived the temporary expiry");
    server.failure = "";
    server.signedIn = true;
    session.token = "renewed";
    await publish(remote(40));
    await advance(debounce);
    equal(current.state.items[0].x, 14, "The owner returned to the edit");
    equal(server.writes.at(-1)?.state.items[0].x, 14, "The owner's edit reached the cloud");
  },
  async "closing the tab straight after an offline edit marks it for upload"() {
    saveCanvasSyncMetadata(slug, {
      revision: 2, source: "remote", savedAt: 100, contentHash: hashCanvasPersistState(loadUnifiedCanvas(slug)), cloudId: "project",
    });
    await publish(undefined);
    await move(12);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    equal(loadCanvasSyncMetadata(slug)?.source, "local", "Marked on pagehide");
  },
  "a session-only offline draft marker cannot make a bound edit safe to close": () => offlineDraftWithBlockedMarker(false, false),
  "a previous shared draft marker cannot certify a different offline edit": () => offlineDraftWithBlockedMarker(true, false),
  "a body without a new marker in either storage area is unsaved": () => offlineDraftWithBlockedMarker(false, true),
  async "a same-tab reload keeps protecting the offline edit until another tab can recover it"() {
    const original = { ...remote(), state: loadUnifiedCanvas(slug) };
    saveCanvasSyncMetadata(slug, {
      revision: 2, source: "remote", savedAt: 100, contentHash: hashCanvasPersistState(original.state), cloudId: "project",
    });
    const draft = canvas(12);
    saveUnifiedCanvas(slug, draft, { touchSyncMeta: false });
    const syncKey = `studio-os:canvas-v3-sync:${slug}`;
    sessionStorage.setItem(syncKey, JSON.stringify({
      revision: 2, source: "local", savedAt: 200, contentHash: hashCanvasPersistState(draft), cloudId: "project",
    }));
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === syncKey) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
    try {
      await publish(undefined);
      await advance(550);
      equal(current.state.items[0]?.x, 12, "Reload kept the draft");
      equal(await closeTab(), false, "The session is still the only way to recover it");
      equal(!!findButton("Retry"), true, "The restored edit offers a retry");
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await click("Retry");
    equal(await closeTab(), true, "Shared storage is available now");
    await act(async () => root.render(null));
    sessionStorage.clear();
    await publish(original);
    await advance(debounce);
    saved(12);
  },
  async "an acknowledgement stored only in this tab cannot certify the later edit for a fresh visit"() {
    const release = await startHeldSave();
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === `studio-os:canvas-v3-sync:${slug}`) {
        throw new DOMException("Full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
    try {
      await move(16);
      await release();
      equal(loadCanvasSyncMetadata(slug)?.revision, 3, "The same tab can still reload its edit");
      equal(!!findButton("Retry"), true, "Warn that the later edit is missing a shared marker");
      server.failure = "offline";
      equal(await closeTab(), false, "The older acknowledgement does not cover the new edit");
    } finally {
      Storage.prototype.setItem = setItem;
    }
    server.failure = "";
    await click("Retry");
    equal(await closeTab(), true, "Safe after a confirmed save");
  },
  async "an early edit does not stop the cache following a recreated cloud canvas"() {
    saveCanvasSyncMetadata(slug, {
      revision: 5, source: "remote", savedAt: 100, contentHash: hashCanvasPersistState(loadUnifiedCanvas(slug)), cloudId: "project",
    });
    await publish(undefined);
    await move(12);
    await advance(550);
    await publish(remote(0, 1));
    await advance(debounce);
    saved(12);
  },
  async "a draft survives another tab clearing the cache"() {
    await publish(remote());
    clearLocalCanvasCache(slug);
    server.failure = "offline";
    await move(12);
    await advance(550);
    equal(loadCanvasSyncMetadata(slug)?.revision, 2, "Draft keeps the revision it started from");
    await act(async () => root.render(null));
    server.failure = "";
    server.writes = [];
    await publish(remote());
    await advance(debounce);
    saved(12);
  },
  async "an undone edit leaves the cache ready for the next offline visit"() {
    await publish(remote());
    await move(10);
    await advance(550);
    await dispatch({ type: "UNDO" });
    await advance(debounce);
    equal(server.writes.length, 0, "Nothing to send");
    await act(async () => root.render(null));
    await publish(undefined);
    await move(12);
    await advance(debounce);
    await act(async () => root.render(null));
    await publish(remote());
    await advance(debounce);
    saved(12);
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
  async "a browser-only edit that cannot be stored warns, asks before leaving and can be retried"() {
    server.signedIn = false;
    session.token = null;
    await publish(undefined);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === `studio-os:canvas-v3:${slug}`) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
    try {
      await advance(debounce);
      equal(!!findButton("Retry"), false, "Opening a canvas does not warn");
      equal(await closeTab(), true, "Nothing to lose yet");
      await move(12);
      equal(await closeTab(), false, "Asks before the first failed edit is lost");
      equal(!!findButton("Retry"), true, "Failed edit offers Retry");
      equal(loadUnifiedCanvas(slug).items[0].x, 0, "The last saved canvas survives");
      await click("Dismiss");
      await dispatch({ type: "SET_VIEWPORT", pan: { x: 50, y: 0 }, zoom: 1 });
      await advance(debounce);
      equal(!!findButton("Retry"), false, "Panning does not reopen a dismissed warning");
      await move(22);
      await advance(debounce);
      equal(!!findButton("Retry"), true, "A new edit warns again");
      await act(async () => equal(current.flushLocalDraft?.(), false, "In-app navigation can tell the edit is unsaved"));
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await click("Retry");
    equal(!!findButton("Retry"), false, "Saving clears the warning");
    equal(loadUnifiedCanvas(slug).items[0].x, 22, "Latest edit stored");
    equal(await closeTab(), true, "Free to leave once stored");
    equal(server.writes.length, 0, "Nothing sent to the cloud");
  },
  async "work already in the cloud can be left after the session ends"() {
    await publish(remote());
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === `studio-os:canvas-v3:${slug}`) throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
    try {
      await move(12);
      await advance(debounce);
      equal(server.doc?.revision, 3, "Saved to the cloud");
      server.signedIn = false;
      await publish(server.doc);
      equal(await closeTab(), true, "Nothing to lose");
      await advance(debounce);
      equal(!!findButton("Retry"), false, "No false warning");
    } finally {
      Storage.prototype.setItem = setItem;
    }
  },
  async "a first visit shows the saved ideas with nothing on top"() {
    for (const [ideas, link] of [[3, "dir-1"], [3, null], [0, "dir-1"]] as const) {
      localStorage.clear();
      await openEditor(slug, undefined, link);
      equal(covers(), [], "Nothing while the saved canvas loads");
      await openEditor(slug, withIdeas(ideas), link);
      equal(covers(), [], `Nothing over ${ideas} ideas opened with ${link ?? "no link"}`);
      equal(ideasShown(), ideas, "Ideas on the canvas");
      await act(async () => root.render(null));
    }
  },
  async "an empty canvas says so once the saved one has loaded"() {
    localStorage.clear();
    await openEditor(slug, undefined);
    equal(covers(), [], "Not while it could still have screens");
    await openEditor(slug, null);
    equal(covers(), ["empty"], "Nothing was ever saved to the cloud");
    await act(async () => root.render(null));
    server.projectId = "";
    await openEditor(slug, undefined);
    equal(covers(), ["empty"], "A project that is only in this browser");
    await act(async () => root.render(null));
    server.signedIn = false;
    await openEditor(slug, undefined);
    equal(covers(), [], "Not while an expired sign-in refreshes and the server knows nobody");
    session.token = null;
    await openEditor(slug, undefined);
    equal(covers(), ["empty"], "Signed out");
  },
  async "a slow saved canvas says it is opening and never looks empty"() {
    for (const link of ["dir-1", null]) {
      localStorage.clear();
      await openEditor(slug, undefined, link);
      equal(!!document.querySelector("[role=status][class*=top-]"), true, "The live region is there before it speaks");
      await advance(900);
      equal(opening(), [], "A short wait says nothing");
      equal(claims(), [], "Nor that the project is empty");
      await advance(100);
      equal(opening(), ["Opening your canvas…"], "Then one line");
      await click("Toggle Inspector (I)");
      await click("Toggle Layers (L)");
      await click("Sources");
      equal(!!findButton("Add images"), true, "The references panel is open");
      equal(claims(), [], "The panels do not call it empty");
      equal(!!findButton("Try again"), false, "Nothing to press yet");
      await advance(14_000);
      equal(opening(), ["taking a while"], "15 seconds in");
      equal([claims(), covers()], [[], []], "Still not empty, and nothing over the canvas");
      equal(!!findButton("Try again"), true, "A way to ask again");
      await openEditor(slug, withIdeas(3), link);
      equal([opening(), covers(), ideasShown()], [[], [], 3], `The ideas, opened with ${link ?? "no link"}`);
      await advance(20_000);
      equal(opening(), [], "And the line stays away");
      equal(server.writes.length, 0, "Opening saves nothing");
      await act(async () => root.render(null));
    }
  },
  async "a canvas that opens quickly never shows that it is opening"() {
    for (const [doc, cover] of [[withIdeas(3), []], [null, ["empty"]]] as const) {
      localStorage.clear();
      await openEditor(slug, undefined);
      await advance(600);
      equal(opening(), [], "While it opens");
      await openEditor(slug, doc);
      equal([opening(), covers()], [[], cover], "Opened");
      await advance(20_000);
      equal(opening(), [], "Later");
      await act(async () => root.render(null));
      server.writes = [];
    }
  },
  async "a slow new project becomes an empty canvas saved at revision 0"() {
    localStorage.clear();
    await openEditor(slug, undefined);
    await advance(15_000);
    equal([claims(), server.writes.length], [[], 0], "Not called empty, and nothing saved over what may be there");
    await openEditor(slug, null);
    equal([opening(), covers()], [[], ["empty"]], "Confirmed empty");
    equal(server.writes.map((save) => save.expectedRevision), [0], "Only a canvas that does not exist can be created");
  },
  async "a slow sign-in says the canvas is opening until the answer is known"() {
    localStorage.clear();
    server.signedIn = false; // The sign-in is still here while the server knows nobody.
    await openEditor(slug, undefined);
    await advance(5_000);
    equal([opening(), claims()], [["Opening your canvas…"], []], "While the sign-in refreshes");
    server.signedIn = true;
    await openEditor(slug, undefined);
    equal([opening(), claims()], [["Opening your canvas…"], []], "Signed in, the canvas is still on its way");
    await openEditor(slug, withIdeas(3));
    equal([opening(), ideasShown(), server.writes.length], [[], 3, 0], "The ideas");
    await act(async () => root.render(null));
    localStorage.clear();
    server.signedIn = false;
    await openEditor(slug, undefined);
    await advance(5_000);
    session.token = null;
    await openEditor(slug, undefined);
    equal([opening(), covers()], [[], ["empty"]], "Signed out after all");
  },
  async "work already in this browser shows at once, without the line"() {
    await openEditor(slug, undefined);
    await advance(15_000);
    equal([opening(), covers(), ideasShown()], [[], [], 1], "The draft while the cloud is slow");
    await openEditor(slug, withIdeas(3));
    equal([opening(), ideasShown()], [[], 3], "The saved canvas");
  },
  async "asking again after a long wait opens the canvas and keeps what was added meanwhile"() {
    localStorage.clear();
    let nudges = 0;
    const nudge = () => { nudges += 1; };
    window.addEventListener("online", nudge);
    server.readProblem = "no answer";
    const mount = () => act(async () => root.render(
      <AppRouterContext value={{} as AppRouterInstance}>
        <CanvasProvider projectId={slug}><Probe /><UnifiedCanvasView projectId={slug} /></CanvasProvider>
      </AppRouterContext>,
    ));
    server.doc = server.published = withIdeas(3);
    await mount();
    await dispatch({ type: "ADD_ITEM", item: createCodeItem({ id: "mine", x: 0, y: 900 }) });
    await advance(1_000);
    equal(opening(), ["Opening your canvas…"], "Adding something does not mean the saved canvas is here");
    await advance(14_000);
    equal(server.writes.length, 0, "Nothing is sent before the saved canvas has been read");
    await click("Try again");
    equal(opening(), ["Opening your canvas…"], "Asking");
    equal(nudges, 1, "A dropped connection tries now");
    await advance(9_000);
    equal(opening(), ["Opening your canvas…"], "The wait starts over");
    await advance(1_000);
    equal(opening(), ["taking a while"], "Still nothing");
    server.readProblem = "";
    await click("Try again");
    window.removeEventListener("online", nudge);
    equal([opening(), covers()], [[], []], "Opened");
    equal(current.state.items.map(({ id }) => id).sort(), ["idea-0", "idea-1", "idea-2", "mine"], "Both survive");
    await advance(debounce);
    equal(server.writes.map((save) => save.expectedRevision), [2], "Saved on top of the revision that was read");
  },
  async "a canvas that fails to open can be asked for again and is never replaced"() {
    for (const inBrowser of [false, true]) {
      localStorage.clear();
      if (inBrowser) saveUnifiedCanvas(slug, canvas(), { touchSyncMeta: false });
      server.writes = [];
      server.readProblem = "error";
      await openEditor(slug, withIdeas(3));
      equal(opening(), ["didn’t open"], "Says so at once");
      equal(covers(), [], "Without covering the canvas or calling it empty");
      if (!inBrowser) equal(claims(), [], "Nothing says it is empty");
      await advance(60_000);
      window.dispatchEvent(new Event("pagehide"));
      equal(server.writes.length, 0, "A failed read never counts as no stored canvas");
      await click("Try again");
      equal([opening(), !!findButton("Try again")], [["didn’t open"], true], "It failed again");
      // Asked again, and this time nothing comes back for a while.
      server.readProblem = "no answer";
      findButton("Try again")!.focus();
      await click("Try again");
      equal(opening(), ["Opening your canvas…"], "Says that it is asking");
      equal(document.activeElement?.textContent, "Try again", "The keyboard keeps its place");
      await advance(10_000);
      equal(opening(), ["taking a while"], "And offers another try");
      server.readProblem = "";
      await click("Try again");
      equal([opening(), covers(), ideasShown()], [[], [], 3], "Opened");
      await advance(debounce);
      equal([server.writes.length, server.doc?.revision], [0, 2], "The stored canvas is untouched");
      await act(async () => root.render(null));
    }
  },
  async "the starter canvas explains itself until dismissed, even in a full or blocked browser"() {
    server.signedIn = false;
    session.token = null;
    const { setItem } = Storage.prototype;
    const storage = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    const breakages = {
      none() {},
      full() { Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); }; },
      // With site data turned off, even reading `window.localStorage` throws.
      blocked() {
        Object.defineProperty(window, "localStorage", {
          configurable: true, get() { throw new DOMException("Blocked", "SecurityError"); },
        });
      },
    };
    for (const [name, breakStorage] of Object.entries(breakages)) {
      localStorage.clear();
      breakStorage();
      try {
        await openEditor(STARTER_CANVAS_PROJECT_ID, undefined);
        equal(covers(), ["starter"], `One line and no dialog, storage problem: ${name}`);
        equal(!!document.querySelector("[data-canvas-item-id=starter-desktop-proof]"), true, "The example is there");
        await click("Dismiss");
        equal(covers(), [], `Dismissed, storage problem: ${name}`);
        await act(async () => root.render(null));
        if (name !== "none") continue;
        await openEditor(STARTER_CANVAS_PROJECT_ID, undefined);
        equal(covers(), [], "The next visit remembers");
        equal(!!document.querySelector("[data-canvas-item-id=starter-desktop-proof]"), true, "The example reopens signed out");
        await act(async () => root.render(null));
      } finally {
        Storage.prototype.setItem = setItem;
        Object.defineProperty(window, "localStorage", storage);
      }
    }
    localStorage.clear();
    saveUnifiedCanvas(slug, canvas(), { touchSyncMeta: false });
    await openEditor(slug, undefined);
    equal(covers(), [], "Another canvas with something on it does not show the line");
  },
  async "Home says when a full browser could not save the starter canvas"() {
    server.signedIn = false;
    localStorage.clear();
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
    const visited: string[] = [];
    const router = { push: (url: string) => { visited.push(url); } } as AppRouterInstance;
    try {
      await act(async () => root.render(
        <AppRouterContext value={router}><NewProjectModalProvider><HomeClient /></NewProjectModalProvider></AppRouterContext>,
      ));
      await click("Open starter canvas");
      equal(document.body.innerText.includes(LOCAL_PROJECT_SAVE_ERROR), true, "Says it was not saved");
      equal(visited, [], "Stays on Home");
    } finally {
      Storage.prototype.setItem = setItem;
    }
    await click("Open starter canvas");
    equal(visited, [`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`], "Opens once there is room");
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
    server.failure = "";
    server.readProblem = "";
    server.signedIn = true;
    server.ownerId = "user";
    server.waitingForProject = false;
    session.token = "first";
    server.projectId = "project";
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
