"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  IconPlus,
  IconSearch,
} from "@/app/canvas-v1/components/EditorIcons";
import { CanvasTheme, grow, introduce, Opening, Picture, startWait } from "@/app/cloud/editor/Opening";
import { appPath, pageQuery, plain } from "@/app/cloud/editor/visit";
import { appIdentity } from "@/components/new-project/ProjectWave";
import { buildCanvasPreviewRects, CanvasFace, fromSummaryRects, type PreviewCanvasRect } from "./CanvasFace";
import { action, aside, pictured, ProjectCard, spread } from "./ProjectCard";
import { ProjectPlay } from "./ProjectPlay";
import { useNewProjectModal } from "@/components/new-project-modal";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { describeProjectAge, type StudioProjectListItem } from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { dismissFailedDeletion, removeCloudProject, type DeletionTarget } from "@/hooks/use-project-deletions";
import { projectAnchor } from "@/lib/editor/cloud/link";
import { pageTitle } from "@/lib/editor/cloud/pages";
import {
  PROJECT_REFERENCES_UPDATED_EVENT,
  PROJECT_STATE_UPDATED_EVENT,
  deleteProject,
  getProjectById,
  getProjectState,
  listProjectReferences,
  LOCAL_PROJECT_SAVE_ERROR,
  openedPage,
  type OpenedPage,
} from "@/lib/project-store";
import {
  STARTER_CANVAS_PROJECT_ID,
  persistStarterCanvas,
} from "@/lib/canvas/starter-canvas";
import {
  loadUnifiedCanvas,
  type CanvasItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { picturesOn } from "@/lib/repo/page-pictures";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

type ProjectCardMeta = {
  coverImage: string | null;
  refCount: number;
  screenCount: number;
  frameCount: number;
  codeCount: number;
  palette: string[];
  previewRects: PreviewCanvasRect[];
  /** The pages of its app that have a picture, by their address. */
  pictures: Map<string, string>;
  opened?: OpenedPage;
};

const requestedPreviewBackfills = new Set<string>();

function capturedScreens(items: CanvasItem[]) {
  return items.filter((item): item is ReferenceItem => item.kind === "reference" && isCapturedPageReference(item));
}

function screenCover(screens: ReferenceItem[]) {
  return screens.find((screen) => screen.title === "/" && screen.imageUrl)?.imageUrl
    ?? screens.find((screen) => screen.imageUrl)?.imageUrl;
}

/**
 * Triggers a one-time server-side preview backfill when a legacy Convex project without
 * `project.preview` scrolls into view. Never downloads `canvasDocuments` to the browser.
 */
function LegacyPreviewBackfill({
  projectId,
  onBackfill,
}: {
  projectId: string;
  onBackfill: (projectId: string) => void;
}) {
  const sentinelRef = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (requestedPreviewBackfills.has(projectId)) return;
    const el = sentinelRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      requestedPreviewBackfills.add(projectId);
      onBackfill(projectId);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      if (requestedPreviewBackfills.has(projectId)) return;
      requestedPreviewBackfills.add(projectId);
      onBackfill(projectId);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onBackfill, projectId]);
  return <span ref={sentinelRef} aria-hidden="true" className="pointer-events-none absolute inset-0" />;
}

type HomeOptions = { cloudEnabled?: boolean; editorEnabled?: boolean };

export function HomeClient(props: HomeOptions) {
  return isConvexConfigured() ? <AccountHome {...props} /> : <Projects {...props} />;
}

function AccountHome(props: HomeOptions) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  return <Projects {...props} account={isLoading ? "checking" : isAuthenticated} />;
}

function SlowProjects() {
  const [delayed, setDelayed] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!delayed) return null;
  return (
    <div role="status" className="col-span-full text-[14px] text-shell-text">
      <p>Studio is still waiting for your projects. Check your connection or try again.</p>
      <button type="button" className="shell-button-primary mt-3 min-h-11 px-4" onClick={() => window.location.reload()}>
        Retry loading projects
      </button>
    </div>
  );
}

