import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { assertServiceSecret, getSessionProjectScope, now, requireUnscopedUser } from "./authHelpers";
import { decodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import { resolvePickedBrainstormOption, sanitizeAgentDirections } from "../lib/canvas/agent-direction";
import { sameCaptureState, sha256Hex } from "../lib/verify/approval";

const agentArgs = {
  projectId: v.id("projects"),
  serviceSecret: v.optional(v.string()),
  actingUserId: v.optional(v.id("users")),
};
type Access = { projectId: Id<"projects">; serviceSecret?: string; actingUserId?: Id<"users"> };

function fail(code: string): never {
  throw new ConvexError({ code });
}

// Shared/public visibility never grants access to private decisions.
async function builder(ctx: QueryCtx, projectId: Id<"projects">) {
  const user = await requireUnscopedUser(ctx);
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
  if (project.ownerId !== user._id) fail("PROJECT_FORBIDDEN");
  return user._id;
}

async function authorize(ctx: QueryCtx, { projectId, serviceSecret, actingUserId }: Access) {
  if (serviceSecret === undefined) {
    if (actingUserId !== undefined) fail("FORBIDDEN");
    await builder(ctx, projectId);
    return;
  }
  if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");
  assertServiceSecret(serviceSecret, { userlessAgent: actingUserId === undefined });
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
  if (actingUserId !== undefined && project.ownerId !== actingUserId) fail("PROJECT_FORBIDDEN");
}

async function capture(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  captureId: Id<"captures">,
  role: Doc<"captures">["role"],
  approvalId?: Id<"approvals">,
) {
  const row = await ctx.db.get(captureId);
  if (!row || row.projectId !== projectId) fail("CAPTURE_NOT_FOUND");
  if (row.role !== role || row.approvalId !== approvalId) fail("INVALID_CAPTURE");
  if (row.claimed) fail("CAPTURE_ALREADY_USED");
  if (!(await ctx.db.system.get(row.storageId))) fail("CAPTURE_NOT_FOUND");
  return row;
}

async function currentApproval(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; approvalId: Id<"approvals">; approvalHash: string },
) {
  const row = await ctx.db.get(args.approvalId);
  if (!row || row.projectId !== args.projectId) fail("APPROVAL_NOT_FOUND");
  if (!row.current || row.approvalHash !== args.approvalHash) fail("STALE_APPROVAL");
  return row;
}

