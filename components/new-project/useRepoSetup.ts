"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { RepoPickTarget } from "@/components/new-project/RepoPicker";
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

/**
 * The "Reading your repo" flow: Which app? (when the tree holds several), analyze, capture the
 * deployed pages, create the project with them as references, then `openCanvas`. Every step checks
 * the abort signal: `cancel` (close, Back, a new pick) stops it before anything is created.
 */
export function useRepoSetup({
  convex,
  convexReady,
  currentUser,
  openCanvas,
  onRepoAlreadyExists,
}: {
  convex: ConvexReactClient;
  convexReady: boolean;
  currentUser: { _id: Id<"users"> } | null | undefined;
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
  const holdRef = React.useRef(false);
  const allowDuplicateRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);
  React.useLayoutEffect(() => () => abortRef.current?.abort(), [currentUser?._id]);

  function abortRun() {
    abortRef.current?.abort();
    abortRef.current = null;
  }

  /** Stops the run and drops the hold; never opens the canvas, even one that is ready and held. */
  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    holdRef.current = false;
    setReadyProjectId(null);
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
      if (!analysis || (chosenRoot === undefined && next.kind !== "folder" && result.appRoots.length > 1)) {
        setState((s) => applyWarnings(applyAppRoots(s, result.appRoots), result.warnings, result.treeTruncated));
        return;
      }
      setAnalysis(analysis);
      let s = applyWarnings(
        applyPreviewUrl(applyAnalysis(initialSetupState(), analysis), result.previewUrl),
        result.warnings,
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
      if (signal.aborted) return;
      const { projectId } = await createProjectFromAnalysis(analysis, {
        convex: db,
        expectedOwnerId,
        signal,
        treeTruncated: result.treeTruncated,
        warnings: result.warnings,
        failIfRepoExists: !allowDuplicate && next.kind !== "folder",
        capturedItems: previewUrl && captured.some((p) => p.ok)
          ? (convexProjectId) => uploadCapturesAndArtboards(captured, previewUrl, db, convexProjectId, signal)
          : undefined,
      });
      if (signal.aborted) return;
      // Leave limitations visible until the owner chooses Open the canvas.
      if (importNotice(analysis, s.pages)) holdRef.current = true;
      finish(projectId);
    } catch (err) {
      if (signal.aborted) return;
      const existing = extractExistingRepoProject(err);
      if (existing && onRepoAlreadyExists) {
        onRepoAlreadyExists(existing, next);
        return;
      }
      setError(setupErrorFrom(err));
    }
  }

  function chooseRoot(root: string) {
    if (target) void start(target, root, { allowDuplicateRepo: allowDuplicateRef.current });
  }

  function retry() {
    if (target) void start(target, rootPath, { allowDuplicateRepo: allowDuplicateRef.current });
  }

  function holdCanvas(hold: boolean) {
    holdRef.current = hold;
    if (!hold && readyProjectId) openCanvas(readyProjectId);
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
    warnings: state.warnings ?? [],
    treeTruncated: Boolean(state.treeTruncated),
    start,
    chooseRoot,
    retry,
    cancel,
    holdCanvas,
  };
}
