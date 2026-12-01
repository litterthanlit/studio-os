"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import {
  INTERACTION_STATE_LABELS,
  isSafeOutlineColor,
  type EditorInteractionState,
  type InteractionState,
} from "@/lib/canvas/interaction-states";
import { InspectorTextInput } from "./InspectorField";
import { InspectorGlyphNumberField, InspectorIconButton } from "./InspectorGlyphField";
import { IconMinus } from "../EditorIcons";

const STATE_TABS: readonly EditorInteractionState[] = ["default", "hover", "active", "focus"];

export type FocusRingPatch = {
  outlineColor?: string;
  outlineWidth?: number;
  outlineOffset?: number;
};

type StateSwitcherBarProps = {
  activeState: EditorInteractionState;
  definedStates: InteractionState[];
  onChangeState: (state: EditorInteractionState) => void;
  onResetState: (state: InteractionState) => void;
  hasOverrideForActiveState: boolean;
  outlineColor?: string;
  outlineWidth?: number;
  outlineOffset?: number;
  onChangeOutline?: (patch: FocusRingPatch, immediate?: boolean) => void;
  onFlushOutlineHistory?: () => void;
  onResetOutline?: () => void;
  onClearOutline?: () => void;
  hasOutlineOverride?: boolean;
  disabled?: boolean;
};

function normalizeColorForNativeInput(color?: string): string {
  if (!color) return "#4B57DB";
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return "#4B57DB";
}

function normalizeOutlineColorCandidate(raw: string): string {
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return trimmed;
}

