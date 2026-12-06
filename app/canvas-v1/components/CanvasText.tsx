"use client";

import React from "react";
import type { TextItem } from "@/lib/canvas/unified-canvas-state";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import { ComposeDocumentViewV6 } from "./ComposeDocumentViewV6";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { ENTER_TEXT_EDIT_MODE_EVENT } from "@/app/canvas-v1/hooks/useCanvasKeyboard";
import { findDesignNodeById, type DesignNodeStyle, type TextSpan } from "@/lib/canvas/design-node";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import { variablesToCssVars } from "@/lib/canvas/design-variables";

type CanvasTextProps = {
  item: TextItem;
  zoom: number;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => void;
};

const EMPTY_SELECTED_NODE_IDS: string[] = [];

export const CanvasText = React.memo(function CanvasText({ item, zoom, isDragging, onPointerDown }: CanvasTextProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const isActive = useCanvasSelector((s) => s.selection.activeItemId === item.id);
  const breakpoint = useCanvasSelector((s) => s.activeBreakpoint ?? "desktop");
  const components = useCanvasSelector((s) => s.components);
  const masterEditDirty = useCanvasSelector((s) => Boolean(s.masterEditSession?.dirty));
  const variableStore = useCanvasSelector((s) => s.variables ?? null);
  const cssVars = React.useMemo(() => variablesToCssVars(variableStore), [variableStore]);
  // Node selection only matters to the active item; other items select constants and skip it.
  const selectedNodeId = useCanvasSelector((s) => (isActive ? s.selection.selectedNodeId : null));
  const selectedNodeIds = useCanvasSelector((s) =>
    isActive ? s.selection.selectedNodeIds : EMPTY_SELECTED_NODE_IDS
  );
  const activeInteractionState = useCanvasSelector((s) =>
    isActive ? (s.activeInteractionState ?? "default") : "default"
  );

  const tree = React.useMemo(() => resolveBreakpointTree(canvasItemToDesignNode(item), breakpoint), [item, breakpoint]);
  const effectiveSelectedNodeId = selectedNodeId ?? (isSelected && isActive ? tree.id : null);

  // Auto-enter inline text edit mode immediately when a newly placed empty text item mounts
  const didAutoEditRef = React.useRef(false);
  const itemText = item.content?.text;
  React.useEffect(() => {
    if (didAutoEditRef.current) return;
    if (itemText === "" && isActive) {
      didAutoEditRef.current = true;
      const raf = requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(ENTER_TEXT_EDIT_MODE_EVENT, {
            detail: { itemId: item.id, nodeId: tree.id },
          })
        );
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [itemText, isActive, item.id, tree.id]);

  // Determine height: "hug" means height is not numeric — use minHeight only
  const computedHeight = typeof tree.style.height === "number" ? tree.style.height : undefined;
  const width = tree.style.width;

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
      const existingContent = findDesignNodeById(tree, nodeId)?.content ?? {};
      dispatch({
        type: "UPDATE_NODE",
        itemId: item.id,
        nodeId,
        changes: { content: { ...existingContent, [key]: value } },
      });
    },
    [dispatch, item.id, tree]
  );

  const handleUpdateRichText = React.useCallback(
    (nodeId: string, text: string, richText: TextSpan[] | undefined) => {
      const existingContent = findDesignNodeById(tree, nodeId)?.content ?? {};
      const nextContent = { ...existingContent, text };
      if (richText && richText.length > 0) {
        nextContent.richText = richText;
      } else {
        delete nextContent.richText;
      }
      dispatch({
        type: "UPDATE_NODE",
        itemId: item.id,
        nodeId,
        changes: { content: nextContent },
      });
    },
    [dispatch, item.id, tree]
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
    (desc: string, coalesceKey?: symbol) => {
      dispatch({
        type: "PUSH_HISTORY",
        description: desc,
        ...(coalesceKey ? { coalesceKey } : {}),
      });
    },
    [dispatch]
  );

  const handleRevertHistorySession = React.useCallback(
    (coalesceKey: symbol) => {
      dispatch({ type: "REVERT_HISTORY_SESSION", coalesceKey });
    },
    [dispatch]
  );

  const handleDropNoopHistory = React.useCallback(() => {
    dispatch({ type: "DROP_NOOP_HISTORY" });
  }, [dispatch]);

  const handleDiscardTextEdit = React.useCallback(() => {
    dispatch({ type: "REMOVE_ITEM", itemId: item.id });
    dispatch({ type: "DROP_NOOP_HISTORY" });
  }, [dispatch, item.id]);

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () =>
      ({
        ...cssVars,
        left: item.x,
        top: item.y,
        width: typeof width === "number" ? width : "max-content",
        minWidth: typeof width === "number" ? undefined : 16,
        height: computedHeight,
        minHeight: computedHeight ? undefined : 20,
        zIndex: item.zIndex,
        opacity: isDragging ? 0.6 : 1,
        cursor: isDragging ? "grabbing" : "text",
      }) as React.CSSProperties,
    [cssVars, item.x, item.y, width, computedHeight, item.zIndex, isDragging]
  );

  const handleWrapperPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest("[data-v6-text-editing='true']")) return;
      if (onPointerDown) {
        onPointerDown(e, item.id, item.x, item.y);
      }
    },
    [item.id, item.x, item.y, onPointerDown]
  );

  const handleWrapperClick = React.useCallback(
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
      onClick={handleWrapperClick}
    >
      {(isSelected || isActive) && <SelectionOutlineOverlay color="#4B57DB" zoom={zoom} />}
      <ComposeDocumentViewV6
        tree={tree}
        breakpoint={breakpoint}
        components={components}
        masterEditDirty={masterEditDirty}
        selectedNodeId={effectiveSelectedNodeId}
        selectedNodeIds={selectedNodeIds}
        onSelectNode={handleNodeSelect}
        onToggleNodeSelection={handleToggleNodeSelection}
        onSetSelectedNodes={handleSetSelectedNodes}
        onUpdateContent={handleUpdateContent}
        onUpdateRichText={handleUpdateRichText}
        onUpdateNodeStyle={handleUpdateNodeStyle}
        onPushHistory={handlePushHistory}
        onRevertHistorySession={handleRevertHistorySession}
        onDropNoopHistory={handleDropNoopHistory}
        onDiscardTextEdit={handleDiscardTextEdit}
        hideRootSelectionChrome
        canvasTool="select"
        itemId={item.id}
        isItemDragging={isDragging}
        variableStore={variableStore}
        activeInteractionState={activeInteractionState}
        zoom={zoom}
        interactive
      />
    </div>
  );
});
