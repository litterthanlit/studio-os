import type { AgentDirection, DirectionMessage } from "@/lib/canvas/unified-canvas-state";
import type { Choice } from "./choice";
import type { Difference } from "./picture-difference";

/** Where an approved design is for its owner. Only "look" asks them something. */
export type ApprovalStep = "building" | "look" | "finishing" | "matches" | "accepted" | "replaced";

type Answer = { acceptedAt: number };
type ApprovalState = {
  approvalId: string;
  current: boolean;
  pendingImplementationCaptureId?: string;
  implementationCaptureId?: string;
  uncheckedAcceptance?: Answer;
  latestReview?: { acceptance?: Answer };
  verifiedAt?: number;
};

/** Names the result and the answer it had when the owner asked. A new result or answer settles the request. */
const fixPrefix = (a: ApprovalState) =>
  `fix-${a.approvalId}-${a.implementationCaptureId ?? ""}-${(a.latestReview?.acceptance ?? a.uncheckedAcceptance)?.acceptedAt ?? a.verifiedAt ?? ""}-`;

/** The owner's latest request to fix the built result, while it still stands. */
export function openFix(approval: ApprovalState, messages: DirectionMessage[] = []): DirectionMessage | undefined {
  if (!approval.current || approval.pendingImplementationCaptureId) return undefined;
  const last = messages.findLast(({ id }) => id.startsWith(`fix-${approval.approvalId}-`));
  return last?.id.startsWith(fixPrefix(approval)) ? last : undefined;
}

/** Gives agents the same answer the owner sees. What was chosen, and over what, is in the brief. */
export function withOpenFixes<T extends ApprovalState & { directionId: string; choice?: Choice }>(
  approvals: T[] | null, directions: AgentDirection[] = [],
): Array<Omit<T, "choice"> & { openFix?: string }> | null {
  return approvals && approvals.map(({ choice: _choice, ...approval }) => {
    const fix = openFix(approval, directions.find(({ id }) => id === approval.directionId)?.messages);
    return fix ? { ...approval, openFix: fix.text } : approval;
  });
}

export function approvalStep(approval: ApprovalState, messages?: DirectionMessage[]): ApprovalStep {
  if (!approval.current) return "replaced";
  if (openFix(approval, messages)) return "building";
  if (approval.verifiedAt != null) return "matches";
  if (approval.latestReview?.acceptance) return "accepted";
  if (approval.uncheckedAcceptance) return "finishing";
  return approval.pendingImplementationCaptureId || approval.implementationCaptureId ? "look" : "building";
}

/** What the owner sends back through the thread. */
export function fixMessage(args: {
  approval: ApprovalState;
  name: string;
  request: string;
  difference?: Difference | null;
}): DirectionMessage {
  const { approval, name, request, difference } = args;
  const areas = difference?.areas.map(({ x, y, width, height }) => `x ${x}, y ${y}, ${width} × ${height} px`) ?? [];
  return {
    id: fixPrefix(approval) + crypto.randomUUID(),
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
  { projectId, approvalId, fix = "", openApp = "" }: { projectId: string; approvalId: string; fix?: string; openApp?: string },
): string {
  const source = `Studio OS project ${projectId}, approval ${approvalId}.`;
  if (kind === "link" || kind === "check") {
    return `I checked the built result in Studio OS and it looks right. ${source}\nRefresh get_directions, ` +
      `${kind === "link" ? "link your code revision to the pending capture with update_direction, then " : ""}run review_implementation.`;
  }
  const goal = "Refresh get_directions for the approval and my notes, and use get_screen_design for the approved picture.";
  const finish = "When it is running, open it for me. Run this on my computer with the address of the finished screen, " +
    `then tell me to choose Show the result in Studio. If you can’t run it, give me the command.\n${openApp}`;
  return kind === "build"
    ? `Build the design I approved in Studio OS. ${source}\n${goal} Acknowledge the approval with update_direction before you start. ${finish}`
    : `${fix}\n${source}\n${goal} ${finish}`;
}
