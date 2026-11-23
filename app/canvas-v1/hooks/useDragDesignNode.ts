"use client";

/**
 * useDragDesignNode — drag-to-reposition for selected DesignNode elements.
 *
 * Activates on pointerdown on a selected node. Flow nodes convert to Breakout
 * on drag threshold, preserving their measured bounds, then move via style.x/y.
 *
 * Gracefully does nothing when no CanvasProvider is present (e.g. test-v6 page).
 */

import { useCallback, useRef, useEffect, useState } from "react";
import { useOptionalCanvasDispatch } from "@/lib/canvas/canvas-store";
import { findDesignNodeById, findDesignNodeParent, type DesignNode, type DesignNodeStyle } from "@/lib/canvas/design-node";
import { allAbsolute } from "@/lib/canvas/multi-select-helpers";

type UseDragDesignNodeOptions = {
  /** The root DesignNode tree (to look up node styles) */
  tree: DesignNode;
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
  width: number;
  height: number;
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
  hasStarted: boolean;
  historyPushed: boolean;
  /** When multi-dragging, offsets for ALL selected nodes (including primary). */
  peers: PeerNodeOffset[];
};

const DRAG_THRESHOLD_PX = 4;
export function useDragDesignNode(options: UseDragDesignNodeOptions) {
  const {
    tree,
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
  const [isDragging, setIsDragging] = useState(false);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const treeRef = useRef(tree);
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
    zoomRef.current = zoom;
    itemIdRef.current = itemId;
    dispatchRef.current = dispatch;
    snapPositionRef.current = snapPosition;
    selectedNodeIdsRef.current = selectedNodeIds;
    selectedNodeIdRef.current = selectedNodeId;
    canvasToolRef.current = canvasTool;
    onSelectNodeRef.current = onSelectNode;
  }, [canvasTool, dispatch, itemId, onSelectNode, selectedNodeId, selectedNodeIds, snapPosition, tree, zoom]);

  const cleanupActiveDrag = useCallback(() => {
    const drag = draggingRef.current;
    const snap = snapPositionRef.current;
    if (drag && snap) {
      snap(drag.startNodeX, drag.startNodeY, drag.nodeWidth, drag.nodeHeight, null);
    }
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    draggingRef.current = null;
    setIsDragging(false);
  }, []);

  /**
   * Start a drag on a specific node. Called from pointerdown handler.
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
      peers: PeerNodeOffset[] = [],
      breakout?: { width: number; height: number; zIndex?: number }
    ) => {
      const d = dispatchRef.current;
      // No dispatch available (no CanvasProvider) — skip
      if (!d) return;
      // Only primary button
      if (e.button !== 0) return;
      // Skip inputs/textareas
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      // Skip if contentEditable is active
      if ((e.target as HTMLElement).closest("[data-v6-text-editing='true']")) return;

      e.stopPropagation();
      e.preventDefault();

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
        hasStarted: false,
        historyPushed: false,
        peers,
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;
        if ((moveEvent.buttons & 1) !== 1) {
          cleanupActiveDrag();
          return;
        }
        const dd = dispatchRef.current;
        if (!dd) return;

        const currentZoom = zoomRef.current;
        const dx = (moveEvent.clientX - drag.startScreenX) / currentZoom;
        const dy = (moveEvent.clientY - drag.startScreenY) / currentZoom;

        if (!drag.hasStarted) {
          const screenDx = moveEvent.clientX - drag.startScreenX;
          const screenDy = moveEvent.clientY - drag.startScreenY;
          if (Math.hypot(screenDx, screenDy) < DRAG_THRESHOLD_PX) {
            return;
          }
          drag.hasStarted = true;
          setIsDragging(true);
        }

        let newX = drag.startNodeX + dx;
        let newY = drag.startNodeY + dy;

        // Shift-axis lock
        if (moveEvent.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            newY = drag.startNodeY;
          } else {
            newX = drag.startNodeX;
          }
        }

        // Apply snap guides to primary node (before rounding)
        const snap = snapPositionRef.current;
        if (snap) {
          const snapped = snap(newX, newY, drag.nodeWidth, drag.nodeHeight, drag.nodeId);
          newX = snapped.x;
          newY = snapped.y;
        }

        // Round to nearest pixel for clean positioning
        newX = Math.round(newX);
        newY = Math.round(newY);

        const abId = itemIdRef.current;
        if (!abId) return;

        if (!drag.historyPushed) {
          dd({
            type: "PUSH_HISTORY",
            description: drag.peers.length > 1 ? "Moved elements" : "Moved element",
          });
          drag.historyPushed = true;
        }

        // Update primary node. Flow nodes become Breakout on the first drag update.
        const primaryStyle: Partial<DesignNodeStyle> = { x: newX, y: newY };
        if (drag.shouldBreakout) {
          primaryStyle.position = "absolute";
          primaryStyle.width = drag.breakoutWidth ?? drag.nodeWidth;
          primaryStyle.height = drag.breakoutHeight ?? drag.nodeHeight;
          primaryStyle.zIndex = drag.zIndex ?? 1;
        }
        dd({
          type: "UPDATE_NODE_STYLE",
          itemId: abId,
          nodeId: drag.nodeId,
          style: primaryStyle,
        });

        // Update peer nodes (multi-drag)
        // Use the effective delta (primary's new position minus its start) to compute peer positions.
        // This inherently accounts for shift-axis lock and snap.
        const effectiveDx = newX - drag.startNodeX;
        const effectiveDy = newY - drag.startNodeY;
        for (const peer of drag.peers) {
          if (peer.id === drag.nodeId) continue;
          const peerNewX = Math.round(peer.startX + effectiveDx);
          const peerNewY = Math.round(peer.startY + effectiveDy);
          dd({
            type: "UPDATE_NODE_STYLE",
            itemId: abId,
            nodeId: peer.id,
            style: { x: peerNewX, y: peerNewY } as Record<string, unknown>,
          });
        }
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        const drag = draggingRef.current;
        if (!drag) return;
        const dd = dispatchRef.current;

        if (!drag.hasStarted) {
          cleanupActiveDrag();
          return;
        }

        const currentZoom = zoomRef.current;
        const dx = (upEvent.clientX - drag.startScreenX) / currentZoom;
        const dy = (upEvent.clientY - drag.startScreenY) / currentZoom;

        let finalX = drag.startNodeX + dx;
        let finalY = drag.startNodeY + dy;

        if (upEvent.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            finalY = drag.startNodeY;
          } else {
            finalX = drag.startNodeX;
          }
        }

        // Apply snap guides (before rounding)
        const snap = snapPositionRef.current;
        if (snap) {
          const snapped = snap(finalX, finalY, drag.nodeWidth, drag.nodeHeight, drag.nodeId);
          finalX = snapped.x;
          finalY = snapped.y;
        }

        finalX = Math.round(finalX);
        finalY = Math.round(finalY);

        const abId = itemIdRef.current;
        if (abId && dd) {
          // Final position update for primary node
          const finalStyle: Partial<DesignNodeStyle> = { x: finalX, y: finalY };
          if (drag.shouldBreakout) {
            finalStyle.position = "absolute";
            finalStyle.width = drag.breakoutWidth ?? drag.nodeWidth;
            finalStyle.height = drag.breakoutHeight ?? drag.nodeHeight;
            finalStyle.zIndex = drag.zIndex ?? 1;
          }
          dd({
            type: "UPDATE_NODE_STYLE",
            itemId: abId,
            nodeId: drag.nodeId,
            style: finalStyle,
          });

          // Final position update for peer nodes (multi-drag)
          const effectiveDx = finalX - drag.startNodeX;
          const effectiveDy = finalY - drag.startNodeY;
          for (const peer of drag.peers) {
            if (peer.id === drag.nodeId) continue;
            const peerFinalX = Math.round(peer.startX + effectiveDx);
            const peerFinalY = Math.round(peer.startY + effectiveDy);
            dd({
              type: "UPDATE_NODE_STYLE",
              itemId: abId,
              nodeId: peer.id,
              style: { x: peerFinalX, y: peerFinalY } as Record<string, unknown>,
            });
          }
        }

        cleanupActiveDrag();
      };

      const handlePointerCancel = () => {
        cleanupActiveDrag();
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      cleanupListenersRef.current = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerCancel);
      };
    },
    [cleanupActiveDrag]
  );

  /**
   * Build peer offsets for all selected nodes.
   * Used during multi-drag initiation.
   */
  const buildPeers = useCallback(
    (latestTree: DesignNode, currentIds: string[], currentZoom: number): PeerNodeOffset[] => {
      const peers: PeerNodeOffset[] = [];
      for (const peerId of currentIds) {
        const peerNode = findDesignNodeById(latestTree, peerId);
        if (!peerNode) continue;
        const peerEl = containerRef.current?.querySelector<HTMLElement>(
          `[data-node-id="${peerId}"]`
        );
        const peerRect = peerEl?.getBoundingClientRect();
        const pw = typeof peerNode.style.width === "number"
          ? peerNode.style.width
          : (peerRect ? peerRect.width / currentZoom : 0);
        const ph = typeof peerNode.style.height === "number"
          ? peerNode.style.height
          : (peerRect ? peerRect.height / currentZoom : 0);
        peers.push({
          id: peerId,
          startX: peerNode.style.x ?? 0,
          startY: peerNode.style.y ?? 0,
          width: pw,
          height: ph,
        });
      }
      return peers;
    },
    [containerRef]
  );

  /**
   * Attach pointerdown listener to selected node DOM elements. Absolute nodes
   * move directly; single selected flow nodes convert to Breakout once dragged.
   */
  useEffect(() => {
    if (!interactive || !itemId || !dispatch || !containerRef.current) return;

    const allNodeEls = Array.from(
      containerRef.current.querySelectorAll<HTMLElement>("[data-node-id]")
    ).filter((el) => el.getAttribute("data-node-id") !== tree.id);

    const cleanups: Array<() => void> = [];

    for (const el of allNodeEls) {
      const targetId = el.getAttribute("data-node-id");
      if (!targetId) continue;

      const handlePointerDown = (e: PointerEvent) => {
        const tool = canvasToolRef.current;
        if (tool === "frame" || tool === "text") return;

        const latestTree = treeRef.current;
        const node = findDesignNodeById(latestTree, targetId);
        if (!node) return;

        const currentIds = selectedNodeIdsRef.current;
        const currentPrimaryId = selectedNodeIdRef.current;
        const isMultiSelect = currentIds.length > 1 && currentIds.includes(targetId);
        const isAbsolute = node.style.position === "absolute";
        const isAlreadySelected = targetId === currentPrimaryId || currentIds.includes(targetId);

        if (!isAlreadySelected) {
          onSelectNodeRef.current?.(targetId);
        }

        // Guard: disable drag for mixed (absolute + flow) selections
        if (isMultiSelect && !allAbsolute(currentIds, latestTree)) {
          return;
        }

        const currentZoom = zoomRef.current || 1;
        const rect = el.getBoundingClientRect();
        const nodeWidth =
          typeof node.style.width === "number" ? node.style.width : rect.width / currentZoom;
        const nodeHeight =
          typeof node.style.height === "number" ? node.style.height : rect.height / currentZoom;

        let startX = node.style.x ?? 0;
        let startY = node.style.y ?? 0;
        let breakout: { width: number; height: number; zIndex?: number } | undefined;

        if (!isAbsolute) {
          // Flow -> Breakout is a single-layer operation. Multi-select still
          // requires all nodes to already be absolute so siblings do not jump.
          if (isMultiSelect) return;
          if (node.id === latestTree.id) return;

          const parentNode = findDesignNodeParent(latestTree, node.id);
          if (!parentNode) return;
          const parentEl = containerRef.current?.querySelector<HTMLElement>(
            `[data-node-id="${parentNode.id}"]`
          );
          const parentRect = parentEl?.getBoundingClientRect();
          if (!parentRect) return;

          startX = Math.round((rect.left - parentRect.left) / currentZoom);
          startY = Math.round((rect.top - parentRect.top) / currentZoom);
          breakout = {
            width: Math.round(nodeWidth),
            height: Math.round(nodeHeight),
            zIndex: node.style.zIndex ?? 1,
          };
        }

        // Build peer offsets for multi-drag
        const peers: PeerNodeOffset[] = isMultiSelect
          ? buildPeers(latestTree, currentIds, currentZoom)
          : [];

        startDrag(e, node.id, startX, startY, nodeWidth, nodeHeight, peers, breakout);
      };

      el.addEventListener("pointerdown", handlePointerDown);
      cleanups.push(() => el.removeEventListener("pointerdown", handlePointerDown));
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [interactive, itemId, dispatch, containerRef, tree, startDrag, buildPeers]);

  useEffect(() => cleanupActiveDrag, [cleanupActiveDrag]);

  return {
    /** Whether a drag is currently in progress (reactive state) */
    isDragging,
    /** The ID of the node currently being dragged */
    draggedNodeId: isDragging ? selectedNodeId : null,
  };
}
