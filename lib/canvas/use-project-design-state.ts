"use client";

// Write-through for project design state (taste profile + design tokens).
// localStorage project state stays the cache; when signed in, Convex
// `projectDesignState` is the copy agents read (`convex/designState.ts`).

import { useCallback, useEffect, useRef, useState } from "react";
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

export function useProjectDesignState(
  projectId: string | null | undefined,
  options: { onRemoteTaste?: (taste: TasteProfile) => void } = {},
) {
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

  const [tasteProfile, setTasteProfile] = useState<TasteProfile | null>(() =>
    projectId ? ((getProjectState(projectId).canvas?.tasteProfile as TasteProfile | null) ?? null) : null,
  );
  const [designTokens, setDesignTokens] = useState<DesignSystemTokens | null>(() =>
    projectId
      ? ((getProjectState(projectId).canvas?.designTokens as DesignSystemTokens | null) ?? null)
      : null,
  );

  // Stay reactive to local taste extraction / token updates on this device.
  useEffect(() => {
    if (!projectId) {
      setTasteProfile(null);
      setDesignTokens(null);
      return;
    }
    let lastTasteJson: string | null = null;
    let lastTokensJson: string | null = null;
    const syncLocal = () => {
      const local = getProjectState(projectId).canvas;
      const nextTaste = (local?.tasteProfile as TasteProfile | null) ?? null;
      const nextTokens = (local?.designTokens as DesignSystemTokens | null) ?? null;
      const tasteJson = JSON.stringify(nextTaste);
      const tokensJson = JSON.stringify(nextTokens);
      if (tasteJson !== lastTasteJson) {
        lastTasteJson = tasteJson;
        setTasteProfile(nextTaste);
      }
      if (tokensJson !== lastTokensJson) {
        lastTokensJson = tokensJson;
        setDesignTokens(nextTokens);
      }
    };
    syncLocal();
    window.addEventListener(PROJECT_STATE_UPDATED_EVENT, syncLocal);
    return () => window.removeEventListener(PROJECT_STATE_UPDATED_EVENT, syncLocal);
  }, [projectId]);

  const pushRemote = useCallback(
    (patch: DesignStatePatch) => {
      if (!serverBacked || !convexProjectId) return;
      void saveDesignState({ projectId: convexProjectId, ...sanitizeDesignStatePatch(patch) }).catch((error: unknown) => {
        console.warn("[design-state] Server write failed; kept local cache:", error);
      });
    },
    [convexProjectId, saveDesignState, serverBacked],
  );

  /**
   * Cache locally, then write through to Convex when signed in. `localOnly`
   * caches what the server already stored (e.g. taste an engine run derived,
   * which keeps its brief cache key server-side).
   */
  const persistDesignState = useCallback(
    (patch: DesignStatePatch, options: { localOnly?: boolean } = {}) => {
      if (!projectId) return;
      const canvas: Record<string, unknown> = {};
      if (patch.tasteProfile !== undefined) canvas.tasteProfile = patch.tasteProfile;
      if (patch.designTokens !== undefined) canvas.designTokens = patch.designTokens;
      upsertProjectState(projectId, { canvas });
      if (!options.localOnly) pushRemote(patch);
    },
    [projectId, pushRemote],
  );

  // Seed the server once per project when remote has nothing, and continuously
  // mirror newer remote taste/tokens into local state across devices & agent runs.
  const seededProjectRef = useRef<string | null>(null);
  const lastRemoteTasteRef = useRef<string | null>(null);
  const onRemoteTaste = options.onRemoteTaste;
  useEffect(() => {
    if (!projectId || !serverBacked || remote === undefined) return;
    const local = getProjectState(projectId).canvas;

    if (seededProjectRef.current !== projectId) {
      seededProjectRef.current = projectId;
      lastRemoteTasteRef.current = null;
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

    const hydrate: Record<string, unknown> = {};
    if (remote?.tasteProfile) {
      const remoteTasteJson = JSON.stringify(remote.tasteProfile);
      const localTasteJson = JSON.stringify(local?.tasteProfile ?? null);
      if (remoteTasteJson !== localTasteJson) {
        hydrate.tasteProfile = remote.tasteProfile;
      }
      if (remoteTasteJson !== lastRemoteTasteRef.current) {
        lastRemoteTasteRef.current = remoteTasteJson;
        if (remoteTasteJson !== localTasteJson) {
          onRemoteTaste?.(remote.tasteProfile);
        }
      }
    }
    if (remote?.designTokens) {
      const remoteTokensJson = JSON.stringify(remote.designTokens);
      const localTokensJson = JSON.stringify(local?.designTokens ?? null);
      if (remoteTokensJson !== localTokensJson) {
        hydrate.designTokens = remote.designTokens;
      }
    }
    if (Object.keys(hydrate).length > 0) {
      upsertProjectState(projectId, { canvas: hydrate });
    }
  }, [onRemoteTaste, projectId, pushRemote, remote, serverBacked]);

  return {
    tasteProfile,
    designTokens,
    persistDesignState,
    serverBacked,
    cloudSyncStatus,
    convexProjectId: serverBacked ? (convexProjectId as string) : null,
  };
}
