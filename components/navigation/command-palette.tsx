"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  Folder,
  FolderOpen,
  FolderPlus,
  Moon,
  Search,
  Settings,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useNewProjectModal } from "@/components/new-project-modal";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { relativeProjectTime } from "@/lib/studio-projects";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { springs, staggerContainer, staggerItem } from "@/lib/animations";

type ItemCategory = "recent" | "projects" | "actions";

type CommandAction =
  | { type: "open-project"; projectId: string }
  | { type: "navigate"; href: string }
  | { type: "new-project" }
  | { type: "toggle-theme" };

type CommandItem = {
  id: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  category: ItemCategory;
  action: CommandAction;
};

const RECENT_STORAGE_KEY = "studio-os-recent-commands";

const CATEGORY_LABELS: Record<ItemCategory, string> = {
  recent: "Recent",
  projects: "Projects",
  actions: "Actions",
};

function fuzzyScore(input: string, q: string): number {
  const text = input.toLowerCase();
  if (text === q) return 100;
  if (text.startsWith(q)) return 80;
  if (text.includes(q)) return 60;

  let qi = 0;
  for (let i = 0; i < text.length && qi < q.length; i += 1) {
    if (text[i] === q[qi]) qi += 1;
  }
  return qi === q.length ? 40 : 0;
}

function readRecentIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.map((item) => item?.id).filter((id) => typeof id === "string");
    return [...new Set(ids)].slice(0, 5);
  } catch {
    return [];
  }
}

function rememberCommand(item: CommandItem) {
  if (item.category === "recent") return;
  const previous = readRecentIds().filter((id) => id !== item.id);
  const recent = [item.id, ...previous.slice(0, 4)].map((id) => ({ id }));
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(recent));
  } catch {
    // Ignore storage write errors.
  }
}

