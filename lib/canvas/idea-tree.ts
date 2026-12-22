import { resolveBrainstormOptionRef } from "./agent-direction";
import type { AgentDirection, CanvasItem } from "./unified-canvas-state";

type Box = { x: number; y: number; width: number; height: number };

export const IDEA_COLUMN_GAP = 72;
/** Leaves room for the connecting lines and the names above the next row. */
export const IDEA_ROW_GAP = 360;

/** Drawings and notes sit on top of designs, so they never block a row. */
function blocksRow(item: CanvasItem): boolean {
  return item.kind !== "sketch" && item.kind !== "note";
}

/** Move a row down until nothing is in its way. */
export function freeRowTop(boxes: readonly Box[], row: Box): number {
  let y = row.y;
  for (;;) {
    const blocking = boxes.filter(
      (box) =>
        box.x < row.x + row.width &&
        box.x + box.width > row.x &&
        box.y < y + row.height &&
        box.y + box.height + IDEA_ROW_GAP > y,
    );
    if (blocking.length === 0) return y;
    y = Math.max(...blocking.map((box) => box.y + box.height)) + IDEA_ROW_GAP;
  }
}

/** Centre a row of ideas under the design it grows from. */
export function placeRowUnder(
  parent: Box,
  row: { width: number; height: number },
  items: readonly CanvasItem[],
  startY = Number.NEGATIVE_INFINITY,
): { x: number; y: number } {
  const x = Math.round(parent.x + (parent.width - row.width) / 2);
  const y = freeRowTop(items.filter(blocksRow), {
    x,
    y: Math.max(parent.y + parent.height + IDEA_ROW_GAP, startY),
    ...row,
  });
  return { x, y: Math.round(y) };
}

/**
 * A long page is drawn past its stored height, and only the browser knows where it ends.
 * Measure that when asking, so the agent's next row lands clear of it.
 */
export function measureNextRowY(items: readonly CanvasItem[], parentItemId: string): number | undefined {
  const drawn = items.map((item) => {
    const body = document.querySelector<HTMLElement>(
      `[data-canvas-item-id="${CSS.escape(item.id)}"] > [data-canvas-artboard-body]`,
    );
    return body ? { ...item, height: Math.max(item.height, body.offsetHeight) } : item;
  });
  const parent = drawn.find((item) => item.id === parentItemId);
  if (!parent) return undefined;
  const width = parent.width * 3 + IDEA_COLUMN_GAP * 2;
  return placeRowUnder(parent, { width, height: parent.height }, drawn).y;
}

export type IdeaLink = { from: CanvasItem; to: CanvasItem };

/**
 * Which design each idea grew from: the idea it varies, or the screen the thread started on.
 * Lines run downwards, so an idea that sits beside or above its parent has none.
 */
export function getIdeaLinks(
  directions: readonly AgentDirection[] | undefined,
  items: readonly CanvasItem[],
): IdeaLink[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const links: IdeaLink[] = [];
  for (const direction of directions ?? []) {
    if (direction.status === "dismissed") continue;
    for (const message of direction.messages ?? []) {
      if (!message.options) continue;
      const parentId = message.basedOn
        ? resolveBrainstormOptionRef(direction, message.basedOn)?.option.artifactItemId
        : direction.targetItemId;
      const from = parentId ? byId.get(parentId) : undefined;
      if (!from) continue;
      for (const option of message.options) {
        const to = option.artifactItemId ? byId.get(option.artifactItemId) : undefined;
        if (to && to.id !== from.id && to.y >= from.y + from.height) links.push({ from, to });
      }
    }
  }
  return links;
}
