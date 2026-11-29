/**
 * Pure Bezier Pen & Geometric Vector path helpers for converting drawn anchor points
 * and `VectorDocumentData` into sanitized SVG primitives and editable Studio OS
 * `FrameItem` + `svg` `DesignNode` items with full round-trip fidelity.
 */

import type { DesignNode, SvgPrimitiveElement } from "./design-node";
import { sanitizeSvgElements, sanitizeSvgViewBox } from "./safe-svg";
import type { CanvasItem, FrameItem } from "./unified-canvas-state";
import {
  expandCornerFillets,
  mirrorVectorPath,
  polygonVertices,
  sampleCubicBounds,
} from "./vector-geometry";
import type {
  ConstructionGuide,
  PenAnchor,
  PenAnchorMode,
  PenPoint,
  VectorDocumentData,
  VectorPath,
  VectorStyle,
  VectorSymmetry,
} from "./vector-types";

export type {
  ConstructionGuide,
  PenAnchor,
  PenAnchorMode,
  PenPoint,
  VectorDocumentData,
  VectorPath,
  VectorStyle,
  VectorSymmetry,
} from "./vector-types";

export const DEFAULT_VECTOR_STYLE: VectorStyle = {
  stroke: "#4B57DB",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  fill: "none",
  fillOpacity: 1,
  strokeOpacity: 1,
  fillRule: "evenodd",
};

const MAX_VECTOR_PATHS = 120;
const MAX_VECTOR_ANCHORS_PER_PATH = 500;
const MAX_VECTOR_HOLES_PER_PATH = 32;
const MAX_VECTOR_GUIDES = 120;

