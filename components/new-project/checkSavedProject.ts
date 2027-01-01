import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { projectRemoved } from "@/lib/project-deletion";
import { getProjectById, sameLocalProject } from "@/lib/project-store";
import type { StudioProjectListItem } from "@/lib/studio-projects";

type SavedProject = Pick<Doc<"projects">, "_id" | "ownerId" | "name" | "brief" | "color">;
export type ActiveProjects = () => StudioProjectListItem[] | undefined;
type Check = { ok: true; project: SavedProject } | { ok: false; retry: boolean; message: string };
export const UNAVAILABLE = {
  ok: false,
  retry: false,
  message: "This project is no longer available. Choose Exit and check your projects.",
} as const;
const CHECK_FAILED = {
  ok: false,
  retry: true,
  message: "Studio couldn’t check this project. Check your connection and try again.",
} as const;

/** A new save can arrive before its first list update. A different card or
 * the disappearance of a card we already saw supersedes the older reply. */
export function stillAvailable(
  ownerId: string | undefined, slug: string, id: string, activeProjects: ActiveProjects, wasListed = false,
) {
  if (!ownerId || !id || projectRemoved(ownerId, id)) return false;
  const active = activeProjects();
  if (!active) return true;
  const card = active.find(p => p.id === slug);
  return card ? card.convexProjectId === id && (!card.ownerId || card.ownerId === ownerId) : !wasListed;
}

export function checkLocalProject(slug: string, original: Pick<StudioProjectListItem, "createdAt" | "localId">) {
  try {
    const current = getProjectById(slug);
    if (!current || !sameLocalProject(current, original)) return UNAVAILABLE;
    return { ok: true } as const;
  } catch {
    return { ok: false, retry: true, message: "Studio couldn’t check this project. Allow site data and try again." } as const;
  }
}

/** A slug can be reused while a saved project waits for an explicit Open. */
export async function checkSavedProject(
  convex: ConvexReactClient,
  slug: string,
  expectedId: string,
  signal: AbortSignal,
  ownerId: string | undefined,
  activeProjects: ActiveProjects,
  existing = false,
): Promise<Check> {
  if (signal.aborted) return CHECK_FAILED;
  const wasListed = existing || activeProjects()?.some(p => p.convexProjectId === expectedId);
  const { promise: stopped, resolve } = Promise.withResolvers<undefined>();
  const stop = () => resolve(undefined);
  signal.addEventListener("abort", stop);
  const timer = window.setTimeout(stop, 15_000);
  try {
    const project = await Promise.race([convex.query(api.projects.getBySlug, { slug }), stopped]);
    if (project === undefined) return CHECK_FAILED;
    if (!project || project._id !== expectedId || project.ownerId !== ownerId ||
        !stillAvailable(ownerId, slug, expectedId, activeProjects, wasListed)) return UNAVAILABLE;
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
  activeProjects: ActiveProjects,
) {
  if (project.source === "local") {
    if (ownerId || project.convexProjectId) return UNAVAILABLE;
    return checkLocalProject(project.id, project);
  }
  if (!ownerId || !project.convexProjectId || (project.ownerId && project.ownerId !== ownerId)) return UNAVAILABLE;
  return checkSavedProject(convex, project.id, project.convexProjectId, signal, ownerId, activeProjects, true);
}
