"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { X, Layout, Award, Grid3x3, MessageSquareQuote, CreditCard, Megaphone, PanelBottom } from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { SECTION_TEMPLATES } from "@/lib/canvas/section-library";

const ICON_MAP: Record<string, React.ElementType> = {
  Layout,
  Award,
  Grid3x3,
  MessageSquareQuote,
  CreditCard,
  Megaphone,
  PanelBottom,
};

type SectionLibraryPanelProps = {
  isOpen: boolean;
  onClose: () => void;
  insertAtIndex?: number;
};

export function SectionLibraryPanel({
  isOpen,
  onClose,
  insertAtIndex,
}: SectionLibraryPanelProps) {
  const { state, dispatch } = useCanvas();
  const [search, setSearch] = React.useState("");

  const filtered = search
    ? SECTION_TEMPLATES.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()))
    : SECTION_TEMPLATES;

  const itemId = state.selection.activeItemId;

  // Escape to close
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function handleInsert(templateId: string) {
    if (!itemId) return;
    const template = SECTION_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;
    const section = template.createNodes();
    dispatch({ type: "INSERT_SECTION", itemId, index: insertAtIndex, section });
    onClose();
  }

  if (!isOpen) return null;

  return (
    <motion.div
      initial={{ x: -320 }}
      animate={{ x: 0 }}
      exit={{ x: -320 }}
      transition={{ type: "spring", stiffness: 400, damping: 30 }}
      className="fixed left-0 top-0 bottom-0 z-40 flex w-80 flex-col border-r border-[var(--border-subtle)] bg-[var(--topbar-bg)]"
      style={{ boxShadow: "var(--float-shadow)" }}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          Add Section
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close section library"
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          <X size={13} strokeWidth={1.5} />
        </button>
      </div>

      {/* Search */}
      <div className="shrink-0 px-3.5 pt-2.5 pb-2.5">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search sections..."
          className="h-7 w-full rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)]"
          autoFocus
        />
      </div>

      {/* Template cards */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
        <div className="flex flex-col gap-2">
          {filtered.map((template) => {
            const Icon = ICON_MAP[template.icon] ?? Layout;
            return (
              <button
                key={template.id}
                type="button"
                onClick={() => handleInsert(template.id)}
                className="flex w-full cursor-pointer items-start gap-2.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-2.5 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]"
              >
                <Icon size={15} strokeWidth={1.5} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">{template.name}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{template.description}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </motion.div>
  );
}
