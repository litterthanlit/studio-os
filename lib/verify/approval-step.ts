import type { AgentDirection, DirectionMessage } from "@/lib/canvas/unified-canvas-state";
import type { Difference } from "./picture-difference";

/** Where an approved design is for its owner. Only "look" asks them something. */
export type ApprovalStep = "building" | "look" | "finishing" | "matches" | "accepted" | "replaced";

type ApprovalState = {
  approvalId: string;
  current: boolean;
  pendingImplementationCaptureId?: string;
  implementationCaptureId?: string;
  uncheckedAcceptance?: unknown;
  latestReview?: { acceptance?: unknown };
  verifiedAt?: number;
};

/** Names the result that was linked when the owner asked, so that result is not a question again. */
const fixPrefix = (approvalId: string, linkedCaptureId = "") => `fix-${approvalId}-${linkedCaptureId}`;
const rightPrefix = (approvalId: string, captureId = "") => `right-${approvalId}-${captureId}`;

/** What the owner said in the thread about results of this approval, oldest first. */
const answers = (approvalId: string, direction?: AgentDirection | null): DirectionMessage[] =>
  direction?.messages?.filter(({ id }) => id.startsWith(fixPrefix(approvalId)) || id.startsWith(rightPrefix(approvalId))) ?? [];

/** The owner's request to fix a result of this approval, unless they said it looks right since. */
export function lastFix(approvalId: string, direction?: AgentDirection | null): DirectionMessage | undefined {
  const last = answers(approvalId, direction).at(-1);
  return last?.id.startsWith(rightPrefix(approvalId)) ? undefined : last;
}

/** Asks again for the fix that "Looks right" had settled for this picture. */
export function reopenedFix(approvalId: string, captureId: string, direction?: AgentDirection | null): DirectionMessage | undefined {
  const [fix, right] = answers(approvalId, direction).slice(-2);
  if (!right?.id.startsWith(rightPrefix(approvalId, captureId)) || !fix!.id.startsWith(fixPrefix(approvalId))) return undefined;
  const id = crypto.randomUUID();
  return { ...fix!, id: fix!.id.slice(0, -id.length) + id, createdAt: new Date().toISOString() };
}

export function approvalStep(approval: ApprovalState, fix?: DirectionMessage): ApprovalStep {
  const { approvalId, pendingImplementationCaptureId: pending, implementationCaptureId: linked } = approval;
  if (!approval.current) return "replaced";
  if (!pending && linked && fix?.id.startsWith(fixPrefix(approvalId, linked))) return "building";
  if (approval.verifiedAt != null) return "matches";
  if (approval.latestReview?.acceptance) return "accepted";
  if (approval.uncheckedAcceptance) return "finishing";
  return pending || linked ? "look" : "building";
}

/** Tells the agent that an earlier request to fix the result is settled. */
export function rightMessage(approvalId: string, captureId: string, name: string): DirectionMessage {
  return {
    id: `${rightPrefix(approvalId, captureId)}-${crypto.randomUUID()}`,
    role: "user",
    createdAt: new Date().toISOString(),
    text: `The built result of ${name} looks right now. Nothing left to fix.`,
  };
}

/** What the owner sends back through the thread. */
export function fixMessage(args: {
  approvalId: string;
  linkedCaptureId?: string;
  name: string;
  request: string;
  difference?: Difference | null;
}): DirectionMessage {
  const { approvalId, linkedCaptureId, name, request, difference } = args;
  const areas = difference?.areas.map(({ x, y, width, height }) => `x ${x}, y ${y}, ${width} × ${height} px`) ?? [];
  return {
    id: `${fixPrefix(approvalId, linkedCaptureId)}-${crypto.randomUUID()}`,
    role: "user",
    createdAt: new Date().toISOString(),
    text: [
      `Fix the built result of ${name}.`,
      request.trim() || "Match my pick.",
      difference && `Studio compared the pictures. ${difference.sentence}`,
      areas.length > 0 && `Where: ${areas.join("; ")}.`,
    ].filter(Boolean).join("\n"),
  };
}

/** The message the owner pastes to their agent. The agent reads exact IDs and hashes from Studio itself. */
export function agentMessage(
  kind: "build" | "fix" | "link" | "check",
  { projectId, approvalId, fix = "" }: { projectId: string; approvalId: string; fix?: string },
): string {
  const source = `Studio OS project ${projectId}, approval ${approvalId}.`;
  if (kind === "link" || kind === "check") {
    return `I checked the built result in Studio OS and it looks right. ${source}\nRefresh get_directions, ` +
      `${kind === "link" ? "link your code revision to the pending capture with update_direction, then " : ""}run review_implementation.`;
  }
  const goal = "Refresh get_directions for the approval and my notes, and use get_screen_design for the approved picture.";
  const finish = "Tell me when it is running so I can look at it.";
  return kind === "build"
    ? `Build the design I approved in Studio OS. ${source}\n${goal} Acknowledge the approval with update_direction before you start. ${finish}`
    : `${fix}\n${source}\n${goal} ${finish}`;
}
