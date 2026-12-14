import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { canWriteProject, getSessionProjectScope } from "./authHelpers";
import { captureMetadata, captureRole } from "./captureSchema";
import { sameCaptureState, validateCapture } from "../lib/verify/approval";

async function requireBuilder(ctx: QueryCtx, projectId: Id<"projects">) {
  const { project } = await canWriteProject(ctx, projectId);
  if (await getSessionProjectScope(ctx)) throw new Error("Open Studio directly to manage private captures.");
  return project;
}

export const destination = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => (await requireBuilder(ctx, projectId)).name,
});

const capture = { projectId: v.id("projects"), captureId: v.id("captures") };
const upload = {
  projectId: v.id("projects"), role: captureRole, metadata: captureMetadata,
  approvalId: v.optional(v.id("approvals")),
  handoffHash: v.optional(v.string()),
  expectedImplementationId: v.optional(v.id("captures")),
};

export const authorizeWrite = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireBuilder(ctx, projectId);
    return null;
  },
});

export const authorizeRead = internalQuery({
  args: capture,
  handler: async (ctx, { projectId, captureId }) => {
    await requireBuilder(ctx, projectId);
    const row = await ctx.db.get(captureId);
    if (!row || row.projectId !== projectId) throw new Error("Capture unavailable");
    return row.storageId;
  },
});

export const read = action({
  args: capture,
  handler: async (ctx, args): Promise<ArrayBuffer> => {
    const id = await ctx.runQuery(internal.captures.authorizeRead, args);
    const blob = await ctx.storage.get(id);
    if (!blob) throw new Error("Capture unavailable");
    return blob.arrayBuffer();
  },
});

export const commit = internalMutation({
  args: { ...upload, storageId: v.id("_storage") },
  handler: async (ctx, { handoffHash, ...args }) => {
    await requireBuilder(ctx, args.projectId);
    if (args.role === "implementation") {
      const approval = args.approvalId && await ctx.db.get(args.approvalId);
      if (!approval?.current || approval.projectId !== args.projectId) throw new Error("Approval unavailable");
      if (approval.implementationCaptureId !== args.expectedImplementationId) throw new Error("STALE_IMPLEMENTATION");
      if (handoffHash !== undefined) {
        if (approval.approvalHash !== handoffHash) throw new Error("STALE_APPROVAL");
        if (approval.pendingImplementationCaptureId) throw new Error("UPLOAD_PENDING");
        if (!sameCaptureState(approval.metadata, args.metadata)) throw new Error("CAPTURE_STATE_MISMATCH");
      }
    } else if (args.approvalId || args.expectedImplementationId || handoffHash !== undefined) throw new Error("Unexpected approval");
    const captureId = await ctx.db.insert("captures", { ...args, createdAt: Date.now() });
    if (args.approvalId && handoffHash !== undefined) {
      await ctx.db.patch(args.approvalId, { pendingImplementationCaptureId: captureId });
    }
    await ctx.scheduler.runAfter(24 * 60 * 60 * 1000, internal.captures.expire, { captureId });
    return captureId;
  },
});

export const save = action({
  args: { ...upload, png: v.bytes() },
  handler: async (ctx, { png, ...args }): Promise<Id<"captures">> => {
    await ctx.runQuery(internal.captures.authorizeWrite, { projectId: args.projectId });
    await validateCapture(png, args.metadata);
    const storageId = await ctx.storage.store(new Blob([png], { type: "image/png" }));
    try {
      return await ctx.runMutation(internal.captures.commit, { ...args, storageId });
    } catch (error) {
      await ctx.storage.delete(storageId);
      throw error;
    }
  },
});

async function discardDraft(ctx: MutationCtx, id: Id<"captures">, projectId?: Id<"projects">) {
  const row = await ctx.db.get(id);
  if (!row || (projectId && row.projectId !== projectId)) return;
  if (row.claimed || (row.role !== "implementation" && row.approvalId)) return;
  if (row.approvalId) {
    const approval = await ctx.db.get(row.approvalId);
    if (approval?.pendingImplementationCaptureId === id) {
      await ctx.db.patch(approval._id, { pendingImplementationCaptureId: undefined });
    }
  }
  await ctx.storage.delete(row.storageId);
  await ctx.db.delete(id);
}

export const expire = internalMutation({
  args: { captureId: v.id("captures") },
  handler: (ctx, { captureId }) => discardDraft(ctx, captureId),
});

export const remove = mutation({
  args: capture,
  handler: async (ctx, { projectId, captureId }) => {
    await requireBuilder(ctx, projectId);
    await discardDraft(ctx, captureId, projectId);
  },
});
