"use client";

import React from "react";
import { RotateCcw } from "lucide-react";
import type { FrameItem } from "@/lib/canvas/unified-canvas-state";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import {
  ComposeDocumentViewV6,
  dispatchMotionReplay,
  exitAnyActiveTextEditingV6,
  treeHasReplayableMotion,
} from "./ComposeDocumentViewV6";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { findDesignNodeById, type DesignNode, type DesignNodeStyle, type TextSpan } from "@/lib/canvas/design-node";
import { splitCompositeId } from "@/lib/canvas/component-resolver";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import { isEditableVectorFrame, isVectorFrameItem, stripVectorBreakoutStyle } from "@/lib/canvas/pen-path";

type CanvasFrameProps = {
  item: FrameItem;
  zoom: number;
  activeTool?: string;
  isDragging?: boolean;
  isEditingVector?: boolean;
  onEditVector?: (itemId: string) => void;
  onPointerDown?: (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => void;
  onDrawComplete?: () => void;
};

const EMPTY_SELECTED_NODE_IDS: string[] = [];

export const CanvasFrame = React.memo(function CanvasFrame({
  item,
  zoom,
  activeTool = "select",
  isDragging,
  isEditingVector = false,
  onEditVector,
  onPointerDown,
  onDrawComplete,
}: CanvasFrameProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const isActive = useCanvasSelector((s) => s.selection.activeItemId === item.id);
  const activeBreakpoint = useCanvasSelector((s) => s.activeBreakpoint ?? "desktop");
  const components = useCanvasSelector((s) => s.components);
  const masterEditDirty = useCanvasSelector((s) => Boolean(s.masterEditSession?.dirty));
  const variableStore = useCanvasSelector((s) => s.variables ?? null);
  // Node selection only matters to the active item; other items select constants and skip it.
  const selectedNodeId = useCanvasSelector((s) => (isActive ? s.selection.selectedNodeId : null));
  const selectedNodeIds = useCanvasSelector((s) =>
    isActive ? s.selection.selectedNodeIds : EMPTY_SELECTED_NODE_IDS
  );
  const activeInteractionState = useCanvasSelector((s) =>
    isActive ? (s.activeInteractionState ?? "default") : "default"
  );

  const isVectorFrame = React.useMemo(() => isVectorFrameItem(item), [item]);
  const rawTree = React.useMemo(() => canvasItemToDesignNode(item), [item]);
  const resolvedTree = React.useMemo(
    () => resolveBreakpointTree(rawTree, activeBreakpoint),
    [rawTree, activeBreakpoint]
  );
  const effectiveWidth =
    isVectorFrame && typeof resolvedTree.style.width === "number"
      ? resolvedTree.style.width
      : item.width;
  const effectiveHeight =
    isVectorFrame && typeof resolvedTree.style.height === "number"
      ? resolvedTree.style.height
      : item.height;
  const tree = React.useMemo(() => {
    if (!isVectorFrame || !resolvedTree.children?.[0]) return resolvedTree;
    const child = resolvedTree.children[0];
    return {
      ...resolvedTree,
      style: {
        ...resolvedTree.style,
        width: effectiveWidth,
        height: effectiveHeight,
      },
      children: [
        {
          ...child,
          style: {
            ...stripVectorBreakoutStyle(child.style),
            width: effectiveWidth,
            height: effectiveHeight,
          },
        },
      ],
    };
  }, [effectiveHeight, effectiveWidth, isVectorFrame, resolvedTree]);

  const invZoom = 1 / Math.max(zoom, 0.25);
  const effectiveSelectedNodeId = isVectorFrame
    ? (isSelected && isActive ? tree.id : null)
    : (selectedNodeId ?? (isSelected && isActive ? tree.id : null));

  const hasReplayableMotion = React.useMemo(
    () => treeHasReplayableMotion(rawTree, activeBreakpoint, components),
    [rawTree, activeBreakpoint, components],
  );

  const handleNodeSelect = React.useCallback(
    (nodeId: string | null) => {
      if (isVectorFrame) {
        dispatch({ type: "SELECT_ITEM", itemId: item.id });
        return;
      }
      if (nodeId) {
        dispatch({ type: "SELECT_NODE", itemId: item.id, nodeId });
      } else {
        dispatch({ type: "SELECT_ITEM", itemId: item.id });
      }
    },
    [dispatch, isVectorFrame, item.id]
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

  const handleUpdateRichText = React.useCallback(
    (nodeId: string, text: string, richText: TextSpan[] | undefined) => {
      if (nodeId.includes("::")) {
        const [instanceId, masterNodeId] = splitCompositeId(nodeId);
        dispatch({
          type: "UPDATE_INSTANCE_OVERRIDE",
          itemId: item.id,
          instanceId,
          masterNodeId,
          override: {
            content: {
              text,
              richText: richText && richText.length > 0 ? richText : [],
            },
          },
        });
        return;
      }
      const existingContent = findDesignNodeById(rawTree, nodeId)?.content ?? {};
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

  const handleDiscardTextEdit = React.useCallback(
    (nodeId: string) => {
      dispatch({ type: "DELETE_SECTION", itemId: item.id, nodeId });
    },
    [dispatch, item.id]
  );

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: effectiveWidth,
      zIndex: item.zIndex,
      opacity: isEditingVector ? 0 : isDragging ? 0.6 : 1,
      pointerEvents: isEditingVector ? "none" : undefined,
      cursor: isDragging ? "grabbing" : undefined,
    }),
    [item.x, item.y, effectiveWidth, item.zIndex, isDragging, isEditingVector]
  );

  const hasFill =
    Boolean(item.style.background && item.style.background !== "transparent") ||
    Boolean(item.style.gradient) ||
    Boolean(item.style.coverImage);
  const hasBorder = Boolean(item.style.borderWidth && item.style.borderWidth > 0);
  const hasSurface = hasFill || hasBorder;
  const isEmptyTransparent =
    !hasSurface && (!item.children || item.children.length === 0);

  const bodyStyle = React.useMemo<React.CSSProperties>(
    () => ({
      width: effectiveWidth,
      height: effectiveHeight,
      boxShadow: hasSurface
        ? isDragging
          ? "var(--float-shadow)"
          : "var(--artboard-shadow)"
        : undefined,
    }),
    [effectiveWidth, effectiveHeight, hasSurface, isDragging]
  );

  const labelStyle = React.useMemo<React.CSSProperties>(
    () => ({
      position: "absolute",
      bottom: "100%",
      left: 0,
      transform: `scale(${invZoom})`,
      transformOrigin: "bottom left",
      paddingBottom: 4,
      color: isSelected || isActive ? "var(--accent-text)" : "var(--text-muted)",
    }),
    [invZoom, isSelected, isActive]
  );

  const replayStyle = React.useMemo<React.CSSProperties>(
    () => ({
      position: "absolute",
      bottom: "100%",
      right: 0,
      transform: `scale(${invZoom})`,
      transformOrigin: "bottom right",
      paddingBottom: 4,
      zIndex: 10,
    }),
    [invZoom]
  );

  const [isRenaming, setIsRenaming] = React.useState(false);
  const [draftName, setDraftName] = React.useState(item.name);
  const renameInputRef = React.useRef<HTMLInputElement>(null);
  const renameSettledRef = React.useRef(false);

  React.useEffect(() => {
    if (!isRenaming) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [isRenaming]);

  const startRename = React.useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    renameSettledRef.current = false;
    setDraftName(item.name);
    setIsRenaming(true);
  }, [item.name]);

  const commitRename = React.useCallback(() => {
    if (renameSettledRef.current) return;
    renameSettledRef.current = true;
    const trimmed = draftName.trim();
    setIsRenaming(false);
    if (trimmed && trimmed !== item.name) {
      dispatch({ type: "PUSH_HISTORY", description: "Renamed frame" });
      dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { name: trimmed } });
    } else {
      setDraftName(item.name);
    }
  }, [dispatch, draftName, item.id, item.name]);

  const cancelRename = React.useCallback(() => {
    if (renameSettledRef.current) return;
    renameSettledRef.current = true;
    setDraftName(item.name);
    setIsRenaming(false);
  }, [item.name]);

  const wasDraggedRef = React.useRef(false);
  React.useEffect(() => {
    if (isDragging) {
      wasDraggedRef.current = true;
    }
  }, [isDragging]);

  const handleWrapperPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      wasDraggedRef.current = false;
      // Let frame/text placement reach the canvas (or ComposeDocumentViewV6 for container frames)
      if (activeTool === "frame" || activeTool === "text") return;
      // Initiate drag if handler is provided
      if (onPointerDown) {
        onPointerDown(e, item.id, item.x, item.y);
        return;
      }
      // Fallback: only handle direct clicks on the frame wrapper (or anywhere on an atomic vector)
      if (!isVectorFrame && !(e.target as HTMLElement).dataset.canvasItemId) return;
      dispatch({ type: "SELECT_ITEM", itemId: item.id });
    },
    [activeTool, dispatch, isVectorFrame, item.id, item.x, item.y, onPointerDown]
  );

  const handleBodyClick = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (wasDraggedRef.current) {
        wasDraggedRef.current = false;
        return;
      }
      if (isVectorFrame || !(e.target as HTMLElement).closest("[data-node-id]")) {
        exitAnyActiveTextEditingV6();
        dispatch({
          type: "SELECT_ITEM",
          itemId: item.id,
          ...(isVectorFrame && e.shiftKey ? { addToSelection: true } : {}),
        });
      }
    },
    [dispatch, isVectorFrame, item.id]
  );

  const handleBodyDoubleClick = React.useCallback(
    (e: React.MouseEvent) => {
      if (activeTool !== "select" || !onEditVector) return;
      if (!isEditableVectorFrame(item)) return;
      e.stopPropagation();
      onEditVector(item.id);
    },
    [activeTool, item, onEditVector]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      data-vector-frame={isVectorFrame ? "true" : undefined}
      className="absolute"
      style={wrapperStyle}
      onPointerDown={handleWrapperPointerDown}
    >
      {/* Frame label — Figma-style counter-scaled header above the top-left corner (omitted on atomic vectors) */}
      {!isVectorFrame && (
        <div
          className="font-sans text-[11px] font-medium leading-none whitespace-nowrap select-none"
          style={labelStyle}
        >
          {isRenaming ? (
            <input
              ref={renameInputRef}
              type="text"
              value={draftName}
              aria-label="Frame name"
              onChange={(e) => setDraftName(e.target.value)}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onBlur={commitRename}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              className="min-w-[64px] rounded-[2px] border border-[var(--accent)] bg-[var(--topbar-bg)] px-1 py-0.5 font-sans text-[11px] font-medium leading-none text-[var(--text-primary)] outline-none"
              style={{ width: `${Math.max(draftName.length, item.name.length, 6) + 2}ch` }}
            />
          ) : (
            <span
              onDoubleClick={startRename}
              className="cursor-default"
            >
              {item.name}
            </span>
          )}
        </div>
      )}

      {hasReplayableMotion && (
        <div
          style={replayStyle}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            data-motion-replay-btn="true"
            aria-label="Replay motion"
            title="Replay animations"
            onClick={() => dispatchMotionReplay(item.id)}
            className="inline-flex h-[18px] cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] px-1.5 font-sans text-[10px] font-medium leading-none text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
          >
            <RotateCcw size={10} strokeWidth={1.75} aria-hidden />
            <span>Replay</span>
          </button>
        </div>
      )}

      {/* Frame body */}
      <div
        className="relative"
        style={bodyStyle}
        onClick={handleBodyClick}
        onDoubleClick={handleBodyDoubleClick}
      >
        {(isSelected || isActive || isEmptyTransparent || hasSurface) && (
          <SelectionOutlineOverlay
            color={
              isSelected || isActive
                ? "#4B57DB"
                : isEmptyTransparent
                  ? "var(--border-control)"
                  : "var(--border-subtle)"
            }
            zoom={zoom}
          />
        )}
        <ComposeDocumentViewV6
          tree={tree}
          breakpoint={activeBreakpoint}
          components={components}
          masterEditDirty={masterEditDirty}
          selectedNodeId={effectiveSelectedNodeId}
          selectedNodeIds={isVectorFrame ? EMPTY_SELECTED_NODE_IDS : selectedNodeIds}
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
          onInsertSection={isVectorFrame ? undefined : handleInsertSection}
          canvasTool={activeTool}
          onDrawComplete={onDrawComplete}
          isItemDragging={isDragging}
          variableStore={variableStore}
          activeInteractionState={activeInteractionState}
          hideRootSelectionChrome
          atomicRoot={isVectorFrame}
          itemId={item.id}
          zoom={zoom}
          interactive
        />
      </div>
    </div>
  );
});
