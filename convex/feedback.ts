import { v } from "convex/values";
import { reportDays } from "../lib/feedback";
import { internal } from "./_generated/api";
import { internalMutation, mutation } from "./_generated/server";
import { assertServiceSecret, now } from "./authHelpers";
import { PURGE_BATCH_LIMIT } from "./maintenance";

export const save = mutation({
  args: {
    serviceSecret: v.string(),
    reportId: v.string(),
    screen: v.string(),
    reason: v.string(),
    error: v.string(),
    trace: v.optional(v.string()),
  },
  handler: async (ctx, { serviceSecret, ...report }) => {
    assertServiceSecret(serviceSecret);
    await ctx.db.insert("feedbackReports", report);
  },
});

export const purgeOld = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query("feedbackReports")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", now() - reportDays * 86_400_000))
      .take(PURGE_BATCH_LIMIT);
    for (const report of old) await ctx.db.delete(report._id);
    if (old.length === PURGE_BATCH_LIMIT) await ctx.scheduler.runAfter(0, internal.feedback.purgeOld, {});
  },
});
