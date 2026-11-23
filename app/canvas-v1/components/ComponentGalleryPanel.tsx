"use client";

import * as React from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  X, Layout, Columns2, Grid3x3, Quote, Award, Megaphone, PanelBottom, Trash2, Pencil, Box,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { DesignNodeIframePreview } from "./DesignNodeIframePreview";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  loadSavedComponents,
  deleteSavedComponent,
  createTemplateById,
  getTemplateList,
  type DesignComponent,
} from "@/lib/canvas/design-component-library";
import { cloneDesignNode } from "@/lib/canvas/design-node";
import { getBuiltinMasters } from "@/lib/canvas/component-builtins";
import type { ComponentMaster } from "@/lib/canvas/design-node";

const BUILTIN_ICONS: Record<string, React.ElementType> = {
  "builtin-hero": Layout,
  "builtin-split": Columns2,
  "builtin-features": Grid3x3,
  "builtin-quote": Quote,
  "builtin-proof": Award,
  "builtin-cta": Megaphone,
  "builtin-footer": PanelBottom,
};

type FilterTab = "all" | "templates" | "project" | "legacy";

type ComponentGalleryPanelProps = {
  isOpen: boolean;
  onClose: () => void;
};

export function ComponentGalleryPanel({ isOpen, onClose }: ComponentGalleryPanelProps) {
  const { state, dispatch } = useCanvas();
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<FilterTab>("all");
  const [legacy, setLegacy] = React.useState<DesignComponent[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameValue, setRenameValue] = React.useState("");

  const itemId = state.selection.activeItemId;

  const staticPrimitiveTemplates = React.useMemo(() => {
    return getTemplateList()
      .filter((t) => t.category === "Primitives")
      .map((t) => {
        const comp = createTemplateById(t.id);
        if (!comp) return null;
        return { id: t.id, name: t.name, category: t.category, node: comp.node };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);
  }, []);

  // Load legacy saved components when panel opens
  React.useEffect(() => {
    if (isOpen) setLegacy(loadSavedComponents());
  }, [isOpen]);

  // Escape to close
  React.useEffect(() => {
    if (!isOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  // Clear confirm state after 3s
  React.useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => clearTimeout(timer);
  }, [confirmDeleteId]);

  const builtinMasters: ComponentMaster[] = getBuiltinMasters();
  const userMasters: ComponentMaster[] = state.components.filter((c) => c.source === "user");

  const matchSearch = (name: string) =>
    !search || name.toLowerCase().includes(search.toLowerCase());

  // --- Insert handlers ---

  function handleInsertMaster(masterId: string) {
    if (!itemId) return;
    dispatch({ type: "INSERT_INSTANCE", itemId, masterId });
    onClose();
  }

  function handleLegacyInsert(savedComponent: DesignComponent) {
    if (!itemId) return;
    const cloned = cloneDesignNode(savedComponent.node);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatch({ type: "INSERT_SECTION", itemId, section: cloned as any });
    dispatch({
      type: "CREATE_MASTER",
      itemId,
      nodeId: cloned.id,
      name: savedComponent.name,
      category: savedComponent.category,
    });
    onClose();
  }

  /** DesignNode section templates from design-component-library (e.g. Primitives) — insert only, no master promotion. */
  function handleInsertDesignTemplate(templateId: string) {
    if (!itemId) return;
    const comp = createTemplateById(templateId);
    if (!comp) return;
    const cloned = cloneDesignNode(comp.node);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatch({ type: "INSERT_SECTION", itemId, section: cloned as any });
    onClose();
  }

  // --- Edit / rename / delete for user masters ---

  function handleEditMaster(masterId: string) {
    dispatch({ type: "ENTER_MASTER_EDIT", masterId });
    onClose();
  }

  function handleDeleteMaster(masterId: string) {
    if (confirmDeleteId === masterId) {
      dispatch({ type: "DELETE_MASTER", masterId });
      setConfirmDeleteId(null);
    } else {
      setConfirmDeleteId(masterId);
    }
  }

  function handleStartRename(master: ComponentMaster) {
    setRenamingId(master.id);
    setRenameValue(master.name);
  }

  function handleCommitRename(masterId: string) {
    const trimmed = renameValue.trim();
    if (trimmed) {
      dispatch({ type: "RENAME_MASTER", masterId, name: trimmed });
    }
    setRenamingId(null);
    setRenameValue("");
  }

  // --- Legacy delete ---

  function handleDeleteLegacy(id: string) {
    if (confirmDeleteId === id) {
      deleteSavedComponent(id);
      setLegacy((prev) => prev.filter((c) => c.id !== id));
      setConfirmDeleteId(null);
    } else {
      setConfirmDeleteId(id);
    }
  }

  if (!isOpen) return null;

  const showTemplates = filter === "all" || filter === "templates";
  const showProject = (filter === "all" || filter === "project") && userMasters.length > 0;
  const showLegacy = (filter === "all" || filter === "legacy") && legacy.length > 0;

  return (
    <motion.div
      initial={{ x: 320 }}
      animate={{ x: 0 }}
      exit={{ x: 320 }}
      transition={{ type: "spring", stiffness: 400, damping: 30 }}
      className="fixed right-0 top-0 bottom-0 z-40 flex w-80 flex-col border-l border-[var(--border-subtle)] bg-[var(--topbar-bg)]"
      style={{ contain: "strict", boxShadow: "var(--float-shadow)" }}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          Component Library
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/component-gallery"
            className="whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--accent-text)] hover:underline"
            onClick={onClose}
          >
            Full page
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close component library"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="flex shrink-0 flex-wrap gap-1 px-3.5 pt-2.5 pb-2">
        {(["all", "templates", "project", "legacy"] as FilterTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={cn(
              "h-6 cursor-pointer rounded-[4px] px-2 text-[11px] font-medium capitalize transition-colors",
              filter === tab
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="shrink-0 px-3.5 pb-2.5">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search components..."
          className="h-7 w-full rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)]"
        />
      </div>

      {/* Sections */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
        <div className="flex flex-col gap-4">

          {/* ── Templates (built-in masters) ── */}
          {showTemplates && (
            <div>
              <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Templates
              </div>
              <div className="flex flex-col gap-2">
                {builtinMasters
                  .filter((m) => matchSearch(m.name))
                  .map((m) => {
                    const Icon = BUILTIN_ICONS[m.id] ?? Layout;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleInsertMaster(m.id)}
                        className="flex w-full cursor-pointer flex-col gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]"
                      >
                        <DesignNodeIframePreview
                          node={m.tree}
                          height={76}
                          contentWidth={1200}
                          contentHeight={420}
                          title={`Preview: ${m.name}`}
                        />
                        <div className="flex items-start gap-2 px-1">
                          <Icon size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12px] font-medium text-[var(--text-primary)]">{m.name}</div>
                            <div className="mt-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">{m.category}</div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                {builtinMasters.filter((m) => matchSearch(m.name)).length === 0 && search && (
                  <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">No templates match &ldquo;{search}&rdquo;</p>
                )}
              </div>

              {staticPrimitiveTemplates.some((t) => matchSearch(t.name)) && (
                <div className="mt-4">
                  <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Primitives
                  </div>
                  <div className="flex flex-col gap-2">
                    {staticPrimitiveTemplates
                      .filter((t) => matchSearch(t.name))
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleInsertDesignTemplate(t.id)}
                          className="flex w-full cursor-pointer flex-col gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]"
                        >
                          <DesignNodeIframePreview
                            node={t.node}
                            height={64}
                            contentWidth={640}
                            contentHeight={220}
                            title={`Preview: ${t.name}`}
                          />
                          <div className="flex items-start gap-2 px-1">
                            <Box size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-[var(--text-primary)]">{t.name}</div>
                              <div className="mt-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">{t.category}</div>
                            </div>
                          </div>
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Project Components (user masters) ── */}
          {showProject && (
            <div>
              <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Project Components
              </div>
              <div className="flex flex-col gap-2">
                {userMasters
                  .filter((m) => matchSearch(m.name))
                  .map((m) => {
                    const isConfirming = confirmDeleteId === m.id;
                    const isRenaming = renamingId === m.id;
                    return (
                      <div
                        key={m.id}
                        className="group relative flex items-start gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-2.5 transition-colors hover:border-[var(--accent)]"
                      >
                        <button
                          type="button"
                          onClick={() => handleInsertMaster(m.id)}
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
                        >
                          <Layout size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                          <div className="min-w-0 flex-1">
                            {isRenaming ? (
                              <input
                                type="text"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") handleCommitRename(m.id);
                                  if (e.key === "Escape") { setRenamingId(null); setRenameValue(""); }
                                }}
                                onBlur={() => handleCommitRename(m.id)}
                                autoFocus
                                onClick={(e) => e.stopPropagation()}
                                className="h-6 w-full rounded-[2px] border border-[var(--accent)] bg-[var(--inspector-control-bg)] px-1.5 text-[12px] text-[var(--text-primary)] outline-none"
                              />
                            ) : (
                              <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">{m.name}</div>
                            )}
                            <div className="mt-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">{m.category}</div>
                          </div>
                        </button>

                        {/* Action buttons — visible on hover */}
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          {/* Edit master */}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleEditMaster(m.id); }}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--accent-text)]"
                            title="Edit master"
                          >
                            <Pencil size={12} strokeWidth={1.5} />
                          </button>
                          {/* Rename */}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleStartRename(m); }}
                            className="flex h-6 cursor-pointer items-center justify-center rounded-[4px] px-1 font-mono text-[10px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--accent-text)]"
                            title="Rename"
                          >
                            Aa
                          </button>
                          {/* Delete */}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleDeleteMaster(m.id); }}
                            className={cn(
                              "flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] px-1 text-[10px] transition-colors",
                              isConfirming
                                ? "bg-red-500/10 text-red-500"
                                : "text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                            )}
                            title={isConfirming ? "Click again to confirm" : "Delete"}
                          >
                            {isConfirming ? (
                              <span className="font-mono text-[10px]">Confirm?</span>
                            ) : (
                              <Trash2 size={12} strokeWidth={1.5} />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                {userMasters.filter((m) => matchSearch(m.name)).length === 0 && search && (
                  <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">No project components match &ldquo;{search}&rdquo;</p>
                )}
              </div>
            </div>
          )}

          {/* ── Legacy Library (localStorage) ── */}
          {showLegacy && (
            <div>
              <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Legacy Library
              </div>
              <div className="flex flex-col gap-2">
                {legacy
                  .filter((s) => matchSearch(s.name))
                  .map((s) => {
                    const isConfirming = confirmDeleteId === s.id;
                    return (
                      <div
                        key={s.id}
                        className="group relative flex items-start gap-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-2.5 transition-colors hover:border-[var(--accent)]"
                      >
                        <button
                          type="button"
                          onClick={() => handleLegacyInsert(s)}
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
                        >
                          <Layout size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">{s.name}</div>
                            {s.projectName && (
                              <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">{s.projectName}</div>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleDeleteLegacy(s.id); }}
                          className={cn(
                            "flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] px-1 text-[10px] opacity-0 transition-colors group-hover:opacity-100",
                            isConfirming
                              ? "!opacity-100 bg-red-500/10 text-red-500"
                              : "text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                          )}
                          title={isConfirming ? "Click again to confirm" : "Delete"}
                        >
                          {isConfirming ? (
                            <span className="font-mono">Confirm?</span>
                          ) : (
                            <Trash2 size={12} strokeWidth={1.5} />
                          )}
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* ── Empty states ── */}
          {(filter === "project") && userMasters.length === 0 && (
            <p className="py-4 text-center text-[11px] text-[var(--text-muted)]">
              Right-click any section and choose &ldquo;Save to Library&rdquo; to create project components.
            </p>
          )}
          {(filter === "legacy") && legacy.length === 0 && (
            <p className="py-4 text-center text-[11px] text-[var(--text-muted)]">
              No legacy saved components found.
            </p>
          )}
          {filter === "all" && builtinMasters.filter((m) => matchSearch(m.name)).length === 0 &&
            userMasters.filter((m) => matchSearch(m.name)).length === 0 &&
            legacy.filter((s) => matchSearch(s.name)).length === 0 && search && (
            <p className="py-4 text-center text-[11px] text-[var(--text-muted)]">
              No results for &ldquo;{search}&rdquo;
            </p>
          )}
        </div>
      </div>
    </motion.div>
  );
}
