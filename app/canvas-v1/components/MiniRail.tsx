"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { Check, ChevronDown } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { EditorThemePreference } from "@/lib/editor-theme-preference";
import type { AgentPresenceSelection } from "@/lib/canvas/canvas-context";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { summarizeAgentConnections } from "@/lib/agent/agent-connection-summary";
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
import { RepoSyncChip } from "./RepoSyncChip";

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

/**
 * Both rail dialogs align with their trigger on desktop and with the right rail on narrow
 * screens so the dialog stays inside the viewport.
 */
const RAIL_POPOVER_CLASS =
  "absolute right-0 top-full z-50 mt-[10px] max-h-[calc(100dvh-74px)] w-[268px] max-w-[calc(100dvw-1rem)] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--dock-border)] bg-[var(--inspector-bg)] text-[12px] max-[374px]:max-h-[calc(100dvh-120px)] sm:mt-4";
/**
 * The dialog itself takes focus on open (so Escape and Tab start inside it). That focus is
 * programmatic, so the container draws no ring; the controls inside keep theirs. Inline because
 * the editor's global `:focus-visible` outline is unlayered and beats a utility class.
 */
const RAIL_POPOVER_STYLE: React.CSSProperties = {
  boxShadow: "var(--island-shadow)",
  outline: "none",
};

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
  connectedAgentLabel?: string | null;
  agentMenuOpen?: boolean;
  onAgentMenuOpenChange?: (open: boolean) => void;
  onOpenExport?: () => void;
  exportMenuOpen?: boolean;
  exportMenuTrigger?: HTMLButtonElement;
  onExportMenuOpenChange?: (open: boolean) => void;
  editorThemePreference?: EditorThemePreference;
  onCycleEditorTheme?: () => void;
  onOpenShortcuts?: () => void;
  hideHomeLink?: boolean;
  hideAgentConnect?: boolean;
  claudeVisible?: boolean;
  onToggleClaude?: () => void;
  hideClaude?: boolean;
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
        "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-none transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
        active
          ? "bg-[var(--dock-well-bg)] text-[var(--text-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
          : "bg-transparent text-[var(--text-primary)]/80 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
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
        "flex h-7 w-full cursor-pointer items-center justify-between gap-4 rounded-[6px] px-2.5 text-left text-[12px] transition-colors",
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
        <span className="shrink-0 font-mono text-[10.5px] tracking-[0.02em] text-[var(--text-muted)]">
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
  connectedAgentLabel,
  agentMenuOpen,
  onAgentMenuOpenChange,
  onOpenExport,
  exportMenuOpen,
  exportMenuTrigger,
  onExportMenuOpenChange,
  editorThemePreference = "system",
  onCycleEditorTheme,
  onOpenShortcuts,
  hideHomeLink = false,
  hideAgentConnect = false,
  claudeVisible = false,
  onToggleClaude,
  hideClaude = false,
}: MiniRailProps) {
  const ThemeIcon =
    editorThemePreference === "light"
      ? IconSunMinimal
      : editorThemePreference === "dark"
        ? IconMoonMinimal
        : IconMonitorMinimal;

  const { projects } = useStudioProjects();
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(
    api.users.current,
    !hideAgentConnect && convexReady ? {} : "skip",
  );
  const convexEnabled = !hideAgentConnect && convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(
    projectId ?? "",
    Boolean(projectId) && convexEnabled,
  );
  const grants = useQuery(api.oauth.listMyGrants, convexEnabled ? {} : "skip");
  const tokens = useQuery(api.agentTokens.listMine, convexEnabled ? {} : "skip");
  const [nowMs] = React.useState(() => Date.now());
  const connectionSummary = React.useMemo(
    () =>
      convexEnabled
        ? summarizeAgentConnections({
            grants,
            tokens,
            convexProjectId,
            nowMs,
          })
        : null,
    [convexEnabled, grants, tokens, convexProjectId, nowMs],
  );
  const resolvedConnectedLabel =
    connectedAgentLabel !== undefined
      ? connectedAgentLabel
      : (connectionSummary?.label ?? null);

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
  const agentOpen = !hideAgentConnect && (agentMenuOpen ?? internalAgentOpen) && !exportOpen;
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

  // Both rail dialogs take focus when they open and hand it back to their trigger on Escape.
  React.useLayoutEffect(() => {
    if (exportOpen) exportPopoverRef.current?.focus({ preventScroll: true });
  }, [exportOpen, exportMenuTrigger]);

  React.useLayoutEffect(() => {
    if (agentOpen) agentPopoverRef.current?.focus({ preventScroll: true });
  }, [agentOpen]);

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

  // A project linked to a GitHub repo shows its chip; the embed (no agent connect) does not.
  const linkedProject = React.useMemo(() => {
    if (!projectId || hideAgentConnect) return null;
    const match = projects.find((p) => p.id === projectId || p.convexProjectId === projectId);
    const linkedRepo = match?.linkedRepo;
    if (!match || linkedRepo?.source !== "github") return null;
    return { id: match.id, convexProjectId: match.convexProjectId, linkedRepo };
  }, [hideAgentConnect, projectId, projects]);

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
        agentButtonRef.current?.focus({ preventScroll: true });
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
    <header className="pointer-events-none absolute inset-x-2 top-3 z-30 flex items-center justify-between gap-1.5 max-[374px]:flex-col max-[374px]:items-stretch sm:inset-x-3 sm:gap-2">
      {/* Left Floating Pill: Mark + Project + Rail toggles + Insert */}
      <div className="pointer-events-none flex flex-1 items-center justify-start sm:min-w-0">
        <div
          className="pointer-events-auto flex h-11 max-w-full items-center gap-1 rounded-[10px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-1.5"
          style={{ boxShadow: "var(--dock-shadow)" }}
        >
          {hideHomeLink ? (
            <span
              title="Studio OS"
              aria-label="Studio OS"
              className="flex size-8 shrink-0 items-center justify-center rounded-[6px]"
            >
              <LogoMark size={16} />
            </span>
          ) : (
            <Link
              href="/home"
              title="Back to projects"
              aria-label="Studio OS Home"
              className="flex size-8 shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
            >
              <LogoMark size={16} />
            </Link>
          )}

          <span
            className="hidden max-w-[164px] truncate px-1.5 text-[12.5px] font-medium tracking-[-0.01em] text-[var(--text-primary)] sm:inline"
            title={projectName}
          >
            {projectName}
          </span>

          {linkedProject ? <RepoSyncChip project={linkedProject} /> : null}

          <div
            className="mx-1 -my-1.5 hidden w-px shrink-0 self-stretch bg-[var(--dock-border)] sm:block"
            aria-hidden="true"
          />

          <div className="flex flex-row items-center gap-0.5">
            <RailButton
              active={layersVisible}
              onClick={onToggleLayers}
              title="Toggle Layers (L)"
            >
              <IconPanelLeft size={16} strokeWidth={1.15} />
            </RailButton>

            <RailButton
              active={inspectorVisible}
              onClick={onToggleInspector}
              title="Toggle Inspector (I)"
            >
              <IconPanelRight size={16} strokeWidth={1.15} />
            </RailButton>
          </div>
        </div>
      </div>

      {/* Right Floating Pill: Breakpoint (when artboards exist) + Zoom + Connect agent + Export + Theme + Shortcuts. Top-center stays empty. */}
      <div className="pointer-events-none flex flex-1 shrink-0 items-center justify-end">
        <div
          className="pointer-events-auto relative flex h-11 items-center gap-1 rounded-[10px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-1.5"
          style={{ boxShadow: "var(--dock-shadow)" }}
        >
          {hasArtboards && onBreakpointChange && (
            <>
              <div
                role="group"
                aria-label="Viewport breakpoint"
                className="flex h-8 shrink-0 items-center gap-[2px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] p-[2px]"
              >
                <button
                  type="button"
                  title="Desktop breakpoint"
                  aria-label="Desktop breakpoint"
                  aria-pressed={activeBreakpoint === "desktop"}
                  onClick={() => onBreakpointChange("desktop")}
                  className={cn(
                    "flex h-[26px] w-7 cursor-pointer items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                    activeBreakpoint === "desktop"
                      ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                      : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <IconDesktopDevice size={14} strokeWidth={1.15} />
                </button>
                <button
                  type="button"
                  title="Mobile breakpoint"
                  aria-label="Mobile breakpoint"
                  aria-pressed={activeBreakpoint === "mobile"}
                  onClick={() => onBreakpointChange("mobile")}
                  className={cn(
                    "flex h-[26px] w-7 cursor-pointer items-center justify-center rounded-[4px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                    activeBreakpoint === "mobile"
                      ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                      : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <IconMobileDevice size={14} strokeWidth={1.15} />
                </button>
              </div>
              <div
                className="mx-1 -my-1.5 w-px shrink-0 self-stretch bg-[var(--dock-border)]"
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
                "flex h-8 min-w-[52px] cursor-pointer items-center justify-center gap-1 rounded-[6px] px-2.5 font-mono text-[12px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 sm:min-w-[60px]",
                zoomMenuOpen
                  ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                  : "text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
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
                className="absolute right-0 top-full z-50 mt-2 w-[184px] rounded-[10px] border border-[var(--dock-border)] bg-[var(--card-bg)] p-1.5"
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

          <div
            className="mx-1 -my-1.5 hidden w-px shrink-0 self-stretch bg-[var(--dock-border)] sm:block"
            aria-hidden="true"
          />

          {/* Connect agent: a secondary action, so it sits beside Export instead of top-center. */}
          {!hideAgentConnect && (
            <div className="sm:relative">
              <button
                ref={agentButtonRef}
                type="button"
                onClick={() => setAgentOpen(!agentOpen)}
                title={
                  agentPresence
                    ? "Agent connection"
                    : resolvedConnectedLabel ?? "Connect a coding agent via MCP"
                }
                aria-label={
                  agentPresence
                    ? agentLabel
                    : resolvedConnectedLabel ?? "Connect agent"
                }
                aria-haspopup="dialog"
                aria-expanded={agentOpen}
                className={cn(
                  "flex h-8 max-w-[180px] cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                  agentOpen
                    ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                    : "bg-transparent text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                )}
              >
                {agentPresence ? (
                  <>
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                      style={{ animation: "studio-breathe 2.4s ease-in-out infinite" }}
                      aria-hidden="true"
                    />
                    <span className="hidden truncate text-[var(--text-primary)] md:inline">
                      {agentLabel}
                    </span>
                    <span className="hidden shrink-0 font-mono text-[10px] font-normal text-[var(--text-muted)] lg:inline">
                      {agentSubLabel}
                    </span>
                  </>
                ) : resolvedConnectedLabel ? (
                  <>
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                      aria-hidden="true"
                    />
                    <span className="hidden md:inline">Connected</span>
                    <span className="md:hidden">Connected</span>
                  </>
                ) : (
                  <>
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-[var(--text-muted)] opacity-70"
                      aria-hidden="true"
                    />
                    <span className="hidden md:inline">Connect agent</span>
                    <span className="md:hidden">Agent</span>
                  </>
                )}
              </button>

              {agentOpen && (
                <div
                  ref={agentPopoverRef}
                  role="dialog"
                  aria-label="Connect agent"
                  tabIndex={-1}
                  data-studio-context-menu-open="true"
                  {...STUDIO_INSPECTOR_ROOT_PROPS}
                  className={RAIL_POPOVER_CLASS}
                  style={{ ...RAIL_POPOVER_STYLE, width: "min(460px, calc(100dvw - 1rem))" }}
                >
                  <AgentConnectPanel
                    projectId={projectId}
                    agentActive={Boolean(agentPresence)}
                    onClose={() => {
                      setAgentOpen(false);
                      agentButtonRef.current?.focus({ preventScroll: true });
                    }}
                  />
                </div>
              )}
            </div>
          )}

          <div className="sm:relative">
            <button
              ref={exportButtonRef}
              type="button"
              onClick={() => {
                const next = !exportOpen;
                if (next) onOpenExport?.();
                setExportOpen(next);
              }}
              title="Export & share"
              aria-label="Export"
              aria-haspopup="dialog"
              aria-expanded={exportOpen}
              className={cn(
                "flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                exportOpen
                  ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                  : "bg-[var(--dock-well-bg)] text-[var(--text-primary)]/90 hover:bg-[var(--dock-well-hover)] hover:text-[var(--text-primary)]"
              )}
            >
              <IconExport size={15} strokeWidth={1.15} />
              <span className="hidden md:inline">Export</span>
            </button>

            {/* Kept mounted (hidden) so in-flight copy/publish state survives a close. */}
            <div
              ref={exportPopoverRef}
              role="dialog"
              aria-label="Export"
              hidden={!exportOpen}
              tabIndex={-1}
              data-studio-context-menu-open={exportOpen ? "true" : undefined}
              {...STUDIO_INSPECTOR_ROOT_PROPS}
              className={RAIL_POPOVER_CLASS}
              style={RAIL_POPOVER_STYLE}
            >
              <ExportPopover projectId={projectId} open={exportOpen} />
            </div>
          </div>

          {!hideClaude && onToggleClaude && (
            <button
              type="button"
              onClick={onToggleClaude}
              title="Toggle Claude panel"
              aria-label="Claude"
              aria-pressed={claudeVisible}
              className={cn(
                "flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60",
                claudeVisible
                  ? "bg-[var(--accent)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                  : "bg-transparent text-[var(--text-primary)]/90 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  claudeVisible ? "bg-white" : "bg-[var(--accent)]",
                )}
                aria-hidden="true"
              />
              <span>Claude</span>
            </button>
          )}

          {(onCycleEditorTheme || onOpenShortcuts) && (
            <div
              className="mx-1 -my-1.5 hidden w-px shrink-0 self-stretch bg-[var(--dock-border)] sm:block"
              aria-hidden="true"
            />
          )}

          {onCycleEditorTheme && (
            <RailButton
              onClick={onCycleEditorTheme}
              title={`Theme: ${editorThemePreference} (click to cycle)`}
              className="hidden sm:flex"
            >
              <ThemeIcon size={16} strokeWidth={1.15} />
            </RailButton>
          )}

          {onOpenShortcuts && (
            <RailButton
              onClick={onOpenShortcuts}
              title="Keyboard shortcuts (?)"
              className="hidden sm:flex"
            >
              <IconHelp size={16} strokeWidth={1.15} />
            </RailButton>
          )}
        </div>
      </div>
    </header>
  );
}
