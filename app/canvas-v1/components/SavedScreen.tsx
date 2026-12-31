"use client";

import { useEffect, useRef, useState } from "react";
import { component } from "@/lib/editor/component";
import { openFrame, shownIn, type Live } from "@/lib/editor/frame";
import { unpack } from "@/lib/editor/workshop";

/** As wide as the editor draws a page. */
const WIDTH = 1440;
// A document of its own. The rule that keeps the app's page from leaving its frame must not reach the canvas.
const HOLDER = `<!doctype html><html lang="en"><title>Saved page</title><style>body{margin:0;overflow:hidden;background:#fff}iframe{display:block;border:0;width:${WIDTH}px}</style><script>hand=(it,message,ports)=>it.contentWindow.postMessage(message,"*",ports)</script><body></body></html>`;

/** One page after another, so a canvas full of edited screens still opens at once. */
let turn: Promise<unknown> = Promise.resolve();

/** The page as they left it in the editor, over the picture of the published one. Without it the picture stays. */
export default function SavedScreen({ width, height, load, onFailure }: {
  onFailure?: () => void;
  width: number; height: number; load: (signal: AbortSignal) => Promise<{ text: string; doc: unknown }>;
}) {
  const holder = useRef<HTMLIFrameElement>(null);
  const [ready, prepare] = useState(false);
  const [drawn, draw] = useState(false);
  const scale = width / WIDTH;
  const tall = Math.round(height / scale);
  useEffect(() => {
    const body = ready && holder.current?.contentDocument?.body;
    if (!body) return;
    const controller = new AbortController();
    const { signal } = controller;
    let live: Live | undefined;
    const failed = () => {
      if (signal.aborted) return;
      draw(false);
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
        const { text, doc } = await load(signal);
        const html = await unpack([text]);
        const shown = shownIn(component.parse(doc));
        if (signal.aborted) return;
        const frame = body.ownerDocument.createElement("iframe");
        frame.style.height = tall + "px";
        await new Promise<void>(done => {
          // A frame can connect but never draw. Keep the queue moving
          // so one broken page cannot block all the other pictures.
          const deadline = setTimeout(failed, 15_000);
          const finish = () => { clearTimeout(deadline); done(); };
          signal.addEventListener("abort", finish, { once: true });
          live = openFrame(frame, html, message => {
            if (signal.aborted) return;
            if (message.type === "problem") failed();
            if (message.type === "drawn") {
              draw(true);
              finish();
            }
          }, (body.ownerDocument.defaultView as Window & { hand?: Parameters<typeof openFrame>[3] }).hand);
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
  }, [ready, load, tall, onFailure]);
  return <iframe ref={holder} srcDoc={HOLDER} onLoad={() => prepare(true)} aria-hidden tabIndex={-1} title="Your saved edits"
    data-testid="saved-screen" data-drawn={drawn || undefined}
    className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 opacity-0 transition-opacity duration-200 data-drawn:opacity-100 motion-reduce:transition-none"
    style={{ width: WIDTH, height: tall, transform: `scale(${scale})` }} />;
}
