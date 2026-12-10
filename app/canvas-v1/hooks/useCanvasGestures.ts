"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { isModalDialogOpen } from "./useCanvasKeyboard";
import { shouldCanvasHandleKey } from "./canvas-keyboard-scope";
import { acquireBodyGestureStyle } from "./gesture-body-style";

type GestureCallbacks = {
  onPan: (delta: { dx: number; dy: number }) => void;
  onZoom: (zoom: number, center: { x: number; y: number }) => void;
  onDiscreteZoom?: () => void;
  currentZoom: number;
  activeTool?: string;
};

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
const ZOOM_SENSITIVITY = 0.002;

const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];

function getStepZoom(currentZoom: number, direction: "in" | "out"): number {
  // Find the closest step index
  let closestIdx = 0;
  let closestDist = Infinity;
  for (let i = 0; i < ZOOM_STEPS.length; i++) {
    const dist = Math.abs(ZOOM_STEPS[i] - currentZoom);
    if (dist < closestDist) {
      closestDist = dist;
      closestIdx = i;
    }
  }
  if (direction === "in") {
    const nextIdx = Math.min(closestIdx + 1, ZOOM_STEPS.length - 1);
    return ZOOM_STEPS[nextIdx];
  } else {
    const nextIdx = Math.max(closestIdx - 1, 0);
    return ZOOM_STEPS[nextIdx];
  }
}

function resolveIdleContainerCursor(tool: string | undefined, spaceHeld: boolean): string {
  if (spaceHeld || tool === "hand") return "grab";
  if (tool === "frame" || tool === "text") return "crosshair";
  return "default";
}

/**
 * Hook for canvas pan/zoom gestures.
 *
 * - Wheel: scroll/pan the canvas like a page
 * - Cmd/Ctrl + wheel: zoom in/out centered on cursor position
 * - Pinch: zoom (touch devices)
 * - Space + pointer drag: pan the canvas
 * - Middle mouse drag: pan the canvas
 *
 * Returns a ref to attach to the canvas container element,
 * plus state for cursor styling.
 */
