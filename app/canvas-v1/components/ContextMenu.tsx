"use client";

import * as React from "react";
import * as ReactDOM from "react-dom";
import { motion } from "framer-motion";
import {
  Sparkles,
  Copy,
  ChevronUp,
  ChevronDown,
  Clipboard,
  ClipboardPaste,
  Trash2,
  Type,
  ImageUp,
} from "lucide-react";
import type { PageNode } from "@/lib/canvas/compose";

type ContextMenuProps = {
  node: PageNode;
  position: { x: number; y: number };
  onEditText?: () => void;
  onEditWithAI: () => void;
  onReplaceImage?: () => void;
  onDuplicate: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onCopyStyle: () => void;
  onPasteStyle: () => void;
  onDelete: () => void;
  onDismiss: () => void;
  isFirstSection?: boolean;
  isLastSection?: boolean;
};

function isTextNode(node: PageNode) {
  return node.type === "heading" || node.type === "paragraph" || node.type === "button";
}

function isMediaNode(node: PageNode) {
  return Boolean(node.content?.mediaUrl);
}

export function ContextMenu({
  node,
  position,
  onEditText,
  onEditWithAI,
  onReplaceImage,
  onDuplicate,
  onMoveUp,
  onMoveDown,
  onCopyStyle,
  onPasteStyle,
  onDelete,
  onDismiss,
  isFirstSection,
  isLastSection,
}: ContextMenuProps) {
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [clampedPosition, setClampedPosition] = React.useState(position);
  const textNode = isTextNode(node);
  const mediaNode = isMediaNode(node);

  React.useLayoutEffect(() => {
    setClampedPosition(position);

    const frame = requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;

      const rect = menu.getBoundingClientRect();
      const left = Math.min(
        Math.max(position.x, 8),
        Math.max(8, window.innerWidth - rect.width - 8)
      );
      const top = Math.min(
        Math.max(position.y, 8),
        Math.max(8, window.innerHeight - rect.height - 8)
      );

      setClampedPosition({ x: left, y: top });
    });

    return () => cancelAnimationFrame(frame);
  }, [position]);

  React.useEffect(() => {
    function handleMouseDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onDismiss();
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onDismiss]);

  const rowClass =
    "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50";
  const shortcutClass = "ml-auto font-mono text-[10px] text-[var(--text-muted)]";
  const iconProps = { size: 13, className: "shrink-0 text-[var(--text-muted)]", strokeWidth: 1.5 };

  const runAction = (action: () => void) => () => {
    action();
    onDismiss();
  };

  const portalTarget =
    typeof document !== "undefined"
      ? (document.querySelector(".editor-shell") ?? document.body)
      : null;

  if (!portalTarget) return null;

  return ReactDOM.createPortal(
    <motion.div
      ref={menuRef}
      role="menu"
      data-studio-context-menu-open="true"
      initial={{ opacity: 0, scale: 0.96, y: -3 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, y: -3 }}
      transition={{ duration: 0.1 }}
      style={{
        position: "fixed",
        left: clampedPosition.x,
        top: clampedPosition.y,
        zIndex: 50,
        boxShadow: "var(--float-shadow)",
      }}
      className="min-w-[192px] max-w-[240px] rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] p-1"
    >
      {textNode ? (
        <button
          type="button"
          role="menuitem"
          className={rowClass}
          onClick={runAction(onEditText ?? (() => {}))}
        >
          <Type {...iconProps} />
          Edit Text
          <span className={shortcutClass}>Enter</span>
        </button>
      ) : mediaNode ? (
        <button
          type="button"
          role="menuitem"
          className={rowClass}
          onClick={runAction(onReplaceImage ?? (() => {}))}
        >
          <ImageUp {...iconProps} />
          Replace Image
        </button>
      ) : null}

      <button type="button" role="menuitem" className={rowClass} onClick={runAction(onEditWithAI)}>
        <Sparkles {...iconProps} />
        Edit With AI
      </button>

      <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />

      <button type="button" role="menuitem" className={rowClass} onClick={runAction(onDuplicate)}>
        <Copy {...iconProps} />
        Duplicate
        <span className={shortcutClass}>⌘D</span>
      </button>

      {!textNode && !mediaNode ? (
        <>
          {!isFirstSection && onMoveUp ? (
            <button type="button" role="menuitem" className={rowClass} onClick={runAction(onMoveUp)}>
              <ChevronUp {...iconProps} />
              Move Up
              <span className={shortcutClass}>⌘[</span>
            </button>
          ) : null}
          {!isLastSection && onMoveDown ? (
            <button type="button" role="menuitem" className={rowClass} onClick={runAction(onMoveDown)}>
              <ChevronDown {...iconProps} />
              Move Down
              <span className={shortcutClass}>⌘]</span>
            </button>
          ) : null}
          <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />
        </>
      ) : null}

      <button type="button" role="menuitem" className={rowClass} onClick={runAction(onCopyStyle)}>
        <Clipboard {...iconProps} />
        Copy Style
        <span className={shortcutClass}>⌥⌘C</span>
      </button>

      <button type="button" role="menuitem" className={rowClass} onClick={runAction(onPasteStyle)}>
        <ClipboardPaste {...iconProps} />
        Paste Style
        <span className={shortcutClass}>⌥⌘V</span>
      </button>

      <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        role="menuitem"
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[4px] px-2 text-left text-[11.5px] text-[var(--destructive)] transition-colors hover:bg-[var(--destructive)]/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--destructive)]/40"
        onClick={runAction(onDelete)}
      >
        <Trash2 size={13} strokeWidth={1.5} className="shrink-0 text-[var(--destructive)]" />
        Delete
        <span className="ml-auto font-mono text-[10px] text-[var(--destructive)]/70">⌫</span>
      </button>
    </motion.div>,
    portalTarget
  );
}
