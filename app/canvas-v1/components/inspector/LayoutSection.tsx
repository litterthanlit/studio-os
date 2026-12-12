"use client";

/**
 * Layout section (inspector rebuild, step 2).
 *
 * - Mode: one icon row (vertical stack, horizontal stack, grid) writing display + flexDirection.
 * - Alignment: a 3×3 grid mapped by lib/canvas/alignment-grid.ts, with Space-between, Wrap and
 *   Stretch toggles under it. On a grid container the cells set only alignItems (by row).
 * - Gap: column and row fields over `gap` (a number, or "row column").
 * - Grid: Columns and Rows fields for the track lists, and the ten templates in a popover. Columns
 *   reads as a count and a ratio ("2 cols", "43 / 57"); focus shows the template to edit.
 * - Grow/Shrink for a stack.
 * - Padding: four sides, or one field while the header link is on.
 *
 * Every write goes through the inspector's `applyDerived` / `applyImmediate` (history first, then one
 * mutation, nothing when the value would not change) or
 * `updateStyle` (a typing burst that pushes history once at its start), so breakpoint overrides,
 * instance overrides and responsive sync behave as for every other field.
 *
 * `data-alignment-grid`, `data-align-cell`, `data-layout-padding` and `data-grid-templates`
 * are read by scripts/inspector-layout-proof.ts.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import type { DesignNodeStyle } from "@/lib/canvas/design-node";
import {
  cellLabel,
  cellToStyle,
  fieldToTracks,
  formatGap,
  layoutModeOf,
  layoutModePatch,
  parseGap,
  spaceBetweenPatch,
  stretchPatch,
  styleToDisplay,
  tracksToField,
  type AlignCell,
  type AlignIndex,
  type LayoutMode,
} from "@/lib/canvas/alignment-grid";
import {
  IconAlignStretch,
  IconGapColumn,
  IconGapRow,
  IconGrid4,
  IconMinus,
  IconPadBottom,
  IconPadLeft,
  IconPadRight,
  IconPadTop,
  IconPaddingSides,
  IconPlus,
  IconSpaceBetween,
  IconStackH,
  IconStackV,
  IconTemplates,
  IconWrap,
} from "../EditorIcons";
import { InspectorDrawerSection } from "./InspectorDrawerSection";
import {
  FORBIDDEN_FIELD_TITLE,
  InspectorGlyphNumberField,
  InspectorGlyphTextField,
  InspectorIconButton,
  InspectorIconSegmented,
} from "./InspectorGlyphField";
import { GridTemplatePicker } from "./GridTemplatePicker";
import { TasteScalePicks, type FieldTaste } from "./InspectorTaste";
import { TokenBindPopover, type NumericTokenOption } from "./TokenBindPopover";
import type { SpacingScale, TasteField } from "@/lib/taste/inspector-taste";

/** The taste layer for this section (single selection with a taste profile only). */
export type LayoutTaste = {
  field: (field: TasteField) => FieldTaste | undefined;
  spacingScale: SpacingScale | null;
  /**
   * A top-level section: with split padding a pick writes top and bottom only (the profile's
   * section rhythm is vertical). Elsewhere a pick writes all four sides.
   */
  isSection: boolean;
  /** The off-taste line for section padding, drawn under the padding fields. */
  paddingHint?: React.ReactNode;
};

type Padding = NonNullable<DesignNodeStyle["padding"]>;
type Side = keyof Padding;

export type LayoutSectionProps = {
  /** The style as rendered at the inspected breakpoint (base merged with that breakpoint's override). */
  style: DesignNodeStyle;
  showLayout: boolean;
  showPadding: boolean;
  /** Changes when the selection changes; resets the padding link. */
  selectionKey: string;
  applyImmediate: (patch: Partial<DesignNodeStyle>, description: string) => void;
  /**
   * Writes a patch derived from each selected node's own style at this breakpoint (keys equal to
   * the current value are dropped; nothing is written or pushed to history when none is left).
   * Alignment depends on each node's direction, so a multi-selection maps per node.
   */
  applyDerived: (make: (style: DesignNodeStyle) => Partial<DesignNodeStyle>, description: string, burst?: boolean) => void;
  /** True on a non-desktop breakpoint, where writing undefined would not survive a save. */
  isBreakpoint: boolean;
  updateStyle: (patch: Partial<DesignNodeStyle>) => void;
  updatePaddingPatch: (patch: Partial<Padding>) => void;
  historyFlush: () => void;
  hasOverride: (property: keyof DesignNodeStyle) => boolean;
  resetOverride: (property: keyof DesignNodeStyle) => void;
  isForbiddenField: (field: string) => boolean;
  showFlexChildControls?: boolean;
  taste?: LayoutTaste;
  spacingTokens?: NumericTokenOption[];
  boundGapTokenId?: string | null;
  boundPaddingTokenId?: string | null;
  onBindGapToken?: (tokenId: string | null) => void;
  onBindPaddingToken?: (tokenId: string | null) => void;
};

