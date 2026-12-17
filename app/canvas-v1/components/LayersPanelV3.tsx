"use client";

/**
 * V3 Layers Panel — grouped collapsible tree for the unified canvas.
 * Groups, in order: Site (artboards with page tree), Canvas (loose frame/text items),
 * References, Notes, Code.
 */

import { screenIdForArtboard } from "@/lib/taste/preferences";
import * as React from "react";
import {
  ChevronRight, Layout, Type,
  AlignLeft, RectangleHorizontal, Grid3X3, Star, MessageSquare,
  CreditCard, Layers, StickyNote, Diamond, X, Code, Eye, EyeOff,
} from "lucide-react";
import {
  IconArtboardFrame,
  IconButtonCapsule,
  IconDesktopDevice,
  IconDividerLine,
  IconFrameBox,
  IconGrid4,
  IconImageHorizon,
  IconInputField,
  IconMobileDevice,
  IconSketchBrush,
  IconStackH,
  IconStackV,
  IconTextSerif,
  IconVectorPen,
} from "./EditorIcons";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { BREAKPOINT_WIDTHS, isDesignNodeTree } from "@/lib/canvas/compose";
import { artboardBreakpoint as resolveArtboardBreakpoint } from "@/lib/canvas/responsive-tree";
import type { PageNode } from "@/lib/canvas/compose";
import type { DesignNode } from "@/lib/canvas/design-node";
import { findDesignNodeParent, findDesignNodeById } from "@/lib/canvas/design-node";
import { DesignNodeContextMenu } from "./DesignNodeContextMenu";
import type { ArtboardItem, ReferenceItem, NoteItem, FrameItem, TextItem, CodeItem, SketchItem } from "@/lib/canvas/unified-canvas-state";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { createMoodboardReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { isValidSketchTarget } from "@/lib/canvas/sketch-path";
import { isVectorFrameItem } from "@/lib/canvas/pen-path";
import { toPng } from "html-to-image";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import { useLayersDragReorder, type DropTarget } from "@/app/canvas-v1/hooks/useLayersDragReorder";
import { resolveTree, isInstanceChild, findMaster, splitCompositeId, computeComponentsResolveEpoch } from "@/lib/canvas/component-resolver";
import { isBuiltinMasterId } from "@/lib/canvas/component-builtins";
import type { ComponentMaster } from "@/lib/canvas/design-node";
import {
  getInstanceRootSourceId,
  instanceRefHasAnyOverrides,
  isResolvedInstanceSubtreeRoot,
  resolvedLayerNodeHasOverride,
} from "@/lib/canvas/component-override-utils";
import { buildSectionContext } from "@/lib/canvas/section-context-builder";
import { buildDesignTreeSectionPrompt } from "@/lib/canvas/design-tree-prompt";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { getProjectState } from "@/lib/project-store";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";

/** Surgical accent selection — tinted surface + crisp 2px left bar (no solid blue slabs) */
const LAYER_ROW_SELECTED =
  "bg-[var(--ed-field)] font-medium text-[var(--ed-text)] shadow-[var(--ed-shadow-row)] ring-[1.5px] ring-inset ring-[var(--accent)]";

/** Active artboard / breakpoint row — matches precision tree surgical highlight */
const LAYER_ROW_ARTBOARD_SELECTED =
  "bg-[var(--ed-field)] font-medium text-[var(--ed-text)] shadow-[var(--ed-shadow-row)]";

/** Unselected tree row base state */
const LAYER_ROW_DEFAULT =
  "text-[var(--text-secondary)] hover:bg-[var(--ed-field)] hover:text-[var(--text-primary)]";

// ─── Helper: Get all ancestor IDs of a node ──────────────────────────────────

function getAncestors(nodeId: string, root: DesignNode): string[] {
  const ancestors: string[] = [];
  
  function findPath(node: DesignNode, targetId: string, path: string[]): boolean {
    if (node.id === targetId) {
      ancestors.push(...path);
      return true;
    }
    
    if (node.children) {
      for (const child of node.children) {
        if (findPath(child, targetId, [...path, node.id])) {
          return true;
        }
      }
    }
    
    return false;
  }
  
  findPath(root, nodeId, []);
  return ancestors;
}

// ─── Node type → icon ────────────────────────────────────────────────────────

function NodeIcon({ type, selected }: { type: PageNode["type"]; selected?: boolean }) {
  const cls = cn("shrink-0", selected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]");
  const props = { size: 12, strokeWidth: 1.5, className: cls } as const;
  switch (type) {
    case "page": return <Layout {...props} />;
    case "section": return <Layers {...props} />;
    case "heading": return <Type {...props} />;
    case "paragraph": return <AlignLeft {...props} />;
    case "button": case "button-row": return <RectangleHorizontal {...props} />;
    case "feature-grid": case "feature-card": return <Grid3X3 {...props} />;
    case "metric-row": case "metric-item": return <Star {...props} />;
    case "testimonial-grid": case "testimonial-card": return <MessageSquare {...props} />;
    case "pricing-grid": case "pricing-tier": return <CreditCard {...props} />;
    default: return <Layout {...props} />;
  }
}

function formatLabel(node: PageNode): string {
  const content = node.content?.text || node.content?.label || node.name;
  return content.length > 28 ? `${content.slice(0, 28)}…` : content;
}

// ─── DesignNode type → icon ─────────────────────────────────────────────────

function DesignNodeIcon({ node, active }: { node: DesignNode; active?: boolean }) {
  const cls = cn(
    "shrink-0",
    active ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]"
  );
  const props = { size: 13, strokeWidth: 1.1, className: cls } as const;
  switch (node.type) {
    case "frame": {
      if (node.style?.display === "grid") return <IconGrid4 {...props} />;
      if (node.style?.flexDirection === "row") return <IconStackH {...props} />;
      return <IconStackV {...props} />;
    }
    case "text": return <IconTextSerif {...props} />;
    case "image": return <IconImageHorizon {...props} />;
    case "button": return <IconButtonCapsule {...props} />;
    case "divider": return <IconDividerLine {...props} />;
    case "input": return <IconInputField {...props} />;
    case "svg":
    case "icon": return <IconVectorPen {...props} />;
    default: return <IconFrameBox {...props} />;
  }
}

// Names the factories, the starter canvas, the generator prompt examples and the "T" tool give
// text-bearing nodes when nobody chose one ("Text", "Text 2", "Button", "Label", "Link", or the
// node's own type). A row with one of these shows its content instead, the way Figma auto-names
// text layers. Display only: the stored name is untouched, and any other name is shown as is.
const DEFAULT_TEXT_LAYER_NAME = /^(?:text|button|label|link)(?:\s+\d+)?$/i;
const CONTENT_LABEL_MAX = 32;

function isDefaultTextLayerName(name: string | undefined, type: string): boolean {
  const trimmed = (name ?? "").trim();
  return trimmed === "" || trimmed.toLowerCase() === type.toLowerCase() || DEFAULT_TEXT_LAYER_NAME.test(trimmed);
}

