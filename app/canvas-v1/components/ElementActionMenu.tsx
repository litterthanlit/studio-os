"use client";

import * as React from "react";
import * as ReactDOM from "react-dom";
import { motion } from "framer-motion";
import { Sparkles, ImageUp, Plus, ChevronUp, ChevronDown, Copy, Trash2 } from "lucide-react";
import type { PageNode } from "@/lib/canvas/compose";

type ElementActionMenuProps = {
  node: PageNode;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  onEditWithAI: () => void;
  onReplaceImage: () => void;
  onAddSectionBelow: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDismiss: () => void;
  isFirstSection?: boolean;
  isLastSection?: boolean;
};

export function ElementActionMenu({
  node,
  anchorRef,
  onEditWithAI,
  onReplaceImage,
  onAddSectionBelow,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onDelete,
  onDismiss,
  isFirstSection,
  isLastSection,
}: ElementActionMenuProps) {
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null);

  const isSectionNode = node.type === "section";
  const isMediaNode = Boolean(node.content?.mediaUrl);

  // Position the menu below-right of anchor, clamped to viewport
  React.useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    let top = rect.bottom + 8;
    let left = rect.left;

    // Defer clamping to next frame so menuRef has dimensions
    requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;
      const menuRect = menu.getBoundingClientRect();
      if (left + menuRect.width > window.innerWidth - 8) {
        left = window.innerWidth - menuRect.width - 8;
      }
      if (top + menuRect.height > window.innerHeight - 8) {
        top = rect.top - menuRect.height - 8;
      }
      setPos({ top, left });
    });

    setPos({ top, left });
  }, [anchorRef]);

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

  // Dismiss on Escape
  React.useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onDismiss();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onDismiss]);

  if (!pos) return null;

  const portalTarget =
    typeof document !== "undefined"
      ? (document.querySelector(".editor-shell") ?? document.body)
      : null;

  if (!portalTarget) return null;

  const rowClass =
    "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50";
  const iconProps = { size: 13, className: "shrink-0 text-[var(--text-muted)]", strokeWidth: 1.5 };

  return ReactDOM.createPortal(
    <motion.div
      ref={menuRef}
      role="menu"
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
      className="min-w-[172px] max-w-[220px] rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] p-1"
    >
      {isMediaNode && (
        <button type="button" role="menuitem" className={rowClass} onClick={onReplaceImage}>
          <ImageUp {...iconProps} /> Replace Image
        </button>
      )}

      <button type="button" role="menuitem" className={rowClass} onClick={onEditWithAI}>
        <Sparkles {...iconProps} /> Edit With AI
      </button>

      {isSectionNode && (
        <>
          <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
          <button type="button" role="menuitem" className={rowClass} onClick={onAddSectionBelow}>
            <Plus {...iconProps} /> Add Section Below
          </button>
          {!isFirstSection && (
            <button type="button" role="menuitem" className={rowClass} onClick={onMoveUp}>
              <ChevronUp {...iconProps} /> Move Up
            </button>
          )}
          {!isLastSection && (
            <button type="button" role="menuitem" className={rowClass} onClick={onMoveDown}>
              <ChevronDown {...iconProps} /> Move Down
            </button>
          )}
          <button type="button" role="menuitem" className={rowClass} onClick={onDuplicate}>
            <Copy {...iconProps} /> Duplicate
          </button>
          <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-red-500 transition-colors hover:bg-red-500/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-500/40"
            onClick={onDelete}
          >
            <Trash2 size={13} strokeWidth={1.5} className="shrink-0 text-red-500" /> Delete
          </button>
        </>
      )}
    </motion.div>,
    portalTarget
  );
}
