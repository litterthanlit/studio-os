import { artboardDisplayDimensions } from "@/lib/canvas/responsive-tree";
import { resolveSketchWorldRect } from "@/lib/canvas/sketch-path";
import type { Breakpoint, CanvasItem } from "@/lib/canvas/unified-canvas-state";

// ── Visible canvas rect ─────────────────────────────────────────────
// The canvas surface is full-bleed under floating chrome (top pills, bottom
// tool dock, left/right islands). Fit and zoom math target the uncovered
// rect. The islands are measured from the DOM so hidden panels and the
// <=920px collapse (left panel 40px, inspector display:none) are handled.
const CHROME_GAP = 12;
const TOP_CHROME_INSET = 56; // MiniRail: top-3 (12px) + h-11 (44px)
const BOTTOM_CHROME_INSET = 56; // EditorTransportBar: bottom-3 (12px) + h-11 (44px)

export type VisibleCanvasRect = { x: number; y: number; width: number; height: number };

export function getVisibleCanvasRect(container: HTMLElement): VisibleCanvasRect {
  const viewW = container.clientWidth;
  const viewH = container.clientHeight;
  const containerRect = container.getBoundingClientRect();
  const shell = container.parentElement;

  let left = 0;
  let right = viewW;
  const leftPanel = shell?.querySelector<HTMLElement>(":scope > .editor-left-panel");
  if (leftPanel) {
    const r = leftPanel.getBoundingClientRect();
    if (r.width > 0) left = Math.max(left, r.right - containerRect.left + CHROME_GAP);
  }
  const inspector = shell?.querySelector<HTMLElement>(
    ":scope > .editor-inspector, :scope > .editor-claude-panel",
  );
  if (inspector) {
    const r = inspector.getBoundingClientRect();
    if (r.width > 0) right = Math.min(right, r.left - containerRect.left - CHROME_GAP);
  }

  const top = TOP_CHROME_INSET + CHROME_GAP;
  const bottom = viewH - BOTTOM_CHROME_INSET - CHROME_GAP;

  // Degenerate viewport (tiny window): fall back to the whole surface.
  if (right - left < 120 || bottom - top < 120) {
    return { x: 0, y: 0, width: viewW, height: viewH };
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function getItemWorldRect(
  item: CanvasItem,
  allItems: readonly CanvasItem[],
  activeBreakpoint?: Breakpoint,
): { x: number; y: number; width: number; height: number } {
  if (item.kind === "sketch") {
    const resolved = resolveSketchWorldRect(item, allItems);
    return { x: resolved.x, y: resolved.y, width: resolved.width, height: resolved.height };
  }
  if (item.kind === "artboard") {
    const dims = artboardDisplayDimensions(item, activeBreakpoint);
    return { x: item.x, y: item.y, width: dims.width, height: dims.height };
  }
  return { x: item.x, y: item.y, width: item.width, height: item.height };
}
