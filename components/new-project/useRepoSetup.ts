"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { InstalledRepo, RepoPickTarget } from "@/components/new-project/RepoPicker";
import { dataUrlToBlob, uploadCanvasImage, type CanvasAssetTransport } from "@/lib/canvas/reference-upload";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { createProjectFromAnalysis } from "@/lib/repo/create-project-from-analysis";
import type { FolderPayload } from "@/lib/repo/read-folder-selection";
import { SIGN_IN_MESSAGE, analyzeRepoError, repoInputError } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import {
  applyAnalysis,
  applyAppRoots,
  applyCapture,
  applyCreating,
  applyPreviewUrl,
  buildCaptureReferences,
  initialSetupState,
  skipCapture,
  type SetupState,
  type UploadedCapture,
} from "@/lib/repo/setup-steps";

export type SetupTarget = RepoPickTarget | { kind: "folder"; payload: FolderPayload; rootPath: string };
/** What analyze needs from a target; Re-sync builds one from the project's stored repo link. */
export type AnalyzeTarget =
  | { kind: "installed"; repo: Pick<InstalledRepo, "installationId" | "fullName" | "id"> & { defaultBranch?: string } }
  | Exclude<SetupTarget, { kind: "installed" }>;
export type SetupError = { message: string; action: "connect_github" | "adjust_access" | "retry" | null };
export type SetupPhase = "choose" | "progress" | "error";
/** `analysis` is null when the repo holds several apps and no root was chosen yet. */
type Analyzed = { analysis: RepoAnalysisResult | null; appRoots: string[]; previewUrl: string | null };

/** The canvas opens when capture finishes or after this long, whichever comes first. */
export const CAPTURE_WAIT_MS = 25_000;
/** The capture server replies by then with what it has, leaving time for the response. */
export const CAPTURE_SERVER_DEADLINE_MS = CAPTURE_WAIT_MS - 3_000;
/** Local only (no Convex storage): captures become small data URLs, at most this many characters in all. */
export const LOCAL_CAPTURE_MAX_SIDE = 640;
export const LOCAL_CAPTURE_QUALITY = 0.7;
export const LOCAL_CAPTURE_BUDGET = 600_000;

