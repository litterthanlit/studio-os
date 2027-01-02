// The editor's end of the line to a running component. See page/protocol.ts for what is said on it.
import { activeOf, type EditorDoc, type PartId } from "./document";
import { cssOf, stateCss, type Style } from "./style";
import { PROTOCOL, fromPage, startingAt, type FromPage, type Room, type Shown, type ToPage } from "./page/protocol";

export type Live = {
  send(message: ToPage): void;
  /** Draws the document's edits. Under load only the newest ones are drawn, so a drag never queues up behind itself. */
  show(shown: Shown[], live: boolean): void;
  /** What is at a point of the page, in its own pixels. */
  at(x: number, y: number): Promise<Path>;
  read(ask: Record<PartId, string[]>): Promise<Values>;
  /** The whole page as it would be with these edits. What is on screen stays as it is. */
  scan(shown: Shown[]): Promise<Scan>;
  /** Hear where these parts are, until the next call. A page saved before it could say stays quiet. */
  watch(parts: PartId[]): void;
  /** Which of these parts are on the page now. */
  has(parts: PartId[]): Promise<PartId[]>;
  /** How tall the window around the page is. A page made to fill its window then fills this one. */
  fill(height: number): void;
  close(): void;
};
export type Values = Extract<FromPage, { type: "read" }>["values"];
export type Scan = Pick<Extract<FromPage, { type: "scan" }>, "marks" | "more">;
type Path = Extract<FromPage, { type: "at" }>["path"];

const isUse = (id: PartId) => /#[^.]+\.[A-Z]/.test(id);
// The editor replaces a style object on change. Only that immutable caller
// opts into sharing declarations between the drag, the inspector and Undo.
export const shownIn = (doc: EditorDoc, cache?: WeakMap<Style, Pick<Shown, "css" | "states">>): Shown[] =>
  // Where a component is used says more than how it is made, so those come last.
  Object.entries(activeOf(doc).edits).sort(([a], [b]) => Number(isUse(a)) - Number(isUse(b))).map(([part, { style, text }]) => {
    let rules = cache?.get(style);
    if (!rules) {
      rules = { css: cssOf(style), states: stateCss(style) };
      cache?.set(style, rules);
    }
    return { part, ...rules, ...(text !== undefined ? { text } : {}) };
  });

export const SILENT = "Your component didn’t start here. This app may block it, or its code may be waiting for something.";
export const PARTIAL = "Studio couldn’t load part of this page.";

/**
 * A sandboxed page can still send itself to another address, with whatever it knows in the link. Its own policy
 * can't stop that, only the page around it can. A page written into the frame, as ours is, still opens.
 */
function keepFramesHere(document: Document) {
  if (document.head.querySelector("meta[data-studio-frames]")) return;
  const rule = document.createElement("meta");
  rule.httpEquiv = "Content-Security-Policy";
  rule.content = "frame-src 'none'";
  rule.dataset.studioFrames = "";
  document.head.append(rule);
}

/**
 * A page that answers within a frame is waited for, so each picture gets its own frame. A slower one gets the next edit
 * before it has answered, and never more than this many, so a drag can't queue up.
 */
const FRAME = 20;
const AHEAD = 3;