export const approve = mutation({
  args: {
    projectId: v.id("projects"),
    expectedRevision: v.number(),
    directionId: v.string(),
    pickedOptionMessageId: v.string(),
    optionId: v.string(),
    itemId: v.string(),
    targetCaptureId: v.id("captures"),
    beforeCaptureId: v.optional(v.id("captures")),
    annotations: v.string(),
    reason: v.optional(v.string()),
    previousApprovalId: v.optional(v.id("approvals")),
  },
  returns: v.id("approvals"),
  handler: async (ctx, args) => {
    const { projectId, directionId, pickedOptionMessageId, optionId, itemId } = args;
    const approvedBy = await builder(ctx, projectId);
    if (args.annotations.length > 16_000 || (args.reason?.length ?? 0) > 2_000) fail("APPROVAL_TOO_LARGE");
    const doc = await ctx.db.query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", projectId)).unique();
    if (!doc || doc.revision !== args.expectedRevision) fail("CANVAS_REVISION_CONFLICT");

    // Resolve only the saved tuple. The caller cannot attach a different artifact to the pick.
    const state = decodeStoredCanvasState(doc.state) as { agentDirections?: unknown; items?: unknown } | null;
    const direction = sanitizeAgentDirections(state?.agentDirections)?.find((d) => d.id === directionId);
    if (
      direction?.status !== "picked" || direction.pickedOptionMessageId !== pickedOptionMessageId ||
      direction.pickedOptionId !== optionId || resolvePickedBrainstormOption(direction)?.option.artifactItemId !== itemId ||
      !Array.isArray(state?.items) || !state.items.some((item) =>
        item?.id === itemId && (item.kind === "artboard" || item.kind === "code"))
    ) fail("INVALID_SELECTION");

    const previous = await ctx.db.query("approvals").withIndex("by_project_direction_current", (q) =>
      q.eq("projectId", projectId).eq("directionId", directionId).eq("current", true),
    ).unique();
    if (previous?._id !== args.previousApprovalId) fail("STALE_APPROVAL");
    const target = await capture(ctx, projectId, args.targetCaptureId, "target");
    const before = args.beforeCaptureId
      ? await capture(ctx, projectId, args.beforeCaptureId, "current-screen")
      : null;
    if (before && !sameCaptureState(before.metadata, target.metadata)) fail("CAPTURE_STATE_MISMATCH");

    const manifest = {
      version: 1 as const,
      projectId, directionId, pickedOptionMessageId, optionId, itemId,
      expectedRevision: doc.revision,
      targetCaptureId: target._id,
      metadata: target.metadata,
      ...(before ? { beforeCaptureId: before._id, beforeMetadata: before.metadata } : {}),
      annotations: args.annotations,
      ...(args.reason ? { reason: args.reason } : {}),
      approvedBy,
      approvedAt: now(),
      ...(previous ? { previousApprovalId: previous._id } : {}),
    };
    // Convex commits the ID allocation, final digest and supersession in one transaction.
    const approvalId = await ctx.db.insert("approvals", { ...manifest, current: true, approvalHash: "" });
    const approvalHash = await sha256Hex(stableSerialize({ ...manifest, approvalId }));
    await ctx.db.patch(approvalId, { approvalHash });
    if (previous) await ctx.db.patch(previous._id, { current: false });
    await ctx.db.patch(target._id, { approvalId, claimed: true });
    if (before) await ctx.db.patch(before._id, { approvalId, claimed: true });
    return approvalId;
  },
});

function publicApproval(row: Doc<"approvals">) {
  // Keep the response limited to the decision and review metadata.
  return {
    approvalId: row._id,
    version: row.version,
    projectId: row.projectId,
    directionId: row.directionId,
    expectedRevision: row.expectedRevision,
    pickedOptionMessageId: row.pickedOptionMessageId,
    optionId: row.optionId,
    itemId: row.itemId,
    targetCaptureId: row.targetCaptureId,
    metadata: row.metadata,
    beforeCaptureId: row.beforeCaptureId,
    beforeMetadata: row.beforeMetadata,
    annotations: row.annotations,
    reason: row.reason,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    previousApprovalId: row.previousApprovalId,
    approvalHash: row.approvalHash,
    current: row.current,
    acknowledgedAt: row.acknowledgedAt,
    codeRevision: row.codeRevision,
    implementationCaptureId: row.implementationCaptureId,
    implementedAt: row.implementedAt,
    latestReview: row.latestReview,
    verifiedAt: row.verifiedAt,
  };
}

export const history = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await builder(ctx, projectId);
    const rows = await ctx.db.query("approvals")
      .withIndex("by_project_current", (q) => q.eq("projectId", projectId)).order("desc").collect();
    return rows.map(publicApproval);
  },
});

export const reviewHistory = query({
  args: { projectId: v.id("projects"), approvalId: v.id("approvals") },
  handler: async (ctx, { projectId, approvalId }) => {
    await builder(ctx, projectId);
    const approval = await ctx.db.get(approvalId);
    if (!approval || approval.projectId !== projectId) return [];
    return ctx.db.query("approvalReviews")
      .withIndex("by_approval", q => q.eq("approvalId", approvalId)).order("desc").collect();
  },
});

export const list = query({
  args: agentArgs,
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const rows = await ctx.db.query("approvals").withIndex("by_project_current", (q) =>
      q.eq("projectId", args.projectId).eq("current", true),
    ).order("desc").collect();
    return rows.map(publicApproval);
  },
});

