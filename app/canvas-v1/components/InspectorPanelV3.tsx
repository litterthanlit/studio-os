"use client";

/**
 * V3 Inspector Panel — tight 3-tab right rail (Design | Agent | Export).
 */

import * as React from "react";
import { AnimatePresence } from "framer-motion";
import {
  ArrowRight,
  BarChart3,
  Code,
  Frame,
  ImageIcon,
  Minus,
  MousePointer2,
  RectangleHorizontal,
  Sparkles,
  SlidersHorizontal,
  StickyNote,
  Type,
} from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { findNodeById, BREAKPOINT_WIDTHS, isDesignNodeTree } from "@/lib/canvas/compose";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { DesignNode } from "@/lib/canvas/design-node";
import { DesignNodeInspector } from "./inspector/DesignNodeInspector";
import { getProjectState, getProjectById } from "@/lib/project-store";
import {
  InspectorSection,
  InspectorLabel,
  InspectorTextarea,
  InspectorNumberInput,
  InspectorRow,
  InspectorDivider,
} from "./inspector/InspectorField";
import { AIPreviewBar } from "./AIPreviewBar";
import { InspectorTabs, type InspectorTabId } from "./inspector/InspectorTabs";
import { BreakpointBadge } from "./inspector/BreakpointBadge";
import { ExportTab } from "./inspector/ExportTab";
import { AgentDesignHarnessPanel } from "./AgentDesignHarnessPanel";
import { InspectorSkeleton } from "./inspector/InspectorSkeleton";
import { MultiSelectActionBar } from "./MultiSelectActionBar";
import { CodeItemInspector } from "./inspector/CodeItemInspector";
import type {
  CanvasItem,
  ReferenceItem,
  ArtboardItem,
  FrameItem,
  TextItem,
} from "@/lib/canvas/unified-canvas-state";
import { canvasItemToDesignNode } from "@/lib/canvas/canvas-item-conversion";
import type { PageNode } from "@/lib/canvas/compose";

// ─── Shared classes ──────────────────────────────────────────────────────────

const ghostBtnCls =
  "cursor-pointer border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] rounded-[4px] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors";

type SummaryIcon = React.ComponentType<{
  size?: number;
  strokeWidth?: number;
  className?: string;
}>;

function getSelectionSummaryIcon(kind?: string): SummaryIcon {
  switch (kind) {
    case "frame":
      return Frame;
    case "text":
      return Type;
    case "image":
    case "reference":
      return ImageIcon;
    case "button":
      return RectangleHorizontal;
    case "divider":
      return Minus;
    case "icon":
      return Sparkles;
    case "input":
      return SlidersHorizontal;
    case "svg":
      return BarChart3;
    case "note":
      return StickyNote;
    case "code":
      return Code;
    case "artboard":
      return Frame;
    default:
      return MousePointer2;
  }
}

type InspectorSelectionSummaryProps = {
  sectionTitle: string;
  title: string;
  meta: string;
  icon: SummaryIcon;
  showTasteAction: boolean;
  onRefineWithTaste: () => void;
};

function InspectorSelectionSummary({
  sectionTitle,
  title,
  meta,
  icon: Icon,
  showTasteAction,
  onRefineWithTaste,
}: InspectorSelectionSummaryProps) {
  return (
    <div className="shrink-0 border-b border-[var(--inspector-border)] bg-[var(--inspector-bg)] px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="flex size-6 shrink-0 items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--accent)]">
          <Icon size={13} strokeWidth={1.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
              {title}
            </span>
            <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.08em] text-[var(--section-label)]">
              {sectionTitle}
            </span>
          </div>
          <div className="truncate text-[10px] leading-snug text-[var(--text-muted)]">
            {meta}
          </div>
        </div>
      </div>

      {showTasteAction && (
        <button
          type="button"
          onClick={onRefineWithTaste}
          className="mt-2 flex h-7 w-full cursor-pointer items-center justify-between rounded-[4px] border border-[var(--accent)]/35 bg-[var(--accent-subtle)] px-2.5 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-light)]"
        >
          <span className="flex items-center gap-1.5">
            <Sparkles size={13} strokeWidth={1.5} />
            Refine with taste
          </span>
          <ArrowRight size={13} strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

// ─── Debounce hook ───────────────────────────────────────────────────────────

function useDebouncedCallback<T extends (...args: unknown[]) => void>(
  callback: T,
  delay: number
): T {
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const callbackRef = React.useRef(callback);

  React.useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  return React.useCallback(
    (...args: unknown[]) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => callbackRef.current(...args), delay);
    },
    [delay]
  ) as T;
}

