import { valuesOf } from "@/packages/instrument/src/control";
import { PROTOCOL, type Change } from "@/packages/instrument/src/protocol";
import type { LiveSurface } from "@/lib/cloud/live";
import type { CloudValue } from "@/lib/cloud/types";

export type Adaptive = Extract<LiveSurface, { kind: "adaptive" }>;

// A trusted opaque frame owns a second opaque frame. Its policy also governs
// the inner frame's navigations, which sandbox="allow-scripts" alone permits.
// Only the two runtime acknowledgements can get back through this bridge.
const bridge = String.raw`
addEventListener("message", function boot(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener("message", boot);
  const { key, html, protocol } = event.data;
  const host = event.ports[0];
  const frame = document.querySelector("iframe");
  const child = new MessageChannel();
  const app = child.port1;
  let connected = false, started = false, latest = 0;
  function fail() {
    host.postMessage(false);
    host.close();
    app.close();
    frame.remove();
  }
  host.onmessage = ({ data }) => {
    latest = data.seq;
    app.postMessage(data);
  };
  app.onmessage = ({ data }) => {
    if (!started && data?.type === "ready" && data.protocol === protocol) {
      started = true;
      host.postMessage(0);
    } else if (data?.type === "problem") fail();
    else if (started && latest && data?.type === "frame" && data.seq === latest) {
      host.postMessage(latest);
      latest = 0;
    }
  };
  addEventListener("message", e => {
    if (connected || e.source !== frame.contentWindow || e.data?.studio !== "here") return;
    if (e.data.protocol !== protocol) return fail();
    connected = true;
    frame.contentWindow.postMessage({studio: "open", key}, "*", [child.port2]);
  });
  frame.srcdoc = html;
});
`;

const shell = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>html,body,iframe{border:0;display:block;margin:0;width:100%;height:100%;overflow:hidden}</style>
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" inert></iframe>
<script>${bridge}</script>`;

// Install before the first byte of app markup. WebRTC in particular is not
// controlled by connect-src. No page receives Studio events or credentials.
const guard = `<!DOCTYPE html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off"><script>
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "BroadcastChannel", "WebTransport", "WebSocket", "Worker", "SharedWorker", "EventSource"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
}
</script>`;

export function startAdaptive(frame: HTMLIFrameElement, live: Adaptive, initial: CloudValue[],
  ready: () => void, failed: () => void) {
  const cells = new Map(live.cells.map(cell => [cell.id, cell]));
  const channel = new MessageChannel();
  const host = channel.port1;
  let values = initial;
  let queued = false;
  let running = false, closed = false, first = true, seq = 0, pending = 0;
  let timer = window.setTimeout(fail, 15000);

  function stop() {
    closed = true;
    window.clearTimeout(timer);
    host.close();
    frame.removeEventListener("load", start);
    frame.remove();
  }
  function fail() {
    if (closed) return;
    stop();
    failed();
  }
  function start() {
    if (closed || !frame.contentWindow) return;
    frame.contentWindow.postMessage({
      html: guard + live.html, key: live.key, protocol: PROTOCOL,
    }, "*", [channel.port2]);
  }
  function update(next: CloudValue[]) {
    values = next;
    if (!running || closed) return;
    // At most one frame in flight. Slower GPUs can skip superseded values
    // without starving the acknowledgement timeout during a continuous drag.
    if (pending) { queued = true; return; }
    const take = Object.fromEntries(next.map(v => [v.id, v.value]));
    const changes: Change[] = [];
    for (const [id, value] of valuesOf(live.sheet, take, cells)) {
      const cell = cells.get(id);
      if (!cell) return fail();
      changes.push([cell.slot, value]);
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(fail, 8000);
    pending = ++seq;
    host.postMessage({ type: "set", seq, changes });
  }
  host.onmessage = ({ data }) => {
    if (closed) return;
    if (data === false) return fail();
    if (!running && data === 0) {
      running = true;
      update(values);
    } else if (pending && data === pending) {
      pending = 0;
      window.clearTimeout(timer);
      if (first) { first = false; ready(); }
      if (queued) { queued = false; update(values); }
    }
  };
  host.onmessageerror = fail;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("credentialless", "");
  frame.inert = true;
  frame.referrerPolicy = "no-referrer";
  frame.title = "Isolated app preview";
  frame.addEventListener("load", start, { once: true });
  frame.srcdoc = shell;
  return { update, stop };
}
