/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { canWriteProject, now, requireUser } from "./authHelpers";

/**
 * Canvas image uploads go to Convex file storage; the canvas document keeps
 * only `{ imageUrl, storageId, contentHash }`. Flow:
 *   1. generateUploadUrl → client POSTs the (downscaled) image bytes
 *   2. register → records ownership and returns the served URL
 * Identical content in the same project dedupes to the existing asset.
 */

const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export const generateUploadUrl = mutation({
  args: { projectId: v.id("projects") },
  returns: v.string(),
  handler: async (ctx, args) => {
    await canWriteProject(ctx, args.projectId);
    return await ctx.storage.generateUploadUrl();
  },
});

export const register = mutation({
  args: {
    projectId: v.id("projects"),
    storageId: v.id("_storage"),
    contentHash: v.string(),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
  },
  returns: v.object({
    url: v.string(),
    storageId: v.id("_storage"),
    contentHash: v.string(),
    deduped: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await canWriteProject(ctx, args.projectId);
    if (!/^[a-f0-9]{64}$/.test(args.contentHash)) throw new Error("INVALID_CONTENT_HASH");

    // Never mint a public asset URL for a private approval image.
    if (await ctx.db.query("captures").withIndex("by_storage_id", q => q.eq("storageId", args.storageId)).first()) {
      throw new Error("FORBIDDEN");
    }
    const storageRefs = await ctx.db
      .query("assets")
      .withIndex("by_storage_id", (q: any) => q.eq("storageId", args.storageId))
      .take(200);
    if (storageRefs.some((row: any) => row.ownerId !== user._id)) {
      throw new Error("FORBIDDEN");
    }
    const sameProjectRow = storageRefs.find((row: any) => row.projectId === args.projectId);
    if (sameProjectRow) {
      return {
        url: sameProjectRow.url,
        storageId: sameProjectRow.storageId,
        contentHash: sameProjectRow.hash,
        deduped: true,
      };
    }

    const meta = await ctx.db.system.get(args.storageId);
    if (!meta) throw new Error("UPLOAD_NOT_FOUND");
    const contentType = meta.contentType ?? "application/octet-stream";
    if (!ALLOWED_TYPES.has(contentType) || meta.size > MAX_ASSET_BYTES) {
      if (storageRefs.length === 0) {
        await ctx.storage.delete(args.storageId);
      }
      throw new Error("UNSUPPORTED_UPLOAD");
    }

    const existing = await ctx.db
      .query("assets")
      .withIndex("by_project_hash", (q: any) => q.eq("projectId", args.projectId).eq("hash", args.contentHash))
      .first();
    if (existing && existing.storageId !== args.storageId) {
      const existingUrl = await ctx.storage.getUrl(existing.storageId);
      if (existingUrl) {
        if (storageRefs.length === 0) {
          await ctx.storage.delete(args.storageId);
        }
        return { url: existingUrl, storageId: existing.storageId, contentHash: args.contentHash, deduped: true };
      }
    }

    const url = await ctx.storage.getUrl(args.storageId);
    if (!url) throw new Error("UPLOAD_NOT_FOUND");
    if (!existing) {
      await ctx.db.insert("assets", {
        ownerId: user._id,
        projectId: args.projectId,
        storageId: args.storageId,
        url,
        hash: args.contentHash,
        mime: contentType,
        byteSize: meta.size,
        ...(args.width ? { width: args.width } : {}),
        ...(args.height ? { height: args.height } : {}),
        source: "upload",
        createdAt: now(),
      });
    }
    return { url, storageId: args.storageId, contentHash: args.contentHash, deduped: false };
  },
});
