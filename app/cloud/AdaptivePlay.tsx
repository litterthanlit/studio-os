import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowUpDown, Orbit, SplitSquareHorizontal } from "lucide-react";
import type { CloudControl, CloudValue } from "@/lib/cloud/types";
import { startAdaptive, type Adaptive, type CameraMove } from "./adaptive-host";

type Tune = {
  values: CloudValue[];
  disabled: boolean;
  preview: (values?: CloudValue[]) => void;
  commit: (values: CloudValue[]) => void;
};
const bounded = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 1000) / 1000;

// Keep the rendered app at its checked viewport size, including on a phone.
// The transparent layer handles every gesture. Nothing typed or pressed on
// Studio's controls is passed into the app.
export function AdaptiveViewport({ live, values, showOriginal, width, height, ready, failed, cameraRef, transform }: {
  cameraRef: RefObject<((move: CameraMove) => void) | null>; transform: string;
  live: Adaptive; values: CloudValue[]; showOriginal: boolean;
  width: number; height: number; ready: () => void; failed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<ReturnType<typeof startAdaptive> | null>(null);
  const callbacks = useRef({ ready, failed });
  const [initial] = useState(values);
  useLayoutEffect(() => { callbacks.current = { ready, failed }; });
  useLayoutEffect(() => {
    const host = box.current!;
    const frame = document.createElement("iframe");
    frame.style.width = width + "px";
    frame.style.height = height + "px";
    frame.style.transformOrigin = "top left";
    const scale = () => { frame.style.transform = "scale(" + host.clientWidth / width + ")"; };
    const observer = new ResizeObserver(scale);
    observer.observe(host);
    try {
      api.current = startAdaptive(frame, live, initial,
        () => callbacks.current.ready(), () => callbacks.current.failed());
      cameraRef.current = api.current.camera;
      host.appendChild(frame);
      scale();
    } catch { callbacks.current.failed(); }
    return () => { observer.disconnect(); cameraRef.current = null; api.current?.stop(); api.current = null; frame.remove(); };
  }, [live, width, height, initial, cameraRef]);
  useLayoutEffect(() => {
    api.current?.update(showOriginal ? values.map(c => ({ ...c, value: 0 })) : values);
  }, [showOriginal, values]);
  return <div ref={box} className="ce-instrument" style={{ transform }} />;
}

export function DragSurface({ disabled, values, preview, commit, x, y }: Tune & {
  x: CloudControl; y?: CloudControl;
}) {
  const drag = useRef<{
    pointer: number; start: CloudValue[]; now: CloudValue[]; x: number; y: number; span: number;
  } | null>(null);
  function finish(id: number, save: boolean) {
    const d = drag.current;
    if (!d || d.pointer !== id) return;
    drag.current = null;
    preview();
    if (save && !disabled) commit(d.now);
  }
  return <div className="ce-gesture" data-testid="live-surface-drag" aria-hidden
    onPointerDown={(e) => {
      if (disabled || e.button !== 0 || drag.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const rect = e.currentTarget.getBoundingClientRect();
      drag.current = { pointer: e.pointerId, start: values, now: values,
        x: e.clientX, y: e.clientY, span: Math.min(340, rect.width / 2, rect.height / 1.5) };
    }}
    onPointerMove={(e) => {
      const d = drag.current;
      if (!d || d.pointer !== e.pointerId || disabled) return;
      d.now = d.start.map(c => {
        const delta = c.id === x.id ? e.clientX - d.x : c.id === y?.id ? d.y - e.clientY : 0;
        return delta ? { ...c, value: bounded(c.value + delta / d.span) } : c;
      });
      preview(d.now);
    }}
    onPointerUp={e => finish(e.pointerId, true)}
    onPointerCancel={e => finish(e.pointerId, false)}
    onLostPointerCapture={e => finish(e.pointerId, false)} />;
}

// Mouse, touch and keyboard use the same momentary controls. Losing the
// pointer, focus or the tab always releases a hold, including during Wander.
function Hold({ kind, disabled, begin, end }: {
  kind: "original" | "wander"; disabled: boolean; begin: () => void; end: () => void;
}) {
  const held = useRef<"key" | number | undefined>(undefined);
  const [pressed, setPressed] = useState(false);
  const compare = kind === "original";
  function release() {
    if (held.current === undefined) return;
    held.current = undefined;
    setPressed(false);
    end();
  }
  const last = useRef(release);
  useLayoutEffect(() => { last.current = release; });
  useEffect(() => { if (disabled) last.current(); }, [disabled]);
  useEffect(() => {
    const stop = () => last.current();
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, []);
  return <button className="ce-text-button" data-testid={"live-" + kind} disabled={disabled} aria-pressed={pressed}
    title={compare ? "Hold to compare with the original" : "Hold to explore new settings. Release to keep them."}
    onContextMenu={e => e.preventDefault()}
    onPointerDown={e => {
      if (disabled || e.button !== 0 || held.current !== undefined) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      held.current = e.pointerId; setPressed(true); begin();
    }}
    onPointerCancel={e => { if (held.current === e.pointerId) release(); }}
    onPointerUp={e => { if (held.current === e.pointerId) release(); }}
    onLostPointerCapture={e => { if (held.current === e.pointerId) release(); }}
    onKeyDown={e => {
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault();
      if (disabled || e.repeat || held.current !== undefined) return;
      held.current = "key"; setPressed(true); begin();
    }}
    onKeyUp={e => { if (held.current === "key" && (e.key === " " || e.key === "Enter")) release(); }}
    onBlur={release}>
    {compare ? <SplitSquareHorizontal size={15} /> : <Orbit size={15} />}
    {compare ? "Original" : "Wander"}
  </button>;
}

export function AdaptiveActions({ controls, axes, setAxes, disabled, values, preview, commit, compare }: Tune & {
  controls: CloudControl[]; axes: number[]; setAxes: (next: number[]) => void; compare: (on: boolean) => void;
}) {
  const drift = useRef<CloudValue[] | undefined>(undefined);
  const animation = useRef(0);
  useEffect(() => () => cancelAnimationFrame(animation.current), []);
  const [holding, hold] = useState<"original" | "wander">();
  function wander() {
    hold("wander");
    const start = performance.now();
    const phase = Math.random() * Math.PI * 2;
    const step = (now: number) => {
      const t = Math.max(0, now - start) / 1000;
      const amount = Math.min(1, t / 1.3);
      drift.current = values.map(({ id, value }, i) => {
        const angle = phase + i * 2.4 + t * (0.65 + 0.3 * Math.sin(i));
        const goal = 0.75 * Math.sin(angle) + 0.25 * Math.sin(angle * 2.3);
        return { id, value: bounded(value + (goal - value) * amount) };
      });
      preview(drift.current);
      animation.current = requestAnimationFrame(step);
    };
    animation.current = requestAnimationFrame(step);
  }
  function finish() {
    cancelAnimationFrame(animation.current);
    hold(undefined);
    preview();
    if (drift.current && !disabled) commit(drift.current);
    drift.current = undefined;
  }
  return <div className="ce-axes ce-row ce-panel">
    <span>Drag</span>
    {axes.map((index, i) => <label key={i} className="ce-row">
      {i ? <ArrowUpDown size={14} /> : <ArrowLeftRight size={14} />}
      <select aria-label={(i ? "Vertical" : "Horizontal") + " drag control"} value={index}
        disabled={disabled || !!holding || axes.length === 1}
        onChange={e => {
          const choice = Number(e.target.value);
          setAxes(axes.map((a, n) => n === i ? choice : a === choice ? index : a));
        }}>
        {controls.map((c, n) => <option key={c.id} value={n}>{c.label}</option>)}
      </select>
    </label>)}
    <span>Hold</span>
    <Hold kind="original" disabled={disabled || holding === "wander"}
      begin={() => { hold("original"); compare(true); }} end={() => { hold(undefined); compare(false); }} />
    <Hold kind="wander" disabled={disabled || holding === "original"} begin={wander} end={finish} />
  </div>;
}
