"use client";

import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { getProjectById, getProjectState, PROJECT_STATE_UPDATED_EVENT } from "@/lib/project-store";

function localSnapshot(projectId: string) {
  const project = getProjectById(projectId);
  if (!project?.linkedRepo || project.convexProjectId) return null;
  const index = getProjectState(projectId).repoIndex;
  return index ? { ...index, projectId, fullName: project.linkedRepo.fullName, extractedCssVars: null, summary: null } : null;
}

export function useRepoSnapshot(projectId: string) {
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedIn = convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(projectId, signedIn && Boolean(projectId));
  const remoteSnapshot = useQuery(
    api.githubRepos.getProjectRepoSnapshot,
    signedIn && convexProjectId ? { projectId: convexProjectId } : "skip",
  );

  const [local, setLocal] = useState(() => localSnapshot(projectId));
  useEffect(() => {
    if (convexProjectId) return;
    const update = () => setLocal(localSnapshot(projectId));
    update();
    window.addEventListener(PROJECT_STATE_UPDATED_EVENT, update);
    return () => window.removeEventListener(PROJECT_STATE_UPDATED_EVENT, update);
  }, [projectId, convexProjectId]);

  return {
    convexProjectId,
    snapshot: convexProjectId ? remoteSnapshot : local?.projectId === projectId ? local : null,
  };
}
