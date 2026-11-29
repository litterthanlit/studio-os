"use client";

import * as React from "react";
import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import { GapHandle } from "./GapHandle";
import { PaddingHandle } from "./PaddingHandle";
import { MeasurementLabel } from "./MeasurementLabel";
import {
  formatGap,
  parseGap,
  type GapPair,
} from "@/lib/canvas/alignment-grid";
import {
  calculateGapRects,
  constrainValue,
  type GapRect,
  calculatePaddingPositions,
  deltaToPadding,
  applyPaddingModifiers,
  type PaddingHandlePosition,
} from "@/app/canvas-v1/lib/layout-handle-math";

export type LayoutHandlesOverlayProps = {
  tree: DesignNode;
  selectedNodeId: string | null;
  zoom: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onUpdateNodeStyle: (nodeId: string, style: Partial<DesignNodeStyle>) => void;
  onPushHistory: (description: string) => void;
};

type PaddingSide = "top" | "right" | "bottom" | "left";
type PaddingObject = { top?: number; right?: number; bottom?: number; left?: number };

function normalizePaddingObject(raw: DesignNodeStyle["padding"]): PaddingObject {
  if (!raw || typeof raw !== "object") return {};
  return {
    top: raw.top,
    right: raw.right,
    bottom: raw.bottom,
    left: raw.left,
  };
}

const subscribeNoop = () => () => {};