function Projects({ cloudEnabled = false, editorEnabled = false, account }: HomeOptions & { account?: boolean | "checking" }) {
  const router = useRouter();
  const { openModal, setSyncError } = useNewProjectModal();
  const { projects, signedIn, loading, ownerId: currentOwner, deletions } = useStudioProjects();
  // The account query can report signed out briefly while restoring a saved login.
  const waiting = (loading && projects.length === 0) || (account !== undefined && account !== signedIn);
  const convexReady = isConvexConfigured();
  const deleteProjectMutation = useMutation(api.projects.deleteProject);
  const ensurePreviewMutation = useMutation(api.projects.ensureProjectPreview);

  const [search, setSearch] = React.useState<{ owner?: string; text: string }>();
  const searchQuery = !waiting && search?.owner === currentOwner ? search?.text ?? "" : "";
  const setSearchQuery = (text: string) => setSearch({ owner: currentOwner, text });
  const [metaTick, setMetaTick] = React.useState(0);
  const [projectPendingDelete, setProjectPendingDelete] = React.useState<DeletionTarget | null>(null);
  const [deleteProblem, setDeleteProblem] = React.useState<string | null>(null);
  const changedAccount = projectPendingDelete && (projectPendingDelete.ownerId !== currentOwner ||
    (account !== undefined && account !== signedIn));
  const stage = deletions.find(request => request.project.convexProjectId === projectPendingDelete?.convexProjectId)?.stage;
  const deleting = stage === "waiting";
  const cloudRemoved = stage === "cleanup";
  const projectHeading = React.useRef<HTMLHeadingElement>(null);
  const deleteDialog = React.useRef<HTMLDialogElement>(null);
  const cancelDelete = React.useRef<HTMLButtonElement>(null);
  const confirmDelete = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    const dialog = deleteDialog.current;
    if (!projectPendingDelete || !dialog) return;
    dialog.showModal();
    return () => {
      dialog.close();
      // The card that opened the dialog can disappear after confirmation.
      if (document.activeElement === document.body) projectHeading.current?.focus({ preventScroll: true });
    };
  }, [projectPendingDelete]);
  React.useLayoutEffect(() => {
    if (deleting || changedAccount) cancelDelete.current?.focus();
  }, [deleting, changedAccount]);
  const deleteError = changedAccount ? "Sign in with the account that owns the project to check its status." :
    deleteProblem ?? (cloudRemoved
    ? "Studio couldn’t clear all browser copies. Close the project’s other tabs, allow site data and try again."
    : stage === "failed" ? "Studio couldn’t confirm deletion. Check your connection and account, then try again." : null);
  const handledGithubParamRef = React.useRef(false);

  const handleBackfillPreview = React.useCallback(
    (projectId: string) => {
      void ensurePreviewMutation({ projectId: projectId as Id<"projects"> }).catch(() => {
        // Keep fallback UI if a legacy project cannot be backfilled right now.
      });
    },
    [ensurePreviewMutation],
  );

  React.useEffect(() => {
    if (handledGithubParamRef.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    // IDE and agent deep links pass the git remote as ?repo= so the picker can flag it.
    const hintRepoKey = params.get("repo");
    if (params.get("github") === "connected" || hintRepoKey) {
      handledGithubParamRef.current = true;
      openModal("github", { hintRepoKey });
      router.replace("/home");
    }
  }, [openModal, router]);

  React.useEffect(() => {
    function bumpMeta() {
      setMetaTick((v) => v + 1);
    }
    bumpMeta();
    window.addEventListener(PROJECT_STATE_UPDATED_EVENT, bumpMeta);
    window.addEventListener(PROJECT_REFERENCES_UPDATED_EVENT, bumpMeta);
    window.addEventListener("storage", bumpMeta);
    return () => {
      window.removeEventListener(PROJECT_STATE_UPDATED_EVENT, bumpMeta);
      window.removeEventListener(PROJECT_REFERENCES_UPDATED_EVENT, bumpMeta);
      window.removeEventListener("storage", bumpMeta);
    };
  }, []);

  const projectMetaById = React.useMemo(() => {
    const map = new Map<string, ProjectCardMeta>();
    if (metaTick === 0) return map;
    for (const project of projects) {
      const remotePreview = project.preview;
      const localMatchesOwner =
        project.source !== "convex" ||
        getProjectById(project.id)?.convexProjectId === project.convexProjectId;

      let localCoverImage: string | null = null;
      let localPalette: string[] = [];
      let storedRefCount = 0;
      let items: CanvasItem[] = [];

      if (localMatchesOwner) {
        try {
          const state = getProjectState(project.id);
          localCoverImage = state.coverImage ?? null;
          localPalette = Array.isArray(state.palette) ? state.palette.filter(Boolean) : [];
        } catch {
          localCoverImage = null;
          localPalette = [];
        }
        try {
          storedRefCount = listProjectReferences(project.id).length;
        } catch {
          storedRefCount = 0;
        }
        try {
          items = loadUnifiedCanvas(project.id).items;
          if (items.length === 0 && project.convexProjectId && project.convexProjectId !== project.id) {
            items = loadUnifiedCanvas(project.convexProjectId).items;
          }
        } catch {
          items = [];
        }
      } else if (project.convexProjectId && project.convexProjectId !== project.id) {
        try {
          items = loadUnifiedCanvas(project.convexProjectId).items;
        } catch {
          items = [];
        }
      }

      const screens = capturedScreens(items);
      const routes = new Set(screens.map((screen) => screen.title));
      localCoverImage ??= screenCover(screens) ?? null;
      const localScreenCount = screens.length + items.filter((item) =>
        item.kind === "artboard" && (!item.captureSourceRoute || !routes.has(item.captureSourceRoute)),
      ).length;
      const localFrameCount = items.filter((item) => item.kind === "frame").length;
      const localCodeCount = items.filter((item) => item.kind === "code").length;
      const localCanvasRefCount = items.filter((item) => item.kind === "reference").length - screens.length;
      const localRects = buildCanvasPreviewRects(items);
      // This browser's own copy can be older. Where a page has two pictures, the canvas shows the first one above.
      const pictures = new Map([...picturesOn(items).reverse(), ...remotePreview?.pages?.map(it => [it.route, it.image] as const) ?? []]);
      const opened = project.convexProjectId ? openedPage(project.convexProjectId) : undefined;

      if (remotePreview) {
        const remoteRects = fromSummaryRects(remotePreview.rects);
        map.set(project.id, {
          pictures,
          opened,
          coverImage: remotePreview.coverImageUrl ?? localCoverImage,
          refCount: remotePreview.refCount,
          screenCount: remotePreview.screenCount,
          frameCount: remotePreview.frameCount,
          codeCount: remotePreview.codeCount ?? 0,
          palette: remotePreview.palette?.length ? remotePreview.palette : localPalette,
          previewRects: remoteRects.length > 0 ? remoteRects : localRects,
        });
        continue;
      }

      map.set(project.id, {
        pictures,
        opened,
        coverImage: localCoverImage,
        refCount: Math.max(storedRefCount, localCanvasRefCount),
        screenCount: localScreenCount,
        frameCount: localFrameCount,
        codeCount: localCodeCount,
        palette: localPalette,
        previewRects: localRects,
      });
    }
    return map;
  }, [projects, metaTick]);

  /** The app that a card can open, by the ID the editor knows it by. */
  const appOf = (project: StudioProjectListItem) =>
    editorEnabled && signedIn && project.source === "convex" && project.cloudEligible ? project.convexProjectId : undefined;
  const { work } = useQueries(React.useMemo((): RequestForQueries =>
    editorEnabled && signedIn ? { work: { query: api.editorDesigns.lastWork, args: {} } } : {}, [editorEnabled, signedIn])) as
    { work?: FunctionReturnType<typeof api.editorDesigns.lastWork> | Error };
  /** Where they were last, in this browser or another one. */
  const cards = React.useMemo(() => projects.map(project => {
    // Without an answer, this browser still knows its own part.
    const theirs = Array.isArray(work) ? work.find(it => it.projectId === project.convexProjectId) : undefined;
    const opened = projectMetaById.get(project.id)?.opened;
    const page = opened && theirs?.page && opened.at < theirs.page.at ? theirs.page : opened ?? theirs?.page;
    const at = Math.max(Date.parse(project.createdAt) || 0, page?.at ?? 0, theirs?.editedAt ?? 0);
    return { project, page, editedAt: theirs?.editedAt, at };
  }).sort((a, b) => b.at - a.at), [projects, projectMetaById, work]);
  const trimmedQuery = searchQuery.trim().toLowerCase();
  const found = cards.filter(({ project }) => !trimmedQuery ||
    [project.name, project.id, project.linkedRepo?.fullName].some(it => it?.toLowerCase().includes(trimmedQuery)));
  const first = !trimmedQuery && cards[0] && appOf(cards[0].project) ? cards[0] : undefined;

  const list = React.useRef<HTMLUListElement>(null);
  const [entering, enter] = React.useState<string>();
  /** The card grows into the window that the page opens in, and stays there until the canvas can go on with it. */
  async function openApp(event: React.MouseEvent, project: StudioProjectListItem, query: string, picture: HTMLElement, image?: string) {
    if (!plain(event)) return;
    event.preventDefault();
    const { pictures } = projectMetaById.get(project.id)!, others = [...pictures.values()].filter(it => it !== image);
    introduce({ id: project.convexProjectId!, name: project.name, path: appIdentity(project.linkedRepo) });
    startWait(image, !others.length && (!!pictures.size || (project.preview?.screenCount ?? 0) < 2));
    await grow(() => enter(query), picture);
    React.startTransition(() => router.push(appPath(project.id, query)));
  }

  function openStarterCanvas() {
    if (!persistStarterCanvas()) {
      setSyncError(LOCAL_PROJECT_SAVE_ERROR);
      return;
    }
    router.push(`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`);
  }

  async function handleConfirmDelete() {
    if (!projectPendingDelete || deleting || changedAccount) return;
    setDeleteProblem(null);
    const { ownerId, convexProjectId, id } = projectPendingDelete;
    if (projectPendingDelete.convexProjectId && convexReady && signedIn) {
      const ownsProject = projects.some(p => p.ownerId === ownerId && p.convexProjectId === convexProjectId);
      if (!ownerId || ownerId !== currentOwner || (!cloudRemoved && !ownsProject)) {
        setDeleteProblem("Sign in with the account that owns this project and try again.");
        return;
      }
      const done = await removeCloudProject(projectPendingDelete, () =>
        deleteProjectMutation({ projectId: convexProjectId as Id<"projects"> }));
      if (done) setProjectPendingDelete(current => current?.convexProjectId === convexProjectId ? null : current);
      return;
    }
    if (convexProjectId) {
      setDeleteProblem("Sign in with the account that owns this project and try again.");
      return;
    }
    try {
      if (loading || signedIn || !deleteProject(id, { local: projectPendingDelete })) {
        setDeleteProblem("Studio couldn’t remove the browser copy. It may have changed. Close this window and check your projects.");
        return;
      }
      setProjectPendingDelete(null);
    } catch {
      setDeleteProblem("Studio couldn’t clear this browser copy. Allow site data and try again.");
    }
  }

  function closeDelete() {
    setDeleteProblem(null);
    setProjectPendingDelete(null);
  }

  const countLine = trimmedQuery
    ? `${found.length} of ${projects.length} ${projects.length === 1 ? "project" : "projects"}.`
    : first ? "Pick up where you left off." : projects.length > 0
      ? `${projects.length} ${projects.length === 1 ? "project" : "projects"}.` : "";

  return (
    <>
      {entering && <div className="fixed inset-0 z-50"><CanvasTheme><Opening query={entering} /></CanvasTheme></div>}
      <div className="relative z-10 mx-auto max-w-[1120px] pb-16 pt-4 sm:pt-8" inert={!!entering}>
        {/* ── Header ── */}
        <div className="mb-8 flex flex-col gap-4 sm:mb-10 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 ref={projectHeading} tabIndex={-1} className="text-[22px] font-medium leading-tight text-shell-text sm:text-[24px]">Projects</h1>
            <p className="mt-1 text-[14px] text-shell-secondary empty:hidden" aria-live="polite">
              {waiting ? "Loading projects…" : countLine}
            </p>
          </div>

          {!waiting && projects.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {projects.length > 3 && <label className="shell-field flex h-11 min-w-0 flex-1 items-center gap-2 px-3 sm:h-10 sm:w-[220px] sm:flex-none">
                <IconSearch size={14} strokeWidth={1.3} className="shrink-0 text-shell-secondary" />
                <span className="sr-only">Search projects</span>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      list.current?.querySelector<HTMLElement>("[data-open]")?.click();
                    }
                  }}
                  placeholder="Search projects"
                  className="min-w-0 flex-1 bg-transparent text-[14px] text-shell-text outline-none placeholder:text-shell-secondary"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-shell-secondary transition-colors duration-(--duration-fast) hover:text-shell-text shell-focus"
                  >
                    <X size={13} strokeWidth={1.5} />
                  </button>
                ) : null}
              </label>}
              <button
                type="button"
                onClick={openStarterCanvas}
                className="flex h-11 items-center rounded-panel px-3 text-[14px] text-shell-secondary transition-colors duration-(--duration-fast) hover:bg-shell-hover hover:text-shell-text shell-focus sm:h-10"
              >
                Starter canvas
              </button>
              <button
                type="button"
                onClick={() => openModal("github")}
                className={cn("flex h-11 items-center gap-1.5 px-4 text-[14px] sm:h-10", first ? "shell-focus rounded-panel bg-shell-input font-medium text-shell-text" : "shell-button-primary")}
              >
                <IconPlus size={14} strokeWidth={1.4} />
                New project
              </button>
            </div>
          ) : null}
        </div>

        {!waiting && deletions.map(({ project, stage }) => {
          const projectId = project.convexProjectId;
          if (!projectId || projectId === projectPendingDelete?.convexProjectId) return null;
          return (
            <div key={projectId} role={stage === "waiting" ? "status" : "alert"}
              className="mb-4 flex flex-wrap items-center gap-3 text-[14px] text-shell-text">
              {stage === "waiting"
                ? <p>Waiting for Studio to confirm deletion of “{project.name}”. Check your connection.</p>
                : stage === "cleanup" ? <>
                  <p>“{project.name}” was deleted. This browser still has a copy.</p>
                  <button type="button" className="shell-focus min-h-11 underline" onClick={() => {
                    setDeleteProblem(null);
                    setProjectPendingDelete(project);
                  }}>Clear browser copies</button>
                </> : <>
                  <p>Studio couldn’t confirm deletion of “{project.name}”. Check your connection and try again.</p>
                  <button type="button" className="shell-focus min-h-11 underline"
                    onClick={() => dismissFailedDeletion(projectId)}>Dismiss</button>
                </>}
            </div>
          );
        })}
        {/* ── Workspace Content ── */}
        {waiting ? (
          <>
            <SlowProjects />
            <div className={cn(spread, "motion-safe:animate-pulse")}>
              <div className={pictured} />
              <div className="pb-14">
                <div className="h-5 w-40 rounded-[4px] bg-shell-hover" />
                <div className="mt-3 h-3.5 w-28 rounded-[4px] bg-shell-hover" />
                <div className="mt-8 h-12 w-40 rounded-panel bg-shell-hover" />
              </div>
            </div>
          </>
        ) : projects.length === 0 ? (
          <div className={cn(spread, "group/card relative")}>
            <div className={cn(pictured, "grid place-items-center")}><Picture identity="studio" /></div>
            <div>
              <h2 className="text-[20px] font-medium leading-7 text-shell-text">Bring in your React app.</h2>
              <p className="mt-2 text-[14px] leading-relaxed text-shell-secondary">
                {convexReady && !signedIn
                  ? "Sign in to connect your GitHub repository and save projects across devices."
                  : editorEnabled
                    ? "Choose your own Next.js or Vite app on GitHub. Studio opens it here, ready to click and change. You decide when it can run."
                    : "Connect a GitHub repository to see your app’s pages on the canvas. Live editing is unavailable here."}
              </p>
              <button type="button" data-open onClick={() => openModal("github")} className={cn(action, "gap-2.5")}>
                <GitHubMark /> Start from a repo
              </button>
              <div className="-ml-2 mt-2 flex flex-wrap">
                {convexReady && !signedIn && <a href="/auth/login?next=/home" className={aside}>Sign in</a>}
                <button type="button" onClick={openStarterCanvas} className={aside}>Open starter canvas</button>
                <a className={aside} href="/project-data" target="_blank" rel="noopener noreferrer">What Studio reads, runs and stores</a>
              </div>
              <p className="text-[13px] leading-5 text-shell-secondary">The starter canvas is a sample project to try without GitHub. Signing out clears it from this browser.</p>
            </div>
          </div>
        ) : found.length === 0 ? (
          <div className="rounded-card bg-shell-surface px-5 py-10 text-center shadow-shell-panel">
            <p className="text-[14px] text-shell-secondary">
              No projects match &ldquo;{searchQuery}&rdquo;.
            </p>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="mt-2 rounded-[4px] px-1 text-[13px] text-accent-text transition-opacity duration-(--duration-fast) hover:opacity-75 shell-focus"
            >
              Clear search
            </button>
          </div>
        ) : (
          <ul ref={list} className="grid grid-cols-1 gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3" aria-label="Projects">
            {found.map(card => {
              const { project, page, editedAt } = card;
              const canvas = `/canvas?project=${encodeURIComponent(project.id)}`;
              const meta = projectMetaById.get(project.id);
              const refCount = meta?.refCount ?? 0;
              const screenCount = meta?.screenCount ?? 0;
              const frameCount = meta?.frameCount ?? 0;
              const codeCount = meta?.codeCount ?? 0;
              const needsLegacyBackfill =
                signedIn &&
                project.source === "convex" &&
                Boolean(project.convexProjectId) &&
                project.preview === undefined;
              const metaParts = [
                `Created ${describeProjectAge(project.createdAt)}`,
                ...(screenCount > 0
                  ? [`${screenCount} ${screenCount === 1 ? "page" : "pages"}`]
                  : frameCount > 0
                    ? [`${frameCount} ${frameCount === 1 ? "frame" : "frames"}`]
                    : codeCount > 0
                      ? [`${codeCount} ${codeCount === 1 ? "prototype" : "prototypes"}`]
                      : []),
                ...(refCount > 0 ? [`${refCount} ${refCount === 1 ? "reference" : "references"}`] : []),
                ...(!project.convexProjectId && convexReady && signedIn ? ["Local"] : []),
              ];
              const app = appOf(project), route = page?.route ?? "/", title = route === "/" ? undefined : pageTitle(route);
              const query = app && pageQuery(app, project.id, route), image = meta?.pictures.get(route);
              const shown = (app && image) ?? meta?.coverImage ?? undefined;
              const since = (at: number) => describeProjectAge(new Date(at).toISOString());
              const done = editedAt ? `Edited ${since(editedAt)}, not in your code${shown ? " or this picture" : ""} yet`
                : page ? `Opened ${since(page.at)}` : `Added ${describeProjectAge(project.createdAt)}`;

              return (
                <ProjectCard
                  key={project.convexProjectId ?? project.id}
                  name={project.name}
                  repo={project.linkedRepo?.fullName}
                  about={app ? [title, done].filter(Boolean).join(" · ") : metaParts.join(" · ")}
                  image={shown}
                  face={<>
                    {app ? <Picture identity={appIdentity(project.linkedRepo)} />
                      : <CanvasFace name={project.name} color={project.color} palette={meta?.palette ?? []} rects={meta?.previewRects ?? []} />}
                    {needsLegacyBackfill && project.convexProjectId ? (
                      <LegacyPreviewBackfill
                        projectId={project.convexProjectId}
                        onBackfill={handleBackfillPreview}
                      />
                    ) : null}
                  </>}
                  href={query ? appPath(project.id, query) : canvas}
                  page={title}
                  anchor={app && projectAnchor(app)}
                  first={card === first}
                  onOpen={query ? (event, picture) => void openApp(event, project, query, picture, image) : undefined}
                  onDelete={() => {
                    setDeleteProblem(null);
                    setProjectPendingDelete(project);
                  }}
                  links={<>
                    {app && <Link href={canvas} aria-label={`Canvas, ${project.name}`} className={aside}>Canvas</Link>}
                    {cloudEnabled && signedIn && project.source === "convex" && (project.cloudEligible || project.linkedRepo?.source === "github") && project.convexProjectId && (
                      <ProjectPlay projectId={project.convexProjectId} name={project.name} quiet={!!app}
                        version={project.cloudEligible ? project.linkedRepo?.lastSyncedRef : undefined} />
                    )}
                  </>}
                />
              );
            })}
          </ul>
        )}
      </div>

      {/* ── Delete Confirmation Dialog ── */}
      <dialog
        ref={deleteDialog}
        aria-labelledby="delete-title"
        aria-describedby="delete-about"
        className="m-auto max-h-[90dvh] w-[calc(100%-32px)] max-w-[520px] rounded-dialog bg-transparent p-0 backdrop:bg-black/40"
        onCancel={event => { event.preventDefault(); closeDelete(); }}
        onClick={event => { if (event.target === event.currentTarget) closeDelete(); }}
        onKeyDown={event => {
          if (event.key !== "Tab") return;
          event.preventDefault();
          const next = event.target === cancelDelete.current ? confirmDelete.current : null;
          (next ?? cancelDelete.current)?.focus();
        }}
      >
        <div data-surface="shell" className="surface-overlay rounded-dialog px-4 py-3 text-text-primary md:px-6 md:py-4">
          <DialogHeader>
            <DialogTitle id="delete-title">{changedAccount ? "Your account changed" : deleting ? "Waiting for Studio" : cloudRemoved ? "Clear browser copies?" : "Delete project?"}</DialogTitle>
            <DialogDescription id="delete-about" aria-live="polite">
              {changedAccount
                ? "This window can no longer manage the project. A deletion you already requested may still finish."
                : deleting
                ? `Studio is waiting to confirm deletion of “${projectPendingDelete?.name}”. Check your connection. Closing this window won’t cancel the request.`
                : cloudRemoved
                ? `Studio removed “${projectPendingDelete?.name}” from your projects. Try again to clear its remaining data from this browser.`
                : projectPendingDelete?.convexProjectId
                ? `Once Studio confirms deletion, you and connected agents lose access to “${projectPendingDelete.name}”, including unsaved edits in other tabs. Studio deletes its canvas, designs, previews and files in the background. Your GitHub repository stays unchanged. You can’t undo this.`
                : `This permanently deletes “${projectPendingDelete?.name ?? "this project"}” and its data from this browser. You can’t undo this.`}
            </DialogDescription>
          </DialogHeader>

          {deleteError ? (
            <p role="alert" className="mt-3 text-[12px] text-error">
              {deleteError}
            </p>
          ) : null}

          <div className="mt-5 flex items-center justify-end gap-3">
            <Button
              ref={cancelDelete}
              type="button"
              variant="secondary"
              className="rounded-[4px] border border-border bg-transparent text-text-secondary hover:border-border-hover hover:text-text-primary"
              onClick={closeDelete}
            >
              {deleting || changedAccount ? "Back to projects" : cloudRemoved ? "Close" : "Cancel"}
            </Button>
            {!deleting && !changedAccount && <Button
              ref={confirmDelete}
              type="button"
              variant="danger"
              onClick={() => void handleConfirmDelete()}
            >
              {cloudRemoved ? "Try again" : "Delete Project"}
            </Button>}
          </div>
        </div>
      </dialog>
    </>
  );
}
