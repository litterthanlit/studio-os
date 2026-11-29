"use client";

import * as React from "react";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { resolveSketchWorldRect } from "@/lib/canvas/sketch-path";

type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type AltSpacingOverlayProps = {
  source: CanvasItem;
  target: CanvasItem;
  items?: readonly CanvasItem[];
  zoom: number;
  worldRef: React.RefObject<HTMLDivElement | null>;
};

const GUIDE_COLOR = "#E11D48";
const EXTENSION_COLOR = "rgba(225, 29, 72, 0.55)";

function readSpacingBounds(
  item: CanvasItem,
  artboardBody: HTMLElement | null | undefined,
  allItems?: readonly CanvasItem[],
): Rect {
  if (item.kind === "sketch" && allItems) {
    const resolved = resolveSketchWorldRect(item, allItems);
    return { x: resolved.x, y: resolved.y, width: resolved.width, height: resolved.height };
  }
  if (!artboardBody) return item;
  // The artboard body is positioned relative to its item wrapper. Layout metrics stay in
  // canvas units during zoom transitions and exclude the header from the measurement.
  return {
    x: item.x + artboardBody.offsetLeft,
    y: item.y + artboardBody.offsetTop,
    width: artboardBody.offsetWidth,
    height: artboardBody.offsetHeight,
  };
}

/**
 * Figma-style red edge-to-edge distance guides rendered when holding Alt/Option
 * and hovering another canvas item relative to the primary selection.
 */
