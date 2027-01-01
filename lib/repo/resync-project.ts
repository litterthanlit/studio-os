// lib/repo/resync-project.ts
// Re-sync: read the linked repo again and retake the page captures, so a linked project never goes
// stale. `mergeResync` is pure; `resyncProject` runs the onboarding requests and saves.

import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import { markFitOnOpen } from "@/lib/canvas/fit-on-open";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { getNodeTree, withUpdatedTree } from "@/lib/canvas/canvas-item-conversion";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
  type ArtboardItem,
  type CanvasItem,
  type ReferenceItem,
  type UnifiedCanvasState,
} from "@/lib/canvas/unified-canvas-state";
import { getProjectById, sameLocalProject, trySaveLocalProject, upsertProjectState, type StoredProject } from "@/lib/project-store";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { captureBasePath, splitCaptureCandidates } from "@/lib/repo/capture-paths";
import { saveRepoBootstrap } from "@/lib/repo/create-project-from-analysis";
import { mergeIntoRemoteCanvas } from "@/lib/repo/remote-canvas";
import { INSTALLATION_BLOCKED_CODE } from "@/lib/repo/installation-access";
import { ProjectSetupError, findInstalledRepo, repoInputError } from "@/lib/repo/repo-picker";
import type { GithubRepoSummary } from "@/lib/repo/github-app";
import { mergeRepoVariables } from "@/lib/repo/repo-variables";
import type { LinkedRepoInfo, RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  analyzeTarget, editorOpens, INCOMPLETE_PROJECT_NOTICE, readWithin, requestCapture, setupErrorFrom,
  uploadCapturesAndArtboards, type AnalyzeTarget,
} from "@/lib/repo/setup-requests";
import {
  CAPTURE_ARTBOARD_ID_PREFIX,
  hashDesignTree,
  MAX_MERGED_CANVAS_BYTES,
  normalizeCaptureRoute,
  PAIR_GAP,
  PAIR_STRIDE_GAP,
  SCREEN_GAP,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  SCREEN_X,
  SCREEN_Y,
  utf8ByteLength,
} from "@/lib/repo/setup-steps";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";

const ROW_GAP = 20;
/** Space between a new capture row and the items already on the canvas (getArtboardStartX's buffer). */
const ROW_BUFFER = 120;

export type ResyncInput = {
  /** The new analysis's variables. Each canvas token's `repoValues` is the merge base. */
  variableStore: DesignVariableStore;
  /** One reference per page captured this time (`buildCaptureReferences`). */
  captured: ReferenceItem[];
  /** Editable page artboards captured this time (`buildCaptureArtboards`). */
  artboards?: ArtboardItem[];
  /**
   * The deployed site's base path (`captureBasePath`), `/repo/` for `https://u.github.io/repo`.
   * Captures match on their path under it, so `/repo/about` replaces an older capture of `/about`.
   */
  basePath?: string | null;
};

export function isCaptureReference(item: CanvasItem): item is ReferenceItem {
  return item.kind === "reference" && isCapturedPageReference(item);
}

export function isCaptureArtboard(item: CanvasItem): item is ArtboardItem {
  return item.kind === "artboard" && item.id.startsWith(CAPTURE_ARTBOARD_ID_PREFIX);
}

function captureArtboardRoute(item: ArtboardItem): string {
  return normalizeCaptureRoute(item.captureSourceRoute ?? item.name);
}

/**
 * The page a capture shows: its URL's path under the site's base path, so a new deployment domain
 * still matches. A path outside the base path (a capture taken before base paths were honored) is
 * compared as it is.
 */
