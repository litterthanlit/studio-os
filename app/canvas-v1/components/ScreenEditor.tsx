"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { screenRoute } from "@/lib/cloud/canvas";
import { matchesCanvas, returnScreen, visitIn } from "@/app/cloud/editor/visit";
import { SendFeedback } from "@/components/send-feedback";

const editor = "/cloud/editor";
const selector = "a[data-screen-editor]";

function backedUp(doc?: Document | null) {
  return !doc || doc.dispatchEvent(new Event("studio:check-close", { cancelable: true }));
}

function canClose(frame: HTMLIFrameElement | null) {
  return backedUp(frame?.contentDocument) ||
    window.confirm("Your latest edits aren’t saved. Stay and retry when you’re connected, or leave and lose these edits. Leave anyway?");
}

const Layer = createContext<{
  connect: (project: { id?: string } | undefined) => void;
  returned?: string;
  finish: (target: string | undefined, switched: boolean) => void;
} | null>(null);

/** Keep the canvas mounted and its shortcuts out of reach. The editor needs
 * a separate document for its stricter frame-src policy. Only its query goes
 * in history, never a caller-supplied frame address or an execution grant.
 * The dialog lives outside the canvas session so closing that session can't
 * discard the only copy of an offline edit. */
export function ScreenEditorHost({ canvas, children }: { canvas: string; children: ReactNode }) {
  const [connected, connect] = useState<{ id?: string }>();
  const projectId = connected?.id;
  const [query, setQuery] = useState("");
  const [slow, setSlow] = useState(false);
  const [lockedOut, setLockedOut] = useState<"waiting" | "retry">();
  const [returned, setReturned] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLAnchorElement | null>(null);
  const direct = useRef<string | undefined>(undefined);
  const current = useRef("");
  const owned = useRef(false);
  const held = useRef(false);

  function lockDraft() {
    const doc = frame.current?.contentDocument;
    const locked = doc && !doc.dispatchEvent(new Event("studio:lock-draft", { cancelable: true }));
    setLockedOut(previous => locked ? undefined : previous ? "retry" : "waiting");
  }

  useLayoutEffect(() => {
    if (connected || !query) return;
    const doc = frame.current?.contentDocument;
    if (doc && !backedUp(doc)) {
      // Only a Studio editor that has locked the owner's work may stay visible.
      held.current = true;
      lockDraft();
      return;
    }
    current.current = "";
    setQuery("");
  }, [connected, query]);

  const leave = useCallback(() => {
    if (!canClose(frame.current)) return false;
    if (held.current) {
      held.current = false;
      // Check the editor before removing its document. The canvas separately
      // checks that this account still has the original project at this address.
      const doc = frame.current?.contentDocument;
      if (doc && !doc.dispatchEvent(new Event("studio:check-owner", { cancelable: true }))) {
        dispatchEvent(new CustomEvent("studio:resume-canvas", { detail: visitIn(new URLSearchParams(current.current)) }));
      }
    }
    return true;
  }, []);

  useEffect(() => {
    function restore() {
      const next = new URLSearchParams(location.search).get("edit");
      if (next && next === current.current) return;
      direct.current = undefined;
      if (next && matchesCanvas(next, canvas, projectId)) {
        current.current = next;
        owned.current = !!history.state?.studioScreen;
        setQuery(next);
      } else if (current.current) {
        setReturned(current.current);
        current.current = "";
        setQuery("");
      }
    }
    function onHistoryChange() {
      const address = new URL(location.href);
      if (current.current && address.searchParams.get("edit") !== current.current && !leave()) {
        // Back has already moved the address. Restore the editor entry
        // without replacing the live frame that holds the only copy.
        address.searchParams.set("edit", current.current);
        history.pushState({ studioScreen: true }, "", address);
        owned.current = true;
        return;
      }
      restore();
    }
    restore();
    addEventListener("popstate", onHistoryChange);
    return () => removeEventListener("popstate", onHistoryChange);
  }, [canvas, projectId, leave]);

  function open(event: MouseEvent) {
    if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>(selector);
    if (!link || link.origin !== location.origin || link.pathname !== editor) return;
    event.preventDefault();
    if (current.current) return;
    const search = link.search.slice(1);
    if (!matchesCanvas(search, canvas, projectId)) return;
    opener.current = link;
    const addr = new URL(location.href);
    const params = new URLSearchParams(search);
    if (!params.has("designId") && params.has("route")) {
      direct.current = JSON.stringify([params.get("projectId"), params.get("route")]);
    }
    addr.searchParams.set("edit", search);
    history.pushState({ studioScreen: true }, "", addr);
    owned.current = true;
    current.current = search;
    setQuery(search);
  }

  const back = useCallback(() => {
    if (owned.current) return history.back();
    // A pasted address has no preceding canvas entry.
    if (!leave()) return;
    const addr = new URL(location.href);
    addr.searchParams.delete("edit");
    history.replaceState(null, "", addr);
    setReturned(current.current);
    current.current = "";
    setQuery("");
  }, [leave]);

  useEffect(() => {
    const modal = dialog.current;
    if (!query || !modal) return;
    modal.showModal();
    frame.current?.focus();
    const timeout = window.setTimeout(() => setSlow(true), 20000);
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.origin !== location.origin || event.source !== source || !current.current) return;
      if (event.data === "studio:back") return back();
      if (event.data !== "studio:editor") return;
      const child = source.location;
      if (child.pathname !== editor || !matchesCanvas(child.search, canvas, new URLSearchParams(query).get("projectId") ?? undefined)) return;
      clearTimeout(timeout);
      setSlow(false);
      current.current = child.search.slice(1);
      const addr = new URL(location.href);
      addr.searchParams.set("edit", current.current);
      history.replaceState({ studioScreen: owned.current }, "", addr);
    }
    addEventListener("message", receive);
    return () => {
      clearTimeout(timeout);
      removeEventListener("message", receive);
      modal.close();
    };
  }, [query, canvas, back]);

  const finish = useCallback((target: string | undefined, switched: boolean) => {
    const previous = !switched && opener.current?.isConnected ? opener.current : null;
    const button = previous ?? Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))
      .find(link => new URL(link.href).searchParams.get("item") === (target ?? null));
    button?.focus({ preventScroll: true });
    opener.current = null;
    setReturned(undefined);
    setSlow(false);
  }, []);

  return <Layer.Provider value={{ connect, returned: query ? undefined : returned, finish }}>
    <div className="contents" onClickCapture={open}>{children}</div>
    {query && <dialog ref={dialog} aria-label="Screen editor" onCancel={event => {
      event.preventDefault();
      back();
    }} className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 p-0">
      <iframe ref={node => {
        frame.current = node;
        if (node && direct.current) {
          node.dataset.openPage = direct.current;
          direct.current = undefined;
        }
      }} title="Screen editor" hidden={!!lockedOut} className={lockedOut ? "hidden" : "block h-full w-full border-0"} src={editor + "?" + query} />
      {lockedOut ? <div role="alert" className="p-6">
        <p>{lockedOut === "retry" ? "Studio still can’t show this draft." : "Studio couldn’t check access to your unsaved edits."} Keep this tab open.</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-5">
          <button type="button" className="shell-focus min-h-11 underline" onClick={lockDraft}>Try again</button>
          <button type="button" className="shell-focus min-h-11 underline" onClick={back}>Back to canvas</button>
          <SendFeedback screen="editor" />
        </div>
      </div> : slow && <div role="alert" className="absolute inset-x-0 top-0 bg-white p-3 text-center text-black">
        The editor is taking longer than usual. <button className="underline" onClick={back}>Back to canvas</button>
      </div>}
    </dialog>}
  </Layer.Provider>;
}

