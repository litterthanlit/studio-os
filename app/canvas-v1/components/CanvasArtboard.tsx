"use client";

import { LiveBuildPreview } from "./live-build/LiveBuildPreview";
import { useCanvasImageUploader } from "@/lib/canvas/use-canvas-asset-upload";
import * as React from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector, useCanvasStateGetter } from "@/lib/canvas/canvas-store";
import { ComposeDocumentView, exitAnyActiveTextEditing } from "./ComposeDocumentView";
import { artboardBreakpoint, resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import {
  ComposeDocumentViewV6,
  dispatchMotionReplay,
  exitAnyActiveTextEditingV6,
  treeHasReplayableMotion,
} from "./ComposeDocumentViewV6";
import { BREAKPOINT_WIDTHS, findNodeById, isDesignNodeTree } from "@/lib/canvas/compose";
import type { ArtboardItem, GenerationResult } from "@/lib/canvas/unified-canvas-state";
import { responsiveSyncArtboardIds } from "@/lib/canvas/canvas-reducer";
import { findDesignNodeById, type DesignNode, type TextSpan } from "@/lib/canvas/design-node";
import { splitCompositeId } from "@/lib/canvas/component-resolver";
import { getGenerationStage } from "@/lib/canvas/unified-canvas-state";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { GenerationAnimation } from "./GenerationAnimation";
import { VariantCarousel } from "./VariantCarousel";
import { VerificationStrip } from "./verify/VerificationStrip";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { BrainstormOptionName, useBrainstormOptionForItem } from "./BrainstormOptionBadge";

type CanvasArtboardProps = {
  item: ArtboardItem;
  tokens: DesignSystemTokens | null;
  /** Editor tool: select | hand | frame | text | prompt */
  activeTool?: string;
  isDragging?: boolean;
  isGenerating?: boolean;
  /** Live Build (1.9): sections streamed in so far for the running generation. */
  liveSections?: import("@/lib/canvas/design-node").DesignNode[];
  agentSteps?: string[];
  generationResult?: GenerationResult;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
  onOpenSectionLibrary?: (insertAtIndex: number) => void;
  /** V6: opens slide-over component library from insertion “Browse all”. */
  onOpenComponentGallery?: () => void;
  onFocusPromptWithPrefill?: (prefill: string) => void;
  onRetry?: () => void;
  onDrawComplete?: () => void;
};

const EMPTY_SELECTED_NODE_IDS: string[] = [];
const NOOP = () => {};
/** On-screen px reserved in the artboard header for the counter-scaled checks pill row. */
const VERIFICATION_PILL_RESERVE = 112;
const TEMPLATE_BADGE_STYLE: React.CSSProperties = {
  background: "#F59E0B",
  fontSize: 10,
  fontFamily: "var(--font-geist-sans), sans-serif",
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  color: "#FFFFFF",
  borderRadius: 4,
};

function handleContentClickCapture(e: React.MouseEvent<HTMLDivElement>) {
  const target = e.target as HTMLElement;
  const link = target.closest("a");
  const button = target.closest("button");
  if (link || button) {
    e.preventDefault();
  }
}

export const CanvasArtboard = React.memo(function CanvasArtboard({
  item,
  tokens,
  activeTool = "select",
  isDragging,
  isGenerating,
  liveSections,
  agentSteps,
  generationResult,
  onPointerDown,
  onOpenSectionLibrary,
  onOpenComponentGallery,
  onFocusPromptWithPrefill,
  onRetry,
  onDrawComplete,
}: CanvasArtboardProps) {
  const dispatch = useCanvasDispatch();
  const getCanvasState = useCanvasStateGetter();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const isActiveArtboard = useCanvasSelector((s) => s.selection.activeItemId === item.id);
  const brainstormMatch = useBrainstormOptionForItem(item.id);
  // An idea is chosen as a whole first. Its layers become clickable once it is selected.
  // A drag selects the idea, and live layers would take the pointer from it halfway.
  const isRestingIdea =
    Boolean(brainstormMatch) && activeTool === "select" && (isDragging || (!isSelected && !isActiveArtboard));
  const pressedRestingIdeaRef = React.useRef(false);
  const contentRef = React.useRef<HTMLDivElement>(null);

  // Variant preview: if this artboard is showing variants, display the active variant tree
  const variantPreview = useCanvasSelector((s) =>
    s.variantPreview?.itemId === item.id ? s.variantPreview : null
  );
  const displayTree = variantPreview
    ? (variantPreview.variants[variantPreview.activeIndex]?.tree ?? item.pageTree)
    : item.pageTree;

  /** V6 renderer is driven by tree shape, not tokens — sample / pre-analysis projects have DesignNode trees but null tokens. */
  const usesV6Renderer = isDesignNodeTree(displayTree);

  // Mobile artboards are mobile-native: they keep their own width and label.
  // Desktop artboards follow the editor's breakpoint toggle.
  const editorBreakpoint = useCanvasSelector((s) => s.activeBreakpoint);
  const activeBreakpoint = artboardBreakpoint(item, editorBreakpoint);
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / Math.max(zoom, 0.25);
  const components = useCanvasSelector((s) => s.components);
  const masterEditDirty = useCanvasSelector((s) => Boolean(s.masterEditSession?.dirty));
  const variableStore = useCanvasSelector((s) => s.variables ?? null);
  // Node selection only matters to the active artboard outside variant preview; the others
  // select constants and skip node-selection changes.
  const editsNodes = isActiveArtboard && !variantPreview;
  const selectedNodeId = useCanvasSelector((s) => (editsNodes ? s.selection.selectedNodeId : null));
  const selectedNodeIds = useCanvasSelector((s) =>
    editsNodes ? s.selection.selectedNodeIds : EMPTY_SELECTED_NODE_IDS
  );
  const activeInteractionState = useCanvasSelector((s) =>
    editsNodes ? (s.activeInteractionState ?? "default") : "default"
  );
  // What the artboard shows at this breakpoint: mobile overrides applied, as in the export.
  const renderTree = React.useMemo(
    () => (isDesignNodeTree(displayTree) ? resolveBreakpointTree(displayTree as DesignNode, activeBreakpoint) : displayTree),
    [displayTree, activeBreakpoint],
  );
  const breakpointWidth =
    (item.breakpoint ?? "desktop") === activeBreakpoint &&
    item.width > 0 &&
    (activeBreakpoint === "desktop" || item.width !== BREAKPOINT_WIDTHS.desktop)
      ? Math.round(item.width)
      : BREAKPOINT_WIDTHS[activeBreakpoint];
  const breakpointHeight = Math.round(
    item.height || (activeBreakpoint === "mobile" ? 812 : 900)
  );
  const artboardName =
    item.name?.trim() || `${activeBreakpoint.charAt(0).toUpperCase()}${activeBreakpoint.slice(1)}`;

  const hasReplayableMotion = React.useMemo(
    () => !isGenerating && isDesignNodeTree(displayTree) &&
      treeHasReplayableMotion(displayTree as DesignNode, activeBreakpoint, components),
    [isGenerating, displayTree, activeBreakpoint, components],
  );

  // ── Handoff sequence state ─────────────────────────────────────────
  // Tracks the transition from animation → real content
  const [handoffState, setHandoffState] = React.useState<
    "idle" | "animating" | "collapsing" | "revealing" | "normalizing"
  >("idle");
  const [contentOpacity, setContentOpacity] = React.useState(1);
  const [warmBg, setWarmBg] = React.useState(false);
  const prevIsGeneratingRef = React.useRef(isGenerating);
  const isTemplateFallback = generationResult === "template-fallback";

  // Detect isGenerating flipping from true→false (generation complete)
  React.useEffect(() => {
    const wasGenerating = prevIsGeneratingRef.current;
    prevIsGeneratingRef.current = isGenerating;

    if (wasGenerating && !isGenerating && (generationResult === "success" || isTemplateFallback)) {
      // Start handoff: animation is still showing, begin collapse phase
      setHandoffState("collapsing");
      setContentOpacity(0);
      setWarmBg(true);
    }
  }, [isGenerating, generationResult, isTemplateFallback]);

  // Handle handoff complete callback from GenerationAnimation
  const handleHandoffComplete = React.useCallback(() => {
    // Animation collapsed + cleared. Now reveal the real content.
    setHandoffState("revealing");
    // Trigger content fade-in on next frame
    requestAnimationFrame(() => {
      setContentOpacity(1);
      // After content reveal (400ms), normalize background
      setTimeout(() => {
        setHandoffState("normalizing");
        setWarmBg(false);
        // After background normalizes (150ms), done
        setTimeout(() => {
          setHandoffState("idle");
        }, 150);
      }, 400);
    });
  }, []);

  // Reset handoff state when generation starts
  React.useEffect(() => {
    if (isGenerating) {
      setHandoffState("animating");
      setContentOpacity(1);
      setWarmBg(false);
    }
  }, [isGenerating]);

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

  const handleDiscardTextEdit = React.useCallback(
    (nodeId: string) => {
      dispatch({ type: "DELETE_SECTION", itemId: item.id, nodeId });
    },
    [dispatch, item.id]
  );

  const handleSectionReorder = React.useCallback(
    (nodeId: string, newIndex: number) => {
      dispatch({
        type: "REORDER_NODE",
        itemId: item.id,
        nodeId,
        newIndex,
      });
    },
    [dispatch, item.id]
  );

  const handleNodeContentUpdate = React.useCallback(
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
        dispatch({
          type: "UPDATE_TEXT_CONTENT_SITE",
          itemId: item.id,
          nodeId,
          text: value,
        });
        return;
      }

      const existingNode = isDesignNodeTree(item.pageTree)
        ? findDesignNodeById(item.pageTree as DesignNode, nodeId)
        : findNodeById(item.pageTree, nodeId);
      const existingContent = existingNode?.content ?? {};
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
        changes: {
          content: {
            ...existingContent,
            ...patch,
          },
        },
        siteContentPatch: patch,
      });
    },
    [dispatch, item.id, item.pageTree]
  );

  const handleNodeRichTextUpdate = React.useCallback(
    (nodeId: string, text: string, richText: TextSpan[] | undefined) => {
      const contentPatch = { text, richText };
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

      const existingNode = isDesignNodeTree(item.pageTree)
        ? findDesignNodeById(item.pageTree as DesignNode, nodeId)
        : findNodeById(item.pageTree, nodeId);
      const existingContent = (existingNode?.content ?? {}) as Record<string, unknown>;
      const nextContent: Record<string, unknown> = { ...existingContent, text };
      if (richText && richText.length > 0) {
        nextContent.richText = richText;
      } else {
        delete nextContent.richText;
      }

      dispatch({
        type: "UPDATE_NODE",
        itemId: item.id,
        nodeId,
        changes: {
          content: nextContent,
        },
        siteContentPatch: contentPatch,
      });
    },
    [dispatch, item.id, item.pageTree]
  );

  const handleNodeStyleUpdate = React.useCallback(
    (nodeId: string, style: Record<string, unknown>) => {
      dispatch({
        type: "UPDATE_NODE_STYLE",
        itemId: item.id,
        nodeId,
        style: style as import("@/lib/canvas/compose").PageNodeStyle,
      });
    },
    [dispatch, item.id]
  );

  const handleInsertSectionV6 = React.useCallback(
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

  const imageUploader = useCanvasImageUploader();
  const handleReplaceNodeImage = React.useCallback(
    (nodeId: string, file: File) => {
      const applyMediaUrl = (mediaUrl: string) => {
        // Read at upload completion, not render: the site's artboards may have changed meanwhile.
        const liveItems = getCanvasState().items;
        const liveSource = liveItems.find(
          (canvasItem): canvasItem is ArtboardItem =>
            canvasItem.kind === "artboard" && canvasItem.id === item.id
        );
        const syncedArtboardIds = liveSource
          ? [...responsiveSyncArtboardIds(liveItems, liveSource)]
          : [item.id];

        dispatch({ type: "PUSH_HISTORY", description: "Replaced image" });
        syncedArtboardIds.forEach((itemId) => {
          dispatch({
            type: "UPDATE_NODE",
            itemId,
            nodeId,
            changes: {
              content: {
                ...(findNodeById(item.pageTree, nodeId)?.content ?? {}),
                mediaUrl,
                mediaAlt: file.name || "Uploaded image",
              },
            },
          });
        });
      };

      // Signed in: file storage URL (downscaled), so the canvas document never stores the bytes.
      if (imageUploader) {
        void imageUploader
          .upload(file)
          .then((asset) => applyMediaUrl(asset.imageUrl))
          .catch((error) => console.warn("[artboard] Image upload failed:", error));
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") applyMediaUrl(reader.result);
      };
      reader.readAsDataURL(file);
    },
    [dispatch, getCanvasState, imageUploader, item.pageTree, item.siteId]
  );

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: breakpointWidth,
      transition: "width 200ms ease-out",
      zIndex: item.zIndex,
    }),
    [item.x, item.y, breakpointWidth, item.zIndex]
  );

  const bodyStyle = React.useMemo<React.CSSProperties>(
    () => ({
      background: warmBg ? "#F5F5F4" : "#FFFFFF",
      borderRadius: 2,
      boxShadow: isDragging
        ? "var(--float-shadow)"
        : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 12px 32px rgba(0,0,0,0.08))",
      transition: handoffState === "normalizing" ? "background 150ms ease" : "none",
    }),
    [warmBg, isDragging, handoffState]
  );

  const contentFadeStyle = React.useMemo<React.CSSProperties>(
    () => ({
      opacity: contentOpacity,
      transition: handoffState === "revealing" ? "opacity 400ms ease-out" : "none",
    }),
    [contentOpacity, handoffState]
  );

  const emptyTokensStyle = React.useMemo<React.CSSProperties>(
    () => ({ width: breakpointWidth, minHeight: 400 }),
    [breakpointWidth]
  );

  const handleWrapperPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      // When frame/text draw tool is active, don't start artboard drag —
      // let the event bubble to V6's mergedPointerDown handler instead.
      if (activeTool === "frame" || activeTool === "text") return;
      onPointerDown?.(e, item.id, item.x, item.y);
    },
    [activeTool, item.id, item.x, item.y, onPointerDown]
  );

  // The press already selected the design, so its layers are live again when the click lands.
  const handleBodyClickCapture = (e: React.MouseEvent) => {
    if (!pressedRestingIdeaRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey && !isSelected) dispatch({ type: "SELECT_ITEM", itemId: item.id, addToSelection: true });
  };

  const handleBodyClick = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!(e.target as HTMLElement).closest("[data-node-id]")) {
        exitAnyActiveTextEditing();
        exitAnyActiveTextEditingV6();
        dispatch({ type: "SELECT_ITEM", itemId: item.id });
      }
    },
    [dispatch, item.id]
  );

  // At the 375px mobile width the counter-scaled pill row would cover the (unscaled) variant
  // carousel at low zoom, so it hides during Base/Pushed comparison there. At 1440px they only
  // meet below the 0.1 minimum zoom.
  const variantCarouselCrowded = Boolean(variantPreview) && activeBreakpoint !== "desktop";
  const showVerification =
    usesV6Renderer && !isGenerating && (isSelected || isActiveArtboard) && !variantCarouselCrowded;
  const headerReserve = showVerification ? VERIFICATION_PILL_RESERVE / Math.max(zoom, 0.05) : 0;
  const isIdea = Boolean(brainstormMatch);
  const artboardHeaderStyle = React.useMemo<React.CSSProperties>(() => {
    // Names of ideas stay readable when three of them are fitted on a small screen.
    const scale = isIdea ? 1 / zoom : invZoom;
    return {
      transform: `scale(${scale})`,
      transformOrigin: "bottom left",
      maxWidth: Math.max(40, Math.floor((breakpointWidth - headerReserve) / scale)),
    };
  }, [isIdea, zoom, invZoom, breakpointWidth, headerReserve]);
  const templateBadgeStyle = React.useMemo<React.CSSProperties>(
    () => ({
      ...TEMPLATE_BADGE_STYLE,
      transform: `scale(${invZoom})`,
      transformOrigin: "top left",
    }),
    [invZoom]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      className={cn(
        "absolute",
        brainstormMatch?.isUnpickedInPickedRound &&
          "opacity-55 hover:opacity-100 transition-opacity",
      )}
      style={wrapperStyle}
      onPointerDownCapture={() => {
        pressedRestingIdeaRef.current = isRestingIdea;
      }}
      onPointerDown={handleWrapperPointerDown}
    >
      {/* Artboard header */}
      <div
        className="relative flex items-end justify-between gap-2 select-none"
        style={{ marginBottom: 8 * invZoom }}
      >
        {/* The checks pill row sits absolutely at the header's right end, counter-scaled;
            reserve its on-screen width so it never covers the name. */}
        <div
          className="flex min-w-0 items-center gap-2"
          style={artboardHeaderStyle}
        >
          {brainstormMatch ? (
            <BrainstormOptionName itemId={item.id} match={brainstormMatch} isSelected={isSelected || isActiveArtboard} />
          ) : (
            <>
              <span
                className={cn(
                  "truncate text-[12px] leading-none transition-colors",
                  isSelected || isActiveArtboard
                    ? "text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)]"
                )}
              >
                {artboardName}{item.captureViewportOnly ? " · Editable viewport" : item.captureSourceRoute ? " · Editable copy" : ""}
              </span>
              <span className="shrink-0 text-[12px] tabular-nums leading-none text-[var(--text-muted)]">
                {breakpointWidth} × {breakpointHeight}
              </span>
            </>
          )}
          {hasReplayableMotion && (
            <button
              type="button"
              data-motion-replay-btn="true"
              aria-label="Replay motion"
              title="Replay animations"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                dispatchMotionReplay(item.id);
              }}
              className="inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--card-bg)] px-1.5 font-sans text-[10px] font-medium leading-none text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
            >
              <RotateCcw size={10} strokeWidth={1.75} aria-hidden />
              <span>Replay</span>
            </button>
          )}
        </div>
        {showVerification ? (
          <VerificationStrip
            itemId={item.id}
            tree={renderTree as DesignNode}
            breakpoint={activeBreakpoint}
            width={breakpointWidth}
            zoom={zoom}
            tokens={tokens}
            contentRef={contentRef}
            dispatch={dispatch}
            fixesDisabledReason={variantPreview ? "Pick a variant to apply fixes" : null}
          />
        ) : null}
        {/* Variant carousel — floats above the artboard header */}
        {variantPreview && <VariantCarousel itemId={item.id} />}
      </div>

      {/* Artboard body */}
      <div
        data-canvas-artboard-body="true"
        className={cn(
          "canvas-artboard relative",
          isActiveArtboard && "editing",
          isRestingIdea && "cursor-pointer hover:outline-solid hover:outline-[var(--accent)]"
        )}
        style={isRestingIdea ? { ...bodyStyle, outlineWidth: 1.5 / zoom } : bodyStyle}
        onClickCapture={handleBodyClickCapture}
        onClick={handleBodyClick}
      >
        {(isTemplateFallback && !isGenerating) || isSelected || isActiveArtboard ? (
          <SelectionOutlineOverlay
            color={isTemplateFallback && !isGenerating ? "#F59E0B" : "#4B57DB"}
            strokeWidth={isTemplateFallback && !isGenerating ? 1.5 : 1}
            zoom={zoom}
          />
        ) : null}
        {/* Template fallback badge */}
        {isTemplateFallback && !isGenerating && (
          <div
            data-editor-overlay="true"
            className="absolute top-0 left-0 z-10 px-1.5 py-0.5"
            style={templateBadgeStyle}
          >
            TEMPLATE
          </div>
        )}

        {/* Click-intercepting overlay for point-and-edit selection */}
        <div
          ref={contentRef}
          className="relative"
          onClickCapture={handleContentClickCapture}
        >
          {/* Show animation during generation or during handoff collapse */}
          {isGenerating && item.breakpoint !== "mobile" && liveSections && liveSections.length > 0 ? (
            <LiveBuildPreview sections={liveSections} width={breakpointWidth} />
          ) : (isGenerating || handoffState === "collapsing") ? (
            <GenerationAnimation
              stage={isGenerating ? getGenerationStage(agentSteps ?? []) : "building"}
              width={breakpointWidth}
              height={400}
              generationResult={generationResult}
              onHandoffComplete={handleHandoffComplete}
              onRetry={onRetry}
            />
          ) : (
            <div style={contentFadeStyle}>
              {usesV6Renderer ? (
                <ComposeDocumentViewV6
                  tree={renderTree as DesignNode}
                  breakpoint={activeBreakpoint}
                  components={components}
                  masterEditDirty={masterEditDirty}
                  selectedNodeId={selectedNodeId}
                  selectedNodeIds={selectedNodeIds}
                  onSelectNode={variantPreview ? NOOP : handleNodeSelect}
                  onToggleNodeSelection={variantPreview ? NOOP : handleToggleNodeSelection}
                  onSetSelectedNodes={variantPreview ? NOOP : handleSetSelectedNodes}
                  onUpdateContent={variantPreview ? NOOP : handleNodeContentUpdate}
                  onUpdateRichText={variantPreview ? NOOP : handleNodeRichTextUpdate}
                  onUpdateNodeStyle={variantPreview ? NOOP : handleNodeStyleUpdate}
                  onPushHistory={handlePushHistory}
                  onRevertHistorySession={variantPreview ? undefined : handleRevertHistorySession}
                  onDropNoopHistory={variantPreview ? undefined : handleDropNoopHistory}
                  onDiscardTextEdit={variantPreview ? undefined : handleDiscardTextEdit}
                  itemId={item.id}
                  zoom={zoom}
                  canvasTool={variantPreview ? "select" : activeTool}
                  // Insert bars add height, and a design must not move when it is clicked.
                  onInsertSection={brainstormMatch ? undefined : variantPreview ? NOOP : handleInsertSectionV6}
                  onOpenGallery={variantPreview ? undefined : onOpenComponentGallery}
                  onDrawComplete={variantPreview ? undefined : onDrawComplete}
                  isItemDragging={isDragging}
                  variableStore={variableStore}
                  activeInteractionState={activeInteractionState}
                  interactive={!variantPreview && !isRestingIdea}
                />
              ) : tokens ? (
                <ComposeDocumentView
                  pageTree={displayTree}
                  tokens={tokens}
                  breakpoint={item.breakpoint}
                  selectedNodeId={selectedNodeId}
                  onSelectNode={variantPreview ? NOOP : handleNodeSelect}
                  onUpdateContent={variantPreview ? NOOP : handleNodeContentUpdate}
                  onReorderSection={variantPreview ? NOOP : handleSectionReorder}
                  onOpenSectionLibrary={variantPreview ? undefined : onOpenSectionLibrary}
                  onFocusPromptWithPrefill={variantPreview ? undefined : onFocusPromptWithPrefill}
                  onReplaceImage={variantPreview ? undefined : handleReplaceNodeImage}
                  interactive={!variantPreview && !isRestingIdea}
                />
              ) : (
                <div
                  className="flex items-center justify-center bg-[var(--inspector-control-bg)] text-[12px] text-[var(--text-muted)]"
                  style={emptyTokensStyle}
                >
                  No design tokens available
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