const SECTION_BODY = "flex flex-col gap-2 px-3 pb-3";

const MODE_OPTIONS: Array<{ value: LayoutMode; icon: React.ReactNode; label: string }> = [
  { value: "column", icon: <IconStackV size={15} />, label: "Vertical stack" },
  { value: "row", icon: <IconStackH size={15} />, label: "Horizontal stack" },
  { value: "grid", icon: <IconGrid4 size={15} />, label: "Grid" },
];

const SIDES: Array<{ side: Side; label: string; icon: React.ReactNode; field: TasteField }> = [
  { side: "top", label: "Top padding", icon: <IconPadTop />, field: "paddingTop" },
  { side: "right", label: "Right padding", icon: <IconPadRight />, field: "paddingRight" },
  { side: "bottom", label: "Bottom padding", icon: <IconPadBottom />, field: "paddingBottom" },
  { side: "left", label: "Left padding", icon: <IconPadLeft />, field: "paddingLeft" },
];

function sidesEqual(p: Padding | undefined): boolean {
  const v = [p?.top, p?.right, p?.bottom, p?.left].map((n) => n ?? 0);
  return v.every((n) => n === v[0]);
}

function numberOrUndefined(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// ── Alignment grid ──────────────────────────────────────────────────────────

const BOTH_FILL_HINT = "Turn off Stretch or Space between to place items";
const STRETCH_HINT = "Stretch fills the cross axis";

const ALIGN_COL_CLASSES = ["items-start", "items-center", "items-end"] as const;

function alignBarWidths(row: AlignIndex, col: AlignIndex): readonly [string, string] {
  if (row === 0) return col === 1 ? ["w-[12px]", "w-[8px]"] : ["w-[16px]", "w-[11px]"];
  if (row === 1) return ["w-[9px]", "w-[9px]"];
  return col === 1 ? ["w-[8px]", "w-[12px]"] : ["w-[11px]", "w-[16px]"];
}

function AlignmentCellGlyph({
  row,
  col,
  className,
}: {
  row: AlignIndex;
  col: AlignIndex;
  className?: string;
}) {
  const [topWidth, bottomWidth] = alignBarWidths(row, col);
  return (
    <span
      aria-hidden
      className={cn(
        "flex w-[16px] flex-col gap-[2px]",
        ALIGN_COL_CLASSES[col],
        className
      )}
    >
      <span className={cn("h-[3px] rounded-[2px] bg-current", topWidth)} />
      <span className={cn("h-[3px] rounded-[2px] bg-current", bottomWidth)} />
    </span>
  );
}

function AlignmentGrid({
  style,
  disabled,
  onPick,
  onClearGridJustify,
  clearLabel,
}: {
  style: DesignNodeStyle;
  disabled: boolean;
  onPick: (cell: AlignCell) => void;
  onClearGridJustify: () => void;
  /** Tooltip for the clear button ("Reset to desktop" when it resets a breakpoint override). */
  clearLabel: string;
}) {
  const display = styleToDisplay(style);
  const firstLit = display.lit.findIndex(Boolean);
  const [focusIndex, setFocusIndex] = React.useState<number | null>(null);
  const tabStop = focusIndex ?? (firstLit >= 0 ? firstLit : 4);
  const cellRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  // A stack with both stretch and space-between fills both axes: a cell has nothing to place.
  const bothFill = display.mode !== "grid" && display.stretch && display.spaceBetween;
  const groupHint = disabled ? undefined : bothFill ? BOTH_FILL_HINT : undefined;
  const hintIds = { both: React.useId(), stretch: React.useId() };
  const describedBy = (hint: string | undefined) =>
    hint === BOTH_FILL_HINT ? hintIds.both : hint === STRETCH_HINT ? hintIds.stretch : undefined;
  const cellHint = (lit: boolean) =>
    disabled ? undefined : bothFill ? BOTH_FILL_HINT : display.mode !== "grid" && display.stretch && lit ? STRETCH_HINT : undefined;

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const delta: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const move = delta[e.key];
    if (!move) return;
    e.preventDefault();
    e.stopPropagation();
    const row = Math.min(2, Math.max(0, Math.floor(tabStop / 3) + move[0]));
    const col = Math.min(2, Math.max(0, (tabStop % 3) + move[1]));
    const next = row * 3 + col;
    setFocusIndex(next);
    cellRefs.current[next]?.focus();
  }

  return (
    <div className="flex flex-col items-start">
      <div
        role="group"
        aria-label={display.mode === "grid" ? "Align items in their cells" : "Alignment"}
        data-alignment-grid={display.mode}
        data-disabled={disabled ? "true" : undefined}
        title={disabled ? FORBIDDEN_FIELD_TITLE : groupHint}
        aria-describedby={describedBy(groupHint)}
        onKeyDown={onKeyDown}
        className={cn(
          "grid h-[84px] w-[84px] grid-cols-3 grid-rows-3 rounded-[4px] bg-[var(--inspector-control-bg)] p-[3px]",
          disabled && "cursor-not-allowed opacity-50"
        )}
      >
        {display.lit.map((lit, i) => {
          const cell: AlignCell = { row: Math.floor(i / 3) as AlignIndex, col: (i % 3) as AlignIndex };
          return (
            <button
              key={i}
              ref={(el) => {
                cellRefs.current[i] = el;
              }}
              type="button"
              data-align-cell={i}
              aria-label={cellLabel(cell, display.mode)}
              aria-pressed={lit}
              title={cellHint(lit)}
              aria-describedby={describedBy(cellHint(lit))}
              tabIndex={i === tabStop ? 0 : -1}
              disabled={disabled}
              onFocus={() => setFocusIndex(i)}
              onClick={() => onPick(cell)}
              className={cn(
                "group flex min-h-6 min-w-6 cursor-pointer items-center justify-center rounded-[2px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed",
                lit ? "text-[var(--accent)]" : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              )}
            >
              {lit ? (
                <AlignmentCellGlyph row={cell.row} col={cell.col} />
              ) : (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "h-[3px] w-[3px] rounded-full bg-current",
                      !disabled && "group-hover:hidden"
                    )}
                  />
                  {!disabled && (
                    <AlignmentCellGlyph
                      row={cell.row}
                      col={cell.col}
                      className="hidden opacity-65 group-hover:flex"
                    />
                  )}
                </>
              )}
            </button>
          );
        })}
      </div>
      <span id={hintIds.both} className="sr-only">
        {BOTH_FILL_HINT}
      </span>
      <span id={hintIds.stretch} className="sr-only">
        {STRETCH_HINT}
      </span>
      {display.note && (
        <span className="mt-1 flex w-[84px] flex-col items-start gap-0.5">
          <span data-align-note className="w-full break-words font-mono text-[10px] leading-[13px] text-[var(--text-muted)]">
            {display.note}
          </span>
          {display.gridJustify && !disabled && (
            <button
              type="button"
              data-clear-grid-justify
              aria-label={`${clearLabel} (track alignment ${display.gridJustify})`}
              title={clearLabel}
              onClick={onClearGridJustify}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] outline-none hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
            >
              <IconMinus size={12} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

// ── Draft text field (grid tracks) ──────────────────────────────────────────

const FR_TRACK = /^(\d+(?:\.\d+)?|\.\d+)fr$/;
const RATIO_TEXT = /^(?:\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*(?:\d+(?:\.\d+)?|\.\d+))+$/;

/** Splits a track list on top-level spaces and ignores optional grid line names. */
function splitTracks(template: string): string[] {
  const tracks: string[] = [];
  let depth = 0;
  let inLineNames = false;
  let current = "";
  for (const ch of template.trim()) {
    if (inLineNames) {
      if (ch === "]") inLineNames = false;
      continue;
    }
    if (ch === "[" && depth === 0) {
      if (current) tracks.push(current);
      current = "";
      inLineNames = true;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) tracks.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) tracks.push(current);
  return tracks;
}

/**
 * Whole-number percentages that add to 100, e.g. 0.85fr 1.15fr → 43 / 57, 3fr 3fr 1fr → 43 / 43 / 14.
 * Tracks with the same weight always get the same number: each weight is rounded, then the
 * difference from 100 is settled one weight-group at a time (whole groups only, the group whose
 * rounding error leans furthest that way first). When no group fits the remaining difference the
 * tracks stay equal and the sum can be off by that much.
 */
function percentages(weights: number[]): number[] | null {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  const groups = new Map<number, { raw: number; value: number; size: number }>();
  for (const w of weights) {
    const g = groups.get(w);
    if (g) g.size += 1;
    else groups.set(w, { raw: (w / total) * 100, value: Math.round((w / total) * 100), size: 1 });
  }
  let diff = 100 - [...groups.values()].reduce((sum, g) => sum + g.value * g.size, 0);
  while (diff !== 0) {
    const step = Math.sign(diff);
    let best: { raw: number; value: number; size: number } | undefined;
    for (const g of groups.values()) {
      if (g.size > Math.abs(diff)) continue;
      if (!best || (g.raw - g.value) * step > (best.raw - best.value) * step) best = g;
    }
    if (!best) break;
    best.value += step;
    diff -= step * best.size;
  }
  return weights.map((w) => groups.get(w)!.value);
}

/**
 * How the Columns field reads at rest: the track count for the leading label, and the value as a
 * designer reads it ("Equal" for repeat(N, 1fr), "43 / 57" for fr tracks). Anything else (px,
 * minmax, auto-fill) shows as written. The raw template is in the title and comes back on focus.
 */
function describeColumns(template: string | undefined): { count: number | null; display: string } {
  const value = template?.trim() ?? "";
  if (!value) return { count: null, display: "" };
  const tracks = splitTracks(value);
  const repeat = tracks.length === 1 ? /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/.exec(tracks[0]) : null;
  if (repeat) {
    const count = Number(repeat[1]) * splitTracks(repeat[2]).length;
    return {
      count: Number.isSafeInteger(count) && count > 0 ? count : null,
      display: !value.includes("[") && repeat[2].trim() === "1fr" ? "Equal" : value,
    };
  }
  if (/repeat\(|^(none|subgrid|masonry|inherit|initial|unset|revert(?:-layer)?)(?:\s|$)/.test(value)) {
    return { count: null, display: value };
  }
  const frs = tracks.map((t) => FR_TRACK.exec(t));
  if (tracks.length > 0 && !value.includes("[") && frs.every(Boolean)) {
    const weights = frs.map((m) => Number(m![1]));
    if (weights.every((w) => Number.isFinite(w) && w > 0)) {
      const equal = weights.every((w) => w === weights[0]);
      const ratio = equal ? "Equal" : percentages(weights)?.join(" / ");
      if (ratio) return { count: tracks.length, display: ratio };
    }
  }
  return { count: tracks.length || null, display: value };
}

/** Field text back to a track list: "40 / 60" becomes "40fr 60fr"; the rest goes through fieldToTracks. */
function columnsFieldToTracks(text: string): string | undefined {
  const value = text.trim();
  if (RATIO_TEXT.test(value)) {
    return value
      .split("/")
      .map((part) => `${part.trim()}fr`)
      .join(" ");
  }
  return fieldToTracks(value, "columns");
}

function TrackField({
  leading,
  label,
  value,
  display,
  placeholder,
  disabled,
  hasOverride,
  onResetOverride,
  onCommit,
}: {
  leading: string;
  label: string;
  /** Editable text (what focus shows and what a commit is compared against). */
  value: string;
  /** Text at rest; defaults to `value`. */
  display?: string;
  placeholder: string;
  disabled?: boolean;
  hasOverride?: boolean;
  onResetOverride?: () => void;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = React.useState<string | null>(null);
  // The at-rest text ("Equal", "43 / 57") is display only: while focused the field always holds the
  // editable form, so Enter / Escape followed by more typing never edits the display text.
  const [focused, setFocused] = React.useState(false);
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };
  return (
    <InspectorGlyphTextField
      leading={leading}
      label={label}
      className="[&_[data-field-leading]]:w-auto [&_[data-field-leading]]:pr-1"
      value={draft ?? (focused ? value : display ?? value)}
      placeholder={placeholder}
      disabled={disabled}
      hasOverride={hasOverride}
      onResetOverride={onResetOverride}
      title={value || undefined}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );
}

// ── Templates popover ───────────────────────────────────────────────────────

function TemplatesPopover({
  value,
  disabled,
  onChange,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string | undefined) => void;
  onCommit: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const panelId = React.useId();

  const close = React.useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!open) return;
    // Opening moves focus to the first thumbnail.
    panelRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function onPointerDown(e: MouseEvent) {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      close(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, close]);

  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          // Closing is this popover's job; the canvas handler on window would deselect the node.
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }}
      onBlur={(e) => {
        // Focus moving to another control closes the popover. Safari and Firefox on macOS do not
        // focus a button on mousedown, so a click on a thumbnail blurs with relatedTarget null;
        // that must not close it before the click lands. Outside clicks close it through the
        // document mousedown listener.
        const next = e.relatedTarget as Node | null;
        if (open && next && !e.currentTarget.contains(next)) close(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        data-grid-templates-button
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={disabled}
        title={disabled ? FORBIDDEN_FIELD_TITLE : "Grid templates"}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex h-[26px] w-full cursor-pointer items-center gap-1.5 rounded-[4px] px-[6px] text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-50",
          open
            ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
        )}
      >
        <IconTemplates />
        Templates
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Grid templates"
          tabIndex={-1}
          data-grid-templates
          className="absolute right-0 top-[30px] z-20 w-[208px] editor-menu p-1.5"
        >
          <GridTemplatePicker value={value} onChange={onChange} onCommit={onCommit} />
        </div>
      )}
    </div>
  );
}

