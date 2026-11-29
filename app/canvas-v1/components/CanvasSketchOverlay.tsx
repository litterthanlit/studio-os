"use client";

import * as React from "react";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import type { CanvasItem, SketchItem } from "@/lib/canvas/unified-canvas-state";
import {
  MAX_SKETCH_POINTS,
  SKETCH_HIGHLIGHTER_OPACITY,
  SKETCH_STROKE_WIDTHS,
  buildSmoothSketchPathD,
  hitTestSketchStroke,
  isValidSketchTarget,
  quantizeSketchPoints,
  simplifySketchPoints,
  type SketchPoint,
  type SketchToolStyle,
} from "@/lib/canvas/sketch-path";
import { isModalDialogOpen } from "../hooks/useCanvasKeyboard";
import { shouldCanvasHandleKey } from "../hooks/canvas-keyboard-scope";

export type CanvasSketchOverlayProps = {
  viewport: { pan: { x: number; y: number }; zoom: number };
  screenToCanvas: (screenX: number, screenY: number) => SketchPoint;
  items: readonly CanvasItem[];
  style: SketchToolStyle;
  color: string;
  isEraser: boolean;
  promptOpen?: boolean;
  activeSessionSketchId: string | null;
  onSessionSketchIdChange: (sketchId: string | null) => void;
  spaceHeldRef?: React.RefObject<boolean>;
  dispatch: React.Dispatch<CanvasAction>;
  onDone: () => void;
};

let sketchUidCounter = 0;