/** Pieces of a page's own code, as scripts it is allowed to run. */
export type Later = (names: string[]) => Promise<string[]>;
type Lines = {
  /** The page only takes its line from the document it stands in, so a frame inside another document needs that document's own. */
  hand?(frame: HTMLIFrameElement, message: object, ports: MessagePort[]): void;
  /** Where a page that came without all of its code gets the rest. */
  later?: Later;
  /** The address the app starts at, such as "/settings". Left out, it is the one the page was written for. */
  at?: string;
};
/** Runs the page in `frame` on an origin of its own. It can run its scripts and nothing else. */
export function openFrame(frame: HTMLIFrameElement, html: string, hear: (message: FromPage) => void,
  { hand = (it, message, ports) => it.contentWindow!.postMessage(message, "*", ports), later = async () => [], at }: Lines = {}): Live {
  const home = frame.ownerDocument, view = home.defaultView!;
  const channel = new MessageChannel();
  const port = channel.port1;
  let ready = false;
  let closed = false;
  let watches = false;
  let watching: PartId[] = [];
  let places: Record<PartId, unknown> = {};
  let seq = 0;
  let unanswered = 0;
  let sent = 0;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let next: { shown: Shown[]; live: boolean } | undefined;
  let room: Room | undefined;
  const waiting: ToPage[] = [];
  const asked = new Map<number, (path: Path) => void>();
  const reading = new Map<number, (values: Values) => void>();
  const scanning = new Map<number, (scan: Scan) => void>();
  const send = (message: ToPage) => void (ready ? port.postMessage(message) : waiting.push(message));
  const flush = () => {
    clearTimeout(soon);
    if (!next || !ready || unanswered >= AHEAD) return;
    const wait = unanswered ? sent + FRAME - performance.now() : 0;
    if (wait > 0) return void (soon = setTimeout(flush, wait));
    sent = performance.now();
    unanswered += 1;
    port.postMessage({ type: "show", seq: ++seq, ...next } satisfies ToPage);
    next = undefined;
  };
  port.onmessage = ({ data: raw }: MessageEvent<unknown>) => {
    const data = fromPage(raw);
    if (!data) return;
    if (data.type === "ready") {
      ready = true;
      watches = !!data.watches;
      flush();
      if (watches && watching.length) port.postMessage({ type: "watch", parts: watching } satisfies ToPage);
      for (const message of waiting.splice(0)) port.postMessage(message);
    } else if (data.type === "drawn") {
      unanswered = Math.max(0, unanswered - 1);
      flush();
    } else if (data.type === "at") {
      asked.get(data.seq)?.(data.path);
      asked.delete(data.seq);
      return;
    } else if (data.type === "read") {
      reading.get(data.seq)?.(data.values);
      reading.delete(data.seq);
      return;
    } else if (data.type === "scan") {
      scanning.get(data.seq)?.(data);
      scanning.delete(data.seq);
      return;
    } else if (data.type === "later") {
      const { names } = data;
      void later(names).catch(() => []).then((scripts) => {
        if (closed) return;
        // Told that one isn't coming, the page stops waiting for it.
        port.postMessage({ type: "later", names, scripts } satisfies ToPage);
        if (scripts.length < names.length) hear({ type: "problem", message: PARTIAL, blank: false });
      });
      return;
    }
    if (data.type === "watched") places = data.boxes;
    hear(data);
  };
  // Some chat apps don't let a view run a page inside it. Without this it would only look empty.
  const late = setTimeout(() => ready || hear({ type: "problem", message: SILENT }), 12_000);
  const greet = (event: MessageEvent) => {
    // Both can be null when a comparison closes with a greeting queued.
    if (!event.source || event.source !== frame.contentWindow || event.data?.studio !== "editable") return;
    view.removeEventListener("message", greet);
    if (event.data.protocol !== PROTOCOL) return hear({ type: "problem", message: "This component was opened by another version of Studio. Open it again." });
    // It comes first, so the page's first size is the one it keeps.
    if (room) frame.contentWindow!.postMessage(room, "*");
    hand(frame, { studio: "edit" }, [channel.port2]);
  };
  view.addEventListener("message", greet);
  keepFramesHere(home);
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = startingAt(html, at);
  const under = (x: number, y: number) =>
    new Promise<Path>((resolve) => {
      if (!ready) return resolve([]);
      asked.set(++seq, resolve);
      send({ type: "at", seq, x, y });
    });
  return {
    send,
    show(shown, live) {
      next = { shown, live };
      flush();
    },
    at: under,
    read: (ask) =>
      new Promise((resolve) => {
        reading.set(++seq, resolve);
        send({ type: "read", seq, ask });
      }),
    scan: (shown) =>
      new Promise((resolve) => {
        scanning.set(++seq, resolve);
        send({ type: "scan", seq, shown });
      }),
    watch(parts) {
      watching = parts;
      if (watches) port.postMessage({ type: "watch", parts } satisfies ToPage);
    },
    async has(parts) {
      if (!watches) return [];
      port.postMessage({ type: "watch", parts: [...new Set([...watching, ...parts])] } satisfies ToPage);
      // The page answers in order. Once it says what is at a point, it has said where these are.
      await under(0, 0);
      const found = parts.filter((part) => Object.hasOwn(places, part));
      port.postMessage({ type: "watch", parts: watching } satisfies ToPage);
      return found;
    },
    fill(height) {
      room = { studio: "window", height };
      frame.contentWindow?.postMessage(room, "*");
    },
    close() {
      closed = true;
      clearTimeout(late);
      clearTimeout(soon);
      view.removeEventListener("message", greet);
      port.close();
      for (const resolve of asked.values()) resolve([]);
      for (const resolve of reading.values()) resolve({});
      for (const resolve of scanning.values()) resolve({ marks: [], more: false });
    },
  };
}
