"use client";

/**
 * The taste layer's pieces (inspector rebuild, step 4). What to show comes from the pure module
 * lib/taste/inspector-taste.ts; these only draw it.
 *
 * - TasteBadge: the accent dot (or a palette / type-scale token) inside a field. The source is a
 *   tooltip and visually hidden text whose id the field's input names in `aria-describedby`.
 * - TasteHintLine: one quiet panel line with the profile value as a fix. It never blocks an edit.
 * - TasteScalePicks: the spacing scale as a group of buttons above the padding fields.
 * - TasteTip: the line that says what the dots mean.
 *
 * Attributes read by scripts/inspector-taste-proof.ts: `data-taste-mark`, `data-taste-token`,
 * `data-taste-hint`, `data-taste-scale`, `data-taste-tip`.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import type { FieldTaste, SpacingScale, TasteHint } from "@/lib/taste/inspector-taste";

export type { FieldTaste };

/** The dot or token in a field; `id` is the description its input points to. */
export function TasteBadge({ taste, id }: { taste: FieldTaste; id: string }) {
  const description = taste.token
    ? `${taste.token}: ${taste.source}`
    : taste.source.charAt(0).toUpperCase() + taste.source.slice(1);
  return (
    <>
      {taste.token ? (
        <span
          data-taste-token={taste.token}
          title={description}
          aria-hidden
          className="min-w-0 shrink truncate whitespace-nowrap rounded-[2px] bg-[var(--accent-subtle)] px-[5px] py-px font-mono text-[10.5px] leading-[14px] text-[var(--accent-text)]"
        >
          {taste.token}
        </span>
      ) : (
        <span
          data-taste-mark
          title={description}
          aria-hidden
          className="ml-[2px] h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--accent)]"
        />
      )}
      <span id={id} className="sr-only">
        {description}
      </span>
    </>
  );
}

/** One quiet line: what the profile says, and its value as a one-click fix. */
export function TasteHintLine({
  hint,
  onFix,
  disabled,
  disabledReason,
}: {
  hint: TasteHint;
  onFix: () => void;
  disabled?: boolean;
  /** Tooltip on a disabled fix (a field an instance may not override). */
  disabledReason?: string;
}) {
  return (
    <div
      role="status"
      data-taste-hint={hint.field}
      className="flex items-center justify-between gap-1.5 rounded-[2px] bg-[var(--inspector-control-bg)] py-[5px] pl-2 pr-1.5 text-[11.5px] leading-[1.35] text-[var(--text-secondary)]"
    >
      <span className="min-w-0">
        <b className="font-medium text-[var(--text-primary)]">Off taste.</b> {hint.message}
      </span>
      <button
        type="button"
        aria-label={hint.fixAccessibleLabel}
        title={disabled ? disabledReason : hint.fixAccessibleLabel}
        disabled={disabled}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onFix();
        }}
        className="shrink-0 cursor-pointer whitespace-nowrap rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-bg)] px-2 py-[2px] text-[11.5px] text-[var(--text-primary)] outline-none hover:bg-[var(--inspector-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {hint.fixLabel}
      </button>
    </div>
  );
}

/** The spacing scale as quick picks; any typed number still works in the fields below. */
export function TasteScalePicks({
  scale,
  current,
  target,
  onPick,
  disabled,
}: {
  scale: SpacingScale;
  /** The value the picked sides share now, or null when they differ. */
  current: number | null;
  /** Which sides a pick writes, for the buttons' names ("all sides", "top and bottom"). */
  target: string;
  onPick: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={`Spacing scale, ${scale.label}, from your taste profile`}
      data-taste-scale
      className="flex gap-[2px]"
    >
      {scale.steps.map((step) => (
        <button
          key={step}
          type="button"
          aria-label={`Padding ${step}px, ${target}`}
          aria-pressed={current === step}
          disabled={disabled}
          onClick={() => onPick(step)}
          className={cn(
            "h-5 min-w-0 flex-1 cursor-pointer rounded-[2px] text-[11px] tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-50",
            current === step
              ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
              : "bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          )}
        >
          {step}
        </button>
      ))}
    </div>
  );
}

/** What the dots mean; shown once at the top when the selection has any. */
export function TasteTip() {
  return (
    <div data-taste-tip className="flex items-center gap-1.5 px-4 pb-1 pt-2 text-[11px] text-[var(--text-muted)]">
      <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--accent)]" aria-hidden />
      <span>Dots and tokens mark values from your taste profile. Hover one to see the source.</span>
    </div>
  );
}
