import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";
import { getCanvasNode } from "@/lib/agent/canvas-agent-ops";

export type PresenceSelection = {
  activeItemId: string | null;
  itemIds: string[];
  nodeIds: string[];
};

export type PresenceRow = {
  actorKey: string;
  actorKind: "designer" | "agent";
  selection?: PresenceSelection;
  note?: string;
  updatedAt: number;
  expiresAt: number;
};

/** What an agent is told about each selected node: enough to act on, small enough to read. */
export type SelectedNodeSummary = {
  nodeId: string;
  found: boolean;
  name?: string;
  type?: string;
  text?: string;
  childCount?: number;
};

const MAX_DESCRIBED_NODES = 20;
const MAX_NODE_TEXT_LENGTH = 120;

/** The live row of one kind, newest first, or null. */
export function livePresence(
  rows: PresenceRow[] | null | undefined,
  kind: PresenceRow["actorKind"],
  nowMs: number,
): PresenceRow | null {
  if (!rows || rows.length === 0) return null;
  let best: PresenceRow | null = null;
  for (const row of rows) {
    if (row.actorKind !== kind) continue;
    if (row.expiresAt <= nowMs) continue;
    if (!best || row.updatedAt > best.updatedAt) {
      best = row;
    }
  }
  return best;
}

/** The editor's selection in the shape presence stores. */
export function selectionFromCanvasState(
  selection: UnifiedCanvasState["selection"],
): PresenceSelection {
  const nodeIds =
    selection.selectedNodeIds.length > 0
      ? [...selection.selectedNodeIds]
      : selection.selectedNodeId
        ? [selection.selectedNodeId]
        : [];
  return {
    activeItemId: selection.activeItemId,
    itemIds: [...selection.selectedItemIds],
    nodeIds,
  };
}

/** True when two selections name the same items and nodes in the same order. */
export function sameSelection(
  a: PresenceSelection | undefined,
  b: PresenceSelection | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.activeItemId !== b.activeItemId) return false;
  if (a.itemIds.length !== b.itemIds.length) return false;
  if (a.nodeIds.length !== b.nodeIds.length) return false;
  for (let i = 0; i < a.itemIds.length; i++) {
    if (a.itemIds[i] !== b.itemIds[i]) return false;
  }
  for (let i = 0; i < a.nodeIds.length; i++) {
    if (a.nodeIds[i] !== b.nodeIds[i]) return false;
  }
  return true;
}

function itemName(item: CanvasItem): string | null {
  if (item.kind === "artboard" || item.kind === "frame" || item.kind === "text" || item.kind === "code") {
    return item.name;
  }
  if (item.kind === "note") return item.text.slice(0, 40) || null;
  if (item.kind === "reference") return item.title ?? null;
  return null;
}

export function describeSelection(
  state: UnifiedCanvasState,
  selection: PresenceSelection,
): {
  item: { id: string; kind: CanvasItem["kind"]; name: string | null } | null;
  nodes: SelectedNodeSummary[];
} {
  if (!selection.activeItemId) {
    return { item: null, nodes: [] };
  }

  const activeItem = state.items.find((entry) => entry.id === selection.activeItemId);
  let item: { id: string; kind: CanvasItem["kind"]; name: string | null } | null = activeItem
    ? { id: activeItem.id, kind: activeItem.kind, name: itemName(activeItem) }
    : null;

  const nodes: SelectedNodeSummary[] = selection.nodeIds
    .slice(0, MAX_DESCRIBED_NODES)
    .map((nodeId) => {
      const hit = getCanvasNode(state, selection.activeItemId!, nodeId);
      if (!hit) {
        return { nodeId, found: false };
      }
      if (!item) item = hit.item;
      const rawText = hit.node.content?.text ?? hit.node.content?.label;
      const text = typeof rawText === "string" ? rawText.slice(0, MAX_NODE_TEXT_LENGTH) : undefined;
      return {
        nodeId,
        found: true,
        name: hit.node.name,
        type: hit.node.type,
        ...(text !== undefined ? { text } : {}),
        childCount: hit.node.children?.length ?? 0,
      };
    });

  return { item, nodes };
}
