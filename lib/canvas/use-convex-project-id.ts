"use client";

import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  clearProjectConvexId,
  getProjectById,
  PROJECTS_UPDATED_EVENT,
  setProjectConvexId,
} from "@/lib/project-store";

export function resolveConvexProjectIdFromQueries(params: {
  slugOrId: string;
  enabled: boolean;
  remoteProject: { _id: Id<"projects"> } | null | undefined;
  fallbackProjects: ReadonlyArray<{ _id: Id<"projects">; slug?: string }> | undefined;
}): { resolved: Id<"projects"> | null; isResolved: boolean } {
  if (!params.enabled) {
    return { resolved: null, isResolved: false };
  }
  if (params.remoteProject === undefined) {
    return { resolved: null, isResolved: false };
  }
  if (params.remoteProject?._id) {
    return { resolved: params.remoteProject._id, isResolved: true };
  }
  if (params.fallbackProjects === undefined) {
    return { resolved: null, isResolved: false };
  }
  const byId = params.fallbackProjects.find(
    (project) => project._id === params.slugOrId,
  );
  return { resolved: byId?._id ?? null, isResolved: true };
}

export type ConvexProjectIdLookupStatus = {
  projectId: Id<"projects"> | null;
  isLoading: boolean;
  isResolved: boolean;
};

export function useConvexProjectIdStatus(
  slug: string,
  enabled: boolean
): ConvexProjectIdLookupStatus {
  const [storedId, setStoredId] = useState<Id<"projects"> | null>(() => {
    const id = getProjectById(slug)?.convexProjectId;
    return id ? (id as Id<"projects">) : null;
  });

  useEffect(() => {
    const syncStoredId = () => {
      const id = getProjectById(slug)?.convexProjectId;
      setStoredId(id ? (id as Id<"projects">) : null);
    };
    syncStoredId();
    window.addEventListener(PROJECTS_UPDATED_EVENT, syncStoredId);
    return () => window.removeEventListener(PROJECTS_UPDATED_EVENT, syncStoredId);
  }, [slug]);

  // Always resolve against the active Convex session when signed in so a stale
  // convexProjectId left in localStorage from a different account (e.g. after
  // session expiry without explicit sign-out) can never trigger PROJECT_FORBIDDEN.
  const remoteProject = useQuery(
    api.projects.getBySlug,
    enabled ? { slug } : "skip"
  );

  // Fallback when `?project=` carries a raw Convex project `_id` (e.g. IDE extension
  // `.studio-os.json` bindings or legacy embed links) instead of the canonical slug.
  // Subscribes only when `getBySlug` resolves to `null`, keeping slug loads zero-overhead.
  const fallbackProjects = useQuery(
    api.projects.listMine,
    enabled && remoteProject === null ? {} : "skip"
  );

  const { resolved, isResolved } = resolveConvexProjectIdFromQueries({
    slugOrId: slug,
    enabled,
    remoteProject,
    fallbackProjects,
  });

  useEffect(() => {
    if (!isResolved) return;
    if (resolved) {
      if (storedId !== resolved) {
        setProjectConvexId(slug, resolved);
      }
    } else if (storedId) {
      clearProjectConvexId(slug);
    }
  }, [isResolved, resolved, slug, storedId]);

  return {
    projectId: resolved,
    isLoading: enabled && !isResolved,
    isResolved,
  };
}

export function useConvexProjectId(
  slug: string,
  enabled: boolean
): Id<"projects"> | null {
  return useConvexProjectIdStatus(slug, enabled).projectId;
}
