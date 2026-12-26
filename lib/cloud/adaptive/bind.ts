import { createHash } from "node:crypto";
import { z } from "zod";
import { cellsOf } from "../../../packages/instrument/src/control";
import { HEX } from "../../../packages/instrument/src/lift";
import type { Cell, Sheet } from "../../../packages/instrument/src/types";
import { applyEdits, CloudError, exactEdits } from "../edits";
import { cloudOptionSchema } from "../schema";
import type { CloudOption, RenderInput } from "../types";
import type { AdaptiveRecipe } from "./types";
import { hitPattern } from "./point";
import { readAppFromFiles } from "./source";

const cellId = z.string().min(1).max(768);
const number = z.number().finite().min(-1e12).max(1e12);
const color = z.strictObject({
  turn: number.min(-3600).max(3600).optional(),
  chroma: number.min(0).max(100).optional(),
  light: number.min(0).max(100).optional(),
});
const part = z.union([
  z.strictObject({ cell: cellId, low: number, high: number }),
  z.strictObject({
    color: z.union([cellId, z.tuple([cellId, cellId, cellId])]),
    low: color,
    high: color,
  }),
]);
const sheetSchema = z.strictObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(100),
  controls: z.array(z.strictObject({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/),
    label: z.string().trim().min(1).max(60),
    hint: z.string().max(512).optional(),
    parts: z.array(part).min(1).max(24),
  })).min(1).max(8),
  bindings: z.record(cellId, z.union([
    z.strictObject({ how: z.enum(["live", "owner"]) }),
    z.strictObject({ how: z.literal("replay"), call: cellId }),
  ])),
  limits: z.record(cellId, z.tuple([number, number])),
});

function invalid(): never {
  throw new CloudError("These controls no longer match the selected source. Discover them again.", 422);
}

type Discovery = {
  files: RenderInput["files"];
  rootPath: string;
  paths: string[];
  id: string;
  sheet: unknown;
  cells: Cell[];
  title?: string;
  hits?: AdaptiveRecipe["hits"];
};

// No positions, values, names or source code from a preview are authoritative.
// Lift the original confirmed files again without executing the app.
function validate(input: Discovery): { sheet: Sheet; cells: Cell[] } {
  const { files, rootPath, paths, cells } = input;
  if (!Array.isArray(cells) || !cells.length || cells.length > 24) invalid();
  const parsed = sheetSchema.safeParse(input.sheet);
  if (!parsed.success) invalid();
  const sheet: Sheet = parsed.data;
  const app = readAppFromFiles(files, rootPath, paths);
  const known = new Map<string, Cell>();
  for (const raw of cells) {
    const cell = app.cells.get(raw?.id);
    if (!cell || known.has(cell.id) || cell.file !== raw.file || cell.slot !== raw.slot ||
        cell.text !== raw.text || cell.value !== raw.value || cell.kind !== raw.kind ||
        cell.start !== raw.start || cell.end !== raw.end || cell.lang !== raw.lang ||
        cell.unit !== raw.unit || cell.clock !== raw.clock || cell.tight !== raw.tight ||
        (typeof cell.value === "number" ? !Number.isFinite(cell.value) : !HEX.test(cell.value))) invalid();
    known.set(cell.id, { ...cell, code: "" });
  }
  const ids = new Set<string>();
  const bound = new Set<string>();
  for (const control of sheet.controls) {
    if (ids.has(control.id) || Object.hasOwn(Object.prototype, control.id)) invalid();
    ids.add(control.id);
    // Local hints may contain an entire line of code.
    delete control.hint;
    for (const part of control.parts) {
      for (const id of cellsOf(part)) {
        const cell = known.get(id);
        const binding = sheet.bindings[id];
        if (!cell || bound.has(id) || !binding || (binding.how === "replay" && !app.calls.has(binding.call))) invalid();
        if ("cell" in part) {
          if (cell.kind !== "number" || part.low === part.high) invalid();
        } else if (typeof part.color === "string") {
          if (cell.kind !== "color") invalid();
        } else if (cell.kind !== "number" || typeof cell.value !== "number" || cell.value < 0 || cell.value > 1) {
          invalid();
        }
        const limits = sheet.limits[id];
        if (limits && (typeof cell.value !== "number" || limits[0] > cell.value || limits[1] < cell.value)) invalid();
        bound.add(id);
      }
    }
  }
  if (bound.size !== known.size || [...Object.keys(sheet.bindings), ...Object.keys(sheet.limits)].some(id => !bound.has(id))) invalid();
  return { sheet, cells: [...known.values()].sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start) };
}

