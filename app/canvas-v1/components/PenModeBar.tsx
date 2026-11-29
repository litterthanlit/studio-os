"use client";

import * as React from "react";
import {
  Check,
  Circle,
  Combine,
  Compass,
  FlipHorizontal2,
  Grid3x3,
  Magnet,
  Minus,
  MousePointer2,
  MoveVertical,
  Pentagon,
  PenTool,
  Plus,
  Slash,
  Spline,
  Square,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type PenSubMode = "pen" | "curve" | "arc" | "construct" | "build" | "edit";

export type ConstructPrimitiveKind = "circle" | "line" | "rect" | "polygon" | "axis";

export type SelectedAnchorInfo = {
  isSharpCorner: boolean;
  canFillet: boolean;
  cornerRadius: number;
  isSmooth: boolean;
};

export type PenModeBarProps = {
  mode: PenSubMode;
  onModeChange: (mode: PenSubMode) => void;
  constructKind: ConstructPrimitiveKind;
  onConstructKindChange: (kind: ConstructPrimitiveKind) => void;
  polygonSides: number;
  onPolygonSidesChange: (sides: number) => void;
  guideCount: number;
  onClearGuides: () => void;
  snapEnabled: boolean;
  onToggleSnap: () => void;
  gridSnap: boolean;
  onToggleGridSnap: () => void;
  mirrorEnabled: boolean;
  onToggleMirror: () => void;
  selectedAnchorInfo: SelectedAnchorInfo | null;
  onCornerRadiusChange: (radius: number) => void;
  onToggleAnchorSmooth: () => void;
  onDeleteSelection: () => void;
  hasSelectedGuide: boolean;
  canDone: boolean;
  onDone: () => void;
  statusHint?: string;
  error?: string | null;
};

type ModeButtonDef = {
  id: PenSubMode;
  label: string;
  shortcut: string;
  title: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
};

const MODE_BUTTONS: ModeButtonDef[] = [
  {
    id: "pen",
    label: "Pen",
    shortcut: "1",
    title: "Precision Bezier Pen (1)",
    icon: PenTool,
  },
  {
    id: "curve",
    label: "Curve",
    shortcut: "2",
    title: "Auto-Smooth Curvature Pen (2)",
    icon: Spline,
  },
  {
    id: "arc",
    label: "Arc",
    shortcut: "3",
    title: "3-Point Circular Arc (3)",
    icon: Circle,
  },
  {
    id: "construct",
    label: "Construct",
    shortcut: "4",
    title: "Non-Printing Construction Guides (4)",
    icon: Compass,
  },
  {
    id: "build",
    label: "Build",
    shortcut: "5",
    title: "Shape Builder Regions (5)",
    icon: Combine,
  },
  {
    id: "edit",
    label: "Edit",
    shortcut: "A",
    title: "Direct Anchor, Handle & Fillet Edit (A)",
    icon: MousePointer2,
  },
];

type ConstructDef = {
  id: ConstructPrimitiveKind;
  label: string;
  title: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
};

const CONSTRUCT_PRIMITIVES: ConstructDef[] = [
  { id: "circle", label: "Circle", title: "Construction Circle (Shift: 8px steps)", icon: Circle },
  { id: "line", label: "Line", title: "Construction Line (Shift: 15°)", icon: Slash },
  { id: "rect", label: "Rect", title: "Construction Rect (Shift: square · Alt: center)", icon: Square },
  { id: "polygon", label: "Polygon", title: "Construction Polygon ([ / ] sides)", icon: Pentagon },
  { id: "axis", label: "Axis", title: "Symmetry & Construction Axis (Click for vertical)", icon: MoveVertical },
];

const DEFAULT_HINTS: Record<PenSubMode, string> = {
  pen: "Click corners · Drag handles · Alt break · Shift 15° · Drag segment to bend",
  curve: "Click points for smooth curves · Double-click vertex for corner",
  arc: "Click start → end → bulge to sweep a circular arc · Shift snaps 90° / 180°",
  construct: "Drag to place non-printing guides · Shift constrains · Build merges regions",
  build: "Click or drag across enclosed regions to unite · Alt+drag to subtract",
  edit: "Drag anchors, handles, or segments · Double-click vertex to toggle smooth · Del removes",
};

function clampRadius(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(120, Math.round(value)));
}

