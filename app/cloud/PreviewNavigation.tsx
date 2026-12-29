import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { Hand, Minus, Orbit, Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { isPreviewView, maxPreviewScale, minPreviewScale, type PreviewView } from "@/lib/cloud/preview-view";
import type { CameraMove } from "./adaptive-host";
import styles from "./adaptive.module.css";

type Mode = "Tune" | "Pan" | "Orbit";
type Point = { x: number; y: number };
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));
const home = { x: 0, y: 0, scale: 1 };

const hints = {
  Tune: "Tap a detail to find controls. Drag to tune.",
  Pan: "Move and zoom the preview. Captures save this view.",
  Orbit: "Rotate the app’s camera. Orbit is temporary.",
};

// Only the local transform is restorable. The sandbox owns its camera.
// Neither kind of movement changes the controls or their undo history.
export function useNavigation(initial?: PreviewView) {
  const [mode, change] = useState<Mode>("Tune");
  const [view, setView] = useState(() => isPreviewView(initial) ? initial : home);
  const latest = useRef(view);
  const frame = useRef<number | null>(null);
  const camera = useRef<((move: CameraMove) => void) | null>(null);
  const [rotated, setRotated] = useState(false);
  const orbit = mode === "Orbit";
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  // Accumulate all deltas but render at most once per frame. A capture made
  // before the next paint still sees the final position.
  function pan(x: number, y: number, scale: number) {
    latest.current = { x: clamp(x, scale / 2), y: clamp(y, scale / 2), scale };
    if (frame.current === null) frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setView(latest.current);
    });
  }
  function restore(saved?: PreviewView) {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    latest.current = isPreviewView(saved) ? saved : home;
    setView(latest.current);
  }
  function move(dx: number, dy: number) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (orbit) { setRotated(true); return camera.current?.({ kind: "drag", x: dx, y: dy }); }
    const v = latest.current;
    pan(v.x + dx, v.y + dy, v.scale);
  }
  function zoom(delta: number, x = 0, y = 0) {
    if (!Number.isFinite(delta) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (orbit) { setRotated(true); return camera.current?.({ kind: "zoom", delta }); }
    const v = latest.current;
    const scale = Math.max(minPreviewScale, Math.min(maxPreviewScale, v.scale * Math.exp(-delta / 450)));
    if (scale === v.scale) return;
    const ratio = scale / v.scale;
    pan(x + (v.x - x) * ratio, y + (v.y - y) * ratio, scale);
  }
  const transform = `translate(${view.x * 100}%,${view.y * 100}%) scale(${view.scale})`;
  return { mode, change, move, zoom, transform, camera, rotated, resetCamera: () => setRotated(false), scale: view.scale,
    fit: () => restore(), snapshot: () => ({ ...latest.current }), restore };
}
type Navigation = ReturnType<typeof useNavigation>;

export function ModePicker({ nav, orbit, disabled }: { nav: Navigation; orbit: boolean; disabled: boolean }) {
  return <div className={"ce-modes ce-row ce-panel " + styles.modes} role="group" aria-label="Drag mode">
    {(["Tune", "Pan", "Orbit"] as const).map(mode => {
      if (mode === "Orbit" && !orbit) return null;
      const Icon = mode === "Orbit" ? Orbit : mode === "Pan" ? Hand : SlidersHorizontal;
      return <button key={mode} className="ce-text-button" title={hints[mode]} disabled={disabled} aria-pressed={nav.mode === mode}
        onClick={() => nav.change(mode)}><Icon size={14} />{mode}</button>;
    })}
  </div>;
}

export function NavigationBar({ nav, restart, disabled }: { nav: Navigation; restart: () => void; disabled: boolean }) {
  const orbit = nav.mode === "Orbit";
  return <div className="ce-axes ce-row ce-panel ce-navigation">
    <p>{orbit ? "Drag to rotate" : "Drag to pan"} <span>· Scroll or pinch to zoom{orbit && " · Orbit is temporary"}</span></p>
    <button disabled={disabled || (!orbit && nav.scale <= minPreviewScale)} aria-label="Zoom out" onClick={() => nav.zoom(100)}><Minus size={16} /></button>
    {!orbit && <output aria-label="Preview zoom" aria-live="off">{Math.round(nav.scale * 100)}%</output>}
    <button disabled={disabled || (!orbit && nav.scale >= maxPreviewScale)} aria-label="Zoom in" onClick={() => nav.zoom(-100)}><Plus size={16} /></button>
    <button className="ce-text-button" disabled={disabled} title={orbit ? "Restart the preview with your current settings" : "Fit preview"}
      onClick={() => { nav.fit(); if (orbit) restart(); }}><RotateCcw size={14} />{orbit ? "Restart view" : "Fit"}</button>
  </div>;
}

function wheelListener(el: HTMLElement, latest: RefObject<Navigation>) {
  function wheel(e: WheelEvent) {
    if (e.metaKey) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
    latest.current.zoom(e.deltaY * unit * (e.ctrlKey ? 5 : 1),
      (e.clientX - rect.left) / rect.width - .5, (e.clientY - rect.top) / rect.height - .5);
  }
  el.addEventListener("wheel", wheel, { passive: false });
  return () => el.removeEventListener("wheel", wheel);
}

export function NavigationSurface({ nav }: { nav: Navigation }) {
  const el = useRef<HTMLDivElement>(null);
  const latest = useRef(nav);
  const fingers = useRef(new Map<number, Point>());
  useLayoutEffect(() => { latest.current = nav; });
  useLayoutEffect(() => wheelListener(el.current!, latest), []);
  const up = (e: PointerEvent) => { fingers.current.delete(e.pointerId); };
  return <div ref={el} className="ce-gesture ce-navigate" data-testid="live-navigation" tabIndex={0}
    role="group" aria-label={nav.mode + " with arrow keys. Use plus and minus to zoom." +
      (nav.mode === "Pan" ? " Press Home to fit." : "")}
    onKeyDown={e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const step = e.shiftKey ? .01 : .04;
      switch (e.key) {
        case "ArrowLeft": nav.move(-step, 0); break;
        case "ArrowRight": nav.move(step, 0); break;
        case "ArrowDown": nav.move(0, step); break;
        case "ArrowUp": nav.move(0, -step); break;
        case "+": case "=": nav.zoom(-100); break;
        case "-": nav.zoom(100); break;
        case "Home": case "0":
          if (nav.mode !== "Pan") return;
          nav.fit();
          break;
        default: return;
      }
      e.preventDefault();
    }}
    onPointerDown={e => {
      if (e.button !== 0 || fingers.current.size >= 2) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }}
    onPointerMove={e => {
      const points = fingers.current;
      const prev = points.get(e.pointerId);
      if (!prev) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = e.clientX, y = e.clientY;
      points.set(e.pointerId, { x, y });
      if (points.size === 1) {
        nav.move((x - prev.x) / rect.width, (y - prev.y) / rect.height);
      } else {
        const other = Array.from(points.entries()).find(([id]) => id !== e.pointerId)![1];
        const from = Math.hypot(prev.x - other.x, prev.y - other.y);
        const to = Math.hypot(x - other.x, y - other.y);
        // Keep the content under the midpoint even as both fingers travel.
        if (from > 1 && to > 1) nav.zoom(450 * Math.log(from / to),
          ((prev.x + other.x) / 2 - rect.left) / rect.width - .5,
          ((prev.y + other.y) / 2 - rect.top) / rect.height - .5);
        if (nav.mode === "Pan") nav.move((x - prev.x) / (2 * rect.width), (y - prev.y) / (2 * rect.height));
      }
    }}
    onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} />;
}
