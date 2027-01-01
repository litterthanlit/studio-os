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
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { useMutation, useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { projectRemoved, watchProjectRemoval } from "@/lib/project-deletion";
import {
  getProjectById, hasLegacyCanvasInput, hasNoCanvasData, localProjectRemovalCheck, protectNewCanvas,
  SESSION_CLEARED_KEY, subscribeToProjects,
} from "@/lib/project-store";
import { encodeStoredCanvasState, withDecodedCanvasState } from "@/lib/canvas/canvas-state-codec";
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
  clearLocalCanvasCache,
  createEmptyCanvas,
  getSavedUnifiedCanvasHash,
  loadSavedUnifiedCanvas,
  loadUnifiedCanvas,
  saveUnifiedCanvas,
  syncLocalCanvasCache,
} from "./unified-canvas-state";
import { resolvePickedBrainstormOption, sanitizeAgentDirections } from "./agent-direction";
import { FailedEmbedPicksContext } from "@/lib/embed/embed-bridge-context";
import type { EmbedOptionPick, SavedEmbedOptionPick } from "@/lib/embed/embed-bridge";
import { sanitizeDesignVariableStore } from "./design-variables";
import { hydrateSampleProjectCanvas } from "./sample-project";
import { hydrateStarterCanvas } from "./starter-canvas";
import { migrateToSingleArtboard } from "./migrate-responsive";
import {
  isConvexCanvasSyncConfigured,
  isValidRemoteCanvasState,
  loadCanvasSyncMetadata,
  reconcileCanvasSources,
  saveCanvasSyncMetadata,
  shouldPromptExternalReload,
  stripCanvasForPersistence,
  type CanvasSyncMetadata,
  type RemoteCanvasDocument,
} from "./canvas-convex-sync";
import { prepareCanvasDocumentSave } from "./canvas-document";
import { hasSharedCanvasDraft, markUnlistedGuestCanvas } from "./canvas-persistence";
import {
  conflictBackupEntry,
  createGestureHold,
  decideRemoteApply,
  describeMergeConflicts,
  initialSyncDecision,
  keepLocalViewState,
  mergeCanvasStates,
  nextConflictBackupValue,
  syncedBaseFromRemote,
  type CanvasMergeConflict,
  type GestureHold,
} from "./canvas-merge";
import {
  CONVEX_SAVE_DEBOUNCE_MS,
  LOCAL_CANVAS_SAVE_DEBOUNCE_MS,
  decideConvexSaveAfterStateChange,
  hashCanvasPersistState,
} from "./canvas-save-policy";
import { useConvexProjectIdStatus } from "./use-convex-project-id";
import { CanvasStoreProvider } from "./canvas-store";
import { ExternalCanvasUpdateToast } from "@/app/canvas-v1/components/ExternalCanvasUpdateToast";
import { AgentCanvasPresence } from "@/app/canvas-v1/components/AgentCanvasPresence";
import {
  authorshipFromCanvasDocument,
  externalUpdateToastCopy,
  formatAgentPresence,
  shouldBlockLocalPersistForNewerRemote,
} from "./agent-presence";

// ─── Context ─────────────────────────────────────────────────────────────────

export type AgentPresenceSelection = {
  projectId: string;
  actor: "agent";
  actorLabel?: string;
  activeItemId?: string;
  selectedNodeId?: string;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
  updatedAt: number;
  expiresAt: number;
};

const DESIGNER_SELECTION_DEBOUNCE_MS = 250;

type PendingEmbedPick = {
  pick: EmbedOptionPick;
  confirmationId: string;
  onSaved: (saved: SavedEmbedOptionPick) => void;
};

// Match both the round and this click's user message. A previous in-flight B must
// never acknowledge a later B, even when the builder switches B → A → B.
function confirmedOption(state: UnifiedCanvasState, { pick, confirmationId }: PendingEmbedPick) {
  const dir = state.agentDirections?.find((d) => d.id === pick.directionId);
  if (
    dir?.status !== "picked" ||
    dir.pickedOptionId !== pick.optionId ||
    dir.pickedOptionMessageId !== pick.pickedOptionMessageId ||
    !dir.messages?.some((m) => m.role === "user" && m.id === confirmationId)
  ) return null;
  return resolvePickedBrainstormOption(dir)?.option ?? null;
}

type CanvasContextValue = {
  /** Flush pending edits. False when leaving would discard the only copy of a draft. */
  flushLocalDraft?: () => boolean;
  queueEmbedPick?: (pick: EmbedOptionPick, onSaved: PendingEmbedPick["onSaved"]) => string | undefined;
  state: UnifiedCanvasState;
  dispatch: React.Dispatch<CanvasAction>;
  canUndo: boolean;
  canRedo: boolean;
  agentPresence: AgentPresenceSelection | null;
  isHydrated?: boolean;
  initialReconcileDone?: boolean;
  /** The saved canvas is on screen, so an empty one really is empty. */
  savedCanvasLoaded?: boolean;
  /** This account has no project for the saved link. Do not mount editing tools. */
  projectUnavailable?: boolean;
  /** Set while the builder waits for a saved canvas they cannot see yet, or when reading it failed. */
  savedCanvasWait?: SavedCanvasWait | null;
};

export type SavedCanvasWait = { failed: boolean; retry: () => void };

const NO_QUERIES = {};

export const CanvasContext = createContext<CanvasContextValue | null>(null);

export type MemoizedPersistInputs = Pick<
  UnifiedCanvasState,
  | "schemaVersion"
  | "items"
  | "components"
  | "exportArtifact"
  | "activeBreakpoint"
  | "agentDirections"
  | "variables"
> & {
  prompt: Pick<UnifiedCanvasState["prompt"], "value" | "siteType" | "history">;
};

/**
 * Extract only the persisted canvas slices that feed `hashCanvasPersistState`
 * (U-01: never depends on viewport, selection, liveSections, or history).
 */
export function computeMemoizedPersistInputs(
  state: MemoizedPersistInputs,
): MemoizedPersistInputs {
  const variables = sanitizeDesignVariableStore(state.variables);
  return {
    schemaVersion: state.schemaVersion,
    items: state.items,
    components: state.components,
    exportArtifact: state.exportArtifact,
    activeBreakpoint: state.activeBreakpoint,
    agentDirections: sanitizeAgentDirections(state.agentDirections),
    ...(variables ? { variables } : {}),
    prompt: {
      value: state.prompt.value,
      siteType: state.prompt.siteType,
      history: state.prompt.history,
    },
  };
}

const PERMANENT_CANVAS_SAVE_ERROR_RE =
  /\b(PROJECT_FORBIDDEN|FORBIDDEN|PROJECT_NOT_FOUND|UNAUTHENTICATED|UNAUTHORIZED|CANVAS_TOO_LARGE|INVALID_CANVAS_STATE|PAYLOAD_TOO_LARGE)\b/;

const REVISION_CONFLICT_ERROR_RE = /\bCANVAS_REVISION_CONFLICT\b/;

export const CANVAS_SAVE_MAX_RETRIES = 5;
export const CANVAS_SAVE_RETRY_BASE_MS = 1_500;
export const CANVAS_SAVE_RETRY_MAX_MS = 30_000;

function extractCanvasSaveErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return String(error ?? "");
}

/**
 * Extract the structured application error code from a `ConvexError` (`err.data`
 * as `{ code: string }` or plain string), which survives production Convex error
 * message redaction (`"Server Error"`).
 */
export function extractCanvasSaveErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  const data = (error as { data?: unknown }).data;
  if (typeof data === "string") {
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (data && typeof data === "object") {
    const code = (data as { code?: unknown }).code;
    if (typeof code === "string") {
      const trimmed = code.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

export function isCanvasRevisionConflictError(error: unknown): boolean {
  const code = extractCanvasSaveErrorCode(error);
  if (code && (code === "CANVAS_REVISION_CONFLICT" || REVISION_CONFLICT_ERROR_RE.test(code))) {
    return true;
  }
  return REVISION_CONFLICT_ERROR_RE.test(extractCanvasSaveErrorMessage(error));
}

export function isPermanentCanvasSaveError(error: unknown): boolean {
  const code = extractCanvasSaveErrorCode(error);
  if (code && PERMANENT_CANVAS_SAVE_ERROR_RE.test(code)) {
    return true;
  }
  return PERMANENT_CANVAS_SAVE_ERROR_RE.test(extractCanvasSaveErrorMessage(error));
}

/**
 * Bounded exponential backoff delay for transient Convex save failures.
 * Returns `null` once `attempt` exceeds `CANVAS_SAVE_MAX_RETRIES`.
 */
export function computeCanvasSaveRetryDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > CANVAS_SAVE_MAX_RETRIES) {
    return null;
  }
  return Math.min(
    CANVAS_SAVE_RETRY_MAX_MS,
    CANVAS_SAVE_RETRY_BASE_MS * 2 ** (attempt - 1),
  );
}

export type InitialReconcileRebase = {
  baseItems: UnifiedCanvasState["items"];
  remoteItems: UnifiedCanvasState["items"];
  baseComponents: UnifiedCanvasState["components"];
  remoteComponents: UnifiedCanvasState["components"];
  baseVariables: UnifiedCanvasState["variables"];
  remoteVariables: UnifiedCanvasState["variables"];
};

export type InitialReconcileResolution =
  | {
      action: "replace-local";
      nextState: UnifiedCanvasState;
      meta: CanvasSyncMetadata;
      appliedRevision: number | null;
      syncedState: UnifiedCanvasState | null;
      syncedHash: string | null;
      needsSave: boolean;
      conflicts: CanvasMergeConflict[];
      rebase: InitialReconcileRebase | null;
    }
  | {
      action: "push-on-load" | "keep-local-dirty" | "in-sync";
      nextState: UnifiedCanvasState;
      meta: CanvasSyncMetadata;
      appliedRevision: number | null;
      syncedState: UnifiedCanvasState | null;
      syncedHash: string | null;
      needsSave: boolean;
      conflicts: CanvasMergeConflict[];
      rebase: null;
    };

const NON_EDIT_CANVAS_ACTIONS = new Set<CanvasAction["type"]>([
  "LOAD_STATE",
  "APPLY_REMOTE_STATE",
  "SELECT_ITEM",
  "SELECT_NODE",
  "DESELECT_ALL",
  "ESCAPE",
  "TOGGLE_NODE_SELECTION",
  "SET_SELECTED_NODES",
  "CLEAR_MULTI_SELECTION",
  "SET_VIEWPORT",
  "PUSH_HISTORY",
  "DROP_NOOP_HISTORY",
  "TOGGLE_PROMPT_PANEL",
  "SET_SPLIT_RATIO",
  "SET_PROMPT_STATUS",
  "START_AI_PREVIEW",
  "RESTORE_AI_PREVIEW",
  "ENTER_MASTER_EDIT",
  "CANCEL_MASTER_EDIT",
  "SET_GENERATED_SNAPSHOT",
  "SET_PENDING_TASTE_EDITS",
  "RECORD_DESIGN_SIGNAL",
  "CLEAR_DESIGN_SIGNALS",
  "SET_VARIANT_PREVIEW",
  "SET_ACTIVE_VARIANT",
  "SET_INTERACTION_STATE",
]);

/** Returns true only for actions that represent a genuine user edit to persisted canvas state. */
export function isCanvasUserEditAction(action: CanvasAction): boolean {
  return !NON_EDIT_CANVAS_ACTIONS.has(action.type);
}

/**
 * Pure initial reconciliation decision between the live in-memory canvas state
 * (`liveLocalState`, which may include edits made between mount and `remoteDoc`
 * resolving), the baseline localStorage state loaded on mount (`initialLocalState`),
 * local sync metadata, and the resolved Convex document.
 */
export function resolveInitialReconcile(args: {
  liveLocalState: UnifiedCanvasState;
  initialLocalState: UnifiedCanvasState;
  localMeta: CanvasSyncMetadata | null;
  remoteDoc: RemoteCanvasDocument | null;
  hasPreReconcileUserEdit?: boolean;
  cloudId?: string | null;
}): InitialReconcileResolution {
  const {
    liveLocalState,
    initialLocalState,
    localMeta,
    remoteDoc,
    hasPreReconcileUserEdit,
    cloudId,
  } = args;
  const liveLocalHash = hashCanvasPersistState(liveLocalState);
  const initialLocalHash = hashCanvasPersistState(initialLocalState);
  const result = reconcileCanvasSources({
    localState: liveLocalState,
    localMeta,
    remoteDoc,
    cachedLocalHash: initialLocalHash,
    cloudId,
  });
  const initial = initialSyncDecision({ remoteDoc, reconcile: result });
  const synced = syncedBaseFromRemote(remoteDoc);
  const hasPreReconcileEdits =
    hasPreReconcileUserEdit !== undefined
      ? hasPreReconcileUserEdit && liveLocalHash !== initialLocalHash
      : liveLocalHash !== initialLocalHash;

  if (result.shouldReplaceLocal) {
    const remoteState = result.state;
    if (hasPreReconcileEdits) {
      const merged = mergeCanvasStates({
        base: initialLocalState,
        local: liveLocalState,
        remote: remoteState,
      });
      const nextState = keepLocalViewState(merged.state, liveLocalState);
      const needsSave =
        synced.syncedHash == null || hashCanvasPersistState(nextState) !== synced.syncedHash;
      return {
        action: "replace-local",
        nextState,
        meta: result.meta,
        appliedRevision: initial.appliedRevision,
        syncedState: synced.syncedState,
        syncedHash: synced.syncedHash,
        needsSave,
        conflicts: merged.conflicts,
        rebase: {
          baseItems: initialLocalState.items,
          remoteItems: remoteState.items,
          baseComponents: initialLocalState.components,
          remoteComponents: remoteState.components,
          baseVariables: initialLocalState.variables,
          remoteVariables: remoteState.variables,
        },
      };
    }

    return {
      action: "replace-local",
      nextState: remoteState,
      meta: result.meta,
      appliedRevision: initial.appliedRevision,
      syncedState: synced.syncedState,
      syncedHash: synced.syncedHash,
      needsSave: false,
      conflicts: [],
      rebase: null,
    };
  }

  if (initial.pushOnLoad) {
    return {
      action: "push-on-load",
      nextState: result.state,
      meta: result.meta,
      appliedRevision: initial.appliedRevision,
      syncedState: synced.syncedState,
      syncedHash: synced.syncedHash,
      needsSave: true,
      conflicts: [],
      rebase: null,
    };
  }

  if (result.pushLocalToRemote) {
    // A document exists but this client cannot read it: do not push the cache over it on
    // load. Only real pre-reconcile edits queue a save.
    return {
      action: hasPreReconcileEdits ? "keep-local-dirty" : "in-sync",
      nextState: result.state,
      meta: result.meta,
      appliedRevision: initial.appliedRevision,
      syncedState: synced.syncedState,
      syncedHash: synced.syncedHash,
      needsSave: hasPreReconcileEdits,
      conflicts: [],
      rebase: null,
    };
  }

  if (hasPreReconcileEdits) {
    if (synced.syncedState && synced.syncedHash != null && initialLocalHash !== synced.syncedHash) {
      const merged = mergeCanvasStates({
        base: initialLocalState,
        local: liveLocalState,
        remote: synced.syncedState,
      });
      const nextState = keepLocalViewState(merged.state, liveLocalState);
      const needsSave = hashCanvasPersistState(nextState) !== synced.syncedHash;
      return {
        action: "replace-local",
        nextState,
        meta: result.meta,
        appliedRevision: initial.appliedRevision,
        syncedState: synced.syncedState,
        syncedHash: synced.syncedHash,
        needsSave,
        conflicts: merged.conflicts,
        rebase: {
          baseItems: initialLocalState.items,
          remoteItems: synced.syncedState.items,
          baseComponents: initialLocalState.components,
          remoteComponents: synced.syncedState.components,
          baseVariables: initialLocalState.variables,
          remoteVariables: synced.syncedState.variables,
        },
      };
    }

    return {
      action: "keep-local-dirty",
      nextState: result.state,
      meta: result.meta,
      appliedRevision: initial.appliedRevision,
      syncedState: synced.syncedState,
      syncedHash: synced.syncedHash,
      needsSave: true,
      conflicts: [],
      rebase: null,
    };
  }

  if (
    synced.syncedState != null &&
    synced.syncedHash != null &&
    liveLocalHash !== synced.syncedHash
  ) {
    // Metadata says already synced with no unsynced draft and no pre-reconcile user edit,
    // yet browser cache drifted from Convex (e.g. a failed localStorage write). Adopt the
    // authoritative remote copy cleanly and do NOT queue an upload.
    return {
      action: "replace-local",
      nextState: keepLocalViewState(synced.syncedState, liveLocalState),
      meta: result.meta,
      appliedRevision: initial.appliedRevision,
      syncedState: synced.syncedState,
      syncedHash: synced.syncedHash,
      needsSave: false,
      conflicts: [],
      rebase: null,
    };
  }

  return {
    action: "in-sync",
    nextState: result.state,
    meta: result.meta,
    appliedRevision: initial.appliedRevision,
    syncedState: synced.syncedState,
    syncedHash: synced.syncedHash,
    needsSave: false,
    conflicts: [],
    rebase: null,
  };
}

// ─── Provider ────────────────────────────────────────────────────────────────

type CanvasProps = {
  projectId: string;
  children: React.ReactNode;
};

function signOutMarker() {
  try { return window.localStorage.getItem(SESSION_CLEARED_KEY); }
  catch { return undefined; }
}

// A new import caches its pictures before the canvas has read a revision.
// The card can restrict access to that copy, but cannot prove a revision.
function readCanvasCache(projectId: string) {
  const meta = loadCanvasSyncMetadata(projectId);
  let card;
  if (!meta?.cloudId && !meta?.guest) {
    try { card = getProjectById(projectId); }
    catch { /* Missing access to the project list does not prove a local project. */ }
  }
  return {
    meta,
    cloudId: meta?.cloudId ?? card?.convexProjectId,
    localOnly: !!card && !card.convexProjectId,
  };
}

export function CanvasProvider(props: CanvasProps) {
  const [visit, reopen] = useReducer((previous: number) => previous + 1, 0);
  return <CanvasSession key={props.projectId + ":" + visit} {...props} reopen={reopen} />;
}

const canvasAction = "shell-focus inline-flex min-h-11 items-center underline";
const subscribeNoop = () => () => {};

function ClosedCanvas({ needsOwner = false }: { needsOwner?: boolean }) {
  return (
    <main role="alert" className="mx-auto max-w-md p-6">
      <h1 className="text-lg font-medium">{needsOwner ? "This canvas is private" : "This canvas is closed"}</h1>
      <p className="mt-2">{needsOwner
        ? "Sign in with the account that owns this project to open it."
        : "You signed out, switched accounts or opened a different project. Open the canvas again from your projects."}</p>
      <div className="mt-3 flex flex-wrap gap-x-5">
        {needsOwner && <a className={canvasAction} href="/auth/login?next=/home">Sign in</a>}
        <a className={canvasAction} href="/home">View my projects</a>
      </div>
    </main>
  );
}

function CheckingCanvasAccount() {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(true), 10_000);
    return () => window.clearTimeout(timer);
  }, []);
  return <main role="status" className="mx-auto max-w-md p-6">{delayed ? (
    <>
      <p>Checking your access is taking a while. Check your connection.</p>
      <div className="mt-3 flex flex-wrap gap-x-5">
        <button type="button" className={canvasAction} onClick={() => window.location.reload()}>Try again</button>
        <a className={canvasAction} href="/home">View my projects</a>
      </div>
    </>
  ) : "Opening your canvas…"}</main>;
}

