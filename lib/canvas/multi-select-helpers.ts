/**
 * Multi-Select Helpers — pure functions for selection normalization,
 * bounding-box computation, alignment, distribution, and tree queries.
 */

import type { Breakpoint, DesignNode } from "./design-node";
import { findDesignNodeById, findDesignNodeParent } from "./design-node";
import { resolveEffectiveStyle } from "./breakpoint-override";
import { artboardDisplayDimensions } from "./responsive-tree";
import { getNodeTree } from "./canvas-item-conversion";
import type { CanvasItem } from "./unified-canvas-state";

// ─── Types ──────────────────────────────────────────────────────────────────

export type Bounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type LayoutRect = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MeasuredNodeSizes = Record<string, { width: number; height: number }>;

export type AlignDirection =
  | "left"
  | "centerH"
  | "right"
  | "top"
  | "centerV"
  | "bottom";

export type DistributeAxis = "horizontal" | "vertical";

// ─── Rect-Based Layout Math (reusable for both CanvasItems and DesignNodes) ─

/**
 * Compute aligned x or y updates for a list of rects along a direction.
 * Only sets the axis changed by `direction`.
 */
export function computeRectAlignment(
  rects: LayoutRect[],
  direction: AlignDirection,
): Map<string, { x?: number; y?: number }> {
  const result = new Map<string, { x?: number; y?: number }>();
  if (rects.length < 2) return result;

  switch (direction) {
    case "left": {
      const minX = Math.min(...rects.map((r) => r.x));
      for (const r of rects) result.set(r.id, { x: minX });
      break;
    }
    case "centerH": {
      const minX = Math.min(...rects.map((r) => r.x));
      const maxRight = Math.max(...rects.map((r) => r.x + r.width));
      const centerX = (minX + maxRight) / 2;
      for (const r of rects) result.set(r.id, { x: centerX - r.width / 2 });
      break;
    }
    case "right": {
      const maxRight = Math.max(...rects.map((r) => r.x + r.width));
      for (const r of rects) result.set(r.id, { x: maxRight - r.width });
      break;
    }
    case "top": {
      const minY = Math.min(...rects.map((r) => r.y));
      for (const r of rects) result.set(r.id, { y: minY });
      break;
    }
    case "centerV": {
      const minY = Math.min(...rects.map((r) => r.y));
      const maxBottom = Math.max(...rects.map((r) => r.y + r.height));
      const centerY = (minY + maxBottom) / 2;
      for (const r of rects) result.set(r.id, { y: centerY - r.height / 2 });
      break;
    }
    case "bottom": {
      const maxBottom = Math.max(...rects.map((r) => r.y + r.height));
      for (const r of rects) result.set(r.id, { y: maxBottom - r.height });
      break;
    }
  }

  return result;
}

/**
 * Compute evenly distributed positions for 3+ rects along an axis.
 * Only sets the axis changed by `axis`.
 */
export function computeRectDistribution(
  rects: LayoutRect[],
  axis: DistributeAxis,
): Map<string, { x?: number; y?: number }> {
  const result = new Map<string, { x?: number; y?: number }>();
  if (rects.length < 3) return result;

  if (axis === "horizontal") {
    const sorted = [...rects].sort((a, b) => a.x - b.x || a.y - b.y);
    const totalWidth = sorted.reduce((sum, r) => sum + r.width, 0);
    const firstX = sorted[0]!.x;
    const lastRight = sorted[sorted.length - 1]!.x + sorted[sorted.length - 1]!.width;
    const gap = (lastRight - firstX - totalWidth) / (sorted.length - 1);

    let currentX = firstX;
    for (const r of sorted) {
      result.set(r.id, { x: currentX });
      currentX += r.width + gap;
    }
  } else {
    const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
    const totalHeight = sorted.reduce((sum, r) => sum + r.height, 0);
    const firstY = sorted[0]!.y;
    const lastBottom = sorted[sorted.length - 1]!.y + sorted[sorted.length - 1]!.height;
    const gap = (lastBottom - firstY - totalHeight) / (sorted.length - 1);

    let currentY = firstY;
    for (const r of sorted) {
      result.set(r.id, { y: currentY });
      currentY += r.height + gap;
    }
  }

  return result;
}

