"use client";

/**
 * useDragDesignNode — drag-to-reposition for DesignNode elements.
 *
 * Uses a single delegated pointerdown listener on `containerRef` (never re-attaching
 * listeners across all `[data-node-id]` elements on every tree edit frame), coalesces
 * high-frequency pointermove bursts via `requestAnimationFrame`, deduplicates unchanged
 * rounded coordinates, and batches multi-node moves into a single `UPDATE_NODE_STYLE_BATCH`
 * dispatch per frame.
 *
 * Flow nodes convert to Breakout on drag threshold, preserving their measured bounds,
 * then move via style.x/y. Supports Shift-axis lock, snap guides, Escape / pointercancel
 * restoration with no-op history cleanup, and blur / unmount listener cleanup.
 *
 * Gracefully does nothing when no CanvasProvider is present (e.g. test-v6 page).
 */

import { useCallback, useRef, useEffect, useState } from "react";
import { useOptionalCanvasDispatch } from "@/lib/canvas/canvas-store";
import { resolveEffectiveStyle } from "@/lib/canvas/breakpoint-override";
import {
  findDesignNodeById,
  findDesignNodeParent,
  type DesignNode,
  type DesignNodeStyle,
} from "@/lib/canvas/design-node";
import { acquireBodyGestureStyle } from "./gesture-body-style";

type UseDragDesignNodeOptions = {
  /** The root DesignNode tree (to look up node styles) */
  tree: DesignNode;
  /** Active editing breakpoint so mobile overrides are read and restored accurately. */
  breakpoint?: "desktop" | "mobile";
  /** Currently selected node ID */
  selectedNodeId: string | null;
  /** All selected node IDs (multi-select). Primary = selectedNodeId, rest = secondary. */
  selectedNodeIds?: string[];
  /** Artboard ID for dispatch actions */
  itemId: string | null;
  /** Current canvas zoom level */
  zoom: number;
  /** Whether the component is in interactive mode */
  interactive: boolean;
  /** Frame/text tools use pointerdown on the container; do not steal events from selected nodes. */
  canvasTool?: string;
  /** Container element ref to scope DOM queries */
  containerRef: React.RefObject<HTMLElement | null>;
  /** Optional snap function — called during drag to snap position to guides */
  snapPosition?: (
    x: number,
    y: number,
    width: number,
    height: number,
    nodeId?: string | null
  ) => { x: number; y: number };
  /** Select a node when drag starts from an unselected node. */
  onSelectNode?: (nodeId: string) => void;
};

type PeerNodeOffset = {
  id: string;
  startX: number;
  startY: number;
  originalX: number | undefined;
  originalY: number | undefined;
  width: number;
  height: number;
};

type PendingMovePoint = {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
};

type DragState = {
  nodeId: string;
  startTime: number;
  startScreenX: number;
  startScreenY: number;
  startNodeX: number;
  startNodeY: number;
  nodeWidth: number;
  nodeHeight: number;
  shouldBreakout: boolean;
  breakoutWidth?: number;
  breakoutHeight?: number;
  zIndex?: number;
  originalPrimaryStyle: Partial<DesignNodeStyle>;
  hasStarted: boolean;
  historyPushed: boolean;
  lastDispatchedX: number | null;
  lastDispatchedY: number | null;
  rafId: number | null;
  pendingMove: PendingMovePoint | null;
  /** When multi-dragging, offsets for ALL selected nodes (including primary). */
  peers: PeerNodeOffset[];
};

const DRAG_THRESHOLD_PX = 4;

