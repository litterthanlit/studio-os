"use client";

/**
 * MotionSection — Native Motion & Hover Transition inspector section.
 *
 * Uses InspectorDrawerSection with `onEmptyClick` so clicking an empty Motion
 * row immediately attaches a default `fadeUp` entrance animation (matching
 * Fill / Border / Shadow / Effects UX).
 *
 * All mutations route through DesignNodeInspector's history-aware callbacks
 * (`PUSH_HISTORY` before mutation) and sanitize values via `lib/canvas/design-motion.ts`.
 */

import * as React from "react";
import { RotateCcw } from "lucide-react";
import type {
  DesignNodeStyle,
  MotionEasing,
  MotionPreset,
  MotionTrigger,
  MotionValue,
  TransitionValue,
} from "@/lib/canvas/design-node";
import {
  MOTION_EASINGS,
  MOTION_PRESETS,
  isLoopMotionPreset,
  sanitizeMotionValue,
  sanitizeTransitionValue,
} from "@/lib/canvas/design-motion";
import { InspectorDrawerSection } from "./InspectorDrawerSection";
import { InspectorSectionCluster } from "./InspectorSectionCluster";
import {
  InspectorGlyphNumberField,
  InspectorGlyphSelect,
  InspectorIconButton,
} from "./InspectorGlyphField";
import { InspectorSegmented } from "./InspectorSegmented";
import { IconMinus, IconPlus } from "../EditorIcons";
import { dispatchMotionReplay } from "../ComposeDocumentViewV6";

const DEFAULT_MOTION: MotionValue = {
  preset: "fadeUp",
  trigger: "mount",
  durationMs: 480,
  delayMs: 0,
  easing: "ease-out",
  distancePx: 18,
};

const ENTRANCE_PRESETS = MOTION_PRESETS.filter((p) => p.category === "entrance");
const LOOP_PRESETS = MOTION_PRESETS.filter((p) => p.category === "loop");

const TRIGGER_OPTIONS = [
  { value: "mount", label: "Mount" },
  { value: "hover", label: "Hover" },
  { value: "loop", label: "Loop" },
];

export type MotionSectionProps = {
  itemId: string;
  primaryNodeId: string;
  motion: MotionValue | undefined;
  transition: TransitionValue | undefined;
  isMultiSelect?: boolean;
  isMixedMotion?: boolean;
  hasMotionOverride?: boolean;
  hasTransitionOverride?: boolean;
  onResetMotionOverride?: () => void;
  onResetTransitionOverride?: () => void;
  overrideDot?: React.ReactNode;
  motionDisabled?: boolean;
  transitionDisabled?: boolean;
  onApplyImmediate: (patch: Partial<DesignNodeStyle>, description: string) => void;
  onUpdateStyle: (patch: Partial<DesignNodeStyle>) => void;
  onFlushHistory: () => void;
};

