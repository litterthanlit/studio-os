/**
 * Pure Bezier Pen path helpers for converting drawn anchor points into
 * SVG paths and editable Studio OS `FrameItem` + `svg` `DesignNode` items.
 */

import type { DesignNode } from "./design-node";
import type { CanvasItem, FrameItem } from "./unified-canvas-state";

export type PenPoint = {
  x: number;
  y: number;
};

export type PenAnchor = {
  x: number;
  y: number;
  handleIn?: PenPoint;
  handleOut?: PenPoint;
};

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isFinite(rounded) ? String(rounded) : "0";
}

function samePoint(a: PenPoint, b: PenPoint): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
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
  const parts: string[] = [`M ${fmt(anchors[0].x - ox)} ${fmt(anchors[0].y - oy)}`];

  const segmentCount = closed ? anchors.length : anchors.length - 1;
  for (let i = 0; i < segmentCount; i += 1) {
    const a = anchors[i];
    const b = anchors[(i + 1) % anchors.length];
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
 */
export function penPathToFrameItem(
  anchors: readonly PenAnchor[],
  closed: boolean,
  existingItems: readonly CanvasItem[],
  strokeColor = "#4B57DB",
): FrameItem {
  const bounds = computePenBounds(anchors, 12);
  const localD = buildBezierPathD(anchors, closed, { x: bounds.x, y: bounds.y });
  const topZ = existingItems.reduce((max, item) => Math.max(max, item.zIndex), 0);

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
      svgElements: [
        {
          tag: "path",
          attrs: {
            d: localD,
            stroke: strokeColor,
            "stroke-width": 2,
            fill: closed ? "rgba(75, 87, 219, 0.14)" : "none",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
        },
      ],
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
