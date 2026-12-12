"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { acquireBodyGestureStyle } from "./gesture-body-style";

/** Minimum pointer movement in screen pixels before a press becomes a drag. */
export const DRAG_THRESHOLD_PX = 4;

type DragCallbacks = {
  /** Called once when pointer movement crosses `DRAG_THRESHOLD_PX`, before the first `onDragMove`. */
  onDragStart: (itemId: string, startPos: { x: number; y: number }) => void;
  onDragMove: (itemId: string, newPos: { x: number; y: number }) => void;
  onDragEnd: (itemId: string, finalPos: { x: number; y: number }) => void;
  /** Called when the user presses Escape (or pointercancel fires) mid-drag. The item is snapped back to its start position. */
  onDragCancel?: (itemId: string, originalPos: { x: number; y: number }) => void;
  /** Called on pointerup when movement stayed below `DRAG_THRESHOLD_PX` (simple click). */
  onClick?: (itemId: string, event: PointerEvent) => void;
  zoom: number;
};

type DragHandlers = {
  onPointerDown: (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => void;
};

/**
 * Hook for dragging canvas items. Handles pointer down → threshold → move → up cycle,
 * converts screen coordinates to canvas coordinates (accounting for zoom),
 * and supports Shift-constrained axis locking.
 *
 * Simple clicks below `DRAG_THRESHOLD_PX` never invoke `onDragStart` / `onDragMove` / `onDragEnd`,
 * preventing no-op history entries on item selection clicks.
 *
 * Usage: attach `onPointerDown` to each draggable item element.
 * The hook manages move/up listeners on `window` during active drag.
 */
export function useDrag(options: DragCallbacks): DragHandlers {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  const draggingRef = useRef<{
    itemId: string;
    startScreenX: number;
    startScreenY: number;
    startItemX: number;
    startItemY: number;
    hasStarted: boolean;
  } | null>(null);

  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const cancelActiveDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      cancelActiveDragRef.current = null;
      draggingRef.current = null;
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => {
      // Only handle primary button (left click)
      if (e.button !== 0) return;
      // Don't start drag if clicking inside an input/textarea
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      e.stopPropagation();
      e.preventDefault();

      // Clean up (and cancel if started) any stray prior uncompleted pointer sequence
      if (cancelActiveDragRef.current) {
        cancelActiveDragRef.current();
      } else {
        cleanupListenersRef.current?.();
      }

      draggingRef.current = {
        itemId,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startItemX: itemX,
        startItemY: itemY,
        hasStarted: false,
      };

      let releaseBodyStyle: (() => void) | null = acquireBodyGestureStyle({
        userSelect: "none",
      });

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        draggingRef.current = null;
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("keydown", handleEscapeCancel, true);
        releaseBodyStyle?.();
        releaseBodyStyle = null;
        if (cleanupListenersRef.current === cleanup) {
          cleanupListenersRef.current = null;
        }
        if (cancelActiveDragRef.current === cancelActiveDrag) {
          cancelActiveDragRef.current = null;
        }
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;

        const screenDx = moveEvent.clientX - drag.startScreenX;
        const screenDy = moveEvent.clientY - drag.startScreenY;

        if (!drag.hasStarted) {
          if (Math.hypot(screenDx, screenDy) < DRAG_THRESHOLD_PX) {
            return;
          }
          drag.hasStarted = true;
          // Upgrade body style to include grabbing cursor once past threshold
          // (acquire before releasing previous token so base styles never flicker).
          const prevRelease = releaseBodyStyle;
          releaseBodyStyle = acquireBodyGestureStyle({
            cursor: "grabbing",
            userSelect: "none",
          });
          prevRelease?.();
          optionsRef.current.onDragStart(drag.itemId, {
            x: drag.startItemX,
            y: drag.startItemY,
          });
        }

        const currentZoom = optionsRef.current.zoom || 1;
        const dx = screenDx / currentZoom;
        const dy = screenDy / currentZoom;

        let newX = drag.startItemX + dx;
        let newY = drag.startItemY + dy;

        // Shift constrains to horizontal or vertical axis
        if (moveEvent.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            newY = drag.startItemY;
          } else {
            newX = drag.startItemX;
          }
        }

        optionsRef.current.onDragMove(drag.itemId, { x: newX, y: newY });
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;

        cleanup();

        if (!drag.hasStarted) {
          optionsRef.current.onClick?.(drag.itemId, upEvent);
          return;
        }

        const currentZoom = optionsRef.current.zoom || 1;
        const dx = (upEvent.clientX - drag.startScreenX) / currentZoom;
        const dy = (upEvent.clientY - drag.startScreenY) / currentZoom;

        let finalX = drag.startItemX + dx;
        let finalY = drag.startItemY + dy;

        if (upEvent.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            finalY = drag.startItemY;
          } else {
            finalX = drag.startItemX;
          }
        }

        optionsRef.current.onDragEnd(drag.itemId, { x: finalX, y: finalY });
      };

      const cancelActiveDrag = () => {
        const drag = draggingRef.current;
        if (!drag) return;

        cleanup();

        if (!drag.hasStarted) {
          return;
        }

        // Restore item to its starting position via onDragCancel when provided
        // (avoids redundant onDragMove dispatches and drop-target side effects).
        const { onDragCancel, onDragMove } = optionsRef.current;
        if (onDragCancel) {
          onDragCancel(drag.itemId, { x: drag.startItemX, y: drag.startItemY });
        } else {
          onDragMove(drag.itemId, { x: drag.startItemX, y: drag.startItemY });
        }
      };

      const handlePointerCancel = () => {
        cancelActiveDrag();
      };

      const handleWindowBlur = () => {
        cancelActiveDrag();
      };

      const handleEscapeCancel = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        if (!draggingRef.current) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cancelActiveDrag();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("keydown", handleEscapeCancel, true);
      cleanupListenersRef.current = cleanup;
      cancelActiveDragRef.current = cancelActiveDrag;
    },
    []
  );

  return { onPointerDown: handlePointerDown };
}