export function CommandPalette({ showTrigger = true }: { showTrigger?: boolean }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const { openModal: openNewProjectModal } = useNewProjectModal();
  const convexReady = isConvexConfigured();

  const [open, setOpen] = React.useState(false);
  const { projects, signedIn } = useStudioProjects(open);
  const [mounted, setMounted] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [recentIds, setRecentIds] = React.useState<string[]>([]);
  const [selection, setSelectedKey] = React.useState("");

  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const openPalette = React.useCallback(() => {
    setMounted(true);
    setOpen(true);
    setQuery("");
    setSelectedKey("");
    setRecentIds(readRecentIds());
  }, []);

  const actions = React.useMemo<CommandItem[]>(
    () => [
      {
        id: "action-create-project",
        icon: FolderPlus,
        title: "Create project",
        subtitle: "Open project creation modal",
        category: "actions",
        action: { type: "new-project" },
      },
      {
        id: "action-go-projects",
        icon: FolderOpen,
        title: "Projects",
        subtitle: "Open Projects workspace",
        category: "actions",
        action: { type: "navigate", href: "/home" },
      },
      {
        id: "action-settings",
        icon: Settings,
        title: "Settings",
        subtitle: "Profile, theme, and connections",
        category: "actions",
        action: { type: "navigate", href: "/settings" },
      },
      {
        id: "action-toggle-theme",
        icon: resolvedTheme === "dark" ? Sun : Moon,
        title: "Toggle theme",
        subtitle:
          resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme",
        category: "actions",
        action: { type: "toggle-theme" },
      },
    ],
    [resolvedTheme]
  );

  const projectItems = React.useMemo<CommandItem[]>(
    () =>
      projects.map((project) => ({
        id: `project-${project.convexProjectId ?? project.id}`,
        icon: Folder,
        title: project.name,
        subtitle: `${relativeProjectTime(project.createdAt)}${
          !project.convexProjectId && convexReady && signedIn ? " · Local" : ""
        }`,
        category: "projects",
        action: { type: "open-project", projectId: project.id },
      })),
    [projects, convexReady, signedIn]
  );

  const recentItems = React.useMemo<CommandItem[]>(() => {
    // Resolve against current commands, never cached titles or navigation targets.
    if (!open || !recentIds.length) return [];
    const current = new Map([...actions, ...projectItems].map((item) => [item.id, item]));
    return recentIds.flatMap((id) => {
      const item = current.get(id);
      return item ? [{ ...item, id: `recent-${id}`, category: "recent" as const }] : [];
    });
  }, [actions, open, projectItems, recentIds]);

  const filtered = React.useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) {
      return {
        recent: recentItems,
        projects: projectItems.slice(0, 6),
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
      actions: matches(actions),
    };
  }, [actions, projectItems, query, recentItems]);

  const groups = React.useMemo(
    () =>
      [
        { category: "recent" as const, items: filtered.recent },
        { category: "projects" as const, items: filtered.projects },
        { category: "actions" as const, items: filtered.actions },
      ].filter((group) => group.items.length > 0),
    [filtered]
  );

  const selectionOrder = React.useMemo(
    () => groups.flatMap((g) => g.items),
    [groups]
  );

  const selectedKey = selectionOrder.some((item) => item.id === selection)
    ? selection
    : selectionOrder[0]?.id ?? "";

  const runAction = React.useCallback(
    (action: CommandAction) => {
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
        router.push(`/canvas?project=${encodeURIComponent(action.projectId)}`);
      }
    },
    [openNewProjectModal, resolvedTheme, router, setTheme]
  );

  const runItem = React.useCallback(
    (item: CommandItem) => {
      rememberCommand(item);
      runAction(item.action);
    },
    [runAction]
  );

  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) setOpen(false);
        else openPalette();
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
          runItem(active);
        }
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, openPalette, runItem, selectedKey, selectionOrder]);

  React.useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  React.useEffect(() => {
    if (!open || !listRef.current || !selectedKey) return;
    const el = listRef.current.querySelector(`[data-item-id="${selectedKey}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open, selectedKey]);

  return (
    <>
      {showTrigger ? (
        <button
          type="button"
          onClick={openPalette}
          aria-label="Search (⌘K)"
          className="flex items-center justify-start gap-2 rounded-[4px] border border-border bg-card-bg px-2.5 py-1.5 text-text-muted transition-[border-color,color] duration-200 ease-out hover:border-border-hover hover:text-text-primary"
        >
          <Search size={16} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
          <kbd className="rounded-[2px] border border-border bg-surface-hover px-1.5 py-0.5 font-mono text-[9px] text-text-muted">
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
                  className="fixed inset-0 z-40 bg-black/50"
                  onClick={() => setOpen(false)}
                />
                <motion.div
                  key="modal"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={springs.snappy}
                  className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[15vh]"
                  onClick={() => setOpen(false)}
                >
                  <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 12 }}
                    transition={{ type: "spring", stiffness: 420, damping: 32, duration: 0.2 }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-w-[600px] overflow-hidden surface-overlay rounded-dialog transition-colors duration-200"
                    style={{
                      boxShadow:
                        "0 24px 64px rgba(0,0,0,0.28), 0 6px 20px rgba(0,0,0,0.14)",
                    }}
                  >
                    <div className="flex items-center gap-2 border-b border-border px-3.5">
                      <Search
                        size={16}
                        strokeWidth={1.8}
                        aria-hidden="true"
                        className="shrink-0 text-text-muted"
                      />
                      <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search projects or actions..."
                        className="h-12 w-full bg-transparent px-1 text-[14px] text-text-primary outline-none placeholder:text-text-muted"
                      />
                    </div>

                    <motion.div
                      ref={listRef}
                      initial="hidden"
                      animate="visible"
                      variants={staggerContainer}
                      className="max-h-[60vh] overflow-y-auto py-2"
                    >
                      {groups.length === 0 ? (
                        <div className="px-4 py-6 text-center text-[13px] text-text-muted">
                          No matching projects or actions
                        </div>
                      ) : (
                        groups.map((group) => {
                          return (
                            <motion.div
                              key={group.category}
                              variants={staggerItem}
                              className="mt-2 border-t border-border-subtle pt-2 mb-2 last:mb-0 first:mt-0 first:border-t-0 first:pt-0"
                            >
                              <div className="px-3.5 pt-1 pb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-text-muted">
                                {CATEGORY_LABELS[group.category]}
                              </div>
                              <motion.div variants={staggerContainer}>
                                {group.items.map((item) => {
                                  const Icon = item.icon;
                                  const isSelected = selectedKey === item.id;
                                  return (
                                    <motion.button
                                      key={item.id}
                                      type="button"
                                      data-item-id={item.id}
                                      variants={staggerItem}
                                      onClick={() => runItem(item)}
                                      onMouseEnter={() => setSelectedKey(item.id)}
                                      className={`flex w-full items-center gap-3 border-l-2 py-2 pl-3 pr-3.5 text-left transition-colors duration-150 ease-out active:opacity-95 ${
                                        isSelected
                                          ? "border-l-accent bg-surface-hover"
                                          : "border-l-transparent hover:bg-surface-hover/70"
                                      }`}
                                    >
                                      <Icon
                                        size={16}
                                        strokeWidth={1.8}
                                        aria-hidden="true"
                                        className={`shrink-0 transition-colors duration-100 ${
                                          isSelected ? "text-accent-text" : "text-text-primary"
                                        }`}
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="truncate text-[13px] font-medium text-text-primary">
                                          {item.title}
                                        </div>
                                        {item.subtitle ? (
                                          <div className="truncate text-[11px] text-text-muted">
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
                        })
                      )}
                    </motion.div>

                    <div className="flex items-center justify-between border-t border-border px-3.5 py-2">
                      <div className="flex items-center gap-3 text-[10px] text-text-muted">
                        <span className="flex items-center gap-1">
                          <kbd className="rounded-[2px] border border-border bg-surface-hover px-1 py-0.5 font-mono text-[9px] text-text-secondary">
                            ↑↓
                          </kbd>
                          Navigate
                        </span>
                        <span className="flex items-center gap-1">
                          <kbd className="rounded-[2px] border border-border bg-surface-hover px-1 py-0.5 font-mono text-[9px] text-text-secondary">
                            ↵
                          </kbd>
                          Select
                        </span>
                        <span className="flex items-center gap-1">
                          <kbd className="rounded-[2px] border border-border bg-surface-hover px-1 py-0.5 font-mono text-[9px] text-text-secondary">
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
