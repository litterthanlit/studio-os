"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

type SectionActionRailProps = {
  canMoveUp: boolean;
  canMoveDown: boolean;
  dragging?: boolean;
  onDragPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onAddBelow: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onAI: () => void;
};

const btnCls =
  "flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50";

export function SectionActionRail({
  canMoveUp,
  canMoveDown,
  dragging = false,
  onDragPointerDown,
  onAddBelow,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onDelete,
  onAI,
}: SectionActionRailProps) {
  const stop = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      className="absolute left-3 top-3 z-30 flex items-center gap-0.5 rounded-[6px] border border-[var(--border-control)] bg-[var(--topbar-bg)] p-1"
      style={{ boxShadow: "var(--float-shadow)" }}
      onMouseDown={stop}
      onClick={stop}
    >
      <button
        type="button"
        aria-label="Drag to reorder section"
        title="Drag to reorder section"
        className={cn(
          btnCls,
          dragging ? "cursor-grabbing" : "cursor-grab",
          "text-[var(--text-muted)]"
        )}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDragPointerDown(event);
        }}
      >
        <GripVertical size={13} strokeWidth={1.5} />
      </button>
      <button type="button" aria-label="Add section below" title="Add section below" className={btnCls} onClick={onAddBelow}>
        <Plus size={13} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        aria-label="Move section up"
        title="Move section up"
        className={cn(
          btnCls,
          !canMoveUp &&
            "cursor-not-allowed opacity-35 hover:bg-transparent hover:text-[var(--text-secondary)]"
        )}
        onClick={onMoveUp}
        disabled={!canMoveUp}
      >
        <ChevronUp size={13} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        aria-label="Move section down"
        title="Move section down"
        className={cn(
          btnCls,
          !canMoveDown &&
            "cursor-not-allowed opacity-35 hover:bg-transparent hover:text-[var(--text-secondary)]"
        )}
        onClick={onMoveDown}
        disabled={!canMoveDown}
      >
        <ChevronDown size={13} strokeWidth={1.5} />
      </button>
      <button type="button" aria-label="Duplicate section" title="Duplicate section" className={btnCls} onClick={onDuplicate}>
        <Copy size={13} strokeWidth={1.5} />
      </button>
      <button type="button" aria-label="Edit section with AI" title="Edit section with AI" className={btnCls} onClick={onAI}>
        <Sparkles size={13} strokeWidth={1.5} />
      </button>
      <div className="mx-0.5 h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
      <button
        type="button"
        aria-label="Delete section"
        title="Delete section"
        className={cn(btnCls, "text-red-500 hover:bg-red-500/10 hover:text-red-500")}
        onClick={onDelete}
      >
        <Trash2 size={13} strokeWidth={1.5} />
      </button>
    </div>
  );
}
