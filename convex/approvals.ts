import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertServiceSecret, constantTimeEqual, getSessionProjectScope, now, requireUnscopedUser } from "./authHelpers";
import { answerFrom } from "./captureSchema";
import { decodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import { resolvePickedBrainstormOption, sanitizeAgentDirections } from "../lib/canvas/agent-direction";
import { sameCaptureState, sha256Hex, type CaptureMetadata } from "../lib/verify/approval";
import { choiceFrom } from "../lib/verify/choice";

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
  await authorizeService(ctx, { projectId, serviceSecret, actingUserId });
}

async function authorizeService(ctx: QueryCtx, { projectId, serviceSecret, actingUserId }: Access & { serviceSecret: string }) {
  assertServiceSecret(serviceSecret, { userlessAgent: actingUserId === undefined });
  if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");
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

// Both the canvas and a verified cloud session enter the same owner-only
// ledger. Their respective mutations validate the saved selection first.
export async function recordApproval(
  ctx: MutationCtx,
  manifest: Pick<Doc<"approvals">, "version" | "projectId" | "directionId" | "pickedOptionMessageId" |
    "optionId" | "itemId" | "expectedRevision" | "targetCaptureId" | "metadata" | "beforeCaptureId" |
    "beforeMetadata" | "annotations" | "reason" | "choice" | "approvedBy" | "approvedAt" | "previousApprovalId">,
) {
  const approvalId = await ctx.db.insert("approvals", { ...manifest, current: true, approvalHash: "" });
  const approvalHash = await sha256Hex(stableSerialize({ ...manifest, approvalId }));
  await ctx.db.patch(approvalId, { approvalHash });
  if (manifest.previousApprovalId)
    await ctx.db.patch(manifest.previousApprovalId, { current: false, targetConnectionId: undefined });
  await ctx.db.patch(manifest.targetCaptureId, { approvalId, claimed: true });
  if (manifest.beforeCaptureId) await ctx.db.patch(manifest.beforeCaptureId, { approvalId, claimed: true });
  return approvalId;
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

    // Read from the saved thread, so a caller cannot describe a choice the owner never saw.
    const choice = choiceFrom(direction, { optionMessageId: pickedOptionMessageId, optionId });
    const manifest = {
      version: 1 as const,
      projectId, directionId, pickedOptionMessageId, optionId, itemId,
      expectedRevision: doc.revision,
      targetCaptureId: target._id,
      metadata: target.metadata,
      ...(before ? { beforeCaptureId: before._id, beforeMetadata: before.metadata } : {}),
      annotations: args.annotations,
      ...(args.reason ? { reason: args.reason } : {}),
      ...(choice ? { choice } : {}),
      approvedBy,
      approvedAt: now(),
      ...(previous ? { previousApprovalId: previous._id } : {}),
    };
    return recordApproval(ctx, manifest);
  },
});

async function publicApproval(ctx: QueryCtx, row: Doc<"approvals">) {
  const uncheckedId = row.pendingImplementationCaptureId ?? (row.latestReview ? undefined : row.implementationCaptureId);
  const unchecked = uncheckedId && await ctx.db.get(uncheckedId);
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
    choice: row.choice,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    previousApprovalId: row.previousApprovalId,
    approvalHash: row.approvalHash,
    current: row.current,
    acknowledgedAt: row.acknowledgedAt,
    codeRevision: row.codeRevision,
    pendingImplementationCaptureId: row.pendingImplementationCaptureId,
    implementationCaptureId: row.implementationCaptureId,
    implementedAt: row.implementedAt,
    // A staged replacement suspends the previous verdict until linked or discarded.
    latestReview: row.pendingImplementationCaptureId ? undefined : row.latestReview,
    // The owner's answer to a result that still needs its check.
    uncheckedAcceptance: unchecked ? unchecked.acceptance : undefined,
    verifiedAt: row.pendingImplementationCaptureId ? undefined : row.verifiedAt,
  };
}

