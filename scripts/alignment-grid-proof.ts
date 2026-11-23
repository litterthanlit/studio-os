/**
 * Proof: the inspector's 3×3 alignment grid maps to DesignNodeStyle both ways
 * (lib/canvas/alignment-grid.ts).
 *
 *   (a) every cell × {row, column}: the click writes the mapped justifyContent/alignItems, and the
 *       written style displays as exactly that one cell (columns are screen-horizontal in both);
 *   (b) space-between: a cell writes only alignItems, keeps space-between, and the lit cells are
 *       the whole line along the main axis; the toggle round-trips;
 *   (c) stretch and baseline: stretch lights the line along the cross axis (all nine with
 *       space-between) and a cell keeps it, writing only justifyContent; baseline lights nothing and names itself; neither value is rewritten by
 *       reading it, and the stretch toggle round-trips;
 *   (d) grid containers: a cell writes only alignItems from its row and never justifyContent; the
 *       whole row lights; a leftover justifyContent is named;
 *   (e) AI-style values: "start"/"end" display as their cell, "space-around", "left" and an unset
 *       style display without inventing a cell and keep the value named;
 *   (f) changedOnly; gap "row column" (0 stays 0) and grid track fields round-trip exactly.
 *
 * Run: npm run proof:alignment-grid
 */
import assert from "node:assert/strict";
import {
  ALIGN_POSITIONS,
  cellLabel,
  cellToStyle,
  changedOnly,
  fieldToTracks,
  formatGap,
  layoutModePatch,
  parseGap,
  spaceBetweenPatch,
  stretchPatch,
  styleToDisplay,
  tracksToField,
  type AlignmentStyle,
} from "../lib/canvas/alignment-grid";

const results: string[] = [];
const idx = [0, 1, 2] as const;
const litCells = (style: AlignmentStyle) =>
  styleToDisplay(style)
    .lit.map((on, i) => (on ? i : -1))
    .filter((i) => i >= 0);

// (a) every cell, both directions
let cellChecks = 0;
for (const direction of ["row", "column"] as const) {
  for (const row of idx) {
    for (const col of idx) {
      const base: AlignmentStyle = { display: "flex", flexDirection: direction, justifyContent: "center", alignItems: "center" };
      const patch = cellToStyle({ row, col }, base);
      const main = direction === "row" ? col : row;
      const cross = direction === "row" ? row : col;
      assert.deepEqual(
        patch,
        { justifyContent: ALIGN_POSITIONS[main], alignItems: ALIGN_POSITIONS[cross] },
        `${direction} cell (${row},${col}) writes justify=${ALIGN_POSITIONS[main]} align=${ALIGN_POSITIONS[cross]}`,
      );
      const written = { ...base, ...patch };
      const display = styleToDisplay(written);
      assert.deepEqual(display.cell, { row, col }, `${direction} cell (${row},${col}) displays back as itself`);
      assert.deepEqual(litCells(written), [row * 3 + col], `${direction} cell (${row},${col}) lights only itself`);
      assert.equal(display.note, null, `${direction} cell (${row},${col}) has no note`);
      assert.match(cellLabel({ row, col }, direction), /^Align /, "cell has an aria label");
      cellChecks += 1;
    }
  }
}
// Screen orientation: top-right in a row is justify end + align start; in a column justify start + align end.
assert.deepEqual(cellToStyle({ row: 0, col: 2 }, { flexDirection: "row", alignItems: "center" }), { justifyContent: "flex-end", alignItems: "flex-start" });
assert.deepEqual(cellToStyle({ row: 0, col: 2 }, { flexDirection: "column", alignItems: "center" }), { justifyContent: "flex-start", alignItems: "flex-end" });
assert.equal(new Set(idx.flatMap((r) => idx.map((c) => cellLabel({ row: r, col: c }, "row")))).size, 9, "nine distinct cell labels");
results.push(`(a) ${cellChecks} cell × direction round trips; top-right maps to justify end/align start in a row, justify start/align end in a column`);

// (b) space-between
for (const direction of ["row", "column"] as const) {
  const base: AlignmentStyle = { display: "flex", flexDirection: direction, ...spaceBetweenPatch(true), alignItems: "flex-start" };
  assert.equal(base.justifyContent, "space-between");
  for (const row of idx) {
    for (const col of idx) {
      const patch = cellToStyle({ row, col }, base);
      const cross = direction === "row" ? row : col;
      assert.deepEqual(patch, { alignItems: ALIGN_POSITIONS[cross] }, `${direction} space-between: cell (${row},${col}) writes only alignItems`);
      const written = { ...base, ...patch };
      const display = styleToDisplay(written);
      assert.equal(display.spaceBetween, true);
      assert.equal(display.cell, null, "space-between names no single cell");
      const expected = direction === "row" ? [0, 1, 2].map((c) => row * 3 + c) : [0, 1, 2].map((r) => r * 3 + col);
      assert.deepEqual(litCells(written), expected, `${direction} space-between lights the main-axis line through (${row},${col})`);
    }
  }
  const off = { ...base, ...spaceBetweenPatch(false) };
  assert.equal(off.justifyContent, "flex-start", "space-between off returns the main axis to start");
  assert.equal(styleToDisplay(off).spaceBetween, false);
}
results.push("(b) space-between: cells write only the cross axis, the main-axis line lights, the toggle writes space-between / flex-start");

