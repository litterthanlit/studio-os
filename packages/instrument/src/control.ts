import { moveColor, readColor, writeColor } from "./color";
import type { Cell, Control, Edit, Part, Sheet, Take } from "./types";

/** How far past its ends a control can be pushed. */
export const BEYOND = 1.6;

export type Known = Pick<Cell, "value" | "text" | "kind" | "lang" | "tight">;
type Cells = ReadonlyMap<string, Known>;

/** The code can stand at, or past, one end after a kept change or an edit. That end moves out so there is room to play. */
export function roomy(control: Control, cells: Cells, limits: Sheet["limits"]): Control {
  const room = (part: Part): Part => {
    const cell = "cell" in part && cells.get(part.cell);
    if (!("cell" in part) || !cell) return part;
    const base = Number(cell.value);
    const span = Math.abs(part.high - part.low);
    const up = Math.sign(part.high - part.low);
    const [least, most] = limits[part.cell] ?? [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    const within = (x: number) => Math.min(most, Math.max(least, x));
    return { ...part, low: (base - part.low) * up < span * 0.15 ? within(base - up * span * 0.4) : part.low, high: (part.high - base) * up < span * 0.15 ? within(base + up * span * 0.4) : part.high };
  };
  return { ...control, parts: control.parts.map(room) };
}

/** What every cell of a control says when the control stands at `t`. The numbers are already the ones Keep writes. */
export function valuesAt(control: Control, t: number, cells: Cells, limits: Sheet["limits"] = {}): Map<string, number | string> {
  const out = new Map<string, number | string>();
  for (const part of control.parts) {
    if ("cell" in part) {
      const cell = cells.get(part.cell);
      if (!cell || typeof cell.value !== "number") continue;
      const [least, most] = limits[part.cell] ?? [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
      const value = Math.min(most, Math.max(least, between(part, cell.value, t)));
      out.set(part.cell, t === 0 ? cell.value : Number(value.toFixed(placesFor(part))));
      continue;
    }
    const names = typeof part.color === "string" ? [part.color] : part.color;
    const from = names.map((name) => cells.get(name));
    if (from.some((c) => !c)) continue;
    const end = t < 0 ? part.low : part.high;
    const far = Math.abs(t);
    const move = { turn: (end.turn ?? 0) * far, chroma: Math.max(0, 1 + ((end.chroma ?? 1) - 1) * far), light: Math.max(0, 1 + ((end.light ?? 1) - 1) * far) };
    if (names.length === 1) out.set(names[0], t === 0 ? from[0]!.value : writeColor(moveColor(readColor(from[0]!.value).rgb, move), from[0]!.value));
    else {
      const rgb = moveColor(from.map((c) => Number(c!.value)) as [number, number, number], move);
      names.forEach((name, i) => out.set(name, t === 0 ? from[i]!.value : Number(rgb[i].toFixed(3))));
    }
  }
  return out;
}

function between(part: { low: number; high: number }, base: number, t: number) {
  const end = t < 0 ? part.low : part.high;
  const far = Math.abs(t);
  // 0.2 to 4 should pass 1 on the way, not 2. Equal steps of the hand are equal steps of proportion.
  if (base > 0 && end > 0 && Math.max(end / base, base / end) >= 2.5) return base * (end / base) ** far;
  return base + (end - base) * far;
}

const placesFor = (part: { low: number; high: number }) => Math.max(0, Math.min(12, Math.ceil(-Math.log10(Math.abs(part.high - part.low) / 800 || 1))));

export function valuesOf(sheet: Sheet, take: Take, cells: Cells) {
  const out = new Map<string, number | string>();
  for (const control of sheet.controls) for (const [id, value] of valuesAt(control, take[control.id] ?? 0, cells, sheet.limits)) out.set(id, value);
  return out;
}

export const cellsOf = (part: Part) => ("cell" in part ? [part.cell] : [part.color].flat());

/** The smallest change to the source that says what is on screen. */
export function editsOf(sheet: Sheet, take: Take, cells: ReadonlyMap<string, Cell>): Edit[] {
  const edits: Edit[] = [];
  for (const [id, value] of valuesOf(sheet, take, cells)) {
    const cell = cells.get(id)!;
    const text = written(cell, value);
    if (text !== cell.text) edits.push({ file: cell.file, start: cell.start, end: cell.end, was: cell.text, text });
  }
  return edits.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
}

/** Writes a value the way the builder wrote the old one. */
export function written(cell: Known, value: number | string) {
  if (value === cell.value) return cell.text;
  if (typeof value === "string") return cell.lang === "css" ? value : cell.text[0] + value + cell.text.at(-1);
  if (cell.kind === "color") return `0x${value.toString(16).padStart(6, "0")}`;
  let text = plain(value);
  if (cell.lang === "css") return text;
  // A whole number where there was an amount stays an amount, so it is found again after it was kept.
  if (!/[.e]/.test(text) && (cell.lang === "glsl" || /[.e]/i.test(cell.text) || value < 2)) text += ".0";
  return cell.tight === "any" || (cell.tight && value < 0) ? `(${text})` : text;
}

function plain(value: number) {
  const text = String(value);
  if (!text.includes("e")) return text;
  const [mantissa, exponent] = Math.abs(value).toString().split("e");
  const digits = mantissa.replace(".", "");
  const point = 1 + Number(exponent);
  const sign = value < 0 ? "-" : "";
  return sign + (point <= 0 ? "0." + "0".repeat(-point) + digits
    : point >= digits.length ? digits.padEnd(point, "0")
    : digits.slice(0, point) + "." + digits.slice(point));
}
