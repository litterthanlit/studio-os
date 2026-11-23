"use client";

import * as React from "react";
import Link from "next/link";
import {
  PanelLeft,
  PanelRight,
  Sun,
  Moon,
  Monitor,
  Plus,
  Share2,
  Download,
  Plug,
  HelpCircle,
} from "lucide-react";
import type { EditorThemePreference } from "@/lib/editor-theme-preference";
import type { AgentPresenceSelection } from "@/lib/canvas/canvas-context";
import { getProjectById } from "@/lib/project-store";
import { cn } from "@/lib/utils";

function LogoMark({ size = 20 }: { size?: number }) {
  const h = Math.round(size / 1.53);
  return (
    <svg
      width={size}
      height={h}
      viewBox="0 0 127 83"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
      overflow="visible"
    >
      <g transform="translate(4.075 2)">
        <rect x="0" y="66" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="49" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="32" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="15" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="0" width="57" height="11" rx="2" fill="rgba(75, 87, 219, 0.67)" />
      </g>
      <g transform="translate(7.811 0)">
        <rect x="0" y="65" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="48" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="31" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="14" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="0" width="57" height="11" rx="2" fill="rgba(36, 48, 173, 0.3)" />
      </g>
      <g transform="translate(0 4)">
        <rect x="0" y="66" width="119.189" height="13" rx="2" fill="rgb(75, 87, 219)" />
        <rect x="0" y="49" width="119.189" height="13" rx="2" fill="rgb(75, 87, 219)" />
        <rect x="0" y="32" width="119.189" height="13" rx="2" fill="rgb(75, 87, 219)" />
        <rect x="0" y="15" width="119.189" height="13" rx="2" fill="rgb(75, 87, 219)" />
        <rect x="0" y="0" width="57" height="11" rx="2" fill="rgb(75, 87, 219)" />
      </g>
    </svg>
  );
}

type MiniRailProps = {
  projectId?: string;
  layersVisible: boolean;
  onToggleLayers: () => void;
  inspectorVisible: boolean;
  onToggleInspector: () => void;
  componentGalleryVisible?: boolean;
  onToggleComponentGallery?: () => void;
  zoom: number;
  onResetZoom: () => void;
  agentPresence?: AgentPresenceSelection | null;
  onOpenAgentTab: () => void;
  onOpenShare: () => void;
  onOpenExport: () => void;
  editorThemePreference?: EditorThemePreference;
  onCycleEditorTheme?: () => void;
  onOpenShortcuts?: () => void;
};

function RailButton({
  active,
  onClick,
  title,
  className,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cn(
        "flex size-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-none transition-colors duration-120 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
        active
          ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
          : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
        className
      )}
    >
      {children}
    </button>
  );
}