/** A tab belongs to the account and project that opened it. A temporary
 * loss of the subscription is neither a different owner nor a sign-out. */
function CanvasSession({ projectId, children, reopen }: CanvasProps & { reopen: () => void }) {
  const authToken = useAuthToken();
  const configured = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const ownerId = currentUser?._id;
  const lookup = useConvexProjectIdStatus(projectId, configured && !!ownerId);
  const cloudId = lookup.projectId;
  // The server can't check this browser's copy. Wait for client hydration
  // before choosing between the editor and an account prompt.
  const inBrowser = React.useSyncExternalStore(subscribeNoop, () => true, () => false);
  const [marker] = useState(signOutMarker);
  const [cached, setCached] = useState(() => {
    const copy = readCanvasCache(projectId);
    const hasCopy = !!(copy.cloudId || copy.localOnly || copy.meta ||
      hasLegacyCanvasInput(projectId) || loadSavedUnifiedCanvas(projectId));
    // A later sign-in cannot claim an unlisted canvas that was already here.
    const localOnly = copy.localOnly || (hasCopy && !copy.cloudId && !ownerId);
    // Older revisions can lack both a project and a guest marker.
    const checkStorage = hasCopy && !copy.cloudId && !copy.meta?.guest && !localOnly;
    return { ...copy, hasCopy, localOnly, checkStorage };
  });
  const [opened, setOpened] = useState({ ownerId, cloudId });
  const [openedLocally, setOpenedLocally] = useState(false);
  const [guestVisit, setGuestVisit] = useState(false);
  const markGuest = useCallback(() => setGuestVisit(true), []);
  const [closed, setClosed] = useState(false);
  const [returning, setReturning] = useState<{ marker: ReturnType<typeof signOutMarker> }>();
  const revoked = useRef(false);
  const changed = Boolean((ownerId && opened.ownerId && ownerId !== opened.ownerId) ||
    (cloudId && opened.cloudId && cloudId !== opened.cloudId));

  // Pagehide, an unmount or a pending save can run before a storage event.
  const sessionEnded = useCallback(() => {
    const current = signOutMarker();
    return revoked.current || (current !== undefined && marker !== undefined && current !== marker);
  }, [marker]);

  useLayoutEffect(() => {
    if (!sessionEnded()) protectNewCanvas(marker);
  }, [marker, sessionEnded]);

  // An unlisted legacy canvas can seed its verified project. If the browser
  // cannot record any ownership, the missing guest marker is inconclusive.
  useEffect(() => {
    if (!cached.checkStorage || !cloudId || sessionEnded()) return;
    let active = true;
    queueMicrotask(() => {
      if (!active || sessionEnded()) return;
      let localOnly = true;
      try {
        const key = `studio-os:canvas-check:${crypto.randomUUID()}`;
        window.localStorage.setItem(key, "1");
        window.localStorage.removeItem(key);
        localOnly = false;
      } catch { /* Leave the unlisted body alone. */ }
      setCached({ ...cached, localOnly, checkStorage: false });
    });
    return () => { active = false; };
  }, [cached, cloudId, sessionEnded]);

  useLayoutEffect(() => {
    const check = () => {
      if (!changed && !sessionEnded()) return;
      revoked.current = true;
      setClosed(true);
    };
    check();
    const unsubscribe = subscribeToProjects(check);
    window.addEventListener("pageshow", check);
    return () => {
      unsubscribe();
      window.removeEventListener("pageshow", check);
    };
  }, [changed, sessionEnded]);

  // An editor holding the only copy of an edit can outlive a sign-out.
  // Its owner check can finish before the project subscription catches up.
  // Hold the return request only until this lookup or another sign-out.
  useLayoutEffect(() => {
    if (!closed || !opened.ownerId || !opened.cloudId) return;
    const resume = (event: Event) => {
      const request = (event as CustomEvent<{ canvas?: string; projectId: string }>).detail;
      if (request?.canvas === projectId && request.projectId === opened.cloudId) setReturning({ marker: signOutMarker() });
    };
    window.addEventListener("studio:resume-canvas", resume);
    return () => window.removeEventListener("studio:resume-canvas", resume);
  }, [closed, opened, projectId]);
  // Invalidate a mismatched request before it can commit a return. A later
  // visit with the original name must not satisfy this earlier request.
  if (returning && (changed || signOutMarker() !== returning.marker || (lookup.isResolved && !cloudId))) {
    setReturning(undefined);
  }
  useLayoutEffect(() => {
    // Start a fresh visit. The revoked session must never resume its writes.
    if (returning && authToken && ownerId === opened.ownerId && cloudId === opened.cloudId &&
        signOutMarker() === returning.marker) reopen();
  }, [returning, authToken, ownerId, cloudId, opened, reopen]);

  if (closed || changed) return returning && !changed ? <CheckingCanvasAccount /> : <ClosedCanvas />;

  // Let the anonymous editor flush its last local edit on unmount, but
  // never bind its state to a newly authenticated project with this slug.
  // The token may arrive first and the account query can disappear again.
  // Once sign-in starts, this guest visit must stay closed.
  if ((guestVisit && (ownerId || authToken)) || (openedLocally && cloudId)) {
    setClosed(true);
    return <ClosedCanvas />;
  }
  const signedOut = currentUser === null && !authToken;
  if (cached.meta?.guest && !opened.ownerId && !ownerId && configured) {
    if (!signedOut && !guestVisit) return <CheckingCanvasAccount />;
    if (!guestVisit) setGuestVisit(true);
  }
  if ((!opened.ownerId && ownerId) || (!opened.cloudId && cloudId)) {
    setOpened({ ownerId: opened.ownerId ?? ownerId, cloudId: opened.cloudId ?? cloudId });
  }
  // Another account can have the same slug. Don't hydrate its predecessor
  // while the fresh lookup is pending, or fall back to it after a miss.
  if (!inBrowser) return <CheckingCanvasAccount />;
  const needsIdentity = !opened.cloudId && !cloudId && !openedLocally;
  const checking = needsIdentity && configured &&
    (currentUser === undefined || (!ownerId && !!authToken) || lookup.isLoading);
  // An unbound copy could be a brand new import or a browser-only card with
  // the same name. Don't let a drag change either until the lookup resolves.
  if ((checking && cached.hasCopy) || (cloudId && cached.checkStorage)) return <CheckingCanvasAccount />;
  if (needsIdentity && !checking) {
    // An untouched blank canvas has no private content. Allow a new,
    // independent browser canvas without inheriting the old cloud ID.
    const cardOnly = lookup.isResolved && !cached.meta && hasNoCanvasData(projectId);
    if (cached.cloudId && !cardOnly && getSavedUnifiedCanvasHash(projectId) !== hashCanvasPersistState(createEmptyCanvas())) {
      return <ClosedCanvas needsOwner />;
    }
    // A temporary loss of the lookup must not unmount a local editor.
    if (lookup.isResolved || signedOut || cached.cloudId) setOpenedLocally(true);
  }
  return <ActiveCanvas projectId={projectId} ownerId={ownerId} lookup={lookup}
    signedOut={signedOut} sessionEnded={sessionEnded} cached={cached} checking={checking}
    onGuestEdit={signedOut && !opened.ownerId ? markGuest : undefined}>
    {children}
  </ActiveCanvas>;
}

