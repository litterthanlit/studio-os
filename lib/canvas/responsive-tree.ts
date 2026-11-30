import { BREAKPOINT_WIDTHS, type Breakpoint } from "./compose";
import { resolveEffectiveStyle } from "./breakpoint-override";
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
 * Rendered canvas dimensions for an artboard at the editor's active breakpoint.
 * Matches `CanvasArtboard` so hit-testing, focus framing, and inspector readouts agree.
 */
export function artboardDisplayDimensions(
  item: { breakpoint?: string; width: number; height: number },
  editorBreakpoint: Breakpoint | undefined,
): { width: number; height: number } {
  const activeBreakpoint = artboardBreakpoint(item, editorBreakpoint);
  const width =
    (item.breakpoint ?? "desktop") === activeBreakpoint &&
    item.width > 0 &&
    (activeBreakpoint === "desktop" || item.width !== BREAKPOINT_WIDTHS.desktop)
      ? Math.round(item.width)
      : BREAKPOINT_WIDTHS[activeBreakpoint];
  const height = Math.round(item.height || (activeBreakpoint === "mobile" ? 812 : 900));
  return { width, height };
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
    const hasHidden = node.hidden !== undefined;
    const resolvedHidden = hasHidden
      ? {
          desktop: Boolean(node.hidden?.[breakpoint]),
          mobile: Boolean(node.hidden?.[breakpoint]),
        }
      : undefined;
    const hiddenChanged =
      hasHidden &&
      (Boolean(node.hidden?.desktop) !== resolvedHidden!.desktop ||
        Boolean(node.hidden?.mobile) !== resolvedHidden!.mobile);
    const children = node.children?.map(resolve);
    const childrenChanged = Boolean(children && children.some((child, index) => child !== node.children![index]));
    if (!overrides && !hiddenChanged && !childrenChanged) return node;
    return {
      ...node,
      ...(overrides ? { style: resolveEffectiveStyle(node, breakpoint) } : {}),
      ...(hiddenChanged ? { hidden: resolvedHidden } : {}),
      ...(childrenChanged ? { children } : {}),
    };
  };
  return resolve(tree);
}
