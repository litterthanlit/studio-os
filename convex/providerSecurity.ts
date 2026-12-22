import { v, type ObjectType } from "convex/values";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { assertServiceSecret, now } from "./authHelpers";

const HOUR_MS = 60 * 60 * 1000;
const MAX_COUNTER_ROWS = 8;
const HOURLY_CALLS_PER_ROW = 60;

const providerValidator = v.union(
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("lummi"),
  v.literal("arena"),
  v.literal("pinterest"),
  v.literal("dribbble"),
  v.literal("savee"),
  v.literal("cosmosso"),
  v.literal("resend"),
  v.literal("internal")
);

const costCategoryValidator = v.union(v.literal("free"), v.literal("standard"), v.literal("expensive"));

const consumeArgs = {
  namespace: v.string(),
  subjectKey: v.string(),
  limit: v.number(),
  windowMs: v.number(),
  provider: providerValidator,
  route: v.string(),
  costCategory: costCategoryValidator,
  costUnits: v.optional(v.number()),
};

export const consume = internalMutation({
  args: consumeArgs,
  handler: async (ctx, args) => consumeBucket(ctx, args),
});

export const consumeServerRoute = mutation({
  args: {
    serviceSecret: v.string(),
    ...consumeArgs,
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    return consumeBucket(ctx, args);
  },
});

/**
 * Parallel calls that write one row conflict, and Convex gives up after a few tries. Limits that
 * allow many calls are therefore split over several rows. Each row holds a fixed share and the
 * shares add up to the limit, so the limit stays exact. Low limits, such as the ones on
 * generation, keep one row.
 */
function counterRows(limit: number, windowMs: number) {
  const hourly = Math.min(limit, (limit * HOUR_MS) / windowMs);
  return Math.min(MAX_COUNTER_ROWS, Math.max(1, Math.floor(hourly / HOURLY_CALLS_PER_ROW)));
}

/** `remaining` covers only the row that was used, so more may be left. */
async function consumeBucket(ctx: MutationCtx, args: ObjectType<typeof consumeArgs>) {
  if (args.limit <= 0 || args.windowMs <= 0) throw new Error("INVALID_RATE_LIMIT");

  const time = now();
  const windowStart = Math.floor(time / args.windowMs) * args.windowMs;
  const windowEnd = windowStart + args.windowMs;
  const windowKey = `${args.namespace}:${args.subjectKey}:${windowStart}`;
  const rows = counterRows(args.limit, args.windowMs);
  const firstRow = Math.floor(Math.random() * rows);

  for (let i = 0; i < rows; i++) {
    const row = (firstRow + i) % rows;
    const bucketKey = row === 0 ? windowKey : `${windowKey}#${row}`;
    const bucket = await ctx.db
      .query("rateLimitBuckets")
      .withIndex("by_bucket_key", (q) => q.eq("bucketKey", bucketKey))
      .unique();
    const count = (bucket?.count ?? 0) + 1;
    const share = Math.floor(args.limit / rows) + (row < args.limit % rows ? 1 : 0);
    if (count > share) continue;

    const usage = addUsage(bucket?.usage ?? [], args);
    if (bucket) {
      await ctx.db.patch(bucket._id, { count, usage, updatedAt: time });
    } else {
      await ctx.db.insert("rateLimitBuckets", {
        bucketKey,
        namespace: args.namespace,
        subjectKey: args.subjectKey,
        windowStart,
        windowEnd,
        count,
        usage,
        updatedAt: time,
      });
    }
    return { allowed: true, retryAfterMs: 0, remaining: share - count };
  }

  return { allowed: false, retryAfterMs: Math.max(0, windowEnd - time), remaining: 0 };
}

type Usage = NonNullable<Doc<"rateLimitBuckets">["usage"]>[number];

function addUsage(usage: Usage[], call: Pick<Usage, "provider" | "route" | "costCategory"> & { costUnits?: number }): Usage[] {
  const { provider, route, costCategory, costUnits = 1 } = call;
  const existing = usage.find((entry) => entry.provider === provider && entry.route === route);
  if (!existing) return [...usage, { provider, route, costCategory, requestCount: 1, costUnits }];
  return usage.map((entry) =>
    entry === existing
      ? { ...entry, requestCount: entry.requestCount + 1, costUnits: entry.costUnits + costUnits }
      : entry,
  );
}

/** Adds a finished window's calls to the daily totals. Rows from before usage was kept here are already in them. */
export async function recordUsage(ctx: MutationCtx, bucket: Doc<"rateLimitBuckets">) {
  if (!bucket.usage) return;
  const time = now();
  const dayKey = new Date(bucket.windowStart).toISOString().slice(0, 10);
  const totals = await ctx.db
    .query("providerUsage")
    .withIndex("by_subject_day", (q) => q.eq("subjectKey", bucket.subjectKey).eq("dayKey", dayKey))
    .collect();
  for (const entry of bucket.usage) {
    const total = totals.find((row) => row.provider === entry.provider && row.route === entry.route);
    if (total) {
      await ctx.db.patch(total._id, {
        requestCount: total.requestCount + entry.requestCount,
        costUnits: total.costUnits + entry.costUnits,
        updatedAt: time,
      });
    } else {
      await ctx.db.insert("providerUsage", {
        ...entry,
        subjectKey: bucket.subjectKey,
        dayKey,
        createdAt: time,
        updatedAt: time,
      });
    }
  }
}
