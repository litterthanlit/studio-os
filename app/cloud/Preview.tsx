import { useEffect, useRef, useState } from "react";
import type { CloudControl, CloudFrame, CloudOption, CloudTarget } from "@/lib/cloud/types";
import { instantHint } from "./instant";
import { Marks, type MarkLayer } from "./Marks";

export function displayValue(control: CloudControl, value: number) {
  const scale = control.unit === "scale";
  const suffix = { scale: "%", px: " px", ms: " ms", "%": "%", deg: "°", number: "" }[control.unit];
  return Number((scale ? value * 100 : value).toFixed(4)) + suffix;
}

type Origin = { revision: number; targetKey?: string };
export type Change = Origin & { id: string; value: number };
export type Shaping = {
  revision: number;
  targetKey?: string;
  disabled: boolean;
  change?: Change;
  preview: (change?: Change) => void;
  commit: (change: Change) => void;
};

export function Slider({ control, revision, targetKey, disabled, change, preview, commit, readout }: Shaping & {
  control: CloudControl;
  readout?: (id: string, value: number) => { text: string; swatch?: string; description?: string };
}) {
  const editing = change?.id === control.id;
  const value = editing ? change.value : control.value;
  const display = readout?.(control.id, value);
  const text = display?.text ?? displayValue(control, value);
  const origin = useRef<Origin | null>(null);
  function finish() {
    origin.current = null;
    if (editing && !disabled) commit(change);
  }
  return <label className="ce-slider" title={display && control.label + " · " + (display.description ?? text)}>
    <span className="ce-fill" style={{ width: `${100 * (value - control.min) / (control.max - control.min)}%` }} />
    <span className="ce-cut">{control.label}</span>
    <span>{display?.swatch && <i aria-hidden className="ce-swatch" style={{ backgroundColor: display.swatch }} />}{text}</span>
    <input
      type="range" min={control.min} max={control.max} step={control.step}
      aria-label={control.label} aria-valuetext={display?.description ?? text}
      value={value} disabled={disabled} data-testid={"cloud-control-" + control.id}
      onPointerDown={(e) => { origin.current = { revision, targetKey }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onChange={(e) => preview({ ...(origin.current ?? { revision, targetKey }), id: control.id, value: e.currentTarget.valueAsNumber })}
      onPointerCancel={() => { origin.current = null; preview(); }}
      onPointerUp={finish} onBlur={finish}
      onKeyUp={(e) => {
        if (e.key === "Escape") preview();
        else if (/^(Arrow|Page|Home|End)/.test(e.key)) finish();
      }}
    />
  </label>;
}

type Box = Pick<CloudTarget, "x" | "y" | "width" | "height">;

function rect(target: Box, frame: Box) {
  return {
    left: `${(target.x - frame.x) / frame.width * 100}%`,
    top: `${(target.y - frame.y) / frame.height * 100}%`,
    width: `${target.width / frame.width * 100}%`,
    height: `${target.height / frame.height * 100}%`,
  };
}

// A hold shows the runner's measured, forced-:active pixels. A drag
// temporarily resizes just that crop. No input reaches the repository.
function Press({ frame, target, scale }: { frame: CloudFrame; target: CloudTarget; scale: number }) {
  const crop = useRef<HTMLCanvasElement>(null);
  const measured = frame.pressImage?.startsWith("data:image/png;base64,") && frame.pressedScale
    ? frame.pressedScale : undefined;
  useEffect(() => {
    const canvas = crop.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const image = new Image();
    image.onload = () => {
      const { x, y, width, height } = target;
      // Extend the edge color into any space exposed by an inward drag.
      if (measured) context.drawImage(image, 0, 0);
      else context.drawImage(image, x, y >= 2 ? y - 2 : y + height, width, 1, 0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      if (canvas.parentElement) canvas.parentElement.style.backgroundColor = `rgb(${r},${g},${b})`;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (measured) context.drawImage(image, 0, 0, canvas.width, canvas.height);
      else context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
    };
    image.src = measured ? frame.pressImage! : frame.image;
    return () => { image.onload = null; };
  }, [frame.image, frame.pressImage, measured, target]);
  return <span className="ce-press">
    <canvas ref={crop} width={Math.ceil(target.width)} height={Math.ceil(target.height)} data-testid="cloud-press"
      data-depth={scale} data-pressed-frame={!!measured} style={{ transform: `scale(${scale / (measured ?? 1)})` }} />
  </span>;
}

type PreviewProps = Shaping & {
  marks?: MarkLayer;
  option?: CloudOption;
  frame: CloudFrame;
  selection?: CloudTarget;
  depth?: CloudControl;
  zoom: boolean;
  actualSize?: boolean;
  onPoint: (target: CloudTarget) => void;
};

export function Preview({ frame, selection, depth, zoom, actualSize, onPoint, marks, option, revision, targetKey, disabled, change, preview, commit }: PreviewProps) {
  const [pressed, setPressed] = useState(false);
  const drag = useRef<Origin & { x: number; value: number } | null>(null);
  const editing = change && depth && change.id === depth.id;
  const scale = editing ? change.value : frame.pressedScale ?? depth?.value;
  const view: Box = { ...frame, x: 0, y: 0 };
  if (zoom && selection) {
    const factor = Math.min(3, frame.width / (selection.width + 80), frame.height / (selection.height + 80));
    if (factor > 1) {
      view.width /= factor;
      view.height /= factor;
      view.x = Math.min(frame.width - view.width, Math.max(0, selection.x + (selection.width - view.width) / 2));
      view.y = Math.min(frame.height - view.height, Math.max(0, selection.y + (selection.height - view.height) / 2));
    }
  }
  // Restrict untrusted pixels to a PNG in the artboard. No HTML, CSS, URLs
  // or event handlers from the app enter Studio's DOM.
  if (!frame.image.startsWith("data:image/png;base64,")) return <p role="alert">This preview couldn’t be displayed.</p>;
  const ratio = view.width / view.height;
  const control = change && option?.controls.find(c => c.id === change.id);
  const hint = change && option && !editing ? instantHint(frame, option, change.id, change.value) : undefined;
  const effect = hint && "filter" in hint ? hint : undefined;
  const full = { ...frame, x: 0, y: 0 };
  return <div className="ce-artboard" data-testid="cloud-frame" style={{ aspectRatio: String(ratio), width: actualSize ? frame.width : `min(100%, ${100 * ratio}cqh)` }}>
    {/* eslint-disable-next-line @next/next/no-img-element -- Private in-memory runner capture. */}
    <img alt="App preview" draggable={false} src={frame.image} style={{ ...rect(full, view), filter: effect?.box ? undefined : effect?.filter }} />
    {effect?.box && <span className="ce-filter" style={rect(effect.box, view)} aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element -- A clipped copy of the same PNG. */}
      <img alt="" src={frame.image} style={{ ...rect(full, effect.box), filter: effect.filter }} />
    </span>}
    {hint && "bounds" in hint && <span aria-hidden className="ce-bounds" style={rect(hint.bounds, view)} />}
    {[...frame.targets].sort((a, b) => b.width * b.height - a.width * a.height).map((target) => {
      const selected = target.selector === selection?.selector;
      const shape = selected && depth;
      if (zoom && !selected) return null;
      return <button key={target.selector} type="button" className="ce-point"
        data-testid={selected ? "cloud-target" : undefined}
        disabled={disabled || !!marks?.mode} aria-pressed={selected} aria-label={(shape ? "Try " : "Select ") + target.label}
        style={{ ...rect(target, view), touchAction: shape ? "none" : "auto" }}
        onClick={() => { if (!selected) onPoint(target); }}
        onPointerDown={(event) => {
          if (!shape || !event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, revision, targetKey, value: depth.value };
          setPressed(true);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!shape || !event.isPrimary || !start) return;
          const movement = event.clientX - start.x;
          if (Math.abs(movement) < 3 && !editing) return;
          const raw = start.value + movement * (depth.max - depth.min) / 200;
          const snapped = depth.min + Math.round((raw - depth.min) / depth.step) * depth.step;
          preview({ id: depth.id, value: Number(Math.min(depth.max, Math.max(depth.min, snapped)).toFixed(6)),
            revision: start.revision, targetKey: start.targetKey });
        }}
        onPointerUp={(e) => {
          if (!e.isPrimary || !drag.current) return;
          drag.current = null;
          setPressed(false);
          if (editing) commit(change);
        }}
        onPointerCancel={() => { drag.current = null; setPressed(false); preview(); }}
        onLostPointerCapture={() => {
          if (drag.current) { drag.current = null; setPressed(false); preview(); }
        }}
        onKeyDown={(e) => {
          if (shape && e.key === " ") { e.preventDefault(); setPressed(true); }
          if (e.key === "Escape") { drag.current = null; setPressed(false); preview(); }
        }}
        onKeyUp={() => setPressed(false)} onBlur={() => setPressed(false)}
      >
        {shape && scale !== undefined && (pressed || editing) && <Press frame={frame} target={target} scale={scale} />}
      </button>;
    })}
    {change && control && <span className="ce-live-value" data-testid="cloud-instant">
      {editing || hint ? "Preview" : disabled ? "Rendering" : "Adjusting"} · {control.label} {displayValue(control, change.value)}
    </span>}
    {!change && marks && <Marks key={revision + "-" + marks.mode} {...marks} view={view} />}
  </div>;
}
