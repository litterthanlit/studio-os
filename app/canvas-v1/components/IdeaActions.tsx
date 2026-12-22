"use client";

import * as React from "react";
import type { BrainstormOption, AgentDirection } from "@/lib/canvas/unified-canvas-state";
import { useCanvasDispatch } from "@/lib/canvas/canvas-store";
import { getVisibleCanvasRect } from "../canvas-rects";
import { hasKeyboardFocus } from "../hooks/canvas-keyboard-scope";
import { BrainstormOptionBadge } from "./BrainstormOptionBadge";

/** Screen height of the idea's name, which stays visible under the bar. */
const NAME_ROOM = 34;

type IdeaActionsProps = {
  containerRef: React.RefObject<HTMLDivElement | null>;
  viewport: { pan: { x: number; y: number }; zoom: number };
  itemId: string;
  rect: { x: number; y: number; width: number; height: number };
  direction: AgentDirection;
  option: BrainstormOption;
  optionMessageId: string;
  isPicked: boolean;
  onMoreLikeThis: () => void;
  onOpenThread: () => void;
  onSketchOver: (itemId: string, directionId: string) => void;
};

/**
 * The action bar for the selected idea. It sits above the design's name and stays on screen
 * while any part of the design is visible.
 */
export function IdeaActions({ containerRef, viewport, itemId, rect, ...badge }: IdeaActionsProps) {
  const dispatch = useCanvasDispatch();
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const { pan, zoom } = viewport;

  React.useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const container = containerRef.current;
    const bar = anchor?.firstElementChild as HTMLElement | null | undefined;
    if (!anchor || !container || !bar) return;
    const view = getVisibleCanvasRect(container);
    const left = rect.x * zoom + pan.x;
    const right = left + rect.width * zoom;
    const top = rect.y * zoom + pan.y;
    // A long page is drawn past its stored height.
    const drawn = container.querySelector<HTMLElement>(`[data-canvas-item-id="${CSS.escape(itemId)}"]`);
    const bottom = top + Math.max(rect.height, drawn?.offsetHeight ?? 0) * zoom;
    const x = Math.max(Math.min(left, view.x + view.width - bar.offsetWidth), Math.min(view.x, right - bar.offsetWidth));
    const y = Math.max(top - NAME_ROOM, Math.min(view.y + bar.offsetHeight, bottom));
    anchor.style.transform = `translate(${(x - pan.x) / zoom}px, ${(y - pan.y) / zoom}px)`;
  });

  // Opened from the keyboard, the bar takes focus and hands it back to the idea's name.
  React.useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const name = document.activeElement;
    if (!(name instanceof HTMLElement) || !name.matches("[data-idea-name]") || !hasKeyboardFocus(name)) return;
    anchor?.querySelector("button")?.focus();
    return () => {
      if (anchor?.contains(document.activeElement)) name.focus();
    };
  }, []);

  return (
    <div
      ref={anchorRef}
      className="absolute left-0 top-0"
      style={{ zIndex: 999998 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") dispatch({ type: "DESELECT_ALL" });
      }}
    >
      <BrainstormOptionBadge itemId={itemId} offsetY={0} {...badge} />
    </div>
  );
}
