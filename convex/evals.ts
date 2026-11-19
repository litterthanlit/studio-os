/* eslint-disable @typescript-eslint/no-explicit-any */
// Judge calibration (master plan 2.4). Benchmarks import design pairs with the service
// secret; admins label them A / B / tie with a reason; the agreement script reads both.
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAdmin } from "./authHelpers";

const choice = v.union(v.literal("a"), v.literal("b"), v.literal("tie"));

function assertServiceSecret(value: string) {
  const expected = process.env.CONVEX_INTERNAL_API_SECRET;
  if (!expected || value !== expected) throw new Error("FORBIDDEN");
}

/** Benchmarks: insert or replace pairs (idempotent on pairId). */
export const importPairs = mutation({
  args: {
    serviceSecret: v.string(),
    pairs: v.array(
      v.object({
        pairId: v.string(),
        set: v.string(),
        category: v.string(),
        prompt: v.string(),
        aImage: v.string(),
        bImage: v.string(),
        aSource: v.string(),
        bSource: v.string(),
        judge: v.optional(v.object({ winner: choice, confidence: v.number(), model: v.string() })),
      }),
    ),
  },
  handler: async (ctx, { serviceSecret, pairs }) => {
    assertServiceSecret(serviceSecret);
    for (const pair of pairs.slice(0, 200)) {
      const { aImage, bImage, ...meta } = pair;
      const existing = await ctx.db.query("evalPairs").withIndex("by_pair", (q) => q.eq("pairId", pair.pairId)).unique();
      if (existing) await ctx.db.replace(existing._id, { ...meta, createdAt: existing.createdAt });
      else await ctx.db.insert("evalPairs", { ...meta, createdAt: Date.now() });

      const existingImages = await ctx.db.query("evalPairImages").withIndex("by_pair", (q) => q.eq("pairId", pair.pairId)).unique();
      if (existingImages) await ctx.db.replace(existingImages._id, { pairId: pair.pairId, aImage, bImage });
      else await ctx.db.insert("evalPairImages", { pairId: pair.pairId, aImage, bImage });
    }
    return { imported: Math.min(pairs.length, 200) };
  },
});

/** Admin labeling queue: the next pair this admin has not labelled, plus progress. Sources are withheld. */
export const nextPair = query({
  args: { set: v.optional(v.string()) },
  handler: async (ctx, { set }) => {
    let user;
    try {
      user = await requireAdmin(ctx);
    } catch {
      return { forbidden: true, total: 0, labelled: 0, pair: null };
    }
    const pairs = set
      ? await ctx.db.query("evalPairs").withIndex("by_set", (q) => q.eq("set", set)).take(500)
      : await ctx.db.query("evalPairs").take(500);
    const mine = await ctx.db.query("evalLabels").withIndex("by_labeler_pair", (q) => q.eq("labelerId", user._id)).take(1000);
    const done = new Set(mine.map((label) => label.pairId));
    const next = pairs.find((pair) => !done.has(pair.pairId));
    const images = next
      ? await ctx.db.query("evalPairImages").withIndex("by_pair", (q) => q.eq("pairId", next.pairId)).unique()
      : null;
    return {
      total: pairs.length,
      labelled: pairs.filter((pair) => done.has(pair.pairId)).length,
      pair: next
        ? {
            pairId: next.pairId,
            set: next.set,
            category: next.category,
            prompt: next.prompt,
            aImage: images?.aImage ?? next.aImage ?? "",
            bImage: images?.bImage ?? next.bImage ?? "",
          }
        : null,
    };
  },
});

/** Admin: label a pair (one label per admin per pair; relabelling replaces it). */
export const label = mutation({
  args: { pairId: v.string(), choice, reason: v.string() },
  handler: async (ctx, { pairId, choice: picked, reason }) => {
    const user = await requireAdmin(ctx);
    const pair = await ctx.db.query("evalPairs").withIndex("by_pair", (q) => q.eq("pairId", pairId)).unique();
    if (!pair) throw new Error("PAIR_NOT_FOUND");
    const trimmed = reason.trim().slice(0, 500);
    if (!trimmed) throw new Error("REASON_REQUIRED");
    const existing = await ctx.db
      .query("evalLabels")
      .withIndex("by_labeler_pair", (q: any) => q.eq("labelerId", user._id).eq("pairId", pairId))
      .unique();
    if (existing) await ctx.db.patch(existing._id, { choice: picked, reason: trimmed, createdAt: Date.now() });
    else await ctx.db.insert("evalLabels", { pairId, labelerId: user._id, choice: picked, reason: trimmed, createdAt: Date.now() });
    return { ok: true };
  },
});

/** The agreement script: every pair with its judge verdict and human labels. */
export const agreementData = query({
  args: { serviceSecret: v.string(), set: v.optional(v.string()) },
  handler: async (ctx, { serviceSecret, set }) => {
    assertServiceSecret(serviceSecret);
    const pairs = set
      ? await ctx.db.query("evalPairs").withIndex("by_set", (q) => q.eq("set", set)).take(1000)
      : await ctx.db.query("evalPairs").take(1000);
    return Promise.all(
      pairs.map(async (pair) => ({
        pairId: pair.pairId,
        category: pair.category,
        aSource: pair.aSource,
        bSource: pair.bSource,
        judge: pair.judge ?? null,
        labels: (await ctx.db.query("evalLabels").withIndex("by_pair", (q) => q.eq("pairId", pair.pairId)).collect()).map((label) => ({
          choice: label.choice,
          reason: label.reason,
        })),
      })),
    );
  },
});
