"use client";

import * as React from "react";
import { ArrowRight, EyeOff, Trash2 } from "lucide-react";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import type { CanvasItem, SketchItem } from "@/lib/canvas/unified-canvas-state";
import {
  SKETCH_HIGHLIGHTER_OPACITY,
  buildSmoothSketchPathD,
  isValidSketchTarget,
  resolveSketchWorldRect,
  type SketchStroke,
} from "@/lib/canvas/sketch-path";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";

type CanvasSketchProps = {
  item: SketchItem;
  allItems: readonly CanvasItem[];
  activeTool: string;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
  onOpenBrainstorm?: (sketchId: string) => void;
};

type DerivedStroke = {
  stroke: SketchStroke;
  d: string;
};

const HOVER_LEAVE_GRACE_MS = 180;

/**
 * Renders a freehand `SketchItem` on the unified canvas at its resolved world rect.
 *
 * - Highlighter strokes render FIRST inside a single `<g opacity={SKETCH_HIGHLIGHTER_OPACITY}>`
 *   so overlapping passes never darken into muddy bands.
 * - Ink strokes (`pen`, `marker`) render on top at full opacity.
 * - While `activeTool === "sketch"`, pointer events are disabled so `CanvasSketchOverlay`
 *   owns all draw/erase gestures cleanly.
 * - In Select mode, stroke hit-paths and the counter-scaled top-left header pill
 *   handle selection and drag-to-move without blocking clicks through empty gaps over
 *   underlying artboards.
 */
