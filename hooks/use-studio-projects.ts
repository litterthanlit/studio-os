"use client";

import { useQuery } from "convex/react";
import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import {
  getProjects,
  subscribeToProjects,
  type StoredProject,
} from "@/lib/project-store";
import {
  mergeStudioProjects,
  type RemoteStudioProject,
  type StudioProjectListItem,
} from "@/lib/studio-projects";

type StudioProjects = {
  projects: StudioProjectListItem[];
  signedIn: boolean;
  loading: boolean;
};

const StudioProjectsContext = createContext<StudioProjects | null>(null);

export function StudioProjectsProvider({ children }: { children: ReactNode }) {
  const value = useProjectList(true);
  return createElement(StudioProjectsContext.Provider, { value }, children);
}

export function useStudioProjects(enabled = true): StudioProjects {
  const shared = useContext(StudioProjectsContext);
  // The canvas also hosts the command palette, outside the dashboard layout.
  const standalone = useProjectList(enabled && !shared);
  return shared ?? standalone;
}

function useProjectList(enabled: boolean): StudioProjects {
  const configured = enabled && isConvexConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const signedIn = Boolean(currentUser);
  const remote: RemoteStudioProject[] | undefined = useQuery(
    api.projects.listMine,
    signedIn ? {} : "skip",
  );
  const [local, setLocal] = useState<StoredProject[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const sync = () => setLocal(getProjects());
    sync();
    return subscribeToProjects(sync);
  }, [enabled]);

  const loading = configured && (currentUser === undefined || (signedIn && remote === undefined));
  const mode = !configured ? "offline" : signedIn ? "signed-in" : "signed-out";
  return useMemo(() => ({
    projects: loading || !enabled ? [] : mergeStudioProjects(local, remote, mode),
    signedIn,
    loading,
  }), [enabled, loading, local, remote, mode, signedIn]);
}