export const history = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await builder(ctx, projectId);
    const rows = await ctx.db.query("approvals")
      .withIndex("by_project_current", (q) => q.eq("projectId", projectId)).order("desc").collect();
    return Promise.all(rows.map((row) => publicApproval(ctx, row)));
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
    return Promise.all(rows.map((row) => publicApproval(ctx, row)));
  },
});

type Connection = Doc<"agentTokens"> | Doc<"oauthGrants">;

function eligible(row: Connection, userId: Id<"users">, projectId: Id<"projects">) {
  if (row.userId !== userId || row.revokedAt != null || (row.projectId && row.projectId !== projectId)) return false;
  return "tokenHash" in row ? row.expiresAt == null || row.expiresAt > now() : row.refreshExpiresAt > now();
}

async function connectionsFor(ctx: QueryCtx, userId: Id<"users">, approval: Doc<"approvals">) {
  const [tokens, grants] = await Promise.all([
    ctx.db.query("agentTokens").withIndex("by_user", q => q.eq("userId", userId)).order("desc").take(200),
    ctx.db.query("oauthGrants").withIndex("by_user", q => q.eq("userId", userId)).order("desc").take(200),
  ]);
  const rows: Connection[] = [...tokens, ...grants];
  // An older grant must remain visible for revocation even after many new connections.
  if (approval.targetConnectionId && !rows.some(row => row._id === approval.targetConnectionId)) {
    const shared = await ctx.db.get(approval.targetConnectionId);
    if (shared) rows.push(shared);
  }
  return rows.filter(row => eligible(row, userId, approval.projectId)).map(row => ({
    id: row._id,
    label: "name" in row
      ? `PAT · ${row.name} · ${row.prefix}…`
      : `OAuth · ${row.clientName} · ${row._id.slice(-6)}`,
  }));
}

export const targetConnections = query({
  args: { projectId: v.id("projects"), approvalId: v.id("approvals") },
  handler: async (ctx, { projectId, approvalId }) => {
    const owner = await builder(ctx, projectId);
    const approval = await ctx.db.get(approvalId);
    if (!approval || approval.projectId !== projectId) fail("APPROVAL_NOT_FOUND");
    const connections = approval.current ? await connectionsFor(ctx, owner, approval) : [];
    // Keep an expired connection revocable even when it is absent from the choices.
    return { connections, sharedWith: approval.current ? approval.targetConnectionId : undefined };
  },
});

export const shareTarget = mutation({
  args: {
    projectId: v.id("projects"), approvalId: v.id("approvals"), approvalHash: v.string(),
    connectionId: v.optional(v.string()), expectedConnectionId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const owner = await builder(ctx, args.projectId);
    const approval = await currentApproval(ctx, args);
    if (args.expectedConnectionId !== approval.targetConnectionId) fail("STALE_CONNECTION");
    let targetConnectionId: Connection["_id"] | undefined;
    if (args.connectionId !== undefined) {
      const connections = await connectionsFor(ctx, owner, approval);
      targetConnectionId = connections.find(c => c.id === args.connectionId)?.id;
      if (!targetConnectionId) fail("FORBIDDEN");
    }
    await ctx.db.patch(approval._id, { targetConnectionId });
    return null;
  },
});

const targetArgs = {
  projectId: v.id("projects"), approvalId: v.id("approvals"), approvalHash: v.string(),
  serviceSecret: v.string(), actingUserId: v.id("users"), tokenHash: v.string(),
};

