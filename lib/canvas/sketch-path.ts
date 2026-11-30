/**
 * Pure, isomorphic geometry, quantization, SVG path derivation, sanitization,
 * and byte-budget helpers for `SketchItem` freehand sketching & redlining.
 *
 * Zero React, DOM, or Node-only imports so this module runs identically in
 * browser, Next.js API routes, MCP tools, proof scripts, and Convex functions.
 *
 * Storage invariants:
 * - No `pathD` is ever stored on `SketchStroke`. Smooth SVG paths are derived
 *   deterministically from quantized `points` at render/snapshot time.
 * - `points` is a flat array of half-pixel quantized local integers
 *   `[x0, y0, x1, y1, ...]` where each int represents `Math.round(localPx * 2)`.
 * - Total serialized UTF-8 byte size across all `SketchItem`s in a canvas is
 *   capped at `MAX_CANVAS_SKETCH_BYTES` (128 KB).
 */

import type { Breakpoint } from "./compose";
import { artboardDisplayDimensions } from "./responsive-tree";
import type { BaseCanvasItem, CanvasItem, SketchItem } from "./unified-canvas-state";

// ─── Constants ───────────────────────────────────────────────────────────────

export const MAX_SKETCH_STROKES = 150;
/** Maximum simplified point pairs per stroke (512 flat integers). */
export const MAX_SKETCH_POINTS = 256;
/** Hard serialized UTF-8 JSON budget across all SketchItems on a canvas (128 KB). */
export const MAX_CANVAS_SKETCH_BYTES = 131_072;
export const SKETCH_HIGHLIGHTER_OPACITY = 0.35;

export const SKETCH_STROKE_WIDTHS = {
  pen: 2.5,
  marker: 5,
  highlighter: 16,
} as const;

export const SKETCH_DEFAULT_INK_LIGHT = "#1A1A1A";
export const SKETCH_DEFAULT_INK_DARK = "#F0F0F2";

/**
 * 5 curated ink swatches.
 * Redline crimson `#DC2626` is intentionally distinct from `#E11D48` Alt-hover spacing guides.
 */
export const SKETCH_INK_SWATCHES = [
  { id: "ink", label: "Ink", color: "#1A1A1A", darkColor: "#F0F0F2" },
  { id: "accent", label: "Accent", color: "#4B57DB", darkColor: "#4B57DB" },
  { id: "redline", label: "Redline", color: "#DC2626", darkColor: "#DC2626" },
  { id: "amber", label: "Amber", color: "#D97706", darkColor: "#D97706" },
  { id: "emerald", label: "Emerald", color: "#059669", darkColor: "#059669" },
] as const;

const VALID_STYLES = new Set<SketchToolStyle>(["pen", "marker", "highlighter"]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MIN_STROKE_WIDTH = 1;
const MAX_STROKE_WIDTH = 24;
const MIN_SKETCH_SIZE = 24;
const MAX_QUANTIZED_COORD = 1_000_000;
const MAX_NAME_CHARS = 120;
const MAX_LABEL_CHARS = 200;

// ─── Types ───────────────────────────────────────────────────────────────────

export type SketchPoint = { x: number; y: number };

export type SketchToolStyle = "pen" | "marker" | "highlighter";

export type SketchStroke = {
  id: string;
  /** Flat half-pixel quantized local coordinates: [x0, y0, x1, y1, ...]. */
  points: number[];
  color: string;
  strokeWidth: number;
  style?: SketchToolStyle;
  createdAt?: number;
};

export type SketchWorldRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  attached: boolean;
};

export type CreateSketchItemInput = {
  id?: string;
  strokeId?: string;
  points: ReadonlyArray<SketchPoint>;
  color: string;
  strokeWidth: number;
  style?: SketchToolStyle;
  targetItemId?: string | null;
  name?: string;
  label?: string;
  createdAt?: number;
  existingItems?: readonly CanvasItem[];
};

export type AppendSketchStrokeOptions = {
  id?: string;
  color: string;
  strokeWidth: number;
  style?: SketchToolStyle;
  createdAt?: number;
};

// ─── Internal Helpers ────────────────────────────────────────────────────────

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function clampStrokeWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width)) {
    return SKETCH_STROKE_WIDTHS.pen;
  }
  return Math.max(MIN_STROKE_WIDTH, Math.min(MAX_STROKE_WIDTH, width));
}

function sanitizeHexColor(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (HEX_COLOR_RE.test(trimmed)) return trimmed;
  }
  return SKETCH_DEFAULT_INK_LIGHT;
}

function sanitizeStyle(raw: unknown): SketchToolStyle | undefined {
  if (typeof raw === "string" && VALID_STYLES.has(raw as SketchToolStyle)) {
    return raw as SketchToolStyle;
  }
  return undefined;
}

