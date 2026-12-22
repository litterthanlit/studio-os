"use client";

import * as React from "react";
import { getIdeaLinks, IDEA_ROW_GAP } from "@/lib/canvas/idea-tree";
import type { AgentDirection, Breakpoint, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { getItemWorldRect } from "../canvas-rects";

type IdeaLinksProps = {
  directions: readonly AgentDirection[] | undefined;
  items: readonly CanvasItem[];
  activeBreakpoint?: Breakpoint;
  zoom: number;
};

/** Lines from each design down to the ideas that grew from it. Sits behind every item. */
export const IdeaLinks = React.memo(function IdeaLinks({
  directions,
  items,
  activeBreakpoint,
  zoom,
}: IdeaLinksProps) {
  const links = React.useMemo(() => getIdeaLinks(directions, items), [directions, items]);
  if (links.length === 0) return null;

  // Stop short of the name above each idea.
  const labelRoom = 34 / zoom;
  return (
    <svg
      data-idea-links="true"
      aria-hidden="true"
      width={1}
      height={1}
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      style={{ zIndex: 0 }}
    >
      {links.map(({ from, to }) => {
        const parent = getItemWorldRect(from, items, activeBreakpoint);
        const child = getItemWorldRect(to, items, activeBreakpoint);
        const x1 = parent.x + parent.width / 2;
        const y1 = parent.y + parent.height;
        const x2 = child.x + child.width / 2;
        const y2 = child.y - labelRoom;
        // A long page is drawn past its stored height. Going straight down first keeps the
        // curve in the open space above the row instead of hidden behind the page.
        const bend = Math.max(y1, child.y - IDEA_ROW_GAP);
        const middle = (bend + y2) / 2;
        return (
          <path
            key={`${from.id}:${to.id}`}
            d={`M ${x1} ${y1} V ${bend} C ${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`}
            fill="none"
            stroke="var(--ed-icon)"
            strokeWidth={1.25 / zoom}
            strokeLinecap="round"
          />
        );
      })}
    </svg>
  );
});
