"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CloseIcon as X } from "@/components/ui/icon";
import { AnimatePresence, motion } from "framer-motion";
import { useMutation, useQuery } from "convex/react";
import {
  ChevronDown,
  FolderUp,
  GitBranch,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { cn } from "@/lib/utils";
import { ColorPicker } from "@/components/color-picker";
import {
  getProjects,
  saveProject,
  getProjectCover as readProjectCover,
  setProjectCover as writeProjectCover,
  uniqueProjectSlug,
  upsertProjectState,
  type StoredProject,
} from "@/lib/project-store";
import {
  normalizeRootPath,
  type RepoAnalysisResult,
  type RepoFileInput,
  type RepoFramework,
} from "@/lib/repo/repo-types";
import {
  REPO_MAX_FILES,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_TOTAL_BYTES,
  filterAllowlistedPaths,
  isBlockedSecretPath,
  sanitizeRelativeRepoPath,
} from "@/lib/repo/repo-file-filter";
import {
  createEmptyCanvas,
  loadSavedUnifiedCanvas,
  saveUnifiedCanvas,
} from "@/lib/canvas/unified-canvas-state";
import type { TasteProfile } from "@/types/taste-profile";

// ─── Re-exports for existing callers ─────────────────────────────────────────

export type { StoredProject } from "@/lib/project-store";

// ─── Constants ────────────────────────────────────────────────────────────────

export const ACCENT_COLORS = [
  "#4B57DB",
  "#0F172A",
  "#0D9488",
  "#D97706",
  "#DC2626",
  "#7C3AED",
  "#2563EB",
  "#64748B",
] as const;

export type AccentColor = (typeof ACCENT_COLORS)[number];
export type NewProjectSource = "blank" | "github" | "folder";

type GitHubInstallationSummary = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
};

type GitHubStatusResponse = {
  configured: boolean;
  authMode?: "github-app" | "github-oauth" | "none";
  permissionModel?: "read-only" | "oauth-repo-scope" | "public-only";
  publicRepoImportEnabled?: boolean;
  connected: boolean;
  accountLogin?: string | null;
  appSlug?: string | null;
  installations?: GitHubInstallationSummary[];
  manifest?: Record<string, unknown>;
};

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

type GitHubRepoItem = {
  id: number;
  installationId: number;
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description?: string | null;
  updatedAt?: string | null;
};

type FolderFilterSummary = {
  folderName: string;
  selectedCount: number;
  totalCandidateCount: number;
  skippedCount: number;
};

export function getStoredProjects(): StoredProject[] {
  return getProjects();
}

export function getProjectCover(projectId: string): string | null {
  return readProjectCover(projectId);
}

export function setProjectCover(projectId: string, imageUrl: string): void {
  writeProjectCover(projectId, imageUrl);
}

// ─── Context ──────────────────────────────────────────────────────────────────

type NewProjectModalContextValue = {
  openModal: (initialSource?: NewProjectSource | React.MouseEvent<HTMLElement>) => void;
  setSyncError: (msg: string | null) => void;
};

const NewProjectModalContext =
  React.createContext<NewProjectModalContextValue>({
    openModal: () => {},
    setSyncError: () => {},
  });

export function useNewProjectModal() {
  return React.useContext(NewProjectModalContext);
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function NewProjectModalProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [initialSource, setInitialSource] = React.useState<NewProjectSource>("blank");
  const [mounted, setMounted] = React.useState(false);
  const [syncError, setSyncError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const openModal = React.useCallback(
    (sourceArg?: NewProjectSource | React.MouseEvent<HTMLElement>) => {
      const nextSource: NewProjectSource =
        sourceArg === "github" || sourceArg === "folder" || sourceArg === "blank"
          ? sourceArg
          : "blank";
      setInitialSource(nextSource);
      setOpen(true);
    },
    []
  );
  const closeModal = React.useCallback(() => setOpen(false), []);

  return (
    <NewProjectModalContext.Provider value={{ openModal, setSyncError }}>
      {children}
      {syncError && (
        <SyncErrorBanner message={syncError} onDismiss={() => setSyncError(null)} />
      )}
      {mounted &&
        typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && (
              <NewProjectModalInner
                initialSource={initialSource}
                onClose={closeModal}
                onSyncError={setSyncError}
              />
            )}
          </AnimatePresence>,
          document.body
        )}
    </NewProjectModalContext.Provider>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatFrameworkLabel(framework: RepoFramework): string {
  switch (framework) {
    case "nextjs-app":
      return "Next.js App";
    case "nextjs-pages":
      return "Next.js Pages";
    case "vite-react":
      return "Vite + React";
    case "astro":
      return "Astro";
    case "react":
      return "React";
    default:
      return "Web App";
  }
}

const SWATCH_COLOR_KEYS = [
  "background",
  "surface",
  "card",
  "primary",
  "accent",
  "secondary",
  "foreground",
  "text",
  "border",
  "muted",
];

function extractPreviewSwatches(
  vars: Record<string, string>,
  fallbackColors?: RepoAnalysisResult["designTokens"]["colors"]
): Array<{ label: string; value: string }> {
  const entries = Object.entries(vars);
  const picked: Array<{ label: string; value: string }> = [];
  const seenValues = new Set<string>();

  for (const keyHint of SWATCH_COLOR_KEYS) {
    const match = entries.find(([k]) => k.toLowerCase().includes(keyHint));
    if (match && !seenValues.has(match[1].toLowerCase())) {
      seenValues.add(match[1].toLowerCase());
      picked.push({ label: match[0], value: match[1] });
    }
    if (picked.length >= 6) break;
  }

  if (picked.length < 6) {
    for (const [k, v] of entries) {
      if (picked.length >= 6) break;
      if (!seenValues.has(v.toLowerCase())) {
        seenValues.add(v.toLowerCase());
        picked.push({ label: k, value: v });
      }
    }
  }

  if (picked.length === 0 && fallbackColors) {
    const defaults: Array<[string, string]> = [
      ["background", fallbackColors.background],
      ["surface", fallbackColors.surface],
      ["primary", fallbackColors.primary],
      ["accent", fallbackColors.accent],
      ["text", fallbackColors.text],
      ["border", fallbackColors.border],
    ];
    for (const [label, value] of defaults) {
      if (value && !seenValues.has(value.toLowerCase())) {
        seenValues.add(value.toLowerCase());
        picked.push({ label, value });
      }
    }
  }

  return picked;
}

function normalizeRepoListPayload(payload: unknown): GitHubRepoItem[] {
  const rawList = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { repos?: unknown[] }).repos)
      ? (payload as { repos: unknown[] }).repos
      : [];

  const result: GitHubRepoItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const fullName =
      typeof rec.fullName === "string"
        ? rec.fullName
        : typeof rec.full_name === "string"
          ? rec.full_name
          : "";
    if (!fullName) continue;
    const [ownerPart, namePart] = fullName.split("/");
    const ownerObj = rec.owner && typeof rec.owner === "object" ? (rec.owner as Record<string, unknown>) : null;
    result.push({
      id: typeof rec.id === "number" ? rec.id : 0,
      installationId: typeof rec.installationId === "number" ? rec.installationId : 0,
      fullName,
      name: typeof rec.name === "string" ? rec.name : namePart || fullName,
      owner:
        typeof rec.owner === "string"
          ? rec.owner
          : typeof ownerObj?.login === "string"
            ? ownerObj.login
            : ownerPart || "",
      private: Boolean(rec.private),
      defaultBranch:
        typeof rec.defaultBranch === "string"
          ? rec.defaultBranch
          : typeof rec.default_branch === "string"
            ? rec.default_branch
            : "main",
      description: typeof rec.description === "string" ? rec.description : null,
      updatedAt:
        typeof rec.updatedAt === "string"
          ? rec.updatedAt
          : typeof rec.updated_at === "string"
            ? rec.updated_at
            : null,
    });
  }
  return result;
}

