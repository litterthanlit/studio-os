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
import { useGithubConnect } from "@/components/github/useGithubConnect";
import { RepoPicker } from "@/components/new-project/RepoPicker";
import { RepoSetupProgress } from "@/components/new-project/RepoSetupProgress";
import { useDialogFocus } from "@/components/new-project/useDialogFocus";
import { CAPTURE_WAIT_MS, useRepoSetup } from "@/components/new-project/useRepoSetup";
import { BlankProjectFields } from "@/components/new-project/BlankProjectFields";
import { saveProject, uniqueProjectSlug, type StoredProject } from "@/lib/project-store";
import { normalizeRootPath } from "@/lib/repo/repo-types";
import { REPO_MAX_FILES, REPO_MAX_FILE_BYTES } from "@/lib/repo/repo-file-filter";
import { readFolderSelection } from "@/lib/repo/read-folder-selection";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";

export const ACCENT_COLORS = ["#4B57DB", "#0F172A", "#0D9488", "#D97706", "#DC2626", "#7C3AED", "#2563EB", "#64748B"] as const;

export type AccentColor = (typeof ACCENT_COLORS)[number];
/** "github" is the default: the modal opens on the repo picker. Blank and folder are reached from its footer. */
export type NewProjectSource = "blank" | "github" | "folder";
type View = "pick" | "setup" | "blank" | "folder";
type OpenOptions = { hintRepoKey?: string | null };

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-light focus-visible:ring-offset-1";
const INPUT =
  "w-full rounded-[2px] border border-border bg-surface px-3 py-2.5 text-[14px] text-text-primary outline-none placeholder:text-text-muted focus:border-border-active focus:ring-2 focus:ring-accent-light/40";
