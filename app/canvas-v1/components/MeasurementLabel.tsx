"use client";

import * as React from "react";

export type MeasurementLabelProps = {
  value: number;
  x: number; // screen coordinates (clientX)
  y: number; // screen coordinates (clientY)
  visible: boolean;
  label?: string; // optional prefix like "Gap" or "Padding"
};

export function MeasurementLabel({ value, x, y, visible, label }: MeasurementLabelProps) {
  if (!visible) return null;
  
  const displayValue = Math.round(value);
  const text = label ? `${label}: ${displayValue}px` : `${displayValue}px`;
  
  // Offset from pointer based on available space
  // Add 12px offset so label doesn't obscure the cursor/handle
  const offsetX = 12;
  const offsetY = -28; // above the cursor

  return (
    <div
      className="pointer-events-none fixed z-[10000] whitespace-nowrap rounded-[3px] bg-[#4B57DB] font-mono text-[10px] font-medium tabular-nums leading-none text-white select-none"
      style={{
        left: x + offsetX,
        top: y + offsetY,
        padding: "2px 6px",
        boxShadow: "var(--pill-shadow, 0 2px 8px rgba(0, 0, 0, 0.18))",
        opacity: visible ? 1 : 0,
        transition: "opacity 150ms ease-out",
      }}
    >
      {text}
    </div>
  );
}
