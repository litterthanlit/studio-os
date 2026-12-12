"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import type { NoteItem } from "@/lib/canvas/unified-canvas-state";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";

type CanvasNoteProps = {
  item: NoteItem;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
};

const DEFAULT_NOTE_PAPER = "#FAF3D8";

function isDarkHex(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 135;
}

export const CanvasNote = React.memo(function CanvasNote({ item, isDragging, onPointerDown }: CanvasNoteProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const zoom = useCanvasSelector((s) => (isSelected ? s.viewport.zoom : 1));
  const paperColor = item.color || DEFAULT_NOTE_PAPER;
  const darkSurface = isDarkHex(paperColor);

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: item.width,
      height: item.height,
      zIndex: item.zIndex,
      backgroundColor: paperColor,
      color: darkSurface ? "#F4F4F5" : "#1F1D1A",
      boxShadow: isDragging
        ? "var(--float-shadow)"
        : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08))",
    }),
    [item.x, item.y, item.width, item.height, item.zIndex, paperColor, darkSurface, isDragging]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      className={cn(
        "absolute cursor-pointer overflow-hidden rounded-[4px] border p-3 text-[12.5px] leading-[1.55] transition-[border-color,box-shadow] duration-150",
        isSelected
          ? "border-[#4B57DB]"
          : darkSurface
            ? "border-white/15 hover:outline hover:outline-1 hover:outline-[#4B57DB]/45"
            : "border-black/10 hover:outline hover:outline-1 hover:outline-[#4B57DB]/45"
      )}
      style={wrapperStyle}
      onPointerDown={(e) => onPointerDown?.(e, item.id, item.x, item.y)}
      onClick={(e) => {
        e.stopPropagation();
        dispatch({
          type: "SELECT_ITEM",
          itemId: item.id,
          addToSelection: e.shiftKey,
        });
      }}
    >
      {isSelected && <SelectionOutlineOverlay color="#4B57DB" zoom={zoom} offsetPx={-0.5} />}
      {item.text}
    </div>
  );
});
