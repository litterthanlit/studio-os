"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  Layers,
  Wand2,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  IconFolder,
  IconSearch,
  IconSettings,
} from "@/app/canvas-v1/components/EditorIcons";
import { useCanvasStage } from "@/lib/canvas-stage-context";
import { useUserDisplayProfile } from "@/lib/profile-store";
import { useStudioProjects } from "@/hooks/use-studio-projects";

// ─── V2 Logo Mark — Vertical-slat folder ─────────────────────────────────────

function LogoMark({ size = 28 }: { size?: number }) {
  // 3.0 logo: stacked horizontal bars with folder tab
  // Aspect ratio of viewBox: 127:83 ≈ 1.53:1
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
      {/* Shadow layer (offset right+up) */}
      <g transform="translate(4.075 2)">
        <rect x="0" y="66" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="49" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="32" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="15" width="119.189" height="13" rx="2" fill="rgba(75, 87, 219, 0.67)" />
        <rect x="0" y="0" width="57" height="11" rx="2" fill="rgba(75, 87, 219, 0.67)" />
      </g>
      {/* Mid layer (offset further right) */}
      <g transform="translate(7.811 0)">
        <rect x="0" y="65" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="48" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="31" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="14" width="119.189" height="13" rx="2" fill="rgba(36, 48, 173, 0.3)" />
        <rect x="0" y="0" width="57" height="11" rx="2" fill="rgba(36, 48, 173, 0.3)" />
      </g>
      {/* Front layer (primary) */}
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

// ─── User Avatar ──────────────────────────────────────────────────────────────

function UserAvatar({ size = 24, initials = "D" }: { size?: number; initials?: string }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full bg-[#D1E4FC] font-medium text-accent select-none"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.38,
        letterSpacing: "0.02em",
      }}
    >
      {initials}
    </div>
  );
}

// ─── Nav Item ─────────────────────────────────────────────────────────────────

