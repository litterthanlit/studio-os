import { valuesAt } from "@/packages/instrument/src/control";
import { PROTOCOL, type Change } from "@/packages/instrument/src/protocol";
import type { LiveSurface } from "@/lib/cloud/live";
import type { CloudValue } from "@/lib/cloud/types";
import { lockPage } from "./adaptive-lock";

export type CameraMove = { kind: "drag"; x: number; y: number } | { kind: "zoom"; delta: number };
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
  let connected = false, started = false;
  const pending = [];
  function fail() {
    host.postMessage(false);
    host.close();
    app.close();
    frame.remove();
  }
  host.onmessage = ({ data }) => {
    if (started && data.studioCamera) {
      frame.contentWindow.postMessage({ studioCamera: data.studioCamera }, "*");
      return;
    }
    pending.push(data.seq);
    app.postMessage(data);
  };
  app.onmessage = ({ data }) => {
    if (!started && data?.type === "ready" && data.protocol === protocol) {
      started = true;
      host.postMessage(0);
    } else if (data?.type === "problem") fail();
    else if (started && data?.type === "frame") {
      // The page can fold two sets into one draw. Echo only sequence
      // numbers that came from the host, never a payload from the page.
      const index = pending.indexOf(data.seq);
      if (index >= 0) {
        host.postMessage(pending[index]);
        pending.splice(0, index + 1);
      }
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

// Runs before the app. adaptive-lock.ts covers the frames an app can make
// inside its own page. No page receives Studio events or credentials.
const guard = `
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "BroadcastChannel", "WebTransport", "WebSocket", "Worker", "SharedWorker", "EventSource"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
}
// Keep the actual pointer, clicks and keyboard outside both inert frames.
// Each drag step begins at the center of the largest canvas. No client
// coordinates, pointer IDs, key states or host events cross this boundary.
addEventListener("message", event => {
  const cmd = event.data?.studioCamera;
  if (event.source !== parent || !cmd) return;
  event.stopImmediatePropagation();
  let canvas, area = 0;
  for (const element of document.querySelectorAll("canvas")) {
    const rect = element.getBoundingClientRect();
    const visible = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) *
      Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
    if (visible > area) { canvas = element; area = visible; }
  }
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  const clientX = r.left + r.width / 2, clientY = r.top + r.height / 2;
  const center = { clientX, clientY, bubbles: true, cancelable: true };
  if (cmd.kind === "zoom" && Number.isFinite(cmd.delta) && Math.abs(cmd.delta) <= 500) {
    canvas.dispatchEvent(new WheelEvent("wheel", { ...center, deltaY: cmd.delta }));
  }
  if (cmd.kind !== "drag" || !Number.isFinite(cmd.x) || !Number.isFinite(cmd.y) ||
      Math.abs(cmd.x) > .5 || Math.abs(cmd.y) > .5 || !(cmd.x || cmd.y)) return;
  const id = 1001;
  const pointer = { ...center, pointerId: id, pointerType: "mouse", isPrimary: true, buttons: 1 };
  // Synthetic pointers have no OS capture. Emulate it for just this step,
  // including camera libraries which require capture before tracking a drag.
  const saved = new Map();
  let captured = false;
  try {
    for (const [name, value] of Object.entries({
      setPointerCapture: () => { captured = true; }, hasPointerCapture: () => captured,
      releasePointerCapture: () => { captured = false; }
    })) {
      saved.set(name, Object.getOwnPropertyDescriptor(canvas, name));
      Object.defineProperty(canvas, name, { configurable: true, value });
    }
    const moved = { ...pointer, clientX: clientX + cmd.x * r.width, clientY: clientY + cmd.y * r.height };
    canvas.dispatchEvent(new PointerEvent("pointerdown", pointer));
    canvas.dispatchEvent(new PointerEvent("pointermove", moved));
    canvas.dispatchEvent(new PointerEvent("pointerup", { ...moved, buttons: 0 }));
  } finally {
    for (const [name, previous] of saved) {
      if (previous) Object.defineProperty(canvas, name, previous);
      else delete canvas[name];
    }
  }
});
`;
const head = `<meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">`;

export function startAdaptive(frame: HTMLIFrameElement, live: Adaptive, initial: CloudValue[],
  ready: () => void, failed: () => void) {
  const cells = new Map(live.cells.map(cell => [cell.id, cell]));
  const channel = new MessageChannel();
  const host = channel.port1;
  let values = initial;
  const sent = new Map<string, number>();
  const slots = new Map<number, string | number>();
  const shader = live.cells.some(c => c.lang === "glsl") &&
    !Object.values(live.sheet.bindings).some(b => b.how === "replay");
  const pending = new Map<number, number | undefined>();
  let queuedAt: number | undefined;
  let queued = false, interactive = false;
  let running = false, closed = false, first = true, seq = 0;
  let cameraFrame: number | null = null;
  let dx = 0, dy = 0, zoom = 0;
  let timer: number;

  // Browsers suspend animation frames in hidden tabs. A pending reset or
  // release must get a chance to draw when the designer comes back.
  function watch() {
    window.clearTimeout(timer);
    if (closed || document.hidden) return;
    if (!running) timer = window.setTimeout(fail, 15000);
    else if (pending.size) timer = window.setTimeout(fail, 8000);
  }

  function stop() {
    closed = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", watch);
    pending.clear();
    if (cameraFrame !== null) cancelAnimationFrame(cameraFrame);
    host.close();
    frame.removeEventListener("load", start);
    frame.remove();
  }
  function fail() {
    if (closed) return;
    stop();
    failed();
  }
  async function start() {
    let html: string;
    try { html = await lockPage(head + live.html, guard); } catch { return fail(); }
    if (closed || !frame.contentWindow) return;
    frame.contentWindow.postMessage({
      html, key: live.key, protocol: PROTOCOL,
    }, "*", [channel.port2]);
  }
  function update(next: CloudValue[], inputTime?: number) {
    if (closed) return;
    values = next;
    queuedAt = inputTime;
    if (!running || queued) return;
    queued = true;
    queueMicrotask(flush);
  }
  function flush() {
    if (closed || !queued) return;
    // A continuous shader can accept a newer uniform while the previous
    // frame draws. Replaying a whole drawing is expensive, so wait for it
    // to finish. Under pressure retain just one latest, unsent snapshot.
    if (pending.size >= (shader && !first ? 2 : 1)) return;
    queued = false;
    const next = values;
    const at = queuedAt;
    const changes: Change[] = [];
    // Validated controls own disjoint cells. Avoid recomputing colors and
    // replaying setup when a different axis changed or a drag hit its limit.
    for (const control of live.sheet.controls) {
      const position = next.find(v => v.id === control.id)?.value ?? 0;
      if (!Number.isFinite(position) || Math.abs(position) > 1) return fail();
      if (sent.get(control.id) === position) continue;
      sent.set(control.id, position);
      for (const [id, value] of valuesAt(control, position, cells, live.sheet.limits)) {
        const cell = cells.get(id);
        if (!cell) return fail();
        if (slots.get(cell.slot) === value) continue;
        slots.set(cell.slot, value);
        changes.push([cell.slot, value]);
      }
    }
    const moving = shader && at !== undefined;
    // A release can carry exactly the same numbers as the last movement.
    // Always settle a shader at full resolution, even in that case.
    if (!first && !changes.length && !(interactive && !moving)) return;
    interactive = moving;
    pending.set(++seq, at);
    if (pending.size === 1) watch();
    host.postMessage({ type: "set", seq, changes, interactive });
  }
  host.onmessage = ({ data }) => {
    if (closed) return;
    if (data === false) return fail();
    if (!running && data === 0) {
      running = true;
      update(values);
    } else if (pending.has(data)) {
      const pendingAt = pending.get(data);
      for (const id of pending.keys()) if (id <= data) pending.delete(id);
      watch();
      // Local User Timing only. The acknowledgement follows the app's draw
      // callbacks. It can't tell us when the compositor presented the pixels.
      if (pendingAt !== undefined && pendingAt >= 0 && pendingAt <= performance.now()) {
        performance.clearMeasures("studio:adaptive-drag-frame");
        performance.measure("studio:adaptive-drag-frame", { start: pendingAt });
      }
      if (first) { first = false; ready(); }
      flush();
    }
  };
  host.onmessageerror = fail;
  document.addEventListener("visibilitychange", watch);
  watch();
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("credentialless", "");
  frame.inert = true;
  frame.referrerPolicy = "no-referrer";
  frame.title = "Isolated app preview";
  frame.addEventListener("load", start, { once: true });
  frame.srcdoc = shell;
  // Never send the caller's object or a stream of raw pointer samples. The
  // canvas sees at most one bounded relative drag and wheel step per frame.
  const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n));
  function flushCamera() {
    cameraFrame = null;
    if (closed) return;
    if (dx || dy) host.postMessage({ studioCamera: { kind: "drag", x: dx, y: dy } });
    if (zoom) host.postMessage({ studioCamera: { kind: "zoom", delta: zoom } });
    dx = dy = zoom = 0;
  }
  function camera(move: CameraMove) {
    if (closed || !running || first) return;
    if (move.kind === "drag" && Number.isFinite(move.x) && Number.isFinite(move.y)) {
      dx = clamp(dx + move.x, .5);
      dy = clamp(dy + move.y, .5);
    } else if (move.kind === "zoom" && Number.isFinite(move.delta)) {
      zoom = clamp(zoom + move.delta, 500);
    } else return;
    if (cameraFrame === null) cameraFrame = requestAnimationFrame(flushCamera);
  }
  return { update, stop, camera };
}
