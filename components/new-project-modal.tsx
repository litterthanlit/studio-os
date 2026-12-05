"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { useConvex, useMutation, useQuery } from "convex/react";
import { FolderUp, Loader2, Lock } from "lucide-react";
import { CloseIcon as X } from "@/components/ui/icon";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { cn } from "@/lib/utils";
import { RepoPicker, type RepoPickTarget } from "@/components/new-project/RepoPicker";
import { AnalysisPreview } from "@/components/new-project/AnalysisPreview";
import { BlankProjectFields } from "@/components/new-project/BlankProjectFields";
import { saveProject, uniqueProjectSlug, type StoredProject } from "@/lib/project-store";
import { normalizeRootPath, type RepoAnalysisResult } from "@/lib/repo/repo-types";
import { REPO_MAX_FILES, REPO_MAX_FILE_BYTES } from "@/lib/repo/repo-file-filter";
import { readFolderSelection, type FolderPayload } from "@/lib/repo/read-folder-selection";
import { repoInputError } from "@/lib/repo/repo-picker";
import { createProjectFromAnalysis } from "@/lib/repo/create-project-from-analysis";

export const ACCENT_COLORS = ["#4B57DB", "#0F172A", "#0D9488", "#D97706", "#DC2626", "#7C3AED", "#2563EB", "#64748B"] as const;

export type AccentColor = (typeof ACCENT_COLORS)[number];
/** "github" is the default: the modal opens on the repo picker. Blank and folder are reached from its footer. */
export type NewProjectSource = "blank" | "github" | "folder";
type View = "pick" | "setup" | "blank" | "folder";
type SetupTarget = RepoPickTarget | { kind: "folder"; payload: FolderPayload; rootPath: string };
type OpenOptions = { hintRepoKey?: string | null };

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC] focus-visible:ring-offset-1";
const INPUT =
  "w-full rounded-[2px] border border-[#E5E5E0] bg-white px-3 py-2.5 text-[14px] text-[#1A1A1A] outline-none placeholder:text-[#6B6B6B] focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40";
const LABEL = "mono-kicker text-[#6B6B6B]";
const PRIMARY_BUTTON = cn(
  "inline-flex h-9 items-center gap-2 rounded-[4px] bg-[#4B57DB] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);
const SIGN_IN_MESSAGE = "Sign in to create a project that agents can connect to.";

// ─── Context ──────────────────────────────────────────────────────────────────

type NewProjectModalContextValue = {
  openModal: (initialSource?: NewProjectSource | React.MouseEvent<HTMLElement>, options?: OpenOptions) => void;
  setSyncError: (msg: string | null) => void;
};

const NewProjectModalContext = React.createContext<NewProjectModalContextValue>({
  openModal: () => {},
  setSyncError: () => {},
});

export function useNewProjectModal() {
  return React.useContext(NewProjectModalContext);
}

export function NewProjectModalProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState<{ view: View; hintRepoKey: string | null } | null>(null);
  const [mounted, setMounted] = React.useState(false);
  const [syncError, setSyncError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const openModal = React.useCallback(
    (sourceArg?: NewProjectSource | React.MouseEvent<HTMLElement>, options?: OpenOptions) => {
      const view: View = sourceArg === "blank" ? "blank" : sourceArg === "folder" ? "folder" : "pick";
      setOpen({ view, hintRepoKey: options?.hintRepoKey ?? null });
    },
    [],
  );
  const closeModal = React.useCallback(() => setOpen(null), []);

  return (
    <NewProjectModalContext.Provider value={{ openModal, setSyncError }}>
      {children}
      {syncError && <SyncErrorBanner message={syncError} onDismiss={() => setSyncError(null)} />}
      {mounted &&
        typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && (
              <NewProjectModalInner
                initialView={open.view}
                hintRepoKey={open.hintRepoKey}
                onClose={closeModal}
                onSyncError={setSyncError}
              />
            )}
          </AnimatePresence>,
          document.body,
        )}
    </NewProjectModalContext.Provider>
  );
}

function SyncErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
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

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("self-start rounded-[2px] text-[13px] text-[#4B57DB] hover:text-[#3D49C7]", FOCUS)}>
      ← Back to repos
    </button>
  );
}

// ─── Modal ────────────────────────────────────────────────────────────────────