function medianPositiveGap(gaps: number[]): number {
  const positive = gaps.filter((g) => Number.isFinite(g) && g > 0).sort((a, b) => a - b);
  if (positive.length === 0) return 16;
  const mid = Math.floor(positive.length / 2);
  const rawMedian =
    positive.length % 2 === 1
      ? positive[mid]!
      : (positive[mid - 1]! + positive[mid]!) / 2;
  return Math.max(0, Math.min(200, Math.round(rawMedian)));
}

type TidyRow = {
  rects: LayoutRect[];
  top: number;
  bottom: number;
};

function clusterIntoRows(rects: LayoutRect[]): TidyRow[] {
  const sortedByY = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: TidyRow[] = [];

  for (const r of sortedByY) {
    let matchedRow: TidyRow | null = null;
    for (const row of rows) {
      const overlap = Math.min(row.bottom, r.y + r.height) - Math.max(row.top, r.y);
      const minH = Math.min(row.bottom - row.top, r.height);
      const rowCenterY = (row.top + row.bottom) / 2;
      const rCenterY = r.y + r.height / 2;
      const avgH = Math.max(row.bottom - row.top, r.height);

      if (
        (overlap > 0 && (minH === 0 || overlap >= minH * 0.25)) ||
        (avgH > 0 && Math.abs(rCenterY - rowCenterY) <= avgH * 0.5)
      ) {
        matchedRow = row;
        break;
      }
    }

    if (matchedRow) {
      matchedRow.rects.push(r);
      matchedRow.top = Math.min(matchedRow.top, r.y);
      matchedRow.bottom = Math.max(matchedRow.bottom, r.y + r.height);
    } else {
      rows.push({ rects: [r], top: r.y, bottom: r.y + r.height });
    }
  }

  rows.sort((a, b) => a.top - b.top);
  for (const row of rows) {
    row.rects.sort((a, b) => a.x - b.x || a.y - b.y);
  }
  return rows;
}

/**
 * Smart Tidy Up: detects 1D row, 1D column, or 2D grid arrangement and arranges rects
 * cleanly with uniform spacing.
 */
