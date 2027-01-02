"use client";

import { SendFeedback } from "@/components/modals/send-feedback";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useAuthToken } from "@convex-dev/auth/react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useConvex, useQuery } from "convex/react";
import { FolderUp, Loader2, Lock } from "lucide-react";
import { CloseIcon as X } from "@/components/ui/icon";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { cn } from "@/lib/utils";
import { useGithubConnect } from "@/components/github/useGithubConnect";
import { LogoMark } from "@/components/navigation/logo-mark";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import type { StudioProjectListItem } from "@/lib/studio-projects";
import { RepoPicker, type RepoPickTarget } from "@/components/new-project/RepoPicker";
import {
  ExistingRepoView,
  collectConnectedRepoKeys,
  createBlankProjectWithUniqueSlug,
  mapConflictToListItem,
  matchProjectsByRepoKey,
} from "@/components/new-project/ExistingRepoView";
import { CanvasTheme, grow, Opening, startWait } from "@/app/cloud/editor/Opening";
import { ownerRequest } from "@/app/cloud/editor/request";
import { RepoSetupProgress } from "@/components/new-project/RepoSetupProgress";
import { useDialogFocus } from "@/components/new-project/useDialogFocus";
import { useBlankProject } from "@/components/new-project/useBlankProject";
import { useRepoLookup } from "@/components/new-project/useRepoLookup";
import { useRepoSetup } from "@/components/new-project/useRepoSetup";
import { BlankProjectFields } from "@/components/new-project/BlankProjectFields";
import { getProjects, LOCAL_PROJECT_SAVE_ERROR, saveProject, trySaveLocalProject, uniqueProjectSlug, type StoredProject } from "@/lib/project-store";
import { normalizeRepoKey, normalizeRootPath } from "@/lib/repo/repo-types";
import { REPO_MAX_FILES, REPO_MAX_FILE_BYTES } from "@/lib/repo/repo-file-filter";
import { readFolderSelection } from "@/lib/repo/read-folder-selection";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";

export const ACCENT_COLORS = ["#4B57DB", "#0F172A", "#0D9488", "#D97706", "#DC2626", "#7C3AED", "#2563EB", "#64748B"] as const;

export type AccentColor = (typeof ACCENT_COLORS)[number];
/** "github" is the default: the modal opens on the repo picker. Blank and folder are reached from its footer. */
export type NewProjectSource = "blank" | "github" | "folder";
type View = "pick" | "lookup" | "existing" | "setup" | "blank" | "folder";
type OpenOptions = { hintRepoKey?: string | null };

const FOCUS = "shell-focus";
const INPUT = "shell-field w-full px-3.5 py-3 text-[14px] outline-none placeholder:text-shell-secondary";
const LABEL = "text-[13px] font-medium text-shell-text";
const TITLE = "outline-none text-[22px] font-medium leading-tight text-shell-text";
const PRIMARY_BUTTON = "shell-button-primary inline-flex h-11 items-center justify-center gap-2 px-5 text-[14px]";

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