function strokePadding(strokeWidth: number, minPad = 12): number {
  return Math.max(minPad, Math.ceil(clampStrokeWidth(strokeWidth) / 2) + 4);
}

function formatSvgCoord(value: number): string {
  const normalized = normalizeZero(Math.round(value * 100) / 100);
  return String(normalized);
}

/**
 * Perpendicular distance from point P to segment AB.
 * Falls back to Euclidean distance PA when A and B coincide (important for closed loops).
 */
function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

function utf8ByteLength(str: string): number {
  if (textEncoder) {
    return textEncoder.encode(str).length;
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function downsamplePoints<T>(points: readonly T[], maxCount: number): T[] {
  if (points.length <= maxCount) return [...points];
  if (maxCount <= 1) return points.length > 0 ? [points[0]!] : [];
  const out: T[] = [];
  const lastIdx = points.length - 1;
  const denom = maxCount - 1;
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * lastIdx) / denom);
    out.push(points[idx]!);
  }
  return out;
}

function getTargetDisplayName(target: CanvasItem): string {
  if ("name" in target && typeof target.name === "string" && target.name.trim()) {
    return target.name.trim();
  }
  if (target.kind === "reference" && target.title?.trim()) {
    return target.title.trim();
  }
  return target.kind.charAt(0).toUpperCase() + target.kind.slice(1);
}

function nextDefaultSketchName(
  existingItems: readonly CanvasItem[],
  target?: CanvasItem,
): string {
  const existingSketches = existingItems.filter(
    (item): item is SketchItem => item.kind === "sketch",
  );

  if (target) {
    const base = `Markup · ${getTargetDisplayName(target)}`.slice(0, MAX_NAME_CHARS - 8);
    const used = new Set(existingSketches.map((s) => s.name.trim().toLowerCase()));
    if (!used.has(base.toLowerCase())) return base;
    let n = 2;
    while (used.has(`${base} ${n}`.toLowerCase())) {
      n += 1;
    }
    return `${base} ${n}`;
  }

  let maxNum = 0;
  for (const sketch of existingSketches) {
    const match = /^Sketch\s+(\d+)$/i.exec(sketch.name.trim());
    if (match) {
      maxNum = Math.max(maxNum, Number.parseInt(match[1]!, 10));
    }
  }
  return `Sketch ${maxNum + 1}`;
}

// ─── Geometry & Path Derivation ──────────────────────────────────────────────

/**
 * Iterative Ramer–Douglas–Peucker simplification, capped to `MAX_SKETCH_POINTS`
 * (uniformly downsampling while preserving endpoints if still over cap).
 */
export function simplifySketchPoints(
  rawPoints: ReadonlyArray<SketchPoint>,
  epsilon = 1.5,
): Array<SketchPoint> {
  const valid: SketchPoint[] = [];
  for (const pt of rawPoints) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const prev = valid[valid.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y) continue;
    valid.push({ x: pt.x, y: pt.y });
  }

  if (valid.length <= 2) {
    return valid;
  }

  const tol = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 1.5;
  const keep = new Uint8Array(valid.length);
  keep[0] = 1;
  keep[valid.length - 1] = 1;

  // Iterative stack avoids call-stack overflow on very long freehand strokes.
  const stack: Array<[number, number]> = [[0, valid.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;

    const a = valid[start]!;
    const b = valid[end]!;
    let maxDist = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = valid[i]!;
      const dist = pointToSegmentDistance(p.x, p.y, a.x, a.y, b.x, b.y);
      if (dist > maxDist) {
        maxDist = dist;
        maxIdx = i;
      }
    }

    if (maxDist > tol && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const simplified: SketchPoint[] = [];
  for (let i = 0; i < valid.length; i++) {
    if (keep[i]) simplified.push(valid[i]!);
  }

  return downsamplePoints(simplified, MAX_SKETCH_POINTS);
}

/**
 * Quantize canvas/world points relative to `origin` into a flat array of
 * half-pixel integers: `[x0, y0, x1, y1, ...]` where each int = `Math.round(localPx * 2)`.
 */
export function quantizeSketchPoints(
  points: ReadonlyArray<SketchPoint>,
  origin: SketchPoint,
): number[] {
  const ox = Number.isFinite(origin.x) ? origin.x : 0;
  const oy = Number.isFinite(origin.y) ? origin.y : 0;
  const capped = downsamplePoints(points, MAX_SKETCH_POINTS);
  const flat: number[] = [];
  for (const pt of capped) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const qx = normalizeZero(
      Math.max(-MAX_QUANTIZED_COORD, Math.min(MAX_QUANTIZED_COORD, Math.round((pt.x - ox) * 2))),
    );
    const qy = normalizeZero(
      Math.max(-MAX_QUANTIZED_COORD, Math.min(MAX_QUANTIZED_COORD, Math.round((pt.y - oy) * 2))),
    );
    flat.push(qx, qy);
  }
  return flat;
}

