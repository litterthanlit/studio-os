import { defineTable } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";

export const captureMetadata = v.object({
  version: v.literal(1), scope: v.literal("viewport"), stateKey: v.string(),
  width: v.number(), height: v.number(), dpr: v.number(),
  scrollX: v.number(), scrollY: v.number(), pixelWidth: v.number(), pixelHeight: v.number(),
  sha256: v.string(),
});
export const captureRole = v.union(v.literal("current-screen"), v.literal("target"), v.literal("implementation"));
export const ownerAnswer = v.object({
  acceptedBy: v.id("users"), acceptedAt: v.number(), reason: v.optional(v.string()),
});
export function answerFrom(acceptedBy: Infer<typeof ownerAnswer>["acceptedBy"], text?: string): Infer<typeof ownerAnswer> {
  const reason = text?.trim();
  if (reason && reason.length > 2_000) throw new ConvexError("REVIEW_TOO_LARGE");
  return { acceptedBy, acceptedAt: Date.now(), ...(reason ? { reason } : {}) };
}
export const capturesTable = defineTable({
  projectId: v.id("projects"), storageId: v.id("_storage"), role: captureRole,
  metadata: captureMetadata, approvalId: v.optional(v.id("approvals")),
  expectedImplementationId: v.optional(v.id("captures")),
  claimed: v.optional(v.boolean()), createdAt: v.number(),
  // The owner's answer to a running result that has not been checked yet. The check copies it.
  acceptance: v.optional(ownerAnswer),
}).index("by_project", ["projectId"]).index("by_storage_id", ["storageId"]).index("by_approval", ["approvalId"]);
