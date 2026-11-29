"use client";

import * as React from "react";
import { Check, CheckCheck, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import type { CommentReply, NoteItem } from "@/lib/canvas/unified-canvas-state";

type CanvasCommentPinProps = {
  item: NoteItem;
  indexNumber: number;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
};

function makeReplyId(): string {
  return `reply-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Numbered Figma-style pinned canvas comment thread backed by `NoteItem` (`variant: "comment"`).
 * Counter-scaled so pin markers stay a crisp 28×28 at any canvas zoom.
 */
export const CanvasCommentPin = React.memo(function CanvasCommentPin({
  item,
  indexNumber,
  isOpen,
  onOpenChange,
  onPointerDown,
}: CanvasCommentPinProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / Math.max(zoom, 0.25);

  const [draft, setDraft] = React.useState(item.text || "");
  const [replyDraft, setReplyDraft] = React.useState("");
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const downPtRef = React.useRef<{ x: number; y: number } | null>(null);

  const isEmptyNew = !item.text.trim();
  const replies = item.replies ?? [];

  React.useEffect(() => {
    if (isOpen && isEmptyNew) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen, isEmptyNew]);

  const handleSaveInitial = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      dispatch({ type: "REMOVE_ITEM", itemId: item.id });
      onOpenChange(false);
      return;
    }
    dispatch({ type: "PUSH_HISTORY", description: "Added canvas comment" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: {
        text: trimmed,
        createdAt: item.createdAt ?? Date.now(),
        author: item.author ?? "Designer",
      },
    });
  };

  const handleAddReply = () => {
    const trimmed = replyDraft.trim();
    if (!trimmed) return;
    const nextReply: CommentReply = {
      id: makeReplyId(),
      author: "Designer",
      text: trimmed,
      createdAt: Date.now(),
    };
    dispatch({ type: "PUSH_HISTORY", description: "Replied to canvas comment" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { replies: [...replies, nextReply] },
    });
    setReplyDraft("");
  };

  const handleToggleResolve = () => {
    dispatch({
      type: "PUSH_HISTORY",
      description: item.resolved ? "Reopened comment" : "Resolved comment",
    });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { resolved: !item.resolved },
    });
  };

  const handleDelete = () => {
    dispatch({ type: "PUSH_HISTORY", description: "Deleted comment" });
    dispatch({ type: "REMOVE_ITEM", itemId: item.id });
    onOpenChange(false);
  };

  return (
    <div
      data-canvas-item-id={item.id}
      data-comment-pin={indexNumber}
      style={{
        position: "absolute",
        left: item.x,
        top: item.y,
        width: 28,
        height: 28,
        zIndex: isOpen ? 99998 : item.zIndex,
        transformOrigin: "bottom left",
        transform: `translate(0, -100%) scale(${invZoom})`,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Pin marker */}
      <button
        type="button"
        aria-label={`Comment #${indexNumber}${item.resolved ? " (resolved)" : ""}`}
        aria-expanded={isOpen}
        onPointerDown={(e) => {
          downPtRef.current = { x: e.clientX, y: e.clientY };
          onPointerDown?.(e, item.id, item.x, item.y);
        }}
        onClick={(e) => {
          e.stopPropagation();
          const downPt = downPtRef.current;
          if (downPt && Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 4) {
            return;
          }
          dispatch({ type: "SELECT_ITEM", itemId: item.id });
          onOpenChange(!isOpen);
        }}
        className={cn(
          "flex size-7 cursor-pointer items-center justify-center rounded-t-full rounded-br-full rounded-bl-[3px] border text-[11px] font-semibold shadow-[0_6px_16px_rgba(0,0,0,0.36)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]",
          item.resolved
            ? "border-white/30 bg-[#10B981] text-white"
            : isSelected || isOpen
              ? "border-white bg-[#4B57DB] text-white"
              : "border-white/25 bg-[#24242A] text-white",
        )}
      >
        {item.resolved ? <Check size={13} strokeWidth={2.4} /> : indexNumber}
      </button>

      {/* Thread popover */}
      {isOpen && (
        <div
          role="dialog"
          aria-label={`Comment thread #${indexNumber}`}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              if (isEmptyNew) {
                dispatch({ type: "REMOVE_ITEM", itemId: item.id });
              }
              onOpenChange(false);
            }
          }}
          className="absolute top-0 left-9 z-50 w-[276px] rounded-[10px] border border-[var(--dock-border)] bg-[var(--dock-bg)] p-3 text-[12px] text-[var(--text-primary)]"
          style={{ boxShadow: "var(--dock-shadow)" }}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              #{indexNumber} · {item.resolved ? "Resolved" : "Comment"}
            </span>
            <div className="flex items-center gap-1">
              {!isEmptyNew && (
                <button
                  type="button"
                  title={item.resolved ? "Reopen comment" : "Resolve comment"}
                  aria-label={item.resolved ? "Reopen comment" : "Resolve comment"}
                  onClick={handleToggleResolve}
                  className={cn(
                    "flex size-6 cursor-pointer items-center justify-center rounded-[5px] transition-colors",
                    item.resolved
                      ? "bg-[#10B981]/15 text-[#10B981]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]",
                  )}
                >
                  <CheckCheck size={13} />
                </button>
              )}
              <button
                type="button"
                title="Delete comment"
                aria-label="Delete comment"
                onClick={handleDelete}
                className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[#EF4444]"
              >
                <Trash2 size={13} />
              </button>
              <button
                type="button"
                title="Close"
                aria-label="Close comment"
                onClick={() => {
                  if (isEmptyNew) {
                    dispatch({ type: "REMOVE_ITEM", itemId: item.id });
                  }
                  onOpenChange(false);
                }}
                className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {isEmptyNew ? (
            <div className="space-y-2">
              <textarea
                ref={inputRef}
                rows={3}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Add a comment for designers or agents..."
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSaveInitial();
                  }
                }}
                className="w-full resize-none rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 py-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] outline-none focus:border-[var(--accent)]"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={handleSaveInitial}
                  disabled={!draft.trim()}
                  className="h-7 cursor-pointer rounded-[6px] bg-[var(--accent)] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Post
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div>
                <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                  {item.author ?? "Designer"}
                </div>
                <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-snug text-[var(--text-primary)]">
                  {item.text}
                </p>
              </div>

              {replies.length > 0 && (
                <div className="space-y-2 border-t border-[var(--inspector-divider,var(--border-subtle))] pt-2">
                  {replies.map((r) => (
                    <div key={r.id}>
                      <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                        {r.author}
                      </div>
                      <p className="whitespace-pre-wrap text-[11.5px] leading-snug text-[var(--text-secondary)]">
                        {r.text}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-1.5 border-t border-[var(--inspector-divider,var(--border-subtle))] pt-2">
                <input
                  type="text"
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder="Reply..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddReply();
                    }
                  }}
                  className="h-7 min-w-0 flex-1 rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={!replyDraft.trim()}
                  onClick={handleAddReply}
                  className="h-7 cursor-pointer rounded-[6px] bg-[var(--dock-well-bg)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--dock-well-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Reply
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
