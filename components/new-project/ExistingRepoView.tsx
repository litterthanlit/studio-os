"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { uniqueProjectSlug } from "@/lib/project-store";
import { relativeProjectTime, type StudioProjectListItem } from "@/lib/studio-projects";
import { normalizeRepoKey } from "@/lib/repo/repo-types";

export function projectNormalizedRepoKey(project: StudioProjectListItem): string | null {
  return (
    (project.linkedRepoKey ? normalizeRepoKey(project.linkedRepoKey) : null) ??
    (project.linkedRepo?.source === "github"
      ? normalizeRepoKey(project.linkedRepo.fullName)
      : null)
  );
}

export function collectConnectedRepoKeys(projects: StudioProjectListItem[]): Set<string> {
  const keys = new Set<string>();
  for (const project of projects) {
    const key = projectNormalizedRepoKey(project);
    if (key) keys.add(key);
  }
  return keys;
}

export function matchProjectsByRepoKey(
  projects: StudioProjectListItem[],
  repoKey: string | null,
): StudioProjectListItem[] {
  if (!repoKey) return [];
  return projects.filter((project) => projectNormalizedRepoKey(project) === repoKey);
}

export function mapRemoteRepoMatches(
  remote: Array<{
    _id: string;
    ownerId?: string;
    slug: string;
    name: string;
    color?: string;
    createdAt?: number;
    updatedAt?: number;
    linkedRepo?: StudioProjectListItem["linkedRepo"];
    linkedRepoKey?: string;
  }>,
): StudioProjectListItem[] {
  return remote.map((project) => ({
    id: project.slug,
    ownerId: project.ownerId,
    name: project.name,
    color: project.color || "#4B57DB",
    createdAt: new Date(project.createdAt ?? project.updatedAt ?? Date.now()).toISOString(),
    convexProjectId: project._id,
    source: "convex" as const,
    linkedRepo: project.linkedRepo,
    linkedRepoKey: project.linkedRepoKey,
  }));
}

export function mapConflictToListItem(existing: {
  projectId: string;
  slug: string;
  name?: string;
}): StudioProjectListItem {
  return {
    id: existing.slug,
    name: existing.name || existing.slug,
    color: "#4B57DB",
    createdAt: new Date().toISOString(),
    convexProjectId: existing.projectId,
    source: "convex",
  };
}

export async function createBlankProjectWithUniqueSlug(opts: {
  baseSlug: string;
  takenSlugs: Set<string>;
  name: string;
  brief?: string;
  color: string;
  upsert: (args: {
    slug: string;
    name: string;
    brief?: string;
    color?: string;
    failIfExists?: boolean;
  }) => Promise<string>;
}): Promise<{ slug: string; convexProjectId: string }> {
  const { baseSlug, takenSlugs, name, brief, color, upsert } = opts;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    // Reserve room for the suffix within the cloud limit and skip offline drafts on every retry.
    const candidateSlug = uniqueProjectSlug(baseSlug, takenSlugs);
    try {
      const convexProjectId = await upsert({
        slug: candidateSlug,
        name,
        brief,
        color,
        failIfExists: true,
      });
      return { slug: candidateSlug, convexProjectId };
    } catch (err) {
      const data =
        err && typeof err === "object" && "data" in err
          ? (err as { data?: { code?: string } }).data
          : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      const isSlugExists =
        data?.code === "PROJECT_SLUG_EXISTS" || msg.includes("PROJECT_SLUG_EXISTS");
      if (!isSlugExists || attempt === 14) {
        throw err;
      }
      takenSlugs.add(candidateSlug);
    }
  }
  throw new Error("Couldn’t allocate a unique project slug. Try again.");
}

export type ExistingProjectOpen = { key: string; error?: { message: string; retry: boolean } };

export function projectKey(project: StudioProjectListItem) {
  return project.convexProjectId ?? project.localId ?? project.id;
}

export function ExistingRepoView({
  heading,
  primaryButtonClassName,
  focusClassName,
  matches,
  canImportNew,
  opening,
  onOpenProject,
  onImportNew,
  onBack,
}: {
  heading: React.ReactNode;
  primaryButtonClassName: string;
  focusClassName: string;
  matches: StudioProjectListItem[];
  canImportNew: boolean;
  opening: ExistingProjectOpen | null;
  onOpenProject: (project: StudioProjectListItem) => void;
  onImportNew: () => void;
  onBack: () => void;
}) {
  const checking = !!opening && !opening.error;
  const action = !opening?.error ? "Checking…" : opening.error.retry ? "Try again" : "Unavailable";
  return (
    <div className="flex flex-col gap-5">
      {heading}
      <p className="text-[14px] text-shell-secondary">
        Open a project and use Re-sync to refresh its screens, or start a separate project.
      </p>
      <div className="max-h-64 space-y-1 overflow-y-auto">
        {matches.map((project) => (
          <button
            key={projectKey(project)}
            type="button"
            disabled={checking || (opening?.key === projectKey(project) && !opening.error?.retry)}
            className={cn(
              "flex w-full items-center justify-between gap-3 rounded-panel bg-shell-input p-3 text-left enabled:hover:bg-shell-hover",
              focusClassName,
            )}
            onClick={() => onOpenProject(project)}
          >
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-medium">{project.name}</span>
              <span className="block truncate text-[12px] text-shell-secondary">
                {[
                  project.linkedRepo?.rootPath,
                  project.linkedRepo?.defaultBranch,
                  relativeProjectTime(project.createdAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="shrink-0 text-[13px]" aria-live="polite">
              {opening?.key === projectKey(project) ? action : "Open"}
            </span>
          </button>
        ))}
      </div>
      {opening?.error && <p role="alert" className="text-[13px] text-shell-text">{opening.error.message}</p>}
      {canImportNew ? (
        <button type="button" disabled={checking} className={cn(primaryButtonClassName, focusClassName)} onClick={onImportNew}>
          Import as new project
        </button>
      ) : (
        <button type="button" className={cn(primaryButtonClassName, focusClassName)} onClick={onBack}>
          Pick a different repo
        </button>
      )}
      <button
        type="button"
        onClick={onBack}
        className={cn(
          "flex min-h-11 items-center self-start rounded-panel px-1 text-[13px] text-shell-secondary hover:text-shell-text",
          focusClassName,
        )}
      >
        ← Back to repos
      </button>
    </div>
  );
}
