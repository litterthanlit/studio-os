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

export function useConvexProjectId(
  slug: string,
  enabled: boolean
): Id<"projects"> | null {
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

  useEffect(() => {
    if (!enabled || remoteProject === undefined) return;
    if (remoteProject?._id) {
      if (storedId !== remoteProject._id) {
        setProjectConvexId(slug, remoteProject._id);
      }
    } else if (storedId) {
      clearProjectConvexId(slug);
    }
  }, [enabled, remoteProject, slug, storedId]);

  if (!enabled) return null;
  if (remoteProject === undefined) return null;
  return remoteProject?._id ?? null;
}
