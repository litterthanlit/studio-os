"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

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
  // Resolve only against the signed-in account. Another account can own
  // the same slug, and a pending deletion can make the lookup disappear.
  // Neither result can change the project ID saved by the original import.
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