function capturePath(ref: ReferenceItem, basePath: string | null | undefined): string | null {
  if (ref.captureSourceRoute) return ref.captureSourceRoute;
  let path = ref.title ?? null;
  if (ref.sourceUrl) {
    try {
      path = new URL(ref.sourceUrl).pathname;
    } catch {
      // keep the title
    }
  }
  if (path && basePath && basePath !== "/" && (path.startsWith(basePath) || `${path}/` === basePath)) {
    path = `/${path.slice(basePath.length)}`;
  }
  return path && path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** Upgrade only the exact automatic thumbnail row. Never rearrange a custom canvas. */
function hasOriginalCaptureLayout(canvas: UnifiedCanvasState): boolean {
  const refs = canvas.items.filter(isCaptureReference);
  const boards = canvas.items.filter(isCaptureArtboard);
  if (!refs.length || refs.length + boards.length !== canvas.items.length || canvas.agentDirections?.length) return false;
  let x = 100;
  let paired = 0;
  for (const ref of refs) {
    if (ref.x !== x || ref.y !== 146 || ref.width !== 180 || ref.height !== 120 || ref.locked ||
        ref.annotation || ref.roles?.length || ref.regions?.length || ref.isStyleRef || (ref.weight && ref.weight !== "default")) return false;
    const board = boards.find((ab) => captureArtboardRoute(ab) === ref.title);
    x += ref.width;
    if (!board) {
      x += ROW_GAP;
      continue;
    }
    const tree = getNodeTree(board);
    const height = tree?.style.height;
    const originalHeight = typeof height === "number" ? Math.min(4000, Math.max(900, Math.round(height))) : 900;
    if (!tree || board.locked || board.name !== ref.title || board.width !== 1440 || board.height !== originalHeight ||
        board.x !== x + PAIR_GAP || board.y !== ref.y ||
        board.captureSourceTreeHash !== hashDesignTree(tree)) return false;
    x = board.x + board.width + PAIR_STRIDE_GAP;
    paired++;
  }
  return paired === boards.length;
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
    const path = capturePath(ref, input.basePath);
    if (path && !capturedByPath.has(path)) capturedByPath.set(path, ref);
  }
  const artboardsByPath = new Map<string, ArtboardItem>();
  for (const ab of input.artboards ?? []) {
    const key = captureArtboardRoute(ab);
    if (!artboardsByPath.has(key)) artboardsByPath.set(key, ab);
  }
  const replacedArtboards = new Set<string>();
  const nextVariables = mergeRepoVariables(canvas.variables, input.variableStore);
  const fitsCanvasBudget = (candidateItems: CanvasItem[]): boolean =>
    utf8ByteLength(JSON.stringify({ ...canvas, items: candidateItems, variables: nextVariables })) <= MAX_MERGED_CANVAS_BYTES;

  const replaced = new Set<string>();
  const items: CanvasItem[] = [...canvas.items];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (isCaptureReference(item)) {
      const path = capturePath(item, input.basePath);
      const next = path ? capturedByPath.get(path) : undefined;
      if (!path || !next || replaced.has(path)) continue;
      replaced.add(path);
      // Older captures need the app route even if their pixels haven't changed.
      if (next.contentHash && next.contentHash === item.contentHash) {
        if (next.captureSourceRoute && !item.captureSourceRoute)
          items[i] = { ...item, captureSourceRoute: next.captureSourceRoute };
        continue;
      }
      items[i] = {
        ...item,
        imageUrl: next.imageUrl,
        sourceUrl: next.sourceUrl,
        captureSourceRoute: next.captureSourceRoute,
        storageId: next.storageId,
        contentHash: next.contentHash,
        ...(item.referenceKind ?? next.referenceKind
          ? { referenceKind: item.referenceKind ?? next.referenceKind }
          : {}),
        extracted: undefined,
        compositionAnalysis: undefined,
        perception: undefined,
      };
      continue;
    }
    if (isCaptureArtboard(item)) {
      const key = captureArtboardRoute(item);
      const next = artboardsByPath.get(key);
      if (!next || replacedArtboards.has(key)) continue;
      replacedArtboards.add(key);
      const nextTree = getNodeTree(next);
      if (!nextTree) continue;
      const prevTree = getNodeTree(item);
      const prevHash = prevTree ? hashDesignTree(prevTree) : null;
      const nextHash = next.captureSourceTreeHash ?? hashDesignTree(nextTree);
      // Never overwrite designer edits: only refresh when the current tree still matches the last imported hash.
      if (!item.captureSourceTreeHash || prevHash !== item.captureSourceTreeHash || prevHash === nextHash) {
        continue;
      }
      const nextHeight =
        typeof next.height === "number" && Number.isFinite(next.height) && next.height > 0
          ? next.height
          : item.height;
      const updated = {
        ...(withUpdatedTree(item, nextTree) as ArtboardItem),
        height: nextHeight,
        captureSourceRoute: key,
        captureSourceTreeHash: nextHash,
        captureViewportOnly: next.captureViewportOnly,
      };
      const trial = items.slice();
      trial[i] = updated;
      if (fitsCanvasBudget(trial)) {
        items[i] = updated;
      }
    }
  }

  const freshRefEntries = [...capturedByPath.entries()].filter(([path]) => !replaced.has(path));
  const freshAbByPath = new Map(
    [...artboardsByPath.entries()].filter(([key]) => !replacedArtboards.has(key)),
  );
  const hasPairedFresh = freshRefEntries.some(([path]) => freshAbByPath.has(path));

  if (freshRefEntries.length > 0 || freshAbByPath.size > 0) {
    const ids = new Set(items.map((item) => item.id));
    let zIndex = items.reduce((max, item) => Math.max(max, item.zIndex ?? 0), 0);
    const allocId = (baseId: string): string => {
      let id = baseId;
      for (let n = 2; ids.has(id); n++) id = `${baseId}-${n}`;
      ids.add(id);
      return id;
    };

    if (hasPairedFresh && items.some(isCaptureReference)) {
      // Append pairs side by side only when extending an existing set of screens.
      let x = Math.max(...items.map((item) => item.x + item.width)) + ROW_BUFFER;
      const y = freshRefEntries[0]![1].y;
      const placedArtboards = new Set<string>();

      for (const [path, ref] of freshRefEntries) {
        const refItem: ReferenceItem = { ...ref, id: allocId(ref.id), x, y, zIndex: ++zIndex };
        items.push(refItem);
        const ab = freshAbByPath.get(path);
        if (ab) {
          placedArtboards.add(path);
          const candidateAb: ArtboardItem = {
            ...ab,
            id: allocId(ab.id),
            x: x + refItem.width + PAIR_GAP,
            y,
            zIndex: ++zIndex,
          };
          if (fitsCanvasBudget([...items, candidateAb])) {
            items.push(candidateAb);
            x += refItem.width + PAIR_GAP + candidateAb.width + PAIR_STRIDE_GAP;
          } else {
            x += refItem.width + ROW_GAP;
          }
        } else {
          x += refItem.width + ROW_GAP;
        }
      }

      for (const [path, ab] of freshAbByPath.entries()) {
        if (placedArtboards.has(path)) continue;
        const candidateAb: ArtboardItem = { ...ab, id: allocId(ab.id), x, y, zIndex: ++zIndex };
        if (fitsCanvasBudget([...items, candidateAb])) {
          items.push(candidateAb);
          x += candidateAb.width + PAIR_STRIDE_GAP;
        }
      }
    } else {
      // Append unpaired screens to an existing row. For the first batch, keep the import grid
      // clear of the Moodboard and place any editable copies to its right.
      const fresh = freshRefEntries.map(([, ref]) => ref);
      if (fresh.length > 0) {
        const row = items.filter(isCaptureReference);
        if (row.length > 0) {
          const width = fresh.reduce((sum, ref) => sum + ref.width, 0) + ROW_GAP * (fresh.length - 1);
          const height = Math.max(...fresh.map((ref) => ref.height));
          const others = items.filter((item) => !isCaptureReference(item));
          const last = row.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a));
          let x = last.x + last.width + ROW_GAP;
          const y = last.y;
          const hits = (item: CanvasItem) =>
            item.x < x + width && item.x + item.width > x && item.y < y + height && item.y + item.height > y;
          if (others.some(hits)) x = Math.max(...items.map((item) => item.x + item.width)) + ROW_BUFFER;
          for (const ref of fresh) {
            items.push({ ...ref, id: allocId(ref.id), x, y, zIndex: ++zIndex });
            x += ref.width + ROW_GAP;
          }
        } else {
          const overlapsExisting = fresh.some((ref) =>
            items.some(
              (item) =>
                item.x < ref.x + ref.width &&
                item.x + item.width > ref.x &&
                item.y < ref.y + ref.height &&
                item.y + item.height > ref.y,
            ),
          );
          const dx =
            items.length > 0 && overlapsExisting
              ? Math.max(...items.map((item) => item.x + item.width)) + ROW_BUFFER - Math.min(...fresh.map((ref) => ref.x))
              : 0;
          for (const ref of fresh) {
            items.push({ ...ref, id: allocId(ref.id), x: ref.x + dx, y: ref.y, zIndex: ++zIndex });
          }
        }
      }
      if (freshAbByPath.size > 0) {
        const remaining = [...freshAbByPath.values()];
        // Even if all screenshot uploads failed, reserve the full Moodboard width.
        let x = items.length > 0
          ? Math.max(SCREEN_X, ...items.map((item) => item.x + item.width + ROW_BUFFER))
          : remaining[0]!.x;
        const y = remaining[0]!.y;
        for (const ab of remaining) {
          const candidateAb: ArtboardItem = { ...ab, id: allocId(ab.id), x, y, zIndex: ++zIndex };
          if (fitsCanvasBudget([...items, candidateAb])) {
            items.push(candidateAb);
            x += candidateAb.width + PAIR_STRIDE_GAP;
          }
        }
      }
    }
  }

  // An empty project or a pristine legacy import should look identical to a new import.
  // Even when a Re-sync only refreshes part of a pristine legacy row (e.g. 5 of 6 pages),
  // upgrade the untouched row into the full-size screen grid instead of leaving refreshed
  // screens stuck at 180 px.
  const pristineLegacy = hasOriginalCaptureLayout(canvas);
  if (!canvas.items.length || pristineLegacy) {
    const targets = items.map((item) => isCaptureReference(item)
      ? capturedByPath.get(capturePath(item, input.basePath) ?? "")
      : isCaptureArtboard(item) ? artboardsByPath.get(captureArtboardRoute(item)) : undefined);
    if (targets.every(Boolean) && new Set(targets).size === items.length) {
      const arranged = items.map((item, index) => {
        const { x, y, width, height } = targets[index]!;
        return { ...item, x, y, width, height: item.kind === "reference" ? height : item.height };
      });
      return { ...canvas, items: arranged, variables: nextVariables };
    }
    const hadCaptureUpdate =
      replaced.size > 0 ||
      replacedArtboards.size > 0 ||
      freshRefEntries.length > 0 ||
      freshAbByPath.size > 0;
    if (pristineLegacy && hadCaptureUpdate) {
      const captureRefs = items.filter(isCaptureReference);
      const columns = captureRefs.length === 4 ? 2 : 3;
      const refLayout = new Map<string, { x: number; y: number; width: number; height: number }>();
      let maxRefRight = SCREEN_X;
      captureRefs.forEach((ref, index) => {
        const rx = SCREEN_X + (index % columns) * (SCREEN_WIDTH + SCREEN_GAP);
        const ry = SCREEN_Y + Math.floor(index / columns) * (SCREEN_HEIGHT + SCREEN_GAP);
        refLayout.set(ref.id, { x: rx, y: ry, width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
        maxRefRight = Math.max(maxRefRight, rx + SCREEN_WIDTH);
      });
      let abX = captureRefs.length > 0 ? maxRefRight + SCREEN_WIDTH : SCREEN_X;
      const arranged = items.map((item) => {
        if (isCaptureReference(item)) {
          const rect = refLayout.get(item.id)!;
          return { ...item, ...rect };
        }
        if (isCaptureArtboard(item)) {
          const next = { ...item, x: abX, y: SCREEN_Y };
          abX += item.width + PAIR_STRIDE_GAP;
          return next;
        }
        return item;
      });
      return { ...canvas, items: arranged, variables: nextVariables };
    }
  }
  return { ...canvas, items, variables: nextVariables };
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

export type ResyncProjectRef = {
  id: string;
  convexProjectId?: string;
  localId?: string;
  createdAt?: string;
  linkedRepo?: LinkedRepoInfo;
};
export type ResyncOptions = {
  /** Convex when it is configured (as in onboarding); null when it is off (local only). */
  convex: ConvexReactClient | null;
  /** Aborts the requests; an aborted re-sync saves nothing and resolves "aborted". */
  signal?: AbortSignal;
  /** For the error copy of a public repo that 404s, as in onboarding. */
  github?: { connected: boolean; configured: boolean; play?: boolean };
  /**
   * In the editor: apply the merge to the live canvas (as one undoable step) instead of storage, and
   * return the state it applied.
   */
  applyCanvas?: (merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState) => UnifiedCanvasState;
  /** Captures finished. A save is now in progress and cannot be cancelled. */
  onSaving?: () => void;
  /** Called with non-fatal analysis and screen capture warnings when present. */
  onWarnings?: (warnings: string[], info: { treeTruncated: boolean }) => void;
};
/** "applied": the canvas and the link were saved. "aborted": nothing was saved. */
export type ResyncOutcome = "applied" | "aborted";

type ResyncPhase = {
  saving: boolean;
  warnings: string[];
  treeTruncated: boolean;
  observers: Set<Pick<ResyncOptions, "signal" | "onSaving" | "onWarnings">>;
};
const running = new Map<string, { run: Promise<ResyncOutcome>; phase: ResyncPhase }>();

function observe(phase: ResyncPhase, { signal, onSaving, onWarnings }: ResyncOptions) {
  if (signal?.aborted) return;
  if (phase.warnings.length) onWarnings?.(phase.warnings, { treeTruncated: phase.treeTruncated });
  if (phase.saving) onSaving?.();
  else phase.observers.add({ signal, onSaving, onWarnings });
}

/**
 * Re-reads the linked repo (same repo, branch and app root as before), retakes the page captures,
 * merges them into the canvas with `mergeResync`, then saves the repo snapshot (with the merged
 * variables) through the same mutation as onboarding. A second call for a project already
 * re-syncing joins the running one. An aborted read is dropped at once. Once the canvas can
 * change, keep the same run and its actual outcome until the last write has settled.
 */
export function resyncProject(project: ResyncProjectRef, opts: ResyncOptions): Promise<ResyncOutcome> {
  const original = getProjectById(project.id);
  const identity = project.convexProjectId
    ? ["online", project.convexProjectId]
    : ["local", project.id, project.createdAt ? project.localId : original?.localId, project.createdAt ?? original?.createdAt];
  const key = JSON.stringify(identity);
  const existing = running.get(key);
  if (existing) {
    observe(existing.phase, opts);
    return existing.run;
  }
  const phase: ResyncPhase = { saving: false, warnings: [], treeTruncated: false, observers: new Set() };
  observe(phase, opts);
  const run = runResync(project, opts, original, phase);
  running.set(key, { run, phase });
  const drop = () => {
    if (running.get(key)?.run === run) running.delete(key);
  };
  const dropRead = () => { if (!phase.saving) drop(); };
  opts.signal?.addEventListener("abort", dropRead, { once: true });
  void run.then(drop, drop).finally(() => opts.signal?.removeEventListener("abort", dropRead));
  return run;
}

const NO_ACCESS_ERROR_MESSAGE = repoInputError("no_access").message;
const NOT_FOUND_ERROR_MESSAGE = repoInputError("not_found").message;

function isForbiddenAnalyzeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: unknown }).status;
  if (status === 403) return true;
  return err.message === NO_ACCESS_ERROR_MESSAGE;
}

