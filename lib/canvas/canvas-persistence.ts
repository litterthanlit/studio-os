import {
  sanitizeAgentDirections,
} from "./agent-direction";
import { sanitizeDesignVariableStore } from "./design-variables";
import { enforceCanvasSketchByteBudget } from "./sketch-path";
import type { UnifiedCanvasState } from "./unified-canvas-state";

export const CANVAS_V3_SYNC_PREFIX = "studio-os:canvas-v3-sync:";
const CANVAS_V3_BODY_PREFIX = "studio-os:canvas-v3:";
/**
 * Fixed minimum UTF-16 code-unit slot reserved for serialized sync metadata.
 * Keeping the slot constant-width with trailing JSON whitespace ensures
 * in-place metadata updates (e.g. revision `9 -> 10` or `99 -> 100`,
 * timestamp digit rollover, or adding `contentHash`) consume 0 additional
 * bytes in `localStorage`.
 */
export const CANVAS_SYNC_METADATA_SLOT_CHARS = 256;

export type CanvasSyncMetadata = {
  revision: number;
  savedAt: number;
  source: "local" | "remote";
  /** Persist hash of the canvas body stored in localStorage alongside this metadata. */
  contentHash?: string;
  /** Convex project that `revision` belongs to. A slug can be reused by another project. */
  cloudId?: string;
  /** Content sent against `revision` before a newer local edit. Its reply may be lost on reload. */
  pendingHash?: string;
  /** An anonymous edit is browser-only. Signing in does not authorize an upload. */
  guest?: boolean;
};

export type SaveCanvasSyncMetadataOptions = {
  /**
   * When true, mirror the metadata to `window.sessionStorage` if `localStorage`
   * rejects all write attempts (including compact / eviction fallbacks). Used
   * when preserving a newer unsynced local draft so reload in the same tab
   * still sees the confirmed revision.
   */
  allowSessionFallback?: boolean;
};

function normalizeSyncMetadata(meta: CanvasSyncMetadata): CanvasSyncMetadata {
  const normalized: CanvasSyncMetadata = {
    revision: meta.revision,
    savedAt: meta.savedAt,
    source: meta.source,
  };
  if (typeof meta.contentHash === "string" && meta.contentHash.length > 0) {
    normalized.contentHash = meta.contentHash;
  }
  if (meta.cloudId) normalized.cloudId = meta.cloudId;
  if (meta.pendingHash) normalized.pendingHash = meta.pendingHash;
  if (meta.guest) normalized.guest = true;
  return normalized;
}

function parseCanvasSyncMetadata(raw: string | null): CanvasSyncMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;

    const revision =
      typeof parsed.revision === "number"
        ? parsed.revision
        : typeof parsed.r === "number"
          ? parsed.r
          : null;
    const savedAt =
      typeof parsed.savedAt === "number"
        ? parsed.savedAt
        : typeof parsed.t === "number"
          ? parsed.t
          : null;
    const rawSource = parsed.source ?? (parsed.s === "l" ? "local" : parsed.s === "r" ? "remote" : null);
    if (
      revision === null ||
      savedAt === null ||
      (rawSource !== "local" && rawSource !== "remote")
    ) {
      return null;
    }

    const meta: CanvasSyncMetadata = {
      revision,
      savedAt,
      source: rawSource,
    };
    const rawHash = typeof parsed.contentHash === "string" ? parsed.contentHash : typeof parsed.h === "string" ? parsed.h : "";
    if (rawHash.length > 0) {
      meta.contentHash = rawHash;
    }
    const rawCloudId = parsed.cloudId ?? parsed.c;
    if (typeof rawCloudId === "string" && rawCloudId) meta.cloudId = rawCloudId;
    const pendingHash = parsed.pendingHash ?? parsed.p;
    if (typeof pendingHash === "string" && pendingHash) meta.pendingHash = pendingHash;
    if (parsed.guest === true || parsed.g === true) meta.guest = true;
    return meta;
  } catch {
    return null;
  }
}

function serializeUltraCompactSyncMetadata(meta: CanvasSyncMetadata): string {
  return JSON.stringify({
    r: meta.revision,
    t: meta.savedAt,
    s: meta.source === "local" ? "l" : "r",
    ...(meta.contentHash ? { h: meta.contentHash } : {}),
    ...(meta.cloudId ? { c: meta.cloudId } : {}),
    ...(meta.pendingHash ? { p: meta.pendingHash } : {}),
    ...(meta.guest ? { g: true } : {}),
  });
}

function getSessionStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function clearSessionSyncMetadata(projectId: string): void {
  const session = getSessionStorage();
  if (!session) return;
  try {
    session.removeItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`);
  } catch {
    // Non-critical sessionStorage cleanup failure.
  }
}

function tryWriteLocalSyncMetadata(key: string, meta: CanvasSyncMetadata): boolean {
  const compact = JSON.stringify(meta);
  const padded =
    compact.length < CANVAS_SYNC_METADATA_SLOT_CHARS
      ? compact.padEnd(CANVAS_SYNC_METADATA_SLOT_CHARS, " ")
      : compact;

  try {
    window.localStorage.setItem(key, padded);
    return true;
  } catch {
    // Fall through to compact encodings.
  }

  if (compact !== padded) {
    try {
      window.localStorage.setItem(key, compact);
      return true;
    } catch {
      // Fall through to ultra-compact encoding.
    }
  }

  const ultraCompact = serializeUltraCompactSyncMetadata(meta);
  let existingLen = 0;
  try {
    existingLen = window.localStorage.getItem(key)?.length ?? 0;
  } catch {
    existingLen = 0;
  }
  if (existingLen > ultraCompact.length && existingLen < CANVAS_SYNC_METADATA_SLOT_CHARS) {
    try {
      window.localStorage.setItem(key, ultraCompact.padEnd(existingLen, " "));
      return true;
    } catch {
      // Fall through to unpadded ultra-compact.
    }
  }

  try {
    window.localStorage.setItem(key, ultraCompact);
    return true;
  } catch {
    return false;
  }
}

function evictNonEssentialLocalKeys(projectId: string): boolean {
  const evictableKeys = [
    `studio-os:references:${projectId}`,
    `studio-os:canvas-session:${projectId}`,
    `studio-os:compose-workspace:${projectId}`,
    `studio-os:comfort-zoom-v2:${projectId}`,
  ];
  let evictedAny = false;
  for (const candidate of evictableKeys) {
    try {
      if (window.localStorage.getItem(candidate) !== null) {
        window.localStorage.removeItem(candidate);
        evictedAny = true;
      }
    } catch {
      // Ignore individual key eviction errors.
    }
  }
  return evictedAny;
}

/**
 * Cache / offline-draft metadata. `revision` is copied from Convex after a
 * successful remote save; this helper must not increment it. A newer local
 * `savedAt` (`source: "local"`) at the *same* revision is how signed-in
 * reconcile detects an unsynced draft. A different remote revision always
 * wins — see `decideSignedInCanvasSource` in canvas-convex-sync.ts.
 */
export function loadCanvasSyncMetadata(projectId: string): CanvasSyncMetadata | null {
  if (typeof window === "undefined") return null;
  const key = `${CANVAS_V3_SYNC_PREFIX}${projectId}`;

  let localMeta: CanvasSyncMetadata | null = null;
  let hasLocalCanvasBody = false;
  try {
    localMeta = parseCanvasSyncMetadata(window.localStorage.getItem(key));
    const body = window.localStorage.getItem(`${CANVAS_V3_BODY_PREFIX}${projectId}`);
    hasLocalCanvasBody = body !== null;
    if (!localMeta?.guest && body?.includes('"browserGuest"')) {
      try {
        if (JSON.parse(body)?.browserGuest === true) {
          localMeta = { revision: 0, savedAt: 0, source: "local", guest: true };
        }
      } catch { /* A damaged body cannot revoke a valid project binding. */ }
    }
  } catch {
    localMeta = null;
  }

  let sessionMeta: CanvasSyncMetadata | null = null;
  const session = getSessionStorage();
  if (session) {
    try {
      sessionMeta = parseCanvasSyncMetadata(session.getItem(key));
    } catch {
      sessionMeta = null;
    }
  }

  if (sessionMeta && !localMeta && !hasLocalCanvasBody) {
    // localStorage cache was cleared externally (e.g. project delete or storage reset);
    // drop the orphaned session fallback so it cannot resurrect stale metadata.
    clearSessionSyncMetadata(projectId);
    return null;
  }

  if (localMeta && sessionMeta) {
    // The fallback belongs to this tab. The shared body may now belong
    // to a different project or a guest, regardless of revision order.
    if (sessionMeta.cloudId !== localMeta.cloudId || !!sessionMeta.guest !== !!localMeta.guest) {
      clearSessionSyncMetadata(projectId);
      return localMeta;
    }
    if (
      sessionMeta.revision > localMeta.revision ||
      (sessionMeta.revision === localMeta.revision && sessionMeta.savedAt >= localMeta.savedAt)
    ) {
      return sessionMeta;
    }
    return localMeta;
  }

  return sessionMeta ?? localMeta;
}

// Keep the guest flag on the body when the separate shared marker doesn't
// fit. Omit a transient null reset on load so an existing full store need
// not grow. The browser reader removes the flag before returning the state.
export function serializeGuestCanvas(state: UnifiedCanvasState) {
  return JSON.stringify({ ...state, masterEditSession: state.masterEditSession ?? undefined, browserGuest: true });
}

export function markUnlistedGuestCanvas(projectId: string, contentHash: string): boolean {
  if (tryWriteLocalSyncMetadata(`${CANVAS_V3_SYNC_PREFIX}${projectId}`, {
    revision: 0, savedAt: Date.now(), source: "local", contentHash, guest: true,
  })) return true;
  const key = `${CANVAS_V3_BODY_PREFIX}${projectId}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return false;
    const marked = serializeGuestCanvas(JSON.parse(raw));
    if (window.localStorage.getItem(key) !== raw) return false;
    window.localStorage.setItem(key, marked);
    return true;
  } catch {
    // Never clear the original. Other tabs also check for blocked storage.
    return false;
  }
}

