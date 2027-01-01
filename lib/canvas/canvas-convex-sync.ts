/**
 * Signed-in canvas source of truth lives on the Convex `canvasDocuments`
 * row for the project (one document, one `revision` counter).
 *
 * localStorage (`studio-os:canvas-v3:*` + sync meta) is cache / offline
 * draft only. It must never replace an unverified revision of a Convex
 * document. See `decideSignedInCanvasSource`.
 */
import type { UnifiedCanvasState } from "./unified-canvas-state";
import { createEmptyCanvas } from "./unified-canvas-state";
import { sanitizeAgentDirections } from "./agent-direction";
import { sanitizeDesignVariableStore } from "./design-variables";
import { enforceCanvasSketchByteBudget } from "./sketch-path";
import type { CanvasSyncMetadata } from "./canvas-persistence";
import { hashCanvasPersistState } from "./canvas-content-hash";
import { isConvexConfigured } from "@/lib/convex/is-configured";

export type RemoteCanvasDocument = {
  revision: number;
  state: unknown;
  lastSavedAt: number;
  updatedAt: number;
  lastWriter?: "user" | "agent" | null;
  lastAgentAt?: number | null;
  lastAgentRevision?: number | null;
};

export type ReconcileResult = {
  state: UnifiedCanvasState;
  meta: CanvasSyncMetadata;
  appliedRevision: number | null;
  shouldReplaceLocal: boolean;
  pushLocalToRemote: boolean;
};

export {
  CANVAS_SYNC_METADATA_SLOT_CHARS,
  CANVAS_V3_SYNC_PREFIX,
  clearCanvasSyncMetadata,
  loadCanvasSyncMetadata,
  saveCanvasSyncMetadata,
  stripCanvasForPersistence,
  touchLocalCanvasSyncMetadata,
  type CanvasSyncMetadata,
  type SaveCanvasSyncMetadataOptions,
} from "./canvas-persistence";

export function isValidRemoteCanvasState(value: unknown): value is UnifiedCanvasState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as { schemaVersion?: unknown; items?: unknown };
  return (
    (candidate.schemaVersion === 3 || candidate.schemaVersion === 4) &&
    Array.isArray(candidate.items)
  );
}