function isNotFoundAnalyzeError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { status?: unknown }).status;
  if (status === 404) return true;
  return err.message === NOT_FOUND_ERROR_MESSAGE;
}

function withResolvedLinkedRepo(
  analysis: RepoAnalysisResult,
  target: AnalyzeTarget,
): RepoAnalysisResult {
  if (target.kind === "installed") {
    return {
      ...analysis,
      linkedRepo: {
        ...analysis.linkedRepo,
        installationId: target.repo.installationId,
        ...(target.repo.id > 0 ? { githubRepoId: target.repo.id } : {}),
      },
    };
  }
  if (target.kind === "public") {
    const nextLinkedRepo: LinkedRepoInfo = { ...analysis.linkedRepo };
    delete nextLinkedRepo.installationId;
    return {
      ...analysis,
      linkedRepo: nextLinkedRepo,
    };
  }
  return analysis;
}

/**
 * Builds the analyze target for Re-sync. Projects originally linked through the deleted OAuth mode
 * lack an `installationId`; when GitHub App access is available (or unknown), resolve the repo
 * against the user's current installations before falling back to unauthenticated public access.
 * Pass `ignoreStoredInstallationId: true` when recovering from a stale/revoked `installationId`.
 */
export async function resolveResyncTarget(
  repo: LinkedRepoInfo,
  opts: {
    signal: AbortSignal;
    github?: ResyncOptions["github"];
    fetchImpl?: typeof fetch;
    ignoreStoredInstallationId?: boolean;
  },
): Promise<AnalyzeTarget> {
  if (repo.installationId && !opts.ignoreStoredInstallationId) {
    return {
      kind: "installed",
      repo: {
        installationId: repo.installationId,
        fullName: repo.fullName,
        id: repo.githubRepoId ?? 0,
        defaultBranch: repo.defaultBranch,
      },
    };
  }
  if (opts.github?.connected !== false) {
    // A public retry would clear the installed link. Only a complete lookup
    // can tell us that a previously installed project is no longer listed.
    const unavailable = () => new ProjectSetupError("Studio couldn’t check access to the project on GitHub. Check your connection and try again.");
    try {
      const doFetch = opts.fetchImpl ?? fetch;
      const data = await readWithin(opts.signal, 20_000, async signal => {
        const res = await doFetch("/api/integrations/github/repos", { cache: "no-store", signal });
        if (!res.ok) return null;
        return (await res.json()) as { repos?: unknown; warnings?: unknown };
      });
      if (Array.isArray(data?.repos)) {
        const repos = data.repos as Array<GithubRepoSummary & { installationId: number }>;
        const valid = (item: typeof repos[number]) =>
          typeof item?.fullName === "string" && item.fullName.includes("/") &&
          Number.isSafeInteger(item.installationId) && item.installationId > 0 &&
          Number.isSafeInteger(item.id) && item.id > 0;
        const matched = findInstalledRepo(repos, repo.fullName);
        if (matched && valid(matched)) {
          return {
            kind: "installed",
            repo: {
              installationId: matched.installationId,
              fullName: matched.fullName,
              id: matched.id,
              defaultBranch: repo.defaultBranch || matched.defaultBranch,
            },
          };
        }
        if (opts.ignoreStoredInstallationId && (!repos.every(valid) ||
          (data.warnings !== undefined && (!Array.isArray(data.warnings) || data.warnings.length)))) {
          throw unavailable();
        }
      } else if (opts.ignoreStoredInstallationId) {
        throw unavailable();
      }
    } catch (error) {
      if (opts.signal.aborted || error instanceof ProjectSetupError) throw error;
      if (opts.ignoreStoredInstallationId) throw unavailable();
      // Initial public imports have no installed link to lose.
    }
  }
  return {
    kind: "public",
    fullName: repo.fullName,
    ...(repo.defaultBranch ? { branch: repo.defaultBranch } : {}),
    githubConnected: opts.github?.connected ?? false,
    githubConfigured: opts.github?.configured ?? false,
  };
}

