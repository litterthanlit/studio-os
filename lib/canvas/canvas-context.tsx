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
import type { Id } from "@/convex/_generated/dataModel";
import { getProjectById } from "@/lib/project-store";
import { canReplaceCanvasCache, type CanvasSyncMetadata } from "./canvas-persistence";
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
  isConvexCanvasSyncConfigured,
  loadCanvasSyncMetadata,
  normalizeRemoteCanvasState,
  reconcileCanvasSources,
  saveCanvasSyncMetadata,
  shouldPromptExternalReload,
} from "./canvas-convex-sync";
import { LOCAL_CANVAS_SAVE_DEBOUNCE_MS } from "./canvas-save-policy";
import { CanvasSaveQueue, samePersistInputs } from "./canvas-save-queue";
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

function LoadingCanvas() {
  return (
    <div role="status" className="grid h-full w-full place-items-center text-sm text-text-muted">
      Loading canvas…
    </div>
  );
}

export function CanvasProvider(props: CanvasProviderProps) {
  const configured = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const convexProjectId = useConvexProjectId(props.projectId, configured && Boolean(currentUser));
  if ((configured && currentUser === undefined) || convexProjectId === undefined) return <LoadingCanvas />;

  // History, local timers and outstanding writes belong to one project and owner.
  return (
    <ProjectCanvasProvider
      key={convexProjectId ?? props.projectId}
      {...props}
      convexProjectId={convexProjectId}
    />
  );
}

