"use client";

import * as React from "react";
import type { AgentPresenceSelection } from "@/lib/canvas/canvas-context";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";

type MeasuredBox = {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

type AgentSelectionOverlayProps = {
  agentPresence: AgentPresenceSelection | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  viewport: { pan: { x: number; y: number }; zoom: number };
  items: CanvasItem[];
};

function escapeSelectorValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/(["\\[\].#:])/g, "\\$1");
}

function queryNodeElements(
  root: ParentNode,
  nodeId: string,
): Element[] {
  const escaped = escapeSelectorValue(nodeId);
  return Array.from(
    root.querySelectorAll(`[data-node-id="${escaped}"], [data-design-node-id="${escaped}"]`),
  );
}

/**
 * Draws the live agent highlight ring (#4B57DB dashed outline) + compact mono
 * badge over the item/node(s) the agent is pointing at via `select_on_canvas`.
 * Always `pointer-events: none` so it never blocks clicking or dragging.
 */
export function AgentSelectionOverlay({
  agentPresence,
  containerRef,
  viewport,
  items,
}: AgentSelectionOverlayProps) {
  const [boxes, setBoxes] = React.useState<MeasuredBox[]>([]);

  React.useLayoutEffect(() => {
    const containerEl = containerRef.current;
    if (!agentPresence || !containerEl) {
      setBoxes([]);
      return;
    }

    const measure = () => {
      const containerRect = containerEl.getBoundingClientRect();
      if (containerRect.width <= 0 || containerRect.height <= 0) {
        setBoxes([]);
        return;
      }

      const nodeIds =
        agentPresence.selectedNodeIds && agentPresence.selectedNodeIds.length > 0
          ? agentPresence.selectedNodeIds
          : agentPresence.selectedNodeId
            ? [agentPresence.selectedNodeId]
            : [];

      const itemIds =
        agentPresence.selectedItemIds && agentPresence.selectedItemIds.length > 0
          ? agentPresence.selectedItemIds
          : agentPresence.activeItemId
            ? [agentPresence.activeItemId]
            : [];

      const seenEls = new Set<Element>();
      const nextBoxes: MeasuredBox[] = [];

      const pushElement = (el: Element, key: string) => {
        if (seenEls.has(el)) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        seenEls.add(el);
        nextBoxes.push({
          key,
          left: rect.left - containerRect.left,
          top: rect.top - containerRect.top,
          width: rect.width,
          height: rect.height,
        });
      };

      if (nodeIds.length > 0) {
        const activeItemEl = agentPresence.activeItemId
          ? containerEl.querySelector(
              `[data-canvas-item-id="${escapeSelectorValue(agentPresence.activeItemId)}"]`,
            )
          : null;

        for (const nodeId of nodeIds) {
          let matches = activeItemEl ? queryNodeElements(activeItemEl, nodeId) : [];
          if (matches.length === 0 && activeItemEl && nodeId === agentPresence.activeItemId) {
            matches = [activeItemEl];
          }
          if (matches.length === 0) {
            matches = queryNodeElements(containerEl, nodeId);
          }
          matches.forEach((el, index) => pushElement(el, `node:${nodeId}:${index}`));
        }
      } else if (itemIds.length > 0) {
        for (const itemId of itemIds) {
          const itemEl = containerEl.querySelector(
            `[data-canvas-item-id="${escapeSelectorValue(itemId)}"]`,
          );
          if (itemEl) {
            pushElement(itemEl, `item:${itemId}`);
            continue;
          }
          // Fallback to canvas world coordinates when item is not queried by DOM attribute.
          const item = items.find((entry) => entry.id === itemId);
          if (item && item.width > 0 && item.height > 0) {
            nextBoxes.push({
              key: `item-coord:${itemId}`,
              left: item.x * viewport.zoom + viewport.pan.x,
              top: item.y * viewport.zoom + viewport.pan.y,
              width: item.width * viewport.zoom,
              height: item.height * viewport.zoom,
            });
          }
        }
      }

      setBoxes(nextBoxes);
    };

    measure();
    window.addEventListener("resize", measure);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(measure);
      resizeObserver.observe(containerEl);
    }

    return () => {
      window.removeEventListener("resize", measure);
      resizeObserver?.disconnect();
    };
  }, [agentPresence, containerRef, items, viewport.pan.x, viewport.pan.y, viewport.zoom]);

  if (!agentPresence || boxes.length === 0) return null;

  const badgeText = agentPresence.actorLabel?.trim() || "Agent";
  const first = boxes[0]!;
  const badgeTop = first.top >= 24 ? first.top - 22 : Math.max(4, first.top + 4);

  return (
    <div
      data-agent-selection-overlay="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: 39 }}
    >
      {boxes.map((box) => (
        <div
          key={box.key}
          aria-hidden="true"
          data-agent-selection="true"
          style={{
            position: "absolute",
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            border: "1.5px dashed #4B57DB",
            borderRadius: 2,
            pointerEvents: "none",
          }}
        />
      ))}
      <div
        role="status"
        aria-live="polite"
        data-agent-selection-label="true"
        style={{
          position: "absolute",
          left: Math.max(4, first.left),
          top: badgeTop,
          backgroundColor: "#4B57DB",
          color: "#FFFFFF",
          fontFamily: "'IBM Plex Mono', monospace",
          fontSize: 10,
          letterSpacing: "1px",
          textTransform: "uppercase",
          lineHeight: 1,
          padding: "4px 6px",
          borderRadius: 2,
          pointerEvents: "none",
          whiteSpace: "nowrap",
        }}
      >
        {badgeText}
      </div>
    </div>
  );
}
