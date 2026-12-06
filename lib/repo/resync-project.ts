// lib/repo/resync-project.ts
// Re-sync: read the linked repo again and retake the page captures, so a linked project never goes
// stale. `mergeResync` is pure; `resyncProject` runs the onboarding requests and saves.

import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  analyzeTarget,
  requestCapture,
  uploadCaptures,
  type AnalyzeTarget,
} from "@/components/new-project/useRepoSetup";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { prepareCanvasDocumentSave } from "@/lib/canvas/canvas-document";
import { isValidRemoteCanvasState, normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { encodeStoredCanvasState, withDecodedCanvasState } from "@/lib/canvas/canvas-state-codec";
import { MAX_DESIGN_VARIABLES, type DesignVariable, type DesignVariableStore } from "@/lib/canvas/design-variables";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
  type CanvasItem,
  type ReferenceItem,
  type UnifiedCanvasState,
} from "@/lib/canvas/unified-canvas-state";
import { getProjectById, getProjectState, saveProject, upsertProjectState } from "@/lib/project-store";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { capturablePaths } from "@/lib/repo/capture-paths";
import { saveRepoBootstrap } from "@/lib/repo/create-project-from-analysis";
import { repoInputError } from "@/lib/repo/repo-picker";
import type { LinkedRepoInfo, RepoAnalysisResult } from "@/lib/repo/repo-types";

/** Ids `buildCaptureReferences` gives page captures; references the designer added never have it. */
const CAPTURE_ID_PREFIX = "ref-capture-";
const ROW_GAP = 20;
/** Space between a new capture row and the items already on the canvas (getArtboardStartX's buffer). */
const ROW_BUFFER = 120;

export type ResyncInput = {
  /** The new analysis's variables. */
  variableStore: DesignVariableStore;
  /**
   * The analysis's variables from the last create or Re-sync: a value that still matches it was not
   * edited by the designer. Null when unknown (the project was made in another browser): then every
   * existing value is kept and only new tokens are added.
   */
  baseline?: DesignVariableStore | null;
  /** One reference per page captured this time (`buildCaptureReferences`). */
  captured: ReferenceItem[];
};

export function isCaptureReference(item: CanvasItem): item is ReferenceItem {
  return item.kind === "reference" && item.id.startsWith(CAPTURE_ID_PREFIX);
}

/** The page a capture shows: its URL's path, so a new deployment domain still matches. */
function capturePath(ref: ReferenceItem): string | null {
  let path = ref.title ?? null;
  if (ref.sourceUrl) {
    try {
      path = new URL(ref.sourceUrl).pathname;
    } catch {
      // keep the title
    }
  }
  return path && path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The canvas after a Re-sync. A page that already has a capture gets the new image in place (same
 * id, position, size, annotation and roles; facts read from the old image are dropped). A new page
 * is appended to the capture row. Pages not captured this time keep their old capture. Every other
 * item (references the designer added, artboards, text) is returned as the same object.
 */
export function mergeResync(canvas: UnifiedCanvasState, input: ResyncInput): UnifiedCanvasState {
  const capturedByPath = new Map<string, ReferenceItem>();
  for (const ref of input.captured) {
    const path = capturePath(ref);
    if (path && !capturedByPath.has(path)) capturedByPath.set(path, ref);
  }
  const replaced = new Set<string>();
  const items: CanvasItem[] = canvas.items.map((item) => {
    if (!isCaptureReference(item)) return item;
    const path = capturePath(item);
    const next = path ? capturedByPath.get(path) : undefined;
    if (!path || !next || replaced.has(path)) return item;
    replaced.add(path);
    return {
      ...item,
      imageUrl: next.imageUrl,
      sourceUrl: next.sourceUrl,
      storageId: next.storageId,
      contentHash: next.contentHash,
      extracted: undefined,
      compositionAnalysis: undefined,
      perception: undefined,
    };
  });

  const fresh = [...capturedByPath.entries()].filter(([path]) => !replaced.has(path)).map(([, ref]) => ref);
  if (fresh.length > 0) {
    const row = items.filter(isCaptureReference);
    let x = fresh[0]!.x;
    let y = fresh[0]!.y;
    if (row.length > 0) {
      const last = row.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a));
      x = last.x + last.width + ROW_GAP;
      y = last.y;
    } else if (items.length > 0) {
      const width = fresh.reduce((sum, ref) => sum + ref.width, 0) + ROW_GAP * (fresh.length - 1);
      x = Math.min(...items.map((item) => item.x)) - ROW_BUFFER - width;
    }
    const ids = new Set(items.map((item) => item.id));
    let zIndex = items.reduce((max, item) => Math.max(max, item.zIndex ?? 0), 0);
    for (const ref of fresh) {
      let id = ref.id;
      for (let n = 2; ids.has(id); n++) id = `${ref.id}-${n}`;
      ids.add(id);
      items.push({ ...ref, id, x, y, zIndex: ++zIndex });
      x += ref.width + ROW_GAP;
    }
  }

  return { ...canvas, items, variables: mergeVariables(canvas.variables, input.variableStore, input.baseline ?? null) };
}

