import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { projectRemoved } from "@/lib/project-deletion";
import { getProjectById, sameLocalProject } from "@/lib/project-store";
import type { StudioProjectListItem } from "@/lib/studio-projects";

type SavedProject = Pick<Doc<"projects">, "_id" | "ownerId" | "name" | "brief" | "color">;
type Check = { ok: true; project: SavedProject } | { ok: false; retry: boolean; message: string };
const UNAVAILABLE = {
  ok: false,
  retry: false,
  message: "This project is no longer available. Choose Exit and check your projects.",
} as const;
const CHECK_FAILED = {
  ok: false,
  retry: true,
  message: "Studio couldn’t check this project. Check your connection and try again.",
} as const;

/** A slug can be reused while a saved project waits for an explicit Open. */
export async function checkSavedProject(
  convex: ConvexReactClient,
  slug: string,
  expectedId: string | null,
  signal: AbortSignal,
): Promise<Check> {
  if (signal.aborted) return CHECK_FAILED;
  const { promise: stopped, resolve } = Promise.withResolvers<undefined>();
  const stop = () => resolve(undefined);
  signal.addEventListener("abort", stop);
  const timer = window.setTimeout(stop, 15_000);
  try {
    const project = await Promise.race([convex.query(api.projects.getBySlug, { slug }), stopped]);
    if (project === undefined) return CHECK_FAILED;
    if (!project || project._id !== expectedId) return UNAVAILABLE;
    return { ok: true, project };
  } catch {
    return CHECK_FAILED;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

/** Recheck the selected card, even when another project now has the same repo and slug. */
export async function checkExistingProject(
  convex: ConvexReactClient,
  project: StudioProjectListItem,
  ownerId: string | undefined,
  signal: AbortSignal,
  activeProjects: () => StudioProjectListItem[] | undefined,
) {
  if (project.source === "local") {
    if (ownerId || project.convexProjectId) return UNAVAILABLE;
    try {
      const current = getProjectById(project.id);
      if (!current || !sameLocalProject(current, project)) return UNAVAILABLE;
      return { ok: true } as const;
    } catch {
      return { ok: false, retry: true, message: "Studio couldn’t check this project. Allow site data and try again." } as const;
    }
  }
  if (!ownerId || !project.convexProjectId || (project.ownerId && project.ownerId !== ownerId)) return UNAVAILABLE;
  const result = await checkSavedProject(convex, project.id, project.convexProjectId, signal);
  if (!result.ok || signal.aborted) return result;
  // A deletion or a newer list can arrive while the one-shot read is in flight.
  if (result.project.ownerId !== ownerId || projectRemoved(ownerId, project.convexProjectId)) return UNAVAILABLE;
  const active = activeProjects();
  if (active && !active.some(p => p.id === project.id && p.convexProjectId === project.convexProjectId)) return UNAVAILABLE;
  return result;
}
