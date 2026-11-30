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

/** One size and one stroke for every dock glyph. 1.15 on the 14-unit grid renders at about 1.5px at 18px, the Frame's weight. */
const DOCK_ICON_SIZE = 18;
const DOCK_ICON_STROKE = 1.15;

function DockIcon({ icon: Icon, className }: { icon: React.ComponentType<EditorIconProps>; className?: string }) {
  return <Icon size={DOCK_ICON_SIZE} strokeWidth={DOCK_ICON_STROKE} className={cn("shrink-0", className)} />;
}

/**
 * Shared cell style: 36px, 4px radius. On = accent-light tint with an accent glyph (about 1.3:1 against the dock in
 * both themes, where accent-subtle was 1.15:1). The focus ring uses --accent-text, which is the accent in light
 * (5.7:1 on the white dock) and the lighter #ACB5FF in dark (7.9:1; the plain accent is only 2.7:1 there).
 */
function dockCellClass(active: boolean) {
  return cn(
    "flex h-9 cursor-pointer items-center justify-center rounded-[4px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-[var(--accent-text)]",
    active
      ? "bg-[var(--accent-light)] text-[var(--accent-text)]"
      : "text-[var(--text-primary)]/85 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
  );
}

function DockDivider() {
  return <div className="mx-1 h-5 w-px shrink-0 bg-[var(--dock-border)]" aria-hidden="true" />;
}

type CanvasToolDef = {
  id: string;
  label: string;
  shortcut: string;
  title?: string;
  icon: React.ComponentType<EditorIconProps>;
};

/** Navigate | Create | Annotate. Inspect closes the Annotate group; Direction follows. */
const TOOL_GROUPS: CanvasToolDef[][] = [
  [
    { id: "select", label: "Select", shortcut: "V", icon: IconCursorArrow },
    { id: "hand", label: "Hand", shortcut: "H", icon: IconHandPalm },
  ],
  [
    { id: "frame", label: "Frame", shortcut: "F", icon: IconArtboardFrame },
    { id: "text", label: "Text", shortcut: "T", icon: IconTextSerif },
    { id: "pen", label: "Pen", shortcut: "P", icon: IconVectorPen },
    {
      id: "sketch",
      label: "Sketch",
      shortcut: "B",
      title: "Sketch & Redline (B · E eraser)",
      icon: IconSketchBrush,
    },
  ],
  [
    {
      id: "ruler",
      label: "Ruler",
      shortcut: "R",
      title: "Ruler & Measure (R · ⇧R edge rulers)",
      icon: IconRuler,
    },
    { id: "comment", label: "Comment", shortcut: "C", icon: IconCommentBubble },
  ],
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
  const renderTool = (tool: CanvasToolDef) => {
    const isActive = activeTool === tool.id;
    return (
      <button
        key={tool.id}
        type="button"
        aria-pressed={isActive}
        aria-label={`${tool.label} (${tool.shortcut})`}
        title={tool.title ?? `${tool.label} (${tool.shortcut})`}
        onClick={() => onToolChange(tool.id)}
        className={cn(dockCellClass(isActive), "w-9")}
      >
        <DockIcon icon={tool.icon} />
      </button>
    );
  };

  return (
    <div
      className="absolute bottom-3 left-1/2 z-30 flex h-11 -translate-x-1/2 items-center gap-0.5 rounded-[6px] border border-[var(--dock-border)] bg-[var(--dock-bg)] px-1"
      style={{ boxShadow: "var(--dock-shadow)" }}
      role="toolbar"
      aria-label="Canvas tools"
    >
      {/* Navigate | Create */}
      {TOOL_GROUPS.slice(0, 2).map((group, index) => (
        <React.Fragment key={index}>
          {group.map(renderTool)}
          <DockDivider />
        </React.Fragment>
      ))}

      {/* Annotate: Ruler, Comment, Inspect / Dev Mode */}
      {TOOL_GROUPS[2].map(renderTool)}
      {onToggleInspect && (
        <button
          type="button"
          aria-pressed={inspectMode}
          aria-label="Inspect (⇧D)"
          title="Inspect / Dev Mode (⇧D)"
          onClick={onToggleInspect}
          className={cn(dockCellClass(inspectMode), "w-9")}
        >
          <DockIcon icon={IconInspectCode} />
        </button>
      )}

      <DockDivider />

      {/* Direction / Prompt Drawer toggle (K) */}
      <button
        type="button"
        aria-pressed={promptOpen}
        aria-label="Direction (K)"
        title="Toggle Direction & Taste Prompt (K)"
        onClick={onTogglePrompt}
        className={cn(dockCellClass(promptOpen), "gap-2 pl-2.5 pr-3 text-[12.5px] font-medium")}
      >
        <DockIcon icon={IconPrompt} />
        <span className={promptOpen ? "text-[var(--text-primary)]" : undefined}>Direction</span>
        {dockBadgeCount > 0 && (
          <span
            data-testid="direction-dock-badge"
            className={cn(
              "rounded-[2px] px-1 py-[2px] font-mono text-[10px] leading-none tabular-nums",
              // Solid accent while queued or while the cell's own tint would swallow a tinted badge.
              pendingDirectionCount > 0 || promptOpen
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
            )}
            title={dockBadgeTitle}
          >
            {dockBadgeCount}
          </span>
        )}
      </button>
    </div>
  );
}
