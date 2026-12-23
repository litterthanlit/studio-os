"use client";

import * as React from "react";
import {
  Check,
  Copy,
  Eye,
  ExternalLink,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { Id } from "@/convex/_generated/dataModel";
import { useFailedEmbedPick, useQueueEmbedOptionPick } from "@/lib/embed/embed-bridge-context";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  canQueueAgentDirection,
  formatAgentDirectionBrief,
  isOpenAgentDirection,
  MAX_AGENT_DIRECTION_PROMPT_CHARS,
  resolvePickedBrainstormOption,
} from "@/lib/canvas/agent-direction";
import {
  SKETCH_HIGHLIGHTER_OPACITY,
  buildSmoothSketchPathD,
} from "@/lib/canvas/sketch-path";
import {
  getEffectiveReferenceWeight,
  type AgentDirection,
  type AgentDirectionStatus,
  type DirectionMessage,
  type NoteItem,
  type ReferenceItem,
  type SketchItem,
} from "@/lib/canvas/unified-canvas-state";
import { useProjectDesignState } from "@/lib/canvas/use-project-design-state";
import { measureNextRowY } from "@/lib/canvas/idea-tree";
import { tryIdeasCommand, tryIdeasMessage } from "@/lib/verify/helper";
import { ApprovalPanel } from "./ApprovalPanel";
import { CopyText } from "./ApprovalWindow";
import { IconSketchBrush } from "./EditorIcons";

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "";
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function brainstormStatusMeta(status: AgentDirectionStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "pending":
      return {
        label: "Waiting",
        className: "bg-[var(--accent-subtle)] text-[var(--accent-text)]",
      };
    case "in_progress":
      return {
        label: "Working",
        className: "bg-[var(--accent-subtle)] text-[var(--accent-text)]",
      };
    case "options_ready":
      return {
        label: "Options ready",
        className: "bg-[#4B57DB]/15 text-[var(--accent-text)]",
      };
    case "picked":
      return {
        label: "Picked",
        className: "bg-[#4B57DB] text-white",
      };
    case "done":
      return {
        label: "Done",
        className: "bg-emerald-500/12 text-emerald-500",
      };
    case "dismissed":
      return {
        label: "Dismissed",
        className: "bg-[var(--surface-hover)] text-[var(--text-muted)]",
      };
  }
}

