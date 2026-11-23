"use client";

/**
 * Framer-style Layout block: Type, Direction, Distribute, Align, Wrap, Gap (+ split),
 * grid template/rows, flex grow/shrink, overflow.
 */

import * as React from "react";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconGap,
  IconGrow,
  IconPaddingSides,
  IconStackH,
  IconStackV,
  type StudioIconComponent,
} from "@/components/icons/studio-icons";
import { cn } from "@/lib/utils";
import type { DesignNodeStyle } from "@/lib/canvas/design-node";
import {
  InspectorFieldRow,
  InspectorNumberInput,
  InspectorSelect,
  InspectorTextInput,
} from "./InspectorField";
import { InspectorSegmented } from "./InspectorSegmented";
import { GridTemplatePicker } from "./GridTemplatePicker";
import { InspectorDrawerSection } from "./InspectorDrawerSection";

type LayoutInspectorFramerProps = {
  style: DesignNodeStyle;
  applyImmediate: (patch: Partial<DesignNodeStyle>, description: string) => void;
  updateStyle: (patch: Partial<DesignNodeStyle>) => void;
  historyFlush: () => void;
  hasOverride: (property: keyof DesignNodeStyle) => boolean;
  resetOverride: (property: keyof DesignNodeStyle) => void;
  isForbiddenField: (field: string) => boolean;
  /** Padding / box spacing — rendered last inside Layout (e.g. SpacingDiagram). */
  trailingContent?: React.ReactNode;
};

const JUSTIFY_OPTIONS: { value: NonNullable<DesignNodeStyle["justifyContent"]>; label: string }[] = [
  { value: "flex-start", label: "Start" },
  { value: "center", label: "Center" },
  { value: "flex-end", label: "End" },
  { value: "space-between", label: "Space between" },
];

const ALIGN_OPTIONS: {
  value: NonNullable<DesignNodeStyle["alignItems"]>;
  Icon: StudioIconComponent;
  title: string;
}[] = [
  { value: "flex-start", Icon: IconAlignLeft, title: "Start" },
  { value: "center", Icon: IconAlignCenter, title: "Center" },
  { value: "flex-end", Icon: IconAlignRight, title: "End" },
  { value: "stretch", Icon: IconGrow, title: "Stretch" },
];

