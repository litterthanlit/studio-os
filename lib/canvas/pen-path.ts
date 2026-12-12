/**
 * Pure Bezier Pen & Geometric Vector path helpers for converting drawn anchor points
 * and `VectorDocumentData` into sanitized SVG primitives and editable Studio OS
 * `FrameItem` + `svg` `DesignNode` items with full round-trip fidelity.
 */

import type { Breakpoint } from "./compose";
import type { DesignNode, DesignNodeContent, SvgPrimitiveElement } from "./design-node";
import {
  MAX_PATH_DATA_LENGTH,
  MAX_SVG_ELEMENTS,
  parseSafeSvgMarkup,
  sanitizeSvgElements,
  sanitizeSvgViewBox,
} from "./safe-svg";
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

const MAX_VECTOR_PATHS = MAX_SVG_ELEMENTS;
const MAX_VECTOR_ANCHORS = 4096;
const MAX_VECTOR_COORDINATE = 1e9;
const MAX_VECTOR_ANCHORS_PER_PATH = 500;
const MAX_VECTOR_HOLES_PER_PATH = 32;
const MAX_VECTOR_GUIDES = 120;
const CANVAS_DOCUMENT_BYTE_LIMIT = 1024 * 1024;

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

function isVectorCoordinate(value: unknown): value is number {
  return isFiniteNum(value) && Math.abs(value) <= MAX_VECTOR_COORDINATE;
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
  let strokeOutset = 0;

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
      const width = Math.max(0, path.style.strokeWidth);
      // Default SVG miter limit is 4 times the half-width measured from the centerline.
      const joinOutset = path.style.strokeLinejoin === "miter" && path.anchors.length > 2 ? 2 * width : width / 2;
      const capOutset = !path.closed && path.style.strokeLinecap === "square" ? Math.SQRT1_2 * width : width / 2;
      strokeOutset = Math.max(strokeOutset, joinOutset, capOutset);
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

  const effPad = pad + strokeOutset;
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
  const cleanDoc = sanitizeVectorDocumentData(doc);
  if (!cleanDoc) return [];
  const renderPaths = getRenderablePaths(cleanDoc);
  if (renderPaths.length > MAX_SVG_ELEMENTS) return [];
  const rawElements: SvgPrimitiveElement[] = [];

  for (const path of renderPaths) {
    if (path.anchors.length < 2) return [];
    const d = buildVectorPathD(path, offset);
    if (!d || d.length > MAX_PATH_DATA_LENGTH) return [];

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

  const sanitized = sanitizeSvgElements(rawElements);
  return sanitized.length === rawElements.length &&
    sanitized.every((element, index) => element.attrs.d === rawElements[index]!.attrs.d)
    ? sanitized
    : [];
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

function scaleVectorStyle(style: VectorStyle, scale: number): VectorStyle {
  const dasharray = style.strokeDasharray;
  const scaledDashes = dasharray && dasharray !== "none"
    ? dasharray.trim().split(/[\s,]+/).map((value) => fmt(Number(value) * scale)).join(" ")
    : dasharray;
  return { ...style, strokeWidth: style.strokeWidth * scale, strokeDasharray: scaledDashes };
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
      style: scaleVectorStyle(path.style, Math.min(Math.abs(sx), Math.abs(sy))),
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
): FrameItem | null {
  const compiled = compileVectorFrame(doc);
  if (!compiled) return null;
  const { bounds, content } = compiled;
  const topZ = existingItems.reduce((max, item) => Math.max(max, item.zIndex), 0);

  const svgNode: DesignNode = {
    id: makeUid("vec-svg"),
    type: "svg",
    name: nameOverride ?? "Vector",
    style: {
      width: "fill",
      height: "fill",
    },
    content,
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
  breakpoint: Breakpoint = "desktop",
): Partial<FrameItem> | null {
  const compiled = compileVectorFrame(doc);
  if (!compiled) return null;
  const { bounds, content } = compiled;
  const existingSvg = existingFrame.children[0];

  const updatedSvgNode: DesignNode = existingSvg && existingSvg.type === "svg"
    ? {
        ...existingSvg,
        style: {
          ...stripVectorBreakoutStyle(existingSvg.style),
          width: "fill",
          height: "fill",
        },
        content: {
          ...existingSvg.content,
          ...content,
        },
      }
    : {
        id: makeUid("vec-svg"),
        type: "svg",
        name: existingFrame.name || "Vector",
        style: { width: "fill", height: "fill" },
        content,
      };

  const result: Partial<FrameItem> = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    children: [updatedSvgNode],
  };

  if (existingFrame.style.width !== undefined || existingFrame.style.height !== undefined) {
    const nextFrameStyle = { ...existingFrame.style };
    delete nextFrameStyle.width;
    delete nextFrameStyle.height;
    result.style = nextFrameStyle;
  }

  if (breakpoint !== "desktop" && existingFrame.responsiveOverrides?.[breakpoint]) {
    const bpOverride = { ...existingFrame.responsiveOverrides[breakpoint] };
    if (bpOverride.width !== undefined || bpOverride.height !== undefined) {
      delete bpOverride.width;
      delete bpOverride.height;
      const nextOverrides = { ...existingFrame.responsiveOverrides };
      if (Object.keys(bpOverride).length === 0) {
        delete nextOverrides[breakpoint];
      } else {
        nextOverrides[breakpoint] = bpOverride;
      }
      result.responsiveOverrides =
        Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
    }
  }

  return result;
}

/** Strips breakout positioning fields that never belong on an atomic vector's internal SVG child. */
export function stripVectorBreakoutStyle(style: DesignNode["style"] | undefined): DesignNode["style"] {
  if (!style) return {};
  const next: DesignNode["style"] = { ...style };
  delete next.position;
  delete next.x;
  delete next.y;
  delete next.zIndex;
  delete next.constraints;
  return next;
}

function compileVectorFrame(doc: VectorDocumentData) {
  const clean = sanitizeVectorDocumentData(doc);
  if (!clean) return null;
  const bounds = computeVectorDocumentBounds(clean);
  if (!Object.values(bounds).every(isVectorCoordinate)) return null;
  const localDoc = sanitizeVectorDocumentData(translateVectorDocument(clean, -bounds.x, -bounds.y));
  if (!localDoc) return null;
  const svgElements = vectorDocumentToSvgElements(localDoc);
  if (svgElements.length === 0) return null;
  const content = {
    svgViewBox: `0 0 ${bounds.width} ${bounds.height}`,
    svgElements,
    vectorData: localDoc,
  };
  // Canvas document state is itself stored as JSON text. Reject content that
  // exceeds the entire Convex document limit even without its frame and canvas.
  const storedSize = new TextEncoder().encode(JSON.stringify(JSON.stringify(content))).byteLength;
  return storedSize < CANVAS_DOCUMENT_BYTE_LIMIT ? { bounds, content } : null;
}

function hasZeroOrNoPadding(padding: DesignNode["style"]["padding"]): boolean {
  if (!padding) return true;
  return (
    (padding.top ?? 0) === 0 &&
    (padding.right ?? 0) === 0 &&
    (padding.bottom ?? 0) === 0 &&
    (padding.left ?? 0) === 0
  );
}

/**
 * Unwraps an atomic vector `FrameItem` into a standalone `svg` `DesignNode`
 * carrying the frame's dimensions and visual style (for reparenting into an
 * artboard/frame or copying to the design clipboard).
 */
export function unwrapVectorFrameToSvgNode(frame: FrameItem): DesignNode {
  const svgChild = frame.children[0]!;
  const restFrameStyle: DesignNode["style"] = { ...frame.style };
  delete restFrameStyle.background;
  delete restFrameStyle.padding;
  delete restFrameStyle.display;
  delete restFrameStyle.flexDirection;
  const cloned = structuredClone(svgChild);
  return {
    ...cloned,
    id: makeUid("svg"),
    name: frame.name || svgChild.name || "Vector",
    style: {
      ...stripVectorBreakoutStyle(svgChild.style),
      ...restFrameStyle,
      width: frame.width,
      height: frame.height,
    },
    ...(frame.responsiveOverrides !== undefined
      ? { responsiveOverrides: structuredClone(frame.responsiveOverrides) }
      : {}),
    ...(frame.hidden !== undefined ? { hidden: structuredClone(frame.hidden) } : {}),
  };
}

/**
 * Checks whether a canvas item is a standalone atomic vector wrapper (`FrameItem`
 * backed by a single editable `svg` node filling the wrapper), regardless of lock state.
 *
 * Container frames that merely happen to contain a single dropped/pasted SVG (positioned
 * absolutely, explicitly sized, or inside a styled/flex/grid/padded frame) return `false`.
 * Legacy pen vectors corrupted by the pre-fix child-breakout bug (`vec-svg-*` child with
 * `position: "absolute"` inside a bare transparent wrapper) still return `true` so they
 * self-heal on render and can be reopened & repaired with the Pen tool.
 */
export function isVectorFrameItem(item: CanvasItem | null | undefined): boolean {
  if (!item || item.kind !== "frame" || item.children.length !== 1 ||
      ![item.x, item.y, item.width, item.height].every(isVectorCoordinate) || item.width <= 0 || item.height <= 0) return false;
  const frameStyle = item.style;
  if (
    (frameStyle.background && frameStyle.background !== "transparent") ||
    frameStyle.gradient ||
    frameStyle.coverImage ||
    frameStyle.shader ||
    (typeof frameStyle.borderWidth === "number" && frameStyle.borderWidth > 0) ||
    frameStyle.display === "flex" ||
    frameStyle.display === "grid" ||
    Boolean(frameStyle.flexDirection) ||
    !hasZeroOrNoPadding(frameStyle.padding)
  ) {
    return false;
  }
  const svg = item.children[0];
  if (svg?.type !== "svg" || item.componentRef || svg.componentRef) return false;
  const isNormalFillChild =
    svg.style.position !== "absolute" &&
    svg.style.width === "fill" &&
    svg.style.height === "fill";
  const isLegacyBrokenOutPenChild =
    svg.style.position === "absolute" && svg.id.startsWith("vec-svg-");
  if (!isNormalFillChild && !isLegacyBrokenOutPenChild) return false;
  return readEditableVectorDocument(svg.content) !== undefined;
}

/**
 * Type guard identifying a Studio OS `FrameItem` backed by a single editable `svg` node.
 */
export function isEditableVectorFrame(item: CanvasItem | null | undefined): item is FrameItem {
  return Boolean(item && item.kind === "frame" && !item.locked && isVectorFrameItem(item));
}

// ─── Legacy SVG Path Parser & Extraction ─────────────────────────────────────

function parseSvgPathSubpaths(d: string): Array<{ anchors: PenAnchor[]; closed: boolean }> {
  if (d.length > MAX_PATH_DATA_LENGTH || /(?:^\s*,|,\s*(?:,|[A-Za-z]|$)|[A-Za-z]\s*,)/.test(d)) return [];
  const tokens = d.match(/[MmLlHhVvCcSsZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens || !/^[Mm]$/.test(tokens[0]!) || tokens.join("") !== d.replace(/[\s,]/g, "")) return [];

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
    } else if (lastCmd && !/^[Zz]$/.test(lastCmd)) {
      // SVG implicit repeated commands (after M/m, repeated pairs become L/l)
      cmd = lastCmd === "M" ? "L" : lastCmd === "m" ? "l" : lastCmd;
    } else {
      return [];
    }

    if (anchors.length === 0 && !/^[Mm]$/.test(cmd)) return [];

    switch (cmd) {
      case "M":
      case "m": {
        const x = readNum();
        const y = readNum();
        if (x === null || y === null) return [];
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
        if (x === null || y === null) return [];
        curX = cmd === "l" ? curX + x : x;
        curY = cmd === "l" ? curY + y : y;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "H":
      case "h": {
        const x = readNum();
        if (x === null) return [];
        curX = cmd === "h" ? curX + x : x;
        anchors.push({ x: curX, y: curY });
        lastCtrl2 = null;
        break;
      }
      case "V":
      case "v": {
        const y = readNum();
        if (y === null) return [];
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
          return [];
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
        if (x2 === null || y2 === null || x === null || y === null) return [];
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
          if (first.x === last.x && first.y === last.y) {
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
  return subpaths.length === 1 ? first : null;
}

function parseStyleFromSvgAttrs(attrs: Record<string, string | number>): VectorStyle | null {
  const strokeWidthRaw = Number(attrs["stroke-width"] ?? 1);
  const opacity = Number(attrs.opacity ?? 1);
  if (!isFiniteNum(strokeWidthRaw) || strokeWidthRaw < 0 || opacity !== 1) return null;
  const fillOpacityRaw = attrs["fill-opacity"] !== undefined ? Number(attrs["fill-opacity"]) : undefined;
  const strokeOpacityRaw = attrs["stroke-opacity"] !== undefined ? Number(attrs["stroke-opacity"]) : undefined;
  if (fillOpacityRaw !== undefined && !isFiniteNum(fillOpacityRaw)) return null;
  if (strokeOpacityRaw !== undefined && !isFiniteNum(strokeOpacityRaw)) return null;
  const linecap =
    typeof attrs["stroke-linecap"] === "string" &&
    VALID_LINECAP.has(attrs["stroke-linecap"] as VectorStyle["strokeLinecap"])
      ? (attrs["stroke-linecap"] as VectorStyle["strokeLinecap"])
      : "butt";
  const linejoin =
    typeof attrs["stroke-linejoin"] === "string" &&
    VALID_LINEJOIN.has(attrs["stroke-linejoin"] as VectorStyle["strokeLinejoin"])
      ? (attrs["stroke-linejoin"] as VectorStyle["strokeLinejoin"])
      : "miter";
  const fillRule =
    typeof attrs["fill-rule"] === "string" &&
    VALID_FILLRULE.has(attrs["fill-rule"] as NonNullable<VectorStyle["fillRule"]>)
      ? (attrs["fill-rule"] as NonNullable<VectorStyle["fillRule"]>)
      : "nonzero";

  return {
    stroke: sanitizeVectorColorWithFallback(attrs.stroke, "currentColor"),
    strokeWidth: strokeWidthRaw,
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
  if (!style) return null;
  const id = `legacy-path-${index}`;

  if (el.tag === "path" && typeof el.attrs.d === "string") {
    const subpaths = parseSvgPathSubpaths(el.attrs.d);
    if (subpaths.length === 0) return null;
    const outer = subpaths[0]!;
    const innerLoops = subpaths.slice(1);
    if (innerLoops.some((subpath) => !subpath.closed)) return null;
    const holes = innerLoops.map((subpath) => subpath.anchors);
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
    const ry = Number(el.attrs.ry ?? 0);
    if (![x, y, w, h].every(isVectorCoordinate) || w <= 0 || h <= 0 || rx !== 0 || ry !== 0) return null;
    return {
      id,
      anchors: [
        { x, y, mode: "corner" },
        { x: x + w, y, mode: "corner" },
        { x: x + w, y: y + h, mode: "corner" },
        { x, y: y + h, mode: "corner" },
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

  if ((el.tag === "polygon" || el.tag === "polyline") && typeof el.attrs.points === "string") {
    const nums = el.attrs.points
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (nums.length < 4 || nums.length % 2 !== 0 || !nums.every(isVectorCoordinate)) return null;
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

/** Resolve SVG content using the same viewBox and fallback rules as the renderers. */
export function readVectorSvg(content: DesignNodeContent | undefined): {
  viewBox: string;
  elements: SvgPrimitiveElement[];
} {
  const elements = sanitizeSvgElements(content?.svgElements);
  if (elements.length === 0 && content?.svgMarkup) {
    const parsed = parseSafeSvgMarkup(content.svgMarkup);
    return {
      viewBox: sanitizeSvgViewBox(content.svgViewBox, parsed.viewBox),
      elements: parsed.elements,
    };
  }
  return { viewBox: sanitizeSvgViewBox(content?.svgViewBox), elements };
}

/** The stored anchor model is usable only while it still describes the displayed SVG. */
export function readStoredVectorDocument(content: DesignNodeContent | undefined): VectorDocumentData | undefined {
  const doc = sanitizeVectorDocumentData(content?.vectorData);
  if (!doc || doc.paths.length === 0) return undefined;
  const { elements } = readVectorSvg(content);
  const generated = vectorDocumentToSvgElements(doc);
  if (generated.length === 0 || generated.length !== elements.length) return undefined;
  return generated.every((element, index) => {
    const actual = elements[index]!;
    const attrs = Object.entries(element.attrs);
    return element.tag === actual.tag && attrs.length === Object.keys(actual.attrs).length &&
      attrs.every(([key, value]) => value === actual.attrs[key]);
  }) ? doc : undefined;
}

function readEditableVectorDocument(content: DesignNodeContent | undefined): VectorDocumentData | undefined {
  // An SVG and its native metadata can diverge through imports or external edits.
  // Keep the metadata in that case, since it may contain guides and symmetry.
  if (content?.vectorData !== undefined) return readStoredVectorDocument(content);
  const { elements } = readVectorSvg(content);
  if (elements.length === 0) return undefined;
  const paths: VectorPath[] = [];
  for (const element of elements) {
    const path = svgPrimitiveToVectorPath(element, paths.length);
    if (!path) return undefined;
    paths.push(path);
  }
  const doc: VectorDocumentData = { version: 1, paths, guides: [] };
  return vectorDocumentToSvgElements(doc).length === elements.length ? doc : undefined;
}

/** Resolve the displayed width/height of a vector frame for the active breakpoint. */
export function resolveVectorFrameDisplaySize(
  frame: FrameItem,
  breakpoint: Breakpoint = "desktop",
): { width: number; height: number } {
  if (breakpoint === "desktop") {
    return { width: frame.width, height: frame.height };
  }
  const bpOverride = frame.responsiveOverrides?.[breakpoint];
  const width =
    typeof bpOverride?.width === "number" && isVectorCoordinate(bpOverride.width) && bpOverride.width > 0
      ? bpOverride.width
      : frame.width;
  const height =
    typeof bpOverride?.height === "number" && isVectorCoordinate(bpOverride.height) && bpOverride.height > 0
      ? bpOverride.height
      : frame.height;
  return { width, height };
}

/** Extract the displayed vector in canvas coordinates, including the SVG viewport's scale. */
export function extractVectorDocumentFromFrame(
  frame: FrameItem,
  breakpoint: Breakpoint = "desktop",
): VectorDocumentData {
  const content = frame.children[0]?.type === "svg" ? frame.children[0].content : undefined;
  const doc = readEditableVectorDocument(content);
  if (!doc) return { version: 1, paths: [], guides: [] };

  const { width, height } = resolveVectorFrameDisplaySize(frame, breakpoint);
  const { viewBox } = readVectorSvg(content);
  const [vx, vy, vw, vh] = viewBox.split(" ").map(Number) as [number, number, number, number];
  const scale = Math.min(width / vw, height / vh);
  const padX = (width - vw * scale) * 0.5;
  const padY = (height - vh * scale) * 0.5;
  let local = vx !== 0 || vy !== 0 ? translateVectorDocument(doc, -vx, -vy) : doc;
  if (scale !== 1) local = scaleVectorDocument(local, scale, scale);
  return translateVectorDocument(local, frame.x + padX, frame.y + padY);
}

// ─── Strict Defensive Sanitizer ──────────────────────────────────────────────

function sanitizePoint(raw: unknown): PenPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isVectorCoordinate(rec.x) || !isVectorCoordinate(rec.y)) return null;
  return { x: rec.x, y: rec.y };
}

function sanitizeAnchor(raw: unknown): PenAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (!isVectorCoordinate(rec.x) || !isVectorCoordinate(rec.y)) return null;

  const out: PenAnchor = { x: rec.x, y: rec.y };
  const handleIn = sanitizePoint(rec.handleIn);
  if (rec.handleIn !== undefined && !handleIn) return null;
  if (handleIn) out.handleIn = handleIn;
  const handleOut = sanitizePoint(rec.handleOut);
  if (rec.handleOut !== undefined && !handleOut) return null;
  if (handleOut) out.handleOut = handleOut;
  if (rec.cornerRadius !== undefined && !isVectorCoordinate(rec.cornerRadius)) return null;
  if (isFiniteNum(rec.cornerRadius) && rec.cornerRadius > 0) out.cornerRadius = rec.cornerRadius;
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
    ? Math.max(0, Math.min(MAX_VECTOR_COORDINATE, rec.strokeWidth))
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
      if (!isVectorCoordinate(rec.cx) || !isVectorCoordinate(rec.cy) || !isVectorCoordinate(rec.r) || rec.r <= 0) {
        return null;
      }
      return { id, kind: "circle", cx: rec.cx, cy: rec.cy, r: rec.r };
    case "line":
      if (
        !isVectorCoordinate(rec.x1) ||
        !isVectorCoordinate(rec.y1) ||
        !isVectorCoordinate(rec.x2) ||
        !isVectorCoordinate(rec.y2)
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
      if (!origin || !isVectorCoordinate(rec.angleDeg)) return null;
      return { id, kind: "axis", origin, angleDeg: rec.angleDeg };
    }
    case "rect":
      if (
        !isVectorCoordinate(rec.x) ||
        !isVectorCoordinate(rec.y) ||
        !isVectorCoordinate(rec.width) ||
        !isVectorCoordinate(rec.height) ||
        rec.width <= 0 ||
        rec.height <= 0
      ) {
        return null;
      }
      return { id, kind: "rect", x: rec.x, y: rec.y, width: rec.width, height: rec.height };
    case "polygon":
      if (
        !isVectorCoordinate(rec.cx) ||
        !isVectorCoordinate(rec.cy) ||
        !isVectorCoordinate(rec.r) ||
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
        ...(isVectorCoordinate(rec.rotationDeg) ? { rotationDeg: rec.rotationDeg } : {}),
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

  if (rec.paths.length > MAX_VECTOR_PATHS) return undefined;
  let anchorCount = 0;
  const sanitizeLoop = (items: unknown): PenAnchor[] | undefined => {
    if (!Array.isArray(items) || items.length < 2 || items.length > MAX_VECTOR_ANCHORS_PER_PATH) return undefined;
    anchorCount += items.length;
    if (anchorCount > MAX_VECTOR_ANCHORS) return undefined;
    const anchors: PenAnchor[] = [];
    for (const item of items) {
      const anchor = sanitizeAnchor(item);
      if (!anchor) return undefined;
      anchors.push(anchor);
    }
    return anchors;
  };

  const paths: VectorPath[] = [];
  const pathIds = new Set<string>();
  for (const rawPath of rec.paths) {
    if (!rawPath || typeof rawPath !== "object") return undefined;
    const pRec = rawPath as Record<string, unknown>;
    const anchors = sanitizeLoop(pRec.anchors);
    if (!anchors) return undefined;

    const holes: PenAnchor[][] = [];
    if (pRec.holes !== undefined && !Array.isArray(pRec.holes)) return undefined;
    if (Array.isArray(pRec.holes)) {
      if (pRec.holes.length > MAX_VECTOR_HOLES_PER_PATH) return undefined;
      for (const rawHole of pRec.holes) {
        const hole = sanitizeLoop(rawHole);
        if (!hole) return undefined;
        holes.push(hole);
      }
    }

    const id =
      typeof pRec.id === "string" && pRec.id.trim().length > 0
        ? pRec.id.trim().slice(0, 80)
        : `path-${paths.length}`;
    if (pathIds.has(id)) return undefined;
    pathIds.add(id);

    paths.push({
      id,
      anchors,
      closed: Boolean(pRec.closed),
      ...(holes.length ? { holes } : {}),
      style: sanitizeVectorStyle(pRec.style),
    });
  }

  const guides: ConstructionGuide[] = [];
  const guideIds = new Set<string>();
  if (rec.guides !== undefined && !Array.isArray(rec.guides)) return undefined;
  if (Array.isArray(rec.guides)) {
    if (rec.guides.length > MAX_VECTOR_GUIDES) return undefined;
    for (const rawGuide of rec.guides) {
      const guide = sanitizeGuide(rawGuide, guides.length);
      if (!guide || guideIds.has(guide.id)) return undefined;
      guideIds.add(guide.id);
      guides.push(guide);
    }
  }

  let symmetry: VectorSymmetry | undefined;
  if (rec.symmetry !== undefined) {
    if (!rec.symmetry || typeof rec.symmetry !== "object") return undefined;
    const sRec = rec.symmetry as Record<string, unknown>;
    const origin = sanitizePoint(sRec.origin);
    if (!origin || !isVectorCoordinate(sRec.axisAngleDeg)) return undefined;
    symmetry = { enabled: Boolean(sRec.enabled), origin, axisAngleDeg: sRec.axisAngleDeg };
  }

  return {
    version: 1,
    paths,
    guides,
    ...(symmetry ? { symmetry } : {}),
  };
}
