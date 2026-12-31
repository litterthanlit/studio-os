"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { screenRoute } from "@/lib/cloud/canvas";
import { pageFor } from "@/lib/editor/cloud/pages";

const editor = "/cloud/editor";
const selector = "a[data-screen-editor]";

/** Keep the canvas mounted and its shortcuts out of reach. The editor needs
 * a separate document for its stricter frame-src policy. Only its query goes
 * in history, never a caller-supplied frame address or an execution grant. */
export function ScreenEditor({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { state, dispatch } = useCanvas();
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
      direct.current = undefined;
      const next = new URLSearchParams(location.search).get("edit");
      if (next && new URLSearchParams(next).get("canvas") === projectId) {
        current.current = next;
        owned.current = !!history.state?.studioScreen;
        setQuery(next);
      } else if (current.current) {
        setReturned(current.current);
        current.current = "";
        setQuery("");
      }
    }
    restore();
    addEventListener("popstate", restore);
    return () => removeEventListener("popstate", restore);
  }, [projectId]);

  function open(event: MouseEvent) {
    if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>(selector);
    if (!link || link.origin !== location.origin || link.pathname !== editor) return;
    event.preventDefault();
    if (current.current) return;
    opener.current = link;
    const addr = new URL(location.href);
    const search = link.search.slice(1);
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
      if (child.pathname !== editor || new URLSearchParams(child.search).get("canvas") !== projectId) return;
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
  }, [query, projectId]);

  useEffect(() => {
    if (!returned || query) return;
    const params = new URLSearchParams(returned);
    const route = params.get("screen");
    const id = params.get("item");
    const target = state.items.find(item => {
      if (id) return item.id === id;
      const path = screenRoute(item);
      return route && path && pageFor([{ route }], path);
    });
    if (target && target.id !== state.selection.activeItemId) dispatch({ type: "SELECT_ITEM", itemId: target.id });
    dispatchEvent(new Event("studio:refresh-pages"));
    const handle = requestAnimationFrame(() => {
      const button = !route && opener.current?.isConnected ? opener.current : document.querySelector<HTMLAnchorElement>(selector);
      button?.focus({ preventScroll: true });
      opener.current = null;
      setReturned(undefined);
      setSlow(false);
    });
    return () => cancelAnimationFrame(handle);
  }, [returned, query, state.items, state.selection.activeItemId, dispatch]);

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
