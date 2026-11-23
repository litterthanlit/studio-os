"use client";

import * as React from "react";
import type { GradientValue, GradientStop } from "@/lib/canvas/design-node";
import { ColorPickerPopover } from "../ColorPickerPopover";

type GradientEditorProps = {
  value: GradientValue;
  onChange: (gradient: GradientValue) => void;
};

const DEFAULT_STOPS: GradientStop[] = [
  { color: "#000000", position: 0 },
  { color: "#ffffff", position: 100 },
];

export function GradientEditor({ value, onChange }: GradientEditorProps) {
  const stops = value.stops.length >= 2 ? value.stops : DEFAULT_STOPS;

  // Per-stop popover open state and anchor refs
  const [openStopIndex, setOpenStopIndex] = React.useState<number | null>(null);
  const [colorAnchorEl, setColorAnchorEl] = React.useState<HTMLButtonElement | null>(null);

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
    const newStops = [
      ...stops.slice(0, -1),
      { color: "#888888", position: midPos },
      last,
    ];
    onChange({ ...value, stops: newStops });
  };

  const removeStop = (index: number) => {
    if (stops.length <= 2) return;
    onChange({ ...value, stops: stops.filter((_, i) => i !== index) });
  };

  const previewCSS = React.useMemo(() => {
    const stopsStr = stops
      .map((s) => `${s.color} ${s.position}%`)
      .join(", ");
    return `linear-gradient(90deg, ${stopsStr})`;
  }, [stops]);

  return (
    <div className="flex flex-col gap-2">
      {/* Type + Interpolation row */}
      <div className="flex items-center gap-1.5">
        <div className="flex h-[26px] flex-1 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] text-[11px]">
          <button
            type="button"
            className={`flex-1 h-[20px] rounded-[2px] px-1.5 font-medium transition-colors cursor-pointer ${
              value.type === "linear"
                ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            onClick={() => updateField("type", "linear")}
          >
            Linear
          </button>
          <button
            type="button"
            className={`flex-1 h-[20px] rounded-[2px] px-1.5 font-medium transition-colors cursor-pointer ${
              value.type === "radial"
                ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            onClick={() => updateField("type", "radial")}
          >
            Radial
          </button>
        </div>
        <div className="flex h-[26px] flex-1 items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] text-[11px]">
          <button
            type="button"
            className={`flex-1 h-[20px] rounded-[2px] px-1.5 font-medium transition-colors cursor-pointer ${
              !value.interpolation || value.interpolation === "srgb"
                ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            onClick={() => updateField("interpolation", "srgb")}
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
            onClick={() => updateField("interpolation", "oklch")}
          >
            OKLCh
          </button>
        </div>
      </div>

      {/* Angle (linear only) */}
      {value.type === "linear" && (
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-[var(--text-muted)] w-10">Angle</span>
          <input
            type="number"
            value={value.angle ?? 180}
            onChange={(e) => updateField("angle", Number(e.target.value) || 0)}
            className="h-[26px] w-16 border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-[11px] font-mono text-[var(--text-muted)]">deg</span>
        </div>
      )}

      {/* Gradient preview bar */}
      <div
        className="h-4 w-full rounded-[4px] border border-[var(--inspector-control-border)]"
        style={{ background: previewCSS }}
      />

      {/* Stop list */}
      <div className="flex flex-col gap-1.5">
        {stops.map((stop, i) => (
          <div key={i} className="flex items-center gap-1.5">
            {/* Color swatch button — opens ColorPickerPopover */}
            <button
              type="button"
              className="h-[26px] w-[26px] rounded-[4px] border border-[var(--inspector-control-border)] shrink-0 cursor-pointer"
              style={{ backgroundColor: stop.color }}
              onClick={(event) => {
                const nextIndex = openStopIndex === i ? null : i;
                setOpenStopIndex(nextIndex);
                setColorAnchorEl(nextIndex === null ? null : event.currentTarget);
              }}
              aria-label={`Pick color for stop ${i + 1}`}
            />
            <ColorPickerPopover
              open={openStopIndex === i}
              value={stop.color}
              anchorEl={openStopIndex === i ? colorAnchorEl : null}
              onSelect={(color) => updateStop(i, { color })}
              onClose={() => {
                setOpenStopIndex(null);
                setColorAnchorEl(null);
              }}
            />
            <input
              type="number"
              value={stop.position}
              min={0}
              max={100}
              onChange={(e) =>
                updateStop(i, {
                  position: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                })
              }
              className="h-[26px] w-14 border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-1.5 py-0 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span className="text-[10px] font-mono text-[var(--text-muted)]">%</span>
            {stops.length > 2 && (
              <button
                type="button"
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
          className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent-text)] transition-colors self-start cursor-pointer"
        >
          + Add stop
        </button>
      )}
    </div>
  );
}
