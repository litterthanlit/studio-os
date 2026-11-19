import type { DesignNode } from "@/lib/canvas/design-node";

export type FlatNode = {
  id: string;
  parentId: string | null;
  /** The node without `children`. */
  fields: Record<string, unknown>;
  childIds: string[];
  /** Whether the node had a `children` array at all, so `[]` and "no key" both survive a round trip. */
  hasChildrenKey: boolean;
};

export type NodeMap = { rootId: string; nodes: Map<string, FlatNode> };

/** Flatten a tree into a map keyed by node id. Returns null when two nodes share an id. */
export function flattenTree(root: DesignNode): NodeMap | null {
  const nodes = new Map<string, FlatNode>();
  let duplicate = false;
  const visit = (node: DesignNode, parentId: string | null) => {
    if (nodes.has(node.id)) {
      duplicate = true;
      return;
    }
    const { children, ...fields } = node;
    nodes.set(node.id, {
      id: node.id,
      parentId,
      fields: fields as Record<string, unknown>,
      childIds: (children ?? []).map((child) => child.id),
      hasChildrenKey: Array.isArray(children),
    });
    for (const child of children ?? []) visit(child, node.id);
  };
  visit(root, null);
  return duplicate ? null : { rootId: root.id, nodes };
}
