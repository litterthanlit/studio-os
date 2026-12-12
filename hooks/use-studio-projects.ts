"use client";

import { useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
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
  const loading =
    configured &&
    (currentUser === undefined || (Boolean(currentUser) && remote === undefined));
  const projects = useMemo(() => {
    // Cached cloud rows can belong to a previous session. Only listMine
    // establishes ownership, and a matching slug must never relink a draft.
    if (!enabled || loading) return [];
    const visible = configured && !signedIn ? local.filter((p) => !p.convexProjectId) : local;
    return mergeStudioProjects(visible, remote, signedIn);
  }, [configured, enabled, loading, local, remote, signedIn]);

  return { projects, signedIn, loading };
}
