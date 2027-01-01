"use client";

import { useMemo, useSyncExternalStore } from "react";
import { removeProjectBackups } from "@/lib/project-deletion";
import { deleteProject } from "@/lib/project-store";
import type { StudioProjectListItem } from "@/lib/studio-projects";

export type DeletionTarget = Pick<StudioProjectListItem,
  "id" | "name" | "createdAt" | "localId" | "ownerId" | "convexProjectId">;
type Deletion = {
  project: DeletionTarget;
  stage: "waiting" | "failed" | "cleanup";
};

// A Convex mutation can still finish after the dialog or Home has closed.
// Keep its status in this tab, keyed by immutable project ID, until it settles.
const empty: Deletion[] = [];
let requests = empty;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
function update(projectId: string, request?: Deletion) {
  requests = requests.filter(r => r.project.convexProjectId !== projectId);
  if (request) requests.push(request);
  listeners.forEach(notify => notify());
}

export function useProjectDeletions(ownerId?: string) {
  const all = useSyncExternalStore(subscribe, () => requests, () => empty);
  return useMemo(() => ownerId ? all.filter(r => r.project.ownerId === ownerId) : empty, [all, ownerId]);
}

export function dismissFailedDeletion(projectId: string) {
  if (requests.some(r => r.project.convexProjectId === projectId && r.stage === "failed")) update(projectId);
}

export async function removeCloudProject(
  { id, name, createdAt, ownerId, convexProjectId }: DeletionTarget,
  remove: () => Promise<unknown>,
) {
  if (!ownerId || !convexProjectId) return false;
  const previous = requests.find(r => r.project.convexProjectId === convexProjectId);
  if (previous?.stage === "waiting") return false;
  const project = { id, name, createdAt, ownerId, convexProjectId };
  if (previous?.stage !== "cleanup") {
    update(convexProjectId, { project, stage: "waiting" });
    try {
      await remove();
    } catch {
      update(convexProjectId, { project, stage: "failed" });
      return false;
    }
  }
  try {
    // Mark the ID first so an old tab can't restore the deleted canvas.
    let cleared = false;
    try {
      removeProjectBackups(ownerId, convexProjectId);
    } finally {
      cleared = deleteProject(convexProjectId, { cloudSlug: id });
    }
    if (!cleared) throw new Error();
  } catch {
    update(convexProjectId, { project, stage: "cleanup" });
    return false;
  }
  update(convexProjectId);
  return true;
}
