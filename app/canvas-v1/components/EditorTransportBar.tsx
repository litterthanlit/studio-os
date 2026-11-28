"use client";

/**
 * EditorTransportBar — quiet floating bottom dock for canvas tools and Direction (K).
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import {
  IconArtboardFrame,
  IconCursorArrow,
  IconHandPalm,
  IconPrompt,
  IconTextSerif,
  type EditorIconProps,
} from "./EditorIcons";

type CanvasToolDef = {
  id: string;
  label: string;
  shortcut: string;
  icon: React.ComponentType<EditorIconProps>;
  strokeWidth: number;
};

const CANVAS_TOOLS: CanvasToolDef[] = [
  { id: "select", label: "Select", shortcut: "V", icon: IconCursorArrow, strokeWidth: 1.15 },
  { id: "hand", label: "Hand", shortcut: "H", icon: IconHandPalm, strokeWidth: 1.15 },
  { id: "frame", label: "Frame", shortcut: "F", icon: IconArtboardFrame, strokeWidth: 1.15 },
  { id: "text", label: "Text", shortcut: "T", icon: IconTextSerif, strokeWidth: 1.15 },
];

type EditorTransportBarProps = {
  activeTool: string;
  onToolChange: (tool: string) => void;
  promptOpen: boolean;
  onTogglePrompt: () => void;
};

export function EditorTransportBar({
  activeTool,
  onToolChange,
  promptOpen,
  onTogglePrompt,
}: EditorTransportBarProps) {
  return (
    <div
      className="absolute bottom-3 left-1/2 z-30 flex h-12 -translate-x-1/2 items-center rounded-[12px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-1.5"
      style={{ boxShadow: "var(--dock-shadow)" }}
      role="toolbar"
      aria-label="Canvas tools"
    >
      {/* Core canvas tools */}
      <div className="flex flex-row items-center gap-1 pr-1.5">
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
                "flex size-9 cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                isActive
                  ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                  : "text-[var(--text-primary)]/85 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <Icon size={18} strokeWidth={tool.strokeWidth} />
            </button>
          );
        })}
      </div>

      <div className="-my-1.5 w-px shrink-0 self-stretch bg-[var(--dock-border)]" aria-hidden="true" />

      {/* Direction / Prompt Drawer toggle (K) */}
      <div className="pl-1.5">
        <button
          type="button"
          aria-pressed={promptOpen}
          aria-label="Direction (K)"
          title="Toggle Direction & Taste Prompt (K)"
          onClick={onTogglePrompt}
          className={cn(
            "flex h-9 cursor-pointer items-center gap-2 rounded-[6px] px-3 text-[12.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
            promptOpen
              ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
              : "bg-[var(--dock-well-bg)] text-[var(--text-primary)]/90 hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
          )}
        >
          <IconPrompt size={16} strokeWidth={1.15} className="shrink-0" />
          <span>Direction</span>
          <kbd
            className={cn(
              "rounded-[3px] border px-1.5 py-[2px] font-mono text-[10.5px] leading-none",
              promptOpen
                ? "border-white/25 bg-white/15 text-white"
                : "border-[var(--border-subtle)] bg-[var(--dock-bg)] text-[var(--text-secondary)]"
            )}
          >
            K
          </kbd>
        </button>
      </div>
    </div>
  );
}