/** `editorEnabled` says this site can open the app itself, so an import can end on it. */
export function NewProjectModalProvider({ children, editorEnabled }: { children: React.ReactNode; editorEnabled?: boolean }) {
  const [open, setOpen] = React.useState<{ view: View; hintRepoKey: string | null } | null>(null);
  const [portal, setPortal] = React.useState<HTMLElement | null>(null);
  const [syncError, setSyncError] = React.useState<string | null>(null);

  const openModal = React.useCallback(
    (sourceArg?: NewProjectSource | React.MouseEvent<HTMLElement>, options?: OpenOptions) => {
      const view: View = sourceArg === "blank" ? "blank" : sourceArg === "folder" ? "folder" : "pick";
      setPortal(document.body);
      setOpen({ view, hintRepoKey: options?.hintRepoKey ?? null });
    },
    [],
  );
  const closeModal = React.useCallback(() => setOpen(null), []);

  return (
    <NewProjectModalContext.Provider value={{ openModal, setSyncError }}>
      {children}
      {syncError && <SyncErrorBanner message={syncError} onDismiss={() => setSyncError(null)} />}
      {portal &&
        createPortal(
          <AnimatePresence>
            {open && (
              <NewProjectModalInner
                initialView={open.view}
                hintRepoKey={open.hintRepoKey}
                editorEnabled={editorEnabled}
                onClose={closeModal}
                onSyncError={setSyncError}
              />
            )}
          </AnimatePresence>,
          portal,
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
    <button
      type="button"
      onClick={onClick}
      className={cn("flex min-h-11 items-center self-start rounded-panel px-1 text-[13px] text-shell-secondary hover:text-shell-text", FOCUS)}
    >
      ← Back to repos
    </button>
  );
}

// ─── Modal ────────────────────────────────────────────────────────────────────

type ModalProps = {
  initialView: View;
  hintRepoKey: string | null;
  editorEnabled?: boolean;
  onClose: () => void;
  onSyncError: (msg: string | null) => void;
};

function NewProjectModalInner(props: ModalProps) {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const [ownerId, setOwnerId] = React.useState(currentUser?._id);
  if (!ownerId && currentUser) setOwnerId(currentUser._id);
  // Drop the whole form before paint. Neither an exit animation nor a new
  // picker should retain this account's private choices or in-flight work.
  const changed = ownerId && ownerId !== currentUser?._id;
  const { onClose } = props;
  React.useLayoutEffect(() => { if (changed) onClose(); }, [changed, onClose]);
  if (changed) return null;
  return <ProjectForm {...props} convexReady={convexReady} currentUser={currentUser} />;
}

function ProjectForm({
  initialView, hintRepoKey, editorEnabled, onClose, onSyncError, convexReady, currentUser,
}: ModalProps & { convexReady: boolean; currentUser: { _id: Id<"users"> } | null | undefined }) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const convex = useConvex();

  const [rawView, setView] = React.useState<View>(initialView);
  const { projects, loading: projectsLoading } = useStudioProjects(true);
  const [repeated, setRepeated] = React.useState<RepoPickTarget | null>(null);
  const [existingMatches, setExistingMatches] = React.useState<StudioProjectListItem[]>([]);
  const [dismissedHint, setDismissedHint] = React.useState(false);

  const connectedRepoKeys = React.useMemo(() => collectConnectedRepoKeys(projects), [projects]);

  const hintMatches = React.useMemo(() => {
    if (dismissedHint || !hintRepoKey || rawView !== "pick" || projectsLoading) return [];
    return matchProjectsByRepoKey(projects, normalizeRepoKey(hintRepoKey));
  }, [dismissedHint, hintRepoKey, projects, projectsLoading, rawView]);

  const lookup = useRepoLookup({
    convex, ownerId: currentUser?._id, projects, loading: projectsLoading,
    onResult: (pick, matches) => {
      if (!matches.length) return startSetup(pick);
      setRepeated(pick);
      setExistingMatches(matches);
      setView("existing");
    },
    onOpen: (slug) => {
      close();
      router.push(`/canvas?project=${encodeURIComponent(slug)}`);
    },
  });
  const view: View = lookup.active ? "lookup" : rawView === "pick" && hintMatches.length > 0 ? "existing" : rawView;
  const displayedMatches = rawView === "existing" ? existingMatches : hintMatches;

  const modalRef = React.useRef<HTMLDivElement>(null);
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const token = useAuthToken();
  const setup = useRepoSetup({
    convex,
    convexReady,
    currentUser,
    activeProjects: lookup.activeProjects,
    ask: editorEnabled && convexReady ? (request, signal) => ownerRequest(request, token, signal) : undefined,
    openCanvas: (projectId) => {
      if (!convexReady) onSyncError("Saved locally — cloud sync isn’t configured for this deployment.");
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(projectId)}&welcome=1`);
    },
    // What stands here stays until the canvas is there to go on with it.
    openEditor: (projectId, query) => React.startTransition(() => {
      onClose();
      router.push("/canvas?" + new URLSearchParams({ project: projectId, edit: query }));
    }),
    onRepoAlreadyExists: (existing, target) => {
      setRepeated(target.kind === "folder" ? null : target);
      setExistingMatches([mapConflictToListItem(existing)]);
      setView("existing");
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
  const blank = useBlankProject(currentUser?._id, lookup.activeProjects);
  const { creating, formError, setFormError } = blank;

  // Folder upload
  const [rootPath, setRootPath] = React.useState("");
  const [readingFolder, setReadingFolder] = React.useState(false);
  const [folderError, setFolderError] = React.useState<string | null>(null);
  const folderReadGenRef = React.useRef(0);

  React.useLayoutEffect(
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
    lookup.cancel();
    blank.cancel();
  }

  function close() {
    cancelSetup();
    onClose();
  }

  function backToRepos() {
    cancelSetup();
    setDismissedHint(true);
    setRepeated(null);
    setExistingMatches([]);
    setView("pick");
  }

  function startSetup(target: Parameters<typeof setup.start>[0], opts?: { allowDuplicateRepo?: boolean }) {
    cancelSetup();
    setView("setup");
    void setup.start(target, undefined, opts);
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
    if (blank.action) return blank.action.run();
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

    const takenSlugs = new Set<string>([
      ...getProjects().map((p) => p.id),
      ...projects.map((p) => p.id),
    ]);
    const baseSlug = uniqueProjectSlug(name);
    const trimmedName = name.trim();
    const trimmedBrief = brief.trim();
    const createdAt = new Date().toISOString();

    if (!convexReady) {
      const id = uniqueProjectSlug(name, takenSlugs);
      const project: StoredProject = { id, name: trimmedName, brief: trimmedBrief, color, createdAt };
      if (!trySaveLocalProject(project)) {
        setFormError(LOCAL_PROJECT_SAVE_ERROR);
        return;
      }
      onSyncError("Saved locally — cloud sync isn’t configured for this deployment.");
      onClose();
      router.push(`/canvas?project=${encodeURIComponent(id)}`);
      return;
    }

    await blank.create(async (upsertProject) => {
      const { slug, convexProjectId } = await createBlankProjectWithUniqueSlug({
        baseSlug,
        takenSlugs,
        name: trimmedName,
        brief: trimmedBrief || undefined,
        color,
        upsert: (args) => upsertProject(args),
      });
      return {
        slug, convexProjectId,
        open: (current) => {
          saveProject({ id: slug, name: current?.name ?? trimmedName, brief: current ? current.brief ?? "" : trimmedBrief,
            color: current?.color ?? color, createdAt, convexProjectId });
          window.dispatchEvent(new Event("projects-updated"));
          onClose();
          router.push(`/canvas?project=${encodeURIComponent(slug)}`);
        },
      };
    });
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
  }, [view, name, brief, color, creating, blank.action, currentUser, onClose]);

  // Installed repos imply a configured GitHub integration; folders never offer a GitHub action.
  const target = setup.target;
  const githubConfigured = target?.kind === "installed" || (target?.kind === "public" && target.githubConfigured);
  const setupLabel =
    target?.kind === "installed" ? target.repo.fullName : target?.kind === "public" ? target.fullName : target?.payload.folderName ?? "";
  const selectedRoot = setup.rootPath ?? setup.analysis?.linkedRepo.rootPath ?? (target?.kind === "folder" ? target.rootPath : undefined);
  const fix = setup.error?.action !== "retry" && githubConfigured ? setup.error?.action : null;

  // A click on the page behind the card closes the dialog; a click inside it never does.
  const closeOnBackdrop = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };

  return (
    <motion.div
      key="new-project-wrapper"
      ref={modalRef}
      data-surface="shell"
      initial={reduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.2, ease: "easeOut" }}
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-shell-page text-shell-text"
      role="dialog"
      aria-modal="true"
      aria-labelledby={setup.entering ? undefined : "new-project-title"}
      aria-label={setup.entering ? "Opening your app" : undefined}
      onClick={closeOnBackdrop}
    >
      {setup.entering ? <CanvasTheme><Opening query={setup.entering} /></CanvasTheme> : <><header className="flex h-14 shrink-0 items-center justify-between px-4 sm:h-16 sm:px-8" onClick={closeOnBackdrop}>
        <span className="flex items-center gap-2.5">
          <LogoMark size={26} />
          <span className="text-[14px] font-medium">Studio OS</span>
        </span>
        <div className="flex items-center gap-2">
          <SendFeedback screen="import" compact="phone" />
          <button
            type="button"
            onClick={close}
            className={cn("flex h-11 items-center rounded-panel bg-shell-input px-4 text-[13px] text-shell-text transition-opacity hover:opacity-80 sm:h-9", FOCUS)}
          >
            Exit
          </button>
        </div>
      </header>

      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-4 pt-2 pb-10 sm:pb-16" onClick={closeOnBackdrop}>
        <div className={cn("w-full", view === "setup" && setup.phase !== "choose" || "max-w-[520px] rounded-sheet bg-shell-surface p-6 shadow-shell-panel sm:p-10")}>
          {view === "pick" || view === "lookup" ? (
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-1.5">
                <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className={TITLE}>
                  Start a project
                </h2>
                {view === "pick" && <p className="text-[14px] text-shell-secondary">Choose a repository to explore in Studio.</p>}
              </div>
              {view === "lookup" ? (
                <>
                  {lookup.retry ? (
                    <>
                      <p role="alert">Studio couldn’t check your projects. Check your connection and try again.</p>
                      <button type="button" className={cn(PRIMARY_BUTTON, FOCUS)} onClick={lookup.retry}>Try again</button>
                    </>
                  ) : <p role="status">Checking for existing projects…</p>}
                  <BackLink onClick={backToRepos} />
                </>
              ) : (
                <RepoPicker
                  hintRepoKey={hintRepoKey}
                  connectedRepoKeys={connectedRepoKeys}
                  onPick={lookup.pick}
                  onStartBlank={() => setView("blank")}
                  onUploadFolder={() => setView("folder")}
                />
              )}
            </div>
          ) : null}

          {view === "existing" && displayedMatches.length > 0 && (
            <ExistingRepoView
              heading={
                <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className={TITLE}>
                  This repo is already connected
                </h2>
              }
              primaryButtonClassName={PRIMARY_BUTTON}
              focusClassName={FOCUS}
              matches={displayedMatches}
              canImportNew={Boolean(repeated)}
              opening={lookup.opening}
              onOpenProject={lookup.open}
              onImportNew={() => {
                if (repeated) startSetup(repeated, { allowDuplicateRepo: true });
              }}
              onBack={backToRepos}
            />
          )}

          {view === "setup" ? (
            <RepoSetupProgress
              setup={setup}
              label={setupLabel}
              root={selectedRoot}
              headingRef={headingRef}
              github={{
                action: fix ? {
                  label: fix === "connect_github" ? "Connect GitHub" : "Adjust GitHub access",
                  busy: github.connecting,
                  onClick: () => void github.connect(),
                } : null,
                notice: github.notice,
                error: github.error,
              }}
              back={backToRepos}
              onOpen={(editor, picture, alone) => {
                if (!editor || setup.opens?.is === "parts") return void setup.openReadyProject(editor);
                startWait(picture, alone);
                grow(() => void setup.openReadyProject(true));
              }}
            />
          ) : null}

          {view === "blank" ? (
            <div className="flex flex-col gap-6">
              <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className={TITLE}>
                Start blank
              </h2>
              <div className="flex flex-col gap-5">
                <fieldset disabled={blank.locked} aria-label="Project details" className="flex min-w-0 flex-col gap-5 border-0 p-0">
                  <BlankProjectFields
                    name={name}
                    brief={brief}
                    color={color}
                    colors={ACCENT_COLORS}
                    onName={setName}
                    onBrief={setBrief}
                    onColor={setColor}
                  />
                </fieldset>
                {blank.action && <p role="status" className="text-[13px] text-shell-text">{blank.action.message}</p>}
                {formError ? (
                  <p role="alert" className="text-[13px] text-text-primary">
                    {formError}{" "}
                    {formError.includes("Sign in") ? (
                      <a href="/auth/login?next=/home" className="text-accent-text hover:underline">
                        Sign in
                      </a>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center justify-between">
                <BackLink onClick={backToRepos} />
                <button
                  type="button"
                  onClick={() => void handleCreateBlank()}
                  disabled={!name.trim() || creating || (convexReady && currentUser === undefined)}
                  className={PRIMARY_BUTTON}
                >
                  {blank.label}
                </button>
              </div>
            </div>
          ) : null}

          {view === "folder" ? (
            <div className="flex flex-col gap-6">
              <h2 id="new-project-title" ref={headingRef} tabIndex={-1} className={TITLE}>
                Upload a folder
              </h2>
              <div className="flex flex-col gap-4">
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
                    "group flex w-full flex-col items-center justify-center gap-2 rounded-card border border-dashed border-shell-disabled px-4 py-7 text-center transition-colors hover:border-accent disabled:opacity-60",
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
              <BackLink onClick={backToRepos} />
            </div>
          ) : null}
        </div>
        {view === "pick" ? (
          <p className="text-center text-[13px] text-shell-secondary">Read-only access. Studio OS never writes to your repo.</p>
        ) : null}
      </div></>}
    </motion.div>
  );
}
