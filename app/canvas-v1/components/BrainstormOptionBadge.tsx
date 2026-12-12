"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFailedEmbedPick, useQueueEmbedOptionPick } from "@/lib/embed/embed-bridge-context";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { findActiveBrainstormOptionForItem } from "@/lib/canvas/agent-direction";
import type { AgentDirection, BrainstormOption } from "@/lib/canvas/unified-canvas-state";
import { IconSketchBrush } from "./EditorIcons";

export type ActiveBrainstormOptionMatch = {
  direction: AgentDirection;
  option: BrainstormOption;
  messageId: string;
  isPicked: boolean;
  /** True when another option in this round was picked, dimming this unpicked sibling. */
  isUnpickedInPickedRound: boolean;
};

/**
 * Memoized selector hook that links a canvas item (`ArtboardItem` / `CodeItem`)
 * to its active brainstorm option without subscribing to pan/zoom/drag ticks.
 */
export function useBrainstormOptionForItem(
  itemId: string,
): ActiveBrainstormOptionMatch | null {
  const agentDirections = useCanvasSelector((s) => s.agentDirections);
  return React.useMemo(() => {
    const match = findActiveBrainstormOptionForItem(agentDirections, itemId);
    if (!match) return null;
    return {
      direction: match.direction,
      option: match.option,
      messageId: match.messageId,
      isPicked: match.isPicked,
      isUnpickedInPickedRound: match.isInPickedRound && !match.isPicked,
    };
  }, [agentDirections, itemId]);
}

export type BrainstormOptionBadgeProps = {
  itemId: string;
  direction: AgentDirection;
  option: BrainstormOption;
  optionMessageId: string;
  isPicked: boolean;
  /** Screen-px gap between the badge bottom and the container top edge. */
  offsetY?: number;
  onSketchOver?: (itemId: string, directionId: string) => void;
};

/**
 * Counter-scaled quiet hardware bar mounted above any `ArtboardItem` or `CodeItem`
 * linked to an active visual brainstorm option (`Option A · Title`, `Pick this`, `Sketch over`).
 */
export const BrainstormOptionBadge = React.memo(function BrainstormOptionBadge({
  itemId,
  direction,
  option,
  optionMessageId,
  isPicked: selected,
  offsetY = 8,
  onSketchOver,
}: BrainstormOptionBadgeProps) {
  const dispatch = useCanvasDispatch();
  const queueEmbedOptionPick = useQueueEmbedOptionPick();
  const failedPick = useFailedEmbedPick(direction.id);
  const failed = failedPick?.pickedOptionMessageId === optionMessageId && failedPick.optionId === option.id;
  const isPicked = selected && !failed;
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / Math.max(zoom, 0.25);

  const tooltip = React.useMemo(() => {
    const parts = [option.title];
    if (option.summary) parts.push(option.summary);
    if (option.tradeoffs) parts.push(`Tradeoffs: ${option.tradeoffs}`);
    return parts.join("\n\n");
  }, [option.summary, option.title, option.tradeoffs]);

  const handlePick = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      dispatch({
        type: "PICK_BRAINSTORM_OPTION",
        directionId: direction.id,
        optionId: option.id,
        optionMessageId,
        messageId: queueEmbedOptionPick?.({
          directionId: direction.id,
          optionId: option.id,
          pickedOptionMessageId: optionMessageId,
        }),
      });
    },
    [direction.id, dispatch, queueEmbedOptionPick, option.id, optionMessageId],
  );

  const handleSketchOver = React.useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onSketchOver?.(itemId, direction.id);
    },
    [direction.id, itemId, onSketchOver],
  );

  return (
    <div
      data-brainstorm-option-badge="true"
      data-brainstorm-option-id={option.id}
      data-brainstorm-picked={isPicked ? "true" : "false"}
      className={cn(
        "absolute left-0 bottom-full z-20 flex w-max items-center gap-1.5 rounded-[6px] border px-1.5 py-1 select-none whitespace-nowrap",
        isPicked
          ? "border-[#4B57DB] bg-[var(--dock-bg)]"
          : "border-[var(--dock-border)] bg-[var(--dock-bg)]",
      )}
      style={{
        transform: `scale(${invZoom})`,
        transformOrigin: "bottom left",
        marginBottom: offsetY * invZoom,
        boxShadow: "var(--dock-shadow)",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        className="flex min-w-0 items-center gap-1.5 pr-0.5"
        title={tooltip}
      >
        <span
          className={cn(
            "shrink-0 rounded-[2px] px-1.5 py-[2px] font-mono text-[9.5px] font-medium leading-none",
            isPicked
              ? "bg-[#4B57DB] text-white"
              : "bg-[var(--accent-subtle)] text-[var(--accent-text)]",
          )}
        >
          {option.label}
        </span>
        <span className="max-w-[180px] truncate text-[11px] font-medium leading-none text-[var(--text-primary)]">
          {option.title}
        </span>
      </div>

      <span
        className="h-3.5 w-px shrink-0 bg-[var(--dock-border)]"
        aria-hidden="true"
      />

      <button
        type="button"
        aria-pressed={isPicked}
        onClick={handlePick}
        title={failed ? "Retry save" : isPicked ? "Selected direction" : `Pick ${option.label}`}
        className={cn(
          "inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[10.5px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]",
          isPicked
            ? "bg-[#4B57DB] text-white hover:bg-[#3D49C7]"
            : "border border-[var(--border-control)] bg-[var(--card-bg)] text-[var(--text-primary)] hover:border-[#4B57DB] hover:text-[var(--accent-text)]",
        )}
      >
        {isPicked && <Check size={10.5} strokeWidth={2} aria-hidden="true" />}
        <span aria-live="polite">{failed ? "Save failed · agent not notified · retry" : isPicked ? "Picked" : "Pick this"}</span>
      </button>

      {onSketchOver && (
        <button
          type="button"
          onClick={handleSketchOver}
          title={`Sketch redline over ${option.label}`}
          className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] px-2 text-[10.5px] font-medium leading-none text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
        >
          <IconSketchBrush size={12} strokeWidth={1.1} />
          <span>Sketch over</span>
        </button>
      )}
    </div>
  );
});
