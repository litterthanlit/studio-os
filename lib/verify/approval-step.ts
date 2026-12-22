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

/** The owner's latest request to fix a result of this approval. */
export function lastFix(approvalId: string, direction?: AgentDirection | null): DirectionMessage | undefined {
  return direction?.messages?.findLast((message) => message.id.startsWith(fixPrefix(approvalId)));
}

export function approvalStep(approval: ApprovalState, fix?: DirectionMessage): ApprovalStep {
  if (!approval.current) return "replaced";
  if (approval.verifiedAt != null) return "matches";
  if (approval.latestReview?.acceptance) return "accepted";
  if (approval.uncheckedAcceptance) return "finishing";
  if (approval.pendingImplementationCaptureId) return "look";
  const { approvalId, implementationCaptureId } = approval;
  if (!implementationCaptureId) return "building";
  return fix?.id.startsWith(fixPrefix(approvalId, implementationCaptureId)) ? "building" : "look";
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
