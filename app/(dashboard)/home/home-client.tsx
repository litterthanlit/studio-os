'use client';

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useNewProjectModal } from "@/components/new-project-modal";
import { Search, Plus, ArrowRight, X } from "lucide-react";
import { useUserDisplayProfile } from "@/lib/profile-store";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { relativeProjectTime } from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import {
  PROJECT_REFERENCES_UPDATED_EVENT,
  PROJECT_STATE_UPDATED_EVENT,
  getProjectState,
  listProjectReferences,
} from "@/lib/project-store";
import {
  STARTER_CANVAS_PROJECT_ID,
  persistStarterCanvas,
} from "@/lib/canvas/starter-canvas";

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
  const [searchQuery, setSearchQuery] = React.useState("");
  const [metaTick, setMetaTick] = React.useState(0);
  const convexReady = isConvexConfigured();

  React.useEffect(() => {
    function bumpMeta() {
      setMetaTick((v) => v + 1);
    }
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
        project.id.toLowerCase().includes(trimmedQuery),
    );
  }, [projects, trimmedQuery]);

  const recent = trimmedQuery ? filteredProjects.slice(0, 12) : projects.slice(0, 8);

  const projectMetaById = React.useMemo(() => {
    void metaTick;
    const map = new Map<string, { coverImage: string | null; refCount: number }>();
    for (const project of recent) {
      const state = getProjectState(project.id);
      const refs = listProjectReferences(project.id);
      map.set(project.id, {
        coverImage: state.coverImage ?? null,
        refCount: refs.length,
      });
    }
    return map;
  }, [recent, metaTick]);

  function openStarterCanvas() {
    persistStarterCanvas();
    router.push(`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`);
  }

  return (
    <div className="relative z-10 mx-auto max-w-[860px] pt-20 pb-16">
      {/* ── Header ── */}
      <div className="mb-8 flex items-center justify-between gap-4">
        <h1 className="font-serif text-[32px] font-normal tracking-[-0.02em] text-text-primary leading-[1.1]">
          {getGreeting()}, {profile.name}
        </h1>
        <button
          type="button"
          onClick={openModal}
          className="flex shrink-0 items-center gap-1.5 rounded-[4px] bg-accent px-3.5 py-2 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-accent-hover"
        >
          <Plus size={14} strokeWidth={2} />
          New Project
        </button>
      </div>

      {/* ── Search ── */}
      {projects.length > 0 ? (
        <div className="mb-10 flex items-center gap-2.5 rounded-[4px] border border-border bg-card-bg px-3.5 py-2.5 transition-colors duration-150 focus-within:border-border-hover focus-within:ring-2 focus-within:ring-accent-light/40">
          <Search size={15} strokeWidth={1.5} className="shrink-0 text-text-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (filteredProjects[0]) {
                  router.push(`/canvas?project=${encodeURIComponent(filteredProjects[0].id)}`);
                } else {
                  router.push("/projects");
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
      ) : null}

      {/* ── Recent Projects ── */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="mono-kicker">
            {trimmedQuery ? "Matching Projects" : "Recent Projects"}
          </h2>
          {projects.length > 0 ? (
            <button
              type="button"
              onClick={() => router.push("/projects")}
              className="flex items-center gap-1 text-[11px] text-text-muted transition-colors duration-150 hover:text-accent"
            >
              View all
              <ArrowRight size={11} strokeWidth={1.5} />
            </button>
          ) : null}
        </div>

        <div className="flex flex-col gap-1">
          {loading ? (
            <p className="px-3 py-4 text-[13px] text-text-muted">Loading projects…</p>
          ) : projects.length === 0 ? (
            <div className="rounded-[4px] border border-border bg-card-bg/60 px-5 py-7">
              <p className="text-[14px] font-medium text-text-primary">No projects yet</p>
              <p className="mt-1 text-[13px] text-text-muted">
                {convexReady && !signedIn
                  ? "Sign in to sync projects across sessions, or explore the starter canvas."
                  : "Create a project to start collecting references, or explore the starter canvas."}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {convexReady && !signedIn ? (
                  <a
                    href="/auth/login?next=/home"
                    className="rounded-[4px] bg-accent px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                  >
                    Sign in
                  </a>
                ) : null}
                <button
                  type="button"
                  onClick={openModal}
                  className={
                    convexReady && !signedIn
                      ? "rounded-[4px] border border-border bg-card-bg px-3 py-1.5 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
                      : "rounded-[4px] bg-accent px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                  }
                >
                  New Project
                </button>
                <button
                  type="button"
                  onClick={openStarterCanvas}
                  className="rounded-[4px] border border-border bg-card-bg px-3 py-1.5 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
                >
                  Starter Canvas
                </button>
              </div>
            </div>
          ) : recent.length === 0 ? (
            <div className="rounded-[4px] border border-border px-4 py-6">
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
            recent.map((project) => {
              const targetHref = `/canvas?project=${encodeURIComponent(project.id)}`;
              const meta = projectMetaById.get(project.id);
              const coverImage = meta?.coverImage ?? null;
              const refCount = meta?.refCount ?? 0;
              const initial = project.name.trim().charAt(0).toUpperCase() || "P";

              return (
                <div
                  key={project.convexProjectId ?? project.id}
                  onClick={() => router.push(targetHref)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      router.push(targetHref);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  className="group/row flex items-center gap-4 rounded-[4px] border border-transparent px-3 py-2.5 transition-all duration-150 ease-out cursor-pointer hover:border-border hover:bg-card-bg/70"
                >
                  {coverImage ? (
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-[4px] border border-border">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={coverImage}
                        alt={project.name}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  ) : (
                    <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border border-border bg-surface-hover">
                      <span className="text-[13px] font-medium text-text-secondary select-none">
                        {initial}
                      </span>
                      <span
                        className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: project.color || "#4B57DB" }}
                      />
                    </div>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px] font-medium text-text-primary">
                      {project.name}
                    </span>
                    <span className="font-mono text-[11px] text-text-muted">
                      {relativeProjectTime(project.createdAt)}
                      {refCount > 0 ? ` · ${refCount} ref${refCount === 1 ? "" : "s"}` : ""}
                      {!project.convexProjectId && convexReady && signedIn ? " · Local" : ""}
                    </span>
                  </div>
                  <ArrowRight
                    size={14}
                    strokeWidth={1.5}
                    className="shrink-0 text-text-muted/40 transition-all duration-150 group-hover/row:translate-x-0.5 group-hover/row:text-accent"
                  />
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* ── Quiet Utility Links ── */}
      {projects.length > 0 ? (
        <div className="mt-8 flex items-center gap-5 border-t border-border/60 pt-4 text-[12px] text-text-muted">
          <button
            type="button"
            onClick={openStarterCanvas}
            className="transition-colors duration-150 hover:text-text-primary"
          >
            Starter Canvas
          </button>
          <span className="text-border" aria-hidden="true">·</span>
          <Link
            href="/component-gallery"
            className="transition-colors duration-150 hover:text-text-primary"
          >
            Component Gallery
          </Link>
        </div>
      ) : null}
    </div>
  );
}
