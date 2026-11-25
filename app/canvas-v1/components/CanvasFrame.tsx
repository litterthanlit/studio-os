"use client";

import React from "react";
import { cn } from "@/lib/utils";
import type { FrameItem } from "@/lib/canvas/unified-canvas-state";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import { ComposeDocumentViewV6 } from "./ComposeDocumentViewV6";
import { findDesignNodeById, type DesignNode, type DesignNodeStyle } from "@/lib/canvas/design-node";
import { splitCompositeId } from "@/lib/canvas/component-resolver";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";

type CanvasFrameProps = {
  item: FrameItem;
  zoom: number;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => void;
};

const EMPTY_SELECTED_NODE_IDS: string[] = [];
const FRAME_LABEL_STYLE: React.CSSProperties = { lineHeight: "1.2" };

export const CanvasFrame = React.memo(function CanvasFrame({ item, zoom, isDragging, onPointerDown }: CanvasFrameProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const isActive = useCanvasSelector((s) => s.selection.activeItemId === item.id);
  const activeBreakpoint = useCanvasSelector((s) => s.activeBreakpoint ?? "desktop");
  const components = useCanvasSelector((s) => s.components);
  const masterEditDirty = useCanvasSelector((s) => Boolean(s.masterEditSession?.dirty));
  // Node selection only matters to the active item; other items select constants and skip it.
  const selectedNodeId = useCanvasSelector((s) => (isActive ? s.selection.selectedNodeId : null));
  const selectedNodeIds = useCanvasSelector((s) =>
    isActive ? s.selection.selectedNodeIds : EMPTY_SELECTED_NODE_IDS
  );

  const rawTree = React.useMemo(() => canvasItemToDesignNode(item), [item]);
  const tree = React.useMemo(
    () => resolveBreakpointTree(rawTree, activeBreakpoint),
    [rawTree, activeBreakpoint]
  );

  const handleNodeSelect = React.useCallback(
    (nodeId: string | null) => {
      if (nodeId) {
        dispatch({ type: "SELECT_NODE", itemId: item.id, nodeId });
      } else {
        dispatch({ type: "SELECT_ITEM", itemId: item.id });
      }
    },
    [dispatch, item.id]
  );

  const handleUpdateContent = React.useCallback(
    (nodeId: string, key: string, value: string) => {
      if (nodeId.includes("::")) {
        const [instanceId, masterNodeId] = splitCompositeId(nodeId);
        dispatch({
          type: "UPDATE_INSTANCE_OVERRIDE",
          itemId: item.id,
          instanceId,
          masterNodeId,
          override: { content: { [key]: value } },
        });
        return;
      }
      if (key === "text") {
        dispatch({ type: "UPDATE_TEXT_CONTENT_SITE", itemId: item.id, nodeId, text: value });
        return;
      }
      const existingContent = findDesignNodeById(rawTree, nodeId)?.content ?? {};
      const patch =
        key === "label"
          ? {
              label: value,
              ...(existingContent.text !== undefined ? { text: value } : {}),
            }
          : { [key]: value };
      dispatch({
        type: "UPDATE_NODE",
        itemId: item.id,
        nodeId,
        changes: { content: { ...existingContent, ...patch } },
      });
    },
    [dispatch, item.id, rawTree]
  );

  const handleUpdateNodeStyle = React.useCallback(
    (nodeId: string, style: Record<string, unknown>) => {
      dispatch({
        type: "UPDATE_NODE_STYLE",
        itemId: item.id,
        nodeId,
        style: style as Partial<DesignNodeStyle>,
      });
    },
    [dispatch, item.id]
  );

  const handleInsertSection = React.useCallback(
    (index: number, section: DesignNode, parentNodeId?: string | null) => {
      dispatch({
        type: "INSERT_SECTION",
        itemId: item.id,
        index,
        section,
        parentNodeId: parentNodeId ?? undefined,
      });
    },
    [dispatch, item.id]
  );

  const handleToggleNodeSelection = React.useCallback(
    (nodeId: string) => {
      dispatch({ type: "TOGGLE_NODE_SELECTION", itemId: item.id, nodeId });
    },
    [dispatch, item.id]
  );

  const handleSetSelectedNodes = React.useCallback(
    (nodeIds: string[]) => {
      dispatch({ type: "SET_SELECTED_NODES", itemId: item.id, nodeIds });
    },
    [dispatch, item.id]
  );

  const handlePushHistory = React.useCallback(
    (desc: string) => {
      dispatch({ type: "PUSH_HISTORY", description: desc });
    },
    [dispatch]
  );

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: item.width,
      zIndex: item.zIndex,
      opacity: isDragging ? 0.6 : 1,
      cursor: isDragging ? "grabbing" : undefined,
    }),
    [item.x, item.y, item.width, item.zIndex, isDragging]
  );

  const bodyStyle = React.useMemo<React.CSSProperties>(
    () => ({
      width: item.width,
      height: item.height,
    }),
    [item.width, item.height]
  );

  const handleWrapperPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      // Initiate drag if handler is provided
      if (onPointerDown) {
        onPointerDown(e, item.id, item.x, item.y);
        return;
      }
      // Fallback: only handle direct clicks on the frame wrapper, not on child nodes
      if (!(e.target as HTMLElement).dataset.canvasItemId) return;
      dispatch({ type: "SELECT_ITEM", itemId: item.id });
    },
    [dispatch, item.id, item.x, item.y, onPointerDown]
  );

  const handleBodyClick = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!(e.target as HTMLElement).closest("[data-node-id]")) {
        dispatch({ type: "SELECT_ITEM", itemId: item.id });
      }
    },
    [dispatch, item.id]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      className="absolute"
      style={wrapperStyle}
      onPointerDown={handleWrapperPointerDown}
    >
      {/* Frame label — shown above the frame when hovered or selected */}
      <div
        className={cn(
          "mb-1 font-mono text-[10px] uppercase tracking-[1px] transition-opacity duration-100",
          isSelected ? "text-[#4B57DB] opacity-100" : "text-[var(--text-muted)] opacity-0 hover:opacity-100"
        )}
        style={FRAME_LABEL_STYLE}
      >
        {item.name}
      </div>

      {/* Frame body */}
      <div
        className={cn(
          "relative",
          isSelected && "outline outline-2 outline-[#4B57DB]"
        )}
        style={bodyStyle}
        onClick={handleBodyClick}
      >
        <ComposeDocumentViewV6
          tree={tree}
          breakpoint={activeBreakpoint}
          components={components}
          masterEditDirty={masterEditDirty}
          selectedNodeId={selectedNodeId}
          selectedNodeIds={selectedNodeIds}
          onSelectNode={handleNodeSelect}
          onToggleNodeSelection={handleToggleNodeSelection}
          onSetSelectedNodes={handleSetSelectedNodes}
          onUpdateContent={handleUpdateContent}
          onUpdateNodeStyle={handleUpdateNodeStyle}
          onPushHistory={handlePushHistory}
          onInsertSection={handleInsertSection}
          itemId={item.id}
          zoom={zoom}
          interactive
        />
      </div>
    </div>
  );
});
