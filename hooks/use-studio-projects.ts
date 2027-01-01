"use client";

import { useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { useProjectDeletions } from "./use-project-deletions";
import {
  getProjects,
  subscribeToProjects,
  type StoredProject,
} from "@/lib/project-store";
import {
  mergeStudioProjects,
  type StudioProjectListItem,
} from "@/lib/studio-projects";

export function useStudioProjects(enabled = true): {
  projects: StudioProjectListItem[];
  signedIn: boolean;
  loading: boolean;
  ownerId?: string;
  deletions: ReturnType<typeof useProjectDeletions>;
} {
  const configured = enabled && isConvexConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const remote = useQuery(
    api.projects.listMine,
    configured && currentUser ? {} : "skip",
  );
  const [local, setLocal] = useState<StoredProject[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const sync = () => setLocal(getProjects());
    sync();
    return subscribeToProjects(sync);
  }, [enabled]);

  const signedIn = Boolean(currentUser);
  const deletions = useProjectDeletions(currentUser?._id);
  const loading =
    configured &&
    (currentUser === undefined || (Boolean(currentUser) && remote === undefined));
  const projects = useMemo(() => {
    // Cached cloud rows can belong to a previous session. Only listMine
    // establishes ownership, and a matching slug must never relink a draft.
    if (!enabled || loading) return [];
    const visible = configured && !signedIn ? local.filter((p) => !p.convexProjectId) : local;
    // A project waiting for deletion must not reopen for more edits.
    const active = remote?.filter(project => !deletions.some(request =>
      request.project.convexProjectId === project._id && request.stage !== "failed"));
    return mergeStudioProjects(visible, active, signedIn);
  }, [configured, deletions, enabled, loading, local, remote, signedIn]);

  return { projects, signedIn, loading, ownerId: currentUser?._id, deletions };
}