export function computeTidyUp(
  rects: LayoutRect[],
  explicitGap?: number,
): {
  updates: Map<string, { x: number; y: number }>;
  detectedLayout: "row" | "column" | "grid";
  gap: number;
} {
  const updates = new Map<string, { x: number; y: number }>();
  const resolvedExplicitGap =
    explicitGap !== undefined && Number.isFinite(explicitGap)
      ? Math.max(0, Math.round(explicitGap))
      : undefined;

  if (rects.length < 2) {
    return {
      updates,
      detectedLayout: "row",
      gap: resolvedExplicitGap ?? 16,
    };
  }

  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.width));
  const maxY = Math.max(...rects.map((r) => r.y + r.height));
  const totalWidth = maxX - minX;
  const totalHeight = maxY - minY;

  let detectedLayout: "row" | "column" | "grid" =
    totalWidth >= totalHeight ? "row" : "column";
  let gridRows: TidyRow[] | null = null;

  if (rects.length >= 4) {
    const candidateRows = clusterIntoRows(rects);
    if (candidateRows.length >= 2 && candidateRows.some((row) => row.rects.length >= 2)) {
      detectedLayout = "grid";
      gridRows = candidateRows;
    }
  }

  let gap: number;
  if (resolvedExplicitGap !== undefined) {
    gap = resolvedExplicitGap;
  } else if (detectedLayout === "row") {
    const sorted = [...rects].sort((a, b) => a.x - b.x || a.y - b.y);
    const gaps: number[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      gaps.push(sorted[i + 1]!.x - (sorted[i]!.x + sorted[i]!.width));
    }
    gap = medianPositiveGap(gaps);
  } else if (detectedLayout === "column") {
    const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
    const gaps: number[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      gaps.push(sorted[i + 1]!.y - (sorted[i]!.y + sorted[i]!.height));
    }
    gap = medianPositiveGap(gaps);
  } else {
    const gaps: number[] = [];
    const rows = gridRows!;
    for (const row of rows) {
      for (let i = 0; i < row.rects.length - 1; i++) {
        gaps.push(row.rects[i + 1]!.x - (row.rects[i]!.x + row.rects[i]!.width));
      }
    }
    for (let r = 0; r < rows.length - 1; r++) {
      gaps.push(rows[r + 1]!.top - rows[r]!.bottom);
    }
    gap = medianPositiveGap(gaps);
  }

  if (detectedLayout === "row") {
    const sorted = [...rects].sort((a, b) => a.x - b.x || a.y - b.y);
    let curX = minX;
    for (const r of sorted) {
      updates.set(r.id, { x: Math.round(curX), y: Math.round(minY) });
      curX += r.width + gap;
    }
  } else if (detectedLayout === "column") {
    const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
    let curY = minY;
    for (const r of sorted) {
      updates.set(r.id, { x: Math.round(minX), y: Math.round(curY) });
      curY += r.height + gap;
    }
  } else {
    const rows = gridRows!;
    const maxCols = Math.max(...rows.map((row) => row.rects.length));
    const colWidths: number[] = Array.from({ length: maxCols }, () => 0);
    const rowHeights: number[] = rows.map((row) =>
      Math.max(...row.rects.map((r) => r.height)),
    );

    for (const row of rows) {
      for (let c = 0; c < row.rects.length; c++) {
        colWidths[c] = Math.max(colWidths[c]!, row.rects[c]!.width);
      }
    }

    const colXs: number[] = [];
    let curX = minX;
    for (let c = 0; c < maxCols; c++) {
      colXs.push(curX);
      curX += colWidths[c]! + gap;
    }

    const rowYs: number[] = [];
    let curY = minY;
    for (let r = 0; r < rows.length; r++) {
      rowYs.push(curY);
      curY += rowHeights[r]! + gap;
    }

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      for (let c = 0; c < row.rects.length; c++) {
        const rect = row.rects[c]!;
        updates.set(rect.id, {
          x: Math.round(colXs[c]!),
          y: Math.round(rowYs[r]!),
        });
      }
    }
  }

  return { updates, detectedLayout, gap };
}

/**
 * Swaps the `(x, y)` coordinates of two layout rects.
 */
export function computeSwapPositions(
  a: LayoutRect,
  b: LayoutRect,
): Map<string, { x: number; y: number }> {
  return new Map([
    [a.id, { x: b.x, y: b.y }],
    [b.id, { x: a.x, y: a.y }],
  ]);
}

/**
 * Returns the common integer gap if all adjacent rects share the same spacing within ±1px
 * (supporting both 2D grid layouts matching `computeTidyUp` and 1D rows/columns),
 * otherwise returns `null`.
 */