export function LayoutInspectorFramer({
  style,
  applyImmediate,
  updateStyle,
  historyFlush,
  hasOverride,
  resetOverride,
  isForbiddenField,
  trailingContent,
}: LayoutInspectorFramerProps) {
  const display = style.display ?? "flex";
  const isGrid = display === "grid";
  const isFlex = display === "flex";

  const gapValue = style.gap;
  const gapStr = String(gapValue ?? 0);
  const gapParts = typeof gapValue === "string" ? gapStr.split(/\s+/) : null;
  const rowGap = gapParts?.length === 2 ? Number(gapParts[0]) : Number(gapValue ?? 0);
  const colGap = gapParts?.length === 2 ? Number(gapParts[1]) : Number(gapValue ?? 0);
  const isSplit = gapParts?.length === 2;
  const uniformGap = Number.isFinite(rowGap) ? rowGap : 0;

  const justifyVal = style.justifyContent ?? "flex-start";
  const alignVal = style.alignItems ?? "stretch";
  const wrapVal = style.flexWrap === "wrap";

  return (
    <InspectorDrawerSection title="Layout">
      <div className="px-4 space-y-1.5 pb-3">
        <InspectorFieldRow label="Type" disabled={isForbiddenField("display")}>
          <InspectorSegmented
            value={display}
            options={[
              { value: "flex", label: "Stack" },
              { value: "grid", label: "Grid" },
            ]}
            onChange={(v) => applyImmediate({ display: v as "flex" | "grid" }, "Changed layout type")}
          />
        </InspectorFieldRow>

        {isFlex && (
          <InspectorFieldRow
            label="Direction"
            hasOverride={hasOverride("flexDirection")}
            onResetOverride={() => resetOverride("flexDirection")}
            disabled={isForbiddenField("flexDirection")}
          >
            <div
              className="flex items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] h-[26px] w-full"
              role="group"
              aria-label="Flex direction"
            >
              {(
                [
                  { value: "row", title: "Horizontal", Icon: IconStackH },
                  { value: "column", title: "Vertical", Icon: IconStackV },
                ] as const
              ).map(({ value, title, Icon }) => {
                const active = (style.flexDirection || "column") === value;
                return (
                  <button
                    key={value}
                    type="button"
                    title={title}
                    aria-label={title}
                    aria-pressed={active}
                    className={cn(
                      "flex-1 h-[20px] flex items-center justify-center rounded-[2px] transition-colors duration-100 cursor-pointer",
                      active
                        ? "bg-[var(--seg-active-bg)] text-[var(--accent-text)] shadow-[var(--shadow-xs)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    )}
                    onClick={() => applyImmediate({ flexDirection: value }, "Changed direction")}
                  >
                    <Icon size={13.5} strokeWidth={1.35} />
                  </button>
                );
              })}
            </div>
          </InspectorFieldRow>
        )}

        <InspectorFieldRow
          label="Distribute"
          hasOverride={hasOverride("justifyContent")}
          onResetOverride={() => resetOverride("justifyContent")}
          disabled={isForbiddenField("justifyContent")}
        >
          <InspectorSelect
            value={justifyVal}
            onChange={(e) => {
              const v = e.target.value as DesignNodeStyle["justifyContent"];
              applyImmediate({ justifyContent: v }, "Changed distribute");
            }}
          >
            {JUSTIFY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </InspectorSelect>
        </InspectorFieldRow>

        <InspectorFieldRow
          label="Align"
          hasOverride={hasOverride("alignItems")}
          onResetOverride={() => resetOverride("alignItems")}
          disabled={isForbiddenField("alignItems")}
        >
          <div
            className="flex items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px] h-[26px] w-full"
            role="group"
            aria-label="Align items"
          >
            {ALIGN_OPTIONS.map(({ value, Icon, title }) => {
              const active = alignVal === value;
              const isRow = isFlex && style.flexDirection === "row";
              return (
                <button
                  key={value}
                  type="button"
                  title={title}
                  aria-label={title}
                  aria-pressed={active}
                  className={cn(
                    "flex-1 h-[20px] flex items-center justify-center rounded-[2px] transition-colors duration-100 cursor-pointer",
                    active
                      ? "bg-[var(--seg-active-bg)] text-[var(--accent-text)] shadow-[var(--shadow-xs)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                  onClick={() => applyImmediate({ alignItems: value }, "Changed align")}
                >
                  <Icon size={13.5} strokeWidth={1.35} className={isRow ? "rotate-90" : undefined} />
                </button>
              );
            })}
          </div>
        </InspectorFieldRow>

        {isFlex && (
          <InspectorFieldRow
            label="Wrap"
            hasOverride={hasOverride("flexWrap")}
            onResetOverride={() => resetOverride("flexWrap")}
            disabled={isForbiddenField("flexWrap")}
          >
            <InspectorSegmented
              value={wrapVal ? "yes" : "no"}
              options={[
                { value: "yes", label: "Yes" },
                { value: "no", label: "No" },
              ]}
              onChange={(v) =>
                applyImmediate({ flexWrap: v === "yes" ? "wrap" : "nowrap" }, "Changed wrap")
              }
            />
          </InspectorFieldRow>
        )}

        <InspectorFieldRow
          label="Gap"
          hasOverride={hasOverride("gap")}
          onResetOverride={() => resetOverride("gap")}
          disabled={isForbiddenField("gap")}
        >
          <div className="flex items-center gap-1.5 w-full min-w-0">
            {isSplit ? (
              <>
                <div className="flex-1 min-w-0">
                  <InspectorNumberInput
                    value={rowGap}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      updateStyle({ gap: `${next} ${colGap}` });
                    }}
                    onBlur={() => historyFlush()}
                    min={0}
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <InspectorNumberInput
                    value={colGap}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      updateStyle({ gap: `${rowGap} ${next}` });
                    }}
                    onBlur={() => historyFlush()}
                    min={0}
                  />
                </div>
              </>
            ) : (
              <div className="flex-1 min-w-0 flex items-center gap-1.5">
                <InspectorNumberInput
                  value={uniformGap}
                  onChange={(e) => updateStyle({ gap: Number(e.target.value) || undefined })}
                  onBlur={() => historyFlush()}
                  min={0}
                />
                <input
                  type="range"
                  min={0}
                  max={120}
                  value={Math.min(120, Math.max(0, uniformGap))}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    updateStyle({ gap: n || undefined });
                  }}
                  onMouseUp={() => historyFlush()}
                  onKeyUp={() => historyFlush()}
                  className="w-14 shrink-0 h-1 accent-[var(--accent)] cursor-pointer"
                  aria-label="Gap"
                />
              </div>
            )}
            <button
              type="button"
              aria-pressed={isSplit}
              aria-label={isSplit ? "Uniform gap" : "Split row and column gap"}
              className={cn(
                "w-5 h-[26px] shrink-0 flex items-center justify-center rounded-[4px] transition-colors cursor-pointer",
                isSplit
                  ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)]"
              )}
              onClick={() => {
                if (isSplit) {
                  applyImmediate({ gap: rowGap }, "Set uniform gap");
                } else {
                  applyImmediate({ gap: `${uniformGap} ${uniformGap}` }, "Split gap");
                }
              }}
              title={isSplit ? "Uniform gap" : "Split row and column gap"}
            >
              {isSplit ? (
                <IconPaddingSides size={12.5} strokeWidth={1.35} />
              ) : (
                <IconGap size={12.5} strokeWidth={1.35} />
              )}
            </button>
          </div>
        </InspectorFieldRow>

        {isGrid && (
          <>
            {/* Full-width preset grid: label row + stacked picker (avoids cramming tall UI in one field row). */}
            <div
              className={cn(
                "flex flex-col gap-2 w-full",
                isForbiddenField("gridTemplate") && "opacity-50 pointer-events-none"
              )}
              title={isForbiddenField("gridTemplate") ? "Controlled by master component" : undefined}
            >
              <div className="flex items-start min-h-[26px] gap-2 py-0.5">
                <span
                  className={cn(
                    "w-[54px] shrink-0 pt-[5px] text-[10.5px] font-normal leading-tight flex items-center gap-1.5",
                    isForbiddenField("gridTemplate")
                      ? "text-[var(--text-placeholder)] opacity-60"
                      : "text-[var(--text-muted)]"
                  )}
                >
                  {hasOverride("gridTemplate") && !isForbiddenField("gridTemplate") && (
                    <button
                      type="button"
                      title="Overridden — click to reset to desktop"
                      className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0 hover:ring-2 hover:ring-[var(--accent-subtle)] transition-shadow"
                      onClick={(e) => {
                        e.stopPropagation();
                        resetOverride("gridTemplate");
                      }}
                    />
                  )}
                  Template
                </span>
              </div>
              <div className="w-full min-w-0">
                <GridTemplatePicker
                  value={style.gridTemplate || ""}
                  onChange={(v) => updateStyle({ gridTemplate: v })}
                  onCommit={() => historyFlush()}
                />
              </div>
            </div>

            <InspectorFieldRow
              label="Rows"
              hasOverride={hasOverride("gridTemplateRows")}
              onResetOverride={() => resetOverride("gridTemplateRows")}
            >
              <InspectorTextInput
                value={style.gridTemplateRows ?? ""}
                placeholder="auto"
                onChange={(e) => updateStyle({ gridTemplateRows: e.target.value || undefined })}
                onBlur={(e) => {
                  historyFlush();
                  const v = e.target.value;
                  applyImmediate(
                    { gridTemplateRows: v || undefined },
                    v ? `Set grid rows: ${v}` : "Remove grid rows"
                  );
                }}
              />
            </InspectorFieldRow>
          </>
        )}

        {isFlex && (
          <div className="flex gap-2">
            <InspectorFieldRow label="Grow" className="flex-1">
              <InspectorNumberInput
                value={style.flexGrow ?? 0}
                min={0}
                step={1}
                onChange={(e) => updateStyle({ flexGrow: Number(e.target.value) || 0 })}
                onBlur={() => historyFlush()}
              />
            </InspectorFieldRow>
            <InspectorFieldRow label="Shrink" className="flex-1">
              <InspectorNumberInput
                value={style.flexShrink ?? 1}
                min={0}
                step={1}
                onChange={(e) => updateStyle({ flexShrink: Number(e.target.value) })}
                onBlur={() => historyFlush()}
              />
            </InspectorFieldRow>
          </div>
        )}

        {trailingContent != null ? (
          <div className="border-t border-[var(--inspector-border)] pt-3 mt-1">{trailingContent}</div>
        ) : null}

      </div>
    </InspectorDrawerSection>
  );
}
