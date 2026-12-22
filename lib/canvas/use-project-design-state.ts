"use client";

// Write-through for project design state (taste profile + design tokens).
// localStorage project state stays the cache; when signed in, Convex
// `projectDesignState` is the copy agents read (`convex/designState.ts`).

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { isDefaultDesignTokens } from "@/lib/agent/default-design-tokens";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { sanitizeConvexValue } from "@/lib/convex/sanitize-value";
import {
  getProjectState,
  PROJECT_STATE_UPDATED_EVENT,
  upsertProjectState,
} from "@/lib/project-store";
import type { TasteProfile } from "@/types/taste-profile";
import { isConvexCanvasSyncConfigured } from "./canvas-convex-sync";
import { useConvexProjectIdStatus } from "./use-convex-project-id";

export type CanvasCloudSyncStatus = "cloud" | "local" | "pending";

/**
 * Exhaustive 3-valued cloud sync status for a canvas project:
 * - `"cloud"`: generation itself is server-backed, OR Convex is configured with
 *   a signed-in user and a confirmed Convex project ID (matching `CanvasProvider`).
 * - `"local"`: Convex is unconfigured, user is confirmed signed out (`null`), or
 *   the project lookup confirmed this project does not exist in Convex (`null`).
 * - `"pending"`: Convex is configured and either `currentUser` or the Convex
 *   project lookup (`getBySlug` / `listMine`) has not settled yet (`undefined`).
 */
export function resolveCanvasCloudSyncStatus(params: {
  convexConfigured: boolean;
  currentUser: unknown;
  convexProjectId: string | null | undefined;
  generationServerBacked?: boolean;
}): CanvasCloudSyncStatus {
  if (params.generationServerBacked === true) {
    return "cloud";
  }
  if (!params.convexConfigured) {
    return "local";
  }
  if (params.currentUser === null) {
    return "local";
  }
  if (params.currentUser === undefined) {
    return "pending";
  }
  if (params.convexProjectId === null) {
    return "local";
  }
  if (params.convexProjectId === undefined) {
    return "pending";
  }
  return Boolean(params.currentUser) && Boolean(params.convexProjectId) ? "cloud" : "local";
}

export type DesignStatePatch = {
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
};

/** Sanitizes `v.any()` design-state fields before crossing the Convex wire. */
export function sanitizeDesignStatePatch(patch: DesignStatePatch): DesignStatePatch {
  const sanitized: DesignStatePatch = {};
  if (patch.tasteProfile !== undefined) {
    sanitized.tasteProfile =
      patch.tasteProfile === null ? null : sanitizeConvexValue(patch.tasteProfile);
  }
  if (patch.designTokens !== undefined) {
    sanitized.designTokens =
      patch.designTokens === null ? null : sanitizeConvexValue(patch.designTokens);
  }
  return sanitized;
}

type RemoteDesignState = {
  tasteProfile: TasteProfile | null;
  designTokens: DesignSystemTokens | null;
} | null;

type HeldDesignState = {
  projectId: string | null;
  tasteProfile: TasteProfile | null;
  designTokens: DesignSystemTokens | null;
};

const NOTHING_HELD: HeldDesignState = { projectId: null, tasteProfile: null, designTokens: null };

/**
 * Saves on their way to the server, per Convex project and shared by every panel in this tab.
 * Until they land, the server's copy is older than the one on screen. Convex delivers a save's
 * own result before it settles the save.
 */
const savesInFlight = new Map<string, number>();
const saveListeners = new Set<() => void>();

function countSave(convexProjectId: string, change: 1 | -1) {
  savesInFlight.set(convexProjectId, (savesInFlight.get(convexProjectId) ?? 0) + change);
  for (const notify of saveListeners) notify();
}

function subscribeToSaves(notify: () => void) {
  saveListeners.add(notify);
  return () => {
    saveListeners.delete(notify);
  };
}