export async function analyzeTarget(
  target: AnalyzeTarget,
  rootPath: string | undefined,
  signal: AbortSignal,
  convexReady: boolean,
): Promise<Analyzed> {
  // "" (the repo root, chosen) is sent too, so the server does not ask Which app? again.
  const root = rootPath !== undefined ? { rootPath } : {};
  const body =
    target.kind === "installed"
      ? {
          mode: "github",
          installationId: target.repo.installationId,
          fullName: target.repo.fullName,
          ...(target.repo.id > 0 ? { githubRepoId: target.repo.id } : {}),
          branch: target.repo.defaultBranch,
          ...root,
        }
      : target.kind === "public"
        ? { mode: "github-public", repo: target.fullName, ...root }
        : {
            mode: "folder",
            folderName: target.payload.folderName,
            ...(target.rootPath ? { rootPath: target.rootPath } : {}),
            files: target.payload.files,
            allPaths: target.payload.allPaths,
          };
  const localFolderAnalysis = async (): Promise<Analyzed | null> => {
    if (target.kind !== "folder" || convexReady) return null;
    const { analyzeRepoFiles } = await import("@/lib/repo/analyze-repo");
    const analysis = analyzeRepoFiles({
      source: "folder-upload",
      fullName: target.payload.folderName,
      ...(target.rootPath ? { rootPath: target.rootPath } : {}),
      files: target.payload.files,
      allPaths: target.payload.allPaths,
    });
    return { analysis, appRoots: [], previewUrl: null };
  };
  let res: Response;
  try {
    res = await fetch("/api/projects/analyze-repo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    const local = await localFolderAnalysis();
    if (local) return local;
    throw err;
  }
  const data = (await res.json().catch(() => ({}))) as Partial<Analyzed> & { error?: string };
  const appRoots = Array.isArray(data.appRoots) ? data.appRoots.filter((r): r is string => typeof r === "string") : [];
  if (res.ok && (data.analysis || appRoots.length > 1)) {
    return {
      analysis: data.analysis ?? null,
      appRoots,
      previewUrl: typeof data.previewUrl === "string" ? data.previewUrl : null,
    };
  }
  const local = await localFolderAnalysis();
  if (local) return local;
  const coded = analyzeRepoError(res.status, {
    publicRepo: target.kind === "public",
    githubConnected: target.kind !== "public" || target.githubConnected,
    githubConfigured: target.kind === "installed" || (target.kind === "public" && target.githubConfigured),
  });
  throw Object.assign(new Error(coded?.message ?? data.error ?? repoInputError("unknown").message), {
    action: coded?.action ?? "retry",
  });
}

/** The copy for a failed setup or re-sync: sign-in, the coded analyze errors, or a generic retry. */
export function setupErrorFrom(err: unknown): SetupError {
  const message = err instanceof Error ? err.message : "";
  const action = (err as { action?: SetupError["action"] } | null)?.action ?? null;
  return message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED") || message === SIGN_IN_MESSAGE
    ? { message: SIGN_IN_MESSAGE, action: null }
    : { message: message || repoInputError("unknown").message, action };
}

/**
 * Screenshots the deployed pages. The server is asked to reply by CAPTURE_SERVER_DEADLINE_MS with
 * the pages it has taken (the rest come back as `timeout`); CAPTURE_WAIT_MS is only a backstop.
 * Null when capture is skipped: disabled or busy (503), rate limited (429), any other failure, or
 * no answer by the backstop. Never throws.
 */
export async function requestCapture(baseUrl: string, paths: string[], signal: AbortSignal): Promise<CapturedPage[] | null> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = window.setTimeout(stop, CAPTURE_WAIT_MS);
  signal.addEventListener("abort", stop);
  try {
    const res = await fetch("/api/projects/capture-pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl, paths, deadlineMs: CAPTURE_SERVER_DEADLINE_MS }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { pages?: unknown };
    return Array.isArray(data.pages) ? (data.pages as CapturedPage[]) : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Stores each captured JPEG in the project's file storage; a failed upload drops that page. Local
 * only (no transport), each becomes a 640 px data URL at quality 0.7, and pages past
 * LOCAL_CAPTURE_BUDGET characters are dropped, so localStorage keeps room for the canvas.
 */
export async function uploadCaptures(
  pages: CapturedPage[],
  baseUrl: string,
  convex: ConvexReactClient | null,
  projectId: Id<"projects"> | null,
  signal: AbortSignal,
): Promise<ReferenceItem[]> {
  const transport: CanvasAssetTransport | null =
    convex && projectId
      ? {
          generateUploadUrl: () => convex.mutation(api.assets.generateUploadUrl, { projectId }),
          register: (args) => convex.mutation(api.assets.register, { projectId, ...args }),
        }
      : null;
  const upload = async (page: Extract<CapturedPage, { ok: true }>): Promise<UploadedCapture | null> => {
    try {
      const blob = dataUrlToBlob(`data:image/jpeg;base64,${page.jpegBase64}`);
      const asset = transport
        ? await uploadCanvasImage(blob, transport)
        : await uploadCanvasImage(blob, null, { maxSide: LOCAL_CAPTURE_MAX_SIDE, quality: LOCAL_CAPTURE_QUALITY });
      return { path: page.path, ...asset };
    } catch (error) {
      console.warn("[onboarding] capture upload skipped:", page.path, error);
      return null;
    }
  };
  const ok = pages.filter((page): page is Extract<CapturedPage, { ok: true }> => page.ok);
  let uploads: (UploadedCapture | null)[];
  if (transport) {
    uploads = await Promise.all(ok.map((page) => (signal.aborted ? null : upload(page))));
  } else {
    uploads = [];
    let used = 0;
    for (const page of ok) {
      if (signal.aborted) break;
      const local = await upload(page);
      if (!local || used + local.imageUrl.length > LOCAL_CAPTURE_BUDGET) continue;
      used += local.imageUrl.length;
      uploads.push(local);
    }
  }
  return buildCaptureReferences(
    uploads.filter((u): u is UploadedCapture => u !== null),
    baseUrl,
  );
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
  openCanvas,
}: {
  convex: ConvexReactClient;
  convexReady: boolean;
  currentUser: unknown;
  openCanvas: (projectId: string) => void;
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
  const abortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => abortRef.current?.abort(), []);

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

  async function start(next: SetupTarget, chosenRoot?: string) {
    // Not cancel(): a retry with the connect sheet open keeps the canvas held.
    abortRun();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    setTarget(next);
    setRootPath(chosenRoot);
    setAnalysis(null);
    setError(null);
    setReadyProjectId(null);
    setState(initialSetupState());
    setStepStartedAt(Date.now());
    try {
      // Signed out of Studio OS: say so before reading the repo, instead of a 401 and a looping retry.
      if (convexReady && currentUser === null) throw new Error(SIGN_IN_MESSAGE);
      const result = await analyzeTarget(next, chosenRoot, signal, convexReady);
      if (signal.aborted) return;
      const analysis = result.analysis;
      if (!analysis || (chosenRoot === undefined && next.kind !== "folder" && result.appRoots.length > 1)) {
        setState((s) => applyAppRoots(s, result.appRoots));
        return;
      }
      setAnalysis(analysis);
      let s = applyPreviewUrl(applyAnalysis(initialSetupState(), analysis), result.previewUrl);
      setState(s);
      setStepStartedAt(Date.now());
      let captured: CapturedPage[] = [];
      if (result.previewUrl && s.pages.length > 0) {
        const pages = await requestCapture(result.previewUrl, s.pages.map((p) => p.path), signal);
        if (signal.aborted) return;
        captured = pages ?? [];
        s = pages ? applyCapture(s, pages, s.pages.length) : skipCapture(s);
      } else if (result.previewUrl) {
        s = applyCapture(s, [], 0);
      }
      setState(applyCreating(s));
      // A still-loading user (undefined) proceeds; the mutation itself rejects an unauthenticated caller.
      if (convexReady && currentUser === null) throw new Error(SIGN_IN_MESSAGE);
      const previewUrl = result.previewUrl;
      const db = convexReady ? convex : null;
      if (signal.aborted) return;
      const { projectId } = await createProjectFromAnalysis(analysis, {
        convex: db,
        references: previewUrl && captured.some((p) => p.ok)
          ? (convexProjectId) => uploadCaptures(captured, previewUrl, db, convexProjectId, signal)
          : undefined,
      });
      if (signal.aborted) return;
      finish(projectId);
    } catch (err) {
      if (signal.aborted) return;
      setError(setupErrorFrom(err));
    }
  }

  function chooseRoot(root: string) {
    if (target) void start(target, root);
  }

  function retry() {
    if (target) void start(target, rootPath);
  }

  function holdCanvas(hold: boolean) {
    holdRef.current = hold;
    if (!hold && readyProjectId) openCanvas(readyProjectId);
  }

  const phase: SetupPhase = error ? "error" : state.appRoots && !analysis ? "choose" : "progress";
  return { target, rootPath, state, analysis, error, phase, stepStartedAt, readyProjectId, start, chooseRoot, retry, cancel, holdCanvas };
}