// The builder grants one stable connection. Always compare its live credential, including after OAuth rotation.
export const lookupTarget = internalQuery({
  args: targetArgs,
  handler: async (ctx, args) => {
    await authorizeService(ctx, args);
    const approval = await currentApproval(ctx, args);
    if (!approval.targetConnectionId || !args.actingUserId || !args.tokenHash) fail("FORBIDDEN");
    const [user, row] = await Promise.all([ctx.db.get(args.actingUserId), ctx.db.get(approval.targetConnectionId)]);
    if (user?.status !== "active" || !row || !eligible(row, user._id, args.projectId)) fail("FORBIDDEN");
    if ("accessExpiresAt" in row && row.accessExpiresAt <= now()) fail("FORBIDDEN");
    if (!constantTimeEqual("tokenHash" in row ? row.tokenHash : row.accessTokenHash, args.tokenHash)) fail("FORBIDDEN");

    const target = await ctx.db.get(approval.targetCaptureId);
    if (!target?.claimed || target.role !== "target" || target.projectId !== args.projectId ||
        target.approvalId !== args.approvalId || target.metadata.sha256 !== approval.metadata.sha256 ||
        !sameCaptureState(target.metadata, approval.metadata)) fail("CAPTURE_NOT_FOUND");
    return { storageId: target.storageId, metadata: approval.metadata };
  },
});

export const readTarget = action({
  args: targetArgs,
  handler: async (ctx, args): Promise<{ png: ArrayBuffer; metadata: CaptureMetadata }> => {
    const { storageId, metadata } = await ctx.runQuery(internal.approvals.lookupTarget, args);
    const blob = await ctx.storage.get(storageId);
    if (!blob) fail("CAPTURE_NOT_FOUND");
    const png = await blob.arrayBuffer();
    if (await sha256Hex(png) !== metadata.sha256) fail("CAPTURE_NOT_FOUND");
    return { png, metadata };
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
    if (implementation.expectedImplementationId !== approval.implementationCaptureId ||
        (approval.pendingImplementationCaptureId && approval.pendingImplementationCaptureId !== implementation._id)) {
      fail("STALE_IMPLEMENTATION");
    }
    if (!sameCaptureState(approval.metadata, implementation.metadata)) fail("CAPTURE_STATE_MISMATCH");
    await ctx.db.patch(implementation._id, { claimed: true });
    await ctx.db.patch(approval._id, {
      codeRevision,
      pendingImplementationCaptureId: undefined,
      implementationCaptureId: implementation._id,
      implementedAt: now(),
      latestReview: undefined,
      verifiedAt: undefined,
    });
    return null;
  },
});

const reviewIdentity = {
  projectId: v.id("projects"),
  approvalId: v.id("approvals"),
  approvalHash: v.string(),
  implementationCaptureId: v.id("captures"),
};
const reviewService = { serviceSecret: v.string(), actingUserId: v.optional(v.id("users")) };
const evidenceArgs = {
  ...reviewIdentity, ...reviewService,
  side: v.union(v.literal("target"), v.literal("implementation")),
};
const reviewArgs = {
  ...reviewIdentity,
  codeRevision: v.string(),
  verdict: v.union(v.literal("pass"), v.literal("fail"), v.literal("inconclusive")),
  reason: v.string(),
};

// The review worker can only read the two captures linked to the current approval.
export const lookupReviewEvidence = internalQuery({
  args: evidenceArgs,
  handler: async (ctx, args) => {
    await authorizeService(ctx, args);
    const approval = await ctx.db.get(args.approvalId);
    if (!approval) return null;
    if (approval.projectId !== args.projectId) fail("PROJECT_FORBIDDEN");
    if (!approval.current || approval.approvalHash !== args.approvalHash || approval.pendingImplementationCaptureId ||
        approval.implementationCaptureId !== args.implementationCaptureId || !approval.codeRevision) return null;

    const id = args.side === "target" ? approval.targetCaptureId : approval.implementationCaptureId;
    const row = await ctx.db.get(id);
    if (!row?.claimed || row.projectId !== args.projectId || row.approvalId !== args.approvalId ||
        row.role !== args.side || !sameCaptureState(row.metadata, approval.metadata) ||
        (args.side === "target" && row.metadata.sha256 !== approval.metadata.sha256)) return null;
    return { storageId: row.storageId, metadata: row.metadata, codeRevision: approval.codeRevision };
  },
});

