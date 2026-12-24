import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { Hand, Minus, Orbit, Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { CameraMove } from "./adaptive-host";

type Mode = "Tune" | "Pan" | "Orbit";
type Point = { x: number; y: number };
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));
const home = { x: 0, y: 0, scale: 1 };

// Pan is a local view transform. Orbit is a request to the canvas inside the
// sandbox. Neither enters the edit history or changes the captured parameters.
export function useNavigation() {
  const [mode, change] = useState<Mode>("Tune");
  const [view, setView] = useState(home);
  const camera = useRef<((move: CameraMove) => void) | null>(null);
  const orbit = mode === "Orbit";
  function move(dx: number, dy: number) {
    if (orbit) camera.current?.({ kind: "drag", x: dx, y: dy });
    else setView(v => ({ ...v, x: clamp(v.x + dx, v.scale * .5), y: clamp(v.y + dy, v.scale * .5) }));
  }
  function zoom(delta: number, x = 0, y = 0) {
    if (orbit) camera.current?.({ kind: "zoom", delta: clamp(delta, 500) });
    else setView(v => {
      const scale = Math.max(.5, Math.min(6, v.scale * Math.exp(-delta / 450)));
      const ratio = scale / v.scale;
      return { scale, x: clamp(x + (v.x - x) * ratio, scale * .5), y: clamp(y + (v.y - y) * ratio, scale * .5) };
    });
  }
  const transform = `translate(${view.x * 100}%,${view.y * 100}%) scale(${view.scale})`;
  return { mode, change, move, zoom, transform, camera, scale: view.scale, fit: () => setView(home) };
}
type Navigation = ReturnType<typeof useNavigation>;

export function ModePicker({ nav, orbit, disabled }: { nav: Navigation; orbit: boolean; disabled: boolean }) {
  return <div className="ce-modes ce-row ce-panel" role="group" aria-label="Drag mode">
    {(["Tune", "Pan", "Orbit"] as const).map(mode => {
      if (mode === "Orbit" && !orbit) return null;
      const Icon = mode === "Orbit" ? Orbit : mode === "Pan" ? Hand : SlidersHorizontal;
      return <button key={mode} className="ce-text-button" disabled={disabled} aria-pressed={nav.mode === mode}
        onClick={() => nav.change(mode)}><Icon size={14} />{mode}</button>;
    })}
  </div>;
}

export function NavigationBar({ nav, restart, disabled }: { nav: Navigation; restart: () => void; disabled: boolean }) {
  const orbit = nav.mode === "Orbit";
  return <div className="ce-axes ce-row ce-panel ce-navigation">
    <p>{orbit ? "Drag to rotate" : "Drag to pan"} <span>· Scroll or pinch to zoom</span></p>
    <button disabled={disabled} aria-label="Zoom out" onClick={() => nav.zoom(100)}><Minus size={16} /></button>
    {!orbit && <output>{Math.round(nav.scale * 100)}%</output>}
    <button disabled={disabled} aria-label="Zoom in" onClick={() => nav.zoom(-100)}><Plus size={16} /></button>
    <button className="ce-text-button" disabled={disabled} title={orbit ? "Restart the preview with your current settings" : "Fit preview"}
      onClick={() => { nav.fit(); if (orbit) restart(); }}><RotateCcw size={14} />{orbit ? "Restart view" : "Fit"}</button>
  </div>;
}

function wheelListener(el: HTMLElement, latest: RefObject<Navigation>) {
  function wheel(e: WheelEvent) {
    if (e.metaKey) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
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
    role="group" aria-label={nav.mode + " with arrow keys. Use plus and minus to zoom."}
    onKeyDown={e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case "ArrowLeft": nav.move(-.04, 0); break;
        case "ArrowRight": nav.move(.04, 0); break;
        case "ArrowDown": nav.move(0, .04); break;
        case "ArrowUp": nav.move(0, -.04); break;
        case "+": case "=": nav.zoom(-100); break;
        case "-": nav.zoom(100); break;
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
        if (from > 1 && to > 1) nav.zoom(450 * Math.log(from / to),
          ((x + other.x) / 2 - rect.left) / rect.width - .5,
          ((y + other.y) / 2 - rect.top) / rect.height - .5);
      }
    }}
    onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} />;
}