export function getCommonSelectionGap(rects: LayoutRect[]): number | null {
  if (rects.length < 2) return null;

  if (rects.length >= 4) {
    const rows = clusterIntoRows(rects);
    if (rows.length >= 2 && rows.some((row) => row.rects.length >= 2)) {
      const gridGaps: number[] = [];
      let validGrid = true;

      for (const row of rows) {
        for (let i = 0; i < row.rects.length - 1; i++) {
          const cur = row.rects[i]!;
          const next = row.rects[i + 1]!;
          const g = next.x - (cur.x + cur.width);
          if (!Number.isFinite(g) || g < -0.5) {
            validGrid = false;
            break;
          }
          gridGaps.push(g);
        }
        if (!validGrid) break;
      }

      if (validGrid) {
        for (let r = 0; r < rows.length - 1; r++) {
          const g = rows[r + 1]!.top - rows[r]!.bottom;
          if (!Number.isFinite(g) || g < -0.5) {
            validGrid = false;
            break;
          }
          gridGaps.push(g);
        }
      }

      if (validGrid && gridGaps.length > 0) {
        const minGap = Math.min(...gridGaps);
        const maxGap = Math.max(...gridGaps);
        if (maxGap - minGap <= 1) {
          const avg = gridGaps.reduce((sum, g) => sum + g, 0) / gridGaps.length;
          return Math.max(0, Math.round(avg));
        }
      }
    }
  }

  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.width));
  const maxY = Math.max(...rects.map((r) => r.y + r.height));
  const isHorizontal = maxX - minX >= maxY - minY;

  const sorted = [...rects].sort((a, b) =>
    isHorizontal ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
  );

  const gaps: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i]!;
    const next = sorted[i + 1]!;
    const g = isHorizontal ? next.x - (cur.x + cur.width) : next.y - (cur.y + cur.height);
    if (!Number.isFinite(g) || g < -0.5) return null;
    gaps.push(g);
  }

  if (gaps.length === 0) return null;
  const minGap = Math.min(...gaps);
  const maxGap = Math.max(...gaps);
  if (maxGap - minGap > 1) return null;

  const avg = gaps.reduce((sum, g) => sum + g, 0) / gaps.length;
  return Math.max(0, Math.round(avg));
}

type SelectionEntry = {
  node: DesignNode;
  parent: DesignNode | null;
  hasSelectedAncestor: boolean;
};

/**
 * Index one immutable tree for a selection operation. Parent links are also
 * needed for unselected ancestors when resolving the size of a fill layer.
 */
function indexSelection(nodeIds: string[], root: DesignNode) {
  const selected = new Set(nodeIds);
  const entries = new Map<string, SelectionEntry>();
  function visit(node: DesignNode, parent: DesignNode | null, hasSelectedAncestor: boolean) {
    entries.set(node.id, { node, parent, hasSelectedAncestor });
    if (!node.children?.length) return;
    const nested = hasSelectedAncestor || selected.has(node.id);
    for (const child of node.children) visit(child, node, nested);
  }
  if (selected.size) visit(root, null, false);
  return entries;
}

/** Preserve input order. Moving a selected parent also moves its descendants. */
export function normalizeSelection(
  selectedNodeIds: string[],
  tree: DesignNode
): string[] {
  const entries = indexSelection(selectedNodeIds, tree);
  return selectedNodeIds.filter((id) => !entries.get(id)?.hasSelectedAncestor);
}

// ─── getSelectionBounds ─────────────────────────────────────────────────────

/**
 * Compute the bounding box that encloses all nodes in the set.
 * Uses style.x, style.y, style.width, style.height from each node.
 * Returns null if no valid bounds can be computed.
 */
export function getSelectionBounds(
  nodeIds: string[],
  tree: DesignNode
): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  const entries = indexSelection(nodeIds, tree);
  for (const id of nodeIds) {
    const node = entries.get(id)?.node;
    if (!node) continue;

    const x = node.style.x ?? 0;
    const y = node.style.y ?? 0;
    const w = typeof node.style.width === "number" ? node.style.width : 0;
    const h = typeof node.style.height === "number" ? node.style.height : 0;

    if (w === 0 && h === 0) continue;

    found = true;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }

  if (!found) return null;

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

// ─── allAbsolute ────────────────────────────────────────────────────────────

/**
 * Check if all nodes in the set have position: absolute.
 */
export function allAbsolute(
  nodeIds: string[],
  tree: DesignNode
): boolean {
  const entries = indexSelection(nodeIds, tree);
  for (const id of nodeIds) {
    const node = entries.get(id)?.node;
    if (!node) return false;
    if (node.style.position !== "absolute") return false;
  }
  return nodeIds.length > 0;
}

// ─── allSameParent ──────────────────────────────────────────────────────────