const VALID_ANCHOR_MODES = new Set<PenAnchorMode>(["corner", "smooth", "symmetric", "auto"]);
const VALID_LINECAP = new Set<VectorStyle["strokeLinecap"]>(["butt", "round", "square"]);
const VALID_LINEJOIN = new Set<VectorStyle["strokeLinejoin"]>(["miter", "round", "bevel"]);
const VALID_FILLRULE = new Set<NonNullable<VectorStyle["fillRule"]>>(["nonzero", "evenodd"]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[0-9.,%\s/+deg-]+\)$/i;
const NAMED_COLOR_RE = /^[a-zA-Z]{3,20}$/;
const DASHARRAY_RE = /^[0-9.,\s]+$/;
const FORBIDDEN_VALUE_RE = /(?:url\s*\(|javascript:|data:|expression\s*\(|https?:|\/\/|[<>;"'])/i;

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isFinite(rounded) ? String(rounded) : "0";
}

function samePoint(a: PenPoint, b: PenPoint, tol = 0.01): boolean {
  return Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Strictly validates a vector SVG color string against the `safe-svg` allowlist
 * (`none`, `currentColor`, `transparent`, hex, `rgb`/`rgba`/`hsl`/`hsla`, named colors).
 * Rejects `url(...)`, `javascript:`, `var(...)`, `data:`, `<`, `>`, etc.
 */
export function sanitizeVectorColor(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (!v || FORBIDDEN_VALUE_RE.test(v)) return null;
  if (v === "none" || v === "currentColor" || v === "transparent") return v;
  if (HEX_COLOR_RE.test(v) || FUNC_COLOR_RE.test(v) || NAMED_COLOR_RE.test(v)) return v;
  return null;
}

function sanitizeVectorColorWithFallback(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  return sanitizeVectorColor(raw) ?? fallback;
}

/**
 * Builds an SVG `d` path string from Bezier anchors, optionally translated by `-offset`.
 */
export function buildBezierPathD(
  anchors: readonly PenAnchor[],
  closed: boolean,
  offset: PenPoint = { x: 0, y: 0 },
): string {
  if (anchors.length === 0) return "";
  const ox = offset.x;
  const oy = offset.y;
  const parts: string[] = [`M ${fmt(anchors[0]!.x - ox)} ${fmt(anchors[0]!.y - oy)}`];

  const segmentCount = closed ? anchors.length : anchors.length - 1;
  for (let i = 0; i < segmentCount; i += 1) {
    const a = anchors[i]!;
    const b = anchors[(i + 1) % anchors.length]!;
    const hasOut = a.handleOut && !samePoint(a.handleOut, a);
    const hasIn = b.handleIn && !samePoint(b.handleIn, b);

    if (hasOut || hasIn) {
      const c1 = hasOut ? a.handleOut! : a;
      const c2 = hasIn ? b.handleIn! : b;
      parts.push(
        `C ${fmt(c1.x - ox)} ${fmt(c1.y - oy)} ${fmt(c2.x - ox)} ${fmt(c2.y - oy)} ${fmt(b.x - ox)} ${fmt(b.y - oy)}`,
      );
    } else {
      parts.push(`L ${fmt(b.x - ox)} ${fmt(b.y - oy)}`);
    }
  }

  if (closed && anchors.length >= 2) {
    parts.push("Z");
  }
  return parts.join(" ");
}

/**
 * Builds an SVG `d` path string for a `VectorPath`, expanding any per-vertex corner
 * fillets into exact circular-arc cubic Beziers and appending any interior `holes`.
 */
export function buildVectorPathD(
  path: Pick<VectorPath, "anchors" | "closed" | "holes">,
  offset: PenPoint = { x: 0, y: 0 },
): string {
  if (path.anchors.length === 0) return "";
  const expandedOuter = expandCornerFillets(path.anchors, path.closed);
  const parts: string[] = [buildBezierPathD(expandedOuter, path.closed, offset)];

  if (path.holes && path.holes.length > 0) {
    for (const hole of path.holes) {
      if (hole.length < 2) continue;
      const expandedHole = expandCornerFillets(hole, true);
      const holeD = buildBezierPathD(expandedHole, true, offset);
      if (holeD) parts.push(holeD);
    }
  }

  return parts.filter(Boolean).join(" ");
}

/**
 * Computes tight canvas bounds (with stroke padding and minimum 24×24 size) covering all anchors & handles.
 */
export function computePenBounds(
  anchors: readonly PenAnchor[],
  pad = 12,
): { x: number; y: number; width: number; height: number } {
  if (anchors.length === 0) {
    return { x: 0, y: 0, width: 24, height: 24 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const include = (pt: PenPoint | undefined) => {
    if (!pt) return;
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  };

  for (const anchor of anchors) {
    include(anchor);
    include(anchor.handleIn);
    include(anchor.handleOut);
  }

  const rawW = maxX - minX + pad * 2;
  const rawH = maxY - minY + pad * 2;
  const width = Math.max(24, Math.round(rawW));
  const height = Math.max(24, Math.round(rawH));
  const x = Math.round(minX - pad - Math.max(0, width - rawW) / 2);
  const y = Math.round(minY - pad - Math.max(0, height - rawH) / 2);

  return { x, y, width, height };
}

function getRenderablePaths(doc: VectorDocumentData): VectorPath[] {
  const out: VectorPath[] = [];
  for (const p of doc.paths) {
    out.push(p);
    if (doc.symmetry?.enabled) {
      out.push(mirrorVectorPath(p, doc.symmetry));
    }
  }
  return out;
}

/**
 * Computes tight bounds over all renderable paths in `doc` (sampling cubic Bezier curves
 * accurately and accounting for stroke width). Non-printing construction guides never
 * expand the frame bounds unless `doc.paths` is completely empty.
 */
export function computeVectorDocumentBounds(
  doc: VectorDocumentData,
  pad = 12,
): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxStrokeWidth = 0;

  const includePt = (pt: PenPoint) => {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  };

  const includeLoop = (anchors: readonly PenAnchor[], closed: boolean) => {
    if (anchors.length === 0) return;
    const expanded = expandCornerFillets(anchors, closed);
    if (expanded.length === 1) {
      includePt(expanded[0]!);
      return;
    }
    const segCount = closed ? expanded.length : expanded.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = expanded[i]!;
      const b = expanded[(i + 1) % expanded.length]!;
      includePt(a);
      includePt(b);
      const hasOut = Boolean(a.handleOut && !samePoint(a.handleOut, a));
      const hasIn = Boolean(b.handleIn && !samePoint(b.handleIn, b));
      if (hasOut || hasIn) {
        const c1 = hasOut ? a.handleOut! : a;
        const c2 = hasIn ? b.handleIn! : b;
        const cb = sampleCubicBounds(a, c1, c2, b, 16);
        if (cb.minX < minX) minX = cb.minX;
        if (cb.minY < minY) minY = cb.minY;
        if (cb.maxX > maxX) maxX = cb.maxX;
        if (cb.maxY > maxY) maxY = cb.maxY;
      }
    }
  };

  const renderPaths = getRenderablePaths(doc);
  for (const path of renderPaths) {
    if (path.anchors.length === 0) continue;
    includeLoop(path.anchors, path.closed);
    if (path.holes) {
      for (const hole of path.holes) {
        includeLoop(hole, true);
      }
    }
    if (path.style.stroke && path.style.stroke !== "none" && path.style.stroke !== "transparent") {
      maxStrokeWidth = Math.max(maxStrokeWidth, Math.max(0, path.style.strokeWidth));
    }
  }

  // Only fall back to construction guides when there are no paths at all
  if (!Number.isFinite(minX) && doc.guides.length > 0) {
    for (const guide of doc.guides) {
      if (guide.kind === "circle") {
        includePt({ x: guide.cx - guide.r, y: guide.cy - guide.r });
        includePt({ x: guide.cx + guide.r, y: guide.cy + guide.r });
      } else if (guide.kind === "rect") {
        includePt({ x: guide.x, y: guide.y });
        includePt({ x: guide.x + guide.width, y: guide.y + guide.height });
      } else if (guide.kind === "line") {
        includePt({ x: guide.x1, y: guide.y1 });
        includePt({ x: guide.x2, y: guide.y2 });
      } else if (guide.kind === "polygon") {
        for (const v of polygonVertices(guide.cx, guide.cy, guide.r, guide.sides, guide.rotationDeg ?? -90)) {
          includePt(v);
        }
      } else if (guide.kind === "axis") {
        includePt(guide.origin);
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, width: 24, height: 24 };
  }

  const effPad = pad + maxStrokeWidth * 0.5;
  const rawW = maxX - minX + effPad * 2;
  const rawH = maxY - minY + effPad * 2;
  const width = Math.max(24, Math.round(rawW));
  const height = Math.max(24, Math.round(rawH));
  const x = Math.round(minX - effPad - Math.max(0, width - rawW) / 2);
  const y = Math.round(minY - effPad - Math.max(0, height - rawH) / 2);

  return { x, y, width, height };
}

/**
 * Converts all renderable paths (including mirrored paths when symmetry is enabled) into
 * strictly sanitized `SvgPrimitiveElement[]`. Non-printing `doc.guides` are never emitted.
 */
export function vectorDocumentToSvgElements(
  doc: VectorDocumentData,
  offset: PenPoint = { x: 0, y: 0 },
): SvgPrimitiveElement[] {
  const renderPaths = getRenderablePaths(doc);
  const rawElements: SvgPrimitiveElement[] = [];

  for (const path of renderPaths) {
    if (path.anchors.length < 2) continue;
    const d = buildVectorPathD(path, offset);
    if (!d) continue;

    const attrs: Record<string, string | number> = {
      d,
      fill: path.style.fill || "none",
      stroke: path.style.stroke || "none",
      "stroke-width": path.style.strokeWidth,
      "stroke-linecap": path.style.strokeLinecap,
      "stroke-linejoin": path.style.strokeLinejoin,
    };

    if (path.style.strokeDasharray) {
      attrs["stroke-dasharray"] = path.style.strokeDasharray;
    }
    if (typeof path.style.fillOpacity === "number" && path.style.fillOpacity < 1) {
      attrs["fill-opacity"] = Math.max(0, Math.min(1, path.style.fillOpacity));
    }
    if (typeof path.style.strokeOpacity === "number" && path.style.strokeOpacity < 1) {
      attrs["stroke-opacity"] = Math.max(0, Math.min(1, path.style.strokeOpacity));
    }
    if (path.style.fillRule || (path.holes && path.holes.length > 0)) {
      attrs["fill-rule"] = path.style.fillRule ?? "evenodd";
    }

    rawElements.push({ tag: "path", attrs });
  }

  return sanitizeSvgElements(rawElements);
}

// ─── Document Space Transforms ───────────────────────────────────────────────

function translateAnchor(anchor: PenAnchor, dx: number, dy: number): PenAnchor {
  return {
    ...anchor,
    x: anchor.x + dx,
    y: anchor.y + dy,
    ...(anchor.handleIn
      ? { handleIn: { x: anchor.handleIn.x + dx, y: anchor.handleIn.y + dy } }
      : {}),
    ...(anchor.handleOut
      ? { handleOut: { x: anchor.handleOut.x + dx, y: anchor.handleOut.y + dy } }
      : {}),
  };
}

function translateGuide(guide: ConstructionGuide, dx: number, dy: number): ConstructionGuide {
  switch (guide.kind) {
    case "circle":
      return { ...guide, cx: guide.cx + dx, cy: guide.cy + dy };
    case "line":
      return {
        ...guide,
        x1: guide.x1 + dx,
        y1: guide.y1 + dy,
        x2: guide.x2 + dx,
        y2: guide.y2 + dy,
      };
    case "axis":
      return { ...guide, origin: { x: guide.origin.x + dx, y: guide.origin.y + dy } };
    case "rect":
      return { ...guide, x: guide.x + dx, y: guide.y + dy };
    case "polygon":
      return { ...guide, cx: guide.cx + dx, cy: guide.cy + dy };
  }
}

export function translateVectorDocument(
  doc: VectorDocumentData,
  dx: number,
  dy: number,
): VectorDocumentData {
  return {
    version: 1,
    paths: doc.paths.map((path) => ({
      ...path,
      anchors: path.anchors.map((a) => translateAnchor(a, dx, dy)),
      ...(path.holes
        ? { holes: path.holes.map((hole) => hole.map((a) => translateAnchor(a, dx, dy))) }
        : {}),
      style: { ...path.style },
    })),
    guides: doc.guides.map((g) => translateGuide(g, dx, dy)),
    ...(doc.symmetry
      ? {
          symmetry: {
            ...doc.symmetry,
            origin: {
              x: doc.symmetry.origin.x + dx,
              y: doc.symmetry.origin.y + dy,
            },
          },
        }
      : {}),
  };
}

function scaleAnchor(anchor: PenAnchor, sx: number, sy: number): PenAnchor {
  const avgScale = Math.min(Math.abs(sx), Math.abs(sy));
  return {
    ...anchor,
    x: anchor.x * sx,
    y: anchor.y * sy,
    ...(anchor.handleIn
      ? { handleIn: { x: anchor.handleIn.x * sx, y: anchor.handleIn.y * sy } }
      : {}),
    ...(anchor.handleOut
      ? { handleOut: { x: anchor.handleOut.x * sx, y: anchor.handleOut.y * sy } }
      : {}),
    ...(anchor.cornerRadius !== undefined ? { cornerRadius: anchor.cornerRadius * avgScale } : {}),
  };
}

function scaleGuide(guide: ConstructionGuide, sx: number, sy: number): ConstructionGuide {
  const radialScale = (Math.abs(sx) + Math.abs(sy)) * 0.5;
  switch (guide.kind) {
    case "circle":
      return { ...guide, cx: guide.cx * sx, cy: guide.cy * sy, r: guide.r * radialScale };
    case "line":
      return {
        ...guide,
        x1: guide.x1 * sx,
        y1: guide.y1 * sy,
        x2: guide.x2 * sx,
        y2: guide.y2 * sy,
      };
    case "axis":
      return { ...guide, origin: { x: guide.origin.x * sx, y: guide.origin.y * sy } };
    case "rect":
      return {
        ...guide,
        x: guide.x * sx,
        y: guide.y * sy,
        width: guide.width * sx,
        height: guide.height * sy,
      };
    case "polygon":
      return { ...guide, cx: guide.cx * sx, cy: guide.cy * sy, r: guide.r * radialScale };
  }
}

function scaleVectorDocument(
  doc: VectorDocumentData,
  sx: number,
  sy: number,
): VectorDocumentData {
  return {
    version: 1,
    paths: doc.paths.map((path) => ({
      ...path,
      anchors: path.anchors.map((a) => scaleAnchor(a, sx, sy)),
      ...(path.holes
        ? { holes: path.holes.map((hole) => hole.map((a) => scaleAnchor(a, sx, sy))) }
        : {}),
      style: { ...path.style },
    })),
    guides: doc.guides.map((g) => scaleGuide(g, sx, sy)),
    ...(doc.symmetry
      ? {
          symmetry: {
            ...doc.symmetry,
            origin: {
              x: doc.symmetry.origin.x * sx,
              y: doc.symmetry.origin.y * sy,
            },
          },
        }
      : {}),
  };
}

// ─── FrameItem Conversion & Round-Trip Editing ───────────────────────────────

function nextVectorName(existingItems: readonly CanvasItem[]): string {
  let maxN = 0;
  for (const item of existingItems) {
    if (item.kind !== "frame") continue;
    const match = /^Vector\s+(\d+)$/i.exec(item.name.trim());
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxN) maxN = n;
    }
  }
  return `Vector ${maxN + 1}`;
}

function makeUid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Converts a completed Bezier pen path into an editable Studio OS `FrameItem` holding an `svg` `DesignNode`.
 * Preserves legacy `svgElements` output while attaching local-space `vectorData` for re-editing.
 */
export function penPathToFrameItem(
  anchors: readonly PenAnchor[],
  closed: boolean,
  existingItems: readonly CanvasItem[],
  strokeColor = "#4B57DB",
): FrameItem {
  const bounds = computePenBounds(anchors, 12);
  const topZ = existingItems.reduce((max, item) => Math.max(max, item.zIndex), 0);
  const safeStroke = sanitizeVectorColorWithFallback(strokeColor, DEFAULT_VECTOR_STYLE.stroke);
  const fill = closed ? "rgba(75, 87, 219, 0.14)" : "none";

  const localDoc: VectorDocumentData = {
    version: 1,
    paths: [
      {
        id: makeUid("vpath"),
        anchors: anchors.map((a) => translateAnchor(a, -bounds.x, -bounds.y)),
        closed,
        style: {
          ...DEFAULT_VECTOR_STYLE,
          stroke: safeStroke,
          fill,
        },
      },
    ],
    guides: [],
  };

  const svgElements = vectorDocumentToSvgElements(localDoc, { x: 0, y: 0 });

  const svgNode: DesignNode = {
    id: makeUid("vec-svg"),
    type: "svg",
    name: "Path",
    style: {
      width: "fill",
      height: "fill",
    },
    content: {
      svgViewBox: `0 0 ${bounds.width} ${bounds.height}`,
      svgElements,
      vectorData: localDoc,
    },
  };

  return {
    id: makeUid("frame"),
    kind: "frame",
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    zIndex: topZ + 1,
    locked: false,
    name: nextVectorName(existingItems),
    style: {
      background: "transparent",
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    children: [svgNode],
  };
}

/**
 * Converts a full canvas-space `VectorDocumentData` into an editable Studio OS `FrameItem`
 * containing a single `svg` `DesignNode` with local-space `vectorData`, `svgViewBox`, and
 * sanitized `svgElements`.
 */
export function vectorDocumentToFrameItem(
  doc: VectorDocumentData,
  existingItems: readonly CanvasItem[],
  nameOverride?: string,
): FrameItem {
  const bounds = computeVectorDocumentBounds(doc);
  const localDoc = translateVectorDocument(doc, -bounds.x, -bounds.y);
  const svgElements = vectorDocumentToSvgElements(localDoc, { x: 0, y: 0 });
  const topZ = existingItems.reduce((max, item) => Math.max(max, item.zIndex), 0);

  const svgNode: DesignNode = {
    id: makeUid("vec-svg"),
    type: "svg",
    name: nameOverride ?? "Vector",
    style: {
      width: "fill",
      height: "fill",
    },
    content: {
      svgViewBox: `0 0 ${bounds.width} ${bounds.height}`,
      svgElements,
      vectorData: localDoc,
    },
  };

  return {
    id: makeUid("frame"),
    kind: "frame",
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    zIndex: topZ + 1,
    locked: false,
    name: nameOverride ?? nextVectorName(existingItems),
    style: {
      background: "transparent",
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    children: [svgNode],
  };
}

/**
 * Recomputes tight bounds from an edited canvas-space `VectorDocumentData` and returns a
 * partial `FrameItem` update preserving the child `svg` node's identity and style.
 */
export function updateVectorFrameItem(
  existingFrame: FrameItem,
  doc: VectorDocumentData,
): Partial<FrameItem> {
  const bounds = computeVectorDocumentBounds(doc);
  const localDoc = translateVectorDocument(doc, -bounds.x, -bounds.y);
  const svgElements = vectorDocumentToSvgElements(localDoc, { x: 0, y: 0 });
  const existingSvg = existingFrame.children[0];

  const updatedSvgNode: DesignNode = existingSvg && existingSvg.type === "svg"
    ? {
        ...existingSvg,
        content: {
          ...existingSvg.content,
          svgViewBox: `0 0 ${bounds.width} ${bounds.height}`,
          svgElements,
          vectorData: localDoc,
        },
      }
    : {
        id: makeUid("vec-svg"),
        type: "svg",
        name: existingFrame.name || "Vector",
        style: { width: "fill", height: "fill" },
        content: {
          svgViewBox: `0 0 ${bounds.width} ${bounds.height}`,
          svgElements,
          vectorData: localDoc,
        },
      };

  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    children: [updatedSvgNode],
  };
}

/**
 * Type guard identifying a Studio OS `FrameItem` backed by a single editable `svg` node.
 */
export function isEditableVectorFrame(item: CanvasItem | null | undefined): item is FrameItem {
  return Boolean(
    item &&
      item.kind === "frame" &&
      item.children.length === 1 &&
      item.children[0]?.type === "svg",
  );
}

// ─── Legacy SVG Path Parser & Extraction ─────────────────────────────────────

function parseSvgPathSubpaths(d: string): Array<{ anchors: PenAnchor[]; closed: boolean }> {
  const tokens = d.match(/[MmLlHhVvCcSsZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens || tokens.length === 0) return [];

  const subpaths: Array<{ anchors: PenAnchor[]; closed: boolean }> = [];
  let anchors: PenAnchor[] = [];
  let closed = false;
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCmd = "";
  let lastCtrl2: PenPoint | null = null;
  let idx = 0;

  const flushSubpath = () => {
    if (anchors.length >= 2) {
      subpaths.push({ anchors, closed });
    }
    anchors = [];
    closed = false;
    lastCtrl2 = null;
  };

  const isCmd = (tok: string) => /^[MmLlHhVvCcSsZz]$/.test(tok);
  const readNum = (): number | null => {
    if (idx >= tokens.length || isCmd(tokens[idx]!)) return null;
    const val = Number(tokens[idx]!);
    idx += 1;
    return Number.isFinite(val) ? val : null;
  };

  while (idx < tokens.length) {
    let cmd = tokens[idx]!;
    if (isCmd(cmd)) {
      idx += 1;
    } else if (lastCmd) {
      // SVG implicit repeated commands (after M/m, repeated pairs become L/l)
      cmd = lastCmd === "M" ? "L" : lastCmd === "m" ? "l" : lastCmd;
    } else {
      break;
    }

    switch (cmd) {
      case "M":
      case "m": {
        const x = readNum();
        const y = readNum();
        if (x === null || y === null) break;
        if (anchors.length > 0) flushSubpath();
        curX = cmd === "m" ? curX + x : x;
        curY = cmd === "m" ? curY + y : y;
        startX = curX;
        startY = curY;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "L":
      case "l": {
        const x = readNum();
        const y = readNum();
        if (x === null || y === null) break;
        curX = cmd === "l" ? curX + x : x;
        curY = cmd === "l" ? curY + y : y;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "H":
      case "h": {
        const x = readNum();
        if (x === null) break;
        curX = cmd === "h" ? curX + x : x;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "V":
      case "v": {
        const y = readNum();
        if (y === null) break;
        curY = cmd === "v" ? curY + y : y;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "C":
      case "c": {
        const x1 = readNum();
        const y1 = readNum();
        const x2 = readNum();
        const y2 = readNum();
        const x = readNum();
        const y = readNum();
        if (
          x1 === null ||
          y1 === null ||
          x2 === null ||
          y2 === null ||
          x === null ||
          y === null
        ) {
          break;
        }
        const isRel = cmd === "c";
        const c1: PenPoint = { x: isRel ? curX + x1 : x1, y: isRel ? curY + y1 : y1 };
        const c2: PenPoint = { x: isRel ? curX + x2 : x2, y: isRel ? curY + y2 : y2 };
        curX = isRel ? curX + x : x;
        curY = isRel ? curY + y : y;
        const prev = anchors[anchors.length - 1];
        if (prev) prev.handleOut = c1;
        anchors.push({ x: curX, y: curY, handleIn: c2 });
        lastCtrl2 = c2;
        break;
      }
      case "S":
      case "s": {
        const x2 = readNum();
        const y2 = readNum();
        const x = readNum();
        const y = readNum();
        if (x2 === null || y2 === null || x === null || y === null) break;
        const isRel = cmd === "s";
        const c1: PenPoint =
          lastCtrl2 && /^[CcSs]$/.test(lastCmd)
            ? { x: 2 * curX - lastCtrl2.x, y: 2 * curY - lastCtrl2.y }
            : { x: curX, y: curY };
        const c2: PenPoint = { x: isRel ? curX + x2 : x2, y: isRel ? curY + y2 : y2 };
        curX = isRel ? curX + x : x;
        curY = isRel ? curY + y : y;
        const prev = anchors[anchors.length - 1];
        if (prev) prev.handleOut = c1;
        anchors.push({ x: curX, y: curY, handleIn: c2 });
        lastCtrl2 = c2;
        break;
      }
      case "Z":
      case "z": {
        closed = true;
        if (anchors.length >= 2) {
          const first = anchors[0]!;
          const last = anchors[anchors.length - 1]!;
          if (samePoint(first, last, 0.05)) {
            if (last.handleIn && !first.handleIn) {
              first.handleIn = last.handleIn;
            }
            anchors.pop();
          }
        }
        curX = startX;
        curY = startY;
        flushSubpath();
        break;
      }
      default:
        break;
    }

    lastCmd = cmd;
  }

  if (anchors.length > 0) {
    flushSubpath();
  }

  return subpaths;
}

/**
 * Parses an SVG `d` string containing `M/L/H/V/C/S/Z` commands into editable `PenAnchor[]`.
 * Enables legacy vector frames without `vectorData` to open cleanly in Vector Edit Mode.
 */
export function parseSimpleSvgPathD(
  d: string,
): { anchors: PenAnchor[]; closed: boolean } | null {
  if (typeof d !== "string" || !d.trim()) return null;
  const subpaths = parseSvgPathSubpaths(d);
  if (subpaths.length === 0) return null;
  const first = subpaths[0]!;
  return first.anchors.length >= 2 ? first : null;
}

function parseStyleFromSvgAttrs(attrs: Record<string, string | number>): VectorStyle {
  const strokeWidthRaw = Number(attrs["stroke-width"]);
  const fillOpacityRaw = attrs["fill-opacity"] !== undefined ? Number(attrs["fill-opacity"]) : undefined;
  const strokeOpacityRaw = attrs["stroke-opacity"] !== undefined ? Number(attrs["stroke-opacity"]) : undefined;
  const linecap =
    typeof attrs["stroke-linecap"] === "string" &&
    VALID_LINECAP.has(attrs["stroke-linecap"] as VectorStyle["strokeLinecap"])
      ? (attrs["stroke-linecap"] as VectorStyle["strokeLinecap"])
      : DEFAULT_VECTOR_STYLE.strokeLinecap;
  const linejoin =
    typeof attrs["stroke-linejoin"] === "string" &&
    VALID_LINEJOIN.has(attrs["stroke-linejoin"] as VectorStyle["strokeLinejoin"])
      ? (attrs["stroke-linejoin"] as VectorStyle["strokeLinejoin"])
      : DEFAULT_VECTOR_STYLE.strokeLinejoin;
  const fillRule =
    typeof attrs["fill-rule"] === "string" &&
    VALID_FILLRULE.has(attrs["fill-rule"] as NonNullable<VectorStyle["fillRule"]>)
      ? (attrs["fill-rule"] as NonNullable<VectorStyle["fillRule"]>)
      : DEFAULT_VECTOR_STYLE.fillRule;

  return {
    stroke: sanitizeVectorColorWithFallback(attrs.stroke, DEFAULT_VECTOR_STYLE.stroke),
    strokeWidth: Number.isFinite(strokeWidthRaw) && strokeWidthRaw >= 0 ? strokeWidthRaw : DEFAULT_VECTOR_STYLE.strokeWidth,
    strokeLinecap: linecap,
    strokeLinejoin: linejoin,
    ...(typeof attrs["stroke-dasharray"] === "string" && DASHARRAY_RE.test(attrs["stroke-dasharray"])
      ? { strokeDasharray: attrs["stroke-dasharray"] }
      : {}),
    fill: sanitizeVectorColorWithFallback(attrs.fill, "none"),
    ...(fillOpacityRaw !== undefined && Number.isFinite(fillOpacityRaw)
      ? { fillOpacity: Math.max(0, Math.min(1, fillOpacityRaw)) }
      : {}),
    ...(strokeOpacityRaw !== undefined && Number.isFinite(strokeOpacityRaw)
      ? { strokeOpacity: Math.max(0, Math.min(1, strokeOpacityRaw)) }
      : {}),
    fillRule,
  };
}

function svgPrimitiveToVectorPath(el: SvgPrimitiveElement, index: number): VectorPath | null {
  const style = parseStyleFromSvgAttrs(el.attrs);
  const id = `legacy-path-${index}`;

  if (el.tag === "path" && typeof el.attrs.d === "string") {
    const subpaths = parseSvgPathSubpaths(el.attrs.d);
    if (subpaths.length === 0) return null;
    const outer = subpaths[0]!;
    const holes = subpaths
      .slice(1)
      .filter((s) => s.anchors.length >= 2)
      .map((s) => s.anchors);
    return {
      id,
      anchors: outer.anchors,
      closed: outer.closed,
      ...(holes.length > 0 ? { holes } : {}),
      style,
    };
  }

  if (el.tag === "rect") {
    const x = Number(el.attrs.x ?? 0);
    const y = Number(el.attrs.y ?? 0);
    const w = Number(el.attrs.width ?? 0);
    const h = Number(el.attrs.height ?? 0);
    const rx = Number(el.attrs.rx ?? 0);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
    const cornerRadius = Number.isFinite(rx) && rx > 0 ? rx : undefined;
    return {
      id,
      anchors: [
        { x, y, mode: "corner", ...(cornerRadius ? { cornerRadius } : {}) },
        { x: x + w, y, mode: "corner", ...(cornerRadius ? { cornerRadius } : {}) },
        { x: x + w, y: y + h, mode: "corner", ...(cornerRadius ? { cornerRadius } : {}) },
        { x, y: y + h, mode: "corner", ...(cornerRadius ? { cornerRadius } : {}) },
      ],
      closed: true,
      style,
    };
  }

  if (el.tag === "line") {
    const x1 = Number(el.attrs.x1 ?? 0);
    const y1 = Number(el.attrs.y1 ?? 0);
    const x2 = Number(el.attrs.x2 ?? 0);
    const y2 = Number(el.attrs.y2 ?? 0);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    return {
      id,
      anchors: [
        { x: x1, y: y1, mode: "corner" },
        { x: x2, y: y2, mode: "corner" },
      ],
      closed: false,
      style,
    };
  }

  if (el.tag === "circle") {
    const cx = Number(el.attrs.cx ?? 0);
    const cy = Number(el.attrs.cy ?? 0);
    const r = Number(el.attrs.r ?? 0);
    if (![cx, cy, r].every(Number.isFinite) || r <= 0) return null;
    const k = 0.5522847498 * r;
    return {
      id,
      anchors: [
        { x: cx, y: cy - r, handleIn: { x: cx - k, y: cy - r }, handleOut: { x: cx + k, y: cy - r }, mode: "symmetric" },
        { x: cx + r, y: cy, handleIn: { x: cx + r, y: cy - k }, handleOut: { x: cx + r, y: cy + k }, mode: "symmetric" },
        { x: cx, y: cy + r, handleIn: { x: cx + k, y: cy + r }, handleOut: { x: cx - k, y: cy + r }, mode: "symmetric" },
        { x: cx - r, y: cy, handleIn: { x: cx - r, y: cy + k }, handleOut: { x: cx - r, y: cy - k }, mode: "symmetric" },
      ],
      closed: true,
      style,
    };
  }

  if ((el.tag === "polygon" || el.tag === "polyline") && typeof el.attrs.points === "string") {
    const nums = el.attrs.points
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length < 4) return null;
    const anchors: PenAnchor[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      anchors.push({ x: nums[i]!, y: nums[i + 1]!, mode: "corner" });
    }
    return {
      id,
      anchors,
      closed: el.tag === "polygon",
      style,
    };
  }

  return null;
}

/**
 * Extracts a canvas-space `VectorDocumentData` from an editable vector `FrameItem`.
 * Automatically adjusts for frame position (`frame.x, frame.y`) and any post-creation
 * resizing relative to `svgViewBox`. Falls back to parsing `svgElements` when legacy
 * frames lack `vectorData`.
 */
export function extractVectorDocumentFromFrame(frame: FrameItem): VectorDocumentData {
  const svgNode = frame.children[0];
  const content = svgNode?.type === "svg" ? svgNode.content : undefined;

  const safeVb = sanitizeSvgViewBox(
    content?.svgViewBox,
    `0 0 ${Math.max(1, frame.width)} ${Math.max(1, frame.height)}`,
  );
  const [vx, vy, vw, vh] = safeVb.split(" ").map(Number) as [number, number, number, number];
  // Match <svg preserveAspectRatio="xMidYMid meet"> uniform scaling & centering
  const scale =
    vw > 0 && vh > 0 && frame.width > 0 && frame.height > 0
      ? Math.min(frame.width / vw, frame.height / vh)
      : 1;
  const padX = (frame.width - vw * scale) * 0.5;
  const padY = (frame.height - vh * scale) * 0.5;
  const needsScale = Math.abs(scale - 1) > 1e-4;

  const toCanvasSpace = (localDoc: VectorDocumentData): VectorDocumentData => {
    let doc = vx !== 0 || vy !== 0 ? translateVectorDocument(localDoc, -vx, -vy) : localDoc;
    if (needsScale) {
      doc = scaleVectorDocument(doc, scale, scale);
    }
    return translateVectorDocument(doc, frame.x + padX, frame.y + padY);
  };

  const sanitizedStored = sanitizeVectorDocumentData(content?.vectorData);
  if (sanitizedStored) {
    return toCanvasSpace(sanitizedStored);
  }

  const elements = sanitizeSvgElements(content?.svgElements);
  const paths: VectorPath[] = [];
  for (let i = 0; i < elements.length; i += 1) {
    const parsed = svgPrimitiveToVectorPath(elements[i]!, i);
    if (parsed) paths.push(parsed);
  }

  return toCanvasSpace({
    version: 1,
    paths,
    guides: [],
  });
}

// ─── Strict Defensive Sanitizer ──────────────────────────────────────────────

function sanitizePoint(raw: unknown): PenPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isFiniteNum(rec.x) || !isFiniteNum(rec.y)) return null;
  return { x: rec.x, y: rec.y };
}

function sanitizeAnchor(raw: unknown): PenAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isFiniteNum(rec.x) || !isFiniteNum(rec.y)) return null;

  const out: PenAnchor = { x: rec.x, y: rec.y };
  const handleIn = sanitizePoint(rec.handleIn);
  if (handleIn) out.handleIn = handleIn;
  const handleOut = sanitizePoint(rec.handleOut);
  if (handleOut) out.handleOut = handleOut;
  if (isFiniteNum(rec.cornerRadius) && rec.cornerRadius > 0) {
    out.cornerRadius = Math.min(10000, rec.cornerRadius);
  }
  if (typeof rec.mode === "string" && VALID_ANCHOR_MODES.has(rec.mode as PenAnchorMode)) {
    out.mode = rec.mode as PenAnchorMode;
  }
  return out;
}

function sanitizeVectorStyle(raw: unknown): VectorStyle {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_VECTOR_STYLE };
  }
  const rec = raw as Record<string, unknown>;
  const strokeWidth = isFiniteNum(rec.strokeWidth)
    ? Math.max(0, Math.min(200, rec.strokeWidth))
    : DEFAULT_VECTOR_STYLE.strokeWidth;
  const strokeLinecap =
    typeof rec.strokeLinecap === "string" &&
    VALID_LINECAP.has(rec.strokeLinecap as VectorStyle["strokeLinecap"])
      ? (rec.strokeLinecap as VectorStyle["strokeLinecap"])
      : DEFAULT_VECTOR_STYLE.strokeLinecap;
  const strokeLinejoin =
    typeof rec.strokeLinejoin === "string" &&
    VALID_LINEJOIN.has(rec.strokeLinejoin as VectorStyle["strokeLinejoin"])
      ? (rec.strokeLinejoin as VectorStyle["strokeLinejoin"])
      : DEFAULT_VECTOR_STYLE.strokeLinejoin;

  const style: VectorStyle = {
    stroke: sanitizeVectorColorWithFallback(rec.stroke, DEFAULT_VECTOR_STYLE.stroke),
    strokeWidth,
    strokeLinecap,
    strokeLinejoin,
    fill: sanitizeVectorColorWithFallback(rec.fill, DEFAULT_VECTOR_STYLE.fill),
  };

  if (typeof rec.strokeDasharray === "string") {
    const trimmed = rec.strokeDasharray.trim();
    if (trimmed && !FORBIDDEN_VALUE_RE.test(trimmed) && (trimmed === "none" || DASHARRAY_RE.test(trimmed))) {
      style.strokeDasharray = trimmed;
    }
  }
  if (isFiniteNum(rec.fillOpacity)) {
    style.fillOpacity = Math.max(0, Math.min(1, rec.fillOpacity));
  }
  if (isFiniteNum(rec.strokeOpacity)) {
    style.strokeOpacity = Math.max(0, Math.min(1, rec.strokeOpacity));
  }
  if (typeof rec.fillRule === "string" && VALID_FILLRULE.has(rec.fillRule as NonNullable<VectorStyle["fillRule"]>)) {
    style.fillRule = rec.fillRule as NonNullable<VectorStyle["fillRule"]>;
  }

  return style;
}

function sanitizeGuide(raw: unknown, index: number): ConstructionGuide | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id =
    typeof rec.id === "string" && rec.id.trim().length > 0
      ? rec.id.trim().slice(0, 80)
      : `guide-${index}`;

  switch (rec.kind) {
    case "circle":
      if (!isFiniteNum(rec.cx) || !isFiniteNum(rec.cy) || !isFiniteNum(rec.r) || rec.r <= 0) {
        return null;
      }
      return { id, kind: "circle", cx: rec.cx, cy: rec.cy, r: rec.r };
    case "line":
      if (
        !isFiniteNum(rec.x1) ||
        !isFiniteNum(rec.y1) ||
        !isFiniteNum(rec.x2) ||
        !isFiniteNum(rec.y2)
      ) {
        return null;
      }
      return {
        id,
        kind: "line",
        x1: rec.x1,
        y1: rec.y1,
        x2: rec.x2,
        y2: rec.y2,
        ...(typeof rec.infinite === "boolean" ? { infinite: rec.infinite } : {}),
      };
    case "axis": {
      const origin = sanitizePoint(rec.origin);
      if (!origin || !isFiniteNum(rec.angleDeg)) return null;
      return { id, kind: "axis", origin, angleDeg: rec.angleDeg };
    }
    case "rect":
      if (
        !isFiniteNum(rec.x) ||
        !isFiniteNum(rec.y) ||
        !isFiniteNum(rec.width) ||
        !isFiniteNum(rec.height) ||
        rec.width <= 0 ||
        rec.height <= 0
      ) {
        return null;
      }
      return { id, kind: "rect", x: rec.x, y: rec.y, width: rec.width, height: rec.height };
    case "polygon":
      if (
        !isFiniteNum(rec.cx) ||
        !isFiniteNum(rec.cy) ||
        !isFiniteNum(rec.r) ||
        !isFiniteNum(rec.sides) ||
        rec.r <= 0
      ) {
        return null;
      }
      return {
        id,
        kind: "polygon",
        cx: rec.cx,
        cy: rec.cy,
        r: rec.r,
        sides: Math.max(3, Math.min(64, Math.round(rec.sides))),
        ...(isFiniteNum(rec.rotationDeg) ? { rotationDeg: rec.rotationDeg } : {}),
      };
    default:
      return null;
  }
}

/**
 * Strictly validates and sanitizes untrusted `VectorDocumentData` (finite numbers, bounded
 * arrays, safe SVG colors, valid discriminated guide kinds). Returns `undefined` if malformed.
 */
export function sanitizeVectorDocumentData(raw: unknown): VectorDocumentData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1 || !Array.isArray(rec.paths)) return undefined;

  const paths: VectorPath[] = [];
  for (let i = 0; i < rec.paths.length && paths.length < MAX_VECTOR_PATHS; i += 1) {
    const rawPath = rec.paths[i];
    if (!rawPath || typeof rawPath !== "object") continue;
    const pRec = rawPath as Record<string, unknown>;
    if (!Array.isArray(pRec.anchors)) continue;

    const anchors: PenAnchor[] = [];
    for (let j = 0; j < pRec.anchors.length && anchors.length < MAX_VECTOR_ANCHORS_PER_PATH; j += 1) {
      const cleanAnchor = sanitizeAnchor(pRec.anchors[j]);
      if (cleanAnchor) anchors.push(cleanAnchor);
    }
    if (anchors.length < 2) continue;

    let holes: PenAnchor[][] | undefined;
    if (Array.isArray(pRec.holes)) {
      const cleanHoles: PenAnchor[][] = [];
      for (let h = 0; h < pRec.holes.length && cleanHoles.length < MAX_VECTOR_HOLES_PER_PATH; h += 1) {
        const rawHole = pRec.holes[h];
        if (!Array.isArray(rawHole)) continue;
        const cleanHole: PenAnchor[] = [];
        for (let k = 0; k < rawHole.length && cleanHole.length < MAX_VECTOR_ANCHORS_PER_PATH; k += 1) {
          const cleanAnchor = sanitizeAnchor(rawHole[k]);
          if (cleanAnchor) cleanHole.push(cleanAnchor);
        }
        if (cleanHole.length >= 2) cleanHoles.push(cleanHole);
      }
      if (cleanHoles.length > 0) holes = cleanHoles;
    }

    const id =
      typeof pRec.id === "string" && pRec.id.trim().length > 0
        ? pRec.id.trim().slice(0, 80)
        : `path-${paths.length}`;

    paths.push({
      id,
      anchors,
      closed: Boolean(pRec.closed),
      ...(holes ? { holes } : {}),
      style: sanitizeVectorStyle(pRec.style),
    });
  }

  const guides: ConstructionGuide[] = [];
  if (Array.isArray(rec.guides)) {
    for (let i = 0; i < rec.guides.length && guides.length < MAX_VECTOR_GUIDES; i += 1) {
      const cleanGuide = sanitizeGuide(rec.guides[i], guides.length);
      if (cleanGuide) guides.push(cleanGuide);
    }
  }

  let symmetry: VectorSymmetry | undefined;
  if (rec.symmetry && typeof rec.symmetry === "object") {
    const sRec = rec.symmetry as Record<string, unknown>;
    const origin = sanitizePoint(sRec.origin);
    if (origin && isFiniteNum(sRec.axisAngleDeg)) {
      symmetry = {
        enabled: Boolean(sRec.enabled),
        origin,
        axisAngleDeg: sRec.axisAngleDeg,
      };
    }
  }

  return {
    version: 1,
    paths,
    guides,
    ...(symmetry ? { symmetry } : {}),
  };
}
