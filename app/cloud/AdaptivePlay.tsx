import { type PointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowUpDown, Orbit, SplitSquareHorizontal } from "lucide-react";
import type { CloudControl, CloudValue } from "@/lib/cloud/types";
import { startAdaptive, type Adaptive, type CameraMove } from "./adaptive-host";
import styles from "./adaptive.module.css";

type Tune = {
  values: CloudValue[];
  disabled: boolean;
  shaping: boolean;
  preview: (values?: CloudValue[]) => void;
  commit: (values: CloudValue[]) => void;
};
const span = (control: CloudControl) => (control.max - control.min) / 2;
function bounded(control: CloudControl, v: number) {
  const { min, max, step } = control;
  const snapped = min + Math.round((v - min) / step) * step;
  return Number(Math.max(min, Math.min(max, snapped)).toFixed(6));
}

// A timestamped sample takes over rendering while dragging. The final,
// untimed values release it back to sliders, comparison and undo.
type TuneRef = RefObject<((values: CloudValue[], at?: number) => void) | null>;

// Keep the rendered app at its checked viewport size, including on a phone.
// The transparent layer handles every gesture. Nothing typed or pressed on
// Studio's controls is passed into the app.
export function AdaptiveViewport({ live, values, showOriginal, width, height, ready, failed, cameraRef, tuneRef, transform }: {
  cameraRef: RefObject<((move: CameraMove) => void) | null>; transform: string;
  tuneRef: TuneRef;
  live: Adaptive; values: CloudValue[]; showOriginal: boolean;
  width: number; height: number; ready: () => void; failed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<ReturnType<typeof startAdaptive> | null>(null);
  const dragging = useRef(false);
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
      tuneRef.current = (next, at) => {
        dragging.current = at !== undefined;
        api.current?.update(next, at);
      };
      host.appendChild(frame);
      scale();
    } catch { callbacks.current.failed(); }
    return () => {
      observer.disconnect();
      cameraRef.current = null;
      tuneRef.current = null;
      api.current?.stop();
      api.current = null;
      frame.remove();
    };
  }, [live, width, height, initial, cameraRef, tuneRef]);
  useLayoutEffect(() => {
    if (showOriginal) api.current?.update(values.map(c => ({ ...c, value: 0 })));
    else if (!dragging.current) api.current?.update(values);
  }, [showOriginal, values]);
  return <div ref={box} className="ce-instrument" style={{ transform }} />;
}

type Sample = Pick<PointerEvent, "clientX" | "clientY" | "timeStamp">;
type Drag = {
  pointer: number; start: CloudValue[]; x: number; y: number; distance: number;
  horizontal: CloudControl; vertical?: CloudControl;
  frame?: number; pending?: Sample; moved?: boolean;
};

export type Spot = { x: number; y: number };
function position(e: PointerEvent<HTMLDivElement>): Spot {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
}
export function DragSurface({ disabled, shaping, values, preview, commit, x, y, tuneRef, pick, hint, at }: Tune & {
  x: CloudControl; y?: CloudControl; tuneRef: TuneRef;
  pick?: (p: Spot) => void; hint?: (p: Spot) => string | undefined;
  at?: (p: Spot) => CloudControl[] | undefined;
}) {
  const drag = useRef<Drag | null>(null);
  const [cursor, setCursor] = useState<Spot>();
  const [hover, setHover] = useState<Spot>();
  const spot = cursor ?? hover;
  const caption = spot && hint?.(spot);
  function tune(d: Drag, sample: Sample) {
    const { horizontal: x, vertical: y } = d;
    return d.start.map(c => {
      const axis = c.id === x.id ? x : c.id === y?.id ? y : undefined;
      if (!axis) return c;
      const pixels = axis === x ? sample.clientX - d.x : d.y - sample.clientY;
      return { ...c, value: bounded(axis, c.value + span(axis) * pixels / d.distance) };
    });
  }
  const end = useCallback((d: Drag, final: CloudValue[]) => {
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    drag.current = null;
    tuneRef.current?.(final);
    preview();
  }, [preview, tuneRef]);
  function finish(e: PointerEvent<HTMLDivElement>, save: boolean) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (!save || disabled) return end(d, d.start);
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) {
      drag.current = null;
      preview();
      pick?.(position(e));
      return;
    }
    const next = tune(d, e);
    end(d, next);
    commit(next);
  }
  useLayoutEffect(() => {
    if (disabled) return;
    const cancel = () => { if (drag.current) end(drag.current, drag.current.start); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("visibilitychange", cancel);
      cancel();
    };
  }, [disabled, end]);
  return <div className={"ce-gesture " + styles.surface} data-testid="live-surface-drag"
    tabIndex={pick && !disabled ? 0 : undefined} role="group"
    aria-label={pick ? "Point with arrow keys. Press Enter to select nearby controls." : "Drag to tune"}
    onBlur={() => setCursor(undefined)}
    onKeyDown={e => {
      if (!pick || disabled || shaping || e.metaKey || e.ctrlKey || e.altKey) return;
      const step = e.shiftKey ? .01 : .05;
      const { x, y } = cursor ?? { x: .5, y: .5 };
      if (e.key === "Enter" || e.key === " ") {
        pick({ x, y });
        setCursor(undefined);
      } else if (e.key === "ArrowLeft") setCursor({ x: Math.max(0, x - step), y });
      else if (e.key === "ArrowRight") setCursor({ x: Math.min(1, x + step), y });
      else if (e.key === "ArrowUp") setCursor({ x, y: Math.max(0, y - step) });
      else if (e.key === "ArrowDown") setCursor({ x, y: Math.min(1, y + step) });
      else return;
      e.preventDefault();
    }}
    onPointerDown={(e) => {
      if (disabled || shaping || e.button !== 0 || drag.current) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      setHover(undefined);
      setCursor(undefined);
      e.currentTarget.setPointerCapture(e.pointerId);
      const local = at?.(position(e));
      const horizontal = local?.[0] ?? x;
      const vertical = local ? local[1] : y;
      drag.current = { pointer: e.pointerId, start: values, horizontal, vertical,
        x: e.clientX, y: e.clientY, distance: Math.min(340, rect.width / 2, rect.height / 1.5) };
      // Claim the axes before a second finger can switch them or start Wander.
      preview(values);
    }}
    onPointerLeave={() => setHover(undefined)}
    onPointerMove={(e) => {
      const d = drag.current;
      if (!d && hint && !disabled && !shaping && e.pointerType === "mouse" && !e.buttons) {
        setHover(position(e));
        return;
      }
      if (!d || d.pointer !== e.pointerId || disabled) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      d.moved = true;
      d.pending = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp };
      if (d.frame !== undefined) return;
      // Respond to the first move immediately. Until the next paint only
      // keep the newest sample. Pointerup always commits its own position.
      function flush() {
        if (!d || drag.current !== d) return;
        if (!d.pending) { d.frame = undefined; return; }
        const next = tune(d, d.pending);
        // The sandbox can draw without waiting for React to render the knobs.
        tuneRef.current?.(next, d.pending.timeStamp);
        preview(next);
        d.pending = undefined;
        d.frame = requestAnimationFrame(flush);
      }
      flush();
    }}
    onPointerUp={e => finish(e, true)}
    onPointerCancel={e => finish(e, false)}
    onLostPointerCapture={e => finish(e, false)}>
    {spot && !disabled && !shaping && (cursor || caption) && <div className={styles.marker}
      style={{ left: spot.x * 100 + "%", top: spot.y * 100 + "%" }}>
      {caption && <span className={styles.tooltip} data-left={spot.x > .5} data-up={spot.y > .7}>{caption}</span>}
    </div>}
  </div>;
}

