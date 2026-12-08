"use client";

import { useCallback, useEffect, useRef } from "react";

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
  const { onDragStart, onDragMove, onDragEnd, onDragCancel, onClick, zoom } = options;

  const draggingRef = useRef<{
    itemId: string;
    startScreenX: number;
    startScreenY: number;
    startItemX: number;
    startItemY: number;
    hasStarted: boolean;
  } | null>(null);

  const cleanupListenersRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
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

      // Clean up any stray listeners from a prior uncompleted pointer sequence
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;

      draggingRef.current = {
        itemId,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startItemX: itemX,
        startItemY: itemY,
        hasStarted: false,
      };

      const cleanup = () => {
        draggingRef.current = null;
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("keydown", handleEscapeCancel);
        cleanupListenersRef.current = null;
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
          onDragStart(drag.itemId, { x: drag.startItemX, y: drag.startItemY });
        }

        const dx = screenDx / zoom;
        const dy = screenDy / zoom;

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

        onDragMove(drag.itemId, { x: newX, y: newY });
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;

        cleanup();

        if (!drag.hasStarted) {
          onClick?.(drag.itemId, upEvent);
          return;
        }

        const dx = (upEvent.clientX - drag.startScreenX) / zoom;
        const dy = (upEvent.clientY - drag.startScreenY) / zoom;

        let finalX = drag.startItemX + dx;
        let finalY = drag.startItemY + dy;

        if (upEvent.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            finalY = drag.startItemY;
          } else {
            finalX = drag.startItemX;
          }
        }

        onDragEnd(drag.itemId, { x: finalX, y: finalY });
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
        if (onDragCancel) {
          onDragCancel(drag.itemId, { x: drag.startItemX, y: drag.startItemY });
        } else {
          onDragMove(drag.itemId, { x: drag.startItemX, y: drag.startItemY });
        }
      };

      const handlePointerCancel = () => {
        cancelActiveDrag();
      };

      const handleEscapeCancel = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        cancelActiveDrag();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("keydown", handleEscapeCancel);
      cleanupListenersRef.current = cleanup;
    },
    [onDragStart, onDragMove, onDragEnd, onDragCancel, onClick, zoom]
  );

  return { onPointerDown: handlePointerDown };
}
