/**
 * The 3×3 alignment grid in the inspector's Layout section, and how it maps to DesignNodeStyle.
 *
 * A cell is (row, col), 0..2 each. Rows run top → bottom and columns left → right on screen,
 * whatever the stack direction. The stored fields follow the direction:
 *
 *   horizontal stack (flexDirection "row"):    column → justifyContent, row → alignItems
 *   vertical stack   (flexDirection "column"): row → justifyContent, column → alignItems
 *
 * Space-between (`justifyContent: "space-between"`) fills the main axis, so a cell then picks only
 * the cross axis and the whole line along the main axis is lit.
 *
 * Stretch (`alignItems: "stretch"`, also what an unset alignItems renders as in a flex container)
 * fills the cross axis, so the whole line along the cross axis is lit. With space-between as well,
 * all nine cells are lit. Baseline has no position on the grid: no cell is lit and the state names
 * it. Values the model types do not list (an AI or an older document may write "space-around" or
 * "start") are kept as they are; "start"/"end" display as flex-start/flex-end, anything else lights
 * no cell on that axis and is named in the state. Nothing here rewrites a value until a cell or
 * toggle is clicked.
 *
 * Grid containers: DesignNodeStyle has no justifyItems, and justifyContent on a grid moves the
 * tracks, not the items (and does nothing while the tracks use fr). The one storable axis is
 * alignItems, which places items vertically inside their cells. So on a grid a cell writes only
 * alignItems from its row, every cell of that row lights together, and justifyContent is left
 * untouched.
 */

import type { DesignNodeStyle } from "./design-node";

export type AlignIndex = 0 | 1 | 2;
export type AlignCell = { row: AlignIndex; col: AlignIndex };
export type LayoutMode = "column" | "row" | "grid";

type Justify = NonNullable<DesignNodeStyle["justifyContent"]>;
type Align = NonNullable<DesignNodeStyle["alignItems"]>;

export const ALIGN_POSITIONS = ["flex-start", "center", "flex-end"] as const satisfies readonly Justify[];
export type AlignPosition = (typeof ALIGN_POSITIONS)[number];

export type AlignmentStyle = Pick<DesignNodeStyle, "display" | "flexDirection" | "justifyContent" | "alignItems">;

/** The layout mode the inspector shows: grid, else the flex direction (column when unset). */
export function layoutModeOf(style: Pick<DesignNodeStyle, "display" | "flexDirection">): LayoutMode {
  if (style.display === "grid") return "grid";
  return style.flexDirection === "row" ? "row" : "column";
}

/** The style patch the mode row writes. */
export function layoutModePatch(mode: LayoutMode): Partial<DesignNodeStyle> {
  if (mode === "grid") return { display: "grid" };
  return { display: "flex", flexDirection: mode };
}

/** Grid axis index of a stored position, or null when the value has no place on the grid. */
export function positionIndex(value: string | undefined): AlignIndex | null {
  switch (value) {
    case "flex-start":
    case "start":
      return 0;
    case "center":
      return 1;
    case "flex-end":
    case "end":
      return 2;
    default:
      return null;
  }
}

/** Style written when a cell is clicked (cell → model). */
export function cellToStyle(cell: AlignCell, style: AlignmentStyle): Partial<DesignNodeStyle> {
  const mode = layoutModeOf(style);
  if (mode === "grid") return { alignItems: ALIGN_POSITIONS[cell.row] };
  const main = mode === "row" ? cell.col : cell.row;
  const cross = mode === "row" ? cell.row : cell.col;
  if (style.justifyContent === "space-between") return { alignItems: ALIGN_POSITIONS[cross] };
  return { justifyContent: ALIGN_POSITIONS[main], alignItems: ALIGN_POSITIONS[cross] };
}

/** What the grid shows for a style (model → display). */
export type AlignmentDisplay = {
  mode: LayoutMode;
  /** Lit cells, row-major (index = row * 3 + col). */
  lit: boolean[];
  /** The one cell the values name exactly, when there is one. */
  cell: AlignCell | null;
  spaceBetween: boolean;
  stretch: boolean;
  /** Short words for a state the cells cannot show ("Baseline", or an unrecognised value). */
  note: string | null;
};