export function AltSpacingOverlay({
  source: sourceItem,
  target: targetItem,
  items,
  zoom,
  worldRef,
}: AltSpacingOverlayProps) {
  const [bounds, setBounds] = React.useState<{ source: Rect; target: Rect } | null>(null);

  React.useLayoutEffect(() => {
    const getArtboardBody = (item: CanvasItem) => item.kind === "artboard"
      ? worldRef.current?.querySelector<HTMLElement>(
          `[data-canvas-item-id="${CSS.escape(item.id)}"] > [data-canvas-artboard-body]`,
        )
      : null;
    const sourceBody = getArtboardBody(sourceItem);
    const targetBody = getArtboardBody(targetItem);
    const measure = () => setBounds({
      source: readSpacingBounds(sourceItem, sourceBody, items),
      target: readSpacingBounds(targetItem, targetBody, items),
    });
    measure();

    if (!sourceBody && !targetBody) return;
    const observer = new ResizeObserver(measure);
    for (const body of [sourceBody, targetBody]) {
      if (body) {
        observer.observe(body);
        if (body.parentElement) observer.observe(body.parentElement);
      }
    }
    return () => observer.disconnect();
  }, [sourceItem, targetItem, items, worldRef]);

  const { source, target } = bounds ?? {
    source: readSpacingBounds(sourceItem, null, items),
    target: readSpacingBounds(targetItem, null, items),
  };
  const invZoom = 1 / Math.max(zoom, 0.25);
  const tickLength = 6 * invZoom;
  const tickHalf = tickLength / 2;
  const lineHalf = invZoom / 2;

  const sL = source.x;
  const sR = source.x + source.width;
  const sT = source.y;
  const sB = source.y + source.height;

  const tL = target.x;
  const tR = target.x + target.width;
  const tT = target.y;
  const tB = target.y + target.height;

  const disjointH = sR <= tL || tR <= sL;
  const disjointV = sB <= tT || tB <= sT;

  const guides: React.ReactNode[] = [];

  const pushHorizontalGuide = (
    key: string,
    x1: number,
    x2: number,
    y: number,
    dist: number,
  ) => {
    const span = x2 - x1;
    if (dist < 1 || span <= 0) return;
    guides.push(
      <React.Fragment key={key}>
        <div
          style={{
            position: "absolute",
            left: x1,
            top: y - lineHalf,
            width: span,
            height: invZoom,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: x1 - lineHalf,
            top: y - tickHalf,
            width: invZoom,
            height: tickLength,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: x2 - lineHalf,
            top: y - tickHalf,
            width: invZoom,
            height: tickLength,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          className="whitespace-nowrap rounded-[3px] bg-[#E11D48] px-1 py-[2px] font-mono text-[10px] leading-none tabular-nums text-white"
          style={{
            position: "absolute",
            left: (x1 + x2) / 2,
            top: y,
            transformOrigin: "center center",
            transform: `translate(-50%, -50%) scale(${invZoom})`,
          }}
        >
          {Math.round(dist)}
        </div>
      </React.Fragment>,
    );
  };

  const pushVerticalGuide = (
    key: string,
    x: number,
    y1: number,
    y2: number,
    dist: number,
  ) => {
    const span = y2 - y1;
    if (dist < 1 || span <= 0) return;
    guides.push(
      <React.Fragment key={key}>
        <div
          style={{
            position: "absolute",
            left: x - lineHalf,
            top: y1,
            width: invZoom,
            height: span,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: x - tickHalf,
            top: y1 - lineHalf,
            width: tickLength,
            height: invZoom,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: x - tickHalf,
            top: y2 - lineHalf,
            width: tickLength,
            height: invZoom,
            backgroundColor: GUIDE_COLOR,
          }}
        />
        <div
          className="whitespace-nowrap rounded-[3px] bg-[#E11D48] px-1 py-[2px] font-mono text-[10px] leading-none tabular-nums text-white"
          style={{
            position: "absolute",
            left: x,
            top: (y1 + y2) / 2,
            transformOrigin: "center center",
            transform: `translate(-50%, -50%) scale(${invZoom})`,
          }}
        >
          {Math.round(dist)}
        </div>
      </React.Fragment>,
    );
  };

  if (disjointH) {
    const x1 = sR <= tL ? sR : tR;
    const x2 = sR <= tL ? tL : sL;
    const hDist = x2 - x1;
    const vOverlapTop = Math.max(sT, tT);
    const vOverlapBot = Math.min(sB, tB);
    const hasVOverlap = vOverlapTop < vOverlapBot;
    const lineY = hasVOverlap
      ? (vOverlapTop + vOverlapBot) / 2
      : sT + source.height / 2;

    if (hDist >= 1) {
      pushHorizontalGuide("h-disjoint", x1, x2, lineY, hDist);
      if (!hasVOverlap) {
        const targetEdgeX = sR <= tL ? tL : tR;
        const nearestTargetY = lineY < tT ? tT : tB;
        const extTop = Math.min(lineY, nearestTargetY);
        const extHeight = Math.abs(nearestTargetY - lineY);
        if (extHeight >= 1) {
          guides.push(
            <div
              key="v-ext"
              style={{
                position: "absolute",
                left: targetEdgeX - lineHalf,
                top: extTop,
                width: 0,
                height: extHeight,
                borderLeft: `${invZoom}px dashed ${EXTENSION_COLOR}`,
              }}
            />,
          );
        }
      }
    }
  }

  if (disjointV) {
    const y1 = sB <= tT ? sB : tB;
    const y2 = sB <= tT ? tT : sT;
    const vDist = y2 - y1;
    const hOverlapLeft = Math.max(sL, tL);
    const hOverlapRight = Math.min(sR, tR);
    const hasHOverlap = hOverlapLeft < hOverlapRight;
    const lineX = hasHOverlap
      ? (hOverlapLeft + hOverlapRight) / 2
      : sL + source.width / 2;

    if (vDist >= 1) {
      pushVerticalGuide("v-disjoint", lineX, y1, y2, vDist);
      if (!hasHOverlap) {
        const targetEdgeY = sB <= tT ? tT : tB;
        const nearestTargetX = lineX < tL ? tL : tR;
        const extLeft = Math.min(lineX, nearestTargetX);
        const extWidth = Math.abs(nearestTargetX - lineX);
        if (extWidth >= 1) {
          guides.push(
            <div
              key="h-ext"
              style={{
                position: "absolute",
                left: extLeft,
                top: targetEdgeY - lineHalf,
                width: extWidth,
                height: 0,
                borderTop: `${invZoom}px dashed ${EXTENSION_COLOR}`,
              }}
            />,
          );
        }
      }
    }
  }

  if (!disjointH && !disjointV) {
    const overlapMidY = (Math.max(sT, tT) + Math.min(sB, tB)) / 2;
    const overlapMidX = (Math.max(sL, tL) + Math.min(sR, tR)) / 2;

    const leftGap = Math.abs(sL - tL);
    const rightGap = Math.abs(sR - tR);
    const topGap = Math.abs(sT - tT);
    const bottomGap = Math.abs(sB - tB);

    if (leftGap >= 1) {
      pushHorizontalGuide("overlap-left", Math.min(sL, tL), Math.max(sL, tL), overlapMidY, leftGap);
    }
    if (rightGap >= 1) {
      pushHorizontalGuide("overlap-right", Math.min(sR, tR), Math.max(sR, tR), overlapMidY, rightGap);
    }
    if (topGap >= 1) {
      pushVerticalGuide("overlap-top", overlapMidX, Math.min(sT, tT), Math.max(sT, tT), topGap);
    }
    if (bottomGap >= 1) {
      pushVerticalGuide("overlap-bottom", overlapMidX, Math.min(sB, tB), Math.max(sB, tB), bottomGap);
    }
  }

  if (guides.length === 0) return null;

  return (
    <div
      data-alt-spacing-overlay="true"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        pointerEvents: "none",
        zIndex: 9998,
      }}
    >
      {guides}
    </div>
  );
}
