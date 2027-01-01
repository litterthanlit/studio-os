"use client";

import * as React from "react";
import type { Id } from "@/convex/_generated/dataModel";
import type { AgentDirection } from "@/lib/canvas/unified-canvas-state";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { approvalStep, type ApprovalStep } from "@/lib/verify/approval-step";
import { useApprovals, type Approval } from "../hooks/use-approvals";
import { ApprovalWindow, ApproveView, Question, ResultView, type Selection } from "./ApprovalWindow";
import { CopyText } from "./CopyText";
import { RunningScreenProvider } from "./RunningScreenImport";
import { resolvePickedBrainstormOption } from "@/lib/canvas/agent-direction";
import { choicesAsText, savedChoice } from "@/lib/verify/choice";

/** What the window is showing. The first approval has no ID yet. */
export type ApprovalView = "approve" | Id<"approvals">;

const quiet = "h-7 shrink-0 cursor-pointer rounded-[6px] px-2.5 font-medium text-[var(--ed-text)] transition-colors hover:bg-[var(--ed-field)] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]";

const status: Record<ApprovalStep, string> = {
  building: "Approved", look: "Does it look right?", finishing: "Looks right", matches: "Done", accepted: "Done", replaced: "Older version",
};

function nameOf(approval: Approval, direction?: AgentDirection | null): string {
  const picked = savedChoice(approval, direction ? [direction] : [])?.picked;
  return picked ? `${picked.label} · ${picked.title}` : approval.optionId;
}

/** Outside its thread, "Option B" says nothing. The idea's name and the screen do. */
function pastNameOf(approval: Approval, direction?: AgentDirection | null): string {
  const choice = savedChoice(approval, direction ? [direction] : []);
  return choice ? [choice.picked.title, choice.screen].filter(Boolean).join(" · ") : approval.optionId;
}

/** Keeps to the idea it opened for. A pick that changes elsewhere never swaps the design under the owner. */
function Approve({ projectId, direction, selection, previous, onApproved, onClose }: {
  projectId: Id<"projects">; direction?: AgentDirection | null; selection: Selection | null; previous?: Approval;
  onApproved: (approvalId: Id<"approvals">) => void; onClose: () => void;
}) {
  const pick = selection && JSON.stringify([selection.messageId, selection.option.id, selection.option.artifactItemId]);
  const [opened] = React.useState(pick);
  const same = direction && selection && pick === opened;
  return (
    <ApprovalWindow title={same ? `${selection.option.label} · ${selection.option.title}` : "Approve"} onClose={onClose}>
      {(actualSize) => same ? (
        <ApproveView projectId={projectId} direction={direction} selection={selection} previous={previous}
          actualSize={actualSize} onApproved={onApproved} />
      ) : (
        <Question title="The pick changed while this was open">Close this window, select the idea you want and approve it there.</Question>
      )}
    </ApprovalWindow>
  );
}

function OpenApproval({ projectId, approvals, direction, view, onView }: {
  projectId: Id<"projects">; approvals: Approval[]; direction?: AgentDirection | null;
  view: ApprovalView; onView: (view: ApprovalView | null) => void;
}) {
  // A save can finish after the window closes. By then another one may be open.
  const open = React.useRef(true);
  React.useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const show = (next: ApprovalView | null) => { if (open.current) onView(next); };
  const close = () => show(null);
  const selection: Selection | null = direction?.status === "picked" ? resolvePickedBrainstormOption(direction) : null;
  const current = approvals.find((a) => a.current && a.directionId === direction?.id);
  if (view === "approve") {
    return <Approve projectId={projectId} direction={direction} selection={selection} previous={current} onApproved={show} onClose={close} />;
  }
  const approval = approvals.find((a) => a.approvalId === view);
  if (!approval) return null;
  const name = nameOf(approval, direction);
  return (
    <ApprovalWindow title={name} onClose={close}>
      {(actualSize) => (
        <ResultView key={approval.approvalId} projectId={projectId} approval={approval} direction={direction} name={name}
          actualSize={actualSize} onRemoved={close}
          onApproveAgain={approval.current && selection ? () => show("approve") : undefined} />
      )}
    </ApprovalWindow>
  );
}