export function saveCanvasSyncMetadata(
  projectId: string,
  meta: CanvasSyncMetadata,
  options?: SaveCanvasSyncMetadataOptions,
): boolean {
  if (typeof window === "undefined") return false;
  const key = `${CANVAS_V3_SYNC_PREFIX}${projectId}`;
  const normalized = normalizeSyncMetadata(meta);

  if (tryWriteLocalSyncMetadata(key, normalized)) {
    clearSessionSyncMetadata(projectId);
    return true;
  }

  // These keys can be the only original input to a guest migration.
  // Never trade them for space to record ownership of the new copy.
  if (!normalized.guest && evictNonEssentialLocalKeys(projectId) && tryWriteLocalSyncMetadata(key, normalized)) {
    clearSessionSyncMetadata(projectId);
    return true;
  }

  if (options?.allowSessionFallback) {
    const session = getSessionStorage();
    if (session) {
      try {
        session.setItem(key, JSON.stringify(normalized));
        return true;
      } catch {
        // Non-critical sessionStorage fallback failure.
      }
    }
  }

  return false;
}

export function clearCanvasSyncMetadata(projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`);
  } catch {
    // Non-critical metadata cleanup failure.
  }
  clearSessionSyncMetadata(projectId);
}

/** The cloud save a local draft was made from. */
export type CanvasDraftBase = Pick<CanvasSyncMetadata, "revision" | "cloudId" | "pendingHash" | "guest">;

/** A new tab has no access to the metadata fallback in sessionStorage. */
export function hasSharedCanvasDraft(projectId: string, base: CanvasDraftBase, contentHash: string): boolean {
  try {
    const shared = parseCanvasSyncMetadata(window.localStorage.getItem(`${CANVAS_V3_SYNC_PREFIX}${projectId}`));
    return shared?.source === "local" && !shared.guest && shared.cloudId === base.cloudId &&
      shared.revision === base.revision && shared.contentHash === contentHash &&
      (shared.pendingHash ?? contentHash) === (base.pendingHash ?? contentHash);
  } catch {
    return false;
  }
}

export function touchLocalCanvasSyncMetadata(
  projectId: string,
  contentHash?: string,
  base?: CanvasDraftBase,
): void {
  const existing = loadCanvasSyncMetadata(projectId);
  const { revision, cloudId } = base ?? existing ?? { revision: 0 };
  saveCanvasSyncMetadata(
    projectId,
    {
      revision,
      // Later than the last cloud save even when this device's clock is behind the server's.
      savedAt: Math.max(Date.now(), (existing?.savedAt ?? 0) + 1),
      source: "local",
      ...(contentHash ? { contentHash } : {}),
      ...(cloudId ? { cloudId } : {}),
      ...(base?.pendingHash && base.pendingHash !== contentHash ? { pendingHash: base.pendingHash } : {}),
      ...((base ?? existing)?.guest ? { guest: true } : {}),
    },
    { allowSessionFallback: true },
  );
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
