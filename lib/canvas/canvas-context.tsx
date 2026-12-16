"use client";

/**
 * V3 Canvas Context — React provider that wires the canvas reducer to
 * persistence, keyboard shortcuts, and the component tree.
 *
 * Signed-in + Convex project id: the `canvasDocuments` row is source of truth.
 * UI saves go through `prepareCanvasDocumentSave` → `api.projects.saveCanvas`
 * (same `persistCanvasState` / revision bump as agent writes). Convex writes
 * are dirty-fingerprint only with an 8s trailing debounce; remote APPLY does
 * not echo a save. localStorage is cache/offline draft only — see
 * `decideSignedInCanvasSource`. Agent presence: reactive `loadCanvas`
 * authorship (`lastWriter` / `lastAgentAt`); human undo cannot persist over
 * a newer remote revision.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  canvasReducer,
  createInitialReducerState,
  canUndoState,
  canRedoState,
  type CanvasAction,
  type CanvasReducerState,
} from "./canvas-reducer";
import type { UnifiedCanvasState } from "./unified-canvas-state";
import {
  loadUnifiedCanvas,
  saveUnifiedCanvas,
  createEmptyCanvas,
} from "./unified-canvas-state";
import { hydrateSampleProjectCanvas } from "./sample-project";
import { hydrateStarterCanvas } from "./starter-canvas";
import { migrateToSingleArtboard } from "./migrate-responsive";
import {
  type CanvasSyncMetadata,
  isConvexCanvasSyncConfigured,
  loadCanvasSyncMetadata,
  normalizeRemoteCanvasState,
  reconcileCanvasSources,
  saveCanvasSyncMetadata,
  shouldPromptExternalReload,
} from "./canvas-convex-sync";
import { prepareCanvasDocumentSave } from "./canvas-document";
import {
  CONVEX_SAVE_DEBOUNCE_MS,
  CONVEX_RETRY_DELAYS_MS,
  sameCanvasPersistInputs,
  LOCAL_CANVAS_SAVE_DEBOUNCE_MS,
  decideConvexSaveAfterStateChange,
  hashCanvasPersistState,
} from "./canvas-save-policy";
import { useConvexProjectId } from "./use-convex-project-id";
import { ExternalCanvasUpdateToast } from "@/app/canvas-v1/components/ExternalCanvasUpdateToast";
import { AgentCanvasPresence } from "@/app/canvas-v1/components/AgentCanvasPresence";
import {
  authorshipFromCanvasDocument,
  externalUpdateToastCopy,
  formatAgentPresence,
  shouldBlockLocalPersistForNewerRemote,
} from "./agent-presence";

// ─── Context ─────────────────────────────────────────────────────────────────

type CanvasContextValue = {
  state: UnifiedCanvasState;
  dispatch: React.Dispatch<CanvasAction>;
  canUndo: boolean;
  canRedo: boolean;
};

export const CanvasContext = createContext<CanvasContextValue | null>(null);

// ─── Provider ────────────────────────────────────────────────────────────────

type CanvasProviderProps = { projectId: string; children: React.ReactNode };
type Snapshot = { state: UnifiedCanvasState; hash: string };

export function CanvasProvider(props: CanvasProviderProps) {
  // History, revision counters and outstanding requests belong to one project.
  return <ProjectCanvasProvider key={props.projectId} {...props} />;
}

function ProjectCanvasProvider({ projectId, children }: CanvasProviderProps) {
  const [reducerState, dispatch] = useReducer(
    canvasReducer,
    createEmptyCanvas(),
    createInitialReducerState,
  );
  const [hydrated, setHydrated] = useState(false);
  const [externalUpdateVisible, setExternalUpdateVisible] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const mountedRef = useRef(false);
  const latestRef = useRef<Snapshot | null>(null);
  const cachedMetaRef = useRef<CanvasSyncMetadata | null>(null);
  const cachedStateRef = useRef<UnifiedCanvasState | null>(null);
  const convexTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Snapshot | null>(null);
  const pendingRef = useRef<Snapshot | null>(null);
  const retryCountRef = useRef(0);
  const convexWriteBlockedRef = useRef(false);
  const hasInitialReconciledRef = useRef(false);
  const appliedRemoteRevisionRef = useRef<number | null>(null);
  const remoteRevisionRef = useRef<number | null>(null);
  const lastSavedHashRef = useRef<string | null>(null);
  const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
  const [presencePreview, setPresencePreview] = useState<"chip" | "toast" | null>(null);

  const currentUser = useQuery(api.users.current, isConvexCanvasSyncConfigured() ? {} : "skip");
  const convexSyncEnabled = isConvexCanvasSyncConfigured() && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(projectId, convexSyncEnabled);
  const remoteDoc = useQuery(
    api.projects.loadCanvas,
    convexSyncEnabled && convexProjectId ? { projectId: convexProjectId } : "skip"
  );
  const saveCanvasMutation = useMutation(api.projects.saveCanvas);

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const value = new URLSearchParams(window.location.search).get("agentPresence");
    if (value === "1") setPresencePreview("chip");
    else if (value === "conflict") setPresencePreview("toast");
  }, []);

  useEffect(() => {
    cachedMetaRef.current = loadCanvasSyncMetadata(projectId);
    let loaded = loadUnifiedCanvas(projectId);
    loaded = migrateToSingleArtboard(loaded, projectId);
    loaded = hydrateSampleProjectCanvas(projectId, loaded);
    loaded = hydrateStarterCanvas(projectId, loaded);
    dispatch({ type: "LOAD_STATE", state: loaded });
    setHydrated(true);
  }, [projectId]);

  const cancelConvexTimer = useCallback(() => {
    if (convexTimerRef.current != null) clearTimeout(convexTimerRef.current);
    convexTimerRef.current = null;
  }, []);

  const cacheLatest = useCallback((meta?: CanvasSyncMetadata) => {
    const latest = latestRef.current;
    if (!latest) return;
    // Another tab can advance the shared cache while this tab has a draft.
    // Never label that draft with a revision we have not actually applied.
    const revision = appliedRemoteRevisionRef.current ?? cachedMetaRef.current?.revision ?? 0;
    const stored = loadCanvasSyncMetadata(projectId);
    if (stored && stored.revision > revision && stored.revision !== cachedMetaRef.current?.revision) return;
    if (cachedStateRef.current !== latest.state || stored?.revision !== cachedMetaRef.current?.revision) {
      if (!saveUnifiedCanvas(projectId, latest.state, { touchSyncMeta: false })) return;
      cachedStateRef.current = latest.state;
    }
    if (!meta && latest.hash === lastSavedHashRef.current) return;
    const next = meta ?? { revision, savedAt: Date.now(), source: "local" };
    saveCanvasSyncMetadata(projectId, next);
    cachedMetaRef.current = next;
  }, [projectId]);

  const blockForConflict = useCallback(() => {
    cancelConvexTimer();
    convexWriteBlockedRef.current = true;
    setExternalUpdateVisible(true);
  }, [cancelConvexTimer]);

  const flushConvexSave = useCallback(async function flush() {
    cancelConvexTimer();
    if (!convexSyncEnabled || !convexProjectId || !hasInitialReconciledRef.current) return;
    if (convexWriteBlockedRef.current || inFlightRef.current) return;

    const sent = pendingRef.current;
    if (!sent) return;
    if (sent.hash === lastSavedHashRef.current) {
      pendingRef.current = null;
      return;
    }
    if (shouldBlockLocalPersistForNewerRemote({
      localAppliedRevision: appliedRemoteRevisionRef.current,
      remoteRevision: remoteRevisionRef.current,
    })) {
      blockForConflict();
      return;
    }

    // Only the dispatched snapshot belongs to this request. A later edit,
    // including an undo back to the old baseline, occupies the pending slot.
    pendingRef.current = null;
    inFlightRef.current = sent;
    try {
      const payload = prepareCanvasDocumentSave(sent.state);
      const result = await saveCanvasMutation({
        projectId: convexProjectId,
        state: payload.state,
        expectedRevision: appliedRemoteRevisionRef.current ?? 0,
        schemaVersion: payload.schemaVersion,
      });
      if (inFlightRef.current !== sent) return; // Reload superseded this request.
      lastSavedHashRef.current = payload.contentHash;
      appliedRemoteRevisionRef.current = result.revision;
      retryCountRef.current = 0;
      const latest = latestRef.current;
      if (latest && mountedRef.current) {
        const dirty = latest.hash !== payload.contentHash;
        // The metadata must describe the cached version even when the local
        // debounce has not yet written an edit made during the request.
        cacheLatest({
          revision: result.revision,
          savedAt: Date.now(),
          source: dirty ? "local" : "remote",
        });
      }
    } catch (error) {
      if (inFlightRef.current !== sent) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("CANVAS_REVISION_CONFLICT")) {
        console.warn("[canvas] Convex revision conflict — remote is source of truth; not overwriting", { projectId });
        blockForConflict();
        return;
      }
      console.warn("[canvas] Convex save failed", { projectId, message });
      // Newer work owns its own debounce. Never install a second retry timer.
      if (!pendingRef.current && mountedRef.current && !convexWriteBlockedRef.current) {
        pendingRef.current = sent;
        const delay = CONVEX_RETRY_DELAYS_MS[retryCountRef.current++];
        if (delay === undefined) {
          setSaveFailed(true);
          return;
        }
        convexTimerRef.current = setTimeout(() => void flush(), delay);
      }
    } finally {
      if (inFlightRef.current === sent) inFlightRef.current = null;
    }

    // If the trailing timer expired while we were saving, drain the queue now.
    if (pendingRef.current && convexTimerRef.current == null) void flush();
  }, [blockForConflict, cacheLatest, cancelConvexTimer, convexProjectId, convexSyncEnabled, projectId, saveCanvasMutation]);

  const flushRef = useRef(flushConvexSave);
  useEffect(() => {
    flushRef.current = flushConvexSave;
  }, [flushConvexSave]);

  const observeSnapshot = useCallback((snapshot: Snapshot, source: "local" | "remote-apply") => {
    const previous = latestRef.current;
    latestRef.current = snapshot;
    if (source === "local" && previous?.hash === snapshot.hash) return;
    if (!previous) lastSavedHashRef.current = snapshot.hash;
    if (!hasInitialReconciledRef.current) return;

    const decision = decideConvexSaveAfterStateChange({
      source,
      persistHash: snapshot.hash,
      lastSavedHash: inFlightRef.current?.hash ?? lastSavedHashRef.current,
    });
    cancelConvexTimer();
    retryCountRef.current = 0;
    setSaveFailed(false);
    if (decision.adoptHash) lastSavedHashRef.current = snapshot.hash;
    pendingRef.current = decision.schedule ? snapshot : null;
    if (decision.schedule && !convexWriteBlockedRef.current) {
      convexTimerRef.current = setTimeout(() => void flushRef.current(), CONVEX_SAVE_DEBOUNCE_MS);
    }
  }, [cancelConvexTimer]);

  // A loaded empty canvas is valid. Only the initial placeholder must be skipped.
  useEffect(() => {
    if (!hydrated) return;
    const state = extractCanvasState(reducerState);
    const previous = latestRef.current;
    const hash = previous && sameCanvasPersistInputs(previous.state, state)
      ? previous.hash
      : hashCanvasPersistState(state);
    observeSnapshot({ state, hash }, "local");

    // Selection and viewport are still cached even if the cloud hash is unchanged.
    const timer = setTimeout(() => cacheLatest(), LOCAL_CANVAS_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [hydrated, reducerState, observeSnapshot, cacheLatest]);

  const applyRemote = useCallback((state: UnifiedCanvasState, revision: number, savedAt: number) => {
    // Cancel pending local work, including any late response to an earlier save.
    inFlightRef.current = null;
    convexWriteBlockedRef.current = false;
    appliedRemoteRevisionRef.current = revision;
    observeSnapshot({ state, hash: hashCanvasPersistState(state) }, "remote-apply");
    dispatch({ type: "APPLY_REMOTE_STATE", state });
    cacheLatest({ revision, savedAt, source: "remote" });
    setExternalUpdateVisible(false);
  }, [cacheLatest, observeSnapshot]);

  useEffect(() => {
    const latest = latestRef.current;
    if (!hydrated || !latest || !convexSyncEnabled || !convexProjectId || remoteDoc === undefined) return;
    if (hasInitialReconciledRef.current) return;

    const result = reconcileCanvasSources({
      localState: latest.state,
      localMeta: cachedMetaRef.current,
      remoteDoc,
    });
    hasInitialReconciledRef.current = true;
    if (result.shouldReplaceLocal) {
      applyRemote(result.state, result.meta.revision, result.meta.savedAt);
      return;
    }

    // The local draft is not an acknowledgement. New documents must compare
    // against no hash, and recovered drafts against the confirmed remote state.
    appliedRemoteRevisionRef.current = remoteDoc?.revision ?? 0;
    if (result.pushLocalToRemote) {
      lastSavedHashRef.current = remoteDoc?.state
        ? hashCanvasPersistState(normalizeRemoteCanvasState(remoteDoc.state))
        : null;
    }
    if (latest.hash !== lastSavedHashRef.current) {
      pendingRef.current = latest;
      void flushConvexSave();
    }
  }, [applyRemote, convexProjectId, convexSyncEnabled, flushConvexSave, hydrated, remoteDoc]);

  // A full browser reload can skip React cleanup. Save the draft synchronously
  // on pagehide so it survives even inside the local debounce window.
  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => cacheLatest();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      mountedRef.current = false;
      cancelConvexTimer();
      cacheLatest();
      if (retryCountRef.current === 0) void flushRef.current();
    };
  }, [cacheLatest, cancelConvexTimer]);

  useEffect(() => {
    const sent = inFlightRef.current;
    // The Convex subscription can deliver our own write before its promise resolves.
    // Keep that echo out of the undo and focus conflict checks as well.
    if (sent && remoteDoc && remoteDoc.revision === (appliedRemoteRevisionRef.current ?? 0) + 1 &&
        (remoteDoc.contentHash ?? hashCanvasPersistState(remoteDoc.state)) === sent.hash) return;
    remoteRevisionRef.current = remoteDoc?.revision ?? null;
    if (!convexSyncEnabled || !remoteDoc || !hasInitialReconciledRef.current) return;
    if (!shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteDoc.revision)) return;
    if (sent || pendingRef.current || latestRef.current?.state.masterEditSession || !remoteDoc.state) {
      blockForConflict();
      return;
    }
    applyRemote(normalizeRemoteCanvasState(remoteDoc.state), remoteDoc.revision, remoteDoc.lastSavedAt || remoteDoc.updatedAt);
  }, [applyRemote, blockForConflict, convexSyncEnabled, remoteDoc, hydrated]);

  useEffect(() => {
    if (!convexSyncEnabled || !convexProjectId) return;
    function onFocus() {
      if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
        setExternalUpdateVisible(true);
      }
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [convexProjectId, convexSyncEnabled]);

  const handleExternalReload = useCallback(() => {
    if (!remoteDoc?.state) {
      setExternalUpdateVisible(false);
      return;
    }
    applyRemote(normalizeRemoteCanvasState(remoteDoc.state), remoteDoc.revision, remoteDoc.lastSavedAt || remoteDoc.updatedAt);
  }, [applyRemote, remoteDoc]);

  const dispatchGuarded = useCallback((action: CanvasAction) => {
    if ((action.type === "UNDO" || action.type === "REDO") && shouldBlockLocalPersistForNewerRemote({
      localAppliedRevision: appliedRemoteRevisionRef.current,
      remoteRevision: remoteRevisionRef.current,
    })) {
      blockForConflict();
      return;
    }
    dispatch(action);
  }, [blockForConflict]);

  const authorship = authorshipFromCanvasDocument(remoteDoc);
  const livePresence = formatAgentPresence(authorship, presenceNowMs);
  const presence =
    presencePreview === "chip" && !livePresence.visible
      ? { visible: true, headline: "Agent updated canvas", meta: "rev 12 · just now" }
      : livePresence;
  const toastMessage = externalUpdateToastCopy(
    authorship.lastWriter ?? (presencePreview === "toast" ? "agent" : null),
  );
  const toastVisible = externalUpdateVisible || presencePreview === "toast";

  useEffect(() => {
    if (!presence.visible) return;
    const id = window.setInterval(() => setPresenceNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [presence.visible, authorship.lastAgentAt]);

  const contextValue: CanvasContextValue = useMemo(
    () => ({
      state: extractCanvasState(reducerState),
      dispatch: dispatchGuarded,
      canUndo: canUndoState(reducerState),
      canRedo: canRedoState(reducerState),
    }),
    [dispatchGuarded, reducerState],
  );

  return (
    <CanvasContext.Provider value={contextValue}>
      {hydrated && children}
      <AgentCanvasPresence
        visible={presence.visible}
        headline={presence.headline}
        meta={presence.meta}
      />
      <ExternalCanvasUpdateToast
        visible={saveFailed && !toastVisible}
        message="Couldn’t sync canvas changes"
        actionLabel="Retry"
        onReload={() => {
          retryCountRef.current = 0;
          setSaveFailed(false);
          void flushConvexSave();
        }}
        onDismiss={() => setSaveFailed(false)}
      />
      <ExternalCanvasUpdateToast
        visible={toastVisible}
        message={toastMessage}
        onReload={() => {
          setPresencePreview((current) => (current === "toast" ? null : current));
          handleExternalReload();
        }}
        onDismiss={() => {
          setPresencePreview((current) => (current === "toast" ? null : current));
          setExternalUpdateVisible(false);
        }}
      />
    </CanvasContext.Provider>
  );
}

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useCanvas(): CanvasContextValue {
  const context = useContext(CanvasContext);
  if (!context) {
    throw new Error("useCanvas must be used within a CanvasProvider");
  }
  return context;
}

// ─── Internal ────────────────────────────────────────────────────────────────

function extractCanvasState(state: CanvasReducerState): UnifiedCanvasState {
  const { history: _, ...canvasState } = state;
  return canvasState;
}
