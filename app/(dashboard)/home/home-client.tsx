"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { ChevronRight, GitBranch, Trash2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  IconPlus,
  IconSearch,
} from "@/app/canvas-v1/components/EditorIcons";
import { useNewProjectModal } from "@/components/new-project-modal";
import { useUserDisplayProfile } from "@/lib/profile-store";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import {
  relativeProjectTime,
  type StudioProjectListItem,
} from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import {
  PROJECT_REFERENCES_UPDATED_EVENT,
  PROJECT_STATE_UPDATED_EVENT,
  deleteProject,
  getProjectState,
  listProjectReferences,
} from "@/lib/project-store";
import {
  STARTER_CANVAS_PROJECT_ID,
  persistStarterCanvas,
} from "@/lib/canvas/starter-canvas";
import {
  loadUnifiedCanvas,
  type CanvasItem,
} from "@/lib/canvas/unified-canvas-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const NEUTRAL_DOT_GRID_STYLE: React.CSSProperties = {
  backgroundImage:
    "radial-gradient(circle, rgba(128, 128, 128, 0.16) 1px, transparent 1px)",
  backgroundSize: "14px 14px",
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

function StarterCanvasPreview({ onOpen }: { onOpen: () => void }) {
  const bar = "rounded-[2px] bg-border";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Open the starter canvas: references, a taste profile and the site they produce"
      className="group mt-10 block w-full overflow-hidden rounded-[6px] border border-border text-left transition-colors hover:border-border-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-light/60"
      style={NEUTRAL_DOT_GRID_STYLE}
    >
      <div
        aria-hidden="true"
        className="grid grid-cols-[1fr_1.2fr] gap-4 p-4 sm:grid-cols-[0.8fr_1fr_2fr] sm:gap-6 sm:p-8"
      >
        <div className="hidden flex-col gap-3 sm:flex">
          <p className="mono-kicker">References</p>
          {["bg-surface-hover", "bg-accent-light", "bg-border"].map((tone, i) => (
            <div
              key={tone}
              className={`aspect-[16/10] rounded-[4px] border border-border ${tone} ${i === 1 ? "opacity-80" : ""}`}
            />
          ))}
        </div>
        <div className="flex flex-col gap-3">
          <p className="mono-kicker">Taste</p>
          <div className="rounded-[6px] border border-border bg-card-bg p-4">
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
        <div className="flex flex-col gap-3">
          <p className="mono-kicker">Site</p>
          <div className="overflow-hidden rounded-[6px] border border-border bg-card-bg">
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
  kind: "artboard" | "frame" | "reference" | "text";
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
  previewRects: PreviewCanvasRect[];
};

const PREVIEW_VIEW_W = 320;
const PREVIEW_VIEW_H = 200;
const PREVIEW_PAD = 20;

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
        { kind: "artboard" | "frame" | "reference" | "text" }
      > =>
        (item.kind === "artboard" ||
          item.kind === "frame" ||
          item.kind === "reference" ||
          item.kind === "text") &&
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