export const progress = mutation({
  args: {
    ...agentArgs,
    directionId: v.string(),
    approvalId: v.id("approvals"),
    approvalHash: v.string(),
    event: v.union(v.literal("acknowledged"), v.literal("implemented")),
    codeRevision: v.optional(v.string()),
    implementationCaptureId: v.optional(v.id("captures")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const approval = await currentApproval(ctx, args);
    if (args.directionId !== approval.directionId) fail("STALE_APPROVAL");
    if (args.event === "acknowledged") {
      if (approval.acknowledgedAt !== undefined) fail("ALREADY_ACKNOWLEDGED");
      if (args.codeRevision !== undefined || args.implementationCaptureId !== undefined) fail("INVALID_IMPLEMENTATION");
      await ctx.db.patch(approval._id, { acknowledgedAt: now() });
      return null;
    }

    if (approval.acknowledgedAt === undefined) fail("ACKNOWLEDGMENT_REQUIRED");
    const codeRevision = args.codeRevision?.trim();
    if (!codeRevision || codeRevision.length > 256 || !args.implementationCaptureId) fail("INVALID_IMPLEMENTATION");
    const implementation = await capture(ctx, args.projectId, args.implementationCaptureId, "implementation", approval._id);
    // A competing upload may have been linked since this evidence was staged.
    if (implementation.expectedImplementationId !== approval.implementationCaptureId) fail("STALE_IMPLEMENTATION");
    if (!sameCaptureState(approval.metadata, implementation.metadata)) fail("CAPTURE_STATE_MISMATCH");
    await ctx.db.patch(implementation._id, { claimed: true });
    await ctx.db.patch(approval._id, {
      codeRevision,
      implementationCaptureId: implementation._id,
      implementedAt: now(),
      latestReview: undefined,
      verifiedAt: undefined,
    });
    return null;
  },
});

// Only the trusted review worker can append a verdict. Recheck both identities at commit time.
export const recordReview = internalMutation({
  args: {
    projectId: v.id("projects"),
    approvalId: v.id("approvals"),
    approvalHash: v.string(),
    implementationCaptureId: v.id("captures"),
    codeRevision: v.string(),
    verdict: v.union(v.literal("pass"), v.literal("fail"), v.literal("inconclusive")),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
    const approval = await currentApproval(ctx, args);
    if (approval.implementationCaptureId !== args.implementationCaptureId ||
        approval.codeRevision !== args.codeRevision) fail("STALE_IMPLEMENTATION");
    if (approval.latestReview) fail("ALREADY_REVIEWED");
    if (args.reason.length > 2_000) fail("REVIEW_TOO_LARGE");
    const reviewedAt = now();
    await ctx.db.insert("approvalReviews", { ...args, reviewedAt });
    await ctx.db.patch(approval._id, {
      latestReview: { verdict: args.verdict, reason: args.reason, reviewedAt },
      verifiedAt: args.verdict === "pass" ? reviewedAt : undefined,
    });
    return null;
  },
});

export const remove = mutation({
  args: { projectId: v.id("projects"), approvalId: v.id("approvals") },
  returns: v.null(),
  handler: async (ctx, { projectId, approvalId }) => {
    await builder(ctx, projectId);
    const approval = await ctx.db.get(approvalId);
    if (!approval || approval.projectId !== projectId) fail("APPROVAL_NOT_FOUND");
    const captures = await ctx.db.query("captures")
      .withIndex("by_approval", (q) => q.eq("approvalId", approvalId)).collect();
    const reviews = await ctx.db.query("approvalReviews")
      .withIndex("by_approval", (q) => q.eq("approvalId", approvalId)).collect();
    for (const row of captures) {
      if (row.projectId !== projectId) fail("PROJECT_FORBIDDEN");
      if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    for (const row of reviews) await ctx.db.delete(row._id);
    await ctx.db.delete(approvalId);
    return null;
  },
});
