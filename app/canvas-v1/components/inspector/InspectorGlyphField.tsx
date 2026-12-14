"use client";

/**
 * Dense inspector fields (inspector rebuild, step 1).
 *
 * One 26px box per value: a 14px leading glyph or mono letter in the muted colour, the value,
 * then an optional static unit or a unit menu. No label column; the glyph names the field and
 * the input carries the accessible name.
 *
 * Shared behaviour with the older InspectorFieldRow:
 * - `hasOverride` turns the leading glyph into the reset control (accent colour plus a dot).
 *   Clicking it calls `onResetOverride`.
 * - `disabled` greys the field, disables its controls and titles it "Controlled by master
 *   component" (fields an instance may not override).
 *
 * The `data-inspector-field`, `data-field-leading`, `data-override-reset` and `data-unit-menu`
 * attributes are read by scripts/inspector-rows-proof.ts.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import { IconChevronDown } from "../EditorIcons";
import { InspectorNumberInput } from "./InspectorField";
import { TasteBadge, type FieldTaste } from "./InspectorTaste";

export const FORBIDDEN_FIELD_TITLE = "Controlled by master component";
const OVERRIDE_TITLE = "Overridden — click to reset to desktop";

export type InspectorUnitOption<T extends string = string> = {
  value: T;
  /** Menu entry text. */
  label: string;
  /** Text shown in the field when selected; defaults to `label`, "" shows only the chevron. */
  display?: string;
  disabled?: boolean;
};

export type InspectorUnitMenu<T extends string = string> = {
  value: T;
  options: ReadonlyArray<InspectorUnitOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** Disables the menu and says why (tooltip). */
  disabledReason?: string;
};

type ShellProps = {
  /** Glyph element, or a short mono letter such as "X" or "Aa". */
  leading?: React.ReactNode;
  /** Accessible name; also the leading glyph's tooltip. */
  label: string;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  disabled?: boolean;
  /** Tooltip while disabled; defaults to "Controlled by master component". */
  disabledReason?: string;
  /** Static unit after the value ("px", "%", "°"). */
  unit?: string;
  unitMenu?: InspectorUnitMenu;
  className?: string;
  title?: string;
  /** Taste mark or token for this value (lib/taste/inspector-taste.ts); its source describes the input. */
  taste?: FieldTaste;
  /** Id of the taste description; the wrapper puts it in its input's aria-describedby. */
  tasteId?: string;
  /**
   * Keep a fixed slot at the end for a taste token, holding the unit while there is none, so the
   * field never changes size as the value moves on and off a scale step.
   */
  tokenSlot?: boolean;
  children: React.ReactNode;
};

/** The id a field's input uses for its taste description, or undefined when it has none. */
function useTasteId(taste: FieldTaste | undefined) {
  const id = React.useId();
  return taste ? `taste-${id}` : undefined;
}

function Leading({
  leading,
  label,
  showReset,
  onReset,
  disabled,
}: {
  leading: React.ReactNode;
  label: string;
  disabled?: boolean;
  showReset: boolean;
  onReset?: () => void;
}) {
  const content =
    typeof leading === "string" ? (
      <span className="font-mono text-[11px] leading-none tracking-[-0.02em]">{leading}</span>
    ) : (
      leading
    );
  if (showReset) {
    return (
      <button
        type="button"
        data-field-leading
        data-override-reset
        title={OVERRIDE_TITLE}
        aria-label={`Reset ${label} override`}
        className="relative flex h-[18px] w-[14px] shrink-0 cursor-pointer items-center justify-center text-[var(--accent)]"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onReset?.();
        }}
      >
        {content}
        <span className="absolute -right-[3px] top-0 h-[4px] w-[4px] rounded-full bg-[var(--accent)]" aria-hidden />
      </button>
    );
  }
  return (
    <span
      data-field-leading
      title={disabled ? undefined : label}
      aria-hidden
      className="flex h-[18px] w-[14px] shrink-0 items-center justify-center text-[var(--text-muted)]"
    >
      {content}
    </span>
  );
}

