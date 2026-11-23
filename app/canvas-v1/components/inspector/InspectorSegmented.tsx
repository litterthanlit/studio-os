"use client";

/**
 * InspectorSegmented — Fixed/Hug/Fill segmented control.
 *
 * Crisp 26px outer / 20px inner segmented group using semantic editor tokens.
 */

import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

const trackCls =
  "bg-[var(--inspector-control-bg)] border border-[var(--inspector-control-border)] rounded-[4px] p-[2px] gap-[2px] h-[26px] items-center";

const pillSelectedCls =
  "bg-[var(--seg-active-bg)] text-[var(--text-primary)] font-medium shadow-[var(--shadow-xs)]";

const pillSelectedIconCls =
  "bg-[var(--seg-active-bg)] text-[var(--accent-text)] font-medium shadow-[var(--shadow-xs)]";

const pillIdleCls =
  "text-[var(--text-muted)] hover:text-[var(--text-primary)]";

type SegmentOption = {
  value: string;
  label: string;
  icon?: LucideIcon;
};

type InspectorSegmentedProps = {
  value: string;
  options: SegmentOption[];
  onChange: (value: string) => void;
  className?: string;
  mixed?: boolean;
  /** Disables every segment (not focusable, not clickable). */
  disabled?: boolean;
};

export function InspectorSegmented({
  value,
  options,
  onChange,
  className,
  mixed,
  disabled,
}: InspectorSegmentedProps) {
  return (
    <div className={cn("flex w-full", trackCls, className)}>
      {options.map((opt) => {
        const isSelected = !mixed && value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            aria-pressed={isSelected}
            className={cn(
              "flex-1 h-[20px] min-h-0 rounded-[2px] px-1.5 text-[11px] font-medium text-center transition-colors duration-100 flex items-center justify-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed",
              isSelected
                ? opt.icon
                  ? pillSelectedIconCls
                  : pillSelectedCls
                : pillIdleCls
            )}
            onClick={() => onChange(opt.value)}
          >
            {opt.icon ? <opt.icon size={13} strokeWidth={1.75} /> : opt.label}
          </button>
        );
      })}
    </div>
  );
}

// ─── InspectorSegmentedSmall — Compact variant for tight spaces ──────────────

export function InspectorSegmentedSmall({
  value,
  options,
  onChange,
  className,
  mixed,
}: InspectorSegmentedProps) {
  return (
    <div className={cn("flex w-full", trackCls, className)}>
      {options.map((opt) => {
        const isSelected = !mixed && value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            className={cn(
              "flex-1 h-[20px] min-h-0 rounded-[2px] px-1 text-[10px] font-medium text-center transition-colors duration-100 flex items-center justify-center cursor-pointer",
              isSelected
                ? opt.icon
                  ? pillSelectedIconCls
                  : pillSelectedCls
                : pillIdleCls
            )}
            onClick={() => onChange(opt.value)}
          >
            {opt.icon ? <opt.icon size={12} strokeWidth={1.75} /> : opt.label}
          </button>
        );
      })}
    </div>
  );
}
