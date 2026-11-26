"use client";

import * as React from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import { useMutation } from "convex/react";
import {
  Plus,
  Search,
  ArrowRight,
  Trash2,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { relativeProjectTime, type StudioProjectListItem } from "@/lib/studio-projects";
import { cn } from "@/lib/utils";
import type { Project, Phase } from "./projects-data";
import { useNewProjectModal } from "@/components/new-project-modal";
import {
  PROJECT_REFERENCES_UPDATED_EVENT,
  PROJECT_STATE_UPDATED_EVENT,
  deleteProject,
  getProjectState,
  listProjectReferences,
} from "@/lib/project-store";
import {
  isDemoDismissed,
  dismissDemo,
} from "@/lib/demo-project";
import {
  STARTER_CANVAS_PROJECT_ID,
  persistStarterCanvas,
} from "@/lib/canvas/starter-canvas";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function studioItemToProject(sp: StudioProjectListItem): Project {
  const state = getProjectState(sp.id);
  const refs = listProjectReferences(sp.id);
  const color = sp.color || "#4B57DB";
  const palette =
    state.palette && state.palette.length > 0
      ? state.palette
      : ["#111111", color, "#222222", "#333333", "#999999"];

  const created = new Date(sp.createdAt).getTime();
  const diffDays = Number.isFinite(created)
    ? Math.max(0, Math.floor((Date.now() - created) / (1000 * 60 * 60 * 24)))
    : 0;

  return {
    id: sp.id,
    name: sp.name,
    client: "—",
    phase: "Discovery",
    progress: 0,
    leadImage: state.coverImage ?? "",
    color,
    convexProjectId: sp.convexProjectId,
    palette,
    lastActivity: relativeProjectTime(sp.createdAt),
    references: refs.length,
    fontsSelected: [
      state.typography?.headingFont,
      state.typography?.bodyFont,
    ].filter(Boolean).length,
    daysActive: diffDays,
  };
}

function StatusDot({ phase }: { phase: Phase }) {
  const color =
    phase === "Discovery"
      ? "bg-amber-400"
      : phase === "Concept"
      ? "bg-purple-400"
      : phase === "Refine"
      ? "bg-sky-400"
      : "bg-emerald-400";
  return <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${color}`} />;
}

// ─── Logo Mark (muted, for empty state) ───────────────────────────────────────

function LogoMarkMuted({ size = 48 }: { size?: number }) {
  const id = React.useId();
  const clipId = `folderClip-empty-${id}`;
  const h = Math.round(size / 1.53);
  return (
    <svg
      width={size}
      height={h}
      viewBox="0 0 127 83"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="opacity-20"
    >
      <defs>
        <clipPath id={clipId}>
          <path d="M2 0 H53 Q57 0 57 4 V11 H119 Q121 11 121 13 V79 Q121 81 119 81 H2 Q0 81 0 79 V2 Q0 0 2 0Z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <polygon points="2,0 4,0 4,81 2,81" fill="#071D5C" />
        <polygon points="7,0 10,0 11,40 10,81 7,81 6,40" fill="#0A2A7A" />
        <polygon points="14,0 18,0 20,40 18,81 14,81 12,40" fill="#0D3BA8" />
        <polygon points="23,0 28,0 31,40 28,81 23,81 20,40" fill="#1045BA" />
        <polygon points="33,0 39,0 42,40 39,81 33,81 30,40" fill="#1248C4" />
        <polygon points="44,0 51,0 54,40 51,81 44,81 41,40" fill="#1652D6" />
        <polygon points="56,0 64,0 67,40 64,81 56,81 53,40" fill="#1A58E0" />
        <polygon points="69,0 77,0 80,40 77,81 69,81 66,40" fill="#4B57DB" />
        <polygon points="82,0 90,0 92,40 90,81 82,81 80,40" fill="#4B57DB" />
        <polygon points="95,0 101,0 103,40 101,81 95,81 93,40" fill="#1A58E0" />
        <polygon points="106,0 111,0 112,40 111,81 106,81 105,40" fill="#1652D6" />
        <polygon points="114,0 118,0 119,40 118,81 114,81 113,40" fill="#1248C4" />
        <polygon points="120,0 121,0 121,81 120,81" fill="#0D3BA8" />
      </g>
    </svg>
  );
}

// ─── Filter Pill ──────────────────────────────────────────────────────────────

type FilterStatus = "All" | "Draft" | "Active" | "Completed";

function FilterPill({
  label,
  active,
  count,
  onClick,
}: {
  label: string;
  active: boolean;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150",
        active
          ? "bg-accent text-white"
          : "bg-surface-hover text-text-secondary hover:bg-border hover:text-text-primary"
      )}
    >
      {label}
      {count !== undefined && count > 0 ? (
        <span
          className={cn(
            "font-mono text-[10px]",
            active ? "text-white/70" : "text-text-muted"
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}

// ─── Project Row ──────────────────────────────────────────────────────────────

function ProjectRow({
  project,
  canDelete,
  onDelete,
}: {
  project: Project;
  canDelete: boolean;
  onDelete: () => void;
}) {
  return (
    <div className="group/row flex items-center gap-4 rounded-[4px] border border-transparent px-3 py-2.5 transition-all duration-150 ease-out hover:border-border hover:bg-card-bg/70">
      <Link
        href={`/canvas?project=${encodeURIComponent(project.id)}`}
        className="flex flex-1 items-center gap-4 min-w-0"
      >
        {/* Thumbnail */}
        {project.leadImage ? (
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-[4px] border border-border">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={project.leadImage}
              alt={project.name}
              className="h-full w-full object-cover"
            />
          </div>
        ) : (
          <div
            className="h-10 w-10 shrink-0 rounded-[4px] border border-border"
            style={{ backgroundColor: project.color || "#4B57DB" }}
          />
        )}

        {/* Name + meta */}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[14px] font-medium text-text-primary">
            {project.name}
          </span>
          <span className="text-[11px] text-text-muted">
            {project.lastActivity}
            {project.references > 0 ? ` · ${project.references} refs` : ""}
          </span>
        </div>

        {/* Phase badge */}
        <div className="flex shrink-0 items-center gap-2">
          <StatusDot phase={project.phase} />
          <span className="font-mono text-[11px] text-text-secondary">
            {project.phase}
          </span>
        </div>

        {/* Arrow */}
        <ArrowRight
          size={14}
          strokeWidth={1.5}
          className="shrink-0 text-border transition-all duration-150 group-hover/row:translate-x-0.5 group-hover/row:text-accent"
        />
      </Link>

      {/* Delete */}
      {canDelete ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="shrink-0 rounded-[4px] p-1.5 text-text-muted opacity-0 transition-all duration-150 hover:bg-red-500/10 hover:text-red-500 group-hover/row:opacity-100"
          aria-label={`Delete ${project.name}`}
        >
          <Trash2 size={14} strokeWidth={1.5} />
        </button>
      ) : null}
    </div>
  );
}

// ─── Projects Page ────────────────────────────────────────────────────────────

export function ProjectsPage() {
  const { openModal } = useNewProjectModal();
  const { projects: studioProjects, signedIn, loading } = useStudioProjects();
  const convexReady = isConvexConfigured();
  const deleteProjectMutation = useMutation(api.projects.deleteProject);

  const [showDemo, setShowDemo] = React.useState(false);
  const [metaTick, setMetaTick] = React.useState(0);
  const [filter, setFilter] = React.useState<FilterStatus>("All");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [projectPendingDelete, setProjectPendingDelete] =
    React.useState<Project | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setShowDemo(!isDemoDismissed());

    function bumpMeta() {
      setMetaTick((v) => v + 1);
      setShowDemo(!isDemoDismissed());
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

  const allProjects = React.useMemo(
    () => studioProjects.map(studioItemToProject),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [studioProjects, metaTick],
  );

  function handleDismissDemo() {
    dismissDemo();
    setShowDemo(false);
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

  // Map phase to filter status
  function phaseToFilter(phase: Phase): FilterStatus {
    if (phase === "Deliver") return "Completed";
    if (phase === "Discovery") return "Draft";
    return "Active";
  }

  // Filter + search
  const filteredProjects = allProjects.filter((p) => {
    if (filter !== "All" && phaseToFilter(p.phase) !== filter) return false;
    if (
      searchQuery &&
      !p.name.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !p.client.toLowerCase().includes(searchQuery.toLowerCase())
    )
      return false;
    return true;
  });

  // Counts for filter pills
  const counts = {
    All: allProjects.length,
    Draft: allProjects.filter((p) => phaseToFilter(p.phase) === "Draft").length,
    Active: allProjects.filter((p) => phaseToFilter(p.phase) === "Active")
      .length,
    Completed: allProjects.filter(
      (p) => phaseToFilter(p.phase) === "Completed"
    ).length,
  };

  const isLoadingEmpty = loading && studioProjects.length === 0 && !showDemo;
  const isEmpty = !loading && studioProjects.length === 0 && !showDemo;

  return (
    <>
      <div className="relative z-10 mx-auto max-w-[860px] animate-in fade-in slide-in-from-bottom-2 pt-16 pb-16 duration-300 ease-out">
        {/* ── Header ── */}
        <div className="mb-8 flex items-start justify-between">
          <div>
            <span className="mono-kicker mb-3 block">Studio OS</span>
            <h1 className="font-serif text-[28px] font-normal tracking-[-0.02em] text-text-primary leading-[1.1]">
              Projects
            </h1>
            <p className="mt-2 text-[14px] text-text-secondary leading-relaxed">
              Each project is a self-contained workspace — references, palette,
              typography, and canvas in one room.
            </p>
          </div>
          <button
            type="button"
            onClick={openModal}
            className="flex shrink-0 items-center gap-1.5 rounded-[4px] bg-accent px-4 py-2 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-accent-hover"
          >
            <Plus size={14} strokeWidth={2} />
            New Project
          </button>
        </div>

        {/* ── Filter Bar ── */}
        {!isEmpty && !isLoadingEmpty ? (
          <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            {/* Status pills */}
            <div className="flex items-center gap-1.5">
              {(["All", "Draft", "Active", "Completed"] as FilterStatus[]).map(
                (status) => (
                  <FilterPill
                    key={status}
                    label={status}
                    active={filter === status}
                    count={counts[status]}
                    onClick={() => setFilter(status)}
                  />
                )
              )}
            </div>

            {/* Search */}
            <div className="relative">
              <Search
                size={14}
                strokeWidth={1.5}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                type="text"
                placeholder="Search projects..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-8 w-full rounded-[2px] border border-border bg-card-bg pl-8 pr-3 text-[13px] text-text-primary outline-none placeholder:text-text-muted transition-colors duration-150 focus:border-border-hover focus:ring-2 focus:ring-accent-light/40 sm:w-[200px]"
              />
            </div>
          </div>
        ) : null}

        {/* ── Loading State ── */}
        {isLoadingEmpty ? (
          <div className="flex items-center justify-center py-24">
            <p className="text-[13px] text-text-muted">Loading projects…</p>
          </div>
        ) : null}

        {/* ── Empty State ── */}
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center py-24">
            <LogoMarkMuted size={48} />
            <p className="mt-5 text-[14px] font-medium text-text-primary">
              No projects yet
            </p>
            <p className="mt-1 text-[13px] text-text-muted">
              Create your first project to start collecting references.
            </p>
            <button
              type="button"
              onClick={openModal}
              className="mt-5 flex items-center gap-1.5 rounded-[4px] bg-accent px-4 py-2 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-accent-hover"
            >
              <Plus size={14} strokeWidth={2} />
              Create Project
            </button>
          </div>
        ) : null}

        {/* ── Project List ── */}
        {!isEmpty && !isLoadingEmpty ? (
          <div className="flex flex-col gap-0.5">
            {loading && studioProjects.length === 0 ? (
              <p className="px-3 py-4 text-[13px] text-text-muted">Loading projects…</p>
            ) : null}

            {/* Demo project row */}
            <AnimatePresence>
              {showDemo ? (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2, ease: "easeOut" }}
                  className="overflow-hidden"
                >
                  <div className="group/row flex items-center gap-4 rounded-[4px] border border-transparent px-3 py-2.5 transition-all duration-150 ease-out hover:border-border hover:bg-card-bg/70">
                    <Link
                      href={`/canvas?project=${STARTER_CANVAS_PROJECT_ID}`}
                      onClick={() => {
                        persistStarterCanvas();
                      }}
                      className="flex flex-1 items-center gap-4 min-w-0"
                    >
                      {/* Demo thumbnail */}
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-border-hover bg-accent-light/20">
                        <span className="font-mono text-[9px] font-medium uppercase tracking-wider text-accent">
                          Demo
                        </span>
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[14px] font-medium text-text-primary">
                          Studio OS Demo
                        </span>
                        <span className="text-[11px] text-text-muted">
                          Explore the full workflow
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent" />
                        <span className="font-mono text-[11px] text-text-secondary">
                          Demo
                        </span>
                      </div>
                      <ArrowRight
                        size={14}
                        strokeWidth={1.5}
                        className="shrink-0 text-border transition-all duration-150 group-hover/row:translate-x-0.5 group-hover/row:text-accent"
                      />
                    </Link>
                    <button
                      type="button"
                      onClick={handleDismissDemo}
                      className="shrink-0 rounded-[4px] p-1.5 text-text-muted opacity-0 transition-all duration-150 hover:bg-surface-hover hover:text-text-secondary group-hover/row:opacity-100"
                      aria-label="Dismiss demo"
                    >
                      <Trash2 size={14} strokeWidth={1.5} />
                    </button>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* Project rows */}
            {filteredProjects.map((project) => (
              <ProjectRow
                key={project.convexProjectId ?? project.id}
                project={project}
                canDelete={!project.isDemo}
                onDelete={() => {
                  setDeleteError(null);
                  setProjectPendingDelete(project);
                }}
              />
            ))}

            {/* No results from filter */}
            {filteredProjects.length === 0 && allProjects.length > 0 ? (
              <div className="flex flex-col items-center py-16 text-center">
                <p className="text-[13px] text-text-muted">
                  No projects match{" "}
                  {searchQuery
                    ? `"${searchQuery}"`
                    : `the "${filter}" filter`}
                  .
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setFilter("All");
                    setSearchQuery("");
                  }}
                  className="mt-2 text-[13px] text-accent transition-opacity hover:opacity-70"
                >
                  Clear filters
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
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