/**
 * Check if all nodes share the same parent. Returns the parent or null.
 */
export function allSameParent(
  nodeIds: string[],
  tree: DesignNode
): DesignNode | null {
  if (nodeIds.length === 0) return null;

  const entries = indexSelection(nodeIds, tree);
  const parent = entries.get(nodeIds[0])?.parent;
  if (!parent) return null;
  return nodeIds.every((id) => entries.get(id)?.parent === parent) ? parent : null;
}

// ─── findLCA ────────────────────────────────────────────────────────────────

/**
 * Find the lowest common ancestor of all nodes in the set.
 * Returns null if any node is not found in the tree.
 */
export function findLCA(
  nodeIds: string[],
  tree: DesignNode
): DesignNode | null {
  if (nodeIds.length === 0) return null;
  if (nodeIds.length === 1) {
    return findDesignNodeParent(tree, nodeIds[0]);
  }

  // Build ancestor path for each node (from node up to root)
  function getAncestorPath(nodeId: string): string[] {
    const path: string[] = [nodeId];
    let current = findDesignNodeParent(tree, nodeId);
    while (current) {
      path.unshift(current.id);
      if (current.id === tree.id) break;
      current = findDesignNodeParent(tree, current.id);
    }
    return path;
  }

  const paths = nodeIds.map(getAncestorPath);

  // Verify all nodes were found (each path should start with root)
  for (const path of paths) {
    if (path.length === 0 || path[0] !== tree.id) return null;
  }

  // Walk paths in parallel to find the deepest common ancestor
  let lcaId = tree.id;
  const minLen = Math.min(...paths.map((p) => p.length));

  for (let i = 0; i < minLen; i++) {
    const id = paths[0][i];
    if (paths.every((p) => p[i] === id)) {
      lcaId = id;
    } else {
      break;
    }
  }

  return findDesignNodeById(tree, lcaId);
}

/**
 * Get the depth (distance from root) of a node in the tree.
 * Returns -1 if the node is not found.
 */
export function getNodeDepth(
  nodeId: string,
  tree: DesignNode
): number {
  if (tree.id === nodeId) return 0;

  let depth = 0;
  let current = findDesignNodeParent(tree, nodeId);
  if (!current) return -1;

  depth = 1;
  while (current && current.id !== tree.id) {
    current = findDesignNodeParent(tree, current.id);
    depth++;
  }

  return current ? depth : -1;
}

// ─── computeAlignment ───────────────────────────────────────────────────────

/**
 * Compute new x/y positions for aligning nodes along a direction.
 * Returns a map of nodeId → { x, y } with updated positions.
 * Only the axis relevant to the direction is changed.
 */
export function computeAlignment(
  nodeIds: string[],
  tree: DesignNode,
  direction: AlignDirection
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();

  if (nodeIds.length < 2) return result;

  const rects: LayoutRect[] = [];
  const entries = indexSelection(nodeIds, tree);
  for (const id of nodeIds) {
    const node = entries.get(id)?.node;
    if (!node) continue;
    rects.push({
      id,
      x: node.style.x ?? 0,
      y: node.style.y ?? 0,
      width: typeof node.style.width === "number" ? node.style.width : 0,
      height: typeof node.style.height === "number" ? node.style.height : 0,
    });
  }

  if (rects.length < 2) return result;

  const updates = computeRectAlignment(rects, direction);
  for (const r of rects) {
    const patch = updates.get(r.id);
    if (!patch) continue;
    result.set(r.id, { x: patch.x ?? r.x, y: patch.y ?? r.y });
  }

  return result;
}

// ─── computeDistribution ────────────────────────────────────────────────────

/**
 * Compute new positions for evenly distributing nodes along an axis.
 * Requires 3+ nodes. Returns a map of nodeId → { x, y }.
 */
