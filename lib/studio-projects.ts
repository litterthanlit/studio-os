import type { ProjectPreviewSummary } from "@/lib/canvas/canvas-preview-summary";
import type { StoredProject } from "@/lib/project-store";
import type { LinkedRepoInfo } from "@/lib/repo/repo-types";

export type RemoteStudioProject = {
  _id: string;
  ownerId?: string;
  name: string;
  slug: string;
  color?: string;
  createdAt?: number;
  updatedAt?: number;
  linkedRepo?: LinkedRepoInfo;
  linkedRepoKey?: string;
  cloudEligible?: boolean;
  preview?: ProjectPreviewSummary;
};

export type StudioProjectListItem = {
  id: string;
  ownerId?: string;
  name: string;
  color: string;
  createdAt: string;
  localId?: string;
  convexProjectId?: string;
  source: "convex" | "local";
  linkedRepo?: LinkedRepoInfo;
  linkedRepoKey?: string;
  cloudEligible?: boolean;
  preview?: ProjectPreviewSummary;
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
  signedIn: boolean,
): StudioProjectListItem[] {
  if (!signedIn) {
    return local.map((project) => ({
      id: project.id,
      name: project.name,
      color: project.color,
      createdAt: project.createdAt,
      localId: project.localId,
      convexProjectId: project.convexProjectId,
      source: "local" as const,
      linkedRepo: project.linkedRepo,
      linkedRepoKey: project.linkedRepoKey,
    }));
  }

  const byKey = new Map<string, StudioProjectListItem>();

  for (const project of remote ?? []) {
    byKey.set(project._id, {
      id: project.slug,
      ownerId: project.ownerId,
      name: project.name,
      color: project.color || "#4B57DB",
      createdAt: toIso(project.createdAt ?? project.updatedAt),
      convexProjectId: project._id,
      source: "convex",
      linkedRepo: project.linkedRepo,
      linkedRepoKey: project.linkedRepoKey,
      preview: project.preview,
      ...(project.cloudEligible ? { cloudEligible: true } : {}),
    });
  }

  for (const project of local) {
    if (!project.convexProjectId) continue;
    const existing = byKey.get(project.convexProjectId);
    if (existing) {
      byKey.set(project.convexProjectId, {
        ...existing,
        id: project.id || existing.id,
        color: project.color || existing.color,
        createdAt: project.createdAt || existing.createdAt,
        linkedRepo: existing.linkedRepo ?? project.linkedRepo,
        linkedRepoKey: existing.linkedRepoKey ?? project.linkedRepoKey,
      });
      continue;
    }
    if (remote !== undefined) continue;
    byKey.set(project.convexProjectId, {
      id: project.id,
      name: project.name,
      color: project.color,
      createdAt: project.createdAt,
      convexProjectId: project.convexProjectId,
      source: "local",
      linkedRepo: project.linkedRepo,
      linkedRepoKey: project.linkedRepoKey,
    });
  }

  return Array.from(byKey.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function resolveStudioProjectTitle(
  projectId: string | undefined,
  localProject: { name?: string | null } | null | undefined,
  projects: StudioProjectListItem[],
): string {
  if (!projectId) return "Untitled";
  const localName = localProject?.name?.trim();
  if (localName) return localName;
  if (projectId === "starter-canvas") return "Studio OS Demo";
  const matched = projects.find(
    (p) => p.id === projectId || p.convexProjectId === projectId,
  );
  if (matched?.name?.trim()) return matched.name.trim();
  return "Untitled";
}

/** "today", "yesterday", "3 days ago", "2 weeks ago", "3 months ago": the long form for card meta lines. */
export function describeProjectAge(iso: string): string {
  const created = new Date(iso).getTime();
  if (!Number.isFinite(created) || created <= 0) return "recently";
  const day = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(created)) / 86_400_000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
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
