"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronDown } from "lucide-react";
import type { EditorThemePreference } from "@/lib/editor-theme-preference";
import type { AgentPresenceSelection } from "@/lib/canvas/canvas-context";
import { STARTER_CANVAS_PROJECT_ID } from "@/lib/canvas/starter-canvas";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { getProjectById, PROJECTS_UPDATED_EVENT } from "@/lib/project-store";
import { cn } from "@/lib/utils";
import {
  IconDesktopDevice,
  IconExport,
  IconHelp,
  IconMobileDevice,
  IconMonitorMinimal,
  IconMoonMinimal,
  IconPanelLeft,
  IconPanelRight,
  IconSunMinimal,
} from "./EditorIcons";
import { STUDIO_INSPECTOR_ROOT_PROPS } from "../hooks/canvas-keyboard-scope";
import { AgentConnectPanel } from "./AgentConnectPanel";
import { ExportPopover } from "./ExportPopover";

function LogoMark({ size = 16 }: { size?: number }) {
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
  hasArtboards?: boolean;
  activeBreakpoint?: "desktop" | "mobile";
  onBreakpointChange?: (bp: "desktop" | "mobile") => void;
  zoom: number;
  onResetZoom?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onSetZoom?: (zoom: number) => void;
  onFitToView?: () => void;
  onZoomToSelection?: () => void;
  agentPresence?: AgentPresenceSelection | null;
  agentMenuOpen?: boolean;
  onAgentMenuOpenChange?: (open: boolean) => void;
  onOpenExport?: () => void;
  exportMenuOpen?: boolean;
  exportMenuTrigger?: HTMLButtonElement;
  onExportMenuOpenChange?: (open: boolean) => void;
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
        "flex size-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-none transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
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

function ZoomMenuItem({
  label,
  shortcut,
  active,
  onSelect,
}: {
  label: string;
  shortcut?: string;
  active?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className={cn(
        "flex h-7 w-full cursor-pointer items-center justify-between gap-4 rounded-[3px] px-2.5 text-left text-[11.5px] transition-colors",
        active
          ? "bg-[var(--accent-subtle)] font-medium text-[var(--accent-text)]"
          : "text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
      )}
    >
      <span className="flex items-center gap-1.5">
        <span className="flex w-3 shrink-0 items-center justify-center" aria-hidden="true">
          {active && <Check size={11} strokeWidth={2} className="text-[var(--accent-text)]" />}
        </span>
        <span>{label}</span>
      </span>
      {shortcut && (
        <span className="shrink-0 font-mono text-[10px] tracking-[0.02em] text-[var(--text-muted)]">
          {shortcut}
        </span>
      )}
    </button>
  );
}

export function MiniRail({
  projectId,
  layersVisible,
  onToggleLayers,
  inspectorVisible,
  onToggleInspector,
  hasArtboards = false,
  activeBreakpoint = "desktop",
  onBreakpointChange,
  zoom,
  onResetZoom,
  onZoomIn,
  onZoomOut,
  onSetZoom,
  onFitToView,
  onZoomToSelection,
  agentPresence = null,
  agentMenuOpen,
  onAgentMenuOpenChange,
  onOpenExport,
  exportMenuOpen,
  exportMenuTrigger,
  onExportMenuOpenChange,
  editorThemePreference = "system",
  onCycleEditorTheme,
  onOpenShortcuts,
}: MiniRailProps) {
  const ThemeIcon =
    editorThemePreference === "light"
      ? IconSunMinimal
      : editorThemePreference === "dark"
        ? IconMoonMinimal
        : IconMonitorMinimal;

  const { projects } = useStudioProjects();
  const [localProjectName, setLocalProjectName] = React.useState<string | null>(null);
  const [rawZoomMenuOpen, setZoomMenuOpen] = React.useState(false);
  const zoomMenuRef = React.useRef<HTMLDivElement>(null);
  const zoomButtonRef = React.useRef<HTMLButtonElement>(null);

  const [internalAgentOpen, setInternalAgentOpen] = React.useState(false);
  const [internalExportOpen, setInternalExportOpen] = React.useState(false);

  const exportOpen = exportMenuOpen ?? internalExportOpen;
  if (exportOpen && agentMenuOpen === undefined && internalAgentOpen) {
    setInternalAgentOpen(false);
  }
  if (agentMenuOpen && exportMenuOpen === undefined && internalExportOpen) {
    setInternalExportOpen(false);
  }
  const agentOpen = (agentMenuOpen ?? internalAgentOpen) && !exportOpen;
  if ((exportOpen || agentOpen) && rawZoomMenuOpen) {
    setZoomMenuOpen(false);
  }
  const zoomMenuOpen = rawZoomMenuOpen && !exportOpen && !agentOpen;

  const setAgentOpen = React.useCallback(
    (next: boolean) => {
      if (next) {
        setZoomMenuOpen(false);
        if (exportMenuOpen === undefined) {
          setInternalExportOpen(false);
        }
        onExportMenuOpenChange?.(false);
      }
      if (agentMenuOpen === undefined) {
        setInternalAgentOpen(next);
      }
      onAgentMenuOpenChange?.(next);
    },
    [agentMenuOpen, exportMenuOpen, onAgentMenuOpenChange, onExportMenuOpenChange],
  );

  const setExportOpen = React.useCallback(
    (next: boolean) => {
      if (next) {
        setZoomMenuOpen(false);
        if (agentMenuOpen === undefined) {
          setInternalAgentOpen(false);
        }
        onAgentMenuOpenChange?.(false);
      }
      if (exportMenuOpen === undefined) {
        setInternalExportOpen(next);
      }
      onExportMenuOpenChange?.(next);
    },
    [agentMenuOpen, exportMenuOpen, onAgentMenuOpenChange, onExportMenuOpenChange],
  );

  const agentPopoverRef = React.useRef<HTMLDivElement>(null);
  const agentButtonRef = React.useRef<HTMLButtonElement>(null);
  const exportPopoverRef = React.useRef<HTMLDivElement>(null);
  const exportButtonRef = React.useRef<HTMLButtonElement>(null);

  React.useLayoutEffect(() => {
    if (exportOpen) exportPopoverRef.current?.focus({ preventScroll: true });
  }, [exportOpen, exportMenuTrigger]);

  React.useEffect(() => {
    const syncLocalName = () => {
      setLocalProjectName(projectId ? getProjectById(projectId)?.name ?? null : null);
    };
    syncLocalName();
    window.addEventListener(PROJECTS_UPDATED_EVENT, syncLocalName);
    window.addEventListener("storage", syncLocalName);
    return () => {
      window.removeEventListener(PROJECTS_UPDATED_EVENT, syncLocalName);
      window.removeEventListener("storage", syncLocalName);
    };
  }, [projectId]);

  const projectName = React.useMemo(() => {
    if (!projectId) return "Untitled";
    if (localProjectName?.trim()) return localProjectName.trim();
    if (projectId === STARTER_CANVAS_PROJECT_ID) return "Studio OS Demo";
    const remoteMatch = projects.find(
      (p) => p.id === projectId || p.convexProjectId === projectId,
    );
    return remoteMatch?.name?.trim() || "Untitled";
  }, [localProjectName, projectId, projects]);

  React.useEffect(() => {
    if (!agentOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        typeof (target as Element).closest === "function" &&
        (target as Element).closest("[data-open-agent-connect]")
      ) {
        return;
      }
      if (
        target &&
        !agentButtonRef.current?.contains(target) &&
        !agentPopoverRef.current?.contains(target)
      ) {
        setAgentOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAgentOpen(false);
        agentButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [agentOpen, setAgentOpen]);

  React.useEffect(() => {
    if (!zoomMenuOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoomMenuOpen(false);
        zoomButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [zoomMenuOpen]);

  React.useEffect(() => {
    if (!exportOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !exportButtonRef.current?.contains(target) &&
        !exportPopoverRef.current?.contains(target)
      ) {
        setExportOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setExportOpen(false);
        const trigger = exportMenuTrigger ?? exportButtonRef.current;
        trigger?.focus({ preventScroll: true });
        if (document.activeElement !== trigger) exportButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [exportMenuTrigger, exportOpen, setExportOpen]);

  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const agentLabel = agentPresence?.actorLabel?.trim() || "Agent active";
  // The presence row only carries node ids, which mean nothing to a designer.
  const agentSubLabel = "MCP";

  const handleSelectZoomAction = (action: () => void) => {
    action();
    setZoomMenuOpen(false);
  };

  return (
    <header className="pointer-events-none absolute inset-x-2 top-3 z-30 flex items-center justify-between gap-1.5 sm:inset-x-3 sm:gap-2">
      {/* Left Floating Pill: Mark + Project + Rail toggles + Insert */}
      <div className="pointer-events-none flex flex-1 items-center justify-start sm:min-w-0">
        <div
          className="pointer-events-auto flex h-9 max-w-full items-center gap-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--topbar-bg)] px-1 sm:px-1.5"
          style={{ boxShadow: "var(--pill-shadow)" }}
        >
          <Link
            href="/home"
            title="Back to projects"
            aria-label="Studio OS Home"
            className="flex size-[26px] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <LogoMark size={16} />
          </Link>

          <span
            className="hidden max-w-[156px] truncate px-1 text-[12px] font-medium tracking-[-0.01em] text-[var(--text-primary)] sm:inline"
            title={projectName}
          >
            {projectName}
          </span>

          <div
            className="mx-0.5 hidden h-3.5 w-px shrink-0 bg-[var(--border-subtle)] sm:block"
            aria-hidden="true"
          />

          <div className="flex flex-row items-center gap-0.5">
            <RailButton
              active={layersVisible}
              onClick={onToggleLayers}
              title="Toggle Layers (L)"
            >
              <IconPanelLeft size={14} strokeWidth={1.1} />
            </RailButton>

            <RailButton
              active={inspectorVisible}
              onClick={onToggleInspector}
              title="Toggle Inspector (I)"
            >
              <IconPanelRight size={14} strokeWidth={1.1} />
            </RailButton>
          </div>
        </div>
      </div>

      {/* Center Floating Pill: Live MCP Agent Presence + Connect Agent Popover */}
      <div className="pointer-events-none flex shrink-0 items-center justify-center">
        <div className="pointer-events-auto relative flex items-center justify-center">
          {agentPresence ? (
            <button
              ref={agentButtonRef}
              type="button"
              onClick={() => {
                const next = !agentOpen;
                if (next) {
                  setZoomMenuOpen(false);
                  setExportOpen(false);
                }
                setAgentOpen(next);
              }}
              title="Agent connection"
              aria-label={agentLabel}
              aria-haspopup="dialog"
              aria-expanded={agentOpen}
              className={cn(
                "flex h-9 max-w-[76px] cursor-pointer items-center gap-1.5 rounded-[6px] border px-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 sm:max-w-[280px] sm:gap-2 sm:px-3",
                agentOpen
                  ? "bg-[var(--inspector-surface)]"
                  : "bg-[var(--topbar-bg)] hover:bg-[var(--inspector-surface)]"
              )}
              style={{
                boxShadow: "var(--pill-shadow)",
                borderColor: "rgba(var(--accent-rgb), 0.32)",
              }}
            >
              <span
                className="size-2 shrink-0 rounded-full bg-[var(--accent)]"
                style={{ animation: "studio-breathe 2.4s ease-in-out infinite" }}
                aria-hidden="true"
              />
              <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                {agentLabel}
              </span>
              <span className="hidden max-w-[110px] shrink-0 truncate font-mono text-[10px] text-[var(--text-muted)] sm:inline">
                {agentSubLabel}
              </span>
            </button>
          ) : (
            <button
              ref={agentButtonRef}
              type="button"
              onClick={() => {
                const next = !agentOpen;
                if (next) {
                  setZoomMenuOpen(false);
                  setExportOpen(false);
                }
                setAgentOpen(next);
              }}
              title="Connect a coding agent via MCP"
              aria-label="Connect agent"
              aria-haspopup="dialog"
              aria-expanded={agentOpen}
              className={cn(
                "flex h-9 cursor-pointer items-center gap-2 rounded-[6px] border px-2.5 text-[11.5px] font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 sm:px-3",
                agentOpen
                  ? "border-[var(--border-control)] bg-[var(--inspector-surface)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--topbar-bg)] text-[var(--text-secondary)] hover:border-[var(--border-control)] hover:text-[var(--text-primary)]"
              )}
              style={{ boxShadow: "var(--pill-shadow)" }}
            >
              <span
                className="size-1.5 shrink-0 rounded-full bg-[var(--text-muted)] opacity-70"
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Connect agent</span>
              <span className="sm:hidden">Agent</span>
            </button>
          )}

          {agentOpen && (
            <div
              ref={agentPopoverRef}
              role="dialog"
              aria-label="Connect agent"
              data-studio-context-menu-open="true"
              {...STUDIO_INSPECTOR_ROOT_PROPS}
              className="absolute left-1/2 top-full z-50 mt-[10px] max-h-[calc(100dvh-70px)] w-[256px] -translate-x-1/2 overflow-y-auto overscroll-contain rounded-[6px] border border-[var(--inspector-border)] bg-[var(--inspector-bg)] text-[11px]"
              style={{ boxShadow: "var(--island-shadow)" }}
            >
              <AgentConnectPanel
                projectId={projectId}
                agentActive={Boolean(agentPresence)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Right Floating Pill: Breakpoint (when artboards exist) + Zoom + Export + Theme + Shortcuts */}
      <div className="pointer-events-none flex flex-1 shrink-0 items-center justify-end">
        <div
          className="pointer-events-auto relative flex h-9 items-center gap-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--topbar-bg)] px-1 sm:px-1.5"
          style={{ boxShadow: "var(--pill-shadow)" }}
        >
          {hasArtboards && onBreakpointChange && (
            <>
              <div
                role="group"
                aria-label="Viewport breakpoint"
                className="flex h-[26px] shrink-0 items-center gap-[2px] rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] p-[2px]"
              >
                <button
                  type="button"
                  title="Desktop breakpoint"
                  aria-label="Desktop breakpoint"
                  aria-pressed={activeBreakpoint === "desktop"}
                  onClick={() => onBreakpointChange("desktop")}
                  className={cn(
                    "flex h-5 w-[22px] cursor-pointer items-center justify-center rounded-[2.5px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
                    activeBreakpoint === "desktop"
                      ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                      : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <IconDesktopDevice size={12} strokeWidth={1.1} />
                </button>
                <button
                  type="button"
                  title="Mobile breakpoint"
                  aria-label="Mobile breakpoint"
                  aria-pressed={activeBreakpoint === "mobile"}
                  onClick={() => onBreakpointChange("mobile")}
                  className={cn(
                    "flex h-5 w-[22px] cursor-pointer items-center justify-center rounded-[2.5px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
                    activeBreakpoint === "mobile"
                      ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                      : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <IconMobileDevice size={12} strokeWidth={1.1} />
                </button>
              </div>
              <div
                className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]"
                aria-hidden="true"
              />
            </>
          )}

          <div ref={zoomMenuRef} className="relative">
            <button
              ref={zoomButtonRef}
              type="button"
              onClick={() => {
                const next = !zoomMenuOpen;
                if (next) {
                  setAgentOpen(false);
                  setExportOpen(false);
                }
                setZoomMenuOpen(next);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && !zoomMenuOpen) {
                  e.preventDefault();
                  setAgentOpen(false);
                  setExportOpen(false);
                  setZoomMenuOpen(true);
                }
              }}
              title="Zoom options"
              aria-label={`Canvas zoom ${zoomPercent}. Open zoom menu`}
              aria-haspopup="menu"
              aria-expanded={zoomMenuOpen}
              className={cn(
                "flex h-[26px] min-w-[46px] cursor-pointer items-center justify-center gap-1 rounded-[4px] px-1.5 font-mono text-[11px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 sm:min-w-[52px] sm:px-2",
                zoomMenuOpen
                  ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <span>{zoomPercent}</span>
              <ChevronDown
                size={10}
                strokeWidth={1.6}
                className={cn(
                  "shrink-0 text-[var(--text-muted)] transition-transform duration-150",
                  zoomMenuOpen && "rotate-180"
                )}
                aria-hidden="true"
              />
            </button>

            {zoomMenuOpen && (
              <div
                role="menu"
                aria-label="Zoom options"
                data-studio-context-menu-open="true"
                className="absolute right-0 top-full z-50 mt-2 w-[184px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-1"
                style={{ boxShadow: "var(--island-shadow)" }}
              >
                <ZoomMenuItem
                  label="Zoom in"
                  shortcut="⌘+"
                  onSelect={() => handleSelectZoomAction(() => onZoomIn?.())}
                />
                <ZoomMenuItem
                  label="Zoom out"
                  shortcut="⌘-"
                  onSelect={() => handleSelectZoomAction(() => onZoomOut?.())}
                />
                <div className="my-1 h-px bg-[var(--border-subtle)]" role="separator" />
                <ZoomMenuItem
                  label="Zoom to 50%"
                  active={Math.abs(zoom - 0.5) < 0.015}
                  onSelect={() => handleSelectZoomAction(() => onSetZoom?.(0.5))}
                />
                <ZoomMenuItem
                  label="Zoom to 100%"
                  shortcut="⌘0"
                  active={Math.abs(zoom - 1) < 0.015}
                  onSelect={() =>
                    handleSelectZoomAction(() => {
                      if (onSetZoom) {
                        onSetZoom(1);
                      } else {
                        onResetZoom?.();
                      }
                    })
                  }
                />
                <ZoomMenuItem
                  label="Zoom to 200%"
                  active={Math.abs(zoom - 2) < 0.015}
                  onSelect={() => handleSelectZoomAction(() => onSetZoom?.(2))}
                />
                <div className="my-1 h-px bg-[var(--border-subtle)]" role="separator" />
                <ZoomMenuItem
                  label="Fit to view"
                  shortcut="⇧1"
                  onSelect={() =>
                    handleSelectZoomAction(() => {
                      if (onFitToView) {
                        onFitToView();
                      } else {
                        onResetZoom?.();
                      }
                    })
                  }
                />
                {onZoomToSelection && (
                  <ZoomMenuItem
                    label="Zoom to selection"
                    shortcut="⌘1"
                    onSelect={() => handleSelectZoomAction(() => onZoomToSelection())}
                  />
                )}
              </div>
            )}
          </div>

          <button
            ref={exportButtonRef}
            type="button"
            onClick={() => {
              const next = !exportOpen;
              if (next) {
                setAgentOpen(false);
                setZoomMenuOpen(false);
                onOpenExport?.();
              }
              setExportOpen(next);
            }}
            title="Export & share"
            aria-label="Export"
            aria-haspopup="dialog"
            aria-expanded={exportOpen}
            className={cn(
              "flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
              exportOpen
                ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            <IconExport size={13.5} strokeWidth={1.1} />
            <span className="hidden md:inline">Export</span>
          </button>

          {(onCycleEditorTheme || onOpenShortcuts) && (
            <div
              className="mx-0.5 hidden h-3.5 w-px shrink-0 bg-[var(--border-subtle)] sm:block"
              aria-hidden="true"
            />
          )}

          {onCycleEditorTheme && (
            <RailButton
              onClick={onCycleEditorTheme}
              title={`Theme: ${editorThemePreference} (click to cycle)`}
              className="hidden sm:flex"
            >
              <ThemeIcon size={13.5} strokeWidth={1.1} />
            </RailButton>
          )}

          {onOpenShortcuts && (
            <RailButton
              onClick={onOpenShortcuts}
              title="Keyboard shortcuts (?)"
              className="hidden sm:flex"
            >
              <IconHelp size={13.5} strokeWidth={1.1} />
            </RailButton>
          )}

          <div
            ref={exportPopoverRef}
            role="dialog"
            aria-label="Export"
            hidden={!exportOpen}
            tabIndex={-1}
            data-studio-context-menu-open={exportOpen ? "true" : undefined}
            {...STUDIO_INSPECTOR_ROOT_PROPS}
            className="absolute right-0 top-full z-50 mt-[10px] max-h-[calc(100dvh-70px)] w-[256px] overflow-y-auto overscroll-contain rounded-[6px] border border-[var(--inspector-border)] bg-[var(--inspector-bg)] text-[11px] outline-none"
            style={{ boxShadow: "var(--island-shadow)" }}
          >
            <ExportPopover projectId={projectId} open={exportOpen} />
          </div>
        </div>
      </div>
    </header>
  );
}
