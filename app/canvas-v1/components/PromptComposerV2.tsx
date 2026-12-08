"use client";

/**
 * PromptComposerV2 — extracted prompt composer component.
 *
 * Originally lived inside InspectorPanelV3.tsx. Extracted as a standalone
 * component so it can be rendered in both the inspector Prompt tab and the
 * FloatingPromptPanel.
 */

import * as React from "react";
import { Check, ChevronDown, Copy, Loader2, RefreshCw, X } from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  canQueueAgentDirection,
  formatAgentDirectionBrief,
  isOpenAgentDirection,
  MAX_AGENT_DIRECTION_PROMPT_CHARS,
} from "@/lib/canvas/agent-direction";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import type { DesignNode } from "@/lib/canvas/design-node";
import { SITE_TYPE_OPTIONS } from "@/lib/canvas/templates";
import { getProjectState, upsertProjectState } from "@/lib/project-store";
import { TasteCard } from "./TasteCard";
import { ReferenceRail } from "./ReferenceRail";
import { TasteFeedbackDialog } from "./TasteFeedbackDialog";
import {
  applyTasteEditsToOverrides,
  buildGenerationBaseline,
  detectTasteEditsFromBaseline,
  isGenerationBaseline,
} from "@/lib/canvas/taste-edit-tracker";
import type { TasteEdit } from "@/lib/canvas/taste-edit-tracker";
import { regenerationTarget, screenIdForArtboard } from "@/lib/taste/preferences";
import { applySliderValue, type IntentSliderId } from "@/lib/taste/intent-sliders";
import { IntentSliders } from "./intent/IntentSliders";
import { IntentCard } from "./intent/IntentCard";
import { TasteMemoryPanel } from "./intent/TasteMemoryPanel";
import { intentCardModel, type IntentCardBrief } from "@/lib/intent/reference-actions";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import {
  getArtboardStartX,
  getEffectiveReferenceWeight,
  getGenerationStage,
  getGenerationStageLabel,
} from "@/lib/canvas/unified-canvas-state";
import type {
  AgentDirection,
  CanvasItem,
  NoteItem,
  ReferenceItem,
  ArtboardItem,
  PromptRun,
  PromptRunArtboard,
  Breakpoint,
  UnifiedCanvasState,
} from "@/lib/canvas/unified-canvas-state";
import { prepareCanvasDocumentSave } from "@/lib/canvas/canvas-document";
import { encodeStoredCanvasState } from "@/lib/canvas/canvas-state-codec";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { PageNode } from "@/lib/canvas/compose";
import { mergeRefreshedTasteProfile, type TasteProfile } from "@/types/taste-profile";
import {
  useProjectDesignState,
  type CanvasCloudSyncStatus,
} from "@/lib/canvas/use-project-design-state";
import { useConvex } from "convex/react";
import {
  editorPayloadFromRun,
  partialSectionsFromRun,
  progressLabels,
  startEngineRun,
  waitForEngineRun,
} from "@/lib/engine/client";
import { engineReferencesFromItems } from "@/lib/engine/references";
import type { SiteType } from "@/lib/canvas/templates";
import { isHintSeen, markHintSeen } from "./OnboardingHint";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { isDesignNodeTree } from "@/lib/canvas/compose";
import { buildSectionContext } from "@/lib/canvas/section-context-builder";
import { buildDesignTreeSectionPrompt } from "@/lib/canvas/design-tree-prompt";
import { BrainstormPanel } from "./BrainstormPanel";

// ─── Helpers (copied from InspectorPanelV3) ─────────────────────────────────

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function artboardHeight(breakpoint: Breakpoint): number {
  if (breakpoint === "mobile") return 1320;
  return 1780;
}

const ARTBOARD_START_Y = 100;
const ARTBOARD_GAP = 80;

function createArtboardItems(
  pageTree: PageNode,
  siteId: string,
  compiledCode: string | null | undefined,
  existingItems: CanvasItem[]
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  const layouts: Array<{ breakpoint: Breakpoint; label: string; xOffset: number }> = [
    { breakpoint: "desktop", label: "Desktop", xOffset: 0 },
    { breakpoint: "mobile", label: "Mobile", xOffset: BREAKPOINT_WIDTHS.desktop + ARTBOARD_GAP },
  ];

  return layouts.map(({ breakpoint, label, xOffset }, i) => ({
    id: uid("artboard"),
    kind: "artboard" as const,
    x: startX + xOffset,
    y: ARTBOARD_START_Y,
    width: BREAKPOINT_WIDTHS[breakpoint],
    height: artboardHeight(breakpoint),
    zIndex: 1000 + i,
    locked: false,
    siteId,
    breakpoint,
    name: `${label} ${BREAKPOINT_WIDTHS[breakpoint]}`,
    pageTree: structuredClone(pageTree),
    compiledCode: compiledCode ?? null,
  }));
}

function createScreenSetArtboardItems(
  screens: Array<{
    name: string;
    pageTree: DesignNode;
    screenRole?: string;
    screenPurpose?: string;
  }>,
  siteId: string,
  existingItems: CanvasItem[],
  breakpoint: Breakpoint = "desktop",
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  const width = BREAKPOINT_WIDTHS[breakpoint];

  return screens.map((screen, index) => ({
    id: uid("artboard"),
    kind: "artboard" as const,
    x: startX + index * (width + ARTBOARD_GAP),
    y: ARTBOARD_START_Y,
    width,
    height: artboardHeight(breakpoint),
    zIndex: 1000 + index,
    locked: false,
    siteId,
    breakpoint,
    name: screen.name,
    pageTree: structuredClone(screen.pageTree),
    compiledCode: null,
    ...(screen.screenRole ? { screenRole: screen.screenRole } : {}),
    ...(screen.screenPurpose ? { screenPurpose: screen.screenPurpose } : {}),
  }));
}

function createArtboardItemsFromSnapshot(
  siteId: string,
  artboards: PromptRunArtboard[],
  existingItems: CanvasItem[]
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  return artboards.map((artboard, i) => ({
    id: uid("artboard"),
    kind: "artboard" as const,
    x: startX +
      (artboard.breakpoint === "desktop"
        ? 0
        : BREAKPOINT_WIDTHS.desktop + ARTBOARD_GAP),
    y: ARTBOARD_START_Y,
    width: BREAKPOINT_WIDTHS[artboard.breakpoint],
    height: artboardHeight(artboard.breakpoint),
    zIndex: 1000 + i,
    locked: false,
    siteId,
    breakpoint: artboard.breakpoint,
    name: artboard.name,
    pageTree: structuredClone(artboard.pageTree),
    compiledCode: artboard.compiledCode ?? null,
  }));
}

const MAX_SESSION_RUN_SNAPSHOTS = 5;

/**
 * Maximum serialized UTF-8 byte size for a post-`REPLACE_SITE` canvas document
 * (matching Convex's `prepareCanvasDocumentSave` + `encodeStoredCanvasState`
 * wire format) when deciding whether a newly created `PromptRun` may embed an
 * `artboards` snapshot. Leaves generous headroom under Convex's 1 MiB limit.
 */
export const MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES = 850 * 1024;

/**
 * Maximum serialized UTF-8 byte size for a post-`REPLACE_SITE` canvas document
 * allowed to replace the live canvas. Leaves ~74 KiB of headroom for Convex
 * `canvasDocuments` wrapper fields under Convex's 1 MiB (1,048,576-byte)
 * document limit so generation never reports success while autosave fails.
 */
export const MAX_CONVEX_CANVAS_APPLY_BYTES = 950 * 1024;

/**
 * Maximum time to wait for a pending Convex project sync lookup (`"pending"`)
 * to settle before applying an oversized (`> 950 KiB`) generation result.
 * On timeout we default conservatively to `"cloud"` so generation never hangs
 * indefinitely and never silently bypasses Convex's 1 MiB document cap.
 */
export const CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS = 5_000;

function snapshotArtboards(artboards: ArtboardItem[]): PromptRunArtboard[] {
  return artboards.map((artboard) => ({
    breakpoint: artboard.breakpoint,
    name: artboard.name,
    pageTree: structuredClone(artboard.pageTree),
    compiledCode: null,
  }));
}

export function measurePostReplaceCanvasBytes({
  currentState,
  nextArtboards,
  promptEntry,
}: {
  currentState: UnifiedCanvasState;
  nextArtboards: ArtboardItem[];
  promptEntry: PromptRun;
}): number {
  const nonArtboards = currentState.items.filter((item) => item.kind !== "artboard");
  const candidateState: UnifiedCanvasState = {
    ...currentState,
    items: [...nonArtboards, ...nextArtboards],
    prompt: {
      ...currentState.prompt,
      history: [...currentState.prompt.history, promptEntry],
    },
  };
  const prepared = prepareCanvasDocumentSave(candidateState);
  const encoded = encodeStoredCanvasState(prepared.state);
  return new TextEncoder().encode(encoded).length;
}

/**
 * Check whether embedding `candidatePromptEntry.artboards` keeps the persisted
 * post-`REPLACE_SITE` canvas document within `maxBytes`.
 *
 * Previously saved runs in `currentState.prompt.history` are never stripped —
 * only the newly created `PromptRun` omits `artboards` when embedding would
 * exceed the Convex document budget (still keeping an in-memory session
 * snapshot for same-session Restore).
 */
export function shouldEmbedPromptRunSnapshot({
  currentState,
  nextArtboards,
  candidatePromptEntry,
  maxBytes = MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES,
}: {
  currentState: UnifiedCanvasState;
  nextArtboards: ArtboardItem[];
  candidatePromptEntry: PromptRun;
  maxBytes?: number;
}): boolean {
  return (
    measurePostReplaceCanvasBytes({
      currentState,
      nextArtboards,
      promptEntry: candidatePromptEntry,
    }) <= maxBytes
  );
}

export type PromptRunApplyBudgetResult =
  | {
      ok: true;
      promptEntry: PromptRun;
      embedSnapshot: boolean;
      bytes: number;
    }
  | {
      ok: false;
      bytes: number;
      maxBytes: number;
      error: string;
    };

/**
 * Validate whether applying a newly generated site via `REPLACE_SITE` fits
 * within Convex's document save budget before mutating the canvas:
 * 1. Measure the post-`REPLACE_SITE` serialized canvas with `artboards`
 *    embedded in the new `PromptRun`. If within `maxSnapshotBytes` (850 KiB),
 *    embed the snapshot so Restore works across reloads.
 * 2. Otherwise measure without `artboards` on the new `PromptRun` (preserving
 *    previously saved runs in `currentState.prompt.history`). When
 *    `enforceCloudSaveLimit` is `false` (local-only project saving exclusively
 *    to browser storage) or the payload fits within `maxApplyBytes` (950 KiB),
 *    apply with a metadata-only history entry.
 * 3. When `enforceCloudSaveLimit` is `true` (project syncs to Convex) and even
 *    without an embedded snapshot the final canvas document exceeds
 *    `maxApplyBytes` (950 KiB), refuse to replace the current canvas so
 *    generation never reports success while cloud autosave fails.
 */
