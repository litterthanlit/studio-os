"use client";

import * as React from "react";
import { Check, GitFork } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFailedEmbedPick, useQueueEmbedOptionPick } from "@/lib/embed/embed-bridge-context";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { findBrainstormOptionForItem, getRequestedVariation } from "@/lib/canvas/agent-direction";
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
 * to the brainstorm option it shows, from any round, without subscribing to pan/zoom/drag ticks.
 */
export function useBrainstormOptionForItem(
  itemId: string,
): ActiveBrainstormOptionMatch | null {
  const agentDirections = useCanvasSelector((s) => s.agentDirections);
  return React.useMemo(() => {
    const match = findBrainstormOptionForItem(agentDirections, itemId);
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

function usePickFailed(directionId: string, optionMessageId: string, optionId: string): boolean {
  const failedPick = useFailedEmbedPick(directionId);
  return failedPick?.pickedOptionMessageId === optionMessageId && failedPick.optionId === optionId;
}

type BrainstormOptionNameProps = {
  itemId: string;
  match: ActiveBrainstormOptionMatch;
  isSelected: boolean;
};

/** The quiet name above an idea. It selects the whole design, so it also works from the keyboard. */
export function BrainstormOptionName({ itemId, match, isSelected }: BrainstormOptionNameProps) {
  const dispatch = useCanvasDispatch();
  const { direction, option, messageId, isPicked } = match;
  const failed = usePickFailed(direction.id, messageId, option.id);

  return (
    <button
      type="button"
      data-idea-name="true"
      aria-pressed={isSelected}
      title={[option.title, option.summary, option.tradeoffs && `Tradeoffs: ${option.tradeoffs}`]
        .filter(Boolean)
        .join("\n\n")}
      onClick={(e) => {
        e.stopPropagation();
        // Enter on the idea that is already open steps into its actions.
        const actions = isSelected && e.detail === 0 && document.querySelector<HTMLElement>("[data-brainstorm-option-badge] button");
        if (actions) actions.focus();
        else dispatch({ type: "SELECT_ITEM", itemId, addToSelection: e.shiftKey });
      }}
      className="flex h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] text-left text-[13px] leading-none text-[var(--ed-text-muted)]"
    >
      <span className="shrink-0">{option.label}</span>
      <span className={cn("truncate font-medium", isSelected ? "text-[var(--accent-text)]" : "text-[var(--ed-text)]")}>
        {option.title}
      </span>
      {failed ? (
        <span className="shrink-0 font-medium text-[var(--destructive)]">Not saved</span>
      ) : isPicked ? (
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent-text)]">
          <Check size={13} strokeWidth={2} aria-hidden="true" />
          Picked
        </span>
      ) : null}
    </button>
  );
}

/** The name placed above a card that has no header row of its own. Follows zoom without re-rendering the card. */
export function BrainstormOptionNameAbove({ width, ...name }: BrainstormOptionNameProps & { width: number }) {
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  return (
    <div
      className="absolute bottom-full left-0"
      style={{
        transform: `scale(${1 / zoom})`,
        transformOrigin: "bottom left",
        marginBottom: 4 / zoom,
        maxWidth: Math.max(40, Math.floor(width * zoom)),
      }}
    >
      <BrainstormOptionName {...name} />
    </div>
  );
}

const actionClass =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[6px] text-[13px] font-medium leading-none transition-colors duration-100";
const quietActionClass = cn(
  actionClass,
  "text-[var(--ed-text-secondary)] hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)]",
);

export type BrainstormOptionBadgeProps = {
  itemId: string;
  direction: AgentDirection;
  option: BrainstormOption;
  optionMessageId: string;
  isPicked: boolean;
  /** Screen-px gap between the bar and its anchor. */
  offsetY?: number;
  onMoreLikeThis?: () => void;
  onSketchOver?: (itemId: string, directionId: string) => void;
  onOpenThread?: () => void;
};

/** What the builder can do with one idea: pick it, ask for more like it, or draw over it. */
export const BrainstormOptionBadge = React.memo(function BrainstormOptionBadge({
  itemId,
  direction,
  option,
  optionMessageId,
  isPicked: selected,
  offsetY = 8,
  onMoreLikeThis,
  onSketchOver,
  onOpenThread,
}: BrainstormOptionBadgeProps) {
  const dispatch = useCanvasDispatch();
  const queueEmbedOptionPick = useQueueEmbedOptionPick();
  const failed = usePickFailed(direction.id, optionMessageId, option.id);
  const isPicked = selected && !failed;
  const requested = getRequestedVariation(direction)?.option === option;
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / zoom;

  const handlePick = () => {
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
  };

  return (
    <div
      role="toolbar"
      aria-label={`${option.label}, ${option.title}`}
      data-brainstorm-option-badge="true"
      data-brainstorm-option-id={option.id}
      data-brainstorm-picked={isPicked ? "true" : "false"}
      className="absolute bottom-full left-0 z-20 flex w-max select-none items-center gap-0.5 whitespace-nowrap rounded-[10px] bg-[var(--ed-panel)] p-1 shadow-[var(--ed-shadow-panel)]"
      style={{
        transform: `scale(${invZoom})`,
        transformOrigin: "bottom left",
        marginBottom: offsetY * invZoom,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-pressed={isPicked}
        onClick={handlePick}
        className={cn(
          actionClass,
          "px-3",
          failed
            ? "text-[var(--destructive)] hover:bg-[var(--ed-group)]"
            : isPicked
              ? "bg-[var(--ed-accent-tint)] text-[var(--accent-text)]"
              : "editor-ink-button",
        )}
      >
        {isPicked && <Check size={14} strokeWidth={2} aria-hidden="true" />}
        <span aria-live="polite">{failed ? "Save failed · agent not notified · retry" : isPicked ? "Picked" : "Pick this"}</span>
      </button>

      {onMoreLikeThis && (
        <button
          type="button"
          aria-disabled={requested}
          onClick={onMoreLikeThis}
          className={cn(quietActionClass, "px-2.5", requested && "cursor-default")}
        >
          {requested ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : <GitFork size={14} strokeWidth={1.5} className="rotate-180" aria-hidden="true" />}
          <span>{requested ? "Asked for more" : "More like this"}</span>
        </button>
      )}

      {onSketchOver && (
        <button
          type="button"
          onClick={() => onSketchOver(itemId, direction.id)}
          aria-label="Sketch over"
          title="Sketch over"
          className={cn(quietActionClass, "w-8")}
        >
          <IconSketchBrush size={16} strokeWidth={1.15} />
        </button>
      )}

      {onOpenThread && (
        <button type="button" onClick={onOpenThread} className={cn(quietActionClass, "px-2.5")}>
          Details
        </button>
      )}
    </div>
  );
});
