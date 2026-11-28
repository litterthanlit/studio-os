"use client";

/**
 * DesignNodeResizeHandles — 8 resize handles for selected DesignNode elements.
 *
 * Follows the same visual style as ResizeHandles.tsx (small blue-bordered squares),
 * but wired to update DesignNodeStyle (width/height/x/y) instead of CanvasItem bounds.
 *
 * Supports:
 * - Corner handles: resize both dimensions
 * - Edge handles: resize single dimension
 * - Shift key: lock aspect ratio
 * - Alt/Option key: resize from center (both sides equally)
 * - Minimum size: 20x20px
 * - Zoom-aware pointer deltas
 * - Absolute-positioned nodes: updates x/y when resizing from left/top edges
 */

import * as React from "react";
import { useCallback, useRef, useState } from "react";
import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { CANVAS_SEL_HANDLE_HOVER, CANVAS_SEL_HANDLE_STROKE } from "@/app/canvas-v1/canvas-selection-tokens";
import { DimensionPill } from "./DimensionPill";

// ── Handle Types ─────────────────────────────────────────────────────

type HandlePosition =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

// ── Constants ────────────────────────────────────────────────────────

const CORNER_SIZE = 7;
const CORNER_HIT_SIZE = 16;
const EDGE_HIT_THICKNESS = 8;
const TEXT_HANDLE_WIDTH = 5;
const TEXT_HIT_SIZE = 16;
const MIN_SIZE = 20;

/** Positions for text — width-focused, no corner handles (Framer-like). */
const TEXT_HANDLE_POSITIONS = new Set<HandlePosition>(["left", "right"]);

function isCornerPosition(position: HandlePosition): boolean {
  return (
    position === "top-left" ||
    position === "top-right" ||
    position === "bottom-right" ||
    position === "bottom-left"
  );
}

// ── Handle Definitions ───────────────────────────────────────────────

const HANDLES: Array<{
  position: HandlePosition;
  cursor: string;
}> = [
  { position: "top-left", cursor: "nwse-resize" },
  { position: "top", cursor: "ns-resize" },
  { position: "top-right", cursor: "nesw-resize" },
  { position: "right", cursor: "ew-resize" },
  { position: "bottom-right", cursor: "nwse-resize" },
  { position: "bottom", cursor: "ns-resize" },
  { position: "bottom-left", cursor: "nesw-resize" },
  { position: "left", cursor: "ew-resize" },
];

// ── Props ────────────────────────────────────────────────────────────

type DesignNodeResizeHandlesProps = {
  /** The selected DesignNode */
  node: DesignNode;
  /** Measured bounding box of the rendered node element (relative to artboard) */
  nodeRect: { width: number; height: number };
  /** Current canvas zoom level */
  zoom: number;
  /** Called on each pointer move with partial style updates */
  onResize: (styleUpdate: Partial<DesignNodeStyle>) => void;
  /** Called at the start of a resize burst to capture history before mutation */
  onResizeEnd: (styleUpdate: Partial<DesignNodeStyle>) => void;
  /** Called when a resize drag starts */
  onResizeStart?: () => void;
  /** Called when a resize drag ends (pointer up or cancel) */
  onResizeDone?: () => void;
  /** Called when resize converts a Fill axis to Fixed */
  onSizingModeChanged?: (axes: "width" | "height" | "both") => void;
  /** Returns parent-relative coordinates when a flow node should break out on resize */
  getBreakoutOrigin?: () => { x: number; y: number; zIndex?: number } | null;
};

// ── Component ────────────────────────────────────────────────────────