export function preparePromptRunApplyWithBudget({
  currentState,
  artboards,
  artboardsWithBaselines,
  basePromptEntry,
  maxSnapshotBytes = MAX_CANVAS_WITH_RUN_SNAPSHOT_BYTES,
  maxApplyBytes = MAX_CONVEX_CANVAS_APPLY_BYTES,
  enforceCloudSaveLimit = true,
}: {
  currentState: UnifiedCanvasState;
  artboards: ArtboardItem[];
  artboardsWithBaselines: ArtboardItem[];
  basePromptEntry: PromptRun;
  maxSnapshotBytes?: number;
  maxApplyBytes?: number;
  enforceCloudSaveLimit?: boolean;
}): PromptRunApplyBudgetResult {
  const withoutSnapshot: PromptRun = { ...basePromptEntry };
  delete withoutSnapshot.artboards;

  const withSnapshot: PromptRun = {
    ...withoutSnapshot,
    artboards: snapshotArtboards(artboards),
  };

  const withSnapshotBytes = measurePostReplaceCanvasBytes({
    currentState,
    nextArtboards: artboardsWithBaselines,
    promptEntry: withSnapshot,
  });
  const snapshotBudgetBytes = enforceCloudSaveLimit
    ? Math.min(maxSnapshotBytes, maxApplyBytes)
    : maxSnapshotBytes;
  if (withSnapshotBytes <= snapshotBudgetBytes) {
    return {
      ok: true,
      promptEntry: withSnapshot,
      embedSnapshot: true,
      bytes: withSnapshotBytes,
    };
  }

  const withoutSnapshotBytes = measurePostReplaceCanvasBytes({
    currentState,
    nextArtboards: artboardsWithBaselines,
    promptEntry: withoutSnapshot,
  });
  if (!enforceCloudSaveLimit || withoutSnapshotBytes <= maxApplyBytes) {
    return {
      ok: true,
      promptEntry: withoutSnapshot,
      embedSnapshot: false,
      bytes: withoutSnapshotBytes,
    };
  }

  const sizeKiB = Math.ceil(withoutSnapshotBytes / 1024);
  const limitKiB = Math.floor(maxApplyBytes / 1024);
  return {
    ok: false,
    bytes: withoutSnapshotBytes,
    maxBytes: maxApplyBytes,
    error: `Generated canvas (${sizeKiB} KiB) exceeds the ${limitKiB} KiB cloud save limit — your current canvas was kept intact. Try generating fewer screens or starting a fresh project.`,
  };
}

function cloneArtboardsForSessionSnapshot(artboards: ArtboardItem[]): ArtboardItem[] {
  return artboards.map((artboard) => ({
    ...artboard,
    pageTree: structuredClone(artboard.pageTree),
    compiledCode: artboard.compiledCode ?? null,
  }));
}

function restoreArtboardsFromSessionSnapshot(
  artboards: readonly ArtboardItem[],
  existingItems: CanvasItem[],
): ArtboardItem[] {
  const startX = getArtboardStartX(existingItems);
  const minX = artboards.reduce((min, ab) => Math.min(min, ab.x), Number.POSITIVE_INFINITY);
  const deltaX = Number.isFinite(minX) ? startX - minX : 0;
  return artboards.map((artboard, i) => ({
    ...artboard,
    id: uid("artboard"),
    x: artboard.x + deltaX,
    zIndex: 1000 + i,
    pageTree: structuredClone(artboard.pageTree),
    compiledCode: artboard.compiledCode ?? null,
  }));
}

/**
 * A prompt run can only be restored when an explicit snapshot of THAT run exists
 * (in-memory session snapshot or legacy embedded `run.artboards`). Never fall back
 * to live canvas artboards sharing `run.siteId`, because regenerations reuse `siteId`
 * and `RESTORE_SITE` replaces all canvas artboards (which would keep the newer run's
 * design while wiping unrelated manual artboards).
 */
export function canRestorePromptRun(
  run: Pick<PromptRun, "artboards">,
  sessionSnapshot?: readonly ArtboardItem[] | null,
): boolean {
  return Boolean(sessionSnapshot?.length || run.artboards?.length);
}

export function resolvePromptRunRestoreArtboards(
  run: Pick<PromptRun, "siteId" | "artboards">,
  sessionSnapshot: readonly ArtboardItem[] | null | undefined,
  nonArtboards: CanvasItem[],
): ArtboardItem[] | null {
  if (sessionSnapshot?.length) {
    return restoreArtboardsFromSessionSnapshot(sessionSnapshot, nonArtboards);
  }
  if (run.artboards?.length) {
    return createArtboardItemsFromSnapshot(run.siteId, run.artboards, nonArtboards);
  }
  return null;
}

/** Ordered references (primary first) with identity, weight and annotation for taste extraction. */
function toTasteExtractReferences(refs: ReferenceItem[]) {
  return refs.map((ref) => ({
    id: ref.id,
    url: ref.imageUrl,
    weight: getEffectiveReferenceWeight(ref),
    annotation: ref.annotation?.trim() || undefined,
  }));
}