export function StateSwitcherBar({
  activeState,
  definedStates,
  onChangeState,
  onResetState,
  hasOverrideForActiveState,
  outlineColor,
  outlineWidth,
  outlineOffset,
  onChangeOutline,
  onFlushOutlineHistory,
  onResetOutline,
  onClearOutline,
  hasOutlineOverride = false,
  disabled = false,
}: StateSwitcherBarProps) {
  const isEditingState = activeState !== "default";
  const definedSet = React.useMemo(() => new Set<InteractionState>(definedStates), [definedStates]);
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const revertedRef = React.useRef(false);
  const initialColorRef = React.useRef<string | undefined>(undefined);

  const hasFocusRing =
    Boolean(outlineColor && outlineColor.trim() !== "") ||
    (typeof outlineWidth === "number" && outlineWidth > 0);

  const [editingColorDraft, setEditingColorDraft] = React.useState<string | null>(null);
  const colorDraft = editingColorDraft ?? (outlineColor ?? "#4B57DB");

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % STATE_TABS.length;
    else if (e.key === "ArrowLeft") nextIndex = (index - 1 + STATE_TABS.length) % STATE_TABS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = STATE_TABS.length - 1;
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextState = STATE_TABS[nextIndex];
    onChangeState(nextState);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <div
      data-inspector-state-bar="true"
      className="border-b border-[var(--inspector-border)] px-3 py-2"
    >
      <div
        role="tablist"
        aria-label="Interaction state"
        className="flex items-center gap-0.5 rounded-[6px] border border-[var(--inspector-border)] bg-[var(--inspector-surface)] p-0.5"
      >
        {STATE_TABS.map((tabState, index) => {
          const isActive = activeState === tabState;
          const isNonDefault = tabState !== "default";
          const isDefined = isNonDefault && definedSet.has(tabState);
          const label = INTERACTION_STATE_LABELS[tabState];

          return (
            <button
              key={tabState}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-state-tab={tabState}
              disabled={disabled}
              onClick={() => onChangeState(tabState)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              className={cn(
                "relative flex h-6 min-w-0 flex-auto cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border px-1 text-[11px] leading-none transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50",
                isActive
                  ? isNonDefault
                    ? "border-[var(--accent)]/40 bg-[var(--accent)]/15 font-medium text-[var(--accent-text)]"
                    : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] font-medium text-[var(--text-primary)]"
                  : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              <span>{label}</span>
              {isDefined && (
                <span
                  aria-hidden="true"
                  data-state-defined={tabState}
                  className="h-[4px] w-[4px] shrink-0 rounded-full bg-[var(--accent)]"
                />
              )}
            </button>
          );
        })}
      </div>

      {isEditingState && (
        <div
          data-state-editing-strip={activeState}
          className="mt-2 flex items-center justify-between gap-2 rounded-[4px] border border-[var(--accent)]/25 bg-[var(--accent)]/8 px-2 py-1"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--accent)]"
            />
            <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
              Editing {INTERACTION_STATE_LABELS[activeState]} state
            </span>
          </div>
          {hasOverrideForActiveState && (
            <button
              type="button"
              disabled={disabled}
              aria-label={`Reset ${INTERACTION_STATE_LABELS[activeState]} state`}
              onClick={() => onResetState(activeState)}
              className="shrink-0 cursor-pointer rounded-[4px] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent)]/15 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Reset
            </button>
          )}
        </div>
      )}

      {activeState === "focus" && onChangeOutline && (
        <div className="mt-2" data-focus-ring-section="true">
          {!hasFocusRing ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">Focus ring</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChangeOutline(
                    { outlineColor: "#4B57DB", outlineWidth: 2, outlineOffset: 2 },
                    true,
                  )
                }
                className="h-6 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Add focus ring
              </button>
            </div>
          ) : (
            <div
              data-focus-ring-controls="true"
              className="space-y-1.5 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-surface)] p-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Focus ring
                </span>
                <InspectorIconButton
                  label="Clear focus ring"
                  disabled={disabled}
                  onClick={() => {
                    setEditingColorDraft(null);
                    if (onClearOutline) {
                      onClearOutline();
                    } else if (hasOutlineOverride && onResetOutline) {
                      onResetOutline();
                    } else {
                      onChangeOutline(
                        { outlineColor: "", outlineWidth: 0, outlineOffset: 0 },
                        true,
                      );
                    }
                  }}
                >
                  <IconMinus />
                </InspectorIconButton>
              </div>
              <div className="flex items-center gap-1.5">
                <label className="relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] focus-within:ring-1 focus-within:ring-[var(--accent)]">
                  <span
                    className="h-4 w-4 rounded-[2px] border border-black/15"
                    style={{ backgroundColor: outlineColor || "#4B57DB" }}
                  />
                  <input
                    type="color"
                    aria-label="Focus ring color picker"
                    disabled={disabled}
                    value={normalizeColorForNativeInput(outlineColor)}
                    onChange={(e) => {
                      setEditingColorDraft(null);
                      onChangeOutline({ outlineColor: e.target.value }, false);
                    }}
                    onBlur={() => onFlushOutlineHistory?.()}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                </label>
                <InspectorTextInput
                  aria-label="Focus ring color"
                  disabled={disabled}
                  value={colorDraft}
                  placeholder="#4B57DB"
                  className="min-w-0 flex-1 font-mono text-[11.5px]"
                  onFocus={() => {
                    initialColorRef.current = outlineColor ?? "";
                    revertedRef.current = false;
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setEditingColorDraft(next);
                    const trimmed = next.trim();
                    if (
                      /^#[0-9a-fA-F]{6}$/.test(trimmed) &&
                      isSafeOutlineColor(trimmed) &&
                      trimmed !== (outlineColor ?? "")
                    ) {
                      onChangeOutline({ outlineColor: trimmed }, false);
                    }
                  }}
                  onBlur={() => {
                    if (revertedRef.current) {
                      revertedRef.current = false;
                      initialColorRef.current = undefined;
                      return;
                    }
                    const candidate = normalizeOutlineColorCandidate(colorDraft);
                    setEditingColorDraft(null);
                    initialColorRef.current = undefined;
                    if (
                      candidate &&
                      isSafeOutlineColor(candidate) &&
                      candidate !== (outlineColor ?? "")
                    ) {
                      onChangeOutline({ outlineColor: candidate }, true);
                    } else {
                      onFlushOutlineHistory?.();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      revertedRef.current = true;
                      setEditingColorDraft(null);
                      const initial = initialColorRef.current;
                      if (initial !== undefined && initial !== (outlineColor ?? "")) {
                        onChangeOutline({ outlineColor: initial }, false);
                      }
                      onFlushOutlineHistory?.();
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <InspectorGlyphNumberField
                  leading="W"
                  label="Focus ring width"
                  unit="px"
                  min={0}
                  max={16}
                  disabled={disabled}
                  value={outlineWidth ?? 2}
                  placeholder="2"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    onChangeOutline({ outlineWidth: Number.isFinite(n) ? Math.max(0, Math.min(16, n)) : 0 }, false);
                  }}
                  onBlur={() => onFlushOutlineHistory?.()}
                />
                <InspectorGlyphNumberField
                  leading="O"
                  label="Focus ring offset"
                  unit="px"
                  min={-16}
                  max={32}
                  disabled={disabled}
                  value={outlineOffset ?? 2}
                  placeholder="2"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    onChangeOutline({ outlineOffset: Number.isFinite(n) ? Math.max(-16, Math.min(32, n)) : 0 }, false);
                  }}
                  onBlur={() => onFlushOutlineHistory?.()}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
