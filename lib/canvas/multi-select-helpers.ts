/**
 * Multi-Select Helpers — pure functions for selection normalization,
 * bounding-box computation, alignment, distribution, and tree queries.
 */

import type { DesignNode } from "./design-node";
import { findDesignNodeById, findDesignNodeParent } from "./design-node";

// ─── Types ──────────────────────────────────────────────────────────────────

export type Bounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type AlignDirection =
  | "left"
  | "centerH"
  | "right"
  | "top"
  | "centerV"
  | "bottom";

export type DistributeAxis = "horizontal" | "vertical";

type SelectedNode = {
  node: DesignNode;
  parent: DesignNode | null;
  hasSelectedAncestor: boolean;
};

/**
 * Look up the whole selection in one walk. Callers iterate the original IDs
 * to preserve selection order, including ties when distributing elements.
 */
function indexSelection(nodeIds: string[], tree: DesignNode) {
  const wanted = new Set(nodeIds);
  const selected = new Map<string, SelectedNode>();
  function visit(node: DesignNode, parent: DesignNode | null, hasSelectedAncestor: boolean) {
    const isSelected = wanted.has(node.id);
    if (isSelected) selected.set(node.id, { node, parent, hasSelectedAncestor });
    for (const child of node.children ?? []) {
      visit(child, node, hasSelectedAncestor || isSelected);
    }
  }
  if (wanted.size) visit(tree, null, false);
  return selected;
}

/** Moving a selected parent already moves its selected descendants. */
export function normalizeSelection(
  selectedNodeIds: string[],
  tree: DesignNode
): string[] {
  const selected = indexSelection(selectedNodeIds, tree);
  return selectedNodeIds.filter((id) => !selected.get(id)?.hasSelectedAncestor);
}

function selectedBoxes(nodeIds: string[], tree: DesignNode, mode: "bounds" | "layout") {
  const selected = indexSelection(nodeIds, tree);
  const boxes = [];
  for (const id of nodeIds) {
    const entry = selected.get(id);
    const style = entry?.node.style;
    if (mode === "layout") {
      // Moving a parent moves its children. Reject mixed-flow or stale selections.
      if (entry?.hasSelectedAncestor) continue;
      if (style?.position !== "absolute") return [];
    }
    if (!style) continue;
    boxes.push({
      id,
      x: style.x ?? 0,
      y: style.y ?? 0,
      w: typeof style.width === "number" ? style.width : 0,
      h: typeof style.height === "number" ? style.height : 0,
    });
  }
  return boxes;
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

  for (const { x, y, w, h } of selectedBoxes(nodeIds, tree, "bounds")) {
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
  const selected = indexSelection(nodeIds, tree);
  return nodeIds.length > 0 && nodeIds.every((id) => selected.get(id)?.node.style.position === "absolute");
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
  const selected = indexSelection(nodeIds, tree);
  const parent = selected.get(nodeIds[0])?.parent;
  if (!parent) return null;
  return nodeIds.every((id) => selected.get(id)?.parent === parent) ? parent : null;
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
 * Compute new x/y positions for aligning absolute nodes along a direction.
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

  const nodes = selectedBoxes(nodeIds, tree, "layout");
  if (nodes.length < 2) return result;

  switch (direction) {
    case "left": {
      const minX = Math.min(...nodes.map((n) => n.x));
      for (const n of nodes) {
        result.set(n.id, { x: minX, y: n.y });
      }
      break;
    }
    case "centerH": {
      const minX = Math.min(...nodes.map((n) => n.x));
      const maxRight = Math.max(...nodes.map((n) => n.x + n.w));
      const centerX = (minX + maxRight) / 2;
      for (const n of nodes) {
        result.set(n.id, { x: centerX - n.w / 2, y: n.y });
      }
      break;
    }
    case "right": {
      const maxRight = Math.max(...nodes.map((n) => n.x + n.w));
      for (const n of nodes) {
        result.set(n.id, { x: maxRight - n.w, y: n.y });
      }
      break;
    }
    case "top": {
      const minY = Math.min(...nodes.map((n) => n.y));
      for (const n of nodes) {
        result.set(n.id, { x: n.x, y: minY });
      }
      break;
    }
    case "centerV": {
      const minY = Math.min(...nodes.map((n) => n.y));
      const maxBottom = Math.max(...nodes.map((n) => n.y + n.h));
      const centerY = (minY + maxBottom) / 2;
      for (const n of nodes) {
        result.set(n.id, { x: n.x, y: centerY - n.h / 2 });
      }
      break;
    }
    case "bottom": {
      const maxBottom = Math.max(...nodes.map((n) => n.y + n.h));
      for (const n of nodes) {
        result.set(n.id, { x: n.x, y: maxBottom - n.h });
      }
      break;
    }
  }

  return result;
}

// ─── computeDistribution ────────────────────────────────────────────────────

/**
 * Compute new positions for evenly distributing absolute nodes along an axis.
 * Requires 3+ nodes. Returns a map of nodeId → { x, y }.
 */
export function computeDistribution(
  nodeIds: string[],
  tree: DesignNode,
  axis: DistributeAxis
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();

  if (nodeIds.length < 3) return result;

  const nodes = selectedBoxes(nodeIds, tree, "layout");
  if (nodes.length < 3) return result;

  if (axis === "horizontal") {
    // Sort by x position
    nodes.sort((a, b) => a.x - b.x);

    // Total width of all objects
    const totalWidth = nodes.reduce((sum, n) => sum + n.w, 0);
    // Available space between first.x and last.x + last.w
    const firstX = nodes[0].x;
    const lastRight = nodes[nodes.length - 1].x + nodes[nodes.length - 1].w;
    const totalSpace = lastRight - firstX;
    const gap = (totalSpace - totalWidth) / (nodes.length - 1);

    let currentX = firstX;
    for (const n of nodes) {
      result.set(n.id, { x: currentX, y: n.y });
      currentX += n.w + gap;
    }
  } else {
    // Sort by y position
    nodes.sort((a, b) => a.y - b.y);

    const totalHeight = nodes.reduce((sum, n) => sum + n.h, 0);
    const firstY = nodes[0].y;
    const lastBottom = nodes[nodes.length - 1].y + nodes[nodes.length - 1].h;
    const totalSpace = lastBottom - firstY;
    const gap = (totalSpace - totalHeight) / (nodes.length - 1);

    let currentY = firstY;
    for (const n of nodes) {
      result.set(n.id, { x: n.x, y: currentY });
      currentY += n.h + gap;
    }
  }

  return result;
}