/** Attach a persisted generation baseline to each generated V6 artboard. */
function withGenerationBaselines(artboards: ArtboardItem[]): ArtboardItem[] {
  return artboards.map((artboard) =>
    isDesignNodeTree(artboard.pageTree)
      ? { ...artboard, generationBaseline: buildGenerationBaseline(artboard.pageTree as DesignNode) }
      : artboard,
  );
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "Unknown time";
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const SECTION_REGEN_MODES = [
  {
    label: "Tighten",
    prompt: "Tighten spacing, sharpen hierarchy, and remove any generic filler while keeping this section's purpose.",
    intent: "more-like-this" as const,
  },
  {
    label: "Premium",
    prompt: "Make this section feel more premium with stronger hierarchy, more intentional spacing, and refined visual restraint.",
    intent: "more-like-this" as const,
  },
  {
    label: "Editorial",
    prompt: "Make this section more editorial: stronger type contrast, more distinctive composition, and less SaaS-template structure.",
    intent: "different-approach" as const,
  },
  {
    label: "Reference",
    prompt: "Move this section closer to the primary reference while preserving the site's overall flow.",
    intent: "more-like-this" as const,
  },
];

// ─── Run Button with Onboarding Hint (aligned flex CTA — zero text clipping) ──

function RunButtonWithHint({
  onClick,
  disabled,
  isGenerating,
}: {
  onClick: () => void;
  disabled: boolean;
  isGenerating: boolean;
}) {
  const [showHint, setShowHint] = React.useState(false);
  const hintKey = "generate-seen";

  const handleMouseEnter = () => {
    if (!isHintSeen(hintKey)) {
      setShowHint(true);
    }
  };

  const handleMouseLeave = () => {
    if (showHint) {
      markHintSeen(hintKey);
      setShowHint(false);
    }
  };

  return (
    <div
      className="relative shrink-0"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {isGenerating ? (
          <>
            <Loader2 size={12} strokeWidth={1.8} className="animate-spin" />
            <span>Running</span>
          </>
        ) : (
          <>
            <span>Run</span>
            <span className="font-mono text-[9.5px] opacity-80">⌘↵</span>
          </>
        )}
      </button>
      {showHint && !isGenerating && (
        <div
          className="pointer-events-none absolute bottom-full right-0 mb-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] shadow-sm"
          style={{ fontFamily: "var(--font-geist-sans), system-ui, sans-serif" }}
        >
          Generate an editable site from your references, Taste Brief, and prompt
        </div>
      )}
    </div>
  );
}

// ─── PromptComposerV2 ──────────────────────────────────────────────────────────

type PromptComposerV2Props = {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  selectedNode: DesignNode | PageNode | null;
  projectId: string;
  varySignal: number;
  retryRef: React.MutableRefObject<(() => void) | null>;
  directionTarget: "engine" | "agent";
  onDirectionTargetChange: (target: "engine" | "agent") => void;
  /** Compact floating Direction drawer mode (auto-height, collapsible Intent details). */
  compactFloating?: boolean;
  /** Optional close callback; renders the compact Esc pill in the header when provided. */
  onClose?: () => void;
  /** False while the host hides the composer (e.g. Direction drawer closed); dismisses the taste dialog. */
  open?: boolean;
  /** Active K-drawer view: Direction (Engine/Agent) or Brainstorm (multi-turn visual options). */
  drawerView?: "direction" | "brainstorm";
  onDrawerViewChange?: (view: "direction" | "brainstorm") => void;
  activeBrainstormDirectionId?: string | null;
  onSelectBrainstormDirectionId?: (directionId: string | null) => void;
  initialAttachedSketchIds?: string[];
  onAttachedSketchIdsChange?: (ids: string[]) => void;
  onFocusItems?: (itemIds: string[]) => void;
  onSketchOver?: (itemId: string, directionId?: string) => void;
};

export function PromptComposerV2({
  textareaRef,
  selectedNode,
  projectId,
  varySignal = 0,
  retryRef,
  directionTarget,
  onDirectionTargetChange,
  compactFloating = false,
  onClose,
  open = true,
  drawerView,
  onDrawerViewChange,
  activeBrainstormDirectionId,
  onSelectBrainstormDirectionId,
  initialAttachedSketchIds,
  onAttachedSketchIdsChange,
  onFocusItems,
  onSketchOver,
}: PromptComposerV2Props) {
  const { state, dispatch, agentPresence } = useCanvas();
  const { prompt, items, selection } = state;
  const latestStateRef = React.useRef(state);
  React.useEffect(() => {
    latestStateRef.current = state;
  }, [state]);
  const agentSteps = prompt.agentSteps ?? [];
  const isGenerating = prompt.isGenerating ?? false;
  const agentDirections = React.useMemo(() => state.agentDirections ?? [], [state.agentDirections]);
  const openAgentDirections = React.useMemo(
    () => agentDirections.filter(isOpenAgentDirection),
    [agentDirections],
  );
  const openBrainstormDirections = React.useMemo(
    () => openAgentDirections.filter((d) => d.kind === "brainstorm"),
    [openAgentDirections],
  );
  const resolvedAgentDirections = React.useMemo(
    () => agentDirections.filter((d) => !isOpenAgentDirection(d)),
    [agentDirections],
  );

  const [internalDrawerView, setInternalDrawerView] = React.useState<"direction" | "brainstorm">("direction");
  const [internalBrainstormId, setInternalBrainstormId] = React.useState<string | null>(null);
  const effectiveDrawerView = drawerView ?? internalDrawerView;
  const setEffectiveDrawerView = onDrawerViewChange ?? setInternalDrawerView;
  const effectiveBrainstormId =
    activeBrainstormDirectionId !== undefined ? activeBrainstormDirectionId : internalBrainstormId;
  const setEffectiveBrainstormId = onSelectBrainstormDirectionId ?? setInternalBrainstormId;
  const isBrainstormView = effectiveDrawerView === "brainstorm";

  const [copyFeedback, setCopyFeedback] = React.useState<
    { directionId: string; manualBrief?: string } | null
  >(null);

  React.useEffect(() => {
    if (!copyFeedback || copyFeedback.manualBrief) return;
    const timeout = window.setTimeout(() => setCopyFeedback(null), 1600);
    return () => window.clearTimeout(timeout);
  }, [copyFeedback]);

  const [error, setError] = React.useState<string | null>(null);
  const [intentOpen, setIntentOpen] = React.useState(false);
  const historyEndRef = React.useRef<HTMLDivElement>(null);
  const projectTokens = React.useMemo(
    () => (projectId ? getProjectState(projectId).canvas?.designTokens ?? null : null),
    [projectId]
  );
  // Taste profile: seed from project state, then update in-memory when extraction runs
  const [tasteProfile, setTasteProfile] = React.useState<TasteProfile | null>(
    () => (projectId ? getProjectState(projectId).canvas?.tasteProfile ?? null : null)
  );
  // Taste + tokens: localStorage cache, written through to Convex when signed in (agents read it).
  // `cloudSyncStatus` ("cloud" | "local" | "pending") tracks the exact same Convex-sync
  // predicate as `CanvasProvider` without collapsing pending lookups into local-only.
  const {
    persistDesignState,
    serverBacked: designServerBacked,
    cloudSyncStatus,
    convexProjectId,
  } = useProjectDesignState(projectId, { onRemoteTaste: setTasteProfile });
  const latestCloudSyncStatusRef = React.useRef<CanvasCloudSyncStatus>(cloudSyncStatus);
  const cloudSyncWaitersRef = React.useRef<Set<(status: "cloud" | "local" | "aborted") => void>>(
    new Set(),
  );
  const activeProjectAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    activeProjectAbortRef.current = controller;
    return () => {
      controller.abort();
      if (activeProjectAbortRef.current === controller) {
        activeProjectAbortRef.current = null;
      }
      if (cloudSyncWaitersRef.current.size > 0) {
        const waiters = Array.from(cloudSyncWaitersRef.current);
        cloudSyncWaitersRef.current.clear();
        for (const resolve of waiters) {
          resolve("aborted");
        }
      }
    };
  }, [projectId]);

  React.useEffect(() => {
    latestCloudSyncStatusRef.current = cloudSyncStatus;
    if (cloudSyncStatus !== "pending" && cloudSyncWaitersRef.current.size > 0) {
      const waiters = Array.from(cloudSyncWaitersRef.current);
      cloudSyncWaitersRef.current.clear();
      for (const resolve of waiters) {
        resolve(cloudSyncStatus);
      }
    }
  }, [cloudSyncStatus]);

  const waitForCloudSyncStatus = React.useCallback(
    (
      signal?: AbortSignal,
      timeoutMs: number = CLOUD_SYNC_STATUS_WAIT_TIMEOUT_MS,
    ): Promise<"cloud" | "local" | "aborted"> => {
      if (signal?.aborted) {
        return Promise.resolve("aborted");
      }
      const current = latestCloudSyncStatusRef.current;
      if (current !== "pending") {
        return Promise.resolve(current);
      }
      return new Promise<"cloud" | "local" | "aborted">((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const finish = (result: "cloud" | "local" | "aborted") => {
          if (settled) return;
          settled = true;
          cloudSyncWaitersRef.current.delete(onStatus);
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (signal) {
            signal.removeEventListener("abort", onAbort);
          }
          resolve(result);
        };

        const onStatus = (status: "cloud" | "local" | "aborted") => {
          finish(status);
        };

        const onAbort = () => {
          finish("aborted");
        };

        cloudSyncWaitersRef.current.add(onStatus);
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        timer = setTimeout(() => {
          finish("cloud");
        }, timeoutMs);
      });
    },
    [],
  );

  const resolveApplyCloudSaveLimit = React.useCallback(
    async ({
      artboardsWithBaselines,
      basePromptEntry,
      generationServerBacked,
      signal,
    }: {
      artboardsWithBaselines: ArtboardItem[];
      basePromptEntry: PromptRun;
      generationServerBacked: boolean;
      signal?: AbortSignal;
    }): Promise<{ aborted: true } | { aborted: false; enforceCloudSaveLimit: boolean }> => {
      if (signal?.aborted) {
        return { aborted: true };
      }
      const effectiveStatus: CanvasCloudSyncStatus = generationServerBacked
        ? "cloud"
        : latestCloudSyncStatusRef.current;
      if (effectiveStatus === "cloud") {
        return { aborted: false, enforceCloudSaveLimit: true };
      }
      if (effectiveStatus === "local") {
        return { aborted: false, enforceCloudSaveLimit: false };
      }
      // Status is still pending: if the post-REPLACE_SITE payload without snapshot
      // already fits within 950 KiB, apply immediately with zero wait.
      const withoutSnapshotEntry: PromptRun = { ...basePromptEntry };
      delete withoutSnapshotEntry.artboards;
      const withoutSnapshotBytes = measurePostReplaceCanvasBytes({
        currentState: latestStateRef.current,
        nextArtboards: artboardsWithBaselines,
        promptEntry: withoutSnapshotEntry,
      });
      if (withoutSnapshotBytes <= MAX_CONVEX_CANVAS_APPLY_BYTES) {
        return { aborted: false, enforceCloudSaveLimit: true };
      }
      const resolvedStatus = await waitForCloudSyncStatus(signal);
      if (resolvedStatus === "aborted" || signal?.aborted) {
        return { aborted: true };
      }
      return { aborted: false, enforceCloudSaveLimit: resolvedStatus !== "local" };
    },
    [waitForCloudSyncStatus],
  );
  const convex = useConvex();

  // Fidelity mode: persisted in project state, same pattern as tasteProfile
  const [fidelityMode, setFidelityMode] = React.useState<FidelityMode>(
    () => {
      if (!projectId) return "balanced";
      const ps = getProjectState(projectId);
      return ps.canvas?.fidelityMode ?? "balanced";
    }
  );

  // Detect if the selected node is a root-level section (direct child of page root)
  const selectedSection = React.useMemo(() => {
    if (!selection.activeItemId || !selection.selectedNodeId) return null;
    const item = items.find((i) => i.id === selection.activeItemId);
    if (!item) return null;
    const tree = getNodeTree(item);
    if (!tree?.children) return null;
    const isDirectChild = tree.children.some((c) => c.id === selection.selectedNodeId);
    if (!isDirectChild) return null;
    const node = tree.children.find((c) => c.id === selection.selectedNodeId);
    return node ? { id: node.id, name: node.name || "Section", itemId: item.id } : null;
  }, [selection.activeItemId, selection.selectedNodeId, items]);

  // Persist fidelityMode changes to project state
  const handleFidelityChange = React.useCallback(
    (mode: FidelityMode) => {
      setFidelityMode(mode);
      if (projectId) {
        upsertProjectState(projectId, { canvas: { fidelityMode: mode } });
      }
    },
    [projectId]
  );

  // Reference context: selected references, or all references if none selected
  const referenceItems = React.useMemo(() => {
    const selectedRefs = items.filter(
      (item): item is ReferenceItem =>
        item.kind === "reference" &&
        selection.selectedItemIds.includes(item.id)
    );
    if (selectedRefs.length > 0) return selectedRefs;
    return items.filter(
      (item): item is ReferenceItem => item.kind === "reference"
    );
  }, [items, selection.selectedItemIds]);

  // Weight-filtered and sorted references: muted excluded, primary first
  const weightedReferenceItems = React.useMemo(() => {
    const active = referenceItems.filter(
      (ref) => getEffectiveReferenceWeight(ref) !== "muted"
    );
    return active.sort((a, b) => {
      const wa = getEffectiveReferenceWeight(a) === "primary" ? 0 : 1;
      const wb = getEffectiveReferenceWeight(b) === "primary" ? 0 : 1;
      return wa - wb;
    });
  }, [referenceItems]);

  // Taste feedback loop state
  const [showTasteFeedback, setShowTasteFeedback] = React.useState(false);
  // The host hiding the composer cancels the pending generation, like Escape in the dialog.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setShowTasteFeedback(false);
  }
  // Last prompt handleGenerate ran with, so retry and the taste dialog reuse it
  // (a restyle passes its prompt directly and never writes prompt.value).
  const lastEffectivePromptRef = React.useRef<string | null>(null);
  // Whether that run skipped taste edit detection (a restyle does), so retry matches it.
  const lastRunSkippedTasteCheckRef = React.useRef(false);

  const applyTasteOverrides = React.useCallback(
    (edits: TasteEdit[]) => {
      if (!tasteProfile) return;

      const overrides = applyTasteEditsToOverrides(tasteProfile.userOverrides, edits);
      // Approve boundary: the designer confirmed these edits as taste.
      for (const item of items) {
        if (item.kind !== "artboard" || !isGenerationBaseline(item.generationBaseline)) continue;
        const tree = getNodeTree(item);
        const approved = tree ? detectTasteEditsFromBaseline(tree, item.generationBaseline) : [];
        if (approved.length > 0) {
          dispatch({ type: "RECORD_DESIGN_SIGNAL", signal: { kind: "edits", boundary: "approve", screenId: screenIdForArtboard(item, items), edits: approved } });
        }
      }

      const updatedProfile = { ...tasteProfile, userOverrides: overrides };
      setTasteProfile(updatedProfile);
      if (projectId) {
        persistDesignState({ tasteProfile: updatedProfile });
      }

      dispatch({ type: "SET_PENDING_TASTE_EDITS", edits: [] });
    },
    [tasteProfile, projectId, dispatch, persistDesignState, items]
  );

  const [isRefreshingTaste, setIsRefreshingTaste] = React.useState(false);
  const [refreshError, setRefreshError] = React.useState(false);

  // Count references with actual usable image URLs
  const usableRefCount = React.useMemo(
    () => referenceItems.filter((r) => r.imageUrl).length,
    [referenceItems]
  );

  const handleRefreshTaste = React.useCallback(async () => {
    if (isRefreshingTaste || usableRefCount === 0 || !projectId) return;
    setIsRefreshingTaste(true);
    setRefreshError(false);
    try {
      const res = await fetch("/api/taste/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          references: toTasteExtractReferences(weightedReferenceItems.filter((ref) => ref.imageUrl)),
          prompt: prompt.value?.trim() || undefined,
        }),
      });
      if (!res.ok) throw new Error("Taste extraction failed");
      const data = await res.json();
      if (data && typeof data === "object" && data.summary) {
        // Refresh re-extracts taste but keeps the designer's corrections.
        const profile = mergeRefreshedTasteProfile(tasteProfile, data as TasteProfile);
        setTasteProfile(profile);
        persistDesignState({ tasteProfile: profile });
      }
    } catch (err) {
      console.error("[TasteCard] Refresh failed:", err);
      setRefreshError(true);
      setTimeout(() => setRefreshError(false), 1500);
    } finally {
      setIsRefreshingTaste(false);
    }
  }, [isRefreshingTaste, usableRefCount, weightedReferenceItems, projectId, prompt.value, tasteProfile, persistDesignState]);

  const hasArtboards = items.some((i) => i.kind === "artboard");

  const contextStatus = referenceItems.length > 0
    ? `${referenceItems.length} ref${referenceItems.length !== 1 ? "s" : ""}${tasteProfile ? " · Taste active" : ""}`
    : tasteProfile
      ? "No refs yet · Taste active"
      : "No refs yet";

  // Scroll history to bottom on new entry
  React.useEffect(() => {
    const el = historyEndRef.current;
    if (!el) return;
    // Use manual scrollTop on the closest scrollable parent to avoid
    // scrollIntoView bubbling up and shifting the page/shell.
    const scrollParent = el.closest(".overflow-y-auto") as HTMLElement | null;
    if (scrollParent) {
      scrollParent.scrollTo({ top: scrollParent.scrollHeight, behavior: "smooth" });
    }
  }, [prompt.history.length]);

  // Guard: skip taste edit detection when continuing after dialog confirmation
  const skipTasteCheckRef = React.useRef(false);
  // Intent Card (1.8): what the last run understood, and answers to its question.
  const [lastBrief, setLastBrief] = React.useState<IntentCardBrief | null>(null);
  const [briefAnswers, setBriefAnswers] = React.useState<Record<string, string>>({});
  // Session-only artboard snapshots keyed by `${projectId}:${runId}` so Restore works during
  // the current session without duplicating full DesignNode trees in persisted canvas state.
  const [sessionRunSnapshots, setSessionRunSnapshots] = React.useState<Record<string, ArtboardItem[]>>({});
  const sessionSnapshotKey = React.useCallback(
    (runId: string) => `${projectId ?? ""}:${runId}`,
    [projectId],
  );

  const recordSessionRunSnapshot = React.useCallback((runId: string, artboards: ArtboardItem[]) => {
    const cloned = cloneArtboardsForSessionSnapshot(artboards);
    const key = sessionSnapshotKey(runId);
    setSessionRunSnapshots((prev) => {
      const next: Record<string, ArtboardItem[]> = { ...prev, [key]: cloned };
      const keys = Object.keys(next);
      if (keys.length > MAX_SESSION_RUN_SNAPSHOTS) {
        for (const staleKey of keys.slice(0, keys.length - MAX_SESSION_RUN_SNAPSHOTS)) {
          delete next[staleKey];
        }
      }
      return next;
    });
  }, [sessionSnapshotKey]);

  const unresolvedComments = React.useMemo(
    () =>
      items.filter(
        (i): i is NoteItem =>
          i.kind === "note" && i.variant === "comment" && !i.resolved && i.text.trim().length > 0
      ),
    [items]
  );

  // ── Generation pipeline ────────────────────────────────────────────

  const handleGenerate = React.useCallback(async (promptOverride?: string) => {
    const effectivePrompt = (typeof promptOverride === "string" ? promptOverride : prompt.value).trim();
    if (!effectivePrompt) {
      setError("Add a prompt before generating.");
      return;
    }

    lastEffectivePromptRef.current = effectivePrompt;
    lastRunSkippedTasteCheckRef.current = skipTasteCheckRef.current;
    setError(null);

    // ── Taste feedback detection ───────────────────────────────────────
    // Only check on full-page generation (not section regen), and only when
    // we have a snapshot from a previous generation to compare against.
    if (!skipTasteCheckRef.current && !selectedSection) {
      const allEdits: TasteEdit[] = [];
      for (const item of items) {
        if (item.kind !== "artboard" || !isGenerationBaseline(item.generationBaseline)) continue;
        const currentTree = getNodeTree(item);
        if (!currentTree) continue;
        const edits = detectTasteEditsFromBaseline(currentTree, item.generationBaseline);
        allEdits.push(...edits);
        // Regenerate boundary: the edits made since this screen was generated.
        dispatch({ type: "RECORD_DESIGN_SIGNAL", signal: { kind: "edits", boundary: "regenerate", screenId: screenIdForArtboard(item, items), edits } });
      }

      if (allEdits.length > 0) {
        dispatch({ type: "SET_PENDING_TASTE_EDITS", edits: allEdits });
        setShowTasteFeedback(true);
        return; // Wait for user to respond to dialog
      }
    }
    // Reset the guard for next invocation
    skipTasteCheckRef.current = false;

    // ── Section regeneration mode ──────────────────────────────────────
    // When a root-level section is selected, route to section regen instead of full-page.
    if (selectedSection) {
      dispatch({
        type: "SET_PROMPT_STATUS",
        isGenerating: true,
        agentSteps: [`Regenerating section: ${selectedSection.name}...`],
        generationResult: null,
      });

      try {
        const item = items.find((i) => i.id === selectedSection.itemId);
        if (!item) throw new Error("Section item not found");
        const tree = getNodeTree(item);
        if (!tree?.children) throw new Error("No node tree found");

        const context = buildSectionContext(tree.children, selectedSection.id);
        const tokens = projectId ? (getProjectState(projectId).canvas?.designTokens ?? {}) as DesignSystemTokens : ({} as DesignSystemTokens);
        const rawPrompt = effectivePrompt;
        const mode = SECTION_REGEN_MODES.find((option) => option.prompt === rawPrompt);
        const intent = mode?.intent ?? "more-like-this";
        if (item.kind === "artboard") {
          dispatch({
            type: "RECORD_DESIGN_SIGNAL",
            signal: { kind: "section-regenerate", screenId: screenIdForArtboard(item, items), sectionName: context.targetName, intent: intent === "different-approach" ? "different" : "similar" },
          });
        }

        dispatch({ type: "PUSH_HISTORY", description: `Regenerate section: ${context.targetName}` });

        const sectionPrompt = buildDesignTreeSectionPrompt(
          tokens,
          context.targetName,
          { above: context.above, below: context.below },
          {
            intent,
            direction: rawPrompt,
            tasteProfile,
            fidelityMode,
          }
        );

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

        const variant = data.variants?.[0];
        if (!variant?.pageTree) throw new Error("No section generated");

        let sectionTree = variant.pageTree;
        if (sectionTree.type === "frame" && sectionTree.children?.length === 1 && sectionTree.name === "Root") {
          sectionTree = sectionTree.children[0];
        }

        dispatch({
          type: "REPLACE_SECTION",
          itemId: selectedSection.itemId,
          nodeId: selectedSection.id,
          replacement: sectionTree,
        });

        dispatch({ type: "SET_PROMPT_STATUS", generationResult: "success" });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "Section regeneration failed";
        setError(errMsg);
        dispatch({ type: "SET_PROMPT_STATUS", generationResult: "error" });
      } finally {
        dispatch({ type: "SET_PROMPT_STATUS", isGenerating: false, agentSteps: [] });
      }
      return;
    }

    const runSignal = activeProjectAbortRef.current?.signal;

    // Snapshot pre-edit state for preview/reject flow
    dispatch({
      type: "START_AI_PREVIEW",
      prompt: effectivePrompt,
      nodeId: selection.selectedNodeId || "",
    });

    dispatch({
      type: "SET_PROMPT_STATUS",
      isGenerating: true,
      agentSteps: ["Preparing generation..."],
      generationResult: null,
    });

    try {
      // One server-side pipeline (lib/engine) shared with agents and benchmarks:
      // references → analysis → brief → taste → generate → verify. Progress below
      // comes only from the run's real step events.
      const engineReferences = engineReferencesFromItems(referenceItems);
      const engineProjectId = convexProjectId ?? projectId ?? "local";
      // The page being replaced: its site id carries over and its accepted preferences apply.
      const replaced = regenerationTarget(items);
      const commentContext =
        unresolvedComments.length > 0
          ? `\n\nCanvas comments:\n${unresolvedComments
              .map(
                (c, idx) =>
                  `- #${idx + 1} (${Math.round(c.x)}, ${Math.round(c.y)}): ${c.text.trim()}`
              )
              .join("\n")}`
          : "";
      const promptWithComments = `${effectivePrompt}${commentContext}`;
      const started = await startEngineRun({
        projectId: engineProjectId,
        prompt: promptWithComments,
        siteType: prompt.siteType,
        siteName: effectivePrompt.slice(0, 50),
        fidelityMode,
        references: engineReferences,
        ...(Object.keys(briefAnswers).length > 0 ? { answers: briefAnswers } : {}),
        ...(replaced?.screenId ? { screenId: replaced.screenId } : {}),
        // Signed in, the server reads taste + tokens from design memory; local projects send their cache.
        ...(designServerBacked ? {} : { tasteProfile, designTokens: projectTokens }),
      });
      let liveSectionCount = 0;
      const run = await waitForEngineRun({
        runId: started.runId,
        projectId: engineProjectId,
        convex,
        serverBacked: started.serverBacked,
        onUpdate: (current) => {
          const labels = progressLabels(current);
          // Live Build: sections render on the artboard as they stream in.
          const sections = partialSectionsFromRun(current);
          if (sections.length !== liveSectionCount) {
            liveSectionCount = sections.length;
            dispatch({ type: "SET_PROMPT_STATUS", ...(labels.length > 0 ? { agentSteps: labels } : {}), liveSections: sections });
          } else if (labels.length > 0) {
            dispatch({ type: "SET_PROMPT_STATUS", agentSteps: labels });
          }
        },
      });
      if (runSignal?.aborted) return;
      if (run.status === "failed") {
        const failure = (run.result ?? {}) as { generationResult?: string };
        throw new Error([run.error ?? "Generation failed", failure.generationResult].filter(Boolean).join(" · "));
      }
      const payload = editorPayloadFromRun(run);
      if (!payload) throw new Error("Generation returned no output");

      // Cache composition analyses on their references, and keep taste + tokens the run used.
      for (const entry of payload.analyses) {
        const ref = referenceItems.find((item) => item.id === entry.referenceId);
        if (ref && !ref.compositionAnalysis) {
          dispatch({ type: "UPDATE_ITEM", itemId: ref.id, changes: { compositionAnalysis: entry.analysis } as Partial<ReferenceItem> });
        }
      }
      // X-ray facts on each reference, and the brief for the Intent Card.
      for (const entry of payload.perceptions ?? []) {
        if (referenceItems.some((item) => item.id === entry.referenceId)) {
          dispatch({ type: "UPDATE_ITEM", itemId: entry.referenceId, changes: { perception: entry.summary } as Partial<ReferenceItem> });
        }
      }
      if (payload.brief) setLastBrief(payload.brief);
      if (payload.sources.tasteProfile === "extracted" && payload.tasteProfile) {
        setTasteProfile(payload.tasteProfile);
        // A server-backed run already saved it as the derived layer (with its brief cache key).
        persistDesignState({ tasteProfile: payload.tasteProfile }, { localOnly: started.serverBacked });
      }
      if (payload.sources.designTokens === "derived") {
        persistDesignState({ designTokens: payload.designTokens });
      }

      const generationMode = payload.kind === "screen-set" ? "screens" : "variants";
      const intentProfile = { outputType: payload.intent.outputType };
      const isAppUiIntent = generationMode === "screens";
      const analysisPrefix: string[] = [];
      const generateData = { variants: payload.variants, generationResult: payload.generationResult };

      dispatch({
        type: "SET_PROMPT_STATUS",
        agentSteps: [...analysisPrefix, isAppUiIntent ? "Building screen set..." : "Creating variations...", "Building artboards..."],
      });

      // Single-variant normalization
      const variants = Array.isArray(generateData.variants) ? generateData.variants : [];
      if (variants.length === 0) {
        throw new Error("No variants returned from generation");
      }

      const siteId = replaced?.siteId ?? uid("site");
      const nonArtboardItems = items.filter((item) => item.kind !== "artboard");

      if (generationMode === "screens") {
        const breakpoint: Breakpoint =
          intentProfile.outputType === "mobile-app-ui" ? "mobile" : "desktop";
        const artboards = createScreenSetArtboardItems(
          variants.map((variant: {
            name: string;
            pageTree: DesignNode;
            screenRole?: string;
            screenPurpose?: string;
          }) => ({
            name: variant.name,
            pageTree: variant.pageTree,
            screenRole: variant.screenRole,
            screenPurpose: variant.screenPurpose,
          })),
          siteId,
          nonArtboardItems,
          breakpoint,
        );

        const artboardsWithBaselines = withGenerationBaselines(artboards);
        const basePromptEntry: PromptRun = {
          id: uid("run"),
          createdAt: new Date().toISOString(),
          prompt: effectivePrompt,
          siteType: prompt.siteType,
          referenceItemIds: referenceItems.map((ref) => ref.id),
          siteId,
          label: `${variants.length} screens — ${effectivePrompt.slice(0, 30)}`,
          ...(payload.brief ? { brief: payload.brief } : {}),
        };
        const cloudLimit = await resolveApplyCloudSaveLimit({
          artboardsWithBaselines,
          basePromptEntry,
          generationServerBacked: started.serverBacked,
          signal: runSignal,
        });
        if (cloudLimit.aborted) {
          return;
        }
        const applyBudget = preparePromptRunApplyWithBudget({
          currentState: latestStateRef.current,
          artboards,
          artboardsWithBaselines,
          enforceCloudSaveLimit: cloudLimit.enforceCloudSaveLimit,
          basePromptEntry,
        });
        if (!applyBudget.ok) {
          throw new Error(applyBudget.error);
        }
        const { promptEntry } = applyBudget;

        recordSessionRunSnapshot(promptEntry.id, artboards);
        dispatch({ type: "REPLACE_SITE", artboards: artboardsWithBaselines, promptEntry });
        dispatch({ type: "SET_PENDING_TASTE_EDITS", edits: [] });

        dispatch({
          type: "SET_PROMPT_STATUS",
          isGenerating: false,
          agentSteps: [],
          generationResult: "success",
        });
        return;
      }

      const safeVariant = variants.find(
        (v: { strategy?: string }) => v.strategy === "safe"
      );
      const chosenVariant = safeVariant ?? variants[0];

      // Debug: log what the generation returned
      console.log("[GEN DEBUG] Chosen variant:", {
        strategy: chosenVariant.strategy,
        pageTreeSource: chosenVariant.pageTreeSource,
        previewSource: chosenVariant.previewSource,
        previewFallbackReason: chosenVariant.previewFallbackReason,
        pageTreeType: chosenVariant.pageTree?.type,
        pageTreeChildCount: chosenVariant.pageTree?.children?.length,
        pageTreeChildNames: chosenVariant.pageTree?.children?.map((c: { name?: string }) => c.name),
      });

      if (!chosenVariant.pageTree) {
        throw new Error("Chosen variant has no page tree");
      }

      // Create artboard items (positions computed dynamically to avoid overlapping references)
      const artboards = createArtboardItems(
        chosenVariant.pageTree,
        siteId,
        chosenVariant.compiledCode,
        nonArtboardItems
      );

      const artboardsWithBaselines = withGenerationBaselines(artboards);

      // Verify the post-REPLACE_SITE document fits Convex's 950 KiB save budget
      // when this project syncs to Convex (waiting for a pending project lookup
      // to settle before applying an oversized result; local-only projects are
      // never cloud-capped).
      const basePromptEntry: PromptRun = {
        id: uid("run"),
        createdAt: new Date().toISOString(),
        prompt: effectivePrompt,
        siteType: prompt.siteType,
        referenceItemIds: referenceItems.map((ref) => ref.id),
        siteId,
        label: effectivePrompt.length > 40
          ? effectivePrompt.slice(0, 40) + "..."
          : effectivePrompt,
        ...(payload.brief ? { brief: payload.brief } : {}),
      };
      const cloudLimit = await resolveApplyCloudSaveLimit({
        artboardsWithBaselines,
        basePromptEntry,
        generationServerBacked: started.serverBacked,
        signal: runSignal,
      });
      if (cloudLimit.aborted) {
        return;
      }
      const applyBudget = preparePromptRunApplyWithBudget({
        currentState: latestStateRef.current,
        artboards,
        artboardsWithBaselines,
        enforceCloudSaveLimit: cloudLimit.enforceCloudSaveLimit,
        basePromptEntry,
      });
      if (!applyBudget.ok) {
        throw new Error(applyBudget.error);
      }
      const { promptEntry } = applyBudget;

      // Generated artboards carry a persisted baseline for taste feedback tracking.
      recordSessionRunSnapshot(promptEntry.id, artboards);
      dispatch({ type: "REPLACE_SITE", artboards: artboardsWithBaselines, promptEntry });
      dispatch({ type: "SET_PENDING_TASTE_EDITS", edits: [] });

      // ── Variant carousel: set up Base + Pushed preview (V6 DesignNode only) ──
      // The route returns 3 variants (safe=base, creative=pushed, alternative=restructured).
      // We show Base + Pushed on the desktop artboard via the carousel.
      const desktopArtboard = artboards.find((a) => a.breakpoint === "desktop");
      const pushedVariant = variants.find(
        (v: { strategy?: string }) => v.strategy === "creative"
      );

      if (
        desktopArtboard &&
        pushedVariant &&
        pushedVariant !== chosenVariant &&
        pushedVariant.pageTree &&
        chosenVariant.pageTreeSource !== "template"
      ) {
        const isDesignNodeTree = chosenVariant.pageTree?.type === "frame";
        if (isDesignNodeTree) {
          dispatch({
            type: "SET_VARIANT_PREVIEW",
            itemId: desktopArtboard.id,
            variants: [
              {
                tree: chosenVariant.pageTree as import("@/lib/canvas/design-node").DesignNode,
                label: "Base",
                changesSummary: "Faithful to your taste and references.",
              },
              {
                tree: pushedVariant.pageTree as import("@/lib/canvas/design-node").DesignNode,
                label: "Pushed",
                changesSummary: "Bolder interpretation — heavier weights, more contrast, tighter spacing.",
              },
            ],
          });
        }
      }

      // Detect template fallback vs AI success
      const isTemplateFallback = chosenVariant.pageTreeSource === "template";
      dispatch({
        type: "SET_PROMPT_STATUS",
        generationResult: isTemplateFallback ? "template-fallback" : "success",
      });
    } catch (err) {
      if (runSignal?.aborted) return;
      const errMsg = err instanceof Error ? err.message : "Generation failed";
      setError(errMsg);
      // Dismiss any pending AI preview bar since no replacement was applied.
      dispatch({ type: "ACCEPT_AI_PREVIEW" });
      // Detect credit exhaustion by error message pattern
      const isCreditExhaustion = errMsg.toLowerCase().includes("credit") || errMsg.toLowerCase().includes("quota");
      dispatch({
        type: "SET_PROMPT_STATUS",
        generationResult: isCreditExhaustion ? "credit-exhaustion" : "error",
      });
    } finally {
      if (!runSignal?.aborted) {
        dispatch({
          type: "SET_PROMPT_STATUS",
          isGenerating: false,
          agentSteps: [],
        });
      }
    }
  }, [dispatch, projectId, projectTokens, tasteProfile, fidelityMode, prompt.siteType, prompt.value, referenceItems, selection.selectedNodeId, selectedSection, items, persistDesignState, convex, convexProjectId, designServerBacked, briefAnswers, recordSessionRunSnapshot, resolveApplyCloudSaveLimit]);

  // Expose handleGenerate to parent via ref for retry wiring
  React.useEffect(() => {
    if (retryRef) {
      retryRef.current = () => {
        skipTasteCheckRef.current = lastRunSkippedTasteCheckRef.current;
        void handleGenerate(lastEffectivePromptRef.current ?? undefined);
      };
    }
    return () => { if (retryRef) retryRef.current = null; };
  }, [retryRef, handleGenerate]);

  // ── Vary: re-trigger generation when varySignal increments ──────────

  const varySignalRef = React.useRef(varySignal);
  React.useEffect(() => {
    if (varySignal > 0 && varySignal !== varySignalRef.current) {
      varySignalRef.current = varySignal;
      handleGenerate();
    }
  }, [varySignal, handleGenerate]);

  // ── Intent sliders (1.7) ───────────────────────────────────────────
  // Slider values are explicit taste (userOverrides.knobs): applied at once,
  // written through to design memory once the designer stops dragging.
  const sliderSaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (sliderSaveTimer.current) clearTimeout(sliderSaveTimer.current);
  }, []);
  const handleSliderChange = React.useCallback(
    (id: IntentSliderId, value: number) => {
      if (!tasteProfile) return;
      const updated = applySliderValue(tasteProfile, id, value);
      setTasteProfile(updated);
      if (sliderSaveTimer.current) clearTimeout(sliderSaveTimer.current);
      sliderSaveTimer.current = setTimeout(() => {
        if (projectId) persistDesignState({ tasteProfile: updated });
      }, 400);
    },
    [tasteProfile, projectId, persistDesignState],
  );

  // Restyle (B-18): regenerate with a dedicated restyle instruction derived from
  // the slider delta and last run — NEVER reading, mutating, or appending onto
  // whatever draft text is currently in the prompt textarea.
  const handleRestyle = React.useCallback(
    (delta: string) => {
      const lastRun = prompt.history[prompt.history.length - 1];
      const basePrompt = (lastRun?.prompt || lastRun?.label || "")
        .split(" — restyle:")[0]
        .trim();
      const restylePrompt = selectedSection
        ? `Restyle this section: ${delta}`
        : basePrompt
          ? `${basePrompt} — restyle: ${delta}`
          : `Restyle the current design: ${delta}`;
      // Write the slider values now so the run reads them from design memory.
      if (sliderSaveTimer.current) {
        clearTimeout(sliderSaveTimer.current);
        sliderSaveTimer.current = null;
        if (projectId && tasteProfile) persistDesignState({ tasteProfile });
      }
      skipTasteCheckRef.current = true;
      void handleGenerate(restylePrompt);
    },
    [prompt.history, selectedSection, projectId, tasteProfile, persistDesignState, handleGenerate],
  );
  const pendingAnswerRef = React.useRef(false);
  const handleBriefAnswer = React.useCallback((questionId: string, option: string) => {
    pendingAnswerRef.current = true;
    skipTasteCheckRef.current = true;
    setBriefAnswers((current) => ({ ...current, [questionId]: option }));
  }, []);
  React.useEffect(() => {
    if (!pendingAnswerRef.current) return;
    pendingAnswerRef.current = false;
    if (!prompt.value.trim()) {
      const lastRun = prompt.history[prompt.history.length - 1];
      const lastPrompt = lastRun?.prompt || lastRun?.label;
      if (lastPrompt) {
        void handleGenerate(lastPrompt);
        return;
      }
    }
    void handleGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per answer
  }, [briefAnswers]);
  const intentCard = React.useMemo(() => {
    // After a reload, the newest generation in the persisted history carries the brief.
    const brief = lastBrief ?? [...prompt.history].reverse().find((run) => run.brief)?.brief ?? null;
    if (!brief) return null;
    const names = Object.fromEntries(
      referenceItems.map((item, index) => [item.id, item.title?.trim() || `Reference ${String.fromCharCode(65 + (index % 26))}`]),
    );
    return intentCardModel(brief, names);
  }, [lastBrief, prompt.history, referenceItems]);

  const appOutput = React.useMemo(
    () => items.some((item) => item.kind === "artboard" && Boolean(item.screenRole)),
    [items],
  );
  const sliderBaselineKey = prompt.history[prompt.history.length - 1]?.id ?? "none";

  // ── Restore from history ───────────────────────────────────────────

  const handleRestore = React.useCallback(
    (run: PromptRun) => {
      const sessionSnapshot = sessionRunSnapshots[sessionSnapshotKey(run.id)];
      if (!canRestorePromptRun(run, sessionSnapshot)) return;
      const nonArtboards = items.filter((item) => item.kind !== "artboard");
      const artboards = resolvePromptRunRestoreArtboards(run, sessionSnapshot, nonArtboards);
      if (artboards) {
        dispatch({ type: "RESTORE_SITE", artboards });
      }
    },
    [items, dispatch, sessionRunSnapshots, sessionSnapshotKey]
  );

  // ── Textarea auto-grow ─────────────────────────────────────────────

  const adjustTextareaHeight = React.useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minHeight = compactFloating ? 44 : 35;
    const maxHeight = compactFloating ? 152 : 88;
    const nextHeight = Math.max(minHeight, Math.min(el.scrollHeight, maxHeight));
    el.style.height = `${nextHeight}px`;
  }, [textareaRef, compactFloating]);

  React.useEffect(() => {
    if (open) {
      adjustTextareaHeight();
    }
  }, [prompt.value, open, adjustTextareaHeight]);

  const targetNodeLabel = selectedSection?.name ?? selectedNode?.name ?? null;
  const selectedItemId = selection.activeItemId ??
    (selection.selectedItemIds.length === 1 ? selection.selectedItemIds[0] : null);
  const targetItem = React.useMemo(
    () => selectedItemId ? items.find((item) => item.id === selectedItemId) : undefined,
    [items, selectedItemId],
  );
  const targetNode = targetItem?.id === selection.activeItemId
    ? selectedSection ?? (selectedNode?.id === selection.selectedNodeId ? selectedNode : null)
    : null;
  let targetItemName: string | null = null;
  if (targetItem) {
    if (targetItem.kind === "sketch") targetItemName = targetItem.name || "Sketch";
    else if ("name" in targetItem) targetItemName = targetItem.name;
    else if (targetItem.kind === "reference") targetItemName = targetItem.title || "Reference";
    else if (targetItem.kind === "note") targetItemName = targetItem.variant === "comment" ? "Comment" : "Note";
    else if (targetItem.kind === "arrow") targetItemName = "Arrow";
  }
  const targetItemId = targetItem?.id;
  const targetNodeId = targetNode?.id;
  const resolvedTargetName = targetNode?.name || targetItemName;
  const isAgentMode = directionTarget === "agent";
  const directionPrompt = prompt.value.trim();
  const queueIssue = !canQueueAgentDirection(agentDirections)
    ? "The queue is full. Finish or remove an open direction to send another."
    : directionPrompt.length > MAX_AGENT_DIRECTION_PROMPT_CHARS
      ? `Directions can be up to ${MAX_AGENT_DIRECTION_PROMPT_CHARS.toLocaleString()} characters. Shorten this draft to send it.`
      : null;
  const queueFeedback = isAgentMode && queueIssue ? (
    <p role="status" className="mt-1.5 text-[11px] text-[var(--destructive)]">
      {queueIssue}
    </p>
  ) : null;

  const promptPlaceholder = isAgentMode
    ? resolvedTargetName
      ? `Queue direction for ${resolvedTargetName} for your connected agent...`
      : "Queue a direction for your connected MCP agent..."
    : selectedSection
      ? `Describe a change for ${selectedSection.name}...`
      : targetNodeLabel
        ? `Describe a change for ${targetNodeLabel} or the whole page...`
        : "Describe a change for this screen or the whole page...";

  const handleQueueAgentDirection = React.useCallback(() => {
    if (!directionPrompt || queueIssue) return;
    const nowIso = new Date().toISOString();
    const direction: AgentDirection = {
      id: uid("dir"),
      prompt: directionPrompt,
      status: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(targetItemId ? { targetItemId } : {}),
      ...(targetNodeId ? { targetNodeId } : {}),
      ...(resolvedTargetName ? { targetName: resolvedTargetName } : {}),
      ...(unresolvedComments.length > 0 ? { commentIds: unresolvedComments.map((c) => c.id) } : {}),
    };
    dispatch({ type: "ADD_AGENT_DIRECTION", direction, clearPrompt: true });
  }, [
    directionPrompt,
    queueIssue,
    targetItemId,
    targetNodeId,
    resolvedTargetName,
    unresolvedComments,
    dispatch,
  ]);

  const handleCopyDirectionBrief = React.useCallback(
    async (direction: AgentDirection) => {
      const commentMap = new Map(
        items
          .filter((i): i is NoteItem => i.kind === "note" && i.variant === "comment")
          .map((c) => [c.id, c]),
      );
      const linkedComments = (direction.commentIds ?? [])
        .map((cid) => commentMap.get(cid))
        .filter((c): c is NoteItem => Boolean(c));
      const brief = formatAgentDirectionBrief({
        direction,
        projectId: convexProjectId ?? (projectId || undefined),
        comments: linkedComments,
      });
      try {
        await navigator.clipboard.writeText(brief);
        setCopyFeedback({ directionId: direction.id });
      } catch {
        setCopyFeedback({ directionId: direction.id, manualBrief: brief });
      }
    },
    [items, convexProjectId, projectId],
  );

  const previewRefs = referenceItems.slice(0, 4);
  const hasTasteOrRefs = Boolean(tasteProfile) || referenceItems.length > 0;
  const showQuickChips = hasArtboards && !prompt.value.trim() && !selectedSection && !isAgentMode;
  const isEmptyFloatingDirection =
    compactFloating &&
    referenceItems.length === 0 &&
    !tasteProfile &&
    prompt.history.length === 0 &&
    !intentCard &&
    !selectedSection;

  const promptTextarea = (
    <textarea
      ref={textareaRef}
      id="prompt-textarea"
      data-focus-within-input
      value={prompt.value}
      onChange={(e) => {
        dispatch({ type: "SET_PROMPT", value: e.target.value });
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (isAgentMode) {
            handleQueueAgentDirection();
          } else if (!isGenerating && prompt.value.trim()) {
            void handleGenerate();
          }
        } else if (e.key === "Escape" && onClose) {
          e.preventDefault();
          onClose();
        }
      }}
      placeholder={promptPlaceholder}
      rows={2}
      disabled={!isAgentMode && isGenerating}
      className={
        compactFloating
          ? "min-h-[44px] flex-1 resize-none bg-transparent text-[12.5px] leading-[1.5] text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] outline-none disabled:cursor-wait disabled:opacity-60"
          : "flex-1 resize-none bg-transparent text-[12px] leading-[1.45] text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] outline-none disabled:cursor-wait disabled:opacity-60"
      }
    />
  );

  const drawerViewToggle = (
    <div
      role="group"
      aria-label="Drawer view"
      className="inline-flex shrink-0 items-center rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-0.5"
    >
      <button
        type="button"
        aria-pressed={!isBrainstormView}
        onClick={() => setEffectiveDrawerView("direction")}
        className={`flex h-[22px] cursor-pointer items-center rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
          !isBrainstormView
            ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        }`}
      >
        Direction
      </button>
      <button
        type="button"
        aria-pressed={isBrainstormView}
        onClick={() => {
          if (
            !effectiveBrainstormId &&
            openBrainstormDirections.length > 0 &&
            !(initialAttachedSketchIds && initialAttachedSketchIds.length > 0)
          ) {
            setEffectiveBrainstormId(openBrainstormDirections[0]!.id);
          }
          setEffectiveDrawerView("brainstorm");
        }}
        className={`flex h-[22px] cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
          isBrainstormView
            ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        }`}
      >
        <span>Brainstorm</span>
        {openBrainstormDirections.length > 0 && (
          <span
            className="h-1.5 w-1.5 rounded-full bg-[#4B57DB]"
            aria-label={`${openBrainstormDirections.length} open brainstorm`}
          />
        )}
      </button>
    </div>
  );

  const directionTargetToggle = (
    <div
      role="group"
      aria-label="Direction target"
      className="inline-flex shrink-0 items-center rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-0.5"
    >
      <button
        type="button"
        aria-pressed={!isAgentMode}
        onClick={() => onDirectionTargetChange("engine")}
        className={`flex h-[22px] cursor-pointer items-center rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
          !isAgentMode
            ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        }`}
      >
        Engine
      </button>
      <button
        type="button"
        aria-pressed={isAgentMode}
        onClick={() => onDirectionTargetChange("agent")}
        className={`flex h-[22px] cursor-pointer items-center gap-1.5 rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
          isAgentMode
            ? "bg-[var(--card-bg)] text-[var(--text-primary)] shadow-xs"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        }`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            agentPresence ? "bg-emerald-500" : "bg-[var(--text-muted)]/50"
          }`}
          aria-hidden="true"
        />
        <span>Agent</span>
        {openAgentDirections.length > 0 && (
          <span className="rounded-full bg-[var(--accent-subtle)] px-1.5 py-[1px] font-mono text-[9.5px] leading-none tabular-nums text-[var(--accent-text)]">
            {openAgentDirections.length}
          </span>
        )}
      </button>
    </div>
  );

  const agentPrimaryAction = (
    <button
      type="button"
      onClick={handleQueueAgentDirection}
      disabled={!directionPrompt || Boolean(queueIssue)}
      className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span>Send to agent</span>
      <span className="font-mono text-[9.5px] opacity-80">⌘↵</span>
    </button>
  );

  const agentQueuePanel = isAgentMode ? (
    <div className="border-t border-[var(--border-subtle)] bg-[var(--sidebar-bg)] px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
          Agent queue · {openAgentDirections.length} open
        </span>
        {resolvedAgentDirections.length > 0 && (
          <button
            type="button"
            onClick={() => dispatch({ type: "CLEAR_RESOLVED_AGENT_DIRECTIONS" })}
            className="cursor-pointer font-mono text-[10px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            Clear done
          </button>
        )}
      </div>

      {agentDirections.length === 0 ? (
        <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
          Queue instructions here for your connected MCP agent (
          <code className="font-mono text-[10px] text-[var(--text-secondary)]">get_directions</code>
          {" · "}
          <code className="font-mono text-[10px] text-[var(--text-secondary)]">update_direction</code>
          ).
        </p>
      ) : (
        <div className="mt-2 max-h-[190px] space-y-1.5 overflow-y-auto pr-0.5">
          {agentDirections.map((direction) => {
            const isOpenDir = isOpenAgentDirection(direction);
            const manualBrief = copyFeedback?.directionId === direction.id ? copyFeedback.manualBrief : undefined;
            const isCopied = copyFeedback?.directionId === direction.id && !manualBrief;
            const statusLabel =
              direction.status === "pending"
                ? "Queued"
                : direction.status === "in_progress"
                  ? "Working"
                  : direction.status === "options_ready"
                    ? "Options ready"
                    : direction.status === "picked"
                      ? "Picked"
                      : direction.status === "done"
                        ? "Done"
                        : "Dismissed";
            const statusClass =
              direction.status === "done"
                ? "bg-emerald-500/12 text-emerald-500"
                : direction.status === "picked"
                  ? "bg-[#4B57DB] text-white"
                  : direction.status === "dismissed"
                    ? "bg-[var(--surface-hover)] text-[var(--text-muted)]"
                    : "bg-[var(--accent-subtle)] text-[var(--accent-text)]";

            return (
              <div
                key={direction.id}
                data-testid={`agent-direction-${direction.id}`}
                className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 py-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-[4px] px-1.5 py-[2px] font-mono text-[9.5px] leading-none ${statusClass}`}
                    >
                      {direction.status === "in_progress" && (
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                      )}
                      {statusLabel}
                    </span>
                    {direction.targetName && (
                      <span className="max-w-[170px] truncate font-mono text-[10px] text-[var(--text-secondary)]">
                        {direction.targetName}
                      </span>
                    )}
                    {direction.commentIds && direction.commentIds.length > 0 && (
                      <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                        {direction.commentIds.length} comment{direction.commentIds.length === 1 ? "" : "s"}
                      </span>
                    )}
                    <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                      {relativeTime(direction.updatedAt)}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCopyDirectionBrief(direction)}
                      title="Copy Markdown brief for agent chat"
                      className="flex h-[20px] cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 font-mono text-[9.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {isCopied ? <Check size={10} strokeWidth={1.8} /> : <Copy size={10} strokeWidth={1.6} />}
                      <span aria-live="polite">{isCopied ? "Copied" : "Copy brief"}</span>
                    </button>
                    {isOpenDir && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: "UPDATE_AGENT_DIRECTION",
                            directionId: direction.id,
                            changes: { status: "done" },
                          })
                        }
                        title="Mark direction done"
                        className="flex h-[20px] cursor-pointer items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 font-mono text-[9.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Done
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="Remove direction"
                      title="Remove direction"
                      onClick={() =>
                        dispatch({ type: "REMOVE_AGENT_DIRECTION", directionId: direction.id })
                      }
                      className="flex size-[20px] cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X size={11} strokeWidth={1.6} />
                    </button>
                  </div>
                </div>

                {manualBrief && (
                  <label className="mt-2 block text-[11px] text-[var(--text-secondary)]">
                    <span role="status">Clipboard unavailable. Select and copy the brief below.</span>
                    <textarea
                      className="mt-1 w-full resize-y rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-1.5 font-mono text-[10px]"
                      data-focus-within-input
                      onFocus={(e) => e.currentTarget.select()}
                      readOnly
                      rows={4}
                      value={manualBrief}
                    />
                  </label>
                )}

                <p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-[1.4] text-[var(--text-primary)]">
                  {direction.prompt}
                </p>

                {direction.agentNote && (
                  <div className="mt-1.5 border-l-2 border-[var(--accent)] pl-2 text-[11px] leading-snug text-[var(--text-secondary)]">
                    {direction.actorLabel ? (
                      <span className="mr-1 font-mono text-[9.5px] uppercase text-[var(--accent-text)]">
                        {direction.actorLabel}:
                      </span>
                    ) : null}
                    {direction.agentNote}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  ) : null;

  const quickChips = showQuickChips ? (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <button
        type="button"
        disabled={isGenerating}
        onClick={() => {
          dispatch({ type: "SET_PROMPT", value: "Tighten spacing" });
          textareaRef.current?.focus();
        }}
        className="h-[22px] cursor-pointer rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
      >
        Tighten spacing
      </button>
      <button
        type="button"
        disabled={isGenerating}
        onClick={() => {
          dispatch({ type: "SET_PROMPT", value: "More editorial" });
          textareaRef.current?.focus();
        }}
        className="h-[22px] cursor-pointer rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
      >
        More editorial
      </button>
      <button
        type="button"
        disabled={isGenerating}
        onClick={() => {
          if (hasArtboards) {
            handleRestyle("refined hierarchy, tighter contrast, and cleaner rhythm");
          } else {
            dispatch({ type: "SET_PROMPT", value: "Restyle with stronger visual direction" });
            textareaRef.current?.focus();
          }
        }}
        className="h-[22px] cursor-pointer rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
      >
        Restyle
      </button>
    </div>
  ) : null;

  // ── Render ─────────────────────────────────────────────────────────

  return (
    <div
      className={
        compactFloating
          ? "flex flex-col bg-[var(--topbar-bg)]"
          : "flex h-full min-h-0 flex-col bg-[var(--card-bg)]"
      }
    >
      {/* Taste Feedback Dialog */}
      {open && !isAgentMode && showTasteFeedback && state.pendingTasteEdits && state.pendingTasteEdits.length > 0 && (
        <TasteFeedbackDialog
          edits={state.pendingTasteEdits}
          onApplyAll={() => {
            applyTasteOverrides(state.pendingTasteEdits!);
            setShowTasteFeedback(false);
            skipTasteCheckRef.current = true;
            void handleGenerate(lastEffectivePromptRef.current ?? undefined);
          }}
          onSkip={() => {
            setShowTasteFeedback(false);
            dispatch({ type: "SET_PENDING_TASTE_EDITS", edits: [] });
            skipTasteCheckRef.current = true;
            void handleGenerate(lastEffectivePromptRef.current ?? undefined);
          }}
          onDismiss={() => {
            setShowTasteFeedback(false);
          }}
        />
      )}

      {/* Top 32px context strip (non-floating mode only) */}
      {!compactFloating && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--inspector-surface)] px-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {drawerViewToggle}
            {!isBrainstormView && directionTargetToggle}
            {!isBrainstormView && !isAgentMode && previewRefs.length > 0 && (
              <div className="flex shrink-0 -space-x-1">
                {previewRefs.map((ref) =>
                  ref.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={ref.id}
                      src={ref.imageUrl}
                      alt=""
                      className="h-4 w-4 rounded-[2px] border border-[var(--card-bg)] object-cover"
                    />
                  ) : (
                    <span
                      key={ref.id}
                      className="h-4 w-4 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)]"
                    />
                  )
                )}
              </div>
            )}
            <span className="truncate font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
              {isBrainstormView
                ? agentPresence
                  ? "Agent connected"
                  : "Visual brainstorm"
                : isAgentMode
                  ? agentPresence
                    ? "Agent connected"
                    : "MCP queue"
                  : contextStatus}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isBrainstormView && !isAgentMode && (
              <select
                aria-label="Fidelity mode"
                value={fidelityMode}
                onChange={(e) => handleFidelityChange(e.target.value as FidelityMode)}
                className="h-[22px] cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[10px] text-[var(--text-secondary)] outline-none transition-colors focus:border-[var(--accent)]"
              >
                <option value="balanced">Balanced</option>
                <option value="close">Close</option>
                <option value="push">Push</option>
              </select>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="Close Direction (Esc)"
                aria-label="Close Direction"
                className="flex h-[22px] cursor-pointer items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[9.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                Esc
              </button>
            )}
          </div>
        </div>
      )}

      {compactFloating ? (
        <>
          {/* Compact header bar: Direction | Brainstorm + Engine | Agent + status + close */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3">
            <div className="flex min-w-0 items-center gap-1.5">
              {drawerViewToggle}
              {!isBrainstormView && directionTargetToggle}
            </div>

            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                {isBrainstormView
                  ? agentPresence
                    ? "Agent connected"
                    : "Visual brainstorm"
                  : isAgentMode
                    ? agentPresence
                      ? "Agent connected"
                      : "MCP queue"
                    : contextStatus}
              </span>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  title="Close Direction (Esc)"
                  aria-label="Close Direction"
                  className="flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <X size={13} strokeWidth={1.6} />
                </button>
              )}
            </div>
          </div>

          {isBrainstormView ? (
            <BrainstormPanel
              projectId={projectId}
              activeDirectionId={effectiveBrainstormId}
              onSelectDirectionId={setEffectiveBrainstormId}
              initialAttachedSketchIds={initialAttachedSketchIds}
              onAttachedSketchIdsChange={onAttachedSketchIdsChange}
              onFocusItems={onFocusItems}
              onSketchOver={onSketchOver}
              onClose={onClose}
            />
          ) : (
            <>
          {/* Prompt-first primary area */}
          <div className="shrink-0 px-3 py-2.5">
            <div className="flex items-start gap-2">
              {promptTextarea}
            </div>

            {quickChips && <div className="mt-2">{quickChips}</div>}

            {isAgentMode && (resolvedTargetName || unresolvedComments.length > 0) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {resolvedTargetName && (
                  <span className="inline-flex max-w-[240px] items-center truncate rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    Target · {resolvedTargetName}
                  </span>
                )}
                {unresolvedComments.length > 0 && (
                  <span className="inline-flex items-center rounded-[4px] bg-[var(--accent-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-text)]">
                    {unresolvedComments.length} open comment{unresolvedComments.length === 1 ? "" : "s"} attached
                  </span>
                )}
              </div>
            )}

            {queueFeedback}

            {error && !isAgentMode && (
              <div className="mt-1.5 text-[11px] text-[var(--destructive)]">{error}</div>
            )}

            {isGenerating && !isAgentMode && (
              <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                <span className="truncate">
                  {agentSteps[agentSteps.length - 1]?.replace(/\.\.\.$/, "\u2026") || getGenerationStageLabel(getGenerationStage(agentSteps))}
                </span>
              </div>
            )}
          </div>

          {/* Optional contextual banner ONLY when selectedSection is active in Engine mode */}
          {!isAgentMode && selectedSection && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--accent-subtle)] px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-[var(--accent-text)]">
                <RefreshCw size={11} strokeWidth={1.6} className="shrink-0" />
                <span className="truncate">Section · {selectedSection.name}</span>
              </div>
              <div className="flex items-center gap-1">
                {SECTION_REGEN_MODES.map((mode) => (
                  <button
                    key={mode.label}
                    type="button"
                    disabled={isGenerating}
                    onClick={() => {
                      dispatch({ type: "SET_PROMPT", value: mode.prompt });
                      textareaRef.current?.focus();
                    }}
                    className="h-5 cursor-pointer rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Single unified compact bottom toolbar */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-2.5">
            {isAgentMode ? (
              <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                <span>{designServerBacked ? "Read via MCP or copy brief" : "Copy brief to share from this device"}</span>
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                {referenceItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIntentOpen((prev) => !prev)}
                    aria-expanded={intentOpen}
                    title="Toggle reference & taste details"
                    className="flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <span className="flex shrink-0 -space-x-1">
                      {previewRefs.map((ref) =>
                        ref.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={ref.id}
                            src={ref.imageUrl}
                            alt=""
                            className="h-4 w-4 rounded-[2px] border border-[var(--card-bg)] object-cover"
                          />
                        ) : (
                          <span
                            key={ref.id}
                            className="h-4 w-4 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--card-bg)]"
                          />
                        )
                      )}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums">
                      {referenceItems.length} {referenceItems.length === 1 ? "ref" : "refs"}
                    </span>
                  </button>
                )}

                {hasTasteOrRefs && (
                  <select
                    aria-label="Fidelity mode"
                    title="Reference fidelity"
                    value={fidelityMode}
                    onChange={(e) => handleFidelityChange(e.target.value as FidelityMode)}
                    className="h-6 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[10px] text-[var(--text-secondary)] outline-none transition-colors focus:border-[var(--accent)]"
                  >
                    <option value="balanced">Balanced</option>
                    <option value="close">Close</option>
                    <option value="push">Push</option>
                  </select>
                )}

                {!isEmptyFloatingDirection && (
                  <button
                    type="button"
                    aria-expanded={intentOpen}
                    onClick={() => setIntentOpen((prev) => !prev)}
                    className="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    {intentCard?.question && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                    )}
                    <span>{tasteProfile ? "Taste" : "Options"}</span>
                    <ChevronDown
                      size={12}
                      strokeWidth={1.6}
                      aria-hidden="true"
                      className={`text-[var(--text-muted)] transition-transform ${intentOpen ? "rotate-180" : ""}`}
                    />
                  </button>
                )}
              </div>
            )}

            {isAgentMode ? (
              agentPrimaryAction
            ) : (
              <RunButtonWithHint
                onClick={() => {
                  void handleGenerate();
                }}
                disabled={isGenerating || !prompt.value.trim()}
                isGenerating={isGenerating}
              />
            )}
          </div>

          {agentQueuePanel}
            </>
          )}
        </>
      ) : isBrainstormView ? (
        <BrainstormPanel
          projectId={projectId}
          activeDirectionId={effectiveBrainstormId}
          onSelectDirectionId={setEffectiveBrainstormId}
          initialAttachedSketchIds={initialAttachedSketchIds}
          onAttachedSketchIdsChange={onAttachedSketchIdsChange}
          onFocusItems={onFocusItems}
          onSketchOver={onSketchOver}
          onClose={onClose}
        />
      ) : (
        <>
          {/* Section regeneration bar (when a root-level section is selected in Engine mode) */}
          {!isAgentMode && selectedSection && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--accent-subtle)] px-2.5 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] text-[var(--accent-text)]">
                <RefreshCw size={11} strokeWidth={1.6} className="shrink-0" />
                <span className="truncate">Section · {selectedSection.name}</span>
              </div>
              <div className="flex items-center gap-1">
                {SECTION_REGEN_MODES.map((mode) => (
                  <button
                    key={mode.label}
                    type="button"
                    disabled={isGenerating}
                    onClick={() => {
                      dispatch({ type: "SET_PROMPT", value: mode.prompt });
                      textareaRef.current?.focus();
                    }}
                    className="h-5 cursor-pointer rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Main Prompt Input + Bottom Micro-Strip */}
          <div className="shrink-0 p-2.5">
            <div className="flex items-end gap-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2 transition-colors focus-within:border-[var(--accent)]">
              {promptTextarea}
              {isAgentMode ? (
                agentPrimaryAction
              ) : (
                <RunButtonWithHint
                  onClick={() => {
                    void handleGenerate();
                  }}
                  disabled={isGenerating || !prompt.value.trim()}
                  isGenerating={isGenerating}
                />
              )}
            </div>

            <div className="mt-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {quickChips}
                {isAgentMode && resolvedTargetName && (
                  <span className="inline-flex max-w-[160px] items-center truncate rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    Target · {resolvedTargetName}
                  </span>
                )}
                {unresolvedComments.length > 0 && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-text)]"
                    title="Unresolved canvas comments are included in the Direction prompt"
                  >
                    {unresolvedComments.length} comment{unresolvedComments.length === 1 ? "" : "s"}
                  </span>
                )}
              </div>

              {!isAgentMode && (
                <button
                  type="button"
                  aria-expanded={intentOpen}
                  onClick={() => setIntentOpen((prev) => !prev)}
                  className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                >
                  {intentCard?.question && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                  )}
                  <span>{tasteProfile ? "Taste" : "Options"}</span>
                  <ChevronDown
                    size={12}
                    strokeWidth={1.6}
                    aria-hidden="true"
                    className={`transition-transform ${intentOpen ? "rotate-180" : ""}`}
                  />
                </button>
              )}
            </div>

            {queueFeedback}

            {error && !isAgentMode && (
              <div className="mt-1.5 text-[11px] text-[var(--destructive)]">{error}</div>
            )}

            {isGenerating && !isAgentMode && (
              <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                <span className="truncate">
                  {agentSteps[agentSteps.length - 1]?.replace(/\.\.\.$/, "\u2026") || getGenerationStageLabel(getGenerationStage(agentSteps))}
                </span>
              </div>
            )}
          </div>

          {agentQueuePanel}
        </>
      )}

      {/* Collapsible Taste / Options Drawer (Engine mode) */}
      {!isBrainstormView && !isAgentMode && intentOpen && (
        <div
          className={
            compactFloating
              ? "max-h-[340px] overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--sidebar-bg)]"
              : "min-h-0 flex-1 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--sidebar-bg)]"
          }
        >
          {hasTasteOrRefs ? (
            <>
              <IntentSliders
                tasteProfile={tasteProfile}
                appOutput={appOutput}
                baselineKey={sliderBaselineKey}
                disabled={isGenerating}
                onChange={handleSliderChange}
                onRestyle={items.some((item) => item.kind === "artboard") ? handleRestyle : undefined}
              />
              {intentCard && (
                <IntentCard model={intentCard} disabled={isGenerating} onAnswer={handleBriefAnswer} />
              )}
              {convexProjectId && <TasteMemoryPanel convexProjectId={convexProjectId} />}

              <div className="border-t border-[var(--border-subtle)]">
                <TasteCard
                  tasteProfile={tasteProfile}
                  fidelityMode={fidelityMode}
                  onFidelityChange={handleFidelityChange}
                  onRefresh={handleRefreshTaste}
                  isRefreshing={isRefreshingTaste}
                  refreshError={refreshError}
                  hasReferences={usableRefCount > 0}
                  hideFidelity={compactFloating}
                />
              </div>

              {referenceItems.length > 0 && (
                <div className="border-t border-[var(--border-subtle)]">
                  <ReferenceRail references={referenceItems} />
                </div>
              )}
            </>
          ) : (
            <>
              {intentCard && (
                <IntentCard model={intentCard} disabled={isGenerating} onAnswer={handleBriefAnswer} />
              )}
              {convexProjectId && <TasteMemoryPanel convexProjectId={convexProjectId} />}
              <p className="px-3 py-2.5 text-[11px] leading-snug text-[var(--text-muted)]">
                Drop reference images onto the canvas to extract taste and tune sliders.
              </p>
            </>
          )}

          {/* Output site type */}
          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-2.5 py-2">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
              Site type
            </span>
            <select
              aria-label="Site type"
              value={prompt.siteType}
              onChange={(e) => dispatch({ type: "SET_SITE_TYPE", siteType: e.target.value as SiteType })}
              className="h-[22px] cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[10px] text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
            >
              {SITE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>

          {/* Prompt history */}
          {prompt.history.length > 0 && (
            <div className="border-t border-[var(--border-subtle)] p-2">
              <div className="mb-1 px-1 font-mono text-[9.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Recent runs
              </div>
              <div className="space-y-0.5">
                {prompt.history.map((run) => {
                  const canRestore = canRestorePromptRun(
                    run,
                    sessionRunSnapshots[sessionSnapshotKey(run.id)],
                  );
                  return (
                    <div
                      key={run.id}
                      className="rounded-[4px] px-2 py-1.5 transition-colors hover:bg-[var(--inspector-control-bg)]"
                    >
                      <div className="truncate text-[11.5px] text-[var(--text-primary)]">
                        &ldquo;{run.label}&rdquo;
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[9.5px] tabular-nums text-[var(--text-muted)]">
                          {run.referenceItemIds.length} ref{run.referenceItemIds.length !== 1 ? "s" : ""} · {relativeTime(run.createdAt)}
                        </span>
                        {canRestore ? (
                          <button
                            type="button"
                            onClick={() => handleRestore(run)}
                            className="cursor-pointer text-[10.5px] font-medium text-[var(--accent-text)] hover:underline"
                          >
                            Restore
                          </button>
                        ) : run.prompt ? (
                          <button
                            type="button"
                            onClick={() => dispatch({ type: "SET_PROMPT", value: run.prompt })}
                            className="cursor-pointer text-[10.5px] font-medium text-[var(--accent-text)] hover:underline"
                          >
                            Reuse
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                <div ref={historyEndRef} />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