// (c) stretch and baseline
for (const direction of ["row", "column"] as const) {
  for (const main of idx) {
    const style: AlignmentStyle = { display: "flex", flexDirection: direction, justifyContent: ALIGN_POSITIONS[main], alignItems: "stretch" };
    const d = styleToDisplay(style);
    assert.equal(d.stretch, true);
    assert.equal(d.cell, null, "stretch names no single cell");
    const expected = direction === "row" ? [0, 1, 2].map((r) => r * 3 + main) : [0, 1, 2].map((c) => main * 3 + c);
    assert.deepEqual(litCells(style), expected, `${direction} stretch at main ${main} lights the cross-axis line`);
    assert.equal(style.alignItems, "stretch", "reading stretch does not rewrite it");
  }
  const both: AlignmentStyle = { flexDirection: direction, justifyContent: "space-between", alignItems: "stretch" };
  assert.equal(litCells(both).length, 9, `${direction} stretch + space-between lights all nine`);
  const baseline: AlignmentStyle = { flexDirection: direction, justifyContent: "center", alignItems: "baseline" };
  const bd = styleToDisplay(baseline);
  assert.deepEqual(litCells(baseline), [], `${direction} baseline lights no cell`);
  assert.equal(bd.note, "Baseline", "baseline is named");
  assert.equal(bd.stretch, false);
}
assert.equal(styleToDisplay({ flexDirection: "row" }).stretch, true, "unset alignItems displays as stretch (what flex renders)");
// A cell keeps stretch: it writes only the main axis, explicit stretch or unset alike.
for (const direction of ["row", "column"] as const) {
  for (const alignItems of ["stretch", undefined] as const) {
    for (const row of idx) {
      for (const col of idx) {
        const main = direction === "row" ? col : row;
        const patch = cellToStyle({ row, col }, { flexDirection: direction, justifyContent: "center", alignItems });
        assert.deepEqual(patch, { justifyContent: ALIGN_POSITIONS[main] }, `${direction} ${alignItems ?? "unset"} align: cell (${row},${col}) writes only justifyContent`);
      }
    }
  }
  assert.deepEqual(
    cellToStyle({ row: 0, col: 0 }, { flexDirection: direction, justifyContent: "space-between", alignItems: "stretch" }),
    {},
    `${direction} space-between + stretch: a cell writes nothing (only the toggles change them)`,
  );
}
const unStretched = { flexDirection: "row" as const, alignItems: "stretch" as const, ...stretchPatch(false) };
assert.equal(unStretched.alignItems, "flex-start", "stretch off writes flex-start");
assert.equal({ ...unStretched, ...stretchPatch(true) }.alignItems, "stretch", "stretch on writes stretch");
results.push("(c) stretch lights the cross-axis line (nine with space-between); a cell keeps stretch (explicit or unset) and writes only justifyContent; baseline lights nothing and is named; toggles round-trip");

// (d) grid containers
for (const row of idx) {
  for (const col of idx) {
    const grid: AlignmentStyle = { display: "grid", justifyContent: "center", alignItems: "flex-start" };
    const patch = cellToStyle({ row, col }, grid);
    assert.deepEqual(patch, { alignItems: ALIGN_POSITIONS[row] }, `grid cell (${row},${col}) writes only alignItems from its row`);
    assert.ok(!("justifyContent" in patch), "grid never writes justifyContent");
    assert.deepEqual(litCells({ ...grid, ...patch }), [0, 1, 2].map((c) => row * 3 + c), `grid lights row ${row}`);
  }
}
assert.equal(new Set(idx.flatMap((r) => idx.map((c) => cellLabel({ row: r, col: c }, "grid")))).size, 9, "grid cells have nine distinct labels (row and column word)");
// A justifyContent left on a grid is named so it can be cleared.
const leftover = styleToDisplay({ display: "grid", justifyContent: "space-between", alignItems: "center" });
assert.equal(leftover.gridJustify, "space-between", "grid names a stored justifyContent");
assert.match(leftover.note ?? "", /space-between/, "the note shows it");
assert.equal(styleToDisplay({ display: "grid", justifyContent: "flex-start" }).gridJustify, null, "flex-start (what clearing writes on a breakpoint) is not named");
assert.equal(styleToDisplay({ display: "grid" }).gridJustify, null, "unset is not named");
assert.equal(styleToDisplay({ display: "flex", justifyContent: "space-between" }).gridJustify, null, "stacks never report gridJustify");
assert.deepEqual(layoutModePatch("grid"), { display: "grid" });
assert.deepEqual(layoutModePatch("row"), { display: "flex", flexDirection: "row" });
assert.deepEqual(layoutModePatch("column"), { display: "flex", flexDirection: "column" });
results.push("(d) grid: cells write alignItems from the row only, never justifyContent; the row lights; a leftover justifyContent is named; mode patches write display + flexDirection");

