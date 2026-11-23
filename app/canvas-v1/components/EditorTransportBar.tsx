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
      className="absolute bottom-3.5 left-1/2 z-30 flex h-9 -translate-x-1/2 items-center gap-0.5 rounded-[6px] border border-[var(--border-control)] bg-[var(--topbar-bg)] px-1.5"
      style={{ boxShadow: "var(--float-shadow)" }}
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
                "flex size-[26px] cursor-pointer items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
                isActive
                  ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <Icon size={13.5} strokeWidth={1.65} />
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
            "flex size-[26px] items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
            canUndo
              ? "cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              : "cursor-not-allowed text-[var(--text-muted)] opacity-40"
          )}
        >
          <Undo2 size={13} strokeWidth={1.7} />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (⌘⇧Z)"
          aria-label="Redo (⌘⇧Z)"
          className={cn(
            "flex size-[26px] items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
            canRedo
              ? "cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              : "cursor-not-allowed text-[var(--text-muted)] opacity-40"
          )}
        >
          <Redo2 size={13} strokeWidth={1.7} />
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
          "flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
          promptOpen
            ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        )}
      >
        <Sparkles size={12.5} strokeWidth={1.6} className="shrink-0" />
        <span>Direction</span>
        <kbd className="rounded-[2px] bg-[var(--inspector-control-bg)] px-1 font-mono text-[9.5px] text-[var(--text-muted)]">
          K
        </kbd>
      </button>
    </div>
  );
}