export function LayoutHandlesOverlay({
  tree,
  selectedNodeId,
  zoom,
  containerRef,
  onUpdateNodeStyle,
  onPushHistory,
}: LayoutHandlesOverlayProps) {
  // Skip SSR - DOM-dependent component
  const isMounted = React.useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );

  const [hoveredGapIndex, setHoveredGapIndex] = React.useState<number | null>(null);
  const [gapRects, setGapRects] = React.useState<GapRect[]>([]);
  const [dragState, setDragState] = React.useState<{
    isDragging: boolean;
    gapIndex: number | null;
    startValue: number;
    currentValue: number;
    pointerX: number;
    pointerY: number;
  }>({
    isDragging: false,
    gapIndex: null,
    startValue: 0,
    currentValue: 0,
    pointerX: 0,
    pointerY: 0,
  });

  const [paddingPositions, setPaddingPositions] = React.useState<PaddingHandlePosition[]>([]);
  const [hoveredPaddingSide, setHoveredPaddingSide] = React.useState<string | null>(null);
  const [paddingDragState, setPaddingDragState] = React.useState<{
    isDragging: boolean;
    side: PaddingSide | null;
    startValue: number;
    currentValue: number;
    pointerX: number;
    pointerY: number;
    modifiers: { shift: boolean; option: boolean };
  }>({
    isDragging: false,
    side: null,
    startValue: 0,
    currentValue: 0,
    pointerX: 0,
    pointerY: 0,
    modifiers: { shift: false, option: false },
  });

  // Refs hold exact drag origin & once-per-gesture history state so pointermove
  // computes total delta from start (never per-frame drift) and pushes history
  // strictly BEFORE the first mutation.
  const gapDragRef = React.useRef<{
    gapIndex: number;
    axis: "row" | "column";
    startClientX: number;
    startClientY: number;
    startValue: number;
    initialGapPair: GapPair;
    initialGap: number | string | undefined;
    historyPushed: boolean;
    lastEmittedValue: number | null;
  } | null>(null);

  const paddingDragRef = React.useRef<{
    side: PaddingSide;
    startClientX: number;
    startClientY: number;
    startValue: number;
    initialPadding: PaddingObject;
    historyPushed: boolean;
    lastEmittedKey: string | null;
  } | null>(null);

  const selectedNode = selectedNodeId ? findDesignNodeById(tree, selectedNodeId) : null;
  const isVectorFrame = Boolean(
    selectedNode?.children?.length === 1 && selectedNode.children[0]?.type === "svg",
  );
  // Restrict strictly to container frame nodes (excluding text, image, button, input, divider, icon, svg, vector frames).
  const isNonContainerLeaf =
    !selectedNode ||
    selectedNode.type !== "frame" ||
    isVectorFrame;

  const activeDirection = selectedNode?.style.flexDirection === "column" ? "column" : "row";
  const parsedGap = parseGap(selectedNode?.style.gap);
  const selectedGap = activeDirection === "column" ? parsedGap.row : parsedGap.column;
  // Enable gap handles only for 1D flex containers (never 2D display: "grid").
  const isLayoutContainer =
    !isNonContainerLeaf &&
    selectedNode.style.display !== "grid" &&
    (selectedNode.style.display === "flex" || Boolean(selectedNode.style.flexDirection)) &&
    Boolean(selectedNode.children && selectedNode.children.length > 1);

  // Measure gaps when selection changes
  React.useEffect(() => {
    if (!isLayoutContainer || !containerRef.current || !selectedNodeId || !selectedNode) {
      setGapRects([]);
      return;
    }

    const container = containerRef.current;
    const parentEl = container.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeId}"]`,
    );

    if (!parentEl) {
      setGapRects([]);
      return;
    }

    const z = zoom > 0 ? zoom : 1;

    const measure = () => {
      const containerRect = container.getBoundingClientRect();
      const parentRect = parentEl.getBoundingClientRect();

      // Resolve DOM nodes for each tree child (handles wrapper divs, coverImage, etc.)
      const treeChildren = selectedNode.children ?? [];
      const finalChildren: HTMLElement[] = [];
      for (const child of treeChildren) {
        const el: HTMLElement | null = parentEl.querySelector<HTMLElement>(
          `[data-node-id="${child.id}"]`,
        );
        if (el && el !== parentEl) finalChildren.push(el);
      }

      if (finalChildren.length < 2) {
        setGapRects([]);
        return;
      }

      const childRects = finalChildren.map((el) => el.getBoundingClientRect());
      const direction =
        selectedNode.style.flexDirection === "column" ? "column" : "row";
      const rects = calculateGapRects(parentRect, childRects, direction);

      // Match ResizeOverlay: rect math from getBoundingClientRect is in screen space
      // inside a CSS transform:scale(zoom) subtree — convert to container-local CSS px.
      const ox = (parentRect.left - containerRect.left) / z;
      const oy = (parentRect.top - containerRect.top) / z;
      const activeDragGapIndex = gapDragRef.current?.gapIndex ?? null;
      const transformed = rects
        .map((r) => ({
          ...r,
          x: ox + r.x / z,
          y: oy + r.y / z,
          width: Math.max(0, r.width / z),
          height: Math.max(0, r.height / z),
          centerX: ox + r.centerX / z,
          centerY: oy + r.centerY / z,
        }))
        // Skip zero/tiny or wrapped/overlapping gaps at rest, but keep the active dragged
        // gap handle mounted all the way to 0px so pointer capture never drops mid-gesture.
        .filter((r) => {
          if (activeDragGapIndex !== null && r.index === activeDragGapIndex) {
            return true;
          }
          return direction === "row"
            ? r.width >= 4 && r.height > 0
            : r.height >= 4 && r.width > 0;
        });
      setGapRects(transformed);
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(parentEl);

    return () => observer.disconnect();
  }, [selectedNodeId, selectedNode, isLayoutContainer, containerRef, tree, zoom, dragState.isDragging]);

  // Measure padding when selection changes
  React.useEffect(() => {
    if (!selectedNodeId || isNonContainerLeaf || !containerRef.current) {
      setPaddingPositions([]);
      return;
    }

    const container = containerRef.current;
    const nodeEl = container.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeId}"]`,
    );
    if (!nodeEl) {
      setPaddingPositions([]);
      return;
    }

    const z = zoom > 0 ? zoom : 1;

    const measure = () => {
      const nodeRect = nodeEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const relativeRect = {
        x: (nodeRect.left - containerRect.left) / z,
        y: (nodeRect.top - containerRect.top) / z,
        width: nodeRect.width / z,
        height: nodeRect.height / z,
      };

      // Hide padding handles on small frames so edge resize and child clicks stay unobstructed
      if (relativeRect.width < 64 || relativeRect.height < 64) {
        setPaddingPositions([]);
        return;
      }

      const padding = normalizePaddingObject(selectedNode?.style.padding);
      const minInset = 10;
      const maxInsetX = Math.max(minInset, relativeRect.width / 2 - 12);
      const maxInsetY = Math.max(minInset, relativeRect.height / 2 - 12);
      const positions = calculatePaddingPositions(relativeRect, padding).map((pos) => {
        if (pos.side === "top") {
          const inset = Math.min(maxInsetY, Math.max(minInset, pos.currentValue / 2));
          return { ...pos, y: relativeRect.y + inset };
        }
        if (pos.side === "bottom") {
          const inset = Math.min(maxInsetY, Math.max(minInset, pos.currentValue / 2));
          return { ...pos, y: relativeRect.y + relativeRect.height - inset };
        }
        if (pos.side === "left") {
          const inset = Math.min(maxInsetX, Math.max(minInset, pos.currentValue / 2));
          return { ...pos, x: relativeRect.x + inset };
        }
        const inset = Math.min(maxInsetX, Math.max(minInset, pos.currentValue / 2));
        return { ...pos, x: relativeRect.x + relativeRect.width - inset };
      });
      setPaddingPositions(positions);
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(nodeEl);

    return () => observer.disconnect();
  }, [selectedNodeId, selectedNode, isNonContainerLeaf, containerRef, zoom]);

  const handleGapDragStart = React.useCallback(
    (gapIndex: number, pointerEvent: React.PointerEvent) => {
      if (pointerEvent.button !== 0) return;
      const gapRect = gapRects.find((g) => g.index === gapIndex);
      if (!gapRect || !selectedNode || isVectorFrame) return;

      pointerEvent.stopPropagation();
      pointerEvent.preventDefault();

      const axis: "row" | "column" =
        selectedNode.style.flexDirection === "column" ? "row" : "column";
      const initialGapPair = parseGap(selectedNode.style.gap);
      const startValue = axis === "row" ? initialGapPair.row : initialGapPair.column;

      gapDragRef.current = {
        gapIndex,
        axis,
        startClientX: pointerEvent.clientX,
        startClientY: pointerEvent.clientY,
        startValue,
        initialGapPair,
        initialGap: selectedNode.style.gap,
        historyPushed: false,
        lastEmittedValue: null,
      };

      setDragState({
        isDragging: true,
        gapIndex,
        startValue,
        currentValue: startValue,
        pointerX: pointerEvent.clientX,
        pointerY: pointerEvent.clientY,
      });

      try {
        (pointerEvent.currentTarget as HTMLElement).setPointerCapture(pointerEvent.pointerId);
      } catch {
        // Ignore in synthetic test environments
      }
    },
    [gapRects, selectedNode, isVectorFrame],
  );

  const handleGapDragMove = React.useCallback(
    (e: React.PointerEvent) => {
      const session = gapDragRef.current;
      if (!session || !selectedNode || !selectedNodeId) return;
      e.stopPropagation();

      const dxScreen = e.clientX - session.startClientX;
      const dyScreen = e.clientY - session.startClientY;
      if (!session.historyPushed && Math.hypot(dxScreen, dyScreen) <= 1) {
        return;
      }

      const z = zoom > 0 ? zoom : 1;
      const deltaPixels = session.axis === "column" ? dxScreen / z : dyScreen / z;

      const increment = e.shiftKey ? 10 : 1;
      const newValue = constrainValue(
        session.startValue + Math.round(deltaPixels / increment) * increment,
        0,
      );

      if (!session.historyPushed && newValue === session.startValue) {
        setDragState((prev) => ({
          ...prev,
          currentValue: newValue,
          pointerX: e.clientX,
          pointerY: e.clientY,
        }));
        return;
      }

      // Push history strictly BEFORE the first mutation (once per drag gesture).
      if (!session.historyPushed) {
        session.historyPushed = true;
        onPushHistory("Adjusted gap");
      }

      if (session.lastEmittedValue !== newValue) {
        session.lastEmittedValue = newValue;
        const nextGap = formatGap({
          ...session.initialGapPair,
          [session.axis]: newValue,
        });
        onUpdateNodeStyle(selectedNodeId, { gap: nextGap });
      }

      setDragState((prev) => ({
        ...prev,
        currentValue: newValue,
        pointerX: e.clientX,
        pointerY: e.clientY,
      }));
    },
    [selectedNode, selectedNodeId, zoom, onPushHistory, onUpdateNodeStyle],
  );

  const handleGapDragEnd = React.useCallback((e: React.PointerEvent) => {
    const session = gapDragRef.current;
    if (!session) return;
    e.stopPropagation();

    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore in synthetic test environments
    }

    gapDragRef.current = null;
    setDragState({
      isDragging: false,
      gapIndex: null,
      startValue: 0,
      currentValue: 0,
      pointerX: 0,
      pointerY: 0,
    });
  }, []);

  const handlePaddingDragStart = React.useCallback(
    (side: PaddingSide, pointerEvent: React.PointerEvent) => {
      if (pointerEvent.button !== 0) return;
      const position = paddingPositions.find((p) => p.side === side);
      if (!position || !selectedNode || isVectorFrame) return;

      pointerEvent.stopPropagation();
      pointerEvent.preventDefault();

      const startValue = position.currentValue;
      const isShift = pointerEvent.shiftKey;
      const isOption = pointerEvent.altKey || pointerEvent.metaKey;

      paddingDragRef.current = {
        side,
        startClientX: pointerEvent.clientX,
        startClientY: pointerEvent.clientY,
        startValue,
        initialPadding: normalizePaddingObject(selectedNode.style.padding),
        historyPushed: false,
        lastEmittedKey: null,
      };

      setPaddingDragState({
        isDragging: true,
        side,
        startValue,
        currentValue: startValue,
        pointerX: pointerEvent.clientX,
        pointerY: pointerEvent.clientY,
        modifiers: { shift: isShift, option: isOption },
      });

      try {
        (pointerEvent.currentTarget as HTMLElement).setPointerCapture(pointerEvent.pointerId);
      } catch {
        // Ignore in synthetic test environments
      }
    },
    [paddingPositions, selectedNode, isVectorFrame],
  );

  const handlePaddingDragMove = React.useCallback(
    (e: React.PointerEvent) => {
      const session = paddingDragRef.current;
      if (!session || !selectedNode || !selectedNodeId) return;
      e.stopPropagation();

      const dxScreen = e.clientX - session.startClientX;
      const dyScreen = e.clientY - session.startClientY;
      if (!session.historyPushed && Math.hypot(dxScreen, dyScreen) <= 1) {
        return;
      }

      const side = session.side;
      const deltaPixels = side === "left" || side === "right" ? dxScreen : dyScreen;
      const z = zoom > 0 ? zoom : 1;

      const isShift = e.shiftKey;
      const isOption = e.altKey || e.metaKey;
      const increment = isShift ? 10 : 1;
      // Inward drag increases padding (negates deltaToPadding's outward convention).
      const rawDelta = -deltaToPadding(deltaPixels, side, z);
      const snappedDelta = Math.round(rawDelta / increment) * increment;
      const newValue = constrainValue(session.startValue + snappedDelta, 0);

      if (!session.historyPushed && newValue === session.startValue) {
        setPaddingDragState((prev) => ({
          ...prev,
          currentValue: newValue,
          pointerX: e.clientX,
          pointerY: e.clientY,
          modifiers: { shift: isShift, option: isOption },
        }));
        return;
      }

      // Push history strictly BEFORE the first mutation (once per drag gesture).
      if (!session.historyPushed) {
        session.historyPushed = true;
        onPushHistory(`Adjusted ${side} padding`);
      }

      const nextPadding = applyPaddingModifiers(
        session.initialPadding,
        side,
        newValue,
        { shift: isShift, option: isOption },
      );
      const emitKey = `${nextPadding.top ?? 0}:${nextPadding.right ?? 0}:${nextPadding.bottom ?? 0}:${nextPadding.left ?? 0}`;
      if (session.lastEmittedKey !== emitKey) {
        session.lastEmittedKey = emitKey;
        // Emit full merged padding object to avoid wiping sibling sides
        onUpdateNodeStyle(selectedNodeId, { padding: nextPadding });
      }

      setPaddingDragState((prev) => ({
        ...prev,
        currentValue: newValue,
        pointerX: e.clientX,
        pointerY: e.clientY,
        modifiers: { shift: isShift, option: isOption },
      }));
    },
    [selectedNode, selectedNodeId, zoom, onPushHistory, onUpdateNodeStyle],
  );

  const handlePaddingDragEnd = React.useCallback((e: React.PointerEvent) => {
    const session = paddingDragRef.current;
    if (!session) return;
    e.stopPropagation();

    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore in synthetic test environments
    }

    paddingDragRef.current = null;
    setPaddingDragState({
      isDragging: false,
      side: null,
      startValue: 0,
      currentValue: 0,
      pointerX: 0,
      pointerY: 0,
      modifiers: { shift: false, option: false },
    });
  }, []);

  // Handle keyboard cancel in capture phase so Escape cancels the drag without deselecting the node
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (dragState.isDragging || paddingDragState.isDragging)) {
        e.preventDefault();
        e.stopPropagation();
        if (gapDragRef.current?.historyPushed && selectedNodeId) {
          onUpdateNodeStyle(selectedNodeId, { gap: gapDragRef.current.initialGap });
        }
        if (paddingDragRef.current?.historyPushed && selectedNodeId) {
          onUpdateNodeStyle(selectedNodeId, { padding: paddingDragRef.current.initialPadding });
        }
        gapDragRef.current = null;
        paddingDragRef.current = null;
        setDragState({
          isDragging: false,
          gapIndex: null,
          startValue: 0,
          currentValue: 0,
          pointerX: 0,
          pointerY: 0,
        });
        setPaddingDragState({
          isDragging: false,
          side: null,
          startValue: 0,
          currentValue: 0,
          pointerX: 0,
          pointerY: 0,
          modifiers: { shift: false, option: false },
        });
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [dragState.isDragging, paddingDragState.isDragging, selectedNodeId, onUpdateNodeStyle]);

  // Exclude text, leaf primitives, and single-SVG transparent vector frames
  if (isNonContainerLeaf) {
    return null;
  }

  const showPaddingHandles = !!selectedNodeId && paddingPositions.length > 0;
  const showGapHandles = isLayoutContainer && gapRects.length > 0;

  // Skip during SSR and if nothing to show
  if (!isMounted || (!showPaddingHandles && !showGapHandles)) {
    return null;
  }

  const direction = selectedNode?.style.flexDirection === "column" ? "column" : "row";

  return (
    <div
      data-layout-handles-overlay="true"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: 25, // Below ResizeOverlay (30) so resize edges & gradient handles take priority
      }}
    >
      {/* Gap handles */}
      {showGapHandles &&
        gapRects.map((gapRect) => (
          <GapHandle
            key={`gap-${gapRect.index}`}
            gapRect={gapRect}
            currentValue={selectedGap}
            direction={direction}
            zoom={zoom}
            isHovered={hoveredGapIndex === gapRect.index}
            isDragging={dragState.isDragging && dragState.gapIndex === gapRect.index}
            dragValue={dragState.currentValue}
            onHover={(hovered) => setHoveredGapIndex(hovered ? gapRect.index : null)}
            onDragStart={(e) => handleGapDragStart(gapRect.index, e)}
            onDragMove={handleGapDragMove}
            onDragEnd={handleGapDragEnd}
          />
        ))}

      {/* Padding handles */}
      {showPaddingHandles &&
        paddingPositions.map((position) => (
          <PaddingHandle
            key={`padding-${position.side}`}
            position={position}
            zoom={zoom}
            isHovered={hoveredPaddingSide === position.side}
            isDragging={
              paddingDragState.isDragging &&
              paddingDragState.side === position.side
            }
            dragValue={
              paddingDragState.side === position.side
                ? paddingDragState.currentValue
                : undefined
            }
            onHover={(hovered) =>
              setHoveredPaddingSide(hovered ? position.side : null)
            }
            onDragStart={(e) => handlePaddingDragStart(position.side, e)}
            onDragMove={handlePaddingDragMove}
            onDragEnd={handlePaddingDragEnd}
          />
        ))}

      {/* Measurement labels: fixed positioning, outside pointer-capture layer */}
      {dragState.isDragging && (
        <MeasurementLabel
          value={dragState.currentValue}
          x={dragState.pointerX}
          y={dragState.pointerY}
          visible={true}
          label="Gap"
        />
      )}

      {paddingDragState.isDragging && (
        <MeasurementLabel
          value={paddingDragState.currentValue}
          x={paddingDragState.pointerX}
          y={paddingDragState.pointerY}
          visible={true}
          label={`Padding ${paddingDragState.side}`}
        />
      )}
    </div>
  );
}