const LABEL = "mono-kicker text-text-muted";
const PRIMARY_BUTTON = cn(
  "inline-flex h-9 items-center gap-2 rounded-[4px] bg-accent px-4 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50",
  FOCUS,
);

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
    <button type="button" onClick={onClick} className={cn("self-start rounded-[2px] text-[13px] text-accent hover:text-accent-hover", FOCUS)}>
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
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const [connectOpen, setConnectOpen] = React.useState(false);
  const setup = useRepoSetup({
    convex,
    convexReady,
    currentUser,
    openCanvas: (projectId) => {
      if (!convexReady) onSyncError("Saved locally — cloud sync isn’t configured for this deployment.");
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(projectId)}&welcome=1`);
    },
  });
  // The setup view's phases (Which app?, progress, error) each move focus to the heading.
  const focusKey = view === "setup" ? `setup:${setup.phase}` : view;
  const trapTab = useDialogFocus(modalRef, headingRef, focusKey);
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
  const folderReadGenRef = React.useRef(0);

  React.useEffect(
    () => () => {
      folderReadGenRef.current += 1;
    },
    [],
  );

  React.useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
  }, [view]);

  const github = useGithubConnect(() => setView("pick"));

  // Aborted on close, on Back and when a new setup starts, so a dismissed pick or folder read never creates a project.
  function cancelSetup() {
    setup.cancel();
    folderReadGenRef.current += 1;
    setReadingFolder(false);
    setConnectOpen(false);
  }

  function close() {
    cancelSetup();
    onClose();
  }

  function backToRepos() {
    cancelSetup();
    setView("pick");
  }

  function startSetup(target: Parameters<typeof setup.start>[0]) {
    cancelSetup();
    setView("setup");
    void setup.start(target);
  }

  async function handleFolderFilesChange(event: React.ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    const gen = ++folderReadGenRef.current;
    setReadingFolder(true);
    setFolderError(null);
    const normalizedRoot = normalizeRootPath(rootPath);
    try {
      const payload = await readFolderSelection(fileList, normalizedRoot);
      if (folderReadGenRef.current !== gen) return;
      startSetup({ kind: "folder", payload, rootPath: normalizedRoot });
    } catch (err) {
      if (folderReadGenRef.current !== gen) return;
      setFolderError(err instanceof Error ? err.message : "Could not read selected folder.");
    } finally {
      if (folderReadGenRef.current === gen) setReadingFolder(false);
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
        close();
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
      if (e.key === "Tab") trapTab(e);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, name, brief, color, creating, currentUser, onClose]);

  // Installed repos imply a configured GitHub integration; folders never offer a GitHub action.
  const target = setup.target;
  const githubConfigured = target?.kind === "installed" || (target?.kind === "public" && target.githubConfigured);
  const setupLabel =
    target?.kind === "installed" ? target.repo.fullName : target?.kind === "public" ? target.fullName : target?.payload.folderName ?? "";
  const branch = target?.kind === "installed" ? target.repo.defaultBranch : setup.analysis?.linkedRepo.defaultBranch;
  const setupKicker = [setupLabel, branch, setup.rootPath].filter(Boolean).join(" · ");
  const setupError = setup.error;

  return (
    <>
      <motion.div
        key="new-project-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-40 bg-black/40"
        onClick={close}
      />
      <motion.div
        key="new-project-wrapper"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="fixed inset-0 z-50 flex items-center justify-center px-4"
        onClick={close}
      >
        <motion.div
          ref={modalRef}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ type: "spring", stiffness: 400, damping: 30, duration: 0.25 }}
          className={cn("max-h-[92vh] w-full overflow-y-auto", view === "setup" && setup.phase !== "choose" ? "max-w-[1120px]" : "max-w-[784px]", "surface-overlay rounded-dialog px-8 pb-8 pt-7 text-text-primary")}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-project-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <span className="mono-kicker text-text-muted">New project</span>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className={cn("rounded-[4px] p-1 text-text-muted transition-colors hover:text-text-primary", FOCUS)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {view === "pick" ? (
            <div className="mt-3 flex flex-col gap-7">
              <div className="flex flex-col gap-2.5">
                <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className="outline-none font-serif text-[44px] font-normal leading-[1.05] tracking-[-0.5px]">
                  Start from your repo.
                </h2>
                <p className="text-[15px] leading-normal text-text-muted">
                  Pick it and you’re in. We read your tokens, fonts, pages and components, then open the canvas.
                  Read-only: Studio OS never writes to your repository.
                </p>
              </div>
              <RepoPicker
                hintRepoKey={hintRepoKey}
                onPick={startSetup}
                onStartBlank={() => setView("blank")}
                onUploadFolder={() => setView("folder")}
              />
            </div>
          ) : null}

          {view === "setup" ? (
            <RepoSetupProgress
              heading={
                <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className="outline-none font-serif text-[40px] font-normal leading-[1.05] tracking-[-0.5px]">
                  {setupError ? "That didn’t work." : setup.phase === "choose" ? "Which app?" : `Reading ${setupLabel.split("/").pop()}`}
                </h2>
              }
              kicker={setupKicker}
              phase={setup.phase}
              state={setup.state}
              analysis={setup.analysis}
              stepStartedAt={setup.stepStartedAt}
              captureWaitMs={CAPTURE_WAIT_MS}
              readyProjectId={setup.readyProjectId}
              onOpenCanvas={() => setup.holdCanvas(false)}
              onChooseRoot={setup.chooseRoot}
              connectOpen={connectOpen}
              onToggleConnect={() => {
                setup.holdCanvas(!connectOpen);
                setConnectOpen(!connectOpen);
              }}
              error={setupError}
              onRetry={setupError?.action === "retry" ? setup.retry : null}
              githubAction={
                setupError?.action && setupError.action !== "retry" && githubConfigured
                  ? {
                      label: setupError.action === "connect_github" ? "Connect GitHub" : "Adjust GitHub access",
                      busy: github.connecting,
                      onClick: () => void github.connect(),
                    }
                  : null
              }
              notice={github.notice}
              connectError={github.error}
              back={<BackLink onClick={backToRepos} />}
            />
          ) : null}

          {view === "blank" ? (
            <div className="mt-3 flex flex-col gap-5">
              <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className="outline-none font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.5px]">
                Start blank.
              </h2>
              <div className="flex flex-col gap-5 rounded-[6px] border-[0.5px] border-border-subtle bg-surface p-5">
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
                  <p role="alert" className="text-[13px] text-text-primary">
                    {formError}{" "}
                    {formError.includes("Sign in") ? (
                      <a href="/auth/login?next=/home" className="text-accent hover:text-accent-hover">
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
              <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className="outline-none font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.5px]">
                Upload a folder.
              </h2>
              <div className="flex flex-col gap-4 rounded-[6px] border-[0.5px] border-border-subtle bg-surface p-5">
                <div className="flex items-center gap-2 text-[13px] text-text-muted">
                  <Lock size={16} strokeWidth={1.5} className="shrink-0 text-accent" aria-hidden="true" />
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
                    "group flex w-full flex-col items-center justify-center gap-2 rounded-[4px] border border-dashed border-border px-4 py-7 text-center transition-colors hover:border-accent disabled:opacity-60",
                    FOCUS,
                  )}
                >
                  {readingFolder ? (
                    <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-accent" aria-hidden="true" />
                  ) : (
                    <FolderUp size={16} strokeWidth={1.5} className="text-text-muted group-hover:text-accent" aria-hidden="true" />
                  )}
                  <span className="text-[14px] font-medium">{readingFolder ? "Filtering folder…" : "Choose a project folder"}</span>
                  <span className="text-[13px] text-text-muted">
                    Up to {REPO_MAX_FILES} config, CSS, layout and component files (max {Math.round(REPO_MAX_FILE_BYTES / 1024)} KiB
                    each)
                  </span>
                </button>
                {folderError ? (
                  <p role="alert" className="text-[13px] text-text-primary">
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