export function useCanvasGestures(options: GestureCallbacks) {
  const { onPan, onZoom, onDiscreteZoom, currentZoom, activeTool } = options;

  const containerRef = useRef<HTMLDivElement>(null);
  const spaceHeldRef = useRef(false);
  const isPanningRef = useRef(false);
  const panStartRef = useRef<{ x: number; y: number } | null>(null);
  const cursorRef = useRef<string>("default");
  const activePanCleanupRef = useRef<(() => void) | null>(null);

  // Keep latest callbacks and viewport zoom in refs so neither wheel nor active pan
  // listeners need to tear down and re-attach on every pan/zoom frame.
  const onPanRef = useRef(onPan);
  const onZoomRef = useRef(onZoom);
  const onDiscreteZoomRef = useRef(onDiscreteZoom);
  const currentZoomRef = useRef(currentZoom);
  const pendingZoomsRef = useRef<number[]>([]);
  const activeToolRef = useRef(activeTool);

  useLayoutEffect(() => {
    onPanRef.current = onPan;
    onZoomRef.current = onZoom;
    onDiscreteZoomRef.current = onDiscreteZoom;
    activeToolRef.current = activeTool;
  }, [onPan, onZoom, onDiscreteZoom, activeTool]);

  useLayoutEffect(() => {
    const queue = pendingZoomsRef.current;
    if (queue.length > 0) {
      const latestPending = queue[queue.length - 1];
      if (currentZoom === latestPending) {
        queue.length = 0;
        currentZoomRef.current = currentZoom;
        return;
      }
      const matchIdx = queue.indexOf(currentZoom);
      if (matchIdx !== -1) {
        // Stale intermediate zoom from our own rapid wheel burst: trim up to here
        // without rewinding `currentZoomRef.current` behind newer queued zooms.
        queue.splice(0, matchIdx + 1);
        return;
      }
      // External zoom update (e.g. Zoom-to-Fit, +/- buttons, remote apply): adopt it.
      queue.length = 0;
    }
    currentZoomRef.current = currentZoom;
  }, [currentZoom]);

  const startPan = useCallback(
    (
      startEvent:
        | Pick<React.PointerEvent, "clientX" | "clientY" | "preventDefault" | "stopPropagation">
        | Pick<React.MouseEvent, "clientX" | "clientY" | "preventDefault" | "stopPropagation">,
      mode: "pointer" | "mouse"
    ) => {
      startEvent.preventDefault();
      startEvent.stopPropagation();

      // Clean up any stray pan session before starting a new one.
      activePanCleanupRef.current?.();

      isPanningRef.current = true;
      panStartRef.current = { x: startEvent.clientX, y: startEvent.clientY };

      if (containerRef.current) {
        containerRef.current.style.cursor = "grabbing";
      }
      const releaseBodyStyle = acquireBodyGestureStyle({
        cursor: "grabbing",
        userSelect: "none",
      });

      const handlePanMove = (moveEvent: PointerEvent | MouseEvent) => {
        if (!panStartRef.current) return;
        moveEvent.preventDefault();
        const dx = moveEvent.clientX - panStartRef.current.x;
        const dy = moveEvent.clientY - panStartRef.current.y;
        panStartRef.current = { x: moveEvent.clientX, y: moveEvent.clientY };
        onPanRef.current({ dx, dy });
      };

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        isPanningRef.current = false;
        panStartRef.current = null;

        if (containerRef.current) {
          containerRef.current.style.cursor = resolveIdleContainerCursor(
            activeToolRef.current,
            spaceHeldRef.current,
          );
        }
        releaseBodyStyle();

        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("mousemove", handleMouseMove, true);
        window.removeEventListener("mouseup", handleMouseUp, true);
        window.removeEventListener("blur", handleWindowBlur);

        if (activePanCleanupRef.current === cleanup) {
          activePanCleanupRef.current = null;
        }
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        handlePanMove(moveEvent);
      };

      const handlePointerUp = () => {
        cleanup();
      };

      const handlePointerCancel = () => {
        cleanup();
      };

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if ((moveEvent.buttons & 4) !== 4) {
          cleanup();
          return;
        }
        handlePanMove(moveEvent);
      };

      const handleMouseUp = () => {
        cleanup();
      };

      const handleWindowBlur = () => {
        cleanup();
      };

      activePanCleanupRef.current = cleanup;
      window.addEventListener("blur", handleWindowBlur);

      if (mode === "mouse") {
        window.addEventListener("mousemove", handleMouseMove, true);
        window.addEventListener("mouseup", handleMouseUp, true);
        return;
      }

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
    },
    []
  );

  // Ensure any in-progress pan listeners and body cursor/userSelect overrides clean up on unmount.
  useEffect(() => {
    return () => {
      activePanCleanupRef.current?.();
      activePanCleanupRef.current = null;
    };
  }, []);

  // ── Space key tracking ──────────────────────────────────────────────

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat) {
        // Space belongs to text fields, the inspector and keyboard-focused controls, not the canvas.
        if (!shouldCanvasHandleKey(e)) return;
        // A modal dialog owns the keyboard: Space activates its focused button, it does not pan.
        if (isModalDialogOpen(document)) return;
        e.preventDefault();
        spaceHeldRef.current = true;
        if (containerRef.current) {
          containerRef.current.style.cursor = "grab";
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        if (!isPanningRef.current && containerRef.current) {
          containerRef.current.style.cursor = resolveIdleContainerCursor(activeToolRef.current, false);
        }
      }
    };

    const handleBlur = () => {
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false;
        if (!isPanningRef.current && containerRef.current) {
          containerRef.current.style.cursor = resolveIdleContainerCursor(activeToolRef.current, false);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  // ── Hand tool cursor ────────────────────────────────────────────────

  useEffect(() => {
    if (!containerRef.current || isPanningRef.current) return;
    containerRef.current.style.cursor = resolveIdleContainerCursor(activeTool, spaceHeldRef.current);
  }, [activeTool]);

  // ── Wheel zoom & pan (attached once; reads latest zoom/callbacks via refs) ──

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      const isPinch = e.ctrlKey && !e.metaKey;
      const isCmdWheel = e.metaKey;

      // Pinch gesture (trackpad two-finger pinch → ctrlKey=true on macOS)
      // Keep continuous — no stepping
      if (isPinch) {
        e.preventDefault();
        const delta = -e.deltaY * ZOOM_SENSITIVITY;
        const prevZoom = currentZoomRef.current;
        const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prevZoom * (1 + delta * 10)));
        currentZoomRef.current = newZoom;
        if (newZoom !== prevZoom) {
          pendingZoomsRef.current.push(newZoom);
        }
        const rect = container.getBoundingClientRect();
        onZoomRef.current(newZoom, {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        });
        return;
      }

      // Cmd + wheel → discrete step zoom
      if (isCmdWheel) {
        e.preventDefault();
        const direction = e.deltaY > 0 ? "out" : "in";
        const prevZoom = currentZoomRef.current;
        const newZoom = getStepZoom(prevZoom, direction);
        currentZoomRef.current = newZoom;
        if (newZoom !== prevZoom) {
          pendingZoomsRef.current.push(newZoom);
        }
        const rect = container.getBoundingClientRect();
        onDiscreteZoomRef.current?.();
        onZoomRef.current(newZoom, {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        });
        return;
      }

      // Regular wheel scroll pans the canvas like page scrolling.
      e.preventDefault();
      onPanRef.current({
        dx: -e.deltaX,
        dy: -e.deltaY,
      });
    };

    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, []);

  // ── Native middle-mouse pan ────────────────────────────────────────

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleMiddleMouseDown = (event: MouseEvent) => {
      if (event.button !== 1) return;
      startPan(event, "mouse");
    };

    const handleAuxClick = (event: MouseEvent) => {
      if (event.button === 1) {
        event.preventDefault();
      }
    };

    container.addEventListener("mousedown", handleMiddleMouseDown, true);
    container.addEventListener("auxclick", handleAuxClick);

    return () => {
      container.removeEventListener("mousedown", handleMiddleMouseDown, true);
      container.removeEventListener("auxclick", handleAuxClick);
    };
  }, [startPan]);

  // ── Pointer pan (Space+drag or hand tool) ───────────────────────────

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      const isSpacePan = e.button === 0 && spaceHeldRef.current;
      const isHandToolPan = e.button === 0 && activeToolRef.current === "hand";
      if (!isSpacePan && !isHandToolPan) return;
      startPan(e, "pointer");
    },
    [startPan]
  );

  return {
    containerRef,
    handlePointerDown,
    cursorRef,
    spaceHeldRef,
    isPanningRef,
  };
}
