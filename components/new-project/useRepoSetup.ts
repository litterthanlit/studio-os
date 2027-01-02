"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { RepoPickTarget } from "@/components/new-project/RepoPicker";
import { checkLocalProject, checkSavedProject, stillAvailable, UNAVAILABLE, type ActiveProjects } from "./checkSavedProject";
import { whatOpens, type WhatOpens } from "./whatOpens";
import { pathFrom } from "@/app/cloud/editor/visit";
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
import { endWait, startWait } from "@/app/cloud/editor/Opening";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  analyzeTarget,
  editorOpens,
  importNotice,
  INCOMPLETE_PROJECT_NOTICE,
  readWithin,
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

export type { SetupError } from "@/lib/repo/setup-requests";
export type SetupTarget = RepoPickTarget | { kind: "folder"; payload: FolderPayload; rootPath: string };
export type SetupPhase = "choose" | "progress" | "ready" | "error";
type PublishedProject = { cloudId: Id<"projects"> } | { local: Pick<StoredProject, "createdAt" | "localId"> };

const SAVE_WAIT_MS = 30_000;
/** The pictures take up to 20 seconds to save, and the editor's answer comes in alongside them. */
const OPENS_WAIT_MS = 25_000;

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
    : `Studio saved ${count} of ${captured.length} page pictures. Open the canvas and use Re-sync to try again.`;
  return applyWarnings(updated, [...(state.warnings ?? []), warning], state.treeTruncated);
}

/**
 * The "Reading your repo" flow: Which app? (when the tree holds several), analyze, capture the
 * deployed pages, create the project with them as references. An app that the editor can open ends on
 * the card with "Open my app". Anything else goes on to `openCanvas`. Every step checks the abort
 * signal: `cancel` (close, Back, a new pick) stops it before anything is created.
 */
