'use client';

import * as React from "react";
import { useRouter } from "next/navigation";
import { useNewProjectModal } from "@/components/new-project-modal";
import { Search, Plus, ArrowRight, Folder, LayoutGrid, Layers } from "lucide-react";
import { useUserDisplayProfile } from "@/lib/profile-store";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { relativeProjectTime } from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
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
  const convexReady = isConvexConfigured();

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredProjects = React.useMemo(() => {
    if (!trimmedQuery) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(trimmedQuery) ||
        project.id.toLowerCase().includes(trimmedQuery) ||
        (project.convexProjectId?.toLowerCase().includes(trimmedQuery) ?? false),
    );
  }, [projects, trimmedQuery]);

  const recent = trimmedQuery ? filteredProjects.slice(0, 12) : projects.slice(0, 8);

  function openStarterCanvas() {
    persistStarterCanvas();
    router.push(`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`);
  }

  return (
    <div className="relative z-10 mx-auto max-w-[860px] pt-24 pb-16">

      {/* ── Header ── */}
      <div className="mb-10">
        <span className="mono-kicker mb-3 block">Studio OS</span>
        <h1 className="font-serif text-[36px] font-normal tracking-[-0.02em] text-text-primary leading-[1.1]">
          {getGreeting()}, {profile.name}
        </h1>
        <p className="mt-3 text-[14px] text-text-secondary max-w-[480px] leading-relaxed">
          Collect references, read the signal, and move into composition.
        </p>
      </div>

      {/* ── Search / Command Bar ── */}
      <div className="group relative rounded-[4px] border border-border bg-card-bg transition-all duration-200 focus-within:border-border-hover focus-within:ring-2 focus-within:ring-accent-light/40">
        <div className="flex items-center gap-3 px-4 py-3">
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
            className="flex-1 bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-muted"
          />
          <div className="flex items-center gap-1">
            <kbd className="rounded-[2px] border border-border bg-surface-hover px-1.5 py-0.5 font-mono text-[9px] text-text-muted">⌘</kbd>
            <kbd className="rounded-[2px] border border-border bg-surface-hover px-1.5 py-0.5 font-mono text-[9px] text-text-muted">K</kbd>
          </div>
        </div>

        <div className="flex items-center gap-1 border-t border-border px-2 py-1.5">
          <button
            type="button"
            onClick={openModal}
            className="flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[11px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
          >
            <Plus size={12} strokeWidth={1.5} className="text-text-muted" />
            New Project
          </button>
          <button
            type="button"
            onClick={openStarterCanvas}
            className="flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[11px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
          >
            <Layers size={12} strokeWidth={1.5} className="text-text-muted" />
            Starter Canvas
          </button>
          <button
            type="button"
            onClick={() => router.push("/component-gallery")}
            className="flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[11px] text-text-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-text-primary"
          >
            <LayoutGrid size={12} strokeWidth={1.5} className="text-text-muted" />
            Component Gallery
          </button>
        </div>
      </div>

      {/* ── Recent Projects ── */}
      <div className="mt-14">
        <div className="flex items-center justify-between mb-4">
          <h2 className="mono-kicker">
            {trimmedQuery ? "Matching Projects" : "Recent Projects"}
          </h2>
          <button
            type="button"
            onClick={() => router.push('/projects')}
            className="flex items-center gap-1 text-[11px] text-text-muted transition-colors duration-150 hover:text-accent"
          >
            View all
            <ArrowRight size={11} strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex flex-col gap-1">
          {loading ? (
            <p className="px-3 py-4 text-[13px] text-text-muted">Loading projects…</p>
          ) : projects.length === 0 ? (
            <div className="rounded-[4px] border border-border px-4 py-6">
              <p className="text-[14px] font-medium text-text-primary">No projects yet</p>
              <p className="mt-1 text-[13px] text-text-muted">
                {convexReady && !signedIn
                  ? "Sign in to sync projects to Convex, then create one to get a real project id."
                  : "Create a project to start collecting references."}
              </p>
              <div className="mt-3 flex items-center gap-2">
                {convexReady && !signedIn ? (
                  <a
                    href="/auth/login?next=/home"
                    className="rounded-[4px] bg-[#4B57DB] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#3D49C7]"
                  >
                    Sign in
                  </a>
                ) : null}
                <button
                  type="button"
                  onClick={openModal}
                  className="rounded-[4px] border border-border px-3 py-1.5 text-[12px] text-text-secondary hover:border-border-hover hover:text-text-primary"
                >
                  New Project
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
                  <div
                    className="h-10 w-10 shrink-0 rounded-[4px] border border-border"
                    style={{ backgroundColor: project.color }}
                  />
                  <div className="flex flex-col flex-1 min-w-0">
                    <span className="text-[14px] font-medium text-text-primary truncate">
                      {project.name}
                    </span>
                    <span className="text-[11px] text-text-muted font-mono">
                      {relativeProjectTime(project.createdAt)}
                      {project.convexProjectId ? ` · ${project.convexProjectId}` : " · local only"}
                    </span>
                  </div>
                  <ArrowRight
                    size={14}
                    strokeWidth={1.5}
                    className="shrink-0 text-border transition-all duration-150 group-hover/row:text-accent group-hover/row:translate-x-0.5"
                  />
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* ── Quick Actions ── */}
      <div className="mt-14">
        <h2 className="mono-kicker mb-4">Quick Actions</h2>
        <div className="grid grid-cols-3 gap-3">
          <button
            type="button"
            onClick={openModal}
            className="group/action flex flex-col items-start gap-3 rounded-[4px] border border-border bg-card-bg/60 p-4 text-left transition-all duration-150 hover:border-border-hover hover:bg-card-bg/90"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-surface-hover transition-colors duration-150 group-hover/action:bg-accent-light/40">
              <Folder size={16} strokeWidth={1.5} className="text-text-secondary group-hover/action:text-accent" />
            </div>
            <div>
              <div className="text-[13px] font-medium text-text-primary">New Project</div>
              <div className="text-[11px] text-text-muted mt-0.5">Start collecting references</div>
            </div>
          </button>
          <button
            type="button"
            onClick={openStarterCanvas}
            className="group/action flex flex-col items-start gap-3 rounded-[4px] border border-border bg-card-bg/60 p-4 text-left transition-all duration-150 hover:border-border-hover hover:bg-card-bg/90"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-surface-hover transition-colors duration-150 group-hover/action:bg-accent-light/40">
              <Layers size={16} strokeWidth={1.5} className="text-text-secondary group-hover/action:text-accent" />
            </div>
            <div>
              <div className="text-[13px] font-medium text-text-primary">Starter Canvas</div>
              <div className="text-[11px] text-text-muted mt-0.5">Explore the demo workspace</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => router.push("/component-gallery")}
            className="group/action flex flex-col items-start gap-3 rounded-[4px] border border-border bg-card-bg/60 p-4 text-left transition-all duration-150 hover:border-border-hover hover:bg-card-bg/90"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-[4px] bg-surface-hover transition-colors duration-150 group-hover/action:bg-accent-light/40">
              <LayoutGrid size={16} strokeWidth={1.5} className="text-text-secondary group-hover/action:text-accent" />
            </div>
            <div>
              <div className="text-[13px] font-medium text-text-primary">Component Gallery</div>
              <div className="text-[11px] text-text-muted mt-0.5">Browse reusable sections</div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
