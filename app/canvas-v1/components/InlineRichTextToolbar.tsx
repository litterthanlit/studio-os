"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import {
  Bold,
  Code,
  Italic,
  Link2,
  RemoveFormatting,
  Strikethrough,
  Underline,
} from "lucide-react";
import {
  isSafeSpanColor,
  sanitizeSpanHref,
  type ActiveMarksSummary,
  type TextSpanMarkKey,
} from "@/lib/canvas/rich-text";
import { STUDIO_INSPECTOR_ROOT_PROPS } from "../hooks/canvas-keyboard-scope";

export type InlineRichTextToolbarProps = {
  open: boolean;
  anchorRect: { top: number; left: number; width: number; height: number; bottom?: number } | null;
  activeMarks: ActiveMarksSummary;
  onToggleMark: (key: TextSpanMarkKey) => void;
  onSetColor: (color: string | undefined) => void;
  onSetHref: (href: string | undefined) => void;
  onClearFormatting: () => void;
  /** Disable inline links when the parent text node already owns a node-level href. */
  disableLinks?: boolean;
  /** Optional callback when a sub-popover input opens/closes so parent skips blur-commit while typing a URL or hex color. */
  onSubPopoverOpenChange?: (open: boolean) => void;
};

const COLOR_SWATCHES = [
  { hex: "#4B57DB", label: "Indigo" },
  { hex: "#E11D48", label: "Crimson" },
  { hex: "#059669", label: "Emerald" },
  { hex: "#D97706", label: "Amber" },
  { hex: "#7C3AED", label: "Violet" },
  { hex: "#0EA5E9", label: "Sky" },
  { hex: "#1A1A1A", label: "Ink" },
  { hex: "#FFFFFF", label: "White" },
] as const;

const VIEWPORT_PADDING = 12;
const DEFAULT_TOOLBAR_WIDTH = 280;

type SubPopover = "color" | "link" | null;

const MARK_BUTTONS: Array<{
  key: TextSpanMarkKey;
  label: string;
  title: string;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean }>;
}> = [
  { key: "bold", label: "Bold", title: "Bold (⌘B)", Icon: Bold },
  { key: "italic", label: "Italic", title: "Italic (⌘I)", Icon: Italic },
  { key: "underline", label: "Underline", title: "Underline (⌘U)", Icon: Underline },
  { key: "strikethrough", label: "Strikethrough", title: "Strikethrough (⌘⇧X)", Icon: Strikethrough },
  { key: "code", label: "Inline code", title: "Inline code (⌘E)", Icon: Code },
];

function normalizeCustomHexInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isSafeSpanColor(trimmed)) return trimmed;
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (isSafeSpanColor(withHash)) return withHash;
  return null;
}

