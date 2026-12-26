import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ChatPrompt } from "./ChatPrompt";
import { Check, Lasso, MapPin, RotateCcw, SquareDashed, Trash2, X } from "lucide-react";
import { markBounds, visiblePin } from "@/lib/cloud/mark";
import type { CloudAnnotation, CloudMark, CloudSession, CloudTarget, MarkPoint } from "@/lib/cloud/types";
import type { Send } from "./useCloudSession";

type Mode = CloudMark["kind"];
type Box = Pick<CloudTarget, "x" | "y" | "width" | "height">;

export type MarkLayer = {
  mode?: Mode;
  draft?: CloudMark;
  pins: CloudAnnotation[];
  finish: (mark: CloudMark) => void;
  inspect: (id: string) => void;
  cancel: () => void;
};

export function MarkToolbar({ mode, set }: { mode: Mode; set: (mode?: Mode) => void }) {
  return <div className="ce-row ce-panel ce-mark-tools" role="group" aria-label="Annotate preview">
    <button className="ce-text-button" aria-pressed={mode === "pin"} onClick={() => set("pin")}><MapPin size={15} />Pin</button>
    <button className="ce-text-button" aria-pressed={mode === "box"} onClick={() => set("box")}><SquareDashed size={15} />Box</button>
    <button className="ce-text-button" aria-pressed={mode === "lasso"} onClick={() => set("lasso")}><Lasso size={15} />Lasso</button>
    <button aria-label="Stop annotating" onClick={() => set()}><X size={15} /></button>
  </div>;
}

function location([x, y]: MarkPoint, view: Box) {
  return { left: ((x - view.x) / view.width * 100) + "%", top: ((y - view.y) / view.height * 100) + "%" };
}

function badge([x, y]: MarkPoint, view: Box) {
  if (x < view.x || y < view.y || x >= view.x + view.width || y >= view.y + view.height)
    return { display: "none" };
  const { left, top } = location([x, y], view);
  return { left: "clamp(14px, " + left + ", 100% - 14px)", top: "clamp(14px, " + top + ", 100% - 14px)" };
}

function Shape({ mark }: { mark: CloudMark }) {
  const { x, y, width, height } = markBounds(mark);
  if (mark.kind === "pin") return <circle cx={x} cy={y} r={5} />;
  if (mark.kind === "box") return <rect x={x} y={y} width={width} height={height} />;
  return <polygon points={mark.points.map(p => p.join(",")).join(" ")} />;
}

// Keep the original samples in PNG pixels until the gesture is finished.
// The same bounded path is shown to the person and sent to the agent.
function gesture(kind: Mode, points: MarkPoint[]): CloudMark {
  const count = kind === "pin" ? 1 : kind === "box" ? 2 : Math.min(points.length, 64);
  return { kind, points: Array.from({ length: count }, (_, i) =>
    points[Math.round((points.length - 1) * i / Math.max(1, count - 1))]) };
}

