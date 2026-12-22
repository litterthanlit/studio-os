"use client";

import * as React from "react";
import { X } from "lucide-react";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { useCanvasImageUploader } from "@/lib/canvas/use-canvas-asset-upload";
import { formatAgentDirectionBrief, getRequestedVariation } from "@/lib/canvas/agent-direction";
import { useCanvasStateGetter } from "@/lib/canvas/canvas-store";
import { useFailedEmbedPick, useQueueEmbedOptionPick } from "@/lib/embed/embed-bridge-context";
import type { AgentDirection, NoteItem } from "@/lib/canvas/unified-canvas-state";
import { cn } from "@/lib/utils";

const quietButton =
  "h-8 shrink-0 cursor-pointer rounded-[6px] px-2.5 text-[13px] font-medium text-[var(--ed-text-secondary)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)]";
const inkButton = "editor-ink-button h-8 shrink-0 cursor-pointer px-3 text-[13px]";

/** One line above the dock that says what to do next. */
function Hint({
  children,
  raised,
  onDismiss,
  ...rest
}: React.ComponentProps<"div"> & { raised: boolean; onDismiss?: () => void }) {
  return (
    <div
      {...rest}
      role="status"
      className={cn(
        "pointer-events-auto absolute left-1/2 z-40 flex w-max max-w-[min(560px,calc(100%-24px))] -translate-x-1/2 items-center gap-1 editor-menu py-1.5 pl-3.5 pr-1.5 text-[13px] leading-[1.4] text-[var(--ed-text)]",
        raised ? "bottom-[114px]" : "bottom-[70px]",
      )}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--ed-icon)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)]"
        >
          <X size={15} strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export type IdeaArrival = {
  directionId: string;
  optionCount: number;
  itemIds: string[];
  /** False while the builder is mid-gesture or typing, so the view did not move to the ideas. */
  shown: boolean;
};

export function IdeaArrivalHint({
  arrival,
  raised,
  onView,
  onOpenThread,
  onDismiss,
}: {
  arrival: IdeaArrival;
  raised: boolean;
  onView: () => void;
  onOpenThread: () => void;
  onDismiss: () => void;
}) {
  const { optionCount, shown } = arrival;
  const ideas = optionCount === 1 ? "1 idea" : `${optionCount} ideas`;
  return (
    <Hint data-brainstorm-arrival-banner="true" raised={raised} onDismiss={onDismiss}>
      <span className="mr-2 min-w-0">
        {shown
          ? `${ideas}. Click ${optionCount === 1 ? "it" : "one you like"}.`
          : `${ideas} from your agent ${optionCount === 1 ? "is" : "are"} ready.`}
      </span>
      {shown ? (
        <button type="button" onClick={onOpenThread} className={quietButton}>
          Details
        </button>
      ) : (
        <button type="button" onClick={onView} className={inkButton}>
          View
        </button>
      )}
    </Hint>
  );
}

/** What happens after asking for more, or after a pick. */
export function IdeaNextStep({
  projectId,
  direction,
  pickedTitle,
  onOpenThread,
}: {
  projectId: string;
  direction: AgentDirection;
  /** Set when the selected idea is the pick. */
  pickedTitle: string | null;
  onOpenThread: () => void;
}) {
  const signedIn = Boolean(useCanvasImageUploader()?.serverBacked);
  const convexProjectId = useConvexProjectId(projectId, signedIn);
  const embedded = Boolean(useQueueEmbedOptionPick());
  const pickFailed = Boolean(useFailedEmbedPick(direction.id));
  const getState = useCanvasStateGetter();
  const [copiedFor, setCopiedFor] = React.useState<string | null>(null);
  const requested = getRequestedVariation(direction);
  const requestId = direction.messages?.at(-1)?.id ?? null;

  if (requested) {
    const copy = async () => {
      const linked = new Set(direction.commentIds);
      const comments = getState().items.filter(
        (item): item is NoteItem => item.kind === "note" && linked.has(item.id),
      );
      try {
        await navigator.clipboard.writeText(
          formatAgentDirectionBrief({ direction, projectId: convexProjectId ?? projectId, comments }),
        );
        setCopiedFor(requestId);
      } catch {
        // The thread offers the same message as selectable text.
        onOpenThread();
      }
    };
    return (
      <Hint raised={false}>
        <span className="mr-2 min-w-0">
          Asked for more like {requested.option.title}. Paste the message to your agent to start.
        </span>
        <button type="button" onClick={() => void copy()} className={inkButton}>
          {copiedFor !== null && copiedFor === requestId ? "Copied" : "Copy message"}
        </button>
      </Hint>
    );
  }

  if (!pickedTitle || pickFailed) return null;
  return (
    <Hint raised={false}>
      <span className="mr-2 min-w-0">{pickedTitle} is picked.</span>
      <button type="button" onClick={onOpenThread} className={signedIn && !embedded ? inkButton : quietButton}>
        {signedIn && !embedded ? "Review and approve" : "Details"}
      </button>
    </Hint>
  );
}
