"use client";

import * as React from "react";
import type {
  DesignNode,
  DesignNodeStyle,
  GradientValue,
} from "@/lib/canvas/design-node";
import { CANVAS_SEL_PRIMARY } from "@/app/canvas-v1/canvas-selection-tokens";
import {
  conicAngleFromCenter,
  cornerHandlePosition,
  dragDeltaToCornerRadius,
  endpointsToLinearAngle,
  formatCornerRadii,
  linearGradientEndpoints,
  parseCornerRadii,
  pointToGradientCenterPct,
  pointToLinearStopPosition,
  type CornerKey,
  type CornerRadii,
  type Point2D,
} from "@/lib/canvas/direct-handle-math";

export type DirectManipulationHandlesProps = {
  node: DesignNode;
  nodeRect: { width: number; height: number };
  zoom: number;
  onUpdateStyle: (styleUpdate: Partial<DesignNodeStyle>) => void;
  onPushHistory?: (description: string) => void;
  onDragStateChange?: (dragging: boolean) => void;
};

const CORNERS: readonly CornerKey[] = ["tl", "tr", "br", "bl"];

const CORNER_CURSORS: Record<CornerKey, string> = {
  tl: "nwse-resize",
  tr: "nesw-resize",
  br: "nwse-resize",
  bl: "nesw-resize",
};

type LiveReadout = {
  text: string;
  x: number;
  y: number;
};

type CornerDragSession = {
  kind: "corner";
  corner: CornerKey;
  startClientX: number;
  startClientY: number;
  startRadii: CornerRadii;
  initialBorderRadius: number | string | undefined;
  maxRadius: number;
  historyPushed: boolean;
  lastEmittedKey: string | null;
  pointerId: number;
  pointerTarget: Element | null;
};

type GradientDragTarget =
  | { mode: "linear-endpoint"; endpoint: "start" | "end"; startPt: Point2D; center: Point2D }
  | { mode: "linear-stop"; stopIndex: number; startPt: Point2D; lineStart: Point2D; lineEnd: Point2D }
  | { mode: "center"; startPt: Point2D }
  | { mode: "conic-angle"; startPt: Point2D; center: Point2D };

type GradientDragSession = {
  kind: "gradient";
  target: GradientDragTarget;
  startClientX: number;
  startClientY: number;
  initialGradient: GradientValue;
  historyPushed: boolean;
  lastEmittedKey: string | null;
  pointerId: number;
  pointerTarget: Element | null;
};

type ActiveDragSession = CornerDragSession | GradientDragSession;

