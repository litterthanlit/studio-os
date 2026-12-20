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
 * Shared cell style: 36px tall, 6px radius. The active tool is filled with the editor ink (black in
 * light, near-white in dark). At rest the glyph uses the secondary text color; the global editor focus
 * ring draws the 2px soft accent ring.
 */
function dockCellClass(active: boolean) {
  return cn(
    "flex h-9 cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-100 max-[540px]:min-w-0 max-[540px]:flex-1",
    active
      ? "bg-[var(--ed-ink)] text-[var(--ed-ink-text)]"
      : "text-[var(--ed-text-secondary)] hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)]"
  );
}

function DockDivider() {
  return <div className="mx-0.5 hidden h-5 w-0 shrink-0 min-[540px]:block" aria-hidden="true" />;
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
      className="absolute bottom-3 left-1/2 z-30 flex h-12 -translate-x-1/2 items-center gap-0.5 rounded-[10px] bg-[var(--ed-panel)] px-1.5 shadow-[var(--ed-shadow-panel)] max-[540px]:w-[calc(100%-16px)] max-[540px]:max-w-[420px] max-[540px]:gap-0 max-[540px]:px-1"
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
        className={cn(dockCellClass(promptOpen), "relative gap-2 text-[13px] font-medium min-[540px]:pl-2.5 min-[540px]:pr-3")}
      >
        <DockIcon icon={IconPrompt} />
        <span className="hidden min-[540px]:inline">Direction</span>
        {dockBadgeCount > 0 && (
          <span
            data-testid="direction-dock-badge"
            className={cn(
              "rounded-[4px] px-1.5 py-[3px] text-[12px] leading-none tabular-nums max-[540px]:absolute max-[540px]:-top-3 max-[540px]:right-0",
              pendingDirectionCount > 0 || promptOpen
                ? "bg-[var(--ed-panel)] text-[var(--ed-text)] shadow-[var(--ed-shadow-row)]"
                : "bg-[var(--ed-group)] text-[var(--ed-text)]"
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