function normalizeHexColor(color: string): string | null {
  const value = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(value)) return null;

  const expanded =
    value.length === 3
      ? value
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : value;

  return `#${expanded.toUpperCase()}`;
}

function dedupeDocumentColors(colors: string[]): string[] {
  const uniqueColors = new Map<string, string>();

  for (const color of colors) {
    const normalized = normalizeHexColor(color);
    if (!normalized || uniqueColors.has(normalized)) continue;
    uniqueColors.set(normalized, normalized);
  }

  return [...uniqueColors.values()];
}


// ─── Inspector Sub-panels ────────────────────────────────────────────────────

function EmptySelection({ projectId }: { projectId?: string }) {
  const { state, dispatch } = useCanvas();
  const [projectName, setProjectName] = React.useState("Untitled");
  const refCount = state.items.filter((i) => i.kind === "reference").length;
  const artboardCount = state.items.filter((i) => i.kind === "artboard").length;
  const noteCount = state.items.filter((i) => i.kind === "note").length;
  const codeCount = state.items.filter((i) => i.kind === "code").length;
  const zoom = Math.round(state.viewport.zoom * 100);

  React.useEffect(() => {
    setProjectName(projectId ? (getProjectById(projectId)?.name ?? "Untitled") : "Untitled");
  }, [projectId]);

  return (
    <div className="px-3 py-3">
      <div className="space-y-3">
        <div>
          <InspectorLabel>Project</InspectorLabel>
          <div className="text-[12px] text-[var(--text-primary)]">{projectName}</div>
        </div>

        <div>
          <InspectorLabel>Items</InspectorLabel>
          <div className="text-pretty text-[11px] leading-snug text-[var(--text-secondary)]">
            {refCount} reference{refCount !== 1 ? "s" : ""} · {artboardCount} artboard{artboardCount !== 1 ? "s" : ""} · {noteCount} note{noteCount !== 1 ? "s" : ""} · {codeCount} code
          </div>
        </div>

        <div>
          <InspectorLabel>Zoom</InspectorLabel>
          <div className="flex flex-wrap items-center gap-2">
            <InspectorNumberInput
              value={zoom}
              onChange={(e) => {
                const pct = Number((e.target as HTMLInputElement).value);
                if (pct > 0) {
                  dispatch({
                    type: "SET_VIEWPORT",
                    pan: state.viewport.pan,
                    zoom: pct / 100,
                  });
                }
              }}
              className="w-[64px]"
            />
            <button
              type="button"
              className={ghostBtnCls}
              onClick={() => {
                dispatch({
                  type: "SET_VIEWPORT",
                  pan: { x: 0, y: 0 },
                  zoom: 0.42,
                });
              }}
            >
              Fit to View
            </button>
          </div>
        </div>

        <div>
          <InspectorLabel>Code</InspectorLabel>
          <button
            type="button"
            className={ghostBtnCls + " w-full"}
            onClick={() => {
              dispatch({ type: "PUSH_HISTORY", description: "Add code" });
              dispatch({ type: "ADD_CODE" });
            }}
          >
            Add code
          </button>
        </div>
      </div>
    </div>
  );
}

