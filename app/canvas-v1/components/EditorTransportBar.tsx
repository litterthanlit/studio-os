"use client";

/**
 * EditorTransportBar — quiet floating bottom dock for canvas tools, undo/redo, and Direction (K).
 */

import * as React from "react";
import {
  MousePointer2,
  Hand,
  Frame,
  Type,
  Undo2,
  Redo2,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";

type CanvasToolDef = {
  id: string;
  label: string;
  shortcut: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
};

const CANVAS_TOOLS: CanvasToolDef[] = [
  { id: "select", label: "Select", shortcut: "V", icon: MousePointer2 },
  { id: "hand", label: "Hand", shortcut: "H", icon: Hand },
  { id: "frame", label: "Frame", shortcut: "F", icon: Frame },
  { id: "text", label: "Text", shortcut: "T", icon: Type },
];

type EditorTransportBarProps = {
  activeTool: string;
  onToolChange: (tool: string) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  promptOpen: boolean;
  onTogglePrompt: () => void;
};

export function EditorTransportBar({
  activeTool,
  onToolChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  promptOpen,
  onTogglePrompt,
}: EditorTransportBarProps) {
  return (
    <div
      className="absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 py-1 shadow-sm"
      role="toolbar"
      aria-label="Canvas tools"
    >
      {/* Core canvas tools */}
      <div className="flex flex-row items-center gap-0.5">
        {CANVAS_TOOLS.map((tool) => {
          const Icon = tool.icon;
          const isActive = activeTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              aria-pressed={isActive}
              aria-label={`${tool.label} (${tool.shortcut})`}
              title={`${tool.label} (${tool.shortcut})`}
              onClick={() => onToolChange(tool.id)}
              className={cn(
                "flex size-7 cursor-pointer items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40",
                isActive
                  ? "bg-[var(--accent-subtle)] text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <Icon size={16} strokeWidth={1.5} />
            </button>
          );
        })}
      </div>

      <div className="mx-1 h-4 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />

      {/* Undo / Redo */}
      <div className="flex flex-row items-center gap-0.5">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (⌘Z)"
          aria-label="Undo (⌘Z)"
          className={cn(
            "flex size-7 items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40",
            canUndo
              ? "cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              : "cursor-not-allowed text-[var(--text-muted)] opacity-45"
          )}
        >
          <Undo2 size={16} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (⌘⇧Z)"
          aria-label="Redo (⌘⇧Z)"
          className={cn(
            "flex size-7 items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40",
            canRedo
              ? "cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              : "cursor-not-allowed text-[var(--text-muted)] opacity-45"
          )}
        >
          <Redo2 size={16} strokeWidth={1.5} />
        </button>
      </div>

      <div className="mx-1 h-4 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />

      {/* Direction / Prompt Drawer toggle (K) */}
      <button
        type="button"
        aria-pressed={promptOpen}
        aria-label="Direction (K)"
        title="Toggle Direction & Taste Prompt (K)"
        onClick={onTogglePrompt}
        className={cn(
          "flex h-7 cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40",
          promptOpen
            ? "bg-[#EDF1FE] text-[#4B57DB] dark:bg-[#4B57DB]/20 dark:text-[#A8B4FC]"
            : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        )}
      >
        <Sparkles size={14} strokeWidth={1.5} className="shrink-0" />
        <span>Direction</span>
        <kbd className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--surface)] px-1 font-mono text-[9px] text-[var(--text-muted)]">
          K
        </kbd>
      </button>
    </div>
  );
}