/**
 * The repo's values, except where the designer changed a value from what the repo said last time
 * (per mode), added a token, or deleted one: their version wins.
 */
function mergeVariables(
  current: DesignVariableStore | undefined,
  next: DesignVariableStore,
  baseline: DesignVariableStore | null,
): DesignVariableStore {
  if (!current) return next;
  const repoById = new Map(next.variables.map((v) => [v.id, v]));
  const baseById = baseline ? new Map(baseline.variables.map((v) => [v.id, v])) : null;
  const variables = current.variables.map((variable): DesignVariable => {
    const repo = repoById.get(variable.id);
    const base = baseById?.get(variable.id);
    if (!repo || !base) return variable;
    let values: DesignVariable["values"] | null = null;
    for (const [mode, value] of Object.entries(repo.values)) {
      if (!(mode in variable.values) || variable.values[mode] !== base.values[mode] || variable.values[mode] === value) continue;
      values ??= { ...variable.values };
      values[mode] = value;
    }
    return values ? { ...variable, values } : variable;
  });
  const have = new Set(current.variables.map((v) => v.id));
  for (const repo of next.variables) {
    if (variables.length >= MAX_DESIGN_VARIABLES) break;
    // Already there, or in the repo last time and gone now: the designer deleted it.
    if (have.has(repo.id) || baseById?.has(repo.id)) continue;
    const fallback = repo.values[next.activeModeId] ?? Object.values(repo.values)[0];
    if (fallback === undefined) continue;
    const values: DesignVariable["values"] = {};
    for (const mode of current.modes) values[mode.id] = repo.values[mode.id] ?? fallback;
    variables.push({ ...repo, values });
  }
  return { modes: current.modes, activeModeId: current.activeModeId, variables };
}

/**
 * The editor's actions for a Re-sync: one PUSH_HISTORY, then the items and variables that changed,
 * so a single Cmd+Z undoes it. Nothing changed: no actions, no history entry.
 */
export function resyncActions(current: UnifiedCanvasState, next: UnifiedCanvasState): CanvasAction[] {
  const actions: CanvasAction[] = [];
  const currentById = new Map(current.items.map((item) => [item.id, item]));
  for (const item of next.items) {
    const before = currentById.get(item.id);
    if (!before) actions.push({ type: "ADD_ITEM", item });
    else if (before !== item) actions.push({ type: "UPDATE_ITEM", itemId: item.id, changes: item });
  }
  if (next.variables && JSON.stringify(next.variables) !== JSON.stringify(current.variables)) {
    actions.push({ type: "SET_VARIABLE_STORE", store: next.variables });
  }
  return actions.length > 0 ? [{ type: "PUSH_HISTORY", description: "Re-sync from repo" }, ...actions] : [];
}

export type ResyncProjectRef = { id: string; convexProjectId?: string; linkedRepo?: LinkedRepoInfo };
export type ResyncOptions = {
  /** Signed in with Convex; null when Convex is off or signed out (local only). */
  convex: ConvexReactClient | null;
  /** Aborts the requests; an aborted re-sync saves nothing and resolves quietly. */
  signal?: AbortSignal;
  /** For the error copy of a public repo that 404s, as in onboarding. */
  github?: { connected: boolean; configured: boolean };
  /** In the editor: apply the merge to the live canvas (as one undoable step) instead of storage. */
  applyCanvas?: (merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState) => void;
};

const running = new Map<string, Promise<void>>();

export function isResyncing(projectId: string): boolean {
  return running.has(projectId);
}

/**
 * Re-reads the linked repo (same repo, branch and app root as before), retakes the page captures,
 * merges them into the canvas with `mergeResync`, then saves the repo snapshot through the same
 * mutation as onboarding. A second call for a project already re-syncing joins the running one.
 * Errors carry onboarding's copy (`setupErrorFrom` maps them for display).
 */
export function resyncProject(project: ResyncProjectRef, opts: ResyncOptions): Promise<void> {
  const existing = running.get(project.id);
  if (existing) return existing;
  const run = runResync(project, opts).finally(() => running.delete(project.id));
  running.set(project.id, run);
  return run;
}