export function useRepoSetup({
  convex,
  convexReady,
  currentUser,
  activeProjects,
  ask,
  openCanvas,
  openEditor,
  onRepoAlreadyExists,
}: {
  convex: ConvexReactClient;
  convexReady: boolean;
  currentUser: { _id: Id<"users"> } | null | undefined;
  activeProjects: ActiveProjects;
  /** The editor's own requests, on a site that has one. */
  ask?: (request: { action: string; projectId: string; [key: string]: unknown }, signal: AbortSignal) => Promise<object>;
  openCanvas: (projectId: string) => void;
  /** The canvas with the editor open over it. `query` says what to open there. */
  openEditor: (projectId: string, query: string) => void;
  onRepoAlreadyExists?: (existing: ExistingRepoProjectConflict, target: SetupTarget) => void;
}) {
  const [target, setTarget] = React.useState<SetupTarget | null>(null);
  const [rootPath, setRootPath] = React.useState<string | undefined>(undefined);
  const [state, setState] = React.useState<SetupState>(initialSetupState);
  const [analysis, setAnalysis] = React.useState<RepoAnalysisResult | null>(null);
  const [error, setError] = React.useState<SetupError | null>(null);
  const [readyProjectId, setReadyProjectId] = React.useState<string | null>(null);
  const [opens, setOpens] = React.useState<WhatOpens | null>(null);
  /** What the editor is about to open, from the press on. */
  const [entering, setEntering] = React.useState<string | null>(null);
  const [checkingOpen, setCheckingOpen] = React.useState(false);
  const published = React.useRef<PublishedProject | null>(null);
  const opening = React.useRef<Parameters<typeof openReadyProject> | null>(null);
  const allowDuplicateRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const saving = React.useRef<ReturnType<typeof watchSave> | null>(null);
  React.useLayoutEffect(() => () => abortRef.current?.abort(), [currentUser?._id]);

  /** Stops the run. Never opens a project, even one that is ready. */
  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    saving.current = null;
    published.current = null;
    opening.current = null;
    endWait();
    setReadyProjectId(null);
    setOpens(null);
    setEntering(null);
    setCheckingOpen(false);
  }

  async function start(next: SetupTarget, chosenRoot?: string, opts?: { allowDuplicateRepo?: boolean }) {
    cancel();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    const allowDuplicate = opts?.allowDuplicateRepo ?? false;
    allowDuplicateRef.current = allowDuplicate;
    setTarget(next);
    setRootPath(chosenRoot);
    setAnalysis(null);
    setError(null);
    setState(initialSetupState());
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
      /** Whether the person decides when to go on, because there is something to read first. */
      let hold = false;
      let answer: Promise<WhatOpens> | undefined;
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
        onRecovered: () => { hold = true; },
        signal,
        treeTruncated: result.treeTruncated,
        warnings,
        failIfRepoExists: !allowDuplicate && next.kind !== "folder",
        capturedItems: async (convexProjectId) => {
          // The project is there from here on, so the editor can answer while its pictures upload.
          if (ask && convexProjectId && editorOpens(analysis)) answer = whatOpens(request =>
            readWithin(signal, OPENS_WAIT_MS, signal => ask({ ...request, projectId: convexProjectId }, signal)));
          if (!previewUrl || !captured.some(p => p.ok)) return { references: [], artboards: [] };
          const pictures = await uploadCapturesAndArtboards(captured, previewUrl, db, convexProjectId, signal);
          preparedPictures = pictures.references.length;
          return pictures;
        },
        onCanvasSaved: references => {
          const outOfSpace = !db && references.length < preparedPictures;
          s = showSavedPictures(s, new Set(references.map(ref => ref.title)), outOfSpace);
        },
      });
      if (signal.aborted) return;
      const missingPictures = beforeSave !== s;
      if (missingPictures) setState(applyCreating(s));
      if (save.late) setError(null);
      save.stop();
      const found = await answer;
      if (signal.aborted) return;
      // Never navigate on a delayed reply. Leave the saved canvas ready to open.
      if (!hold && !found && !save.late && !missingPictures && !result.treeTruncated && !importNotice(analysis, s.pages)) return openCanvas(projectId);
      if (found) setOpens(found);
      setState(now => ({ ...now, steps: { ...now.steps, taste: { status: "done" } } }));
      setReadyProjectId(projectId);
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
    if (readyProjectId) return void openReadyProject(...opening.current ?? []);
    if (saving.current && !saving.current.signal.aborted) return saving.current.check();
    if (target) void start(target, rootPath, { allowDuplicateRepo: allowDuplicateRef.current });
  }

  /** Goes on to the project that the card shows, if it is still that one: to its canvas, or to the editor over it.
   * `picture` stands there until the page does, and `alone` says that there is none of another page. */
  async function openReadyProject(editor = false, picture?: string, alone?: boolean) {
    const signal = abortRef.current?.signal;
    if (!readyProjectId || !signal || signal.aborted || checkingOpen) return;
    opening.current = [editor, picture, alone];
    setCheckingOpen(true);
    setError(null);
    const saved = published.current;
    const cloudId = saved && "cloudId" in saved ? saved.cloudId : undefined;
    const page = opens?.is === "page" ? opens : undefined;
    const route = opens?.is === "parts" ? undefined : page?.route ?? "/";
    const query = editor && cloudId
      ? pathFrom({ projectId: cloudId, canvas: readyProjectId, screen: route }, route ? { route } : {}).split("?")[1] : null;
    if (route && query) {
      startWait(picture, alone);
      setEntering(query);
    }
    // Pressing the button under the line says yes to it. If that can't be kept, the editor asks by itself.
    const yes = query && cloudId && page && page.runs.allowed !== "yes"
      ? ask?.({ action: "allow", projectId: cloudId, runs: page.runs.key }, signal).catch(() => undefined) : undefined;
    const result = !saved ? UNAVAILABLE
      : "local" in saved ? checkLocalProject(readyProjectId, saved.local)
        : await checkSavedProject(convex, readyProjectId, saved.cloudId, signal, currentUser?._id, activeProjects);
    if (result.ok) await yes;
    if (signal.aborted) return;
    if (result.ok) return query ? openEditor(readyProjectId, query) : openCanvas(readyProjectId);
    endWait();
    setCheckingOpen(false);
    setEntering(null);
    if (!result.retry) setReadyProjectId(null);
    setError({ message: result.message, action: result.retry ? "retry" : null });
  }

  const phase: SetupPhase = error ? "error" : state.appRoots && !analysis ? "choose" : readyProjectId ? "ready" : "progress";
  return {
    target,
    rootPath,
    state,
    analysis,
    error,
    phase,
    opens,
    entering,
    checkingOpen,
    start,
    chooseRoot,
    retry,
    cancel,
    openReadyProject,
  };
}
