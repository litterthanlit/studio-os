"use client";

/**
 * V3 Canvas Keyboard Shortcuts — all keyboard shortcuts for the unified canvas.
 *
 * Which keys reach the canvas depends on the focused element: see canvas-keyboard-scope.ts.
 */

import { useEffect, useRef } from "react";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import type { ArtboardItem, CanvasItem, UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import {
  isDesignNodeTree,
  findNodeById,
  findNodePath,
  findParentNode,
} from "@/lib/canvas/compose";
import {
  findDesignNodeById,
  findDesignNodeParent,
  cloneDesignNode,
  type DesignNode,
  type DesignNodeStyle,
  type GradientValue,
  type ShaderFillValue,
} from "@/lib/canvas/design-node";
import { cloneShaderFillValue } from "@/lib/canvas/shader-utils";
import {
  cloneInteractionStates,
  type InteractionStatesMap,
} from "@/lib/canvas/interaction-states";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { artboardBreakpoint } from "@/lib/canvas/responsive-tree";
import {
  serializeDesignNodesForClipboard,
  setMemoryDesignClip,
  getMemoryDesignClip,
  cloneNodesForPaste,
} from "@/lib/canvas/design-clipboard";
import {
  canvasItemToDesignNode,
  designNodeToCanvasItem,
  getNodeTree,
  isEditableItem,
} from "@/lib/canvas/canvas-item-conversion";
import type { FrameItem, TextItem } from "@/lib/canvas/unified-canvas-state";
import { isVectorFrameItem, unwrapVectorFrameToSvgNode } from "@/lib/canvas/pen-path";
import { computeDesignPasteTarget } from "@/lib/canvas/design-paste-target";
import { normalizeSelection, allSameParent } from "@/lib/canvas/multi-select-helpers";
import {
  findNodeById as findDesignNodeByIdFromNested,
  getParent,
  cycleSiblingSelection,
} from "@/lib/canvas/nested-selection";
import { installFocusModalityTracking, shouldCanvasHandleKey } from "./canvas-keyboard-scope";

export const ENTER_TEXT_EDIT_MODE_EVENT = "studio:enter-edit-mode";
export const FLASH_NODE_OUTLINES_EVENT = "studio:flash-node-outlines";

type InlineTextEditEventDetail = {
  itemId: string;
  nodeId: string;
};

type FlashNodeOutlinesEventDetail = {
  itemId: string;
  nodeIds: string[];
};

/** True while a modal dialog (`role="dialog"` + `aria-modal="true"`) is mounted. */
export function isModalDialogOpen(doc: Pick<Document, "querySelector">): boolean {
  return doc.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

export type MultiSelectReorderPlan = {
  parentNodeId: string | undefined;
  moves: Array<{ nodeId: string; newIndex: number }>;
};

/**
 * Cmd+[ / Cmd+] with several nodes selected: the REORDER_NODE moves to dispatch, or
 * null when nothing would change. REORDER_NODE only reorders artboard trees, so any
 * other item kind returns null (no history entry for a no-op).
 */
export function planMultiSelectReorder(
  item: CanvasItem,
  selectedNodeIds: string[],
  { isForward, isExtreme }: { isForward: boolean; isExtreme: boolean }
): MultiSelectReorderPlan | null {
  if (item.kind !== "artboard") return null;
  const tree = getNodeTree(item);
  if (!tree) return null;

  const normalized = normalizeSelection(selectedNodeIds, tree);
  if (normalized.length === 0) return null;

  const parent = allSameParent(normalized, tree);
  if (!parent) return null; // cross-parent — z-order disabled

  const siblings = parent.children ?? [];
  const selectedSet = new Set(normalized);
  const selectedIndices = siblings
    .map((child, idx) => ({ id: child.id, idx }))
    .filter((entry) => selectedSet.has(entry.id));

  if (selectedIndices.length === 0) return null;

  const parentNodeId = parent.id !== tree.id ? parent.id : undefined;
  const moves: Array<{ nodeId: string; newIndex: number }> = [];

  if (isExtreme) {
    // Bring to Front / Send to Back
    if (isForward) {
      const alreadyAtEnd = selectedIndices.every(
        (entry, i) => entry.idx === siblings.length - selectedIndices.length + i
      );
      if (!alreadyAtEnd) {
        // Move all selected to end, preserving relative order (process from lowest index)
        const sorted = [...selectedIndices].sort((a, b) => a.idx - b.idx);
        for (const entry of sorted) {
          moves.push({ nodeId: entry.id, newIndex: siblings.length - 1 });
        }
      }
    } else {
      const alreadyAtStart = selectedIndices.every((entry, i) => entry.idx === i);
      if (!alreadyAtStart) {
        // Move all selected to start, preserving relative order (process from highest index)
        const sorted = [...selectedIndices].sort((a, b) => b.idx - a.idx);
        for (const entry of sorted) {
          moves.push({ nodeId: entry.id, newIndex: 0 });
        }
      }
    }
  } else if (isForward) {
    // Bring Forward by one position (highest index first to avoid collisions)
    const sorted = [...selectedIndices].sort((a, b) => b.idx - a.idx);
    let maxAllowedIndex = siblings.length - 1;
    for (const entry of sorted) {
      if (entry.idx < maxAllowedIndex) {
        moves.push({ nodeId: entry.id, newIndex: entry.idx + 1 });
        maxAllowedIndex = entry.idx;
      } else {
        maxAllowedIndex = entry.idx - 1;
      }
    }
  } else {
    // Send Backward by one position (lowest index first to avoid collisions)
    const sorted = [...selectedIndices].sort((a, b) => a.idx - b.idx);
    let minAllowedIndex = 0;
    for (const entry of sorted) {
      if (entry.idx > minAllowedIndex) {
        moves.push({ nodeId: entry.id, newIndex: entry.idx - 1 });
        minAllowedIndex = entry.idx;
      } else {
        minAllowedIndex = entry.idx + 1;
      }
    }
  }

  if (moves.length === 0) return null;
  return { parentNodeId, moves };
}

const STYLE_COPY_KEYS: Array<keyof DesignNodeStyle> = [
  "background",
  "gradient",
  "shader",
  "foreground",
  "textGradient",
  "muted",
  "accent",
  "borderColor",
  "outlineColor",
  "outlineWidth",
  "outlineOffset",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "fontStyle",
  "textDecoration",
  "textTransform",
  "fontVariantNumeric",
  "borderRadius",
  "opacity",
  "blur",
  "shadow",
  "states",
];

function cloneGradientValue(gradient: GradientValue): GradientValue {
  return {
    ...gradient,
    ...(gradient.position ? { position: { ...gradient.position } } : {}),
    stops: gradient.stops.map((stop) => ({ ...stop })),
  };
}

/**
 * Extracts copyable V6 DesignNodeStyle properties for Cmd+Option+C / Cmd+Option+V.
 * Deep-clones `textGradient` / `gradient` / `shader` / `states` and includes complementary clearing so pasting
 * a solid `foreground` over gradient text clears `textGradient` (and vice versa for fills).
 */
export function extractCopyableDesignStyle(
  style: Partial<DesignNodeStyle> | undefined
): Partial<DesignNodeStyle> | null {
  if (!style) return null;
  const nextClipboard: Partial<DesignNodeStyle> = {};
  const record = nextClipboard as Record<string, unknown>;

  for (const key of STYLE_COPY_KEYS) {
    const value = style[key];
    if (value === undefined) continue;
    if ((key === "textGradient" || key === "gradient") && value && typeof value === "object") {
      const g = value as GradientValue;
      if (Array.isArray(g.stops) && g.stops.length >= 2) {
        record[key] = cloneGradientValue(g);
      }
    } else if (key === "shader") {
      if (value && typeof value === "object") {
        const clonedShader = cloneShaderFillValue(value as ShaderFillValue);
        if (clonedShader) {
          record[key] = clonedShader;
        }
      }
    } else if (key === "states" && value && typeof value === "object") {
      const clonedStates = cloneInteractionStates(value as InteractionStatesMap);
      if (clonedStates) {
        record[key] = clonedStates;
      }
    } else {
      record[key] = value;
    }
  }

  if (nextClipboard.foreground !== undefined && nextClipboard.textGradient === undefined) {
    nextClipboard.textGradient = undefined;
  }
  if (
    nextClipboard.background !== undefined &&
    nextClipboard.gradient === undefined &&
    nextClipboard.shader === undefined
  ) {
    nextClipboard.gradient = undefined;
    nextClipboard.shader = undefined;
  } else if (nextClipboard.gradient !== undefined && nextClipboard.shader === undefined) {
    nextClipboard.shader = undefined;
  } else if (nextClipboard.shader !== undefined && nextClipboard.gradient === undefined) {
    nextClipboard.gradient = undefined;
  }

  return Object.keys(nextClipboard).length > 0 ? nextClipboard : null;
}

let copiedStyleClipboard: Partial<DesignNodeStyle> | null = null;

export type ClipboardEntry = {
  node: DesignNode;
  source: "canvas" | "artboard";
  canvasX?: number;
  canvasY?: number;
  itemId?: string;
};

type KeyboardOptions = {
  state: UnifiedCanvasState;
  dispatch: React.Dispatch<CanvasAction>;
  activeTool?: string;
  onToggleLayers: () => void;
  onToggleInspector: () => void;
  onFocusPrompt: () => void;
  onSetActiveTool?: (tool: string) => void;
  onToggleSketchEraser?: () => void;
  onToggleRulers?: () => void;
  onToggleInspect?: () => void;
  zoomIn?: () => void;
  zoomOut?: () => void;
  zoomTo100?: () => void;
  zoomToFit?: () => void;
  zoomToSelection?: () => void;
  clipboard?: ClipboardEntry | null;
  setClipboard?: (entry: ClipboardEntry | null) => void;
};

export function useCanvasKeyboard({
  state,
  dispatch,
  activeTool,
  onToggleLayers,
  onToggleInspector,
  onFocusPrompt,
  onSetActiveTool,
  onToggleSketchEraser,
  onToggleRulers,
  onToggleInspect,
  zoomIn,
  zoomOut,
  zoomTo100,
  zoomToFit,
  zoomToSelection,
  clipboard: clipboardState,
  setClipboard,
}: KeyboardOptions) {
  const nudgeGroupRef = useRef<{
    key: symbol;
    at: number;
    selection: UnifiedCanvasState["selection"];
    breakpoint: UnifiedCanvasState["activeBreakpoint"];
  } | null>(null);

  // Separate from the handler effect below, which re-runs on every state change: re-installing
  // there would drop the record of which element was focused by a pointer.
  useEffect(() => installFocusModalityTracking(document), []);

  useEffect(() => {
    const getActiveItem = (): CanvasItem | null =>
      state.selection.activeItemId
        ? state.items.find(
            (item) => item.id === state.selection.activeItemId
          ) ?? null
        : null;

    const getSelectedNodeMetadata = () => {
      const activeItem = getActiveItem();
      const selectedNodeId = state.selection.selectedNodeId;
      if (!activeItem || !selectedNodeId) return null;

      const activeTree = getNodeTree(activeItem);
      if (!activeTree) return null;

      const path = findNodePath(activeTree, selectedNodeId);
      if (!path) return null;

      const node = path[path.length - 1];
      const parent = path[path.length - 2] ?? null;
      const siblings = parent?.children ?? [activeTree];
      const index = siblings.findIndex((child) => child.id === selectedNodeId);

      if (index === -1) return null;

      return {
        activeItem,
        activeTree,
        node,
        parent,
        siblings,
        index,
      };
    };

    const copySelectedNodeStyle = () => {
      const metadata = getSelectedNodeMetadata();
      if (!metadata) return;

      copiedStyleClipboard = extractCopyableDesignStyle(
        metadata.node.style as Partial<DesignNodeStyle> | undefined
      );
    };

    const pasteSelectedNodeStyle = () => {
      const metadata = getSelectedNodeMetadata();
      if (!metadata || !copiedStyleClipboard) return;

      const isFrameTarget = metadata.node.type === "frame";
      const clonedStates = copiedStyleClipboard.states
        ? cloneInteractionStates(copiedStyleClipboard.states)
        : undefined;
      const styleToPaste: Partial<DesignNodeStyle> = {
        ...copiedStyleClipboard,
        ...(copiedStyleClipboard.textGradient
          ? { textGradient: cloneGradientValue(copiedStyleClipboard.textGradient) }
          : {}),
        ...(copiedStyleClipboard.gradient
          ? { gradient: cloneGradientValue(copiedStyleClipboard.gradient) }
          : {}),
        ...(clonedStates ? { states: clonedStates } : {}),
      };
      if (isFrameTarget) {
        if (copiedStyleClipboard.shader) {
          styleToPaste.shader = cloneShaderFillValue(copiedStyleClipboard.shader);
        }
      } else {
        delete styleToPaste.shader;
      }

      dispatch({ type: "PUSH_HISTORY", description: "Pasted style" });
      dispatch({
        type: "UPDATE_NODE_STYLE",
        itemId: metadata.activeItem.id,
        nodeId: metadata.node.id,
        style: styleToPaste,
      });
    };

    const flashTopLevelSections = (itemId: string, nodeIds: string[]) => {
      if (typeof window === "undefined" || nodeIds.length === 0) return;

      window.dispatchEvent(
        new CustomEvent<FlashNodeOutlinesEventDetail>(FLASH_NODE_OUTLINES_EVENT, {
          detail: {
            itemId,
            nodeIds,
          },
        })
      );
    };

    const hasBlockingPopoverOpen = () =>
      Boolean(document.querySelector("[data-studio-context-menu-open='true']"));

    const pushNudgeHistory = () => {
      const at = Date.now();
      const { selection, activeBreakpoint: breakpoint } = state;
      const previous = nudgeGroupRef.current;
      const key = previous && at - previous.at <= 350 &&
        previous.selection === selection && previous.breakpoint === breakpoint
        ? previous.key
        : Symbol("Nudge");
      nudgeGroupRef.current = { key, at, selection, breakpoint };
      dispatch({ type: "PUSH_HISTORY", description: "Nudge", coalesceKey: key });
    };

    const handler = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey;

      // Text fields, menus and dialogs own every key; the inspector passes only undo/redo; other
      // buttons and tabs keep Escape/Tab/Enter/Space/arrows. See canvas-keyboard-scope.ts.
      if (!shouldCanvasHandleKey(e)) {
        return;
      }

      // A modal dialog owns the keyboard: Delete, undo and tool keys must not edit the
      // canvas behind it. Each modal handles its own Escape with its own listener.
      if (isModalDialogOpen(document)) {
        return;
      }

      // Cmd++ / Cmd+= — Zoom in
      if (isMeta && !e.altKey && (e.key === "+" || e.key === "=")) {
        e.preventDefault();
        zoomIn?.();
        return;
      }

      // Cmd+- — Zoom out
      if (isMeta && !e.altKey && (e.key === "-" || e.key === "_")) {
        e.preventDefault();
        zoomOut?.();
        return;
      }

      // Cmd+0 — Zoom to 100% (falls back to zoomToFit if zoomTo100 not provided)
      if (isMeta && !e.altKey && e.key === "0") {
        e.preventDefault();
        if (zoomTo100) {
          zoomTo100();
        } else {
          zoomToFit?.();
        }
        return;
      }

      // Shift+1 — Fit to view
      if (!isMeta && !e.altKey && e.shiftKey && (e.key === "1" || e.key === "!" || e.code === "Digit1")) {
        e.preventDefault();
        zoomToFit?.();
        return;
      }

      // Cmd+1 — Zoom to selection (falls back to zoom-to-fit if nothing selected)
      if (isMeta && !e.shiftKey && !e.altKey && e.key === "1") {
        e.preventDefault();
        zoomToSelection?.();
        return;
      }

      // Cmd+Z / Cmd+Shift+Z — Undo / Redo
      if (isMeta && (e.key === "z" || e.key === "Z") && e.shiftKey) {
        e.preventDefault();
        dispatch({ type: "REDO" });
        return;
      }
      if (isMeta && e.key === "z") {
        e.preventDefault();
        dispatch({ type: "UNDO" });
        return;
      }

      // Cmd+D — Duplicate selected section node or canvas items
      if (isMeta && (e.key === "d" || e.key === "D")) {
        e.preventDefault();
        if (state.selection.selectedNodeId && state.selection.activeItemId) {
          const activeItem = getActiveItem();
          const activeTree = activeItem ? getNodeTree(activeItem) : null;
          if (
            activeItem &&
            (isVectorFrameItem(activeItem) ||
              ((activeItem.kind === "frame" || activeItem.kind === "text") &&
                activeTree?.id === state.selection.selectedNodeId))
          ) {
            dispatch({ type: "PUSH_HISTORY", description: "Duplicated item" });
            dispatch({ type: "DUPLICATE_ITEM", itemId: activeItem.id });
          } else {
            dispatch({ type: "DUPLICATE_SECTION", itemId: state.selection.activeItemId, nodeId: state.selection.selectedNodeId });
          }
        } else if (state.selection.selectedItemIds.length > 0) {
          dispatch({
            type: "PUSH_HISTORY",
            description:
              state.selection.selectedItemIds.length === 1
                ? "Duplicated item"
                : "Duplicated items",
          });
          for (const itemId of state.selection.selectedItemIds) {
            dispatch({ type: "DUPLICATE_ITEM", itemId });
          }
        }
        return;
      }

      // Cmd+C — Copy selected DesignNode subtrees (V6) + canvas-level items
      if (isMeta && (e.key === "c" || e.key === "C") && !e.shiftKey && !e.altKey) {
        // Canvas-level item selected (no inner node drilled into — note SELECT_ITEM sets activeItemId for frame/text items)
        const isCanvasRootSelected =
          state.selection.selectedItemIds.length === 1 &&
          state.selection.selectedNodeIds.length === 0 &&
          !state.selection.selectedNodeId &&
          (!state.selection.activeItemId ||
            state.selection.activeItemId === state.selection.selectedItemIds[0]);
        if (isCanvasRootSelected) {
          const item = state.items.find((i) => i.id === state.selection.selectedItemIds[0]);
          if (item && (item.kind === "frame" || item.kind === "text")) {
            const node =
              item.kind === "frame" && isVectorFrameItem(item)
                ? unwrapVectorFrameToSvgNode(item)
                : canvasItemToDesignNode(item as FrameItem | TextItem);
            const clonedNode = cloneDesignNode(node);
            setMemoryDesignClip([clonedNode]);
            setClipboard?.({
              node: clonedNode,
              source: "canvas",
              canvasX: item.x,
              canvasY: item.y,
              itemId: item.id,
            });
            e.preventDefault();
            return;
          }
        }

        const activeItem = getActiveItem();
        const activeItemTree = activeItem ? getNodeTree(activeItem) : null;
        if (
          activeItem &&
          activeItemTree &&
          state.selection.selectedNodeIds.length > 0
        ) {
          const tree = activeItemTree;
          const normalized = normalizeSelection(state.selection.selectedNodeIds, tree);
          const nodes: DesignNode[] = [];
          for (const id of normalized) {
            const n = findDesignNodeById(tree, id);
            if (n) nodes.push(JSON.parse(JSON.stringify(n)) as DesignNode);
          }
          if (nodes.length > 0) {
            e.preventDefault();
            setMemoryDesignClip(nodes);
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(serializeDesignNodesForClipboard(nodes));
            }
            // Also write to cross-context clipboard (single node — use first)
            setClipboard?.({
              node: cloneDesignNode(nodes[0]),
              source: activeItem.kind === "artboard" ? "artboard" : "canvas",
              canvasX: activeItem.x,
              canvasY: activeItem.y,
              itemId: activeItem.id,
            });
            return;
          }
        }
      }

      // Cmd+X — Cut selected canvas-level item or DesignNode
      if (isMeta && (e.key === "x" || e.key === "X") && !e.shiftKey && !e.altKey) {
        // Canvas-level item selected (no inner node drilled into)
        const isCanvasRootSelected =
          state.selection.selectedItemIds.length === 1 &&
          state.selection.selectedNodeIds.length === 0 &&
          !state.selection.selectedNodeId &&
          (!state.selection.activeItemId ||
            state.selection.activeItemId === state.selection.selectedItemIds[0]);
        if (isCanvasRootSelected) {
          const item = state.items.find((i) => i.id === state.selection.selectedItemIds[0]);
          if (item && (item.kind === "frame" || item.kind === "text")) {
            const node =
              item.kind === "frame" && isVectorFrameItem(item)
                ? unwrapVectorFrameToSvgNode(item)
                : canvasItemToDesignNode(item as FrameItem | TextItem);
            const clonedNode = cloneDesignNode(node);
            setMemoryDesignClip([clonedNode]);
            setClipboard?.({
              node: clonedNode,
              source: "canvas",
              canvasX: item.x,
              canvasY: item.y,
              itemId: item.id,
            });
            dispatch({ type: "PUSH_HISTORY", description: "Cut item" });
            dispatch({ type: "REMOVE_ITEM", itemId: item.id });
            e.preventDefault();
            return;
          }
        }

        // Node inside active artboard / container frame
        if (state.selection.activeItemId && state.selection.selectedNodeId) {
          const activeItem = getActiveItem();
          const cutTree = activeItem ? getNodeTree(activeItem) : null;
          if (activeItem && cutTree) {
            const tree = cutTree;
            const node = findDesignNodeById(tree, state.selection.selectedNodeId);
            if (node) {
              const clonedNode = cloneDesignNode(node);
              setMemoryDesignClip([clonedNode]);
              setClipboard?.({
                node: clonedNode,
                source: "artboard",
                canvasX: activeItem.x,
                canvasY: activeItem.y,
                itemId: activeItem.id,
              });
              dispatch({ type: "DELETE_SECTION", itemId: activeItem.id, nodeId: node.id });
              e.preventDefault();
              return;
            }
          }
        }
      }

      // Cmd+V — Paste DesignNodes from memory (same-session); paste event handles clipboard text
      if (isMeta && (e.key === "v" || e.key === "V") && !e.shiftKey && !e.altKey) {
        const mem = getMemoryDesignClip();
        const activeItem = getActiveItem();
        const activeIsVector = Boolean(activeItem && isVectorFrameItem(activeItem));
        const pasteTree = activeItem && !activeIsVector ? getNodeTree(activeItem) : null;

        // Cross-context paste: use clipboard state if no same-session memory clip in an editable container
        if (clipboardState && !(mem && mem.length > 0 && state.selection.activeItemId && activeItem && !activeIsVector && pasteTree)) {
          const cloned = cloneDesignNode(clipboardState.node);

          // Case 1: Active editable container — paste into its tree
          if (state.selection.activeItemId && activeItem && !activeIsVector && isEditableItem(activeItem) && pasteTree) {
            const tree = pasteTree;
            const pasteTarget = computeDesignPasteTarget(tree, state.selection.selectedNodeId);
            e.preventDefault();
            dispatch({
              type: "PASTE_DESIGN_NODES",
              itemId: state.selection.activeItemId,
              nodes: cloneNodesForPaste([cloned]),
              insertAfterId: pasteTarget.insertAfterId,
              parentNodeId: pasteTarget.parentNodeId,
            });
            return;
          }

          // Case 2: No active container (canvas surface or atomic vector selected) — paste onto canvas surface
          const nodesToPaste = mem && mem.length > 1 ? mem : [clipboardState.node];
          const baseX = activeIsVector && activeItem ? activeItem.x : (clipboardState.canvasX ?? 100);
          const baseY = activeIsVector && activeItem ? activeItem.y : (clipboardState.canvasY ?? 100);
          let maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
          dispatch({
            type: "PUSH_HISTORY",
            description: nodesToPaste.length === 1 ? "Pasted item" : "Pasted items",
          });
          for (let i = 0; i < nodesToPaste.length; i++) {
            const clonedNode = cloneDesignNode(nodesToPaste[i]!);
            const newItem = designNodeToCanvasItem(
              clonedNode,
              baseX + 20 * (i + 1),
              baseY + 20 * (i + 1),
              ++maxZ,
            );
            dispatch({ type: "ADD_ITEM", item: newItem });
          }
          e.preventDefault();
          return;
        }

        if (
          mem &&
          mem.length > 0 &&
          state.selection.activeItemId &&
          activeItem &&
          !activeIsVector &&
          pasteTree
        ) {
          e.preventDefault();
          const tree = pasteTree;
          const pasteTarget = computeDesignPasteTarget(
            tree,
            state.selection.selectedNodeId
          );
          dispatch({
            type: "PASTE_DESIGN_NODES",
            itemId: state.selection.activeItemId,
            nodes: cloneNodesForPaste(mem),
            insertAfterId:
              pasteTarget.insertAfterId === undefined
                ? undefined
                : pasteTarget.insertAfterId,
            parentNodeId: pasteTarget.parentNodeId,
          });
          return;
        }

        // Memory-only fallback when an atomic vector or canvas surface is selected without clipboardState
        if (mem && mem.length > 0 && (!state.selection.activeItemId || activeIsVector)) {
          const baseX = activeIsVector && activeItem ? activeItem.x : 100;
          const baseY = activeIsVector && activeItem ? activeItem.y : 100;
          let maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);
          dispatch({ type: "PUSH_HISTORY", description: mem.length === 1 ? "Pasted item" : "Pasted items" });
          for (let i = 0; i < mem.length; i++) {
            const cloned = cloneDesignNode(mem[i]!);
            const newItem = designNodeToCanvasItem(cloned, baseX + 20 * (i + 1), baseY + 20 * (i + 1), ++maxZ);
            dispatch({ type: "ADD_ITEM", item: newItem });
          }
          e.preventDefault();
          return;
        }
      }

      // Cmd+Shift+G — Ungroup selected node (must come before Cmd+G to avoid false match)
      if ((e.metaKey || e.ctrlKey) && (e.key === "G" || (e.key === "g" && e.shiftKey))) {
        e.preventDefault();
        if (state.selection.selectedNodeId && state.selection.activeItemId) {
          dispatch({
            type: "UNGROUP_NODES",
            itemId: state.selection.activeItemId,
            nodeId: state.selection.selectedNodeId,
          });
        }
        return;
      }

      // Cmd+G — Group selected nodes
      if ((e.metaKey || e.ctrlKey) && e.key === "g" && !e.shiftKey) {
        e.preventDefault();
        if (state.selection.selectedNodeIds.length >= 2 && state.selection.activeItemId) {
          dispatch({ type: "GROUP_NODES", itemId: state.selection.activeItemId });
        }
        return;
      }

      if (isMeta && e.altKey && (e.key === "c" || e.key === "C")) {
        e.preventDefault();
        copySelectedNodeStyle();
        return;
      }

      if (isMeta && e.altKey && (e.key === "v" || e.key === "V")) {
        e.preventDefault();
        pasteSelectedNodeStyle();
        return;
      }

      // Cmd+[ / Cmd+] / Cmd+Shift+[ / Cmd+Shift+] — Reorder selected node(s) among siblings
      if (isMeta && (e.key === "[" || e.key === "]" || e.key === "{" || e.key === "}")) {
        e.preventDefault();

        const activeItem = getActiveItem();
        if (!activeItem) return;
        const reorderTree = getNodeTree(activeItem);

        const isForward = e.key === "]" || e.key === "}";
        const isExtreme = e.shiftKey || e.key === "{" || e.key === "}";

        // Multi-select z-order (DesignNode trees only)
        if (
          state.selection.selectedNodeIds.length > 1 &&
          state.selection.activeItemId &&
          reorderTree
        ) {
          const plan = planMultiSelectReorder(activeItem, state.selection.selectedNodeIds, {
            isForward,
            isExtreme,
          });
          if (!plan) return;

          dispatch({ type: "PUSH_HISTORY", description: "Reordered elements" });
          for (const move of plan.moves) {
            dispatch({
              type: "REORDER_NODE",
              itemId: activeItem.id,
              nodeId: move.nodeId,
              newIndex: move.newIndex,
              parentNodeId: plan.parentNodeId,
              skipHistory: true,
            });
          }
          return;
        }

        // Single-select z-order (original behavior)
        const metadata = getSelectedNodeMetadata();
        if (!metadata) return;

        if (isExtreme) {
          // Bring to Front / Send to Back
          const newIndex = isForward ? metadata.siblings.length - 1 : 0;
          if (newIndex === metadata.index) return;
          dispatch({
            type: "REORDER_NODE",
            itemId: metadata.activeItem.id,
            nodeId: metadata.node.id,
            newIndex,
            parentNodeId:
              metadata.parent && metadata.parent.id !== metadata.activeTree.id
                ? metadata.parent.id
                : undefined,
          });
        } else {
          // Bring Forward / Send Backward by one
          const direction = isForward ? 1 : -1;
          const newIndex = metadata.index + direction;
          if (newIndex < 0 || newIndex >= metadata.siblings.length) return;
          dispatch({
            type: "REORDER_NODE",
            itemId: metadata.activeItem.id,
            nodeId: metadata.node.id,
            newIndex,
            parentNodeId:
              metadata.parent && metadata.parent.id !== metadata.activeTree.id
                ? metadata.parent.id
                : undefined,
          });
        }
        return;
      }

      // Cmd+A — Select all top-level children on the active artboard, or all canvas items otherwise
      if (isMeta && (e.key === "a" || e.key === "A")) {
        e.preventDefault();

        const activeItem = getActiveItem();
        if (activeItem) {
          const selectAllTree = getNodeTree(activeItem);
          const children = selectAllTree?.children ?? [];
          const childIds = children.map((c) => c.id);
          if (childIds.length > 0) {
            dispatch({
              type: "SET_SELECTED_NODES",
              itemId: activeItem.id,
              nodeIds: childIds,
            });
          }
          return;
        }

        dispatch({ type: "DESELECT_ALL" });
        for (const item of state.items) {
          dispatch({ type: "SELECT_ITEM", itemId: item.id, addToSelection: true });
        }
        return;
      }

      // Delete / Backspace — Remove selected section node or canvas items
      if (e.key === "Delete" || e.key === "Backspace") {
        if (state.selection.selectedNodeId && state.selection.activeItemId) {
          e.preventDefault();
          const activeItem = getActiveItem();
          const activeTree = activeItem ? getNodeTree(activeItem) : null;
          if (
            activeItem &&
            (activeItem.kind === "frame" || activeItem.kind === "text") &&
            activeTree?.id === state.selection.selectedNodeId
          ) {
            dispatch({ type: "PUSH_HISTORY", description: "Deleted item" });
            dispatch({ type: "REMOVE_ITEM", itemId: activeItem.id });
          } else {
            dispatch({ type: "DELETE_SECTION", itemId: state.selection.activeItemId, nodeId: state.selection.selectedNodeId });
          }
        } else if (state.selection.selectedItemIds.length > 0) {
          e.preventDefault();
          dispatch({ type: "PUSH_HISTORY", description: "Deleted items" });
          dispatch({ type: "REMOVE_ITEMS", itemIds: state.selection.selectedItemIds });
        }
        return;
      }

      // Escape — Walk up the node hierarchy (Figma behavior)
      // Multi-select → primary only → parent node → grandparent → ... → top-level section → deselect node → deselect all
      if (e.key === "Escape") {
        // If another handler already handled this Escape (popover, menu, etc.), skip
        if (e.defaultPrevented) return;
        e.preventDefault();

        // Layer 1: Multi-select → collapse to primary only
        if (state.selection.selectedNodeIds.length > 1) {
          dispatch({ type: "CLEAR_MULTI_SELECTION" });
          return;
        }

        if (state.selection.selectedNodeId && state.selection.activeItemId) {
          const artboard = state.items.find(
            (item): item is ArtboardItem =>
              item.kind === "artboard" && item.id === state.selection.activeItemId
          );
          if (artboard) {
            if (isDesignNodeTree(artboard.pageTree)) {
              const parent = findDesignNodeParent(
                artboard.pageTree,
                state.selection.selectedNodeId
              );
              if (parent && parent.id !== artboard.pageTree.id) {
                dispatch({
                  type: "SELECT_NODE",
                  itemId: state.selection.activeItemId,
                  nodeId: parent.id,
                });
                return;
              }
            } else {
              const parent = findParentNode(
                artboard.pageTree,
                state.selection.selectedNodeId
              );
              if (parent && parent.type !== "page") {
                // Walk up to parent node
                dispatch({
                  type: "SELECT_NODE",
                  itemId: state.selection.activeItemId,
                  nodeId: parent.id,
                });
                return;
              }
            }
          }
        }

        // Fall through: clear node selection, then deselect all
        dispatch({ type: "ESCAPE" });
        return;
      }

      // Tab / Shift+Tab — Navigate between siblings at the same tree level
      if (e.key === "Tab" && state.selection.selectedNodeId && state.selection.activeItemId) {
        e.preventDefault();
        const metadata = getSelectedNodeMetadata();
        if (!metadata || metadata.siblings.length <= 1) return;

        let nextIndex: number;
        if (e.shiftKey) {
          nextIndex = metadata.index === 0 ? metadata.siblings.length - 1 : metadata.index - 1;
        } else {
          nextIndex = metadata.index === metadata.siblings.length - 1 ? 0 : metadata.index + 1;
        }

        dispatch({
          type: "SELECT_NODE",
          itemId: metadata.activeItem.id,
          nodeId: metadata.siblings[nextIndex].id,
        });
        return;
      }

      // Shift+Escape - Jump to root artboard
      if (e.shiftKey && e.key === "Escape") {
        e.preventDefault();
        const activeItem = getActiveItem();
        const jumpRootTree = activeItem ? getNodeTree(activeItem) : null;
        if (activeItem && jumpRootTree) {
          dispatch({
            type: "SELECT_NODE",
            itemId: activeItem.id,
            nodeId: jumpRootTree.id,
          });
        }
        return;
      }

      // Cmd+Enter - Enter frame (drill into group, select first child)
      if (isMeta && e.key === "Enter") {
        e.preventDefault();
        const activeItem = getActiveItem();
        const enterFrameTree = activeItem ? getNodeTree(activeItem) : null;
        if (activeItem && state.selection.selectedNodeId && enterFrameTree) {
          const rootNode = enterFrameTree;
          const node = findDesignNodeByIdFromNested(rootNode, state.selection.selectedNodeId);
          if (node?.children && node.children.length > 0) {
            dispatch({
              type: "SELECT_NODE",
              itemId: activeItem.id,
              nodeId: node.children[0].id,
            });
          }
        }
        return;
      }

      // Cmd+Arrow navigation (parent/first child/previous sibling/next sibling)
      if (isMeta && (e.key.startsWith("Arrow") || ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key))) {
        const activeItem = getActiveItem();
        const arrowNavTree = activeItem ? getNodeTree(activeItem) : null;
        if (!activeItem || !state.selection.selectedNodeId || !arrowNavTree) {
          return;
        }

        const rootNode = arrowNavTree;
        const selectedNodeId = state.selection.selectedNodeId;

        switch (e.key) {
          case "ArrowUp":
            e.preventDefault();
            // Select parent
            {
              const parent = getParent({ id: selectedNodeId } as DesignNode, rootNode);
              if (parent && parent.id !== rootNode.id) {
                dispatch({
                  type: "SELECT_NODE",
                  itemId: activeItem.id,
                  nodeId: parent.id,
                });
              }
            }
            break;

          case "ArrowDown":
            e.preventDefault();
            // Select first child
            {
              const node = findDesignNodeByIdFromNested(rootNode, selectedNodeId);
              if (node?.children && node.children.length > 0) {
                dispatch({
                  type: "SELECT_NODE",
                  itemId: activeItem.id,
                  nodeId: node.children[0].id,
                });
              }
            }
            break;

          case "ArrowLeft":
            e.preventDefault();
            // Previous sibling
            {
              const parent = getParent({ id: selectedNodeId } as DesignNode, rootNode);
              if (parent) {
                const prevSiblingId = cycleSiblingSelection(selectedNodeId, parent, "previous");
                if (prevSiblingId) {
                  dispatch({
                    type: "SELECT_NODE",
                    itemId: activeItem.id,
                    nodeId: prevSiblingId,
                  });
                }
              }
            }
            break;

          case "ArrowRight":
            e.preventDefault();
            // Next sibling
            {
              const parent = getParent({ id: selectedNodeId } as DesignNode, rootNode);
              if (parent) {
                const nextSiblingId = cycleSiblingSelection(selectedNodeId, parent, "next");
                if (nextSiblingId) {
                  dispatch({
                    type: "SELECT_NODE",
                    itemId: activeItem.id,
                    nodeId: nextSiblingId,
                  });
                }
              }
            }
            break;
        }
        return;
      }

      // Cmd+B / Cmd+I / Cmd+U — Toggle bold/italic/underline formatting for text nodes
      if (isMeta && (e.key === "b" || e.key === "B" || e.key === "i" || e.key === "I" || e.key === "u" || e.key === "U")) {
        const activeItem = getActiveItem();
        const formatTree = activeItem ? getNodeTree(activeItem) : null;
        if (activeItem && state.selection.selectedNodeId && formatTree) {
          const node = findDesignNodeById(
            formatTree,
            state.selection.selectedNodeId
          );
          if (node && node.type === "text") {
            e.preventDefault();
            const currentStyle = node.style || {};

            if (e.key === "b" || e.key === "B") {
              // Toggle bold: 400 ↔ 700
              const currentWeight = currentStyle.fontWeight ?? 400;
              const newWeight = currentWeight === 700 ? 400 : 700;
              dispatch({ type: "PUSH_HISTORY", description: "Applied bold" });
              dispatch({
                type: "UPDATE_NODE_STYLE",
                itemId: activeItem.id,
                nodeId: node.id,
                style: { fontWeight: newWeight } satisfies Partial<DesignNodeStyle>,
              });
            } else if (e.key === "i" || e.key === "I") {
              // Toggle italic: normal ↔ italic
              const currentStyle_value = currentStyle.fontStyle ?? "normal";
              const newStyle = currentStyle_value === "italic" ? "normal" : "italic";
              dispatch({ type: "PUSH_HISTORY", description: "Applied italic" });
              dispatch({
                type: "UPDATE_NODE_STYLE",
                itemId: activeItem.id,
                nodeId: node.id,
                style: { fontStyle: newStyle } satisfies Partial<DesignNodeStyle>,
              });
            } else if (e.key === "u" || e.key === "U") {
              // Toggle underline: none ↔ underline
              const currentDecoration = currentStyle.textDecoration ?? "none";
              const newDecoration = currentDecoration === "underline" ? "none" : "underline";
              dispatch({ type: "PUSH_HISTORY", description: "Applied underline" });
              dispatch({
                type: "UPDATE_NODE_STYLE",
                itemId: activeItem.id,
                nodeId: node.id,
                style: { textDecoration: newDecoration } satisfies Partial<DesignNodeStyle>,
              });
            }
          }
        }
        return;
      }

      // Single key shortcuts (no modifier)
      if (!isMeta && !e.altKey) {
        if (
          (e.key === "ArrowUp" ||
            e.key === "ArrowDown" ||
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight") &&
          !hasBlockingPopoverOpen()
        ) {
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;

          const activeItem = getActiveItem();
          const rootTree = activeItem ? getNodeTree(activeItem) : null;
          const { activeItemId, selectedNodeId, selectedItemIds } = state.selection;

          // Case A: inner non-root DesignNode selected (only nudge absolute-positioned nodes)
          if (activeItemId && activeItem && selectedNodeId && rootTree && selectedNodeId !== rootTree.id) {
            const node = findDesignNodeById(rootTree, selectedNodeId);
            if (!node) return;
            const breakpoint = artboardBreakpoint(activeItem.kind === "artboard" ? activeItem : null, state.activeBreakpoint);
            const style = breakpoint === "desktop" ? node.style : { ...node.style, ...node.responsiveOverrides?.[breakpoint] };
            if (style.position === "absolute") {
              e.preventDefault();
              pushNudgeHistory();
              dispatch({
                type: "UPDATE_NODE_STYLE",
                itemId: activeItem.id,
                nodeId: node.id,
                style: dx ? { x: (style.x ?? 0) + dx } : { y: (style.y ?? 0) + dy },
              });
            }
            return;
          }

          // Case B: canvas-level selection (no active item, no inner node, or root node selected)
          if (selectedItemIds.length > 0 && (!activeItemId || !selectedNodeId || selectedNodeId === rootTree?.id)) {
            const unlockedItems = state.items.filter(
              (item) => selectedItemIds.includes(item.id) && !item.locked
            );
            if (unlockedItems.length > 0) {
              e.preventDefault();
              pushNudgeHistory();
              dispatch({
                type: "MOVE_ITEMS",
                itemIds: unlockedItems.map((item) => item.id),
                dx,
                dy,
              });
            }
            return;
          }
        }

        if (e.key === "Enter") {
          if (hasBlockingPopoverOpen()) return;

          const activeItem = getActiveItem();
          if (!activeItem) return;
          const enterEditTree = getNodeTree(activeItem);

          if (state.selection.selectedNodeId) {
            if (enterEditTree) {
              const selectedNode =
                findDesignNodeById(enterEditTree, state.selection.selectedNodeId) ??
                (state.selection.selectedNodeId.includes("::") || (state.components?.length ?? 0) > 0
                  ? findDesignNodeById(
                      resolveTree(enterEditTree, state.components ?? []),
                      state.selection.selectedNodeId
                    )
                  : null);

              if (
                selectedNode &&
                (selectedNode.type === "text" || selectedNode.type === "button")
              ) {
                e.preventDefault();
                window.dispatchEvent(
                  new CustomEvent<InlineTextEditEventDetail>(
                    ENTER_TEXT_EDIT_MODE_EVENT,
                    {
                      detail: {
                        itemId: activeItem.id,
                        nodeId: selectedNode.id,
                      },
                    }
                  )
                );
                return;
              }
            } else if (activeItem.kind === "artboard") {
              const selectedNode = findNodeById(
                (activeItem as ArtboardItem).pageTree,
                state.selection.selectedNodeId
              );

              if (
                selectedNode &&
                (selectedNode.type === "heading" ||
                  selectedNode.type === "paragraph" ||
                  selectedNode.type === "button")
              ) {
                e.preventDefault();
                window.dispatchEvent(
                  new CustomEvent<InlineTextEditEventDetail>(
                    ENTER_TEXT_EDIT_MODE_EVENT,
                    {
                      detail: {
                        itemId: activeItem.id,
                        nodeId: selectedNode.id,
                      },
                    }
                  )
                );
                return;
              }
            }
          }
        }

        // Shift+R (toggle edge rulers), Shift+D (Inspect / Dev Mode), Shift+C (add code item)
        if (!isMeta && !e.altKey && e.shiftKey) {
          if (e.key === "R" || e.key === "r") {
            if (onToggleRulers) {
              e.preventDefault();
              onToggleRulers();
              return;
            }
          }
          if (e.key === "D" || e.key === "d") {
            if (onToggleInspect) {
              e.preventDefault();
              onToggleInspect();
              return;
            }
          }
          if (e.key === "C" || e.key === "c") {
            e.preventDefault();
            dispatch({ type: "PUSH_HISTORY", description: "Add code" });
            dispatch({ type: "ADD_CODE" });
            return;
          }
        }

        // E — Toggle Eraser strictly while Sketch tool is active (never stolen globally)
        if (
          activeTool === "sketch" &&
          onToggleSketchEraser &&
          !isMeta &&
          !e.altKey &&
          !e.shiftKey &&
          (e.key === "e" || e.key === "E")
        ) {
          e.preventDefault();
          onToggleSketchEraser();
          return;
        }

        // V/H/F/T/P/B/R/C/K — Tool palette shortcuts
        if (onSetActiveTool && !isMeta && !e.altKey && !e.shiftKey) {
          const toolMap: Record<string, string> = {
            v: "select", V: "select",
            h: "hand", H: "hand",
            f: "frame", F: "frame",
            t: "text", T: "text",
            p: "pen", P: "pen",
            b: "sketch", B: "sketch",
            r: "ruler", R: "ruler",
            c: "comment", C: "comment",
            k: "prompt", K: "prompt",
          };
          const tool = toolMap[e.key];
          if (tool) {
            e.preventDefault();
            onSetActiveTool(tool);
            return;
          }
        }

        // C (without onSetActiveTool, e.g. standalone keyboard harness) — Add code/spec item
        if (!isMeta && !e.shiftKey && !e.altKey && (e.key === "c" || e.key === "C")) {
          e.preventDefault();
          dispatch({ type: "PUSH_HISTORY", description: "Add code" });
          dispatch({ type: "ADD_CODE" });
          return;
        }

        // P (without onSetActiveTool) — Focus prompt
        if (!isMeta && !e.shiftKey && !e.altKey && (e.key === "p" || e.key === "P")) {
          e.preventDefault();
          onFocusPrompt();
          return;
        }

        // L — Toggle layers panel
        if (e.key === "l" || e.key === "L") {
          e.preventDefault();
          onToggleLayers();
          return;
        }

        // I — Toggle inspector panel
        if (e.key === "i" || e.key === "I") {
          e.preventDefault();
          onToggleInspector();
          return;
        }
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [state, dispatch, activeTool, onToggleLayers, onToggleInspector, onFocusPrompt, onSetActiveTool, onToggleSketchEraser, onToggleRulers, onToggleInspect, zoomIn, zoomOut, zoomTo100, zoomToFit, zoomToSelection, clipboardState, setClipboard]);
}