/** A unit or kind menu at the end of a field: the shown text, a chevron and a hidden native select. */
export function UnitMenu({ menu, disabled }: { menu: InspectorUnitMenu; disabled?: boolean }) {
  const current = menu.options.find((o) => o.value === menu.value);
  const shown = current ? current.display ?? current.label : menu.value;
  const off = disabled || Boolean(menu.disabledReason);
  return (
    <span
      title={menu.disabledReason}
      className={cn(
        "relative -ml-1 flex h-full shrink-0 items-center gap-px text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]",
        menu.disabledReason && "opacity-50"
      )}
    >
      {shown && <span aria-hidden>{shown}</span>}
      <IconChevronDown size={11} className="-mr-0.5" />
      <select
        data-unit-menu
        aria-label={menu.ariaLabel}
        value={menu.value}
        disabled={off}
        onChange={(e) => menu.onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
      >
        {menu.options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** The 26px field box. Put a bare input or select inside as `children`. */
export function InspectorGlyphField({
  leading,
  label,
  hasOverride,
  onResetOverride,
  disabled,
  disabledReason,
  unit,
  unitMenu,
  className,
  title,
  taste,
  tasteId,
  tokenSlot,
  children,
}: ShellProps) {
  return (
    <div
      data-inspector-field={label}
      data-disabled={disabled ? "true" : undefined}
      aria-disabled={disabled || undefined}
      title={disabled ? disabledReason ?? FORBIDDEN_FIELD_TITLE : title}
      className={cn(
        "flex h-7 min-w-0 items-center gap-1.5 rounded-[4px] border border-transparent bg-[var(--inspector-control-bg)] pl-[6px] pr-[6px] transition-colors",
        "hover:border-[var(--inspector-control-border)] focus-within:border-[var(--accent-light)] focus-within:ring-2 focus-within:ring-[var(--accent-light)]/40 focus-within:hover:border-[var(--accent-light)]",
        disabled && "cursor-not-allowed opacity-50 hover:border-transparent",
        className
      )}
    >
      {leading != null && (
        <Leading
          leading={leading}
          label={label}
          showReset={Boolean(hasOverride && !disabled)}
          onReset={onResetOverride}
          disabled={disabled}
        />
      )}
      {children}
      {tokenSlot ? (
        <span data-token-slot className="flex w-[52px] shrink-0 items-center justify-end">
          {taste?.token && tasteId ? (
            <TasteBadge taste={taste} id={tasteId} />
          ) : (
            <>
              {taste && tasteId && <TasteBadge taste={taste} id={tasteId} />}
              {unit && (
                <span className="text-[11px] text-[var(--text-muted)]" aria-hidden>
                  {unit}
                </span>
              )}
            </>
          )}
        </span>
      ) : (
        taste && tasteId && <TasteBadge taste={taste} id={tasteId} />
      )}
      {tokenSlot ? null : unitMenu ? (
        <UnitMenu menu={unitMenu} disabled={disabled} />
      ) : unit ? (
        <span className="shrink-0 text-[11px] text-[var(--text-muted)]" aria-hidden>
          {unit}
        </span>
      ) : null}
    </div>
  );
}

type NumberFieldProps = Omit<ShellProps, "children" | "tasteId"> &
  Omit<React.ComponentProps<typeof InspectorNumberInput>, "bare" | "unit" | "title"> & {
    inputClassName?: string;
  };

/** Glyph field with a numeric input: scrub to change, arrows/typing, Escape restores. */
export function InspectorGlyphNumberField({
  leading,
  label,
  hasOverride,
  onResetOverride,
  disabled,
  disabledReason,
  unit,
  unitMenu,
  className,
  title,
  inputClassName,
  taste,
  tokenSlot,
  ...inputProps
}: NumberFieldProps) {
  const tasteId = useTasteId(taste);
  return (
    <InspectorGlyphField
      taste={taste}
      tasteId={tasteId}
      tokenSlot={tokenSlot}
      leading={leading}
      label={label}
      hasOverride={hasOverride}
      onResetOverride={onResetOverride}
      disabled={disabled}
      disabledReason={disabledReason}
      unit={unit}
      unitMenu={unitMenu}
      className={className}
      title={title}
    >
      <InspectorNumberInput
        {...inputProps}
        bare
        disabled={disabled}
        aria-label={label}
        aria-describedby={tasteId}
        className={cn(tokenSlot && "min-w-[26px]", inputClassName)}
      />
    </InspectorGlyphField>
  );
}

type SelectFieldProps = Omit<ShellProps, "children" | "unit" | "unitMenu" | "tasteId" | "tokenSlot"> &
  Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "title"> & {
    selectClassName?: string;
  };

/** Glyph field holding a native select, with the chevron at the end. */
export function InspectorGlyphSelect({
  leading,
  label,
  hasOverride,
  onResetOverride,
  disabled,
  disabledReason,
  className,
  title,
  selectClassName,
  taste,
  children,
  ...selectProps
}: SelectFieldProps) {
  const tasteId = useTasteId(taste);
  return (
    <InspectorGlyphField
      taste={taste}
      tasteId={tasteId}
      leading={leading}
      label={label}
      hasOverride={hasOverride}
      onResetOverride={onResetOverride}
      disabled={disabled}
      disabledReason={disabledReason}
      className={cn("pr-[4px]", className)}
      title={title}
    >
      <span className="relative flex h-full min-w-0 flex-1 items-center">
        <select
          {...selectProps}
          aria-label={label}
          aria-describedby={tasteId}
          disabled={disabled}
          className={cn(
            "h-full w-full min-w-0 cursor-pointer appearance-none truncate border-0 bg-transparent p-0 pr-4 text-[12px] text-[var(--inspector-control-text)] outline-none disabled:cursor-not-allowed",
            selectClassName
          )}
        >
          {children}
        </select>
        <IconChevronDown
          size={12}
          className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
        />
      </span>
    </InspectorGlyphField>
  );
}

type TextFieldProps = Omit<ShellProps, "children" | "taste" | "tasteId" | "tokenSlot"> &
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "title"> & { inputClassName?: string };

/** Glyph field with a free text input (values that may be a number or a CSS string). */
export function InspectorGlyphTextField({
  leading,
  label,
  hasOverride,
  onResetOverride,
  disabled,
  disabledReason,
  unit,
  unitMenu,
  className,
  title,
  inputClassName,
  ...inputProps
}: TextFieldProps) {
  return (
    <InspectorGlyphField
      leading={leading}
      label={label}
      hasOverride={hasOverride}
      onResetOverride={onResetOverride}
      disabled={disabled}
      disabledReason={disabledReason}
      unit={unit}
      unitMenu={unitMenu}
      className={className}
      title={title}
    >
      <input
        type="text"
        {...inputProps}
        aria-label={label}
        disabled={disabled}
        className={cn(
          "h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] tabular-nums text-[var(--inspector-control-text)] placeholder:text-[var(--text-placeholder)] outline-none",
          inputClassName
        )}
      />
    </InspectorGlyphField>
  );
}

export type InspectorIconSegmentOption<T extends string = string> = {
  value: T;
  icon: React.ReactNode;
  label: string;
};

/** Icon segmented control on the field background (text align, vertical align). */
export function InspectorIconSegmented<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  activeClassName = "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]",
  hasOverride,
  onResetOverride,
  disabled,
  className,
}: {
  value: T | undefined;
  options: Array<InspectorIconSegmentOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  activeClassName?: string;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const showReset = Boolean(hasOverride && !disabled);
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-inspector-segmented={ariaLabel}
      data-disabled={disabled ? "true" : undefined}
      title={disabled ? FORBIDDEN_FIELD_TITLE : undefined}
      className={cn(
        "relative grid h-7 auto-cols-fr grid-flow-col gap-[2px] rounded-[4px] bg-[var(--inspector-control-bg)] p-[2px]",
        disabled && "cursor-not-allowed opacity-50",
        showReset && "pl-[18px]",
        className
      )}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-label={opt.label}
            title={opt.label}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={cn(
              "flex h-[24px] min-w-0 cursor-pointer items-center justify-center rounded-[4px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed",
              active ? activeClassName : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            )}
          >
            {opt.icon}
          </button>
        );
      })}
      {showReset && (
        // 16px hit area around the 5px dot, in space the group reserves on its left.
        <button
          type="button"
          data-override-reset
          title={OVERRIDE_TITLE}
          aria-label={`Reset ${ariaLabel} override`}
          className="absolute left-[1px] top-1/2 flex h-4 w-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
          onClick={(e) => {
            e.stopPropagation();
            onResetOverride?.();
          }}
        >
          <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent)]" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** 24px icon button for section headers and row ends (ratio lock, per-corner radius, clip). */
export function InspectorIconButton({
  label,
  pressed,
  expanded,
  controls,
  onClick,
  disabled,
  disabledReason,
  children,
  className,
}: {
  label: string;
  pressed?: boolean;
  /** A disclosure: aria-expanded (and aria-controls) instead of aria-pressed. */
  expanded?: boolean;
  controls?: string;
  onClick: () => void;
  disabled?: boolean;
  /** Tooltip while disabled; defaults to "Controlled by master component". */
  disabledReason?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={disabled ? disabledReason ?? FORBIDDEN_FIELD_TITLE : label}
      aria-pressed={expanded === undefined ? pressed : undefined}
      aria-expanded={expanded}
      aria-controls={controls}
      disabled={disabled}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-50",
        pressed
          ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
        className
      )}
    >
      {children}
    </button>
  );
}

/** 11px muted sub-label inside a section. */
export function InspectorSubLabel({ children }: { children: React.ReactNode }) {
  return <span className="-mb-0.5 block text-[11px] text-[var(--text-muted)]">{children}</span>;
}