// Mouse, touch and keyboard use the same momentary controls. Losing the
// pointer, focus or the tab always releases a hold, including during Wander.
export function Hold({ kind, label, disabled, begin, end }: {
  kind: "original" | "wander" | "variation"; label?: string; disabled: boolean; begin: () => void; end: () => void;
}) {
  const held = useRef<"key" | number | undefined>(undefined);
  const [pressed, setPressed] = useState(false);
  const compare = kind !== "wander";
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
    title={label ? "Hold to preview " + label : compare ? "Hold to compare with the original" : "Hold to explore new settings. Release to keep them."}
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
    {label ? "Hold idea" : compare ? "Original" : "Wander"}
  </button>;
}

export function AdaptiveActions({ controls, axes, setAxes, disabled, shaping, values, preview, commit, compare }: Tune & {
  controls: CloudControl[]; axes: number[]; setAxes: (next: number[]) => void; compare?: (on: boolean) => void;
}) {
  const drift = useRef<CloudValue[] | undefined>(undefined);
  const animation = useRef(0);
  useEffect(() => () => cancelAnimationFrame(animation.current), []);
  const [holding, hold] = useState<"original" | "wander">();
  const dragging = shaping && !holding;
  function wander() {
    hold("wander");
    preview(values);
    const start = performance.now();
    const phase = Math.random() * Math.PI * 2;
    const step = (now: number) => {
      const t = Math.max(0, now - start) / 1000;
      const amount = Math.min(1, t / 1.3);
      drift.current = values.map((entry, i) => {
        const { id, value } = entry;
        const control = controls.find(c => c.id === id);
        if (!control) return entry;
        const angle = phase + i * 2.4 + t * (0.65 + 0.3 * Math.sin(i));
        const wave = 0.75 * Math.sin(angle) + 0.25 * Math.sin(angle * 2.3);
        const goal = control.min + span(control) * (1 + wave);
        return { id, value: bounded(control, value + (goal - value) * amount) };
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
  return <div className={"ce-axes ce-row ce-panel " + styles.axes} data-compact={!compare}>
    <span>Drag</span>
    {axes.map((index, i) => <label key={i} className="ce-row">
      {i ? <ArrowUpDown size={14} /> : <ArrowLeftRight size={14} />}
      <select aria-label={(i ? "Vertical" : "Horizontal") + " drag control"} value={index} title={controls[index].label}
        disabled={disabled || shaping || !!holding || controls.length === 1}
        onChange={e => {
          const choice = Number(e.target.value);
          setAxes(axes.map((a, n) => n === i ? choice : a === choice ? index : a));
        }}>
        {controls.map((c, n) => <option key={c.id} value={n}>{c.label}</option>)}
      </select>
    </label>)}
    {compare && <><span>Hold</span>
    <Hold kind="original" disabled={disabled || dragging || holding === "wander"}
      begin={() => { hold("original"); compare(true); }} end={() => { hold(undefined); compare(false); }} />
    <Hold kind="wander" disabled={disabled || dragging || holding === "original"} begin={wander} end={finish} /></>}
  </div>;
}