// ── Section ─────────────────────────────────────────────────────────────────

export function LayoutSection({
  style,
  showLayout,
  showPadding,
  selectionKey,
  applyImmediate,
  applyDerived,
  isBreakpoint,
  updateStyle,
  updatePaddingPatch,
  historyFlush,
  hasOverride,
  resetOverride,
  isForbiddenField,
  showFlexChildControls = true,
  taste,
  spacingTokens,
  boundGapTokenId = null,
  boundPaddingTokenId = null,
  onBindGapToken,
  onBindPaddingToken,
}: LayoutSectionProps) {
  const mode = layoutModeOf(style);
  const isGrid = mode === "grid";
  const display = styleToDisplay(style);
  const columns = describeColumns(style.gridTemplate);
  const boundGapToken = React.useMemo(
    () => (boundGapTokenId ? (spacingTokens?.find((t) => t.id === boundGapTokenId) ?? null) : null),
    [boundGapTokenId, spacingTokens]
  );
  const boundPaddingToken = React.useMemo(
    () => (boundPaddingTokenId ? (spacingTokens?.find((t) => t.id === boundPaddingTokenId) ?? null) : null),
    [boundPaddingTokenId, spacingTokens]
  );
  const gap =
    boundGapToken !== null
      ? { row: boundGapToken.resolvedValue, column: boundGapToken.resolvedValue }
      : parseGap(style.gap);
  const padding =
    boundPaddingToken !== null
      ? {
          top: boundPaddingToken.resolvedValue,
          right: boundPaddingToken.resolvedValue,
          bottom: boundPaddingToken.resolvedValue,
          left: boundPaddingToken.resolvedValue,
        }
      : style.padding;

  // The link is UI state for one selection: a new selection starts from whether its sides match.
  const [link, setLink] = React.useState(() => ({ key: selectionKey, linked: sidesEqual(padding) }));
  const linked = link.key === selectionKey ? link.linked : sidesEqual(padding);
  /** Scale picks write top and bottom only on a section with split padding. */
  const verticalPicks = Boolean(taste?.isSection) && !linked;
  const matchingPadding = verticalPicks ? padding?.top === padding?.bottom : sidesEqual(padding);
  const currentPick = matchingPadding ? padding?.top ?? null : null;

  const modeForbidden = isForbiddenField("display") || isForbiddenField("flexDirection");
  const alignForbidden = isForbiddenField("alignItems") || (!isGrid && isForbiddenField("justifyContent"));
  const resetMany = (...props: Array<keyof DesignNodeStyle>) => {
    for (const p of props) if (hasOverride(p)) resetOverride(p);
  };

  function writeGap(next: Partial<typeof gap>) {
    applyDerived(
      (own) => ({
        gap: formatGap({
          ...(boundGapToken !== null
            ? { row: boundGapToken.resolvedValue, column: boundGapToken.resolvedValue }
            : parseGap(own.gap)),
          ...next,
        }),
      }),
      "Changed gap",
      true
    );
  }

  const hasPaddingValue = Boolean(
    boundPaddingTokenId || (padding && (padding.top || padding.right || padding.bottom || padding.left))
  );
  const [paddingOpenState, setPaddingOpenState] = React.useState<{ key: string; open: boolean }>({
    key: "",
    open: false,
  });
  const paddingOpen =
    showLayout ||
    hasPaddingValue ||
    hasOverride("padding") ||
    (paddingOpenState.key === selectionKey && paddingOpenState.open);

  const hasSpacingTokens = Boolean(spacingTokens && spacingTokens.length > 0);
  const linkButton = showPadding ? (
    <InspectorIconButton
      label={linked ? "Edit each padding side" : "Same padding on all sides"}
      pressed={linked}
      disabled={isForbiddenField("padding")}
      onClick={() => setLink({ key: selectionKey, linked: !linked })}
    >
      <IconPaddingSides />
    </InspectorIconButton>
  ) : null;

  const sectionActions =
    showPadding && !showLayout && hasSpacingTokens && onBindPaddingToken ? (
      <div className="flex items-center gap-[2px]">
        <TokenBindPopover
          label="Padding"
          tokens={spacingTokens!}
          boundTokenId={boundPaddingTokenId}
          disabled={isForbiddenField("padding")}
          onBind={onBindPaddingToken}
        />
        {linkButton}
      </div>
    ) : (
      linkButton
    );

  if (!showLayout && showPadding && !paddingOpen) {
    return (
      <div data-layout-section>
        <InspectorDrawerSection
          title="Padding"
          empty
          actions={
            <InspectorIconButton
              label="Add padding"
              disabled={isForbiddenField("padding")}
              onClick={() => setPaddingOpenState({ key: selectionKey, open: true })}
            >
              <IconPlus />
            </InspectorIconButton>
          }
        />
      </div>
    );
  }

  // Canvas keys (Tab, Escape, Delete, Enter, Space) pressed on a control here never reach the
  // canvas: the canvas handler ignores every key from inside the inspector root except undo/redo
  // (app/canvas-v1/hooks/canvas-keyboard-scope.ts).
  return (
    <div data-layout-section>
    <InspectorDrawerSection title={showLayout ? "Layout" : "Padding"} actions={sectionActions}>
      <div className={SECTION_BODY}>
        {showLayout && (
          <>
            <InspectorIconSegmented
              ariaLabel="Layout mode"
              activeClassName="border border-[var(--ed-focus-ring)] bg-[var(--ed-accent-tint)] text-[var(--accent-text)]"
              value={mode}
              options={MODE_OPTIONS}
              disabled={modeForbidden}
              hasOverride={hasOverride("display") || hasOverride("flexDirection")}
              onResetOverride={() => resetMany("display", "flexDirection")}
              onChange={(next) => {
                const label = MODE_OPTIONS.find((o) => o.value === next)!.label;
                applyDerived((own) => layoutModeOf(own) === next ? {} : layoutModePatch(next), `Layout: ${label.toLowerCase()}`);
              }}
            />

            <div className="grid grid-cols-[84px_minmax(0,1fr)] items-start gap-1.5">
              <div className="flex flex-col items-start gap-1">
                <AlignmentGrid
                  style={style}
                  disabled={alignForbidden}
                  onPick={(cell) => applyDerived((own) => cellToStyle(cell, own), "Changed alignment")}
                  clearLabel={hasOverride("justifyContent") ? "Reset to desktop" : "Clear track alignment"}
                  onClearGridJustify={() => {
                    // An override is reset. Otherwise clear it, on grid nodes only (a mixed
                    // selection may hold stacks). On a breakpoint undefined would not survive a
                    // save, so flex-start is written: the only position value the type allows,
                    // it acts as `start` in grid CSS and the display does not name it.
                    if (hasOverride("justifyContent")) resetOverride("justifyContent");
                    else
                      applyDerived(
                        (own) => (layoutModeOf(own) === "grid" ? { justifyContent: isBreakpoint ? "flex-start" : undefined } : {}),
                        "Cleared track alignment"
                      );
                  }}
                />
                <div className="flex flex-wrap gap-0.5" role="group" aria-label="Alignment options">
                  {!isGrid && (
                    <InspectorIconButton
                      label="Space between"
                      pressed={display.spaceBetween}
                      disabled={isForbiddenField("justifyContent")}
                      onClick={() =>
                        applyDerived(() => spaceBetweenPatch(!display.spaceBetween), display.spaceBetween ? "Packed items" : "Space between")
                      }
                    >
                      <IconSpaceBetween className={cn(mode === "column" && "rotate-90")} />
                    </InspectorIconButton>
                  )}
                  <InspectorIconButton
                    label="Stretch"
                    pressed={display.stretch}
                    disabled={isForbiddenField("alignItems")}
                    onClick={() => applyDerived(() => stretchPatch(!display.stretch), display.stretch ? "Stopped stretch" : "Stretch items")}
                  >
                    <IconAlignStretch className={cn(mode === "column" && "rotate-90")} />
                  </InspectorIconButton>
                  {!isGrid && (
                    <InspectorIconButton
                      label="Wrap"
                      pressed={style.flexWrap === "wrap"}
                      disabled={isForbiddenField("flexWrap")}
                      onClick={() =>
                        applyDerived(
                          () => ({ flexWrap: style.flexWrap === "wrap" ? "nowrap" : "wrap" }),
                          style.flexWrap === "wrap" ? "No wrap" : "Wrap"
                        )
                      }
                    >
                      <IconWrap />
                    </InspectorIconButton>
                  )}
                  {(hasOverride("alignItems") || hasOverride("justifyContent")) && !alignForbidden && (
                    // 24px hit area around the 5px dot, beside the toggles rather than over a cell.
                    <button
                      type="button"
                      data-override-reset
                      title="Overridden — click to reset to desktop"
                      aria-label="Reset alignment override"
                      onClick={() => resetMany("alignItems", "justifyContent")}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
                    >
                      <span className="h-[5px] w-[5px] rounded-full bg-[var(--accent)]" aria-hidden />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <InspectorGlyphNumberField
                      leading={<IconGapColumn />}
                      label="Column gap"
                      value={gap.column}
                      placeholder="0"
                      min={0}
                      disabled={isForbiddenField("gap")}
                      hasOverride={hasOverride("gap")}
                      onResetOverride={() => resetOverride("gap")}
                      taste={taste?.field("gapColumn")}
                      onChange={(e) => writeGap({ column: numberOrUndefined(e.target.value) ?? 0 })}
                      onBlur={historyFlush}
                    />
                  </div>
                  {hasSpacingTokens && onBindGapToken && (
                    <TokenBindPopover
                      label="Gap"
                      tokens={spacingTokens!}
                      boundTokenId={boundGapTokenId}
                      disabled={isForbiddenField("gap")}
                      onBind={onBindGapToken}
                    />
                  )}
                </div>
                <InspectorGlyphNumberField
                  leading={<IconGapRow />}
                  label="Row gap"
                  value={gap.row}
                  placeholder="0"
                  min={0}
                  disabled={isForbiddenField("gap")}
                  hasOverride={hasOverride("gap")}
                  onResetOverride={() => resetOverride("gap")}
                  taste={taste?.field("gapRow")}
                  onChange={(e) => writeGap({ row: numberOrUndefined(e.target.value) ?? 0 })}
                  onBlur={historyFlush}
                />
                {isGrid && (
                  <TemplatesPopover
                    value={style.gridTemplate ?? ""}
                    disabled={isForbiddenField("gridTemplate")}
                    onChange={(v) => updateStyle({ gridTemplate: v })}
                    onCommit={historyFlush}
                  />
                )}
              </div>
            </div>

            {isGrid && (
              <div className="grid grid-cols-2 gap-1.5">
                <TrackField
                  leading={columns.count === null ? "Cols" : `${columns.count} ${columns.count === 1 ? "col" : "cols"}`}
                  label="Grid columns"
                  value={tracksToField(style.gridTemplate, "columns")}
                  display={columns.display}
                  placeholder="1"
                  disabled={isForbiddenField("gridTemplate")}
                  hasOverride={hasOverride("gridTemplate")}
                  onResetOverride={() => resetOverride("gridTemplate")}
                  onCommit={(text) => {
                    const next = columnsFieldToTracks(text);
                    applyImmediate({ gridTemplate: next }, next ? `Grid columns: ${next}` : "Removed grid columns");
                  }}
                />
                <TrackField
                  leading="Rows"
                  label="Grid rows"
                  value={tracksToField(style.gridTemplateRows, "rows")}
                  placeholder="auto"
                  disabled={isForbiddenField("gridTemplateRows")}
                  hasOverride={hasOverride("gridTemplateRows")}
                  onResetOverride={() => resetOverride("gridTemplateRows")}
                  onCommit={(text) => {
                    const next = fieldToTracks(text, "rows");
                    applyImmediate({ gridTemplateRows: next }, next ? `Grid rows: ${next}` : "Removed grid rows");
                  }}
                />
              </div>
            )}

            {!isGrid && showFlexChildControls && (
              <div className="grid grid-cols-2 gap-1.5">
                <InspectorGlyphNumberField
                  leading="Grow"
                  label="Flex grow"
                  className="[&_[data-field-leading]]:w-auto [&_[data-field-leading]]:pr-0.5"
                  value={style.flexGrow ?? 0}
                  min={0}
                  step={1}
                  disabled={isForbiddenField("flexGrow")}
                  hasOverride={hasOverride("flexGrow")}
                  onResetOverride={() => resetOverride("flexGrow")}
                  onChange={(e) => updateStyle({ flexGrow: numberOrUndefined(e.target.value) ?? 0 })}
                  onBlur={historyFlush}
                />
                <InspectorGlyphNumberField
                  leading="Shrink"
                  label="Flex shrink"
                  className="[&_[data-field-leading]]:w-auto [&_[data-field-leading]]:pr-0.5"
                  value={style.flexShrink ?? 1}
                  min={0}
                  step={1}
                  disabled={isForbiddenField("flexShrink")}
                  hasOverride={hasOverride("flexShrink")}
                  onResetOverride={() => resetOverride("flexShrink")}
                  onChange={(e) => updateStyle({ flexShrink: numberOrUndefined(e.target.value) ?? 1 })}
                  onBlur={historyFlush}
                />
              </div>
            )}
          </>
        )}

        {showPadding && (
          <div className="flex flex-col gap-1.5" role="group" aria-label="Padding" data-layout-padding={linked ? "linked" : "sides"}>
            {(showLayout || taste?.spacingScale) && (
              <div className="-mb-0.5 flex items-center justify-between gap-1">
                <span className="block text-[11px] text-[var(--text-muted)]">
                  {taste?.spacingScale
                    ? `${showLayout ? "Padding · taste scale" : "Taste scale"}${verticalPicks ? " · top & bottom" : ""}`
                    : "Padding"}
                </span>
                {showLayout && hasSpacingTokens && onBindPaddingToken && (
                  <TokenBindPopover
                    label="Padding"
                    tokens={spacingTokens!}
                    boundTokenId={boundPaddingTokenId}
                    disabled={isForbiddenField("padding")}
                    onBind={onBindPaddingToken}
                  />
                )}
              </div>
            )}
            {taste?.spacingScale && (
              <TasteScalePicks
                scale={taste.spacingScale}
                current={currentPick}
                target={verticalPicks ? "top and bottom" : "all sides"}
                disabled={isForbiddenField("padding")}
                onPick={(v) => {
                  if (v === currentPick) return;
                  applyImmediate(
                    { padding: verticalPicks ? { ...padding, top: v, bottom: v } : { top: v, right: v, bottom: v, left: v } },
                    "Padding from taste scale"
                  );
                }}
              />
            )}
            {linked ? (
              <InspectorGlyphNumberField
                leading={<IconPaddingSides />}
                label="Padding, all sides"
                value={sidesEqual(padding) ? padding?.top ?? "" : ""}
                placeholder={sidesEqual(padding) ? "0" : "Mixed"}
                min={0}
                disabled={isForbiddenField("padding")}
                hasOverride={hasOverride("padding")}
                onResetOverride={() => resetOverride("padding")}
                taste={sidesEqual(padding) ? taste?.field("paddingTop") : undefined}
                onChange={(e) => {
                  const v = numberOrUndefined(e.target.value);
                  updatePaddingPatch({ top: v, right: v, bottom: v, left: v });
                }}
                onBlur={historyFlush}
              />
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {SIDES.map(({ side, label, icon, field }) => (
                  <InspectorGlyphNumberField
                    key={side}
                    leading={icon}
                    label={label}
                    value={padding?.[side] ?? ""}
                    placeholder="0"
                    min={0}
                    disabled={isForbiddenField("padding")}
                    hasOverride={hasOverride("padding")}
                    onResetOverride={() => resetOverride("padding")}
                    taste={taste?.field(field)}
                    onChange={(e) => updatePaddingPatch({ [side]: numberOrUndefined(e.target.value) })}
                    onBlur={historyFlush}
                  />
                ))}
              </div>
            )}
            {taste?.paddingHint}
          </div>
        )}
      </div>
    </InspectorDrawerSection>
    </div>
  );
}
