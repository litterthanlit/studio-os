import type { Breakpoint } from "./compose";
import type { DesignNode } from "./design-node";

/**
 * The breakpoint an artboard shows and edits: a mobile artboard is always mobile; a desktop
 * artboard follows the editor's breakpoint toggle. The canvas, the inspector and style edits all
 * use this, so what is shown is what an edit changes.
 */
export function artboardBreakpoint(item: { breakpoint?: string } | null | undefined, editorBreakpoint: Breakpoint | undefined): Breakpoint {
  return item?.breakpoint === "mobile" ? "mobile" : (editorBreakpoint ?? "desktop");
}

/**
 * The tree as it renders at `breakpoint`: each node's `responsiveOverrides[breakpoint]` merged
 * over its style (what export HTML does with a media query). Subtrees without overrides are
 * returned as-is, so memoized renders stay stable.
 */
export function resolveBreakpointTree(tree: DesignNode, breakpoint: Breakpoint): DesignNode {
  if (breakpoint === "desktop") return tree;
  const resolve = (node: DesignNode): DesignNode => {
    const overrides = node.responsiveOverrides?.[breakpoint];
    const children = node.children?.map(resolve);
    const childrenChanged = Boolean(children && children.some((child, index) => child !== node.children![index]));
    if (!overrides && !childrenChanged) return node;
    return {
      ...node,
      ...(overrides ? { style: { ...node.style, ...overrides } } : {}),
      ...(childrenChanged ? { children } : {}),
    };
  };
  return resolve(tree);
}
