"use client";

import * as React from "react";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import {
  buildBezierPathD,
  penPathToFrameItem,
  type PenAnchor,
  type PenPoint,
} from "@/lib/canvas/pen-path";

type CanvasPenOverlayProps = {
  viewport: { pan: { x: number; y: number }; zoom: number };
  screenToCanvas: (screenX: number, screenY: number) => PenPoint;
  existingItems: CanvasItem[];
  dispatch: React.Dispatch<CanvasAction>;
  onDone: () => void;
};

const STROKE_COLOR = "#4B57DB";

function distance(a: PenPoint, b: PenPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Interactive Vector Bezier Pen overlay mounted on the canvas viewport when `activeTool === "pen"`.
 * - Click to place corner points
 * - Click + drag to pull symmetric cubic Bezier handles
 * - Click first anchor (with >= 3 points) to close & commit
 * - Double-click or press Enter to commit an open path; Backspace undoes last point; Esc cancels/commits
 */
export function CanvasPenOverlay({
  viewport,
  screenToCanvas,
  existingItems,
  dispatch,
  onDone,
}: CanvasPenOverlayProps) {
  const [anchors, setAnchors] = React.useState<PenAnchor[]>([]);
  const [cursorPt, setCursorPt] = React.useState<PenPoint | null>(null);
  const [draggingHandle, setDraggingHandle] = React.useState(false);

  const anchorsRef = React.useRef(anchors);
  anchorsRef.current = anchors;

  const invZoom = 1 / Math.max(viewport.zoom, 0.25);
  const closeRadius = 11 * invZoom;

  const commitPath = React.useCallback(
    (points: PenAnchor[], closed: boolean) => {
      if (points.length < 2) {
        setAnchors([]);
        onDone();
        return;
      }
      const item = penPathToFrameItem(points, closed, existingItems, STROKE_COLOR);
      dispatch({ type: "PUSH_HISTORY", description: "Drew vector path" });
      dispatch({ type: "ADD_ITEM", item });
      dispatch({ type: "SELECT_ITEM", itemId: item.id });
      setAnchors([]);
      onDone();
    },
    [dispatch, existingItems, onDone],
  );

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        commitPath(anchorsRef.current, false);
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (anchorsRef.current.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setAnchors((prev) => prev.slice(0, -1));
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (anchorsRef.current.length >= 2) {
          commitPath(anchorsRef.current, false);
        } else {
          setAnchors([]);
          onDone();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [commitPath, onDone]);

  const hoveringFirstToClose =
    anchors.length >= 3 && cursorPt !== null && distance(cursorPt, anchors[0]) <= closeRadius;

  const previewD = React.useMemo(() => {
    if (anchors.length === 0) return "";
    if (!cursorPt || draggingHandle || hoveringFirstToClose) {
      return buildBezierPathD(anchors, hoveringFirstToClose);
    }
    return buildBezierPathD([...anchors, { x: cursorPt.x, y: cursorPt.y }], false);
  }, [anchors, cursorPt, draggingHandle, hoveringFirstToClose]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = screenToCanvas(e.clientX, e.clientY);

    if (anchors.length >= 3 && distance(pt, anchors[0]) <= closeRadius) {
      commitPath(anchors, true);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingHandle(true);
    setCursorPt(pt);
    setAnchors((prev) => [...prev, { x: pt.x, y: pt.y }]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = screenToCanvas(e.clientX, e.clientY);
    setCursorPt(pt);

    if (!draggingHandle) return;
    setAnchors((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (distance(pt, last) < 3 * invZoom) {
        return [...prev.slice(0, -1), { x: last.x, y: last.y }];
      }
      const handleOut: PenPoint = { x: pt.x, y: pt.y };
      const handleIn: PenPoint = {
        x: last.x * 2 - pt.x,
        y: last.y * 2 - pt.y,
      };
      return [...prev.slice(0, -1), { ...last, handleOut, handleIn }];
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingHandle) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDraggingHandle(false);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // Dedupe extra anchor dropped by second click of double-click if nearly identical
    const current = anchorsRef.current;
    const cleaned =
      current.length >= 2 && distance(current[current.length - 1], current[current.length - 2]) < 4 * invZoom
        ? current.slice(0, -1)
        : current;
    commitPath(cleaned, false);
  };

  return (
    <>
      <div
        data-pen-overlay="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        className="absolute inset-0 z-20 cursor-crosshair select-none"
      >
        <svg className="pointer-events-none h-full w-full overflow-visible">
          <g transform={`translate(${viewport.pan.x}, ${viewport.pan.y}) scale(${viewport.zoom})`}>
            {previewD && (
              <path
                d={previewD}
                fill={hoveringFirstToClose ? "rgba(75, 87, 219, 0.14)" : "none"}
                stroke={STROKE_COLOR}
                strokeWidth={2 * invZoom}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {anchors.map((a, idx) => {
              const isFirst = idx === 0;
              return (
                <g key={idx}>
                  {a.handleIn && (
                    <>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={a.handleIn.x}
                        y2={a.handleIn.y}
                        stroke={STROKE_COLOR}
                        strokeOpacity={0.75}
                        strokeWidth={1 * invZoom}
                      />
                      <circle
                        cx={a.handleIn.x}
                        cy={a.handleIn.y}
                        r={3 * invZoom}
                        fill="#FFFFFF"
                        stroke={STROKE_COLOR}
                        strokeWidth={1.25 * invZoom}
                      />
                    </>
                  )}
                  {a.handleOut && (
                    <>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={a.handleOut.x}
                        y2={a.handleOut.y}
                        stroke={STROKE_COLOR}
                        strokeOpacity={0.75}
                        strokeWidth={1 * invZoom}
                      />
                      <circle
                        cx={a.handleOut.x}
                        cy={a.handleOut.y}
                        r={3 * invZoom}
                        fill="#FFFFFF"
                        stroke={STROKE_COLOR}
                        strokeWidth={1.25 * invZoom}
                      />
                    </>
                  )}

                  {isFirst && hoveringFirstToClose && (
                    <circle
                      cx={a.x}
                      cy={a.y}
                      r={7 * invZoom}
                      fill="rgba(75, 87, 219, 0.18)"
                      stroke={STROKE_COLOR}
                      strokeWidth={1.25 * invZoom}
                    />
                  )}
                  <rect
                    x={a.x - 3.5 * invZoom}
                    y={a.y - 3.5 * invZoom}
                    width={7 * invZoom}
                    height={7 * invZoom}
                    fill={isFirst && hoveringFirstToClose ? STROKE_COLOR : "#FFFFFF"}
                    stroke={STROKE_COLOR}
                    strokeWidth={1.5 * invZoom}
                  />
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/* Subtle status helper pill above dock */}
      <div
        className="pointer-events-none absolute bottom-[70px] left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]"
        style={{ boxShadow: "var(--pill-shadow)" }}
      >
        <span>
          {anchors.length === 0
            ? "Click to add anchor · Drag to curve"
            : hoveringFirstToClose
              ? "Click first point to close & finish"
              : `${anchors.length} point${anchors.length === 1 ? "" : "s"} · Double-click or Enter to finish · Esc to cancel`}
        </span>
      </div>
    </>
  );
}