// Fetch one side per call so two large PNGs never share an action response.
export const reviewEvidence = action({
  args: evidenceArgs,
  handler: async (ctx, args): Promise<{ png: ArrayBuffer; metadata: CaptureMetadata; codeRevision: string } | null> => {
    const source = await ctx.runQuery(internal.approvals.lookupReviewEvidence, args);
    if (!source) return null;
    const blob = await ctx.storage.get(source.storageId);
    if (!blob) return null;
    const png = await blob.arrayBuffer();
    if (await sha256Hex(png) !== source.metadata.sha256) return null;
    return { png, metadata: source.metadata, codeRevision: source.codeRevision };
  },
});

type Review = Omit<Doc<"approvalReviews">, "_id" | "_creationTime" | "reviewedAt" | "acceptance">;

// Recheck approval and implementation in the same transaction as the verdict.
async function appendReview(ctx: MutationCtx, args: Review) {
  const { projectId, approvalId, approvalHash, implementationCaptureId, codeRevision, verdict, reason } = args;
  const approval = await currentApproval(ctx, args);
  if (approval.pendingImplementationCaptureId || approval.implementationCaptureId !== implementationCaptureId ||
      approval.codeRevision !== codeRevision) fail("STALE_IMPLEMENTATION");
  if (approval.latestReview) fail("ALREADY_REVIEWED");
  if (reason.length > 2_000) fail("REVIEW_TOO_LARGE");
  const reviewedAt = now();
  // An exact match needs no acceptance, so an earlier answer only joins a verdict that found differences.
  const acceptance = verdict === "pass" ? undefined : (await ctx.db.get(implementationCaptureId))?.acceptance;
  const result = { verdict, reason, reviewedAt, ...(acceptance ? { acceptance } : {}) };
  await ctx.db.insert("approvalReviews", {
    projectId, approvalId, approvalHash, implementationCaptureId, codeRevision, ...result,
  });
  await ctx.db.patch(approval._id, {
    latestReview: result,
    verifiedAt: verdict === "pass" ? reviewedAt : undefined,
  });
  return null;
}

export const recordReview = internalMutation({
  args: reviewArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
    return appendReview(ctx, args);
  },
});

export const commitReview = mutation({
  args: { ...reviewArgs, ...reviewService },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authorizeService(ctx, args);
    return appendReview(ctx, args);
  },
});

// Only the signed-in owner can accept differences. Agents write verdicts with the service secret,
// which has no route here. verifiedAt stays unset because it means an exact match.
// Before the check, the answer waits on the exact capture the owner saw and goes when it is discarded.
export const acceptDifferences = mutation({
  args: { ...reviewIdentity, reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const acceptedBy = await builder(ctx, args.projectId);
    const approval = await currentApproval(ctx, args);
    const { pendingImplementationCaptureId, latestReview } = approval;
    if ((pendingImplementationCaptureId ?? approval.implementationCaptureId) !== args.implementationCaptureId) {
      fail("STALE_IMPLEMENTATION");
    }
    const acceptance = answerFrom(acceptedBy, args.reason);
    if (pendingImplementationCaptureId || !latestReview) {
      const result = await ctx.db.get(args.implementationCaptureId);
      if (!result) fail("CAPTURE_NOT_FOUND");
      if (result.acceptance) fail("ALREADY_ACCEPTED");
      await ctx.db.patch(result._id, { acceptance });
      return null;
    }
    if (latestReview.verdict === "pass") fail("NOTHING_TO_ACCEPT");
    if (latestReview.acceptance) fail("ALREADY_ACCEPTED");
    const review = await ctx.db.query("approvalReviews")
      .withIndex("by_approval", (q) => q.eq("approvalId", approval._id)).order("desc").first();
    if (!review) fail("NOTHING_TO_ACCEPT");
    await ctx.db.patch(review._id, { acceptance });
    await ctx.db.patch(approval._id, { latestReview: { ...latestReview, acceptance } });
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
