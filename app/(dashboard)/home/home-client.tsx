"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useConvexAuth, useMutation } from "convex/react";
import { ChevronRight, Component, GitBranch, Trash2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  IconPlus,
  IconSearch,
} from "@/app/canvas-v1/components/EditorIcons";
import { ProjectPlay } from "./ProjectPlay";
import { useNewProjectModal } from "@/components/new-project-modal";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import {
  describeProjectAge,
} from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { dismissFailedDeletion, removeCloudProject, type DeletionTarget } from "@/hooks/use-project-deletions";
import { editorPath, projectAnchor } from "@/lib/editor/cloud/link";
import {
  PROJECT_REFERENCES_UPDATED_EVENT,
  PROJECT_STATE_UPDATED_EVENT,
  deleteProject,
  getProjectById,
  getProjectState,
  listProjectReferences,
  LOCAL_PROJECT_SAVE_ERROR,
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
import type { ProjectPreviewRect } from "@/lib/canvas/canvas-preview-summary";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { Button } from "@/components/ui/button";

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

const ARTBOARD =
  "border border-border bg-card-bg shadow-[var(--artboard-shadow)]";

function ArtboardLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="truncate text-[13px] font-medium leading-none text-text-secondary">
      {children}
    </p>
  );
}

function StarterCanvasPreview({ onOpen }: { onOpen: () => void }) {
  const bar = "rounded-[2px] bg-border";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Open the starter canvas to try the sample project"
      className="group mt-10 block w-full rounded-[2px] text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--canvas-workspace)]"
    >
      <div
        aria-hidden="true"
        className="grid grid-cols-[1fr_1.2fr] gap-4 sm:grid-cols-[0.8fr_1fr_2fr] sm:gap-6"
      >
        <div className="hidden flex-col gap-2 sm:flex">
          <ArtboardLabel>References</ArtboardLabel>
          <div className="flex flex-col gap-3">
            {["bg-surface-hover", "bg-accent-light", "bg-border"].map((tone, i) => (
              <div
                key={tone}
                className={`aspect-[16/10] rounded-[2px] ${ARTBOARD} ${tone} ${i === 1 ? "opacity-80" : ""}`}
              />
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <ArtboardLabel>Taste</ArtboardLabel>
          <div className={`rounded-[2px] p-4 ${ARTBOARD}`}>
            <p className="font-serif text-[40px] leading-none text-text-primary">Aa</p>
            <div className="mt-3 space-y-1.5">
              <div className={`${bar} h-1.5 w-4/5`} />
              <div className={`${bar} h-1.5 w-3/5`} />
            </div>
            <div className="mt-4 flex gap-1.5">
              {["bg-accent", "bg-accent-light", "bg-surface-hover", "bg-text-primary"].map((c) => (
                <span key={c} className={`h-5 w-5 rounded-[2px] border border-border ${c}`} />
              ))}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <ArtboardLabel>Site</ArtboardLabel>
          <div className={`overflow-hidden rounded-[2px] ${ARTBOARD}`}>
            <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-2">
              <span className="h-1.5 w-1.5 rounded-full bg-border" />
              <span className="h-1.5 w-1.5 rounded-full bg-border" />
              <span className="h-1.5 w-1.5 rounded-full bg-border" />
            </div>
            <div className="space-y-3 px-5 py-6 sm:px-8 sm:py-10">
              <div className={`${bar} h-1.5 w-12`} />
              <p className="font-serif text-[22px] leading-tight text-text-primary sm:text-[30px]">
                Quiet interiors, made to last.
              </p>
              <div className="space-y-1.5">
                <div className={`${bar} h-1.5 w-3/4`} />
                <div className={`${bar} h-1.5 w-1/2`} />
              </div>
              <span className="mt-2 inline-block h-6 w-20 rounded-[4px] bg-accent" />
              <div className="grid grid-cols-3 gap-2 pt-3">
                {[0, 1, 2].map((n) => (
                  <div key={n} className="aspect-[4/3] rounded-[4px] border border-border bg-surface-hover" />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </button>
  );
}

type PreviewCanvasRect = {
  id: string;
  kind: "artboard" | "frame" | "reference" | "text" | "code";
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  fill: string | null;
  imageUrl?: string;
  hasChildren?: boolean;
};

type ProjectCardMeta = {
  coverImage: string | null;
  refCount: number;
  screenCount: number;
  frameCount: number;
  codeCount: number;
  palette: string[];
  previewRects: PreviewCanvasRect[];
};

const PREVIEW_VIEW_W = 320;
const PREVIEW_VIEW_H = 200;
const PREVIEW_PAD = 20;

const requestedPreviewBackfills = new Set<string>();

function capturedScreens(items: CanvasItem[]) {
  return items.filter((item): item is ReferenceItem => item.kind === "reference" && isCapturedPageReference(item));
}

function screenCover(screens: ReferenceItem[]) {
  return screens.find((screen) => screen.title === "/" && screen.imageUrl)?.imageUrl
    ?? screens.find((screen) => screen.imageUrl)?.imageUrl;
}

function fromSummaryRects(rects: ProjectPreviewRect[] | undefined): PreviewCanvasRect[] {
  if (!rects?.length) return [];
  return rects.map((rect, index) => ({
    id: `summary-${index}`,
    kind: rect.kind,
    leftPct: rect.leftPct,
    topPct: rect.topPct,
    widthPct: rect.widthPct,
    heightPct: rect.heightPct,
    fill: rect.fill ?? null,
    hasChildren: rect.hasChildren,
  }));
}

/**
 * Displays a project's full-bleed cover image above its minimap/swatch fallback.
 * If loading fails, it clears cleanly so the underlying fallback remains visible.
 */
function ProjectCover({ src, name, repo }: { src: string | null; name: string; repo?: string }) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const image = src && src !== failedSrc;
  return (
    <>
      {image && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={name}
          loading="lazy"
          onError={() => setFailedSrc(src)}
          className="pointer-events-none absolute inset-0 h-full w-full bg-shell-page object-cover object-top"
        />
      )}
      {repo && (
        <span className="pointer-events-none absolute bottom-2 left-2 inline-flex max-w-[calc(100%-16px)] items-center gap-1 rounded-[6px] bg-shell-surface px-2 py-1 text-[12px] text-shell-secondary">
          <GitBranch size={11} strokeWidth={1.6} className="shrink-0 text-accent-text" />
          <span className="truncate">{repo}</span>
          {image && <span className="shrink-0">· Cover excludes drafts</span>}
        </span>
      )}
    </>
  );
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

function extractSurfaceFill(background: unknown): string | null {
  if (typeof background !== "string") return null;
  const trimmed = background.trim();
  if (!trimmed || trimmed.toLowerCase() === "transparent") return null;
  return trimmed;
}

function buildCanvasPreviewRects(items: CanvasItem[]): PreviewCanvasRect[] {
  const candidates = items
    .filter(
      (
        item,
      ): item is Extract<
        CanvasItem,
        { kind: "artboard" | "frame" | "reference" | "text" | "code" }
      > =>
        (item.kind === "artboard" ||
          item.kind === "frame" ||
          item.kind === "reference" ||
          item.kind === "text" ||
          item.kind === "code") &&
        Number.isFinite(item.x) &&
        Number.isFinite(item.y),
    )
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
    .slice(0, 32);

  if (candidates.length === 0) return [];

  const normalized = candidates.map((item) => {
    const fallbackW = item.kind === "text" ? 180 : 320;
    const fallbackH = item.kind === "text" ? 36 : 200;
    const w = Number.isFinite(item.width) && item.width > 0 ? item.width : fallbackW;
    const h = Number.isFinite(item.height) && item.height > 0 ? item.height : fallbackH;
    return { item, x: item.x, y: item.y, w, h };
  });

  const minX = Math.min(...normalized.map((r) => r.x));
  const minY = Math.min(...normalized.map((r) => r.y));
  const maxX = Math.max(...normalized.map((r) => r.x + r.w));
  const maxY = Math.max(...normalized.map((r) => r.y + r.h));

  const bboxW = Math.max(maxX - minX, 1);
  const bboxH = Math.max(maxY - minY, 1);
  const availW = PREVIEW_VIEW_W - PREVIEW_PAD * 2;
  const availH = PREVIEW_VIEW_H - PREVIEW_PAD * 2;
  const scale = Math.min(availW / bboxW, availH / bboxH, 1);

  const offsetX = (PREVIEW_VIEW_W - bboxW * scale) / 2;
  const offsetY = (PREVIEW_VIEW_H - bboxH * scale) / 2;

  return normalized.map(({ item, x, y, w, h }) => {
    const leftPct = ((offsetX + (x - minX) * scale) / PREVIEW_VIEW_W) * 100;
    const topPct = ((offsetY + (y - minY) * scale) / PREVIEW_VIEW_H) * 100;
    const widthPct = Math.max(((w * scale) / PREVIEW_VIEW_W) * 100, 1.5);
    const heightPct = Math.max(((h * scale) / PREVIEW_VIEW_H) * 100, 1.5);

    if (item.kind === "artboard") {
      return {
        id: item.id,
        kind: "artboard",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: extractSurfaceFill(item.pageTree?.style?.background),
        hasChildren: Boolean(item.pageTree?.children?.length),
      };
    }

    if (item.kind === "frame") {
      return {
        id: item.id,
        kind: "frame",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: extractSurfaceFill(item.style?.background),
        hasChildren: Boolean(item.children?.length),
      };
    }

    if (item.kind === "reference") {
      return {
        id: item.id,
        kind: "reference",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: null,
        imageUrl: item.imageUrl,
      };
    }

    if (item.kind === "code") {
      return {
        id: item.id,
        kind: "code",
        leftPct,
        topPct,
        widthPct,
        heightPct,
        fill: null,
        hasChildren: true,
      };
    }

    return {
      id: item.id,
      kind: "text",
      leftPct,
      topPct,
      widthPct,
      heightPct,
      fill: null,
    };
  });
}

// A return from Studio can arrive before the signed-in project cards have loaded.
function focusReturningProject(link: HTMLAnchorElement | null) {
  if (link && location.hash === "#" + link.id) {
    link.focus({ preventScroll: true });
    link.closest("li")?.scrollIntoView({ block: "nearest" });
  }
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

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredProjects = React.useMemo(() => {
    if (!trimmedQuery) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(trimmedQuery) ||
        project.id.toLowerCase().includes(trimmedQuery) ||
        Boolean(project.linkedRepo?.fullName.toLowerCase().includes(trimmedQuery)),
    );
  }, [projects, trimmedQuery]);

  const projectMetaById = React.useMemo(() => {
    const map = new Map<string, ProjectCardMeta>();
    if (metaTick === 0) return map;
    for (const project of filteredProjects) {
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

      if (remotePreview) {
        const remoteRects = fromSummaryRects(remotePreview.rects);
        map.set(project.id, {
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
  }, [filteredProjects, metaTick]);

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
    ? `${filteredProjects.length} of ${projects.length} ${projects.length === 1 ? "project" : "projects"}.`
    : projects.length > 0
      ? `${projects.length} ${projects.length === 1 ? "project" : "projects"}. Pick one up where you left off.`
      : deletions.length ? "" : "Nothing here yet.";

  return (
    <>
      <div className="relative z-10 mx-auto max-w-[1120px] pb-16 pt-4 sm:pt-8">
        {/* ── Header ── */}
        <div className="mb-8 flex flex-col gap-4 sm:mb-10 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 ref={projectHeading} tabIndex={-1} className="text-[22px] font-medium leading-tight text-shell-text sm:text-[24px]">Projects</h1>
            <p className="mt-1 text-[14px] text-shell-secondary" aria-live="polite">
              {waiting ? "Loading projects…" : countLine}
            </p>
          </div>

          {!waiting && projects.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="shell-field flex h-11 min-w-0 flex-1 items-center gap-2 px-3 sm:h-10 sm:w-[220px] sm:flex-none">
                <IconSearch size={14} strokeWidth={1.3} className="shrink-0 text-shell-secondary" />
                <span className="sr-only">Search projects</span>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (filteredProjects[0]) {
                        router.push(
                          `/canvas?project=${encodeURIComponent(filteredProjects[0].id)}`,
                        );
                      }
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
              </label>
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
                className="shell-button-primary flex h-11 items-center gap-1.5 px-4 text-[14px] sm:h-10"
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
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            <SlowProjects />
            {[0, 1, 2].map((slot) => (
              <div key={slot} className="rounded-card bg-shell-surface p-2 shadow-shell-panel motion-safe:animate-pulse">
                <div className="aspect-[2/1] w-full rounded-dialog bg-shell-page" />
                <div className="space-y-2 px-2 pb-2 pt-3.5">
                  <div className="h-3.5 w-2/3 rounded-[4px] bg-shell-hover" />
                  <div className="h-3 w-1/3 rounded-[4px] bg-shell-hover" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div className="py-2 sm:py-6">
            <div className="max-w-[520px]">
              <h2 className="text-[22px] font-medium leading-tight text-shell-text sm:text-[24px]">
                Bring in your React app.
              </h2>
              <p className="mt-2 max-w-[460px] text-[14px] leading-relaxed text-shell-secondary">
                {convexReady && !signedIn
                  ? "Sign in to connect your GitHub repository and save projects across devices."
                  : editorEnabled
                    ? "Choose your own Next.js or Vite app on GitHub. Select a screen on the canvas and press Edit. You decide when your app can run."
                    : "Connect a GitHub repository to see your app’s pages on the canvas. Live editing is unavailable here."}
              </p>
              <button
                type="button"
                onClick={() => openModal("github")}
                className="group mt-6 flex w-full max-w-[440px] items-center gap-3.5 rounded-card bg-shell-surface p-3 text-left shadow-shell-panel transition-colors duration-(--duration-fast) shell-focus"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-panel bg-shell-input text-shell-text">
                  <GitHubMark className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-[14px] font-medium text-shell-text">Start from a repo</span>
                  <span className="text-[13px] text-shell-secondary">
                    Choose a repository from your GitHub account.
                  </span>
                </span>
                <ChevronRight
                  size={16}
                  strokeWidth={1.5}
                  className="shrink-0 text-shell-secondary transition-colors duration-(--duration-fast) group-hover:text-shell-text"
                  aria-hidden="true"
                />
              </button>
              <p className="mt-6 text-[14px] text-shell-secondary">
                Try the sample project without GitHub. Signing out clears it from this browser.
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={openStarterCanvas}
                  className="flex h-11 items-center rounded-panel px-3 text-[14px] text-shell-secondary transition-colors duration-(--duration-fast) hover:bg-shell-hover hover:text-shell-text shell-focus sm:h-10"
                >
                  Open starter canvas
                </button>
                {convexReady && !signedIn ? (
                  <a
                    href="/auth/login?next=/home"
                    className="flex h-11 items-center rounded-panel px-3 text-[14px] text-shell-secondary transition-colors duration-(--duration-fast) hover:bg-shell-hover hover:text-shell-text shell-focus sm:h-10"
                  >
                    Sign in
                  </a>
                ) : null}
              </div>
              <a className="shell-focus inline-flex min-h-11 items-center rounded-panel text-[13px] text-shell-secondary underline underline-offset-4"
                href="/project-data" target="_blank" rel="noopener noreferrer">What Studio reads, runs and stores</a>
            </div>
            <StarterCanvasPreview onOpen={openStarterCanvas} />
          </div>
        ) : filteredProjects.length === 0 ? (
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
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-label="Projects">
            {filteredProjects.map((project) => {
              const targetHref = `/canvas?project=${encodeURIComponent(project.id)}`;
              const meta = projectMetaById.get(project.id);
              const coverImage = meta?.coverImage ?? null;
              const refCount = meta?.refCount ?? 0;
              const screenCount = meta?.screenCount ?? 0;
              const frameCount = meta?.frameCount ?? 0;
              const codeCount = meta?.codeCount ?? 0;
              const palette = meta?.palette ?? [];
              const previewRects = meta?.previewRects ?? [];
              const needsLegacyBackfill =
                signedIn &&
                project.source === "convex" &&
                Boolean(project.convexProjectId) &&
                project.preview === undefined;
              const initial = project.name.trim().charAt(0).toUpperCase() || "P";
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

              return (
                <li
                  key={project.convexProjectId ?? project.id}
                  className="group/card min-w-0 rounded-card bg-shell-surface p-2 shadow-shell-panel transition-shadow duration-(--duration-fast) focus-within:shadow-[0_0_0_3px_rgba(var(--accent-rgb),0.28)]"
                >
                  <div className="relative aspect-[2/1] w-full overflow-hidden rounded-dialog bg-shell-page">
                    <Link
                      href={targetHref}
                      aria-label={`Open ${project.name}`}
                      className="block h-full w-full overflow-hidden focus-visible:outline-none"
                    >
                      {previewRects.length > 0 ? (
                    <div className="relative h-full w-full overflow-hidden">
                      {previewRects.map((rect) => {
                        const boxStyle: React.CSSProperties = {
                          left: `${rect.leftPct}%`,
                          top: `${rect.topPct}%`,
                          width: `${rect.widthPct}%`,
                          height: `${rect.heightPct}%`,
                          ...(rect.fill ? { backgroundColor: rect.fill } : {}),
                        };

                        if (rect.kind === "reference") {
                          return (
                            <div
                              key={rect.id}
                              style={boxStyle}
                              className="absolute overflow-hidden rounded-[2px] border border-border bg-card-bg shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                            >
                              {rect.imageUrl ? (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img
                                  src={rect.imageUrl}
                                  alt=""
                                  loading="lazy"
                                  onError={(e) => {
                                    e.currentTarget.style.display = "none";
                                  }}
                                  className="h-full w-full object-cover opacity-90"
                                />
                              ) : null}
                            </div>
                          );
                        }

                        if (rect.kind === "text") {
                          return (
                            <div
                              key={rect.id}
                              style={boxStyle}
                              className="absolute flex flex-col justify-center gap-[2px] rounded-[2px] px-[3%]"
                            >
                              <div className="h-[2px] w-4/5 rounded-[2px] bg-text-muted/45" />
                              <div className="h-[2px] w-1/2 rounded-[2px] bg-text-muted/25" />
                            </div>
                          );
                        }

                        return (
                          <div
                            key={rect.id}
                            style={boxStyle}
                            className={`absolute overflow-hidden rounded-[4px] shadow-[0_1px_2px_rgba(0,0,0,0.08)] ${
                              rect.fill ? "" : "bg-card-bg"
                            }`}
                          >
                            {rect.kind === "artboard" || rect.kind === "code" || rect.hasChildren ? (
                              <div className="flex h-full w-full flex-col gap-[8%] p-[9%]">
                                <div
                                  className="h-[10%] min-h-[2px] w-2/5 rounded-[2px]"
                                  style={{
                                    backgroundColor: "rgba(128, 128, 128, 0.24)",
                                  }}
                                />
                                <div
                                  className="h-[18%] min-h-[3px] w-full rounded-[2px]"
                                  style={{
                                    backgroundColor: "rgba(128, 128, 128, 0.14)",
                                  }}
                                />
                                <div className="grid flex-1 grid-cols-2 gap-[8%]">
                                  <div
                                    className="rounded-[2px]"
                                    style={{
                                      backgroundColor: "rgba(128, 128, 128, 0.12)",
                                    }}
                                  />
                                  <div
                                    className="rounded-[2px]"
                                    style={{
                                      backgroundColor: "rgba(128, 128, 128, 0.12)",
                                    }}
                                  />
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                      ) : palette.length > 0 ? (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-6">
                          <div className="flex items-center gap-2 rounded-panel bg-shell-surface px-3 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: palette[0] || project.color || "#4B57DB" }}
                            />
                            <span className="text-[13px] font-medium text-shell-secondary select-none">
                              {initial}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5" aria-hidden="true">
                            {palette.slice(0, 5).map((swatch, idx) => (
                              <span
                                key={`${swatch}-${idx}`}
                                className="h-3.5 w-7 rounded-[4px] border border-border/60 shadow-[0_1px_1px_rgba(0,0,0,0.04)]"
                                style={{ backgroundColor: swatch }}
                              />
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <div className="flex items-center gap-2 rounded-panel bg-shell-surface px-3 py-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: project.color || "#4B57DB" }}
                            />
                            <span className="text-[13px] font-medium text-shell-secondary select-none">
                              {initial}
                            </span>
                          </div>
                        </div>
                      )}
                      {needsLegacyBackfill && project.convexProjectId ? (
                        <LegacyPreviewBackfill
                          projectId={project.convexProjectId}
                          onBackfill={handleBackfillPreview}
                        />
                      ) : null}
                    </Link>

                    <ProjectCover src={coverImage} name={project.name} repo={project.linkedRepo?.fullName} />

                    <button
                      type="button"
                      onClick={() => {
                        setDeleteProblem(null);
                        setProjectPendingDelete(project);
                      }}
                      aria-label={`Delete ${project.name}`}
                      className="surface-float absolute right-2 top-2 flex h-11 w-11 items-center justify-center text-shell-secondary opacity-0 transition-[opacity,color,background-color] duration-(--duration-fast) hover:bg-error/10 hover:text-error shell-focus focus-visible:opacity-100 group-hover/card:opacity-100 group-focus-within/card:opacity-100 sm:h-8 sm:w-8 [@media(hover:none)]:opacity-100"
                    >
                      <Trash2 size={14} strokeWidth={1.5} />
                    </button>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <Link
                      href={targetHref}
                      className="block min-w-0 flex-1 basis-0 rounded-panel px-2 pb-2 pt-3 focus-visible:outline-none"
                    >
                      <div className="truncate text-[14px] font-medium leading-tight text-shell-text">
                        {project.name}
                      </div>
                      <div className="mt-1 truncate text-[13px] leading-tight text-shell-secondary">
                        {metaParts.join(" · ")}
                      </div>
                    </Link>
                    {cloudEnabled && signedIn && project.source === "convex" && (project.cloudEligible || project.linkedRepo?.source === "github") && project.convexProjectId && (
                      <ProjectPlay projectId={project.convexProjectId} name={project.name}
                        version={project.cloudEligible ? project.linkedRepo?.lastSyncedRef : undefined} />
                    )}
                  </div>
                  {editorEnabled && signedIn && project.source === "convex" && project.cloudEligible && project.convexProjectId && (
                    // Load the editor as a document so its frame-src policy is in effect.
                    <a
                      ref={focusReturningProject}
                      id={projectAnchor(project.convexProjectId)}
                      href={editorPath(project.convexProjectId)}
                      aria-label={`Edit in Studio, ${project.name}`}
                      className="shell-button-primary mt-1 flex min-h-11 items-center justify-center gap-2 px-3 text-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text motion-reduce:transition-none"
                    >
                      <Component size={16} aria-hidden />
                      Edit in Studio
                    </a>
                  )}
                </li>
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