export function MotionSection({
  itemId,
  primaryNodeId,
  motion,
  transition,
  isMultiSelect = false,
  isMixedMotion = false,
  hasMotionOverride = false,
  hasTransitionOverride = false,
  onResetMotionOverride,
  onResetTransitionOverride,
  overrideDot,
  motionDisabled = false,
  transitionDisabled = false,
  onApplyImmediate,
  onUpdateStyle,
  onFlushHistory,
}: MotionSectionProps) {
  const safeMotion = React.useMemo(() => sanitizeMotionValue(motion), [motion]);
  const safeTransition = React.useMemo(() => sanitizeTransitionValue(transition), [transition]);
  const hasAnyMotion = Boolean(safeMotion || safeTransition || isMixedMotion);

  const presetMeta = React.useMemo(
    () => (safeMotion ? MOTION_PRESETS.find((p) => p.id === safeMotion.preset) : undefined),
    [safeMotion],
  );

  const effectiveTrigger: MotionTrigger = safeMotion
    ? (safeMotion.trigger ?? (isLoopMotionPreset(safeMotion.preset) ? "loop" : "mount"))
    : "mount";

  const defaultEasing: MotionEasing = safeMotion
    ? safeMotion.preset === "spin"
      ? "linear"
      : isLoopMotionPreset(safeMotion.preset)
        ? "ease-in-out"
        : "ease-out"
    : "ease-out";

  const hasDistance = presetMeta?.defaultDistancePx != null;

  const handleReplay = React.useCallback(() => {
    dispatchMotionReplay(itemId, primaryNodeId);
  }, [itemId, primaryNodeId]);

  const handleAddDefault = React.useCallback(() => {
    onApplyImmediate({ motion: { ...DEFAULT_MOTION } }, "Added motion");
  }, [onApplyImmediate]);

  const handleClearAll = React.useCallback(() => {
    onApplyImmediate({ motion: undefined, transition: undefined }, "Cleared motion");
  }, [onApplyImmediate]);

  const handlePresetChange = React.useCallback(
    (rawPreset: string) => {
      if (!rawPreset) {
        onApplyImmediate({ motion: undefined }, "Removed motion preset");
        return;
      }
      const nextPreset = rawPreset as MotionPreset;
      const meta = MOTION_PRESETS.find((p) => p.id === nextPreset);
      if (!meta) return;

      const prevIsLoop = safeMotion ? isLoopMotionPreset(safeMotion.preset) : false;
      const nextIsLoop = meta.category === "loop";
      const nextTrigger: MotionTrigger = nextIsLoop
        ? "loop"
        : safeMotion?.trigger === "hover"
          ? "hover"
          : "mount";

      const nextDuration =
        safeMotion && prevIsLoop === nextIsLoop
          ? (safeMotion.durationMs ?? meta.defaultDurationMs)
          : meta.defaultDurationMs;

      const nextEasing: MotionEasing =
        nextPreset === "spin"
          ? "linear"
          : safeMotion?.easing ?? (nextIsLoop ? "ease-in-out" : "ease-out");

      const nextMotion = sanitizeMotionValue({
        preset: nextPreset,
        trigger: nextTrigger,
        durationMs: nextDuration,
        delayMs: safeMotion?.delayMs ?? 0,
        easing: nextEasing,
        ...(meta.defaultDistancePx != null
          ? {
              distancePx:
                safeMotion?.distancePx != null && prevIsLoop === nextIsLoop
                  ? safeMotion.distancePx
                  : meta.defaultDistancePx,
            }
          : {}),
        ...(nextTrigger === "loop" ? { iterations: "infinite" as const } : {}),
      });

      if (nextMotion) {
        onApplyImmediate({ motion: nextMotion }, `Changed motion preset to ${meta.label}`);
      }
    },
    [onApplyImmediate, safeMotion],
  );

  const handleTriggerChange = React.useCallback(
    (nextTrigger: MotionTrigger) => {
      if (!safeMotion) return;
      const nextMotion = sanitizeMotionValue({
        ...safeMotion,
        trigger: nextTrigger,
        iterations: nextTrigger === "loop" ? "infinite" : 1,
      });
      if (nextMotion) {
        onApplyImmediate({ motion: nextMotion }, `Changed motion trigger to ${nextTrigger}`);
        if (nextTrigger !== "hover") {
          dispatchMotionReplay(itemId, primaryNodeId);
        }
      }
    },
    [itemId, onApplyImmediate, primaryNodeId, safeMotion],
  );

  const patchMotion = React.useCallback(
    (patch: Partial<MotionValue>, immediate = false, description = "Updated motion") => {
      if (!safeMotion) return;
      const next = sanitizeMotionValue({ ...safeMotion, ...patch });
      if (!next) return;
      if (immediate) {
        onApplyImmediate({ motion: next }, description);
      } else {
        onUpdateStyle({ motion: next });
      }
    },
    [onApplyImmediate, onUpdateStyle, safeMotion],
  );

  const patchTransition = React.useCallback(
    (patch: Partial<TransitionValue>, immediate = false, description = "Updated hover transition") => {
      const merged: TransitionValue = {
        property: safeTransition?.property ?? "all",
        durationMs: safeTransition?.durationMs ?? 200,
        easing: safeTransition?.easing ?? "ease-out",
        ...safeTransition,
        ...patch,
      };
      // Remove keys explicitly cleared to undefined
      (Object.keys(merged) as Array<keyof TransitionValue>).forEach((k) => {
        if (merged[k] === undefined) {
          delete merged[k];
        }
      });

      const hasHoverEffect =
        merged.hoverScale !== undefined ||
        merged.hoverTranslateY !== undefined ||
        merged.hoverOpacity !== undefined;

      const hasExplicitDuration = patch.durationMs !== undefined || safeTransition?.durationMs !== undefined;
      const sanitized =
        hasHoverEffect || hasExplicitDuration ? sanitizeTransitionValue(merged) : undefined;

      if (immediate) {
        onApplyImmediate({ transition: sanitized }, description);
      } else {
        onUpdateStyle({ transition: sanitized });
      }
    },
    [onApplyImmediate, onUpdateStyle, safeTransition],
  );

  const allDisabled = motionDisabled && transitionDisabled;

  return (
    <InspectorSectionCluster ariaLabel="Motion">
      <InspectorDrawerSection
        title="Motion"
        empty={!hasAnyMotion}
        onEmptyClick={handleAddDefault}
        emptyDisabled={motionDisabled}
        actions={
          !hasAnyMotion ? (
            <>
              {overrideDot}
              <InspectorIconButton
                label="Add motion"
                disabled={motionDisabled}
                onClick={handleAddDefault}
              >
                <IconPlus />
              </InspectorIconButton>
            </>
          ) : (
            <>
              {overrideDot}
              <button
                type="button"
                aria-label="Replay motion"
                title="Replay entrance animation on canvas"
                onClick={handleReplay}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
              >
                <RotateCcw size={11} strokeWidth={1.6} aria-hidden />
                <span>Replay</span>
              </button>
              <InspectorIconButton
                label="Clear motion"
                disabled={allDisabled}
                onClick={handleClearAll}
              >
                <IconMinus />
              </InspectorIconButton>
            </>
          )
        }
      >
        <div className="flex flex-col gap-2 px-4 pb-3">
          {isMultiSelect && isMixedMotion && (
            <div className="text-[11px] text-[var(--text-muted)]">Mixed motion across selection.</div>
          )}

          {/* Entrance / Loop Preset */}
          <InspectorGlyphSelect
            leading="Pr"
            label="Motion preset"
            value={safeMotion?.preset ?? ""}
            hasOverride={hasMotionOverride}
            onResetOverride={onResetMotionOverride}
            disabled={motionDisabled}
            onChange={(e) => handlePresetChange(e.target.value)}
          >
            <option value="">None (hover only)</option>
            <optgroup label="Entrance">
              {ENTRANCE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Loop">
              {LOOP_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </InspectorGlyphSelect>

          {safeMotion && (
            <>
              {/* Trigger segmented switch */}
              <InspectorSegmented
                value={effectiveTrigger}
                options={TRIGGER_OPTIONS}
                disabled={motionDisabled}
                onChange={(val) => handleTriggerChange(val as MotionTrigger)}
              />

              {/* Duration & Delay */}
              <div className="grid grid-cols-2 gap-1.5">
                <InspectorGlyphNumberField
                  leading="Du"
                  label="Motion duration"
                  unit="ms"
                  min={50}
                  max={10000}
                  step={50}
                  placeholder={String(presetMeta?.defaultDurationMs ?? 480)}
                  scrubOrigin={() => presetMeta?.defaultDurationMs ?? 480}
                  value={safeMotion.durationMs ?? ""}
                  hasOverride={hasMotionOverride}
                  onResetOverride={onResetMotionOverride}
                  disabled={motionDisabled}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === "") {
                      patchMotion({ durationMs: undefined });
                      return;
                    }
                    const n = Number(raw);
                    if (Number.isFinite(n)) patchMotion({ durationMs: n });
                  }}
                  onBlur={onFlushHistory}
                />
                <InspectorGlyphNumberField
                  leading="Dl"
                  label="Motion delay"
                  unit="ms"
                  min={0}
                  max={10000}
                  step={50}
                  placeholder="0"
                  scrubOrigin={() => 0}
                  value={safeMotion.delayMs ?? ""}
                  hasOverride={hasMotionOverride}
                  onResetOverride={onResetMotionOverride}
                  disabled={motionDisabled}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    if (raw === "") {
                      patchMotion({ delayMs: undefined });
                      return;
                    }
                    const n = Number(raw);
                    if (Number.isFinite(n)) patchMotion({ delayMs: n });
                  }}
                  onBlur={onFlushHistory}
                />
              </div>

              {/* Distance (directional/float presets) + Easing */}
              <div className={hasDistance ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-1"}>
                {hasDistance && (
                  <InspectorGlyphNumberField
                    leading="Dx"
                    label="Motion distance"
                    unit="px"
                    min={0}
                    max={240}
                    step={2}
                    placeholder={String(presetMeta?.defaultDistancePx ?? 18)}
                    scrubOrigin={() => presetMeta?.defaultDistancePx ?? 18}
                    value={safeMotion.distancePx ?? ""}
                    hasOverride={hasMotionOverride}
                    onResetOverride={onResetMotionOverride}
                    disabled={motionDisabled}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === "") {
                        patchMotion({ distancePx: undefined });
                        return;
                      }
                      const n = Number(raw);
                      if (Number.isFinite(n)) patchMotion({ distancePx: n });
                    }}
                    onBlur={onFlushHistory}
                  />
                )}
                <InspectorGlyphSelect
                  leading="Ea"
                  label="Motion easing"
                  value={safeMotion.easing ?? defaultEasing}
                  hasOverride={hasMotionOverride}
                  onResetOverride={onResetMotionOverride}
                  disabled={motionDisabled}
                  onChange={(e) => {
                    const easing = e.target.value as MotionEasing;
                    patchMotion({ easing }, true, "Changed motion easing");
                    if (effectiveTrigger !== "hover") {
                      dispatchMotionReplay(itemId, primaryNodeId);
                    }
                  }}
                >
                  {MOTION_EASINGS.map((ease) => (
                    <option key={ease.id} value={ease.id}>
                      {ease.label}
                    </option>
                  ))}
                </InspectorGlyphSelect>
              </div>
            </>
          )}

          {/* Compact Hover Transition sub-controls */}
          <div className="mt-0.5 border-t border-[var(--inspector-divider,var(--inspector-border))] pt-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Hover transition
              </span>
              {safeTransition && (
                <button
                  type="button"
                  disabled={transitionDisabled}
                  onClick={() => onApplyImmediate({ transition: undefined }, "Cleared hover transition")}
                  className="cursor-pointer rounded-[2px] px-1 text-[10px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <InspectorGlyphNumberField
                leading="Du"
                label="Hover duration"
                unit="ms"
                min={0}
                max={5000}
                step={25}
                placeholder="200"
                scrubOrigin={() => 200}
                value={safeTransition?.durationMs ?? ""}
                hasOverride={hasTransitionOverride}
                onResetOverride={onResetTransitionOverride}
                disabled={transitionDisabled}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (raw === "") {
                    patchTransition({ durationMs: undefined });
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isFinite(n)) patchTransition({ durationMs: n });
                }}
                onBlur={onFlushHistory}
              />
              <InspectorGlyphNumberField
                leading="Sc"
                label="Hover scale"
                min={0.5}
                max={1.5}
                step={0.01}
                placeholder="1.0"
                scrubOrigin={() => 1}
                value={safeTransition?.hoverScale ?? ""}
                hasOverride={hasTransitionOverride}
                onResetOverride={onResetTransitionOverride}
                disabled={transitionDisabled}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (raw === "") {
                    patchTransition({ hoverScale: undefined });
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isFinite(n)) patchTransition({ hoverScale: n });
                }}
                onBlur={onFlushHistory}
              />
              <InspectorGlyphNumberField
                leading="Y"
                label="Hover lift"
                unit="px"
                min={-48}
                max={48}
                step={1}
                placeholder="0"
                scrubOrigin={() => 0}
                value={safeTransition?.hoverTranslateY ?? ""}
                hasOverride={hasTransitionOverride}
                onResetOverride={onResetTransitionOverride}
                disabled={transitionDisabled}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (raw === "") {
                    patchTransition({ hoverTranslateY: undefined });
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isFinite(n)) patchTransition({ hoverTranslateY: n });
                }}
                onBlur={onFlushHistory}
              />
              <InspectorGlyphNumberField
                leading="Op"
                label="Hover opacity"
                unit="%"
                min={0}
                max={100}
                step={5}
                placeholder="100"
                scrubOrigin={() => 100}
                value={
                  safeTransition?.hoverOpacity != null
                    ? Math.round(safeTransition.hoverOpacity * 100)
                    : ""
                }
                hasOverride={hasTransitionOverride}
                onResetOverride={onResetTransitionOverride}
                disabled={transitionDisabled}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (raw === "") {
                    patchTransition({ hoverOpacity: undefined });
                    return;
                  }
                  const n = Number(raw);
                  if (Number.isFinite(n)) {
                    patchTransition({ hoverOpacity: Math.max(0, Math.min(100, n)) / 100 });
                  }
                }}
                onBlur={onFlushHistory}
              />
            </div>
          </div>
        </div>
      </InspectorDrawerSection>
    </InspectorSectionCluster>
  );
}
