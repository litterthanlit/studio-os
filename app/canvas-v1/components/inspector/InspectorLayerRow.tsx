"use client";

/**
 * One paint slot as a compact row (inspector rebuild, step 3): a swatch that opens the colour
 * picker, the Solid/Gradient menu right after it (fill only), the hex, the opacity, then a minus
 * beside the field.
 *
 * The DesignNode style holds one colour string per slot (see layer-paint.ts): hex and opacity both
 * write that string, and the minus is the caller's remove. There is no eye: the model has no
 * per-slot visibility flag (opacity and remove cover the need). A gradient replaces the swatch and
 * hex with a read-only preview; the gradient editor sits below the row.
 *
 * Hex typing writes live only once six digits are typed; three digits expand on commit (blur or
 * Enter). Escape asks the caller to put back the value from before focus, inside the same edit
 * burst, so the revert adds no undo step.
 *
 * Attributes read by scripts/inspector-layers-proof.ts: `data-inspector-field` (the label) on the
 * field, `data-layer-row` on the row, `data-override-reset` on the override dot.
 */

import * as React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ColorPickerPopover,
  type ColorPickerGradientSupport,
  type ColorPickerShaderSupport,
  type ColorPickerTokenOption,
} from "../ColorPickerPopover";
import { IconMinus } from "../EditorIcons";
import { InspectorNumberInput } from "./InspectorField";
import {
  FORBIDDEN_FIELD_TITLE,
  InspectorIconButton,
  UnitMenu,
  type InspectorUnitMenu,
} from "./InspectorGlyphField";
import { formatPaint, normalizeTypedHex, parsePaint } from "./layer-paint";
import { TasteBadge, type FieldTaste } from "./InspectorTaste";

const OVERRIDE_TITLE = "Overridden — click to reset to desktop";
const SIX_DIGITS = /^#?[0-9a-f]{6}$/i;
const CHECKER = "repeating-conic-gradient(var(--inspector-border) 0% 25%, transparent 0% 50%)";

/** The accent dot that resets an override; also used in a collapsed section header. */
export function OverrideResetDot({
  label,
  onReset,
  className,
}: {
  label: string;
  onReset: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-override-reset
      title={OVERRIDE_TITLE}
      aria-label={`Reset ${label} override`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onReset();
      }}
      className={cn(
        "flex h-6 w-[14px] shrink-0 cursor-pointer items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]",
        className
      )}
    >
      <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent)]" aria-hidden />
    </button>
  );
}

