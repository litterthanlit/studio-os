import type { DesignNode } from "@/lib/canvas/design-node";
import { collectStatusNodeIds } from "@/lib/canvas/design-node-taste-validator";
import { parseColor, type RGBA } from "./color";

export type IndexedNode = {
  node: DesignNode;
  /** Root first, parent last. */
  ancestors: DesignNode[];
  /** Position in a depth-first walk (document order). */
  order: number;
};

export type TreeIndex = {
  byId: Map<string, IndexedNode>;
  inOrder: IndexedNode[];
  statusIds: Set<string>;
};

export function indexTree(tree: DesignNode): TreeIndex {
  const byId = new Map<string, IndexedNode>();
  const inOrder: IndexedNode[] = [];
  const visit = (node: DesignNode, ancestors: DesignNode[]) => {
    const entry = { node, ancestors, order: inOrder.length };
    byId.set(node.id, entry);
    inOrder.push(entry);
    node.children?.forEach((child) => visit(child, [...ancestors, node]));
  };
  visit(tree, []);
  return { byId, inOrder, statusIds: collectStatusNodeIds(tree) };
}

const PAGE_BACKGROUND: RGBA = { r: 255, g: 255, b: 255, a: 1 };

/** Text color as CSS resolves it: the node's foreground, else the nearest ancestor's, else black. */
export function effectiveForeground(entry: IndexedNode): RGBA | null {
  for (const node of [entry.node, ...[...entry.ancestors].reverse()]) {
    if (node.style.foreground) return parseColor(node.style.foreground);
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

/**
 * The solid color behind a node, or null when an image or gradient is behind it (contrast
 * is then not decidable from the tree). Translucent layers composite onto what is below.
 */
export function effectiveBackground(entry: IndexedNode): RGBA | null {
  const chain = [entry.node, ...[...entry.ancestors].reverse()];
  const layers: RGBA[] = [];
  for (const node of chain) {
    if (node.style.coverImage || node.style.gradient) return null;
    if (node.type === "image" && node !== entry.node) return null;
    const bg = node.style.background;
    if (!bg) continue;
    const parsed = parseColor(bg);
    if (!parsed) return null;
    layers.push(parsed);
    if (parsed.a >= 1) break;
  }
  let color = PAGE_BACKGROUND;
  for (const layer of layers.reverse()) {
    color = layer.a >= 1 ? layer : { r: layer.r * layer.a + color.r * (1 - layer.a), g: layer.g * layer.a + color.g * (1 - layer.a), b: layer.b * layer.a + color.b * (1 - layer.a), a: 1 };
  }
  return color;
}

/** Nodes that carry readable text. */
export function isTextBearing(node: DesignNode): boolean {
  if (node.type === "button") return Boolean(node.content?.label || node.content?.text);
  if (node.type === "text") return Boolean(node.content?.text || node.content?.kicker || node.content?.subtext);
  if (node.type === "input" && node.content?.inputType !== "toggle") {
    return Boolean(node.content?.value || node.content?.placeholder);
  }
  return false;
}

export function fontSizeOf(node: DesignNode): number {
  return typeof node.style.fontSize === "number" ? node.style.fontSize : 16;
}
