"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { screenRoute } from "@/lib/cloud/canvas";
import { matchesCanvas, returnScreen, visitIn } from "@/app/cloud/editor/visit";

const editor = "/cloud/editor";
const selector = "a[data-screen-editor]";

function canClose(frame: HTMLIFrameElement | null) {
  const editor = frame?.contentDocument;
  return !editor || editor.dispatchEvent(new Event("studio:check-close", { cancelable: true })) ||
    window.confirm("Your latest edits aren’t saved. Stay and retry when you’re connected, or leave and lose these edits. Leave anyway?");
}

/** Keep the canvas mounted and its shortcuts out of reach. The editor needs
 * a separate document for its stricter frame-src policy. Only its query goes
 * in history, never a caller-supplied frame address or an execution grant. */
export function ScreenEditor({ canvas, projectId, routes, children }: {
  canvas: string; projectId?: string; routes?: string[]; children: ReactNode;
}) {
  const { state, dispatch, savedCanvasLoaded } = useCanvas();
  const [query, setQuery] = useState("");
  const [slow, setSlow] = useState(false);
  const [returned, setReturned] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLAnchorElement | null>(null);
  const direct = useRef<string | undefined>(undefined);
  const current = useRef("");
  const owned = useRef(false);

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
      if (current.current && address.searchParams.get("edit") !== current.current && !canClose(frame.current)) {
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
  }, [canvas, projectId]);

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

  function back() {
    if (owned.current) return history.back();
    // A pasted address has no preceding canvas entry.
    if (!canClose(frame.current)) return;
    const addr = new URL(location.href);
    addr.searchParams.delete("edit");
    history.replaceState(null, "", addr);
    setReturned(current.current);
    current.current = "";
    setQuery("");
  }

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
  }, [query, canvas]);

  useEffect(() => {
    if (!returned || query) return;
    dispatchEvent(new Event("studio:refresh-pages"));
  }, [returned, query]);

  useEffect(() => {
    if (!returned || query || !savedCanvasLoaded) return;
    const visit = visitIn(new URLSearchParams(returned));
    if (visit.screen && /[[:]/.test(visit.screen) && !routes) return;
    const target = returnScreen(visit, state.items.map(item => ({ id: item.id, path: screenRoute(item) })), routes ?? []);
    // A captured screen is a reference. Only frames and text get an activeItemId.
    if (target && !state.selection.selectedItemIds.includes(target)) {
      // Only a switch to another screen should move the canvas.
      if (visit.screen) dispatchEvent(new CustomEvent("studio:focus-screen", { detail: target }));
      else dispatch({ type: "SELECT_ITEM", itemId: target });
      return;
    }
    const handle = requestAnimationFrame(() => {
      const previous = !visit.screen && opener.current?.isConnected ? opener.current : null;
      const button = previous ?? Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))
        .find(link => new URL(link.href).searchParams.get("item") === (target ?? null));
      button?.focus({ preventScroll: true });
      opener.current = null;
      setReturned(undefined);
      setSlow(false);
    });
    return () => cancelAnimationFrame(handle);
  }, [returned, query, savedCanvasLoaded, routes, state.items, state.selection.selectedItemIds, dispatch]);

  return <>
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
      }} title="Screen editor" className="block h-full w-full border-0" src={editor + "?" + query} />
      {slow && <div role="alert" className="absolute inset-x-0 top-0 bg-white p-3 text-center text-black">
        The editor is taking longer than usual. <button className="underline" onClick={back}>Back to canvas</button>
      </div>}
    </dialog>}
  </>;
}
