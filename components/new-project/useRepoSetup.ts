"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { RepoPickTarget } from "@/components/new-project/RepoPicker";
import { checkLocalProject, checkSavedProject, stillAvailable, UNAVAILABLE, type ActiveProjects } from "./checkSavedProject";
import type { StoredProject } from "@/lib/project-store";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { splitCaptureCandidates } from "@/lib/repo/capture-paths";
import {
  createProjectFromAnalysis,
  extractExistingRepoProject,
  type ExistingRepoProjectConflict,
} from "@/lib/repo/create-project-from-analysis";
import type { FolderPayload } from "@/lib/repo/read-folder-selection";
import { ProjectSetupError, SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  analyzeTarget,
  editorOpens,
  importNotice,
  INCOMPLETE_PROJECT_NOTICE,
  requestCapture,
  setupErrorFrom,
  uploadCapturesAndArtboards,
  type SetupError,
} from "@/lib/repo/setup-requests";
import {
  applyAnalysis,
  applyAppRoots,
  applyCapture,
  applyCreating,
  applyPreviewUrl,
  applyWarnings,
  initialSetupState,
  skipCapture,
  type SetupState,
} from "@/lib/repo/setup-steps";

export { CAPTURE_WAIT_MS, type SetupError } from "@/lib/repo/setup-requests";
export type SetupTarget = RepoPickTarget | { kind: "folder"; payload: FolderPayload; rootPath: string };
export type SetupPhase = "choose" | "progress" | "error";
type PublishedProject = { cloudId: Id<"projects"> } | { local: Pick<StoredProject, "createdAt" | "localId"> };

const SAVE_WAIT_MS = 30_000;

/** A queued write may reach the server after a reconnect. Only start a
 * fresh import if the first one stopped before submitting a project. */
