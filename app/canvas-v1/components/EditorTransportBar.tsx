"use client";

/**
 * EditorTransportBar — quiet floating bottom dock for canvas tools and Direction (K).
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import {
  IconArtboardFrame,
  IconCommentBubble,
  IconCursorArrow,
  IconHandPalm,
  IconInspectCode,
  IconPrompt,
  IconRuler,
  IconSketchBrush,
  IconTextSerif,
  IconVectorPen,
  type EditorIconProps,
} from "./EditorIcons";

type CanvasToolDef = {
  id: string;
  label: string;
  shortcut: string;
  title?: string;
  icon: React.ComponentType<EditorIconProps>;
  strokeWidth: number;
};

const CANVAS_TOOLS: CanvasToolDef[] = [
  { id: "select", label: "Select", shortcut: "V", icon: IconCursorArrow, strokeWidth: 1.0 },
  { id: "hand", label: "Hand", shortcut: "H", icon: IconHandPalm, strokeWidth: 1.0 },
  { id: "frame", label: "Frame", shortcut: "F", icon: IconArtboardFrame, strokeWidth: 1.0 },
  { id: "text", label: "Text", shortcut: "T", icon: IconTextSerif, strokeWidth: 1.0 },
  { id: "pen", label: "Pen", shortcut: "P", icon: IconVectorPen, strokeWidth: 1.0 },
  {
    id: "sketch",
    label: "Sketch",
    shortcut: "B",
    title: "Sketch & Redline (B · E eraser)",
    icon: IconSketchBrush,
    strokeWidth: 1.0,
  },
  {
    id: "ruler",
    label: "Ruler",
    shortcut: "R",
    title: "Ruler & Measure (R · ⇧R edge rulers)",
    icon: IconRuler,
    strokeWidth: 1.0,
  },
  { id: "comment", label: "Comment", shortcut: "C", icon: IconCommentBubble, strokeWidth: 1.0 },
];

type EditorTransportBarProps = {
  activeTool: string;
  onToolChange: (tool: string) => void;
  inspectMode?: boolean;
  onToggleInspect?: () => void;
  promptOpen: boolean;
  onTogglePrompt: () => void;
  unresolvedCommentCount?: number;
  pendingDirectionCount?: number;
};

export function EditorTransportBar({
  activeTool,
  onToolChange,
  inspectMode = false,
  onToggleInspect,
  promptOpen,
  onTogglePrompt,
  unresolvedCommentCount = 0,
  pendingDirectionCount = 0,
}: EditorTransportBarProps) {
  const dockBadgeCount = pendingDirectionCount > 0 ? pendingDirectionCount : unresolvedCommentCount;
  const dockBadgeTitle = [
    pendingDirectionCount > 0
      ? `${pendingDirectionCount} queued agent direction${pendingDirectionCount === 1 ? "" : "s"}`
      : null,
    unresolvedCommentCount > 0
      ? `${unresolvedCommentCount} open canvas comment${unresolvedCommentCount === 1 ? "" : "s"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="absolute bottom-3 left-1/2 z-30 flex h-[50px] -translate-x-1/2 items-center rounded-[12px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-1.5"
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
              title={tool.title ?? `${tool.label} (${tool.shortcut})`}
              onClick={() => onToolChange(tool.id)}
              className={cn(
                "flex size-[38px] cursor-pointer items-center justify-center rounded-[7px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                isActive
                  ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                  : "text-[var(--text-primary)]/85 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <Icon size={21} strokeWidth={tool.strokeWidth} />
            </button>
          );
        })}
      </div>

      <div className="-my-1.5 w-px shrink-0 self-stretch bg-[var(--dock-border)]" aria-hidden="true" />

      {/* Right compartment: Inspect / Dev Mode + Direction / Prompt Drawer toggle (K) */}
      <div className="flex items-center gap-1.5 pl-1.5">
        {onToggleInspect && (
          <button
            type="button"
            aria-pressed={inspectMode}
            aria-label="Inspect (⇧D)"
            title="Inspect / Dev Mode (⇧D)"
            onClick={onToggleInspect}
            className={cn(
              "flex size-[38px] cursor-pointer items-center justify-center rounded-[7px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
              inspectMode
                ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                : "bg-[var(--dock-well-bg)] text-[var(--text-primary)]/90 hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            <IconInspectCode size={20} strokeWidth={1.05} />
          </button>
        )}

        <button
          type="button"
          aria-pressed={promptOpen}
          aria-label="Direction (K)"
          title="Toggle Direction & Taste Prompt (K)"
          onClick={onTogglePrompt}
          className={cn(
            "flex h-[38px] cursor-pointer items-center gap-2 rounded-[7px] px-3 text-[12.5px] font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
            promptOpen
              ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
              : "bg-[var(--dock-well-bg)] text-[var(--text-primary)]/90 hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
          )}
        >
          <IconPrompt size={18} strokeWidth={1.05} className="shrink-0" />
          <span>Direction</span>
          {dockBadgeCount > 0 && (
            <span
              data-testid="direction-dock-badge"
              className={cn(
                "rounded-full px-1.5 py-[1px] font-mono text-[10px] leading-none tabular-nums",
                promptOpen
                  ? "bg-white/20 text-white"
                  : pendingDirectionCount > 0
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
              )}
              title={dockBadgeTitle}
            >
              {dockBadgeCount}
            </span>
          )}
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