function ReferenceInspector({ item }: { item: ReferenceItem }) {
  const { dispatch } = useCanvas();
  const [annotation, setAnnotation] = React.useState(item.annotation || "");
  const [locked, setLocked] = React.useState(true);
  const aspectRatio = item.width / (item.height || 1);

  const debouncedSave = useDebouncedCallback((...args: unknown[]) => {
    const text = args[0] as string;
    dispatch({ type: "PUSH_HISTORY", description: "Updated annotation" });
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { annotation: text } as Partial<ReferenceItem> });
  }, 400);

  return (
    <div className="px-3 pb-3">
      <InspectorSection label="Reference">
        {/* Image preview */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.imageUrl}
          alt={item.title || "Reference"}
          className="w-full rounded-[2px] border border-[var(--border-subtle)] object-cover"
          style={{ maxHeight: 160 }}
        />
      </InspectorSection>

      <InspectorSection label="Annotation">
        <InspectorTextarea
          value={annotation}
          onChange={(e) => {
            setAnnotation(e.target.value);
            debouncedSave(e.target.value);
          }}
          placeholder="Add notes..."
          rows={2}
        />
      </InspectorSection>

      {/* Extracted data */}
      {item.extracted && (
        <InspectorSection label="Extracted">
          {item.extracted.colors.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {item.extracted.colors.map((color, i) => (
                <div
                  key={`${color}-${i}`}
                  className="size-4 rounded-[2px] border border-[var(--border-subtle)]"
                  style={{ backgroundColor: color }}
                  title={color}
                />
              ))}
            </div>
          )}
          {item.extracted.fonts.length > 0 && (
            <div className="mb-1 font-mono text-[11px] text-[var(--text-secondary)]">
              {item.extracted.fonts.join(" · ")}
            </div>
          )}
          {item.extracted.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {item.extracted.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-[2px] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </InspectorSection>
      )}

      <InspectorSection label="Position">
        <InspectorRow>
          <div>
            <InspectorLabel>X</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.x)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved reference" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: Number((e.target as HTMLInputElement).value), y: item.y });
              }}
            />
          </div>
          <div>
            <InspectorLabel>Y</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.y)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved reference" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: item.x, y: Number((e.target as HTMLInputElement).value) });
              }}
            />
          </div>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection label="Size">
        <div className="flex items-end gap-1">
          <div className="flex-1">
            <InspectorLabel>W</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.width)}
              className="w-full"
              onChange={(e) => {
                const newW = Number((e.target as HTMLInputElement).value);
                dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
                if (locked) {
                  const newH = Math.round(newW / aspectRatio);
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW, height: newH } });
                } else {
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW } });
                }
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => setLocked((v) => !v)}
            className="mb-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--accent)]"
            title={locked ? "Unlock aspect ratio" : "Lock aspect ratio"}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
              {locked ? (
                <>
                  <path d="M2 5.5V3a4 4 0 0 1 8 0v2.5" />
                  <rect x="1" y="5.5" width="10" height="5.5" rx="1" />
                </>
              ) : (
                <>
                  <path d="M2 5.5V3a4 4 0 0 1 8 0" />
                  <rect x="1" y="5.5" width="10" height="5.5" rx="1" />
                </>
              )}
            </svg>
          </button>
          <div className="flex-1">
            <InspectorLabel>H</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.height)}
              className="w-full"
              onChange={(e) => {
                const newH = Number((e.target as HTMLInputElement).value);
                dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
                if (locked) {
                  const newW = Math.round(newH * aspectRatio);
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { width: newW, height: newH } });
                } else {
                  dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { height: newH } });
                }
              }}
            />
          </div>
        </div>
      </InspectorSection>

      {/* Actions */}
      <InspectorDivider />
      <div className="space-y-1.5">
        <button
          type="button"
          className={
            ghostBtnCls +
            " w-full" +
            (item.isStyleRef ? " border-[var(--accent)] text-[var(--accent)]" : "")
          }
          onClick={() => {
            dispatch({
              type: "UPDATE_ITEM",
              itemId: item.id,
              changes: { isStyleRef: !item.isStyleRef } as Partial<ReferenceItem>,
            });
          }}
        >
          {item.isStyleRef ? "Remove style reference" : "Use as style reference"}
        </button>
        <button
          type="button"
          className="h-7 w-full cursor-pointer rounded-[4px] text-[11px] font-medium text-[var(--destructive)] transition-colors hover:bg-[var(--surface-hover)]"
          onClick={() => {
            dispatch({ type: "PUSH_HISTORY", description: "Removed reference" });
            dispatch({ type: "REMOVE_ITEM", itemId: item.id });
          }}
        >
          Remove from canvas
        </button>
      </div>
    </div>
  );
}

