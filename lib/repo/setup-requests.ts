// lib/repo/setup-requests.ts
// The requests behind "Reading your repo" and Re-sync: analyze, capture, upload, and the error copy.
// No React: the onboarding hook and Re-sync both call these.

import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { dataUrlToBlob, uploadCanvasImage, type CanvasAssetTransport } from "@/lib/canvas/reference-upload";
import type { ArtboardItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { CapturedPage, CaptureMode } from "@/lib/repo/capture-pages";
import type { FolderPayload } from "@/lib/repo/read-folder-selection";
import { INSTALLATION_BLOCKED_CODE } from "@/lib/repo/installation-access";
import { RESYNC_SIGN_IN_MESSAGE, SIGN_IN_MESSAGE, analyzeRepoError, repoInputError } from "@/lib/repo/repo-picker";
import type { RepoAnalysisResult } from "@/lib/repo/repo-types";
import { buildCaptureArtboards, buildCaptureReferences, type UploadedCapture } from "@/lib/repo/setup-steps";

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
  const data = (await res.json().catch(() => ({}))) as Partial<Analyzed> & { error?: string; code?: string };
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
  const local = await localFolderAnalysis();
  if (local) return local;
  const coded = analyzeRepoError(res.status, {
    publicRepo: target.kind === "public",
    githubConnected: target.kind !== "public" || target.githubConnected,
    githubConfigured: target.kind === "installed" || (target.kind === "public" && target.githubConfigured),
  });
  const blockedReason = data.code === INSTALLATION_BLOCKED_CODE ? data.error : undefined;
  throw Object.assign(new Error(blockedReason ?? coded?.message ?? data.error ?? repoInputError("unknown").message), {
    action: coded?.action ?? "retry",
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
  return signedOut ? { message: signInMessage, action: null } : { message: message || repoInputError("unknown").message, action };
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
    /** Defaults to "image" (screenshot-first). Pass "image+design" only for explicit editable conversion. */
    mode?: CaptureMode;
    deadlineMs?: number;
  },
): Promise<CapturedPage[] | null> {
  const mode: CaptureMode = opts?.mode ?? "image";
  const serverDeadlineMs = opts?.deadlineMs ?? CAPTURE_SERVER_DEADLINE_MS;
  const waitMs = opts?.deadlineMs ? Math.max(CAPTURE_WAIT_MS, opts.deadlineMs + 3_000) : CAPTURE_WAIT_MS;
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = window.setTimeout(stop, waitMs);
  signal.addEventListener("abort", stop);
  try {
    const res = await fetch("/api/projects/capture-pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl,
        paths,
        ...(opts?.fallbackPaths?.length ? { fallbackPaths: opts.fallbackPaths } : {}),
        ...(opts?.discoverNavigation ? { discoverNavigation: true } : {}),
        mode,
        deadlineMs: serverDeadlineMs,
      }),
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
 * only (no transport), keep the original JPEGs when the batch fits. Otherwise downsample
 * to 640 px at quality 0.7. Pages past
 * LOCAL_CAPTURE_BUDGET characters are dropped, so localStorage keeps room for the canvas. An abort
 * stops the uploads that are running (their pages are dropped) and starts no more.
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
        ? await uploadCanvasImage(blob, transport, { signal })
        : await uploadCanvasImage(blob, null, { maxSide: LOCAL_CAPTURE_MAX_SIDE, quality: LOCAL_CAPTURE_QUALITY });
      return { path: page.path, ...asset };
    } catch (error) {
      if (!signal.aborted) console.warn("[onboarding] capture upload skipped:", page.path, error);
      return null;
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
  return buildCaptureReferences(
    uploads.filter((u): u is UploadedCapture => u !== null),
    baseUrl,
  );
}

/**
 * Uploads captured screenshots and builds both the positioned screenshot references and any
 * editable page artboards derived from the captured pages.
 */
export async function uploadCapturesAndArtboards(
  pages: CapturedPage[],
  baseUrl: string,
  convex: ConvexReactClient | null,
  projectId: Id<"projects"> | null,
  signal: AbortSignal,
): Promise<{ references: ReferenceItem[]; artboards: ArtboardItem[] }> {
  const references = await uploadCaptures(pages, baseUrl, convex, projectId, signal);
  return buildCaptureArtboards(pages, references);
}
