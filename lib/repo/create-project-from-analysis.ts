import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  deleteProject as deleteLocalProject,
  LOCAL_PROJECT_SAVE_ERROR,
  trySaveLocalProject,
  uniqueProjectSlug,
  upsertProjectState,
  type StoredProject,
} from "@/lib/project-store";
import {
  clearLocalCanvasCache,
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
  type ArtboardItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { markFitOnOpen } from "@/lib/canvas/fit-on-open";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { sanitizeConvexValue, serializeDtcgForConvex } from "@/lib/convex/sanitize-value";
import { capExtractedCssVars } from "./analyze-repo";
import { ProjectSetupError } from "./repo-picker";
import { mergeIntoRemoteCanvas } from "./remote-canvas";
import { withRepoBaseline } from "./repo-variables";
import { MAX_MERGED_CANVAS_BYTES, utf8ByteLength } from "./setup-steps";
import type { TasteProfile } from "@/types/taste-profile";
import type { RepoAnalysisResult } from "./repo-types";

const DEFAULT_PROJECT_COLOR = "#4B57DB";
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;
const MAX_SLUG_COLLISION_RETRIES = 25;
const ACCOUNT_CHANGED = "Your Studio account changed. Start the import again.";

function createAbortError(): Error {
  const err = new Error("Project creation was aborted.");
  err.name = "AbortError";
  return err;
}

function isProjectSlugExistsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const data = (err as { data?: unknown }).data;
  if (data && typeof data === "object" && (data as { code?: unknown }).code === "PROJECT_SLUG_EXISTS") {
    return true;
  }
  if (err instanceof Error && err.message.includes("PROJECT_SLUG_EXISTS")) {
    return true;
  }
  return false;
}

function isUnsupportedFailIfExistsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = err instanceof Error ? err.name : String((err as { name?: unknown }).name ?? "");
  const msg = err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? "");
  if (!msg.includes("failIfExists")) return false;
  return (
    /ArgumentValidationError/i.test(name) ||
    /ArgumentValidationError|extra field|not in the validator|unexpected field/i.test(msg)
  );
}

function isUnsupportedFailIfRepoExistsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = err instanceof Error ? err.name : String((err as { name?: unknown }).name ?? "");
  const msg = err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? "");
  if (!msg.includes("failIfRepoExists")) return false;
  return (
    /ArgumentValidationError/i.test(name) ||
    /ArgumentValidationError|extra field|not in the validator|unexpected field/i.test(msg)
  );
}

export type ExistingRepoProjectConflict = {
  projectId: string;
  slug: string;
  name?: string;
  preparing?: boolean;
};

export function extractExistingRepoProject(err: unknown): ExistingRepoProjectConflict | null {
  if (!err || typeof err !== "object") return null;
  const data = (err as { data?: unknown }).data;
  if (
    data &&
    typeof data === "object" &&
    (data as { code?: unknown }).code === "PROJECT_REPO_EXISTS"
  ) {
    const rec = data as { projectId?: unknown; slug?: unknown; name?: unknown; preparing?: unknown };
    if (typeof rec.slug === "string" && rec.slug) {
      return {
        projectId: typeof rec.projectId === "string" ? rec.projectId : rec.slug,
        slug: rec.slug,
        name: typeof rec.name === "string" ? rec.name : undefined,
        ...(rec.preparing === true ? { preparing: true } : {}),
      };
    }
  }
  return null;
}

