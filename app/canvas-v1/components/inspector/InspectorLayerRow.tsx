"use client";

/**
 * One paint layer as a compact row (inspector rebuild, step 3): a swatch that opens the colour
 * picker, the hex, the opacity, then an eye and a minus beside the field.
 *
 * The DesignNode style holds one colour string per slot (see layer-paint.ts), so a row edits that
 * string: hex and opacity both write it, the eye writes the same colour at alpha 0 (and back), the
 * minus is the caller's remove. A gradient replaces the swatch and hex with a read-only preview;
 * the gradient editor sits below the row.
 *
 * Attributes read by scripts/inspector-layers-proof.ts: `data-inspector-field` (the label) on the
 * field, `data-layer-row` on the row, `data-override-reset` on the override dot.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import { ColorPickerPopover } from "../ColorPickerPopover";
import { IconEye, IconEyeOff, IconMinus } from "../EditorIcons";
import { InspectorNumberInput } from "./InspectorField";
import {
  FORBIDDEN_FIELD_TITLE,
  InspectorIconButton,
  UnitMenu,
  type InspectorUnitMenu,
} from "./InspectorGlyphField";
import { formatPaint, normalizeTypedHex, parsePaint } from "./layer-paint";

const OVERRIDE_TITLE = "Overridden — click to reset to desktop";
const UNPARSEABLE_EYE = "Only a hex or rgb colour can be hidden";

export type LayerVisibility = {
  hidden: boolean;
  onToggle: () => void;
};

export function InspectorLayerRow({
  label,
  color,
  mixed,
  documentColors,
  onChange,
  onOpacityChange,
  onCommit,
  hasOverride,
  onResetOverride,
  disabled,
  visibility,
  onRemove,
  kindMenu,
  gradient,
  extra,
}: {
  /** "Fill", "Text fill", "Border", "Shadow colour": names the field, its inputs and buttons. */
  label: string;
  /** The stored value; "" when the slot is empty. */
  color: string;
  mixed?: boolean;
  documentColors?: string[];
  /** Live write while typing, scrubbing or picking (the caller groups it into one undo step). */
  onChange: (color: string) => void;
  /** Opacity edits; defaults to writing the current hex at the new alpha through onChange. */
  onOpacityChange?: (alpha: number) => void;
  /** End of an edit burst (blur, Enter, picker closed). */
  onCommit: () => void;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  disabled?: boolean;
  /** The eye. `null` keeps its column empty (a gradient has no alpha to hide with). */
  visibility?: LayerVisibility | null;
  onRemove?: () => void;
  /** Solid / Gradient, shown as a chevron at the end of the field. */
  kindMenu?: InspectorUnitMenu;
  gradient?: { css: string; text: string };
  /** Buttons between the field and the eye (the border width disclosure). */
  extra?: React.ReactNode;
}) {
  const parsed = mixed ? null : parsePaint(color);
  const empty = !color;
  const hidden = visibility?.hidden === true;
  const shownHex = mixed ? "" : parsed ? parsed.hex : color;
  const shownPct = parsed ? String(Math.round(parsed.alpha * 100)) : "";

  const [draft, setDraft] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [swatchEl, setSwatchEl] = React.useState<HTMLButtonElement | null>(null);

  const extraCount = React.Children.count(extra);
  const columns = extraCount + (visibility !== undefined ? 1 : 0) + (onRemove ? 1 : 0);

  const field = (
    <div
      data-inspector-field={label}
      data-disabled={disabled ? "true" : undefined}
      aria-disabled={disabled || undefined}
      title={disabled ? FORBIDDEN_FIELD_TITLE : undefined}
      className={cn(
        "relative flex h-[26px] min-w-0 items-center gap-1.5 rounded-[2px] border border-transparent bg-[var(--inspector-control-bg)] pl-[5px] pr-[6px] transition-colors",
        "hover:border-[var(--inspector-control-border)] focus-within:border-[var(--accent-light)] focus-within:ring-2 focus-within:ring-[var(--accent-light)]/40 focus-within:hover:border-[var(--accent-light)]",
        disabled && "cursor-not-allowed opacity-50 hover:border-transparent"
      )}
    >
      {hasOverride && !disabled && (
        <button
          type="button"
          data-override-reset
          title={OVERRIDE_TITLE}
          aria-label={`Reset ${label} override`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onResetOverride?.();
          }}
          className="absolute -left-[3px] top-1/2 flex h-4 w-[9px] -translate-y-1/2 cursor-pointer items-center justify-center"
        >
          <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent)]" aria-hidden />
        </button>
      )}

      {gradient ? (
        <span
          data-field-leading
          aria-hidden
          className="h-[14px] w-[14px] shrink-0 rounded-[2px] border border-[var(--inspector-control-border)]"
          style={{ backgroundImage: gradient.css }}
        />
      ) : (
        <button
          ref={setSwatchEl}
          type="button"
          data-field-leading
          aria-label={`Pick ${label} colour`}
          title={`Pick ${label} colour`}
          disabled={disabled || mixed}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "relative h-[14px] w-[14px] shrink-0 cursor-pointer overflow-hidden rounded-[2px] border border-[var(--inspector-control-border)] disabled:cursor-not-allowed",
            (empty || mixed) && "border-dashed"
          )}
          style={
            mixed
              ? { backgroundImage: "repeating-conic-gradient(var(--inspector-border) 0% 25%, transparent 0% 50%)", backgroundSize: "6px 6px" }
              : undefined
          }
        >
          {!mixed && !empty && (
            <>
              {/* checker under the colour so a translucent paint reads as translucent */}
              <span
                aria-hidden
                className="absolute inset-0"
                style={{ backgroundImage: "repeating-conic-gradient(var(--inspector-border) 0% 25%, transparent 0% 50%)", backgroundSize: "6px 6px" }}
              />
              <span aria-hidden className="absolute inset-0" style={{ backgroundColor: color }} />
            </>
          )}
        </button>
      )}
      {!gradient && (
        <ColorPickerPopover
          open={open}
          value={color || "#FFFFFF"}
          anchorEl={swatchEl}
          documentColors={documentColors}
          onSelect={(c) => onChange(c)}
          onClose={() => {
            setOpen(false);
            onCommit();
          }}
        />
      )}

      {gradient ? (
        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--inspector-control-text)]">{gradient.text}</span>
      ) : (
        <>
          <input
            type="text"
            aria-label={`${label} colour`}
            value={draft ?? shownHex}
            placeholder={mixed ? "Mixed" : "none"}
            disabled={disabled}
            spellCheck={false}
            onFocus={() => setDraft(shownHex)}
            onChange={(e) => {
              const next = e.target.value;
              setDraft(next);
              const hex = normalizeTypedHex(next);
              if (hex) onChange(formatPaint(hex, parsed?.alpha ?? 1));
            }}
            onBlur={() => {
              setDraft(null);
              onCommit();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setDraft(shownHex);
                e.currentTarget.blur();
              }
            }}
            className={cn(
              "h-full min-w-0 flex-1 border-0 bg-transparent p-0 font-mono text-[11px] uppercase tabular-nums text-[var(--inspector-control-text)] placeholder:normal-case placeholder:text-[var(--text-placeholder)] outline-none",
              hidden && "text-[var(--text-muted)]"
            )}
          />
          <span className="flex w-[38px] shrink-0 items-center justify-end gap-px">
            <InspectorNumberInput
              bare
              aria-label={`${label} opacity`}
              value={shownPct}
              placeholder={mixed ? "—" : "100"}
              min={0}
              max={100}
              disabled={disabled || !parsed}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") return;
                const pct = Math.min(100, Math.max(0, Number(raw)));
                if (!Number.isFinite(pct)) return;
                if (onOpacityChange) onOpacityChange(pct / 100);
                else if (parsed) onChange(formatPaint(parsed.hex, pct / 100));
              }}
              onBlur={() => onCommit()}
              className={cn("text-right", hidden && "text-[var(--text-muted)]")}
            />
            <span className="text-[11px] text-[var(--text-muted)]" aria-hidden>
              %
            </span>
          </span>
        </>
      )}
      {kindMenu && <UnitMenu menu={kindMenu} disabled={disabled} />}
    </div>
  );

  if (columns === 0) return <div data-layer-row={label}>{field}</div>;

  return (
    <div
      data-layer-row={label}
      className="grid items-center gap-[2px]"
      style={{ gridTemplateColumns: `minmax(0,1fr) repeat(${columns}, 24px)` }}
    >
      {field}
      {extra}
      {visibility === null ? (
        <span aria-hidden />
      ) : visibility ? (
        <InspectorIconButton
          label={hidden ? `Show ${label}` : `Hide ${label}`}
          onClick={visibility.onToggle}
          disabled={disabled || (!parsed && !mixed)}
          disabledReason={disabled ? undefined : UNPARSEABLE_EYE}
        >
          {hidden ? <IconEyeOff /> : <IconEye />}
        </InspectorIconButton>
      ) : null}
      {onRemove && (
        <InspectorIconButton label={`Remove ${label}`} onClick={onRemove} disabled={disabled}>
          <IconMinus />
        </InspectorIconButton>
      )}
    </div>
  );
}
