"use client";

import { useEffect, useRef, useState } from "react";
import { component } from "@/lib/editor/component";
import { openFrame, shownIn, type Live } from "@/lib/editor/frame";
import { bring, unpack, type LaterReply, type PagePiece } from "@/lib/editor/workshop";

/** As wide as the editor draws a page. */
const WIDTH = 1440;
// A document of its own. The rule that keeps the app's page from leaving its frame must not reach the canvas.
const HOLDER = `<!doctype html><html lang="en"><title>Saved page</title><style>body{margin:0;overflow:hidden;background:#fff}iframe{display:block;border:0;width:${WIDTH}px}</style><script>hand=(it,message,ports)=>it.contentWindow.postMessage(message,"*",ports)</script><body></body></html>`;

/** Reads the design's page, or `more` of the code that page asked for. */
export type LoadPage = (signal: AbortSignal, more?: { page: string; later: string[] }) => Promise<object>;

/** One page after another, so a canvas full of edited screens still opens at once. */
let turn: Promise<unknown> = Promise.resolve();

/** Once Studio knows the page changed, the imported picture is misleading
 * even during a slow read. Show it again only when the edit is undone. */
export default function SavedScreen({ width, height, zoom = 1, at, load, onFailure }: {
  onFailure?: () => void;
  zoom?: number;
  width: number; height: number; load: LoadPage;
  /** Which page, for a design of the whole app. */
  at?: string;
}) {
  const holder = useRef<HTMLIFrameElement>(null);
  const [ready, prepare] = useState(false);
  const [picture, show] = useState<{ load: typeof load; tall: number; drawn: boolean }>();
  const scale = width / WIDTH;
  const tall = Math.round(height / scale);
  const drawn = picture?.load === load && picture.tall === tall ? picture.drawn : undefined;
  useEffect(() => {
    const body = ready && holder.current?.contentDocument?.body;
    if (!body) return;
    const controller = new AbortController();
    const { signal } = controller;
    let live: Live | undefined;
    const failed = () => {
      if (signal.aborted) return;
      show({ load, tall, drawn: false });
      onFailure?.();
      controller.abort();
      live?.close();
      body.replaceChildren();
    };
    const watch = new IntersectionObserver(([it]) => {
      if (!it.isIntersecting) return;
      watch.disconnect();
      turn = turn.then(async () => {
        if (signal.aborted) return;
        const { page, text, doc } = await load(signal) as PagePiece & { doc: unknown };
        const html = await unpack([text]);
        const shown = shownIn(component.parse(doc));
        if (signal.aborted) return;
        const frame = body.ownerDocument.createElement("iframe");
        frame.style.height = tall + "px";
        await new Promise<void>(done => {
          // It is a picture once its edits are on it and none of its code is still on the way.
          let edits = false, complete = false, seen = false;
          // A frame can connect but never draw. Keep the queue moving
          // so one broken page cannot block all the other pictures.
          const deadline = setTimeout(() => { if (edits) reveal(); else failed(); }, 15_000);
          const finish = () => { clearTimeout(deadline); done(); };
          const reveal = () => {
            if (seen) return;
            seen = true;
            show({ load, tall, drawn: true });
            finish();
          };
          signal.addEventListener("abort", finish, { once: true });
          live = openFrame(frame, html, message => {
            if (signal.aborted) return;
            if (message.type === "problem" && message.blank !== false) return failed();
            if (message.type === "drawn") edits = true;
            if (message.type === "size") complete = !message.waiting;
            if (edits && complete) reveal();
          }, {
            at,
            hand: (body.ownerDocument.defaultView as Window & NonNullable<Parameters<typeof openFrame>[3]>).hand,
            later: async names => (await bring(names, later => load(signal, { page, later }) as Promise<LaterReply>)).map(it => it.script),
          });
          live.show(shown, false);
          body.append(frame);
        });
      }).catch(failed);
    });
    watch.observe(holder.current!);
    return () => {
      controller.abort();
      watch.disconnect();
      live?.close();
      body.replaceChildren();
    };
  }, [ready, load, tall, at, onFailure]);
  return <>
    {!drawn && <span role="status" className="pointer-events-none absolute inset-0 grid place-items-center bg-card-bg text-center text-text-secondary"
      style={{ fontSize: 13 / Math.max(zoom, 0.1) }}>
      {drawn === false ? "Picture unavailable" : "Loading saved page…"}
    </span>}
    <iframe ref={holder} srcDoc={HOLDER} onLoad={() => prepare(true)} aria-hidden tabIndex={-1} title="Your saved edits"
      data-testid="saved-screen" data-drawn={drawn || undefined}
      className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 opacity-0 data-drawn:opacity-100"
      style={{ width: WIDTH, height: tall, transform: `scale(${scale})` }} />
  </>;
}