export function styleToDisplay(style: AlignmentStyle): AlignmentDisplay {
  const mode = layoutModeOf(style);
  // Flex renders an unset alignItems as stretch; CSS grid does the same (align-items: normal).
  const align = style.alignItems ?? "stretch";
  const stretch = align === "stretch";
  const notes: string[] = [];
  if (align === "baseline") notes.push("Baseline");

  const crossIndex = positionIndex(align);
  if (crossIndex === null && !stretch && align !== "baseline") notes.push(String(align));

  if (mode === "grid") {
    const rows: number[] = stretch ? [0, 1, 2] : crossIndex === null ? [] : [crossIndex];
    const lit = Array.from({ length: 9 }, (_, i) => rows.includes(Math.floor(i / 3)));
    return { mode, lit, cell: null, spaceBetween: false, stretch, note: notes.join(" · ") || null };
  }

  const justify = style.justifyContent ?? "flex-start";
  const spaceBetween = justify === "space-between";
  const mainIndex = positionIndex(justify);
  if (!spaceBetween && mainIndex === null) notes.push(String(justify));

  const mainSet: number[] = spaceBetween ? [0, 1, 2] : mainIndex === null ? [] : [mainIndex];
  const crossSet: number[] = stretch ? [0, 1, 2] : crossIndex === null ? [] : [crossIndex];
  const lit = Array.from({ length: 9 }, (_, i) => {
    const row = Math.floor(i / 3);
    const col = i % 3;
    const main = mode === "row" ? col : row;
    const cross = mode === "row" ? row : col;
    return mainSet.includes(main) && crossSet.includes(cross);
  });
  const cell =
    mainIndex !== null && crossIndex !== null && !spaceBetween
      ? mode === "row"
        ? { row: crossIndex, col: mainIndex }
        : { row: mainIndex, col: crossIndex }
      : null;
  return { mode, lit, cell, spaceBetween, stretch, note: notes.join(" · ") || null };
}

/** Space-between toggle: on writes space-between; off returns the main axis to start. */
export function spaceBetweenPatch(on: boolean): Partial<DesignNodeStyle> {
  return { justifyContent: on ? "space-between" : "flex-start" };
}

/** Stretch toggle: on writes stretch; off places items at the start of the cross axis. */
export function stretchPatch(on: boolean): Partial<DesignNodeStyle> {
  return { alignItems: on ? "stretch" : ("flex-start" satisfies Align) };
}

const ROW_WORDS = ["top", "middle", "bottom"] as const;
const COL_WORDS = ["left", "centre", "right"] as const;

/** Accessible name for a cell, e.g. "Align top left"; on a grid only the row matters. */
export function cellLabel(cell: AlignCell, mode: LayoutMode): string {
  if (mode === "grid") return `Align items to ${ROW_WORDS[cell.row]} of their cells`;
  if (cell.row === 1 && cell.col === 1) return "Align centre";
  return `Align ${ROW_WORDS[cell.row]} ${COL_WORDS[cell.col]}`;
}

// ── Gap: a number, or "rowGap columnGap" ─────────────────────────────────────

export type GapPair = { row: number; column: number };

/** Reads `gap` as row and column values. A split string is "row column", as the renderer reads it. */
export function parseGap(gap: DesignNodeStyle["gap"]): GapPair {
  if (gap == null) return { row: 0, column: 0 };
  if (typeof gap === "number") return { row: gap, column: gap };
  const parts = gap.trim().split(/\s+/).map((p) => parseFloat(p));
  const row = Number.isFinite(parts[0]) ? parts[0] : 0;
  const column = parts.length >= 2 && Number.isFinite(parts[1]) ? parts[1] : row;
  return { row, column };
}

/** Writes row and column back: one number when they are equal (undefined at 0), else "row column". */
export function formatGap(pair: GapPair): DesignNodeStyle["gap"] {
  if (pair.row === pair.column) return pair.row === 0 ? undefined : pair.row;
  return `${pair.row} ${pair.column}`;
}

// ── Grid tracks: "C" and "R" fields ──────────────────────────────────────────

const REPEAT_COLUMNS = /^repeat\(\s*(\d+)\s*,\s*1fr\s*\)$/;
const REPEAT_ROWS = /^repeat\(\s*(\d+)\s*,\s*auto\s*\)$/;

/** Field text for a track list: the count for repeat(N, 1fr|auto), else the template as written. */
export function tracksToField(template: string | undefined, axis: "columns" | "rows"): string {
  if (!template) return "";
  const match = (axis === "columns" ? REPEAT_COLUMNS : REPEAT_ROWS).exec(template.trim());
  return match ? match[1] : template;
}

/** Track list for field text: a bare count becomes repeat(N, 1fr) / repeat(N, auto); other text is kept. */
export function fieldToTracks(text: string, axis: "columns" | "rows"): string | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  if (/^\d+$/.test(value)) {
    const n = Math.max(1, Number(value));
    return axis === "columns" ? `repeat(${n}, 1fr)` : `repeat(${n}, auto)`;
  }
  return value;
}