function ActiveCanvas({ projectId, ownerId, lookup, signedOut, sessionEnded, cached, checking, onGuestEdit, children }: CanvasProps & {
  ownerId?: string;
  lookup: ReturnType<typeof useConvexProjectIdStatus>;
  signedOut: boolean;
  checking: boolean;
  sessionEnded: () => boolean;
  onGuestEdit?: () => void;
  cached: ReturnType<typeof readCanvasCache>;
}) {
  const convexSyncEnabled = isConvexCanvasSyncConfigured() && Boolean(ownerId);
  const { projectId: convexProjectId, isResolved: projectLookedUp } = lookup;
  // The account lookup can take long enough for a different tab to have
  // replaced this slug's cache. Read its binding again at hydration.
  const [{ localMeta, foreignCache, replaced, blank, preserveLocal, migratingGuest }] = useState(() => {
    const { meta, cloudId, localOnly } = readCanvasCache(projectId);
    // A name alone cannot authorize migrating an older browser workspace.
    const legacy = hasLegacyCanvasInput(projectId) && !loadSavedUnifiedCanvas(projectId);
    const preserveLocal = !!convexProjectId && (localOnly || legacy || (cached.localOnly && !cloudId));
    // Guest work never joins an online project. Without one of this name in
    // the account, it stays open in this browser, as the sample does.
    const foreignCache = preserveLocal || Boolean((cloudId && cloudId !== convexProjectId) || (meta?.guest && convexProjectId));
    return {
      localMeta: foreignCache ? null : meta,
      // The first save of an old browser workspace can be an automatic
      // migration, before any gesture has marked it as guest work.
      migratingGuest: legacy && !foreignCache && !cloudId && !localOnly,
      foreignCache,
      preserveLocal,
      replaced: foreignCache && cloudId !== cached.cloudId,
      blank: foreignCache && !convexProjectId,
    };
  });
  const [reducerState, dispatch] = useReducer(
    canvasReducer,
    createEmptyCanvas(),
    (initial) => createInitialReducerState(initial)
  );
  const [externalUpdateVisible, setExternalUpdateVisible] = useState(false);
  const [saveFailure, setSaveFailure] = useState<"visible" | "dismissed" | null>(null);
  const [unprotectedGuest, setUnprotectedGuest] = useState<{ retry: () => boolean; dismissed: boolean } | null>(null);
  /** The newest edit that neither the browser nor the cloud has saved. */
  const [localSaveFailure, setLocalSaveFailure] = useState<{ edit: number; dismissed: boolean } | null>(null);
  const masterEditActive = reducerState.masterEditSession != null;
  // Conflicts where the agent's version replaced a designer edit since the designer last clicked OK.
  const [mergeConflicts, setMergeConflicts] = useState<{
    conflicts: CanvasMergeConflict[];
    backupFailed: boolean;
  }>({ conflicts: [], backupFailed: false });
  const [recovery, setRecovery] = useState<DraftRecovery | null>(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convexSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convexRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const convexSaveInFlightRef = useRef<{ revision: number; contentHash: string } | null>(null);
  const convexRetryPendingRef = useRef(false);
  const convexRetryCountRef = useRef(0);
  const convexRetryExhaustedRef = useRef(false);
  const convexWriteBlockedRef = useRef(false);
  const convexPermanentErrorRef = useRef(false);
  /**
   * Hash of a remote-adopted state whose `LOAD_STATE` / `APPLY_REMOTE_STATE` dispatch has not yet
   * committed to React state. Saves stay paused until `persistHash` matches this hash (or a real
   * user edit clears it), so a stale pre-commit render can never consume the skip flag early.
   */
  const pendingAdoptedHashRef = useRef<string | null>(null);
  const suppressUnmodifiedCacheSaveRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const syncSessionRef = useRef(0);
  const designerSelectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPublishedSelectionKeyRef = useRef<string | null>(null);

  const hasHydratedRef = useRef(false);
  const hydratedProjectRef = useRef<string | null>(null);
  const [hydratedProjectId, setHydratedProjectId] = useState<string | null>(null);
  const [initialReconciledProjectId, setInitialReconciledProjectId] = useState<string | null>(null);
  const [openedEmpty, setOpenedEmpty] = useState(false);
  const [remoteApplySeq, setRemoteApplySeq] = useState(0);
  const hasInitialReconciledRef = useRef(false);
  const hasPreReconcileUserEditRef = useRef(false);
  const initialLocalStateRef = useRef<UnifiedCanvasState | null>(null);
  const initialLocalMetaRef = useRef<CanvasSyncMetadata | null>(null);
  const knownDraft = useRef(localMeta);
  const guestEdit = useRef(migratingGuest || !!localMeta?.guest);
  /** Convex project this tab's revision belongs to. Kept after the session ends. */
  const cloudIdRef = useRef<string | undefined>(undefined);
  const initialLocalHashRef = useRef<string | null>(null);
  const appliedRemoteRevisionRef = useRef<number | null>(null);
  const convexRevisionRef = useRef<number | null>(null);
  const pendingConvexStateRef = useRef<UnifiedCanvasState | null>(null);
  const pendingConvexEditSeqRef = useRef(0);
  const localEditSeqRef = useRef(0);
  const persistedLocalEditSeqRef = useRef(0);
  const lastSavedHashRef = useRef<string | null>(null);
  const remoteRevisionRef = useRef<number | null>(null);
  const latestStateRef = useRef(reducerState);
  const pendingEmbedPicks = useRef(new Map<string, PendingEmbedPick>());
  const [failedPicks, setFailedPicks] = useState<EmbedOptionPick[]>([]);
  /** The state last known to be in Convex: the base of a three-way merge with a newer remote revision. */
  const lastSyncedStateRef = useRef<UnifiedCanvasState | null>(null);
  const lastCleanPersistSnapshotRef = useRef<MemoizedPersistInputs | null>(null);
  const cachedPersistHashRef = useRef<{
    snapshot: MemoizedPersistInputs | null;
    hash: string | null;
  }>({ snapshot: null, hash: null });
  const remoteDocRef = useRef<typeof remoteDoc>(undefined);
  /** `flushConvexSave` is declared before `applyNewerRemote`, so it calls it through this ref. */
  const applyNewerRemoteRef = useRef<() => boolean>(() => false);
  const gestureHoldRef = useRef<GestureHold>(createGestureHold({ now: Date.now }));
  const heldApplyTimerRef = useRef<number | null>(null);
  const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
  const [selectionPresenceNowMs, setSelectionPresenceNowMs] = useState(() => Date.now());
  const [presencePreview, setPresencePreview] = useState<"chip" | "toast" | null>(null);

  const clearConvexRetryTimer = useCallback(() => {
    if (convexRetryTimerRef.current) {
      clearTimeout(convexRetryTimerRef.current);
      convexRetryTimerRef.current = null;
    }
    convexRetryPendingRef.current = false;
  }, []);

  const resetConvexRetryState = useCallback(() => {
    clearConvexRetryTimer();
    convexRetryCountRef.current = 0;
    convexRetryExhaustedRef.current = false;
    if (!isUnmountedRef.current && !convexPermanentErrorRef.current) setSaveFailure(null);
  }, [clearConvexRetryTimer]);

  // The subscription can lose its result before the other tab's deletion
  // event arrives. Remember the signed-in lookup, never infer it from a slug.
  type Binding = { slug: string; ownerId: string; projectId: string };
  const opened = useRef<Binding | null>(null);
  const [removed, setRemoved] = useState<Binding>();
  useEffect(() => {
    if (ownerId && convexProjectId) {
      opened.current = { slug: projectId, ownerId, projectId: convexProjectId };
    }
    const binding = opened.current;
    if (!binding || binding.slug !== projectId || (ownerId && binding.ownerId !== ownerId)) {
      opened.current = null;
      return;
    }
    return watchProjectRemoval(binding.ownerId, binding.projectId, () => setRemoved(binding));
  }, [convexProjectId, ownerId, projectId]);
  const localRemoval = useRef<(() => boolean) | null>(null);
  const [localRemoved, setLocalRemoved] = useState(false);
  useEffect(() => {
    const check = opened.current ? null : localProjectRemovalCheck(projectId);
    localRemoval.current = check;
    if (check) return subscribeToProjects(() => {
      if (check()) setLocalRemoved(true);
    });
  }, [convexProjectId, projectId]);
  // pagehide and unmount can run before the storage event is delivered.
  const wasDeleted = useCallback(() => {
    if (replaced || sessionEnded()) return true;
    const binding = opened.current;
    return binding?.slug === projectId
      ? projectRemoved(binding.ownerId, binding.projectId)
      : localRemoval.current?.() ?? false;
  }, [projectId, replaced, sessionEnded]);
  // Signing in can close this visit before the next project lookup.
  // Protect an existing guest copy even if the person never edits it.
  const guestCopy = !!onGuestEdit && cached.localOnly;
  useEffect(() => {
    if ((!preserveLocal && !guestCopy) || wasDeleted()) return;
    const { meta, cloudId, localOnly } = readCanvasCache(projectId);
    if (cloudId || localOnly || meta?.guest) return;
    const hash = getSavedUnifiedCanvasHash(projectId);
    if (!hash || markUnlistedGuestCanvas(projectId, hash)) return;
    // If even a smaller replacement failed, retry only on departure and
    // only while this is still the exact same unlisted copy.
    const retry = () => {
      if (wasDeleted()) return true;
      const current = readCanvasCache(projectId);
      if (current.cloudId || current.localOnly || current.meta?.guest ||
          getSavedUnifiedCanvasHash(projectId) !== hash) return true;
      return markUnlistedGuestCanvas(projectId, hash);
    };
    let active = true;
    queueMicrotask(() => { if (active) setUnprotectedGuest({ retry, dismissed: false }); });
    return () => {
      active = false;
      retry();
    };
  }, [guestCopy, preserveLocal, projectId, wasDeleted]);
  const [askingAgain, setAskingAgain] = useState(false);
  const [askedAgainFor, setAskedAgainFor] = useState<string | null>(null);
  const readsRemote = convexSyncEnabled && Boolean(convexProjectId) && !askingAgain;
  const remoteRead = useMemo(
    () => readsRemote
      ? { canvas: { query: api.projects.loadCanvas, args: { projectId: convexProjectId! } } }
      : NO_QUERIES,
    [convexProjectId, readsRemote],
  );
  // useQueries returns an error as a value, so a failed read leaves the editor open.
  const remoteResult: FunctionReturnType<typeof api.projects.loadCanvas> | Error | undefined =
    useQueries(remoteRead).canvas;
  const remoteError = remoteResult instanceof Error ? remoteResult : null;
  // A failed read stays undefined. Null would mean there is no stored canvas, and one would be created.
  const storedRemoteDoc = remoteResult instanceof Error ? undefined : remoteResult;
  // Convex asks the server again only after the last subscription to a query has ended.
  useEffect(() => {
    if (askingAgain) setAskingAgain(false);
  }, [askingAgain]);
  const readRemoteAgain = useCallback(() => {
    setAskingAgain(true);
    setAskedAgainFor(projectId);
    // Convex waits up to 16 seconds between attempts to connect. This event makes it try now.
    window.dispatchEvent(new Event("online"));
  }, [projectId]);
  const remoteDoc = useMemo(() => withDecodedCanvasState(storedRemoteDoc), [storedRemoteDoc]);
  const saveCanvasMutation = useMutation(api.projects.saveCanvas);
  const canvasPresence = useQuery(
    api.canvasPresence.getForProject,
    convexSyncEnabled && convexProjectId ? { projectId: convexProjectId } : "skip"
  );
  const upsertDesignerSelectionMutation = useMutation(api.canvasPresence.upsertDesignerSelection);

  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      clearConvexRetryTimer();
    };
  }, [clearConvexRetryTimer]);

  useEffect(() => {
    pendingEmbedPicks.current.clear();
    setFailedPicks((prev) => prev.length ? [] : prev);
    convexWriteBlockedRef.current = false;
    convexPermanentErrorRef.current = false;
    resetConvexRetryState();
  }, [convexProjectId, convexSyncEnabled, resetConvexRetryState]);

  useEffect(() => {
    remoteRevisionRef.current = remoteDoc?.revision ?? null;
    remoteDocRef.current = remoteDoc;
  }, [remoteDoc]);

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const value = new URLSearchParams(window.location.search).get("agentPresence");
    if (value === "1") setPresencePreview("chip");
    else if (value === "conflict") setPresencePreview("toast");
  }, []);

  const loadLocalCanvasState = useCallback((): UnifiedCanvasState => {
    if (foreignCache) return createEmptyCanvas();
    let loaded = loadUnifiedCanvas(projectId);
    loaded = migrateToSingleArtboard(loaded, projectId);
    loaded = hydrateSampleProjectCanvas(projectId, loaded);
    loaded = hydrateStarterCanvas(projectId, loaded);
    return loaded;
  }, [foreignCache, projectId]);

  const applyLoadedState = useCallback((state: UnifiedCanvasState) => {
    dispatch({ type: "LOAD_STATE", state });
  }, []);

  // On mount: load persisted local state synchronously.
  useEffect(() => {
    syncSessionRef.current += 1;
    pendingEmbedPicks.current.clear();
    setFailedPicks((prev) => prev.length ? [] : prev);
    hasHydratedRef.current = false;
    hydratedProjectRef.current = null;
    hasInitialReconciledRef.current = false;
    hasPreReconcileUserEditRef.current = false;
    setInitialReconciledProjectId(null);
    appliedRemoteRevisionRef.current = null;
    convexRevisionRef.current = null;
    convexSaveInFlightRef.current = null;
    convexWriteBlockedRef.current = false;
    convexPermanentErrorRef.current = false;
    resetConvexRetryState();
    pendingAdoptedHashRef.current = null;
    suppressUnmodifiedCacheSaveRef.current = false;
    pendingConvexStateRef.current = null;
    pendingConvexEditSeqRef.current = 0;
    localEditSeqRef.current = 0;
    persistedLocalEditSeqRef.current = 0;
    setLocalSaveFailure(null);
    lastSavedHashRef.current = null;
    lastSyncedStateRef.current = null;
    lastCleanPersistSnapshotRef.current = null;
    cachedPersistHashRef.current = { snapshot: null, hash: null };
    remoteRevisionRef.current = null;
    if (convexSaveTimerRef.current) {
      clearTimeout(convexSaveTimerRef.current);
      convexSaveTimerRef.current = null;
    }
    gestureHoldRef.current.release();
    if (heldApplyTimerRef.current != null) {
      window.clearTimeout(heldApplyTimerRef.current);
      heldApplyTimerRef.current = null;
    }
    setExternalUpdateVisible(false);
    setMergeConflicts({ conflicts: [], backupFailed: false });

    initialLocalMetaRef.current = localMeta;
    cloudIdRef.current = localMeta?.cloudId;
    const loadedLocal = loadLocalCanvasState();
    initialLocalStateRef.current = loadedLocal;
    initialLocalHashRef.current = null;
    // Reloading the tab restores its session-only marker, but a fresh
    // visit would still lose the edit. Resume the local save and exit
    // warning only for a matching draft of this verified project.
    if (localMeta?.cloudId && localMeta.source === "local" && localMeta.contentHash &&
        !hasSharedCanvasDraft(projectId, localMeta, localMeta.contentHash)) {
      initialLocalHashRef.current = hashCanvasPersistState(loadedLocal);
      if (initialLocalHashRef.current === localMeta.contentHash) {
        hasPreReconcileUserEditRef.current = true;
        localEditSeqRef.current = 1;
      }
    }
    applyLoadedState(loadedLocal);
    setOpenedEmpty(loadedLocal.items.length === 0);
    setHydratedProjectId(projectId);
  }, [applyLoadedState, loadLocalCanvasState, localMeta, projectId, resetConvexRetryState]);

  // U-01 / Perf #3: Track persisted slice identity strictly over persisted slices
  // (never viewport, selection, prompt.isGenerating, prompt.liveSections, or history)
  // WITHOUT running synchronous full-canvas `stableSerialize` + hashing during render.
  // Content hashing is computed lazily on debounced save, reconcile, remote-adoption,
  // and flush boundaries via `getCurrentPersistHash`.
  const persistSnapshot = useMemo<MemoizedPersistInputs>(
    () => ({
      schemaVersion: reducerState.schemaVersion,
      items: reducerState.items,
      components: reducerState.components,
      exportArtifact: reducerState.exportArtifact,
      activeBreakpoint: reducerState.activeBreakpoint,
      agentDirections: reducerState.agentDirections,
      variables: reducerState.variables,
      prompt: {
        value: reducerState.prompt.value,
        siteType: reducerState.prompt.siteType,
        history: reducerState.prompt.history,
      },
    }),
    [
      reducerState.schemaVersion,
      reducerState.items,
      reducerState.components,
      reducerState.exportArtifact,
      reducerState.activeBreakpoint,
      reducerState.agentDirections,
      reducerState.variables,
      reducerState.prompt.value,
      reducerState.prompt.siteType,
      reducerState.prompt.history,
    ],
  );
  const latestPersistSnapshotRef = useRef<MemoizedPersistInputs>(persistSnapshot);
  const prevPersistSnapshotRef = useRef<MemoizedPersistInputs>(persistSnapshot);

  const getCurrentPersistHash = useCallback((): string => {
    const snapshot = latestPersistSnapshotRef.current;
    const cached = cachedPersistHashRef.current;
    if (cached.snapshot === snapshot && cached.hash !== null) {
      return cached.hash;
    }
    const hash = hashCanvasPersistState(computeMemoizedPersistInputs(snapshot));
    cachedPersistHashRef.current = { snapshot, hash };
    return hash;
  }, []);

  // B-08: Hydration is gated on explicit load commit for `projectId`, NOT on
  // `items.length > 0`, so deleting down to 0 items still persists cleanly.
  const isHydrated = hydratedProjectId === projectId;

  useEffect(() => {
    latestStateRef.current = reducerState;
    latestPersistSnapshotRef.current = persistSnapshot;
    const persistChanged = persistSnapshot !== prevPersistSnapshotRef.current;
    if (
      hasHydratedRef.current &&
      hydratedProjectRef.current === projectId &&
      persistChanged &&
      (pendingAdoptedHashRef.current === null ||
        getCurrentPersistHash() !== pendingAdoptedHashRef.current)
    ) {
      localEditSeqRef.current += 1;
    }
    prevPersistSnapshotRef.current = persistSnapshot;
    if (isHydrated) {
      hasHydratedRef.current = true;
      hydratedProjectRef.current = projectId;
    }
  }, [getCurrentPersistHash, isHydrated, persistSnapshot, projectId, reducerState]);

  // Remote replacement, undo and superseding edits invalidate local announcements.
  useEffect(() => {
    for (const [id, pending] of pendingEmbedPicks.current) {
      if (!confirmedOption(latestStateRef.current, pending)) pendingEmbedPicks.current.delete(id);
    }
    if (failedPicks.some((pick) => pendingEmbedPicks.current.get(pick.directionId)?.pick !== pick)) {
      setFailedPicks(failedPicks.filter((pick) => pendingEmbedPicks.current.get(pick.directionId)?.pick === pick));
    }
  }, [failedPicks, reducerState.agentDirections]);

  // The shared cache may advance before this tab's subscription. Allow a
  // stale revision found at hydration to be corrected (e.g. recreated cloud
  // document), but never roll back a newer revision written by another tab.
  const canUpdateCache = useCallback((revision: number, stored = loadCanvasSyncMetadata(projectId)) => {
    if (wasDeleted() || preserveLocal) return false;
    if (stored?.guest && !guestEdit.current) return false;
    if (stored?.cloudId && stored.cloudId !== cloudIdRef.current) {
      // Only a fresh, verified visit can replace the unrelated copy it
      // found on arrival. An older tab must leave a new binding alone.
      return foreignCache && (!!cloudIdRef.current || blank) && stored.cloudId === cached.meta?.cloudId &&
        stored.revision === cached.meta.revision && stored.savedAt === cached.meta.savedAt && stored.contentHash === cached.meta.contentHash;
    }
    // A lower revision can still carry the only copy of a newer edit in
    // another tab. Only the visit that read or wrote that draft may replace
    // it. A fresh visit reconciles it against the actual cloud document.
    const known = knownDraft.current;
    if (stored?.source === "local" && stored.cloudId && stored.contentHash &&
        (!known || known.contentHash !== stored.contentHash || known.pendingHash !== stored.pendingHash ||
          known.savedAt !== stored.savedAt || known.revision !== stored.revision) &&
        getSavedUnifiedCanvasHash(projectId) === stored.contentHash) return false;
    if (!stored || stored.revision <= revision) return true;
    const initial = initialLocalMetaRef.current;
    return stored.revision === initial?.revision &&
      (stored.savedAt === initial.savedAt || hasPreReconcileUserEditRef.current);
  }, [blank, cached, foreignCache, preserveLocal, projectId, wasDeleted]);

  // Edits made before the cloud answers must upload on a later visit if this one never connects.
  // Only a cache the cloud confirmed can be marked for upload: a drifted one would replace
  // cloud work it never saw.
  const isUnsentDraft = useCallback(() => {
    const meta = initialLocalMetaRef.current;
    const initial = initialLocalStateRef.current;
    if (!hasPreReconcileUserEditRef.current || !meta?.cloudId || !meta.contentHash || !initial) return false;
    initialLocalHashRef.current ??= hashCanvasPersistState(initial);
    return initialLocalHashRef.current === meta.contentHash;
  }, []);

  const flushConvexSave = useCallback(async () => {
    if (!convexSyncEnabled || !convexProjectId) return;
    if (wasDeleted()) return;
    if (!hasInitialReconciledRef.current) return;
    if (convexWriteBlockedRef.current || convexPermanentErrorRef.current) return;
    if (pendingAdoptedHashRef.current !== null) return;
    const state = pendingConvexStateRef.current;
    if (!state || convexSaveInFlightRef.current) return;
    const savedEditSeq = pendingConvexEditSeqRef.current;

    const payload = prepareCanvasDocumentSave(state);
    if (payload.contentHash === lastSavedHashRef.current) {
      pendingConvexStateRef.current = null;
      return;
    }

    if (
      shouldBlockLocalPersistForNewerRemote({
        localAppliedRevision: convexRevisionRef.current,
        remoteRevision: remoteRevisionRef.current,
      })
    ) {
      if (!applyNewerRemoteRef.current()) {
        convexWriteBlockedRef.current = true;
        setExternalUpdateVisible(true);
      }
      return;
    }

    // Everything that happens while this save is on the wire is decided below, by its own
    // result: `applyNewerRemote` refuses to run while `convexSaveInFlightRef` is set.
    const sentRevision = convexRevisionRef.current;
    const markFailedPicks = () => {
      if (!isUnmountedRef.current && pendingEmbedPicks.current.size) {
        setFailedPicks(Array.from(pendingEmbedPicks.current.values(), ({ pick }) => pick));
      }
    };
    const settleEmbedPicks = (revision?: number) => {
      for (const [id, pending] of pendingEmbedPicks.current) {
        const option = confirmedOption(payload.state, pending);
        if (!option) continue;
        pendingEmbedPicks.current.delete(id);
        if (!isUnmountedRef.current) {
          setFailedPicks((prev) => prev.length ? prev.filter((p) => p !== pending.pick) : prev);
        }
        if (
          revision == null || !Number.isSafeInteger(revision) ||
          revision < Math.max(sentRevision ?? 0, remoteRevisionRef.current ?? 0) ||
          isUnmountedRef.current || !confirmedOption(latestStateRef.current, pending)
        ) continue;
        pending.onSaved({ ...pending.pick, revision, label: option.label, title: option.title });
      }
    };
    const session = syncSessionRef.current;
    // No applied revision means this browser could not read the document.
    // Name the one being replaced and remember its exact outgoing content.
    const expectedRevision = sentRevision ?? remoteDocRef.current?.revision ?? 0;
    convexSaveInFlightRef.current = { revision: expectedRevision, contentHash: payload.contentHash };

    try {
      const result = await saveCanvasMutation({
        projectId: convexProjectId,
        state: encodeStoredCanvasState(payload.state),
        expectedRevision,
        schemaVersion: payload.schemaVersion,
      });
      if (syncSessionRef.current !== session || wasDeleted()) return;
      convexSaveInFlightRef.current = null;

      lastSavedHashRef.current = payload.contentHash;
      lastSyncedStateRef.current = state;
      // Keep a newer state the designer made while this save was on the wire.
      if (pendingConvexStateRef.current === state) {
        pendingConvexStateRef.current = null;
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
      }
      convexRevisionRef.current = result.revision;
      appliedRemoteRevisionRef.current = result.revision;
      const remoteServerTs =
        remoteDocRef.current?.revision === result.revision
          ? (remoteDocRef.current.lastSavedAt || remoteDocRef.current.updatedAt || 0)
          : 0;
      const syncedAt = Math.max(Date.now(), remoteServerTs);
      const latestState = extractCanvasState(latestStateRef.current);
      const latestEditSeq = localEditSeqRef.current;
      const latestHash = getCurrentPersistHash();
      const pendingAfterAck = pendingConvexStateRef.current;
      const pendingAfterAckHash = pendingAfterAck
        ? hashCanvasPersistState(stripCanvasForPersistence(pendingAfterAck))
        : null;
      const newerDraftState =
        latestHash !== payload.contentHash
          ? latestState
          : pendingAfterAck && pendingAfterAckHash && pendingAfterAckHash !== payload.contentHash
            ? pendingAfterAck
            : null;
      const newerDraftHash =
        newerDraftState === latestState
          ? latestHash
          : newerDraftState
            ? pendingAfterAckHash
            : null;
      const newerDraftEditSeq =
        newerDraftState === latestState
          ? latestEditSeq
          : newerDraftState
            ? pendingConvexEditSeqRef.current
            : savedEditSeq;

      if (newerDraftState && newerDraftHash) {
        // Undo can return to the previous baseline while this request is in
        // flight. Once the save lands, that undo is itself a pending change.
        pendingConvexStateRef.current = newerDraftState;
        pendingConvexEditSeqRef.current = newerDraftEditSeq;
      } else {
        lastCleanPersistSnapshotRef.current = latestPersistSnapshotRef.current;
        pendingConvexStateRef.current = null;
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
      }

      const existingMeta = loadCanvasSyncMetadata(projectId);
      const canCache = canUpdateCache(result.revision, existingMeta);
      if (!canCache) {
        // A second tab already cached a revision newer than this response.
        persistedLocalEditSeqRef.current = 0;
      } else if (newerDraftState && newerDraftHash && existingMeta?.cloudId !== convexProjectId) {
        // The reply can arrive before this draft's first successful cache
        // write. Its owner must be known to every tab that can read it.
        const saved = syncLocalCanvasCache(projectId, newerDraftState, {
          revision: result.revision, cloudId: convexProjectId, source: "local",
          savedAt: Math.max(Date.now(), syncedAt + 1),
        }, { expectedHash: newerDraftHash, clearOnFailure: true });
        persistedLocalEditSeqRef.current = saved ? newerDraftEditSeq : 0;
      } else if (newerDraftState && newerDraftHash) {
        // Designer edited while this save was on the wire. NEVER overwrite a newer local
        // draft in localStorage with the older acknowledged `state`: first try to store the
        // newest in-memory draft directly; if storage is full, preserve any already-cached
        // draft newer than `savedEditSeq` instead of replacing or clearing it.
        const draftSavedAt = Math.max(Date.now(), existingMeta?.savedAt ?? 0, syncedAt + 1);
        const storedHashBefore = getSavedUnifiedCanvasHash(projectId);
        let persistedNewerDraft = false;

        if (storedHashBefore === newerDraftHash) {
          persistedNewerDraft = saveCanvasSyncMetadata(
            projectId,
            {
              revision: result.revision,
              cloudId: convexProjectId,
              savedAt: draftSavedAt,
              source: "local",
              contentHash: newerDraftHash,
            },
            { allowSessionFallback: true },
          );
          if (persistedNewerDraft) {
            persistedLocalEditSeqRef.current = Math.max(
              persistedLocalEditSeqRef.current,
              newerDraftEditSeq,
            );
          }
        } else {
          const savedNewer = saveUnifiedCanvas(projectId, newerDraftState, { touchSyncMeta: false });
          const storedHashAfter = savedNewer ? getSavedUnifiedCanvasHash(projectId) : null;
          if (savedNewer && storedHashAfter && storedHashAfter !== payload.contentHash) {
            persistedLocalEditSeqRef.current = Math.max(
              persistedLocalEditSeqRef.current,
              newerDraftEditSeq,
            );
            persistedNewerDraft = saveCanvasSyncMetadata(
              projectId,
              {
                revision: result.revision,
                cloudId: convexProjectId,
                savedAt: draftSavedAt,
                source: "local",
                contentHash: storedHashAfter,
              },
              { allowSessionFallback: true },
            );
          }
        }

        if (!persistedNewerDraft) {
          const storedHashNow = getSavedUnifiedCanvasHash(projectId);
          if (
            (storedHashNow === newerDraftHash || persistedLocalEditSeqRef.current > savedEditSeq) &&
            storedHashNow !== null &&
            storedHashNow !== payload.contentHash
          ) {
            // Preserve the cached draft that is strictly newer than the acknowledged edit
            // (e.g. Edit 2 while Edit 3 hit quota). Advance its sync metadata to this
            // confirmed revision if storage allows (including sessionStorage fallback);
            // if metadata write still fails, leave the cached draft untouched.
            saveCanvasSyncMetadata(
              projectId,
              {
                revision: result.revision,
                cloudId: convexProjectId,
                savedAt: draftSavedAt,
                source: "local",
                contentHash: storedHashNow,
              },
              { allowSessionFallback: true },
            );
          } else if (storedHashNow === payload.contentHash) {
            const stamped = saveCanvasSyncMetadata(projectId, {
              revision: result.revision,
              cloudId: convexProjectId,
              savedAt: syncedAt,
              source: "remote",
              contentHash: payload.contentHash,
            });
            if (!stamped) {
              clearLocalCanvasCache(projectId);
              persistedLocalEditSeqRef.current = 0;
            }
          } else {
            // Whatever remains in localStorage predates the confirmed Convex edit (stale
            // cache from before Edit 1). Clear it so reload adopts Convex's confirmed state.
            clearLocalCanvasCache(projectId);
            persistedLocalEditSeqRef.current = 0;
          }
        }
      } else {
        const syncedCache = syncLocalCanvasCache(
          projectId,
          state,
          { revision: result.revision, cloudId: convexProjectId, savedAt: syncedAt, source: "remote" },
          { expectedHash: payload.contentHash, clearOnFailure: true },
        );
        if (syncedCache) {
          persistedLocalEditSeqRef.current = Math.max(
            persistedLocalEditSeqRef.current,
            savedEditSeq,
          );
        } else {
          persistedLocalEditSeqRef.current = 0;
        }
      }
      if (canCache) knownDraft.current = loadCanvasSyncMetadata(projectId);
      if (newerDraftHash && !hasSharedCanvasDraft(projectId, {
        cloudId: convexProjectId, revision: result.revision,
      }, newerDraftHash)) {
        persistedLocalEditSeqRef.current = 0;
      }
      if (!isUnmountedRef.current) {
        if (!newerDraftState || persistedLocalEditSeqRef.current >= newerDraftEditSeq) setLocalSaveFailure(null);
        else setLocalSaveFailure(prev => prev?.edit === newerDraftEditSeq ? prev : { edit: newerDraftEditSeq, dismissed: false });
      }
      settleEmbedPicks(result.revision);
      // The save landed, so nothing is waiting behind it. An undo or redo while it was on the
      // wire may have blocked saving because of this save's own echo; that block is stale now.
      // A real newer revision is applied just below.
      convexWriteBlockedRef.current = false;
      convexPermanentErrorRef.current = false;
      resetConvexRetryState();
      // An agent revision delivered while the save was on the wire: the auto-apply effect
      // skipped it then and will not run again for the same document, so apply it here.
      if (
        !isUnmountedRef.current &&
        shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)
      ) {
        applyNewerRemoteRef.current();
      }
    } catch (error) {
      if (syncSessionRef.current !== session || wasDeleted()) return;
      convexSaveInFlightRef.current = null;
      const message = extractCanvasSaveErrorMessage(error);
      const code = extractCanvasSaveErrorCode(error);
      if (isCanvasRevisionConflictError(error)) {
        settleEmbedPicks();
        // Signed-in SoT: never overwrite a newer remote revision (an agent write). Three cases:
        // 1. The newer document has been delivered: applyNewerRemote merges the unsaved local
        //    edits into it; the save effect then saves the merge on top of the new revision.
        // 2. The newer revision was already applied (the remote revision is newer than the one
        //    this save expected, but not newer than the applied one): reschedule the save,
        //    which now expects the applied revision. Defensive: not reachable in normal
        //    operation, because the applied revision only changes in the initial reconcile, in
        //    applyNewerRemote (which refuses while a save is in flight) and in this save's own
        //    success path.
        // 3. The newer document has not been delivered yet, or it cannot be applied now
        //    (master edit open): block saving and show the toast. The auto-apply effect, or
        //    the effect that runs when the master edit ends, applies it and unblocks.
        resetConvexRetryState();
        console.warn(
          "[canvas] Convex revision conflict — remote is source of truth; not overwriting",
          { projectId, code }
        );
        if (!isUnmountedRef.current && !applyNewerRemoteRef.current()) {
          const remoteRevision = remoteRevisionRef.current;
          const alreadyApplied =
            !shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevision) &&
            remoteRevision != null &&
            sentRevision != null &&
            remoteRevision > sentRevision;
          if (alreadyApplied) {
            if (!pendingConvexStateRef.current) {
              pendingConvexStateRef.current = extractCanvasState(latestStateRef.current);
              pendingConvexEditSeqRef.current = localEditSeqRef.current;
            }
          } else {
            convexWriteBlockedRef.current = true;
            setExternalUpdateVisible(true);
          }
        }
      } else if (isPermanentCanvasSaveError(error)) {
        markFailedPicks();
        if (!isUnmountedRef.current) setSaveFailure("visible");
        console.warn("[canvas] Convex save permanently blocked", { projectId, code, message });
        convexPermanentErrorRef.current = true;
        resetConvexRetryState();
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
      } else if (!isUnmountedRef.current) {
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
        const nextAttempt = convexRetryCountRef.current + 1;
        const retryDelayMs = computeCanvasSaveRetryDelayMs(nextAttempt);
        if (retryDelayMs == null) {
          markFailedPicks();
          setSaveFailure("visible");
          console.warn("[canvas] Convex save retry cap reached; pausing retries until next edit", {
            projectId,
            attempts: convexRetryCountRef.current,
            code,
            message,
          });
          convexRetryExhaustedRef.current = true;
          clearConvexRetryTimer();
        } else {
          convexRetryCountRef.current = nextAttempt;
          convexRetryExhaustedRef.current = false;
          console.warn("[canvas] Convex save failed; scheduling retry", {
            projectId,
            attempt: nextAttempt,
            retryDelayMs,
            code,
            message,
          });
          if (!convexRetryPendingRef.current) {
            convexRetryPendingRef.current = true;
            convexRetryTimerRef.current = setTimeout(() => {
              convexRetryTimerRef.current = null;
              convexRetryPendingRef.current = false;
              if (!isUnmountedRef.current && syncSessionRef.current === session) {
                void flushConvexSave();
              }
            }, retryDelayMs);
          }
        }
      }
    } finally {
      if (syncSessionRef.current === session && !wasDeleted()) {
        convexSaveInFlightRef.current = null;
        // Keep the original deadline of an edit made during the request.
        // If that timer already expired, drain the pending edit now.
        const pending = pendingConvexStateRef.current;
        if (
          !isUnmountedRef.current &&
          pendingAdoptedHashRef.current === null &&
          pending &&
          convexSaveTimerRef.current === null &&
          hashCanvasPersistState(pending) !== lastSavedHashRef.current &&
          !convexWriteBlockedRef.current &&
          !convexPermanentErrorRef.current &&
          !convexRetryPendingRef.current &&
          !convexRetryExhaustedRef.current
        ) {
          void flushConvexSave();
        }
      }
    }
  }, [canUpdateCache, clearConvexRetryTimer, convexProjectId, convexSyncEnabled, getCurrentPersistHash, projectId, resetConvexRetryState, saveCanvasMutation, wasDeleted]);

  // Initial reconciliation once local hydration is committed and remote canvas is available.
  useEffect(() => {
    // The reducer rejects remote adoption during master editing. Wait before
    // updating the cache or advancing the revision, just as on later updates.
    if (!isHydrated || masterEditActive || wasDeleted()) return;
    if (!convexSyncEnabled || !convexProjectId || remoteDoc === undefined) return;
    if (hasInitialReconciledRef.current) return;

    const liveLocalState =
      hasHydratedRef.current && hydratedProjectRef.current === projectId
        ? extractCanvasState(latestStateRef.current)
        : (initialLocalStateRef.current ?? loadLocalCanvasState());
    const initialLocalState = initialLocalStateRef.current ?? liveLocalState;
    const localMeta = initialLocalMetaRef.current;
    const remote = remoteDoc
      ? {
          revision: remoteDoc.revision,
          state: remoteDoc.state,
          lastSavedAt: remoteDoc.lastSavedAt,
          updatedAt: remoteDoc.updatedAt,
        }
      : null;

    const resolved = resolveInitialReconcile({
      liveLocalState,
      initialLocalState,
      localMeta,
      remoteDoc: remote,
      hasPreReconcileUserEdit: hasPreReconcileUserEditRef.current,
      cloudId: convexProjectId,
    });

    // On a cold reload, a real competing revision wins. Save the verified
    // draft before replacing its only browser copy. Never replay a disputed
    // change or present a different account's backup.
    if (ownerId && resolved.syncedHash) {
      const disputed = resolved.action === "replace-local" && localMeta?.source === "local" &&
        localMeta.cloudId === convexProjectId && localMeta.contentHash &&
        localMeta.contentHash !== resolved.syncedHash &&
        localMeta.contentHash === hashCanvasPersistState(initialLocalState);
      setRecovery(recoverDraft(projectId, ownerId, convexProjectId,
        disputed && remote ? { state: stripCanvasForPersistence(liveLocalState), revision: remote.revision } : undefined));
    }

    hasInitialReconciledRef.current = true;
    cloudIdRef.current = convexProjectId;
    setInitialReconciledProjectId(projectId);
    // A missing Convex document always seeds at revision 0, even with cached metadata.
    appliedRemoteRevisionRef.current = resolved.appliedRevision;
    convexRevisionRef.current = resolved.appliedRevision;
    // The refs describe what is in Convex, never the local cache: an unsynced draft kept
    // from the cache must stay dirty, so it is pushed and merged against the right base.
    lastSavedHashRef.current = resolved.syncedHash;
    lastSyncedStateRef.current = resolved.syncedState;

    if (resolved.action === "replace-local") {
      const targetHash = hashCanvasPersistState(resolved.nextState);
      pendingAdoptedHashRef.current = resolved.needsSave ? null : targetHash;
      lastCleanPersistSnapshotRef.current = null;
      suppressUnmodifiedCacheSaveRef.current = false;
      pendingConvexStateRef.current = resolved.needsSave ? resolved.nextState : null;
      pendingConvexEditSeqRef.current = resolved.needsSave ? localEditSeqRef.current : 0;
      resetConvexRetryState();
      if (convexSaveTimerRef.current) {
        clearTimeout(convexSaveTimerRef.current);
        convexSaveTimerRef.current = null;
      }
      if (resolved.rebase && !latestStateRef.current.masterEditSession) {
        dispatch({
          type: "APPLY_REMOTE_STATE",
          state: resolved.nextState,
          rebase: resolved.rebase,
        });
      } else {
        applyLoadedState(resolved.nextState);
      }
      setHydratedProjectId(projectId);
      setRemoteApplySeq((seq) => seq + 1);
      // Persist the matching body first and stamp sync metadata ONLY when the stored cache
      // matches; when storage is full, clear the stale cache so reload adopts Convex cleanly.
      const nextHash = hashCanvasPersistState(stripCanvasForPersistence(resolved.nextState));
      const syncedCache = canUpdateCache(resolved.meta.revision) && syncLocalCanvasCache(
        projectId,
        resolved.nextState,
        resolved.needsSave
          ? {
              revision: resolved.meta.revision,
              cloudId: convexProjectId,
              savedAt: Math.max(Date.now(), resolved.meta.savedAt + 1),
              source: "local",
            }
          : {
              revision: resolved.meta.revision,
              cloudId: convexProjectId,
              savedAt: resolved.meta.savedAt,
              source: resolved.meta.source,
            },
        { expectedHash: nextHash, clearOnFailure: true },
      );
      if (syncedCache) knownDraft.current = loadCanvasSyncMetadata(projectId);
      persistedLocalEditSeqRef.current = syncedCache ? localEditSeqRef.current : 0;
      const replaced = resolved.conflicts.filter((conflict) => conflict.kind === "both-edited");
      if (replaced.length > 0 && remote) {
        const backedUp = backupConflictItems(projectId, remote.revision, replaced);
        setMergeConflicts((current) => ({
          conflicts: [...current.conflicts, ...replaced],
          backupFailed: current.backupFailed || !backedUp,
        }));
      }
    } else if (resolved.action === "push-on-load") {
      pendingAdoptedHashRef.current = null;
      suppressUnmodifiedCacheSaveRef.current = false;
      pendingConvexStateRef.current = resolved.nextState;
      pendingConvexEditSeqRef.current = localEditSeqRef.current;
      void flushConvexSave();
    } else if (resolved.action === "keep-local-dirty") {
      // Preserve pre-reconcile edits in pendingConvexStateRef and mark local sync metadata
      // dirty; the Convex save effect (keyed on initialReconciledProjectId) schedules the save.
      pendingAdoptedHashRef.current = null;
      suppressUnmodifiedCacheSaveRef.current = false;
      pendingConvexStateRef.current = resolved.nextState;
      pendingConvexEditSeqRef.current = localEditSeqRef.current;
      if (resolved.syncedHash != null) {
        const nextHash = hashCanvasPersistState(stripCanvasForPersistence(resolved.nextState));
        const stored = loadCanvasSyncMetadata(projectId);
        const syncedCache = canUpdateCache(resolved.meta.revision, stored) && syncLocalCanvasCache(
          projectId,
          resolved.nextState,
          {
            revision: resolved.meta.revision,
            cloudId: convexProjectId,
            savedAt: Math.max(Date.now(), resolved.meta.savedAt + 1),
            source: "local",
          },
          { expectedHash: nextHash, clearOnFailure: stored?.cloudId !== convexProjectId },
        );
        if (syncedCache) {
          knownDraft.current = loadCanvasSyncMetadata(projectId);
          persistedLocalEditSeqRef.current = hasSharedCanvasDraft(projectId, {
            revision: resolved.meta.revision, cloudId: convexProjectId,
          }, nextHash) ? localEditSeqRef.current : 0;
        }
      }
    } else {
      pendingAdoptedHashRef.current = null;
      pendingConvexStateRef.current = null;
      resetConvexRetryState();
      if (convexSaveTimerRef.current) {
        clearTimeout(convexSaveTimerRef.current);
        convexSaveTimerRef.current = null;
      }
      if (resolved.syncedHash != null) {
        suppressUnmodifiedCacheSaveRef.current = false;
        lastCleanPersistSnapshotRef.current = latestPersistSnapshotRef.current;
        if (canUpdateCache(resolved.meta.revision) && getSavedUnifiedCanvasHash(projectId) === resolved.syncedHash) {
          saveCanvasSyncMetadata(projectId, {
            ...resolved.meta,
            cloudId: convexProjectId,
            contentHash: resolved.syncedHash,
          });
        }
      } else {
        // Unreadable remote doc with no pre-reconcile edits: do not push cache on load;
        // the first real edit saves as before.
        initialLocalHashRef.current = hashCanvasPersistState(initialLocalState);
        suppressUnmodifiedCacheSaveRef.current = true;
      }
    }
  }, [
    applyLoadedState,
    canUpdateCache,
    convexProjectId,
    convexSyncEnabled,
    flushConvexSave,
    isHydrated,
    loadLocalCanvasState,
    masterEditActive,
    ownerId,
    projectId,
    remoteDoc,
    resetConvexRetryState,
    wasDeleted,
  ]);

  /** The newest edit is neither in this browser nor in the cloud. */
  const hasUnstoredEdit = useCallback(() => {
    if (localEditSeqRef.current <= persistedLocalEditSeqRef.current) return false;
    const hash = getCurrentPersistHash();
    const sent = convexSaveInFlightRef.current;
    // An undo of a request still on the wire also needs a durable copy.
    return hash !== lastSavedHashRef.current || (!!sent && hash !== sent.contentHash);
  }, [getCurrentPersistHash]);

  const cacheLocalDraft = useCallback((state: UnifiedCanvasState, dirty: boolean) => {
    // Before the first document arrives, bind edits to the verified project,
    // or drop an obsolete binding on a blank browser canvas. Never guess a
    // revision from an unbound legacy copy or a newer write by another tab.
    const earlyEdit = !hasInitialReconciledRef.current && hasPreReconcileUserEditRef.current &&
      !initialLocalMetaRef.current?.cloudId && (!!opened.current || blank);
    // Visiting an unavailable link must not create a replacement canvas.
    if (blank && !earlyEdit) return false;
    if (earlyEdit) cloudIdRef.current = opened.current?.projectId;
    const sent = convexSaveInFlightRef.current;
    const revision = earlyEdit ? 0 : sent?.revision ?? appliedRemoteRevisionRef.current ?? initialLocalMetaRef.current?.revision ?? 0;
    const cloudId = cloudIdRef.current;
    const stored = loadCanvasSyncMetadata(projectId);
    // A blank editor can accept input during lookup, but an unbound write
    // would not be recoverable. Keep protecting the only copy until then.
    let canWrite = !checking && canUpdateCache(revision, stored);
    const binding = opened.current;
    // The usual cache belongs to another tab's pending edit. A clean tab
    // must leave it untouched. If we also edited this same online project,
    // preserve that draft for its owner before taking over the cache.
    if (!canWrite && !wasDeleted() && hasUnstoredEdit() && binding && binding.projectId === cloudId &&
        stored?.source === "local" && !stored.guest && stored.cloudId === cloudId &&
        stored.revision <= revision && stored.contentHash) {
      const previous = loadUnifiedCanvas(projectId);
      if (hashCanvasPersistState(previous) === stored.contentHash) {
        const backup = recoverDraft(projectId, binding.ownerId, binding.projectId, {
          state: stripCanvasForPersistence(previous), revision,
        });
        if (backup?.stored) {
          knownDraft.current = stored;
          canWrite = canUpdateCache(revision);
          if (!isUnmountedRef.current) setRecovery(prev => prev && !prev.stored ? prev : backup);
        }
      }
    }
    // Undo can return to the last acknowledged state while its opposite
    // is still in flight. Preserve that intent across pagehide and reload.
    const pendingHash = sent?.contentHash ?? (!hasInitialReconciledRef.current ? initialLocalMetaRef.current?.pendingHash : undefined);
    const draft = dirty || earlyEdit || !!sent || guestEdit.current;
    const guest = guestEdit.current;
    // A session-only marker cannot protect a shared body in another tab.
    // On the first private write require a matching localStorage binding.
    // Existing bindings can still use the same-tab fallback for revisions.
    // The guest flag inside the body protects it from another account,
    // but only the separate record can confirm a particular saved edit.
    const newBinding = (cloudId || guest) && (cloudId !== stored?.cloudId ||
      guest !== !!stored?.guest || (guest && !stored?.contentHash));
    // Keep an older body intact if this one doesn't fit. Only clear a
    // newly written body if its ownership cannot be recorded alongside it.
    const cached = canWrite && saveUnifiedCanvas(projectId, state, {
      touchSyncMeta: draft && !newBinding, draftBase: { revision, cloudId, pendingHash, guest },
    }) && (!newBinding || syncLocalCanvasCache(projectId, state, {
      revision, cloudId, pendingHash, guest, source: draft ? "local" : "remote",
      savedAt: Math.max(Date.now(), (stored?.savedAt ?? 0) + 1),
    }, { clearOnFailure: true }));
    if (cached && draft) knownDraft.current = loadCanvasSyncMetadata(projectId);
    // Keep the session fallback for a reload in this tab. A fresh visit
    // can only recover the edit with its exact shared revision and hash.
    const saved = cached && (!draft || !cloudId || hasSharedCanvasDraft(
      projectId, { revision, cloudId, pendingHash }, getCurrentPersistHash(),
    ));
    const syncedHash = lastSavedHashRef.current;
    if (saved && !draft && syncedHash !== null) {
      // An undo can bring back the cloud copy. Say so, or edits made before the cloud answers
      // on the next visit look like they were made on an unknown canvas.
      const stored = loadCanvasSyncMetadata(projectId);
      if (stored?.source !== "remote") {
        saveCanvasSyncMetadata(projectId, {
          revision, cloudId, savedAt: stored?.savedAt ?? Date.now(), source: "remote", contentHash: syncedHash,
        });
      }
    }
    if (!isUnmountedRef.current) {
      const edit = localEditSeqRef.current;
      if (saved || !hasUnstoredEdit()) setLocalSaveFailure(null);
      else {
        // Panning retries the write too. Only a new edit reopens a dismissed warning.
        setLocalSaveFailure((prev) => (prev?.edit === edit ? prev : { edit, dismissed: false }));
      }
    }
    return saved;
  }, [blank, canUpdateCache, checking, getCurrentPersistHash, hasUnstoredEdit, projectId, wasDeleted]);

  // Debounced localStorage cache. Viewport/selection still persist locally without
  // re-hashing during render; dirty detection runs lazily on the debounced write boundary.
  useEffect(() => {
    if (!isHydrated) return;

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }

    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (pendingAdoptedHashRef.current !== null) return;
      const nextState = extractCanvasState(latestStateRef.current);
      const stateEditSeq = localEditSeqRef.current;
      let persistDirty = !hasInitialReconciledRef.current && isUnsentDraft();
      if (hasInitialReconciledRef.current) {
        const currentHash = getCurrentPersistHash();
        const suppressUnmodifiedCache =
          suppressUnmodifiedCacheSaveRef.current &&
          lastSavedHashRef.current == null &&
          currentHash === initialLocalHashRef.current;
        persistDirty = !suppressUnmodifiedCache && currentHash !== lastSavedHashRef.current;
        if (!persistDirty && !convexSaveInFlightRef.current && currentHash === lastSavedHashRef.current) {
          lastCleanPersistSnapshotRef.current = latestPersistSnapshotRef.current;
          pendingConvexStateRef.current = null;
          if (convexSaveTimerRef.current) {
            clearTimeout(convexSaveTimerRef.current);
            convexSaveTimerRef.current = null;
          }
        }
      }
      if (cacheLocalDraft(nextState, persistDirty)) {
        persistedLocalEditSeqRef.current = Math.max(
          persistedLocalEditSeqRef.current,
          stateEditSeq,
        );
      }
    }, LOCAL_CANVAS_SAVE_DEBOUNCE_MS);

    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    cacheLocalDraft,
    getCurrentPersistHash,
    isHydrated,
    isUnsentDraft,
    persistSnapshot,
    reducerState.viewport,
    reducerState.selection,
    reducerState.prompt.isOpen,
    reducerState.prompt.splitRatio,
  ]);

  // Convex save: dirty-fingerprint only, trailing debounce, never on remote apply.
  // U-01 / Perf #3: Depends on O(1) `persistSnapshot` (NOT full `reducerState`, viewport,
  // or selection) and defers full-canvas `hashCanvasPersistState` until debounce/flush
  // boundaries so drag/resize/typing frames run zero synchronous serialization.
  useEffect(() => {
    if (!isHydrated) return;

    const pendingAdoptedHash = pendingAdoptedHashRef.current;
    if (pendingAdoptedHash !== null) {
      const currentHash = getCurrentPersistHash();
      if (currentHash !== pendingAdoptedHash) {
        // Adopted remote state has not committed to React state yet; keep saves paused
        // without consuming `pendingAdoptedHashRef` on the stale render.
        pendingConvexStateRef.current = null;
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
        return;
      }

      // Adopted remote state has committed; clear the gate, sync lastSavedHashRef,
      // cancel any queued save/retry, and return without scheduling a save.
      pendingAdoptedHashRef.current = null;
      decideConvexSaveAfterStateChange({
        source: "remote-apply",
        persistHash: currentHash,
        lastSavedHash: lastSavedHashRef.current,
      });
      lastSavedHashRef.current = currentHash;
      lastCleanPersistSnapshotRef.current = persistSnapshot;
      pendingConvexStateRef.current = null;
      resetConvexRetryState();
      if (convexSaveTimerRef.current) {
        clearTimeout(convexSaveTimerRef.current);
        convexSaveTimerRef.current = null;
      }
      return;
    }

    if (
      suppressUnmodifiedCacheSaveRef.current &&
      lastSavedHashRef.current == null
    ) {
      const currentHash = getCurrentPersistHash();
      if (currentHash === initialLocalHashRef.current) {
        pendingConvexStateRef.current = null;
        if (convexSaveTimerRef.current) {
          clearTimeout(convexSaveTimerRef.current);
          convexSaveTimerRef.current = null;
        }
        return;
      }
    }
    suppressUnmodifiedCacheSaveRef.current = false;

    if (
      persistSnapshot === lastCleanPersistSnapshotRef.current &&
      pendingConvexStateRef.current === null
    ) {
      return;
    }

    const nextState = extractCanvasState(latestStateRef.current);
    pendingConvexStateRef.current = nextState;
    pendingConvexEditSeqRef.current = localEditSeqRef.current;

    if (!convexSyncEnabled || !hasInitialReconciledRef.current) {
      return;
    }

    // A fresh local edit (or newly reconciled dirty state) resets transient retry backoff.
    resetConvexRetryState();
    if (convexWriteBlockedRef.current) {
      return;
    }
    if (convexPermanentErrorRef.current) {
      // Dismissing a permanent error hides the notice until the next edit.
      // Keep manual retry available without automatically repeating the write.
      setSaveFailure("visible");
      return;
    }

    if (convexSaveTimerRef.current) {
      clearTimeout(convexSaveTimerRef.current);
    }
    // The builder asks for something, then switches to their agent. Save it before the agent looks.
    const asksAgent =
      persistSnapshot.agentDirections !== lastCleanPersistSnapshotRef.current?.agentDirections;
    convexSaveTimerRef.current = setTimeout(() => {
      convexSaveTimerRef.current = null;
      if (convexSaveInFlightRef.current) return;
      const currentHash = getCurrentPersistHash();
      const decision = decideConvexSaveAfterStateChange({
        source: "local",
        persistHash: currentHash,
        lastSavedHash: lastSavedHashRef.current,
      });
      if (!decision.schedule) {
        if (lastSavedHashRef.current != null && currentHash === lastSavedHashRef.current) {
          lastCleanPersistSnapshotRef.current = latestPersistSnapshotRef.current;
          pendingConvexStateRef.current = null;
        }
        return;
      }
      void flushConvexSave();
    }, pendingEmbedPicks.current.size || asksAgent ? LOCAL_CANVAS_SAVE_DEBOUNCE_MS : CONVEX_SAVE_DEBOUNCE_MS);
  }, [
    convexSyncEnabled,
    flushConvexSave,
    getCurrentPersistHash,
    initialReconciledProjectId,
    isHydrated,
    persistSnapshot,
    projectId,
    remoteApplySeq,
    resetConvexRetryState,
  ]);

  const flushLocalAndConvexNow = useCallback(
    (forceLocalWrite = false) => {
      if (!hasHydratedRef.current || hydratedProjectRef.current !== projectId) return;

      const hadPendingLocalSave = saveTimerRef.current !== null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (convexSaveTimerRef.current) {
        clearTimeout(convexSaveTimerRef.current);
        convexSaveTimerRef.current = null;
      }
      clearConvexRetryTimer();

      // A remote adoption is still waiting to commit to React state; the adopted state was
      // already written synchronously to localStorage and must not be overwritten with stale state.
      if (pendingAdoptedHashRef.current !== null) return;

      const nextState = extractCanvasState(latestStateRef.current);
      const stateEditSeq = localEditSeqRef.current;
      let persistDirty = !hasInitialReconciledRef.current && isUnsentDraft();
      if (hasInitialReconciledRef.current) {
        const currentHash = getCurrentPersistHash();
        const suppressUnmodifiedCache =
          suppressUnmodifiedCacheSaveRef.current &&
          lastSavedHashRef.current == null &&
          currentHash === initialLocalHashRef.current;
        persistDirty = !suppressUnmodifiedCache && currentHash !== lastSavedHashRef.current;
      }

      if (forceLocalWrite || hadPendingLocalSave || persistDirty) {
        if (cacheLocalDraft(nextState, persistDirty)) {
          persistedLocalEditSeqRef.current = Math.max(
            persistedLocalEditSeqRef.current,
            stateEditSeq,
          );
        }
      }

      if (
        persistDirty &&
        !convexRetryExhaustedRef.current &&
        convexSyncEnabled &&
        convexProjectId &&
        hasInitialReconciledRef.current
      ) {
        pendingConvexStateRef.current = nextState;
        pendingConvexEditSeqRef.current = stateEditSeq;
        void flushConvexSave();
      }
    },
    [
      cacheLocalDraft,
      clearConvexRetryTimer,
      convexProjectId,
      convexSyncEnabled,
      flushConvexSave,
      getCurrentPersistHash,
      isUnsentDraft,
      projectId,
    ],
  );

  const queueEmbedPick = useCallback((pick: EmbedOptionPick, onSaved: PendingEmbedPick["onSaved"]) => {
    const existing = pendingEmbedPicks.current.get(pick.directionId);
    const samePick = existing?.pick.optionId === pick.optionId &&
      existing.pick.pickedOptionMessageId === pick.pickedOptionMessageId;
    if (failedPicks.length && !convexSaveInFlightRef.current && !shouldPromptExternalReload(
      appliedRemoteRevisionRef.current, remoteRevisionRef.current,
    )) {
      // Only a deliberate retry can lift a terminal failure. Use the latest draft,
      // including unrelated edits made since the original attempt.
      convexWriteBlockedRef.current = false;
      convexPermanentErrorRef.current = false;
      resetConvexRetryState();
      if (samePick) flushLocalAndConvexNow();
    }
    if (samePick) return existing.confirmationId;
    const dir = latestStateRef.current.agentDirections?.find((d) => d.id === pick.directionId);
    if (!dir) return undefined;
    if (
      !existing && dir.status === "picked" &&
      dir.pickedOptionId === pick.optionId &&
      dir.pickedOptionMessageId === pick.pickedOptionMessageId
    ) return undefined;
    const confirmationId = crypto.randomUUID();
    pendingEmbedPicks.current.set(pick.directionId, { pick, confirmationId, onSaved });
    return confirmationId;
  }, [failedPicks, flushLocalAndConvexNow, resetConvexRetryState]);

  // Flush pending dirty save on unmount (HMR, navigation) so state is never lost.
  useEffect(() => {
    return () => {
      flushLocalAndConvexNow(true);
    };
  }, [flushLocalAndConvexNow]);

  // B-08: Synchronously flush pending localStorage/Convex writes on pagehide or tab hide
  // so deletions or edits made right before closing the tab are never lost.
  useEffect(() => {
    const handlePageHide = () => {
      flushLocalAndConvexNow();
      if (unprotectedGuest?.retry()) setUnprotectedGuest(null);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        handlePageHide();
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [flushLocalAndConvexNow, unprotectedGuest]);

  // Both the Home link and the browser must ask before closing the only
  // copy of an edit. A download request may still be cancelled.
  const onlyCopy = recovery && !recovery.stored ? recovery : null;
  const flushLocalDraft = useCallback(() => {
    if (wasDeleted()) return true;
    const guestSafe = !unprotectedGuest || unprotectedGuest.retry();
    if (unprotectedGuest && (guestSafe || unprotectedGuest.dismissed)) {
      setUnprotectedGuest(guestSafe ? null : { ...unprotectedGuest, dismissed: false });
    }
    if (onlyCopy?.dismissed) setRecovery({ ...onlyCopy, dismissed: false });
    if (hasUnstoredEdit()) {
      flushLocalAndConvexNow(true);
      if (hasUnstoredEdit()) {
        setLocalSaveFailure({ edit: localEditSeqRef.current, dismissed: false });
        return false;
      }
    }
    return guestSafe && !onlyCopy;
  }, [flushLocalAndConvexNow, hasUnstoredEdit, onlyCopy, unprotectedGuest, wasDeleted]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (flushLocalDraft()) return;
      event.preventDefault();
      event.returnValue = true; // Older browsers ignore preventDefault here.
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [flushLocalDraft]);

  // A pointer gesture or inline text edit ended, or a release was missed.
  // Apply a remote change that was waiting for it.
  const applyHeldRemote = useCallback((options?: { fromPointerRelease?: boolean }) => {
    const hold = gestureHoldRef.current;
    const wasWaiting = options?.fromPointerRelease
      ? hold.release()
      : !hold.active() && hold.consumeWaiting();
    if (!wasWaiting) return;
    if (heldApplyTimerRef.current != null) window.clearTimeout(heldApplyTimerRef.current);
    // Let the gesture's own pointer-up or blur handler, and the render it causes, finish first.
    heldApplyTimerRef.current = window.setTimeout(() => {
      heldApplyTimerRef.current = null;
      // Another path may have applied it meanwhile. Applying twice would hide a conflict toast.
      if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
        applyNewerRemoteRef.current();
      }
    }, 50);
  }, []);

  // Apply the newest remote revision. With unsaved local edits, merge per canvas item and
  // per node (`mergeCanvasStates`) against the state in Convex, so an agent write never
  // discards them. Returns true when it applied or queued something. `decideRemoteApply` says
  // when it must not run: no newer document, a save on the wire (its result path decides), or
  // a master edit open (the reducer ignores a remote apply then; recording the revision as
  // applied would let the next save overwrite the agent's write).
  const applyNewerRemote = useCallback((): boolean => {
    if (!hasInitialReconciledRef.current || wasDeleted()) return false;
    const doc = remoteDocRef.current;
    if (!doc?.state) return false;
    if (appliedRemoteRevisionRef.current != null && doc.revision <= appliedRemoteRevisionRef.current) {
      return false;
    }
    if (convexSaveInFlightRef.current) return false;
    if (latestStateRef.current.masterEditSession) return false;
    // Never apply in the middle of a drag, resize, marquee, or inline text edit.
    // applyHeldRemote applies it once the interaction ends.
    if (gestureHoldRef.current.active() || isEditingContentEditable()) {
      gestureHoldRef.current.hold();
      return true;
    }

    const base = lastSyncedStateRef.current;
    const localState = extractCanvasState(latestStateRef.current);
    const decision = decideRemoteApply({
      remoteDoc: doc,
      appliedRevision: appliedRemoteRevisionRef.current,
      saveInFlight: !!convexSaveInFlightRef.current,
      masterEditOpen: latestStateRef.current.masterEditSession != null,
      localState,
      base,
      lastSavedHash: lastSavedHashRef.current,
    });
    if (!decision.apply) return false;
    const { conflicts, needsSave, remoteState, remoteHash } = decision;
    const nextState = keepLocalViewState(decision.nextState, localState);

    convexWriteBlockedRef.current = false;
    convexPermanentErrorRef.current = false;
    resetConvexRetryState();
    lastSavedHashRef.current = remoteHash;
    lastSyncedStateRef.current = remoteState;
    pendingConvexStateRef.current = null;
    if (convexSaveTimerRef.current) {
      clearTimeout(convexSaveTimerRef.current);
      convexSaveTimerRef.current = null;
    }
    appliedRemoteRevisionRef.current = doc.revision;
    convexRevisionRef.current = doc.revision;
    suppressUnmodifiedCacheSaveRef.current = false;
    // Skip the echo save only when nothing local is left to send, gated by target hash commit.
    pendingAdoptedHashRef.current = needsSave ? null : hashCanvasPersistState(nextState);
    lastCleanPersistSnapshotRef.current = null;
    setRemoteApplySeq((seq) => seq + 1);
    dispatch({
      type: "APPLY_REMOTE_STATE",
      state: nextState,
      rebase: base
        ? {
            baseItems: base.items,
            remoteItems: remoteState.items,
            baseComponents: base.components,
            remoteComponents: remoteState.components,
            baseVariables: base.variables,
            remoteVariables: remoteState.variables,
          }
        : undefined,
    });
    // Persist the matching body first and stamp sync metadata ONLY when the stored cache
    // matches; when storage is full, clear the stale cache so reload adopts Convex cleanly.
    const remoteTimestamp = doc.lastSavedAt || doc.updatedAt;
    const nextHash = hashCanvasPersistState(stripCanvasForPersistence(nextState));
    const syncedCache = canUpdateCache(doc.revision) && syncLocalCanvasCache(
      projectId,
      nextState,
      needsSave
        ? {
            revision: doc.revision,
            cloudId: convexProjectId ?? undefined,
            savedAt: Math.max(Date.now(), remoteTimestamp + 1),
            source: "local",
          }
        : {
            revision: doc.revision,
            cloudId: convexProjectId ?? undefined,
            savedAt: remoteTimestamp,
            source: "remote",
          },
      { expectedHash: nextHash, clearOnFailure: true },
    );
    if (syncedCache) knownDraft.current = loadCanvasSyncMetadata(projectId);
    persistedLocalEditSeqRef.current = syncedCache ? localEditSeqRef.current : 0;

    // Only items that now show the agent's version are reported; for
    // `remote-deleted-local-edited` the designer's version is the one kept.
    const replaced = conflicts.filter((conflict) => conflict.kind === "both-edited");
    if (replaced.length > 0) {
      const backedUp = backupConflictItems(projectId, doc.revision, replaced);
      setMergeConflicts((current) => ({
        conflicts: [...current.conflicts, ...replaced],
        backupFailed: current.backupFailed || !backedUp,
      }));
    }
    setExternalUpdateVisible(false);
    return true;
  }, [canUpdateCache, convexProjectId, projectId, resetConvexRetryState, wasDeleted]);

  useEffect(() => {
    applyNewerRemoteRef.current = applyNewerRemote;
  }, [applyNewerRemote]);

  // Feed pointer and focusout events to the gesture hold, and apply a waiting remote change
  // once the drag, resize, marquee, or inline text edit finishes.
  useEffect(() => {
    const hold = gestureHoldRef.current;
    const press = () => hold.press();
    const move = (event: PointerEvent) => {
      if (!hold.isDown()) return;
      // Moving with no button held means the release happened where this window could not see it.
      if (event.buttons === 0) applyHeldRemote({ fromPointerRelease: true });
      else hold.touch();
    };
    const release = () => applyHeldRemote({ fromPointerRelease: true });
    const focusOut = () => {
      if (hold.isWaiting()) applyHeldRemote();
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", release);
    window.addEventListener("focusout", focusOut, true);
    // A release or blur that was never seen: once the hold has gone quiet, apply.
    const quietCheck = window.setInterval(() => {
      if (hold.isDown() && !hold.active()) {
        applyHeldRemote({ fromPointerRelease: true });
      } else if (hold.isWaiting() && !hold.active() && !isEditingContentEditable()) {
        applyHeldRemote();
      }
    }, 2000);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", release);
      window.removeEventListener("focusout", focusOut, true);
      window.clearInterval(quietCheck);
      if (heldApplyTimerRef.current != null) window.clearTimeout(heldApplyTimerRef.current);
    };
  }, [applyHeldRemote]);

  // When a master-edit session ends, apply the remote revision that waited for it.
  // Declared after the effects that keep latestStateRef and applyNewerRemoteRef current.
  useEffect(() => {
    if (masterEditActive || !hasInitialReconciledRef.current) return;
    if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
      applyNewerRemoteRef.current();
    }
  }, [masterEditActive]);

  // Auto-apply newer Convex revisions from agents, merging unsaved local edits.
  // Toast only when master-edit would make an apply unsafe or the merge hit a conflict.
  useEffect(() => {
    if (!convexSyncEnabled || !remoteDoc || !hasInitialReconciledRef.current) return;
    if (!shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteDoc.revision)) {
      return;
    }

    // A save is on the wire: its result decides. The conflict branch calls applyNewerRemote.
    if (convexSaveInFlightRef.current) return;
    // Applying mid master-edit would close the session; ask first.
    if (latestStateRef.current.masterEditSession) {
      setExternalUpdateVisible(true);
      return;
    }
    if (!applyNewerRemote()) setExternalUpdateVisible(true);
  }, [applyNewerRemote, convexSyncEnabled, projectId, remoteDoc, remoteDoc?.revision]);

  useEffect(() => {
    if (!convexSyncEnabled || !convexProjectId) return;

    function onFocus() {
      if (
        !convexSaveInFlightRef.current &&
        remoteDoc &&
        shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteDoc.revision)
      ) {
        setExternalUpdateVisible(true);
      }
    }

    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [convexProjectId, convexSyncEnabled, remoteDoc, remoteDoc?.revision]);

  const handleExternalReload = useCallback(() => {
    // Nothing can be applied during a master-edit session. Keep the toast, so the designer
    // still sees that a change is waiting. It is applied when the session ends.
    if (latestStateRef.current.masterEditSession) return;
    if (!applyNewerRemote()) setExternalUpdateVisible(false);
  }, [applyNewerRemote]);

  const dispatchGuarded = useCallback((action: CanvasAction) => {
    if (isCanvasUserEditAction(action)) {
      pendingAdoptedHashRef.current = null;
      suppressUnmodifiedCacheSaveRef.current = false;
      if (hasHydratedRef.current && !hasInitialReconciledRef.current) {
        hasPreReconcileUserEditRef.current = true;
        if (onGuestEdit || (blank && cached.cloudId)) {
          guestEdit.current = true;
          onGuestEdit?.();
        }
      }
    }
    if (action.type === "UNDO" || action.type === "REDO") {
      if (
        !convexSaveInFlightRef.current &&
        shouldBlockLocalPersistForNewerRemote({
          localAppliedRevision: appliedRemoteRevisionRef.current,
          remoteRevision: remoteRevisionRef.current,
        })
      ) {
        convexWriteBlockedRef.current = true;
        setExternalUpdateVisible(true);
      }
    }
    dispatch(action);
  }, [blank, cached.cloudId, onGuestEdit]);

  const authorship = authorshipFromCanvasDocument(remoteDoc);
  const livePresence = formatAgentPresence(authorship, presenceNowMs);
  const presence =
    presencePreview === "chip" && !livePresence.visible
      ? { visible: true, headline: "Agent updated canvas", meta: "rev 12 · just now" }
      : livePresence;
  // Toast rule: while conflicts are present the toast reports the merge, with "OK".
  // Otherwise it says a newer revision is waiting (`externalUpdateVisible`), with "Reload".
  const showMergeConflicts = mergeConflicts.conflicts.length > 0;
  const toastMessage = showMergeConflicts
    ? describeMergeConflicts(mergeConflicts.conflicts, !mergeConflicts.backupFailed)
    : externalUpdateToastCopy(
        authorship.lastWriter ?? (presencePreview === "toast" ? "agent" : null),
      );
  const toastVisible = showMergeConflicts || externalUpdateVisible || presencePreview === "toast";
  const warnGuest = unprotectedGuest?.dismissed === false && localSaveFailure?.dismissed !== false;

  useEffect(() => {
    if (!presence.visible) return;
    const id = window.setInterval(() => setPresenceNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [presence.visible, authorship.lastAgentAt]);

  // Reset designer selection dedupe key whenever the active Convex project changes.
  useEffect(() => {
    lastPublishedSelectionKeyRef.current = null;
    if (designerSelectionTimerRef.current) {
      clearTimeout(designerSelectionTimerRef.current);
      designerSelectionTimerRef.current = null;
    }
  }, [convexProjectId, projectId]);

  // Debounce-publish the designer's selection to canvasPresence (never writes canvasDocuments).
  useEffect(() => {
    if (!convexSyncEnabled || !convexProjectId) return;

    const activeItemId = reducerState.selection.activeItemId ?? null;
    const selectedNodeId = reducerState.selection.selectedNodeId ?? null;
    const selectedNodeIds = reducerState.selection.selectedNodeIds ?? [];
    const selectedItemIds = reducerState.selection.selectedItemIds ?? [];
    const key = JSON.stringify({
      activeItemId,
      selectedNodeId,
      selectedNodeIds,
      selectedItemIds,
    });
    if (key === lastPublishedSelectionKeyRef.current) return;

    if (designerSelectionTimerRef.current) {
      clearTimeout(designerSelectionTimerRef.current);
    }

    designerSelectionTimerRef.current = setTimeout(() => {
      designerSelectionTimerRef.current = null;
      if (wasDeleted()) return;
      lastPublishedSelectionKeyRef.current = key;
      void upsertDesignerSelectionMutation({
        projectId: convexProjectId,
        activeItemId,
        selectedNodeId,
        selectedNodeIds,
        selectedItemIds,
      }).catch(() => {
        if (lastPublishedSelectionKeyRef.current === key) {
          lastPublishedSelectionKeyRef.current = null;
        }
      });
    }, DESIGNER_SELECTION_DEBOUNCE_MS);

    return () => {
      if (designerSelectionTimerRef.current) {
        clearTimeout(designerSelectionTimerRef.current);
        designerSelectionTimerRef.current = null;
      }
    };
  }, [
    convexProjectId,
    convexSyncEnabled,
    reducerState.selection,
    upsertDesignerSelectionMutation,
    wasDeleted,
  ]);

  const rawAgentPresence = (canvasPresence?.agent ?? null) as AgentPresenceSelection | null;

  // Schedule a single wake-up when the current agent presence row expires.
  useEffect(() => {
    if (!rawAgentPresence) return;
    const nowMs = Date.now();
    setSelectionPresenceNowMs(nowMs);
    const remainingMs = rawAgentPresence.expiresAt - nowMs;
    if (remainingMs <= 0) return;
    const timer = window.setTimeout(() => {
      setSelectionPresenceNowMs(Date.now());
    }, remainingMs + 50);
    return () => window.clearTimeout(timer);
  }, [rawAgentPresence]);

  const agentPresence = useMemo<AgentPresenceSelection | null>(() => {
    if (!rawAgentPresence) return null;
    if (rawAgentPresence.expiresAt <= selectionPresenceNowMs) return null;
    const hasTarget = Boolean(
      rawAgentPresence.activeItemId ||
        rawAgentPresence.selectedNodeId ||
        (rawAgentPresence.selectedNodeIds && rawAgentPresence.selectedNodeIds.length > 0) ||
        (rawAgentPresence.selectedItemIds && rawAgentPresence.selectedItemIds.length > 0),
    );
    return hasTarget ? rawAgentPresence : null;
  }, [rawAgentPresence, selectionPresenceNowMs]);

  const canvasState = useMemo(() => extractCanvasState(reducerState), [reducerState]);

  const initialReconcileDone = initialReconciledProjectId === projectId;
  // Without sync, without an account or without a cloud copy, this browser's copy is the saved one.
  // The server also knows nobody while an expired sign-in refreshes, but the token is still here then.
  const noCloudCopy =
    !isConvexCanvasSyncConfigured() || signedOut || (projectLookedUp && !convexProjectId);
  const savedCanvasLoaded = isHydrated && (initialReconcileDone || noCloudCopy);
  const projectUnavailable = blank && !!ownerId;
  const savedCanvasFailed = remoteError !== null;
  // Someone who asked again hears how it goes, even with this browser's copy on the canvas.
  const waitsForSavedCanvas =
    isHydrated && !savedCanvasLoaded && (openedEmpty || savedCanvasFailed || askedAgainFor === projectId);
  const savedCanvasWait = useMemo<SavedCanvasWait | null>(
    () => (waitsForSavedCanvas ? { failed: savedCanvasFailed, retry: readRemoteAgain } : null),
    [readRemoteAgain, savedCanvasFailed, waitsForSavedCanvas],
  );

  const contextValue: CanvasContextValue = useMemo(
    () => ({
      state: canvasState,
      dispatch: dispatchGuarded,
      flushLocalDraft,
      queueEmbedPick,
      canUndo: canUndoState(reducerState),
      canRedo: canRedoState(reducerState),
      agentPresence,
      isHydrated,
      initialReconcileDone,
      savedCanvasLoaded,
      projectUnavailable,
      savedCanvasWait,
    }),
    [agentPresence, canvasState, dispatchGuarded, flushLocalDraft, initialReconcileDone, isHydrated, projectUnavailable, queueEmbedPick, reducerState, savedCanvasLoaded, savedCanvasWait],
  );

  const cloudRemoved = removed?.slug === projectId && (!ownerId || ownerId === removed.ownerId) &&
    (!convexProjectId || convexProjectId === removed.projectId);
  if (replaced) return <ClosedCanvas />;
  if (cloudRemoved || (localRemoved && !convexProjectId)) {
    return <main role="alert">
      <h1>This project was deleted</h1>
      <a href="/home">View my projects</a>
    </main>;
  }
  // Other failures on an already open canvas belong to the page's error screen.
  if (remoteError && initialReconcileDone) throw remoteError;
  return (
    <CanvasStoreProvider state={canvasState} dispatch={dispatchGuarded}>
      <CanvasContext.Provider value={contextValue}>
        <FailedEmbedPicksContext.Provider value={failedPicks}>
          {children}
        </FailedEmbedPicksContext.Provider>
        <AgentCanvasPresence
          visible={presence.visible}
          revision={authorship.lastAgentRevision}
          headline={presence.headline}
          meta={presence.meta}
        />
        {recovery && recovery.ownerId === ownerId && recovery.cloudId === convexProjectId && (
          <ExternalCanvasUpdateToast
            visible={!recovery.dismissed && !toastVisible && saveFailure !== "visible" &&
              localSaveFailure?.dismissed !== false && !warnGuest && !failedPicks.length}
            message={recovery.requested
              ? "Check that the draft file was saved before leaving. If you cancelled, download it again."
              : recovery.stored
              ? "The online canvas changed. Your unsent draft is backed up in this browser."
              : "The online canvas changed. This browser couldn’t back up your draft. Download it before leaving."}
            actionLabel="Download draft"
            onReload={() => {
              if (wasDeleted()) return;
              const file = new Blob([JSON.stringify(recovery.state)], { type: "application/json" });
              const link = document.createElement("a");
              link.href = URL.createObjectURL(file);
              link.download = "Studio canvas draft.json";
              link.click();
              window.setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
              setRecovery(recovery.stored ? null : { ...recovery, requested: true });
            }}
            onConfirmSaved={recovery.requested ? () => setRecovery(null) : undefined}
            onDismiss={() => setRecovery(recovery.stored ? null : { ...recovery, dismissed: true })}
          />
        )}
        <ExternalCanvasUpdateToast
          visible={(localSaveFailure?.dismissed === false || warnGuest) && !toastVisible && saveFailure !== "visible" && failedPicks.length === 0}
          message={warnGuest
            ? "This browser couldn’t protect an older local copy. Allow site data or free up storage, then retry before leaving."
            : checking
            ? "Your latest changes aren’t saved. Wait for Studio to check this project before leaving."
            : "Your latest changes aren’t saved. Allow site data or free up storage, then retry before leaving."}
          actionLabel="Retry"
          onReload={() => flushLocalDraft()}
          onDismiss={() => {
            if (warnGuest) setUnprotectedGuest({ ...unprotectedGuest, dismissed: true });
            else setLocalSaveFailure((prev) => prev && { ...prev, dismissed: true });
          }}
        />
        <ExternalCanvasUpdateToast
          visible={saveFailure === "visible" && !toastVisible && failedPicks.length === 0}
          message="Couldn’t sync canvas changes"
          actionLabel="Retry"
          onReload={() => {
            if (shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current)) {
              setExternalUpdateVisible(true);
              return;
            }
            convexWriteBlockedRef.current = false;
            convexPermanentErrorRef.current = false;
            resetConvexRetryState();
            flushLocalAndConvexNow();
          }}
          onDismiss={() => setSaveFailure("dismissed")}
        />
        <ExternalCanvasUpdateToast
          visible={toastVisible}
          message={toastMessage}
          actionLabel={showMergeConflicts ? "OK" : "Reload"}
          onReload={() => {
            setPresencePreview((current) => (current === "toast" ? null : current));
            if (showMergeConflicts) {
              // OK acknowledges the merge. A newer revision that is still waiting (master edit
              // open, or saving blocked) keeps the standard toast up; otherwise it hides.
              setMergeConflicts({ conflicts: [], backupFailed: false });
              setExternalUpdateVisible(
                convexWriteBlockedRef.current ||
                  shouldPromptExternalReload(appliedRemoteRevisionRef.current, remoteRevisionRef.current),
              );
              return;
            }
            handleExternalReload();
          }}
          onDismiss={() => {
            setPresencePreview((current) => (current === "toast" ? null : current));
            // A dismissed toast must never leave the tab unable to save.
            if (convexWriteBlockedRef.current) applyNewerRemote();
            setMergeConflicts({ conflicts: [], backupFailed: false });
            setExternalUpdateVisible(false);
          }}
        />
      </CanvasContext.Provider>
    </CanvasStoreProvider>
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

function isEditingContentEditable(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  return active instanceof HTMLElement && active.isContentEditable;
}

const conflictBackupKey = (projectId: string) => `studio-os:canvas-conflict-backup:${projectId}`;

type DraftRecovery = {
  ownerId: string; cloudId: string; state: UnifiedCanvasState;
  stored: boolean; requested?: boolean; dismissed?: boolean;
};

/** Reuse the bounded conflict list so project deletion and sign-out remove
 * these copies too. Only the matching account can download a draft. */
function recoverDraft(
  projectId: string,
  ownerId: string,
  cloudId: string,
  draft?: { state: UnifiedCanvasState; revision: number },
): DraftRecovery | null {
  const key = conflictBackupKey(projectId);
  try {
    const raw = window.localStorage.getItem(key);
    if (draft) {
      const entry = {
        ...conflictBackupEntry(draft.revision, [], Date.now()),
        ownerId, cloudId, draft: draft.state,
      };
      window.localStorage.setItem(key, JSON.stringify(nextConflictBackupValue(raw, entry)));
      return { ownerId, cloudId, state: draft.state, stored: true };
    }
    const entries: unknown = raw && JSON.parse(raw);
    if (Array.isArray(entries)) {
      const entry = entries.findLast(item => item?.ownerId === ownerId && item.cloudId === cloudId);
      if (isValidRemoteCanvasState(entry?.draft)) return { ownerId, cloudId, state: entry.draft, stored: true };
    }
  } catch {
    if (draft) return { ownerId, cloudId, state: draft.state, stored: false };
  }
  return null;
}

/** Append the designer's versions of items the agent also changed. */
function backupConflictItems(
  projectId: string,
  remoteRevision: number,
  conflicts: CanvasMergeConflict[],
): boolean {
  const key = conflictBackupKey(projectId);
  try {
    const entry = conflictBackupEntry(remoteRevision, conflicts, Date.now());
    const previous = window.localStorage.getItem(key);
    try {
      window.localStorage.setItem(key, JSON.stringify(nextConflictBackupValue(previous, entry)));
    } catch {
      // Storage full: drop the older entries and keep this one.
      window.localStorage.setItem(key, JSON.stringify(nextConflictBackupValue(previous, entry, 1)));
    }
    return true;
  } catch {
    return false;
  }
}

function extractCanvasState(state: CanvasReducerState): UnifiedCanvasState {
  const { history: _, ...canvasState } = state;
  return canvasState;
}