export function PenModeBar({
  mode,
  onModeChange,
  constructKind,
  onConstructKindChange,
  polygonSides,
  onPolygonSidesChange,
  guideCount,
  onClearGuides,
  snapEnabled,
  onToggleSnap,
  gridSnap,
  onToggleGridSnap,
  mirrorEnabled,
  onToggleMirror,
  selectedAnchorInfo,
  onCornerRadiusChange,
  onToggleAnchorSmooth,
  onDeleteSelection,
  hasSelectedGuide,
  canDone,
  onDone,
  statusHint,
  error,
}: PenModeBarProps) {
  const scrubRef = React.useRef<{ pointerId: number; startX: number; startRadius: number } | null>(null);

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!selectedAnchorInfo?.canFillet || e.button !== 0 || !e.isPrimary || scrubRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startRadius: selectedAnchorInfo.cornerRadius,
    };
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (scrubRef.current?.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - scrubRef.current.startX;
    onCornerRadiusChange(clampRadius(scrubRef.current.startRadius + dx * 0.5));
  };

  const handleScrubPointerUp = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (scrubRef.current?.pointerId !== e.pointerId) return;
    e.stopPropagation();
    scrubRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const stopAll = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      data-pen-mode-bar="true"
      role="toolbar"
      aria-label="Vector drafting modes"
      onPointerDown={stopAll}
      onMouseDown={stopAll}
      onClick={stopAll}
      onDoubleClick={stopAll}
      className="absolute bottom-[70px] left-1/2 z-30 flex -translate-x-1/2 flex-col rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)] text-[var(--text-primary)] select-none"
      style={{ boxShadow: "var(--pill-shadow)" }}
    >
      {/* Primary mode + toggle + done row */}
      <div className="flex items-center gap-1 px-1.5 py-1">
        {/* 6 drafting sub-modes */}
        <div className="flex items-center gap-0.5">
          {MODE_BUTTONS.map((btn) => {
            const Icon = btn.icon;
            const isActive = mode === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                aria-pressed={isActive}
                title={btn.title}
                onClick={() => onModeChange(btn.id)}
                className={cn(
                  "flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[11px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
                  isActive
                    ? "bg-[var(--accent)] text-white"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                )}
              >
                <Icon size={13} strokeWidth={1.6} className="shrink-0" />
                <span>{btn.label}</span>
                <kbd
                  className={cn(
                    "rounded-[4px] px-1 py-[1px] font-mono text-[9.5px] leading-none",
                    isActive
                      ? "bg-white/20 text-white"
                      : "bg-[var(--dock-well-bg)] text-[var(--text-muted)]"
                  )}
                >
                  {btn.shortcut}
                </kbd>
              </button>
            );
          })}
        </div>

        <div className="mx-0.5 h-4 w-px shrink-0 bg-[var(--dock-border)]" aria-hidden="true" />

        {/* Precision toggles: Snap, Grid, Mirror */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-pressed={snapEnabled}
            title="Smart Geometric Snapping (Intersections, Tangents, Centers, 90°)"
            onClick={onToggleSnap}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
              snapEnabled
                ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            <Magnet size={13} strokeWidth={1.6} className="shrink-0" />
            <span>Snap</span>
          </button>

          <button
            type="button"
            aria-pressed={gridSnap}
            title="16px Grid Snap"
            onClick={onToggleGridSnap}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
              gridSnap
                ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            <Grid3x3 size={13} strokeWidth={1.6} className="shrink-0" />
            <span>Grid</span>
          </button>

          <button
            type="button"
            aria-pressed={mirrorEnabled}
            title="Live Mirror Symmetry across Axis"
            onClick={onToggleMirror}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
              mirrorEnabled
                ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            <FlipHorizontal2 size={13} strokeWidth={1.6} className="shrink-0" />
            <span>Mirror</span>
          </button>
        </div>

        <div className="mx-0.5 h-4 w-px shrink-0 bg-[var(--dock-border)]" aria-hidden="true" />

        {/* Commit / Done action */}
        <button
          type="button"
          title="Commit vector and exit (Enter)"
          onClick={onDone}
          className={cn(
            "flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 text-[11px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
            canDone
              ? "bg-[var(--accent)] text-white"
              : "bg-[var(--dock-well-bg)] text-[var(--text-secondary)] hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
          )}
        >
          <Check size={13} strokeWidth={1.8} className="shrink-0" />
          <span>Done</span>
        </button>
      </div>

      {error && (
        <p role="alert" className="border-t border-[var(--dock-border)] px-2 py-1 text-[10.5px] text-[var(--text-primary)]">
          {error}
        </p>
      )}

      {/* Contextual secondary micro-strip */}
      <div className="flex min-h-[28px] items-center justify-between gap-2 border-t border-[var(--dock-border)] px-2 py-1">
        {mode === "construct" ? (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-0.5">
              {CONSTRUCT_PRIMITIVES.map((prim) => {
                const Icon = prim.icon;
                const active = constructKind === prim.id;
                return (
                  <button
                    key={prim.id}
                    type="button"
                    aria-pressed={active}
                    title={prim.title}
                    onClick={() => onConstructKindChange(prim.id)}
                    className={cn(
                      "flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10.5px] font-medium transition-colors duration-100",
                      active
                        ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    )}
                  >
                    <Icon size={13} strokeWidth={1.6} className="shrink-0" />
                    <span>{prim.label}</span>
                  </button>
                );
              })}

              {constructKind === "polygon" && (
                <div className="ml-1 flex items-center gap-0.5 rounded-[4px] border border-[var(--dock-border)] bg-[var(--dock-well-bg)] px-1 py-0.5">
                  <button
                    type="button"
                    aria-label="Decrease polygon sides"
                    title="Decrease sides ([)"
                    onClick={() => onPolygonSidesChange(Math.max(3, polygonSides - 1))}
                    className="flex size-4 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Minus size={11} strokeWidth={1.8} />
                  </button>
                  <span className="min-w-[26px] text-center font-mono text-[10.5px] tabular-nums text-[var(--text-primary)]">
                    {polygonSides}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase polygon sides"
                    title="Increase sides (])"
                    onClick={() => onPolygonSidesChange(Math.min(12, polygonSides + 1))}
                    className="flex size-4 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Plus size={11} strokeWidth={1.8} />
                  </button>
                </div>
              )}
            </div>

            {guideCount > 0 ? (
              <button
                type="button"
                onClick={onClearGuides}
                className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Trash2 size={12} strokeWidth={1.6} />
                <span>Clear guides ({guideCount})</span>
              </button>
            ) : (
              <span className="truncate text-[10.5px] text-[var(--text-muted)]">
                Non-printing construction guides
              </span>
            )}
          </div>
        ) : mode === "edit" && selectedAnchorInfo ? (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {selectedAnchorInfo.isSharpCorner && (
                <div className="flex items-center gap-1.5">
                  <span
                    onPointerDown={handleScrubPointerDown}
                    onPointerMove={handleScrubPointerMove}
                    onPointerUp={handleScrubPointerUp}
                    onPointerCancel={handleScrubPointerUp}
                    onLostPointerCapture={handleScrubPointerUp}
                    title="Drag horizontally to scrub corner fillet radius"
                    className="cursor-ew-resize text-[10.5px] font-medium text-[var(--text-secondary)]"
                  >
                    Corner R
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    aria-label="Corner radius"
                    disabled={!selectedAnchorInfo.canFillet}
                    value={Math.round(selectedAnchorInfo.cornerRadius)}
                    onChange={(e) => onCornerRadiusChange(clampRadius(Number(e.target.value)))}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter" || e.key === "Escape") {
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="h-6 w-12 rounded-[4px] border border-[var(--dock-border)] bg-[var(--dock-well-bg)] px-1.5 text-right font-mono text-[10.5px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-45"
                  />
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">px</span>
                </div>
              )}

              <button
                type="button"
                onClick={onToggleAnchorSmooth}
                className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--dock-border)] bg-[var(--dock-well-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
              >
                <span>{selectedAnchorInfo.isSmooth ? "Convert to Corner" : "Convert to Smooth"}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onDeleteSelection}
              className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Trash2 size={12} strokeWidth={1.6} />
              <span>Delete point</span>
            </button>
          </div>
        ) : mode === "edit" && hasSelectedGuide ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-[10.5px] text-[var(--text-muted)]">
              Construction guide selected · Drag to reposition
            </span>
            <button
              type="button"
              onClick={onDeleteSelection}
              className="flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Trash2 size={12} strokeWidth={1.6} />
              <span>Delete guide</span>
            </button>
          </div>
        ) : (
          <span className="w-full truncate text-center text-[10.5px] text-[var(--text-muted)]">
            {statusHint ?? DEFAULT_HINTS[mode]}
          </span>
        )}
      </div>
    </div>
  );
}