function toLocalDelta(
  dxScreen: number,
  dyScreen: number,
  coordScale: number,
  rotationDeg: number,
): Point2D {
  const rawDx = dxScreen / coordScale;
  const rawDy = dyScreen / coordScale;
  if (rotationDeg === 0) {
    return { x: rawDx, y: rawDy };
  }
  const rad = (-rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  return {
    x: rawDx * cosR - rawDy * sinR,
    y: rawDx * sinR + rawDy * cosR,
  };
}

function snapCenterAxisPct(value: number): number {
  const snapped = Math.round(value / 25) * 25;
  return Math.max(0, Math.min(100, snapped));
}

function cloneGradient(gradient: GradientValue): GradientValue {
  return {
    ...gradient,
    position: gradient.position ? { ...gradient.position } : undefined,
    stops: gradient.stops.map((stop) => ({ ...stop })),
  };
}

export function DirectManipulationHandles({
  node,
  nodeRect,
  zoom,
  onUpdateStyle,
  onPushHistory,
  onDragStateChange,
}: DirectManipulationHandlesProps) {
  const invZoom = 1 / Math.max(zoom, 0.25);
  const coordScale = zoom > 0 ? zoom : 1;
  const rotationDeg = node.style.transform?.rotate ?? 0;

  const [activeKind, setActiveKind] = React.useState<"corner" | "gradient" | null>(null);
  const [activeCorner, setActiveCorner] = React.useState<CornerKey | null>(null);
  const [hoveredCorner, setHoveredCorner] = React.useState<CornerKey | null>(null);
  const [liveReadout, setLiveReadout] = React.useState<LiveReadout | null>(null);
  const dragRef = React.useRef<ActiveDragSession | null>(null);

  const onDragStateChangeRef = React.useRef(onDragStateChange);
  React.useEffect(() => {
    onDragStateChangeRef.current = onDragStateChange;
  }, [onDragStateChange]);

  const finishDrag = React.useCallback((restoreOriginal = false) => {
    const session = dragRef.current;
    if (!session) return;

    try {
      session.pointerTarget?.releasePointerCapture(session.pointerId);
    } catch {
      // Ignore synthetic or already-released pointer captures
    }

    if (restoreOriginal && session.historyPushed) {
      if (session.kind === "corner") {
        onUpdateStyle({ borderRadius: session.initialBorderRadius });
      } else {
        onUpdateStyle({ gradient: cloneGradient(session.initialGradient) });
      }
    }

    dragRef.current = null;
    setActiveKind(null);
    setActiveCorner(null);
    setLiveReadout(null);
    onDragStateChangeRef.current?.(false);
  }, [onUpdateStyle]);

  // Escape cancels an active drag cleanly
  React.useEffect(() => {
    if (!activeKind) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finishDrag(true);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeKind, finishDrag]);

  // Clean up drag state if the overlay unmounts mid-drag
  React.useEffect(() => {
    return () => {
      if (dragRef.current) {
        dragRef.current = null;
        onDragStateChangeRef.current?.(false);
      }
    };
  }, []);

  // ── Corner Radius Handles ──────────────────────────────────────────────────

  const supportsCornerRadius =
    node.type === "frame" ||
    node.type === "image" ||
    node.type === "button" ||
    node.type === "input";
  const showCornerHandles =
    supportsCornerRadius &&
    nodeRect.width >= 48 &&
    nodeRect.height >= 48 &&
    activeKind !== "gradient";

  const maxRadius = Math.max(0, Math.min(nodeRect.width, nodeRect.height) / 2);
  const currentRadii = React.useMemo(
    () => parseCornerRadii(node.style.borderRadius, maxRadius),
    [node.style.borderRadius, maxRadius],
  );

  const handleCornerPointerDown = React.useCallback(
    (corner: CornerKey, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic test environments
      }

      dragRef.current = {
        kind: "corner",
        corner,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startRadii: { ...currentRadii },
        initialBorderRadius: node.style.borderRadius,
        maxRadius,
        historyPushed: false,
        lastEmittedKey: null,
        pointerId: e.pointerId,
        pointerTarget: e.currentTarget,
      };
      setActiveKind("corner");
      setActiveCorner(corner);
      onDragStateChangeRef.current?.(true);
    },
    [currentRadii, maxRadius, node.style.borderRadius],
  );

  const handleCornerPointerMove = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragRef.current;
      if (!session || session.kind !== "corner") return;
      e.stopPropagation();

      const dxScreen = e.clientX - session.startClientX;
      const dyScreen = e.clientY - session.startClientY;
      if (!session.historyPushed && Math.hypot(dxScreen, dyScreen) <= 1) {
        return;
      }

      if (!session.historyPushed) {
        session.historyPushed = true;
        onPushHistory?.("Adjusted corner radius");
      }

      const { x: dx, y: dy } = toLocalDelta(dxScreen, dyScreen, coordScale, rotationDeg);
      const nextRadius = dragDeltaToCornerRadius(
        session.corner,
        session.startRadii[session.corner],
        dx,
        dy,
        session.maxRadius,
      );

      const nextRadii: CornerRadii = e.altKey
        ? { ...session.startRadii, [session.corner]: nextRadius }
        : { tl: nextRadius, tr: nextRadius, br: nextRadius, bl: nextRadius };

      const formatted = formatCornerRadii(nextRadii);
      const emitKey = String(formatted);
      if (session.lastEmittedKey !== emitKey) {
        session.lastEmittedKey = emitKey;
        onUpdateStyle({ borderRadius: formatted });
      }

      const handlePos = cornerHandlePosition(
        session.corner,
        nextRadius,
        nodeRect.width,
        nodeRect.height,
        12 * invZoom,
      );
      setLiveReadout({
        text: e.altKey
          ? `${session.corner.toUpperCase()} ${nextRadius}px`
          : `R ${nextRadius}px`,
        x: handlePos.x,
        y: handlePos.y - 16 * invZoom,
      });
    },
    [coordScale, invZoom, nodeRect.height, nodeRect.width, onPushHistory, onUpdateStyle, rotationDeg],
  );

  const handlePointerUpOrCancel = React.useCallback(
    (e: React.PointerEvent) => {
      if (!dragRef.current) return;
      e.stopPropagation();
      finishDrag(false);
    },
    [finishDrag],
  );

  // ── Gradient Vector Handles ────────────────────────────────────────────────

  const gradient = node.style.gradient;
  const showGradientHandles =
    Boolean(gradient && gradient.stops.length >= 2) && activeKind !== "corner";

  const startGradientDrag = React.useCallback(
    (target: GradientDragTarget, e: React.PointerEvent<SVGElement>) => {
      if (e.button !== 0 || !gradient) return;
      e.stopPropagation();
      e.preventDefault();

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in synthetic test environments
      }

      dragRef.current = {
        kind: "gradient",
        target,
        startClientX: e.clientX,
        startClientY: e.clientY,
        initialGradient: cloneGradient(gradient),
        historyPushed: false,
        lastEmittedKey: null,
        pointerId: e.pointerId,
        pointerTarget: e.currentTarget,
      };
      setActiveKind("gradient");
      onDragStateChangeRef.current?.(true);
    },
    [gradient],
  );

  const handleGradientPointerMove = React.useCallback(
    (e: React.PointerEvent<SVGElement>) => {
      const session = dragRef.current;
      if (!session || session.kind !== "gradient") return;
      e.stopPropagation();

      const dxScreen = e.clientX - session.startClientX;
      const dyScreen = e.clientY - session.startClientY;
      if (!session.historyPushed && Math.hypot(dxScreen, dyScreen) <= 1) {
        return;
      }

      if (!session.historyPushed) {
        session.historyPushed = true;
        onPushHistory?.("Adjusted gradient");
      }

      const { x: dx, y: dy } = toLocalDelta(dxScreen, dyScreen, coordScale, rotationDeg);
      const target = session.target;
      const newPt: Point2D = { x: target.startPt.x + dx, y: target.startPt.y + dy };
      const baseGradient = session.initialGradient;

      if (target.mode === "linear-endpoint") {
        const nextAngle =
          target.endpoint === "end"
            ? endpointsToLinearAngle(target.center, newPt, e.shiftKey)
            : endpointsToLinearAngle(newPt, target.center, e.shiftKey);

        const emitKey = `angle:${nextAngle}`;
        if (session.lastEmittedKey !== emitKey) {
          session.lastEmittedKey = emitKey;
          onUpdateStyle({
            gradient: {
              ...baseGradient,
              stops: baseGradient.stops.map((s) => ({ ...s })),
              angle: nextAngle,
            },
          });
        }
        setLiveReadout({
          text: `${nextAngle}°`,
          x: Math.max(0, Math.min(nodeRect.width, newPt.x)),
          y: Math.max(0, Math.min(nodeRect.height, newPt.y)) - 18 * invZoom,
        });
        return;
      }

      if (target.mode === "linear-stop") {
        const nextPosition = pointToLinearStopPosition(
          newPt,
          target.lineStart,
          target.lineEnd,
        );
        const emitKey = `stop:${target.stopIndex}:${nextPosition}`;
        if (session.lastEmittedKey !== emitKey) {
          session.lastEmittedKey = emitKey;
          const nextStops = baseGradient.stops.map((stop, idx) =>
            idx === target.stopIndex ? { ...stop, position: nextPosition } : { ...stop },
          );
          onUpdateStyle({
            gradient: {
              ...baseGradient,
              stops: nextStops,
            },
          });
        }
        const t = nextPosition / 100;
        const px = target.lineStart.x + (target.lineEnd.x - target.lineStart.x) * t;
        const py = target.lineStart.y + (target.lineEnd.y - target.lineStart.y) * t;
        setLiveReadout({
          text: `${nextPosition}%`,
          x: px,
          y: py - 16 * invZoom,
        });
        return;
      }

      if (target.mode === "center") {
        const rawPos = pointToGradientCenterPct(newPt, nodeRect.width, nodeRect.height);
        const nextPos = e.shiftKey
          ? { x: snapCenterAxisPct(rawPos.x), y: snapCenterAxisPct(rawPos.y) }
          : rawPos;
        const emitKey = `pos:${nextPos.x},${nextPos.y}`;
        if (session.lastEmittedKey !== emitKey) {
          session.lastEmittedKey = emitKey;
          onUpdateStyle({
            gradient: {
              ...baseGradient,
              stops: baseGradient.stops.map((s) => ({ ...s })),
              position: nextPos,
            },
          });
        }
        setLiveReadout({
          text: `${nextPos.x}%, ${nextPos.y}%`,
          x: (nextPos.x / 100) * nodeRect.width,
          y: (nextPos.y / 100) * nodeRect.height - 18 * invZoom,
        });
        return;
      }

      if (target.mode === "conic-angle") {
        const nextAngle = conicAngleFromCenter(target.center, newPt, e.shiftKey);
        const emitKey = `conic:${nextAngle}`;
        if (session.lastEmittedKey !== emitKey) {
          session.lastEmittedKey = emitKey;
          onUpdateStyle({
            gradient: {
              ...baseGradient,
              stops: baseGradient.stops.map((s) => ({ ...s })),
              angle: nextAngle,
            },
          });
        }
        setLiveReadout({
          text: `${nextAngle}°`,
          x: Math.max(0, Math.min(nodeRect.width, newPt.x)),
          y: Math.max(0, Math.min(nodeRect.height, newPt.y)) - 18 * invZoom,
        });
      }
    },
    [coordScale, invZoom, nodeRect.height, nodeRect.width, onPushHistory, onUpdateStyle, rotationDeg],
  );

  if (!showCornerHandles && !showGradientHandles) {
    return null;
  }

  const cornerDotSize = 8 * invZoom;
  const cornerHitSize = 16 * invZoom;
  const cornerBorderWidth = 1.5 * invZoom;
  const isGradientDragging = activeKind === "gradient";

  // Precompute gradient geometry when visible
  let gradientOverlay: React.ReactNode = null;
  if (showGradientHandles && gradient) {
    const sortedStops = [...gradient.stops].sort((a, b) => a.position - b.position);
    const firstStopColor = sortedStops[0]?.color ?? "#FFFFFF";
    const lastStopColor = sortedStops[sortedStops.length - 1]?.color ?? "#000000";

    if (gradient.type === "linear") {
      const angle =
        typeof gradient.angle === "number" && Number.isFinite(gradient.angle)
          ? gradient.angle
          : 180;
      const { start, end } = linearGradientEndpoints(angle, nodeRect.width, nodeRect.height);
      const center: Point2D = { x: nodeRect.width / 2, y: nodeRect.height / 2 };

      // Unit direction vector along the gradient line for offsetting start/end
      // rotation rings cleanly outside 0%/100% stop dots.
      const rad = (angle * Math.PI) / 180;
      const ux = Math.sin(rad);
      const uy = -Math.cos(rad);
      const endpointOffset = 12 * invZoom;
      const startHandlePt: Point2D = {
        x: start.x - ux * endpointOffset,
        y: start.y - uy * endpointOffset,
      };
      const endHandlePt: Point2D = {
        x: end.x + ux * endpointOffset,
        y: end.y + uy * endpointOffset,
      };

      gradientOverlay = (
        <>
          {/* White-haloed #4B57DB gradient vector line */}
          <line
            x1={startHandlePt.x}
            y1={startHandlePt.y}
            x2={endHandlePt.x}
            y2={endHandlePt.y}
            stroke="rgba(255, 255, 255, 0.85)"
            strokeWidth={3.5 * invZoom}
            strokeLinecap="round"
          />
          <line
            x1={startHandlePt.x}
            y1={startHandlePt.y}
            x2={endHandlePt.x}
            y2={endHandlePt.y}
            stroke={CANVAS_SEL_PRIMARY}
            strokeWidth={1.5 * invZoom}
            strokeLinecap="round"
          />

          {/* Stop dots along start -> end */}
          {gradient.stops.map((stop, index) => {
            const pct = Math.max(0, Math.min(100, Number.isFinite(stop.position) ? stop.position : 0));
            const t = pct / 100;
            const sx = start.x + (end.x - start.x) * t;
            const sy = start.y + (end.y - start.y) * t;
            return (
              <g
                key={`stop-${index}`}
                data-gradient-stop-handle={index}
                style={{
                  pointerEvents: "auto",
                  cursor: isGradientDragging ? "grabbing" : "grab",
                }}
                onPointerDown={(e) =>
                  startGradientDrag(
                    {
                      mode: "linear-stop",
                      stopIndex: index,
                      startPt: { x: sx, y: sy },
                      lineStart: start,
                      lineEnd: end,
                    },
                    e,
                  )
                }
                onPointerMove={handleGradientPointerMove}
                onPointerUp={handlePointerUpOrCancel}
                onPointerCancel={handlePointerUpOrCancel}
              >
                <title>{`Drag to slide stop (${Math.round(pct)}%)`}</title>
                <circle cx={sx} cy={sy} r={9 * invZoom} fill="transparent" />
                <circle
                  cx={sx}
                  cy={sy}
                  r={5.25 * invZoom}
                  fill="#FFFFFF"
                  stroke={CANVAS_SEL_PRIMARY}
                  strokeWidth={1.5 * invZoom}
                />
                <circle cx={sx} cy={sy} r={3.25 * invZoom} fill={stop.color} />
              </g>
            );
          })}

          {/* Start endpoint angle handle */}
          <g
            data-gradient-handle="start"
            style={{
              pointerEvents: "auto",
              cursor: isGradientDragging ? "grabbing" : "grab",
            }}
            onPointerDown={(e) =>
              startGradientDrag(
                {
                  mode: "linear-endpoint",
                  endpoint: "start",
                  startPt: startHandlePt,
                  center,
                },
                e,
              )
            }
            onPointerMove={handleGradientPointerMove}
            onPointerUp={handlePointerUpOrCancel}
            onPointerCancel={handlePointerUpOrCancel}
          >
            <title>Drag to rotate gradient (Shift: snap 15°)</title>
            <circle cx={startHandlePt.x} cy={startHandlePt.y} r={11 * invZoom} fill="transparent" />
            <circle
              cx={startHandlePt.x}
              cy={startHandlePt.y}
              r={6.5 * invZoom}
              fill="#FFFFFF"
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.5 * invZoom}
            />
            <circle cx={startHandlePt.x} cy={startHandlePt.y} r={4 * invZoom} fill={firstStopColor} />
          </g>

          {/* End endpoint angle handle */}
          <g
            data-gradient-handle="end"
            style={{
              pointerEvents: "auto",
              cursor: isGradientDragging ? "grabbing" : "grab",
            }}
            onPointerDown={(e) =>
              startGradientDrag(
                {
                  mode: "linear-endpoint",
                  endpoint: "end",
                  startPt: endHandlePt,
                  center,
                },
                e,
              )
            }
            onPointerMove={handleGradientPointerMove}
            onPointerUp={handlePointerUpOrCancel}
            onPointerCancel={handlePointerUpOrCancel}
          >
            <title>Drag to rotate gradient (Shift: snap 15°)</title>
            <circle cx={endHandlePt.x} cy={endHandlePt.y} r={11 * invZoom} fill="transparent" />
            <circle
              cx={endHandlePt.x}
              cy={endHandlePt.y}
              r={6.5 * invZoom}
              fill="#FFFFFF"
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.5 * invZoom}
            />
            <circle cx={endHandlePt.x} cy={endHandlePt.y} r={4 * invZoom} fill={lastStopColor} />
          </g>
        </>
      );
    } else if (gradient.type === "radial") {
      const cxPct =
        typeof gradient.position?.x === "number" && Number.isFinite(gradient.position.x)
          ? gradient.position.x
          : 50;
      const cyPct =
        typeof gradient.position?.y === "number" && Number.isFinite(gradient.position.y)
          ? gradient.position.y
          : 50;
      const cx = (cxPct / 100) * nodeRect.width;
      const cy = (cyPct / 100) * nodeRect.height;
      const tick = 10 * invZoom;

      gradientOverlay = (
        <g
          data-gradient-handle="center"
          style={{
            pointerEvents: "auto",
            cursor: isGradientDragging ? "grabbing" : "move",
          }}
          onPointerDown={(e) =>
            startGradientDrag({ mode: "center", startPt: { x: cx, y: cy } }, e)
          }
          onPointerMove={handleGradientPointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
        >
          <title>Drag to move radial center (Shift: snap 25% axes)</title>
          <circle cx={cx} cy={cy} r={14 * invZoom} fill="transparent" />
          <line
            x1={cx - tick}
            y1={cy}
            x2={cx + tick}
            y2={cy}
            stroke="rgba(255, 255, 255, 0.85)"
            strokeWidth={3 * invZoom}
          />
          <line
            x1={cx}
            y1={cy - tick}
            x2={cx}
            y2={cy + tick}
            stroke="rgba(255, 255, 255, 0.85)"
            strokeWidth={3 * invZoom}
          />
          <line
            x1={cx - tick}
            y1={cy}
            x2={cx + tick}
            y2={cy}
            stroke={CANVAS_SEL_PRIMARY}
            strokeWidth={1.25 * invZoom}
          />
          <line
            x1={cx}
            y1={cy - tick}
            x2={cx}
            y2={cy + tick}
            stroke={CANVAS_SEL_PRIMARY}
            strokeWidth={1.25 * invZoom}
          />
          <circle
            cx={cx}
            cy={cy}
            r={7 * invZoom}
            fill="#FFFFFF"
            stroke={CANVAS_SEL_PRIMARY}
            strokeWidth={1.5 * invZoom}
          />
          <circle cx={cx} cy={cy} r={2.5 * invZoom} fill={CANVAS_SEL_PRIMARY} />
        </g>
      );
    } else if (gradient.type === "conic") {
      const cxPct =
        typeof gradient.position?.x === "number" && Number.isFinite(gradient.position.x)
          ? gradient.position.x
          : 50;
      const cyPct =
        typeof gradient.position?.y === "number" && Number.isFinite(gradient.position.y)
          ? gradient.position.y
          : 50;
      const angle =
        typeof gradient.angle === "number" && Number.isFinite(gradient.angle)
          ? gradient.angle
          : 0;
      const cx = (cxPct / 100) * nodeRect.width;
      const cy = (cyPct / 100) * nodeRect.height;
      const rad = (angle * Math.PI) / 180;
      const armLen = Math.max(
        28 * invZoom,
        Math.min(nodeRect.width, nodeRect.height) * 0.28,
      );
      const anglePt: Point2D = {
        x: cx + Math.sin(rad) * armLen,
        y: cy - Math.cos(rad) * armLen,
      };
      const tick = 10 * invZoom;

      gradientOverlay = (
        <>
          {/* Conic angle arm */}
          <line
            x1={cx}
            y1={cy}
            x2={anglePt.x}
            y2={anglePt.y}
            stroke="rgba(255, 255, 255, 0.85)"
            strokeWidth={3.5 * invZoom}
            strokeLinecap="round"
          />
          <line
            x1={cx}
            y1={cy}
            x2={anglePt.x}
            y2={anglePt.y}
            stroke={CANVAS_SEL_PRIMARY}
            strokeWidth={1.5 * invZoom}
            strokeLinecap="round"
          />

          {/* Conic center handle */}
          <g
            data-gradient-handle="center"
            style={{
              pointerEvents: "auto",
              cursor: isGradientDragging ? "grabbing" : "move",
            }}
            onPointerDown={(e) =>
              startGradientDrag({ mode: "center", startPt: { x: cx, y: cy } }, e)
            }
            onPointerMove={handleGradientPointerMove}
            onPointerUp={handlePointerUpOrCancel}
            onPointerCancel={handlePointerUpOrCancel}
          >
            <title>Drag to move conic center (Shift: snap 25% axes)</title>
            <circle cx={cx} cy={cy} r={14 * invZoom} fill="transparent" />
            <line
              x1={cx - tick}
              y1={cy}
              x2={cx + tick}
              y2={cy}
              stroke="rgba(255, 255, 255, 0.85)"
              strokeWidth={3 * invZoom}
            />
            <line
              x1={cx}
              y1={cy - tick}
              x2={cx}
              y2={cy + tick}
              stroke="rgba(255, 255, 255, 0.85)"
              strokeWidth={3 * invZoom}
            />
            <line
              x1={cx - tick}
              y1={cy}
              x2={cx + tick}
              y2={cy}
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.25 * invZoom}
            />
            <line
              x1={cx}
              y1={cy - tick}
              x2={cx}
              y2={cy + tick}
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.25 * invZoom}
            />
            <circle
              cx={cx}
              cy={cy}
              r={6.5 * invZoom}
              fill="#FFFFFF"
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.5 * invZoom}
            />
            <circle cx={cx} cy={cy} r={2.25 * invZoom} fill={CANVAS_SEL_PRIMARY} />
          </g>

          {/* Conic angle handle */}
          <g
            data-gradient-handle="conic-angle"
            style={{
              pointerEvents: "auto",
              cursor: isGradientDragging ? "grabbing" : "grab",
            }}
            onPointerDown={(e) =>
              startGradientDrag(
                {
                  mode: "conic-angle",
                  startPt: anglePt,
                  center: { x: cx, y: cy },
                },
                e,
              )
            }
            onPointerMove={handleGradientPointerMove}
            onPointerUp={handlePointerUpOrCancel}
            onPointerCancel={handlePointerUpOrCancel}
          >
            <title>Drag to rotate conic start angle (Shift: snap 15°)</title>
            <circle cx={anglePt.x} cy={anglePt.y} r={11 * invZoom} fill="transparent" />
            <circle
              cx={anglePt.x}
              cy={anglePt.y}
              r={6 * invZoom}
              fill="#FFFFFF"
              stroke={CANVAS_SEL_PRIMARY}
              strokeWidth={1.5 * invZoom}
            />
            <circle cx={anglePt.x} cy={anglePt.y} r={3.5 * invZoom} fill={firstStopColor} />
          </g>
        </>
      );
    }
  }

  return (
    <div
      data-direct-manipulation-handles="true"
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
      }}
    >
      {/* A. Corner Radius Drag Handles */}
      {showCornerHandles &&
        CORNERS.map((corner) => {
          const pos = cornerHandlePosition(
            corner,
            currentRadii[corner],
            nodeRect.width,
            nodeRect.height,
            12 * invZoom,
          );
          const isHovered = hoveredCorner === corner;
          const isActive = activeKind === "corner" && activeCorner === corner;

          return (
            <div
              key={corner}
              data-corner-radius-handle={corner}
              title="Drag to round corners (Alt: single corner)"
              style={{
                position: "absolute",
                left: pos.x - cornerHitSize / 2,
                top: pos.y - cornerHitSize / 2,
                width: cornerHitSize,
                height: cornerHitSize,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: CORNER_CURSORS[corner],
                pointerEvents: "auto",
                zIndex: 5,
              }}
              onMouseEnter={() => setHoveredCorner(corner)}
              onMouseLeave={() => setHoveredCorner((prev) => (prev === corner ? null : prev))}
              onPointerDown={(e) => handleCornerPointerDown(corner, e)}
              onPointerMove={handleCornerPointerMove}
              onPointerUp={handlePointerUpOrCancel}
              onPointerCancel={handlePointerUpOrCancel}
            >
              <div
                style={{
                  width: cornerDotSize,
                  height: cornerDotSize,
                  borderRadius: "50%",
                  border: `${cornerBorderWidth}px solid ${CANVAS_SEL_PRIMARY}`,
                  background: isActive ? CANVAS_SEL_PRIMARY : "#FFFFFF",
                  boxShadow:
                    isHovered || isActive
                      ? `0 0 0 ${2 * invZoom}px rgba(75, 87, 219, 0.22)`
                      : `0 0 0 ${0.75 * invZoom}px rgba(255, 255, 255, 0.85)`,
                  pointerEvents: "none",
                }}
              />
            </div>
          );
        })}

      {/* B. On-Canvas Gradient Vector Handle */}
      {showGradientHandles && gradientOverlay && (
        <svg
          data-gradient-vector-overlay="true"
          width={Math.max(1, nodeRect.width)}
          height={Math.max(1, nodeRect.height)}
          viewBox={`0 0 ${Math.max(1, nodeRect.width)} ${Math.max(1, nodeRect.height)}`}
          className="overflow-visible"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            overflow: "visible",
            pointerEvents: "none",
            zIndex: 12,
          }}
        >
          {gradientOverlay}
        </svg>
      )}

      {/* Live Readout Pill */}
      {liveReadout && (
        <div
          data-direct-handle-pill="true"
          className="pointer-events-none select-none whitespace-nowrap rounded-[3px] bg-[#4B57DB] px-1.5 py-[3px] font-mono text-[10px] font-medium leading-none tabular-nums text-[#FFFFFF]"
          style={{
            position: "absolute",
            left: liveReadout.x,
            top: liveReadout.y,
            transformOrigin: "center bottom",
            transform: `translate(-50%, -100%) scale(${invZoom})`,
            zIndex: 9999,
          }}
        >
          {liveReadout.text}
        </div>
      )}
    </div>
  );
}