function NavItem({
  icon: Icon,
  label,
  active,
  disabled,
  expanded,
  onClick,
  href,
  tooltip,
  badge,
}: {
  icon: React.ElementType;
  label: string;
  active: boolean;
  disabled?: boolean;
  expanded: boolean;
  onClick?: () => void;
  href?: string;
  tooltip?: string;
  badge?: number;
}) {
  const cls = cn(
    "group relative flex h-7 w-full items-center rounded-[4px] text-[12px] transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
    expanded ? "px-2 gap-1.5" : "justify-center px-0",
    active
      ? "bg-[var(--accent-subtle)] font-medium text-accent-text"
      : disabled
      ? "opacity-40 cursor-not-allowed"
      : "text-text-secondary hover:bg-[var(--inspector-control-bg)] hover:text-text-primary"
  );

  // 2px left accent bar, tinted row and medium weight mark the active row (not color alone)
  const accentBar = active ? (
    <span className="absolute left-0 top-[5px] bottom-[5px] w-[2px] rounded-[2px] bg-accent" />
  ) : null;

  const iconEl = (
    <Icon
      size={15}
      strokeWidth={1.1}
      className={cn(
        "shrink-0 transition-colors duration-(--duration-fast)",
        active ? "text-accent-text" : "text-text-muted group-hover:text-text-primary"
      )}
    />
  );

  const labelEl = (
    <AnimatePresence initial={false}>
      {expanded ? (
        <motion.span
          key="label"
          initial={{ opacity: 0, width: 0 }}
          animate={{ opacity: 1, width: "auto" }}
          exit={{ opacity: 0, width: 0 }}
          transition={{ duration: 0.15 }}
          className={cn(
            "flex min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden whitespace-nowrap text-[12px] leading-none",
            active ? "font-medium text-accent-text" : "text-inherit"
          )}
        >
          <span className="truncate">{label}</span>
          {badge !== undefined && badge > 0 ? (
            <span
              className={cn(
                "rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums",
                active
                  ? "bg-accent/10 text-accent-text"
                  : "bg-[var(--inspector-control-bg)] text-text-muted"
              )}
            >
              {badge}
            </span>
          ) : null}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );

  const content = (
    <>
      {accentBar}
      {iconEl}
      {labelEl}
    </>
  );

  if (href && !disabled) {
    return (
      <Link
        href={href}
        className={cls}
        title={!expanded ? label : undefined}
        aria-current={active ? "page" : undefined}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={!disabled ? onClick : undefined}
      title={(!expanded ? label : undefined) ?? tooltip}
      className={cls}
    >
      {content}
    </button>
  );
}

// ─── Dashboard Sidebar Content ────────────────────────────────────────────────

function DashboardSidebarContent({
  expanded,
  onCmdK,
  onToggle,
}: {
  expanded: boolean;
  onCmdK?: () => void;
  onToggle?: () => void;
}) {
  const pathname = usePathname();
  const railPx = expanded ? "px-3" : "px-1.5";
  const profile = useUserDisplayProfile();
  const { projects } = useStudioProjects();
  const projectsActive =
    pathname === "/home" ||
    pathname.startsWith("/home/") ||
    pathname === "/projects" ||
    pathname.startsWith("/projects/");

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* ── Logo area ── */}
      <div
        className={cn(
          "flex h-[52px] shrink-0 items-center border-b border-border-subtle",
          expanded ? "justify-between px-3" : "justify-center px-0"
        )}
      >
        <Link
          href="/home"
          aria-label="Studio OS Home"
          className="flex shrink-0 items-center gap-2.5"
        >
          <LogoMark size={expanded ? 32 : 24} />
          <AnimatePresence initial={false}>
            {expanded ? (
              <motion.span
                key="wordmark"
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: "auto" }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ duration: 0.15 }}
                className="studio-os-wordmark overflow-hidden whitespace-nowrap text-[15px] text-text-primary"
              >
                studio OS
              </motion.span>
            ) : null}
          </AnimatePresence>
        </Link>

        {/* Collapse toggle (expanded only) */}
        <AnimatePresence initial={false}>
          {expanded && onToggle ? (
            <motion.button
              key="collapse-btn"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.1 }}
              type="button"
              onClick={onToggle}
              title="Collapse sidebar"
              className="flex h-6 w-6 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
            >
              <ChevronsLeft size={14} strokeWidth={1.5} />
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>

      {/* Expand toggle (collapsed only) */}
      {!expanded && onToggle ? (
        <div className="flex justify-center pt-2 pb-1">
          <button
            type="button"
            onClick={onToggle}
            title="Expand sidebar"
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
          >
            <ChevronsRight size={14} strokeWidth={1.5} />
          </button>
        </div>
      ) : null}

      {/* ── Main nav ── */}
      <div className={cn("mt-2 flex flex-col gap-0.5", railPx)}>
        <NavItem
          icon={IconFolder}
          label="Projects"
          active={projectsActive}
          expanded={expanded}
          href="/home"
          badge={projects.length}
        />
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* ── Bottom: Search + Settings + Avatar ── */}
      <div
        className={cn(
          "flex flex-col gap-0.5 border-t border-border-subtle pt-2 pb-3",
          railPx
        )}
      >
        {/* Search / Cmd+K */}
        <button
          type="button"
          onClick={onCmdK}
          title={!expanded ? "Search (⌘K)" : undefined}
          className={cn(
            "group flex h-7 w-full items-center rounded-[4px] text-text-secondary transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
            expanded ? "px-2 gap-1.5" : "justify-center px-0"
          )}
        >
          <IconSearch
            size={15}
            strokeWidth={1.1}
            className="shrink-0 text-text-muted transition-colors duration-(--duration-fast) group-hover:text-text-primary"
          />
          <AnimatePresence initial={false}>
            {expanded ? (
              <motion.span
                key="search-label"
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: "auto" }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ duration: 0.15 }}
                className="flex min-w-0 flex-1 items-center justify-between overflow-hidden whitespace-nowrap text-[12px] leading-none text-inherit"
              >
                Search
                <kbd className="ml-2 rounded-[2px] border border-border bg-[var(--inspector-control-bg)] px-1 py-0.5 font-mono text-[10px] text-text-muted">
                  ⌘K
                </kbd>
              </motion.span>
            ) : null}
          </AnimatePresence>
        </button>

        {/* Settings */}
        <NavItem
          icon={IconSettings}
          label="Settings"
          active={pathname === "/settings" || pathname.startsWith("/settings/")}
          expanded={expanded}
          href="/settings"
        />

        {/* User row */}
        <Link
          href="/settings"
          title={!expanded ? profile.name : undefined}
          className={cn(
            "flex h-9 items-center rounded-[4px] transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
            expanded ? "gap-1.5 px-2" : "justify-center px-0"
          )}
        >
          <UserAvatar size={24} initials={profile.initials} />
          <AnimatePresence initial={false}>
            {expanded ? (
              <motion.span
                key="user-label"
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: "auto" }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ duration: 0.15 }}
                className="min-w-0 truncate whitespace-nowrap text-[12px] font-medium leading-tight text-text-primary"
              >
                {profile.name}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </Link>
      </div>
    </div>
  );
}

// ─── Canvas Sidebar Content ─────────────────────────────────────────────────

