/* eslint-disable @typescript-eslint/no-explicit-any */
// Judge calibration (master plan 2.4). Benchmarks import design pairs with the service
// secret; admins label them A / B / tie with a reason; the agreement script reads both.
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { assertServiceSecret, requireAdmin } from "./authHelpers";

const choice = v.union(v.literal("a"), v.literal("b"), v.literal("tie"));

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

const MAX_AGREEMENT_PAIRS = 1000;
const MAX_AGREEMENT_LABELS = 5000;
const MAX_RANGE_SCAN_ROUNDS = 3;
const PER_PAIR_RECOVERY_CONCURRENCY = 20;
const MAX_TOTAL_LABEL_READS = 25_000;

/** The agreement script: every pair with its judge verdict and human labels. */
export const agreementData = query({
  args: {
    serviceSecret: v.string(),
    set: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { serviceSecret, set, limit }) => {
    assertServiceSecret(serviceSecret);
    const pairLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.max(0, Math.min(Math.floor(limit), MAX_AGREEMENT_PAIRS))
        : MAX_AGREEMENT_PAIRS;
    if (pairLimit <= 0) return [];
    const pairs = set
      ? await ctx.db.query("evalPairs").withIndex("by_set", (q) => q.eq("set", set)).take(pairLimit)
      : await ctx.db.query("evalPairs").take(pairLimit);
    if (pairs.length === 0) return [];

    const pairIdSet = new Set<string>();
    for (const pair of pairs) {
      pairIdSet.add(pair.pairId);
    }
    const sortedPairIds = [...pairIdSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const labelsByPair = new Map<string, Array<{ choice: "a" | "b" | "tie"; reason: string }>>();
    let startIdx = 0;
    let rangeRounds = 0;
    let totalLabelRowsRead = 0;

    // Phase 1: Batched range-jumping scans over [sortedPairIds[startIdx], maxPairId].
    // Asking for batchLimit + 1 proves completeness without triggering overflow on exact
    // boundary counts, and advances startIdx directly past interleaved unrelated noise.
    while (startIdx < sortedPairIds.length && rangeRounds < MAX_RANGE_SCAN_ROUNDS) {
      const remainingBudget = MAX_TOTAL_LABEL_READS - totalLabelRowsRead;
      const batchLimit = Math.min(MAX_AGREEMENT_LABELS, remainingBudget);
      if (batchLimit <= 0) break;

      const rangeMin = sortedPairIds[startIdx]!;
      const rangeMax = sortedPairIds[sortedPairIds.length - 1]!;
      const batch = await ctx.db
        .query("evalLabels")
        .withIndex("by_pair", (q) =>
          rangeMin === rangeMax
            ? q.eq("pairId", rangeMin)
            : q.gte("pairId", rangeMin).lte("pairId", rangeMax),
        )
        .take(batchLimit + 1);
      rangeRounds += 1;
      totalLabelRowsRead += batch.length;

      if (batch.length <= batchLimit) {
        for (const label of batch) {
          if (!pairIdSet.has(label.pairId)) continue;
          const bucket = labelsByPair.get(label.pairId);
          const entry = { choice: label.choice, reason: label.reason };
          if (bucket) bucket.push(entry);
          else labelsByPair.set(label.pairId, [entry]);
        }
        startIdx = sortedPairIds.length;
        break;
      }

      const cutoffPairId = batch[batch.length - 1]!.pairId;
      if (cutoffPairId === rangeMin) {
        throw new ConvexError({
          code: "EVAL_LABELS_LIMIT_EXCEEDED",
          message:
            batchLimit < MAX_AGREEMENT_LABELS
              ? `agreementData exceeded the ${MAX_TOTAL_LABEL_READS}-row label read limit while loading pair "${rangeMin}".`
              : `Pair "${rangeMin}" exceeds the ${MAX_AGREEMENT_LABELS}-label per-pair read limit for agreementData.`,
          pairId: rangeMin,
          maxLabelsPerPair: MAX_AGREEMENT_LABELS,
          maxTotalLabelsRead: MAX_TOTAL_LABEL_READS,
        });
      }

      for (const label of batch) {
        if (label.pairId >= cutoffPairId) break;
        if (!pairIdSet.has(label.pairId)) continue;
        const bucket = labelsByPair.get(label.pairId);
        const entry = { choice: label.choice, reason: label.reason };
        if (bucket) bucket.push(entry);
        else labelsByPair.set(label.pairId, [entry]);
      }

      while (startIdx < sortedPairIds.length && sortedPairIds[startIdx]! < cutoffPairId) {
        startIdx += 1;
      }
    }

    // Phase 2: If multiple disjoint unrelated noise blocks exhausted range rounds,
    // fetch remaining uncovered pairs directly by exact pairId (never clobbering
    // already-completed pairs and failing loudly if per-pair or total read limits are exceeded).
    for (let offset = startIdx; offset < sortedPairIds.length; offset += PER_PAIR_RECOVERY_CONCURRENCY) {
      const chunk = sortedPairIds.slice(offset, offset + PER_PAIR_RECOVERY_CONCURRENCY);
      const remainingBudget = MAX_TOTAL_LABEL_READS - totalLabelRowsRead;
      if (remainingBudget <= 0) {
        throw new ConvexError({
          code: "EVAL_LABELS_LIMIT_EXCEEDED",
          message: `agreementData exceeded the ${MAX_TOTAL_LABEL_READS}-row label read limit with ${sortedPairIds.length - offset} pairs remaining.`,
          remainingPairs: sortedPairIds.length - offset,
          maxTotalLabelsRead: MAX_TOTAL_LABEL_READS,
        });
      }
      const perPairCap = Math.min(MAX_AGREEMENT_LABELS, remainingBudget);
      const fetched = await Promise.all(
        chunk.map(async (pairId) => {
          const rows = await ctx.db
            .query("evalLabels")
            .withIndex("by_pair", (q) => q.eq("pairId", pairId))
            .take(perPairCap + 1);
          return { pairId, rows };
        }),
      );
      for (const { pairId, rows } of fetched) {
        totalLabelRowsRead += rows.length;
        if (rows.length > perPairCap) {
          throw new ConvexError({
            code: "EVAL_LABELS_LIMIT_EXCEEDED",
            message:
              perPairCap < MAX_AGREEMENT_LABELS
                ? `agreementData exceeded the ${MAX_TOTAL_LABEL_READS}-row label read limit while loading pair "${pairId}".`
                : `Pair "${pairId}" exceeds the ${MAX_AGREEMENT_LABELS}-label per-pair read limit for agreementData.`,
            pairId,
            maxLabelsPerPair: MAX_AGREEMENT_LABELS,
            maxTotalLabelsRead: MAX_TOTAL_LABEL_READS,
          });
        }
        if (totalLabelRowsRead > MAX_TOTAL_LABEL_READS) {
          throw new ConvexError({
            code: "EVAL_LABELS_LIMIT_EXCEEDED",
            message: `agreementData exceeded the ${MAX_TOTAL_LABEL_READS}-row label read limit.`,
            pairId,
            maxTotalLabelsRead: MAX_TOTAL_LABEL_READS,
          });
        }
        if (rows.length > 0) {
          labelsByPair.set(
            pairId,
            rows.map((label) => ({ choice: label.choice, reason: label.reason })),
          );
        }
      }
    }

    return pairs.map((pair) => ({
      pairId: pair.pairId,
      category: pair.category,
      aSource: pair.aSource,
      bSource: pair.bSource,
      judge: pair.judge ?? null,
      labels: labelsByPair.get(pair.pairId) ?? [],
    }));
  },
});