export function MiniRail({
  projectId,
  layersVisible,
  onToggleLayers,
  inspectorVisible,
  onToggleInspector,
  componentGalleryVisible = false,
  onToggleComponentGallery,
  zoom,
  onResetZoom,
  agentPresence = null,
  onOpenAgentTab,
  onOpenShare,
  onOpenExport,
  editorThemePreference = "system",
  onCycleEditorTheme,
  onOpenShortcuts,
}: MiniRailProps) {
  const ThemeIcon =
    editorThemePreference === "light"
      ? Sun
      : editorThemePreference === "dark"
        ? Moon
        : Monitor;

  const [projectName, setProjectName] = React.useState("Untitled");

  React.useEffect(() => {
    setProjectName(projectId ? getProjectById(projectId)?.name ?? "Untitled" : "Untitled");
  }, [projectId]);

  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const agentLabel = agentPresence?.actorLabel?.trim() || "Agent active";

  return (
    <header className="z-30 flex h-10 w-full min-w-0 max-w-full shrink-0 flex-row items-center justify-between gap-2 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--topbar-bg)] px-2.5">
      {/* Left: mark, / divider, project name, rail toggles, insert */}
      <div className="flex min-w-0 flex-1 flex-row items-center gap-1.5">
        <Link
          href="/home"
          title="Back to projects"
          aria-label="Studio OS Home"
          className="flex size-7 shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
        >
          <LogoMark size={20} />
        </Link>

        <span
          className="select-none text-[11px] text-[var(--border-secondary)]"
          aria-hidden="true"
        >
          /
        </span>

        <span
          className="max-w-[168px] truncate px-1 text-[12px] font-medium tracking-[-0.01em] text-[var(--text-primary)]"
          title={projectName}
        >
          {projectName}
        </span>

        <div className="mx-1 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />

        <div className="flex flex-row items-center gap-0.5">
          <RailButton
            active={layersVisible}
            onClick={onToggleLayers}
            title="Toggle Layers (L)"
          >
            <PanelLeft size={14} strokeWidth={1.6} />
          </RailButton>

          <RailButton
            active={inspectorVisible}
            onClick={onToggleInspector}
            title="Toggle Inspector (I)"
          >
            <PanelRight size={14} strokeWidth={1.6} />
          </RailButton>

          {onToggleComponentGallery && (
            <RailButton
              active={componentGalleryVisible}
              onClick={onToggleComponentGallery}
              title="Insert Component (+)"
            >
              <Plus size={14} strokeWidth={1.7} />
            </RailButton>
          )}
        </div>
      </div>

      {/* Center: Live Agent Status Pill */}
      <div className="flex shrink-0 items-center justify-center">
        {agentPresence ? (
          <button
            type="button"
            onClick={onOpenAgentTab}
            title="Open Agent inspector"
            className="flex h-[26px] max-w-[260px] cursor-pointer items-center gap-2 rounded-[4px] border border-[#4B57DB]/30 bg-[var(--accent-subtle)] px-2.5 text-[11px] font-medium text-[var(--accent-text)] transition-colors hover:border-[#4B57DB]/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-[#4B57DB]"
              aria-hidden="true"
            />
            <span className="truncate">{agentLabel}</span>
            <span className="shrink-0 font-mono text-[9.5px] opacity-70">MCP</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenAgentTab}
            title="Connect a coding agent via MCP"
            className="flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-control)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <Plug size={12.5} strokeWidth={1.6} className="shrink-0 text-[var(--text-muted)]" />
            <span>Connect agent</span>
          </button>
        )}
      </div>

      {/* Right: Zoom, Share, Export, Theme, Shortcuts */}
      <div className="flex flex-1 shrink-0 flex-row items-center justify-end gap-1">
        <button
          type="button"
          onClick={onResetZoom}
          title="Reset zoom to 100% (click again to fit)"
          aria-label={`Canvas zoom ${zoomPercent}. Click to reset zoom`}
          className="flex h-[26px] min-w-[44px] cursor-pointer items-center justify-center rounded-[4px] px-2 font-mono text-[11px] tabular-nums text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
        >
          {zoomPercent}
        </button>

        <button
          type="button"
          onClick={onOpenShare}
          title="Share & publish"
          className="hidden h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 sm:flex"
        >
          <Share2 size={12.5} strokeWidth={1.6} />
          <span>Share</span>
        </button>

        <button
          type="button"
          onClick={onOpenExport}
          title="Export code & tokens"
          aria-label="Export"
          className="flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
        >
          <Download size={12} strokeWidth={1.8} />
          <span className="hidden md:inline">Export</span>
        </button>

        <div className="mx-1 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />

        {onCycleEditorTheme && (
          <RailButton
            onClick={onCycleEditorTheme}
            title={`Theme: ${editorThemePreference} (click to cycle)`}
            active={false}
          >
            <ThemeIcon size={14} strokeWidth={1.6} />
          </RailButton>
        )}

        {onOpenShortcuts && (
          <RailButton
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            active={false}
          >
            <HelpCircle size={14} strokeWidth={1.6} />
          </RailButton>
        )}
      </div>
    </header>
  );
}