export function useProjectDesignState(projectId: string | null | undefined) {
  const configured = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const signedIn = configured && Boolean(currentUser);
  const projectLookupEnabled = signedIn && Boolean(projectId);
  const convexProjectLookup = useConvexProjectIdStatus(projectId ?? "", projectLookupEnabled);
  const convexProjectId = convexProjectLookup.projectId;
  const serverBacked = signedIn && Boolean(convexProjectId);
  const cloudSyncStatus: CanvasCloudSyncStatus = !projectId
    ? "local"
    : resolveCanvasCloudSyncStatus({
        convexConfigured: configured,
        currentUser,
        convexProjectId:
          !projectLookupEnabled || convexProjectLookup.isLoading
            ? undefined
            : convexProjectId,
      });
  const remote = useQuery(
    api.designState.get,
    signedIn && convexProjectId ? { projectId: convexProjectId } : "skip",
  ) as RemoteDesignState | undefined;
  const saveDesignState = useMutation(api.designState.save);
  const saving = useSyncExternalStore(
    subscribeToSaves,
    () => Boolean(convexProjectId && savesInFlight.get(convexProjectId)),
    () => false,
  );

  // Nothing until mounted, so the first render matches the server.
  const [held, setHeld] = useState(NOTHING_HELD);
  const { tasteProfile, designTokens } = held.projectId === projectId ? held : NOTHING_HELD;
  const hold = useCallback(
    (patch: DesignStatePatch) =>
      setHeld((current) => (current.projectId === projectId ? { ...current, ...patch } : current)),
    [projectId],
  );

  // Stay reactive to local taste extraction / token updates on this device.
  useEffect(() => {
    if (!projectId) return;
    setHeld({ ...NOTHING_HELD, projectId });
    let lastTasteJson = "null";
    let lastTokensJson = "null";
    const syncLocal = () => {
      const local = getProjectState(projectId).canvas;
      const nextTaste = (local?.tasteProfile as TasteProfile | null) ?? null;
      const nextTokens = (local?.designTokens as DesignSystemTokens | null) ?? null;
      const tasteJson = JSON.stringify(nextTaste);
      const tokensJson = JSON.stringify(nextTokens);
      // A full browser drops the cached copy. Only the server clears a value, below.
      if (nextTaste && tasteJson !== lastTasteJson) hold({ tasteProfile: nextTaste });
      if (nextTokens && tokensJson !== lastTokensJson) hold({ designTokens: nextTokens });
      lastTasteJson = tasteJson;
      lastTokensJson = tokensJson;
    };
    syncLocal();
    window.addEventListener(PROJECT_STATE_UPDATED_EVENT, syncLocal);
    return () => window.removeEventListener(PROJECT_STATE_UPDATED_EVENT, syncLocal);
  }, [hold, projectId]);

  const pushRemote = useCallback(
    (patch: DesignStatePatch) => {
      if (!serverBacked || !convexProjectId) return;
      countSave(convexProjectId, 1);
      void saveDesignState({ projectId: convexProjectId, ...sanitizeDesignStatePatch(patch) })
        .catch((error: unknown) => {
          console.warn("[design-state] Server write failed; kept local cache:", error);
        })
        .finally(() => countSave(convexProjectId, -1));
    },
    [convexProjectId, saveDesignState, serverBacked],
  );

  /** Cache locally, then write through to Convex when signed in. */
  const persistDesignState = useCallback(
    (patch: DesignStatePatch) => {
      if (!projectId) return;
      const canvas: DesignStatePatch = {};
      if (patch.tasteProfile !== undefined) canvas.tasteProfile = patch.tasteProfile;
      if (patch.designTokens !== undefined) canvas.designTokens = patch.designTokens;
      upsertProjectState(projectId, { canvas });
      hold(canvas); // The cache write above can fail when browser storage is full or blocked.
      pushRemote(patch);
    },
    [hold, projectId, pushRemote],
  );

  // Seed the server once per project when remote has nothing, and continuously
  // mirror newer remote taste/tokens into local state across devices & agent runs.
  const lastRemoteRef = useRef<{ projectId: string; state: RemoteDesignState } | null>(null);
  useEffect(() => {
    if (!projectId || !serverBacked || remote === undefined || saving) return;
    const local = getProjectState(projectId).canvas;
    const previous = lastRemoteRef.current?.projectId === projectId ? lastRemoteRef.current : null;
    lastRemoteRef.current = { projectId, state: remote };

    if (!previous) {
      const seed: DesignStatePatch = {};
      if (local?.tasteProfile && !remote?.tasteProfile) {
        seed.tasteProfile = local.tasteProfile as TasteProfile;
      }
      if (
        local?.designTokens &&
        !isDefaultDesignTokens(local.designTokens as DesignSystemTokens) &&
        !remote?.designTokens
      ) {
        seed.designTokens = local.designTokens as DesignSystemTokens;
      }
      if (Object.keys(seed).length > 0) pushRemote(seed);
    }

    // A reconnect sends the same copy again, and this tab can have moved on since.
    const isNew = (key: keyof DesignStatePatch) =>
      JSON.stringify(remote?.[key]) !== JSON.stringify(previous?.state?.[key]);
    const newest: DesignStatePatch = {};
    if (remote?.tasteProfile && isNew("tasteProfile")) newest.tasteProfile = remote.tasteProfile;
    else if (!remote?.tasteProfile && previous?.state?.tasteProfile) newest.tasteProfile = null; // Cleared elsewhere.
    if (remote?.designTokens && isNew("designTokens")) newest.designTokens = remote.designTokens;
    hold(newest);

    const hydrate: Record<string, unknown> = {};
    for (const key of Object.keys(newest) as (keyof DesignStatePatch)[]) {
      if (JSON.stringify(newest[key]) !== JSON.stringify(local?.[key] ?? null)) hydrate[key] = newest[key];
    }
    if (Object.keys(hydrate).length > 0) {
      upsertProjectState(projectId, { canvas: hydrate });
    }
  }, [hold, projectId, pushRemote, remote, saving, serverBacked]);

  return {
    tasteProfile,
    designTokens,
    persistDesignState,
    serverBacked,
    cloudSyncStatus,
    convexProjectId: serverBacked ? (convexProjectId as string) : null,
  };
}
