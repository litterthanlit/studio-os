"use client";

import * as React from "react";

/** Edits, fonts and breakpoint changes can resize a page independently of the
 * stored viewport. Match the raster export's unzoomed box without saving it. */
export function ArtboardDimensions({
  itemId,
  bodyRef,
  width,
  height,
}: {
  itemId?: string;
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  width: number;
  height: number;
}) {
  const [size, setSize] = React.useState<{ id: string; label: string } | null>(null);
  React.useLayoutEffect(() => {
    if (!itemId || typeof ResizeObserver === "undefined") return;
    const body = bodyRef?.current ?? document.querySelector<HTMLElement>(
      `[data-canvas-item-id="${CSS.escape(itemId)}"] > [data-canvas-artboard-body]`,
    );
    if (!body) return;
    const observer = new ResizeObserver(() => {
      if (body.offsetWidth && body.offsetHeight) {
        setSize({ id: itemId, label: `${body.offsetWidth} × ${body.offsetHeight}` });
      }
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [bodyRef, itemId]);

  return size && size.id === itemId ? size.label : `${Math.round(width)} × ${Math.round(height)}`;
}