function watchSave(controller: AbortController, setError: (error: SetupError | null) => void) {
  const { signal } = controller;
  let submitted = false;
  let late = false;
  let timer: number | undefined;
  function stop() {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
  function check() {
    window.clearTimeout(timer);
    setError(null);
    timer = window.setTimeout(() => {
      late = true;
      if (!submitted) controller.abort();
      setError({
        message: submitted
          ? "Studio hasn’t confirmed the save yet. Check your connection and try again. This won’t create another project."
          : "Studio couldn’t start saving your project. Check your connection and try again.",
        action: "retry",
      });
    }, SAVE_WAIT_MS);
  }
  signal.addEventListener("abort", stop);
  check();
  return {
    signal, stop, check,
    onSubmitting: () => { submitted = true; },
    get late() { return late; },
  };
}

function showSavedPictures(state: SetupState, saved: ReadonlySet<string | undefined>, outOfSpace: boolean): SetupState {
  const captured = state.pages.filter(page => page.status === "captured");
  const count = captured.filter(page => saved.has(page.path)).length;
  if (count === captured.length) return state;
  const updated: SetupState = {
    ...state,
    pages: state.pages.map(page => page.status === "captured" && !saved.has(page.path)
      ? { path: page.path, status: "skipped" } : page),
    steps: {
      ...state.steps,
      capture: { status: count ? "done" : "skipped", count: `${count} of ${captured.length}` },
    },
  };
  // importNotice covers a capture that failed entirely. Running out of space
  // needs a different recovery step even when no pictures could be kept.
  if (!count && !outOfSpace) return updated;
  const warning = outOfSpace
    ? "Studio saved your project, but this browser didn’t have space for all the page pictures. Free up space, then open the canvas and use Re-sync to try again."
    : `Studio saved ${count} of ${captured.length} page pictures. Check Details for skipped pages. Open the canvas and use Re-sync to try again.`;
  return applyWarnings(updated, [...(state.warnings ?? []), warning], state.treeTruncated);
}

/**
 * The "Reading your repo" flow: Which app? (when the tree holds several), analyze, capture the
 * deployed pages, create the project with them as references, then `openCanvas`. Every step checks
 * the abort signal: `cancel` (close, Back, a new pick) stops it before anything is created.
 */
export function useRepoSetup({
  convex,
  convexReady,
  currentUser,
  activeProjects,
  openCanvas,
  onRepoAlreadyExists,
}: {
  convex: ConvexReactClient;
  convexReady: boolean;
  currentUser: { _id: Id<"users"> } | null | undefined;
  activeProjects: ActiveProjects;
  openCanvas: (projectId: string) => void;
  onRepoAlreadyExists?: (existing: ExistingRepoProjectConflict, target: SetupTarget) => void;
}) {
  const [target, setTarget] = React.useState<SetupTarget | null>(null);
  const [rootPath, setRootPath] = React.useState<string | undefined>(undefined);
  const [state, setState] = React.useState<SetupState>(initialSetupState);
  const [analysis, setAnalysis] = React.useState<RepoAnalysisResult | null>(null);
  const [error, setError] = React.useState<SetupError | null>(null);
  // When the running step started, for the "About N s left" line.
  const [stepStartedAt, setStepStartedAt] = React.useState(0);
  // While the connect-an-agent sheet is open the canvas waits; the designer opens it from the sheet.
  const [readyProjectId, setReadyProjectId] = React.useState<string | null>(null);
  const [checkingOpen, setCheckingOpen] = React.useState(false);
  const published = React.useRef<PublishedProject | null>(null);
  const opening = React.useRef<AbortSignal | null>(null);
  const holdRef = React.useRef(false);
  const allowDuplicateRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const saving = React.useRef<ReturnType<typeof watchSave> | null>(null);
  React.useLayoutEffect(() => () => abortRef.current?.abort(), [currentUser?._id]);

  function abortRun() {
    abortRef.current?.abort();
    abortRef.current = null;
    saving.current = null;
    published.current = null;
    opening.current = null;
    setCheckingOpen(false);
  }

  /** Stops the run and drops the hold; never opens the canvas, even one that is ready and held. */
  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    holdRef.current = false;
    setReadyProjectId(null);
    saving.current = null;
    published.current = null;
    opening.current = null;
    setCheckingOpen(false);
  }

  function finish(projectId: string) {
    if (!holdRef.current) return openCanvas(projectId);
    setState((s) => ({ ...s, steps: { ...s.steps, taste: { status: "done" } } }));
    setReadyProjectId(projectId);
  }

  async function start(next: SetupTarget, chosenRoot?: string, opts?: { allowDuplicateRepo?: boolean }) {
    // Not cancel(): a retry with the connect sheet open keeps the canvas held.
    abortRun();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    const allowDuplicate = opts?.allowDuplicateRepo ?? false;
    allowDuplicateRef.current = allowDuplicate;
    setTarget(next);
    setRootPath(chosenRoot);
    setAnalysis(null);
    setError(null);
    setReadyProjectId(null);
    setState(initialSetupState());
    setStepStartedAt(Date.now());
    try {
      // Bind the entire run to this account, even while requests are in flight.
      const expectedOwnerId = currentUser?._id;
      if (convexReady && currentUser === undefined) throw new ProjectSetupError("Studio is checking your sign-in. Wait a moment and try again.");
      if (convexReady && currentUser === null) throw new Error(SIGN_IN_MESSAGE);
      const result = await analyzeTarget(next, chosenRoot, signal, convexReady);
      if (signal.aborted) return;
      const analysis = result.analysis;
      const warnings = result.treeTruncated ? [INCOMPLETE_PROJECT_NOTICE] : result.warnings;
      if (!analysis || (chosenRoot === undefined && next.kind !== "folder" && result.appRoots.length > 1)) {
        setState((s) => applyWarnings(applyAppRoots(s, result.appRoots), warnings, result.treeTruncated));
        return;
      }
      setAnalysis(analysis);
      let s = applyWarnings(
        applyPreviewUrl(applyAnalysis(initialSetupState(), analysis), result.previewUrl),
        warnings,
        result.treeTruncated,
      );
      setState(s);
      setStepStartedAt(Date.now());
      let captured: CapturedPage[] = [];
      if (result.previewUrl) {
        const { fallbackPaths } = splitCaptureCandidates(analysis.routes);
        const pages = await requestCapture(
          result.previewUrl,
          s.pages.map((p) => p.path),
          signal,
          { fallbackPaths, discoverNavigation: true, opens: editorOpens(analysis) },
        );
        if (signal.aborted) return;
        captured = pages ?? [];
        s = pages ? applyCapture(s, pages, s.pages.length) : skipCapture(s);
      }
      setState(applyCreating(s));
      const previewUrl = result.previewUrl;
      const db = convexReady ? convex : null;
      const beforeSave = s;
      let preparedPictures = 0;
      const save = watchSave(controller, setError);
      saving.current = save;
      if (signal.aborted) return;
      const { projectId } = await createProjectFromAnalysis(analysis, {
        convex: db,
        expectedOwnerId,
        onSubmitting: save.onSubmitting,
        onPublished: (id, slug) => {
          signal.throwIfAborted();
          if (!stillAvailable(expectedOwnerId, slug, id, activeProjects)) {
            throw Object.assign(new ProjectSetupError(UNAVAILABLE.message), { action: null });
          }
          published.current = { cloudId: id };
        },
        onLocalPublished: local => { if (!signal.aborted) published.current = { local }; },
        onRecovered: () => { if (!signal.aborted) holdRef.current = true; },
        signal,
        treeTruncated: result.treeTruncated,
        warnings,
        failIfRepoExists: !allowDuplicate && next.kind !== "folder",
        capturedItems: previewUrl && captured.some((p) => p.ok)
          ? async (convexProjectId) => {
              const pictures = await uploadCapturesAndArtboards(captured, previewUrl, db, convexProjectId, signal);
              preparedPictures = pictures.references.length;
              return pictures;
            }
          : undefined,
        onCanvasSaved: references => {
          const outOfSpace = !db && references.length < preparedPictures;
          s = showSavedPictures(s, new Set(references.map(ref => ref.title)), outOfSpace);
        },
      });
      if (signal.aborted) return;
      const missingPictures = beforeSave !== s;
      if (missingPictures) setState(applyCreating(s));
      // Never navigate on a delayed reply. Leave the saved canvas ready to open.
      if (save.late) setError(null);
      if (save.late || missingPictures || result.treeTruncated || importNotice(analysis, s.pages)) holdRef.current = true;
      finish(projectId);
    } catch (err) {
      if (signal.aborted) return;
      const existing = extractExistingRepoProject(err);
      if (existing?.preparing) {
        setError({
          message: "Studio is still importing this project. Check Projects when it finishes. If you closed the other tab, try again in five minutes.",
          action: "retry",
        });
        return;
      }
      if (existing && onRepoAlreadyExists) {
        onRepoAlreadyExists(existing, next);
        return;
      }
      setError(setupErrorFrom(err));
    } finally {
      if (saving.current?.signal === signal) {
        saving.current.stop();
        saving.current = null;
      }
    }
  }

  function chooseRoot(root: string) {
    if (target) void start(target, root, { allowDuplicateRepo: allowDuplicateRef.current });
  }

  function retry() {
    if (readyProjectId) return void openReadyProject();
    if (saving.current && !saving.current.signal.aborted) return saving.current.check();
    if (target) void start(target, rootPath, { allowDuplicateRepo: allowDuplicateRef.current });
  }

  async function openReadyProject() {
    const signal = abortRef.current?.signal;
    if (!readyProjectId || !signal || signal.aborted || opening.current === signal) return;
    opening.current = signal;
    setCheckingOpen(true);
    setError(null);
    const saved = published.current;
    const result = !saved ? UNAVAILABLE
      : "local" in saved ? checkLocalProject(readyProjectId, saved.local)
        : await checkSavedProject(convex, readyProjectId, saved.cloudId, signal, currentUser?._id, activeProjects);
    if (signal.aborted) return;
    if (result.ok) return openCanvas(readyProjectId);
    opening.current = null;
    setCheckingOpen(false);
    if (!result.retry) setReadyProjectId(null);
    setError({ message: result.message, action: result.retry ? "retry" : null });
  }

  function holdCanvas(hold: boolean) {
    holdRef.current = hold;
    if (!hold && readyProjectId) void openReadyProject();
  }

  const phase: SetupPhase = error ? "error" : state.appRoots && !analysis ? "choose" : "progress";
  return {
    target,
    rootPath,
    state,
    analysis,
    error,
    phase,
    stepStartedAt,
    readyProjectId,
    checkingOpen,
    warnings: state.warnings ?? [],
    treeTruncated: Boolean(state.treeTruncated),
    start,
    chooseRoot,
    retry,
    cancel,
    holdCanvas,
  };
}