// (e) AI-style values
const ai = (style: Record<string, unknown>) => style as AlignmentStyle;
assert.deepEqual(styleToDisplay(ai({ flexDirection: "row", justifyContent: "end", alignItems: "start" })).cell, { row: 0, col: 2 }, '"end"/"start" display as their cell');
const around = ai({ flexDirection: "row", justifyContent: "space-around", alignItems: "center" });
assert.deepEqual(litCells(around), [], "space-around lights no cell");
assert.equal(styleToDisplay(around).note, "space-around", "space-around is named");
assert.equal((around as Record<string, unknown>).justifyContent, "space-around", "reading space-around keeps it");
const left = ai({ flexDirection: "column", justifyContent: "center", alignItems: "left" });
assert.deepEqual(litCells(left), [], "alignItems left lights no cell");
assert.equal(styleToDisplay(left).note, "left");
assert.deepEqual(cellToStyle({ row: 1, col: 1 }, around), { justifyContent: "center", alignItems: "center" }, "a click on top of an unknown value writes canonical values");
const unset = styleToDisplay({});
assert.equal(unset.mode, "column", "unset style is a column stack");
assert.deepEqual(unset.lit, [true, true, true, false, false, false, false, false, false], "unset: start + stretch lights the top row");
results.push('(e) "start"/"end" map to cells; space-around and "left" light nothing and are named, unchanged; unset reads as column, start, stretch');

// (f) gap and grid tracks
const gapCases: Array<[unknown, { row: number; column: number }]> = [
  [undefined, { row: 0, column: 0 }],
  [16, { row: 16, column: 16 }],
  ["16 24", { row: 16, column: 24 }],
  ["8", { row: 8, column: 8 }],
];
for (const [gap, pair] of gapCases) assert.deepEqual(parseGap(gap as never), pair, `parseGap(${JSON.stringify(gap)})`);
assert.equal(formatGap({ row: 16, column: 24 }), "16 24", "split gap writes \"row column\"");
assert.equal(formatGap({ row: 24, column: 24 }), 24, "equal gaps write a single number");
assert.equal(formatGap({ row: 0, column: 0 }), 0, "zero gap writes 0 (a real override on a breakpoint, survives JSON)");
assert.equal(formatGap(parseGap("16 24")), "16 24", '"16 24" round-trips exactly');
assert.equal(formatGap(parseGap(32)), 32, "32 round-trips exactly");
assert.equal(tracksToField("repeat(3, 1fr)", "columns"), "3");
assert.equal(tracksToField("2fr 1fr", "columns"), "2fr 1fr");
assert.equal(fieldToTracks("4", "columns"), "repeat(4, 1fr)");
assert.equal(fieldToTracks("2", "rows"), "repeat(2, auto)");
assert.equal(fieldToTracks("240px 1fr", "columns"), "240px 1fr");
assert.equal(fieldToTracks(" ", "rows"), undefined);
for (const t of ["repeat(3, 1fr)", "2fr 1fr", "repeat(auto-fill, minmax(200px, 1fr))"]) {
  assert.equal(fieldToTracks(tracksToField(t, "columns"), "columns"), t, `${t} round-trips through the C field`);
}
// changedOnly drops keys whose value would not change.
assert.deepEqual(
  changedOnly({ justifyContent: "center", alignItems: "flex-end" }, { justifyContent: "center", alignItems: "center" }),
  { alignItems: "flex-end" },
  "changedOnly keeps only the changed key",
);
assert.deepEqual(changedOnly({ display: "flex", flexDirection: "row" }, { display: "flex", flexDirection: "row" }), {}, "an unchanged patch is empty");
results.push('(f) changedOnly drops unchanged keys; gap: "16 24" ↔ row 16 / column 24, equal sides write one number; C/R fields round-trip repeat(N) and custom templates');

for (const line of results) console.log(line);
console.log("alignment-grid proof: 6/6 checks passed");