function nextCandidateSlug(name: string, baseSlug: string, attempt: number, takenSlugs: Set<string>): string {
  if (attempt < 20) {
    return uniqueProjectSlug(name, takenSlugs);
  }
  const rand = Math.random().toString(36).slice(2, 8);
  const base = baseSlug.slice(0, 70).replace(/-+$/g, "") || "project";
  return `${base}-${rand}`;
}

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
    /** The signed-in account that selected the repository, before analysis or capture. */
    expectedOwnerId?: Id<"users">;
    /** After this point, a missing reply does not mean the project wasn't created. */
    onSubmitting?: () => void;
    /** Report only the pictures retained by the authoritative canvas. */
    onCanvasSaved?: (references: ReferenceItem[]) => void;
    /** Check the published ID before caching a possibly delayed save reply. */
    onPublished?: (id: Id<"projects">, slug: string) => void;
    onLocalPublished?: (card: Pick<StoredProject, "createdAt" | "localId">) => void;
    /** A lost receipt was confirmed. Wait for an explicit Open. */
    onRecovered?: () => void;
    signal?: AbortSignal;
    treeTruncated?: boolean;
    warnings?: string[];
    /** When true, rejects atomically on Convex if this exact repo + rootPath already exists. */
    failIfRepoExists?: boolean;
  } = {},
): Promise<{ projectId: string }> {
  const { signal } = opts;
  if (signal?.aborted) {
    throw createAbortError();
  }

  const name = opts.name?.trim() || analysis.suggestedName?.trim() || "Untitled Project";
  const accent = analysis.found.colors.accent?.value;
  const takenSlugs = new Set<string>();
  let id = uniqueProjectSlug(name, takenSlugs);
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
  let createdConvexProject = false;
  let localProjectSaved = false;
  let savedReferences: ReferenceItem[] = [];
  let submittedCanvas = false;

  const cleanupAbortedProject = async () => {
    let uncertain = false;
    if (convex && convexProjectId && createdConvexProject) {
      try {
        const result = await convex.mutation(api.projects.deleteProject, { projectId: convexProjectId, onlyIfPreparing: true });
        uncertain = result?.deleted === false;
      } catch {
        uncertain = true;
      }
      createdConvexProject = false;
    }
    if (localProjectSaved) {
      try {
        deleteLocalProject(id, { local: project });
      } catch {
        // Best-effort cleanup of local storage entry.
      }
      localProjectSaved = false;
    }
    return uncertain;
  };

  const throwIfAborted = async () => {
    if (!signal?.aborted) return;
    await cleanupAbortedProject();
    throw createAbortError();
  };

  try {
    if (convex) {
      const ownerId = await convex.mutation(api.users.storeCurrent, {});
      await throwIfAborted();
      if (opts.expectedOwnerId && ownerId !== opts.expectedOwnerId) throw new ProjectSetupError(ACCOUNT_CHANGED);
      opts.onSubmitting?.();
      const ownerCheck = opts.expectedOwnerId ? { expectedOwnerId: opts.expectedOwnerId } : {};
      const baseSlug = id;
      let candidateSlug = id;
      let useLegacySlugLookup = false;
      let sendFailIfRepoExists = Boolean(opts.failIfRepoExists);
      for (let attempt = 0; attempt < MAX_SLUG_COLLISION_RETRIES; attempt += 1) {
        await throwIfAborted();
        if (useLegacySlugLookup) {
          const existing = await convex.query(api.projects.getBySlug, { slug: candidateSlug });
          await throwIfAborted();
          if (existing) {
            if (attempt + 1 >= MAX_SLUG_COLLISION_RETRIES) {
              throw new Error("Could not allocate a unique project slug.");
            }
            takenSlugs.add(candidateSlug);
            candidateSlug = nextCandidateSlug(name, baseSlug, attempt, takenSlugs);
            continue;
          }
          convexProjectId = await convex.mutation(api.projects.upsertBySlug, {
            ...ownerCheck,
            slug: candidateSlug,
            name: project.name,
            brief: project.brief || undefined,
            color: project.color,
            linkedRepo: analysis.linkedRepo,
            linkedRepoKey: analysis.linkedRepo.repoKey,
          });
          id = candidateSlug;
          project.id = candidateSlug;
          // Legacy pre-deploy fallback lacks atomic failIfExists, so never delete on abort
          // in case another tab won the slug between getBySlug and upsertBySlug.
          createdConvexProject = false;
          break;
        }
        try {
          convexProjectId = await convex.mutation(api.projects.upsertBySlug, {
            ...ownerCheck,
            slug: candidateSlug,
            name: project.name,
            brief: project.brief || undefined,
            color: project.color,
            linkedRepo: analysis.linkedRepo,
            linkedRepoKey: analysis.linkedRepo.repoKey,
            failIfExists: true,
            prepareImport: true,
            ...(sendFailIfRepoExists ? { failIfRepoExists: true } : {}),
          });
          id = candidateSlug;
          project.id = candidateSlug;
          createdConvexProject = true;
          break;
        } catch (err) {
          if (sendFailIfRepoExists && isUnsupportedFailIfRepoExistsError(err)) {
            sendFailIfRepoExists = false;
            attempt -= 1;
            continue;
          }
          if (isUnsupportedFailIfExistsError(err)) {
            useLegacySlugLookup = true;
            sendFailIfRepoExists = false;
            attempt -= 1;
            continue;
          }
          if (!isProjectSlugExistsError(err) || attempt + 1 >= MAX_SLUG_COLLISION_RETRIES) {
            throw err;
          }
          await throwIfAborted();
          takenSlugs.add(candidateSlug);
          candidateSlug = nextCandidateSlug(name, baseSlug, attempt, takenSlugs);
        }
      }
      await throwIfAborted();
      if (!convexProjectId) {
        throw new Error("Could not allocate a unique project slug.");
      }
      await saveRepoBootstrap(convex, convexProjectId, analysis, analysis.variableStore, {
        treeTruncated: opts.treeTruncated,
        warnings: opts.warnings,
      });
    }

    await throwIfAborted();
    const resolved = opts.capturedItems
      ? await opts.capturedItems(convexProjectId)
      : {
          references:
            typeof opts.references === "function" ? await opts.references(convexProjectId) : (opts.references ?? []),
          artboards: opts.artboards ?? [],
        };
    await throwIfAborted();
    const { references, artboards } = resolved;
    const addedItems = [...references, ...artboards];
    // Each token remembers what the repo said, so a later Re-sync can tell the designer's edits apart.
    const variables = withRepoBaseline(analysis.variableStore);
    if (convex && convexProjectId) {
      // Signed in, the Convex document is the source of truth: propagate any cloud save failure
      // so the caller cleans up the half-created project instead of opening a blank canvas.
      const merged = await mergeIntoRemoteCanvas(convex, convexProjectId, (remote) => {
        if (signal?.aborted) throw createAbortError();
        const have = new Set(remote.items.map((item) => item.id));
        const mergedItems = [...remote.items, ...references.filter((item) => !have.has(item.id))];
        for (const ab of artboards) {
          if (have.has(ab.id)) continue;
          const trial = [...mergedItems, ab];
          if (utf8ByteLength(JSON.stringify({ ...remote, items: trial, variables })) <= MAX_MERGED_CANVAS_BYTES) {
            mergedItems.push(ab);
          }
        }
        submittedCanvas = true;
        savedReferences = references;
        return { ...remote, items: mergedItems, variables };
      });
      createdConvexProject = false;
      await throwIfAborted();
      opts.onPublished?.(convexProjectId, id);
      const saved = new Set(merged.items.map(item => item.id));
      savedReferences = references.filter(item => saved.has(item.id));
    }

    // Nothing goes into browser storage until all remote work is complete.
    // Another tab can claim the slug or edit the published project while
    // this tab waits. Keep that tab’s copy, including unsynced work.
    const available = uniqueProjectSlug(name, takenSlugs);
    if (!convexProjectId) {
      id = project.id = available;
      project.localId = crypto.randomUUID();
      localProjectSaved = trySaveLocalProject(project);
      if (!localProjectSaved) throw new Error(LOCAL_PROJECT_SAVE_ERROR);
    }
    // Until the first canvas read the card is the only link between these
    // pictures and their cloud project. Without it, open the published copy.
    const cacheProject = id === available && (!convexProjectId || trySaveLocalProject({ ...project, convexProjectId }));
    let fit = !!convexProjectId && addedItems.length > 0;
    if (cacheProject) {
      const { colors } = analysis.designTokens;
      const savedState = upsertProjectState(id, {
        repoIndex: convexProjectId ? undefined : { components: analysis.components, routes: analysis.routes },
        palette: Array.from(
          new Set([colors.accent, colors.primary, colors.background, colors.surface].filter(Boolean)),
        ),
        canvas: {
          designTokens: analysis.designTokens,
          tasteProfile: analysis.tasteProfile as unknown as TasteProfile,
        },
      });
      if (!convexProjectId && !savedState) throw new Error(LOCAL_PROJECT_SAVE_ERROR);

      clearLocalCanvasCache(id);
      const canvas = createEmptyCanvas();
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
      const savedCanvas = loadSavedUnifiedCanvas(id) !== null;
      if (!convexProjectId && !savedCanvas) throw new Error(LOCAL_PROJECT_SAVE_ERROR);
      if (!convexProjectId) {
        savedReferences = references.filter(ref => kept.includes(ref));
        fit = kept.length > 0;
      }
    }
    // First open frames the pictures and artboards that survived storage limits.
    if (id === available && fit) markFitOnOpen(id);
  } catch (err) {
    const uncertain = await cleanupAbortedProject();
    if (signal?.aborted) throw createAbortError();
    if (getConvexErrorCode(err) === "PROJECT_OWNER_CHANGED") throw new ProjectSetupError(ACCOUNT_CHANGED);
    if (!convex || !convexProjectId || !submittedCanvas || !uncertain) throw err;

    // A lost save response can arrive after a complete import. Only a
    // published project with our reserved ID confirms that it committed.
    let existing;
    try {
      existing = await convex.query(api.projects.getBySlug, { slug: id });
    } catch {
      throw Object.assign(new ProjectSetupError(
        "Studio couldn’t confirm the save. Check Projects before importing another copy.",
      ), { action: null });
    }
    if (signal?.aborted) throw createAbortError();
    if (existing?._id !== convexProjectId) throw err;
    opts.onPublished?.(convexProjectId, id);
    opts.onRecovered?.();
  }
  if (!convexProjectId) opts.onLocalPublished?.({ localId: project.localId, createdAt: project.createdAt });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("projects-updated"));
  }
  opts.onCanvasSaved?.(savedReferences);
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
        found: analysis.found,
        ...(meta?.treeTruncated ? { treeTruncated: true } : {}),
        ...(cleanWarnings.length > 0 ? { warnings: cleanWarnings } : {}),
      }),
    },
  });
}