function stripTopFolderPrefix(webkitRelativePath: string, fallbackName: string): {
  folderName: string;
  relPath: string;
} {
  const normalized = webkitRelativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const slashIdx = normalized.indexOf("/");
  if (slashIdx === -1) {
    return { folderName: "uploaded-repo", relPath: normalized || fallbackName };
  }
  return {
    folderName: normalized.slice(0, slashIdx) || "uploaded-repo",
    relPath: normalized.slice(slashIdx + 1),
  };
}

// ─── Sync error banner ────────────────────────────────────────────────────────

function SyncErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 flex items-center gap-3 border border-amber-500/40 bg-amber-950/90 px-4 py-2.5 text-sm text-amber-200 shadow-lg rounded-[6px]"
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="rounded-[4px] p-0.5 text-amber-400 hover:bg-amber-800/50 hover:text-amber-100"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

// ─── Modal Inner ──────────────────────────────────────────────────────────────

function NewProjectModalInner({
  initialSource = "blank",
  onClose,
  onSyncError,
}: {
  initialSource?: NewProjectSource;
  onClose: () => void;
  onSyncError: (msg: string | null) => void;
}) {
  const router = useRouter();
  const [source, setSource] = React.useState<NewProjectSource>(initialSource);
  const [name, setName] = React.useState("");
  const [brief, setBrief] = React.useState("");
  const [color, setColor] = React.useState<string>(ACCENT_COLORS[0]);
  const nameRef = React.useRef<HTMLInputElement>(null);
  const modalRef = React.useRef<HTMLDivElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);

  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const storeCurrent = useMutation(api.users.storeCurrent);
  const upsertProject = useMutation(api.projects.upsertBySlug);
  const saveProjectRepoBootstrap = useMutation(api.githubRepos.saveProjectRepoBootstrap);

  const [creating, setCreating] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // GitHub state
  const [githubStatus, setGithubStatus] = React.useState<GitHubStatusResponse | null>(null);
  const [githubConnecting, setGithubConnecting] = React.useState(false);
  const [githubNotice, setGithubNotice] = React.useState<string | null>(null);
  const [githubReposLoading, setGithubReposLoading] = React.useState(false);
  const [githubRepos, setGithubRepos] = React.useState<GitHubRepoItem[]>([]);
  const [repoQuery, setRepoQuery] = React.useState("");
  const [selectedRepo, setSelectedRepo] = React.useState<GitHubRepoItem | null>(null);
  const [publicRepoInput, setPublicRepoInput] = React.useState("");
  const [analyzingRepoKey, setAnalyzingRepoKey] = React.useState<string | null>(null);
  const [showRepoOptions, setShowRepoOptions] = React.useState(false);
  const [lastPublicRepo, setLastPublicRepo] = React.useState<string | null>(null);
  const [branchOverride, setBranchOverride] = React.useState("");
  const [rootPath, setRootPath] = React.useState("");
  const popupCleanupRef = React.useRef<(() => void) | null>(null);

  const cleanupPopupListeners = React.useCallback(() => {
    if (popupCleanupRef.current) {
      popupCleanupRef.current();
      popupCleanupRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      cleanupPopupListeners();
    };
  }, [cleanupPopupListeners]);

  // Folder upload state
  const [folderSummary, setFolderSummary] = React.useState<FolderFilterSummary | null>(null);
  const [readingFolder, setReadingFolder] = React.useState(false);
  const [lastFolderPayload, setLastFolderPayload] = React.useState<{
    folderName: string;
    files: RepoFileInput[];
    allPaths: string[];
  } | null>(null);

  // Shared analysis state
  const [analyzing, setAnalyzing] = React.useState(false);
  const [analyzeError, setAnalyzeError] = React.useState<string | null>(null);
  const [analysis, setAnalysis] = React.useState<RepoAnalysisResult | null>(null);

  React.useEffect(() => {
    if (source === "blank") {
      nameRef.current?.focus();
    }
  }, [source]);

  // Attach webkitdirectory cleanly for strict TypeScript
  React.useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    (el as HTMLInputElement & { webkitdirectory?: boolean }).webkitdirectory = true;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
  }, [source, analysis]);

  const loadGithubRepos = React.useCallback(async (query?: string) => {
    setGithubReposLoading(true);
    setAnalyzeError(null);
    try {
      const trimmedQuery = query?.trim() ?? "";
      const url = trimmedQuery
        ? `/api/integrations/github/repos?q=${encodeURIComponent(trimmedQuery)}`
        : "/api/integrations/github/repos";
      const res = await fetch(url, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string" ? data.error : "Could not load GitHub repositories."
        );
      }
      const normalized = normalizeRepoListPayload(data);
      setGithubRepos((prev) => {
        if (!trimmedQuery) return normalized;
        const byFullName = new Map<string, GitHubRepoItem>();
        for (const item of normalized) {
          byFullName.set(item.fullName.toLowerCase(), item);
        }
        for (const item of prev) {
          const key = item.fullName.toLowerCase();
          if (!byFullName.has(key)) {
            byFullName.set(key, item);
          }
        }
        return Array.from(byFullName.values());
      });
      setSelectedRepo((prev) => {
        if (prev && normalized.some((r) => r.fullName === prev.fullName)) {
          return prev;
        }
        return null;
      });
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Could not load GitHub repositories.");
    } finally {
      setGithubReposLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (source !== "github" || analysis) return;
    if (!githubStatus?.configured || !githubStatus.connected) return;
    const trimmed = repoQuery.trim();
    if (!trimmed) return;
    const timerId = window.setTimeout(() => {
      void loadGithubRepos(trimmed);
    }, 300);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [repoQuery, source, analysis, githubStatus, loadGithubRepos]);

  const refreshGithubStatus = React.useCallback(async (): Promise<GitHubStatusResponse | null> => {
    const res = await fetch("/api/integrations/github/status", { cache: "no-store" });
    const data = (await res.json()) as GitHubStatusResponse & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || "Could not check GitHub connection status.");
    }
    const nextStatus: GitHubStatusResponse = {
      configured: Boolean(data.configured),
      authMode: data.authMode,
      permissionModel: data.permissionModel,
      publicRepoImportEnabled: data.publicRepoImportEnabled,
      connected: Boolean(data.connected),
      accountLogin: data.accountLogin ?? null,
      appSlug: data.appSlug ?? null,
      installations: Array.isArray(data.installations) ? data.installations : [],
      manifest: data.manifest,
    };
    setGithubStatus(nextStatus);
    if (nextStatus.configured && nextStatus.connected) {
      void loadGithubRepos();
    }
    return nextStatus;
  }, [loadGithubRepos]);

  React.useEffect(() => {
    if (source !== "github") return;
    if (convexReady && currentUser === undefined) return;
    if (convexReady && !currentUser) return;

    let cancelled = false;
    fetch("/api/integrations/github/status", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as GitHubStatusResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "Could not check GitHub connection status.");
        }
        if (cancelled) return;
        const nextStatus: GitHubStatusResponse = {
          configured: Boolean(data.configured),
          authMode: data.authMode,
          permissionModel: data.permissionModel,
          publicRepoImportEnabled: data.publicRepoImportEnabled,
          connected: Boolean(data.connected),
          accountLogin: data.accountLogin ?? null,
          appSlug: data.appSlug ?? null,
          installations: Array.isArray(data.installations) ? data.installations : [],
          manifest: data.manifest,
        };
        setGithubStatus(nextStatus);
        if (nextStatus.configured && nextStatus.connected) {
          void loadGithubRepos();
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAnalyzeError(
            err instanceof Error ? err.message : "Could not check GitHub connection status."
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source, convexReady, currentUser, loadGithubRepos]);

  const githubStatusLoading =
    source === "github" &&
    githubStatus === null &&
    !analyzeError &&
    (!convexReady || Boolean(currentUser));

  // Keyboard: Escape closes, Enter creates in Blank mode or Live Analysis Preview, Tab traps focus
  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (
        e.key === "Enter" &&
        (source === "blank" || analysis !== null) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLButtonElement) &&
        !(e.target instanceof HTMLAnchorElement) &&
        !(e.target instanceof HTMLInputElement && e.target.dataset.preventModalEnter === "true")
      ) {
        if (name.trim() && !creating && !analyzing) {
          e.preventDefault();
          void handleCreate();
        }
        return;
      }
      if (e.key === "Tab") {
        const modal = modalRef.current;
        if (!modal) return;
        const focusable = modal.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, textarea, select, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, creating, analyzing, analysis, source, onClose]);

  function applyAnalysisResult(result: RepoAnalysisResult) {
    setAnalysis(result);
    setName(result.suggestedName || "Untitled Project");
    setBrief(result.suggestedBrief || "");
    const suggestedAccent = result.designTokens?.colors?.accent;
    if (suggestedAccent && /^#[0-9a-f]{3,8}$/i.test(suggestedAccent)) {
      setColor(suggestedAccent);
    }
  }

  function handleSourceSwitch(nextSource: NewProjectSource) {
    if (nextSource === source) return;
    setSource(nextSource);
    setFormError(null);
    setAnalyzeError(null);
    setGithubNotice(null);
    setAnalysis(null);
  }

  async function handleConnectGithub() {
    if (githubConnecting) return;
    cleanupPopupListeners();
    setGithubConnecting(true);
    setAnalyzeError(null);
    setGithubNotice(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo: "/home", popup: true }),
      });
      const data = (await res.json()) as {
        configured?: boolean;
        authorizeUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.authorizeUrl) {
        throw new Error(data.error || "Could not start GitHub connection.");
      }

      const width = 600;
      const height = 720;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      const popup = window.open(
        data.authorizeUrl,
        "studio-os-github-auth",
        `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no`
      );

      if (!popup) {
        window.location.assign(data.authorizeUrl);
        return;
      }

      const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const payload = event.data as { type?: unknown; status?: unknown } | null;
        if (!payload || payload.type !== "studio-os:github-auth") return;

        cleanupPopupListeners();
        setGithubConnecting(false);

        if (payload.status === "connected") {
          setGithubNotice(null);
          setAnalyzeError(null);
          void refreshGithubStatus().catch((err) => {
            setAnalyzeError(
              err instanceof Error ? err.message : "Could not refresh GitHub connection."
            );
          });
        } else if (payload.status === "cancelled") {
          setGithubNotice("GitHub authorization was cancelled.");
        } else if (payload.status === "pending") {
          setGithubNotice("GitHub installation is pending approval.");
          void refreshGithubStatus().catch(() => {});
        } else {
          setAnalyzeError("Could not complete GitHub authorization. Please try again.");
        }
      };

      window.addEventListener("message", onMessage);
      const pollId = window.setInterval(() => {
        if (popup.closed) {
          cleanupPopupListeners();
          setGithubConnecting(false);
        }
      }, 500);

      popupCleanupRef.current = () => {
        window.removeEventListener("message", onMessage);
        window.clearInterval(pollId);
      };
    } catch (err) {
      cleanupPopupListeners();
      setAnalyzeError(err instanceof Error ? err.message : "Could not start GitHub connection.");
      setGithubConnecting(false);
    }
  }

  async function handleAnalyzeGithubRepo(repoOverride?: GitHubRepoItem) {
    const targetRepo = repoOverride ?? selectedRepo;
    if (!targetRepo || analyzing) return;
    setSelectedRepo(targetRepo);
    setLastPublicRepo(null);
    setAnalyzingRepoKey(`${targetRepo.installationId}-${targetRepo.fullName}`);
    setAnalyzing(true);
    setAnalyzeError(null);
    setGithubNotice(null);
    setFormError(null);
    try {
      const normalizedRoot = normalizeRootPath(rootPath);
      const res = await fetch("/api/projects/analyze-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "github",
          installationId: targetRepo.installationId,
          fullName: targetRepo.fullName,
          ...(targetRepo.id > 0 ? { githubRepoId: targetRepo.id } : {}),
          branch: branchOverride.trim() || targetRepo.defaultBranch,
          ...(normalizedRoot ? { rootPath: normalizedRoot } : {}),
        }),
      });
      const data = (await res.json()) as { analysis?: RepoAnalysisResult; error?: string };
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || "Could not analyze repository.");
      }
      applyAnalysisResult(data.analysis);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Could not analyze repository.");
    } finally {
      setAnalyzing(false);
      setAnalyzingRepoKey(null);
    }
  }

  async function handleAnalyzePublicRepo(repoOverride?: string) {
    const candidate = (repoOverride ?? publicRepoInput).trim();
    if (!candidate || analyzing) return;
    setSelectedRepo(null);
    setLastPublicRepo(candidate);
    setAnalyzingRepoKey("public");
    setAnalyzing(true);
    setAnalyzeError(null);
    setGithubNotice(null);
    setFormError(null);
    try {
      const normalizedRoot = normalizeRootPath(rootPath);
      const res = await fetch("/api/projects/analyze-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "github-public",
          repo: candidate,
          ...(branchOverride.trim() ? { branch: branchOverride.trim() } : {}),
          ...(normalizedRoot ? { rootPath: normalizedRoot } : {}),
        }),
      });
      const data = (await res.json()) as { analysis?: RepoAnalysisResult; error?: string };
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || "Could not import public repository.");
      }
      applyAnalysisResult(data.analysis);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Could not import public repository.");
    } finally {
      setAnalyzing(false);
      setAnalyzingRepoKey(null);
    }
  }

  async function runFolderAnalysis(payload: {
    folderName: string;
    files: RepoFileInput[];
    allPaths: string[];
  }) {
    setAnalyzing(true);
    setAnalyzeError(null);
    setFormError(null);
    const normalizedRoot = normalizeRootPath(rootPath);
    try {
      const res = await fetch("/api/projects/analyze-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "folder",
          folderName: payload.folderName,
          ...(normalizedRoot ? { rootPath: normalizedRoot } : {}),
          files: payload.files,
          allPaths: payload.allPaths,
        }),
      });
      if (!res.ok) {
        if (!convexReady && (res.status === 401 || res.status === 404 || res.status >= 500)) {
          const { analyzeRepoFiles } = await import("@/lib/repo/analyze-repo");
          const localAnalysis = analyzeRepoFiles({
            source: "folder-upload",
            fullName: payload.folderName,
            ...(normalizedRoot ? { rootPath: normalizedRoot } : {}),
            files: payload.files,
            allPaths: payload.allPaths,
          });
          applyAnalysisResult(localAnalysis);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || "Could not analyze uploaded folder.");
      }
      const data = (await res.json()) as { analysis?: RepoAnalysisResult; error?: string };
      if (!data.analysis) {
        throw new Error(data.error || "Could not analyze uploaded folder.");
      }
      applyAnalysisResult(data.analysis);
    } catch (err) {
      if (!convexReady) {
        try {
          const { analyzeRepoFiles } = await import("@/lib/repo/analyze-repo");
          const localAnalysis = analyzeRepoFiles({
            source: "folder-upload",
            fullName: payload.folderName,
            ...(normalizedRoot ? { rootPath: normalizedRoot } : {}),
            files: payload.files,
            allPaths: payload.allPaths,
          });
          applyAnalysisResult(localAnalysis);
          return;
        } catch {
          // Fall through to surface error
        }
      }
      setAnalyzeError(err instanceof Error ? err.message : "Could not analyze uploaded folder.");
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleFolderFilesChange(event: React.ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    setReadingFolder(true);
    setAnalyzeError(null);
    setFormError(null);
    setAnalysis(null);

    try {
      const normalizedRoot = normalizeRootPath(rootPath);
      const rawFiles = Array.from(fileList);
      let detectedFolderName = "uploaded-repo";

      const fileByRelPath = new Map<string, File>();
      const safeAllPaths: string[] = [];

      for (const file of rawFiles) {
        const rawRel = file.webkitRelativePath || file.name;
        const { folderName, relPath } = stripTopFolderPrefix(rawRel, file.name);
        if (folderName) detectedFolderName = folderName;

        const cleanPath = sanitizeRelativeRepoPath(relPath);
        if (!cleanPath || isBlockedSecretPath(cleanPath)) continue;

        if (!fileByRelPath.has(cleanPath)) {
          fileByRelPath.set(cleanPath, file);
          if (safeAllPaths.length < 2000) {
            safeAllPaths.push(cleanPath);
          }
        }
      }

      const candidatePaths = Array.from(fileByRelPath.keys());
      const { selected } = filterAllowlistedPaths(
        candidatePaths,
        normalizedRoot || undefined,
        REPO_MAX_FILES
      );

      // Enforce per-file and total byte caps BEFORE reading any file contents
      const filesToRead: Array<{ path: string; file: File }> = [];
      let totalBytes = 0;

      for (const relPath of selected) {
        const file = fileByRelPath.get(relPath);
        if (!file) continue;
        if (file.size > REPO_MAX_FILE_BYTES) continue;
        if (totalBytes + file.size > REPO_MAX_TOTAL_BYTES) break;
        totalBytes += file.size;
        filesToRead.push({ path: relPath, file });
      }

      setFolderSummary({
        folderName: detectedFolderName,
        selectedCount: filesToRead.length,
        totalCandidateCount: rawFiles.length,
        skippedCount: Math.max(0, rawFiles.length - filesToRead.length),
      });

      if (filesToRead.length === 0) {
        setAnalyzeError(
          "No supported config, CSS, or component files found in that folder (or subfolder)."
        );
        return;
      }

      const loadedFiles: RepoFileInput[] = await Promise.all(
        filesToRead.map(async ({ path, file }) => ({
          path,
          content: await file.text(),
        }))
      );

      const payload = {
        folderName: detectedFolderName,
        files: loadedFiles,
        allPaths: safeAllPaths,
      };
      setLastFolderPayload(payload);
      await runFolderAnalysis(payload);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "Could not read selected folder.");
    } finally {
      setReadingFolder(false);
      // Reset input so re-selecting the same folder triggers onChange
      event.target.value = "";
    }
  }

  async function handleCreate() {
    if (!name.trim() || creating) return;
    setFormError(null);

    if (convexReady && currentUser === undefined) {
      setFormError("Checking sign-in…");
      return;
    }

    if (convexReady && !currentUser) {
      setFormError("Sign in to create a project that agents can connect to.");
      return;
    }

    const id = uniqueProjectSlug(name);
    const project: StoredProject = {
      id,
      name: name.trim(),
      brief: brief.trim(),
      color,
      createdAt: new Date().toISOString(),
      ...(analysis
        ? {
            linkedRepo: analysis.linkedRepo,
            linkedRepoKey: analysis.linkedRepo.repoKey,
          }
        : {}),
    };

    const persistLocalAnalysisCache = () => {
      if (!analysis) return;
      const palette = Array.from(
        new Set(
          [
            analysis.designTokens.colors.accent,
            analysis.designTokens.colors.primary,
            analysis.designTokens.colors.background,
            analysis.designTokens.colors.surface,
          ].filter(Boolean)
        )
      );
      upsertProjectState(id, {
        palette,
        canvas: {
          designTokens: analysis.designTokens,
          tasteProfile: analysis.tasteProfile as unknown as TasteProfile,
        },
      });
    };

    if (!convexReady) {
      saveProject(project);
      persistLocalAnalysisCache();
      if (analysis && !loadSavedUnifiedCanvas(id)) {
        const starterCanvas = createEmptyCanvas();
        starterCanvas.variables = analysis.variableStore;
        saveUnifiedCanvas(id, starterCanvas, { touchSyncMeta: false });
      }
      window.dispatchEvent(new Event("projects-updated"));
      onSyncError("Saved locally — cloud sync isn’t configured for this deployment.");
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(id)}`);
      return;
    }

    setCreating(true);
    try {
      await storeCurrent({});
      const convexProjectId = await upsertProject({
        slug: id,
        name: project.name,
        brief: project.brief || undefined,
        color: project.color,
        ...(analysis
          ? {
              linkedRepo: analysis.linkedRepo,
              linkedRepoKey: analysis.linkedRepo.repoKey,
            }
          : {}),
      });

      if (analysis) {
        await saveProjectRepoBootstrap({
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
            extractedCssVars: analysis.extractedCssVars,
            designTokens: analysis.designTokens,
            variableStore: analysis.variableStore,
            dtcg: analysis.dtcg,
            tasteProfile: analysis.tasteProfile,
            summary: {
              uiLibraries: analysis.uiLibraries,
              stats: analysis.stats,
            },
          },
        });
      }

      saveProject({ ...project, convexProjectId });
      persistLocalAnalysisCache();
      window.dispatchEvent(new Event("projects-updated"));
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(id)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED")) {
        setFormError("Sign in to create a project that agents can connect to.");
      } else {
        setFormError(message || "Couldn’t create the cloud project. Try again.");
      }
    } finally {
      setCreating(false);
    }
  }

  const filteredRepos = React.useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    if (!q) return githubRepos;
    return githubRepos.filter(
      (repo) =>
        repo.fullName.toLowerCase().includes(q) ||
        (repo.description && repo.description.toLowerCase().includes(q))
    );
  }, [githubRepos, repoQuery]);

  const lightSwatches = React.useMemo(
    () =>
      analysis
        ? extractPreviewSwatches(analysis.extractedCssVars.light, analysis.designTokens.colors)
        : [],
    [analysis]
  );

  const darkSwatches = React.useMemo(
    () =>
      analysis && Object.keys(analysis.extractedCssVars.dark).length > 0
        ? extractPreviewSwatches(analysis.extractedCssVars.dark)
        : [],
    [analysis]
  );

  const isWide = source !== "blank" || analysis !== null;
  const canCreate =
    (source === "blank" || analysis !== null) &&
    Boolean(name.trim()) &&
    !creating &&
    !analyzing &&
    !Boolean(convexReady && currentUser === undefined);

  return (
    <>
      {/* Overlay */}
      <motion.div
        key="new-project-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-40 bg-black/60"
        onClick={onClose}
      />

      {/* Centering wrapper */}
      <motion.div
        key="new-project-wrapper"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-50 flex items-center justify-center px-4"
        onClick={onClose}
      >
        {/* Modal panel */}
        <motion.div
          ref={modalRef}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ type: "spring", stiffness: 400, damping: 30, duration: 0.25 }}
          className={cn(
            "w-full border border-card-border bg-card-bg shadow-2xl rounded-[6px] transition-[max-width] duration-200",
            isWide ? "max-w-[540px]" : "max-w-[480px]"
          )}
          role="dialog"
          aria-modal="true"
          aria-label="New Project"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-card-border px-5 py-4">
            <span className="text-[9px] font-medium uppercase tracking-[0.15em] text-accent">
              New Project
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-[4px] p-0.5 text-text-tertiary transition-colors duration-150 hover:text-text-primary"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Segmented Source Bar */}
          <div className="border-b border-card-border px-5 py-3">
            <div
              role="tablist"
              aria-label="Project source"
              className="grid grid-cols-3 gap-1 rounded-[6px] border border-card-border bg-bg-input p-1"
            >
              {(
                [
                  { id: "blank", label: "Blank", icon: Plus },
                  { id: "github", label: "From GitHub", icon: GitBranch },
                  { id: "folder", label: "Upload Folder", icon: FolderUp },
                ] as const
              ).map(({ id: tabId, label, icon: Icon }) => {
                const active = source === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleSourceSwitch(tabId)}
                    className={cn(
                      "flex items-center justify-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150",
                      active
                        ? "bg-card-bg text-text-primary shadow-sm border border-card-border"
                        : "text-text-muted hover:text-text-primary border border-transparent"
                    )}
                  >
                    <Icon size={13} strokeWidth={1.6} className={active ? "text-accent" : ""} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="max-h-[68vh] overflow-y-auto px-5 py-5 space-y-5">
            {source === "blank" ? (
              <>
                {/* Project Name */}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                    Project Name
                  </label>
                  <input
                    ref={nameRef}
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Project name"
                    className="w-full border border-border-secondary bg-bg-input px-3 py-2.5 text-sm text-text-primary placeholder:text-text-placeholder outline-none transition-[border-color] duration-150 focus:border-border-hover rounded-[4px]"
                  />
                </div>

                {/* Brief */}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                    Brief
                  </label>
                  <textarea
                    value={brief}
                    onChange={(e) => setBrief(e.target.value)}
                    placeholder="What's this project about? A few words is fine."
                    rows={3}
                    className="w-full resize-none border border-border-secondary bg-bg-input px-3 py-2.5 text-sm leading-relaxed text-text-primary placeholder:text-text-placeholder outline-none transition-[border-color] duration-150 focus:border-border-hover rounded-[4px]"
                  />
                </div>

                {/* Color */}
                <div className="space-y-2">
                  <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                    Accent Color
                  </label>
                  <div className="flex items-center gap-2.5">
                    {ACCENT_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setColor(c)}
                        aria-label={`Select color ${c}`}
                        className={cn(
                          "h-6 w-6 rounded-full transition-[box-shadow,transform,opacity] duration-150",
                          color.toUpperCase() === c.toUpperCase()
                            ? "scale-110 ring-2 ring-button-primary-bg ring-offset-2 ring-offset-bg-tertiary"
                            : "opacity-60 hover:scale-110 hover:opacity-100"
                        )}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                    <div className="h-4 w-px bg-border-primary" />
                    <ColorPicker value={color} onChange={setColor} />
                  </div>
                </div>
              </>
            ) : null}

            {source === "github" ? (
              <div className="space-y-4">
                {convexReady && currentUser === null ? (
                  <div className="rounded-[6px] border border-card-border bg-bg-input p-4 space-y-3">
                    <p className="text-[13px] text-text-primary font-medium">
                      Sign in to connect GitHub
                    </p>
                    <p className="text-[12px] text-text-secondary">
                      GitHub repository imports sync directly with your Studio OS account.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href="/auth/login?next=/home"
                        className="inline-flex items-center gap-2 rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                      >
                        <GitHubMark className="h-4 w-4 shrink-0" />
                        <span>Sign in</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => handleSourceSwitch("folder")}
                        className="inline-flex items-center rounded-[4px] border border-card-border px-3 py-1.5 text-[12px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                      >
                        Upload Folder instead
                      </button>
                    </div>
                  </div>
                ) : githubStatusLoading && !githubStatus ? (
                  <div className="flex items-center gap-2 py-6 text-[12.5px] text-text-muted">
                    <Loader2 size={14} className="animate-spin text-accent" />
                    <span>Checking GitHub connection…</span>
                  </div>
                ) : githubStatus && !analysis ? (
                  <div className="space-y-4">
                    {githubStatus.configured && !githubStatus.connected ? (
                      <div className="space-y-2.5">
                        <button
                          type="button"
                          onClick={() => void handleConnectGithub()}
                          disabled={githubConnecting || analyzing}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-[4px] bg-accent px-4 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                        >
                          {githubConnecting ? (
                            <Loader2 size={15} className="animate-spin shrink-0" />
                          ) : (
                            <GitHubMark className="h-4 w-4 shrink-0" />
                          )}
                          <span>{githubConnecting ? "Connecting to GitHub…" : "Continue with GitHub"}</span>
                        </button>
                        <div className="flex items-start justify-center gap-1.5 text-center text-[11px] text-text-muted">
                          <Lock size={11.5} strokeWidth={1.7} className="mt-0.5 shrink-0 text-accent" />
                          {githubStatus.authMode === "github-oauth" ? (
                            <span>
                              GitHub OAuth requires the <code className="font-mono text-[10.5px]">repo</code>{" "}
                              scope to list private repositories (includes write access on GitHub;
                              Studio OS only reads). Use a GitHub App for strict read-only access.
                            </span>
                          ) : (
                            <span>
                              Read-only access (<code className="font-mono text-[10.5px]">contents: read</code>).
                              Studio OS never writes or pushes to your repository.
                            </span>
                          )}
                        </div>
                      </div>
                    ) : null}

                    {githubStatus.configured && githubStatus.connected ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-2 rounded-[4px] border border-card-border bg-bg-input px-2.5 py-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            <GitHubMark className="h-3.5 w-3.5 text-text-primary" />
                            <span className="font-mono text-[11.5px] font-medium text-text-primary">
                              {githubStatus.accountLogin || githubStatus.installations?.[0]?.accountLogin
                                ? `@${githubStatus.accountLogin ?? githubStatus.installations?.[0]?.accountLogin}`
                                : "Connected"}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleConnectGithub()}
                            disabled={githubConnecting || analyzing}
                            className="text-[11.5px] text-text-muted transition-colors hover:text-text-primary disabled:opacity-50"
                          >
                            {githubConnecting ? "Connecting…" : "Manage access"}
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-1 items-center gap-2 rounded-[4px] border border-border-secondary bg-bg-input px-2.5 py-1.5 focus-within:border-border-hover">
                            <Search size={13} className="shrink-0 text-text-muted" />
                            <input
                              type="text"
                              data-prevent-modal-enter="true"
                              value={repoQuery}
                              onChange={(e) => setRepoQuery(e.target.value)}
                              placeholder="Search repositories or owner/repo…"
                              className="w-full bg-transparent text-[12.5px] text-text-primary placeholder:text-text-placeholder outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void loadGithubRepos(repoQuery)}
                            disabled={githubReposLoading || analyzing}
                            aria-label="Refresh repositories"
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-card-border text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
                          >
                            <RefreshCw
                              size={13}
                              className={githubReposLoading ? "animate-spin" : ""}
                            />
                          </button>
                        </div>

                        <div className="max-h-[188px] overflow-y-auto rounded-[4px] border border-card-border bg-bg-input divide-y divide-card-border">
                          {githubReposLoading && githubRepos.length === 0 ? (
                            <div className="flex items-center gap-2 px-3 py-4 text-[12px] text-text-muted">
                              <Loader2 size={13} className="animate-spin text-accent" />
                              <span>Loading repositories…</span>
                            </div>
                          ) : filteredRepos.length === 0 ? (
                            <div className="px-3 py-4 text-[12px] text-text-muted">
                              {githubRepos.length === 0
                                ? "No repositories accessible to this connection yet."
                                : `No repositories matching "${repoQuery}".`}
                            </div>
                          ) : (
                            filteredRepos.map((repo) => {
                              const rowKey = `${repo.installationId}-${repo.fullName}`;
                              const rowAnalyzing = analyzing && analyzingRepoKey === rowKey;
                              return (
                                <button
                                  key={rowKey}
                                  type="button"
                                  disabled={analyzing}
                                  onClick={() => void handleAnalyzeGithubRepo(repo)}
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors disabled:cursor-wait",
                                    rowAnalyzing ? "bg-surface-hover" : "hover:bg-surface-hover/70"
                                  )}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate font-mono text-[12px] font-medium text-text-primary">
                                        {repo.fullName}
                                      </span>
                                      {repo.private ? (
                                        <span className="rounded-[3px] border border-card-border px-1 py-0.5 font-mono text-[9px] text-text-muted">
                                          private
                                        </span>
                                      ) : null}
                                    </div>
                                    {repo.description ? (
                                      <p className="mt-0.5 truncate text-[11px] text-text-muted">
                                        {repo.description}
                                      </p>
                                    ) : null}
                                  </div>
                                  <div className="flex shrink-0 items-center gap-2">
                                    {rowAnalyzing ? (
                                      <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-accent">
                                        <Loader2 size={12} className="animate-spin" />
                                        <span>Analyzing…</span>
                                      </span>
                                    ) : (
                                      <span className="font-mono text-[10px] text-text-muted">
                                        {repo.defaultBranch}
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    ) : null}

                    {githubStatus.configured ? (
                      <div className="flex items-center gap-3">
                        <div className="h-px flex-1 bg-card-border" />
                        <span className="text-[11px] text-text-muted">
                          or import any public repository
                        </span>
                        <div className="h-px flex-1 bg-card-border" />
                      </div>
                    ) : null}

                    {/* Public Repo Instant Import — always available when not analyzing */}
                    <div className="rounded-[6px] border border-card-border bg-bg-input p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="public-github-repo-input"
                          className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary"
                        >
                          Public Repository
                        </label>
                        <span className="font-mono text-[10px] text-text-muted">
                          Zero setup required
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          id="public-github-repo-input"
                          data-prevent-modal-enter="true"
                          type="text"
                          value={publicRepoInput}
                          onChange={(e) => setPublicRepoInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleAnalyzePublicRepo();
                            }
                          }}
                          placeholder="owner/repo or https://github.com/owner/repo"
                          className="min-w-0 flex-1 rounded-[4px] border border-border-secondary bg-card-bg px-2.5 py-1.5 font-mono text-[12px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                        />
                        <button
                          type="button"
                          onClick={() => void handleAnalyzePublicRepo()}
                          disabled={!publicRepoInput.trim() || analyzing}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {analyzing && analyzingRepoKey === "public" ? (
                            <>
                              <Loader2 size={12.5} className="animate-spin" />
                              <span>Importing…</span>
                            </>
                          ) : (
                            <span>Import</span>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Optional Branch / Monorepo Subfolder toggle */}
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() => setShowRepoOptions((prev) => !prev)}
                        aria-expanded={showRepoOptions}
                        className="inline-flex items-center gap-1.5 text-[11.5px] text-text-muted transition-colors hover:text-text-primary"
                      >
                        <ChevronDown
                          size={13}
                          strokeWidth={1.6}
                          className={cn(
                            "transition-transform duration-150",
                            showRepoOptions ? "rotate-180" : ""
                          )}
                        />
                        <span>Branch or monorepo subfolder</span>
                      </button>

                      {showRepoOptions ? (
                        <div className="grid grid-cols-2 gap-3 rounded-[4px] border border-card-border bg-bg-input p-3">
                          <div className="space-y-1">
                            <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                              Branch (optional)
                            </label>
                            <input
                              type="text"
                              data-prevent-modal-enter="true"
                              value={branchOverride}
                              onChange={(e) => setBranchOverride(e.target.value)}
                              placeholder="default branch"
                              className="w-full rounded-[4px] border border-border-secondary bg-card-bg px-2.5 py-1.5 font-mono text-[12px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                              Subfolder (optional)
                            </label>
                            <input
                              type="text"
                              data-prevent-modal-enter="true"
                              value={rootPath}
                              onChange={(e) => setRootPath(e.target.value)}
                              placeholder="apps/web"
                              className="w-full rounded-[4px] border border-border-secondary bg-card-bg px-2.5 py-1.5 font-mono text-[12px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {!githubStatus.configured ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-card-border bg-bg-input px-3 py-2.5 text-[11.5px] text-text-secondary">
                        <span className="min-w-0 flex-1">
                          Private or local repository? Use{" "}
                          <button
                            type="button"
                            onClick={() => handleSourceSwitch("folder")}
                            className="font-medium text-text-primary underline-offset-2 hover:underline"
                          >
                            Upload Folder
                          </button>{" "}
                          offline, or admins can configure GitHub OAuth in{" "}
                          <Link
                            href="/settings"
                            onClick={onClose}
                            className="font-medium text-accent underline-offset-2 hover:underline"
                          >
                            Settings
                          </Link>
                          .
                        </span>
                      </div>
                    ) : null}

                    {githubNotice ? (
                      <p role="status" className="text-[12px] text-text-secondary">
                        {githubNotice}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {source === "folder" ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 rounded-[4px] border border-card-border bg-bg-input px-3 py-2 text-[11.5px] text-text-secondary">
                  <Lock size={12.5} strokeWidth={1.7} className="shrink-0 text-accent" />
                  <span>
                    Filtered locally before reading — <code className="font-mono text-[10.5px]">node_modules</code>,{" "}
                    <code className="font-mono text-[10.5px]">.git</code>, and{" "}
                    <code className="font-mono text-[10.5px]">.env</code> secrets are never read.
                  </span>
                </div>

                {!analysis ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                        Monorepo Subfolder (optional)
                      </label>
                      <input
                        type="text"
                        data-prevent-modal-enter="true"
                        value={rootPath}
                        onChange={(e) => setRootPath(e.target.value)}
                        placeholder="apps/web"
                        className="w-full rounded-[4px] border border-border-secondary bg-bg-input px-2.5 py-1.5 font-mono text-[12px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                      />
                    </div>

                    <input
                      ref={folderInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => void handleFolderFilesChange(e)}
                    />

                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      disabled={readingFolder || analyzing}
                      className="group flex w-full flex-col items-center justify-center gap-2 rounded-[6px] border border-dashed border-border-secondary bg-bg-input px-4 py-7 text-center transition-colors hover:border-accent hover:bg-surface-hover disabled:opacity-60"
                    >
                      {readingFolder || analyzing ? (
                        <Loader2 size={20} className="animate-spin text-accent" />
                      ) : (
                        <FolderUp
                          size={20}
                          strokeWidth={1.5}
                          className="text-text-muted transition-colors group-hover:text-accent"
                        />
                      )}
                      <div className="space-y-0.5">
                        <div className="text-[13px] font-medium text-text-primary">
                          {readingFolder
                            ? "Filtering folder…"
                            : analyzing
                              ? "Analyzing design tokens & components…"
                              : "Choose a project folder"}
                        </div>
                        <div className="text-[11.5px] text-text-muted">
                          Up to {REPO_MAX_FILES} config, CSS, layout &amp; component files (max{" "}
                          {Math.round(REPO_MAX_FILE_BYTES / 1024)} KiB each)
                        </div>
                      </div>
                    </button>

                    {folderSummary ? (
                      <div className="flex items-center justify-between gap-2 rounded-[4px] border border-card-border bg-bg-input px-3 py-2 text-[11.5px] text-text-secondary">
                        <span>
                          Reading {folderSummary.selectedCount} config, style &amp; component files — skipping{" "}
                          <code className="font-mono text-[10.5px]">node_modules</code>,{" "}
                          <code className="font-mono text-[10.5px]">.git</code>, and{" "}
                          <code className="font-mono text-[10.5px]">.env</code> secrets
                        </span>
                        {lastFolderPayload && !analyzing ? (
                          <button
                            type="button"
                            onClick={() => void runFolderAnalysis(lastFolderPayload)}
                            className="shrink-0 rounded-[4px] bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:bg-accent-hover"
                          >
                            Analyze Folder
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Live Analysis Preview Card */}
            {source !== "blank" && analysis ? (
              <div className="space-y-4 rounded-[6px] border border-card-border bg-bg-input p-4">
                <div className="flex items-center justify-between gap-2 border-b border-card-border pb-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <GitBranch size={13} className="shrink-0 text-accent" />
                      <span className="truncate font-mono text-[12px] font-medium text-text-primary">
                        {analysis.linkedRepo.fullName}
                      </span>
                      {analysis.linkedRepo.lastSyncedRef ? (
                        <span className="rounded-[3px] border border-card-border bg-card-bg px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                          {analysis.linkedRepo.lastSyncedRef}
                        </span>
                      ) : null}
                      {analysis.linkedRepo.rootPath ? (
                        <span className="rounded-[3px] border border-card-border bg-card-bg px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                          /{analysis.linkedRepo.rootPath}
                        </span>
                      ) : null}
                    </div>
                    {folderSummary && source === "folder" ? (
                      <p className="mt-1 text-[11px] text-text-muted">
                        Read {folderSummary.selectedCount} config, style &amp; component files — skipped{" "}
                        {folderSummary.skippedCount} ignored/other files
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAnalysis(null);
                      setAnalyzeError(null);
                    }}
                    className="shrink-0 rounded-[4px] border border-card-border bg-card-bg px-2 py-1 text-[11px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                  >
                    Change
                  </button>
                </div>

                {source === "github" && (selectedRepo || lastPublicRepo) ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setShowRepoOptions((prev) => !prev)}
                      aria-expanded={showRepoOptions}
                      className="inline-flex items-center gap-1.5 text-[11px] text-text-muted transition-colors hover:text-text-primary"
                    >
                      <ChevronDown
                        size={12}
                        strokeWidth={1.6}
                        className={cn(
                          "transition-transform duration-150",
                          showRepoOptions ? "rotate-180" : ""
                        )}
                      />
                      <span>Adjust branch or monorepo subfolder</span>
                    </button>
                    {showRepoOptions ? (
                      <div className="flex flex-wrap items-end gap-2 rounded-[4px] border border-card-border bg-card-bg p-2.5">
                        <div className="min-w-[110px] flex-1 space-y-1">
                          <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                            Branch
                          </label>
                          <input
                            type="text"
                            data-prevent-modal-enter="true"
                            aria-label="Preview branch override"
                            value={branchOverride}
                            onChange={(e) => setBranchOverride(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                if (!analyzing) {
                                  if (selectedRepo) {
                                    void handleAnalyzeGithubRepo(selectedRepo);
                                  } else if (lastPublicRepo) {
                                    void handleAnalyzePublicRepo(lastPublicRepo);
                                  }
                                }
                              }
                            }}
                            placeholder={selectedRepo?.defaultBranch || analysis.linkedRepo.lastSyncedRef || "main"}
                            className="w-full rounded-[4px] border border-border-secondary bg-bg-input px-2 py-1 font-mono text-[11.5px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                          />
                        </div>
                        <div className="min-w-[110px] flex-1 space-y-1">
                          <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                            Subfolder
                          </label>
                          <input
                            type="text"
                            data-prevent-modal-enter="true"
                            aria-label="Preview subfolder override"
                            value={rootPath}
                            onChange={(e) => setRootPath(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                if (!analyzing) {
                                  if (selectedRepo) {
                                    void handleAnalyzeGithubRepo(selectedRepo);
                                  } else if (lastPublicRepo) {
                                    void handleAnalyzePublicRepo(lastPublicRepo);
                                  }
                                }
                              }
                            }}
                            placeholder="apps/web"
                            className="w-full rounded-[4px] border border-border-secondary bg-bg-input px-2 py-1 font-mono text-[11.5px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={analyzing}
                          onClick={() => {
                            if (selectedRepo) {
                              void handleAnalyzeGithubRepo(selectedRepo);
                            } else if (lastPublicRepo) {
                              void handleAnalyzePublicRepo(lastPublicRepo);
                            }
                          }}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-card-border bg-bg-input px-2.5 py-1 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-surface-hover disabled:opacity-50"
                        >
                          {analyzing ? (
                            <>
                              <Loader2 size={11.5} className="animate-spin text-accent" />
                              <span>Analyzing…</span>
                            </>
                          ) : (
                            <span>Re-analyze</span>
                          )}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Stack badges */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[10.5px] text-text-primary">
                    {formatFrameworkLabel(analysis.framework)}
                  </span>
                  {analysis.tailwindVersion !== "none" ? (
                    <span className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[10.5px] text-text-primary">
                      Tailwind {analysis.tailwindVersion}
                    </span>
                  ) : null}
                  {analysis.uiLibraries.slice(0, 4).map((lib) => (
                    <span
                      key={lib}
                      className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[10.5px] text-text-secondary"
                    >
                      {lib}
                    </span>
                  ))}
                  <span className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[10.5px] text-text-muted">
                    {analysis.stats.routeCount} {analysis.stats.routeCount === 1 ? "route" : "routes"}
                  </span>
                  <span className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 font-mono text-[10.5px] text-text-muted">
                    {analysis.stats.componentCount}{" "}
                    {analysis.stats.componentCount === 1 ? "component" : "components"}
                  </span>
                </div>

                {/* Extracted Swatches + Fonts */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                      Extracted Swatches
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="w-8 font-mono text-[10px] text-text-muted">Light</span>
                        <div className="flex items-center gap-1">
                          {lightSwatches.map((swatch) => (
                            <span
                              key={`light-${swatch.label}`}
                              title={`${swatch.label}: ${swatch.value}`}
                              className="h-5 w-5 rounded-[3px] border border-card-border"
                              style={{ backgroundColor: swatch.value }}
                            />
                          ))}
                        </div>
                      </div>
                      {darkSwatches.length > 0 ? (
                        <div className="flex items-center gap-1.5">
                          <span className="w-8 font-mono text-[10px] text-text-muted">Dark</span>
                          <div className="flex items-center gap-1">
                            {darkSwatches.map((swatch) => (
                              <span
                                key={`dark-${swatch.label}`}
                                title={`${swatch.label}: ${swatch.value}`}
                                className="h-5 w-5 rounded-[3px] border border-card-border"
                                style={{ backgroundColor: swatch.value }}
                              />
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                      Detected Fonts
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {analysis.fonts.length > 0 ? (
                        analysis.fonts.slice(0, 4).map((font) => (
                          <span
                            key={`${font.family}-${font.source}`}
                            className="rounded-[4px] border border-card-border bg-card-bg px-2 py-0.5 text-[11px] text-text-primary"
                          >
                            {font.family}
                          </span>
                        ))
                      ) : (
                        <span className="text-[11.5px] text-text-secondary">
                          {analysis.designTokens.typography.fontFamily}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Editable Name & Brief */}
                <div className="space-y-3 border-t border-card-border pt-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                      Project Name
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Project name"
                      className="w-full rounded-[4px] border border-border-secondary bg-card-bg px-3 py-2 text-[13px] text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
                      Brief
                    </label>
                    <textarea
                      value={brief}
                      onChange={(e) => setBrief(e.target.value)}
                      rows={2}
                      placeholder="Project summary"
                      className="w-full resize-none rounded-[4px] border border-border-secondary bg-card-bg px-3 py-2 text-[12.5px] leading-relaxed text-text-primary placeholder:text-text-placeholder outline-none focus:border-border-hover"
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {analyzeError ? (
              <p role="alert" className="text-[12px] text-red-500">
                {analyzeError}
              </p>
            ) : null}
          </div>

          {formError ? (
            <div className="px-5 pb-2 text-[12px] text-red-500">
              {formError}{" "}
              {formError.includes("Sign in") ? (
                <a href="/auth/login?next=/home" className="text-accent hover:underline">
                  Sign in
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-card-border px-5 py-4">
            <p className="text-[10px] text-text-muted">
              {source === "blank" || analysis !== null ? (
                <>
                  <kbd className="rounded-[4px] border border-border-primary bg-bg-tertiary px-1 py-0.5 font-mono text-[9px]">
                    ↵
                  </kbd>{" "}
                  to create,{" "}
                  <kbd className="rounded-[4px] border border-border-primary bg-bg-tertiary px-1 py-0.5 font-mono text-[9px]">
                    Esc
                  </kbd>{" "}
                  to cancel
                </>
              ) : (
                <>
                  <kbd className="rounded-[4px] border border-border-primary bg-bg-tertiary px-1 py-0.5 font-mono text-[9px]">
                    Esc
                  </kbd>{" "}
                  to cancel
                </>
              )}
            </p>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={!canCreate}
              className={cn(
                "px-4 py-2 text-sm font-medium transition-[opacity,background-color] duration-150 rounded-[4px]",
                canCreate
                  ? "cursor-pointer bg-accent text-white hover:bg-accent-hover"
                  : "cursor-not-allowed bg-bg-tertiary text-text-muted"
              )}
            >
              {creating
                ? "Creating…"
                : source === "blank"
                  ? "Create"
                  : "Create & Open Canvas"}
            </button>
          </div>
        </motion.div>
      </motion.div>
    </>
  );
}