export function Marks({ view, mode, draft, pins, cancel, finish, inspect }: MarkLayer & { view: Box }) {
  const input = useRef<HTMLButtonElement>(null);
  const stroke = useRef<MarkPoint[]>([]);
  const [cursor, setCursor] = useState<MarkPoint>();
  const [sketch, setSketch] = useState<CloudMark>();
  useEffect(() => { if (mode) input.current?.focus({ preventScroll: true }); }, [mode]);

  function pixel(x: number, y: number): MarkPoint {
    const clamp = (n: number, start: number, size: number) =>
      Math.max(Math.ceil(start), Math.min(Math.ceil(start + size) - 1, Math.round(n)));
    return [clamp(x, view.x, view.width), clamp(y, view.y, view.height)];
  }
  function position(e: PointerEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return pixel(view.x + (e.clientX - r.left) * view.width / r.width,
      view.y + (e.clientY - r.top) * view.height / r.height);
  }
  function reset() {
    stroke.current = [];
    setSketch(undefined);
  }
  function sample(point: MarkPoint, done: boolean) {
    if (!mode) return;
    const points = stroke.current;
    const last = points.at(-1);
    if (!last || point[0] !== last[0] || point[1] !== last[1]) points.push(point);
    if (points.length > 512) stroke.current = points.filter((_, i) => i % 2 === 0);
    const mark = gesture(mode, points);
    if (!done) return setSketch(mark);
    reset();
    const box = markBounds(mark);
    finish(!box.width || !box.height || (mode === "lasso" && points.length < 3)
      ? { kind: "pin", points: [point] } : mark);
  }
  const pending = draft ?? sketch;
  return <>
    <svg className="ce-mark-lines" aria-hidden="true" viewBox={[view.x, view.y, view.width, view.height].join(" ")} preserveAspectRatio="none">
      {pins.map(pin => <Shape key={pin.id} mark={pin} />)}
      {pending && <Shape mark={pending} />}
    </svg>
    {pins.map(pin => <button key={pin.id} className="ce-mark-badge" style={badge(pin.points[0], view)}
      title={pin.text} disabled={!!draft || !!mode} onClick={() => inspect(pin.id)}
      aria-label={"Show pin " + pin.number}>{pin.number}</button>)}
    {pending && <span className="ce-mark-dot" style={location(pending.points[0], view)} />}
    {mode && <button className="ce-mark-input" aria-label="Mark this preview" ref={input}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setCursor(undefined);
        reset();
        sample(position(e), false);
      }}
      onPointerMove={e => {
        if (e.isPrimary && e.currentTarget.hasPointerCapture(e.pointerId) && mode !== "pin") sample(position(e), false);
      }}
      onPointerUp={e => {
        if (e.isPrimary && e.currentTarget.hasPointerCapture(e.pointerId)) sample(position(e), true);
      }}
      onPointerCancel={reset} onLostPointerCapture={reset}
      onKeyDown={e => {
        if (e.key === "Escape") { cancel(); return; }
        const [x, y] = cursor ?? pixel(view.x + view.width / 2, view.y + view.height / 2);
        const step = e.shiftKey ? 1 : 10;
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          sample([x, y], mode === "pin" || (mode === "box" ? !!stroke.current.length : e.key === "Enter"));
        } else if (e.key.startsWith("Arrow")) {
          e.preventDefault();
          setCursor(pixel(x + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0),
            y + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0)));
        }
      }}>
      {cursor && <span className="ce-mark-dot" style={location(cursor, view)} />}
    </button>}
  </>;
}

type PinPanel = { session: CloudSession; send: Send; busy: boolean; capture?: string };

export function PinList({ session, busy, send, capture, focus }: PinPanel & { focus?: { id: string } }) {
  const list = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focus || !list.current) return;
    list.current.open = true;
    const item = list.current.querySelector<HTMLElement>('[data-pin="' + focus.id + '"]');
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: "nearest" });
  }, [focus]);
  const pins = session.annotations ?? [];
  if (!pins.length) return null;
  function title(id: string | null) {
    return session.options.find(o => o.id === id)?.title ?? "Original";
  }
  return <details ref={list} className="ce-pin-list">
    <summary>Pins · {pins.filter(p => !p.resolved).length} open</summary>
    {pins.map(pin => {
      const current = visiblePin(pin, session, capture);
      return <div key={pin.id} data-pin={pin.id} tabIndex={-1} className="ce-pin-item">
        <p>#{pin.number} · {title(pin.optionId)} · {pin.section ?? pin.target?.label ?? pin.kind}
          {!current && " · Earlier view"}</p>
        <div>{pin.text}</div>
        {current && !pin.resolved && !session.draft && <ChatPrompt pin={pin.number} />}
        {pin.resolved && <p>{pin.resolved.by === "agent" ? "Agent addressed in " + title(pin.resolved.optionId) : "Resolved"}</p>}
        {!session.draft && <div className="ce-row">
          <button className="ce-text-button" disabled={busy} onClick={() => send({ action: "pin_status", id: pin.id, state: pin.resolved ? "open" : "resolved" })}>
            {pin.resolved ? <><RotateCcw size={14} />Reopen</> : <><Check size={14} />Resolve</>}
          </button>
          <button aria-label={"Remove pin " + pin.number} disabled={busy}
            onClick={() => send({ action: "pin_status", id: pin.id, state: "remove" })}><Trash2 size={14} /></button>
        </div>}
      </div>;
    })}
  </details>;
}
