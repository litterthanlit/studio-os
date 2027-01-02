"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { CanvasClosed } from "@/lib/canvas/canvas-notice";
import { cn } from "@/lib/utils";
import { screenRoute } from "@/lib/cloud/canvas";
import { CanvasTheme, endWait, Opening, shareWait, startWait } from "@/app/cloud/editor/Opening";
import { CANVAS_PAGES, type CanvasPages } from "@/app/cloud/editor/CanvasBridge";
import { matchesCanvas, opensPage, returnScreen, visitIn, type Visit } from "@/app/cloud/editor/visit";
import { SendFeedback } from "@/components/modals/send-feedback";
import { getProjectById } from "@/lib/project-store";
import type { OpenPage } from "@/lib/repo/page-pictures";

const editor = "/cloud/editor";
const selector = "a[data-screen-editor]";

function backedUp(doc?: Document | null) {
  return !doc || doc.dispatchEvent(new Event("studio:check-close", { cancelable: true }));
}

function canClose(frame: HTMLIFrameElement | null) {
  return backedUp(frame?.contentDocument) ||
    window.confirm("Your latest edits aren’t saved. Stay and retry when you’re connected, or leave and lose these edits. Leave anyway?");
}

/** What the canvas knows of its project so far. `settled` once it won't learn more. */
type Connected = { id?: string; settled?: boolean };
const Layer = createContext<{
  connect: (project: Connected | undefined) => void;
  editing: boolean;
  returned?: Visit[];
  finish: (target: string | undefined, switched: boolean) => void;
  opened?: OpenPage;
  answer: (pages: CanvasPages) => void;
} | null>(null);

export function useScreenEditorOpen() {
  return !!useContext(Layer)?.editing;
}

/** The last page that was open in the editor, also once they have left it. `answer` tells the editor what the canvas shows of its app. */
export function useOpenPage() {
  const { opened, answer } = useContext(Layer) ?? {};
  return { opened, answer };
}

/** Keep the canvas mounted and its shortcuts out of reach. The editor needs
 * a separate document for its stricter frame-src policy. Only its query goes
 * in history, never a caller-supplied frame address or an execution grant.
 * The dialog lives outside the canvas session so closing that session can't
 * discard the only copy of an offline edit. */
