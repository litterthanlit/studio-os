"use client";

import * as React from "react";

type SelectionOutlineOverlayProps = {
  color: string;
  zoom?: number;
  strokeWidth?: number;
  /** Outward offset in screen px (negative insets inside overflow-hidden containers). */
  offsetPx?: number;
  strokeDasharray?: string;
  className?: string;
};

/**
 * Zoom-independent hairline selection outline rendered with SVG
 * `vectorEffect="non-scaling-stroke"` so zoomed canvases never trigger
 * Chromium's subpixel CSS outline clamping (>= 1px pre-scale).
 */
export function SelectionOutlineOverlay({
  color,
  zoom = 1,
  strokeWidth = 1,
  offsetPx = 0,
  strokeDasharray,
  className,
}: SelectionOutlineOverlayProps) {
  const invZoom = 1 / Math.max(zoom, 0.1);
  const expand = offsetPx * invZoom;

  return (
    <svg
      aria-hidden="true"
      data-selection-outline="true"
      className={
        className
          ? `pointer-events-none absolute overflow-visible ${className}`
          : "pointer-events-none absolute overflow-visible"
      }
      style={{
        top: -expand,
        left: -expand,
        width: expand !== 0 ? `calc(100% + ${expand * 2}px)` : "100%",
        height: expand !== 0 ? `calc(100% + ${expand * 2}px)` : "100%",
        zIndex: 20,
      }}
    >
      <rect
        x="0"
        y="0"
        width="100%"
        height="100%"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeDasharray={strokeDasharray}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
