import {
  sanitizeAgentDirections,
} from "./agent-direction";
import { sanitizeDesignVariableStore } from "./design-variables";
import { enforceCanvasSketchByteBudget } from "./sketch-path";
import type { UnifiedCanvasState } from "./unified-canvas-state";

export const CANVAS_V3_SYNC_PREFIX = "studio-os:canvas-v3-sync:";

export type CanvasSyncMetadata = {
  revision: number;
  savedAt: number;
  source: "local" | "remote";
  /** Persist hash of the canvas body stored in localStorage alongside this metadata. */
  contentHash?: string;
};

/**
 * Cache / offline-draft metadata. `revision` is copied from Convex after a
 * successful remote save; this helper must not increment it. A newer local
 * `savedAt` (`source: "local"`) at the *same* revision is how signed-in
 * reconcile detects an unsynced draft. A different remote revision always
 * wins — see `decideSignedInCanvasSource` in canvas-convex-sync.ts.
 */
export function loadCanvasSyncMetadata(projectId: string): CanvasSyncMetadata | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CanvasSyncMetadata>;
    if (
      typeof parsed.revision !== "number" ||
      typeof parsed.savedAt !== "number" ||
      (parsed.source !== "local" && parsed.source !== "remote")
    ) {
      return null;
    }
    const meta: CanvasSyncMetadata = {
      revision: parsed.revision,
      savedAt: parsed.savedAt,
      source: parsed.source,
    };
    if (typeof parsed.contentHash === "string" && parsed.contentHash.length > 0) {
      meta.contentHash = parsed.contentHash;
    }
    return meta;
  } catch {
    return null;
  }
}

export function saveCanvasSyncMetadata(projectId: string, meta: CanvasSyncMetadata): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`, JSON.stringify(meta));
    return true;
  } catch {
    // Non-critical metadata write failure.
    return false;
  }
}

export function clearCanvasSyncMetadata(projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`);
  } catch {
    // Non-critical metadata cleanup failure.
  }
}

export function touchLocalCanvasSyncMetadata(projectId: string, contentHash?: string): void {
  const existing = loadCanvasSyncMetadata(projectId);
  saveCanvasSyncMetadata(projectId, {
    revision: existing?.revision ?? 0,
    savedAt: Math.max(Date.now(), existing?.savedAt ?? 0),
    source: "local",
    ...(contentHash ? { contentHash } : {}),
  });
}

/**
 * Strip transient / oversized fields before persisting to localStorage or Convex.
 * Shared serializer used by `prepareCanvasDocumentSave` (UI + agent writes).
 */
export function stripCanvasForPersistence(state: UnifiedCanvasState): UnifiedCanvasState {
  const strippedItems = enforceCanvasSketchByteBudget(
    state.items.map((item) => {
      if (item.kind === "artboard" && item.compiledCode) {
        return { ...item, compiledCode: null };
      }
      return item;
    }),
  );

  const persistedDirections = sanitizeAgentDirections(state.agentDirections);
  const persistedVariables = sanitizeDesignVariableStore(state.variables);
  const {
    agentDirections: _ignoredDirections,
    variables: _ignoredVariables,
    activeInteractionState: _ignoredInteractionState,
    ...rest
  } = state;

  return {
    ...rest,
    items: strippedItems,
    ...(persistedDirections ? { agentDirections: persistedDirections } : {}),
    ...(persistedVariables ? { variables: persistedVariables } : {}),
    prompt: {
      ...state.prompt,
      isGenerating: false,
      agentSteps: [],
      generationResult: null,
      liveSections: undefined,
    },
    aiPreview: null,
    masterEditSession: null,
    variantPreview: null,
    generatedTreeSnapshot: undefined,
    pendingTasteEdits: undefined,
    designSignals: undefined,
  };
}