async function analyzeResyncTargetWithRecovery(
  repo: LinkedRepoInfo,
  opts: {
    signal: AbortSignal;
    github?: ResyncOptions["github"];
    convexReady: boolean;
  },
): Promise<{
  target: AnalyzeTarget;
  result: Awaited<ReturnType<typeof analyzeTarget>>;
}> {
  const initialTarget = await resolveResyncTarget(repo, {
    signal: opts.signal,
    github: opts.github,
  });
  if (opts.signal.aborted) {
    throw new DOMException("aborted", "AbortError");
  }

  if (opts.github?.play && (initialTarget.kind !== "installed" || !initialTarget.repo.id))
    throw new ProjectSetupError("Connect this repository to GitHub before opening Play.");
  try {
    // Preserve the distinction between an unknown/unset root (`undefined`, allowing app-root
    // inference to recover a missing subfolder) and an explicitly selected repo root (`""`).
    const result = await analyzeTarget(initialTarget, repo.rootPath, opts.signal, opts.convexReady);
    return { target: initialTarget, result };
  } catch (initialError) {
    // A Play connection must never turn a failed grant into a public import.
    if (opts.github?.play || opts.signal.aborted || initialTarget.kind !== "installed") {
      throw initialError;
    }

    const forbidden = isForbiddenAnalyzeError(initialError);
    const notFound = !forbidden && isNotFoundAnalyzeError(initialError);
    if (!forbidden && !notFound) {
      throw initialError;
    }

    const refreshedTarget = await resolveResyncTarget(repo, {
      signal: opts.signal,
      github: opts.github,
      ignoreStoredInstallationId: true,
    });
    if (opts.signal.aborted) {
      throw new DOMException("aborted", "AbortError");
    }

    const hasNewInstallation =
      refreshedTarget.kind === "installed" &&
      refreshedTarget.repo.installationId !== initialTarget.repo.installationId;
    const canTryPublicFallback = refreshedTarget.kind === "public";

    if (!hasNewInstallation && !canTryPublicFallback) {
      throw initialError;
    }

    try {
      const result = await analyzeTarget(refreshedTarget, repo.rootPath, opts.signal, opts.convexReady);
      return { target: refreshedTarget, result };
    } catch (retryError) {
      if (opts.signal.aborted) throw retryError;
      if (
        refreshedTarget.kind === "public" &&
        opts.github?.connected !== false
      ) {
        throw initialError;
      }
      if (
        refreshedTarget.kind === "public" &&
        ((retryError as { action?: unknown } | null)?.action !== "connect_github" ||
          (initialError as { code?: unknown } | null)?.code === INSTALLATION_BLOCKED_CODE)
      ) {
        throw initialError;
      }
      throw retryError;
    }
  }
}

