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
  type ArtboardItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { markFitOnOpen } from "@/lib/canvas/fit-on-open";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import { sanitizeConvexValue, serializeDtcgForConvex } from "@/lib/convex/sanitize-value";
import { capExtractedCssVars } from "./analyze-repo";
import { mergeIntoRemoteCanvas } from "./remote-canvas";
import { withRepoBaseline } from "./repo-variables";
import { MAX_MERGED_CANVAS_BYTES, utf8ByteLength } from "./setup-steps";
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
    artboards?: ArtboardItem[];
    capturedItems?: (convexProjectId: Id<"projects"> | null) => Promise<{ references: ReferenceItem[]; artboards: ArtboardItem[] }>;
    convex?: ConvexReactClient | null;
    treeTruncated?: boolean;
    warnings?: string[];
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
    await saveRepoBootstrap(convex, convexProjectId, analysis, analysis.variableStore, {
      treeTruncated: opts.treeTruncated,
      warnings: opts.warnings,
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
    const resolved = opts.capturedItems
      ? await opts.capturedItems(convexProjectId)
      : {
          references:
            typeof opts.references === "function" ? await opts.references(convexProjectId) : (opts.references ?? []),
          artboards: opts.artboards ?? [],
        };
    const { references, artboards } = resolved;
    const addedItems = [...references, ...artboards];
    const canvas = createEmptyCanvas();
    // Each token remembers what the repo said, so a later Re-sync can tell the designer's edits apart.
    const variables = withRepoBaseline(analysis.variableStore);
    canvas.variables = variables;
    const baseItems = canvas.items;
    canvas.items = [...baseItems, ...addedItems];
    saveUnifiedCanvas(id, canvas, { touchSyncMeta: false });
    let kept = addedItems;
    if (!loadSavedUnifiedCanvas(id) && addedItems.length > 0) {
      // Over the localStorage quota (local-only captures are data URLs): drop inline capture
      // images first so editable artboards and variables still land, then drop artboards only if
      // still over quota. Only here; saveUnifiedCanvas itself never drops content.
      const withoutInlineData = [...references.filter((ref) => !ref.imageUrl.startsWith("data:")), ...artboards];
      kept = withoutInlineData;
      canvas.items = [...baseItems, ...kept];
      saveUnifiedCanvas(id, canvas, { touchSyncMeta: false });
      if (!loadSavedUnifiedCanvas(id) && artboards.length > 0) {
        kept = references.filter((ref) => !ref.imageUrl.startsWith("data:"));
        canvas.items = [...baseItems, ...kept];
        saveUnifiedCanvas(id, canvas, { touchSyncMeta: false });
      }
    }
    let fit = kept.length > 0 && loadSavedUnifiedCanvas(id) !== null;
    if (convex && convexProjectId) {
      // Signed in, the Convex document is the canvas: the bootstrap seeded it without captures,
      // and the editor adopts it on open. Put the captures, artboards and token baseline there too.
      try {
        await mergeIntoRemoteCanvas(convex, convexProjectId, (remote) => {
          const have = new Set(remote.items.map((item) => item.id));
          const mergedItems = [...remote.items, ...references.filter((item) => !have.has(item.id))];
          for (const ab of artboards) {
            if (have.has(ab.id)) continue;
            const trial = [...mergedItems, ab];
            if (utf8ByteLength(JSON.stringify({ ...remote, items: trial, variables })) <= MAX_MERGED_CANVAS_BYTES) {
              mergedItems.push(ab);
            }
          }
          return { ...remote, items: mergedItems, variables };
        });
        fit = addedItems.length > 0;
      } catch (error) {
        console.warn("[onboarding] could not add the captures to the canvas document:", error);
      }
    }
    // First open frames the references and artboards (zoom at most 1) instead of the default viewport.
    if (fit) markFitOnOpen(id);
  }

  window.dispatchEvent(new Event("projects-updated"));
  return { projectId: id };
}

/**
 * Stores the analysis on the Convex project: the repo link, a fresh repo snapshot, the default token
 * set and the derived taste layer (and a starter canvas when there is none). Onboarding and Re-sync
 * both save through this. Onboarding then adds its captures to that canvas (`mergeIntoRemoteCanvas`).
 */
export async function saveRepoBootstrap(
  convex: ConvexReactClient,
  convexProjectId: Id<"projects">,
  analysis: RepoAnalysisResult,
  /** Re-sync sends the merged canvas variables, so design memory shows the designer's edits. */
  variableStore: DesignVariableStore = analysis.variableStore,
  meta?: {
    treeTruncated?: boolean;
    warnings?: string[];
  },
): Promise<void> {
  const cleanWarnings = (meta?.warnings ?? []).filter((w) => w.trim().length > 0);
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
      extractedCssVars: capExtractedCssVars(sanitizeConvexValue(analysis.extractedCssVars)),
      designTokens: sanitizeConvexValue(analysis.designTokens),
      variableStore: sanitizeConvexValue(variableStore),
      dtcg: serializeDtcgForConvex(analysis.dtcg) ?? "{}",
      tasteProfile: sanitizeConvexValue(analysis.tasteProfile),
      summary: sanitizeConvexValue({
        uiLibraries: analysis.uiLibraries,
        stats: analysis.stats,
        ...(meta?.treeTruncated ? { treeTruncated: true } : {}),
        ...(cleanWarnings.length > 0 ? { warnings: cleanWarnings } : {}),
      }),
    },
  });
}