function ArtboardInspector({
  item,
  onOpenExport,
}: {
  item: ArtboardItem;
  onOpenExport: () => void;
}) {
  const { dispatch } = useCanvas();

  return (
    <div className="px-3 pb-3">
      <InspectorSection label={`Artboard · ${item.breakpoint.charAt(0).toUpperCase() + item.breakpoint.slice(1)}`}>
        <div className="space-y-0.5 text-[11px] text-[var(--text-secondary)]">
          <div className="text-[var(--text-primary)]">{item.name}</div>
          <div className="font-mono text-[10px] text-[var(--text-muted)]">Site: {item.siteId.slice(0, 12)}…</div>
        </div>
      </InspectorSection>

      <InspectorSection label="Position">
        <InspectorRow>
          <div>
            <InspectorLabel>X</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.x)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved artboard" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: Number((e.target as HTMLInputElement).value), y: item.y });
              }}
            />
          </div>
          <div>
            <InspectorLabel>Y</InspectorLabel>
            <InspectorNumberInput
              value={Math.round(item.y)}
              className="w-full"
              onChange={(e) => {
                dispatch({ type: "PUSH_HISTORY", description: "Moved artboard" });
                dispatch({ type: "MOVE_ITEM", itemId: item.id, x: item.x, y: Number((e.target as HTMLInputElement).value) });
              }}
            />
          </div>
        </InspectorRow>
      </InspectorSection>

      <InspectorSection label="Size">
        <InspectorRow>
          <div>
            <InspectorLabel>Width</InspectorLabel>
            <InspectorNumberInput value={BREAKPOINT_WIDTHS[item.breakpoint]} className="w-full" readOnly />
          </div>
          <div />
        </InspectorRow>
      </InspectorSection>

      <InspectorDivider />
      <button
        type="button"
        onClick={onOpenExport}
        className={ghostBtnCls + " w-full"}
      >
        Export artboard
      </button>
    </div>
  );
}


// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatNodeType(type: string): string {
  return type
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// ─── Main Panel ──────────────────────────────────────────────────────────────

type InspectorPanelV3Props = {
  projectId?: string;
  activeTab?: InspectorTabId;
  onTabChange?: (tab: InspectorTabId) => void;
  agentActive?: boolean;
  shareScrollSignal?: number;
  onOpenGenerate?: () => void;
  /** Bumps PromptComposerV2 vary signal in the Direction drawer (AI preview vary). */
  onBumpPromptVary?: () => void;
};

