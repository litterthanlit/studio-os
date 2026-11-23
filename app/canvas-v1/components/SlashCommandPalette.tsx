"use client";

import * as React from "react";
import * as ReactDOM from "react-dom";
import { motion } from "framer-motion";
import { Plus, LayoutGrid, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { SECTION_TEMPLATES } from "@/lib/canvas/section-library";

type SlashCommandPaletteProps = {
  anchorRef: React.RefObject<HTMLElement | null>;
  insertAtIndex: number;
  onOpenFullLibrary: (index: number) => void;
  onDismiss: () => void;
};

export function SlashCommandPalette({
  anchorRef,
  insertAtIndex,
  onOpenFullLibrary,
  onDismiss,
}: SlashCommandPaletteProps) {
  const { state, dispatch } = useCanvas();
  const itemId = state.selection.activeItemId;
  const menuRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState("");
  const [highlightIndex, setHighlightIndex] = React.useState(0);
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null);

  const filtered = query
    ? SECTION_TEMPLATES.filter((t) =>
        t.name.toLowerCase().includes(query.toLowerCase())
      )
    : SECTION_TEMPLATES;

  // Total items: filtered templates + Browse All + Generate (disabled)
  const totalItems = filtered.length + 1; // +1 for Browse All (Generate is disabled, not navigable)

  // Position the palette centered on the anchor, clamped to viewport
  React.useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    let top = rect.bottom + 4;
    let left = rect.left + rect.width / 2 - 125; // Center on anchor (250/2)

    setPos({ top, left });

    requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;
      const menuRect = menu.getBoundingClientRect();

      // Horizontal clamping
      if (left + menuRect.width > window.innerWidth - 8) {
        left = window.innerWidth - menuRect.width - 8;
      }
      if (left < 8) left = 8;

      // Vertical: if overflows bottom, show above anchor
      if (top + menuRect.height > window.innerHeight - 8) {
        top = rect.top - menuRect.height - 4;
      }

      setPos({ top, left });
    });
  }, [anchorRef]);

  // Auto-focus input
  React.useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  // Dismiss on click outside
  React.useEffect(() => {
    function handleMouseDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    }
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [onDismiss]);

  // Dismiss on Escape (with preventDefault so canvas keyboard hook skips it)
  React.useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onDismiss]);

  // Reset highlight when filter changes
  React.useEffect(() => {
    setHighlightIndex(0);
  }, [query]);

  function handleSelect(index: number) {
    if (index < filtered.length) {
      if (!itemId) return;
      const template = filtered[index];
      dispatch({ type: "INSERT_SECTION", itemId, index: insertAtIndex, section: template.createNodes() });
    } else {
      // Browse All
      onOpenFullLibrary(insertAtIndex);
    }
    onDismiss();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((i) => (i + 1) % totalItems);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((i) => (i - 1 + totalItems) % totalItems);
    } else if (e.key === "Enter") {
      e.preventDefault();
      handleSelect(highlightIndex);
    }
  }

  if (!pos) return null;

  const portalTarget =
    typeof document !== "undefined"
      ? (document.querySelector(".editor-shell") ?? document.body)
      : null;

  if (!portalTarget) return null;

  return ReactDOM.createPortal(
    <motion.div
      ref={menuRef}
      role="listbox"
      initial={{ opacity: 0, scale: 0.96, y: -3 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, y: -3 }}
      transition={{ duration: 0.1 }}
      style={{
        position: "fixed",
        top: pos.top,
        left: pos.left,
        zIndex: 50,
        boxShadow: "var(--float-shadow)",
      }}
      className="min-w-[232px] max-w-[280px] overflow-hidden rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)]"
    >
      {/* Search input */}
      <input
        ref={inputRef}
        type="text"
        value={`/${query}`}
        onChange={(e) => {
          const val = e.target.value;
          setQuery(val.startsWith("/") ? val.slice(1) : val);
        }}
        onKeyDown={handleKeyDown}
        className="h-8 w-full border-b border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        placeholder="/section name..."
      />

      {/* Template rows */}
      <div className="max-h-[260px] overflow-y-auto p-1">
        {filtered.length === 0 && (
          <div className="px-2 py-2 text-[11.5px] text-[var(--text-muted)]">
            No matching sections
          </div>
        )}

        {filtered.map((template, i) => (
          <button
            key={template.id}
            type="button"
            role="option"
            aria-selected={highlightIndex === i}
            className={cn(
              "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors",
              highlightIndex === i
                ? "bg-[var(--surface-hover)]"
                : "hover:bg-[var(--surface-hover)]"
            )}
            onMouseEnter={() => setHighlightIndex(i)}
            onClick={() => handleSelect(i)}
          >
            <Plus size={13} className="shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
            <span className="truncate">{template.name}</span>
          </button>
        ))}
      </div>

      {/* Separator + footer actions */}
      <div className="border-t border-[var(--border-subtle)] p-1">
        {/* Browse All */}
        <button
          type="button"
          role="option"
          aria-selected={highlightIndex === filtered.length}
          className={cn(
            "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors",
            highlightIndex === filtered.length
              ? "bg-[var(--surface-hover)]"
              : "hover:bg-[var(--surface-hover)]"
          )}
          onMouseEnter={() => setHighlightIndex(filtered.length)}
          onClick={() => handleSelect(filtered.length)}
        >
          <LayoutGrid size={13} className="shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
          <span>Browse All...</span>
        </button>

        {/* Generate (disabled) */}
        <button
          type="button"
          disabled
          className="flex h-7 w-full cursor-default items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-muted)] opacity-55"
        >
          <Sparkles size={13} className="shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
          <span>Generate...</span>
        </button>
      </div>
    </motion.div>,
    portalTarget
  );
}