function NewProjectModalInner({
  initialView,
  hintRepoKey,
  onClose,
  onSyncError,
}: {
  initialView: View;
  hintRepoKey: string | null;
  onClose: () => void;
  onSyncError: (msg: string | null) => void;
}) {
  const router = useRouter();
  const convex = useConvex();
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const storeCurrent = useMutation(api.users.storeCurrent);
  const upsertProject = useMutation(api.projects.upsertBySlug);

  const [view, setView] = React.useState<View>(initialView);
  const modalRef = React.useRef<HTMLDivElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);

  // Blank project form
  const [name, setName] = React.useState("");
  const [brief, setBrief] = React.useState("");
  const [color, setColor] = React.useState<string>(ACCENT_COLORS[0]);
  const [creating, setCreating] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Folder upload
  const [rootPath, setRootPath] = React.useState("");
  const [readingFolder, setReadingFolder] = React.useState(false);
  const [folderError, setFolderError] = React.useState<string | null>(null);

  // Setup: analyze, then create and open the canvas
  const [setupTarget, setSetupTarget] = React.useState<SetupTarget | null>(null);
  const [analysis, setAnalysis] = React.useState<RepoAnalysisResult | null>(null);
  const [setupError, setSetupError] = React.useState<{ message: string; action: "connect_github" | "adjust_access" | "retry" | null } | null>(null);

  React.useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
  }, [view]);

  async function analyzeTarget(target: SetupTarget): Promise<RepoAnalysisResult> {
    const body =
      target.kind === "installed"
        ? {
            mode: "github",
            installationId: target.repo.installationId,
            fullName: target.repo.fullName,
            ...(target.repo.id > 0 ? { githubRepoId: target.repo.id } : {}),
            branch: target.repo.defaultBranch,
          }
        : target.kind === "public"
          ? { mode: "github-public", repo: target.fullName }
          : {
              mode: "folder",
              folderName: target.payload.folderName,
              ...(target.rootPath ? { rootPath: target.rootPath } : {}),
              files: target.payload.files,
              allPaths: target.payload.allPaths,
            };
    const localFolderAnalysis = async () => {
      if (target.kind !== "folder" || convexReady) return null;
      const { analyzeRepoFiles } = await import("@/lib/repo/analyze-repo");
      return analyzeRepoFiles({
        source: "folder-upload",
        fullName: target.payload.folderName,
        ...(target.rootPath ? { rootPath: target.rootPath } : {}),
        files: target.payload.files,
        allPaths: target.payload.allPaths,
      });
    };
    let res: Response;
    try {
      res = await fetch("/api/projects/analyze-repo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const local = await localFolderAnalysis();
      if (local) return local;
      throw err;
    }
    const data = (await res.json().catch(() => ({}))) as { analysis?: RepoAnalysisResult; error?: string };
    if (res.ok && data.analysis) return data.analysis;
    const local = await localFolderAnalysis();
    if (local) return local;
    const signedOutOfGithub = target.kind === "public";
    const coded =
      res.status === 404
        ? repoInputError(signedOutOfGithub ? "not_found_signed_out" : "not_found")
        : res.status === 429
          ? repoInputError("rate_limited")
          : null;
    throw Object.assign(new Error(coded?.message ?? data.error ?? repoInputError("unknown").message), {
      action: coded?.action ?? "retry",
    });
  }

  async function startSetup(target: SetupTarget) {
    setSetupTarget(target);
    setAnalysis(null);
    setSetupError(null);
    setView("setup");
    try {
      const result = await analyzeTarget(target);
      setAnalysis(result);
      // A still-loading user (undefined) proceeds; the mutation itself rejects an unauthenticated caller.
      if (convexReady && currentUser === null) throw new Error(SIGN_IN_MESSAGE);
      const { projectId } = await createProjectFromAnalysis(result, { convex: convexReady ? convex : null });
      if (!convexReady) onSyncError("Saved locally — cloud sync isn’t configured for this deployment.");
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(projectId)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      const action = (err as { action?: "connect_github" | "adjust_access" | "retry" | null }).action ?? null;
      setSetupError(
        message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED") || message === SIGN_IN_MESSAGE
          ? { message: SIGN_IN_MESSAGE, action: null }
          : { message: message || repoInputError("unknown").message, action },
      );
    }
  }

  async function handleFolderFilesChange(event: React.ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    setReadingFolder(true);
    setFolderError(null);
    const normalizedRoot = normalizeRootPath(rootPath);
    try {
      const payload = await readFolderSelection(fileList, normalizedRoot);
      void startSetup({ kind: "folder", payload, rootPath: normalizedRoot });
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : "Could not read selected folder.");
    } finally {
      setReadingFolder(false);
      event.target.value = "";
    }
  }

  async function handleCreateBlank() {
    if (!name.trim() || creating) return;
    setFormError(null);
    if (convexReady && currentUser === undefined) {
      setFormError("Checking sign-in…");
      return;
    }
    if (convexReady && !currentUser) {
      setFormError(SIGN_IN_MESSAGE);
      return;
    }
    const id = uniqueProjectSlug(name);
    const project: StoredProject = { id, name: name.trim(), brief: brief.trim(), color, createdAt: new Date().toISOString() };

    if (!convexReady) {
      saveProject(project);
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
      });
      saveProject({ ...project, convexProjectId });
      window.dispatchEvent(new Event("projects-updated"));
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(id)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setFormError(
        message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED")
          ? SIGN_IN_MESSAGE
          : message || "Couldn’t create the cloud project. Try again.",
      );
    } finally {
      setCreating(false);
    }
  }

  // Keyboard: Escape closes, Enter creates in the blank form, Tab stays inside the dialog.
  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (
        e.key === "Enter" &&
        view === "blank" &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLButtonElement) &&
        !(e.target instanceof HTMLAnchorElement) &&
        !(e.target instanceof HTMLInputElement && e.target.dataset.preventModalEnter === "true")
      ) {
        e.preventDefault();
        void handleCreateBlank();
        return;
      }
      if (e.key === "Tab") {
        const focusable = modalRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, textarea, select, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable || focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, name, brief, color, creating, currentUser, onClose]);

  const setupLabel =
    setupTarget?.kind === "installed"
      ? setupTarget.repo.fullName
      : setupTarget?.kind === "public"
        ? setupTarget.fullName
        : setupTarget?.payload.folderName ?? "";

  return (
    <>
      <motion.div
        key="new-project-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-40 bg-black/40"
        onClick={onClose}
      />
      <motion.div
        key="new-project-wrapper"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-50 flex items-center justify-center px-4"
        onClick={onClose}
      >
        <motion.div
          ref={modalRef}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ type: "spring", stiffness: 400, damping: 30, duration: 0.25 }}
          className="max-h-[92vh] w-full max-w-[784px] overflow-y-auto rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-[#FAFAF8] px-8 pb-8 pt-7 text-[#1A1A1A]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-project-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <span className="mono-kicker text-[#6B6B6B]">New project</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className={cn("rounded-[4px] p-1 text-[#6B6B6B] transition-colors hover:text-[#1A1A1A]", FOCUS)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {view === "pick" ? (
            <div className="mt-3 flex flex-col gap-7">
              <div className="flex flex-col gap-2.5">
                <h2 id="new-project-title" className="font-serif text-[44px] font-normal leading-[1.05] tracking-[-0.5px]">
                  Start from your repo.
                </h2>
                <p className="text-[15px] leading-normal text-[#6B6B6B]">
                  Pick it and you’re in. We read your tokens, fonts, pages and components, then open the canvas.
                  Read-only: Studio OS never writes to your repository.
                </p>
              </div>
              <RepoPicker
                hintRepoKey={hintRepoKey}
                onPick={(target) => void startSetup(target)}
                onStartBlank={() => setView("blank")}
                onUploadFolder={() => setView("folder")}
              />
            </div>
          ) : null}

          {view === "setup" ? (
            <div className="mt-3 flex flex-col gap-5">
              <h2 id="new-project-title" className="font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.5px]">
                {setupError ? "That didn’t work." : analysis ? "Opening the canvas." : "Reading your repo."}
              </h2>
              <div className="flex flex-col gap-4 rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-white p-5">
                <div className="flex items-center gap-2 text-[14px]">
                  {setupError ? null : <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-[#4B57DB]" aria-hidden="true" />}
                  <span className="truncate font-medium">{setupLabel}</span>
                  {analysis?.linkedRepo.lastSyncedRef ? (
                    <span className="rounded-[2px] border border-[#E5E5E0] px-1.5 py-0.5 font-mono text-[11px] text-[#6B6B6B]">
                      {analysis.linkedRepo.lastSyncedRef}
                    </span>
                  ) : null}
                </div>
                {!analysis && !setupError ? (
                  <p role="status" className="text-[13px] text-[#6B6B6B]">
                    Reading tokens, fonts, pages and components…
                  </p>
                ) : null}
                {analysis ? <AnalysisPreview analysis={analysis} /> : null}
                {setupError ? (
                  <div className="flex flex-col items-start gap-3">
                    <p role="alert" className="text-[13px] leading-relaxed text-[#1A1A1A]">
                      {setupError.message}{" "}
                      {setupError.message === SIGN_IN_MESSAGE ? (
                        <a href="/auth/login?next=/home" className={cn("text-[#4B57DB] hover:text-[#3D49C7]", FOCUS)}>
                          Sign in
                        </a>
                      ) : null}
                    </p>
                    {setupError.action === "retry" && setupTarget ? (
                      <button type="button" className={PRIMARY_BUTTON} onClick={() => void startSetup(setupTarget)}>
                        Try again
                      </button>
                    ) : setupError.action ? (
                      <button type="button" className={PRIMARY_BUTTON} onClick={() => setView("pick")}>
                        {setupError.action === "connect_github" ? "Connect GitHub" : "Adjust GitHub access"}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {setupError ? <BackLink onClick={() => setView("pick")} /> : null}
            </div>
          ) : null}

          {view === "blank" ? (
            <div className="mt-3 flex flex-col gap-5">
              <h2 id="new-project-title" className="font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.5px]">
                Start blank.
              </h2>
              <div className="flex flex-col gap-5 rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-white p-5">
                <BlankProjectFields
                  name={name}
                  brief={brief}
                  color={color}
                  colors={ACCENT_COLORS}
                  onName={setName}
                  onBrief={setBrief}
                  onColor={setColor}
                />
                {formError ? (
                  <p role="alert" className="text-[13px] text-[#1A1A1A]">
                    {formError}{" "}
                    {formError.includes("Sign in") ? (
                      <a href="/auth/login?next=/home" className="text-[#4B57DB] hover:text-[#3D49C7]">
                        Sign in
                      </a>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center justify-between">
                <BackLink onClick={() => setView("pick")} />
                <button
                  type="button"
                  onClick={() => void handleCreateBlank()}
                  disabled={!name.trim() || creating || (convexReady && currentUser === undefined)}
                  className={PRIMARY_BUTTON}
                >
                  {creating ? "Creating…" : "Create"}
                </button>
              </div>
            </div>
          ) : null}

          {view === "folder" ? (
            <div className="mt-3 flex flex-col gap-5">
              <h2 id="new-project-title" className="font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.5px]">
                Upload a folder.
              </h2>
              <div className="flex flex-col gap-4 rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-white p-5">
                <div className="flex items-center gap-2 text-[13px] text-[#6B6B6B]">
                  <Lock size={16} strokeWidth={1.5} className="shrink-0 text-[#4B57DB]" aria-hidden="true" />
                  <span>
                    Filtered locally before reading. <code className="font-mono text-[12px]">node_modules</code>,{" "}
                    <code className="font-mono text-[12px]">.git</code> and <code className="font-mono text-[12px]">.env</code> secrets
                    are never read.
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="new-project-subfolder" className={LABEL}>
                    Monorepo subfolder (optional)
                  </label>
                  <input
                    id="new-project-subfolder"
                    type="text"
                    data-prevent-modal-enter="true"
                    value={rootPath}
                    onChange={(e) => setRootPath(e.target.value)}
                    placeholder="apps/web"
                    className={cn(INPUT, "font-mono text-[13px]")}
                  />
                </div>
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(e) => void handleFolderFilesChange(e)}
                />
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  disabled={readingFolder}
                  className={cn(
                    "group flex w-full flex-col items-center justify-center gap-2 rounded-[4px] border border-dashed border-[#E5E5E0] px-4 py-7 text-center transition-colors hover:border-[#4B57DB] disabled:opacity-60",
                    FOCUS,
                  )}
                >
                  {readingFolder ? (
                    <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-[#4B57DB]" aria-hidden="true" />
                  ) : (
                    <FolderUp size={16} strokeWidth={1.5} className="text-[#6B6B6B] group-hover:text-[#4B57DB]" aria-hidden="true" />
                  )}
                  <span className="text-[14px] font-medium">{readingFolder ? "Filtering folder…" : "Choose a project folder"}</span>
                  <span className="text-[13px] text-[#6B6B6B]">
                    Up to {REPO_MAX_FILES} config, CSS, layout and component files (max {Math.round(REPO_MAX_FILE_BYTES / 1024)} KiB
                    each)
                  </span>
                </button>
                {folderError ? (
                  <p role="alert" className="text-[13px] text-[#1A1A1A]">
                    {folderError}
                  </p>
                ) : null}
              </div>
              <BackLink onClick={() => setView("pick")} />
            </div>
          ) : null}
        </motion.div>
      </motion.div>
    </>
  );
}