function ProjectCanvasProvider({
  projectId, children, convexProjectId,
}: CanvasProviderProps & { convexProjectId: Id<"projects"> | null }) {
  const [placeholder] = useState(() => createInitialReducerState(createEmptyCanvas()));
  const [reducerState, dispatch] = useReducer(canvasReducer, placeholder);
  const state = useMemo(() => extractCanvasState(reducerState), [reducerState]);
  // An empty document is a valid edit, including deletion of the last item.
  const hydrated = reducerState !== placeholder;
  const cachedRef = useRef<UnifiedCanvasState | null>(null);
  const latestRef = useRef<UnifiedCanvasState | null>(null);
  const queueRef = useRef<CanvasSaveQueue | null>(null);
  const metaRef = useRef<CanvasSyncMetadata | null>(null);
  const ownsCacheRef = useRef(true);
  const editedBeforeSyncRef = useRef(false);
  const [externalUpdateVisible, setExternalUpdateVisible] = useState(false);
  const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
  const [presencePreview, setPresencePreview] = useState<"chip" | "toast" | null>(() => {
    if (process.env.NODE_ENV === "production" || typeof window === "undefined") return null;
    const value = new URLSearchParams(window.location.search).get("agentPresence");
    return value === "1" ? "chip" : value === "conflict" ? "toast" : null;
  });

  const remoteDoc = useQuery(
    api.projects.loadCanvas,
    convexProjectId ? { projectId: convexProjectId } : "skip"
  );
  const saveCanvasMutation = useMutation(api.projects.saveCanvas);

  useEffect(() => {
    const meta = loadCanvasSyncMetadata(projectId);
    // Older drafts recorded the cloud ID only on the project card.
    let cachedId = meta?.convexProjectId;
    if (!cachedId) {
      try {
        cachedId = getProjectById(projectId)?.convexProjectId;
      } catch {
        // Storage can be unavailable in private browsing.
      }
    }
    // An unlinked legacy revision cannot prove which account created it.
    // Revision zero is an offline draft that has never been synced.
    ownsCacheRef.current = !isConvexCanvasSyncConfigured() ||
      (cachedId ? cachedId === convexProjectId : !meta?.revision);
    let loaded = createEmptyCanvas();
    if (ownsCacheRef.current) {
      loaded = migrateToSingleArtboard(loadUnifiedCanvas(projectId));
      try {
        loaded = hydrateSampleProjectCanvas(projectId, loaded);
        loaded = hydrateStarterCanvas(projectId, loaded);
      } catch {
        // These helpers persist layout versions even when the cache is read-only.
      }
      metaRef.current = meta;
    }
    cachedRef.current = loaded;
    dispatch({ type: "LOAD_STATE", state: loaded });
  }, [projectId, convexProjectId]);

  const cacheLatest = useCallback((queue = queueRef.current) => {
    const latest = latestRef.current;
    const cached = cachedRef.current;
    if (!latest || !cached || queue?.blocked || !ownsCacheRef.current) return;
    const previous = metaRef.current;
    if (latest === cached && (!queue || previous?.revision === queue.revision)) return;

    const dirty = queue?.dirty ?? !samePersistInputs(cached, latest);
    const meta: CanvasSyncMetadata | null = queue || dirty ? {
      convexProjectId: convexProjectId ?? previous?.convexProjectId,
      revision: queue?.revision ?? previous?.revision ?? 0,
      savedAt: Date.now(),
      source: dirty ? "local" : "remote",
    } : previous;
    cachedRef.current = latest;
    metaRef.current = meta;
    // Never pair this tab's canvas with a newer revision read from another tab.
    if (!canReplaceCanvasCache(previous, loadCanvasSyncMetadata(projectId), meta)) return;
    if (saveUnifiedCanvas(projectId, latest, { touchSyncMeta: false }) && meta) {
      saveCanvasSyncMetadata(projectId, meta);
    }
  }, [convexProjectId, projectId]);

  // Viewport and selection changes are cached locally, independently of Convex.
  useEffect(() => {
    if (!hydrated) return;
    latestRef.current = state;
    if (!queueRef.current && cachedRef.current && !samePersistInputs(cachedRef.current, state)) {
      editedBeforeSyncRef.current = true;
    }
    queueRef.current?.update(state);
    const timer = setTimeout(cacheLatest, LOCAL_CANVAS_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [cacheLatest, hydrated, state]);

  useEffect(() => {
    const onPageHide = () => {
      cacheLatest();
      void queueRef.current?.flush();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      cacheLatest();
      queueRef.current?.close();
      queueRef.current = null;
    };
  }, [cacheLatest]);

  const replaceLocal = useCallback((next: UnifiedCanvasState) => {
    if (latestRef.current?.masterEditSession) dispatch({ type: "CANCEL_MASTER_EDIT" });
    dispatch({ type: "APPLY_REMOTE_STATE", state: next });
    latestRef.current = next;
    cacheLatest();
  }, [cacheLatest]);

  const handleExternalReload = useCallback(() => {
    const queue = queueRef.current;
    if (!remoteDoc?.state || !queue) return;
    const next = normalizeRemoteCanvasState(remoteDoc.state);
    queue.adopt(next, remoteDoc.revision);
    replaceLocal(next);
  }, [remoteDoc, replaceLocal]);

  useEffect(() => {
    if (!hydrated || !convexProjectId || remoteDoc === undefined) return;
    const latest = latestRef.current;
    const cached = cachedRef.current;
    if (!latest || !cached) return;

    const active = queueRef.current;
    if (active) {
      if (!remoteDoc || !shouldPromptExternalReload(active.revision, remoteDoc.revision)) return;
      if (active.isAcknowledgement(remoteDoc)) return;
      if (active.blocked || active.pending || latest.masterEditSession || !remoteDoc.state) {
        active.block();
      } else {
        handleExternalReload();
      }
      return;
    }

    const result = reconcileCanvasSources({
      localState: cached,
      localMeta: metaRef.current,
      remoteDoc,
    });
    const queue = new CanvasSaveQueue(result, remoteDoc, {
      save: (payload, expectedRevision) => saveCanvasMutation({
        projectId: convexProjectId,
        state: payload.state,
        schemaVersion: payload.schemaVersion,
        expectedRevision,
      }),
      onSaved: () => cacheLatest(queue),
      onConflict: () => {
        // A newer remote is source of truth; not overwriting it on retry or undo.
        if (queueRef.current === queue) setExternalUpdateVisible(true);
      },
    });
    queueRef.current = queue;
    if (result.shouldReplaceLocal) {
      if (editedBeforeSyncRef.current) queue.block();
      else replaceLocal(result.state);
      return;
    }

    // Include edits made while waiting for the first subscription result.
    if (!ownsCacheRef.current && !remoteDoc) queue.adopt(cached, 0);
    queue.update(latest);
    if (result.pushLocalToRemote) void queue.flush();
  }, [
    cacheLatest,
    convexProjectId,
    handleExternalReload,
    hydrated,
    projectId,
    remoteDoc,
    replaceLocal,
    saveCanvasMutation,
  ]);

  const hasRemoteConflict = useCallback(() => {
    const queue = queueRef.current;
    if (queue?.blocked) return true;
    return queue && remoteDoc && !queue.isAcknowledgement(remoteDoc) &&
      shouldBlockLocalPersistForNewerRemote({
        localAppliedRevision: queue.revision,
        remoteRevision: remoteDoc.revision,
      });
  }, [remoteDoc]);

  useEffect(() => {
    if (!convexProjectId) return;
    function onFocus() {
      if (hasRemoteConflict()) setExternalUpdateVisible(true);
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [convexProjectId, hasRemoteConflict]);

  const dispatchGuarded = useCallback((action: CanvasAction) => {
    if ((action.type === "UNDO" || action.type === "REDO") && hasRemoteConflict()) {
      queueRef.current?.block();
    }
    dispatch(action);
  }, [hasRemoteConflict]);

  const authorship = authorshipFromCanvasDocument(remoteDoc);
  const livePresence = formatAgentPresence(authorship, presenceNowMs);
  const presence =
    hydrated && presencePreview === "chip" && !livePresence.visible
      ? { visible: true, headline: "Agent updated canvas", meta: "rev 12 · just now" }
      : livePresence;
  const toastMessage = externalUpdateToastCopy(
    authorship.lastWriter ?? (presencePreview === "toast" ? "agent" : null),
  );
  const toastVisible = externalUpdateVisible || (hydrated && presencePreview === "toast");

  useEffect(() => {
    if (!presence.visible) return;
    const id = window.setInterval(() => setPresenceNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [presence.visible, authorship.lastAgentAt]);

  const contextValue: CanvasContextValue = useMemo(
    () => ({
      state,
      dispatch: dispatchGuarded,
      canUndo: canUndoState(reducerState),
      canRedo: canRedoState(reducerState),
    }),
    [dispatchGuarded, reducerState, state],
  );

  // An action on the empty placeholder would be discarded by LOAD_STATE.
  if (!hydrated) return <LoadingCanvas />;
  return (
    <CanvasContext.Provider value={contextValue}>
      {children}
      <AgentCanvasPresence
        visible={presence.visible}
        headline={presence.headline}
        meta={presence.meta}
      />
      <ExternalCanvasUpdateToast
        visible={toastVisible}
        message={toastMessage}
        onReload={() => {
          setPresencePreview((current) => (current === "toast" ? null : current));
          setExternalUpdateVisible(false);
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
  const { history, ...canvasState } = state;
  void history;
  return canvasState;
}
