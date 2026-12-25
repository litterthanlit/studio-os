import type { InstrumentProgram } from "@/lib/cloud/instrument/types";
import type { CloudValue } from "@/lib/cloud/types";

// There are three separate contexts. Studio only talks to its own tiny
// controller via a private port. The controller runs in an opaque sandbox.
// Only a disposable dedicated worker ever sees project JS. No URL, credentials,
// browser inputs, ambient Studio messages, project names or file handles enter it.
// The only program output displayed in Studio is the worker's bounded canvas.
const workerStart = String.raw`
"use strict";
for (const name of ["Worker", "SharedWorker", "BroadcastChannel", "WebTransport", "WebSocket", "EventSource",
                    "XMLHttpRequest", "fetch", "importScripts", "RTCPeerConnection"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
}
let draw;
const values = Object.create(null);
const respond = globalThis.postMessage.bind(globalThis);
globalThis.onmessage = ({ data: { canvas, params, t, n } }) => {
  for (const { id, value } of params) values[id] = value;
  if (canvas) draw = build(canvas, values);
  const ready = draw(t) === true;
  respond({ n, ready });
};
const build = (
`;

const controller = String.raw`
addEventListener("message", function boot(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener("message", boot);
  const port = event.ports[0];
  port.onmessage = ({ data }) => startPlayer(port, data);
});
function startPlayer(port, { source, width, height, start }) {
  let worker, timer, url, pending = 0, canvas;
  function stop() {
    clearTimeout(timer);
    worker?.terminate();
    if (url) URL.revokeObjectURL(url);
    port.postMessage(false);
    port.close();
  }
  try {
    const view = document.querySelector("canvas");
    view.width = width;
    view.height = height;
    canvas = view.transferControlToOffscreen();
    // Never set srcdoc, innerHTML or a script tag from source. Even a literal
    // closing script tag in a project is just bytes in this worker blob.
    url = URL.createObjectURL(new Blob([start, source, "\n);"], {type:"text/javascript"}));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    url = undefined;
    worker.onerror = event => { event.preventDefault(); stop(); };
    worker.onmessageerror = stop;
    worker.onmessage = ({data}) => {
      if (!pending || data?.n !== pending || typeof data?.ready !== "boolean") return stop();
      clearTimeout(timer);
      pending = 0;
      // Do not forward any project-supplied values, JS, exceptions or strings.
      port.postMessage(data.ready ? 1 : 0);
    };
    port.onmessage = ({data}) => {
      if (!data || pending) return stop();
      pending = data.n;
      timer = setTimeout(stop, canvas ? 8000 : 4000);
      worker.postMessage({ ...data, canvas }, canvas ? [canvas] : []);
      canvas = undefined;
    };
    addEventListener("pagehide", stop, {once:true});
  } catch { stop(); }
}
`;

function shell() {
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join("");
  const policy = [
    "default-src 'none'", "base-uri 'none'", "connect-src 'none'", "form-action 'none'",
    "frame-src 'none'", "object-src 'none'", "worker-src blob:",
    "script-src 'nonce-" + nonce + "'", "style-src 'nonce-" + nonce + "'",
  ].join("; ");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<style nonce="${nonce}">html,body,canvas{display:block;width:100%;height:100%;margin:0;overflow:hidden}canvas{image-rendering:pixelated}</style>
<canvas></canvas><script nonce="${nonce}">${controller}</script>`;
}

export type LiveTick = { values: CloudValue[]; timeMs: number };
type Callbacks = {
  onFrame: (frame: LiveTick) => void;
  onFailure: () => void;
};
const maxTime = 86_400_000;

export function startInstrument(
  frame: HTMLIFrameElement,
  program: InstrumentProgram,
  initial: LiveTick,
  playing: boolean,
  { onFrame, onFailure }: Callbacks,
) {
  if (frame.sandbox.length !== 1 || !frame.sandbox.contains("allow-scripts") ||
      !Number.isInteger(program.width) || !Number.isInteger(program.height) ||
      program.width < 1 || program.width > 2048 || program.height < 1 || program.height > 2048 ||
      !program.source || program.source.length > 1_200_000) throw Error("Unsupported view");
  const channel = new MessageChannel();
  const port = channel.port1;
  let stopped = false;
  let loaded = false;
  let first = true;
  let dirty = true;
  let n = 0;
  let raf = 0;
  let previous = 0;
  let drawing: LiveTick | undefined;
  let values = initial.values, timeMs = initial.timeMs;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let waitingSince = 0;
  if (!document.hidden) watchdog = setTimeout(fail, 12000);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(watchdog);
    cancelAnimationFrame(raf);
    document.removeEventListener("visibilitychange", visible);
    frame.removeEventListener("load", load);
    port.close();
    channel.port2.close();
    frame.removeAttribute("srcdoc");
  }
  function fail() {
    if (!stopped) { stop(); onFailure(); }
  }
  function schedule() {
    if (!stopped && !drawing && !raf && loaded && !document.hidden && (dirty || playing))
      raf = requestAnimationFrame(paint);
  }
  function visible() {
    previous = 0;
    waitingSince = 0;
    clearTimeout(watchdog);
    if (!document.hidden && (first || drawing)) watchdog = setTimeout(fail, 12000);
    schedule();
  }
  function paint(now: number) {
    raf = 0;
    if (document.hidden || stopped || drawing) return;
    if (!first && previous && playing) timeMs = (timeMs + Math.round(now - previous)) % maxTime;
    previous = now;
    dirty = false;
    drawing = { values, timeMs };
    if (!first) watchdog = setTimeout(fail, 5000);
    port.postMessage({ params: values, t: timeMs, n: ++n });
  }
  port.onmessage = event => {
    if (!drawing || (event.data !== 0 && event.data !== 1)) return fail();
    if (event.data === 1) {
      first = false;
      waitingSince = 0;
      clearTimeout(watchdog);
      onFrame(drawing);
    } else {
      // Some programs need a few frames to become ready. Bound repeated
      // negative replies after startup too, even when playback is paused.
      waitingSince ||= performance.now();
      if (performance.now() - waitingSince > 8000) return fail();
      dirty = true;
      if (!first) clearTimeout(watchdog);
    }
    drawing = undefined;
    schedule();
  };
  function load() {
    if (stopped || loaded) return;
    loaded = true;
    const { width, height, source } = program;
    // A sandbox without allow-same-origin has an opaque origin. Transfer the
    // channel once to this exact frame, never listen for window messages.
    frame.contentWindow!.postMessage(null, "*", [channel.port2]);
    port.postMessage({ width, height, source, start: workerStart });
    schedule();
  }
  frame.addEventListener("load", load, { once: true });
  document.addEventListener("visibilitychange", visible);
  frame.srcdoc = shell();
  return {
    stop,
    update(next: CloudValue[]) { values = next; dirty = true; schedule(); },
    playback(enabled: boolean) { playing = enabled; previous = 0; schedule(); },
    seek(t: number) {
      if (!Number.isInteger(t) || t < 0 || t > maxTime) return;
      timeMs = t; previous = 0; dirty = true; schedule();
    },
  };
}
