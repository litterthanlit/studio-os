"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import type { CodeItem } from "@/lib/canvas/unified-canvas-state";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";

type CanvasCodeProps = {
  item: CodeItem;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
};

export const CanvasCode = React.memo(function CanvasCode({ item, isDragging, onPointerDown }: CanvasCodeProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const zoom = useCanvasSelector((s) => (isSelected ? s.viewport.zoom : 1));
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(item.content);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    if (!editing) setDraft(item.content);
  }, [item.content, editing]);

  React.useEffect(() => {
    if (editing) textareaRef.current?.focus();
  }, [editing]);

  const commit = React.useCallback(() => {
    setEditing(false);
    if (draft === item.content) return;
    dispatch({ type: "PUSH_HISTORY", description: "Edit code" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { content: draft } as Partial<CodeItem>,
    });
  }, [dispatch, draft, item.content, item.id]);

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: item.width,
      height: item.height,
      zIndex: item.zIndex,
      boxShadow: isDragging
        ? "var(--float-shadow)"
        : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08))",
    }),
    [item.x, item.y, item.width, item.height, item.zIndex, isDragging]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      data-code-item="true"
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-[4px] border bg-[var(--card-bg)] transition-[border-color,box-shadow] duration-150",
        isSelected
          ? "border-[#4B57DB]"
          : "border-[var(--border-control)] hover:outline hover:outline-1 hover:outline-[#4B57DB]/45",
      )}
      style={wrapperStyle}
      onPointerDown={(e) => {
        if (editing) {
          e.stopPropagation();
          return;
        }
        onPointerDown?.(e, item.id, item.x, item.y);
      }}
      onClick={(e) => {
        e.stopPropagation();
        dispatch({
          type: "SELECT_ITEM",
          itemId: item.id,
          addToSelection: e.shiftKey,
        });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(item.content);
        setEditing(true);
      }}
    >
      {isSelected && <SelectionOutlineOverlay color="#4B57DB" zoom={zoom} offsetPx={-0.5} />}
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--inspector-surface)] px-2.5">
        <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">{item.name}</span>
        <span className="mono-kicker ml-2 shrink-0">{item.language}</span>
      </div>
      {editing ? (
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraft(item.content);
              setEditing(false);
            }
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
          spellCheck={false}
          className="min-h-0 flex-1 resize-none bg-[var(--card-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] outline-none"
        />
      ) : (
        <pre className="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap break-words bg-[var(--card-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
          {item.content || (
            <span className="text-[var(--text-placeholder)]">Double-click to edit</span>
          )}
        </pre>
      )}
    </div>
  );
});