/**
 * Convert half-pixel quantized flat integers back to local floating-point coordinates.
 */
export function dequantizeSketchPoints(flat: readonly number[]): Array<SketchPoint> {
  const out: SketchPoint[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const x = flat[i];
    const y = flat[i + 1];
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }
    out.push({ x: normalizeZero(x / 2), y: normalizeZero(y / 2) });
  }
  return out;
}

/**
 * Deterministically derive a smooth midpoint quadratic Bezier SVG `d` string
 * from quantized `points` at render/snapshot time.
 *
 * - 0 points -> `""`
 * - 1 point  -> `"M x y L x y"` (crisp dot with `strokeLinecap="round"`)
 * - 2 points -> `"M x0 y0 L x1 y1"`
 * - 3+ points -> C1-continuous midpoint quadratic curve `"M ... Q ..."`
 */
export function buildSmoothSketchPathD(flatPoints: readonly number[]): string {
  const pts = dequantizeSketchPoints(flatPoints);
  if (pts.length === 0) return "";

  const p0 = pts[0]!;
  if (pts.length === 1) {
    const x = formatSvgCoord(p0.x);
    const y = formatSvgCoord(p0.y);
    return `M ${x} ${y} L ${x} ${y}`;
  }

  if (pts.length === 2) {
    const p1 = pts[1]!;
    return `M ${formatSvgCoord(p0.x)} ${formatSvgCoord(p0.y)} L ${formatSvgCoord(p1.x)} ${formatSvgCoord(p1.y)}`;
  }

  const segments: string[] = [`M ${formatSvgCoord(p0.x)} ${formatSvgCoord(p0.y)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    if (i === pts.length - 2) {
      segments.push(
        `Q ${formatSvgCoord(curr.x)} ${formatSvgCoord(curr.y)} ${formatSvgCoord(next.x)} ${formatSvgCoord(next.y)}`,
      );
    } else {
      const midX = (curr.x + next.x) / 2;
      const midY = (curr.y + next.y) / 2;
      segments.push(
        `Q ${formatSvgCoord(curr.x)} ${formatSvgCoord(curr.y)} ${formatSvgCoord(midX)} ${formatSvgCoord(midY)}`,
      );
    }
  }
  return segments.join(" ");
}

/**
 * Compute tight world-space bounding box for a set of points with padding
 * and a guaranteed minimum size of 24x24.
 */
export function computeWorldBoundsForPoints(
  rawPoints: ReadonlyArray<SketchPoint>,
  pad = 12,
): { x: number; y: number; width: number; height: number } {
  const safePad = Number.isFinite(pad) && pad >= 0 ? pad : 12;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of rawPoints) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, width: MIN_SKETCH_SIZE, height: MIN_SKETCH_SIZE };
  }

  const rawWidth = maxX - minX + safePad * 2;
  const rawHeight = maxY - minY + safePad * 2;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const x = rawWidth < MIN_SKETCH_SIZE ? Math.floor(centerX - MIN_SKETCH_SIZE / 2) : Math.floor(minX - safePad);
  const y = rawHeight < MIN_SKETCH_SIZE ? Math.floor(centerY - MIN_SKETCH_SIZE / 2) : Math.floor(minY - safePad);
  const width =
    rawWidth < MIN_SKETCH_SIZE ? MIN_SKETCH_SIZE : Math.max(MIN_SKETCH_SIZE, Math.ceil(maxX + safePad) - x);
  const height =
    rawHeight < MIN_SKETCH_SIZE ? MIN_SKETCH_SIZE : Math.max(MIN_SKETCH_SIZE, Math.ceil(maxY + safePad) - y);

  return { x, y, width, height };
}

/** Alias retained for Plan 035 references. */
export const computeStrokeBounds = computeWorldBoundsForPoints;

const VALID_SKETCH_TARGET_KINDS = new Set<CanvasItem["kind"]>([
  "artboard",
  "frame",
  "code",
  "reference",
]);

/**
 * Only design/reference surfaces (`artboard`, `frame`, `code`, `reference`) can own
 * target-relative redline sketches — never another `sketch`, `note`, or `arrow`.
 */
export function isValidSketchTarget(item: CanvasItem | null | undefined): boolean {
  return Boolean(item && VALID_SKETCH_TARGET_KINDS.has(item.kind));
}

/**
 * Shift a stroke's quantized half-pixel points by integer delta `(qdx, qdy)`.
 */
export function shiftSketchStrokePoints(
  stroke: SketchStroke,
  qdx: number,
  qdy: number,
): SketchStroke {
  if (qdx === 0 && qdy === 0) return stroke;
  const shifted = new Array<number>(stroke.points.length);
  for (let i = 0; i < stroke.points.length; i += 2) {
    shifted[i] = normalizeZero((stroke.points[i] ?? 0) + qdx);
    if (i + 1 < stroke.points.length) {
      shifted[i + 1] = normalizeZero((stroke.points[i + 1] ?? 0) + qdy);
    }
  }
  return { ...stroke, points: shifted };
}

/**
 * Given strokes whose quantized coordinates are expressed relative to `anchorOrigin`,
 * compute tight enclosing bounds (with per-stroke padding and minimum 24x24, snapping
 * origin shift to exact half-pixel steps so rebasing introduces zero drift) and return
 * the new bounds alongside rebased strokes.
 */
export function fitSketchBoundsToStrokes(
  strokes: readonly SketchStroke[],
  anchorOrigin: SketchPoint,
  fallbackBounds: { x: number; y: number; width: number; height: number },
): {
  x: number;
  y: number;
  width: number;
  height: number;
  strokes: SketchStroke[];
} {
  let minLocalX = Number.POSITIVE_INFINITY;
  let minLocalY = Number.POSITIVE_INFINITY;
  let maxLocalX = Number.NEGATIVE_INFINITY;
  let maxLocalY = Number.NEGATIVE_INFINITY;

  for (const stroke of strokes) {
    const pad = strokePadding(stroke.strokeWidth);
    const pts = dequantizeSketchPoints(stroke.points);
    for (const pt of pts) {
      if (pt.x - pad < minLocalX) minLocalX = pt.x - pad;
      if (pt.y - pad < minLocalY) minLocalY = pt.y - pad;
      if (pt.x + pad > maxLocalX) maxLocalX = pt.x + pad;
      if (pt.y + pad > maxLocalY) maxLocalY = pt.y + pad;
    }
  }

  if (!Number.isFinite(minLocalX)) {
    return {
      x: fallbackBounds.x,
      y: fallbackBounds.y,
      width: Math.max(MIN_SKETCH_SIZE, fallbackBounds.width),
      height: Math.max(MIN_SKETCH_SIZE, fallbackBounds.height),
      strokes: [...strokes],
    };
  }

  const rawWidth = maxLocalX - minLocalX;
  const rawHeight = maxLocalY - minLocalY;
  const centerX = (minLocalX + maxLocalX) / 2;
  const centerY = (minLocalY + maxLocalY) / 2;

  const targetMinX = rawWidth < MIN_SKETCH_SIZE ? centerX - MIN_SKETCH_SIZE / 2 : minLocalX;
  const targetMinY = rawHeight < MIN_SKETCH_SIZE ? centerY - MIN_SKETCH_SIZE / 2 : minLocalY;

  // Snap origin offset relative to anchorOrigin to exact half-pixel steps -> zero rebase drift.
  const originQdx = Math.floor(targetMinX * 2);
  const originQdy = Math.floor(targetMinY * 2);
  const nextX = anchorOrigin.x + originQdx / 2;
  const nextY = anchorOrigin.y + originQdy / 2;
  const nextWidth = Math.max(MIN_SKETCH_SIZE, Math.ceil(maxLocalX - originQdx / 2));
  const nextHeight = Math.max(MIN_SKETCH_SIZE, Math.ceil(maxLocalY - originQdy / 2));

  const rebasedStrokes = strokes.map((stroke) =>
    shiftSketchStrokePoints(stroke, -originQdx, -originQdy),
  );

  return {
    x: nextX,
    y: nextY,
    width: nextWidth,
    height: nextHeight,
    strokes: rebasedStrokes,
  };
}

/**
 * Resolve a `SketchItem`'s absolute canvas/world rect.
 * When `targetItemId` matches an existing valid target item, `sketch.x`/`sketch.y` are
 * interpreted relative to that target's `(x, y)` so redlines move in lockstep.
 */
export function resolveSketchWorldRect(
  sketch: Pick<SketchItem, "x" | "y" | "width" | "height" | "targetItemId"> & { id?: string },
  items: readonly CanvasItem[],
): SketchWorldRect {
  if (sketch.targetItemId) {
    const target = items.find(
      (item) =>
        item.id === sketch.targetItemId &&
        item.id !== sketch.id &&
        isValidSketchTarget(item),
    );
    if (target) {
      return {
        x: target.x + sketch.x,
        y: target.y + sketch.y,
        width: sketch.width,
        height: sketch.height,
        attached: true,
      };
    }
  }
  return {
    x: sketch.x,
    y: sketch.y,
    width: sketch.width,
    height: sketch.height,
    attached: false,
  };
}

// ─── Sketch Creation, Appending, Detaching & Hit Testing ─────────────────────

/**
 * Create a new `SketchItem` from raw world-space stroke points.
 * Computes target-relative `(x, y)` when `targetItemId` matches an existing valid target item.
 */
export function createSketchItemFromStroke(input: CreateSketchItemInput): SketchItem {
  const existing = input.existingItems ?? [];
  const simplified = simplifySketchPoints(input.points);
  const strokeWidth = clampStrokeWidth(input.strokeWidth);
  const pad = strokePadding(strokeWidth);
  const worldBounds = computeWorldBoundsForPoints(simplified, pad);

  const target = input.targetItemId
    ? existing.find((item) => item.id === input.targetItemId && isValidSketchTarget(item))
    : undefined;

  const storedX = target ? worldBounds.x - target.x : worldBounds.x;
  const storedY = target ? worldBounds.y - target.y : worldBounds.y;
  const maxZ = existing.reduce((max, item) => Math.max(max, item.zIndex), 0);
  const zIndex = Math.max(maxZ, target?.zIndex ?? 0) + 1;

  const quantized = quantizeSketchPoints(simplified, { x: worldBounds.x, y: worldBounds.y });
  const style = sanitizeStyle(input.style);
  const stroke: SketchStroke | null =
    quantized.length >= 2
      ? {
          id: input.strokeId?.trim() || uid("stroke"),
          points: quantized,
          color: sanitizeHexColor(input.color),
          strokeWidth,
          ...(style ? { style } : {}),
          ...(typeof input.createdAt === "number" && Number.isFinite(input.createdAt)
            ? { createdAt: input.createdAt }
            : {}),
        }
      : null;

  const sketch: SketchItem = {
    id: input.id?.trim() || uid("sketch"),
    kind: "sketch",
    x: storedX,
    y: storedY,
    width: worldBounds.width,
    height: worldBounds.height,
    zIndex,
    locked: false,
    name: input.name?.trim() || nextDefaultSketchName(existing, target),
    strokes: stroke ? [stroke] : [],
    targetItemId: target ? target.id : null,
    ...(input.label?.trim() ? { label: input.label.trim().slice(0, MAX_LABEL_CHARS) } : {}),
    visible: true,
  };

  return sanitizeSketchItem(sketch);
}

/**
 * Append a new world-space stroke to an existing `SketchItem`.
 * Expands bounds to the union of existing + new bounds, snapping upward/leftward
 * origin shifts to exact half-pixel multiples of `currentWorld` so existing strokes
 * suffer zero quantization drift, and enforces `MAX_SKETCH_STROKES`.
 */
export function appendStrokeToSketch(
  sketch: SketchItem,
  rawWorldPoints: ReadonlyArray<SketchPoint>,
  strokeOpts: AppendSketchStrokeOptions,
  items: readonly CanvasItem[],
): SketchItem {
  const simplified = simplifySketchPoints(rawWorldPoints);
  if (simplified.length === 0) return sketch;

  const currentWorld = resolveSketchWorldRect(sketch, items);
  const strokeWidth = clampStrokeWidth(strokeOpts.strokeWidth);
  const pad = strokePadding(strokeWidth);
  const newBounds = computeWorldBoundsForPoints(simplified, pad);

  // Snap leftward/upward expansion to exact half-pixel multiples of currentWorld -> zero drift.
  const qdx = newBounds.x < currentWorld.x ? Math.ceil((currentWorld.x - newBounds.x) * 2) : 0;
  const qdy = newBounds.y < currentWorld.y ? Math.ceil((currentWorld.y - newBounds.y) * 2) : 0;
  const nextMinX = currentWorld.x - qdx / 2;
  const nextMinY = currentWorld.y - qdy / 2;
  const maxX = Math.max(currentWorld.x + currentWorld.width, newBounds.x + newBounds.width);
  const maxY = Math.max(currentWorld.y + currentWorld.height, newBounds.y + newBounds.height);

  const nextWorld = {
    x: nextMinX,
    y: nextMinY,
    width: Math.max(MIN_SKETCH_SIZE, maxX - nextMinX),
    height: Math.max(MIN_SKETCH_SIZE, maxY - nextMinY),
  };

  const rebasedStrokes: SketchStroke[] =
    qdx === 0 && qdy === 0
      ? sketch.strokes
      : sketch.strokes.map((stroke) => shiftSketchStrokePoints(stroke, qdx, qdy));

  const quantized = quantizeSketchPoints(simplified, { x: nextWorld.x, y: nextWorld.y });
  if (quantized.length < 2) return sketch;

  const existingIds = new Set(rebasedStrokes.map((s) => s.id));
  let strokeId = strokeOpts.id?.trim() || uid("stroke");
  if (existingIds.has(strokeId)) {
    strokeId = uid("stroke");
  }

  const style = sanitizeStyle(strokeOpts.style);
  const nextStroke: SketchStroke = {
    id: strokeId,
    points: quantized,
    color: sanitizeHexColor(strokeOpts.color),
    strokeWidth,
    ...(style ? { style } : {}),
    ...(typeof strokeOpts.createdAt === "number" && Number.isFinite(strokeOpts.createdAt)
      ? { createdAt: strokeOpts.createdAt }
      : {}),
  };

  const combinedStrokes = [...rebasedStrokes, nextStroke].slice(-MAX_SKETCH_STROKES);

  let storedX = nextWorld.x;
  let storedY = nextWorld.y;
  if (currentWorld.attached && sketch.targetItemId) {
    const target = items.find(
      (item) => item.id === sketch.targetItemId && isValidSketchTarget(item),
    );
    if (target) {
      storedX = nextWorld.x - target.x;
      storedY = nextWorld.y - target.y;
    }
  }

  return sanitizeSketchItem({
    ...sketch,
    x: storedX,
    y: storedY,
    width: nextWorld.width,
    height: nextWorld.height,
    strokes: combinedStrokes,
  });
}

/**
 * Convert a target-attached `SketchItem` into a free-floating canvas sketch
 * preserving its exact world-space position.
 */
export function detachSketchFromTarget(
  sketch: SketchItem,
  target: Pick<BaseCanvasItem, "x" | "y">,
): SketchItem {
  if (!sketch.targetItemId) {
    return { ...sketch, targetItemId: null };
  }
  return {
    ...sketch,
    x: target.x + sketch.x,
    y: target.y + sketch.y,
    targetItemId: null,
  };
}

/**
 * When any target item is removed from the canvas (editor or agent), convert
 * surviving attached `SketchItem`s targeting it into free-floating sketches
 * preserving their exact world `(x, y)`.
 */
export function detachSketchesTargetingRemovedItems(
  remainingItems: CanvasItem[],
  removedItems: readonly CanvasItem[],
): CanvasItem[] {
  if (removedItems.length === 0) return remainingItems;
  const removedById = new Map(removedItems.map((item) => [item.id, item]));
  let changed = false;
  const next = remainingItems.map((item) => {
    if (item.kind !== "sketch" || !item.targetItemId) return item;
    const removedTarget = removedById.get(item.targetItemId);
    if (!removedTarget) return item;
    changed = true;
    return detachSketchFromTarget(item, removedTarget);
  });
  return changed ? next : remainingItems;
}

/**
 * Find the topmost valid sketch target containing `pt` in canvas coordinates.
 * For `artboard` items, uses rendered breakpoint dimensions (`artboardDisplayDimensions`)
 * so strokes on blank canvas beside a narrowed Mobile-view artboard stay free-floating.
 */
export function findTopmostSketchTarget(
  pt: SketchPoint,
  items: readonly CanvasItem[],
  editorBreakpoint: Breakpoint = "desktop",
): CanvasItem | null {
  let best: CanvasItem | null = null;
  for (const item of items) {
    if (!isValidSketchTarget(item)) continue;
    const dims =
      item.kind === "artboard"
        ? artboardDisplayDimensions(item, editorBreakpoint)
        : { width: item.width, height: item.height };
    if (
      pt.x >= item.x &&
      pt.x <= item.x + dims.width &&
      pt.y >= item.y &&
      pt.y <= item.y + dims.height
    ) {
      if (!best || item.zIndex >= best.zIndex) {
        best = item;
      }
    }
  }
  return best;
}

/**
 * Return the topmost hit `stroke.id` in `sketch` at `worldPoint` using
 * point-to-segment distance in world space (for the Eraser tool).
 */
export function hitTestSketchStroke(
  sketch: SketchItem,
  worldPoint: SketchPoint,
  items: readonly CanvasItem[],
  hitRadius = 10,
): string | null {
  if (sketch.visible === false || sketch.strokes.length === 0) return null;
  if (!Number.isFinite(worldPoint.x) || !Number.isFinite(worldPoint.y)) return null;

  const rect = resolveSketchWorldRect(sketch, items);
  const safeRadius = Number.isFinite(hitRadius) && hitRadius >= 0 ? hitRadius : 10;
  const margin = safeRadius + MAX_STROKE_WIDTH;

  if (
    worldPoint.x < rect.x - margin ||
    worldPoint.x > rect.x + rect.width + margin ||
    worldPoint.y < rect.y - margin ||
    worldPoint.y > rect.y + rect.height + margin
  ) {
    return null;
  }

  const localX = worldPoint.x - rect.x;
  const localY = worldPoint.y - rect.y;

  // Iterate reverse so topmost (most recently drawn) stroke wins.
  for (let s = sketch.strokes.length - 1; s >= 0; s--) {
    const stroke = sketch.strokes[s]!;
    const pts = dequantizeSketchPoints(stroke.points);
    if (pts.length === 0) continue;

    const threshold = safeRadius + clampStrokeWidth(stroke.strokeWidth) / 2;
    if (pts.length === 1) {
      if (Math.hypot(localX - pts[0]!.x, localY - pts[0]!.y) <= threshold) {
        return stroke.id;
      }
      continue;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (pointToSegmentDistance(localX, localY, a.x, a.y, b.x, b.y) <= threshold) {
        return stroke.id;
      }
    }
  }

  return null;
}

// ─── Sanitization & Canvas Byte Budget ───────────────────────────────────────

/**
 * Validate and sanitize a single stroke:
 * - Finite quantized integer pairs, even length <= `MAX_SKETCH_POINTS * 2`, min 2 ints.
 * - Clamps `strokeWidth` to `1..24`.
 * - Validates hex color `/^#[0-9a-fA-F]{6}$/` (fallback `"#1A1A1A"`).
 * - Strips all unknown keys (including any rogue `pathD`).
 */
export function sanitizeSketchStroke(raw: unknown): SketchStroke | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const id = typeof record.id === "string" ? record.id.trim().slice(0, MAX_NAME_CHARS) : "";
  if (!id) return null;

  if (!Array.isArray(record.points) || record.points.length < 2) return null;

  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < record.points.length; i += 2) {
    const rx = record.points[i];
    const ry = record.points[i + 1];
    if (
      typeof rx !== "number" ||
      typeof ry !== "number" ||
      !Number.isFinite(rx) ||
      !Number.isFinite(ry)
    ) {
      continue;
    }
    const qx = normalizeZero(
      Math.max(-MAX_QUANTIZED_COORD, Math.min(MAX_QUANTIZED_COORD, Math.round(rx))),
    );
    const qy = normalizeZero(
      Math.max(-MAX_QUANTIZED_COORD, Math.min(MAX_QUANTIZED_COORD, Math.round(ry))),
    );
    pairs.push([qx, qy]);
  }

  if (pairs.length === 0) return null;
  const cappedPairs = downsamplePoints(pairs, MAX_SKETCH_POINTS);
  const points: number[] = [];
  for (const [x, y] of cappedPairs) {
    points.push(x, y);
  }

  const style = sanitizeStyle(record.style);
  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt) && record.createdAt >= 0
      ? record.createdAt
      : undefined;

  return {
    id,
    points,
    color: sanitizeHexColor(record.color),
    strokeWidth: clampStrokeWidth(record.strokeWidth),
    ...(style ? { style } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
}

/**
 * Sanitize a `SketchItem`: deduplicates & caps strokes to `MAX_SKETCH_STROKES`,
 * caps `id`/`targetItemId`/`name`/`label`, clears self-targeting (`targetItemId === id`),
 * clamps finite geometry, ensures valid `name` and `visible` boolean, and strips
 * any unknown keys.
 */
export function sanitizeSketchItem(item: SketchItem): SketchItem {
  const seenIds = new Set<string>();
  const sanitizedStrokes: SketchStroke[] = [];
  if (Array.isArray(item.strokes)) {
    for (const rawStroke of item.strokes) {
      const clean = sanitizeSketchStroke(rawStroke);
      if (!clean || seenIds.has(clean.id)) continue;
      seenIds.add(clean.id);
      sanitizedStrokes.push(clean);
    }
  }
  const cappedStrokes =
    sanitizedStrokes.length > MAX_SKETCH_STROKES
      ? sanitizedStrokes.slice(-MAX_SKETCH_STROKES)
      : sanitizedStrokes;

  const id =
    typeof item.id === "string" && item.id.trim()
      ? item.id.trim().slice(0, MAX_NAME_CHARS)
      : uid("sketch");
  const name =
    typeof item.name === "string" && item.name.trim()
      ? item.name.trim().slice(0, MAX_NAME_CHARS)
      : "Sketch";
  const label =
    typeof item.label === "string" && item.label.trim()
      ? item.label.trim().slice(0, MAX_LABEL_CHARS)
      : undefined;
  const rawTargetId =
    typeof item.targetItemId === "string" && item.targetItemId.trim()
      ? item.targetItemId.trim().slice(0, MAX_NAME_CHARS)
      : null;
  const targetItemId = rawTargetId && rawTargetId !== id ? rawTargetId : null;

  return {
    id,
    kind: "sketch",
    x: Number.isFinite(item.x) ? item.x : 0,
    y: Number.isFinite(item.y) ? item.y : 0,
    width: Number.isFinite(item.width) ? Math.max(MIN_SKETCH_SIZE, item.width) : MIN_SKETCH_SIZE,
    height: Number.isFinite(item.height) ? Math.max(MIN_SKETCH_SIZE, item.height) : MIN_SKETCH_SIZE,
    zIndex: Number.isFinite(item.zIndex) ? item.zIndex : 0,
    locked: Boolean(item.locked),
    name,
    strokes: cappedStrokes,
    targetItemId,
    ...(label !== undefined ? { label } : {}),
    visible: item.visible !== false,
  };
}

/**
 * Total serialized UTF-8 byte length across all `SketchItem`s in `items`.
 */
export function measureSketchItemsBytes(items: readonly CanvasItem[]): number {
  const sketches = items.filter((item): item is SketchItem => item.kind === "sketch");
  if (sketches.length === 0) return 0;
  return utf8ByteLength(JSON.stringify(sketches));
}

/**
 * Sanitize every `SketchItem` in `items` and deterministically enforce the
 * per-canvas UTF-8 byte budget (`maxBytes`, default 128 KB).
 *
 * When over budget, trims oldest strokes from the largest `SketchItem`s (tie-broken
 * by earliest array index) and drops sketches emptied by trimming until total
 * serialized sketch bytes are `<= maxBytes`. Non-sketch items are never modified.
 */
export function enforceCanvasSketchByteBudget(
  items: CanvasItem[],
  maxBytes = MAX_CANVAS_SKETCH_BYTES,
): CanvasItem[] {
  if (!items.some((item) => item.kind === "sketch")) {
    return items;
  }

  const budget = Number.isFinite(maxBytes) && maxBytes >= 0 ? maxBytes : MAX_CANVAS_SKETCH_BYTES;

  type SketchEntry = {
    index: number;
    item: SketchItem;
    strokes: SketchStroke[];
    strokeBytes: number[];
    bytes: number;
    dropped: boolean;
  };

  const entries: SketchEntry[] = [];
  const sanitizedItems: CanvasItem[] = items.map((item, index) => {
    if (item.kind !== "sketch") return item;
    const clean = sanitizeSketchItem(item);
    const bytes = utf8ByteLength(JSON.stringify(clean));
    entries.push({
      index,
      item: clean,
      strokes: [...clean.strokes],
      strokeBytes: clean.strokes.map((stroke) => utf8ByteLength(JSON.stringify(stroke))),
      bytes,
      dropped: false,
    });
    return clean;
  });

  const computeTotalBytes = (): number => {
    let count = 0;
    let sum = 0;
    for (const entry of entries) {
      if (entry.dropped) continue;
      count += 1;
      sum += entry.bytes;
    }
    if (count === 0) return 0;
    return 2 + sum + (count - 1);
  };

  let totalBytes = computeTotalBytes();
  if (totalBytes <= budget) {
    return sanitizedItems;
  }

  while (totalBytes > budget) {
    let largest: SketchEntry | null = null;
    for (const entry of entries) {
      if (entry.dropped) continue;
      if (!largest || entry.bytes > largest.bytes) {
        largest = entry;
      }
    }
    if (!largest) break;

    if (largest.strokes.length <= 1) {
      largest.dropped = true;
      largest.strokes = [];
      largest.strokeBytes = [];
      largest.bytes = 0;
    } else {
      largest.strokes.shift();
      const removedBytes = largest.strokeBytes.shift() ?? 0;
      // Removing one stroke from a 2+ stroke array removes the stroke JSON plus one comma.
      largest.bytes = Math.max(0, largest.bytes - (removedBytes + 1));
    }
    totalBytes = computeTotalBytes();
  }

  // Reconstruct items and run an exact final guard in case of any unexpected serialization drift.
  const entryByIndex = new Map(entries.map((entry) => [entry.index, entry]));
  const result: CanvasItem[] = [];
  for (let i = 0; i < sanitizedItems.length; i++) {
    const entry = entryByIndex.get(i);
    if (!entry) {
      result.push(sanitizedItems[i]!);
      continue;
    }
    if (entry.dropped) continue;
    const nextSketch: SketchItem =
      entry.strokes.length === entry.item.strokes.length
        ? entry.item
        : { ...entry.item, strokes: entry.strokes };
    result.push(nextSketch);
  }

  // Exact safety guard against actual JSON.stringify byte length.
  while (measureSketchItemsBytes(result) > budget) {
    let largestIdx = -1;
    let largestBytes = -1;
    for (let i = 0; i < result.length; i++) {
      const item = result[i]!;
      if (item.kind !== "sketch") continue;
      const b = utf8ByteLength(JSON.stringify(item));
      if (b > largestBytes) {
        largestBytes = b;
        largestIdx = i;
      }
    }
    if (largestIdx === -1) break;
    const sketch = result[largestIdx] as SketchItem;
    if (sketch.strokes.length <= 1) {
      result.splice(largestIdx, 1);
    } else {
      result[largestIdx] = { ...sketch, strokes: sketch.strokes.slice(1) };
    }
  }

  return result;
}

/** Alias retained for Plan 035 references. */
export const sanitizeSketchItems = enforceCanvasSketchByteBudget;
