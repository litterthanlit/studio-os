"use client";

/**
 * SnapGuideLines — visual overlay for snap alignment guides.
 *
 * Renders thin magenta lines across the full container when snap guides
 * are active during drag operations. Framer-style visual language.
 */

import type { SnapGuide } from "@/app/canvas-v1/hooks/useSnapGuides";

// Inject snap flash keyframe animation once into the document head
if (typeof document !== "undefined" && !document.getElementById("snap-flash-css")) {
  const style = document.createElement("style");
  style.id = "snap-flash-css";
  style.textContent = `
    @keyframes snapFlash {
      0% { opacity: 1; }
      100% { opacity: 0.7; }
    }
  `;
  document.head.appendChild(style);
}

type SnapGuideLinesProps = {
  guides: SnapGuide[];
  containerWidth: number;
  containerHeight: number;
  zoom?: number;
};

export function SnapGuideLines({ guides, containerWidth, containerHeight, zoom = 1 }: SnapGuideLinesProps) {
  if (guides.length === 0) return null;

  const stroke = 1 / Math.max(zoom, 0.25);

  return (
    <>
      {guides.map((guide, i) => {
        if (guide.axis === "x") {
          // Vertical line at guide.position
          return (
            <div
              key={`snap-x-${i}`}
              style={{
                position: "absolute",
                left: Math.max(0, Math.min(containerWidth, Math.round(guide.position))),
                top: 0,
                width: stroke,
                height: containerHeight,
                background: "rgba(244, 63, 94, 0.85)",
                pointerEvents: "none",
                zIndex: 9999,
              }}
            />
          );
        }
        // Horizontal line at guide.position
        return (
          <div
            key={`snap-y-${i}`}
            style={{
              position: "absolute",
              top: Math.max(0, Math.min(containerHeight, Math.round(guide.position))),
              left: 0,
              height: stroke,
              width: containerWidth,
              background: "rgba(244, 63, 94, 0.85)",
              pointerEvents: "none",
              zIndex: 9999,
            }}
          />
        );
      })}
    </>
  );
}
