"use client";

import { useEffect } from "react";
import type { OpenPage } from "@/lib/repo/page-pictures";

function overCanvas() {
  return parent !== window && parent.location.pathname === "/canvas";
}

export function reportEditor() {
  if (overCanvas()) parent.postMessage("studio:editor", location.origin);
}

/** The canvas takes the pictures it lacks of this app, and goes on with that after they leave the editor. */
export function reportPage(page: OpenPage) {
  if (overCanvas()) parent.postMessage({ studio: "page", page }, location.origin);
}

/** The pictures on the canvas by now, and the pages whose picture is on its way. It is told with CANVAS_PAGES on the editor's document. */
export type CanvasPages = { pictures: [route: string, image: string][]; coming: string[] };
export const CANVAS_PAGES = "studio:pages";

/** Keep all picker and design switches in a single browser history entry.
 * The owner's Back link calls this only after pending edits settle. */
export function navigateEditor(target: string) {
  const url = new URL(target, location.href);
  if (!overCanvas() || url.origin !== location.origin) return location.assign(target);
  if (url.pathname === "/canvas") return parent.postMessage("studio:back", location.origin);
  if (url.pathname === "/cloud/editor") return location.replace(target);
  parent.location.assign(target);
}

export function CanvasBridge() {
  useEffect(() => {
    if (!overCanvas()) return;
    reportEditor();
    function follow(event: MouseEvent) {
      if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target || link.origin !== location.origin || link.download) return;
      event.preventDefault();
      navigateEditor(link.href);
    }
    document.addEventListener("click", follow);
    return () => document.removeEventListener("click", follow);
  }, []);
  return null;
}