function truncateLabel(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max).trimEnd()}…` : label;
}

/** The label a layer row shows: its name, or its text content when the name is a default. */
function deriveLayerLabel(
  name: string | undefined,
  type: string,
  content: DesignNode["content"] | undefined,
  fallback: string,
): string {
  if (!isDefaultTextLayerName(name, type)) return truncateLabel(name!.trim(), 28);
  const text = (content?.text || content?.label || "").replace(/\s+/g, " ").trim();
  if (text) return truncateLabel(text, CONTENT_LABEL_MAX);
  return name?.trim() || fallback;
}

function formatDesignNodeLabel(node: DesignNode): string {
  return deriveLayerLabel(node.name, node.type, node.content, node.type);
}

// ─── Drop Indicator ─────────────────────────────────────────────────────────

function DropIndicatorLine() {
  return (
    <div className="pointer-events-none mx-1 h-[2px] rounded-full bg-[var(--accent)]" />
  );
}

// ─── Instance context menu (inline, for instance root / child nodes) ─────────

function InstanceContextMenu({
  node,
  position,
  isInstanceRoot,
  onEditMaster,
  onDetach,
  onResetAll,
  onDelete,
  onResetOverride,
  onCopy,
  onDismiss,
}: {
  node: DesignNode;
  position: { x: number; y: number };
  isInstanceRoot: boolean;
  onEditMaster: () => void;
  onDetach: () => void;
  onResetAll: () => void;
  onDelete: () => void;
  onResetOverride: () => void;
  onCopy: () => void;
  onDismiss: () => void;
}) {
  const menuRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let x = position.x;
    let y = position.y;
    if (rect.right > window.innerWidth - pad) x = window.innerWidth - rect.width - pad;
    if (rect.bottom > window.innerHeight - pad) y = window.innerHeight - rect.height - pad;
    if (x < pad) x = pad;
    if (y < pad) y = pad;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }, [position]);

  React.useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) { if (e.key === "Escape") onDismiss(); }
    function handleMouseDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onDismiss();
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown, true);
    };
  }, [onDismiss]);

  return (
    <div
      ref={menuRef}
      className="fixed z-[9999] min-w-[180px] editor-menu py-1"
      style={{ left: position.x, top: position.y }}
    >
      <div className="px-3 py-1 text-[12px] text-[var(--text-muted)]">
        {isInstanceRoot ? "Instance" : "Instance Child"} · {node.name}
      </div>
      <div className="my-1 h-px bg-[var(--border-subtle)]" />
      {isInstanceRoot ? (
        <>
          <InstanceContextMenuItem label="Edit Master" onClick={() => { onEditMaster(); onDismiss(); }} />
          <InstanceContextMenuItem label="Detach Instance" onClick={() => { onDetach(); onDismiss(); }} />
          <InstanceContextMenuItem label="Reset All Overrides" onClick={() => { onResetAll(); onDismiss(); }} />
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          <InstanceContextMenuItem label="Delete" onClick={() => { onDelete(); onDismiss(); }} danger />
        </>
      ) : (
        <>
          <InstanceContextMenuItem label="Reset Override" onClick={() => { onResetOverride(); onDismiss(); }} />
          <InstanceContextMenuItem label="Copy" onClick={() => { onCopy(); onDismiss(); }} />
        </>
      )}
    </div>
  );
}

function InstanceContextMenuItem({
  label,
  onClick,
  danger,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={cn(
        "flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-[12px] transition-colors",
        danger
          ? "text-[var(--destructive)] hover:bg-[var(--destructive)]/10"
          : "text-[var(--text-primary)] hover:bg-[var(--inspector-control-bg)]"
      )}
    >
      {label}
    </button>
  );
}

// ─── Recursive DesignNode Tree Node ─────────────────────────────────────────

function DesignTreeNode({
  node, depth, selectedNodeId, selectedNodeIds, itemId, parentId, index,
  onSelectNode, onContextMenu, dispatch,
  draggedId, dropTarget, isValidDrop, onDragPointerDown,
  sourceTree, components,
  expandedNodeIds, onToggleExpanded,
  getNodeDepth,
}: {
  node: DesignNode; depth: number; selectedNodeId: string | null;
  selectedNodeIds: string[]; itemId: string;
  parentId: string; index: number;
  onSelectNode: (itemId: string, nodeId: string) => void;
  onContextMenu?: (node: DesignNode, itemId: string, event: React.MouseEvent) => void;
  dispatch: React.Dispatch<{ type: "TOGGLE_NODE_SELECTION"; itemId: string; nodeId: string }>;
  draggedId: string | null;
  dropTarget: DropTarget | null;
  isValidDrop: boolean;
  onDragPointerDown: (e: React.PointerEvent, nodeId: string, parentId: string) => void;
  sourceTree: DesignNode;
  components: ComponentMaster[];
  expandedNodeIds: Set<string>;
  onToggleExpanded: (nodeId: string) => void;
  getNodeDepth: (nodeId: string) => number;
}) {
  const hasChildren = node.children && node.children.length > 0;
  const expanded = expandedNodeIds.has(node.id);
  const isPrimary = selectedNodeId === node.id;
  const isSecondary = !isPrimary && selectedNodeIds.includes(node.id);
  const isDragged = draggedId === node.id;

  // ── Instance detection ──
  // For resolved nodes, composite IDs (with "::") indicate instance children.
  // Instance roots are detected by looking up the source tree.
  const isInsideInstance = isInstanceChild(node.id);
  const sourceNodeId = isInsideInstance ? splitCompositeId(node.id)[0] : node.id;
  const sourceNode = React.useMemo(
    () => findDesignNodeById(sourceTree, sourceNodeId),
    [sourceTree, sourceNodeId]
  );
  const isResolvedInstanceRoot = isResolvedInstanceSubtreeRoot(node.id, sourceTree, components);
  const isInstanceRoot =
    (!isInsideInstance && !!sourceNode?.componentRef) || isResolvedInstanceRoot;
  const dimAsInstanceChild = isInsideInstance && !isResolvedInstanceRoot;
  const master = sourceNode?.componentRef
    ? findMaster(components, sourceNode.componentRef.masterId)
    : null;
  const masterName = master?.name ?? null;
  const isStale =
    isInstanceRoot && sourceNode?.componentRef && master
      ? sourceNode.componentRef.masterVersion < master.version
      : false;
  const showOverrideDot =
    (isInstanceRoot &&
      !!sourceNode?.componentRef &&
      instanceRefHasAnyOverrides(sourceNode.componentRef)) ||
    resolvedLayerNodeHasOverride(node.id, sourceTree);

  // Show drop indicator above this row when drop target index matches this row's index
  const showDropAbove =
    dropTarget !== null &&
    dropTarget.parentId === parentId &&
    dropTarget.index === index;

  // Check if this row is the drop target's parent target (middle zone on valid frame)
  const isParentTarget =
    draggedId !== null &&
    dropTarget !== null &&
    dropTarget.parentId === node.id &&
    node.id !== draggedId;

  // Check if this row is being hovered as an invalid parent target
  const isInvalidParentTarget =
    draggedId !== null &&
    dropTarget !== null &&
    dropTarget.parentId === node.id &&
    !isValidDrop &&
    node.id !== draggedId;

  // Container types that can accept children
  const isContainer = node.type === "frame" || node.isGroup === true;

  const rowOpacity = isDragged ? 0.4 : dimAsInstanceChild ? 0.6 : isInvalidParentTarget ? 0.5 : 1;

  return (
    <>
      {showDropAbove && <DropIndicatorLine />}
      <button
        type="button"
        role="treeitem"
        aria-selected={isPrimary || isSecondary}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-level={depth}
        data-layer-id={node.id}
        data-layer-node-id={node.id}
        data-layer-parent-id={parentId}
        data-layer-index={index}
        onClick={(e) => {
          // Don't fire click if we were just dragging
          if (draggedId) return;
          if (e.shiftKey) {
            dispatch({ type: "TOGGLE_NODE_SELECTION", itemId, nodeId: node.id });
          } else {
            onSelectNode(itemId, node.id);
          }
        }}
        onPointerDown={(e) => {
          // Suppress drag for any resolved instance subtree row (ids are composite)
          if (isInsideInstance) return;
          onDragPointerDown(e, node.id, parentId);
        }}
        onContextMenu={(e) => onContextMenu?.(node, itemId, e)}
        className={cn(
          "group flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
          isPrimary
            ? LAYER_ROW_SELECTED
            : isSecondary
              ? "bg-[var(--ed-field)] text-[var(--ed-text)] shadow-[var(--ed-shadow-row)] ring-[1.5px] ring-inset ring-[var(--accent)]"
              : isParentTarget && isContainer && isValidDrop
                ? "bg-[var(--ed-field)] text-[var(--text-primary)] shadow-[var(--ed-shadow-row)] ring-1 ring-[var(--accent)]/35"
                : LAYER_ROW_DEFAULT
        )}
        style={{ opacity: rowOpacity }}
      >
        {hasChildren && (
          <span
            data-layer-toggle="true"
            onClick={(e) => { e.stopPropagation(); onToggleExpanded(node.id); }}
            className={cn(
              "-ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] transition-colors",
              isPrimary
                ? "text-[var(--ed-icon)] hover:bg-[var(--ed-group)]"
                : "text-[var(--text-muted)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
            )}
          >
            <ChevronRight
              size={11}
              strokeWidth={1.6}
              className={cn("transition-transform duration-150", expanded && "rotate-90")}
            />
          </span>
        )}
        {isInstanceRoot
          ? (
              <Diamond
                className={cn("shrink-0", isPrimary ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")}
                size={12}
                strokeWidth={1.5}
              />
            )
          : <DesignNodeIcon node={node} active={isPrimary || isSecondary} />
        }
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[12px] leading-none",
            isPrimary ? "font-medium text-[var(--ed-text)]" : isSecondary ? "text-[var(--ed-text)]" : ""
          )}
        >
          {formatDesignNodeLabel(node)}
          {isInstanceRoot && masterName && (
            <span className="font-normal text-[var(--text-muted)]">
              {" "}
              · {masterName}
            </span>
          )}
        </span>
        {showOverrideDot && (
          <span
            className="mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
            title="Local overrides"
          />
        )}
        {isStale && (
          <span
            className="mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#FBBF24]"
            title="Component is stale — master has been updated"
          />
        )}
        {node.isGroup && (
          <span className="ml-auto font-mono text-[10.5px] text-[var(--text-muted)]">
            Group
          </span>
        )}
        {isPrimary && selectedNodeIds.length > 1 && (
          <span className="ml-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1 py-0.5 text-[12px] text-[var(--text-muted)]">
            primary
          </span>
        )}
        {/* Invalid parent target indicator */}
        {isInvalidParentTarget && !isContainer && (
          <X className="shrink-0 text-[var(--destructive)]" size={12} strokeWidth={1.75} />
        )}
      </button>
      {expanded && hasChildren && (
        <div role="group" className="ml-2.5 space-y-0.5 pl-1.5">
          {node.children!.map((child, childIdx) => (
            <DesignTreeNode
              key={child.id} node={child} depth={depth + 1}
              selectedNodeId={selectedNodeId} selectedNodeIds={selectedNodeIds}
              itemId={itemId} parentId={node.id} index={childIdx}
              onSelectNode={onSelectNode} onContextMenu={onContextMenu} dispatch={dispatch}
              draggedId={draggedId} dropTarget={dropTarget} isValidDrop={isValidDrop} onDragPointerDown={onDragPointerDown}
              sourceTree={sourceTree} components={components}
              expandedNodeIds={expandedNodeIds} onToggleExpanded={onToggleExpanded}
              getNodeDepth={getNodeDepth}
            />
          ))}
        </div>
      )}
      {/* Drop indicator after last sibling */}
      {dropTarget !== null &&
        dropTarget.parentId === parentId &&
        dropTarget.index === index + 1 && (
          <DropIndicatorLine />
        )}
      {/* Drop indicator when this row's parent is the drop target and drop is after last sibling */}
      {dropTarget !== null &&
        parentId === dropTarget.parentId &&
        dropTarget.index === index + 1 &&
        !node.children?.length && (
          <DropIndicatorLine />
        )}
    </>
  );
}

function BreakpointIcon({
  bp,
  selected,
}: {
  bp: ArtboardItem["breakpoint"];
  selected?: boolean;
}) {
  const props = {
    size: 13,
    strokeWidth: 1.1,
    className: cn(
      "shrink-0",
      selected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]",
    ),
  } as const;
  if (bp === "mobile") return <IconMobileDevice {...props} />;
  return <IconDesktopDevice {...props} />;
}

// ─── Recursive Tree Node ─────────────────────────────────────────────────────

function TreeNode({
  node, depth, selectedNodeId, itemId, onSelectNode,
}: {
  node: PageNode; depth: number; selectedNodeId: string | null;
  itemId: string; onSelectNode: (itemId: string, nodeId: string) => void;
}) {
  const hasChildren = node.children && node.children.length > 0;
  const [expanded, setExpanded] = React.useState(depth < 2);
  const isSelected = selectedNodeId === node.id;

  return (
    <>
      <button
        type="button"
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-level={depth}
        data-layer-id={node.id}
        onClick={() => onSelectNode(itemId, node.id)}
        className={cn(
          "group flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
          isSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT
        )}
      >
        {hasChildren && (
          <span
            data-layer-toggle="true"
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
            className={cn(
              "-ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] transition-colors",
              "text-[var(--ed-icon)] hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]"
            )}
          >
            <ChevronRight
              size={11}
              strokeWidth={1.6}
              className={cn("transition-transform duration-150", expanded && "rotate-90")}
            />
          </span>
        )}
        <NodeIcon type={node.type} selected={isSelected} />
        <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-none", isSelected && "font-medium text-[var(--ed-text)]")}>
          {formatLabel(node)}
        </span>
      </button>
      {expanded && hasChildren && (
        <div role="group" className="ml-2.5 space-y-0.5 pl-1.5">
          {node.children!.map((child) => (
            <TreeNode key={child.id} node={child} depth={depth + 1} selectedNodeId={selectedNodeId} itemId={itemId} onSelectNode={onSelectNode} />
          ))}
        </div>
      )}
    </>
  );
}

// ─── Collapsible Group ───────────────────────────────────────────────────────

function Group({ label, count, defaultOpen, children }: {
  label: string; count?: number; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen ?? true);
  return (
    <div className="editor-group mb-1.5 p-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] font-medium text-[var(--ed-text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        <ChevronRight
          size={11}
          strokeWidth={1.6}
          className={cn("shrink-0 text-[var(--text-muted)] transition-transform duration-150", open && "rotate-90")}
        />
        <span className="truncate">{label}</span>
        {typeof count === "number" && (
          <span className="ml-auto shrink-0 rounded-[4px] bg-[var(--ed-field)] px-1.5 text-[12px] font-normal tabular-nums leading-5 text-[var(--text-muted)]">
            {count}
          </span>
        )}
      </button>
      {open && <div className="space-y-0.5 pb-1">{children}</div>}
    </div>
  );
}

// ─── Artboard Design Tree (sub-component so useMemo is valid) ────────────────

function ArtboardDesignTree({
  artboard,
  components,
  selectedNodeId,
  selectedNodeIds,
  onSelectNode,
  onContextMenu,
  dispatch,
  draggedId,
  dropTarget,
  isValidDrop,
  onDragPointerDown,
  expandedNodeIds,
  onToggleExpanded,
  getNodeDepth,
  masterEditDirty,
}: {
  artboard: ArtboardItem;
  components: ComponentMaster[];
  masterEditDirty: boolean;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  onSelectNode: (itemId: string, nodeId: string) => void;
  onContextMenu?: (node: DesignNode, itemId: string, event: React.MouseEvent) => void;
  dispatch: React.Dispatch<{ type: "TOGGLE_NODE_SELECTION"; itemId: string; nodeId: string }>;
  draggedId: string | null;
  dropTarget: DropTarget | null;
  isValidDrop: boolean;
  onDragPointerDown: (e: React.PointerEvent, nodeId: string, parentId: string) => void;
  expandedNodeIds: Set<string>;
  onToggleExpanded: (nodeId: string) => void;
  getNodeDepth: (nodeId: string) => number;
}) {
  const sourceTree = artboard.pageTree as DesignNode;
  const componentsEpoch = computeComponentsResolveEpoch(components);
  const resolvedTree = React.useMemo(
    () => resolveTree(sourceTree, components),
    [sourceTree, components, componentsEpoch, masterEditDirty]
  );

  if (!resolvedTree.children?.length) return null;

  return (
    <div role="group" className="ml-2.5 mt-0.5 space-y-0.5 pl-1.5">
      {resolvedTree.children.map((child, childIdx) => (
        <DesignTreeNode
          key={child.id}
          node={child}
          depth={2}
          selectedNodeId={selectedNodeId}
          selectedNodeIds={selectedNodeIds}
          itemId={artboard.id}
          parentId={resolvedTree.id}
          index={childIdx}
          onSelectNode={onSelectNode}
          onContextMenu={onContextMenu}
          dispatch={dispatch}
          draggedId={draggedId}
          dropTarget={dropTarget}
          isValidDrop={isValidDrop}
          onDragPointerDown={onDragPointerDown}
          sourceTree={sourceTree}
          components={components}
          expandedNodeIds={expandedNodeIds}
          onToggleExpanded={onToggleExpanded}
          getNodeDepth={getNodeDepth}
        />
      ))}
    </div>
  );
}

// ─── Canvas Item Design Tree (for FrameItems with children) ─────────────────

function CanvasItemDesignTree({
  item,
  components,
  selectedNodeId,
  selectedNodeIds,
  onSelectNode,
  onContextMenu,
  dispatch,
  draggedId,
  dropTarget,
  isValidDrop,
  onDragPointerDown,
  expandedNodeIds,
  onToggleExpanded,
  getNodeDepth,
  masterEditDirty,
}: {
  item: FrameItem;
  components: ComponentMaster[];
  masterEditDirty: boolean;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  onSelectNode: (itemId: string, nodeId: string) => void;
  onContextMenu?: (node: DesignNode, itemId: string, event: React.MouseEvent) => void;
  dispatch: React.Dispatch<{ type: "TOGGLE_NODE_SELECTION"; itemId: string; nodeId: string }>;
  draggedId: string | null;
  dropTarget: DropTarget | null;
  isValidDrop: boolean;
  onDragPointerDown: (e: React.PointerEvent, nodeId: string, parentId: string) => void;
  expandedNodeIds: Set<string>;
  onToggleExpanded: (nodeId: string) => void;
  getNodeDepth: (nodeId: string) => number;
}) {
  const sourceTree = canvasItemToDesignNode(item);
  const componentsEpoch = computeComponentsResolveEpoch(components);
  const resolvedTree = React.useMemo(
    () => resolveTree(sourceTree, components),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    masterEditDirty ? [sourceTree, components] : [sourceTree, componentsEpoch]
  );

  if (!resolvedTree.children?.length) return null;

  return (
    <div role="group" className="ml-2.5 mt-0.5 space-y-0.5 pl-1.5">
      {resolvedTree.children.map((child, childIdx) => (
        <DesignTreeNode
          key={child.id}
          node={child}
          depth={2}
          selectedNodeId={selectedNodeId}
          selectedNodeIds={selectedNodeIds}
          itemId={item.id}
          parentId={resolvedTree.id}
          index={childIdx}
          onSelectNode={onSelectNode}
          onContextMenu={onContextMenu}
          dispatch={dispatch}
          draggedId={draggedId}
          dropTarget={dropTarget}
          isValidDrop={isValidDrop}
          onDragPointerDown={onDragPointerDown}
          sourceTree={sourceTree}
          components={components}
          expandedNodeIds={expandedNodeIds}
          onToggleExpanded={onToggleExpanded}
          getNodeDepth={getNodeDepth}
        />
      ))}
    </div>
  );
}

// ─── Main Panel ──────────────────────────────────────────────────────────────

export function LayersPanelV3({
  projectId,
  embedded,
  onFocusItems,
  onFitScreens,
}: {
  projectId?: string;
  onFocusItems?: (ids: string[]) => void;
  onFitScreens?: () => void;
  /** When true, omit panel header (tabs live in EditorLeftPanel) and fill parent width. */
  embedded?: boolean;
}) {
  const { state, dispatch } = useCanvas();
  const activeBreakpoint = state.activeBreakpoint ?? "desktop";
  const { items, selection, components } = state;
  const masterEditDirty = Boolean(state.masterEditSession?.dirty);

  // ── Track expanded node IDs for auto-expand on deep selection ───────────────
  const [expandedNodeIds, setExpandedNodeIds] = React.useState<Set<string>>(new Set());
  
  const selectedNodeId = selection.selectedNodeId;
  
  // ── Active artboard for ancestor lookup ─────────────────────────────────────
  const activeArtboard = React.useMemo(() => {
    if (!selection.activeItemId) return null;
    return items.find((i): i is ArtboardItem => 
      i.kind === "artboard" && i.id === selection.activeItemId
    ) || null;
  }, [items, selection.activeItemId]);

  const activeLayerTree = React.useMemo(() => {
    if (!selection.activeItemId) return null;

    const activeItem = items.find((i) => i.id === selection.activeItemId);
    if (!activeItem) return null;

    if (activeItem.kind === "artboard" && isDesignNodeTree(activeItem.pageTree)) {
      return resolveTree(activeItem.pageTree as DesignNode, components);
    }

    if (activeItem.kind === "frame") {
      return resolveTree(canvasItemToDesignNode(activeItem), components);
    }

    return null;
  }, [components, items, selection.activeItemId]);

  // ── Auto-expand ancestors (artboard) and scroll layers row into view ────────
  React.useEffect(() => {
    if (selectedNodeId && activeLayerTree) {
      const ancestors = getAncestors(selectedNodeId, activeLayerTree);

      setExpandedNodeIds((prev) => {
        const next = new Set(prev);
        let changed = false;
        ancestors.forEach((id) => {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }

    const scrollTargetId = selectedNodeId ?? selection.activeItemId;
    if (!scrollTargetId) return;

    setTimeout(() => {
      const rowElement = document.querySelector(`[data-layer-id="${scrollTargetId}"]`);
      if (rowElement) {
        rowElement.scrollIntoView({ behavior: "smooth", block: "center" });
        rowElement.classList.add("highlight-pulse");
        setTimeout(() => {
          rowElement.classList.remove("highlight-pulse");
        }, 300);
      }
    }, 50);
  }, [selectedNodeId, activeLayerTree, selection.activeItemId]);

  const handleToggleExpanded = React.useCallback((nodeId: string) => {
    setExpandedNodeIds(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  const artboards = items.filter((i): i is ArtboardItem => i.kind === "artboard");
  const refs = items.filter((i): i is ReferenceItem => i.kind === "reference");
  const references = refs.filter((ref) => !isCapturedPageReference(ref));
  const screens = refs.filter(isCapturedPageReference);
  const notes = items.filter((i): i is NoteItem => i.kind === "note");
  const codeItems = items.filter((i): i is CodeItem => i.kind === "code");
  const sketchItems = items.filter((i): i is SketchItem => i.kind === "sketch");
  const canvasDesignItems = items.filter(
    (i): i is FrameItem | TextItem => i.kind === "frame" || i.kind === "text"
  );

  // Preserve every route at a breakpoint, in canvas order.
  const orderedArtboards = ["desktop", "mobile"].flatMap((bp) =>
    artboards.filter((artboard) => artboard.breakpoint === bp),
  );

  const handleSelectItem = (itemId: string) => {
    dispatch({ type: "SELECT_ITEM", itemId });
  };

  const handleSelectNode = (itemId: string, nodeId: string) => {
    dispatch({ type: "SELECT_NODE", itemId, nodeId });
  };

  // ── Section regeneration ──
  const handleSectionRegenerate = React.useCallback(
    async (itemId: string, nodeId: string, intent: "more-like-this" | "different-approach", direction?: string) => {
      const item = state.items.find((i) => i.id === itemId);
      if (!item) return;

      const tree = getNodeTree(item);
      if (!tree?.children) return;

      // Build sibling context
      const context = buildSectionContext(tree.children, nodeId);

      // Get taste profile and tokens from project state
      let tasteProfile = null;
      let tokens = {} as DesignSystemTokens;
      if (projectId) {
        try {
          const ps = getProjectState(projectId);
          tasteProfile = ps.canvas?.tasteProfile ?? null;
          tokens = (ps.canvas?.designTokens ?? {}) as DesignSystemTokens;
        } catch {}
      }

      if (item.kind === "artboard") {
        dispatch({
          type: "RECORD_DESIGN_SIGNAL",
          signal: { kind: "section-regenerate", screenId: screenIdForArtboard(item, state.items), sectionName: context.targetName, intent: intent === "different-approach" ? "different" : "similar" },
        });
      }

      // Push history before replacement
      dispatch({ type: "PUSH_HISTORY", description: `Regenerate section: ${context.targetName}` });

      try {
        // Build the section prompt
        const sectionPrompt = buildDesignTreeSectionPrompt(
          tokens,
          context.targetName,
          { above: context.above, below: context.below },
          { intent, tasteProfile, direction }
        );

        // Call generation API
        const res = await fetch("/api/canvas/generate-component", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: sectionPrompt,
            tokens,
            regenerationIntent: intent,
            useDesignNode: true,
            mode: "single",
          }),
        });

        if (!res.ok) throw new Error("Section regeneration failed");
        const data = await res.json();

        // Extract the generated section
        const variant = data.variants?.[0];
        if (!variant?.pageTree) throw new Error("No section generated");

        // The API returns a full tree — extract the section
        let sectionTree = variant.pageTree;
        if (sectionTree.type === "frame" && sectionTree.children?.length === 1 && sectionTree.name === "Root") {
          sectionTree = sectionTree.children[0];
        }

        // Replace the section
        dispatch({
          type: "REPLACE_SECTION",
          itemId,
          nodeId,
          replacement: sectionTree,
        });
      } catch (err) {
        console.error("[Section Regen]", err);
      }
    },
    [state.items, dispatch, projectId],
  );

  // ── Use as Reference ──
  const handleUseAsReference = React.useCallback(
    async (itemId: string, nodeId: string, nodeName: string) => {
      try {
        const nodeEl = document.querySelector(`[data-node-id="${nodeId}"]`) as HTMLElement;
        if (!nodeEl) {
          console.error("[UseAsRef] Node element not found:", nodeId);
          return;
        }

        await document.fonts.ready;

        const dataUrl = await toPng(nodeEl, {
          pixelRatio: 2,
          cacheBust: true,
        });

        const maxZ = state.items.reduce((max, item) => Math.max(max, item.zIndex), 0);

        const refId = `ref-${Math.random().toString(36).slice(2, 10)}`;
        dispatch({ type: "PUSH_HISTORY", description: "Use as Reference" });
        dispatch({
          type: "ADD_ITEM",
          item: createMoodboardReferenceItem({
            id: refId,
            imageUrl: dataUrl,
            title: nodeName || "Generated Section",
            source: "generated" as const,
            naturalWidth: nodeEl.offsetWidth || 300,
            naturalHeight: nodeEl.offsetHeight || 200,
            existingItems: state.items,
            zIndex: maxZ + 1,
            weight: "primary" as const,
          }),
        });
      } catch (err) {
        console.error("[UseAsRef] Screenshot failed:", err);
      }
    },
    [state.items, dispatch],
  );

  // ── DesignNode context menu ──
  const [dnContextMenu, setDnContextMenu] = React.useState<{
    node: DesignNode;
    itemId: string;
    position: { x: number; y: number };
  } | null>(null);

  // ── Instance context menu ──
  const [instanceContextMenu, setInstanceContextMenu] = React.useState<{
    node: DesignNode;
    itemId: string;
    position: { x: number; y: number };
    isInstanceRoot: boolean;
  } | null>(null);

  const handleDesignNodeContextMenu = React.useCallback(
    (node: DesignNode, itemId: string, event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "SELECT_NODE", itemId, nodeId: node.id });

      // Route to instance context menu for instance roots and children.
      // Resolve the source tree from either an artboard or a canvas FrameItem.
      const artboard = artboards.find((a) => a.id === itemId);
      const canvasFrameItem = canvasDesignItems.find(
        (ci): ci is FrameItem => ci.kind === "frame" && ci.id === itemId
      );
      const sourceTree: DesignNode | null = artboard && isDesignNodeTree(artboard.pageTree)
        ? (artboard.pageTree as DesignNode)
        : canvasFrameItem
          ? canvasItemToDesignNode(canvasFrameItem)
          : null;
      const isInsideInst = isInstanceChild(node.id);
      const sourceNodeId = isInsideInst ? splitCompositeId(node.id)[0] : node.id;
      const sourceNode = sourceTree ? findDesignNodeById(sourceTree, sourceNodeId) : null;
      const master =
        sourceNode?.componentRef && sourceTree
          ? findMaster(components, sourceNode.componentRef.masterId)
          : null;
      const isResolvedInstanceRoot =
        isInsideInst &&
        !!sourceNode?.componentRef &&
        !!master &&
        splitCompositeId(node.id)[1] === master.tree.id;
      const isInstanceRootForMenu =
        (!isInsideInst && !!sourceNode?.componentRef) || isResolvedInstanceRoot;

      if (isInstanceRootForMenu || (isInsideInst && !isResolvedInstanceRoot)) {
        setInstanceContextMenu({
          node,
          itemId,
          position: { x: event.clientX, y: event.clientY },
          isInstanceRoot: isInstanceRootForMenu,
        });
      } else {
        setDnContextMenu({ node, itemId, position: { x: event.clientX, y: event.clientY } });
      }
    },
    [dispatch, artboards, canvasDesignItems, components]
  );

  // ── Scroll container ref for auto-scroll during drag ──
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);

  // ── Helper: Get node type for valid parent checking ──
  const getNodeType = React.useCallback((nodeId: string): { type: string; isGroup?: boolean } | null => {
    if (!activeArtboard || !isDesignNodeTree(activeArtboard.pageTree)) return null;
    const node = findDesignNodeById(activeArtboard.pageTree as DesignNode, nodeId);
    if (!node) return null;
    return { type: node.type, isGroup: node.isGroup };
  }, [activeArtboard]);

  // ── Helper: Get root children count ──
  const getRootChildCount = React.useCallback((): number => {
    if (!activeArtboard || !isDesignNodeTree(activeArtboard.pageTree)) return 0;
    return (activeArtboard.pageTree as DesignNode).children?.length ?? 0;
  }, [activeArtboard]);

  // ── Helper: Get depth of a node by id ──
  const getNodeDepth = React.useCallback((nodeId: string): number => {
    if (!activeArtboard || !isDesignNodeTree(activeArtboard.pageTree)) return 0;
    const ancestors = getAncestors(nodeId, activeArtboard.pageTree as DesignNode);
    return ancestors.length;
  }, [activeArtboard]);

  // ── Drag reorder hook ──
  const dragHook = useLayersDragReorder({
    onReparent: React.useCallback((nodeId: string, sourceParentId: string | undefined, targetParentId: string | undefined, targetIndex: number) => {
      const activeItemId = selection.activeItemId;
      if (!activeItemId) return;
      dispatch({
        type: "REPARENT_NODE",
        itemId: activeItemId,
        nodeId,
        sourceParentId,
        targetParentId,
        targetIndex,
      });
    }, [selection.activeItemId, dispatch]),
    selectedNodeIds: selection.selectedNodeIds,
    onCollapseToSingle: React.useCallback((itemId: string, nodeId: string) => {
      dispatch({ type: "SELECT_NODE", itemId, nodeId });
    }, [dispatch]),
    getNodeType,
    getRootChildCount,
  });

  const { draggedId, dropTarget, isValidDrop } = dragHook;

  // ── Auto-scroll during drag ──
  React.useEffect(() => {
    if (!draggedId || !scrollContainerRef.current) return;
    
    const container = scrollContainerRef.current;
    let animationFrameId: number;
    let lastPointerY = 0;
    
    const handlePointerMove = (e: PointerEvent) => {
      lastPointerY = e.clientY;
    };
    
    window.addEventListener("pointermove", handlePointerMove);
    
    const checkAndScroll = () => {
      if (!container || !draggedId) return;
      
      const rect = container.getBoundingClientRect();
      const edgeThreshold = 40; // px from edge
      const scrollSpeed = 100; // px per 150ms
      
      const distanceFromTop = lastPointerY - rect.top;
      const distanceFromBottom = rect.bottom - lastPointerY;
      
      if (distanceFromTop < edgeThreshold && distanceFromTop > 0) {
        // Near top edge - scroll up
        container.scrollTop -= scrollSpeed;
      } else if (distanceFromBottom < edgeThreshold && distanceFromBottom > 0) {
        // Near bottom edge - scroll down
        container.scrollTop += scrollSpeed;
      }
      
      animationFrameId = window.setTimeout(checkAndScroll, 150);
    };
    
    checkAndScroll();
    
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.clearTimeout(animationFrameId);
    };
  }, [draggedId]);

  // ── Escape key to cancel drag ──
  React.useEffect(() => {
    if (!draggedId) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dragHook.handlePointerCancel();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [draggedId, dragHook]);

  // ── Keyboard navigation for layers tree (WAI-ARIA TreeView) ──
  const handleTreeKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }

    const { key } = e;
    if (
      key !== "ArrowDown" &&
      key !== "ArrowUp" &&
      key !== "ArrowRight" &&
      key !== "ArrowLeft" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return;
    }

    const container = e.currentTarget;
    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('[role="treeitem"]')
    ).filter((el) => el.offsetParent !== null);
    if (rows.length === 0) return;

    const activeRow =
      (target?.closest('[role="treeitem"]') as HTMLElement | null) ??
      rows.find((row) => row.getAttribute("aria-selected") === "true") ??
      null;
    const currentIndex = activeRow ? rows.indexOf(activeRow) : -1;

    const focusAndSelectRow = (row: HTMLElement | undefined) => {
      if (!row) return;
      row.focus();
      row.scrollIntoView({ block: "nearest" });
      row.click();
    };

    if (key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const nextIndex = currentIndex < 0 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
      focusAndSelectRow(rows[nextIndex]);
      return;
    }

    if (key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const prevIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
      focusAndSelectRow(rows[prevIndex]);
      return;
    }

    if (key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      focusAndSelectRow(rows[0]);
      return;
    }

    if (key === "End") {
      e.preventDefault();
      e.stopPropagation();
      focusAndSelectRow(rows[rows.length - 1]);
      return;
    }

    if (key === "ArrowRight") {
      if (!activeRow) return;
      const expandedAttr = activeRow.getAttribute("aria-expanded");
      if (expandedAttr === "false") {
        e.preventDefault();
        e.stopPropagation();
        const toggle = activeRow.querySelector<HTMLElement>('[data-layer-toggle="true"]');
        toggle?.click();
      } else if (expandedAttr === "true" && currentIndex >= 0 && currentIndex + 1 < rows.length) {
        e.preventDefault();
        e.stopPropagation();
        focusAndSelectRow(rows[currentIndex + 1]);
      }
      return;
    }

    if (key === "ArrowLeft") {
      if (!activeRow) return;
      const expandedAttr = activeRow.getAttribute("aria-expanded");
      if (expandedAttr === "true") {
        e.preventDefault();
        e.stopPropagation();
        const toggle = activeRow.querySelector<HTMLElement>('[data-layer-toggle="true"]');
        toggle?.click();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const parentId = activeRow.getAttribute("data-layer-parent-id");
      if (parentId) {
        const parentRow = rows.find((row) => row.getAttribute("data-layer-id") === parentId);
        if (parentRow) {
          focusAndSelectRow(parentRow);
          return;
        }
      }

      const parentGroup = activeRow.closest('[role="group"]');
      const prevSibling = parentGroup?.previousElementSibling as HTMLElement | null;
      if (prevSibling?.getAttribute("role") === "treeitem") {
        focusAndSelectRow(prevSibling);
      }
    }
  }, []);

  return (
    <div
      className={cn(
        "relative z-20 flex h-full min-h-0 shrink-0 flex-col bg-[var(--sidebar-bg)]",
        embedded
          ? "min-w-0 w-full max-w-none flex-1 border-r-0"
          : "w-[240px] min-w-[240px] max-w-[240px] border-r border-[var(--border-subtle)]"
      )}
      style={{ contain: "strict" }}
    >
      {!embedded && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-2.5">
          <span
            className="text-[12px] text-[var(--text-muted)] select-none"
            title="Drag a row to move or reparent. Esc cancels."
          >
            Tree
          </span>
          <div className="grid h-[22px] w-[58px] grid-cols-2 gap-0.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] p-0.5">
            <button
              type="button"
              title="Desktop"
              onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "desktop" })}
              className={cn(
                "flex cursor-pointer items-center justify-center rounded-[4px] transition-colors",
                activeBreakpoint === "desktop"
                  ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              <IconDesktopDevice size={11} strokeWidth={1.1} />
            </button>
            <button
              type="button"
              title="Mobile"
              onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" })}
              className={cn(
                "flex cursor-pointer items-center justify-center rounded-[4px] transition-colors",
                activeBreakpoint === "mobile"
                  ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              <IconMobileDevice size={11} strokeWidth={1.1} />
            </button>
          </div>
        </div>
      )}
      {/* Scrollable content — isolated from the positioning shell above so
          scroll position can never shift the panel's top edge. */}
      <div
        ref={scrollContainerRef}
        data-layers-panel
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
        onPointerMove={dragHook.handlePointerMove}
        onPointerUp={dragHook.handlePointerUp}
        onPointerCancel={dragHook.handlePointerCancel}
      >
        <div
          role="tree"
          aria-label="Canvas layers"
          onKeyDown={handleTreeKeyDown}
          className="space-y-0.5 p-1.5"
        >
          {screens.length > 0 && (
            <Group label="Screens" count={screens.length} defaultOpen>
              {screens.map((ref) => {
                const selected = selection.selectedItemIds.includes(ref.id);
                return (
                  <button
                    key={ref.id}
                    type="button"
                    role="treeitem"
                    aria-selected={selected}
                    aria-level={1}
                    data-layer-id={ref.id}
                    title={`View captured screen ${ref.title}`}
                    onClick={() => onFocusItems ? onFocusItems([ref.id]) : handleSelectItem(ref.id)}
                    className={cn(
                      "flex h-10 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[12px]",
                      selected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT,
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={ref.imageUrl} alt="" className="h-[25px] w-10 shrink-0 rounded-sm border border-[var(--border-subtle)] object-cover" />
                    <span className="truncate">{ref.title || "Screen"}</span>
                  </button>
                );
              })}
              {onFitScreens && screens.length > 1 && (
                <button type="button" onClick={onFitScreens} className="h-7 w-full cursor-pointer rounded-[4px] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]">
                  Fit all screens
                </button>
              )}
            </Group>
          )}
          {orderedArtboards.length > 0 && (
            <Group label={orderedArtboards.every((ab) => ab.captureSourceRoute) ? "Editable copies" : "Site"} count={orderedArtboards.length} defaultOpen>
              {orderedArtboards.map((artboard) => {
                const siteRowSelected = selection.selectedItemIds.includes(artboard.id);
                return (
                  <div key={artboard.id} className="space-y-0.5">
                    <button
                      type="button"
                      role="treeitem"
                      aria-selected={siteRowSelected}
                      aria-level={1}
                      data-layer-id={artboard.id}
                      onClick={() => artboard.captureSourceRoute && onFocusItems ? onFocusItems([artboard.id]) : handleSelectItem(artboard.id)}
                      className={cn(
                        "flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
                        siteRowSelected
                          ? LAYER_ROW_ARTBOARD_SELECTED
                          : "font-medium text-[var(--text-primary)] hover:bg-[var(--inspector-control-bg)]"
                      )}
                    >
                      <BreakpointIcon bp={artboard.breakpoint} selected={siteRowSelected} />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-[12px] leading-none",
                          siteRowSelected ? "font-medium text-[var(--ed-text)]" : "text-[var(--text-primary)]"
                        )}
                      >
                        {artboard.captureSourceRoute ? artboard.name : artboard.breakpoint.charAt(0).toUpperCase() + artboard.breakpoint.slice(1)}
                      </span>
                      <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        {artboard.width > 0 ? Math.round(artboard.width) : BREAKPOINT_WIDTHS[artboard.breakpoint]}
                      </span>
                    </button>
                    {/* Page tree — DesignNode or PageNode */}
                    {isDesignNodeTree(artboard.pageTree)
                      ? (
                          <ArtboardDesignTree
                            artboard={artboard}
                            components={state.components}
                            masterEditDirty={masterEditDirty}
                            selectedNodeId={selection.activeItemId === artboard.id ? selection.selectedNodeId : null}
                            selectedNodeIds={selection.activeItemId === artboard.id ? selection.selectedNodeIds : []}
                            onSelectNode={handleSelectNode}
                            onContextMenu={handleDesignNodeContextMenu}
                            dispatch={dispatch}
                            draggedId={draggedId}
                            dropTarget={dropTarget}
                            isValidDrop={isValidDrop}
                            onDragPointerDown={dragHook.handlePointerDown}
                            expandedNodeIds={expandedNodeIds}
                            onToggleExpanded={handleToggleExpanded}
                            getNodeDepth={getNodeDepth}
                          />
                        )
                      : artboard.pageTree.children && artboard.pageTree.children.length > 0 && (
                          <div role="group" className="ml-2.5 mt-0.5 space-y-0.5 pl-1.5">
                            {artboard.pageTree.children.map((child) => (
                              <TreeNode
                                key={child.id}
                                node={child}
                                depth={2}
                                selectedNodeId={selection.activeItemId === artboard.id ? selection.selectedNodeId : null}
                                itemId={artboard.id}
                                onSelectNode={handleSelectNode}
                              />
                            ))}
                          </div>
                        )
                    }
                  </div>
                );
              })}
            </Group>
          )}

          {/* Canvas group — loose frame/text items on the canvas surface */}
          {canvasDesignItems.length > 0 && (
            <Group label="Canvas" count={canvasDesignItems.length} defaultOpen>
              {canvasDesignItems.map((item) => {
                const canvasRowSelected = selection.selectedItemIds.includes(item.id);
                const isVectorItem = isVectorFrameItem(item);
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      role="treeitem"
                      aria-selected={canvasRowSelected}
                      aria-level={1}
                      data-layer-id={item.id}
                      onClick={() => handleSelectItem(item.id)}
                      className={cn(
                        "flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
                        canvasRowSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT
                      )}
                    >
                      {isVectorItem
                        ? <IconVectorPen size={13} strokeWidth={1.1} className={cn("shrink-0", canvasRowSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")} />
                        : item.kind === "frame"
                          ? <IconArtboardFrame size={13} strokeWidth={1.1} className={cn("shrink-0", canvasRowSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")} />
                          : <IconTextSerif size={13} strokeWidth={1.1} className={cn("shrink-0", canvasRowSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")} />
                      }
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-[12px] leading-none",
                          canvasRowSelected && "font-medium text-[var(--ed-text)]"
                        )}
                      >
                        {item.kind === "text"
                          ? deriveLayerLabel(item.name, "text", item.content, "Text")
                          : item.name || (isVectorItem ? "Vector" : "Frame")}
                      </span>
                    </button>
                    {/* Children tree for container FrameItems (atomic vector frames hide their internal SVG wrapper) */}
                    {item.kind === "frame" && !isVectorItem && (item as FrameItem).children.length > 0 && (
                      <CanvasItemDesignTree
                        item={item as FrameItem}
                        components={state.components}
                        masterEditDirty={masterEditDirty}
                        selectedNodeId={selection.activeItemId === item.id ? selection.selectedNodeId : null}
                        selectedNodeIds={selection.activeItemId === item.id ? selection.selectedNodeIds : []}
                        onSelectNode={handleSelectNode}
                        onContextMenu={handleDesignNodeContextMenu}
                        dispatch={dispatch}
                        draggedId={draggedId}
                        dropTarget={dropTarget}
                        isValidDrop={isValidDrop}
                        onDragPointerDown={dragHook.handlePointerDown}
                        expandedNodeIds={expandedNodeIds}
                        onToggleExpanded={handleToggleExpanded}
                        getNodeDepth={getNodeDepth}
                      />
                    )}
                  </div>
                );
              })}
            </Group>
          )}

          {/* References group */}
          {references.length > 0 && (
            <Group label="References" count={references.length}>
              {references.map((ref) => {
                const refSelected = selection.selectedItemIds.includes(ref.id);
                return (
                  <button
                    key={ref.id}
                    type="button"
                    role="treeitem"
                    aria-selected={refSelected}
                    aria-level={1}
                    data-layer-id={ref.id}
                    onClick={() => handleSelectItem(ref.id)}
                    className={cn(
                      "flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
                      refSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={ref.imageUrl}
                      alt=""
                      className="h-4 w-4 shrink-0 rounded-[2px] border border-[var(--border-subtle)] object-cover"
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[12px] leading-none",
                        refSelected && "font-medium text-[var(--ed-text)]"
                      )}
                    >
                      {ref.title || "Reference"}
                    </span>
                  </button>
                );
              })}
            </Group>
          )}

          {/* Notes group */}
          {notes.length > 0 && (
            <Group label="Notes" count={notes.length}>
              {notes.map((note) => {
                const noteSelected = selection.selectedItemIds.includes(note.id);
                return (
                  <button
                    key={note.id}
                    type="button"
                    role="treeitem"
                    aria-selected={noteSelected}
                    aria-level={1}
                    data-layer-id={note.id}
                    onClick={() => handleSelectItem(note.id)}
                    className={cn(
                      "flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
                      noteSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT
                    )}
                  >
                    <StickyNote
                      size={12}
                      strokeWidth={1.5}
                      className={cn("shrink-0", noteSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")}
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[12px] leading-none",
                        noteSelected && "font-medium text-[var(--ed-text)]"
                      )}
                    >
                      &ldquo;{note.text.length > 24 ? note.text.slice(0, 24) + "…" : note.text}&rdquo;
                    </span>
                  </button>
                );
              })}
            </Group>
          )}

          {/* Code group — hidden when empty to keep fresh projects clean */}
          {codeItems.length > 0 && (
            <Group label="Code" count={codeItems.length} defaultOpen>
              {codeItems.map((code) => {
                const codeSelected = selection.selectedItemIds.includes(code.id);
                return (
                  <button
                    key={code.id}
                    type="button"
                    role="treeitem"
                    aria-selected={codeSelected}
                    aria-level={1}
                    data-layer-id={code.id}
                    onClick={() => handleSelectItem(code.id)}
                    className={cn(
                      "flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] transition-colors duration-100",
                      codeSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT
                    )}
                  >
                    <Code
                      size={12}
                      strokeWidth={1.5}
                      className={cn("shrink-0", codeSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]")}
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-[12px] leading-none",
                        codeSelected && "font-medium text-[var(--ed-text)]"
                      )}
                    >
                      {code.name}
                    </span>
                    <span className="shrink-0 text-[12px] text-[var(--text-muted)]">
                      {code.language}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  dispatch({ type: "PUSH_HISTORY", description: "Add code" });
                  dispatch({ type: "ADD_CODE" });
                }}
                className="flex h-[30px] w-full cursor-pointer select-none items-center gap-1.5 rounded-[4px] px-2 text-left text-[13px] text-[var(--text-muted)] transition-colors duration-100 hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
              >
                + Add code
              </button>
            </Group>
          )}

          {/* Sketches group — hidden when empty */}
          {sketchItems.length > 0 && (
            <Group label="Sketches" count={sketchItems.length} defaultOpen>
              {sketchItems.map((sketch) => {
                const sketchSelected = selection.selectedItemIds.includes(sketch.id);
                const isVisible = sketch.visible !== false;
                const target = sketch.targetItemId
                  ? items.find(
                      (candidate) =>
                        candidate.id === sketch.targetItemId &&
                        candidate.id !== sketch.id &&
                        isValidSketchTarget(candidate),
                    )
                  : undefined;
                const targetName = target
                  ? "name" in target && target.name?.trim()
                    ? target.name.trim()
                    : target.kind === "reference" && target.title?.trim()
                      ? target.title.trim()
                      : target.kind
                  : null;
                return (
                  <div
                    key={sketch.id}
                    role="treeitem"
                    aria-selected={sketchSelected}
                    aria-level={1}
                    data-layer-id={sketch.id}
                    className={cn(
                      "group flex min-h-7 w-full select-none items-center gap-1 rounded-[4px] px-1.5 py-1 text-left text-[12px] transition-colors duration-100",
                      sketchSelected ? LAYER_ROW_SELECTED : LAYER_ROW_DEFAULT,
                      !isVisible && "opacity-55",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectItem(sketch.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      <IconSketchBrush
                        size={13}
                        strokeWidth={1.1}
                        className={cn(
                          "shrink-0",
                          sketchSelected ? "text-[var(--ed-text)]" : "text-[var(--text-muted)]",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate text-[12px] leading-tight",
                            sketchSelected && "font-medium text-[var(--ed-text)]",
                          )}
                        >
                          {sketch.name}
                        </span>
                        {targetName && (
                          <span className="block truncate font-mono text-[9.5px] leading-tight text-[var(--text-muted)]">
                            on {targetName}
                          </span>
                        )}
                      </span>
                    </button>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                      {sketch.strokes.length}
                    </span>
                    <button
                      type="button"
                      aria-label={isVisible ? `Hide ${sketch.name}` : `Show ${sketch.name}`}
                      title={isVisible ? "Hide sketch" : "Show sketch"}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({
                          type: "PUSH_HISTORY",
                          description: isVisible ? "Hid sketch" : "Showed sketch",
                        });
                        dispatch({
                          type: "UPDATE_SKETCH",
                          sketchId: sketch.id,
                          patch: { visible: !isVisible },
                        });
                      }}
                      className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      {isVisible ? (
                        <Eye size={12} strokeWidth={1.5} />
                      ) : (
                        <EyeOff size={12} strokeWidth={1.5} />
                      )}
                    </button>
                  </div>
                );
              })}
            </Group>
          )}
        </div>
      </div>

      {/* Highlight pulse animation styles */}
      <style jsx>{`
        @keyframes highlight-pulse {
          0% { background-color: rgba(75, 87, 219, 0.2); }
          100% { background-color: transparent; }
        }
        .highlight-pulse {
          animation: highlight-pulse 300ms ease-out;
        }
      `}</style>

      {/* DesignNode context menu */}
      {dnContextMenu && (() => {
        const artboard = artboards.find((a) => a.id === dnContextMenu.itemId);
        const canvasFrameForMenu = canvasDesignItems.find(
          (ci): ci is FrameItem => ci.kind === "frame" && ci.id === dnContextMenu.itemId
        );
        const tree: DesignNode | null = artboard && isDesignNodeTree(artboard.pageTree)
          ? (artboard.pageTree as DesignNode)
          : canvasFrameForMenu
            ? canvasItemToDesignNode(canvasFrameForMenu)
            : null;
        if (!tree) return null;
        const parent = findDesignNodeParent(tree, dnContextMenu.node.id);
        const siblings = parent?.children ?? tree.children ?? [];
        const idx = siblings.findIndex((c) => c.id === dnContextMenu.node.id);
        const bp = artboard
          ? resolveArtboardBreakpoint(artboard, state.activeBreakpoint)
          : (state.activeBreakpoint ?? "desktop");
        const isNonRootFrame = dnContextMenu.node.type === "frame" && dnContextMenu.node.id !== tree.id;

        return (
          <DesignNodeContextMenu
            node={dnContextMenu.node}
            rootNode={tree}
            selectedNodeId={selection.selectedNodeId}
            position={dnContextMenu.position}
            breakpoint={bp}
            isFirst={idx === 0}
            isLast={idx === siblings.length - 1}
            isHidden={Boolean(dnContextMenu.node.hidden?.[bp])}
            onDuplicate={() => { dispatch({ type: "DUPLICATE_SECTION", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id }); setDnContextMenu(null); }}
            onDelete={() => { dispatch({ type: "DELETE_SECTION", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id }); setDnContextMenu(null); }}
            onMoveUp={() => {
              if (idx > 0 && parent) {
                dispatch({ type: "REORDER_NODE", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id, newIndex: idx - 1, parentNodeId: parent.id });
              } else if (idx > 0) {
                dispatch({ type: "REORDER_NODE", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id, newIndex: idx - 1 });
              }
              setDnContextMenu(null);
            }}
            onMoveDown={() => {
              if (idx < siblings.length - 1 && parent) {
                dispatch({ type: "REORDER_NODE", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id, newIndex: idx + 1, parentNodeId: parent.id });
              } else if (idx < siblings.length - 1) {
                dispatch({ type: "REORDER_NODE", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id, newIndex: idx + 1 });
              }
              setDnContextMenu(null);
            }}
            onToggleVisibility={() => { dispatch({ type: "TOGGLE_NODE_HIDDEN", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id, breakpoint: bp }); setDnContextMenu(null); }}
            onSaveToLibrary={isNonRootFrame ? (name: string) => {
              dispatch({
                type: "CREATE_MASTER",
                itemId: dnContextMenu.itemId,
                nodeId: dnContextMenu.node.id,
                name: name || dnContextMenu.node.name || "Component",
                category: "Custom",
              });
              setDnContextMenu(null);
            } : undefined}
            onGroup={() => { dispatch({ type: "GROUP_NODES", itemId: dnContextMenu.itemId }); setDnContextMenu(null); }}
            onUngroup={() => { dispatch({ type: "UNGROUP_NODES", itemId: dnContextMenu.itemId, nodeId: dnContextMenu.node.id }); setDnContextMenu(null); }}
            isGroupNode={Boolean(dnContextMenu.node.isGroup)}
            multiSelectCount={selection.selectedNodeIds.length}
            onDismiss={() => setDnContextMenu(null)}
            onSelectNode={(nodeId) => { dispatch({ type: "SELECT_NODE", itemId: dnContextMenu.itemId, nodeId }); setDnContextMenu(null); }}
            onRegenerateSimilar={() => {
              handleSectionRegenerate(dnContextMenu.itemId, dnContextMenu.node.id, "more-like-this");
              setDnContextMenu(null);
            }}
            onRegenerateDifferent={() => {
              handleSectionRegenerate(dnContextMenu.itemId, dnContextMenu.node.id, "different-approach");
              setDnContextMenu(null);
            }}
            onUseAsReference={() => {
              handleUseAsReference(
                dnContextMenu.itemId,
                dnContextMenu.node.id,
                dnContextMenu.node.name || "Section",
              );
              setDnContextMenu(null);
            }}
          />
        );
      })()}

      {/* Instance context menu */}
      {instanceContextMenu && (
        <InstanceContextMenu
          node={instanceContextMenu.node}
          position={instanceContextMenu.position}
          isInstanceRoot={instanceContextMenu.isInstanceRoot}
          onEditMaster={() => {
            const instanceSourceId = getInstanceRootSourceId(instanceContextMenu.node.id);
            const ab = artboards.find((a) => a.id === instanceContextMenu.itemId);
            if (!ab || !isDesignNodeTree(ab.pageTree)) return;
            const st = ab.pageTree as DesignNode;
            const inst = findDesignNodeById(st, instanceSourceId);
            if (!inst?.componentRef) return;
            const masterId = inst.componentRef.masterId;
            if (isBuiltinMasterId(masterId)) {
              dispatch({
                type: "PROMOTE_BUILTIN_TO_USER",
                itemId: instanceContextMenu.itemId,
                instanceNodeId: instanceSourceId,
              });
            } else {
              const instanceSourceId = getInstanceRootSourceId(instanceContextMenu.node.id);
              dispatch({
                type: "ENTER_MASTER_EDIT",
                masterId,
                returnTo: {
                  itemId: instanceContextMenu.itemId,
                  instanceRootSourceId: instanceSourceId,
                  preferredNodeId: selection.selectedNodeId,
                },
              });
            }
          }}
          onDetach={() => {
            const instanceSourceId = getInstanceRootSourceId(instanceContextMenu.node.id);
            dispatch({
              type: "DETACH_INSTANCE",
              itemId: instanceContextMenu.itemId,
              nodeId: instanceSourceId,
            });
          }}
          onResetAll={() => {
            const instanceSourceId = getInstanceRootSourceId(instanceContextMenu.node.id);
            dispatch({
              type: "RESET_ALL_OVERRIDES",
              itemId: instanceContextMenu.itemId,
              nodeId: instanceSourceId,
            });
          }}
          onDelete={() => {
            const instanceSourceId = getInstanceRootSourceId(instanceContextMenu.node.id);
            dispatch({
              type: "DELETE_SECTION",
              itemId: instanceContextMenu.itemId,
              nodeId: instanceSourceId,
            });
            setInstanceContextMenu(null);
          }}
          onResetOverride={() => {
            const [instanceId, masterNodeId] = splitCompositeId(instanceContextMenu.node.id);
            dispatch({
              type: "RESET_INSTANCE_OVERRIDE_FIELD",
              itemId: instanceContextMenu.itemId,
              instanceId,
              masterNodeId,
              category: "all",
              field: "",
            });
          }}
          onCopy={() => {
            // Copy is not wired yet — stub
            console.warn("[Track3] Copy instance child — not yet implemented");
          }}
          onDismiss={() => setInstanceContextMenu(null)}
        />
      )}
    </div>
  );
}