function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export function HomeClient() {
  const router = useRouter();
  const { openModal } = useNewProjectModal();
  const profile = useUserDisplayProfile();
  const { projects, signedIn, loading } = useStudioProjects();
  const convexReady = isConvexConfigured();
  const deleteProjectMutation = useMutation(api.projects.deleteProject);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [metaTick, setMetaTick] = React.useState(0);
  const [projectPendingDelete, setProjectPendingDelete] =
    React.useState<StudioProjectListItem | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const handledGithubParamRef = React.useRef(false);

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

  const hasDisplayName = Boolean(
    profile.storedName.trim() ||
      profile.user?.name?.trim() ||
      profile.user?.email?.split("@")[0]?.trim(),
  );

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
      let coverImage: string | null = null;
      let storedRefCount = 0;
      let items: CanvasItem[] = [];
      try {
        const state = getProjectState(project.id);
        coverImage = state.coverImage ?? null;
      } catch {
        coverImage = null;
      }
      try {
        storedRefCount = listProjectReferences(project.id).length;
      } catch {
        storedRefCount = 0;
      }
      try {
        items = loadUnifiedCanvas(project.id).items;
      } catch {
        items = [];
      }

      const screenCount = items.filter((item) => item.kind === "artboard").length;
      const frameCount = items.filter((item) => item.kind === "frame").length;
      const canvasRefCount = items.filter((item) => item.kind === "reference").length;

      map.set(project.id, {
        coverImage,
        refCount: Math.max(storedRefCount, canvasRefCount),
        screenCount,
        frameCount,
        previewRects: buildCanvasPreviewRects(items),
      });
    }
    return map;
  }, [filteredProjects, metaTick]);

  function openStarterCanvas() {
    persistStarterCanvas();
    router.push(`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`);
  }

  async function handleConfirmDelete() {
    if (!projectPendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      if (projectPendingDelete.convexProjectId && convexReady && signedIn) {
        try {
          await deleteProjectMutation({
            projectId: projectPendingDelete.convexProjectId as Id<"projects">,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes("PROJECT_NOT_FOUND")) {
            throw err;
          }
        }
      }
      deleteProject(projectPendingDelete.id);
      if (projectPendingDelete.convexProjectId) {
        deleteProject(projectPendingDelete.convexProjectId);
      }
      setProjectPendingDelete(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setDeleteError(msg || "Couldn’t delete the project. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="relative z-10 mx-auto max-w-[960px] pt-16 pb-16">
        {/* ── Header ── */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <h1 className="font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.02em] text-text-primary">
            {hasDisplayName ? `${getGreeting()}, ${profile.name}` : getGreeting()}
          </h1>
          {projects.length > 0 ? (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={openStarterCanvas}
                className="rounded-[4px] border border-border bg-transparent px-3 py-2 text-[12.5px] font-medium text-text-secondary transition-colors duration-150 hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
              >
                Starter Canvas
              </button>
              <button
                type="button"
                onClick={() => openModal("github")}
                className="flex items-center gap-1.5 rounded-[4px] bg-accent px-3.5 py-2 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-light focus-visible:ring-offset-1"
              >
                <IconPlus size={14} strokeWidth={1.1} />
                New Project
              </button>
            </div>
          ) : null}
        </div>

        {/* ── Search & Count ── */}
        {projects.length > 0 ? (
          <div className="mb-6 flex items-center justify-between gap-4">
            <div className="flex max-w-[360px] flex-1 items-center gap-2 rounded-[4px] border border-border bg-card-bg px-3 py-1.5 transition-colors duration-150 focus-within:border-border-hover focus-within:ring-2 focus-within:ring-accent-light/40">
              <IconSearch
                size={14}
                strokeWidth={1.1}
                className="shrink-0 text-text-muted"
              />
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
                placeholder="Search projects..."
                className="flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-muted"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
                >
                  <X size={13} strokeWidth={1.5} />
                </button>
              ) : null}
            </div>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-text-muted">
              {trimmedQuery
                ? `${filteredProjects.length} of ${projects.length}`
                : projects.length}{" "}
              {projects.length === 1 ? "project" : "projects"}
            </span>
          </div>
        ) : null}

        {/* ── Workspace Content ── */}
        {loading && projects.length === 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((slot) => (
              <div
                key={slot}
                className="overflow-hidden rounded-[6px] border border-border bg-card-bg/60"
              >
                <div className="aspect-[16/10] w-full animate-pulse border-b border-border/60 bg-surface-hover/50" />
                <div className="space-y-2 px-3.5 py-3">
                  <div className="h-3.5 w-2/3 animate-pulse rounded-[2px] bg-surface-hover" />
                  <div className="h-2.5 w-1/3 animate-pulse rounded-[2px] bg-surface-hover" />
                </div>
              </div>
            ))}
            <span className="sr-only">Loading projects…</span>
          </div>
        ) : projects.length === 0 ? (
          <div className="py-4 sm:py-8">
            <div className="max-w-[520px]">
              <p className="mono-kicker">Start here</p>
              <h2 className="mt-3 font-serif text-[32px] leading-[1.1] text-text-primary sm:text-[40px]">
                Begin with a repo or reference.
              </h2>
              <p className="mt-3 max-w-[460px] text-[14px] leading-relaxed text-text-muted">
                {convexReady && !signedIn
                  ? "Sign in to sync projects across sessions, connect a repository, or explore the starter canvas."
                  : "Import tokens from a repository, start collecting references, or explore the starter canvas."}
              </p>
              <button
                type="button"
                onClick={() => openModal("github")}
                className="group mt-6 flex w-full max-w-[440px] items-center gap-3.5 rounded-[4px] border border-border bg-card-bg p-3 text-left transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-light focus-visible:ring-offset-1"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border border-border bg-surface-hover text-text-primary">
                  <GitHubMark className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-[14px] font-medium text-text-primary">Start from a repo</span>
                  <span className="text-[13px] text-text-secondary">
                    Pick a GitHub repo and land on the canvas with its tokens.
                  </span>
                </span>
                <ChevronRight
                  size={16}
                  strokeWidth={1.5}
                  className="shrink-0 text-text-secondary transition-colors group-hover:text-accent"
                  aria-hidden="true"
                />
              </button>
              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={openStarterCanvas}
                  className="rounded-[4px] border border-border bg-transparent px-3 py-1.5 text-[12.5px] font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
                >
                  Open Starter Canvas
                </button>
                {convexReady && !signedIn ? (
                  <a
                    href="/auth/login?next=/home"
                    className="rounded-[4px] border border-border bg-transparent px-3 py-1.5 text-[12.5px] font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
                  >
                    Sign in
                  </a>
                ) : null}
              </div>
            </div>
            <StarterCanvasPreview onOpen={openStarterCanvas} />
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="rounded-[6px] border border-border bg-card-bg/60 px-5 py-8 text-center">
            <p className="text-[13px] text-text-muted">
              No projects match &ldquo;{searchQuery}&rdquo;.
            </p>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="mt-2 text-[12px] text-accent transition-opacity hover:opacity-75"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredProjects.map((project) => {
              const targetHref = `/canvas?project=${encodeURIComponent(project.id)}`;
              const meta = projectMetaById.get(project.id);
              const coverImage = meta?.coverImage ?? null;
              const refCount = meta?.refCount ?? 0;
              const screenCount = meta?.screenCount ?? 0;
              const frameCount = meta?.frameCount ?? 0;
              const previewRects = meta?.previewRects ?? [];
              const initial = project.name.trim().charAt(0).toUpperCase() || "P";

              return (
                <div
                  key={project.convexProjectId ?? project.id}
                  className="group/card overflow-hidden rounded-[6px] border border-border bg-card-bg transition-colors duration-150 hover:border-border-hover"
                >
                  <Link
                    href={targetHref}
                    className="relative block aspect-[16/10] w-full overflow-hidden border-b border-border/60 bg-surface-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-light/60"
                  >
                    {coverImage ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={coverImage}
                        alt={project.name}
                        className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover/card:scale-[1.02]"
                      />
                    ) : previewRects.length > 0 ? (
                      <div
                        className="relative h-full w-full overflow-hidden"
                        style={NEUTRAL_DOT_GRID_STYLE}
                      >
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
                              className={`absolute overflow-hidden rounded-[4px] border border-border shadow-[0_1px_2px_rgba(0,0,0,0.06)] ${
                                rect.fill ? "" : "bg-card-bg"
                              }`}
                            >
                              {rect.kind === "artboard" || rect.hasChildren ? (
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
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center"
                        style={NEUTRAL_DOT_GRID_STYLE}
                      >
                        <div className="flex items-center gap-2 rounded-[4px] border border-border bg-card-bg/90 px-3 py-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: project.color || "#4B57DB" }}
                          />
                          <span className="font-mono text-[12px] font-medium text-text-secondary select-none">
                            {initial}
                          </span>
                        </div>
                      </div>
                    )}
                  </Link>

                  <div className="flex items-center justify-between gap-2 px-3.5 py-3">
                    <Link
                      href={targetHref}
                      className="min-w-0 flex-1 focus-visible:outline-none"
                    >
                      <div className="truncate text-[13.5px] font-medium text-text-primary">
                        {project.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-text-muted">
                        {relativeProjectTime(project.createdAt)}
                        {screenCount > 0
                          ? ` · ${screenCount} screen${screenCount === 1 ? "" : "s"}`
                          : frameCount > 0
                            ? ` · ${frameCount} frame${frameCount === 1 ? "" : "s"}`
                            : ""}
                        {refCount > 0
                          ? ` · ${refCount} ref${refCount === 1 ? "" : "s"}`
                          : ""}
                        {!project.convexProjectId && convexReady && signedIn
                          ? " · Local"
                          : ""}
                      </div>
                      {project.linkedRepo?.fullName ? (
                        <div className="mt-1.5 flex items-center">
                          <span className="inline-flex max-w-full items-center gap-1 truncate rounded-[4px] border border-border bg-bg-input px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                            <GitBranch size={10} strokeWidth={1.6} className="shrink-0 text-accent" />
                            <span className="truncate">{project.linkedRepo.fullName}</span>
                          </span>
                        </div>
                      ) : null}
                    </Link>

                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setProjectPendingDelete(project);
                      }}
                      aria-label={`Delete ${project.name}`}
                      className="shrink-0 rounded-[4px] p-1.5 text-text-muted opacity-0 transition-all duration-150 hover:bg-red-500/10 hover:text-red-500 focus-visible:opacity-100 group-hover/card:opacity-100"
                    >
                      <Trash2 size={14} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Delete Confirmation Dialog ── */}
      <Dialog
        open={projectPendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteError(null);
            setProjectPendingDelete(null);
          }
        }}
      >
        <DialogContent className="max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Delete project?</DialogTitle>
            <DialogDescription>
              {projectPendingDelete
                ? `This will permanently delete "${projectPendingDelete.name}" and its canvas, references, design memory, and connected agent tokens. This action cannot be undone.`
                : "This will permanently delete the project and all of its data."}
            </DialogDescription>
          </DialogHeader>

          {deleteError ? (
            <p role="alert" className="mt-3 text-[12px] text-red-500">
              {deleteError}
            </p>
          ) : null}

          <div className="mt-5 flex items-center justify-end gap-3">
            <Button
              type="button"
              variant="secondary"
              disabled={deleting}
              className="rounded-[4px] border border-border bg-transparent text-text-secondary hover:border-border-hover hover:text-text-primary"
              onClick={() => {
                setDeleteError(null);
                setProjectPendingDelete(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "Deleting…" : "Delete Project"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