function CanvasSidebarContent({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle?: () => void;
}) {
  const ctx = useCanvasStage();
  const pathname = usePathname();
  const railPx = expanded ? "px-3" : "px-1.5";

  const items = [
    {
      label: "Collect",
      icon: Layers,
      stage: "collect" as const,
      activeStages: ["collect"] as string[],
    },
    {
      label: "Compose",
      icon: Wand2,
      stage: "compose" as const,
      activeStages: ["compose"] as string[],
    },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* ── Logo area ── */}
      <div
        className={cn(
          "flex h-[52px] shrink-0 items-center border-b border-border-subtle",
          expanded ? "justify-between px-3" : "justify-center px-0"
        )}
      >
        <Link
          href="/home"
          aria-label="Studio OS Home"
          className="flex shrink-0 items-center gap-2.5"
        >
          <LogoMark size={expanded ? 32 : 24} />
          <AnimatePresence initial={false}>
            {expanded ? (
              <motion.span
                key="canvas-wordmark"
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: "auto" }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ duration: 0.15 }}
                className="studio-os-wordmark overflow-hidden whitespace-nowrap text-[15px] text-text-primary"
              >
                studio OS
              </motion.span>
            ) : null}
          </AnimatePresence>
        </Link>

        {expanded && onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            title="Collapse sidebar"
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
          >
            <ChevronsLeft size={14} strokeWidth={1.5} />
          </button>
        ) : null}
      </div>

      {!expanded && onToggle ? (
        <div className="flex justify-center pt-2 pb-1">
          <button
            type="button"
            onClick={onToggle}
            title="Expand sidebar"
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-text-muted transition-colors duration-(--duration-fast) hover:bg-[var(--inspector-control-bg)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
          >
            <ChevronsRight size={14} strokeWidth={1.5} />
          </button>
        </div>
      ) : null}

      {/* Canvas stage nav */}
      <div className={cn("mt-2 flex flex-col gap-0.5", railPx)}>
        {items.map(({ label, icon, stage, activeStages }) => {
          const isActive = ctx ? activeStages.includes(ctx.stage) : false;
          const isAvailable = ctx
            ? (ctx.availability[stage]?.available ?? true)
            : true;
          const tooltip = ctx?.availability[stage]?.tooltip;

          return (
            <NavItem
              key={stage}
              icon={icon}
              label={label}
              active={isActive}
              disabled={!isAvailable}
              expanded={expanded}
              tooltip={tooltip}
              onClick={() => {
                if (ctx && isAvailable) ctx.setStage(stage);
              }}
            />
          );
        })}
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Settings at bottom */}
      <div
        className={cn("border-t border-border-subtle pt-2 pb-3", railPx)}
      >
        <NavItem
          icon={IconSettings}
          label="Settings"
          active={pathname === "/settings" || pathname.startsWith("/settings/")}
          expanded={expanded}
          href="/settings"
        />
      </div>
    </div>
  );
}

// ─── Main Sidebar ─────────────────────────────────────────────────────────────

const COLLAPSED_WIDTH = 48;
const EXPANDED_WIDTH = 240;

export function Sidebar() {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [desktopExpanded, setDesktopExpanded] = React.useState(true);
  const pathname = usePathname();
  const reduceMotion = useReducedMotion();

  const isCanvasRoute =
    pathname === "/canvas" ||
    pathname.startsWith("/canvas/") ||
    pathname === "/canvas-v1" ||
    pathname.startsWith("/canvas-v1/");

  React.useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  function fireCmdK() {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
  }

  const toggleDesktop = React.useCallback(() => {
    setDesktopExpanded((prev) => !prev);
  }, []);

  return (
    <>
      {/* ── Desktop sidebar ── */}
      <motion.aside
        className={cn(
          "relative z-20 my-3 ml-3 hidden shrink-0 flex-col self-stretch overflow-hidden md:flex",
          "surface-float rounded-panel"
        )}
        animate={{ width: desktopExpanded ? EXPANDED_WIDTH : COLLAPSED_WIDTH }}
        transition={{ duration: reduceMotion ? 0 : 0.2, ease: "easeOut" }}
      >
        {isCanvasRoute ? (
          <CanvasSidebarContent
            expanded={desktopExpanded}
            onToggle={toggleDesktop}
          />
        ) : (
          <DashboardSidebarContent
            expanded={desktopExpanded}
            onCmdK={fireCmdK}
            onToggle={toggleDesktop}
          />
        )}
      </motion.aside>

      {/* ── Mobile hamburger trigger ── */}
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="Open sidebar"
        className={cn(
          "surface-float fixed top-4 left-4 z-50 flex h-9 w-9 items-center justify-center text-text-muted transition-colors duration-(--duration-fast) hover:text-accent-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50 md:hidden",
          mobileOpen && "pointer-events-none opacity-0"
        )}
      >
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          className="h-4 w-4"
          aria-hidden
        >
          <path
            fillRule="evenodd"
            d="M3 5h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2zm0 4h14a1 1 0 010 2H3a1 1 0 010-2z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {/* ── Mobile overlay ── */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            key="mobile-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="md:hidden fixed inset-0 z-30 bg-black/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden
          />
        )}
      </AnimatePresence>

      {/* ── Mobile drawer (always expanded) ── */}
      <aside
        className={cn(
          "md:hidden fixed inset-y-0 left-0 z-40 flex flex-col",
          "surface-overlay !rounded-none !border-y-0 !border-l-0",
          "transform transition-transform duration-(--duration-base) ease-out",
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        )}
        style={{ width: EXPANDED_WIDTH }}
      >
        {isCanvasRoute ? (
          <CanvasSidebarContent expanded />
        ) : (
          <DashboardSidebarContent
            expanded
            onCmdK={() => {
              setMobileOpen(false);
              fireCmdK();
            }}
          />
        )}
      </aside>
    </>
  );
}
