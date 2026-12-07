"use client";

/**
 * Figma-style responsive Constraints control for Breakout (position: absolute) nodes.
 *
 * Left: a 64×64 tactile pin box with 4 edge pins (left/right/top/bottom) and a center toggle.
 * Right: stacked H / V `InspectorGlyphSelect` dropdowns covering Left, Right, Left & Right,
 * Center, and Scale (and Top, Bottom, Top & Bottom, Center, Scale).
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import type {
  HorizontalConstraint,
  NodeConstraints,
  VerticalConstraint,
} from "@/lib/canvas/constraints";
import { FORBIDDEN_FIELD_TITLE, InspectorGlyphSelect } from "./InspectorGlyphField";
import { OverrideResetDot } from "./InspectorLayerRow";

export type ConstraintsControlProps = {
  value: NodeConstraints;
  mixed?: boolean;
  mixedHorizontal?: boolean;
  mixedVertical?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  onChange: (patch: Partial<NodeConstraints>) => void;
};

const HORIZONTAL_OPTIONS: ReadonlyArray<{ value: HorizontalConstraint; label: string }> = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "left-right", label: "Left & Right" },
  { value: "center", label: "Center" },
  { value: "scale", label: "Scale" },
];

const VERTICAL_OPTIONS: ReadonlyArray<{ value: VerticalConstraint; label: string }> = [
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
  { value: "top-bottom", label: "Top & Bottom" },
  { value: "center", label: "Center" },
  { value: "scale", label: "Scale" },
];

function toggleLeftConstraint(
  current: HorizontalConstraint,
  mixed?: boolean
): HorizontalConstraint {
  if (mixed) return "left";
  if (current === "right") return "left-right";
  if (current === "left-right") return "right";
  if (current === "center" || current === "scale") return "left";
  return "left";
}

function toggleRightConstraint(
  current: HorizontalConstraint,
  mixed?: boolean
): HorizontalConstraint {
  if (mixed) return "right";
  if (current === "left") return "left-right";
  if (current === "left-right") return "left";
  if (current === "center" || current === "scale") return "right";
  return "right";
}

function toggleTopConstraint(
  current: VerticalConstraint,
  mixed?: boolean
): VerticalConstraint {
  if (mixed) return "top";
  if (current === "bottom") return "top-bottom";
  if (current === "top-bottom") return "bottom";
  if (current === "center" || current === "scale") return "top";
  return "top";
}

function toggleBottomConstraint(
  current: VerticalConstraint,
  mixed?: boolean
): VerticalConstraint {
  if (mixed) return "bottom";
  if (current === "top") return "top-bottom";
  if (current === "top-bottom") return "top";
  if (current === "center" || current === "scale") return "bottom";
  return "bottom";
}

export function ConstraintsControl({
  value,
  mixed,
  mixedHorizontal,
  mixedVertical,
  disabled,
  disabledReason,
  hasOverride,
  onResetOverride,
  onChange,
}: ConstraintsControlProps) {
  const resolvedDisabledReason = disabled ? (disabledReason ?? FORBIDDEN_FIELD_TITLE) : undefined;
  const isMixedH = Boolean(mixedHorizontal ?? mixed);
  const isMixedV = Boolean(mixedVertical ?? mixed);

  const leftActive = !isMixedH && (value.horizontal === "left" || value.horizontal === "left-right");
  const rightActive = !isMixedH && (value.horizontal === "right" || value.horizontal === "left-right");
  const topActive = !isMixedV && (value.vertical === "top" || value.vertical === "top-bottom");
  const bottomActive = !isMixedV && (value.vertical === "bottom" || value.vertical === "top-bottom");
  const hCenter = !isMixedH && value.horizontal === "center";
  const vCenter = !isMixedV && value.vertical === "center";
  const hScale = !isMixedH && value.horizontal === "scale";
  const vScale = !isMixedV && value.vertical === "scale";
  const centerActive = hCenter && vCenter;

  function commit(patch: Partial<NodeConstraints>) {
    if (disabled) return;
    const hUnchanged =
      patch.horizontal === undefined || (!isMixedH && patch.horizontal === value.horizontal);
    const vUnchanged =
      patch.vertical === undefined || (!isMixedV && patch.vertical === value.vertical);
    if (hUnchanged && vUnchanged) return;
    onChange(patch);
  }

  return (
    <div className="space-y-1.5 pt-0.5" data-constraints-control>
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-[var(--text-secondary)]">Constraints</span>
        {hasOverride && !disabled && onResetOverride && (
          <OverrideResetDot label="Constraints" onReset={onResetOverride} className="h-4" />
        )}
      </div>

      <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
        {/* 64×64 interactive Figma-style pin box */}
        <div
          data-constraints-pinbox
          data-disabled={disabled ? "true" : undefined}
          title={resolvedDisabledReason}
          className={cn(
            "relative h-16 w-16 shrink-0 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)]",
            disabled && "cursor-not-allowed opacity-50"
          )}
        >
          {/* Dashed crossbars for Scale mode */}
          {hScale && (
            <span
              aria-hidden
              className="pointer-events-none absolute left-1.5 right-1.5 top-1/2 -translate-y-1/2 border-t border-dashed border-[var(--accent)]"
            />
          )}
          {vScale && (
            <span
              aria-hidden
              className="pointer-events-none absolute bottom-1.5 left-1/2 top-1.5 -translate-x-1/2 border-l border-dashed border-[var(--accent)]"
            />
          )}

          {/* Left pin */}
          <button
            type="button"
            aria-label="Pin left"
            aria-pressed={leftActive}
            disabled={disabled}
            title={resolvedDisabledReason ?? "Pin left"}
            onClick={() =>
              commit({
                horizontal: toggleLeftConstraint(value.horizontal, isMixedH),
              })
            }
            className={cn(
              "group absolute left-[2px] top-1/2 flex h-5 w-[18px] -translate-y-1/2 items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-[2px] w-3 rounded-full transition-colors",
                leftActive
                  ? "bg-[var(--accent)]"
                  : hScale
                    ? "bg-transparent"
                    : "bg-[var(--text-muted)]/45 group-hover:bg-[var(--text-primary)]"
              )}
            />
          </button>

          {/* Right pin */}
          <button
            type="button"
            aria-label="Pin right"
            aria-pressed={rightActive}
            disabled={disabled}
            title={resolvedDisabledReason ?? "Pin right"}
            onClick={() =>
              commit({
                horizontal: toggleRightConstraint(value.horizontal, isMixedH),
              })
            }
            className={cn(
              "group absolute right-[2px] top-1/2 flex h-5 w-[18px] -translate-y-1/2 items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-[2px] w-3 rounded-full transition-colors",
                rightActive
                  ? "bg-[var(--accent)]"
                  : hScale
                    ? "bg-transparent"
                    : "bg-[var(--text-muted)]/45 group-hover:bg-[var(--text-primary)]"
              )}
            />
          </button>

          {/* Top pin */}
          <button
            type="button"
            aria-label="Pin top"
            aria-pressed={topActive}
            disabled={disabled}
            title={resolvedDisabledReason ?? "Pin top"}
            onClick={() =>
              commit({
                vertical: toggleTopConstraint(value.vertical, isMixedV),
              })
            }
            className={cn(
              "group absolute left-1/2 top-[2px] flex h-[18px] w-5 -translate-x-1/2 items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-3 w-[2px] rounded-full transition-colors",
                topActive
                  ? "bg-[var(--accent)]"
                  : vScale
                    ? "bg-transparent"
                    : "bg-[var(--text-muted)]/45 group-hover:bg-[var(--text-primary)]"
              )}
            />
          </button>

          {/* Bottom pin */}
          <button
            type="button"
            aria-label="Pin bottom"
            aria-pressed={bottomActive}
            disabled={disabled}
            title={resolvedDisabledReason ?? "Pin bottom"}
            onClick={() =>
              commit({
                vertical: toggleBottomConstraint(value.vertical, isMixedV),
              })
            }
            className={cn(
              "group absolute bottom-[2px] left-1/2 flex h-[18px] w-5 -translate-x-1/2 items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-3 w-[2px] rounded-full transition-colors",
                bottomActive
                  ? "bg-[var(--accent)]"
                  : vScale
                    ? "bg-transparent"
                    : "bg-[var(--text-muted)]/45 group-hover:bg-[var(--text-primary)]"
              )}
            />
          </button>

          {/* Center target rectangle (20×20px) */}
          <button
            type="button"
            aria-label="Center constraints"
            aria-pressed={centerActive}
            disabled={disabled}
            title={resolvedDisabledReason ?? "Center constraints"}
            onClick={() => {
              if (!isMixedH && !isMixedV && centerActive) {
                commit({ horizontal: "left", vertical: "top" });
              } else {
                commit({ horizontal: "center", vertical: "center" });
              }
            }}
            className={cn(
              "absolute left-1/2 top-1/2 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[2px] border bg-[var(--inspector-surface)] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
              centerActive || hScale || vScale
                ? "border-[var(--accent)]"
                : "border-dashed border-[var(--text-muted)]/55 hover:border-[var(--text-primary)]",
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            )}
          >
            {hCenter && (
              <span
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-1/2 h-[2px] w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)]"
              />
            )}
            {vCenter && (
              <span
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)]"
              />
            )}
          </button>
        </div>

        {/* Stacked H / V dropdowns */}
        <div className="min-w-0 space-y-1.5">
          <InspectorGlyphSelect
            leading="H"
            label="Horizontal constraint"
            value={isMixedH ? "" : value.horizontal}
            disabled={disabled}
            disabledReason={resolvedDisabledReason}
            onChange={(e) => {
              const nextH = e.target.value as HorizontalConstraint | "";
              if (!nextH) return;
              commit({ horizontal: nextH });
            }}
          >
            {isMixedH && (
              <option value="" disabled>
                Mixed
              </option>
            )}
            {HORIZONTAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </InspectorGlyphSelect>

          <InspectorGlyphSelect
            leading="V"
            label="Vertical constraint"
            value={isMixedV ? "" : value.vertical}
            disabled={disabled}
            disabledReason={resolvedDisabledReason}
            onChange={(e) => {
              const nextV = e.target.value as VerticalConstraint | "";
              if (!nextV) return;
              commit({ vertical: nextV });
            }}
          >
            {isMixedV && (
              <option value="" disabled>
                Mixed
              </option>
            )}
            {VERTICAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </InspectorGlyphSelect>
        </div>
      </div>
    </div>
  );
}
