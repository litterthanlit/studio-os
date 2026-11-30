"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Link2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { STUDIO_INSPECTOR_ROOT_PROPS } from "../../hooks/canvas-keyboard-scope";

const POPOVER_WIDTH = 196;
const VIEWPORT_PADDING = 8;

export type NumericTokenOption = {
  id: string;
  name: string;
  cssVar: string;
  resolvedValue: number;
};

export type TokenBindPopoverProps = {
  label: string;
  tokens: NumericTokenOption[];
  boundTokenId: string | null;
  disabled?: boolean;
  onBind: (tokenId: string | null) => void;
};

export function TokenBindPopover({
  label,
  tokens,
  boundTokenId,
  disabled = false,
  onBind,
}: TokenBindPopoverProps) {
  const [open, setOpen] = React.useState(false);
  const [position, setPosition] = React.useState<{ top: number; left: number } | null>(null);
  const [triggerEl, setTriggerEl] = React.useState<HTMLButtonElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const dialogId = React.useId();

  const setTriggerNode = React.useCallback((node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    setTriggerEl(node);
  }, []);

  const boundToken = React.useMemo(
    () => (boundTokenId ? tokens.find((t) => t.id === boundTokenId) ?? null : null),
    [boundTokenId, tokens],
  );

  const updatePosition = React.useCallback(() => {
    const el = triggerRef.current;
    if (!open || !el) return;

    const anchorRect =
      typeof el.getBoundingClientRect === "function"
        ? el.getBoundingClientRect()
        : { top: 0, bottom: 24, left: 0, right: 24, width: 24, height: 24 };
    const viewportW = typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1024;
    const viewportH = typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 768;
    const maxHeight = Math.max(120, viewportH - VIEWPORT_PADDING * 2);
    const popoverWidth = popoverRef.current?.offsetWidth || POPOVER_WIDTH;
    const rawHeight = popoverRef.current?.offsetHeight || Math.min(240, 44 + tokens.length * 28);
    const popoverHeight = Math.min(rawHeight, maxHeight);

    let left = anchorRect.right - popoverWidth;
    left = Math.max(
      VIEWPORT_PADDING,
      Math.min(left, viewportW - popoverWidth - VIEWPORT_PADDING),
    );

    let top = anchorRect.bottom + 6;
    if (top + popoverHeight > viewportH - VIEWPORT_PADDING) {
      top = anchorRect.top - popoverHeight - 6;
    }
    top = Math.max(
      VIEWPORT_PADDING,
      Math.min(top, viewportH - popoverHeight - VIEWPORT_PADDING),
    );

    setPosition({ top, left });
  }, [open, tokens.length]);

  React.useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  React.useEffect(() => {
    if (!open) return;
    const handleResize = () => updatePosition();
    const handleScroll = (event: Event) => {
      if (event.target === popoverRef.current) return;
      updatePosition();
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, updatePosition]);

  React.useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  const isDisabled = disabled || tokens.length === 0;
  const portalTarget =
    open && typeof document !== "undefined"
      ? ((triggerEl?.closest(".editor-shell") as HTMLElement | null) ?? document.body)
      : null;

  return (
    <>
      <button
        ref={setTriggerNode}
        type="button"
        aria-label={`Bind ${label} token`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        data-token-bind-trigger={label}
        data-bound-token={boundToken?.id}
        disabled={isDisabled}
        title={
          boundToken
            ? `${label}: ${boundToken.name} (${boundToken.cssVar}: ${boundToken.resolvedValue}px)`
            : `Bind ${label} token`
        }
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-45",
          boundToken
            ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
            : "text-[var(--text-muted)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
        )}
      >
        <Link2 className="h-[11px] w-[11px]" />
      </button>

      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={popoverRef}
            id={dialogId}
            role="dialog"
            aria-label={`${label} tokens`}
            data-token-bind-popover={label}
            {...STUDIO_INSPECTOR_ROOT_PROPS}
            style={{
              position: "fixed",
              top: position?.top ?? VIEWPORT_PADDING,
              left: position?.left ?? VIEWPORT_PADDING,
              width: POPOVER_WIDTH,
              maxHeight: `calc(100vh - ${VIEWPORT_PADDING * 2}px)`,
              boxShadow: "var(--float-shadow)",
            }}
            className="z-[100] overflow-y-auto rounded-[6px] border border-[var(--border-control,var(--inspector-control-border))] bg-[var(--card-bg)] p-2 text-[var(--text-primary)]"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
              <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--text-muted)]">
                {label} tokens
              </span>
              {boundToken && (
                <button
                  type="button"
                  onClick={() => {
                    onBind(null);
                    setOpen(false);
                    triggerRef.current?.focus({ preventScroll: true });
                  }}
                  className="cursor-pointer font-mono text-[9px] uppercase tracking-[0.12em] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
                >
                  Detach
                </button>
              )}
            </div>

            <div className="flex flex-col gap-0.5">
              {tokens.map((token) => {
                const isActive = token.id === boundTokenId;
                return (
                  <button
                    key={token.id}
                    type="button"
                    data-token-option={token.id}
                    aria-pressed={isActive}
                    title={`${token.cssVar}: ${token.resolvedValue}px`}
                    onClick={() => {
                      onBind(isActive ? null : token.id);
                      setOpen(false);
                      triggerRef.current?.focus({ preventScroll: true });
                    }}
                    className={cn(
                      "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
                      isActive
                        ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)]",
                    )}
                  >
                    <span className="min-w-0 truncate text-[11.5px] font-medium">
                      {token.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-80">
                      {token.resolvedValue}px
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          portalTarget,
        )}
    </>
  );
}