function SketchMiniThumbnail({ sketch }: { sketch: SketchItem }) {
  const width = Math.max(sketch.width, 1);
  const height = Math.max(sketch.height, 1);
  const maxDim = Math.max(width, height);
  const strokeBoost = Math.max(1.5, maxDim / 18);

  const { highlighters, inks } = React.useMemo(() => {
    const hi: Array<{ id: string; color: string; width: number; d: string }> = [];
    const ink: Array<{ id: string; color: string; width: number; d: string }> = [];
    for (const stroke of sketch.strokes) {
      const d = buildSmoothSketchPathD(stroke.points);
      if (!d) continue;
      const entry = {
        id: stroke.id,
        color: stroke.color,
        width: Math.max(stroke.strokeWidth, strokeBoost),
        d,
      };
      if (stroke.style === "highlighter") hi.push(entry);
      else ink.push(entry);
    }
    return { highlighters: hi, inks: ink };
  }, [sketch.strokes, strokeBoost]);

  return (
    <svg
      width={20}
      height={14}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--card-bg)]"
    >
      {highlighters.length > 0 && (
        <g opacity={SKETCH_HIGHLIGHTER_OPACITY}>
          {highlighters.map((s) => (
            <path
              key={s.id}
              d={s.d}
              fill="none"
              stroke={s.color}
              strokeWidth={s.width}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </g>
      )}
      {inks.map((s) => (
        <path
          key={s.id}
          d={s.d}
          fill="none"
          stroke={s.color}
          strokeWidth={s.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

export type BrainstormPanelProps = {
  projectId: string;
  activeDirectionId: string | null;
  onSelectDirectionId: (directionId: string | null) => void;
  initialAttachedSketchIds?: string[];
  onAttachedSketchIdsChange?: (ids: string[]) => void;
  onFocusItems?: (itemIds: string[]) => void;
  onSketchOver?: (itemId: string, directionId?: string) => void;
  onClose?: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
};

export function BrainstormPanel({
  projectId,
  activeDirectionId,
  onSelectDirectionId,
  initialAttachedSketchIds = [],
  onAttachedSketchIdsChange,
  onFocusItems,
  onSketchOver,
  onClose,
  textareaRef,
}: BrainstormPanelProps) {
  const { state, dispatch, agentPresence } = useCanvas();
  const queueEmbedOptionPick = useQueueEmbedOptionPick();
  const { convexProjectId } = useProjectDesignState(projectId);
  const { items, selection } = state;
  const agentDirections = React.useMemo(
    () => state.agentDirections ?? [],
    [state.agentDirections],
  );

  const [draft, setDraft] = React.useState("");
  const [uncontrolledDraftSketchIds, setUncontrolledDraftSketchIds] =
    React.useState<string[]>(() => initialAttachedSketchIds);
  const [sketchPickerOpen, setSketchPickerOpen] = React.useState(false);
  const [copyFeedback, setCopyFeedback] = React.useState<
    { directionId: string; manualBrief?: string } | null
  >(null);

  const timelineRef = React.useRef<HTMLDivElement>(null);

  // Single source of truth: when parent owns attached sketch IDs, read/write directly.
  const isControlledSketches = Boolean(onAttachedSketchIdsChange);
  const draftSketchIds = isControlledSketches
    ? initialAttachedSketchIds
    : uncontrolledDraftSketchIds;
  const setDraftSketchIds = React.useCallback(
    (next: string[] | ((prev: string[]) => string[])) => {
      if (onAttachedSketchIdsChange) {
        const resolved =
          typeof next === "function" ? next(initialAttachedSketchIds) : next;
        onAttachedSketchIdsChange(resolved);
      } else {
        setUncontrolledDraftSketchIds(next);
      }
    },
    [initialAttachedSketchIds, onAttachedSketchIdsChange],
  );

  React.useEffect(() => {
    if (!copyFeedback || copyFeedback.manualBrief) return;
    const timer = window.setTimeout(() => setCopyFeedback(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  const brainstormThreads = React.useMemo(() => {
    const all = agentDirections.filter((d) => d.kind === "brainstorm");
    const open = all.filter(isOpenAgentDirection);
    const activeResolved =
      activeDirectionId &&
      !open.some((d) => d.id === activeDirectionId)
        ? all.find((d) => d.id === activeDirectionId)
        : undefined;
    return activeResolved ? [activeResolved, ...open] : open;
  }, [agentDirections, activeDirectionId]);

  const activeDirection: AgentDirection | null = React.useMemo(() => {
    if (!activeDirectionId) return null;
    return agentDirections.find((d) => d.id === activeDirectionId) ?? null;
  }, [agentDirections, activeDirectionId]);

  const canvasSketches = React.useMemo(
    () => items.filter((i): i is SketchItem => i.kind === "sketch"),
    [items],
  );
  const sketchById = React.useMemo(
    () => new Map(canvasSketches.map((s) => [s.id, s])),
    [canvasSketches],
  );
  const itemIdsSet = React.useMemo(
    () => new Set(items.map((i) => i.id)),
    [items],
  );

  const activeReferences = React.useMemo(
    () =>
      items.filter(
        (i): i is ReferenceItem =>
          i.kind === "reference" && getEffectiveReferenceWeight(i) !== "muted",
      ),
    [items],
  );

  const unresolvedComments = React.useMemo(
    () =>
      items.filter(
        (i): i is NoteItem =>
          i.kind === "note" &&
          i.variant === "comment" &&
          !i.resolved &&
          i.text.trim().length > 0,
      ),
    [items],
  );

  const threadSketchIds = React.useMemo(
    () => activeDirection?.sketchItemIds ?? [],
    [activeDirection?.sketchItemIds],
  );
  const threadSketchIdSet = React.useMemo(
    () => new Set(threadSketchIds),
    [threadSketchIds],
  );

  const effectiveAttachedSketchIds = React.useMemo(() => {
    const merged = Array.from(new Set([...threadSketchIds, ...draftSketchIds]));
    return merged.filter((id) => sketchById.has(id));
  }, [draftSketchIds, sketchById, threadSketchIds]);

  const unattachedCanvasSketches = React.useMemo(
    () => canvasSketches.filter((s) => !effectiveAttachedSketchIds.includes(s.id)),
    [canvasSketches, effectiveAttachedSketchIds],
  );

  const failedPick = useFailedEmbedPick(activeDirection?.id);
  const pickedRound = React.useMemo(
    () => (activeDirection ? resolvePickedBrainstormOption(activeDirection) : null),
    [activeDirection],
  );

  const hasUnpickedArtifacts = React.useMemo(() => {
    if (!activeDirection || activeDirection.status !== "picked" || !pickedRound) {
      return false;
    }
    const { option: pickedOpt, options: roundOptions } = pickedRound;
    return roundOptions.some(
      (opt) =>
        opt.id !== pickedOpt.id &&
        Boolean(opt.artifactItemId) &&
        opt.artifactItemId !== pickedOpt.artifactItemId &&
        itemIdsSet.has(opt.artifactItemId!),
    );
  }, [activeDirection, itemIdsSet, pickedRound]);

  const threadId = activeDirection?.id;
  const messageCount = activeDirection?.messages?.length ?? 0;
  React.useEffect(() => {
    const timeline = timelineRef.current;
    const content = timeline?.firstElementChild;
    if (!timeline || !content) return;
    // A new thread starts with its question. Only a conversation starts at its end.
    if (!threadId) {
      timeline.scrollTop = 0;
      return;
    }
    // The approval loads after the thread opens, so follow the end until the builder scrolls.
    const follow = new ResizeObserver(() => {
      timeline.scrollTop = timeline.scrollHeight;
    });
    follow.observe(content);
    const stop = () => follow.disconnect();
    const takeOver = ["wheel", "pointerdown", "keydown"] as const;
    for (const type of takeOver) timeline.addEventListener(type, stop, { passive: true });
    return () => {
      stop();
      for (const type of takeOver) timeline.removeEventListener(type, stop);
    };
  }, [threadId, messageCount]);

  // Resolve target metadata when starting a new brainstorm
  const selectedItemId =
    selection.activeItemId ??
    (selection.selectedItemIds.length === 1 ? selection.selectedItemIds[0] : null);
  const selectedTargetItem = React.useMemo(
    () => (selectedItemId ? items.find((i) => i.id === selectedItemId) : undefined),
    [items, selectedItemId],
  );
  let targetName: string | undefined;
  if (selectedTargetItem) {
    if ("name" in selectedTargetItem && selectedTargetItem.name) {
      targetName = selectedTargetItem.name;
    } else if (selectedTargetItem.kind === "reference") {
      targetName = selectedTargetItem.title || "Reference";
    } else if (selectedTargetItem.kind === "note") {
      targetName = selectedTargetItem.variant === "comment" ? "Comment" : "Note";
    }
  }

  const trimmedDraft = draft.trim();
  const queueIssue =
    !activeDirection && !canQueueAgentDirection(agentDirections)
      ? "The queue is full. Finish or remove an open thread first."
      : trimmedDraft.length > MAX_AGENT_DIRECTION_PROMPT_CHARS
        ? `Message exceeds ${MAX_AGENT_DIRECTION_PROMPT_CHARS.toLocaleString()} characters.`
        : null;

  const handleSend = React.useCallback(() => {
    if (!trimmedDraft || queueIssue) return;
    const nowIso = new Date().toISOString();
    const activeRefIds = activeReferences.map((r) => r.id);

    if (!activeDirection) {
      const newId = uid("dir");
      const direction: AgentDirection = {
        id: newId,
        kind: "brainstorm",
        prompt: trimmedDraft,
        status: "pending",
        createdAt: nowIso,
        updatedAt: nowIso,
        ...(selectedTargetItem?.id
          ? {
              targetItemId: selectedTargetItem.id,
              nextRowY: measureNextRowY(items, selectedTargetItem.id),
            }
          : {}),
        ...(selection.selectedNodeId ? { targetNodeId: selection.selectedNodeId } : {}),
        ...(targetName ? { targetName } : {}),
        ...(effectiveAttachedSketchIds.length > 0
          ? { sketchItemIds: effectiveAttachedSketchIds }
          : {}),
        ...(activeRefIds.length > 0 ? { referenceItemIds: activeRefIds } : {}),
        ...(unresolvedComments.length > 0
          ? { commentIds: unresolvedComments.map((c) => c.id) }
          : {}),
      };
      dispatch({ type: "ADD_AGENT_DIRECTION", direction });
      onSelectDirectionId(newId);
      setDraft("");
      setDraftSketchIds([]);
      setSketchPickerOpen(false);
      return;
    }

    const newSketchAttachments = draftSketchIds.filter(
      (id) => sketchById.has(id) && !threadSketchIdSet.has(id),
    );
    const message: DirectionMessage = {
      id: uid("msg"),
      role: "user",
      text: trimmedDraft,
      createdAt: nowIso,
    };
    dispatch({
      type: "APPEND_DIRECTION_MESSAGE",
      directionId: activeDirection.id,
      message,
      status: "pending",
      ...(newSketchAttachments.length > 0
        ? { sketchItemIds: newSketchAttachments }
        : {}),
      ...(activeRefIds.length > 0 ? { referenceItemIds: activeRefIds } : {}),
    });
    setDraft("");
    setDraftSketchIds([]);
    setSketchPickerOpen(false);
  }, [
    activeDirection,
    activeReferences,
    dispatch,
    draftSketchIds,
    effectiveAttachedSketchIds,
    items,
    onSelectDirectionId,
    queueIssue,
    selectedTargetItem,
    selection.selectedNodeId,
    setDraftSketchIds,
    sketchById,
    targetName,
    threadSketchIdSet,
    trimmedDraft,
    unresolvedComments,
  ]);

  const handleQuestionClick = React.useCallback((question: string) => {
    const prefix = `Re: "${question}" — `;
    setDraft((prev) => {
      const clean = prev.trim();
      if (!clean) return prefix;
      return `${clean}\n${prefix}`;
    });
    setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 0);
  }, []);

  const handlePickOption = React.useCallback(
    (directionId: string, optionId: string, optionMessageId: string) => {
      dispatch({
        type: "PICK_BRAINSTORM_OPTION",
        directionId,
        optionId,
        optionMessageId,
        messageId: queueEmbedOptionPick?.({ directionId, optionId, pickedOptionMessageId: optionMessageId }),
      });
    },
    [dispatch, queueEmbedOptionPick],
  );

  const handleCleanupUnpicked = React.useCallback(() => {
    if (!activeDirection) return;
    dispatch({ type: "PUSH_HISTORY", description: "Clean up unpicked options" });
    dispatch({
      type: "CLEANUP_UNPICKED_OPTIONS",
      directionId: activeDirection.id,
    });
  }, [activeDirection, dispatch]);

  const handleCopyBrief = React.useCallback(async () => {
    if (!activeDirection) return;
    const commentMap = new Map(
      items
        .filter((i): i is NoteItem => i.kind === "note" && i.variant === "comment")
        .map((c) => [c.id, c]),
    );
    const linkedComments = (activeDirection.commentIds ?? [])
      .map((cid) => commentMap.get(cid))
      .filter((c): c is NoteItem => Boolean(c));
    const brief = formatAgentDirectionBrief({
      direction: activeDirection,
      projectId: convexProjectId ?? (projectId || undefined),
      comments: linkedComments,
    });
    try {
      await navigator.clipboard.writeText(brief);
      setCopyFeedback({ directionId: activeDirection.id });
    } catch {
      setCopyFeedback({ directionId: activeDirection.id, manualBrief: brief });
    }
  }, [activeDirection, convexProjectId, items, projectId]);

  const handleMarkDone = React.useCallback(() => {
    if (!activeDirection) return;
    dispatch({
      type: "UPDATE_AGENT_DIRECTION",
      directionId: activeDirection.id,
      changes: { status: "done" },
    });
  }, [activeDirection, dispatch]);

  const isWaitingForAgent =
    !activeDirection ||
    activeDirection.status === "pending" ||
    activeDirection.status === "in_progress";

  const manualBrief =
    activeDirection && copyFeedback?.directionId === activeDirection.id
      ? copyFeedback.manualBrief
      : undefined;
  const isCopied =
    Boolean(activeDirection) &&
    copyFeedback?.directionId === activeDirection?.id &&
    !manualBrief;

  return (
    <div
      data-brainstorm-panel="true"
      className="flex flex-col bg-[var(--topbar-bg)]"
    >
      {/* Thread switcher row */}
      <div className="flex items-center gap-1 overflow-x-auto bg-[var(--sidebar-bg)] px-2.5 py-1.5">
        {brainstormThreads.map((thread) => {
          const selected = activeDirection?.id === thread.id;
          const meta = brainstormStatusMeta(thread.status);
          return (
            <button
              key={thread.id}
              type="button"
              onClick={() => onSelectDirectionId(thread.id)}
              title={thread.prompt}
              className={cn(
                "flex h-6 max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] border px-2 text-[11px] transition-colors",
                selected
                  ? "border-[#4B57DB] bg-[var(--card-bg)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]",
              )}
            >
              <span className="truncate font-medium">{thread.prompt}</span>
              <span
                className={cn(
                  "shrink-0 rounded-[2px] px-1 py-[1px] font-mono text-[9px] leading-none",
                  meta.className,
                )}
              >
                {meta.label}
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => {
            onSelectDirectionId(null);
            setTimeout(() => textareaRef.current?.focus(), 0);
          }}
          className={cn(
            "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition-colors",
            !activeDirection
              ? "border-[#4B57DB] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
              : "border-[var(--border-subtle)] bg-[var(--card-bg)] text-[var(--text-secondary)] hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]",
          )}
        >
          <Plus size={11} strokeWidth={1.7} aria-hidden="true" />
          <span>New</span>
        </button>
      </div>

      {/* Attached context strip: sketches + Eyes references */}
      {(effectiveAttachedSketchIds.length > 0 ||
        unattachedCanvasSketches.length > 0 ||
        activeReferences.length > 0) && (
        <div className="bg-[var(--inspector-surface)] px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {effectiveAttachedSketchIds.map((sketchId) => {
              const sketch = sketchById.get(sketchId);
              if (!sketch) return null;
              const isDraftOnly = !threadSketchIdSet.has(sketchId);
              return (
                <div
                  key={sketchId}
                  className="inline-flex h-6 items-center gap-1.5 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] pl-1 pr-1.5 text-[10.5px] text-[var(--text-primary)]"
                >
                  <button
                    type="button"
                    onClick={() => onFocusItems?.([sketchId])}
                    title={`Focus ${sketch.name} on canvas`}
                    className="inline-flex cursor-pointer items-center gap-1.5 hover:text-[var(--accent-text)]"
                  >
                    <SketchMiniThumbnail sketch={sketch} />
                    <span className="max-w-[110px] truncate font-medium">
                      {sketch.name}
                    </span>
                  </button>
                  {isDraftOnly && (
                    <button
                      type="button"
                      aria-label={`Detach ${sketch.name}`}
                      onClick={() =>
                        setDraftSketchIds((prev) =>
                          prev.filter((id) => id !== sketchId),
                        )
                      }
                      className="flex size-3.5 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X size={10} strokeWidth={1.6} />
                    </button>
                  )}
                </div>
              );
            })}

            {unattachedCanvasSketches.length > 0 && (
              <button
                type="button"
                aria-expanded={sketchPickerOpen}
                onClick={() => setSketchPickerOpen((open) => !open)}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-dashed border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--text-primary)]"
              >
                <Plus size={10.5} strokeWidth={1.7} aria-hidden="true" />
                <span>Attach sketch</span>
              </button>
            )}

            {activeReferences.length > 0 && (
              <span
                className="ml-auto inline-flex h-6 items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-2 font-mono text-[10px] text-[var(--text-secondary)]"
                title="Active non-muted references and compiled taste travel with this brainstorm"
              >
                <Eye size={11} strokeWidth={1.6} className="text-[var(--accent-text)]" aria-hidden="true" />
                <span>
                  {activeReferences.length}{" "}
                  {activeReferences.length === 1 ? "ref" : "refs"} · Eyes active
                </span>
              </span>
            )}
          </div>

          {sketchPickerOpen && unattachedCanvasSketches.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1 pt-1.5">
              {unattachedCanvasSketches.map((sketch) => (
                <button
                  key={sketch.id}
                  type="button"
                  onClick={() => {
                    setDraftSketchIds((prev) =>
                      prev.includes(sketch.id) ? prev : [...prev, sketch.id],
                    );
                    if (unattachedCanvasSketches.length <= 1) {
                      setSketchPickerOpen(false);
                    }
                  }}
                  className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] pl-1 pr-2 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--text-primary)]"
                >
                  <SketchMiniThumbnail sketch={sketch} />
                  <span className="max-w-[110px] truncate">{sketch.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Multi-turn timeline */}
      <div ref={timelineRef} data-brainstorm-timeline="true" className="max-h-[260px] overflow-y-auto">
        <div className="space-y-2 px-3 py-2.5">
          {!activeDirection ? (
            <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-3 py-2.5">
              <p className="text-[13px] font-medium text-[var(--text-primary)]">
                What would you like to see differently?
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                Say it in your own words, or attach a sketch. Your agent puts two to
                four designs side by side on the canvas.
              </p>
              {convexProjectId && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <p className="min-w-0 flex-1 basis-[200px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    Or try ideas in your running app.
                  </p>
                  <CopyText
                    text={tryIdeasMessage(tryIdeasCommand(window.location.origin, convexProjectId))}
                    label="Copy message for your agent"
                    className="h-7 shrink-0 cursor-pointer rounded-[6px] px-2 text-[12px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                  />
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Opening prompt turn */}
              <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12px] font-medium text-[var(--text-primary)]">
                      You
                    </span>
                    {activeDirection.targetName && (
                      <span className="max-w-[160px] truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-1.5 py-[1px] font-mono text-[9.5px] text-[var(--text-secondary)]">
                        {activeDirection.targetName}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                    {relativeTime(activeDirection.createdAt)}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-[1.45] text-[var(--text-primary)]">
                  {activeDirection.prompt}
                </p>
              </div>

              {/* Thread messages */}
              {(activeDirection.messages ?? []).map((msg) => {
                const isUser = msg.role === "user";
                const authorName = isUser
                  ? "You"
                  : msg.authorLabel?.trim() || "Agent";
                return (
                  <div
                    key={msg.id}
                    data-brainstorm-message-id={msg.id}
                    className={cn(
                      "rounded-[6px] border px-2.5 py-2",
                      isUser
                        ? "border-[var(--border-subtle)] bg-[var(--inspector-control-bg)]"
                        : "border-[var(--border-control)] bg-[var(--card-bg)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          "text-[12px] font-medium",
                          isUser
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--accent-text)]",
                        )}
                      >
                        {authorName}
                      </span>
                      <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                        {relativeTime(msg.createdAt)}
                      </span>
                    </div>

                    {msg.understanding && (
                      <div className="mt-1.5 border-l-2 border-[#4B57DB] bg-[var(--accent-subtle)]/35 px-2 py-1.5">
                        <div className="text-[12px] text-[var(--accent-text)]">
                          What I understood
                        </div>
                        <p className="mt-0.5 whitespace-pre-wrap break-words text-[11.5px] leading-[1.4] text-[var(--text-secondary)]">
                          {msg.understanding}
                        </p>
                      </div>
                    )}

                    {msg.text && (
                      <p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-[1.45] text-[var(--text-primary)]">
                        {msg.text}
                      </p>
                    )}

                    {msg.questions && msg.questions.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {msg.questions.slice(0, 3).map((question) => (
                          <button
                            key={question}
                            type="button"
                            onClick={() => handleQuestionClick(question)}
                            title="Click to answer this question"
                            className="cursor-pointer rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2 py-1 text-left text-[11px] leading-snug text-[var(--text-secondary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--text-primary)]"
                          >
                            {question}
                          </button>
                        ))}
                      </div>
                    )}

                    {msg.options && msg.options.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {msg.options.map((opt) => {
                          const failed = failedPick?.pickedOptionMessageId === msg.id && failedPick.optionId === opt.id;
                          const isPicked = Boolean(
                            !failed && pickedRound &&
                              pickedRound.messageId === msg.id &&
                              pickedRound.option.id === opt.id,
                          );
                          const hasCanvasItem = Boolean(
                            opt.artifactItemId &&
                              itemIdsSet.has(opt.artifactItemId),
                          );
                          return (
                            <div
                              key={`${msg.id}:${opt.id}`}
                              data-brainstorm-drawer-option={opt.id}
                              data-brainstorm-drawer-message={msg.id}
                              className={cn(
                                "rounded-[4px] border px-2.5 py-2 transition-colors",
                                isPicked
                                  ? "border-[#4B57DB] bg-[var(--accent-subtle)]/35"
                                  : "border-[var(--border-subtle)] bg-[var(--inspector-control-bg)]",
                              )}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className={cn(
                                      "shrink-0 rounded-[2px] px-1.5 py-[2px] font-mono text-[9.5px] font-medium leading-none",
                                      isPicked
                                        ? "bg-[#4B57DB] text-white"
                                        : "bg-[var(--accent-subtle)] text-[var(--accent-text)]",
                                    )}
                                  >
                                    {opt.label}
                                  </span>
                                  <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                                    {opt.title}
                                  </span>
                                </div>
                              </div>

                              <p className="mt-1 text-[11px] leading-[1.4] text-[var(--text-secondary)]">
                                {opt.summary}
                              </p>
                              {opt.tradeoffs && (
                                <p className="mt-0.5 text-[10.5px] leading-[1.35] text-[var(--text-muted)]">
                                  Tradeoffs: {opt.tradeoffs}
                                </p>
                              )}

                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                {hasCanvasItem && opt.artifactItemId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onFocusItems?.([opt.artifactItemId!])
                                    }
                                    className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                                  >
                                    <ExternalLink size={10} strokeWidth={1.6} aria-hidden="true" />
                                    <span>View</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  aria-pressed={isPicked}
                                  onClick={() =>
                                    handlePickOption(activeDirection.id, opt.id, msg.id)
                                  }
                                  className={cn(
                                    "inline-flex h-5 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[10.5px] font-medium transition-colors",
                                    isPicked
                                      ? "bg-[#4B57DB] text-white hover:bg-[#3D49C7]"
                                      : "border border-[var(--border-control)] bg-[var(--card-bg)] text-[var(--text-primary)] hover:border-[#4B57DB] hover:text-[var(--accent-text)]",
                                  )}
                                >
                                  {isPicked && (
                                    <Check size={10} strokeWidth={2} aria-hidden="true" />
                                  )}
                                  <span aria-live="polite">{failed ? "Save failed · agent not notified · retry" : isPicked ? "Picked" : "Pick this"}</span>
                                </button>

                                {hasCanvasItem &&
                                  opt.artifactItemId &&
                                  onSketchOver && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onSketchOver(
                                          opt.artifactItemId!,
                                          activeDirection.id,
                                        )
                                      }
                                      className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                                    >
                                      <IconSketchBrush
                                        size={11}
                                        strokeWidth={1.1}
                                      />
                                      <span>Sketch over</span>
                                    </button>
                                  )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {msg.artifacts && msg.artifacts.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {msg.artifacts.map((art) => (
                          <button
                            key={`${art.itemId}:${art.kind}`}
                            type="button"
                            disabled={!itemIdsSet.has(art.itemId)}
                            onClick={() => onFocusItems?.([art.itemId])}
                            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-1.5 font-mono text-[9.5px] text-[var(--text-secondary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <ExternalLink size={9.5} strokeWidth={1.6} aria-hidden="true" />
                            <span className="max-w-[160px] truncate">
                              {art.label}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Keep only picked cleanup */}
              {hasUnpickedArtifacts && !failedPick && (
                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-surface)] px-2.5 py-1.5">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    Unpicked options are still on the canvas.
                  </span>
                  <button
                    type="button"
                    onClick={handleCleanupUnpicked}
                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] px-2 text-[10.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[#4B57DB] hover:text-[var(--accent-text)]"
                  >
                    <Trash2 size={10.5} strokeWidth={1.6} aria-hidden="true" />
                    <span>Keep only picked</span>
                  </button>
                </div>
              )}

              {/* Thread footer actions */}
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyBrief()}
                    title="Copy brainstorm brief Markdown for agent chat"
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-2 font-mono text-[10px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {isCopied ? (
                      <Check size={10.5} strokeWidth={1.8} />
                    ) : (
                      <Copy size={10.5} strokeWidth={1.6} />
                    )}
                    <span aria-live="polite">
                      {isCopied ? "Copied" : "Copy brief"}
                    </span>
                  </button>
                  {isOpenAgentDirection(activeDirection) && (
                    <button
                      type="button"
                      onClick={handleMarkDone}
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] px-2 font-mono text-[10px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:text-[var(--text-primary)]"
                    >
                      Mark done
                    </button>
                  )}
                </div>
                {activeDirection.agentNote && (
                  <span className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                    {activeDirection.agentNote}
                  </span>
                )}
              </div>

              {manualBrief && (
                <label className="block text-[11px] text-[var(--text-secondary)]">
                  <span role="status">
                    Clipboard unavailable. Select and copy the brief below.
                  </span>
                  <textarea
                    className="mt-1 w-full resize-y rounded-[4px] border border-[var(--border-subtle)] bg-[var(--card-bg)] p-1.5 font-mono text-[10px]"
                    data-focus-within-input
                    onFocus={(e) => e.currentTarget.select()}
                    readOnly
                    rows={4}
                    value={manualBrief}
                  />
                </label>
              )}
            </>
          )}
          {convexProjectId && !queueEmbedOptionPick ? (
            <ApprovalPanel
              key={JSON.stringify([convexProjectId, activeDirection?.id, pickedRound?.messageId, pickedRound?.option.id])}
              projectId={convexProjectId as Id<"projects">}
              direction={activeDirection}
              selection={activeDirection?.status === "picked" && !failedPick ? pickedRound : null}
            />
          ) : pickedRound && !failedPick ? (
            <p className="text-xs text-text-secondary">Open this project in the signed-in canvas to approve the selected version.</p>
          ) : null}
        </div>
      </div>

      {/* Bottom composer */}
      <div className="bg-[var(--topbar-bg)] px-3 py-2">
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            data-focus-within-input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleSend();
              } else if (e.key === "Escape" && onClose) {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={
              activeDirection
                ? "Reply with feedback, answer a question, or request round 2..."
                : "For example, make overdue invoices stand out"
            }
            rows={2}
            className="min-h-[42px] max-h-[120px] flex-1 resize-none rounded-[2px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5 text-[12px] leading-[1.45] text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] outline-none focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
          />
          <button
            type="button"
            onClick={handleSend}
            disabled={!trimmedDraft || Boolean(queueIssue)}
            className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] bg-[#4B57DB] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send size={11} strokeWidth={1.7} aria-hidden="true" />
            <span>{activeDirection ? "Reply" : "Start"}</span>
            <span className="font-mono text-[9.5px] opacity-80">⌘↵</span>
          </button>
        </div>

        {queueIssue && (
          <p role="status" className="mt-1.5 text-[11px] text-[var(--destructive)]">
            {queueIssue}
          </p>
        )}

        {isWaitingForAgent && (
          <p className="mt-1.5 text-[12px] leading-snug text-[var(--text-muted)]">
            {activeDirection
              ? "Copy the brief and paste it to your agent to start."
              : "Next, you copy the brief to your agent."}
          </p>
        )}
      </div>
    </div>
  );
}
