/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { getCurrentUser, now, requireUser } from "./authHelpers";

type InspirationImage = Doc<"inspirationImages">;

const DEFAULT_INSPIRATION_LIMIT = 9;
const MAX_INSPIRATION_LIMIT = 20;
const DEFAULT_LIKES_LIMIT = 200;
const MAX_LIKES_LIMIT = 500;

function clampLimit(raw: number | undefined, fallback: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(Math.floor(raw), max));
}

function clampMinScore(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 75;
  return Math.max(0, Math.min(raw, 100));
}

async function fetchTopCuratedImages(
  ctx: QueryCtx | MutationCtx,
  minScore: number,
  limit: number,
): Promise<InspirationImage[]> {
  if (limit <= 0) return [];
  const featured = await ctx.db
    .query("inspirationImages")
    .withIndex("by_status_score", (q) =>
      q.eq("curationStatus", "featured").gte("scoreOverall", minScore),
    )
    .order("desc")
    .take(limit);
  if (featured.length >= limit) return featured;

  const approved = await ctx.db
    .query("inspirationImages")
    .withIndex("by_status_score", (q) =>
      q.eq("curationStatus", "approved").gte("scoreOverall", minScore),
    )
    .order("desc")
    .take(limit - featured.length);
  return [...featured, ...approved];
}

export const listPublic = query({
  args: {
    limit: v.optional(v.number()),
    minScore: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = clampLimit(args.limit, DEFAULT_INSPIRATION_LIMIT, MAX_INSPIRATION_LIMIT);
    const minScore = clampMinScore(args.minScore);
    const selected = await fetchTopCuratedImages(ctx, minScore, limit);
    return selected.map(normalizeImage);
  },
});

export const getDaily = mutation({
  args: {
    limit: v.optional(v.number()),
    minScore: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const dateKey = new Date().toISOString().slice(0, 10);
    const cached = await ctx.db
      .query("inspirationDaily")
      .withIndex("by_user_date", (q: any) => q.eq("userId", user._id).eq("dateKey", dateKey))
      .unique();
    if (cached) {
      const uniqueIds: Id<"inspirationImages">[] = [...new Set(cached.imageIds)];
      const fetched = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
      const byId = new Map<Id<"inspirationImages">, InspirationImage>();
      for (const image of fetched) {
        if (image) byId.set(image._id, image);
      }
      return {
        images: cached.imageIds
          .map((id: Id<"inspirationImages">) => byId.get(id))
          .filter((image): image is InspirationImage => image !== undefined)
          .map(normalizeImage),
        collection: cached.collection ?? "Daily Inspiration",
        scored: true,
      };
    }

    const limit = clampLimit(args.limit, DEFAULT_INSPIRATION_LIMIT, MAX_INSPIRATION_LIMIT);
    const minScore = clampMinScore(args.minScore);
    const selected = await fetchTopCuratedImages(ctx, minScore, limit);
    const images = selected.map(normalizeImage);
    const imageIds: Id<"inspirationImages">[] = selected.map((image) => image._id);
    const time = now();

    await ctx.db.insert("inspirationDaily", {
      userId: user._id,
      dateKey,
      imageIds,
      collection: "Curated",
      createdAt: time,
      updatedAt: time,
    });
    await Promise.all(
      selected.map((image) =>
        ctx.db.patch(image._id, {
          displayCount: image.displayCount + 1,
          lastDisplayedAt: time,
          updatedAt: time,
        }),
      ),
    );
    return { images, collection: "Curated", scored: true };
  },
});

export const listLikes = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const limit = clampLimit(args.limit, DEFAULT_LIKES_LIMIT, MAX_LIKES_LIMIT);
    if (limit <= 0) return [];
    return await ctx.db
      .query("inspirationLikes")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(limit);
  },
});

export const like = mutation({
  args: {
    imageId: v.id("inspirationImages"),
    feedbackTags: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const image = await ctx.db.get(args.imageId);
    if (!image || image.curationStatus === "rejected") throw new Error("IMAGE_NOT_FOUND");
    const existing = await ctx.db
      .query("inspirationLikes")
      .withIndex("by_user_image", (q: any) => q.eq("userId", user._id).eq("imageId", args.imageId))
      .unique();
    if (existing) return existing._id;
    return await ctx.db.insert("inspirationLikes", {
      userId: user._id,
      imageId: args.imageId,
      feedbackTags: (args.feedbackTags ?? []).slice(0, 12),
      likedAt: now(),
    });
  },
});

export const unlike = mutation({
  args: { imageId: v.id("inspirationImages") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const existing = await ctx.db
      .query("inspirationLikes")
      .withIndex("by_user_image", (q: any) => q.eq("userId", user._id).eq("imageId", args.imageId))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
    return { ok: true };
  },
});

function normalizeImage(img: InspirationImage) {
  return {
    id: img._id,
    source: img.source,
    sourceId: img.sourceId,
    imageUrl: img.imageUrl,
    thumbnailUrl: img.thumbnailUrl,
    title: img.title,
    scores: {
      composition: img.scoreComposition,
      color: img.scoreColor,
      mood: img.scoreMood,
      uniqueness: img.scoreUniqueness,
      overall: img.scoreOverall,
    },
    tags: img.tags,
    colors: img.colors,
    mood: img.mood,
    style: img.style,
    displayCount: img.displayCount,
  };
}