function nextSketchId(prefix: string, existingIds?: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    sketchUidCounter += 1;
    const candidate = `${prefix}-${Date.now().toString(36)}-${sketchUidCounter.toString(36)}`;
    if (!existingIds || !existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function findTopmostSketchTarget(
  pt: SketchPoint,
  items: readonly CanvasItem[],
): CanvasItem | null {
  let best: CanvasItem | null = null;
  for (const item of items) {
    if (!isValidSketchTarget(item)) continue;
    if (
      pt.x >= item.x &&
      pt.x <= item.x + item.width &&
      pt.y >= item.y &&
      pt.y <= item.y + item.height
    ) {
      if (!best || item.zIndex >= best.zIndex) {
        best = item;
      }
    }
  }
  return best;
}

/**
 * Interactive freehand Sketch & Redline overlay mounted on the canvas viewport
 * when `activeTool === "sketch"`.
 *
 * - Draw mode (`!isEraser`): captures pointer, attaches to topmost valid target
 *   under pointerdown, groups strokes into the active session sketch while target
 *   matches, renders a 60fps smooth SVG preview, and commits on pointerup with
 *   `PUSH_HISTORY` + `ADD_SKETCH_STROKE`.
 * - Eraser mode (`isEraser`): drag-erases strokes hit by `hitTestSketchStroke`
 *   (highest `zIndex` sketch first) with a single `PUSH_HISTORY` per drag gesture.
 * - Pressing `Escape` returns to Select (`onDone`).
 */
export function CanvasSketchOverlay({
  viewport,
  screenToCanvas,
  items,
  style,
  color,
  isEraser,
  promptOpen = false,
  activeSessionSketchId,
  onSessionSketchIdChange,
  spaceHeldRef,
  dispatch,
  onDone,
}: CanvasSketchOverlayProps) {
  const [livePoints, setLivePoints] = React.useState<SketchPoint[]>([]);
  const [eraserCursor, setEraserCursor] = React.useState<SketchPoint | null>(null);

  const itemsRef = React.useRef(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const drawRef = React.useRef<{
    active: boolean;
    pointerId: number;
    sketchId: string;
    targetItemId: string | null;
    points: SketchPoint[];
  } | null>(null);

  const eraseRef = React.useRef<{
    active: boolean;
    pointerId: number;
    historyPushed: boolean;
    erasedKeys: Set<string>;
  } | null>(null);

  // Escape exits Sketch mode cleanly (cancelling any in-progress stroke),
  // without stealing Escape from open Direction drawer, modals, or focused inputs when idle.
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const midGesture = Boolean(drawRef.current?.active || eraseRef.current?.active);
      if (
        !midGesture &&
        (promptOpen || isModalDialogOpen(document) || !shouldCanvasHandleKey(e))
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      drawRef.current = null;
      eraseRef.current = null;
      setLivePoints([]);
      onDone();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onDone, promptOpen]);

  const eraseAtPoint = React.useCallback(
    (pt: SketchPoint) => {
      const eraseState = eraseRef.current;
      if (!eraseState || !eraseState.active) return;

      const currentItems = itemsRef.current;
      const hitRadius = 12 / Math.max(viewport.zoom, 0.25);

      const visibleSketches = currentItems
        .filter((item): item is SketchItem => item.kind === "sketch" && item.visible !== false)
        .sort((a, b) => b.zIndex - a.zIndex);

      for (const sketch of visibleSketches) {
        // Filter out strokes already erased in this drag gesture before React re-renders.
        const remainingStrokes = sketch.strokes.filter(
          (stroke) => !eraseState.erasedKeys.has(`${sketch.id}:${stroke.id}`),
        );
        if (remainingStrokes.length === 0) continue;

        const candidate: SketchItem =
          remainingStrokes.length === sketch.strokes.length
            ? sketch
            : { ...sketch, strokes: remainingStrokes };

        const hitStrokeId = hitTestSketchStroke(candidate, pt, currentItems, hitRadius);
        if (!hitStrokeId) continue;

        const key = `${sketch.id}:${hitStrokeId}`;
        if (eraseState.erasedKeys.has(key)) continue;

        if (!eraseState.historyPushed) {
          dispatch({ type: "PUSH_HISTORY", description: "Erased sketch stroke" });
          eraseState.historyPushed = true;
        }
        eraseState.erasedKeys.add(key);
        dispatch({
          type: "ERASE_SKETCH_STROKE",
          sketchId: sketch.id,
          strokeId: hitStrokeId,
        });
        // Erase topmost hit stroke per sample step for tactile control.
        break;
      }
    },
    [dispatch, viewport.zoom],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow middle-mouse or Space+drag panning to bubble through to the canvas surface.
    if (e.button !== 0 || spaceHeldRef?.current) return;

    e.preventDefault();
    e.stopPropagation();

    const pt = screenToCanvas(e.clientX, e.clientY);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (isEraser) {
      setEraserCursor(pt);
      eraseRef.current = {
        active: true,
        pointerId: e.pointerId,
        historyPushed: false,
        erasedKeys: new Set(),
      };
      eraseAtPoint(pt);
      return;
    }

    const currentItems = itemsRef.current;
    const hitTarget = findTopmostSketchTarget(pt, currentItems);
    const targetItemId = hitTarget?.id ?? null;

    // Predictable session grouping: reuse activeSessionSketchId only when it still
    // exists, is visible, and targets the exact same canvas item (or both free-floating).
    const existingSessionSketch = activeSessionSketchId
      ? currentItems.find(
          (item): item is SketchItem =>
            item.kind === "sketch" &&
            item.id === activeSessionSketchId &&
            item.visible !== false,
        )
      : undefined;

    let sketchId: string;
    if (
      existingSessionSketch &&
      (existingSessionSketch.targetItemId ?? null) === targetItemId
    ) {
      sketchId = existingSessionSketch.id;
    } else {
      const existingIds = new Set(currentItems.map((item) => item.id));
      sketchId = nextSketchId("sketch", existingIds);
    }

    drawRef.current = {
      active: true,
      pointerId: e.pointerId,
      sketchId,
      targetItemId,
      points: [pt],
    };
    setLivePoints([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = screenToCanvas(e.clientX, e.clientY);

    if (isEraser) {
      setEraserCursor(pt);
      if (eraseRef.current?.active) {
        eraseAtPoint(pt);
      }
      return;
    }

    const drawState = drawRef.current;
    if (!drawState || !drawState.active) return;

    const prev = drawState.points[drawState.points.length - 1];
    // Skip near-duplicate points (< 0.5 screen px) to keep live array lean.
    const minDist = 0.5 / Math.max(viewport.zoom, 0.25);
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < minDist) {
      return;
    }

    drawState.points.push(pt);
    setLivePoints([...drawState.points]);
  };

  const finishGesture = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (eraseRef.current?.active) {
      eraseRef.current = null;
      return;
    }

    const drawState = drawRef.current;
    if (!drawState || !drawState.active) return;
    drawRef.current = null;
    setLivePoints([]);

    if (cancelled || drawState.points.length === 0) return;

    const strokeId = nextSketchId("stroke");
    dispatch({ type: "PUSH_HISTORY", description: "Drew sketch stroke" });
    dispatch({
      type: "ADD_SKETCH_STROKE",
      sketchId: drawState.sketchId,
      strokeId,
      points: drawState.points,
      color,
      strokeWidth: SKETCH_STROKE_WIDTHS[style],
      style,
      targetItemId: drawState.targetItemId,
    });
    onSessionSketchIdChange(drawState.sketchId);
  };

  const livePreviewD = React.useMemo(() => {
    if (livePoints.length === 0) return "";
    const previewPts =
      livePoints.length > MAX_SKETCH_POINTS
        ? simplifySketchPoints(livePoints, 1.5)
        : livePoints;
    const quantized = quantizeSketchPoints(previewPts, { x: 0, y: 0 });
    return buildSmoothSketchPathD(quantized);
  }, [livePoints]);

  const invZoom = 1 / Math.max(viewport.zoom, 0.25);
  const eraserRadiusWorld = 12 * invZoom;

  return (
    <div
      data-sketch-overlay="true"
      data-sketch-mode={isEraser ? "eraser" : style}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishGesture(e, false)}
      onPointerCancel={(e) => finishGesture(e, true)}
      onPointerLeave={() => {
        if (!eraseRef.current?.active) {
          setEraserCursor(null);
        }
      }}
      className={
        isEraser
          ? "absolute inset-0 z-20 cursor-none select-none touch-none"
          : "absolute inset-0 z-20 cursor-crosshair select-none touch-none"
      }
    >
      <svg className="pointer-events-none h-full w-full overflow-visible">
        <g transform={`translate(${viewport.pan.x}, ${viewport.pan.y}) scale(${viewport.zoom})`}>
          {livePreviewD && (
            <path
              d={livePreviewD}
              fill="none"
              stroke={color}
              strokeWidth={SKETCH_STROKE_WIDTHS[style]}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={style === "highlighter" ? SKETCH_HIGHLIGHTER_OPACITY : 1}
            />
          )}

          {isEraser && eraserCursor && (
            <circle
              cx={eraserCursor.x}
              cy={eraserCursor.y}
              r={eraserRadiusWorld}
              fill="rgba(75, 87, 219, 0.08)"
              stroke="#4B57DB"
              strokeWidth={1.25 * invZoom}
            />
          )}
        </g>
      </svg>
    </div>
  );
}
