"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  SearchIcon,
  ProjectsIcon,
  PaletteIcon,
  ZapIcon,
} from "@/components/ui/icon";
import { AnimatePresence, motion } from "framer-motion";
import { useNewProjectModal } from "@/components/new-project-modal";
import { PROJECTS as STATIC_PROJECTS } from "@/app/(dashboard)/projects/projects-data";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { springs, staggerContainer, staggerItem } from "@/lib/animations";

type ItemCategory = "recent" | "projects" | "sections" | "actions";

type CommandAction =
  | { type: "open-project"; projectId: string }
  | { type: "open-section"; projectId: string; sectionId: string }
  | { type: "navigate"; href: string }
  | { type: "new-project" }
  | { type: "toggle-theme" };

type CommandItem = {
  id: string;
  title: string;
  subtitle?: string;
  category: ItemCategory;
  action: CommandAction;
};

type RecentCommand = Pick<CommandItem, "id">;

const RECENT_STORAGE_KEY = "studio-os-recent-commands";

const SECTIONS: { id: string; label: string }[] = [
  { id: "board", label: "Board" },
  { id: "type", label: "Type" },
  { id: "palette", label: "Palette" },
  { id: "tasks", label: "Tasks" },
  { id: "overview", label: "Overview" },
];

const CATEGORY_LABELS: Record<ItemCategory, string> = {
  recent: "Recent",
  projects: "Projects",
  sections: "Sections",
  actions: "Actions",
};

const CATEGORY_ICONS: Record<ItemCategory, React.ComponentType<{ className?: string }>> = {
  recent: SearchIcon,
  projects: ProjectsIcon,
  sections: PaletteIcon,
  actions: ZapIcon,
};

function fuzzyScore(input: string, query: string): number {
  const text = input.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  if (text === q) return 100;
  if (text.startsWith(q)) return 80;
  if (text.includes(q)) return 60;

  let qi = 0;
  for (let i = 0; i < text.length && qi < q.length; i += 1) {
    if (text[i] === q[qi]) qi += 1;
  }
  return qi === q.length ? 40 : 0;
}

function scrollToSection(sectionId: string) {
  let tries = 0;
  const maxTries = 18;
  const tick = () => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
      return;
    }
    tries += 1;
    if (tries < maxTries) {
      window.setTimeout(tick, 120);
    }
  };
  tick();
}

function readRecentCommands(): RecentCommand[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentCommand[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => typeof item?.id === "string").map(({ id }) => ({ id }));
  } catch {
    return [];
  }
}

function rememberCommand(item: CommandItem) {
  if (item.category === "recent") return;
  const previous = readRecentCommands().filter(({ id }) => id !== item.id);
  const recent = [{ id: item.id }, ...previous.slice(0, 4)];
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(recent));
  } catch {
    // A full cache must not prevent navigation.
  }
}

