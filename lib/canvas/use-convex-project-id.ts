"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/** Slugs are unique per owner. A browser cache can belong to another account. */
export function useConvexProjectId(
  slug: string,
  enabled: boolean
): Id<"projects"> | null | undefined {
  const project = useQuery(api.projects.getBySlug, enabled ? { slug } : "skip");
  if (enabled && project === undefined) return undefined;
  return project?._id ?? null;
}