type Span = { path: string; start: number; end: number; count: number };

// Widen repeated literals until the patch points to exactly one site. Adjacent
// or overlapping matches share one edit, resolved against the same source.
function spanFor(path: string, source: string, cell: Cell): Span {
  if (source.slice(cell.start, cell.end) !== cell.text) invalid();
  for (let size = 0; size <= 4096; size = size ? size * 2 : 1) {
    let start = Math.max(0, cell.start - size);
    let end = Math.min(source.length, cell.end + size);
    if (/[\uDC00-\uDFFF]/.test(source.charAt(start))) start--;
    if (/[\uD800-\uDBFF]/.test(source.charAt(end - 1))) end++;
    const find = source.slice(start, end);
    if (source.indexOf(find) === start && source.lastIndexOf(find) === start) return { path, start, end, count: 1 };
  }
  throw new CloudError("These values are too repetitive to change safely.", 422);
}

function group(input: Discovery, cells: Cell[]) {
  const spans: Span[] = [];
  const sources = new Map<string, string>();
  for (const cell of cells) {
    const path = input.rootPath ? input.rootPath + "/" + cell.file : cell.file;
    if (!sources.has(path)) sources.set(path, Buffer.from(input.files[path]).toString("utf8"));
    const next = spanFor(path, sources.get(path)!, cell);
    spans.push(next);
    while (spans.length > 1) {
      const left = spans.at(-2)!;
      if (left.path !== next.path || left.end < next.start) break;
      next.start = Math.min(left.start, next.start);
      next.end = Math.max(left.end, next.end);
      next.count += left.count;
      spans.splice(-2, 1);
    }
  }
  // Prefer joining the closest sites rather than persisting a whole file.
  while (spans.length > 8) {
    let index = -1;
    let gap = Infinity;
    for (let i = 1; i < spans.length; i++) {
      const a = spans[i - 1], b = spans[i];
      if (a.path === b.path && b.end - a.start <= 12_000 && b.start - a.end < gap) {
        index = i; gap = b.start - a.end;
      }
    }
    if (index < 0) throw new CloudError("These controls need more than eight source edits.", 422);
    const [b] = spans.splice(index, 1);
    const a = spans[index - 1];
    a.end = b.end;
    a.count += b.count;
  }
  const edits = spans.map(({ path, start, end }) => {
    const find = sources.get(path)!.slice(start, end);
    return { path, find, replace: find };
  });
  const regions = spans.map(({ path, start, count }) => ({
    start, count, baseDigest: createHash("sha256").update(input.files[path]).digest("hex"),
  }));
  return { edits, regions };
}

export function createAdaptiveOption(input: Discovery): CloudOption {
  const { sheet, cells } = validate(input);
  const { edits, regions } = group(input, cells);
  const base = cloudOptionSchema.safeParse({
    id: input.id,
    title: input.title ?? sheet.title,
    summary: "Tune " + sheet.controls.map(c => c.label).join(", ") + " in the running app.",
    controls: sheet.controls.map(({ id, label }) => ({ id, label, min: -1, max: 1, step: 0.001, value: 0, unit: "number" })),
    edits,
  });
  if (!base.success) invalid();
  const adaptive: AdaptiveRecipe = { sheet, cells, spans: regions };
  const option = { ...base.data, adaptive };
  if (input.hits) {
    const { context, hitMap } = input.hits;
    const grids = sheet.controls.map(({ id }) => [id, hitMap[id]] as const);
    if (grids.every(([, grid]) => typeof grid === "string" && hitPattern.test(grid))) {
      adaptive.hits = { context, hitMap: Object.fromEntries(grids) };
      // Location hints should never push an otherwise usable recipe over budget.
      if (Buffer.byteLength(JSON.stringify(option)) > 56_000) delete adaptive.hits;
    }
  }
  if (Buffer.byteLength(JSON.stringify(option)) > 56_000) throw new CloudError("This instrument is too large to save.", 413);
  const initial = exactEdits(option);
  if (initial.some(edit => edit.find !== edit.replace)) invalid();
  applyEdits(input.files, input, initial);
  return option;
}
