"use client";

import * as React from "react";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import { canvasItemToDesignNode, getNodeTree } from "@/lib/canvas/canvas-item-conversion";

type CanvasInspectOverlayProps = {
  containerRef: React.RefObject<HTMLDivElement | null>;
  items: CanvasItem[];
  zoom: number;
};

type HoverSpec = {
  left: number;
  top: number;
  width: number;
  height: number;
  widthCanvas: number;
  heightCanvas: number;
  label: string;
  detail: string | null;
};

function rgbToHex(rgb: string): string | null {
  const m = rgb.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) === 0) return null;
  const toHex = (n: string) => Number(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
}

function resolveHoveredLabel(
  items: CanvasItem[],
  itemId: string | null,
  nodeId: string | null,
  nodeType: string | null,
): string {
  if (!itemId) return nodeType || "Element";
  const item = items.find((i) => i.id === itemId);
  if (!item) return nodeType || "Element";

  if (nodeId) {
    if (item.kind === "frame" || item.kind === "text") {
      const tree = canvasItemToDesignNode(item);
      const found = findDesignNodeById(tree, nodeId);
      if (found?.name) return found.name;
    } else if (item.kind === "artboard") {
      const tree = getNodeTree(item);
      if (tree) {
        const found = findDesignNodeById(tree, nodeId);
        if (found?.name) return found.name;
      }
    }
  }

  if ("name" in item && typeof item.name === "string" && item.name.trim()) {
    return item.name;
  }
  if (item.kind === "note") return item.variant === "comment" ? "Comment" : "Note";
  if (item.kind === "reference") return item.title || "Reference";
  return nodeType || item.kind;
}

/**
 * Inspect / Dev Mode hover overlay: highlights any hovered canvas item or nested DesignNode
 * and displays live pixel dimensions + key style tokens (`#4B57DB` hardware pill).
 */
export function CanvasInspectOverlay({ containerRef, items, zoom }: CanvasInspectOverlayProps) {
  const [hoverSpec, setHoverSpec] = React.useState<HoverSpec | null>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onPointerMove = (e: PointerEvent) => {
      const target = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (!target || !container.contains(target)) {
        setHoverSpec(null);
        return;
      }

      // Ignore floating chrome pills/panels if overlapping
      if (target.closest('[role="toolbar"], header, aside, [role="dialog"]')) {
        setHoverSpec(null);
        return;
      }

      const nodeEl = target.closest<HTMLElement>("[data-node-id]");
      const itemEl = target.closest<HTMLElement>("[data-canvas-item-id]");
      const targetEl = nodeEl ?? itemEl;
      if (!targetEl) {
        setHoverSpec(null);
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const rect = targetEl.getBoundingClientRect();
      if (rect.width < 1 && rect.height < 1) {
        setHoverSpec(null);
        return;
      }

      const itemId = itemEl?.getAttribute("data-canvas-item-id") ?? null;
      const nodeId = nodeEl?.getAttribute("data-node-id") ?? null;
      const nodeType = nodeEl?.getAttribute("data-node-type") ?? null;

      const label = resolveHoveredLabel(items, itemId, nodeId, nodeType);
      const computed = window.getComputedStyle(targetEl);
      const bgHex = rgbToHex(computed.backgroundColor);
      const fontSize = computed.fontSize && nodeType === "text" ? `${Math.round(parseFloat(computed.fontSize))}px` : null;
      const detail = fontSize ?? bgHex ?? null;

      const safeZoom = Math.max(zoom, 0.1);
      setHoverSpec({
        left: rect.left - containerRect.left,
        top: rect.top - containerRect.top,
        width: rect.width,
        height: rect.height,
        widthCanvas: Math.round(rect.width / safeZoom),
        heightCanvas: Math.round(rect.height / safeZoom),
        label,
        detail,
      });
    };

    const onLeave = () => setHoverSpec(null);

    window.addEventListener("pointermove", onPointerMove, true);
    container.addEventListener("pointerleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onPointerMove, true);
      container.removeEventListener("pointerleave", onLeave);
    };
  }, [containerRef, items, zoom]);

  if (!hoverSpec) return null;

  const badgeTop = hoverSpec.top > 28 ? hoverSpec.top - 24 : hoverSpec.top + hoverSpec.height + 6;

  return (
    <div
      data-inspect-overlay="true"
      className="pointer-events-none absolute inset-0 z-[17] overflow-hidden"
    >
      <div
        className="absolute border border-dashed border-[#4B57DB] bg-[#4B57DB]/[0.06]"
        style={{
          left: hoverSpec.left,
          top: hoverSpec.top,
          width: hoverSpec.width,
          height: hoverSpec.height,
        }}
      />
      <div
        className="absolute flex items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-white/15 bg-[#24242A] px-2 py-1 font-mono text-[10.5px] leading-none tabular-nums text-white shadow-[0_6px_16px_rgba(0,0,0,0.45)]"
        style={{
          left: Math.max(8, hoverSpec.left),
          top: badgeTop,
        }}
      >
        <span className="font-sans font-medium text-[#ACB5FF]">{hoverSpec.label}</span>
        <span>
          {hoverSpec.widthCanvas} × {hoverSpec.heightCanvas}
        </span>
        {hoverSpec.detail && <span className="text-white/70">{hoverSpec.detail}</span>}
      </div>
    </div>
  );
}