async function runResync(
  project: ResyncProjectRef,
  opts: ResyncOptions,
  original: StoredProject | null,
  phase: ResyncPhase,
): Promise<ResyncOutcome> {
  const repo = project.linkedRepo;
  if (!repo || repo.source !== "github") throw new ProjectSetupError("This project is not linked to a GitHub repo.");
  const signal = opts.signal ?? new AbortController().signal;
  const convex = opts.convex;
  const convexProjectId = convex && project.convexProjectId ? (project.convexProjectId as Id<"projects">) : null;
  // The card may already have changed while GitHub access was being
  // checked, or another tab may replace it while the read is in flight.
  const requireOriginalCard = () => {
    if (project.convexProjectId) return;
    const current = getProjectById(project.id);
    const selected = project.createdAt ? { createdAt: project.createdAt, localId: project.localId } : original;
    if (!current || !selected || !sameLocalProject(current, selected)) {
      throw new ProjectSetupError("This project changed. Open the current project and try again.");
    }
  };
  try {
    requireOriginalCard();
    const initial = await analyzeResyncTargetWithRecovery(repo, {
      signal,
      github: opts.github,
      convexReady: Boolean(convex),
    });
    const { target } = initial;
    let { result } = initial;
    if (signal.aborted) return "aborted";
    // Legacy monorepo projects linked at the repo root before explicit `rootPath: ""` was stored
    // have `repo.rootPath === undefined`; if the server asks "Which app?" and repo root is valid,
    // fall back to explicitly re-syncing the repo root (`""`).
    if (!result.analysis && repo.rootPath === undefined && result.appRoots.includes("")) {
      result = await analyzeTarget(target, "", signal, Boolean(convex));
      if (signal.aborted) return "aborted";
    }
    if (!result.analysis) throw new ProjectSetupError(repoInputError("unknown").message);
    const analysis = withResolvedLinkedRepo(result.analysis, target);
    if (opts.github?.play && ((analysis.linkedRepo.rootPath ?? "") !== (repo.rootPath ?? "")
      || analysis.linkedRepo.fullName.toLowerCase() !== repo.fullName.toLowerCase()
      || !/^[0-9a-f]{40}$/.test(analysis.linkedRepo.lastSyncedRef ?? ""))) {
      throw new ProjectSetupError("Check this app and its branch in GitHub settings before opening Play.");
    }
    const resyncWarnings = result.treeTruncated ? [INCOMPLETE_PROJECT_NOTICE] : result.warnings ?? [];
    let captured: CapturedPage[] = [];
    if (result.previewUrl && !opts.github?.play) {
      const { paths, fallbackPaths } = splitCaptureCandidates(analysis.routes);
      captured =
        (await requestCapture(result.previewUrl, paths.length ? paths : ["/"], signal, {
          fallbackPaths,
          discoverNavigation: true,
          opens: editorOpens(analysis),
        })) ?? [];
      if (signal.aborted) return "aborted";
    }
    const { references, artboards } =
      result.previewUrl && captured.some((page) => page.ok)
        ? await uploadCapturesAndArtboards(captured, result.previewUrl, convex, convexProjectId, signal)
        : { references: [], artboards: [] };
    if (signal.aborted) return "aborted";

    // The repo can sync successfully while none of its screens could be refreshed.
    const warnings = [...resyncWarnings];
    const pictures = captured.filter(page => page.ok).length;
    const missed = captured.filter(page => !page.ok);
    if (!result.previewUrl) {
      warnings.push("Studio couldn’t find a public website to refresh the pictures. Add your website on GitHub or paste a screenshot.");
    } else if (pictures > references.length) {
      warnings.unshift(`Studio saved ${references.length} of ${pictures} page pictures. Check your connection and try again.`);
    } else if (missed.length) {
      const failures = missed.slice(0, 3).map(page => page.path + (page.reason === "login_wall"
        ? " needs sign-in" : page.reason === "timeout" ? " took too long to load" : " didn’t load"));
      const action = missed.every(page => page.reason === "login_wall")
        ? "Studio opens pages signed out. Paste a screenshot of the signed-in view."
        : "Check that the pages work signed out and try again.";
      warnings.unshift(`Studio couldn’t refresh ${missed.length === 1 ? "one picture" : missed.length + " pictures"}. ${failures.join(", ")}. ${action}`);
    } else if (!references.length && !artboards.length) {
      warnings.push("Studio couldn’t refresh the pictures. Check that the pages work without signing in and try again.");
    }
    phase.warnings = warnings;
    phase.treeTruncated = Boolean(result.treeTruncated);
    if (warnings.length) {
      for (const observer of [...phase.observers]) {
        if (!observer.signal?.aborted) observer.onWarnings?.(warnings, { treeTruncated: phase.treeTruncated });
      }
    }

    const merge = (canvas: UnifiedCanvasState) => {
      const next = mergeResync(canvas, {
        variableStore: analysis.variableStore,
        captured: references,
        artboards,
        basePath: result.previewUrl ? captureBasePath(result.previewUrl) : null,
      });
      const hadScreens = canvas.items.some((item) => isCaptureReference(item) && item.width === 1440);
      if (!hadScreens && next.items.some((item) => isCaptureReference(item) && item.width === 1440)) {
        markFitOnOpen(project.id);
      }
      return next;
    };
    if (signal.aborted) return "aborted";
    requireOriginalCard();
    if (project.convexProjectId && !convex) throw new ProjectSetupError("Sign in again before updating this project.");
    // From here on nothing is aborted: the canvas, then the repo snapshot, then the link.
    phase.saving = true;
    for (const observer of phase.observers) {
      if (!observer.signal?.aborted) observer.onSaving?.();
    }
    phase.observers.clear();
    const saved = opts.applyCanvas
      ? opts.applyCanvas(merge)
      : convex && convexProjectId
        ? await mergeIntoRemoteCanvas(convex, convexProjectId, merge, { snapshot: true })
        : saveLocalCanvas(project.id, merge);
    if (convex && convexProjectId) {
      try {
        await saveRepoBootstrap(convex, convexProjectId, analysis, saved.variables ?? analysis.variableStore, {
          treeTruncated: result.treeTruncated,
          warnings: resyncWarnings,
        });
      } catch (error) {
        if (setupErrorFrom(error).action === null) throw error;
        throw new ProjectSetupError("The canvas updated, but Studio couldn’t confirm the project was saved. Check your connection and try again.");
      }
    }
    if (!project.convexProjectId) {
      requireOriginalCard();
      const repoIndex = { components: analysis.components, routes: analysis.routes };
      if (!upsertProjectState(project.id, { repoIndex })) {
        throw new ProjectSetupError("The canvas updated, but Pages and Components didn’t save. Free up browser storage, then re-sync.");
      }
    }
    if (!recordSync(project, original, repo, analysis, target) && !project.convexProjectId) {
      throw new ProjectSetupError("The canvas updated, but the repo link didn’t save. Free up browser storage, then re-sync.");
    }
    return "applied";
  } catch (error) {
    if (signal.aborted && !phase.saving) return "aborted";
    throw error;
  }
}

