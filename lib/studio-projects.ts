import type { StoredProject } from "@/lib/project-store";

export type RemoteStudioProject = {
  _id: string;
  name: string;
  slug: string;
  color?: string;
  createdAt?: number;
  updatedAt?: number;
};

export type StudioProjectListItem = {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  convexProjectId?: string;
  source: "convex" | "local";
  hasLocalCopy: boolean;
};

function toIso(value: number | string | undefined): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === "string" && value) return value;
  return new Date(0).toISOString();
}

export function mergeStudioProjects(
  local: StoredProject[],
  remote: RemoteStudioProject[] | undefined,
  mode: "offline" | "signed-out" | "signed-in",
): StudioProjectListItem[] {
  if (mode !== "signed-in") {
    // When auth is available, signing out must hide cached cloud projects.
    const visible = mode === "offline" ? local : local.filter((row) => !row.convexProjectId);
    return visible.map((project) => ({
      id: project.id,
      name: project.name,
      color: project.color,
      createdAt: project.createdAt,
      convexProjectId: project.convexProjectId,
      source: "local" as const,
      hasLocalCopy: true,
    }));
  }

  // Signed-in membership comes exclusively from Convex. A shared browser may
  // have cached projects from a different account, even under the same slug.
  const bySlug = new Map(local.map((project) => [project.id, project]));

  return (remote ?? []).map((project) => {
    const cached = bySlug.get(project.slug);
    const match = cached?.convexProjectId === project._id ? cached : undefined;
    return {
      id: project.slug,
      name: project.name,
      color: project.color || match?.color || "#4B57DB",
      createdAt: toIso(project.createdAt ?? match?.createdAt ?? project.updatedAt),
      convexProjectId: project._id,
      source: "convex" as const,
      hasLocalCopy: Boolean(match),
    };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function relativeProjectTime(iso: string): string {
  const created = new Date(iso).getTime();
  if (!Number.isFinite(created) || created <= 0) return "Recently";
  const diffMs = Date.now() - created;
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays > 7) return `${Math.floor(diffDays / 7)}w ago`;
  if (diffDays > 0) return `${diffDays}d ago`;
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffHours > 0) return `${diffHours}h ago`;
  return "Just now";
}
