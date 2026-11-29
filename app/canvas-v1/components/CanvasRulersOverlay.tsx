"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export type CanvasGuide = {
  id: string;
  axis: "h" | "v";
  pos: number;
};

type CanvasRulersOverlayProps = {
  viewport: { pan: { x: number; y: number }; zoom: number };
  containerRef: React.RefObject<HTMLDivElement | null>;
  showRulers: boolean;
  measureMode: boolean;
  guides: CanvasGuide[];
  onGuidesChange: React.Dispatch<React.SetStateAction<CanvasGuide[]>>;
  cursorCanvas: { x: number; y: number } | null;
  screenToCanvas: (screenX: number, screenY: number) => { x: number; y: number };
};

const RULER_THICKNESS = 20;

function pickMajorStep(zoom: number): number {
  const minScreenPx = 68;
  const targetCanvas = minScreenPx / Math.max(zoom, 0.1);
  const candidates = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
  for (const step of candidates) {
    if (step >= targetCanvas) return step;
  }
  return 2000;
}

function makeUid(): string {
  return `guide-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Edge pixel rulers (`⇧R`), draggable snap guides (pulled from top/left rulers),
 * and freeform pixel tape measurement (active when `measureMode === true`, `R`).
 */
export function CanvasRulersOverlay({
  viewport,
  containerRef,
  showRulers,
  measureMode,
  guides,
  onGuidesChange,
  cursorCanvas,
  screenToCanvas,
}: CanvasRulersOverlayProps) {
  const [size, setSize] = React.useState({ width: 1440, height: 900 });
  const [draggingGuideId, setDraggingGuideId] = React.useState<string | null>(null);
  const [measureBox, setMeasureBox] = React.useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);

  React.useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  const majorStep = React.useMemo(() => pickMajorStep(viewport.zoom), [viewport.zoom]);
  const minorStep = majorStep / 5;

  const topTicks = React.useMemo(() => {
    if (!showRulers) return { majors: [] as { pos: number; screen: number }[], minors: [] as number[] };
    const startCanvas = Math.floor((RULER_THICKNESS - viewport.pan.x) / viewport.zoom / minorStep) * minorStep;
    const endCanvas = Math.ceil((size.width - viewport.pan.x) / viewport.zoom / minorStep) * minorStep;
    const majors: { pos: number; screen: number }[] = [];
    const minors: number[] = [];
    for (let c = startCanvas; c <= endCanvas; c += minorStep) {
      const screen = c * viewport.zoom + viewport.pan.x;
      if (screen < RULER_THICKNESS || screen > size.width) continue;
      if (Math.abs(Math.round(c / majorStep) * majorStep - c) < 0.001) {
        majors.push({ pos: Math.round(c), screen });
      } else {
        minors.push(screen);
      }
    }
    return { majors, minors };
  }, [showRulers, size.width, viewport.pan.x, viewport.zoom, majorStep, minorStep]);

  const leftTicks = React.useMemo(() => {
    if (!showRulers) return { majors: [] as { pos: number; screen: number }[], minors: [] as number[] };
    const startCanvas = Math.floor((RULER_THICKNESS - viewport.pan.y) / viewport.zoom / minorStep) * minorStep;
    const endCanvas = Math.ceil((size.height - viewport.pan.y) / viewport.zoom / minorStep) * minorStep;
    const majors: { pos: number; screen: number }[] = [];
    const minors: number[] = [];
    for (let c = startCanvas; c <= endCanvas; c += minorStep) {
      const screen = c * viewport.zoom + viewport.pan.y;
      if (screen < RULER_THICKNESS || screen > size.height) continue;
      if (Math.abs(Math.round(c / majorStep) * majorStep - c) < 0.001) {
        majors.push({ pos: Math.round(c), screen });
      } else {
        minors.push(screen);
      }
    }
    return { majors, minors };
  }, [showRulers, size.height, viewport.pan.y, viewport.zoom, majorStep, minorStep]);

  // Begin dragging a new or existing guide
  const startGuideDrag = React.useCallback(
    (axis: "h" | "v", existingId: string | null, initialClientX: number, initialClientY: number) => {
      const id = existingId ?? makeUid();
      const canvasPt = screenToCanvas(initialClientX, initialClientY);
      const initialPos = Math.round(axis === "h" ? canvasPt.y : canvasPt.x);

      if (!existingId) {
        onGuidesChange((prev) => [...prev, { id, axis, pos: initialPos }]);
      }
      setDraggingGuideId(id);

      const handleMove = (e: PointerEvent) => {
        const pt = screenToCanvas(e.clientX, e.clientY);
        const pos = Math.round(axis === "h" ? pt.y : pt.x);
        onGuidesChange((prev) => prev.map((g) => (g.id === id ? { ...g, pos } : g)));
      };

      const handleUp = (e: PointerEvent) => {
        window.removeEventListener("pointermove", handleMove, true);
        window.removeEventListener("pointerup", handleUp, true);
        setDraggingGuideId(null);

        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const dropInRuler =
            axis === "h"
              ? e.clientY - rect.top < RULER_THICKNESS
              : e.clientX - rect.left < RULER_THICKNESS;
          if (dropInRuler) {
            onGuidesChange((prev) => prev.filter((g) => g.id !== id));
          }
        }
      };

      window.addEventListener("pointermove", handleMove, true);
      window.addEventListener("pointerup", handleUp, true);
    },
    [containerRef, onGuidesChange, screenToCanvas],
  );

  // Measure tape drag handlers (only when measureMode is active)
  const handleMeasurePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = screenToCanvas(e.clientX, e.clientY);
    setMeasureBox({ startX: start.x, startY: start.y, currentX: start.x, currentY: start.y });

    const onMove = (moveE: PointerEvent) => {
      const curr = screenToCanvas(moveE.clientX, moveE.clientY);
      setMeasureBox((prev) => (prev ? { ...prev, currentX: curr.x, currentY: curr.y } : null));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  };

  React.useEffect(() => {
    if (!measureMode) setMeasureBox(null);
  }, [measureMode]);

  const cursorScreenX = cursorCanvas ? cursorCanvas.x * viewport.zoom + viewport.pan.x : null;
  const cursorScreenY = cursorCanvas ? cursorCanvas.y * viewport.zoom + viewport.pan.y : null;

  const measureMetrics = measureBox
    ? {
        x: Math.min(measureBox.startX, measureBox.currentX) * viewport.zoom + viewport.pan.x,
        y: Math.min(measureBox.startY, measureBox.currentY) * viewport.zoom + viewport.pan.y,
        wScreen: Math.abs(measureBox.currentX - measureBox.startX) * viewport.zoom,
        hScreen: Math.abs(measureBox.currentY - measureBox.startY) * viewport.zoom,
        wCanvas: Math.round(Math.abs(measureBox.currentX - measureBox.startX)),
        hCanvas: Math.round(Math.abs(measureBox.currentY - measureBox.startY)),
        x1: measureBox.startX * viewport.zoom + viewport.pan.x,
        y1: measureBox.startY * viewport.zoom + viewport.pan.y,
        x2: measureBox.currentX * viewport.zoom + viewport.pan.x,
        y2: measureBox.currentY * viewport.zoom + viewport.pan.y,
      }
    : null;

  return (
    <>
      {/* Interactive measure surface when Ruler tool is active */}
      {measureMode && (
        <div
          data-ruler-measure-surface="true"
          onPointerDown={handleMeasurePointerDown}
          className="absolute inset-0 z-10 cursor-crosshair"
        />
      )}

      {/* Draggable canvas guides (visible whenever rulers are on OR any guides exist) */}
      {(showRulers || guides.length > 0) && (
        <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden">
          {guides.map((g) => {
            const screenPos =
              g.axis === "h"
                ? g.pos * viewport.zoom + viewport.pan.y
                : g.pos * viewport.zoom + viewport.pan.x;
            const isDragging = draggingGuideId === g.id;
            return (
              <div
                key={g.id}
                data-canvas-guide={g.axis}
                title="Drag to move · Double-click or drag to ruler to remove"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.stopPropagation();
                  startGuideDrag(g.axis, g.id, e.clientX, e.clientY);
                }}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onGuidesChange((prev) => prev.filter((item) => item.id !== g.id));
                }}
                className={cn(
                  "pointer-events-auto group absolute select-none",
                  g.axis === "h"
                    ? "inset-x-0 h-[7px] -translate-y-[3px] cursor-ns-resize"
                    : "inset-y-0 w-[7px] -translate-x-[3px] cursor-ew-resize",
                )}
                style={g.axis === "h" ? { top: screenPos } : { left: screenPos }}
              >
                <div
                  className={cn(
                    "absolute bg-[#06B6D4] transition-opacity",
                    g.axis === "h" ? "inset-x-0 top-[3px] h-px" : "inset-y-0 left-[3px] w-px",
                    isDragging ? "opacity-100" : "opacity-80 group-hover:opacity-100",
                  )}
                />
                {isDragging && (
                  <span
                    className="pointer-events-none absolute rounded-[3px] bg-[#06B6D4] px-1.5 py-[1px] font-mono text-[10px] leading-none tabular-nums text-[#04181D]"
                    style={
                      g.axis === "h"
                        ? { left: "50%", top: 8, transform: "translateX(-50%)" }
                        : { left: 8, top: "50%", transform: "translateY(-50%)" }
                    }
                  >
                    {g.axis.toUpperCase()} {g.pos}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Freeform tape measure overlay */}
      {measureMetrics && (measureMetrics.wCanvas > 1 || measureMetrics.hCanvas > 1) && (
        <div className="pointer-events-none absolute inset-0 z-[16]">
          <div
            className="absolute border border-dashed border-[#E11D48] bg-[#E11D48]/10"
            style={{
              left: measureMetrics.x,
              top: measureMetrics.y,
              width: Math.max(1, measureMetrics.wScreen),
              height: Math.max(1, measureMetrics.hScreen),
            }}
          />
          <svg className="absolute inset-0 h-full w-full overflow-visible">
            <line
              x1={measureMetrics.x1}
              y1={measureMetrics.y1}
              x2={measureMetrics.x2}
              y2={measureMetrics.y2}
              stroke="#E11D48"
              strokeWidth={1.25}
            />
          </svg>
          <div
            className="absolute whitespace-nowrap rounded-[4px] bg-[#E11D48] px-2 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-white"
            style={{
              left: measureMetrics.x + measureMetrics.wScreen / 2,
              top: measureMetrics.y + measureMetrics.hScreen + 8,
              transform: "translateX(-50%)",
            }}
          >
            {measureMetrics.wCanvas} × {measureMetrics.hCanvas} ·{" "}
            {Math.round(Math.hypot(measureMetrics.wCanvas, measureMetrics.hCanvas))}px
          </div>
        </div>
      )}

      {/* Top & Left edge pixel rulers (below top floating chrome z-30 / panels z-20) */}
      {showRulers && (
        <div className="pointer-events-none absolute inset-0 z-[15] select-none">
          {/* Corner square */}
          <div
            className="pointer-events-auto absolute top-0 left-0 flex size-[20px] items-center justify-center border-r border-b border-[var(--border-subtle)] bg-[var(--topbar-bg)] font-mono text-[8.5px] text-[var(--text-muted)]"
            title={guides.length > 0 ? "Double-click to clear all guides" : "Pixel rulers (⇧R)"}
            onDoubleClick={() => onGuidesChange([])}
          >
            px
          </div>

          {/* Horizontal top ruler */}
          <div
            data-canvas-ruler="horizontal"
            title="Drag down to add a horizontal snap guide"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              startGuideDrag("h", null, e.clientX, e.clientY);
            }}
            className="pointer-events-auto absolute top-0 right-0 left-[20px] h-[20px] cursor-ns-resize overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--topbar-bg)]/95"
          >
            {topTicks.minors.map((screenX, idx) => (
              <div
                key={`m-${idx}`}
                className="absolute bottom-0 h-[4px] w-px bg-[var(--text-muted)]/35"
                style={{ left: screenX }}
              />
            ))}
            {topTicks.majors.map((t) => (
              <div key={`M-${t.pos}`} className="absolute top-0 bottom-0" style={{ left: t.screen }}>
                <div className="h-full w-px bg-[var(--text-muted)]/55" />
                <span className="absolute top-[2px] left-[3px] font-mono text-[9px] leading-none tabular-nums text-[var(--text-muted)]">
                  {t.pos}
                </span>
              </div>
            ))}
            {cursorScreenX !== null && cursorScreenX >= RULER_THICKNESS && (
              <div
                className="absolute top-0 bottom-0 w-px bg-[#4B57DB]"
                style={{ left: cursorScreenX }}
              />
            )}
          </div>

          {/* Vertical left ruler */}
          <div
            data-canvas-ruler="vertical"
            title="Drag right to add a vertical snap guide"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              startGuideDrag("v", null, e.clientX, e.clientY);
            }}
            className="pointer-events-auto absolute top-[20px] bottom-0 left-0 w-[20px] cursor-ew-resize overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--topbar-bg)]/95"
          >
            {leftTicks.minors.map((screenY, idx) => (
              <div
                key={`m-${idx}`}
                className="absolute right-0 h-px w-[4px] bg-[var(--text-muted)]/35"
                style={{ top: screenY }}
              />
            ))}
            {leftTicks.majors.map((t) => (
              <div key={`M-${t.pos}`} className="absolute right-0 left-0" style={{ top: t.screen }}>
                <div className="h-px w-full bg-[var(--text-muted)]/55" />
                <span
                  className="absolute left-[2px] font-mono text-[9px] leading-none tabular-nums text-[var(--text-muted)]"
                  style={{
                    top: 3,
                    writingMode: "vertical-rl",
                    transform: "rotate(180deg)",
                  }}
                >
                  {t.pos}
                </span>
              </div>
            ))}
            {cursorScreenY !== null && cursorScreenY >= RULER_THICKNESS && (
              <div
                className="absolute right-0 left-0 h-px bg-[#4B57DB]"
                style={{ top: cursorScreenY }}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}