/** Local only: saveUnifiedCanvas keeps the last good canvas when storage is full; say so. */
function saveLocalCanvas(projectId: string, merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState): UnifiedCanvasState {
  const merged = { ...merge(loadSavedUnifiedCanvas(projectId) ?? createEmptyCanvas()), updatedAt: new Date().toISOString() };
  saveUnifiedCanvas(projectId, merged);
  if (loadSavedUnifiedCanvas(projectId)?.updatedAt !== merged.updatedAt) {
    throw new ProjectSetupError("Browser storage is full, so the re-synced canvas was not saved. Your canvas is unchanged.");
  }
  return merged;
}

/** The link records the new ref and when it synced. False when this browser could not store it. */
function recordSync(
  project: ResyncProjectRef,
  original: StoredProject | null,
  repo: LinkedRepoInfo,
  analysis: RepoAnalysisResult,
  target: AnalyzeTarget,
): boolean {
  const linkedRepo: LinkedRepoInfo = { ...repo, ...analysis.linkedRepo, lastAnalyzedAt: Date.now() };
  if (target.kind === "public") {
    delete linkedRepo.installationId;
  } else if (target.kind === "installed") {
    linkedRepo.installationId = target.repo.installationId;
  }
  const local = getProjectById(project.id);
  // A cloud save can finish after the browser switched accounts. Never
  // relink the new card. Older callers only carried the original repo link.
  const same = local && original && (local.convexProjectId
    ? local.convexProjectId === project.convexProjectId && local.convexProjectId === original.convexProjectId
    : !original.convexProjectId && sameLocalProject(local, original) &&
      (!project.convexProjectId || (!project.createdAt && original.linkedRepo?.fullName === repo.fullName)));
  const saved = !!same && trySaveLocalProject({ ...local, linkedRepo, linkedRepoKey: linkedRepo.repoKey ?? local.linkedRepoKey });
  window.dispatchEvent(new Event("projects-updated"));
  return saved;
}