export function useDragDesignNode(options: UseDragDesignNodeOptions) {
  const {
    tree,
    breakpoint = "desktop",
    selectedNodeId,
    selectedNodeIds = [],
    itemId,
    zoom,
    interactive,
    canvasTool = "select",
    containerRef,
    snapPosition,
    onSelectNode,
  } = options;

  // Null when there is no CanvasProvider (e.g. test-v6 page).
  // This avoids the throw from useCanvas() so the hook is safe in all contexts.
  // Dispatch only: subscribing to the full context would re-render every V6 renderer on each
  // reducer update (pan, zoom, other items' drags) and defeat the memoized canvas items.
  const dispatch = useOptionalCanvasDispatch();

  const draggingRef = useRef<DragState | null>(null);
  const [activeDraggedNodeId, setActiveDraggedNodeId] = useState<string | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const releaseBodyStyleRef = useRef<(() => void) | null>(null);
  const treeRef = useRef(tree);
  const breakpointRef = useRef<"desktop" | "mobile">(breakpoint);
  const zoomRef = useRef(zoom);
  const itemIdRef = useRef(itemId);

  // Keep refs so closures always see the latest values
  const dispatchRef = useRef(dispatch);
  const snapPositionRef = useRef(snapPosition);
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  const canvasToolRef = useRef(canvasTool);
  const selectedNodeIdRef = useRef(selectedNodeId);
  const onSelectNodeRef = useRef(onSelectNode);

  useEffect(() => {
    treeRef.current = tree;
    breakpointRef.current = breakpoint;
    zoomRef.current = zoom;
    itemIdRef.current = itemId;
    dispatchRef.current = dispatch;
    snapPositionRef.current = snapPosition;
    selectedNodeIdsRef.current = selectedNodeIds;
    selectedNodeIdRef.current = selectedNodeId;
    canvasToolRef.current = canvasTool;
    onSelectNodeRef.current = onSelectNode;
  }, [
    breakpoint,
    canvasTool,
    dispatch,
    itemId,
    onSelectNode,
    selectedNodeId,
    selectedNodeIds,
    snapPosition,
    tree,
    zoom,
  ]);

  const cancelPendingFrame = useCallback((drag: DragState | null) => {
    if (!drag) return;
    if (drag.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(drag.rafId);
    }
    drag.rafId = null;
    drag.pendingMove = null;
  }, []);

  const cleanupActiveDrag = useCallback(() => {
    const drag = draggingRef.current;
    cancelPendingFrame(drag);
    const snap = snapPositionRef.current;
    if (drag && snap) {
      snap(drag.startNodeX, drag.startNodeY, drag.nodeWidth, drag.nodeHeight, null);
    }
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    releaseBodyStyleRef.current?.();
    releaseBodyStyleRef.current = null;
    draggingRef.current = null;
    setActiveDraggedNodeId(null);
  }, [cancelPendingFrame]);

  /**
   * Compute target rounded coordinates for a pointer point, applying zoom,
   * Shift-axis lock, and optional snap guides.
   */
  const computeTargetPosition = useCallback((drag: DragState, point: PendingMovePoint) => {
    const currentZoom = zoomRef.current || 1;
    const dx = (point.clientX - drag.startScreenX) / currentZoom;
    const dy = (point.clientY - drag.startScreenY) / currentZoom;

    let newX = drag.startNodeX + dx;
    let newY = drag.startNodeY + dy;

    if (point.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) {
        newY = drag.startNodeY;
      } else {
        newX = drag.startNodeX;
      }
    }

    const snap = snapPositionRef.current;
    if (snap) {
      const snapped = snap(newX, newY, drag.nodeWidth, drag.nodeHeight, drag.nodeId);
      newX = snapped.x;
      newY = snapped.y;
    }

    return {
      x: Math.round(newX),
      y: Math.round(newY),
    };
  }, []);

  /**
   * Dispatch a single-node or batched multi-node position update, deduplicating
   * unchanged rounded positions and pushing history at most once per drag.
   */
  const dispatchDragPosition = useCallback((drag: DragState, newX: number, newY: number) => {
    const dd = dispatchRef.current;
    const abId = itemIdRef.current;
    if (!dd || !abId) return;

    if (drag.historyPushed && drag.lastDispatchedX === newX && drag.lastDispatchedY === newY) {
      return;
    }

    if (!drag.historyPushed) {
      dd({
        type: "PUSH_HISTORY",
        description: drag.peers.length > 1 ? "Moved elements" : "Moved element",
      });
      drag.historyPushed = true;
    }

    drag.lastDispatchedX = newX;
    drag.lastDispatchedY = newY;

    const primaryStyle: Partial<DesignNodeStyle> = { x: newX, y: newY };
    if (drag.shouldBreakout) {
      primaryStyle.position = "absolute";
      primaryStyle.width = drag.breakoutWidth ?? drag.nodeWidth;
      primaryStyle.height = drag.breakoutHeight ?? drag.nodeHeight;
      if (drag.zIndex !== undefined) {
        primaryStyle.zIndex = drag.zIndex;
      }
    }

    if (drag.peers.length > 1) {
      const effectiveDx = newX - drag.startNodeX;
      const effectiveDy = newY - drag.startNodeY;
      const nodeIds: string[] = [drag.nodeId];
      const nodeStyles: Record<string, Partial<DesignNodeStyle>> = {
        [drag.nodeId]: primaryStyle,
      };
      for (const peer of drag.peers) {
        if (peer.id === drag.nodeId) continue;
        nodeIds.push(peer.id);
        nodeStyles[peer.id] = {
          x: Math.round(peer.startX + effectiveDx),
          y: Math.round(peer.startY + effectiveDy),
        };
      }
      dd({
        type: "UPDATE_NODE_STYLE_BATCH",
        itemId: abId,
        nodeIds,
        style: {},
        nodeStyles,
        historyPushed: true,
      });
      return;
    }

    dd({
      type: "UPDATE_NODE_STYLE",
      itemId: abId,
      nodeId: drag.nodeId,
      style: primaryStyle,
    });
  }, []);

  /**
   * Restore original pre-drag styles for Escape / pointercancel and drop the
   * no-op history entry without disturbing concurrent canvas edits.
   */
  const cancelActiveDragAndRestore = useCallback(() => {
    const drag = draggingRef.current;
    if (!drag) return;
    cancelPendingFrame(drag);

    const dd = dispatchRef.current;
    const abId = itemIdRef.current;
    if (drag.historyPushed && dd && abId) {
      if (drag.peers.length > 1) {
        const nodeIds: string[] = [drag.nodeId];
        const nodeStyles: Record<string, Partial<DesignNodeStyle>> = {
          [drag.nodeId]: drag.originalPrimaryStyle,
        };
        for (const peer of drag.peers) {
          if (peer.id === drag.nodeId) continue;
          nodeIds.push(peer.id);
          nodeStyles[peer.id] = {
            x: peer.originalX,
            y: peer.originalY,
          };
        }
        dd({
          type: "UPDATE_NODE_STYLE_BATCH",
          itemId: abId,
          nodeIds,
          style: {},
          nodeStyles,
          historyPushed: true,
        });
      } else {
        dd({
          type: "UPDATE_NODE_STYLE",
          itemId: abId,
          nodeId: drag.nodeId,
          style: drag.originalPrimaryStyle,
        });
      }
      dd({ type: "DROP_NOOP_HISTORY" });
    }

    cleanupActiveDrag();
  }, [cancelPendingFrame, cleanupActiveDrag]);

  /**
   * Start a drag on a specific node. Called from delegated pointerdown handler.
   * peers: when multi-dragging, includes offsets for all selected nodes.
   */
  const startDrag = useCallback(
    (
      e: PointerEvent,
      nodeId: string,
      startX: number,
      startY: number,
      nodeWidth: number,
      nodeHeight: number,
      originalPrimaryStyle: Partial<DesignNodeStyle>,
      peers: PeerNodeOffset[] = [],
      breakout?: { width: number; height: number; zIndex?: number }
    ) => {
      const d = dispatchRef.current;
      // No dispatch available (no CanvasProvider) — skip
      if (!d) return;
      // Only primary button
      if (e.button !== 0) return;
      // Skip inputs/textareas
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl && (targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA")) return;
      // Skip if contentEditable is active
      if (targetEl?.closest("[data-v6-text-editing='true']")) return;

      e.stopPropagation();
      e.preventDefault();

      // Clean up and restore any stray prior uncompleted pointer sequence.
      cancelActiveDragAndRestore();

      releaseBodyStyleRef.current = acquireBodyGestureStyle({
        userSelect: "none",
      });

      draggingRef.current = {
        nodeId,
        startTime: performance.now(),
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startNodeX: startX,
        startNodeY: startY,
        nodeWidth,
        nodeHeight,
        shouldBreakout: Boolean(breakout),
        breakoutWidth: breakout?.width,
        breakoutHeight: breakout?.height,
        zIndex: breakout?.zIndex,
        originalPrimaryStyle,
        hasStarted: false,
        historyPushed: false,
        lastDispatchedX: null,
        lastDispatchedY: null,
        rafId: null,
        pendingMove: null,
        peers,
      };

      const flushPendingMove = () => {
        const drag = draggingRef.current;
        if (!drag) return;
        drag.rafId = null;
        const point = drag.pendingMove;
        drag.pendingMove = null;
        if (!point) return;

        const target = computeTargetPosition(drag, point);
        dispatchDragPosition(drag, target.x, target.y);
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;
        if ((moveEvent.buttons & 1) !== 1) {
          if (drag.hasStarted) {
            // Flush any queued rAF frame before releasing; if back at start without breakout,
            // restore exact original styles and drop the no-op history entry.
            if (drag.pendingMove) {
              const target = computeTargetPosition(drag, drag.pendingMove);
              cancelPendingFrame(drag);
              const returned =
                !drag.shouldBreakout &&
                target.x === drag.startNodeX &&
                target.y === drag.startNodeY;
              if (returned) {
                if (drag.historyPushed) {
                  cancelActiveDragAndRestore();
                  return;
                }
                cleanupActiveDrag();
                return;
              }
              dispatchDragPosition(drag, target.x, target.y);
            } else if (
              drag.historyPushed &&
              !drag.shouldBreakout &&
              drag.lastDispatchedX === drag.startNodeX &&
              drag.lastDispatchedY === drag.startNodeY
            ) {
              cancelActiveDragAndRestore();
              return;
            }
          }
          cleanupActiveDrag();
          return;
        }
        if (!dispatchRef.current) return;

        if (!drag.hasStarted) {
          const screenDx = moveEvent.clientX - drag.startScreenX;
          const screenDy = moveEvent.clientY - drag.startScreenY;
          if (Math.hypot(screenDx, screenDy) < DRAG_THRESHOLD_PX) {
            return;
          }
          drag.hasStarted = true;
          setActiveDraggedNodeId(drag.nodeId);
          // Upgrade body style to include grabbing cursor once past threshold
          // (acquire before releasing previous token so base styles never flicker).
          const prevRelease = releaseBodyStyleRef.current;
          releaseBodyStyleRef.current = acquireBodyGestureStyle({
            cursor: "grabbing",
            userSelect: "none",
          });
          prevRelease?.();
        }

        drag.pendingMove = {
          clientX: moveEvent.clientX,
          clientY: moveEvent.clientY,
          shiftKey: moveEvent.shiftKey,
        };

        if (drag.rafId === null) {
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            drag.rafId = window.requestAnimationFrame(flushPendingMove);
          } else {
            flushPendingMove();
          }
        }
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;
        cancelPendingFrame(drag);

        if (!drag.hasStarted) {
          cleanupActiveDrag();
          return;
        }

        const target = computeTargetPosition(drag, {
          clientX: upEvent.clientX,
          clientY: upEvent.clientY,
          shiftKey: upEvent.shiftKey,
        });

        const returnedToStartWithoutBreakout =
          !drag.shouldBreakout &&
          target.x === drag.startNodeX &&
          target.y === drag.startNodeY;

        if (returnedToStartWithoutBreakout) {
          if (drag.historyPushed) {
            // Restore exact original styles (including undefined x/y) so DROP_NOOP_HISTORY matches.
            cancelActiveDragAndRestore();
            return;
          }
          // Fast flick back to exact start before any dispatch: skip history push so Redo is preserved.
          cleanupActiveDrag();
          return;
        }

        dispatchDragPosition(drag, target.x, target.y);

        cleanupActiveDrag();
      };

      const handlePointerCancel = () => {
        cancelActiveDragAndRestore();
      };

      const handleWindowBlur = () => {
        cancelActiveDragAndRestore();
      };

      const handleEscapeCancel = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        const drag = draggingRef.current;
        if (!drag?.hasStarted) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cancelActiveDragAndRestore();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("keydown", handleEscapeCancel, true);
      cleanupListenersRef.current = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("keydown", handleEscapeCancel, true);
      };
    },
    [
      cancelActiveDragAndRestore,
      cancelPendingFrame,
      cleanupActiveDrag,
      computeTargetPosition,
      dispatchDragPosition,
    ]
  );

  /**
   * Build peer offsets for all selected nodes.
   * Used during multi-drag initiation.
   */
  const buildPeers = useCallback(
    (latestTree: DesignNode, currentIds: string[], currentZoom: number): PeerNodeOffset[] => {
      const bp = breakpointRef.current;
      const peers: PeerNodeOffset[] = [];
      for (const peerId of currentIds) {
        const peerNode = findDesignNodeById(latestTree, peerId);
        if (!peerNode) continue;
        const peerStyle = resolveEffectiveStyle(peerNode, bp);
        const peerStoredStyle =
          bp === "desktop" ? peerNode.style : (peerNode.responsiveOverrides?.[bp] ?? {});
        const peerEl = containerRef.current?.querySelector<HTMLElement>(
          `[data-node-id="${peerId}"]`
        );
        const peerRect = peerEl?.getBoundingClientRect();
        const pw =
          typeof peerStyle.width === "number"
            ? peerStyle.width
            : peerRect
              ? peerRect.width / currentZoom
              : 0;
        const ph =
          typeof peerStyle.height === "number"
            ? peerStyle.height
            : peerRect
              ? peerRect.height / currentZoom
              : 0;
        peers.push({
          id: peerId,
          startX: peerStyle.x ?? 0,
          startY: peerStyle.y ?? 0,
          originalX: peerStoredStyle.x,
          originalY: peerStoredStyle.y,
          width: pw,
          height: ph,
        });
      }
      return peers;
    },
    [containerRef]
  );

  /**
   * Attach a single delegated pointerdown listener on the container element so
   * tree updates during 60–120 Hz drag/resize/typing frames never trigger
   * full-DOM querySelectorAll + listener teardown/re-attachment.
   */
  useEffect(() => {
    const container = containerRef.current;
    if (!interactive || !itemId || !dispatch || !container) return;

    const handleContainerPointerDown = (e: PointerEvent) => {
      const tool = canvasToolRef.current;
      if (tool === "frame" || tool === "text") return;
      if (e.button !== 0) return;

      const rawTarget = e.target instanceof Element ? e.target : null;
      if (!rawTarget) return;
      if (rawTarget.closest("[data-resize-handle]")) return;

      const latestTree = treeRef.current;
      let el = rawTarget.closest<HTMLElement>("[data-node-id]");
      let node: DesignNode | null = null;
      let targetId: string | null = null;

      while (el && container.contains(el)) {
        const candidateId = el.getAttribute("data-node-id");
        if (candidateId && candidateId !== latestTree.id) {
          const found = findDesignNodeById(latestTree, candidateId);
          if (found) {
            node = found;
            targetId = candidateId;
            break;
          }
        }
        el = el.parentElement?.closest<HTMLElement>("[data-node-id]") ?? null;
      }

      if (!el || !node || !targetId) return;

      const bp = breakpointRef.current;
      const effectiveStyle = resolveEffectiveStyle(node, bp);
      const storedStyle = bp === "desktop" ? node.style : (node.responsiveOverrides?.[bp] ?? {});
      const currentIds = selectedNodeIdsRef.current;
      const currentPrimaryId = selectedNodeIdRef.current;
      const isMultiSelect = currentIds.length > 1 && currentIds.includes(targetId);
      const isAbsolute = effectiveStyle.position === "absolute";
      const isAlreadySelected = targetId === currentPrimaryId || currentIds.includes(targetId);

      if (!isAlreadySelected) {
        onSelectNodeRef.current?.(targetId);
      }

      // Guard: disable drag for mixed (absolute + flow) selections at the active breakpoint
      if (
        isMultiSelect &&
        !currentIds.every((id) => {
          const candidate = findDesignNodeById(latestTree, id);
          return candidate !== null && resolveEffectiveStyle(candidate, bp).position === "absolute";
        })
      ) {
        return;
      }

      const currentZoom = zoomRef.current || 1;
      const rect = el.getBoundingClientRect();
      const nodeWidth =
        typeof effectiveStyle.width === "number" ? effectiveStyle.width : rect.width / currentZoom;
      const nodeHeight =
        typeof effectiveStyle.height === "number"
          ? effectiveStyle.height
          : rect.height / currentZoom;

      let startX = effectiveStyle.x ?? 0;
      let startY = effectiveStyle.y ?? 0;
      let breakout: { width: number; height: number; zIndex?: number } | undefined;
      const originalPrimaryStyle: Partial<DesignNodeStyle> = {
        x: storedStyle.x,
        y: storedStyle.y,
      };

      if (!isAbsolute) {
        // Flow -> Breakout is a single-layer operation. Multi-select still
        // requires all nodes to already be absolute so siblings do not jump.
        if (isMultiSelect) return;
        if (node.id === latestTree.id) return;

        const parentNode = findDesignNodeParent(latestTree, node.id);
        if (!parentNode) return;
        const parentEl = container.querySelector<HTMLElement>(
          `[data-node-id="${parentNode.id}"]`
        );
        const parentRect = parentEl?.getBoundingClientRect();
        if (!parentRect) return;

        startX = Math.round((rect.left - parentRect.left) / currentZoom);
        startY = Math.round((rect.top - parentRect.top) / currentZoom);
        const needsBreakoutZIndex = effectiveStyle.zIndex === undefined;
        breakout = {
          width: Math.round(nodeWidth),
          height: Math.round(nodeHeight),
          ...(needsBreakoutZIndex ? { zIndex: 1 } : {}),
        };
        originalPrimaryStyle.position = storedStyle.position;
        originalPrimaryStyle.width = storedStyle.width;
        originalPrimaryStyle.height = storedStyle.height;
        if (needsBreakoutZIndex) {
          originalPrimaryStyle.zIndex = storedStyle.zIndex;
        }
      }

      // Build peer offsets for multi-drag
      const peers: PeerNodeOffset[] = isMultiSelect
        ? buildPeers(latestTree, currentIds, currentZoom)
        : [];

      startDrag(
        e,
        node.id,
        startX,
        startY,
        nodeWidth,
        nodeHeight,
        originalPrimaryStyle,
        peers,
        breakout
      );
    };

    container.addEventListener("pointerdown", handleContainerPointerDown);
    return () => {
      container.removeEventListener("pointerdown", handleContainerPointerDown);
    };
  }, [interactive, itemId, dispatch, containerRef, startDrag, buildPeers]);

  useEffect(() => cleanupActiveDrag, [cleanupActiveDrag]);

  const isDragging = activeDraggedNodeId !== null;

  return {
    /** Whether a drag is currently in progress (reactive state) */
    isDragging,
    /** The ID of the node currently being dragged */
    draggedNodeId: activeDraggedNodeId,
  };
}
