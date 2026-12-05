import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  saveProject,
  uniqueProjectSlug,
  upsertProjectState,
  type StoredProject,
} from "@/lib/project-store";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { markFitOnOpen } from "@/lib/canvas/fit-on-open";
import type { TasteProfile } from "@/types/taste-profile";
import type { RepoAnalysisResult } from "./repo-types";

const DEFAULT_PROJECT_COLOR = "#4B57DB";
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

/**
 * Creates a project from a repo analysis: the project row (Convex when a client is
 * given, else local only), the repo bootstrap, and a starter canvas carrying the
 * repo's variables plus any references. Does not navigate.
 *
 * `references` may be a function: it runs once the Convex project exists (its id, or null when
 * local only), so captured pages can be uploaded to that project's storage before the canvas is saved.
 */
export async function createProjectFromAnalysis(
  analysis: RepoAnalysisResult,
  opts: {
    name?: string;
    references?: ReferenceItem[] | ((convexProjectId: Id<"projects"> | null) => Promise<ReferenceItem[]>);
    convex?: ConvexReactClient | null;
  } = {},
): Promise<{ projectId: string }> {
  const name = opts.name?.trim() || analysis.suggestedName?.trim() || "Untitled Project";
  const accent = analysis.designTokens?.colors?.accent;
  const id = uniqueProjectSlug(name);
  const project: StoredProject = {
    id,
    name,
    brief: (analysis.suggestedBrief ?? "").trim(),
    color: accent && HEX_COLOR.test(accent) ? accent : DEFAULT_PROJECT_COLOR,
    createdAt: new Date().toISOString(),
    linkedRepo: analysis.linkedRepo,
    linkedRepoKey: analysis.linkedRepo.repoKey,
  };

  const convex = opts.convex ?? null;
  let convexProjectId: Id<"projects"> | null = null;
  if (convex) {
    await convex.mutation(api.users.storeCurrent, {});
    convexProjectId = await convex.mutation(api.projects.upsertBySlug, {
      slug: id,
      name: project.name,
      brief: project.brief || undefined,
      color: project.color,
      linkedRepo: analysis.linkedRepo,
      linkedRepoKey: analysis.linkedRepo.repoKey,
    });
    await convex.mutation(api.githubRepos.saveProjectRepoBootstrap, {
      projectId: convexProjectId,
      linkedRepo: analysis.linkedRepo,
      analysis: {
        analyzerVersion: analysis.analyzerVersion,
        ref: analysis.linkedRepo.lastSyncedRef || "upload",
        framework: analysis.framework,
        tailwindVersion: analysis.tailwindVersion,
        fonts: analysis.fonts,
        routes: analysis.routes,
        components: analysis.components,
        extractedCssVars: analysis.extractedCssVars,
        designTokens: analysis.designTokens,
        variableStore: analysis.variableStore,
        dtcg: analysis.dtcg,
        tasteProfile: analysis.tasteProfile,
        summary: { uiLibraries: analysis.uiLibraries, stats: analysis.stats },
      },
    });
    saveProject({ ...project, convexProjectId });
  } else {
    saveProject(project);
  }

  const { colors } = analysis.designTokens;
  upsertProjectState(id, {
    palette: Array.from(
      new Set([colors.accent, colors.primary, colors.background, colors.surface].filter(Boolean)),
    ),
    canvas: {
      designTokens: analysis.designTokens,
      tasteProfile: analysis.tasteProfile as unknown as TasteProfile,
    },
  });

  if (!loadSavedUnifiedCanvas(id)) {
    const references =
      typeof opts.references === "function" ? await opts.references(convexProjectId) : (opts.references ?? []);
    const canvas = createEmptyCanvas();
    canvas.variables = analysis.variableStore;
    canvas.items = [...canvas.items, ...references];
    saveUnifiedCanvas(id, canvas, { touchSyncMeta: false });
    // First open frames the references (zoom at most 1) instead of the default viewport.
    if (references.length > 0) markFitOnOpen(id);
  }

  window.dispatchEvent(new Event("projects-updated"));
  return { projectId: id };
}
