"use client";

/**
 * SpacingDiagram — Compact Paper/Figma inline X/Y padding with expandable T/R/B/L sides.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import { InspectorNumberInput } from "./InspectorField";
import { IconPadHorizontal, IconPadVertical, IconPaddingSides } from "../EditorIcons";
import type { DesignNodeStyle } from "@/lib/canvas/design-node";

type SpacingDiagramProps = {
  node?: { id: string };
  style: Partial<DesignNodeStyle>;
  onPaddingChange?: (side: "top" | "right" | "bottom" | "left", value: number | undefined) => void;
  onPaddingPatch?: (patch: Partial<NonNullable<DesignNodeStyle["padding"]>>) => void;
  onHistoryFlush: () => void;
  itemId?: string;
  nodeId?: string;
  nodeType?: string;
  onHistorySchedule?: (description: string) => void;
  hasOverride?: boolean;
  onResetOverride?: () => void;
};

export function SpacingDiagram({
  style,
  onPaddingChange,
  onPaddingPatch,
  onHistoryFlush,
  hasOverride,
  onResetOverride,
}: SpacingDiagramProps) {
  const padding = style.padding || {};
  const [expanded, setExpanded] = React.useState(false);

  const isXMixed = (padding.left ?? 0) !== (padding.right ?? 0);
  const isYMixed = (padding.top ?? 0) !== (padding.bottom ?? 0);
  const hasIndividualDiff = isXMixed || isYMixed;

  const xValue: number | "" = isXMixed ? "" : (padding.left ?? padding.right ?? "");
  const yValue: number | "" = isYMixed ? "" : (padding.top ?? padding.bottom ?? "");

  function handleAxisChange(axis: "x" | "y", raw: string) {
    const next = raw === "" ? undefined : Number(raw);
    if (axis === "x") {
      if (onPaddingPatch) {
        onPaddingPatch({ left: next, right: next });
      } else {
        onPaddingChange?.("left", next);
        onPaddingChange?.("right", next);
      }
      return;
    }
    if (onPaddingPatch) {
      onPaddingPatch({ top: next, bottom: next });
    } else {
      onPaddingChange?.("top", next);
      onPaddingChange?.("bottom", next);
    }
  }

  return (
    <div className="space-y-1.5">
      {/* Default compact single 26px row: X / Y + individual-sides toggle */}
      <div className="grid grid-cols-[1fr_1fr_24px] items-center gap-1.5">
        <div className="relative">
          <span
            data-field-leading
            className="pointer-events-none absolute left-[7px] top-1/2 z-10 flex -translate-y-1/2 text-[var(--text-muted)]"
            aria-hidden="true"
          >
            <IconPadHorizontal size={12} strokeWidth={1.1} />
          </span>
          <InspectorNumberInput
            aria-label="Horizontal padding (px)"
            value={xValue}
            placeholder={isXMixed ? "Mix" : "0"}
            min={0}
            onChange={(e) => handleAxisChange("x", e.target.value)}
            onBlur={onHistoryFlush}
            className="h-[26px] w-full pl-6 pr-2 text-right font-mono text-[11px] tabular-nums"
          />
        </div>

        <div className="relative">
          <span
            data-field-leading
            className="pointer-events-none absolute left-[7px] top-1/2 z-10 flex -translate-y-1/2 text-[var(--text-muted)]"
            aria-hidden="true"
          >
            <IconPadVertical size={12} strokeWidth={1.1} />
          </span>
          <InspectorNumberInput
            aria-label="Vertical padding (px)"
            value={yValue}
            placeholder={isYMixed ? "Mix" : "0"}
            min={0}
            onChange={(e) => handleAxisChange("y", e.target.value)}
            onBlur={onHistoryFlush}
            className="h-[26px] w-full pl-6 pr-2 text-right font-mono text-[11px] tabular-nums"
          />
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse individual padding sides" : "Edit individual padding sides"}
          title="Individual sides (T/R/B/L)"
          className={cn(
            "flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border transition-colors",
            expanded || hasIndividualDiff
              ? "border-[var(--accent)]/40 bg-[var(--accent-subtle)] text-[var(--accent-text)]"
              : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
          )}
        >
          <IconPaddingSides size={12} strokeWidth={1.1} />
        </button>
      </div>

      {/* Expanded compact 2x2 per-side T / R / B / L inputs */}
      {expanded && (
        <div className="grid grid-cols-2 gap-1.5">
          {(
            [
              { side: "top", short: "T", label: "Padding top (px)", val: padding.top ?? "" },
              { side: "right", short: "R", label: "Padding right (px)", val: padding.right ?? "" },
              { side: "bottom", short: "B", label: "Padding bottom (px)", val: padding.bottom ?? "" },
              { side: "left", short: "L", label: "Padding left (px)", val: padding.left ?? "" },
            ] as const
          ).map((field) => (
            <div key={field.side} className="relative">
              <span
                className="pointer-events-none absolute left-2 top-1/2 z-10 -translate-y-1/2 font-mono text-[9.5px] uppercase text-[var(--text-muted)]"
                aria-hidden="true"
              >
                {field.short}
              </span>
              <InspectorNumberInput
                aria-label={field.label}
                value={field.val}
                placeholder="0"
                min={0}
                onChange={(e) => {
                  const v = e.target.value;
                  onPaddingChange?.(field.side, v === "" ? undefined : Number(v));
                }}
                onBlur={onHistoryFlush}
                className="h-[24px] w-full pl-5 pr-2 text-right font-mono text-[11px] tabular-nums"
              />
            </div>
          ))}
        </div>
      )}

      {hasOverride && onResetOverride ? (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onResetOverride}
            className="cursor-pointer font-mono text-[10px] text-[var(--accent-text)] hover:underline"
          >
            Reset padding
          </button>
        </div>
      ) : null}
    </div>
  );
}