export function InspectorPanelV3({
  projectId,
  activeTab: controlledTab,
  onTabChange: onControlledTabChange,
  agentActive = false,
  shareScrollSignal = 0,
  onOpenGenerate,
  onBumpPromptVary,
}: InspectorPanelV3Props) {
  const { state, dispatch } = useCanvas();
  const { selection, items, prompt } = state;
  const [projectTokens, setProjectTokens] = React.useState<DesignSystemTokens | null>(null);
  const [projectTasteProfile, setProjectTasteProfile] = React.useState<
    import("@/types/taste-profile").TasteProfile | null
  >(null);

  React.useEffect(() => {
    if (!projectId) {
      setProjectTokens(null);
      setProjectTasteProfile(null);
      return;
    }
    const projectState = getProjectState(projectId);
    setProjectTokens(projectState.canvas?.designTokens ?? null);
    setProjectTasteProfile(projectState.canvas?.tasteProfile ?? null);
  }, [projectId]);

  const containerRef = React.useRef<HTMLDivElement>(null);

  // ── Tab state (controlled or uncontrolled) ─────────────────────────
  const [internalTab, setInternalTab] = React.useState<InspectorTabId>("design");
  const activeTab = controlledTab ?? internalTab;
  const handleTabChange = React.useCallback(
    (tab: InspectorTabId) => {
      if (onControlledTabChange) {
        onControlledTabChange(tab);
      } else {
        setInternalTab(tab);
      }
    },
    [onControlledTabChange]
  );

  // ── Inspector content logic ────────────────────────────────────────

  const documentColors = React.useMemo(() => {
    const colors: string[] = [];
    for (const item of items) {
      if (item.kind === "reference" && item.extracted?.colors) {
        colors.push(...item.extracted.colors);
      }
    }
    if (projectTokens) {
      colors.push(...Object.values(projectTokens.colors));
    }
    return dedupeDocumentColors(colors);
  }, [items, projectTokens]);

  const selectedItems = items.filter((item) =>
    selection.selectedItemIds.includes(item.id)
  );
  const singleSelected: CanvasItem | null =
    selectedItems.length === 1 ? selectedItems[0] : null;

  const artboardItems = React.useMemo(
    () => items.filter((item): item is ArtboardItem => item.kind === "artboard"),
    [items]
  );

  // For canvas-level frame/text items, synthesize a minimal ArtboardItem so
  // DesignNodeInspector can handle them without any changes to that component.
  const activeArtboard: ArtboardItem | null = React.useMemo(() => {
    if (singleSelected?.kind === "artboard") return singleSelected as ArtboardItem;
    if (singleSelected?.kind === "frame" || singleSelected?.kind === "text") {
      const item = singleSelected as FrameItem | TextItem;
      const designNode = canvasItemToDesignNode(item);
      return {
        id: item.id,
        kind: "artboard" as const,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        zIndex: item.zIndex,
        locked: item.locked,
        siteId: item.id,
        breakpoint: "desktop" as const,
        name: item.name,
        pageTree: designNode,
        compiledCode: null,
      } as ArtboardItem;
    }
    return null;
  }, [singleSelected]);

  const isV6Tree = activeArtboard ? isDesignNodeTree(activeArtboard.pageTree) : false;

  const selectedNode: PageNode | null =
    activeArtboard && selection.selectedNodeId && !isV6Tree
      ? findNodeById(activeArtboard.pageTree as PageNode, selection.selectedNodeId)
      : null;

  // Get all selected DesignNodes for multi-select support.
  // For canvas-level frame/text items with no inner node selected, show the item root.
  const selectedDesignNodes: DesignNode[] = React.useMemo(() => {
    if (!activeArtboard || !isV6Tree) return [];
    const tree = activeArtboard.pageTree as unknown as DesignNode;
    // If an inner node is selected, resolve it; otherwise show the root node itself.
    if (selection.selectedNodeIds.length > 0) {
      const resolved = selection.selectedNodeIds
        .map((id) => findDesignNodeById(tree, id))
        .filter((n): n is DesignNode => n !== null);
      if (resolved.length > 0) return resolved;
    }
    // Primary id without multi-select ids (or stale ids above) — still resolve single selection.
    if (selection.selectedNodeId) {
      const one = findDesignNodeById(tree, selection.selectedNodeId);
      if (one) return [one];
    }
    // No inner selection — show the item root node (frame/text canvas items)
    const isCanvasFrameOrText =
      singleSelected?.kind === "frame" || singleSelected?.kind === "text";
    if (isCanvasFrameOrText) {
      return [tree];
    }
    return [];
  }, [activeArtboard, isV6Tree, selection.selectedNodeIds, selection.selectedNodeId, singleSelected]);

  // ── Breakpoint badge ───────────────────────────────────────────────
  const artboardBreakpoint = activeArtboard?.breakpoint ?? "desktop";
  const showBreakpointBadge = artboardBreakpoint !== "desktop";

  const selectionSummary = React.useMemo(() => {
    if (selectedDesignNodes.length > 1) {
      return {
        sectionTitle: "Multi",
        title: `${selectedDesignNodes.length} nodes selected`,
        meta: activeArtboard ? `${activeArtboard.name} · ${artboardBreakpoint}` : "Multi-edit",
        icon: getSelectionSummaryIcon(selectedDesignNodes[0]?.type),
        canRefine: true,
      };
    }

    if (selectedDesignNodes.length === 1) {
      const node = selectedDesignNodes[0];
      const nodeTitle = node.name || node.type;
      const context =
        activeArtboard && activeArtboard.name !== nodeTitle
          ? `${activeArtboard.name} · editable layer`
          : "editable layer";
      return {
        sectionTitle: formatNodeType(node.type),
        title: nodeTitle,
        meta: context,
        icon: getSelectionSummaryIcon(node.type),
        canRefine: true,
      };
    }

    if (selectedNode) {
      const nodeTitle = selectedNode.name || formatNodeType(selectedNode.type);
      const context =
        activeArtboard && activeArtboard.name !== nodeTitle
          ? `${activeArtboard.name} · ${artboardBreakpoint}`
          : artboardBreakpoint;
      return {
        sectionTitle: formatNodeType(selectedNode.type),
        title: nodeTitle,
        meta: activeArtboard ? context : "Page node",
        icon: getSelectionSummaryIcon(selectedNode.type),
        canRefine: true,
      };
    }

    if (singleSelected) {
      const sectionTitle = formatNodeType(singleSelected.kind);
      return {
        sectionTitle,
        title: "name" in singleSelected && singleSelected.name ? singleSelected.name : formatNodeType(singleSelected.kind),
        meta: `${Math.round(singleSelected.width)} × ${Math.round(singleSelected.height)}`,
        icon: getSelectionSummaryIcon(singleSelected.kind),
        canRefine: singleSelected.kind === "artboard" || singleSelected.kind === "frame" || singleSelected.kind === "text",
      };
    }

    return {
      sectionTitle: "Canvas",
      title: "No selection",
      meta: "Select a layer or item to inspect",
      icon: getSelectionSummaryIcon(),
      canRefine: false,
    };
  }, [activeArtboard, artboardBreakpoint, selectedDesignNodes, selectedNode, singleSelected]);

  const handleRefineWithTaste = React.useCallback(() => {
    const target = selectionSummary.title === "No selection" ? "the current canvas" : selectionSummary.title;
    dispatch({
      type: "SET_PROMPT",
      value: `Refine ${target} with the active taste profile. Preserve the intent, tighten hierarchy, improve spacing, and make the result feel more Studio OS: precise, editorial, and production-ready.`,
    });
    onOpenGenerate?.();
  }, [dispatch, onOpenGenerate, selectionSummary.title]);

  const handleOpenExportTab = React.useCallback(() => {
    handleTabChange("export");
  }, [handleTabChange]);

  let inspectorContent: React.ReactNode;

  if (selectedDesignNodes.length > 0 && activeArtboard) {
    inspectorContent = (
      <>
        {selection.selectedNodeIds.length > 1 && <MultiSelectActionBar />}
        <DesignNodeInspector
          artboard={activeArtboard}
          nodes={selectedDesignNodes}
          documentColors={documentColors}
        />
      </>
    );
  } else if (selectedNode && activeArtboard) {
    inspectorContent = (
      <InspectorSkeleton
        artboard={activeArtboard}
        node={selectedNode}
        documentColors={documentColors}
      />
    );
  } else if (singleSelected?.kind === "reference") {
    inspectorContent = <ReferenceInspector key={singleSelected.id} item={singleSelected} />;
  } else if (singleSelected?.kind === "code") {
    inspectorContent = <CodeItemInspector item={singleSelected} />;
  } else if (singleSelected?.kind === "artboard") {
    inspectorContent = (
      <ArtboardInspector item={singleSelected} onOpenExport={handleOpenExportTab} />
    );
  } else {
    inspectorContent = <EmptySelection projectId={projectId} />;
  }

  // ── Scroll-to on node selection & Share scroll ───────────────────────
  const inspectorScrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!selection.selectedNodeId) return;
    const scrollEl = inspectorScrollRef.current;
    if (!scrollEl) return;
    const target = scrollEl.querySelector("[data-inspector-first-section]");
    if (target) {
      // Use block:"nearest" to prevent scroll from escaping the
      // inspector panel and shifting the page/canvas shell.
      target.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [selection.selectedNodeId]);

  React.useEffect(() => {
    if (shareScrollSignal === 0 || activeTab !== "export") return;
    const scrollEl = inspectorScrollRef.current;
    if (!scrollEl) return;
    requestAnimationFrame(() => {
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: "smooth" });
    });
  }, [shareScrollSignal, activeTab]);

  const handleAcceptPreview = React.useCallback(() => {
    dispatch({ type: "ACCEPT_AI_PREVIEW" });
  }, [dispatch]);

  const handleRejectPreview = React.useCallback(() => {
    dispatch({ type: "RESTORE_AI_PREVIEW" });
  }, [dispatch]);

  const handleVaryPreview = React.useCallback(() => {
    const aiPrompt = state.aiPreview?.prompt ?? "";
    dispatch({ type: "RESTORE_AI_PREVIEW" });
    dispatch({ type: "SET_PROMPT", value: aiPrompt });
    onBumpPromptVary?.();
  }, [dispatch, state.aiPreview?.prompt, onBumpPromptVary]);

  // ── Render ─────────────────────────────────────────────────────────

  return (
    <aside
      ref={containerRef}
      className="editor-inspector relative z-20 flex h-full min-h-0 w-[272px] min-w-[272px] max-w-[272px] shrink-0 flex-col border-l border-[var(--inspector-border)] bg-[var(--inspector-bg)]"
    >
      {/* 3-tab bar: Design | Agent | Export */}
      <InspectorTabs
        activeTab={activeTab}
        onTabChange={handleTabChange}
        agentActive={agentActive}
      />

      {activeTab === "design" && (
        <InspectorSelectionSummary
          sectionTitle={selectionSummary.sectionTitle}
          title={selectionSummary.title}
          meta={selectionSummary.meta}
          icon={selectionSummary.icon}
          showTasteAction={selectionSummary.canRefine}
          onRefineWithTaste={handleRefineWithTaste}
        />
      )}

      {/* Breakpoint badge (below header, non-desktop only) — shrink-0 */}
      {activeTab === "design" && showBreakpointBadge && activeArtboard && (
        <div className="shrink-0">
          <BreakpointBadge
            breakpoint={artboardBreakpoint as "mobile"}
            width={BREAKPOINT_WIDTHS[artboardBreakpoint]}
          />
        </div>
      )}

      {/* ── Single content area — flex-1 min-h-0, one mode at a time ── */}
      <div
        ref={inspectorScrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {activeTab === "design" ? (
          <>
            {/* AI Preview bar */}
            <AnimatePresence>
              {state.aiPreview?.active && !prompt.isGenerating && (
                <AIPreviewBar
                  onAccept={handleAcceptPreview}
                  onReject={handleRejectPreview}
                  onVary={handleVaryPreview}
                />
              )}
            </AnimatePresence>

            <div>{inspectorContent}</div>
          </>
        ) : activeTab === "export" ? (
          <ExportTab
            artboard={activeArtboard}
            artboards={artboardItems}
            components={state.components}
            selectedNodeId={selection.selectedNodeId}
            designTokens={projectTokens}
            tasteProfile={projectTasteProfile}
          />
        ) : (
          <AgentDesignHarnessPanel projectId={projectId} />
        )}
      </div>
    </aside>
  );
}