export function computeDistribution(
  nodeIds: string[],
  tree: DesignNode,
  axis: DistributeAxis
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();

  if (nodeIds.length < 3) return result;

  const rects: LayoutRect[] = [];
  const entries = indexSelection(nodeIds, tree);
  for (const id of nodeIds) {
    const node = entries.get(id)?.node;
    if (!node) continue;
    rects.push({
      id,
      x: node.style.x ?? 0,
      y: node.style.y ?? 0,
      width: typeof node.style.width === "number" ? node.style.width : 0,
      height: typeof node.style.height === "number" ? node.style.height : 0,
    });
  }

  if (rects.length < 3) return result;

  const updates = computeRectDistribution(rects, axis);
  for (const r of rects) {
    const patch = updates.get(r.id);
    if (!patch) continue;
    result.set(r.id, { x: patch.x ?? r.x, y: patch.y ?? r.y });
  }

  return result;
}

// ─── Display Bounds & Measured Node Layout Rects ────────────────────────────

/**
 * Returns the rendered canvas bounds for a `CanvasItem` at `breakpoint`, matching
 * the canvas renderer (`artboardDisplayDimensions` for artboards, breakpoint-resolved
 * style width/height for frames/text, and stored dimensions otherwise).
 */
export function getCanvasItemDisplayBounds(
  item: CanvasItem,
  breakpoint?: Breakpoint,
): LayoutRect {
  if (item.kind === "artboard") {
    const dims = artboardDisplayDimensions(item, breakpoint);
    return {
      id: item.id,
      x: item.x,
      y: item.y,
      width: dims.width,
      height: dims.height,
    };
  }

  if (item.kind === "frame" || item.kind === "text") {
    const bp: Breakpoint = breakpoint ?? "desktop";
    const tree = getNodeTree(item);
    const eff = tree ? resolveEffectiveStyle(tree, bp) : null;
    const width =
      typeof eff?.width === "number" && Number.isFinite(eff.width) && eff.width > 0
        ? eff.width
        : item.width;
    const height =
      typeof eff?.height === "number" && Number.isFinite(eff.height) && eff.height > 0
        ? eff.height
        : item.height;
    return {
      id: item.id,
      x: item.x,
      y: item.y,
      width,
      height,
    };
  }

  return {
    id: item.id,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
  };
}

function positiveFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function resolveNodeAxisSize(
  node: DesignNode,
  axis: "width" | "height",
  entries: ReadonlyMap<string, SelectionEntry>,
  breakpoint: Breakpoint,
  measuredSizes?: MeasuredNodeSizes,
  containerSize?: { width: number; height: number },
  depth = 0,
): number {
  const eff = resolveEffectiveStyle(node, breakpoint);
  const raw = axis === "width" ? eff.width : eff.height;

  // 1. Explicit positive finite numeric style dimension at this breakpoint
  const direct = positiveFinite(raw);
  if (direct !== null) return direct;

  // 2. Measured rendered DOM size (handles "hug", "fill", auto-sized text, etc.)
  const measured = positiveFinite(measuredSizes?.[node.id]?.[axis]);
  if (measured !== null) return measured;

  // 3. "fill" resolves against parent's available inner dimension (minus padding)
  const parent = entries.get(node.id)?.parent;
  if (raw === "fill" && parent && depth < 8) {
    const parentDim = resolveNodeAxisSize(
      parent,
      axis,
      entries,
      breakpoint,
      measuredSizes,
      containerSize,
      depth + 1,
    );
    if (parentDim > 0) {
      const pad = resolveEffectiveStyle(parent, breakpoint).padding;
      const padSum =
        axis === "width"
          ? (positiveFinite(pad?.left) ?? 0) + (positiveFinite(pad?.right) ?? 0)
          : (positiveFinite(pad?.top) ?? 0) + (positiveFinite(pad?.bottom) ?? 0);
      const avail = Math.max(0, parentDim - padSum);
      if (avail > 0) return avail;
    }
  }

  // 4. Clean fallbacks: root container display size, child bounds, or base numeric style
  if (parent === null && containerSize) {
    const rootDim = positiveFinite(containerSize[axis]);
    if (rootDim !== null) return rootDim;
  }

  if (node.children && node.children.length > 0 && depth < 4) {
    const pad = eff.padding;
    const padSum =
      axis === "width"
        ? (positiveFinite(pad?.left) ?? 0) + (positiveFinite(pad?.right) ?? 0)
        : (positiveFinite(pad?.top) ?? 0) + (positiveFinite(pad?.bottom) ?? 0);
    const isRow = eff.flexDirection === "row";
    const gap = positiveFinite(eff.gap) ?? 0;
    let maxChild = 0;
    let sumChild = 0;
    let flowCount = 0;

    for (const child of node.children) {
      const cEff = resolveEffectiveStyle(child, breakpoint);
      const cDim = resolveNodeAxisSize(
        child,
        axis,
        entries,
        breakpoint,
        measuredSizes,
        containerSize,
        depth + 1,
      );
      if (cDim <= 0) continue;
      if (cEff.position === "absolute") {
        const cPos =
          axis === "width"
            ? (typeof cEff.x === "number" && Number.isFinite(cEff.x) ? cEff.x : 0)
            : (typeof cEff.y === "number" && Number.isFinite(cEff.y) ? cEff.y : 0);
        maxChild = Math.max(maxChild, cPos + cDim);
      } else {
        maxChild = Math.max(maxChild, cDim);
        sumChild += cDim;
        flowCount += 1;
      }
    }

    const stacksAlongAxis = (axis === "width" && isRow) || (axis === "height" && !isRow);
    const flowExtent =
      flowCount > 0
        ? stacksAlongAxis
          ? sumChild + gap * Math.max(0, flowCount - 1)
          : maxChild
        : 0;
    const contentExtent = Math.max(maxChild, flowExtent);
    if (contentExtent > 0) return contentExtent + padSum;
  }

  const baseFallback = positiveFinite(axis === "width" ? node.style.width : node.style.height);
  if (baseFallback !== null) return baseFallback;

  return 0;
}

/**
 * Resolves `LayoutRect`s for a list of DesignNode IDs at `breakpoint`, consulting
 * explicit numeric styles, DOM `measuredSizes`, parent inner dimensions for `"fill"`,
 * and container/child fallbacks so `"hug"` and `"fill"` nodes do not collapse to `0`.
 * Layout commands move only top-level selections and reject the entire edit
 * for missing or non-absolute nodes. Tidy additionally requires a shared parent.
 */
export function resolveNodeLayoutRects(
  nodeIds: string[],
  tree: DesignNode,
  breakpoint: Breakpoint,
  measuredSizes?: MeasuredNodeSizes,
  containerSize?: { width: number; height: number },
  mode: "all" | "absolute" | "absolute-siblings" = "all",
): LayoutRect[] {
  const rects: LayoutRect[] = [];
  const entries = indexSelection(nodeIds, tree);
  let sharedParent: DesignNode | null = null;
  for (const id of nodeIds) {
    const entry = entries.get(id);
    if (!entry) {
      if (mode === "all") continue;
      return [];
    }
    const { node, parent, hasSelectedAncestor } = entry;
    if (mode !== "all" && hasSelectedAncestor) continue;
    const eff = resolveEffectiveStyle(node, breakpoint);
    if (mode !== "all" && eff.position !== "absolute") return [];
    if (mode === "absolute-siblings") {
      if (!parent || (sharedParent && parent !== sharedParent)) return [];
      sharedParent = parent;
    }
    rects.push({
      id,
      x: typeof eff.x === "number" && Number.isFinite(eff.x) ? eff.x : 0,
      y: typeof eff.y === "number" && Number.isFinite(eff.y) ? eff.y : 0,
      width: resolveNodeAxisSize(node, "width", entries, breakpoint, measuredSizes, containerSize),
      height: resolveNodeAxisSize(node, "height", entries, breakpoint, measuredSizes, containerSize),
    });
  }
  return rects;
}