export function InspectorLayerRow({
  label,
  color,
  mixed,
  documentColors,
  colorTokens,
  boundToken,
  onBindToken,
  onChange,
  onHexChange,
  onHexStart,
  onHexRevert,
  onOpacityChange,
  onCommit,
  hasOverride,
  onResetOverride,
  disabled,
  onRemove,
  removeDisabledReason,
  kindMenu,
  gradient,
  gradientSupport,
  shader,
  shaderSupport,
  extra,
  taste,
}: {
  /** "Fill", "Text fill", "Border", "drop shadow": names the field, its inputs and buttons. */
  label: string;
  /** The stored value; "" when the slot is empty. */
  color: string;
  mixed?: boolean;
  documentColors?: string[];
  /** Project color variables available to bind in the colour picker. */
  colorTokens?: ColorPickerTokenOption[];
  /** Currently bound color token for this slot (null/undefined when unbound). */
  boundToken?: ColorPickerTokenOption | null;
  /** Bind a token by id, or pass null to detach. */
  onBindToken?: (tokenId: string | null, options?: { immediate?: boolean }) => void;
  /** Live write from the picker, and from the hex when no onHexChange is given. */
  onChange: (color: string) => void;
  /** A typed six-digit hex ("AABBCC"); the caller keeps each node's own alpha. */
  onHexChange?: (hex: string) => void;
  /** Escape in the hex: put back what the slot held before focus. */
  onHexRevert: () => void;
  onHexStart: () => void;
  /** Opacity edits (0–1); defaults to writing the current hex at the new alpha through onChange. */
  onOpacityChange?: (alpha: number) => void;
  /** End of an edit burst (blur, Enter, picker closed). */
  onCommit: () => void;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  disabled?: boolean;
  onRemove?: () => void;
  /** Remove cannot be stored here (e.g. a desktop gradient on mobile); the button says why. */
  removeDisabledReason?: string;
  /** Solid / Gradient / Shader, shown as a chevron right after the swatch. */
  kindMenu?: InspectorUnitMenu;
  gradient?: { css: string; text: string };
  /** Unified Solid | Gradient picker support passed through to ColorPickerPopover. */
  gradientSupport?: ColorPickerGradientSupport;
  shader?: { css: string; text: string };
  /** Optional Shader tab support passed through to ColorPickerPopover. */
  shaderSupport?: ColorPickerShaderSupport;
  /** Buttons between the field and the minus (the border width disclosure). */
  extra?: React.ReactNode;
  /** Palette token or taste mark for the colour (lib/taste/inspector-taste.ts). */
  taste?: FieldTaste;
}) {
  const tasteUid = React.useId();
  const nonSolidPreview = gradient ?? shader;
  const isShader = Boolean(shader && !gradient);
  const canEditNonSolid = isShader ? Boolean(shaderSupport) : Boolean(gradientSupport);
  const activeBoundToken = !nonSolidPreview && !mixed ? (boundToken ?? null) : null;
  const tasteId = taste && !mixed && !nonSolidPreview && !activeBoundToken ? `taste-${tasteUid}` : undefined;
  const parsed = mixed ? null : parsePaint(color);
  const empty = !color && !activeBoundToken;
  const shownHex = mixed ? "" : parsed ? parsed.hex : color;
  const shownPct = parsed ? String(Math.round(parsed.alpha * 100)) : "";
  const swatchColor = activeBoundToken ? activeBoundToken.resolvedValue : color;

  const [draft, setDraft] = React.useState<string | null>(null);
  /** The value from before focus, and whether this focus wrote anything. */
  const focusRef = React.useRef<{ wrote: boolean; reverted: boolean } | null>(null);
  const [open, setOpen] = React.useState(false);
  const [swatchEl, setSwatchEl] = React.useState<HTMLButtonElement | null>(null);

  const writeHex = (hex: string) => {
    if (focusRef.current && !focusRef.current.wrote) {
      onHexStart();
      focusRef.current.wrote = true;
    }
    if (onHexChange) onHexChange(hex);
    else onChange(formatPaint(hex, parsed?.alpha ?? 1));
  };
  const opacityChange = (alpha: number) => {
    if (onOpacityChange) onOpacityChange(alpha);
    else if (parsed) onChange(formatPaint(parsed.hex, alpha));
  };

  const extraCount = React.Children.count(extra);
  const columns = extraCount + (onRemove ? 1 : 0);

  const field = (
    <div
      data-inspector-field={label}
      data-disabled={disabled ? "true" : undefined}
      aria-disabled={disabled || undefined}
      title={disabled ? FORBIDDEN_FIELD_TITLE : undefined}
      className={cn(
        "relative flex h-7 min-w-0 items-center gap-1.5 rounded-[4px] border border-transparent bg-[var(--inspector-control-bg)] pl-[6px] pr-[6px] transition-colors",
        "hover:border-[var(--inspector-control-border)] focus-within:border-[var(--accent-light)] focus-within:ring-2 focus-within:ring-[var(--accent-light)]/40 focus-within:hover:border-[var(--accent-light)]",
        disabled && "cursor-not-allowed opacity-50 hover:border-transparent"
      )}
    >
      {hasOverride && !disabled && onResetOverride && (
        <OverrideResetDot label={label} onReset={onResetOverride} className="absolute -left-[3px] top-1/2 h-4 w-[9px] -translate-y-1/2" />
      )}

      <button
        ref={setSwatchEl}
        type="button"
        data-field-leading
        aria-label={`Pick ${label} colour`}
        title={`Pick ${label} colour`}
        disabled={disabled || (!nonSolidPreview && mixed) || (Boolean(nonSolidPreview) && !canEditNonSolid)}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "relative h-[14px] w-[14px] shrink-0 cursor-pointer overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] disabled:cursor-not-allowed",
          !nonSolidPreview && (empty || mixed) && "border-dashed"
        )}
        style={!nonSolidPreview && mixed ? { backgroundImage: CHECKER, backgroundSize: "6px 6px" } : undefined}
      >
        {nonSolidPreview ? (
          <>
            <span aria-hidden className="absolute inset-0" style={{ backgroundImage: CHECKER, backgroundSize: "6px 6px" }} />
            <span aria-hidden className="absolute inset-0" style={{ backgroundImage: nonSolidPreview.css }} />
          </>
        ) : !mixed && !empty ? (
          <>
            {/* checker under the colour so a translucent paint reads as translucent */}
            <span aria-hidden className="absolute inset-0" style={{ backgroundImage: CHECKER, backgroundSize: "6px 6px" }} />
            <span aria-hidden className="absolute inset-0" style={{ backgroundColor: swatchColor }} />
          </>
        ) : null}
      </button>
      {kindMenu && <UnitMenu menu={kindMenu} disabled={disabled} />}
      <ColorPickerPopover
        open={open}
        value={activeBoundToken ? activeBoundToken.resolvedValue : (color ?? "")}
        anchorEl={swatchEl}
        documentColors={documentColors}
        gradientSupport={gradientSupport}
        shaderSupport={shaderSupport}
        colorTokens={colorTokens}
        boundTokenId={activeBoundToken?.id ?? null}
        onBindToken={onBindToken ? (id) => onBindToken(id) : undefined}
        onSelect={(c) => onChange(c)}
        onClose={() => {
          setOpen(false);
          onCommit();
        }}
      />

      {nonSolidPreview ? (
        canEditNonSolid && !disabled ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={isShader ? `Edit ${label} shader` : `Edit ${label} gradient`}
            className="min-w-0 flex-1 cursor-pointer truncate text-left text-[12px] text-[var(--inspector-control-text)] hover:text-[var(--text-primary)] outline-none"
          >
            {nonSolidPreview.text}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--inspector-control-text)]">{nonSolidPreview.text}</span>
        )
      ) : activeBoundToken ? (
        <>
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              data-bound-token={activeBoundToken.id}
              disabled={disabled}
              onClick={() => setOpen((v) => !v)}
              title={`${activeBoundToken.cssVar} (${activeBoundToken.resolvedValue}) — click to change`}
              aria-label={`${label} token: ${activeBoundToken.name}`}
              className="min-w-0 max-w-full cursor-pointer truncate rounded-[4px] bg-[var(--accent-subtle)] px-1.5 py-0.5 text-left text-[11.5px] font-medium text-[var(--accent-text)] transition-colors hover:brightness-95 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed"
            >
              {activeBoundToken.name}
            </button>
          </div>
          {onBindToken && !disabled && (
            <button
              type="button"
              aria-label={`Detach ${label} token`}
              title="Detach token"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onBindToken(null, { immediate: true });
              }}
              className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </>
      ) : (
        <>
          <input
            type="text"
            aria-label={`${label} colour`}
            aria-describedby={tasteId}
            value={draft ?? shownHex}
            placeholder={mixed ? "Mixed" : "none"}
            disabled={disabled}
            spellCheck={false}
            onFocus={() => {
              focusRef.current = { wrote: false, reverted: false };
              setDraft(shownHex);
            }}
            onChange={(e) => {
              const next = e.target.value;
              setDraft(next);
              // Live only at six digits: "AB" on its way to "ABCDEF" must not flash #AABB…
              if (SIX_DIGITS.test(next.trim())) writeHex(next.trim().replace(/^#/, "").toUpperCase());
            }}
            onBlur={(e) => {
              const focus = focusRef.current;
              focusRef.current = null;
              setDraft(null);
              // Three digits expand on commit.
              const typed = e.target.value.trim();
              if (!focus?.reverted && /^#?[0-9a-f]{3}$/i.test(typed)) {
                const hex = normalizeTypedHex(typed);
                if (hex) {
                  if (onHexChange) onHexChange(hex);
                  else onChange(formatPaint(hex, parsed?.alpha ?? 1));
                }
              }
              onCommit();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                const focus = focusRef.current;
                if (focus) {
                  focus.reverted = true;
                  if (focus.wrote) onHexRevert();
                }
                setDraft(null);
                e.currentTarget.blur();
              }
            }}
            className="h-full min-w-[46px] flex-1 border-0 bg-transparent p-0 font-mono text-[12px] uppercase tabular-nums text-[var(--inspector-control-text)] placeholder:normal-case placeholder:text-[var(--text-placeholder)] outline-none"
          />
          {taste && tasteId && <TasteBadge taste={taste} id={tasteId} />}
          <span className="flex w-[38px] shrink-0 items-center justify-end gap-px">
            <InspectorNumberInput
              bare
              aria-label={`${label} opacity`}
              value={shownPct}
              placeholder={mixed ? "—" : "100"}
              min={0}
              max={100}
              disabled={disabled || (!parsed && !(mixed && onOpacityChange))}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") return;
                const pct = Math.min(100, Math.max(0, Number(raw)));
                if (!Number.isFinite(pct)) return;
                opacityChange(pct / 100);
              }}
              onBlur={() => onCommit()}
              className="text-right"
            />
            <span className="text-[11px] text-[var(--text-muted)]" aria-hidden>
              %
            </span>
          </span>
        </>
      )}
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
      {onRemove && (
        <InspectorIconButton
          label={`Remove ${label}`}
          onClick={onRemove}
          disabled={disabled || Boolean(removeDisabledReason)}
          disabledReason={disabled ? undefined : removeDisabledReason}
        >
          <IconMinus />
        </InspectorIconButton>
      )}
    </div>
  );
}