export function ScreenEditorHost({ canvas, edit, children }: { canvas: string; edit?: string; children: ReactNode }) {
  /** Undefined until the canvas says something, and null when it can't open. */
  const [connected, connect] = useState<Connected | null>();
  const closeCanvas = useCallback((closed: boolean) => connect(closed ? null : undefined), []);
  const projectId = connected?.id;
  const [query, setQuery] = useState("");
  /** An address that leads into the editor covers the canvas from the first paint, until that can open. */
  const [arriving, arrive] = useState(() => edit && opensPage(new URLSearchParams(edit)) ? edit : "");
  /** The editor draws its own way in from here on. */
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [lockedOut, setLockedOut] = useState<"waiting" | "retry">();
  const [returned, setReturned] = useState<Visit[]>();
  const [opened, report] = useState<OpenPage>();
  // Switching pages replaces one history entry. Keep the earlier locations
  // in this tab only until Back can refresh their pictures together.
  const earlierPages = useRef<Visit[]>([]);
  const frame = useRef<HTMLIFrameElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLAnchorElement | null>(null);
  const current = useRef("");
  const owned = useRef(false);
  const held = useRef(false);
  /** Whether the canvas has said that the open page is from its project. */
  const confirmed = useRef(false);

  const attach = useCallback((node: HTMLIFrameElement | null) => {
    frame.current = node;
    if (node) shareWait(node);
  }, []);

  function lockDraft() {
    const doc = frame.current?.contentDocument;
    const locked = doc && !doc.dispatchEvent(new Event("studio:lock-draft", { cancelable: true }));
    setLockedOut(previous => locked ? undefined : previous ? "retry" : "waiting");
  }

  const close = useCallback(() => {
    current.current = "";
    earlierPages.current = [];
    confirmed.current = false;
    setQuery("");
    arrive("");
    setReady(false);
    setLockedOut(undefined);
    endWait();
  }, []);

  // The editor can start on what this browser remembers, but the canvas has the last word on whose project this is.
  useLayoutEffect(() => {
    if (!query || connected === undefined) return;
    if (connected && matchesCanvas(query, canvas, connected.id)) {
      confirmed.current = true;
      return;
    }
    // A sign-in that renews loses sight of the project for a moment.
    if (connected && !connected.id && (confirmed.current || !connected.settled)) return;
    const doc = frame.current?.contentDocument;
    if (doc && !backedUp(doc)) {
      // Only a Studio editor that has locked the owner's work may stay visible.
      held.current = true;
      lockDraft();
      return;
    }
    close();
  }, [connected, query, canvas, close]);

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

  const returnToCanvas = useCallback(() => {
    setReturned([...earlierPages.current, visitIn(new URLSearchParams(current.current))]);
    close();
  }, [close]);

  useEffect(() => {
    function restore() {
      const next = new URLSearchParams(location.search).get("edit");
      if (next && next === current.current) return;
      // This browser may remember the project. The editor checks who is asking by itself, so it needn't wait for the canvas.
      if (next && matchesCanvas(next, canvas, projectId ?? getProjectById(canvas)?.convexProjectId)) {
        current.current = next;
        owned.current = !!history.state?.studioScreen;
        setQuery(next);
      } else if (current.current) returnToCanvas();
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
  }, [canvas, projectId, leave, returnToCanvas]);

  // The project is known by now. Either the editor is on its way, or this address doesn't belong to this canvas.
  useEffect(() => { if (connected === null || connected?.settled) arrive(""); }, [connected]);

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
    startWait(link.dataset.picture, !!link.dataset.alone);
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
    returnToCanvas();
  }, [leave, returnToCanvas]);

  // A dialog shows nothing until it is open. After a paint, the canvas would flash by.
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!query || !modal) return;
    modal.showModal();
    return () => modal.close();
  }, [query]);

  useEffect(() => {
    if (!query) return;
    const timeout = window.setTimeout(() => setSlow(true), 20000);
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.origin !== location.origin || event.source !== source || !current.current) return;
      if (event.data === "studio:back") return back();
      const page = event.data?.studio === "page" ? event.data.page as OpenPage : undefined;
      if (!page && event.data !== "studio:editor") return;
      const child = source.location;
      if (child.pathname !== editor || !matchesCanvas(child.search, canvas, new URLSearchParams(query).get("projectId") ?? undefined)) return;
      if (page) return report(page);
      clearTimeout(timeout);
      setSlow(false);
      setReady(true);
      const last = visitIn(new URLSearchParams(current.current));
      const next = visitIn(new URLSearchParams(child.search));
      if ((last.item || last.screen) && (last.item !== next.item || last.screen !== next.screen)) earlierPages.current.push(last);
      current.current = child.search.slice(1);
      const addr = new URL(location.href);
      addr.searchParams.set("edit", current.current);
      history.replaceState({ studioScreen: owned.current }, "", addr);
    }
    addEventListener("message", receive);
    return () => {
      clearTimeout(timeout);
      removeEventListener("message", receive);
    };
  }, [query, canvas, back]);

  useEffect(() => { if (ready) frame.current?.focus(); }, [ready]);

  const answer = useCallback((detail: CanvasPages) => {
    frame.current?.contentDocument?.dispatchEvent(new CustomEvent(CANVAS_PAGES, { detail }));
  }, []);

  const finish = useCallback((target: string | undefined, switched: boolean) => {
    const previous = !switched && opener.current?.isConnected ? opener.current : null;
    const button = previous ?? Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))
      .find(link => new URL(link.href).searchParams.get("item") === (target ?? null));
    button?.focus({ preventScroll: true });
    opener.current = null;
    setReturned(undefined);
    setSlow(false);
  }, []);

  return <Layer.Provider value={{ connect, editing: !!query, returned: query ? undefined : returned, finish, opened, answer }}>
    <div className="contents" onClickCapture={open} inert={!!arriving && !query}>
      <CanvasClosed value={closeCanvas}>{children}</CanvasClosed>
    </div>
    {arriving && !query && <CanvasTheme>
      <div className="fixed inset-0 z-50"><Opening query={arriving} onBack={event => { event.preventDefault(); back(); }} /></div>
    </CanvasTheme>}
    {query && <dialog ref={dialog} aria-label="Screen editor" onCancel={event => {
      event.preventDefault();
      back();
    }} className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 p-0">
      <iframe ref={attach} title="Screen editor" hidden={!!lockedOut}
        className={lockedOut ? "hidden" : cn("block h-full w-full border-0", !ready && "invisible")} src={editor + "?" + query}
        // The editor says when it can draw. Before that it has no picture yet. Whatever else loaded in its place explains itself.
        onLoad={event => { if (!event.currentTarget.contentDocument?.querySelector("[data-canvas-theme]")) setReady(true); }} />
      {!ready && !lockedOut && <CanvasTheme>
        <Opening query={query} onBack={event => { event.preventDefault(); back(); }} />
      </CanvasTheme>}
      {lockedOut ? <div role="alert" className="p-6">
        <p>{lockedOut === "retry" ? "Studio still can’t show this draft." : "Studio couldn’t check access to your unsaved edits."} Keep this tab open.</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-5">
          <button type="button" className="shell-focus min-h-11 underline" onClick={lockDraft}>Try again</button>
          <button type="button" className="shell-focus min-h-11 underline" onClick={back}>Back to canvas</button>
          <SendFeedback screen="editor" />
        </div>
      </div> : ready && slow && <div role="alert" className="absolute inset-x-0 top-0 bg-white p-3 text-center text-black">
        The editor is taking longer than usual. <button className="underline" onClick={back}>Back to canvas</button>
      </div>}
    </dialog>}
  </Layer.Provider>;
}

/** Attach only while this account's canvas is live. It can disconnect without
 * taking the editor with it, even while the project lookup is suspended. */
export function ScreenEditor({ projectId, settled = !!projectId, routes }: Omit<Connected, "id"> & { projectId?: string; routes?: string[] }) {
  const { state, dispatch, savedCanvasLoaded } = useCanvas();
  const { connect, returned, finish } = useContext(Layer)!;
  useLayoutEffect(() => {
    connect({ id: projectId, settled });
    return () => connect(undefined);
  }, [projectId, settled, connect]);
  const targets = useMemo(() => {
    if (!returned) return;
    const screens = state.items.map(item => ({ id: item.id, path: screenRoute(item) }));
    return returned.map(visit => returnScreen(visit, screens, routes ?? []));
  }, [returned, state.items, routes]);
  const target = targets?.at(-1);
  const screen = returned?.at(-1)?.screen;
  // Cover every visited screen before paint. Only the last gets focus.
  useLayoutEffect(() => {
    if (targets) dispatchEvent(new CustomEvent("studio:refresh-pages", { detail: targets }));
  }, [targets]);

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