async function runResync(project: ResyncProjectRef, opts: ResyncOptions): Promise<void> {
  const repo = project.linkedRepo;
  if (!repo || repo.source !== "github") throw new Error("This project is not linked to a GitHub repo.");
  const signal = opts.signal ?? new AbortController().signal;
  const target: AnalyzeTarget = repo.installationId
    ? {
        kind: "installed",
        repo: { installationId: repo.installationId, fullName: repo.fullName, id: repo.githubRepoId ?? 0, defaultBranch: repo.defaultBranch },
      }
    : {
        kind: "public",
        fullName: repo.fullName,
        githubConnected: opts.github?.connected ?? false,
        githubConfigured: opts.github?.configured ?? false,
      };
  const convex = opts.convex;
  const convexProjectId = convex && project.convexProjectId ? (project.convexProjectId as Id<"projects">) : null;
  try {
    // "" is the repo root, so the server analyzes it instead of asking Which app? again.
    const result = await analyzeTarget(target, repo.rootPath ?? "", signal, Boolean(convex));
    if (signal.aborted) return;
    const analysis = result.analysis;
    if (!analysis) throw new Error(repoInputError("unknown").message);

    let captured: CapturedPage[] = [];
    const paths = capturablePaths(analysis.routes);
    if (result.previewUrl && paths.length > 0) {
      captured = (await requestCapture(result.previewUrl, paths, signal)) ?? [];
      if (signal.aborted) return;
    }
    const references =
      result.previewUrl && captured.some((page) => page.ok)
        ? await uploadCaptures(captured, result.previewUrl, convex, convexProjectId, signal)
        : [];
    if (signal.aborted) return;

    const baseline = getProjectState(project.id).canvas?.repoVariables ?? null;
    const merge = (canvas: UnifiedCanvasState) =>
      mergeResync(canvas, { variableStore: analysis.variableStore, baseline, captured: references });
    // From here on nothing is aborted: the canvas, then the repo snapshot, then the link.
    if (opts.applyCanvas) opts.applyCanvas(merge);
    else if (convex && convexProjectId) await saveRemoteCanvas(convex, convexProjectId, project.id, merge);
    else saveLocalCanvas(project.id, merge);
    if (convex && convexProjectId) await saveRepoBootstrap(convex, convexProjectId, analysis);
    recordSync(project.id, repo, analysis);
  } catch (error) {
    if (signal.aborted) return;
    throw error;
  }
}

/** Merges into the Convex canvas document at the revision it was read, once more on a conflict. */
async function saveRemoteCanvas(
  convex: ConvexReactClient,
  projectId: Id<"projects">,
  localId: string,
  merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const doc = withDecodedCanvasState(await convex.query(api.projects.loadCanvas, { projectId }));
    if (!doc || !isValidRemoteCanvasState(doc.state)) return saveLocalCanvas(localId, merge);
    const merged = { ...merge(normalizeRemoteCanvasState(doc.state)), updatedAt: new Date().toISOString() };
    const payload = prepareCanvasDocumentSave(merged);
    try {
      await convex.mutation(api.projects.saveCanvas, {
        projectId,
        state: encodeStoredCanvasState(payload.state),
        expectedRevision: doc.revision,
        schemaVersion: payload.schemaVersion,
      });
      return;
    } catch (error) {
      const conflict = error instanceof Error && error.message.includes("CANVAS_REVISION_CONFLICT");
      if (!conflict || attempt >= 1) throw error;
    }
  }
}

/** Local only: saveUnifiedCanvas keeps the last good canvas when storage is full; say so. */
function saveLocalCanvas(projectId: string, merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState): void {
  const merged = { ...merge(loadSavedUnifiedCanvas(projectId) ?? createEmptyCanvas()), updatedAt: new Date().toISOString() };
  saveUnifiedCanvas(projectId, merged);
  if (loadSavedUnifiedCanvas(projectId)?.updatedAt !== merged.updatedAt) {
    throw new Error("Browser storage is full, so the re-synced canvas was not saved. Your canvas is unchanged.");
  }
}

/** The link records the new ref and sync time; the analysis's variables become the next merge base. */
function recordSync(projectId: string, repo: LinkedRepoInfo, analysis: RepoAnalysisResult): void {
  const linkedRepo: LinkedRepoInfo = { ...repo, ...analysis.linkedRepo, lastAnalyzedAt: Date.now() };
  const local = getProjectById(projectId);
  if (local) saveProject({ ...local, linkedRepo, linkedRepoKey: linkedRepo.repoKey ?? local.linkedRepoKey });
  upsertProjectState(projectId, { canvas: { repoVariables: analysis.variableStore } });
  window.dispatchEvent(new Event("projects-updated"));
}