export function InlineRichTextToolbar({
  open,
  anchorRect,
  activeMarks,
  onToggleMark,
  onSetColor,
  onSetHref,
  onClearFormatting,
  disableLinks = false,
  onSubPopoverOpenChange,
}: InlineRichTextToolbarProps) {
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const linkInputRef = React.useRef<HTMLInputElement>(null);
  const hexInputRef = React.useRef<HTMLInputElement>(null);

  const [subPopover, setSubPopover] = React.useState<SubPopover>(null);
  const [hexDraft, setHexDraft] = React.useState("");
  const [hexInvalid, setHexInvalid] = React.useState(false);
  const [hrefDraft, setHrefDraft] = React.useState("");
  const [hrefInvalid, setHrefInvalid] = React.useState(false);
  const [measuredWidth, setMeasuredWidth] = React.useState(DEFAULT_TOOLBAR_WIDTH);

  const subPopoverOpenReportedRef = React.useRef(false);
  const onSubPopoverOpenChangeRef = React.useRef(onSubPopoverOpenChange);

  React.useEffect(() => {
    onSubPopoverOpenChangeRef.current = onSubPopoverOpenChange;
  }, [onSubPopoverOpenChange]);

  const notifySubPopoverOpen = React.useCallback((isOpen: boolean) => {
    if (subPopoverOpenReportedRef.current === isOpen) return;
    subPopoverOpenReportedRef.current = isOpen;
    onSubPopoverOpenChangeRef.current?.(isOpen);
  }, []);

  const [prevOpen, setPrevOpen] = React.useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open && subPopover !== null) {
      setSubPopover(null);
      setHexInvalid(false);
      setHrefInvalid(false);
    }
  }

  const effectiveSubPopover: SubPopover =
    open && !(disableLinks && subPopover === "link") ? subPopover : null;

  const closeSubPopover = React.useCallback(() => {
    setSubPopover(null);
    setHexInvalid(false);
    setHrefInvalid(false);
    notifySubPopoverOpen(false);
  }, [notifySubPopoverOpen]);

  // Notify parent when toolbar closes while a sub-popover was reported open
  React.useEffect(() => {
    if (!open) {
      notifySubPopoverOpen(false);
    }
  }, [open, notifySubPopoverOpen]);

  // Clean up sub-popover notification on unmount
  React.useEffect(() => {
    return () => {
      if (subPopoverOpenReportedRef.current) {
        subPopoverOpenReportedRef.current = false;
        onSubPopoverOpenChangeRef.current?.(false);
      }
    };
  }, []);

  // Focus URL input cleanly whenever the link sub-popover opens
  React.useEffect(() => {
    if (effectiveSubPopover !== "link") return;
    const raf = requestAnimationFrame(() => {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [effectiveSubPopover]);

  // Measure actual toolbar width for accurate horizontal clamping
  React.useLayoutEffect(() => {
    if (!open || !toolbarRef.current) return;
    const rect = toolbarRef.current.getBoundingClientRect();
    if (rect.width > 0 && Math.abs(rect.width - measuredWidth) > 1) {
      setMeasuredWidth(rect.width);
    }
  }, [open, anchorRect, activeMarks.hasAnyMark, effectiveSubPopover, measuredWidth]);

  // Close sub-popover on outside mousedown (parent handles commit if outside textRef too)
  React.useEffect(() => {
    if (!open || effectiveSubPopover === null) return;
    const handleOutsideMouseDown = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        closeSubPopover();
      }
    };
    document.addEventListener("mousedown", handleOutsideMouseDown, true);
    return () => {
      document.removeEventListener("mousedown", handleOutsideMouseDown, true);
    };
  }, [open, effectiveSubPopover, closeSubPopover]);

  if (!open || !anchorRect || typeof document === "undefined") {
    return null;
  }

  const portalTarget =
    (document.querySelector(".editor-shell") as HTMLElement | null) ?? document.body;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440;
  const anchorBottom = anchorRect.bottom ?? anchorRect.top + anchorRect.height;
  const top =
    anchorRect.top < 52
      ? Math.round(anchorBottom + 8)
      : Math.round(anchorRect.top - 44);
  const desiredLeft = anchorRect.left + anchorRect.width / 2 - measuredWidth / 2;
  const maxLeft = Math.max(VIEWPORT_PADDING, viewportWidth - measuredWidth - VIEWPORT_PADDING);
  const left = Math.round(Math.min(maxLeft, Math.max(VIEWPORT_PADDING, desiredLeft)));

  const preventFocusLoss = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const stopPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const toggleColorPopover = () => {
    if (effectiveSubPopover === "color") {
      closeSubPopover();
    } else {
      setHexDraft(activeMarks.color ?? "");
      setHexInvalid(false);
      setSubPopover("color");
      // Keep contentEditable focused until user explicitly clicks the custom hex input.
      notifySubPopoverOpen(false);
    }
  };

  const toggleLinkPopover = () => {
    if (disableLinks) return;
    if (effectiveSubPopover === "link") {
      closeSubPopover();
    } else {
      setHrefDraft(activeMarks.href ?? "");
      setHrefInvalid(false);
      notifySubPopoverOpen(true);
      setSubPopover("link");
    }
  };

  const applyCustomHex = () => {
    const normalized = normalizeCustomHexInput(hexDraft);
    if (!normalized) {
      setHexInvalid(true);
      return;
    }
    setHexInvalid(false);
    onSetColor(normalized);
    closeSubPopover();
  };

  const applyLink = () => {
    const safe = sanitizeSpanHref(hrefDraft);
    if (!safe) {
      setHrefInvalid(true);
      return;
    }
    setHrefInvalid(false);
    onSetHref(safe);
    closeSubPopover();
  };

  const removeLink = () => {
    onSetHref(undefined);
    closeSubPopover();
  };

  const isHrefValid = Boolean(sanitizeSpanHref(hrefDraft));
  const activeColorLower = activeMarks.color?.trim().toLowerCase() ?? null;

  return createPortal(
    <div
      ref={toolbarRef}
      {...STUDIO_INSPECTOR_ROOT_PROPS}
      data-inline-rich-text-toolbar="true"
      role="toolbar"
      aria-label="Text formatting"
      onPointerDown={stopPointer}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: "fixed",
        top,
        left,
        zIndex: 10050,
      }}
      className="flex flex-col items-center select-none"
    >
      {/* Primary formatting bar */}
      <div
        className="h-9 px-1.5 flex items-center gap-0.5 rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)]"
        style={{ boxShadow: "var(--pill-shadow)" }}
      >
        {MARK_BUTTONS.map(({ key, label, title, Icon }) => {
          const active = activeMarks[key];
          return (
            <button
              key={key}
              type="button"
              aria-label={label}
              title={title}
              aria-pressed={active}
              onMouseDown={preventFocusLoss}
              onPointerDown={stopPointer}
              onClick={() => onToggleMark(key)}
              className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] transition-colors outline-none ${
                active
                  ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon size={14} strokeWidth={2} aria-hidden />
            </button>
          );
        })}

        <div className="mx-1 h-4 w-px bg-[var(--dock-border)]" aria-hidden />

        {/* Text highlight color button */}
        <button
          type="button"
          aria-label="Text highlight color"
          title="Text color"
          aria-expanded={effectiveSubPopover === "color"}
          onMouseDown={preventFocusLoss}
          onPointerDown={stopPointer}
          onClick={toggleColorPopover}
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] transition-colors outline-none ${
            effectiveSubPopover === "color" || activeMarks.color
              ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span
            className="block h-3 w-3 rounded-[4px] border border-[var(--inspector-control-border)]"
            style={{ backgroundColor: activeMarks.color ?? "currentColor" }}
            aria-hidden
          />
        </button>

        {/* Inline link button */}
        <button
          type="button"
          aria-label="Inline link"
          title={disableLinks ? "Node already has a link" : "Inline link"}
          disabled={disableLinks}
          aria-pressed={!disableLinks && Boolean(activeMarks.href)}
          aria-expanded={!disableLinks && effectiveSubPopover === "link"}
          onMouseDown={preventFocusLoss}
          onPointerDown={stopPointer}
          onClick={toggleLinkPopover}
          className={`flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors outline-none ${
            disableLinks
              ? "cursor-not-allowed text-[var(--text-muted)] opacity-45"
              : effectiveSubPopover === "link" || Boolean(activeMarks.href)
                ? "cursor-pointer bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                : "cursor-pointer text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Link2 size={14} strokeWidth={2} aria-hidden />
        </button>

        {/* Clear inline formatting */}
        {activeMarks.hasAnyMark && (
          <button
            type="button"
            aria-label="Clear inline formatting"
            title="Clear inline formatting"
            onMouseDown={preventFocusLoss}
            onPointerDown={stopPointer}
            onClick={() => {
              closeSubPopover();
              onClearFormatting();
            }}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] outline-none"
          >
            <RemoveFormatting size={14} strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>

      {/* Color swatch & custom hex sub-popover */}
      {effectiveSubPopover === "color" && (
        <div
          className="mt-1.5 flex flex-col gap-2 rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-2"
          style={{ boxShadow: "var(--pill-shadow)" }}
        >
          <div className="flex items-center gap-1.5">
            {COLOR_SWATCHES.map(({ hex, label }) => {
              const isSelected = activeColorLower === hex.toLowerCase();
              return (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Set text color ${label}`}
                  title={`${label} (${hex})`}
                  aria-pressed={isSelected}
                  onMouseDown={preventFocusLoss}
                  onPointerDown={stopPointer}
                  onClick={() => onSetColor(hex)}
                  className={`h-5 w-5 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] transition-transform hover:scale-105 outline-none ${
                    isSelected ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--dock-bg)]" : ""
                  }`}
                  style={{ backgroundColor: hex }}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              ref={hexInputRef}
              type="text"
              value={hexDraft}
              placeholder="#4B57DB"
              aria-label="Custom text color hex"
              aria-invalid={hexInvalid}
              onMouseDown={(e) => {
                e.stopPropagation();
                notifySubPopoverOpen(true);
              }}
              onPointerDown={stopPointer}
              onFocus={() => notifySubPopoverOpen(true)}
              onChange={(e) => {
                setHexDraft(e.target.value);
                if (hexInvalid) setHexInvalid(false);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyCustomHex();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeSubPopover();
                }
              }}
              className={`h-6 w-24 rounded-[4px] border bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ${
                hexInvalid
                  ? "border-[#E11D48]"
                  : "border-[var(--inspector-control-border)] focus:border-[var(--accent)]"
              }`}
            />
            <button
              type="button"
              onMouseDown={preventFocusLoss}
              onPointerDown={stopPointer}
              onClick={applyCustomHex}
              className="h-6 cursor-pointer rounded-[4px] bg-[var(--accent)] px-2 text-[11px] font-medium text-[#FFFFFF] transition-opacity hover:opacity-90 outline-none"
            >
              Apply
            </button>
            <button
              type="button"
              onMouseDown={preventFocusLoss}
              onPointerDown={stopPointer}
              onClick={() => {
                onSetColor(undefined);
                closeSubPopover();
              }}
              className="h-6 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] outline-none"
            >
              Reset
            </button>
          </div>
        </div>
      )}

      {/* Inline link URL sub-popover */}
      {effectiveSubPopover === "link" && (
        <div
          className="mt-1.5 flex flex-col gap-1 rounded-[8px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-2"
          style={{ boxShadow: "var(--pill-shadow)" }}
        >
          <div className="flex items-center gap-1.5">
            <input
              ref={linkInputRef}
              type="url"
              value={hrefDraft}
              placeholder="https://..."
              aria-label="Inline link URL"
              aria-invalid={hrefInvalid}
              onMouseDown={(e) => {
                e.stopPropagation();
                notifySubPopoverOpen(true);
              }}
              onPointerDown={stopPointer}
              onFocus={() => notifySubPopoverOpen(true)}
              onChange={(e) => {
                setHrefDraft(e.target.value);
                if (hrefInvalid) setHrefInvalid(false);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeSubPopover();
                }
              }}
              className={`h-6 w-48 rounded-[4px] border bg-[var(--inspector-control-bg)] px-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ${
                hrefInvalid
                  ? "border-[#E11D48]"
                  : "border-[var(--inspector-control-border)] focus:border-[var(--accent)]"
              }`}
            />
            <button
              type="button"
              disabled={!isHrefValid}
              onMouseDown={preventFocusLoss}
              onPointerDown={stopPointer}
              onClick={applyLink}
              className="h-6 cursor-pointer rounded-[4px] bg-[var(--accent)] px-2 text-[11px] font-medium text-[#FFFFFF] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 outline-none"
            >
              Apply
            </button>
            {activeMarks.href && (
              <button
                type="button"
                onMouseDown={preventFocusLoss}
                onPointerDown={stopPointer}
                onClick={removeLink}
                className="h-6 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] outline-none"
              >
                Remove
              </button>
            )}
          </div>
          {hrefInvalid && (
            <span className="text-[10px] text-[#E11D48]">
              Enter a valid https://, http://, mailto:, tel:, /, or # link
            </span>
          )}
        </div>
      )}
    </div>,
    portalTarget,
  );
}