export const CanvasSketch = React.memo(function CanvasSketch({
  item,
  allItems,
  activeTool,
  isDragging,
  onPointerDown,
  onOpenBrainstorm,
}: CanvasSketchProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const [isHovered, setIsHovered] = React.useState(false);
  const zoom = useCanvasSelector((s) => (isSelected || isHovered ? s.viewport.zoom : 1));
  const hoverLeaveTimerRef = React.useRef<number | null>(null);

  const clearHoverLeaveTimer = React.useCallback(() => {
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => clearHoverLeaveTimer();
  }, [clearHoverLeaveTimer]);

  const handleHoverEnter = React.useCallback(() => {
    if (activeTool === "sketch") return;
    clearHoverLeaveTimer();
    setIsHovered(true);
  }, [activeTool, clearHoverLeaveTimer]);

  const handleHoverLeave = React.useCallback(() => {
    clearHoverLeaveTimer();
    hoverLeaveTimerRef.current = window.setTimeout(() => {
      hoverLeaveTimerRef.current = null;
      setIsHovered(false);
    }, HOVER_LEAVE_GRACE_MS);
  }, [clearHoverLeaveTimer]);

  const { highlighterStrokes, inkStrokes } = React.useMemo(() => {
    const highlighters: DerivedStroke[] = [];
    const inks: DerivedStroke[] = [];
    for (const stroke of item.strokes) {
      const d = buildSmoothSketchPathD(stroke.points);
      if (!d) continue;
      if (stroke.style === "highlighter") {
        highlighters.push({ stroke, d });
      } else {
        inks.push({ stroke, d });
      }
    }
    return { highlighterStrokes: highlighters, inkStrokes: inks };
  }, [item.strokes]);

  const targetItem = React.useMemo(
    () =>
      item.targetItemId
        ? allItems.find(
            (candidate) =>
              candidate.id === item.targetItemId &&
              candidate.id !== item.id &&
              isValidSketchTarget(candidate),
          ) ?? null
        : null,
    [allItems, item.id, item.targetItemId],
  );

  if (item.visible === false) {
    return null;
  }

  const worldRect = resolveSketchWorldRect(item, allItems);
  const effectiveZIndex = targetItem
    ? Math.max(item.zIndex, targetItem.zIndex + 1)
    : item.zIndex;
  const inSketchMode = activeTool === "sketch";
  const showChrome = !inSketchMode && (isSelected || isHovered);
  const invZoom = 1 / Math.max(zoom, 0.25);

  const handleSelectClick = (e: React.MouseEvent) => {
    if (inSketchMode) return;
    e.stopPropagation();
    dispatch({
      type: "SELECT_ITEM",
      itemId: item.id,
      addToSelection: e.shiftKey,
    });
  };

  const handleStartDrag = (e: React.PointerEvent) => {
    if (inSketchMode) return;
    onPointerDown?.(e, item.id, item.x, item.y);
  };

  const handleHide = (e: React.MouseEvent) => {
    e.stopPropagation();
    dispatch({ type: "PUSH_HISTORY", description: "Hid sketch" });
    dispatch({
      type: "UPDATE_SKETCH",
      sketchId: item.id,
      patch: { visible: false },
    });
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    dispatch({ type: "PUSH_HISTORY", description: "Deleted sketch" });
    dispatch({
      type: "CLEAR_SKETCH",
      sketchId: item.id,
    });
  };

  return (
    <div
      data-canvas-item-id={item.id}
      data-sketch-item="true"
      data-sketch-attached={worldRect.attached ? "true" : "false"}
      className="absolute select-none"
      style={{
        left: worldRect.x,
        top: worldRect.y,
        width: worldRect.width,
        height: worldRect.height,
        zIndex: effectiveZIndex,
        pointerEvents: "none",
        opacity: isDragging ? 0.92 : 1,
      }}
    >
      {isSelected && !inSketchMode && (
        <SelectionOutlineOverlay color="#4B57DB" zoom={zoom} offsetPx={2} />
      )}

      {/* Counter-scaled top-left header pill on hover or selection */}
      {showChrome && (
        <div
          data-sketch-header-pill="true"
          className="absolute left-0 bottom-full flex items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] px-1.5 py-0.5 text-[11px] leading-none text-[var(--text-primary)]"
          style={{
            transform: `scale(${invZoom})`,
            transformOrigin: "bottom left",
            marginBottom: 4 * invZoom,
            boxShadow: "var(--shadow-xs)",
            pointerEvents: "auto",
            zIndex: 30,
          }}
          onPointerEnter={handleHoverEnter}
          onPointerLeave={handleHoverLeave}
          onPointerDown={handleStartDrag}
          onClick={handleSelectClick}
        >
          {worldRect.attached && (
            <span
              className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
              title="Attached to target item"
            />
          )}
          <span className="max-w-[160px] cursor-grab truncate font-medium active:cursor-grabbing">
            {item.name}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {item.strokes.length}
          </span>
          {onOpenBrainstorm && (
            <button
              type="button"
              aria-label={`Brainstorm with ${item.name}`}
              title="Attach sketch and open Brainstorm"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onOpenBrainstorm(item.id);
              }}
              className="ml-0.5 inline-flex h-4 cursor-pointer items-center gap-0.5 rounded-[2px] px-1 text-[10px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-subtle)]"
            >
              <span>Brainstorm</span>
              <ArrowRight size={10} strokeWidth={1.6} />
            </button>
          )}
          <button
            type="button"
            aria-label={`Hide ${item.name}`}
            title="Hide sketch"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleHide}
            className="ml-0.5 flex size-4 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <EyeOff size={11} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            aria-label={`Delete ${item.name}`}
            title="Delete sketch"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleDelete}
            className="flex size-4 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--destructive)]/10 hover:text-[var(--destructive)]"
          >
            <Trash2 size={11} strokeWidth={1.5} />
          </button>
        </div>
      )}

      <svg
        width={worldRect.width}
        height={worldRect.height}
        viewBox={`0 0 ${worldRect.width} ${worldRect.height}`}
        className="block h-full w-full overflow-visible"
        style={{ pointerEvents: "none" }}
      >
        {/* Highlighter strokes grouped under ONE opacity container so overlaps stay uniform */}
        {highlighterStrokes.length > 0 && (
          <g opacity={SKETCH_HIGHLIGHTER_OPACITY}>
            {highlighterStrokes.map(({ stroke, d }) => (
              <path
                key={stroke.id}
                d={d}
                fill="none"
                stroke={stroke.color}
                strokeWidth={stroke.strokeWidth}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </g>
        )}

        {/* Ink strokes (pen / marker) rendered crisp on top at full opacity */}
        {inkStrokes.map(({ stroke, d }) => (
          <path
            key={stroke.id}
            d={d}
            fill="none"
            stroke={stroke.color}
            strokeWidth={stroke.strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {/* Transparent stroke hit targets for Select/drag without blocking clicks in gaps */}
        {!inSketchMode &&
          [...highlighterStrokes, ...inkStrokes].map(({ stroke, d }) => (
            <path
              key={`hit-${stroke.id}`}
              d={d}
              fill="none"
              stroke="transparent"
              strokeWidth={Math.max(stroke.strokeWidth + 12, 16)}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ pointerEvents: "stroke", cursor: isDragging ? "grabbing" : "grab" }}
              onPointerEnter={handleHoverEnter}
              onPointerLeave={handleHoverLeave}
              onPointerDown={handleStartDrag}
              onClick={handleSelectClick}
            />
          ))}
      </svg>
    </div>
  );
});
