"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { acquireBodyGestureStyle } from "./gesture-body-style";

export type HandlePosition =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

export type ResizeBounds = { x: number; y: number; width: number; height: number };

const HANDLE_CURSORS: Record<HandlePosition, string> = {
  "top-left": "nwse-resize",
  "bottom-right": "nwse-resize",
  "top-right": "nesw-resize",
  "bottom-left": "nesw-resize",
  top: "ns-resize",
  bottom: "ns-resize",
  left: "ew-resize",
  right: "ew-resize",
};

type ResizeCallbacks = {
  onResizeStart: (itemId: string) => void;
  onResize: (itemId: string, newBounds: ResizeBounds) => void;
  onResizeEnd: (itemId: string, finalBounds: ResizeBounds) => void;
  /** Called when the resize is cancelled (Escape, pointercancel, or window blur). */
  onResizeCancel?: (itemId: string, originalBounds: ResizeBounds) => void;
  zoom: number;
};

type ResizeHandlers = {
  onHandlePointerDown: (
    e: React.PointerEvent,
    itemId: string,
    handle: HandlePosition,
    itemX: number,
    itemY: number,
    itemW: number,
    itemH: number
  ) => void;
};

const MIN_SIZE = 40;

/**
 * Hook for resizing canvas items via drag handles.
 *
 * - Corner handles: resize both dimensions, aspect-ratio locked by default.
 *   Hold Shift for freeform.
 * - Edge handles: resize single dimension only.
 * - Converts screen deltas to canvas deltas (accounting for zoom).
 * - Adjusts x/y when dragging from top or left edges.
 * - Cleans up all `window` listeners and body cursor/userSelect styles on
 *   `pointerup`, `pointercancel`, `blur`, `Escape`, and unmount.
 */
export function useResize(options: ResizeCallbacks): ResizeHandlers {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  const resizingRef = useRef<{
    itemId: string;
    handle: HandlePosition;
    startScreenX: number;
    startScreenY: number;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
    aspectRatio: number;
    lastEmittedBounds: ResizeBounds;
  } | null>(null);

  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const cancelActiveResizeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      cancelActiveResizeRef.current = null;
      resizingRef.current = null;
    };
  }, []);

  const handlePointerDown = useCallback(
    (
      e: React.PointerEvent,
      itemId: string,
      handle: HandlePosition,
      itemX: number,
      itemY: number,
      itemW: number,
      itemH: number
    ) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      // Clean up (and cancel if active) any stray prior resize sequence.
      if (cancelActiveResizeRef.current) {
        cancelActiveResizeRef.current();
      } else {
        cleanupListenersRef.current?.();
      }

      resizingRef.current = {
        itemId,
        handle,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startX: itemX,
        startY: itemY,
        startW: itemW,
        startH: itemH,
        aspectRatio: itemW / (itemH || 1),
        lastEmittedBounds: { x: itemX, y: itemY, width: itemW, height: itemH },
      };

      const releaseBodyStyle = acquireBodyGestureStyle({
        cursor: HANDLE_CURSORS[handle],
        userSelect: "none",
      });

      const computeBounds = (
        screenX: number,
        screenY: number,
        shiftKey: boolean
      ): ResizeBounds => {
        const r = resizingRef.current!;
        const currentZoom = optionsRef.current.zoom || 1;
        const dx = (screenX - r.startScreenX) / currentZoom;
        const dy = (screenY - r.startScreenY) / currentZoom;

        let newX = r.startX;
        let newY = r.startY;
        let newW = r.startW;
        let newH = r.startH;

        const isCorner = ["top-left", "top-right", "bottom-left", "bottom-right"].includes(r.handle);
        const affectsLeft = r.handle.includes("left");
        const affectsRight = r.handle.includes("right") || r.handle === "right";
        const affectsTop = r.handle.includes("top");
        const affectsBottom = r.handle.includes("bottom") || r.handle === "bottom";

        if (affectsRight && !affectsLeft) newW = r.startW + dx;
        if (affectsLeft) { newW = r.startW - dx; newX = r.startX + dx; }
        if (affectsBottom && !affectsTop) newH = r.startH + dy;
        if (affectsTop) { newH = r.startH - dy; newY = r.startY + dy; }

        // Corner: maintain aspect ratio by default, Shift = freeform
        if (isCorner && !shiftKey) {
          const targetRatio = r.aspectRatio;
          const currentRatio = newW / (newH || 1);
          if (currentRatio > targetRatio) {
            // Width is too wide — adjust width to match height
            const adjustedW = newH * targetRatio;
            if (affectsLeft) newX += newW - adjustedW;
            newW = adjustedW;
          } else {
            // Height is too tall — adjust height to match width
            const adjustedH = newW / targetRatio;
            if (affectsTop) newY += newH - adjustedH;
            newH = adjustedH;
          }
        }

        // Clamp to minimum size
        if (newW < MIN_SIZE) {
          if (affectsLeft) newX -= MIN_SIZE - newW;
          newW = MIN_SIZE;
        }
        if (newH < MIN_SIZE) {
          if (affectsTop) newY -= MIN_SIZE - newH;
          newH = MIN_SIZE;
        }

        return { x: newX, y: newY, width: newW, height: newH };
      };

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        resizingRef.current = null;
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("keydown", handleEscapeCancel, true);
        releaseBodyStyle();
        if (cleanupListenersRef.current === cleanup) {
          cleanupListenersRef.current = null;
        }
        if (cancelActiveResizeRef.current === cancelActiveResize) {
          cancelActiveResizeRef.current = null;
        }
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const r = resizingRef.current;
        if (!r) return;
        const bounds = computeBounds(
          moveEvent.clientX,
          moveEvent.clientY,
          moveEvent.shiftKey
        );
        const prev = r.lastEmittedBounds;
        if (
          Math.abs(bounds.x - prev.x) <= 0.01 &&
          Math.abs(bounds.y - prev.y) <= 0.01 &&
          Math.abs(bounds.width - prev.width) <= 0.01 &&
          Math.abs(bounds.height - prev.height) <= 0.01
        ) {
          return;
        }
        r.lastEmittedBounds = bounds;
        optionsRef.current.onResize(r.itemId, bounds);
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const r = resizingRef.current;
        if (!r) return;
        const bounds = computeBounds(
          upEvent.clientX,
          upEvent.clientY,
          upEvent.shiftKey
        );
        cleanup();
        optionsRef.current.onResizeEnd(r.itemId, bounds);
      };

      const cancelActiveResize = () => {
        const r = resizingRef.current;
        if (!r) return;
        const originalBounds: ResizeBounds = {
          x: r.startX,
          y: r.startY,
          width: r.startW,
          height: r.startH,
        };
        cleanup();
        const { onResizeCancel, onResizeEnd } = optionsRef.current;
        if (onResizeCancel) {
          onResizeCancel(r.itemId, originalBounds);
        } else {
          onResizeEnd(r.itemId, originalBounds);
        }
      };

      const handlePointerCancel = () => {
        cancelActiveResize();
      };

      const handleWindowBlur = () => {
        cancelActiveResize();
      };

      const handleEscapeCancel = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        if (!resizingRef.current) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cancelActiveResize();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("keydown", handleEscapeCancel, true);
      cleanupListenersRef.current = cleanup;
      cancelActiveResizeRef.current = cancelActiveResize;

      optionsRef.current.onResizeStart(itemId);
    },
    []
  );

  return { onHandlePointerDown: handlePointerDown };
}
