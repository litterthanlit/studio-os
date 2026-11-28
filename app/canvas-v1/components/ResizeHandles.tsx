"use client";

import * as React from "react";
import type { HandlePosition } from "../hooks/useResize";

type ResizeHandlesProps = {
  width: number;
  height: number;
  zoom?: number;
  onHandlePointerDown: (e: React.PointerEvent, handle: HandlePosition) => void;
};

const CORNER_SIZE = 7;
const CORNER_HIT_SIZE = 16;
const EDGE_HIT_THICKNESS = 8;

const CORNER_HANDLES: Array<{
  position: Extract<HandlePosition, "top-left" | "top-right" | "bottom-right" | "bottom-left">;
  cursor: string;
}> = [
  { position: "top-left", cursor: "nwse-resize" },
  { position: "top-right", cursor: "nesw-resize" },
  { position: "bottom-right", cursor: "nwse-resize" },
  { position: "bottom-left", cursor: "nesw-resize" },
];

const EDGE_HANDLES: Array<{
  position: Extract<HandlePosition, "top" | "right" | "bottom" | "left">;
  cursor: string;
}> = [
  { position: "top", cursor: "ns-resize" },
  { position: "right", cursor: "ew-resize" },
  { position: "bottom", cursor: "ns-resize" },
  { position: "left", cursor: "ew-resize" },
];

/**
 * 8 resize handles (4 counter-scaled Figma-style corner squares + 4 invisible edge hit strips)
 * rendered around a selected item, positioned absolutely relative to the item's bounding box.
 */
export function ResizeHandles({
  width,
  height,
  zoom = 1,
  onHandlePointerDown,
}: ResizeHandlesProps) {
  const invZoom = 1 / Math.max(zoom, 0.25);
  const cornerHitSize = CORNER_HIT_SIZE * invZoom;
  const cornerHitHalf = cornerHitSize / 2;
  const cornerVisualSize = CORNER_SIZE * invZoom;
  const edgeThickness = EDGE_HIT_THICKNESS * invZoom;
  const edgeHalf = edgeThickness / 2;
  const edgeInsetH = Math.min(cornerHitHalf, width / 4);
  const edgeInsetV = Math.min(cornerHitHalf, height / 4);

  const getCornerHitBox = (
    position: (typeof CORNER_HANDLES)[number]["position"],
  ): React.CSSProperties => {
    switch (position) {
      case "top-left":
        return { top: -cornerHitHalf, left: -cornerHitHalf };
      case "top-right":
        return { top: -cornerHitHalf, left: width - cornerHitHalf };
      case "bottom-right":
        return { top: height - cornerHitHalf, left: width - cornerHitHalf };
      case "bottom-left":
        return { top: height - cornerHitHalf, left: -cornerHitHalf };
    }
  };

  const getEdgeStripBox = (
    position: (typeof EDGE_HANDLES)[number]["position"],
  ): React.CSSProperties => {
    switch (position) {
      case "top":
        return {
          top: -edgeHalf,
          left: edgeInsetH,
          width: Math.max(0, width - edgeInsetH * 2),
          height: edgeThickness,
        };
      case "bottom":
        return {
          top: height - edgeHalf,
          left: edgeInsetH,
          width: Math.max(0, width - edgeInsetH * 2),
          height: edgeThickness,
        };
      case "left":
        return {
          top: edgeInsetV,
          left: -edgeHalf,
          width: edgeThickness,
          height: Math.max(0, height - edgeInsetV * 2),
        };
      case "right":
        return {
          top: edgeInsetV,
          left: width - edgeHalf,
          width: edgeThickness,
          height: Math.max(0, height - edgeInsetV * 2),
        };
    }
  };

  return (
    <>
      {CORNER_HANDLES.map(({ position, cursor }) => (
        <div
          key={position}
          data-resize-handle={position}
          className="group/handle"
          style={{
            position: "absolute",
            width: cornerHitSize,
            height: cornerHitSize,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "transparent",
            cursor,
            zIndex: 11,
            ...getCornerHitBox(position),
          }}
          onPointerDown={(e) => onHandlePointerDown(e, position)}
          onMouseEnter={(e) => {
            const square = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
            if (!square) return;
            square.style.backgroundColor = "#EDF1FE";
            square.style.transform = "scale(1.12)";
          }}
          onMouseLeave={(e) => {
            const square = (e.currentTarget as HTMLElement).firstElementChild as HTMLElement | null;
            if (!square) return;
            square.style.backgroundColor = "#FFFFFF";
            square.style.transform = "scale(1)";
          }}
        >
          <div
            style={{
              width: cornerVisualSize,
              height: cornerVisualSize,
              borderRadius: 1 * invZoom,
              border: `${invZoom}px solid #4B57DB`,
              backgroundColor: "#FFFFFF",
              boxSizing: "border-box",
              pointerEvents: "none",
              transition: "transform 100ms ease, background-color 100ms ease",
            }}
          />
        </div>
      ))}
      {EDGE_HANDLES.map(({ position, cursor }) => (
        <div
          key={position}
          data-resize-handle={position}
          style={{
            position: "absolute",
            backgroundColor: "transparent",
            cursor,
            zIndex: 10,
            ...getEdgeStripBox(position),
          }}
          onPointerDown={(e) => onHandlePointerDown(e, position)}
        />
      ))}
    </>
  );
}