/** Attach only while this account's canvas is live. It can disconnect without
 * taking the editor with it, even while the project lookup is suspended. */
export function ScreenEditor({ projectId, routes }: { projectId?: string; routes?: string[] }) {
  const { state, dispatch, savedCanvasLoaded } = useCanvas();
  const { connect, returned, finish } = useContext(Layer)!;
  useLayoutEffect(() => {
    connect({ id: projectId });
    return () => connect(undefined);
  }, [projectId, connect]);
  const visit = returned ? visitIn(new URLSearchParams(returned)) : undefined;
  const target = visit && returnScreen(visit, state.items.map(item => ({ id: item.id, path: screenRoute(item) })), routes ?? []);
  const screen = visit?.screen;
  // Cover the last picture before the canvas paints, including when the
  // editor switched to a different page from the one that opened it.
  useLayoutEffect(() => {
    if (returned) dispatchEvent(new CustomEvent("studio:refresh-pages", { detail: target }));
  }, [returned, target]);

  useEffect(() => {
    if (!returned || !savedCanvasLoaded) return;
    if (screen && /[[:]/.test(screen) && !routes) return;
    // A captured screen is a reference. Only frames and text get an activeItemId.
    if (target && !state.selection.selectedItemIds.includes(target)) {
      // Only a switch to another screen should move the canvas.
      if (screen) dispatchEvent(new CustomEvent("studio:focus-screen", { detail: target }));
      else dispatch({ type: "SELECT_ITEM", itemId: target });
      return;
    }
    const handle = requestAnimationFrame(() => finish(target, !!screen));
    return () => cancelAnimationFrame(handle);
  }, [returned, target, screen, finish, savedCanvasLoaded, routes, state.selection.selectedItemIds, dispatch]);
  return null;
}