function ApprovalFor({ projectId, directionId, ...props }: {
  projectId: Id<"projects">; directionId: string; view: ApprovalView; onView: (view: ApprovalView | null) => void;
}) {
  const approvals = useApprovals(projectId);
  const { state } = useCanvas();
  if (!approvals || approvals === "denied") return null;
  const direction = state.agentDirections?.find((d) => d.id === directionId);
  return <OpenApproval key={directionId} projectId={projectId} approvals={approvals} direction={direction} {...props} />;
}

/** The window opened from the canvas. It outlives the selection and the hint that opened it. */
export function CanvasApproval({ projectId: slug, open, onView }: {
  projectId: string; open: { directionId: string; view: ApprovalView } | null; onView: (view: ApprovalView | null) => void;
}) {
  const projectId = useConvexProjectId(slug, open !== null);
  return (
    <RunningScreenProvider projectId={slug}>
      {open && projectId && <ApprovalFor projectId={projectId} {...open} onView={onView} />}
    </RunningScreenProvider>
  );
}

/** The project's approvals inside the thread. */
export function ApprovalPanel({ projectId, direction, selection }: {
  projectId: Id<"projects">; direction: AgentDirection | null; selection: Selection | null;
}) {
  const approvals = useApprovals(projectId);
  const { state } = useCanvas();
  // Remembers the thread too, because a past choice opens from outside its own.
  const [open, setOpen] = React.useState<{ directionId?: string; view: ApprovalView } | null>(null);
  const section = React.useRef<HTMLElement>(null);
  const wasOpen = React.useRef(false);
  // Deleting a choice removes the button that opened it, and the focus would leave with it.
  React.useEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) section.current?.focus();
    wasOpen.current = open !== null;
  }, [open]);
  if (approvals === "denied") {
    return selection ? <p className="text-xs">Open Studio directly as the project owner to approve this version.</p> : null;
  }
  if (!approvals) return null;
  // New thread also exposes approvals after the original message or thread has been trimmed.
  const visible = direction ? approvals.filter((a) => a.directionId === direction.id) : approvals;
  if (!selection && !visible.length) return null;
  const directionOf = (approval?: Approval) => state.agentDirections?.find((d) => d.id === approval?.directionId);
  const current = visible.find((a) => a.current);
  const forRepo = direction ? "" : choicesAsText(visible.filter((a) => a.current), state.agentDirections);
  const approved = current && current.optionId === selection?.option.id && current.pickedOptionMessageId === selection?.messageId;

  return (
    <RunningScreenProvider projectId={projectId}>
      <section ref={section} tabIndex={-1} aria-label={direction ? "Approvals" : "Past choices"} className="editor-group outline-none space-y-1 p-2 text-[13px] text-[var(--ed-text-secondary)]">
        {!direction && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium text-[var(--ed-text)]">Past choices</h3>
            {forRepo && <CopyText label="Copy for your repo" className={quiet} text={forRepo} />}
          </div>
        )}
        {visible.map((a) => {
          const name = (direction ? nameOf : pastNameOf)(a, directionOf(a));
          return (
            <div key={a.approvalId} className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p role="status" className="flex">
                  <span className="truncate">{name}</span>
                  <span className="shrink-0 whitespace-pre"> · {status[approvalStep(a, directionOf(a)?.messages)]}</span>
                </p>
                {a.reason && <p dir="auto" className="line-clamp-2 break-words text-xs text-[var(--ed-text-muted)]">{a.reason}</p>}
              </div>
              <button type="button" aria-label={`Open ${name}`} className={quiet}
                onClick={() => setOpen({ directionId: a.directionId, view: a.approvalId })}>
                Open
              </button>
            </div>
          );
        })}
        {selection && !approved && (
          <button type="button" onClick={() => setOpen({ directionId: direction?.id, view: "approve" })}
            className="editor-ink-button h-8 cursor-pointer px-3 focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]">
            Approve {selection.option.label}{current ? " instead" : ""}
          </button>
        )}
        {open && (
          <OpenApproval projectId={projectId} approvals={approvals} view={open.view}
            direction={open.directionId === direction?.id ? direction : state.agentDirections?.find((d) => d.id === open.directionId)}
            onView={(view) => setOpen(view && { ...open, view })} />
        )}
      </section>
    </RunningScreenProvider>
  );
}
