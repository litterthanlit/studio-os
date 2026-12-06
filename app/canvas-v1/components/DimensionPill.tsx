"use client";

import * as React from "react";

export type DimensionPillProps = {
  width: number;
  height: number;
  zoom?: number;
  offsetPx?: number;
};

/**
 * Figma-style live W x H pill anchored centered below a drawing or resizing rect.
 */
export function DimensionPill({
  width,
  height,
  zoom = 1,
  offsetPx = 6,
}: DimensionPillProps) {
  const invZoom = 1 / Math.max(zoom ?? 1, 0.25);

  return (
    <div
      data-dimension-pill="true"
      className="pointer-events-none select-none whitespace-nowrap rounded-[2px] bg-[#4B57DB] px-1.5 py-[3px] font-mono text-[10px] font-medium leading-none tabular-nums text-[#FFFFFF]"
      style={{
        position: "absolute",
        left: "50%",
        top: "100%",
        transformOrigin: "top center",
        transform: `translate(-50%, ${(offsetPx ?? 6) * invZoom}px) scale(${invZoom})`,
        zIndex: 9999,
      }}
    >
      {Math.round(width)} × {Math.round(height)}
    </div>
  );
}