export function DesignNodeResizeHandles({
  node,
  nodeRect,
  zoom,
  onResize,
  onResizeEnd,
  onResizeStart,
  onResizeDone,
  onSizingModeChanged,
  getBreakoutOrigin,
}: DesignNodeResizeHandlesProps) {
  const [liveSize, setLiveSize] = useState<{ width: number; height: number } | null>(null);
  const resizingRef = useRef<{
    handle: HandlePosition;
    startScreenX: number;
    startScreenY: number;
    startW: number;
    startH: number;
    startX: number;
    startY: number;
    aspectRatio: number;
    isAbsolute: boolean;
    shouldBreakout: boolean;
    breakoutZIndex?: number;
    canResizeWidth: boolean;
    canResizeHeight: boolean;
    historyCaptured: boolean;
    lastUpdateKey: string | null;
    pointerId: number;
    pointerTarget: HTMLElement | null;
  } | null>(null);

  // Allow Fill/Hug nodes to be resized — converts to Fixed on drag.
  // Omitted width/height (undefined) is common on buttons/text — still show handles
  // so the selection box matches Framer/Figma (blue outline without handles felt broken).
  const canResizeWidth =
    node.style.position === "absolute" ||
    typeof node.style.width === "number" ||
    node.style.width === "fill" ||
    node.style.width === "hug" ||
    node.style.width === undefined;
  const canResizeHeight =
    node.style.position === "absolute" ||
    typeof node.style.height === "number" ||
    node.style.height === "fill" ||
    node.style.height === "hug" ||
    node.style.height === undefined;

  const enabledHandles = HANDLES.filter(({ position }) => {
    const affectsHorizontal =
      position.includes("left") || position.includes("right") || position === "right";
    const affectsVertical =
      position.includes("top") || position.includes("bottom") || position === "bottom";

    if (affectsHorizontal && !canResizeWidth) return false;
    if (affectsVertical && !canResizeHeight) return false;
    return true;
  });

  const isTextNode = node.type === "text";
  const invZoom = 1 / Math.max(zoom, 0.25);
  const handlesToRender = isTextNode
    ? enabledHandles.filter((h) => TEXT_HANDLE_POSITIONS.has(h.position))
    : enabledHandles;

  const handlePointerDown = useCallback(
    (e: React.PointerEvent, handle: HandlePosition) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      const startW =
        typeof node.style.width === "number"
          ? node.style.width
          : nodeRect.width;
      const startH =
        typeof node.style.height === "number"
          ? node.style.height
          : nodeRect.height;
      const breakoutOrigin = node.style.position === "absolute" ? null : getBreakoutOrigin?.();
      const isAbsoluteResize = node.style.position === "absolute" || Boolean(breakoutOrigin);

      resizingRef.current = {
        handle,
        pointerId: e.pointerId,
        pointerTarget: e.currentTarget as HTMLElement,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startW,
        startH,
        startX: node.style.position === "absolute" ? (node.style.x ?? 0) : (breakoutOrigin?.x ?? 0),
        startY: node.style.position === "absolute" ? (node.style.y ?? 0) : (breakoutOrigin?.y ?? 0),
        aspectRatio: startW / (startH || 1),
        isAbsolute: isAbsoluteResize,
        shouldBreakout: Boolean(breakoutOrigin),
        breakoutZIndex: breakoutOrigin?.zIndex,
        canResizeWidth,
        canResizeHeight,
        historyCaptured: false,
        lastUpdateKey: null,
      };

      // Capture original sizing modes before any mutation
      const originalWidthMode = node.style.width;
      const originalHeightMode = node.style.height;

      onResizeStart?.();
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* Pointer capture is best-effort; window listeners are still installed. */
      }

      const computeUpdate = (
        screenX: number,
        screenY: number,
        shiftKey: boolean,
        altKey: boolean
      ): Partial<DesignNodeStyle> => {
        const r = resizingRef.current!;
        const dx = (screenX - r.startScreenX) / zoom;
        const dy = (screenY - r.startScreenY) / zoom;

        let newW = r.startW;
        let newH = r.startH;
        let newX = r.startX;
        let newY = r.startY;

        const isCorner = [
          "top-left",
          "top-right",
          "bottom-left",
          "bottom-right",
        ].includes(r.handle);
        const affectsLeft = r.handle.includes("left");
        const affectsRight =
          r.handle.includes("right") || r.handle === "right";
        const affectsTop = r.handle.includes("top");
        const affectsBottom =
          r.handle.includes("bottom") || r.handle === "bottom";

        // Apply deltas based on which edge is being dragged
        if (r.canResizeWidth && affectsRight && !affectsLeft) newW = r.startW + dx;
        if (r.canResizeWidth && affectsLeft) {
          newW = r.startW - dx;
          newX = r.startX + dx;
        }
        if (r.canResizeHeight && affectsBottom && !affectsTop) newH = r.startH + dy;
        if (r.canResizeHeight && affectsTop) {
          newH = r.startH - dy;
          newY = r.startY + dy;
        }

        // Alt/Option: resize from center (mirror the delta to the opposite edge)
        if (altKey) {
          if (r.canResizeWidth && affectsRight && !affectsLeft) {
            newW = r.startW + dx * 2;
            newX = r.startX - dx;
          }
          if (r.canResizeWidth && affectsLeft && !affectsRight) {
            newW = r.startW - dx * 2;
            newX = r.startX + dx;
          }
          if (r.canResizeHeight && affectsBottom && !affectsTop) {
            newH = r.startH + dy * 2;
            newY = r.startY - dy;
          }
          if (r.canResizeHeight && affectsTop && !affectsBottom) {
            newH = r.startH - dy * 2;
            newY = r.startY + dy;
          }
          // Corners with alt: both axes from center
          if (isCorner) {
            if (r.canResizeWidth && affectsRight) {
              newW = r.startW + dx * 2;
              newX = r.startX - dx;
            }
            if (r.canResizeWidth && affectsLeft) {
              newW = r.startW - dx * 2;
              newX = r.startX + dx;
            }
            if (r.canResizeHeight && affectsBottom) {
              newH = r.startH + dy * 2;
              newY = r.startY - dy;
            }
            if (r.canResizeHeight && affectsTop) {
              newH = r.startH - dy * 2;
              newY = r.startY + dy;
            }
          }
        }

        // Shift: lock aspect ratio on corner handles
        if (isCorner && shiftKey && r.canResizeWidth && r.canResizeHeight) {
          const targetRatio = r.aspectRatio;
          const currentRatio = newW / (newH || 1);
          if (currentRatio > targetRatio) {
            const adjustedW = newH * targetRatio;
            if (affectsLeft) newX += newW - adjustedW;
            if (altKey && !affectsLeft) newX -= (adjustedW - newW) / 2;
            newW = adjustedW;
          } else {
            const adjustedH = newW / targetRatio;
            if (affectsTop) newY += newH - adjustedH;
            if (altKey && !affectsTop) newY -= (adjustedH - newH) / 2;
            newH = adjustedH;
          }
        }

        // Clamp to minimum size
        if (r.canResizeWidth && newW < MIN_SIZE) {
          if (affectsLeft) newX -= MIN_SIZE - newW;
          newW = MIN_SIZE;
        }
        if (r.canResizeHeight && newH < MIN_SIZE) {
          if (affectsTop) newY -= MIN_SIZE - newH;
          newH = MIN_SIZE;
        }

        // Build the style update
        const update: Partial<DesignNodeStyle> = {};

        if (r.shouldBreakout) {
          update.position = "absolute";
          update.zIndex = r.breakoutZIndex ?? 1;
        }

        if (r.canResizeWidth) {
          update.width = Math.round(newW);
        }
        if (r.canResizeHeight) {
          update.height = Math.round(newH);
        }

        // Only update position for absolute-positioned nodes
        if (r.isAbsolute) {
          if (r.canResizeWidth) update.x = Math.round(newX);
          if (r.canResizeHeight) update.y = Math.round(newY);
        }

        return update;
      };

      const getUpdateKey = (update: Partial<DesignNodeStyle>) =>
        JSON.stringify([
          update.width ?? null,
          update.height ?? null,
          update.x ?? null,
          update.y ?? null,
        ]);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (!resizingRef.current) return;
        const update = computeUpdate(
          moveEvent.clientX,
          moveEvent.clientY,
          moveEvent.shiftKey,
          moveEvent.altKey
        );
        const updateKey = getUpdateKey(update);
        if (updateKey === resizingRef.current.lastUpdateKey) return;
        if (!resizingRef.current.historyCaptured) {
          onResizeEnd({});
          resizingRef.current.historyCaptured = true;
        }
        resizingRef.current.lastUpdateKey = updateKey;
        setLiveSize({
          width: typeof update.width === "number" ? update.width : resizingRef.current.startW,
          height: typeof update.height === "number" ? update.height : resizingRef.current.startH,
        });
        onResize(update);
      };

      const cleanup = () => {
        const active = resizingRef.current;
        if (active?.pointerTarget?.hasPointerCapture(active.pointerId)) {
          try {
            active.pointerTarget.releasePointerCapture(active.pointerId);
          } catch {
            /* noop */
          }
        }
        resizingRef.current = null;
        setLiveSize(null);
        onResizeDone?.();
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        if (!resizingRef.current) return;
        const r = resizingRef.current;
        if (r.historyCaptured) {
          const update = computeUpdate(
            upEvent.clientX,
            upEvent.clientY,
            upEvent.shiftKey,
            upEvent.altKey
          );
          const updateKey = getUpdateKey(update);
          if (updateKey !== r.lastUpdateKey) {
            onResize(update);
          }
          // Detect Fill → Fixed conversion and notify.
          // Deferred via queueMicrotask to avoid "setState during render" warning —
          // the pointerUp handler runs during a render reconciliation pass.
          if (onSizingModeChanged) {
            const widthConverted = originalWidthMode === "fill" && r.canResizeWidth;
            const heightConverted = originalHeightMode === "fill" && r.canResizeHeight;
            const axes = widthConverted && heightConverted ? "both"
              : widthConverted ? "width"
              : heightConverted ? "height"
              : null;
            if (axes) {
              queueMicrotask(() => onSizingModeChanged(axes));
            }
          }
        }
        cleanup();
      };

      const handlePointerCancel = () => {
        if (!resizingRef.current) return;
        const update = computeUpdate(
          resizingRef.current.startScreenX,
          resizingRef.current.startScreenY,
          false,
          false
        );
        if (resizingRef.current.historyCaptured) {
          onResize(update);
        }
        cleanup();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
    },
    [canResizeHeight, canResizeWidth, getBreakoutOrigin, node.style, nodeRect, zoom, onResize, onResizeEnd, onResizeStart, onResizeDone, onSizingModeChanged]
  );

  const w = nodeRect.width;
  const h = nodeRect.height;

  if (handlesToRender.length === 0) {
    return null;
  }

  const borderColor = CANVAS_SEL_HANDLE_STROKE;
  const hoverBg = CANVAS_SEL_HANDLE_HOVER;

  if (isTextNode) {
    const textHitSize = TEXT_HIT_SIZE * invZoom;
    const textHitHalf = textHitSize / 2;
    const visualW = TEXT_HANDLE_WIDTH * invZoom;
    const visualH = Math.min(Math.max(h * 0.5, 8 * invZoom), 14 * invZoom);
    const strokeW = 1.25 * invZoom;

    return (
      <>
        {handlesToRender.map(({ position, cursor }) => (
          <div
            key={position}
            data-resize-handle={position}
            style={{
              position: "absolute",
              top: h / 2 - textHitHalf,
              left: position === "left" ? -textHitHalf : w - textHitHalf,
              width: textHitSize,
              height: textHitSize,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "transparent",
              cursor,
              zIndex: 11,
            }}
            onPointerDown={(e) => handlePointerDown(e, position)}
            onMouseEnter={(e) => {
              const handle = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
              if (!handle) return;
              handle.style.backgroundColor = hoverBg;
              handle.style.transform = "scale(1.08)";
            }}
            onMouseLeave={(e) => {
              const handle = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
              if (!handle) return;
              handle.style.backgroundColor = "#FFFFFF";
              handle.style.transform = "scale(1)";
            }}
          >
            <div
              style={{
                width: visualW,
                height: visualH,
                borderRadius: 1.5 * invZoom,
                border: `${strokeW}px solid ${borderColor}`,
                backgroundColor: "#FFFFFF",
                boxSizing: "border-box",
                pointerEvents: "none",
                transition: "transform 100ms ease, background-color 100ms ease",
              }}
            />
          </div>
        ))}
        {liveSize && (
          <DimensionPill width={liveSize.width} height={liveSize.height} zoom={zoom} />
        )}
      </>
    );
  }

  const cornerHitSize = CORNER_HIT_SIZE * invZoom;
  const cornerHitHalf = cornerHitSize / 2;
  const cornerVisualSize = CORNER_SIZE * invZoom;
  const cornerStrokeW = 1.25 * invZoom;
  const edgeThickness = EDGE_HIT_THICKNESS * invZoom;
  const edgeHalf = edgeThickness / 2;
  const edgeInsetH = Math.min(cornerHitHalf, w / 4);
  const edgeInsetV = Math.min(cornerHitHalf, h / 4);

  const getCornerHitBox = (position: HandlePosition): React.CSSProperties => {
    switch (position) {
      case "top-left":
        return { top: -cornerHitHalf, left: -cornerHitHalf };
      case "top-right":
        return { top: -cornerHitHalf, left: w - cornerHitHalf };
      case "bottom-right":
        return { top: h - cornerHitHalf, left: w - cornerHitHalf };
      case "bottom-left":
        return { top: h - cornerHitHalf, left: -cornerHitHalf };
      default:
        return {};
    }
  };

  const getEdgeStripBox = (position: HandlePosition): React.CSSProperties => {
    switch (position) {
      case "top":
        return {
          top: -edgeHalf,
          left: edgeInsetH,
          width: Math.max(0, w - edgeInsetH * 2),
          height: edgeThickness,
        };
      case "bottom":
        return {
          top: h - edgeHalf,
          left: edgeInsetH,
          width: Math.max(0, w - edgeInsetH * 2),
          height: edgeThickness,
        };
      case "left":
        return {
          top: edgeInsetV,
          left: -edgeHalf,
          width: edgeThickness,
          height: Math.max(0, h - edgeInsetV * 2),
        };
      case "right":
        return {
          top: edgeInsetV,
          left: w - edgeHalf,
          width: edgeThickness,
          height: Math.max(0, h - edgeInsetV * 2),
        };
      default:
        return {};
    }
  };

  return (
    <>
      {handlesToRender.map(({ position, cursor }) => {
        if (isCornerPosition(position)) {
          return (
            <div
              key={position}
              data-resize-handle={position}
              style={{
                position: "absolute",
                width: cornerHitSize,
                height: cornerHitSize,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "transparent",
                cursor,
                zIndex: 11,
                ...getCornerHitBox(position),
              }}
              onPointerDown={(e) => handlePointerDown(e, position)}
              onMouseEnter={(e) => {
                const square = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
                if (!square) return;
                square.style.backgroundColor = hoverBg;
                square.style.transform = "scale(1.12)";
              }}
              onMouseLeave={(e) => {
                const square = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
                if (!square) return;
                square.style.backgroundColor = "#FFFFFF";
                square.style.transform = "scale(1)";
              }}
            >
              <div
                style={{
                  width: cornerVisualSize,
                  height: cornerVisualSize,
                  borderRadius: 1 * invZoom,
                  border: `${cornerStrokeW}px solid ${borderColor}`,
                  backgroundColor: "#FFFFFF",
                  boxSizing: "border-box",
                  pointerEvents: "none",
                  transition: "transform 100ms ease, background-color 100ms ease",
                }}
              />
            </div>
          );
        }

        return (
          <div
            key={position}
            data-resize-handle={position}
            style={{
              position: "absolute",
              backgroundColor: "transparent",
              cursor,
              zIndex: 10,
              ...getEdgeStripBox(position),
            }}
            onPointerDown={(e) => handlePointerDown(e, position)}
          />
        );
      })}
      {liveSize && (
        <DimensionPill width={liveSize.width} height={liveSize.height} zoom={zoom} />
      )}
    </>
  );
}
