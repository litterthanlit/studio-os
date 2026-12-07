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
import { IconSettings } from "@/app/canvas-v1/components/EditorIcons";
import { LogoMark } from "@/components/navigation/logo-mark";
import { useCanvasStage } from "@/lib/canvas-stage-context";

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

  React.useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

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
        <CanvasSidebarContent
          expanded={desktopExpanded}
          onToggle={toggleDesktop}
        />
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
        <CanvasSidebarContent expanded />
      </aside>
    </>
  );
}
