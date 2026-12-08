"use client";

import * as React from "react";
import { ArrowLeftRight, RotateCw } from "lucide-react";
import type { GradientValue, GradientStop } from "@/lib/canvas/design-node";
import {
  flipGradientStops,
  gradientRampCss,
  interpolateStopColorAt,
  rotateGradientAngle,
} from "@/lib/canvas/gradient-utils";
import { ColorPickerPopover } from "../ColorPickerPopover";

type GradientEditorProps = {
  value: GradientValue;
  onChange: (gradient: GradientValue) => void;
  onCommit?: () => void;
  documentColors?: string[];
};

const DEFAULT_STOPS: GradientStop[] = [
  { color: "#000000", position: 0 },
  { color: "#ffffff", position: 100 },
];

const CHECKER_BG =
  "repeating-conic-gradient(var(--inspector-border, #d4d4d4) 0% 25%, transparent 0% 50%)";

const GRADIENT_TYPES: Array<{ value: GradientValue["type"]; label: string }> = [
  { value: "linear", label: "Linear" },
  { value: "radial", label: "Radial" },
  { value: "conic", label: "Conic" },
];

export function GradientEditor({
  value,
  onChange,
  onCommit,
  documentColors = [],
}: GradientEditorProps) {
  const stops = value.stops.length >= 2 ? value.stops : DEFAULT_STOPS;

  // Per-stop popover open state and anchor refs
  const [openStopIndex, setOpenStopIndex] = React.useState<number | null>(null);
  const [colorAnchorEl, setColorAnchorEl] = React.useState<HTMLButtonElement | null>(null);
  const [draggingStopIndex, setDraggingStopIndex] = React.useState<number | null>(null);
  const rampRef = React.useRef<HTMLDivElement>(null);

  const valueRef = React.useRef(value);
  const stopsRef = React.useRef(stops);
  const onChangeRef = React.useRef(onChange);
  const onCommitRef = React.useRef(onCommit);
  const draggingStopRef = React.useRef<number | null>(null);

  React.useLayoutEffect(() => {
    valueRef.current = value;
    stopsRef.current = stops;
    onChangeRef.current = onChange;
    onCommitRef.current = onCommit;
  });

  const updateField = <K extends keyof GradientValue>(
    key: K,
    val: GradientValue[K]
  ) => {
    onChange({ ...value, [key]: val });
  };

  const updateStop = (index: number, changes: Partial<GradientStop>) => {
    const newStops = stops.map((s, i) =>
      i === index ? { ...s, ...changes } : s
    );
    onChange({ ...value, stops: newStops });
  };

  const addStop = () => {
    if (stops.length >= 8) return;
    const last = stops[stops.length - 1];
    const prev = stops[stops.length - 2];
    const midPos = Math.round((prev.position + last.position) / 2);
    const midColor = interpolateStopColorAt(stops, midPos, value.interpolation);
    const newStops = [
      ...stops.slice(0, -1),
      { color: midColor, position: midPos },
      last,
    ];
    onChange({ ...value, stops: newStops });
    onCommit?.();
  };

  const removeStop = (index: number) => {
    if (stops.length <= 2) return;
    onChange({ ...value, stops: stops.filter((_, i) => i !== index) });
    onCommit?.();
  };

  const handleRampMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    const ramp = rampRef.current;
    if (!ramp) return;
    const rect = ramp.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.round(
      Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100))
    );
    if (stops.length >= 8) return;
    const color = interpolateStopColorAt(stops, pct, value.interpolation);
    const insertIdx = stops.findIndex((s) => s.position > pct);
    const nextIdx = insertIdx === -1 ? stops.length : insertIdx;
    const nextStops = [
      ...stops.slice(0, nextIdx),
      { color, position: pct },
      ...stops.slice(nextIdx),
    ];
    onChange({ ...value, stops: nextStops });
    draggingStopRef.current = nextIdx;
    setDraggingStopIndex(nextIdx);
  };

  React.useEffect(() => {
    if (draggingStopIndex === null) return;
    const handleMouseMove = (event: MouseEvent) => {
      const idx = draggingStopRef.current;
      const ramp = rampRef.current;
      if (idx === null || !ramp) return;
      const rect = ramp.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.round(
        Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100))
      );
      const currentStops = stopsRef.current;
      if (!currentStops[idx] || currentStops[idx].position === pct) return;
      const nextStops = currentStops.map((s, i) =>
        i === idx ? { ...s, position: pct } : s
      );
      onChangeRef.current({ ...valueRef.current, stops: nextStops });
    };
    const handleMouseUp = () => {
      draggingStopRef.current = null;
      setDraggingStopIndex(null);
      onCommitRef.current?.();
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [draggingStopIndex]);

  const previewCSS = React.useMemo(
    () => gradientRampCss(stops, value.interpolation),
    [stops, value.interpolation]
  );

  return (
    <div className="flex flex-col gap-2">
      {/* Type row (Linear / Radial / Conic) */}
      <div className="flex items-center gap-1">
        <div className="flex h-[26px] flex-1 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] text-[11px]">
          {GRADIENT_TYPES.map((t) => (
            <button
              key={t.value}
              type="button"
              className={`flex-1 h-[20px] rounded-[2px] px-1 font-medium transition-colors cursor-pointer ${
                value.type === t.value
                  ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
              onClick={() => {
                const next: GradientValue = { ...value, type: t.value };
                if (t.value === "linear" && next.angle == null) next.angle = 180;
                if (t.value === "conic") {
                  if (next.angle == null) next.angle = 0;
                  if (!next.position) next.position = { x: 50, y: 50 };
                }
                if (t.value === "radial" && !next.position) next.position = { x: 50, y: 50 };
                onChange(next);
                onCommit?.();
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interpolation + Quick Actions row */}
      <div className="flex items-center gap-1">
        <div className="flex h-[26px] flex-1 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] text-[11px]">
          <button
            type="button"
            className={`flex-1 h-[20px] rounded-[2px] px-1.5 font-medium transition-colors cursor-pointer ${
              !value.interpolation || value.interpolation === "srgb"
                ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            onClick={() => {
              updateField("interpolation", "srgb");
              onCommit?.();
            }}
          >
            sRGB
          </button>
          <button
            type="button"
            className={`flex-1 h-[20px] rounded-[2px] px-1.5 font-medium transition-colors cursor-pointer ${
              value.interpolation === "oklch"
                ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            onClick={() => {
              updateField("interpolation", "oklch");
              onCommit?.();
            }}
          >
            OKLCh
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onChange(flipGradientStops({ ...value, stops }));
            onCommit?.();
          }}
          aria-label="Flip gradient stops"
          title="Flip stops"
          className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
        >
          <ArrowLeftRight className="h-3 w-3" />
        </button>

        <button
          type="button"
          disabled={value.type === "radial"}
          onClick={() => {
            onChange(rotateGradientAngle(value, 90));
            onCommit?.();
          }}
          aria-label="Rotate gradient 90 degrees"
          title={value.type === "radial" ? "Rotation applies to linear and conic gradients" : "Rotate +90°"}
          className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCw className="h-3 w-3" />
        </button>
      </div>

      {/* Angle (linear & conic) and Center X/Y (radial & conic) */}
      <div className="flex items-center gap-1.5">
        {(value.type === "linear" || value.type === "conic") && (
          <label className="flex h-[26px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 transition-colors focus-within:border-[var(--accent)]">
            <span className="text-[10px] font-mono text-[var(--text-muted)]">
              {value.type === "conic" ? "A" : "Angle"}
            </span>
            <input
              type="number"
              aria-label="Gradient angle"
              value={value.angle ?? (value.type === "conic" ? 0 : 180)}
              onChange={(e) => updateField("angle", ((Number(e.target.value) || 0) % 360 + 360) % 360)}
              onBlur={() => onCommit?.()}
              className="w-full min-w-0 bg-transparent text-right font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span className="text-[10px] font-mono text-[var(--text-muted)]">°</span>
          </label>
        )}

        {(value.type === "radial" || value.type === "conic") && (
          <>
            <label className="flex h-[26px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 transition-colors focus-within:border-[var(--accent)]">
              <span className="text-[10px] font-mono text-[var(--text-muted)]">X</span>
              <input
                type="number"
                aria-label="Gradient center X"
                min={0}
                max={100}
                value={value.position?.x ?? 50}
                onChange={(e) => {
                  const x = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                  updateField("position", { x, y: value.position?.y ?? 50 });
                }}
                onBlur={() => onCommit?.()}
                className="w-full min-w-0 bg-transparent text-right font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              />
              <span className="text-[10px] font-mono text-[var(--text-muted)]">%</span>
            </label>
            <label className="flex h-[26px] flex-1 items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 transition-colors focus-within:border-[var(--accent)]">
              <span className="text-[10px] font-mono text-[var(--text-muted)]">Y</span>
              <input
                type="number"
                aria-label="Gradient center Y"
                min={0}
                max={100}
                value={value.position?.y ?? 50}
                onChange={(e) => {
                  const y = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                  updateField("position", { x: value.position?.x ?? 50, y });
                }}
                onBlur={() => onCommit?.()}
                className="w-full min-w-0 bg-transparent text-right font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              />
              <span className="text-[10px] font-mono text-[var(--text-muted)]">%</span>
            </label>
          </>
        )}
      </div>

      {/* Interactive draggable gradient stop ramp */}
      <div className="px-[5px] py-[2px] select-none">
        <div
          ref={rampRef}
          onMouseDown={handleRampMouseDown}
          title="Click track to add stop; drag handles to reposition"
          className="relative h-4 w-full cursor-copy rounded-[4px] border border-[var(--inspector-control-border)]"
          style={{ backgroundImage: CHECKER_BG, backgroundSize: "6px 6px" }}
        >
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[4px]"
            style={{ backgroundImage: previewCSS }}
          />
          {stops.map((stop, idx) => (
            <button
              key={idx}
              type="button"
              aria-label={`Drag gradient stop ${idx + 1}`}
              onMouseDown={(event) => {
                event.stopPropagation();
                draggingStopRef.current = idx;
                setDraggingStopIndex(idx);
              }}
              style={{
                left: `${Math.max(0, Math.min(100, stop.position))}%`,
                zIndex: draggingStopIndex === idx ? 20 : 10 + idx,
                boxShadow:
                  draggingStopIndex === idx
                    ? "0 0 0 2px var(--accent, #4B57DB), 0 1px 3px rgba(0,0,0,0.4)"
                    : "0 0 0 1px rgba(0,0,0,0.45), 0 1px 2px rgba(0,0,0,0.25)",
              }}
              className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-grab overflow-hidden rounded-full border-2 border-white active:cursor-grabbing"
            >
              <span
                aria-hidden
                className="absolute inset-0"
                style={{ backgroundImage: CHECKER_BG, backgroundSize: "4px 4px" }}
              />
              <span
                aria-hidden
                className="absolute inset-0"
                style={{ backgroundColor: stop.color }}
              />
            </button>
          ))}
        </div>
      </div>

      {/* Stop list */}
      <div className="flex flex-col gap-1.5">
        {stops.map((stop, i) => (
          <div key={i} className="flex items-center gap-1.5">
            {/* Color swatch button — opens ColorPickerPopover */}
            <button
              type="button"
              className="relative h-[26px] w-[26px] overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] shrink-0 cursor-pointer"
              onClick={(event) => {
                const nextIndex = openStopIndex === i ? null : i;
                setOpenStopIndex(nextIndex);
                setColorAnchorEl(nextIndex === null ? null : event.currentTarget);
              }}
              aria-label={`Pick color for stop ${i + 1}`}
            >
              <span
                aria-hidden
                className="absolute inset-0"
                style={{ backgroundImage: CHECKER_BG, backgroundSize: "6px 6px" }}
              />
              <span
                aria-hidden
                className="absolute inset-0"
                style={{ backgroundColor: stop.color }}
              />
            </button>
            <ColorPickerPopover
              open={openStopIndex === i}
              value={stop.color}
              anchorEl={openStopIndex === i ? colorAnchorEl : null}
              documentColors={documentColors}
              onSelect={(color) => updateStop(i, { color })}
              onClose={() => {
                setOpenStopIndex(null);
                setColorAnchorEl(null);
                onCommit?.();
              }}
            />
            <input
              type="number"
              aria-label={`Stop ${i + 1} position`}
              value={stop.position}
              min={0}
              max={100}
              onChange={(e) =>
                updateStop(i, {
                  position: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                })
              }
              onBlur={() => onCommit?.()}
              className="h-[26px] w-14 border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-1.5 py-0 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span className="text-[10px] font-mono text-[var(--text-muted)]">%</span>
            {stops.length > 2 && (
              <button
                type="button"
                aria-label={`Remove stop ${i + 1}`}
                onClick={() => removeStop(i)}
                className="ml-auto text-[11px] text-[var(--text-muted)] hover:text-[var(--destructive)] transition-colors cursor-pointer"
              >
                x
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Add stop button */}
      {stops.length < 8 && (
        <button
          type="button"
          onClick={addStop}
          className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors self-start cursor-pointer"
        >
          + Add stop
        </button>
      )}
    </div>
  );
}
