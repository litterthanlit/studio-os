"use client";

import * as React from "react";
import { ArrowRight, Eraser } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  SKETCH_INK_SWATCHES,
  type SketchToolStyle,
} from "@/lib/canvas/sketch-path";

export type SketchSwatchId = (typeof SKETCH_INK_SWATCHES)[number]["id"];

export type SketchSubBarProps = {
  style: SketchToolStyle;
  onStyleChange: (style: SketchToolStyle) => void;
  swatchId: SketchSwatchId;
  onSwatchChange: (swatchId: SketchSwatchId) => void;
  isDarkTheme: boolean;
  isEraser: boolean;
  onToggleEraser: () => void;
  hasSketches: boolean;
  onOpenDirection: () => void;
};

const STYLE_OPTIONS: ReadonlyArray<{
  id: SketchToolStyle;
  label: string;
  title: string;
}> = [
  { id: "pen", label: "Pen", title: "Fine pen (2.5px)" },
  { id: "marker", label: "Marker", title: "Marker (5px)" },
  { id: "highlighter", label: "Highlighter", title: "Highlighter (16px translucent)" },
];

/**
 * Quiet floating single-row hardware sub-bar positioned directly above the
 * bottom dock when `activeTool === "sketch"`.
 */
export function SketchSubBar({
  style,
  onStyleChange,
  swatchId,
  onSwatchChange,
  isDarkTheme,
  isEraser,
  onToggleEraser,
  hasSketches,
  onOpenDirection,
}: SketchSubBarProps) {
  return (
    <div
      data-sketch-subbar="true"
      role="toolbar"
      aria-label="Sketch options"
      className="absolute bottom-[70px] left-1/2 z-30 flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)] px-1.5"
      style={{ boxShadow: "var(--dock-shadow)" }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Brush styles & Eraser */}
      <div className="flex items-center gap-0.5">
        {STYLE_OPTIONS.map((opt) => {
          const active = !isEraser && style === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              title={opt.title}
              onClick={() => onStyleChange(opt.id)}
              className={cn(
                "flex h-6 cursor-pointer items-center rounded-[4px] px-2 text-[11.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                active
                  ? "bg-[var(--accent)] text-white"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              {opt.label}
            </button>
          );
        })}

        <button
          type="button"
          aria-pressed={isEraser}
          aria-label="Eraser (E)"
          title="Eraser (E)"
          onClick={onToggleEraser}
          className={cn(
            "flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[11.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
            isEraser
              ? "bg-[var(--accent)] text-white"
              : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
          )}
        >
          <Eraser size={12} strokeWidth={1.5} className="shrink-0" />
          <span>Eraser</span>
        </button>
      </div>

      <div className="h-4 w-px shrink-0 bg-[var(--dock-border)]" aria-hidden="true" />

      {/* 5 curated ink swatches */}
      <div className="flex items-center gap-1 px-0.5" role="group" aria-label="Ink color">
        {SKETCH_INK_SWATCHES.map((swatch) => {
          const resolvedColor = isDarkTheme ? swatch.darkColor : swatch.color;
          const selected = !isEraser && swatchId === swatch.id;
          return (
            <button
              key={swatch.id}
              type="button"
              aria-label={`${swatch.label} ink`}
              aria-pressed={selected}
              title={`${swatch.label} (${resolvedColor})`}
              onClick={() => onSwatchChange(swatch.id)}
              className={cn(
                "flex size-5 cursor-pointer items-center justify-center rounded-[4px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
                selected
                  ? "ring-1 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--dock-bg)]"
                  : "hover:bg-[var(--surface-hover)]",
              )}
            >
              <span
                className="block size-3.5 rounded-[3px] border border-black/15 dark:border-white/20"
                style={{ backgroundColor: resolvedColor }}
              />
            </button>
          );
        })}
      </div>

      {/* Quick handoff into Direction drawer */}
      {hasSketches && (
        <>
          <div className="h-4 w-px shrink-0 bg-[var(--dock-border)]" aria-hidden="true" />
          <button
            type="button"
            onClick={onOpenDirection}
            title="Select sketch and open Direction (K)"
            className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors duration-100 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
          >
            <span>Open Direction</span>
            <ArrowRight size={12} strokeWidth={1.5} className="shrink-0" />
          </button>
        </>
      )}
    </div>
  );
}
