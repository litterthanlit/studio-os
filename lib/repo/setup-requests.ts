// lib/repo/setup-requests.ts
// The requests behind "Reading your repo" and Re-sync: analyze, capture, upload, and the error copy.
// No React: the onboarding hook and Re-sync both call these.

import { LOCAL_PROJECT_SAVE_ERROR } from "@/lib/project-store";
import { rememberResponse } from "@/lib/feedback";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { dataUrlToBlob, uploadCanvasImage, type CanvasAssetTransport } from "@/lib/canvas/reference-upload";
import type { ArtboardItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import type { FolderPayload } from "@/lib/repo/read-folder-selection";
import { INSTALLATION_BLOCKED_CODE, INSTALLATION_BLOCK_MESSAGE } from "@/lib/repo/installation-access";
import { ProjectSetupError, RESYNC_SIGN_IN_MESSAGE, SIGN_IN_MESSAGE, analyzeRepoError, repoInputError } from "@/lib/repo/repo-picker";
import { editable } from "@/lib/editor/cloud/pages";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import { buildCaptureArtboards, buildCaptureReferences, type SetupPage, type UploadedCapture } from "@/lib/repo/setup-steps";

/** What analyze needs from a target; Re-sync builds one from the project's stored repo link. */
export type AnalyzeTarget =
  | { kind: "installed"; repo: { installationId: number; fullName: string; id: number; defaultBranch?: string } }
  | { kind: "public"; fullName: string; branch?: string; githubConnected: boolean; githubConfigured: boolean }
  | { kind: "folder"; payload: FolderPayload; rootPath: string };
export type SetupError = { message: string; action: "connect_github" | "adjust_access" | "retry" | null };
/** `analysis` is null when the repo holds several apps and no root was chosen yet. */
export type Analyzed = {
  analysis: RepoAnalysisResult | null;
  appRoots: string[];
  previewUrl: string | null;
  treeTruncated?: boolean;
  warnings?: string[];
};

export const INCOMPLETE_PROJECT_NOTICE =
  "GitHub only sent part of the file list. Some pages may be missing. If you can’t find a page, try importing a smaller app folder.";

/** The canvas opens when capture finishes or after this long, whichever comes first. */
export const CAPTURE_WAIT_MS = 25_000;
const PICTURE_WAIT_MS = 20_000;
/** The capture server replies by then with what it has, leaving time for the response. */
export const CAPTURE_SERVER_DEADLINE_MS = CAPTURE_WAIT_MS - 3_000;
/** Local only (no Convex storage): captures become small data URLs, at most this many characters in all. */
export const LOCAL_CAPTURE_MAX_SIDE = 640;
export const LOCAL_CAPTURE_QUALITY = 0.7;
export const LOCAL_CAPTURE_BUDGET = 600_000;

// A provider can stall while streaming the response or ignore an abort.
// Release the UI on either deadline or cancellation, and ignore late data.
const ANALYSIS_WAIT_MS = 90_000;
export async function readWithin<T>(caller: AbortSignal, wait: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  caller.throwIfAborted();
  const deadline = new AbortController();
  const signal = AbortSignal.any([caller, deadline.signal]);
  const { promise: stopped, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener("abort", stop);
  const timer = setTimeout(() => deadline.abort(new ProjectSetupError("Reading the project took too long. Check your connection and try again.")), wait);
  try {
    return await Promise.race([read(signal), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

export async function analyzeTarget(
  target: AnalyzeTarget,
  rootPath: string | undefined,
  signal: AbortSignal,
  convexReady: boolean,
): Promise<Analyzed> {
  // The folder picker enforces the read limits. Keep local projects in the browser
  // even when the analysis API is reachable.
  if (target.kind === "folder" && !convexReady) {
    signal.throwIfAborted();
    const { analyzeRepoFiles } = await import("@/lib/repo/analyze-repo");
    signal.throwIfAborted();
    const analysis = analyzeRepoFiles({
      source: "folder-upload",
      fullName: target.payload.folderName.trim().slice(0, 120),
      ...(target.rootPath ? { rootPath: target.rootPath } : {}),
      files: target.payload.files,
      allPaths: target.payload.allPaths,
    });
    return { analysis, appRoots: [], previewUrl: null };
  }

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
        ? {
            mode: "github-public",
            repo: target.fullName,
            ...(target.branch ? { branch: target.branch } : {}),
            ...root,
          }
        : {
            mode: "folder",
            folderName: target.payload.folderName,
            ...(target.rootPath ? { rootPath: target.rootPath } : {}),
            files: target.payload.files,
            allPaths: target.payload.allPaths,
          };
  const { res, data } = await readWithin(signal, ANALYSIS_WAIT_MS, async signal => {
    const res = await fetch("/api/projects/analyze-repo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const data = (await res.json().catch(() => ({}))) as Partial<Analyzed> & { error?: string; code?: string };
    return { res, data };
  });
  rememberResponse("import", res);
  const appRoots = Array.isArray(data.appRoots) ? data.appRoots.filter((r): r is string => typeof r === "string") : [];
  const warnings = Array.isArray(data.warnings)
    ? data.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  const treeTruncated = data.treeTruncated === true;
  if (res.ok && (data.analysis || appRoots.length > 1)) {
    return {
      analysis: data.analysis ?? null,
      appRoots,
      previewUrl: typeof data.previewUrl === "string" ? data.previewUrl : null,
      ...(treeTruncated ? { treeTruncated: true } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }
  const coded = analyzeRepoError(res.status, {
    publicRepo: target.kind === "public",
    githubConnected: target.kind !== "public" || target.githubConnected,
    githubConfigured: target.kind === "installed" || (target.kind === "public" && target.githubConfigured),
  });
  const blockedReason = res.status === 403 && data.code === INSTALLATION_BLOCKED_CODE
    ? Object.values(INSTALLATION_BLOCK_MESSAGE).find(reason => reason === data.error)
    : undefined;
  const fallback = target.kind === "folder" ? "Studio couldn’t read this folder. Choose a folder with project files and try again."
    : repoInputError("unknown").message;
  throw Object.assign(new ProjectSetupError(blockedReason ?? coded?.message ?? fallback), {
    action: coded ? coded.action : "retry",
    status: res.status,
    code: data.code,
  });
}

/**
 * The copy for a failed setup or re-sync: sign-in, the coded analyze errors, or a generic retry.
 * `signInMessage` is the sign-in copy for this flow (Re-sync passes its own).
 */
export function setupErrorFrom(err: unknown, signInMessage: string = SIGN_IN_MESSAGE): SetupError {
  const message = err instanceof Error ? err.message : "";
  const rawAction =
    err && typeof err === "object" && "action" in err
      ? (err as { action?: SetupError["action"] }).action
      : undefined;
  const action: SetupError["action"] =
    rawAction === "connect_github" || rawAction === "adjust_access" || rawAction === "retry" || rawAction === null
      ? rawAction
      : "retry";
  const signedOut =
    message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED") || message === SIGN_IN_MESSAGE || message === signInMessage;
  if (signedOut) return { message: signInMessage, action: null };
  if (err instanceof ProjectSetupError || message === LOCAL_PROJECT_SAVE_ERROR) return { message, action };
  return { message: "Studio couldn’t finish reading the project. Check your connection and try again.", action };
}

export type ResyncErrorActionModel = {
  signInHref: string | null;
  githubAction: { kind: "connect_github" | "adjust_access"; label: string } | null;
  canRetry: boolean;
  settingsHref: string | null;
};

/**
 * Maps a failed Re-sync `SetupError` to actionable recovery controls for `RepoSyncChip`.
 * Sign-in errors pair only with a Sign in link (never Retry); GitHub auth/access errors surface
 * Connect GitHub / Adjust GitHub access when the GitHub App is available (plus Retry and a
 * Settings fallback when unconfigured); transient/rate-limit errors surface Try again.
 */
export function resolveResyncErrorActions(
  error: SetupError,
  opts: { projectId: string; githubConfigured?: boolean },
): ResyncErrorActionModel {
  const signInRequired = error.action === null && error.message === RESYNC_SIGN_IN_MESSAGE;
  if (signInRequired) {
    return {
      signInHref: `/auth/login?next=${encodeURIComponent(`/canvas?project=${encodeURIComponent(opts.projectId)}`)}`,
      githubAction: null,
      canRetry: false,
      settingsHref: null,
    };
  }
  const githubConfigured = opts.githubConfigured !== false;
  if (error.action === "connect_github" || error.action === "adjust_access") {
    return {
      signInHref: null,
      githubAction: githubConfigured
        ? {
            kind: error.action,
            label: error.action === "connect_github" ? "Connect GitHub" : "Adjust GitHub access",
          }
        : null,
      canRetry: true,
      settingsHref: "/settings",
    };
  }
  return {
    signInHref: null,
    githubAction: null,
    canRetry: error.action === "retry",
    settingsHref: null,
  };
}

/** Studio reads this repo through GitHub and can run its kind of app, so its editor opens the real pages. */
export const editorOpens = ({ framework, linkedRepo }: Pick<RepoAnalysisResult, "framework" | "linkedRepo">) =>
  !!linkedRepo.installationId && editable(framework);

/** Explain limits before setup closes. A failed screenshot says nothing
 * about whether the source editor can build the page. `checked` once that
 * editor has said what it can open, which then needs no pointing to. */
export function importNotice(
  { framework, linkedRepo }: Pick<RepoAnalysisResult, "framework" | "linkedRepo">,
  pages: SetupPage[],
  checked = false,
): string {
  if (linkedRepo.source === "folder-upload")
    return "A folder gives you a canvas only. To change the running app, connect your personal GitHub repository.";
  if (!editable(framework))
    return "Studio couldn’t identify a supported app here. You can use the canvas. To edit a running page, import a Next.js or Vite React app.";
  if (!linkedRepo.installationId)
    return "A public link gives you a canvas only. To edit this app, connect your own repository through GitHub.";
  const missed = pages.filter(page => page.status === "failed");
  if (missed.length) {
    const reasons = missed.slice(0, 3).map(({ path, reason }) =>
      path + (reason === "login_wall" ? " needs sign-in" : reason === "timeout" ? " took too much time" : " didn’t load"));
    const more = missed.length - reasons.length;
    return "Studio opens pages signed out. " + reasons.join(", ") + (more ? ` and ${more} more` : "") + "." +
      (checked ? "" : " You can still try Edit in Studio from your projects.");
  }
  return checked || pages.some(page => page.status === "captured") ? ""
    : "Studio couldn’t get page pictures. If Edit in Studio is available on your project, choose a page there to try opening it from code.";
}

/**
 * Screenshots the deployed pages. The server is asked to reply by CAPTURE_SERVER_DEADLINE_MS with
 * the pages it has taken (the rest come back as `timeout`); CAPTURE_WAIT_MS is only a backstop.
 * Null when capture is skipped: disabled or busy (503), rate limited (429), any other failure, or
 * no answer by the backstop. Never throws.
 */
export async function requestCapture(
  baseUrl: string,
  paths: string[],
  signal: AbortSignal,
  opts?: {
    fallbackPaths?: string[];
    discoverNavigation?: boolean;
    /** Studio's editor can open the real pages of this app. */
    opens?: boolean;
  },
): Promise<CapturedPage[] | null> {
  try {
    const { res, data } = await readWithin(signal, CAPTURE_WAIT_MS, async signal => {
      const res = await fetch("/api/projects/capture-pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl,
          paths,
          ...(opts?.fallbackPaths?.length ? { fallbackPaths: opts.fallbackPaths } : {}),
          ...(opts?.discoverNavigation ? { discoverNavigation: true } : {}),
          ...(opts?.opens ? { opens: true } : {}),
          mode: "image+design",
          deadlineMs: CAPTURE_SERVER_DEADLINE_MS,
        }),
        signal,
      });
      const data = res.ok ? await res.json() as { pages?: unknown } : null;
      return { res, data };
    });
    rememberResponse("import", res);
    return Array.isArray(data?.pages) ? (data.pages as CapturedPage[]) : null;
  } catch {
    return null;
  }
}

/**
 * Stores each captured JPEG in the project's file storage; a failed upload drops that page. Local
 * only (no transport), keep the original JPEGs when the batch fits. Otherwise downsample
 * to 640 px at quality 0.7. Pages past
 * LOCAL_CAPTURE_BUDGET characters are dropped, so localStorage keeps room for the canvas. An abort
 * stops the uploads that are running (their pages are dropped) and starts no more.
 */
export async function uploadPictures(
  pages: CapturedPage[],
  convex: ConvexReactClient | null,
  projectId: Id<"projects"> | null,
  signal: AbortSignal,
): Promise<UploadedCapture[]> {
  const transport: CanvasAssetTransport | null =
    convex && projectId
      ? {
          generateUploadUrl: () => convex.mutation(api.assets.generateUploadUrl, { projectId }),
          register: (args) => convex.mutation(api.assets.register, { projectId, ...args }),
        }
      : null;
  const upload = async (page: Extract<CapturedPage, { ok: true }>): Promise<UploadedCapture | null> => {
    // A storage call may never answer. Drop only the pictures that were
    // still waiting when cancelled, keeping completed uploads in page order.
    const { promise: stopped, resolve } = Promise.withResolvers<null>();
    const stop = () => resolve(null);
    signal.addEventListener("abort", stop);
    try {
      const blob = dataUrlToBlob(`data:image/jpeg;base64,${page.jpegBase64}`);
      const request = transport
        ? uploadCanvasImage(blob, transport, { signal })
        : uploadCanvasImage(blob, null, { maxSide: LOCAL_CAPTURE_MAX_SIDE, quality: LOCAL_CAPTURE_QUALITY });
      const asset = await Promise.race([request, stopped]);
      return asset ? { path: page.path, ...asset } : null;
    } catch (error) {
      if (!signal.aborted) console.warn("[onboarding] capture upload skipped:", page.path, error);
      return null;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
  const ok = pages.filter((page): page is Extract<CapturedPage, { ok: true }> => page.ok);
  let uploads: (UploadedCapture | null)[];
  if (transport) {
    uploads = await Promise.all(ok.map((page) => (signal.aborted ? null : upload(page))));
  } else if (ok.reduce((size, page) => size + page.jpegBase64.length + "data:image/jpeg;base64,".length, 0) <= LOCAL_CAPTURE_BUDGET) {
    uploads = signal.aborted ? [] : ok.map(({ path, width, height, jpegBase64 }) => ({
      path, width, height, imageUrl: `data:image/jpeg;base64,${jpegBase64}`,
    }));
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
  return uploads.filter((u): u is UploadedCapture => u !== null);
}

/** The same, as the references they become on the canvas. */
export async function uploadCaptures(
  pages: CapturedPage[],
  baseUrl: string,
  convex: ConvexReactClient | null,
  projectId: Id<"projects"> | null,
  signal: AbortSignal,
): Promise<ReferenceItem[]> {
  return buildCaptureReferences(await uploadPictures(pages, convex, projectId, signal), baseUrl);
}

/**
 * Uploads captured screenshots and builds both the positioned screenshot references and any
 * editable page artboards derived from the captured pages. For both import and
 * Re-sync, a slow upload costs only the unfinished pictures. Cancelling the
 * project stops the entire save, including the prepared artboards.
 */
export async function uploadCapturesAndArtboards(
  pages: CapturedPage[],
  baseUrl: string,
  convex: ConvexReactClient | null,
  projectId: Id<"projects"> | null,
  signal: AbortSignal,
): Promise<{ references: ReferenceItem[]; artboards: ArtboardItem[] }> {
  signal.throwIfAborted();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), PICTURE_WAIT_MS);
  try {
    const references = await uploadCaptures(pages, baseUrl, convex, projectId, AbortSignal.any([signal, deadline.signal]));
    signal.throwIfAborted();
    return buildCaptureArtboards(pages, references);
  } finally {
    clearTimeout(timer);
  }
}