export function normalizeRemoteCanvasState(value: unknown): UnifiedCanvasState {
  if (!isValidRemoteCanvasState(value)) {
    return createEmptyCanvas();
  }

  const loadedState = value;
  loadedState.components ??= [];
  const empty = createEmptyCanvas();
  const normalizedDirections = sanitizeAgentDirections(loadedState.agentDirections);
  const normalizedVariables = sanitizeDesignVariableStore(loadedState.variables);
  const normalizedItems = enforceCanvasSketchByteBudget(loadedState.items);
  const {
    agentDirections: _rawDirections,
    variables: _rawVariables,
    ...loadedWithoutDirections
  } = loadedState;

  return {
    ...empty,
    ...loadedWithoutDirections,
    items: normalizedItems,
    schemaVersion: 4,
    activeBreakpoint: loadedState.activeBreakpoint ?? "desktop",
    ...(normalizedDirections ? { agentDirections: normalizedDirections } : {}),
    ...(normalizedVariables ? { variables: normalizedVariables } : {}),
    selection: {
      ...empty.selection,
      ...loadedState.selection,
      selectedNodeIds: loadedState.selection?.selectedNodeIds ?? [],
    },
    prompt: {
      ...empty.prompt,
      ...loadedState.prompt,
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

function parseStateUpdatedAt(state: UnifiedCanvasState): number {
  const parsed = Date.parse(state.updatedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type SignedInCanvasDecision =
  | "seed-local"
  | "adopt-remote"
  | "keep-local-push-unsynced"
  | "keep-local-in-sync";

/**
 * Conflict rule when the user is signed in and the project has a Convex id.
 *
 * 1. No usable remote document → seed Convex from the local cache (first write).
 * 2. No local sync meta, or meta from another Convex project that had the same slug →
 *    adopt remote. Cache cannot prove it is the same revision.
 * 3. A different revision wins unless it exactly confirms this project's
 *    outstanding save and the newer local draft still matches its metadata.
 * 4. Stored body hash mismatch (`localMeta.contentHash !== localStateHash`) →
 *    adopt remote. Sync metadata does not match the cached canvas body.
 * 5. Same revision, `localMeta.source === "local"`, and either the cache proves it is a
 *    draft of this project or local `savedAt` is newer → unsynced draft of the revision we
 *    last pulled; keep local and push with `expectedRevision = that revision`. Proof beats
 *    the timestamps because this device's clock can be behind the server's.
 * 6. Same revision and either `source === "remote"` (already synced with Convex,
 *    even if the client clock is ahead of the server clock) or local is not newer →
 *    already in sync; keep local, do not push.
 *
 * This function is the signed-in rule only. Offline (no Convex auth / no
 * project id) never calls it; localStorage is the working copy until sign-in.
 */
export function decideSignedInCanvasSource({
  localMeta,
  remoteDoc,
  localStateHash,
  cloudId,
}: {
  localMeta: CanvasSyncMetadata | null;
  remoteDoc: RemoteCanvasDocument | null | undefined;
  localStateHash?: string | null;
  /** Convex project `remoteDoc` was read from. */
  cloudId?: string | null;
}): SignedInCanvasDecision {
  if (!remoteDoc || !isValidRemoteCanvasState(remoteDoc.state)) {
    return "seed-local";
  }
  if (localMeta == null) {
    return "adopt-remote";
  }
  if (cloudId && localMeta.cloudId && localMeta.cloudId !== cloudId) {
    return "adopt-remote";
  }
  if (remoteDoc.revision !== localMeta.revision) {
    // The tab closed between submitting a save and receiving its reply.
    // Only that exact next revision can be the base of the later edit.
    if (cloudId && localMeta.cloudId === cloudId && localMeta.source === "local" &&
        localMeta.contentHash && localMeta.contentHash === localStateHash &&
        localMeta.pendingHash && localMeta.pendingHash !== localStateHash &&
        remoteDoc.revision === localMeta.revision + 1 &&
        hashCanvasPersistState(remoteDoc.state) === localMeta.pendingHash) {
      return "keep-local-push-unsynced";
    }
    return "adopt-remote";
  }
  if (
    localMeta.contentHash &&
    localStateHash &&
    localMeta.contentHash !== localStateHash
  ) {
    return "adopt-remote";
  }
  const remoteTimestamp = remoteDoc.lastSavedAt || remoteDoc.updatedAt;
  const provenDraft = Boolean(cloudId && localMeta.cloudId && localMeta.contentHash && localStateHash);
  if (localMeta.source === "local" && (provenDraft || localMeta.savedAt > remoteTimestamp)) {
    return "keep-local-push-unsynced";
  }
  return "keep-local-in-sync";
}

export function reconcileCanvasSources({
  localState,
  localMeta,
  remoteDoc,
  cachedLocalHash,
  cloudId,
}: {
  localState: UnifiedCanvasState;
  localMeta: CanvasSyncMetadata | null;
  remoteDoc: RemoteCanvasDocument | null | undefined;
  /** Persist hash of the baseline localStorage body described by `localMeta`. */
  cachedLocalHash?: string | null;
  cloudId?: string | null;
}): ReconcileResult {
  const now = Date.now();
  const localStateHash =
    cachedLocalHash !== undefined
      ? cachedLocalHash
      : localMeta?.contentHash
        ? hashCanvasPersistState(localState)
        : undefined;
  const decision = decideSignedInCanvasSource({ localMeta, remoteDoc, localStateHash, cloudId });

  if (decision === "seed-local") {
    return {
      state: localState,
      meta: localMeta ?? {
        revision: 0,
        savedAt: parseStateUpdatedAt(localState) || now,
        source: "local",
      },
      appliedRevision: localMeta?.revision ?? null,
      shouldReplaceLocal: false,
      pushLocalToRemote: true,
    };
  }

  const remoteState = normalizeRemoteCanvasState(remoteDoc!.state);
  const remoteTimestamp = remoteDoc!.lastSavedAt || remoteDoc!.updatedAt;

  if (decision === "adopt-remote") {
    return {
      state: remoteState,
      meta: { revision: remoteDoc!.revision, savedAt: remoteTimestamp, source: "remote" },
      appliedRevision: remoteDoc!.revision,
      shouldReplaceLocal: true,
      pushLocalToRemote: false,
    };
  }

  if (decision === "keep-local-push-unsynced") {
    const meta: CanvasSyncMetadata = {
      ...localMeta, revision: remoteDoc!.revision, savedAt: localMeta?.savedAt ?? now, source: "local",
    };
    delete meta.pendingHash;
    return {
      state: localState,
      meta,
      appliedRevision: remoteDoc!.revision,
      shouldReplaceLocal: false,
      pushLocalToRemote: true,
    };
  }

  return {
    state: localState,
    meta: { revision: remoteDoc!.revision, savedAt: remoteTimestamp, source: "remote" },
    appliedRevision: remoteDoc!.revision,
    shouldReplaceLocal: false,
    pushLocalToRemote: false,
  };
}

export function shouldPromptExternalReload(
  appliedRevision: number | null,
  remoteRevision: number | null | undefined
): boolean {
  if (appliedRevision == null || remoteRevision == null) return false;
  return remoteRevision > appliedRevision;
}

export function isConvexCanvasSyncConfigured(): boolean {
  return isConvexConfigured();
}
