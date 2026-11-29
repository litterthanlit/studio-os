"use client";

import * as React from "react";
import type { GapRect } from "@/app/canvas-v1/lib/layout-handle-math";

export type GapHandleProps = {
  gapRect: GapRect;
  currentValue: number;
  direction: "row" | "column";
  zoom: number;
  isHovered: boolean;
  isDragging: boolean;
  dragValue?: number; // live value during drag
  onHover: (hovered: boolean) => void;
  onDragStart: (pointerEvent: React.PointerEvent) => void;
  onDragMove: (e: React.PointerEvent) => void;
  onDragEnd: (e: React.PointerEvent) => void;
};

export function GapHandle({
  gapRect,
  direction,
  isHovered,
  isDragging,
  onHover,
  onDragStart,
  onDragMove,
  onDragEnd,
}: GapHandleProps) {
  // Visual dot/pill sizing by interaction state
  const size = isDragging ? 8 : isHovered ? 6 : 4;
  const opacity = isDragging ? 1 : isHovered ? 1 : 0.35;
  const color = isHovered || isDragging ? "#4B57DB" : "#A0A0A0";

  // Compact centered hit target inside the gap so adjacent children remain freely clickable
  const hitWidth =
    direction === "row" ? Math.max(16, Math.min(gapRect.width, 24)) : 18;
  const hitHeight =
    direction === "column" ? Math.max(16, Math.min(gapRect.height, 24)) : 18;

  return (
    <>
      {/* Outer gap indicator strip — visual highlight only, never intercepts clicks */}
      {(isHovered || isDragging) && (
        <div
          style={{
            position: "absolute",
            left: gapRect.x,
            top: gapRect.y,
            width: gapRect.width,
            height: gapRect.height,
            backgroundColor: "rgba(75, 87, 219, 0.12)",
            pointerEvents: "none",
            zIndex: 19,
          }}
        />
      )}

      {/* Compact centered hit target */}
      <div
        data-gap-handle={gapRect.index}
        style={{
          position: "absolute",
          left: gapRect.centerX - hitWidth / 2,
          top: gapRect.centerY - hitHeight / 2,
          width: hitWidth,
          height: hitHeight,
          cursor: direction === "row" ? "ew-resize" : "ns-resize",
          zIndex: 20,
          pointerEvents: "auto",
        }}
        onMouseEnter={() => onHover(true)}
        onMouseLeave={() => onHover(false)}
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
      />

      {/* Visual handle dot */}
      <div
        style={{
          position: "absolute",
          left: gapRect.centerX - size / 2,
          top: gapRect.centerY - size / 2,
          width: size,
          height: size,
          borderRadius: "50%",
          backgroundColor: color,
          opacity,
          pointerEvents: "none",
          zIndex: 21,
          transition: isDragging ? undefined : "all 150ms ease-out",
          transform: isHovered ? "scale(1.2)" : undefined,
        }}
      />
    </>
  );
}