export function CommandPalette({ showTrigger = true }: { showTrigger?: boolean }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const { openModal: openNewProjectModal } = useNewProjectModal();

  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const { projects, signedIn, loading } = useStudioProjects(open);
  const [recentCommands, setRecentCommands] = React.useState<RecentCommand[]>([]);
  const [selectedKey, setSelectedKey] = React.useState<string>("");

  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const availableProjects = React.useMemo(() => {
    if (!open || loading) return [];
    if (!signedIn && projects.length === 0) return STATIC_PROJECTS;
    return projects.map(({ id, name }) => ({ id, name, phase: "Discovery" }));
  }, [open, loading, projects, signedIn]);

  React.useEffect(() => {
    if (!open) return;
    setRecentCommands(readRecentCommands());
  }, [open]);

  const actions = React.useMemo<CommandItem[]>(
    () => [
      {
        id: "action-create-project",
        title: "Create project",
        subtitle: "Open project creation modal",
        category: "actions",
        action: { type: "new-project" },
      },
      {
        id: "action-toggle-theme",
        title: "Toggle theme",
        subtitle:
          resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme",
        category: "actions",
        action: { type: "toggle-theme" },
      },
      {
        id: "action-go-home",
        title: "Go home",
        subtitle: "Navigate to home",
        category: "actions",
        action: { type: "navigate", href: "/home" },
      },
      {
        id: "action-go-projects",
        title: "Go projects",
        subtitle: "Navigate to projects list",
        category: "actions",
        action: { type: "navigate", href: "/projects" },
      },
    ],
    [resolvedTheme]
  );

  const projectItems = React.useMemo<CommandItem[]>(
    () =>
      availableProjects.map((project) => ({
        id: `project-${project.id}`,
        title: project.name,
        subtitle: `${project.phase} project`,
        category: "projects",
        action: { type: "open-project", projectId: project.id },
      })),
    [availableProjects]
  );

  const sectionItems = React.useMemo<CommandItem[]>(
    () =>
      availableProjects.flatMap((project) =>
        SECTIONS.map((section) => ({
          id: `section-${project.id}-${section.id}`,
          title: `${project.name} → ${section.label}`,
          subtitle: `Jump to ${section.label}`,
          category: "sections" as const,
          action: {
            type: "open-section" as const,
            projectId: project.id,
            sectionId: section.id,
          },
        }))
      ),
    [availableProjects]
  );

  const recentItems = React.useMemo<CommandItem[]>(() => {
    // Never replay cached labels or navigation targets from a previous account.
    if (!open || !recentCommands.length) return [];
    const current = new Map([...actions, ...projectItems, ...sectionItems].map((item) => [item.id, item]));
    return recentCommands.flatMap(({ id }) => {
      const item = current.get(id);
      return item ? [{ ...item, id: `recent-${id}`, category: "recent" as const }] : [];
    });
  }, [actions, open, projectItems, recentCommands, sectionItems]);

  const filtered = React.useMemo(() => {
    const q = query.trim();
    if (!q) {
      return {
        recent: recentItems,
        projects: projectItems.slice(0, 6),
        sections: [] as CommandItem[],
        actions,
      };
    }

    function matches(items: CommandItem[], limit = items.length) {
      return items
        .map((item) => ({ item, score: fuzzyScore(`${item.title} ${item.subtitle ?? ""}`, q) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ item }) => item);
    }

    return {
      recent: [] as CommandItem[],
      projects: matches(projectItems, 8),
      sections: matches(sectionItems, 10),
      actions: matches(actions),
    };
  }, [actions, projectItems, query, recentItems, sectionItems]);

  const groups = React.useMemo(
    () =>
      [
        { category: "recent" as const, items: filtered.recent },
        { category: "projects" as const, items: filtered.projects },
        { category: "sections" as const, items: filtered.sections },
        { category: "actions" as const, items: filtered.actions },
      ].filter((group) => group.items.length > 0),
    [filtered]
  );

  const selectionOrder = React.useMemo(
    () => groups.flatMap((group) => group.items),
    [groups]
  );
  const runSelected = React.useEffectEvent((item: CommandItem) => runItem(item));

  React.useEffect(() => {
    if (selectionOrder.length === 0) {
      setSelectedKey("");
      return;
    }
    if (!selectionOrder.some((item) => item.id === selectedKey)) {
      setSelectedKey(selectionOrder[0].id);
    }
  }, [selectedKey, selectionOrder]);

  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
        setQuery("");
        return;
      }

      if (!open) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        return;
      }

      if (selectionOrder.length === 0) return;
      const idx = selectionOrder.findIndex((item) => item.id === selectedKey);

      if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = idx < 0 ? 0 : (idx + 1) % selectionOrder.length;
        setSelectedKey(selectionOrder[next].id);
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        const next =
          idx <= 0 ? selectionOrder.length - 1 : (idx - 1) % selectionOrder.length;
        setSelectedKey(selectionOrder[next].id);
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        const active = selectionOrder.find((item) => item.id === selectedKey);
        if (active) {
          runSelected(active);
        }
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, selectedKey, selectionOrder]);

  React.useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  React.useEffect(() => {
    if (!open || !listRef.current || !selectedKey) return;
    const el = listRef.current.querySelector(`[data-item-id="${selectedKey}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open, selectedKey]);

  function runAction(action: CommandAction) {
    if (action.type === "new-project") {
      setOpen(false);
      openNewProjectModal();
      return;
    }
    if (action.type === "toggle-theme") {
      const next = resolvedTheme === "dark" ? "light" : "dark";
      setTheme(next);
      if (typeof document !== "undefined") {
        document.documentElement.setAttribute("data-theme", next);
      }
      setOpen(false);
      return;
    }
    if (action.type === "navigate") {
      setOpen(false);
      router.push(action.href);
      return;
    }
    if (action.type === "open-project") {
      setOpen(false);
      router.push(`/projects/${action.projectId}`);
      return;
    }
    if (action.type === "open-section") {
      setOpen(false);
      router.push(`/projects/${action.projectId}`);
      scrollToSection(action.sectionId);
      return;
    }
  }

  function runItem(item: CommandItem) {
    rememberCommand(item);
    runAction(item.action);
  }

  return (
    <>
      {showTrigger ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Search (⌘K)"
          className="flex items-center justify-start gap-2 border border-[var(--border-primary)] bg-[var(--bg-primary)] px-2.5 py-1.5 text-[var(--text-tertiary)] transition-[border-color,color] duration-200 ease-out hover:border-[var(--text-tertiary)] hover:text-[var(--text-primary)] rounded-lg"
        >
          <SearchIcon className="h-3.5 w-3.5 shrink-0" bare />
          <kbd className="border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--text-tertiary)] rounded-sm">
            ⌘K
          </kbd>
        </button>
      ) : null}

      {mounted &&
        typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open ? (
              <React.Fragment key="command-palette">
                <motion.div
                  key="overlay"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={springs.snappy}
                  className="fixed inset-0 z-40 bg-black/60"
                  onClick={() => setOpen(false)}
                />
                <motion.div
                  key="modal"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={springs.snappy}
                  className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[15vh]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 16 }}
                    transition={{ type: "spring", stiffness: 400, damping: 30, duration: 0.25 }}
                    className="w-full max-w-[640px] border border-[var(--border-primary)] bg-[var(--card-bg)] rounded-[6px] transition-colors duration-300"
                    style={{ boxShadow: "0 32px 80px rgba(0,0,0,0.35), 0 8px 24px rgba(0,0,0,0.2), 0 0 0 1px rgba(255,255,255,0.04)" }}
                  >
                    <div className="flex items-center gap-2 border-b border-[var(--border-primary)] px-3 transition-colors duration-300">
                      <SearchIcon
                        className="h-4 w-4 shrink-0 text-[var(--text-tertiary)] transition-colors duration-300"
                        bare
                      />
                      <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search projects, sections and actions"
                        className="h-12 w-full bg-transparent px-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] rounded-lg transition-colors duration-300"
                      />
                    </div>

                    <motion.div
                      ref={listRef}
                      initial="hidden"
                      animate="visible"
                      variants={staggerContainer}
                      className="max-h-[62vh] overflow-y-auto py-2"
                    >
                      {groups.map((group) => {
                        const Icon = CATEGORY_ICONS[group.category];
                        return (
                          <motion.div key={group.category} variants={staggerItem} className="mb-3 last:mb-0 border-t border-[var(--border-subtle)] mt-2 pt-2 first:border-t-0 first:mt-0 first:pt-0">
                            <div className="px-3 pt-1 pb-0.5 text-[11px] font-sans uppercase tracking-[0.1em] font-medium text-[var(--text-tertiary)] transition-colors duration-300">
                              {CATEGORY_LABELS[group.category]}
                            </div>
                            <motion.div variants={staggerContainer}>
                              {group.items.map((item) => {
                                const isSelected = selectedKey === item.id;
                                return (
                                  <motion.button
                                    key={item.id}
                                    type="button"
                                    data-item-id={item.id}
                                    variants={staggerItem}
                                    onClick={() => runItem(item)}
                                    onMouseEnter={() => setSelectedKey(item.id)}
                                    className={`flex w-full items-center gap-3 py-2 pl-[10px] pr-3 text-left transition-[background-color,border-color,opacity] duration-150 ease-out border-l-2 active:opacity-95 ${
                                      isSelected
                                        ? "bg-[var(--bg-secondary)] border-l-[var(--accent)]"
                                        : "border-l-transparent hover:bg-[var(--bg-tertiary)]"
                                    }`}
                                  >
                                    <Icon className={`h-4 w-4 shrink-0 transition-colors duration-100 ${isSelected ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`} />
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-sm font-medium text-[var(--text-primary)] transition-colors duration-300">
                                        {item.title}
                                      </div>
                                      {item.subtitle ? (
                                        <div className="truncate text-[11px] text-[var(--text-tertiary)] transition-colors duration-300">
                                          {item.subtitle}
                                        </div>
                                      ) : null}
                                    </div>
                                  </motion.button>
                                );
                              })}
                            </motion.div>
                          </motion.div>
                        );
                      })}

                      {groups.length === 0 && (
                        <p className="px-3 py-2 text-xs text-text-tertiary">
                          {loading ? "Loading projects…" : "No matching commands"}
                        </p>
                      )}
                    </motion.div>

                    <div className="flex items-center justify-between border-t border-[var(--border-primary)] px-3 py-2 transition-colors duration-300">
                      <div className="flex items-center gap-3 text-[10px] text-[var(--text-tertiary)] transition-colors duration-300">
                        <span className="flex items-center gap-1">
                          <kbd className="border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-1 py-0.5 font-mono text-[9px] rounded-sm transition-colors duration-300">
                            ↑↓
                          </kbd>
                          Navigate
                        </span>
                        <span className="flex items-center gap-1">
                          <kbd className="border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-1 py-0.5 font-mono text-[9px] rounded-sm transition-colors duration-300">
                            ↵
                          </kbd>
                          Select
                        </span>
                        <span className="flex items-center gap-1">
                          <kbd className="border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-1 py-0.5 font-mono text-[9px] rounded-sm transition-colors duration-300">
                            esc
                          </kbd>
                          Close
                        </span>
                      </div>
                    </div>
                  </motion.div>
                </motion.div>
              </React.Fragment>
            ) : null}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}
