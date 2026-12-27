// The editor's end of the line to a running component. See page/protocol.ts for what is said on it.
import { activeOf, type EditorDoc } from "./document";
import { cssOf, stateCss } from "./style";
import { PROTOCOL, type FromPage, type Shown, type ToPage } from "./page/protocol";

export type Live = {
  send(message: ToPage): void;
  /** Draws the document's edits. Under load only the newest ones are drawn, so a drag never queues up behind itself. */
  show(shown: Shown[], live: boolean): void;
  /** What is at a point of the page, in its own pixels. */
  at(x: number, y: number): Promise<Extract<FromPage, { type: "at" }>["path"]>;
  close(): void;
};

export const shownIn = (doc: EditorDoc): Shown[] =>
  Object.entries(activeOf(doc).edits).map(([part, { style, text }]) => ({ part, css: cssOf(style), states: stateCss(style), ...(text !== undefined ? { text } : {}) }));

/** Runs the page in `frame` on an origin of its own. It can run its scripts and nothing else. */
export function openFrame(frame: HTMLIFrameElement, html: string, hear: (message: FromPage) => void): Live {
  const channel = new MessageChannel();
  const port = channel.port1;
  let ready = false;
  let seq = 0;
  let drawing = false;
  let next: { shown: Shown[]; live: boolean } | undefined;
  const waiting: ToPage[] = [];
  const asked = new Map<number, (path: Extract<FromPage, { type: "at" }>["path"]) => void>();
  const send = (message: ToPage) => void (ready ? port.postMessage(message) : waiting.push(message));
  const flush = () => {
    if (drawing || !next || !ready) return;
    drawing = true;
    port.postMessage({ type: "show", seq: ++seq, ...next } satisfies ToPage);
    next = undefined;
  };
  port.onmessage = ({ data }: MessageEvent<FromPage>) => {
    if (data.type === "ready") {
      ready = true;
      flush();
      for (const message of waiting.splice(0)) port.postMessage(message);
    } else if (data.type === "drawn") {
      drawing = false;
      flush();
    } else if (data.type === "at") {
      asked.get(data.seq)?.(data.path);
      asked.delete(data.seq);
      return;
    }
    hear(data);
  };
  const greet = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.data?.studio !== "editable") return;
    window.removeEventListener("message", greet);
    if (event.data.protocol !== PROTOCOL) return hear({ type: "problem", message: "This component was opened by another version of Studio. Open it again." });
    frame.contentWindow!.postMessage({ studio: "edit" }, "*", [channel.port2]);
  };
  window.addEventListener("message", greet);
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = html;
  return {
    send,
    show(shown, live) {
      next = { shown, live };
      flush();
    },
    at: (x, y) =>
      new Promise((resolve) => {
        if (!ready) return resolve([]);
        asked.set(++seq, resolve);
        send({ type: "at", seq, x, y });
      }),
    close() {
      window.removeEventListener("message", greet);
      port.close();
      for (const resolve of asked.values()) resolve([]);
    },
  };
}
