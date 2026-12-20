"use client";

/**
 * V3 Unified Canvas View — the single top-level canvas renderer.
 *
 * Replaces the Collect/Compose stage split. Renders all canvas items
 * (references, artboards, notes, arrows) on one infinite transformed surface.
 * Handles pan/zoom gestures, item dragging, file drop, and clipboard paste.
 */

import { readCanvasPreference, writeCanvasPreference } from "../lib/optional-storage";
import { useReferenceXray } from "../hooks/useReferenceXray";
import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { useCanvasStateGetter } from "@/lib/canvas/canvas-store";
import { getProjectState, PROJECT_STATE_UPDATED_EVENT } from "@/lib/project-store";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import {
  createMoodboardReferenceItem,
  getArtboardStartX,
  getMoodboardBounds,
} from "@/lib/canvas/unified-canvas-state";
import { convertScreenToEditableOnDemand, insertIntoPromptDraft } from "@/lib/repo/on-demand-capture";
import { isLocalOnlyDeployment } from "@/lib/convex/is-configured";
import type { AgentDirection, CanvasItem, ReferenceItem, ArtboardItem, FrameItem, NoteItem, TextItem, SketchItem } from "@/lib/canvas/unified-canvas-state";
import {
  SKETCH_INK_SWATCHES,
  resolveSketchWorldRect,
  type SketchToolStyle,
} from "@/lib/canvas/sketch-path";
import { useDrag } from "../hooks/useDrag";
import { useResize } from "../hooks/useResize";
import { useCanvasGestures } from "../hooks/useCanvasGestures";
import { useFrameDraw } from "../hooks/useFrameDraw";
import type { FrameDrawCommitPayload } from "../hooks/useFrameDraw";
import { useTextPlace } from "../hooks/useTextPlace";
import type { TextPlaceCommitPayload } from "../hooks/useTextPlace";
import { CanvasReference } from "./CanvasReference";
import { CanvasArtboard } from "./CanvasArtboard";
import { CanvasNote } from "./CanvasNote";
import { CanvasCommentPin } from "./CanvasCommentPin";
import { CanvasCode } from "./CanvasCode";
import { CanvasArrow } from "./CanvasArrow";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasText } from "./CanvasText";
import { CanvasSketch } from "./CanvasSketch";
import { CanvasPenOverlay } from "./CanvasPenOverlay";
import { CanvasSketchOverlay } from "./CanvasSketchOverlay";
import { LiveComponentDrawer } from "./LiveComponentDrawer";
import { ComponentProjectGate, ComponentSessionBoundary } from "./ComponentProjectGate";
import { useLiveComponentSession } from "../hooks/useLiveComponentSession";
import { SketchSubBar, type SketchSwatchId } from "./SketchSubBar";
import { isEditableVectorFrame, isVectorFrameItem } from "@/lib/canvas/pen-path";
import { CanvasRulersOverlay, type CanvasGuide } from "./CanvasRulersOverlay";
import { CanvasInspectOverlay } from "./CanvasInspectOverlay";
import { InspectorPanelV3 } from "./InspectorPanelV3";
import { ClaudePanel } from "./ClaudePanel";
import { EditorLeftPanel, type EditorLeftTabId } from "./EditorLeftPanel";
import { EditorTransportBar } from "./EditorTransportBar";
import { PromptComposerV2 } from "./PromptComposerV2";
import {
  findActiveBrainstormOptionForItem,
  getLatestBrainstormOptions,
  isOpenAgentDirection,
} from "@/lib/canvas/agent-direction";
import { useEditorTheme } from "../hooks/useEditorTheme";
import { EditorShortcutsModal } from "./EditorShortcutsModal";
import { IconPrompt } from "./EditorIcons";
import { BREAKPOINT_WIDTHS, findNodeById, isDesignNodeTree, type Breakpoint, type PageNode } from "@/lib/canvas/compose";
import { artboardDisplayDimensions } from "@/lib/canvas/responsive-tree";
import { exitAnyActiveTextEditing } from "./ComposeDocumentView";
import { useReferenceExtractor } from "../hooks/useReferenceExtractor";
import { isModalDialogOpen, useCanvasKeyboard, type ClipboardEntry } from "../hooks/useCanvasKeyboard";
import { AnimatePresence } from "framer-motion";
import { Plug, X } from "lucide-react";
import { SectionLibraryPanel } from "./SectionLibraryPanel";
import { ComponentGalleryPanel } from "./ComponentGalleryPanel";
import {
  CANVAS_SEL_FILL_SOFT,
  CANVAS_SEL_PRIMARY,
} from "@/app/canvas-v1/canvas-selection-tokens";
import { MiniRail } from "./MiniRail";
import { WelcomeOverlay, useWelcomeOverlay } from "./WelcomeOverlay";
import {
  parseDesignNodesFromClipboard,
  cloneNodesForPaste,
  setMemoryDesignClip,
} from "@/lib/canvas/design-clipboard";
import { computeDesignPasteTarget } from "@/lib/canvas/design-paste-target";
import { findDesignNodeById, type DesignNode } from "@/lib/canvas/design-node";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { canvasItemToDesignNode, getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { MasterEditOverlay } from "./MasterEditOverlay";
import { AgentSelectionOverlay } from "./AgentSelectionOverlay";
import { DimensionPill } from "./DimensionPill";
import { AltSpacingOverlay } from "./AltSpacingOverlay";
import { CanvasAssetUploadContext, useCanvasAssetUpload } from "@/lib/canvas/use-canvas-asset-upload";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { takeFitOnOpen } from "@/lib/canvas/fit-on-open";
import { useDataUrlAssetMigration, withAssetIdentity } from "@/lib/canvas/use-data-url-asset-migration";
import type { HandlePosition } from "../hooks/useResize";
import { postToEmbedHost, type CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import {
  EmbedLocalOptionPickContext,
  type LocalEmbedOptionPickHandler,
} from "@/lib/embed/embed-bridge-context";

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Max dimension (longest side) for dropped/pasted reference images */
const REF_IMAGE_MAX_DIM = 400;
const REF_IMAGE_FALLBACK = 200;

/** Display size on the moodboard for an uploaded image of the given pixel size. */
function referenceDisplaySize(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: REF_IMAGE_FALLBACK, height: REF_IMAGE_FALLBACK };
  const longest = Math.max(width, height);
  const scale = longest > REF_IMAGE_MAX_DIM ? REF_IMAGE_MAX_DIM / longest : 1;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

type UnifiedCanvasViewProps = {
  projectId: string;
  initialFocusItemId?: string | null;
  initialFocusNodeId?: string | null;
  initialFocusDirectionId?: string | null;
  initialDecisionId?: string | null;
  initialOpenClaude?: boolean;
  embedConfig?: CanvasEmbedConfig;
};

function createLoadingArtboards(currentItems: CanvasItem[]) {
  const startX = getArtboardStartX(currentItems);
  const gap = 80;
  const emptyPage = {
    id: "loading-page",
    type: "page" as const,
    name: "Loading",
    children: [],
  };

  return [
    { id: "loading-desktop", breakpoint: "desktop" as const, width: BREAKPOINT_WIDTHS.desktop, x: startX, name: `Desktop ${BREAKPOINT_WIDTHS.desktop}` },
    { id: "loading-mobile", breakpoint: "mobile" as const, width: BREAKPOINT_WIDTHS.mobile, x: startX + BREAKPOINT_WIDTHS.desktop + gap, name: `Mobile ${BREAKPOINT_WIDTHS.mobile}` },
  ].map((artboard, index) => ({
    ...artboard,
    kind: "artboard" as const,
    y: 100,
    height: artboard.breakpoint === "desktop" ? 1780 : 1320,
    zIndex: 1000 + index,
    locked: true,
    siteId: "loading-site",
    pageTree: emptyPage,
    compiledCode: null,
  }));
}

// ── Visible canvas rect ─────────────────────────────────────────────
// The canvas surface is full-bleed under floating chrome (top pills, bottom
// tool dock, left/right islands). Fit and zoom math target the uncovered
// rect. On small screens the side panels are temporary overlays and the
// header wraps to two rows. Fit to the space available after closing them.

const CHROME_GAP = 12;
const TOP_CHROME_INSET = 56; // MiniRail: top-3 (12px) + h-11 (44px)
const BOTTOM_CHROME_INSET = 56; // EditorTransportBar: bottom-3 (12px) + h-11 (44px)

type VisibleCanvasRect = { x: number; y: number; width: number; height: number };

function getVisibleCanvasRect(container: HTMLElement): VisibleCanvasRect {
  const viewW = container.clientWidth;
  const viewH = container.clientHeight;
  const containerRect = container.getBoundingClientRect();
  const shell = container.parentElement;

  let left = 0;
  let right = viewW;
  const rail = shell?.querySelector<HTMLElement>(":scope > header");
  const overlays = shell?.hasAttribute("data-overlay-panels");
  const leftPanel = !overlays && shell?.querySelector<HTMLElement>(":scope > .editor-left-panel");
  if (leftPanel) {
    const r = leftPanel.getBoundingClientRect();
    if (r.width > 0) left = Math.max(left, r.right - containerRect.left + CHROME_GAP);
  }
  const inspector = !overlays && shell?.querySelector<HTMLElement>(
    ":scope > .editor-inspector, :scope > .editor-claude-panel",
  );
  if (inspector) {
    const r = inspector.getBoundingClientRect();
    if (r.width > 0) right = Math.min(right, r.left - containerRect.left - CHROME_GAP);
  }

  const railBottom = rail ? rail.getBoundingClientRect().bottom - containerRect.top : 0;
  const top = Math.max(TOP_CHROME_INSET, railBottom) + CHROME_GAP;
  const bottom = viewH - BOTTOM_CHROME_INSET - CHROME_GAP;

  // Degenerate viewport (tiny window): fall back to the whole surface.
  if (right - left < 120 || bottom - top < 120) {
    return { x: 0, y: 0, width: viewW, height: viewH };
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Pan/zoom that fits a canvas-space box inside the visible rect with padding. */
function fitBoxInVisibleRect(
  container: HTMLElement,
  box: { x: number; y: number; width: number; height: number },
  padding: number,
  maxZoom: number,
): { pan: { x: number; y: number }; zoom: number } {
  const view = getVisibleCanvasRect(container);
  // Keep the padding from eating most of a narrow visible rect.
  const padX = Math.min(padding, view.width * 0.15);
  const padY = Math.min(padding, view.height * 0.15);
  const newZoom = Math.min(
    (view.width - padX * 2) / Math.max(box.width, 1),
    (view.height - padY * 2) / Math.max(box.height, 1),
    maxZoom,
  );
  const zoom = Math.max(0.1, Math.min(8, newZoom));
  return {
    pan: {
      x: view.x + (view.width - box.width * zoom) / 2 - box.x * zoom,
      y: view.y + (view.height - box.height * zoom) / 2 - box.y * zoom,
    },
    zoom,
  };
}

function getVisibleCanvasCenter(container: HTMLElement): { x: number; y: number } {
  const view = getVisibleCanvasRect(container);
  return { x: view.x + view.width / 2, y: view.y + view.height / 2 };
}

function getItemWorldRect(
  item: CanvasItem,
  allItems: readonly CanvasItem[],
  activeBreakpoint?: Breakpoint,
): { x: number; y: number; width: number; height: number } {
  if (item.kind === "sketch") {
    const resolved = resolveSketchWorldRect(item, allItems);
    return { x: resolved.x, y: resolved.y, width: resolved.width, height: resolved.height };
  }
  if (item.kind === "artboard") {
    const dims = artboardDisplayDimensions(item, activeBreakpoint);
    return { x: item.x, y: item.y, width: dims.width, height: dims.height };
  }
  return { x: item.x, y: item.y, width: item.width, height: item.height };
}

function getLatestOptionsMessageId(direction: AgentDirection): string | null {
  const messages = direction.messages;
  if (!messages || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.options && msg.options.length > 0) return msg.id;
  }
  return null;
}

function getDirectionFocusItemIds(
  direction: AgentDirection,
  allItems: readonly CanvasItem[],
): string[] {
  const presentIds = new Set(allItems.map((i) => i.id));
  const optionItemIds = getLatestBrainstormOptions(direction)
    .map((opt) => opt.artifactItemId)
    .filter((id): id is string => typeof id === "string" && presentIds.has(id));
  if (optionItemIds.length > 0) return optionItemIds;

  const sketchIds = (direction.sketchItemIds ?? []).filter((id) => presentIds.has(id));
  if (sketchIds.length > 0) return sketchIds;

  if (direction.targetItemId && presentIds.has(direction.targetItemId)) {
    return [direction.targetItemId];
  }
  return [];
}

function isTypingInEditableElement(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  return (
    active.tagName === "INPUT" ||
    active.tagName === "TEXTAREA" ||
    active.isContentEditable
  );
}

const LAYERS_DEFAULT_OPEN_QUERY = "(min-width: 1200px)";
const OVERLAY_PANELS_QUERY = "(max-width: 920px)";
const EMBED_COMPACT_LEFT_THRESHOLD = 1100;
const EMBED_COMPACT_RIGHT_THRESHOLD = 860;

function subscribePanelQueries(onChange: () => void): () => void {
  const queries = [LAYERS_DEFAULT_OPEN_QUERY, OVERLAY_PANELS_QUERY].map((q) => window.matchMedia(q));
  for (const query of queries) query.addEventListener("change", onChange);
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange);
  };
}

export function UnifiedCanvasView({
  projectId,
  initialFocusItemId,
  initialFocusNodeId,
  initialFocusDirectionId,
  initialDecisionId = null,
  initialOpenClaude,
  embedConfig,
}: UnifiedCanvasViewProps) {
  const componentSession = useLiveComponentSession(projectId, initialDecisionId, embedConfig);
  const componentOpen = Boolean(componentSession.decisionId || componentSession.selectedComponent);
  const { state, dispatch, agentPresence, isHydrated, initialReconcileDone, queueEmbedPick, flushLocalDraft } = useCanvas();
  const getCanvasState = useCanvasStateGetter();
  const projectIdRef = React.useRef(projectId);
  const viewportEpochRef = React.useRef(0);
  const focusTokenRef = React.useRef(0);
  const [pendingFocus, setPendingFocus] = React.useState<{
    ids: string[];
    token: number;
    epoch: number;
    projectId: string;
  } | null>(null);
  const pendingFocusRef = React.useRef(pendingFocus);
  const imageUploader = useCanvasAssetUpload(projectId);
  // Existing data-URL images move to file storage in the background once signed in.
  useDataUrlAssetMigration({ items: state.items, uploader: imageUploader, dispatch });
  const { viewport, items } = state;
  const viewportRef = React.useRef(viewport);
  const pendingViewportPanRef = React.useRef<{ x: number; y: number } | null>(null);
  const sentViewportPansRef = React.useRef(new WeakSet<{ x: number; y: number }>());
  React.useLayoutEffect(() => {
    const pendingPan = pendingViewportPanRef.current;
    if (pendingPan !== null) {
      if (viewport.pan === pendingPan) {
        pendingViewportPanRef.current = null;
        viewportRef.current = viewport;
        return;
      }
      if (sentViewportPansRef.current.has(viewport.pan)) {
        // Stale intermediate commit from our own rapid pan/zoom burst: do not rewind viewportRef.
        return;
      }
      // External viewport change (e.g. remote apply or reset): adopt it.
      pendingViewportPanRef.current = null;
    }
    viewportRef.current = viewport;
  }, [viewport]);
  const commitViewport = React.useCallback(
    (next: { pan: { x: number; y: number }; zoom: number }) => {
      viewportRef.current = next;
      pendingViewportPanRef.current = next.pan;
      sentViewportPansRef.current.add(next.pan);
      dispatch({ type: "SET_VIEWPORT", pan: next.pan, zoom: next.zoom });
    },
    [dispatch],
  );
  const loadingArtboards = React.useMemo(() => createLoadingArtboards(items), [items]);
  const hasArtboards = React.useMemo(() => items.some((item) => item.kind === "artboard"), [items]);
  const referenceCount = React.useMemo(
    () => items.filter((item) => item.kind === "reference" && !isCapturedPageReference(item)).length,
    [items],
  );
  const hasSketches = React.useMemo(() => items.some((item) => item.kind === "sketch"), [items]);
  const moodboardBounds = React.useMemo(() => getMoodboardBounds(items), [items]);
  // Reference X-ray (1.8): X toggles, 1–7 assign roles, Esc exits.
  const [xray] = useReferenceXray();

  // Welcome overlay for first-time users
  const { visible: welcomeVisible, dismiss: dismissWelcome } = useWelcomeOverlay();

  const { effectiveTheme: editorEffectiveTheme, preference, cyclePreference } = useEditorTheme();
  const forcedEmbedTheme =
    embedConfig?.forcedTheme === "light" || embedConfig?.forcedTheme === "dark"
      ? embedConfig.forcedTheme
      : null;
  const effectiveTheme = forcedEmbedTheme ?? editorEffectiveTheme;
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);

  const shellRef = React.useRef<HTMLDivElement>(null);
  const compactBreakpoints = Boolean(embedConfig?.compactBreakpoints);
  const [compactContainerWidth, setCompactContainerWidth] = React.useState<number | null>(null);
  const prevCompactWidthRef = React.useRef<number | null>(null);

  // Panel visibility & tab state
  // Layers defaults to open at 1200px and wider, collapsed below, so on a narrow window the
  // artboard isn't squeezed between Layers and the Inspector. The default comes from matchMedia
  // through useSyncExternalStore (server snapshot: open), so hydration never mismatches. Once the
  // user toggles (MiniRail button or shortcut), that choice wins and resizing no longer changes
  // it. Visibility is not persisted across loads.
  const layout = React.useSyncExternalStore(
    subscribePanelQueries,
    () => window.matchMedia(OVERLAY_PANELS_QUERY).matches
      ? "overlay" : window.matchMedia(LAYERS_DEFAULT_OPEN_QUERY).matches ? "wide" : "standard",
    () => "wide",
  );
  const layersWideByDefault = layout === "wide";
  const overlayPanels = compactBreakpoints && compactContainerWidth !== null
    ? compactContainerWidth < EMBED_COMPACT_RIGHT_THRESHOLD
    : layout === "overlay";
  const localOnly = isLocalOnlyDeployment();
  const claudeAvailable = !embedConfig && !localOnly;
  const welcomeSources = initialOpenClaude && !embedConfig && localOnly;
  const [overlayPanel, setOverlayPanel] = React.useState<"layers" | "inspector" | null>(welcomeSources ? "layers" : null);
  const layersAutoOpen = compactBreakpoints
    ? compactContainerWidth === null
      ? layersWideByDefault
      : compactContainerWidth >= EMBED_COMPACT_LEFT_THRESHOLD
    : layersWideByDefault;
  const inspectorAutoOpen = compactBreakpoints
    ? compactContainerWidth === null
      ? true
      : compactContainerWidth >= EMBED_COMPACT_RIGHT_THRESHOLD
    : true;

  const [layersUserChoice, setLayersUserChoice] = React.useState<boolean | null>(welcomeSources ? true : null);
  const [leftPanelTab, setLeftPanelTab] = React.useState<EditorLeftTabId>(welcomeSources ? "sources" : "layers");
  const [promptDrawerOpen, setPromptDrawerOpen] = React.useState(false);
  const [drawerView, setDrawerView] = React.useState<"direction" | "brainstorm">("direction");
  const [activeBrainstormDirectionId, setActiveBrainstormDirectionId] = React.useState<string | null>(null);
  const [attachedBrainstormSketchIds, setAttachedBrainstormSketchIds] = React.useState<string[]>([]);
  const [liveOptionsBanner, setLiveOptionsBanner] = React.useState<{
    directionId: string;
    optionCount: number;
    itemIds: string[];
  } | null>(null);
  const [promptVarySignal, setPromptVarySignal] = React.useState(0);
  const pendingDirectionCount = React.useMemo(
    () => (state.agentDirections ?? []).filter(isOpenAgentDirection).length,
    [state.agentDirections],
  );
  const hasAgentContext = Boolean(agentPresence) || pendingDirectionCount > 0;
  const hasEngineWork = Boolean(state.prompt.value.trim()) || Boolean(state.prompt.isGenerating);
  const [directionMode, setDirectionMode] = React.useState<"auto" | "engine" | "agent">("auto");
  if (directionMode === "auto" && hasAgentContext && !hasEngineWork) {
    setDirectionMode("agent");
  }
  const directionTarget = directionMode === "agent" ? "agent" : "engine";

  const [inspectorUserChoice, setInspectorUserChoice] = React.useState<boolean | null>(null);
  const [claudeOpen, setClaudeOpen] = React.useState<boolean>(() =>
    Boolean(initialOpenClaude && claudeAvailable),
  );
  React.useEffect(() => {
    if (!initialOpenClaude || embedConfig || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("welcome")) {
      url.searchParams.delete("welcome");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [initialOpenClaude, embedConfig]);
  // Keep the user's desktop layout independent from the single open mobile panel.
  const showLayers = overlayPanels
    ? overlayPanel === "layers" && !claudeOpen && !promptDrawerOpen
    : layersUserChoice ?? layersAutoOpen;
  const showInspector = overlayPanels
    ? overlayPanel === "inspector" && !claudeOpen && !promptDrawerOpen
    : inspectorUserChoice ?? inspectorAutoOpen;
  const handleToggleLayers = React.useCallback(() => {
    if (overlayPanels) {
      setClaudeOpen(false);
      setPromptDrawerOpen(false);
      setOverlayPanel(showLayers ? null : "layers");
    } else {
      setLayersUserChoice(!showLayers);
    }
  }, [overlayPanels, showLayers]);
  const handleToggleInspector = React.useCallback(() => {
    setClaudeOpen(false);
    if (overlayPanels) {
      setPromptDrawerOpen(false);
      setOverlayPanel(showInspector ? null : "inspector");
    } else {
      setInspectorUserChoice(claudeOpen || !showInspector);
    }
  }, [claudeOpen, overlayPanels, showInspector]);

  React.useLayoutEffect(() => {
    if (!compactBreakpoints) return;
    const el = shellRef.current;
    if (!el) return;

    const updateWidth = (width: number) => {
      if (width <= 0) return;
      const prev = prevCompactWidthRef.current;
      prevCompactWidthRef.current = width;
      setCompactContainerWidth(width);
      if (prev !== null && prev >= EMBED_COMPACT_LEFT_THRESHOLD && width < EMBED_COMPACT_LEFT_THRESHOLD) {
        setLayersUserChoice(null);
      }
      if (prev !== null && prev >= EMBED_COMPACT_RIGHT_THRESHOLD && width < EMBED_COMPACT_RIGHT_THRESHOLD) {
        setInspectorUserChoice(null);
      }
    };

    updateWidth(el.clientWidth || window.innerWidth);

    if (typeof ResizeObserver === "undefined") {
      const onResize = () => updateWidth(el.clientWidth || window.innerWidth);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }

    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect?.width ?? el.clientWidth;
      updateWidth(measured);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [compactBreakpoints]);

  React.useEffect(() => {
    if (!embedConfig) return;
    const handleEmbedIdeChords = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey;
      if (!isMeta || e.altKey) return;
      const key = e.key.toLowerCase();
      if ((e.shiftKey && key === "p") || (!e.shiftKey && (key === "p" || key === "w"))) {
        // Keep host IDE chords native in embedded webviews (never preventDefault).
        return;
      }
    };
    window.addEventListener("keydown", handleEmbedIdeChords, true);
    return () => window.removeEventListener("keydown", handleEmbedIdeChords, true);
  }, [embedConfig]);

  const lastPostedSelectionRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!embedConfig) {
      lastPostedSelectionRef.current = null;
      return;
    }
    const payload = {
      activeItemId: state.selection.activeItemId ?? null,
      selectedNodeId: state.selection.selectedNodeId ?? null,
      selectedNodeIds: state.selection.selectedNodeIds ?? [],
      selectedItemIds: state.selection.selectedItemIds ?? [],
    };
    const key = JSON.stringify(payload);
    if (lastPostedSelectionRef.current === null) {
      lastPostedSelectionRef.current = key;
      if (
        !payload.activeItemId &&
        !payload.selectedNodeId &&
        payload.selectedNodeIds.length === 0 &&
        payload.selectedItemIds.length === 0
      ) {
        return;
      }
    } else if (lastPostedSelectionRef.current === key) {
      return;
    }
    lastPostedSelectionRef.current = key;
    postToEmbedHost(
      {
        type: "studio-os:selection-changed",
        ...payload,
      },
      embedConfig.parentOrigin ?? undefined,
    );
  }, [embedConfig, state.selection]);

  const queueLocalEmbedPick = React.useMemo<LocalEmbedOptionPickHandler | null>(() => {
    const origin = embedConfig?.parentOrigin;
    if (!origin || !queueEmbedPick) return null;
    return (pick) => queueEmbedPick(pick, (saved) => {
      postToEmbedHost({ type: "studio-os:option-picked", ...saved }, origin);
    });
  }, [embedConfig?.parentOrigin, queueEmbedPick]);
  const [agentMenuOpen, setAgentMenuOpen] = React.useState(false);
  const [exportMenu, setExportMenu] = React.useState<{ trigger?: HTMLButtonElement } | null>(null);
  const [showComponentGallery, setShowComponentGallery] = React.useState(false);
  const [activeTool, setActiveTool] = React.useState("select");
  const [sketchStyle, setSketchStyle] = React.useState<SketchToolStyle>("pen");
  const [sketchSwatchId, setSketchSwatchId] = React.useState<SketchSwatchId>("ink");
  const [sketchEraser, setSketchEraser] = React.useState(false);
  const [activeSessionSketchId, setActiveSessionSketchId] = React.useState<string | null>(null);
  const [editingVectorItemId, setEditingVectorItemId] = React.useState<string | null>(null);
  const editingVectorFrame = React.useMemo<FrameItem | null>(() => {
    if (!editingVectorItemId) return null;
    const found = items.find((i) => i.id === editingVectorItemId && i.kind === "frame");
    return found && found.kind === "frame" ? found : null;
  }, [editingVectorItemId, items]);
  const [inspectMode, setInspectMode] = React.useState(false);
  const [showRulers, setShowRulers] = React.useState(false);
  const [guides, setGuides] = React.useState<CanvasGuide[]>([]);
  const [openCommentId, setOpenCommentId] = React.useState<string | null>(null);
  const [sectionLibraryInsertIndex, setSectionLibraryInsertIndex] =
    React.useState<number | null>(null);

  // Load persisted canvas guides for project
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(`studio-os:canvas-guides:${projectId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setGuides(parsed);
      }
    } catch {
      // ignore storage errors
    }
  }, [projectId]);

  React.useEffect(() => {
    try {
      localStorage.setItem(`studio-os:canvas-guides:${projectId}`, JSON.stringify(guides));
    } catch {
      // ignore storage errors
    }
  }, [projectId, guides]);
  const [viewportChrome, setViewportChrome] = React.useState({
    width: null as number | null,
    rightInset: 0,
  });

  React.useEffect(() => {
    const updateViewportChrome = () => {
      const visualViewport = window.visualViewport;
      const layoutWidth = window.innerWidth;
      const visibleWidth = visualViewport?.width ?? layoutWidth;
      const offsetLeft = visualViewport?.offsetLeft ?? 0;

      setViewportChrome({
        width: Math.max(320, Math.round(visibleWidth)),
        rightInset: Math.max(0, Math.round(layoutWidth - visibleWidth - offsetLeft)),
      });
    };

    updateViewportChrome();
    window.addEventListener("resize", updateViewportChrome);
    window.visualViewport?.addEventListener("resize", updateViewportChrome);
    window.visualViewport?.addEventListener("scroll", updateViewportChrome);

    return () => {
      window.removeEventListener("resize", updateViewportChrome);
      window.visualViewport?.removeEventListener("resize", updateViewportChrome);
      window.visualViewport?.removeEventListener("scroll", updateViewportChrome);
    };
  }, []);

  const shellViewportStyle = React.useMemo(
    () =>
      ({
        "--editor-visible-width": viewportChrome.width ? `${viewportChrome.width}px` : "100dvw",
        "--editor-viewport-right-inset": `${viewportChrome.rightInset}px`,
        width: "var(--editor-visible-width)",
        maxWidth: "var(--editor-visible-width)",
      }) as React.CSSProperties,
    [viewportChrome]
  );

  // Marquee is no longer a tool — box-select uses Cursor (select) only.
  React.useEffect(() => {
    if (activeTool === "marquee") setActiveTool("select");
  }, [activeTool]);

  const handleOpenSectionLibrary = React.useCallback((insertAtIndex: number) => {
    setSectionLibraryInsertIndex(insertAtIndex);
  }, []);

  const handleOpenComponentGallery = React.useCallback(() => {
    setShowComponentGallery(true);
  }, []);

  const handleOpenAgentMenu = React.useCallback(() => {
    setExportMenu(null);
    setAgentMenuOpen(true);
  }, []);

  // Discrete zoom flag — enables CSS transition during step/zoom-to-fit/zoom-to-selection actions
  const [isDiscreteZoom, setIsDiscreteZoom] = React.useState(false);
  const discreteZoomTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerDiscreteZoom = React.useCallback(() => {
    setIsDiscreteZoom(true);
    if (discreteZoomTimerRef.current) clearTimeout(discreteZoomTimerRef.current);
    discreteZoomTimerRef.current = setTimeout(() => setIsDiscreteZoom(false), 200);
  }, []);

  React.useEffect(() => {
    return () => {
      if (discreteZoomTimerRef.current) {
        clearTimeout(discreteZoomTimerRef.current);
        discreteZoomTimerRef.current = null;
      }
    };
  }, []);

  // Prompt textarea ref for focus management
  const promptTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const promptRetryRef = React.useRef<(() => void) | null>(null);

  const openPromptDrawer = React.useCallback(() => {
    setPromptDrawerOpen(true);
    setTimeout(() => promptTextareaRef.current?.focus(), 0);
  }, []);

  const openEngineDirection = React.useCallback(() => {
    setDrawerView("direction");
    setDirectionMode("engine");
    openPromptDrawer();
  }, [openPromptDrawer]);

  const togglePromptDrawer = React.useCallback(() => {
    // Read the committed value instead of using an updater: the focus side effect
    // must not live inside a state updater (StrictMode runs updaters twice).
    if (promptDrawerOpen) {
      setPromptDrawerOpen(false);
    } else {
      openPromptDrawer();
    }
  }, [promptDrawerOpen, openPromptDrawer]);

  const penCommitRef = React.useRef<(() => boolean) | null>(null);

  const handleEditVector = React.useCallback((itemId: string) => {
    if (itemId === editingVectorItemId) return;
    const item = items.find((candidate) => candidate.id === itemId);
    if (!isEditableVectorFrame(item) || penCommitRef.current?.() === false) return;
    dispatch({ type: "SELECT_ITEM", itemId });
    setEditingVectorItemId(itemId);
    setActiveTool("select");
  }, [dispatch, editingVectorItemId, items]);

  const handleToolChange = React.useCallback(
    (tool: string) => {
      if (tool === "prompt") {
        togglePromptDrawer();
        return;
      }
      if (tool === "pen" && (activeTool === "pen" || editingVectorItemId !== null)) return;
      if (penCommitRef.current?.() === false) return;
      setEditingVectorItemId(null);
      if (tool !== "sketch") {
        setActiveSessionSketchId(null);
        setSketchEraser(false);
      }
      setActiveTool(tool);
    },
    [activeTool, editingVectorItemId, togglePromptDrawer]
  );

  // Close the Direction drawer on Escape pressed inside it (attached to the drawer as
  // onKeyDown, bubble phase). Escape elsewhere belongs to the canvas, text editing, drags
  // and overlays, most of which do not preventDefault, so a window-level check could
  // not tell whether they handled it. Inner handlers that consume Escape (the portaled
  // taste dialog) preventDefault; IME composition Escape cancels the composition only.
  const handlePromptDrawerKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Marks it handled so useCanvasKeyboard does not also walk the selection up.
    e.preventDefault();
    setPromptDrawerOpen(false);
  }, []);

  const handleRetryGeneration = React.useCallback(() => {
    setDrawerView("direction");
    setDirectionMode("engine");
    setPromptDrawerOpen(true);
    promptRetryRef.current?.();
  }, []);

  const focusPromptWithPrefill = React.useCallback((prefill: string) => {
    setDrawerView("direction");
    setDirectionMode("engine");
    setPromptDrawerOpen(true);
    dispatch({ type: "SET_PROMPT", value: prefill });
    setTimeout(() => {
      const textarea = promptTextareaRef.current;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(prefill.length, prefill.length);
      }
    }, 0);
  }, [dispatch]);

  const insertPromptSnippet = React.useCallback(
    (snippet: string) => {
      const existingTextarea = promptTextareaRef.current;
      const isFocused =
        typeof document !== "undefined" &&
        existingTextarea !== null &&
        document.activeElement === existingTextarea;
      const currentDraft = existingTextarea?.value ?? getCanvasState().prompt.value ?? "";
      const selection = isFocused
        ? {
            start: existingTextarea.selectionStart ?? currentDraft.length,
            end: existingTextarea.selectionEnd ?? currentDraft.length,
          }
        : null;
      const { value, cursor } = insertIntoPromptDraft(currentDraft, snippet, selection);
      setDrawerView("direction");
      setDirectionMode("engine");
      setPromptDrawerOpen(true);
      dispatch({ type: "SET_PROMPT", value });
      setTimeout(() => {
        const textarea = promptTextareaRef.current;
        if (textarea) {
          textarea.focus();
          textarea.setSelectionRange(cursor, cursor);
        }
      }, 0);
    },
    [dispatch, getCanvasState],
  );

  const bumpPromptVary = React.useCallback(() => {
    setDrawerView("direction");
    setDirectionMode("engine");
    setPromptVarySignal((v) => v + 1);
  }, []);

  const promptSelectedNode: DesignNode | PageNode | null = React.useMemo(() => {
    const selectedIds = state.selection.selectedItemIds ?? [];
    const selected = items.filter((item) => selectedIds.includes(item.id));
    const single = selected.length === 1 ? selected[0] : null;

    let artboard: ArtboardItem | null = null;
    if (single?.kind === "artboard") {
      artboard = single as ArtboardItem;
    } else if (single?.kind === "frame" || single?.kind === "text") {
      const item = single as FrameItem | TextItem;
      artboard = {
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
        pageTree: canvasItemToDesignNode(item),
        compiledCode: null,
      } as ArtboardItem;
    }

    if (!artboard || !state.selection.selectedNodeId) return null;
    if (isDesignNodeTree(artboard.pageTree)) {
      const rawTree = artboard.pageTree as unknown as DesignNode;
      const direct = findDesignNodeById(rawTree, state.selection.selectedNodeId);
      if (direct) return direct;
      if (state.selection.selectedNodeId.includes("::") || (state.components?.length ?? 0) > 0) {
        const resolved = resolveTree(rawTree, state.components ?? []);
        return findDesignNodeById(resolved, state.selection.selectedNodeId);
      }
      return null;
    }
    return findNodeById(artboard.pageTree as PageNode, state.selection.selectedNodeId);
  }, [items, state.components, state.selection.selectedItemIds, state.selection.selectedNodeId]);

  // Stable refs so zoom keyboard shortcuts can call implementations defined after containerRef
  const zoomInRef = React.useRef<(() => void) | null>(null);
  const zoomOutRef = React.useRef<(() => void) | null>(null);
  const zoomTo100Ref = React.useRef<(() => void) | null>(null);
  const zoomToFitRef = React.useRef<(() => void) | null>(null);
  const zoomToSelectionRef = React.useRef<(() => void) | null>(null);
  const zoomInStable = React.useCallback(() => zoomInRef.current?.(), []);
  const zoomOutStable = React.useCallback(() => zoomOutRef.current?.(), []);
  const zoomTo100Stable = React.useCallback(() => zoomTo100Ref.current?.(), []);
  const zoomToFitStable = React.useCallback(() => zoomToFitRef.current?.(), []);
  const zoomToSelectionStable = React.useCallback(() => zoomToSelectionRef.current?.(), []);

  // Cross-context clipboard for canvas ↔ artboard transfers
  const [clipboard, setClipboard] = React.useState<ClipboardEntry | null>(null);

  // Turn on edge rulers automatically when selecting the Ruler tool
  React.useEffect(() => {
    if (activeTool === "ruler") setShowRulers(true);
  }, [activeTool]);

  const activeSketchSwatch =
    SKETCH_INK_SWATCHES.find((s) => s.id === sketchSwatchId) ?? SKETCH_INK_SWATCHES[0];
  const sketchColor =
    effectiveTheme === "dark" ? activeSketchSwatch.darkColor : activeSketchSwatch.color;

  const exitSketchMode = React.useCallback(() => {
    setActiveSessionSketchId(null);
    setSketchEraser(false);
    setActiveTool("select");
  }, []);

  const handleContinueSketching = React.useCallback((sketchId: string) => {
    const existing = items.find(
      (item): item is SketchItem => item.kind === "sketch" && item.id === sketchId,
    );
    if (existing && existing.visible === false) {
      dispatch({ type: "PUSH_HISTORY", description: "Show sketch" });
      dispatch({
        type: "UPDATE_SKETCH",
        sketchId,
        patch: { visible: true },
      });
    }
    setSketchEraser(false);
    setActiveSessionSketchId(sketchId);
    setActiveTool("sketch");
  }, [dispatch, items]);

  const handleOpenBrainstormFromSketch = React.useCallback(
    (explicitSketchId?: string) => {
      const sketches = items.filter((i): i is SketchItem => i.kind === "sketch");
      const targetSketch =
        (explicitSketchId
          ? sketches.find((s) => s.id === explicitSketchId)
          : undefined) ??
        (activeSessionSketchId
          ? sketches.find((s) => s.id === activeSessionSketchId)
          : undefined) ??
        sketches.reduce<SketchItem | undefined>(
          (best, s) => (!best || s.zIndex >= best.zIndex ? s : best),
          undefined,
        );
      if (targetSketch) {
        dispatch({ type: "SELECT_ITEM", itemId: targetSketch.id });
        setAttachedBrainstormSketchIds((prev) =>
          prev.includes(targetSketch.id) ? prev : [...prev, targetSketch.id],
        );
        if (targetSketch.targetItemId) {
          const matchedOption = findActiveBrainstormOptionForItem(
            state.agentDirections,
            targetSketch.targetItemId,
          );
          if (matchedOption) {
            setActiveBrainstormDirectionId(matchedOption.direction.id);
          }
        }
      }
      exitSketchMode();
      setDrawerView("brainstorm");
      setPromptDrawerOpen(true);
    },
    [activeSessionSketchId, dispatch, exitSketchMode, items, state.agentDirections],
  );

  const commentItems = React.useMemo(
    () => items.filter((i): i is NoteItem => i.kind === "note" && i.variant === "comment"),
    [items],
  );
  const unresolvedCommentCount = React.useMemo(
    () => commentItems.filter((c) => !c.resolved && c.text.trim().length > 0).length,
    [commentItems],
  );
  // Keyboard shortcuts
  useCanvasKeyboard({
    state,
    dispatch,
    activeTool,
    onToggleLayers: handleToggleLayers,
    onToggleInspector: handleToggleInspector,
    onFocusPrompt: openPromptDrawer,
    onSetActiveTool: handleToolChange,
    onToggleSketchEraser: () => setSketchEraser((v) => !v),
    onToggleRulers: () => setShowRulers((v) => !v),
    onToggleInspect: () => setInspectMode((v) => !v),
    zoomIn: zoomInStable,
    zoomOut: zoomOutStable,
    zoomTo100: zoomTo100Stable,
    zoomToFit: zoomToFitStable,
    zoomToSelection: zoomToSelectionStable,
    clipboard,
    setClipboard,
  });

  // Load design tokens from project state for artboard rendering
  const [tokens, setTokens] = React.useState<DesignSystemTokens | null>(null);
  React.useEffect(() => {
    const syncTokens = () => {
      const projectState = getProjectState(projectId);
      setTokens(projectState.canvas?.designTokens ?? null);
    };

    syncTokens();
    window.addEventListener(PROJECT_STATE_UPDATED_EVENT, syncTokens);
    return () => window.removeEventListener(PROJECT_STATE_UPDATED_EVENT, syncTokens);
  }, [projectId]);

  // ── Drag state for visual feedback ─────────────────────────────────

  const [draggingId, setDraggingId] = React.useState<string | null>(null);

  // Drop target artboard — set when dragging a frame/text item over an artboard
  const [dropTargetArtboardId, setDropTargetArtboardId] = React.useState<string | null>(null);

  // Keep a ref so the pointerup closure (captured inside useDrag) can read the latest value
  const dropTargetArtboardIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    dropTargetArtboardIdRef.current = dropTargetArtboardId;
  }, [dropTargetArtboardId]);

  // Keep a ref to state.items & activeBreakpoint so drag/resize/marquee closures read current data
  const itemsRef = React.useRef(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const activeBreakpointRef = React.useRef(state.activeBreakpoint);
  React.useEffect(() => {
    activeBreakpointRef.current = state.activeBreakpoint;
  }, [state.activeBreakpoint]);

  // Drag position tracking: do NOT push history on drag start so canceling or returning
  // to the starting position preserves unrelated concurrent updates (e.g. async reference
  // tags) and any pending Redo stack until a net move actually commits.
  const dragIsMultiRef = React.useRef(false);
  const dragAnchorStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const dragStartPositionsRef = React.useRef<Array<{ itemId: string; x: number; y: number }> | null>(null);

  // Auto-extract colors/fonts/tags from references
  const { isAnalyzing } = useReferenceExtractor(projectId, items, dispatch);

  const dragHandlers = useDrag({
    zoom: viewport.zoom,
    onClick: (itemId, e) => {
      if (!e.shiftKey && !state.selection.selectedItemIds.includes(itemId)) {
        dispatch({ type: "SELECT_ITEM", itemId });
      }
    },
    onDragStart: (itemId, startPos) => {
      setDraggingId(itemId);
      setDropTargetArtboardId(null);
      dragAnchorStartRef.current = startPos;
      if (
        state.selection.selectedItemIds.includes(itemId) &&
        state.selection.selectedItemIds.length > 1
      ) {
        const selectedSet = new Set(state.selection.selectedItemIds);
        const unlockedIds = new Set(
          itemsRef.current
            .filter((item) => selectedSet.has(item.id) && !item.locked)
            .map((item) => item.id),
        );
        const movable = itemsRef.current.filter(
          (item) =>
            unlockedIds.has(item.id) &&
            !(item.kind === "sketch" && item.targetItemId && unlockedIds.has(item.targetItemId)),
        );
        dragIsMultiRef.current = true;
        dragStartPositionsRef.current = movable.map((item) => ({
          itemId: item.id,
          x: item.x,
          y: item.y,
        }));
      } else {
        dragIsMultiRef.current = false;
        dragStartPositionsRef.current = [{ itemId, x: startPos.x, y: startPos.y }];
        if (!state.selection.selectedItemIds.includes(itemId)) {
          dispatch({ type: "SELECT_ITEM", itemId });
        }
      }
    },
    onDragMove: (itemId, newPos) => {
      if (dragIsMultiRef.current && dragStartPositionsRef.current && dragAnchorStartRef.current) {
        const dx = newPos.x - dragAnchorStartRef.current.x;
        const dy = newPos.y - dragAnchorStartRef.current.y;
        if (dragStartPositionsRef.current.length > 0) {
          dispatch({
            type: "SET_ITEM_POSITIONS",
            positions: dragStartPositionsRef.current.map((pos) => ({
              itemId: pos.itemId,
              x: pos.x + dx,
              y: pos.y + dy,
            })),
          });
        }
        setDropTargetArtboardId(null);
        return;
      }

      dispatch({ type: "MOVE_ITEM", itemId, x: newPos.x, y: newPos.y });

      // Detect artboard or frame overlap for frame/text items
      const currentItems = itemsRef.current;
      const draggedItem = currentItems.find((i) => i.id === itemId);
      if (draggedItem && (draggedItem.kind === "frame" || draggedItem.kind === "text")) {
        // Use newPos (the live drag position) for center calculation
        const dragCenterX = newPos.x + draggedItem.width / 2;
        const dragCenterY = newPos.y + draggedItem.height / 2;

        // Prefer highest-zIndex containing artboard or container frame (never the dragged item itself or an atomic vector)
        const candidates = currentItems.filter(
          (i) =>
            i.id !== draggedItem.id &&
            (i.kind === "artboard" || (i.kind === "frame" && !isVectorFrameItem(i))) &&
            dragCenterX >= i.x &&
            dragCenterX <= i.x + i.width &&
            dragCenterY >= i.y &&
            dragCenterY <= i.y + i.height
        );
        const targetContainer = candidates.reduce<(typeof candidates)[number] | undefined>(
          (best, cand) => (!best || cand.zIndex >= best.zIndex ? cand : best),
          undefined
        );

        setDropTargetArtboardId(targetContainer?.id ?? null);
      } else {
        setDropTargetArtboardId(null);
      }
    },
    onDragCancel: (itemId, originalPos) => {
      const startPositions = dragStartPositionsRef.current;
      dragIsMultiRef.current = false;
      dragAnchorStartRef.current = null;
      dragStartPositionsRef.current = null;
      setDropTargetArtboardId(null);
      setDraggingId(null);
      // Restore ONLY the dragged items' starting coordinates so concurrent canvas updates
      // (such as async reference tags arriving mid-drag) and pending Redo survive.
      if (startPositions && startPositions.length > 0) {
        dispatch({ type: "SET_ITEM_POSITIONS", positions: startPositions });
      } else {
        dispatch({ type: "MOVE_ITEM", itemId, x: originalPos.x, y: originalPos.y });
      }
    },
    onDragEnd: (itemId, finalPos) => {
      const isMulti = dragIsMultiRef.current;
      const startPositions = dragStartPositionsRef.current;
      const anchorStart = dragAnchorStartRef.current;
      dragIsMultiRef.current = false;
      dragAnchorStartRef.current = null;
      dragStartPositionsRef.current = null;

      if (isMulti && startPositions && anchorStart) {
        const dx = finalPos.x - anchorStart.x;
        const dy = finalPos.y - anchorStart.y;
        const finalPositions = startPositions.map((pos) => ({
          itemId: pos.itemId,
          x: pos.x + dx,
          y: pos.y + dy,
        }));
        dispatch({
          type: "COMMIT_ITEM_DRAG",
          description: "Moved items",
          startPositions,
          finalPositions,
        });
        setDropTargetArtboardId(null);
        setDraggingId(null);
        return;
      }

      const dropTarget = dropTargetArtboardIdRef.current;
      const startPos = startPositions?.[0] ?? (anchorStart ? { itemId, ...anchorStart } : null);

      if (dropTarget) {
        const draggedItem = itemsRef.current.find((i) => i.id === itemId);
        const targetContainer = itemsRef.current.find((i) => i.id === dropTarget);

        if (
          draggedItem &&
          (draggedItem.kind === "frame" || draggedItem.kind === "text") &&
          targetContainer &&
          targetContainer.id !== draggedItem.id &&
          (targetContainer.kind === "artboard" || (targetContainer.kind === "frame" && !isVectorFrameItem(targetContainer)))
        ) {
          const tree = getNodeTree(targetContainer);
          if (tree) {
            dispatch({
              type: "REPARENT_TO_ARTBOARD",
              itemId: draggedItem.id,
              artboardId: dropTarget,
              parentNodeId: tree.id,
              index: -1, // append
              ...(startPos ? { historyOrigin: { x: startPos.x, y: startPos.y } } : {}),
              dropPos: finalPos,
            });
            setDropTargetArtboardId(null);
            setDraggingId(null);
            return;
          }
        }
      }

      dispatch({
        type: "COMMIT_ITEM_DRAG",
        description: "Moved item",
        startPositions: [startPos ?? { itemId, x: finalPos.x, y: finalPos.y }],
        finalPositions: [{ itemId, x: finalPos.x, y: finalPos.y }],
      });
      setDropTargetArtboardId(null);
      setDraggingId(null);
    },
  });

  // ── Resize handlers for references ───────────────────────────────────

  const [resizingId, setResizingId] = React.useState<string | null>(null);
  const [resizingBounds, setResizingBounds] = React.useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const resizeHistoryPushedRef = React.useRef(false);
  const resizeStartBoundsRef = React.useRef<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const resizeHandlers = useResize({
    zoom: viewport.zoom,
    onResizeStart: (itemId) => {
      const target = itemsRef.current.find((i) => i.id === itemId);
      resizeStartBoundsRef.current = target
        ? { x: target.x, y: target.y, width: target.width, height: target.height }
        : null;
      resizeHistoryPushedRef.current = false;
      setResizingId(itemId);
      setResizingBounds(null);
    },
    onResize: (itemId, bounds) => {
      setResizingBounds(bounds);
      const startBounds = resizeStartBoundsRef.current;
      const hasDelta =
        !startBounds ||
        Math.abs(bounds.x - startBounds.x) > 0.01 ||
        Math.abs(bounds.y - startBounds.y) > 0.01 ||
        Math.abs(bounds.width - startBounds.width) > 0.01 ||
        Math.abs(bounds.height - startBounds.height) > 0.01;
      if (!resizeHistoryPushedRef.current) {
        if (!hasDelta) return;
        resizeHistoryPushedRef.current = true;
        dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
      }
      dispatch({ type: "UPDATE_ITEM", itemId, changes: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
    },
    onResizeCancel: (itemId, originalBounds) => {
      const pushed = resizeHistoryPushedRef.current;
      resizeHistoryPushedRef.current = false;
      resizeStartBoundsRef.current = null;
      setResizingId(null);
      setResizingBounds(null);
      if (pushed) {
        dispatch({
          type: "UPDATE_ITEM",
          itemId,
          changes: {
            x: originalBounds.x,
            y: originalBounds.y,
            width: originalBounds.width,
            height: originalBounds.height,
          },
        });
        dispatch({ type: "DROP_NOOP_HISTORY" });
      }
    },
    onResizeEnd: (itemId, bounds) => {
      const startBounds = resizeStartBoundsRef.current;
      const pushed = resizeHistoryPushedRef.current;
      resizeHistoryPushedRef.current = false;
      resizeStartBoundsRef.current = null;
      if (pushed) {
        dispatch({ type: "UPDATE_ITEM", itemId, changes: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
        dispatch({ type: "DROP_NOOP_HISTORY" });
      } else if (
        !startBounds ||
        Math.abs(bounds.x - startBounds.x) > 0.01 ||
        Math.abs(bounds.y - startBounds.y) > 0.01 ||
        Math.abs(bounds.width - startBounds.width) > 0.01 ||
        Math.abs(bounds.height - startBounds.height) > 0.01
      ) {
        dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
        dispatch({ type: "UPDATE_ITEM", itemId, changes: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
      }
      setResizingId(null);
      setResizingBounds(null);
    },
  });

  // ── Alt/Option-hover spacing guides ──────────────────────────────────

  const [altHeld, setAltHeld] = React.useState(false);
  const altHeldRef = React.useRef(false);
  const canvasWorldRef = React.useRef<HTMLDivElement>(null);
  const [hoveredItemId, setHoveredItemId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Alt" && !altHeldRef.current) {
        altHeldRef.current = true;
        setAltHeld(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt" && altHeldRef.current) {
        altHeldRef.current = false;
        setAltHeld(false);
        setHoveredItemId(null);
      }
    };
    const handleBlur = () => {
      if (altHeldRef.current) {
        altHeldRef.current = false;
        setAltHeld(false);
      }
      setHoveredItemId(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  // Stable callback refs so React.memo canvas items do not re-render on pan/zoom/drag ticks
  const dragPointerDownRef = React.useRef(dragHandlers.onPointerDown);
  const resizePointerDownRef = React.useRef(resizeHandlers.onHandlePointerDown);
  React.useEffect(() => {
    dragPointerDownRef.current = dragHandlers.onPointerDown;
  }, [dragHandlers.onPointerDown]);
  React.useEffect(() => {
    resizePointerDownRef.current = resizeHandlers.onHandlePointerDown;
  }, [resizeHandlers.onHandlePointerDown]);

  const handleItemPointerDown = React.useCallback(
    (e: React.PointerEvent, itemId: string, itemX: number, itemY: number) => {
      dragPointerDownRef.current(e, itemId, itemX, itemY);
    },
    []
  );

  const handleResizePointerDown = React.useCallback(
    (
      e: React.PointerEvent,
      itemId: string,
      handle: HandlePosition,
      itemX: number,
      itemY: number,
      itemW: number,
      itemH: number
    ) => {
      resizePointerDownRef.current(e, itemId, handle, itemX, itemY, itemW, itemH);
    },
    []
  );

  // ── Canvas gestures (pan/zoom) ─────────────────────────────────────

  const handleGesturePan = React.useCallback(
    (delta: { dx: number; dy: number }) => {
      if (delta.dx === 0 && delta.dy === 0) return;
      viewportEpochRef.current += 1;
      if (pendingFocusRef.current) {
        pendingFocusRef.current = null;
        setPendingFocus(null);
      }
      const current = viewportRef.current;
      commitViewport({
        pan: {
          x: current.pan.x + delta.dx,
          y: current.pan.y + delta.dy,
        },
        zoom: current.zoom,
      });
    },
    [commitViewport],
  );

  const handleGestureZoom = React.useCallback(
    (newZoom: number, center: { x: number; y: number }) => {
      const current = viewportRef.current;
      if (newZoom === current.zoom) return;
      viewportEpochRef.current += 1;
      if (pendingFocusRef.current) {
        pendingFocusRef.current = null;
        setPendingFocus(null);
      }
      // Zoom centered on cursor position
      const zoomRatio = newZoom / current.zoom;
      commitViewport({
        pan: {
          x: center.x - (center.x - current.pan.x) * zoomRatio,
          y: center.y - (center.y - current.pan.y) * zoomRatio,
        },
        zoom: newZoom,
      });
    },
    [commitViewport],
  );

  const gestureHandlers = useCanvasGestures({
    currentZoom: viewport.zoom,
    activeTool,
    onDiscreteZoom: triggerDiscreteZoom,
    onPan: handleGesturePan,
    onZoom: handleGestureZoom,
  });
  const { containerRef, handlePointerDown, spaceHeldRef, isPanningRef } = gestureHandlers;

  // Keep the same point under the center when rotating a phone or resizing a
  // window. A software keyboard or pinch zoom must not move the saved viewport.
  const previousWindowSize = React.useRef<{ width: number; height: number } | null>(null);
  React.useLayoutEffect(() => {
    const { innerWidth: width, innerHeight: height } = window;
    const previous = previousWindowSize.current;
    previousWindowSize.current = { width, height };
    if (!previous || previous.width === width || !isHydrated || !items.length || isPanningRef.current) return;
    const { pan, zoom } = viewportRef.current;
    commitViewport({
      zoom,
      pan: {
        x: pan.x + (width - previous.width) / 2,
        y: pan.y + (height - previous.height) / 2,
      },
    });
  }, [viewportChrome.width, isHydrated, items.length, commitViewport, isPanningRef]);

  const comfortZoomCheckedProjectRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (items.length === 0) return;
    if (comfortZoomCheckedProjectRef.current === projectId) return;
    const current = viewportRef.current;
    if (current.zoom <= 0.52 || current.zoom > 0.85) return;
    if (typeof window === "undefined") return;

    const storageKey = `studio-os:comfort-zoom-v2:${projectId}`;
    if (readCanvasPreference(storageKey, "done") === "done") {
      comfortZoomCheckedProjectRef.current = projectId;
      return;
    }

    const container = containerRef.current;
    if (!container) return;

    const targetZoom = 0.48;
    const center = getVisibleCanvasCenter(container);
    const zoomRatio = targetZoom / current.zoom;

    comfortZoomCheckedProjectRef.current = projectId;
    writeCanvasPreference(storageKey, "done");
    triggerDiscreteZoom();
    commitViewport({
      pan: {
        x: center.x - (center.x - current.pan.x) * zoomRatio,
        y: center.y - (center.y - current.pan.y) * zoomRatio,
      },
      zoom: targetZoom,
    });
  }, [commitViewport, containerRef, items.length, projectId, triggerDiscreteZoom, viewport.zoom]);

  // ── Canvas-level draw tool commit handlers ─────────────────────────
  //
  // The hooks compute coords as (clientX - containerRect.left) / zoom.
  // The container is the outer (pre-transform) div. Items live inside a child
  // that has `transform: translate(pan.x, pan.y) scale(zoom)`. World coords are:
  //   worldX = (clientX - containerRect.left - pan.x) / zoom
  // So:  worldX = hookPayload.x - pan.x / zoom
  //      worldY = hookPayload.y - pan.y / zoom

  // Track whether a drag selection or draw-tool commit just completed so we suppress click-to-deselect
  const didDragSelectRef = React.useRef(false);

  const suppressNextCanvasClick = React.useCallback(() => {
    didDragSelectRef.current = true;
    requestAnimationFrame(() => {
      didDragSelectRef.current = false;
    });
  }, []);

  const handleCanvasFrameCommit = React.useCallback(
    (payload: FrameDrawCommitPayload) => {
      const { pan, zoom } = viewportRef.current;
      const worldX = payload.x - pan.x / zoom;
      const worldY = payload.y - pan.y / zoom;
      const worldWidth = payload.width;
      const worldHeight = payload.height;
      suppressNextCanvasClick();
      dispatch({ type: "PUSH_HISTORY", description: "Added frame" });
      dispatch({
        type: "ADD_FRAME",
        x: Math.round(worldX),
        y: Math.round(worldY),
        width: Math.max(24, Math.round(worldWidth)),
        height: Math.max(24, Math.round(worldHeight)),
      });
      setActiveTool("select");
    },
    [dispatch, suppressNextCanvasClick],
  );

  const handleCanvasTextCommit = React.useCallback(
    (payload: TextPlaceCommitPayload) => {
      const { pan, zoom } = viewportRef.current;
      const worldX = payload.x - pan.x / zoom;
      const worldY = payload.y - pan.y / zoom;
      const worldWidth = payload.width;
      const worldHeight = payload.height;
      suppressNextCanvasClick();
      dispatch({ type: "PUSH_HISTORY", description: "Added text" });
      dispatch({
        type: "ADD_TEXT",
        x: Math.round(worldX),
        y: Math.round(worldY),
        width: Math.max(24, Math.round(worldWidth)),
        height: Math.max(20, Math.round(worldHeight)),
        mode: payload.mode,
        foreground: effectiveTheme === "dark" ? "#F0F0F2" : "#161618",
      });
      setActiveTool("select");
    },
    [dispatch, suppressNextCanvasClick, effectiveTheme],
  );

  const handleNestedDrawComplete = React.useCallback(() => {
    suppressNextCanvasClick();
    setActiveTool("select");
  }, [suppressNextCanvasClick]);

  const canvasFrameDraw = useFrameDraw({
    containerRef,
    zoom: viewport.zoom,
    interactive: true,
    canvasTool: activeTool,
    spaceHeldRef,
    onCommit: handleCanvasFrameCommit,
  });

  const canvasTextPlace = useTextPlace({
    containerRef,
    zoom: viewport.zoom,
    interactive: true,
    canvasTool: activeTool,
    spaceHeldRef,
    onCommit: handleCanvasTextCommit,
  });

  // ── Screen-to-world coordinate conversion ─────────────────────────

  const screenToCanvas = React.useCallback(
    (screenX: number, screenY: number) => {
      const container = containerRef.current;
      if (!container) return { x: 0, y: 0 };
      const rect = container.getBoundingClientRect();
      const current = viewportRef.current;
      return {
        x: (screenX - rect.left - current.pan.x) / current.zoom,
        y: (screenY - rect.top - current.pan.y) / current.zoom,
      };
    },
    [containerRef]
  );

  // ── Zoom-to-fit: center all artboards in viewport ──────────────────

  const fitOverview = React.useCallback((screensOnly: boolean) => {
    const currentItems = itemsRef.current;
    const visibleItems = currentItems.filter((i) => i.kind !== "sketch" || i.visible !== false);
    const screens = visibleItems.filter((i) => i.kind === "reference" && isCapturedPageReference(i));
    const primary = screensOnly && screens.length ? screens : [
      ...screens,
      ...visibleItems.filter((i) => i.kind === "artboard" || i.kind === "frame" || i.kind === "text"),
    ];
    const targets = primary.length > 0 ? primary : visibleItems;
    if (targets.length === 0) return;

    const PADDING = screensOnly && screens.length ? 44 : 136;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const item of targets) {
      const rect = getItemWorldRect(item, currentItems, activeBreakpointRef.current);
      minX = Math.min(minX, rect.x);
      minY = Math.min(minY, rect.y);
      maxX = Math.max(maxX, rect.x + rect.width);
      maxY = Math.max(maxY, rect.y + rect.height);
    }

    const container = containerRef.current;
    if (!container) return;

    const { pan, zoom } = fitBoxInVisibleRect(
      container,
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      PADDING,
      1.0,
    );

    triggerDiscreteZoom();
    commitViewport({ pan, zoom });
  }, [commitViewport, containerRef, triggerDiscreteZoom]);

  const zoomToFit = React.useCallback(() => fitOverview(false), [fitOverview]);
  const fitScreens = React.useCallback(() => {
    dispatch({ type: "DESELECT_ALL" });
    fitOverview(true);
  }, [dispatch, fitOverview]);

  // ── Zoom-to-selection: zoom to selected item or selected node ────────

  const zoomToSelection = React.useCallback(() => {
    const { selectedItemIds, activeItemId, selectedNodeId } = state.selection;
    const currentItems = itemsRef.current;

    // Try selected canvas item first
    const selectedItemId = selectedItemIds[0];
    if (selectedItemId) {
      const item = currentItems.find((i) => i.id === selectedItemId);
      if (item) {
        const PADDING = 124;
        const container = containerRef.current;
        if (!container) return;
        const { pan, zoom } = fitBoxInVisibleRect(
          container,
          getItemWorldRect(item, currentItems, activeBreakpointRef.current),
          PADDING,
          2.5,
        );
        triggerDiscreteZoom();
        commitViewport({ pan, zoom });
        return;
      }
    }

    // Try selected design node via DOM bounds
    if (activeItemId && selectedNodeId) {
      const nodeEl = document.querySelector(`[data-node-id="${selectedNodeId}"]`) as HTMLElement | null;
      if (nodeEl && containerRef.current) {
        const container = containerRef.current;
        const containerRect = container.getBoundingClientRect();
        const nodeRect = nodeEl.getBoundingClientRect();
        const PADDING = 124;
        const current = viewportRef.current;
        // Convert screen rect to canvas coords
        const nodeBox = {
          x: (nodeRect.left - containerRect.left - current.pan.x) / current.zoom,
          y: (nodeRect.top - containerRect.top - current.pan.y) / current.zoom,
          width: nodeRect.width / current.zoom,
          height: nodeRect.height / current.zoom,
        };
        const { pan, zoom } = fitBoxInVisibleRect(container, nodeBox, PADDING, 2.5);
        triggerDiscreteZoom();
        commitViewport({ pan, zoom });
        return;
      }
    }

    // Nothing selected — fall back to zoom-to-fit
    zoomToFit();
  }, [state.selection, containerRef, commitViewport, triggerDiscreteZoom, zoomToFit]);

  // Starter canvas from onboarding: fit once on first open (zoomToFit caps zoom at 1), so the
  // captured references are framed rather than under the Layers panel. Marks comfort zoom done.
  React.useEffect(() => {
    if (items.length === 0 || !containerRef.current || !takeFitOnOpen(projectId)) return;
    writeCanvasPreference(`studio-os:comfort-zoom-v2:${projectId}`, "done");
    fitScreens();
  }, [items, projectId, containerRef, fitScreens]);

  // Wire stable refs so keyboard shortcuts can call the real implementations
  React.useEffect(() => {
    zoomToFitRef.current = zoomToFit;
    zoomToSelectionRef.current = zoomToSelection;
  }, [zoomToFit, zoomToSelection]);

  const handleResetZoom = React.useCallback(() => {
    const currentItems = itemsRef.current;
    const current = viewportRef.current;
    const hasFitTargets = currentItems.some(
      (i) => i.kind === "artboard" || i.kind === "frame" || i.kind === "text"
    );
    if (Math.abs(current.zoom - 1) < 0.02 && hasFitTargets) {
      zoomToFit();
      return;
    }

    const container = containerRef.current;
    if (!container || currentItems.length === 0) {
      triggerDiscreteZoom();
      commitViewport({ pan: { x: 0, y: 0 }, zoom: 1 });
      return;
    }

    const { x: centerX, y: centerY } = getVisibleCanvasCenter(container);
    const zoomRatio = 1 / current.zoom;
    triggerDiscreteZoom();
    commitViewport({
      pan: {
        x: centerX - (centerX - current.pan.x) * zoomRatio,
        y: centerY - (centerY - current.pan.y) * zoomRatio,
      },
      zoom: 1,
    });
  }, [zoomToFit, containerRef, triggerDiscreteZoom, commitViewport]);

  const handleSetZoom = React.useCallback(
    (targetZoom: number) => {
      const clampedZoom = Math.max(0.1, Math.min(8, targetZoom));
      const container = containerRef.current;
      const current = viewportRef.current;
      if (!container || itemsRef.current.length === 0) {
        triggerDiscreteZoom();
        commitViewport({ pan: { x: 0, y: 0 }, zoom: clampedZoom });
        return;
      }

      const { x: centerX, y: centerY } = getVisibleCanvasCenter(container);
      const zoomRatio = clampedZoom / current.zoom;
      triggerDiscreteZoom();
      commitViewport({
        pan: {
          x: centerX - (centerX - current.pan.x) * zoomRatio,
          y: centerY - (centerY - current.pan.y) * zoomRatio,
        },
        zoom: clampedZoom,
      });
    },
    [containerRef, triggerDiscreteZoom, commitViewport]
  );

  const handleZoomIn = React.useCallback(() => {
    handleSetZoom(viewportRef.current.zoom * 1.25);
  }, [handleSetZoom]);

  const handleZoomOut = React.useCallback(() => {
    handleSetZoom(viewportRef.current.zoom / 1.25);
  }, [handleSetZoom]);

  const handleZoomTo100 = React.useCallback(() => {
    handleSetZoom(1);
  }, [handleSetZoom]);

  React.useEffect(() => {
    zoomInRef.current = handleZoomIn;
    zoomOutRef.current = handleZoomOut;
    zoomTo100Ref.current = handleZoomTo100;
  }, [handleZoomIn, handleZoomOut, handleZoomTo100]);

  // Deep-link focus (?item=&node=): once items load and contain initialFocusItemId,
  // select that item (and node if present in its tree) once per mount (or embed navigate), then smoothly fit it in view.
  const appliedInitialFocusRef = React.useRef(false);
  const pendingFocusZoomRef = React.useRef<string | null>(null);
  const prevEmbedFocusRef = React.useRef<{
    itemId?: string | null;
    nodeId?: string | null;
    navigateSeq?: number;
  }>({
    itemId: initialFocusItemId,
    nodeId: initialFocusNodeId,
    navigateSeq: embedConfig?.navigateSeq,
  });
  React.useEffect(() => {
    const prev = prevEmbedFocusRef.current;
    if (
      prev.itemId !== initialFocusItemId ||
      prev.nodeId !== initialFocusNodeId ||
      prev.navigateSeq !== embedConfig?.navigateSeq
    ) {
      prevEmbedFocusRef.current = {
        itemId: initialFocusItemId,
        nodeId: initialFocusNodeId,
        navigateSeq: embedConfig?.navigateSeq,
      };
      appliedInitialFocusRef.current = false;
    }
  }, [embedConfig?.navigateSeq, initialFocusItemId, initialFocusNodeId]);
  React.useEffect(() => {
    if (appliedInitialFocusRef.current || !initialFocusItemId) return;
    const targetItem = items.find((item) => item.id === initialFocusItemId);
    if (!targetItem) return;

    appliedInitialFocusRef.current = true;
    pendingFocusZoomRef.current = targetItem.id;

    const tree = getNodeTree(targetItem);
    const hasTargetNode = Boolean(
      initialFocusNodeId &&
        tree &&
        (tree.id === initialFocusNodeId || findDesignNodeById(tree, initialFocusNodeId)),
    );

    if (hasTargetNode && initialFocusNodeId) {
      dispatch({ type: "SELECT_NODE", itemId: targetItem.id, nodeId: initialFocusNodeId });
    } else {
      dispatch({ type: "SELECT_ITEM", itemId: targetItem.id });
    }
  }, [embedConfig?.navigateSeq, initialFocusItemId, initialFocusNodeId, items, dispatch]);

  React.useEffect(() => {
    const itemId = pendingFocusZoomRef.current;
    if (!itemId || state.selection.selectedItemIds[0] !== itemId) return;
    pendingFocusZoomRef.current = null;
    zoomToSelectionRef.current?.();
  }, [state.selection]);

  // ── Drag box selection ─────────────────────────────────────────────

  const [dragSelection, setDragSelection] = React.useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);

  const applyFocusNow = React.useCallback(
    (itemIds: string[]): boolean => {
      const container = containerRef.current;
      if (
        !container ||
        container.clientWidth < 1 ||
        container.clientHeight < 1 ||
        itemIds.length === 0
      ) {
        return false;
      }
      const currentItems = getCanvasState().items;
      const idSet = new Set(itemIds);
      const targets = currentItems.filter((item) => idSet.has(item.id));
      if (targets.length === 0) return false;

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const target of targets) {
        const rect = getItemWorldRect(target, currentItems, activeBreakpointRef.current);
        minX = Math.min(minX, rect.x);
        minY = Math.min(minY, rect.y);
        maxX = Math.max(maxX, rect.x + rect.width);
        maxY = Math.max(maxY, rect.y + rect.height);
      }

      const single = targets.length === 1 ? targets[0] : undefined;
      const isScreen = single?.kind === "reference" && isCapturedPageReference(single);
      const isCopy = single?.kind === "artboard" && single.captureSourceRoute;
      const { pan, zoom } = fitBoxInVisibleRect(
        container,
        { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        isScreen || isCopy ? 64 : 124,
        isScreen ? 8 : single ? 1.5 : 1,
      );
      triggerDiscreteZoom();
      commitViewport({ pan, zoom });
      if (targets.length === 1) {
        dispatch({ type: "SELECT_ITEM", itemId: targets[0]!.id });
      }
      return true;
    },
    [commitViewport, containerRef, dispatch, getCanvasState, triggerDiscreteZoom],
  );

  const focusCanvasItems = React.useCallback(
    (itemIds: string[]): boolean => {
      if (itemIds.length === 0) return false;
      const token = ++focusTokenRef.current;
      const container = containerRef.current;
      const committedItems = itemsRef.current;
      const committedIds = new Set(committedItems.map((item) => item.id));
      const allCommitted = itemIds.every((id) => committedIds.has(id));
      const containerReady =
        container !== null && container.clientWidth >= 1 && container.clientHeight >= 1;

      if (allCommitted && containerReady) {
        if (pendingFocusRef.current) {
          pendingFocusRef.current = null;
          setPendingFocus(null);
        }
        return applyFocusNow(itemIds);
      }

      // Queue focus for newly dispatched items so it runs after React commits both the
      // new item and any selection-driven panel layout (e.g. Inspector opening).
      const next = {
        ids: itemIds,
        token,
        epoch: viewportEpochRef.current,
        projectId: projectIdRef.current,
      };
      pendingFocusRef.current = next;
      setPendingFocus(next);
      return true;
    },
    [applyFocusNow, containerRef],
  );

  React.useEffect(() => {
    if (!pendingFocus) return;
    if (
      pendingFocus.projectId !== projectId ||
      viewportEpochRef.current !== pendingFocus.epoch ||
      pendingFocusRef.current?.token !== pendingFocus.token
    ) {
      return;
    }
    const committedIds = new Set(items.map((item) => item.id));
    if (!pendingFocus.ids.every((id) => committedIds.has(id))) return;

    let innerRaf = 0;
    const outerRaf = requestAnimationFrame(() => {
      // Wait a second frame when selection opens/resizes floating rails so getVisibleCanvasRect
      // measures the settled unobstructed canvas bounds.
      innerRaf = requestAnimationFrame(() => {
        if (
          pendingFocusRef.current?.token !== pendingFocus.token ||
          projectIdRef.current !== pendingFocus.projectId ||
          viewportEpochRef.current !== pendingFocus.epoch
        ) {
          return;
        }
        pendingFocusRef.current = null;
        setPendingFocus(null);
        applyFocusNow(pendingFocus.ids);
      });
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      if (innerRaf) cancelAnimationFrame(innerRaf);
    };
  }, [applyFocusNow, items, pendingFocus, projectId]);

  const handleSketchOver = React.useCallback(
    (itemId: string, directionId?: string) => {
      if (directionId) {
        setActiveBrainstormDirectionId(directionId);
      }
      setPromptDrawerOpen(false);
      setSketchEraser(false);
      setActiveSessionSketchId(null);
      if (itemId) {
        focusCanvasItems([itemId]);
      }
      setActiveTool("sketch");
    },
    [focusCanvasItems],
  );

  const convertAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    projectIdRef.current = projectId;
    viewportEpochRef.current += 1;
    pendingFocusRef.current = null;
    return () => {
      convertAbortRef.current?.abort();
      convertAbortRef.current = null;
    };
  }, [projectId]);

  const handleConvertScreen = React.useCallback(
    async (screen: ReferenceItem): Promise<{ ok: boolean; error?: string }> => {
      convertAbortRef.current?.abort();
      const controller = new AbortController();
      convertAbortRef.current = controller;
      const startedProjectId = projectIdRef.current;
      const startedEpoch = viewportEpochRef.current;
      const result = await convertScreenToEditableOnDemand({
        screen,
        existingItems: getCanvasState().items,
        getLatestState: getCanvasState,
        isStillCurrent: () => projectIdRef.current === startedProjectId,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        projectIdRef.current !== startedProjectId ||
        (!result.ok && result.stale)
      ) {
        return { ok: false };
      }
      if (!result.ok) return { ok: false, error: result.error };
      dispatch({ type: "PUSH_HISTORY", description: `Created editable copy of ${screen.title || "screen"}` });
      dispatch({ type: "ADD_ITEM", item: result.artboard });
      dispatch({ type: "SELECT_ITEM", itemId: result.artboard.id });
      if (viewportEpochRef.current === startedEpoch) {
        focusCanvasItems([result.artboard.id]);
      }
      return { ok: true };
    },
    [dispatch, focusCanvasItems, getCanvasState],
  );

  const userBusyRef = React.useRef(false);
  React.useEffect(() => {
    userBusyRef.current =
      draggingId !== null ||
      resizingId !== null ||
      Boolean(dragSelection) ||
      activeTool === "sketch" ||
      activeTool === "pen" ||
      activeTool === "frame" ||
      activeTool === "text";
  }, [activeTool, dragSelection, draggingId, resizingId]);

  const seenOptionRoundsRef = React.useRef<Set<string> | null>(null);
  const absorbedReconcileRef = React.useRef(false);
  const appliedInitialDirectionRef = React.useRef(false);
  const prevEmbedDirectionRef = React.useRef<{
    directionId?: string | null;
    navigateSeq?: number;
  }>({
    directionId: initialFocusDirectionId,
    navigateSeq: embedConfig?.navigateSeq,
  });
  React.useEffect(() => {
    const prev = prevEmbedDirectionRef.current;
    if (
      prev.directionId !== initialFocusDirectionId ||
      prev.navigateSeq !== embedConfig?.navigateSeq
    ) {
      prevEmbedDirectionRef.current = {
        directionId: initialFocusDirectionId,
        navigateSeq: embedConfig?.navigateSeq,
      };
      appliedInitialDirectionRef.current = false;
    }
  }, [embedConfig?.navigateSeq, initialFocusDirectionId]);

  // Deep-link focus (?direction=<id>): once canvas hydrates and matches initialFocusDirectionId,
  // fit the option artifacts (or linked sketches / target) in view and open Brainstorm once.
  React.useEffect(() => {
    if (appliedInitialDirectionRef.current || !initialFocusDirectionId || isHydrated === false) {
      return;
    }
    const direction = (state.agentDirections ?? []).find(
      (d) => d.id === initialFocusDirectionId,
    );
    if (!direction) return;

    const latestMsgId = getLatestOptionsMessageId(direction);
    const focusIds = getDirectionFocusItemIds(direction, items);
    let cancelled = false;
    let rafId: number | null = null;
    let attempts = 0;

    const applyFocus = (): boolean => {
      if (cancelled || appliedInitialDirectionRef.current) return true;
      if (focusIds.length > 0 && !focusCanvasItems(focusIds)) {
        return false;
      }
      appliedInitialDirectionRef.current = true;
      if (latestMsgId && seenOptionRoundsRef.current) {
        seenOptionRoundsRef.current.add(`${direction.id}:${latestMsgId}`);
      }
      setActiveBrainstormDirectionId(direction.id);
      setDrawerView("brainstorm");
      setPromptDrawerOpen(true);
      return true;
    };

    if (!applyFocus()) {
      const retry = () => {
        if (cancelled) return;
        attempts += 1;
        if (applyFocus()) return;
        if (attempts < 60) {
          rafId = window.requestAnimationFrame(retry);
        } else {
          appliedInitialDirectionRef.current = true;
          if (latestMsgId && seenOptionRoundsRef.current) {
            seenOptionRoundsRef.current.add(`${direction.id}:${latestMsgId}`);
          }
          setActiveBrainstormDirectionId(direction.id);
          setDrawerView("brainstorm");
          setPromptDrawerOpen(true);
        }
      };
      rafId = window.requestAnimationFrame(retry);
    }

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [focusCanvasItems, initialFocusDirectionId, isHydrated, items, state.agentDirections]);

  // Live agent `options_ready` arrival: seed from hydrated state (and initial Convex reconcile)
  // so initial load never triggers false arrivals; subsequent agent option rounds auto-focus
  // when idle or surface a crisp non-blocking banner when the user is mid-gesture / typing.
  React.useEffect(() => {
    if (isHydrated === false) return;
    const directions = state.agentDirections ?? [];
    const currentReadyRounds: Array<{
      key: string;
      direction: AgentDirection;
      updatedAtMs: number;
    }> = [];

    for (const dir of directions) {
      if (dir.status !== "options_ready") continue;
      const latestMsgId = getLatestOptionsMessageId(dir);
      if (!latestMsgId) continue;
      currentReadyRounds.push({
        key: `${dir.id}:${latestMsgId}`,
        direction: dir,
        updatedAtMs: Number.isFinite(Date.parse(dir.updatedAt))
          ? Date.parse(dir.updatedAt)
          : 0,
      });
    }

    if (seenOptionRoundsRef.current === null) {
      seenOptionRoundsRef.current = new Set(currentReadyRounds.map((r) => r.key));
      absorbedReconcileRef.current = Boolean(initialReconcileDone);
      return;
    }

    if (initialReconcileDone && !absorbedReconcileRef.current) {
      for (const r of currentReadyRounds) {
        seenOptionRoundsRef.current.add(r.key);
      }
      absorbedReconcileRef.current = true;
      return;
    }

    const newlyArrived = currentReadyRounds.filter(
      (r) => !seenOptionRoundsRef.current!.has(r.key),
    );
    if (newlyArrived.length === 0) return;

    for (const r of newlyArrived) {
      seenOptionRoundsRef.current.add(r.key);
    }
    newlyArrived.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const newest = newlyArrived[0]!.direction;
    const focusIds = getDirectionFocusItemIds(newest, items);
    const optionCount = getLatestBrainstormOptions(newest).length;

    const isBusy =
      userBusyRef.current ||
      isPanningRef.current ||
      isTypingInEditableElement();

    if (!isBusy) {
      if (focusIds.length > 0) {
        focusCanvasItems(focusIds);
      }
      setActiveBrainstormDirectionId(newest.id);
      setDrawerView("brainstorm");
      setPromptDrawerOpen(true);
      setLiveOptionsBanner(null);
    } else {
      setLiveOptionsBanner({
        directionId: newest.id,
        optionCount,
        itemIds: focusIds,
      });
    }
  }, [focusCanvasItems, initialReconcileDone, isHydrated, isPanningRef, items, state.agentDirections]);

  // Keep a ref in sync synchronously so fast same-frame mousemove -> mouseup reads
  // the latest selection box without dispatching inside a state updater.
  const dragSelectionRef = React.useRef(dragSelection);
  const isDragSelecting = dragSelection !== null;

  const handleDragSelectDown = React.useCallback(
    (e: React.MouseEvent) => {
      // Only left mouse button
      if (e.button !== 0) return;
      // Only select tool (not hand tool)
      if (activeTool !== "select") return;
      // Don't start if space is held (that's pan)
      if (spaceHeldRef.current) return;
      // Don't start if already panning
      if (isPanningRef.current) return;
      // Only on empty canvas surface (not on items)
      if (!(e.target as HTMLElement).dataset.canvasSurface) return;

      const worldPos = screenToCanvas(e.clientX, e.clientY);
      const initialSelection = {
        startX: worldPos.x,
        startY: worldPos.y,
        currentX: worldPos.x,
        currentY: worldPos.y,
      };
      dragSelectionRef.current = initialSelection;
      setDragSelection(initialSelection);
    },
    [activeTool, spaceHeldRef, isPanningRef, screenToCanvas]
  );

  React.useEffect(() => {
    if (!isDragSelecting) return;

    const handleMouseMove = (e: MouseEvent) => {
      const prev = dragSelectionRef.current;
      if (!prev) return;
      const worldPos = screenToCanvas(e.clientX, e.clientY);
      const next = { ...prev, currentX: worldPos.x, currentY: worldPos.y };
      dragSelectionRef.current = next;
      setDragSelection(next);
    };

    const handleMouseUp = () => {
      // Read from ref (always latest) — do NOT dispatch inside a state updater
      // as that triggers "Cannot update component while rendering another" errors.
      const current = dragSelectionRef.current;
      dragSelectionRef.current = null;
      setDragSelection(null);

      if (!current) return;

      const dx = Math.abs(current.currentX - current.startX);
      const dy = Math.abs(current.currentY - current.startY);

      // If the drag was tiny (< 5px in both directions), treat as a click — deselect handled by handleCanvasClick
      if (dx < 5 && dy < 5) return;

      // Mark that a drag selection just completed so we suppress the click handler
      suppressNextCanvasClick();

      // Calculate bounding box
      const selBox = {
        x: Math.min(current.startX, current.currentX),
        y: Math.min(current.startY, current.currentY),
        w: dx,
        h: dy,
      };

      const currentItems = itemsRef.current;
      const activeBp = activeBreakpointRef.current;
      // Find all items whose bounds intersect with the selection rectangle
      const intersecting = currentItems.filter((item) => {
        if (item.kind === "sketch" && item.visible === false) return false;
        const rect = getItemWorldRect(item, currentItems, activeBp);
        return (
          selBox.x < rect.x + rect.width &&
          selBox.x + selBox.w > rect.x &&
          selBox.y < rect.y + rect.height &&
          selBox.y + selBox.h > rect.y
        );
      });

      // Select first intersecting item (multi-select not yet implemented)
      if (intersecting.length > 0) {
        dispatch({ type: "SELECT_ITEM", itemId: intersecting[0].id });
      } else {
        dispatch({ type: "DESELECT_ALL" });
      }
    };

    const handleCancel = () => {
      dragSelectionRef.current = null;
      setDragSelection(null);
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (!dragSelectionRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      dragSelectionRef.current = null;
      setDragSelection(null);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleCancel);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.removeEventListener("blur", handleCancel);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [isDragSelecting, screenToCanvas, dispatch, suppressNextCanvasClick]);

  // ── File drop support ──────────────────────────────────────────────

  const [isDragOver, setIsDragOver] = React.useState(false);

  const handleDragOver = React.useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setIsDragOver(true);
  }, []);

  const handleDragLeave = React.useCallback((e: React.DragEvent) => {
    // Only trigger if leaving the container itself
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragOver(false);
  }, []);

  const handleDrop = React.useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);

      const files = Array.from(e.dataTransfer.files).filter((f) =>
        f.type.startsWith("image/")
      );
      if (files.length === 0) return;

      const pendingRefs: ReferenceItem[] = [];
      for (let i = 0; i < files.length; i++) {
        try {
          // Uploaded to file storage (signed in) so the canvas document stores a URL, not bytes.
          const asset = await imageUploader.upload(files[i]);
          const dims = referenceDisplaySize(asset.width, asset.height);
          const refItem: ReferenceItem = createMoodboardReferenceItem({
            id: uid("ref"),
            imageUrl: asset.imageUrl,
            title: files[i].name,
            source: "upload",
            naturalWidth: dims.width,
            naturalHeight: dims.height,
            existingItems: [...items, ...pendingRefs],
            zIndex: items.length + i,
          });
          const storedRef = withAssetIdentity(refItem, asset);
          pendingRefs.push(storedRef);
          dispatch({ type: "PUSH_HISTORY", description: "Added reference" });
          dispatch({ type: "ADD_ITEM", item: storedRef });
        } catch {
          // Skip files that fail to read
        }
      }
    },
    [dispatch, imageUploader, items]
  );

  // ── Clipboard paste support ────────────────────────────────────────

  React.useEffect(() => {
    const handlePaste = async (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement)?.isContentEditable) return;
      // Never paste nodes or references onto the canvas behind a modal dialog.
      if (isModalDialogOpen(document)) return;

      const textPlain = e.clipboardData?.getData("text/plain") ?? "";
      const parsedNodes = parseDesignNodesFromClipboard(textPlain);
      if (
        parsedNodes &&
        parsedNodes.length > 0 &&
        state.selection.activeItemId
      ) {
        const ab = items.find(
          (i): i is ArtboardItem =>
            i.kind === "artboard" && i.id === state.selection.activeItemId
        );
        if (ab && isDesignNodeTree(ab.pageTree)) {
          e.preventDefault();
          setMemoryDesignClip(parsedNodes);
          const pasteTarget = computeDesignPasteTarget(
            ab.pageTree as DesignNode,
            state.selection.selectedNodeId
          );
          dispatch({
            type: "PASTE_DESIGN_NODES",
            itemId: state.selection.activeItemId,
            nodes: cloneNodesForPaste(parsedNodes),
            insertAfterId:
              pasteTarget.insertAfterId === undefined
                ? undefined
                : pasteTarget.insertAfterId,
            parentNodeId: pasteTarget.parentNodeId,
          });
          return;
        }
      }

      const imageItems = Array.from(e.clipboardData?.items ?? []).filter(
        (item) => item.type.startsWith("image/")
      );
      if (imageItems.length === 0) return;

      e.preventDefault();

      const pendingRefs: ReferenceItem[] = [];
      for (let i = 0; i < imageItems.length; i++) {
        const file = imageItems[i].getAsFile();
        if (!file) continue;
        try {
          const asset = await imageUploader.upload(file);
          const dims = referenceDisplaySize(asset.width, asset.height);
          const refItem: ReferenceItem = createMoodboardReferenceItem({
            id: uid("ref"),
            imageUrl: asset.imageUrl,
            title: "Pasted image",
            source: "upload",
            naturalWidth: dims.width,
            naturalHeight: dims.height,
            existingItems: [...items, ...pendingRefs],
            zIndex: items.length + i,
          });
          const storedRef = withAssetIdentity(refItem, asset);
          pendingRefs.push(storedRef);
          dispatch({ type: "PUSH_HISTORY", description: "Pasted reference" });
          dispatch({ type: "ADD_ITEM", item: storedRef });
        } catch {
          // Skip
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [dispatch, imageUploader, items, items.length, state.selection.activeItemId, state.selection.selectedNodeId]);

  // ── Click on empty canvas → deselect ───────────────────────────────

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || isModalDialogOpen(document)) return;
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) return;
      e.preventDefault();
      setShortcutsOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleCanvasClick = React.useCallback(
    (e: React.MouseEvent) => {
      // Suppress click-to-deselect when a drag selection just completed
      if (didDragSelectRef.current) return;
      // Hand tool: clicking should not select/deselect — panning is the only interaction
      if (activeTool === "hand") return;
      if ((e.target as HTMLElement).dataset.canvasSurface) {
        exitAnyActiveTextEditing();
        setOpenCommentId(null);
        dispatch({ type: "DESELECT_ALL" });
      }
    },
    [dispatch, activeTool]
  );

  // ── Render ─────────────────────────────────────────────────────────
  const autoMeasureHover = altHeld || activeTool === "ruler" || inspectMode;
  const selectedItemForAlt =
    autoMeasureHover && state.selection.selectedItemIds.length > 0
      ? items.find((i) => i.id === state.selection.selectedItemIds[0]) ?? null
      : null;
  const hoveredItemForAlt =
    autoMeasureHover && hoveredItemId
      ? items.find((i) => i.id === hoveredItemId) ?? null
      : null;

  return (
    <EmbedLocalOptionPickContext.Provider value={queueLocalEmbedPick}>
    <CanvasAssetUploadContext.Provider value={imageUploader}>
    <div
      ref={shellRef}
      className="editor-shell relative flex h-full min-h-0 w-[100dvw] min-w-0 max-w-[100dvw] overflow-hidden bg-[var(--canvas-workspace)] text-[var(--text-primary)]"
      data-overlay-panels={overlayPanels || undefined}
      style={shellViewportStyle}
      data-theme={effectiveTheme}
      data-editor-theme={effectiveTheme}
    >
      <EditorShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {/* Full-bleed edge-to-edge infinite canvas surface underneath floating chrome */}
      <div
        ref={containerRef}
        className={cn(
          "editor-canvas-surface editor-shell-canvas relative h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-canvas-workspace",
          activeTool === "comment" && "cursor-crosshair",
          isDragOver && "ring-1 ring-inset ring-[rgba(75,87,219,0.45)] ring-dashed"
        )}
        style={{
          backgroundColor: "var(--canvas-color, var(--canvas-workspace))",
        }}
        onClickCapture={(e) => {
          if (activeTool !== "comment") return;
          const targetEl = e.target as HTMLElement;
          if (targetEl.closest('[data-comment-pin], [data-reference-weight], [role="toolbar"], header, aside, [role="dialog"]')) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          const pt = screenToCanvas(e.clientX, e.clientY);
          const itemEl = targetEl.closest<HTMLElement>("[data-canvas-item-id]");
          const targetItemId = itemEl?.getAttribute("data-canvas-item-id") ?? undefined;
          const nodeEl = targetEl.closest<HTMLElement>("[data-node-id]");
          const targetNodeId = nodeEl?.getAttribute("data-node-id") ?? undefined;
          const topZ = items.reduce((max, item) => Math.max(max, item.zIndex), 0);
          const newCommentId = `note-${Math.random().toString(36).slice(2, 10)}`;
          const pinItem: NoteItem = {
            id: newCommentId,
            kind: "note",
            x: Math.round(pt.x),
            y: Math.round(pt.y),
            width: 28,
            height: 28,
            zIndex: topZ + 1,
            locked: false,
            text: "",
            color: "#4B57DB",
            variant: "comment",
            author: "Designer",
            createdAt: Date.now(),
            replies: [],
            ...(targetItemId ? { targetItemId } : {}),
            ...(targetNodeId ? { targetNodeId } : {}),
          };
          dispatch({ type: "PUSH_HISTORY", description: "Added comment pin" });
          dispatch({ type: "ADD_ITEM", item: pinItem });
          dispatch({ type: "SELECT_ITEM", itemId: newCommentId });
          setOpenCommentId(newCommentId);
          setActiveTool("select");
        }}
        onClick={handleCanvasClick}
        onMouseDown={handleDragSelectDown}
        onPointerDown={(e) => {
          canvasFrameDraw.handlePointerDown(e);
          canvasTextPlace.handlePointerDown(e);
          handlePointerDown(e);
        }}
        onPointerMoveCapture={(e) => {
          if (!altHeldRef.current && activeTool !== "ruler" && !inspectMode) return;
          const nextHoveredId =
            (e.target as HTMLElement)
              .closest("[data-canvas-item-id]")
              ?.getAttribute("data-canvas-item-id") ?? null;
          setHoveredItemId((prev) => (prev === nextHoveredId ? prev : nextHoveredId));
        }}
        onPointerMove={(e) => {
          canvasFrameDraw.handlePointerMove(e);
          canvasTextPlace.handlePointerMove(e);
        }}
        onPointerLeave={() => {
          if (altHeldRef.current || activeTool === "ruler" || inspectMode) {
            setHoveredItemId(null);
          }
        }}
        onPointerUp={(e) => {
          canvasFrameDraw.handlePointerUp(e);
          canvasTextPlace.handlePointerUp(e);
        }}
        onAuxClick={(e) => { if (e.button === 1) e.preventDefault(); }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-canvas-surface="true"
      >
      {/* Quiet empty canvas onboarding cue */}
      {items.length === 0 &&
        activeTool !== "frame" &&
        activeTool !== "text" &&
        activeTool !== "sketch" &&
        !canvasFrameDraw.drawRect &&
        !canvasTextPlace.drawRect && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
          <div className="pointer-events-auto flex max-w-[360px] flex-col items-center text-center">
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              {state.variables?.repoVariableIds ? "No screens on this canvas" : "Drop references or connect a coding agent"}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
              {state.variables?.repoVariableIds ? (
                localOnly
                  ? "Paste or drop a public screenshot, or browse your imported files in Sources."
                  : "Paste or drop a public screenshot, or re-sync a linked GitHub repo after deploying. Use Brainstorm approvals for private captures."
              ) : (
                <>Paste or drop images to anchor taste, press <kbd className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1 font-mono text-[10px]">K</kbd> for Direction, or connect via MCP.</>
              )}
            </p>
            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                onClick={openPromptDrawer}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40"
              >
                <IconPrompt size={12.5} strokeWidth={1.1} />
                <span>Direction</span>
              </button>
              <button
                type="button"
                data-open-agent-connect="true"
                onClick={handleOpenAgentMenu}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40"
              >
                <Plug size={13} strokeWidth={1.5} />
                <span>Connect agent</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transformed canvas world */}
      <div
        ref={canvasWorldRef}
        style={{
          transform: `translate(${viewport.pan.x}px, ${viewport.pan.y}px) scale(${viewport.zoom})`,
          transformOrigin: "0 0",
          position: "absolute",
          top: 0,
          left: 0,
          transition: isDiscreteZoom ? "transform 150ms ease-out" : undefined,
        }}
        data-canvas-surface="true"
        data-canvas-zoom={viewport.zoom}
      >
        {moodboardBounds && (
          <div
            className="pointer-events-none absolute select-none rounded-[6px] border border-dashed"
            style={{
              left: moodboardBounds.x,
              top: moodboardBounds.y,
              width: moodboardBounds.width,
              height: moodboardBounds.height,
              zIndex: 0,
              backgroundColor: "var(--moodboard-bg)",
              borderColor: "var(--moodboard-border)",
            }}
            aria-hidden
          >
            <div className="flex h-[34px] items-center justify-between px-3">
              <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Moodboard
              </span>
              <span className="font-mono text-[9.5px] tabular-nums text-[var(--text-muted)]">
                {referenceCount}
              </span>
            </div>
          </div>
        )}
        {items.map((item) => {
          switch (item.kind) {
            case "reference":
              return (
                <CanvasReference
                  key={item.id}
                  item={item}
                  isDragging={draggingId === item.id}
                  isResizing={resizingId === item.id}
                  isAnalyzing={isAnalyzing(item.id)}
                  xray={xray}
                  onConvertScreen={handleConvertScreen}
                  onPointerDown={handleItemPointerDown}
                  onResizeHandlePointerDown={handleResizePointerDown}
                />
              );
            case "artboard":
              return (
                <CanvasArtboard
                  key={item.id}
                  item={item}
                  tokens={tokens}
                  activeTool={activeTool}
                  isDragging={draggingId === item.id}
                  isGenerating={state.prompt.isGenerating}
                  liveSections={state.prompt.liveSections}
                  agentSteps={state.prompt.agentSteps}
                  generationResult={state.prompt.generationResult}
                  onOpenSectionLibrary={handleOpenSectionLibrary}
                  onOpenComponentGallery={handleOpenComponentGallery}
                  onFocusPromptWithPrefill={focusPromptWithPrefill}
                  onPointerDown={handleItemPointerDown}
                  onRetry={handleRetryGeneration}
                  onDrawComplete={handleNestedDrawComplete}
                  onSketchOver={handleSketchOver}
                />
              );
            case "note": {
              const note = item as NoteItem;
              if (note.variant === "comment") {
                const idx = commentItems.findIndex((c) => c.id === note.id);
                return (
                  <CanvasCommentPin
                    key={note.id}
                    item={note}
                    indexNumber={idx >= 0 ? idx + 1 : 1}
                    isOpen={openCommentId === note.id}
                    onOpenChange={(open) => setOpenCommentId(open ? note.id : null)}
                    onPointerDown={handleItemPointerDown}
                  />
                );
              }
              return (
                <CanvasNote
                  key={note.id}
                  item={note}
                  isDragging={draggingId === item.id}
                  onPointerDown={handleItemPointerDown}
                />
              );
            }
            case "code":
              return (
                <CanvasCode
                  key={item.id}
                  item={item}
                  designTokens={tokens}
                  isDragging={draggingId === item.id}
                  isResizing={resizingId === item.id}
                  onPointerDown={handleItemPointerDown}
                  onResizeHandlePointerDown={handleResizePointerDown}
                  onSketchOver={handleSketchOver}
                />
              );
            case "arrow":
              return (
                <CanvasArrow
                  key={item.id}
                  item={item}
                  isDragging={draggingId === item.id}
                  onPointerDown={handleItemPointerDown}
                />
              );
            case "frame":
              return (
                <CanvasFrame
                  key={item.id}
                  item={item as FrameItem}
                  zoom={viewport.zoom}
                  activeTool={activeTool}
                  isDragging={draggingId === item.id}
                  isEditingVector={editingVectorItemId === item.id}
                  onEditVector={handleEditVector}
                  onPointerDown={handleItemPointerDown}
                  onDrawComplete={handleNestedDrawComplete}
                />
              );
            case "text":
              return (
                <CanvasText
                  key={item.id}
                  item={item as TextItem}
                  zoom={viewport.zoom}
                  isDragging={draggingId === item.id}
                  onPointerDown={handleItemPointerDown}
                />
              );
            case "sketch":
              return (
                <CanvasSketch
                  key={item.id}
                  item={item}
                  allItems={items}
                  activeTool={activeTool}
                  isDragging={draggingId === item.id}
                  onPointerDown={handleItemPointerDown}
                  onOpenBrainstorm={handleOpenBrainstormFromSketch}
                />
              );
            default:
              return null;
          }
        })}

        {!hasArtboards &&
          state.prompt.isGenerating &&
          loadingArtboards.map((item) => (
            <CanvasArtboard
              key={item.id}
              item={item}
              tokens={tokens}
              isGenerating
              liveSections={state.prompt.liveSections}
              agentSteps={state.prompt.agentSteps}
              generationResult={state.prompt.generationResult}
              onRetry={handleRetryGeneration}
            />
          ))}

        {/* Drop target artboard/frame highlight — shown while dragging a frame/text over a container */}
        {dropTargetArtboardId && (() => {
          const target = state.items.find((i) => i.id === dropTargetArtboardId);
          if (!target) return null;
          return (
            <div
              style={{
                position: "absolute",
                left: target.x,
                top: target.y,
                width: target.width,
                height: target.height,
                border: `${1 / Math.max(viewport.zoom, 0.25)}px solid ${CANVAS_SEL_PRIMARY}`,
                backgroundColor: CANVAS_SEL_FILL_SOFT,
                pointerEvents: "none",
                borderRadius: 4,
                zIndex: 999999,
              }}
            />
          );
        })()}

        {/* Drag selection rectangle */}
        {dragSelection && (
          <div
            className="pointer-events-none absolute border border-[rgba(75,87,219,0.42)] bg-[rgba(75,87,219,0.05)]"
            style={{
              left: Math.min(dragSelection.startX, dragSelection.currentX),
              top: Math.min(dragSelection.startY, dragSelection.currentY),
              width: Math.abs(dragSelection.currentX - dragSelection.startX),
              height: Math.abs(dragSelection.currentY - dragSelection.startY),
            }}
          />
        )}

        {/* Frame draw preview */}
        {canvasFrameDraw.drawRect && (
          <div
            style={{
              position: "absolute",
              left: canvasFrameDraw.drawRect.x - viewport.pan.x / viewport.zoom,
              top: canvasFrameDraw.drawRect.y - viewport.pan.y / viewport.zoom,
              width: canvasFrameDraw.drawRect.width,
              height: canvasFrameDraw.drawRect.height,
              border: `${1 / Math.max(viewport.zoom, 0.25)}px dashed ${CANVAS_SEL_PRIMARY}`,
              backgroundColor: CANVAS_SEL_FILL_SOFT,
              pointerEvents: "none",
            }}
          >
            {(canvasFrameDraw.drawRect.width >= 4 || canvasFrameDraw.drawRect.height >= 4) && (
              <DimensionPill
                width={canvasFrameDraw.drawRect.width}
                height={canvasFrameDraw.drawRect.height}
                zoom={viewport.zoom}
              />
            )}
          </div>
        )}

        {/* Text place preview */}
        {canvasTextPlace.drawRect && (
          <div
            style={{
              position: "absolute",
              left: canvasTextPlace.drawRect.x - viewport.pan.x / viewport.zoom,
              top: canvasTextPlace.drawRect.y - viewport.pan.y / viewport.zoom,
              width: canvasTextPlace.drawRect.width,
              height: canvasTextPlace.drawRect.height,
              border: `${1 / Math.max(viewport.zoom, 0.25)}px dashed ${CANVAS_SEL_PRIMARY}`,
              backgroundColor: CANVAS_SEL_FILL_SOFT,
              pointerEvents: "none",
            }}
          >
            {(canvasTextPlace.drawRect.width >= 4 || canvasTextPlace.drawRect.height >= 4) && (
              <DimensionPill
                width={canvasTextPlace.drawRect.width}
                height={canvasTextPlace.drawRect.height}
                zoom={viewport.zoom}
              />
            )}
          </div>
        )}

        {/* Live resize dimension pill */}
        {resizingBounds && (
          <div
            style={{
              position: "absolute",
              left: resizingBounds.x,
              top: resizingBounds.y,
              width: resizingBounds.width,
              height: resizingBounds.height,
              pointerEvents: "none",
              zIndex: 9999,
            }}
          >
            <DimensionPill
              width={resizingBounds.width}
              height={resizingBounds.height}
              zoom={viewport.zoom}
            />
          </div>
        )}

        {/* Alt/Option-hover, Ruler, or Inspect distance spacing guides */}
        {autoMeasureHover &&
          selectedItemForAlt &&
          hoveredItemForAlt &&
          hoveredItemForAlt.id !== selectedItemForAlt.id &&
          !draggingId &&
          !isPanningRef.current &&
          !resizingBounds && (
            <AltSpacingOverlay
              source={selectedItemForAlt}
              target={hoveredItemForAlt}
              items={items}
              zoom={viewport.zoom}
              worldRef={canvasWorldRef}
            />
          )}
      </div>

      {/* Edge pixel rulers, draggable guides, and freeform measure tool */}
      {(showRulers || guides.length > 0 || activeTool === "ruler") && (
        <CanvasRulersOverlay
          viewport={viewport}
          containerRef={containerRef}
          showRulers={showRulers}
          measureMode={activeTool === "ruler"}
          guides={guides}
          onGuidesChange={setGuides}
          screenToCanvas={screenToCanvas}
        />
      )}

      {/* Vector Bezier Pen & Geometric Construction overlay */}
      {(activeTool === "pen" || editingVectorFrame !== null) && (
        <CanvasPenOverlay
          key={editingVectorFrame?.id ?? "new-vector"}
          viewport={viewport}
          screenToCanvas={screenToCanvas}
          existingItems={items}
          editingFrame={editingVectorFrame}
          activeBreakpoint={state.activeBreakpoint}
          commitRef={penCommitRef}
          spaceHeldRef={spaceHeldRef}
          dispatch={dispatch}
          onDone={() => {
            setEditingVectorItemId(null);
            setActiveTool("select");
          }}
        />
      )}

      {/* Freehand Sketch & Redline overlay */}
      {activeTool === "sketch" && (
        <CanvasSketchOverlay
          viewport={viewport}
          screenToCanvas={screenToCanvas}
          items={items}
          activeBreakpoint={state.activeBreakpoint}
          style={sketchStyle}
          color={sketchColor}
          isEraser={sketchEraser}
          promptOpen={promptDrawerOpen}
          activeSessionSketchId={activeSessionSketchId}
          onSessionSketchIdChange={setActiveSessionSketchId}
          spaceHeldRef={spaceHeldRef}
          dispatch={dispatch}
          onDone={exitSketchMode}
        />
      )}

      {/* Inspect / Dev Mode live hover overlay */}
      {inspectMode && (
        <CanvasInspectOverlay
          containerRef={containerRef}
          items={items}
          zoom={viewport.zoom}
        />
      )}

      <AgentSelectionOverlay
        agentPresence={agentPresence}
        containerRef={containerRef}
        viewport={viewport}
        items={items}
      />
      </div>

      {/* Floating project controls and canvas actions */}
      <MiniRail
        projectId={projectId}
        layersVisible={showLayers}
        onToggleLayers={handleToggleLayers}
        inspectorVisible={showInspector && !claudeOpen}
        onToggleInspector={handleToggleInspector}
        claudeVisible={claudeOpen && claudeAvailable}
        onToggleClaude={!claudeAvailable ? undefined : () => {
          if (overlayPanels) {
            setOverlayPanel(null);
            setPromptDrawerOpen(false);
          }
          setClaudeOpen((v) => !v);
        }}
        hideClaude={!claudeAvailable}
        hasArtboards={hasArtboards}
        activeBreakpoint={state.activeBreakpoint ?? "desktop"}
        onBreakpointChange={(bp) => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: bp })}
        zoom={viewport.zoom}
        onResetZoom={handleResetZoom}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onSetZoom={handleSetZoom}
        onFitToView={zoomToFit}
        onZoomToSelection={zoomToSelection}
        agentPresence={agentPresence}
        agentMenuOpen={agentMenuOpen}
        onAgentMenuOpenChange={(open) => {
          if (open) setExportMenu(null);
          setAgentMenuOpen(open);
        }}
        exportMenuOpen={exportMenu !== null}
        exportMenuTrigger={exportMenu?.trigger}
        onExportMenuOpenChange={(open) => {
          if (open) setAgentMenuOpen(false);
          setExportMenu(open ? {} : null);
        }}
        editorThemePreference={preference}
        onCycleEditorTheme={forcedEmbedTheme ? undefined : cyclePreference}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        hideHomeLink={embedConfig?.hideHomeLink}
        flushLocalDraft={flushLocalDraft}
        hideAgentConnect={embedConfig?.hideAgentConnect}
      />

      {/* Floating Left Island (Layers / Sources) */}
      {showLayers && (
        <EditorLeftPanel
          projectId={projectId}
          activeTab={leftPanelTab}
          onTabChange={setLeftPanelTab}
          onFocusItems={(ids) => {
            if (overlayPanels) setOverlayPanel(null);
            return focusCanvasItems(ids);
          }}
          onFitScreens={() => {
            if (overlayPanels) setOverlayPanel(null);
            fitScreens();
          }}
          onInsertPromptSnippet={insertPromptSnippet}
          onEditLiveComponent={componentSession.edit}
        />
      )}

      {/* Floating Right Island: Claude panel and Design Inspector share the right rail; Claude wins while open. */}
      {claudeOpen && claudeAvailable ? (
        <ClaudePanel
          projectId={projectId}
          onClose={() => setClaudeOpen(false)}
        />
      ) : showInspector ? (
        <InspectorPanelV3
          projectId={projectId}
          inspectMode={inspectMode}
          onExitInspect={() => setInspectMode(false)}
          onOpenExport={(trigger) => {
            setAgentMenuOpen(false);
            setExportMenu({ trigger });
          }}
          onOpenGenerate={openEngineDirection}
          onBumpPromptVary={bumpPromptVary}
          onContinueSketching={handleContinueSketching}
          onOpenBrainstorm={handleOpenBrainstormFromSketch}
          onEditVector={handleEditVector}
        />
      ) : null}

      {/* Section library panel */}
      <AnimatePresence>
        {sectionLibraryInsertIndex !== null && (
          <SectionLibraryPanel
            isOpen
            onClose={() => setSectionLibraryInsertIndex(null)}
            insertAtIndex={sectionLibraryInsertIndex}
          />
        )}
      </AnimatePresence>

      {/* Component library panel (templates + primitives + project/legacy components) */}
      <ComponentGalleryPanel
        isOpen={showComponentGallery}
        onClose={() => setShowComponentGallery(false)}
      />

      {/* Floating bottom Direction / Prompt drawer (K) — kept mounted so runs & retry survive toggle */}
      <div
        role="dialog"
        aria-label="Direction & Taste Prompt"
        aria-hidden={!promptDrawerOpen}
        className={cn(
          "absolute bottom-[70px] left-1/2 z-30 flex max-h-[min(68vh,560px)] w-[520px] max-w-[calc(100%-24px)] -translate-x-1/2 flex-col overflow-hidden editor-dialog transition-shadow focus-within:ring-2 focus-within:ring-[var(--ed-focus-ring)]",
          !promptDrawerOpen && "hidden"
        )}
        onKeyDown={handlePromptDrawerKeyDown}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PromptComposerV2
            textareaRef={promptTextareaRef}
            selectedNode={promptSelectedNode}
            projectId={projectId}
            varySignal={promptVarySignal}
            retryRef={promptRetryRef}
            directionTarget={directionTarget}
            onDirectionTargetChange={setDirectionMode}
            compactFloating
            open={promptDrawerOpen}
            onClose={() => setPromptDrawerOpen(false)}
            drawerView={drawerView}
            onDrawerViewChange={setDrawerView}
            activeBrainstormDirectionId={activeBrainstormDirectionId}
            onSelectBrainstormDirectionId={setActiveBrainstormDirectionId}
            initialAttachedSketchIds={attachedBrainstormSketchIds}
            onAttachedSketchIdsChange={setAttachedBrainstormSketchIds}
            onFocusItems={focusCanvasItems}
            onSketchOver={handleSketchOver}
          />
        </div>
      </div>

      {/* Non-blocking live agent visual options arrival banner when user is mid-gesture / typing */}
      {liveOptionsBanner && !promptDrawerOpen && (
        <div
          role="status"
          aria-live="polite"
          data-brainstorm-arrival-banner="true"
          className={cn(
            "pointer-events-auto absolute left-1/2 z-40 flex w-max max-w-[min(520px,calc(100%-24px))] -translate-x-1/2 items-center gap-2.5 editor-menu px-3 py-1.5 text-[12px] leading-[1.4] text-[var(--text-primary)]",
            activeTool === "sketch" ? "bottom-[114px]" : "bottom-[70px]",
          )}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#4B57DB]" aria-hidden="true" />
          <span className="min-w-0 font-medium">
            Agent presented {liveOptionsBanner.optionCount}{" "}
            visual {liveOptionsBanner.optionCount === 1 ? "option" : "options"}
          </span>
          <button
            type="button"
            onClick={() => {
              const banner = liveOptionsBanner;
              setLiveOptionsBanner(null);
              if (activeTool === "sketch") exitSketchMode();
              if (banner.itemIds.length > 0) {
                focusCanvasItems(banner.itemIds);
              }
              setActiveBrainstormDirectionId(banner.directionId);
              setDrawerView("brainstorm");
              setPromptDrawerOpen(true);
            }}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-[4px] bg-[#4B57DB] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            View
          </button>
          <button
            type="button"
            onClick={() => setLiveOptionsBanner(null)}
            aria-label="Dismiss visual options notification"
            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* Floating Sketch sub-bar above bottom dock */}
      {activeTool === "sketch" && !promptDrawerOpen && (
        <SketchSubBar
          style={sketchStyle}
          onStyleChange={(nextStyle) => {
            setSketchStyle(nextStyle);
            setSketchEraser(false);
          }}
          swatchId={sketchSwatchId}
          onSwatchChange={(nextSwatchId) => {
            setSketchSwatchId(nextSwatchId);
            setSketchEraser(false);
          }}
          isDarkTheme={effectiveTheme === "dark"}
          isEraser={sketchEraser}
          onToggleEraser={() => setSketchEraser((v) => !v)}
          hasSketches={hasSketches}
          onOpenBrainstorm={() => handleOpenBrainstormFromSketch()}
        />
      )}

      {/* Bottom floating tool dock */}
      <EditorTransportBar
        activeTool={activeTool}
        onToolChange={handleToolChange}
        inspectMode={inspectMode}
        onToggleInspect={() => setInspectMode((v) => !v)}
        promptOpen={promptDrawerOpen}
        onTogglePrompt={togglePromptDrawer}
        unresolvedCommentCount={unresolvedCommentCount}
        pendingDirectionCount={pendingDirectionCount}
      />

      {/* Master edit mode overlay (Track 3) */}
      {state.masterEditSession && (
        <MasterEditOverlay
          masterEditSession={state.masterEditSession}
          components={state.components}
          dispatch={dispatch}
          activeInteractionState={state.activeInteractionState ?? "default"}
          variableStore={state.variables ?? null}
          selectedNodeId={state.selection.selectedNodeId}
        />
      )}

      {/* Live component editing & cross-host decision drawer */}
      {componentOpen && (
        <ComponentSessionBoundary
          target={componentSession.decisionId ?? componentSession.selectedComponent?.filePath ?? ""}
          onClose={componentSession.close}
        >
          <ComponentProjectGate projectId={projectId} onClose={componentSession.close}>
            {(canonicalId) => (
              <LiveComponentDrawer
                projectId={canonicalId}
                decisionId={componentSession.decisionId}
                selectedComponent={componentSession.selectedComponent}
                onDecisionChange={componentSession.onDecisionChange}
                onClose={componentSession.close}
                embedConfig={embedConfig}
                onExperimentSaved={componentSession.onExperimentSaved}
              />
            )}
          </ComponentProjectGate>
        </ComponentSessionBoundary>
      )}

      {/* Never cover a resumed decision or an embedded session with onboarding. */}
      <WelcomeOverlay
        visible={welcomeVisible && !componentOpen && !embedConfig}
        onDismiss={dismissWelcome}
        projectId={projectId}
      />

    </div>
    </CanvasAssetUploadContext.Provider>
    </EmbedLocalOptionPickContext.Provider>
  );
}
