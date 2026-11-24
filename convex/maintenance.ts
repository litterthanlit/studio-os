import { internalMutation } from "./_generated/server";
import { now } from "./authHelpers";

export const PURGE_BATCH_LIMIT = 200;

export const ACTIVE_RATE_LIMIT_NAMESPACES = [
  "api",
  "mcp",
  "oauth",
  "agent",
  "publish",
  "waitlist",
  "agent-canvas",
  "agent-check-taste",
  "agent-critique-day",
  "agent-critique-day-global",
  "agent-critique-design",
  "agent-design-brief",
  "agent-design-contract",
  "agent-generate-screen",
  "agent-generate-screen-set",
  "agent-generation-day",
  "agent-generation-day-global",
  "agent-import-html",
  "agent-presence",
  "agent-projects",
  "agent-references",
  "agent-render",
  "agent-request-design",
  "agent-review-implementation",
  "agent-runs",
  "agent-screen-design",
  "agent-submit-design",
  "agent-visual-review",
  "ai-embed",
  "ai-tag",
  "arena",
  "arena-channel",
  "benchmark-judge",
  "benchmark-raw",
  "benchmark-score",
  "canvas-analyze",
  "canvas-compose",
  "canvas-generate",
  "canvas-generate-system",
  "engine-runs",
  "lummi",
  "render-probe-judge",
  "search",
  "taste-composition",
  "taste-extract",
] as const;

export const purgeExpiredOAuthAndPresence = internalMutation({
  args: {},
  handler: async (ctx) => {
    const time = now();

    // 1. Expired oauthCodes (expiresAt < now - 1h)
    const expiredCodes = await ctx.db
      .query("oauthCodes")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", time - 3_600_000))
      .take(PURGE_BATCH_LIMIT);
    for (const row of expiredCodes) {
      await ctx.db.delete(row._id);
    }

    // 2. Expired oauthGrants (refreshExpiresAt < now - 24h) + their spent refresh tokens
    const expiredGrants = await ctx.db
      .query("oauthGrants")
      .withIndex("by_refresh_expires_at", (q) => q.lt("refreshExpiresAt", time - 86_400_000))
      .take(PURGE_BATCH_LIMIT);
    let deletedGrants = 0;
    let deletedGrantSpentTokens = 0;
    for (const grant of expiredGrants) {
      const spentRows = await ctx.db
        .query("oauthSpentRefreshTokens")
        .withIndex("by_grant", (q) => q.eq("grantId", grant._id))
        .take(PURGE_BATCH_LIMIT);
      for (const spent of spentRows) {
        await ctx.db.delete(spent._id);
        deletedGrantSpentTokens++;
      }
      if (spentRows.length < PURGE_BATCH_LIMIT) {
        await ctx.db.delete(grant._id);
        deletedGrants++;
      }
    }

    // 3. Orphan oauthSpentRefreshTokens (spentAt < now - 31d)
    const orphanSpent = await ctx.db
      .query("oauthSpentRefreshTokens")
      .withIndex("by_spent_at", (q) => q.lt("spentAt", time - 31 * 86_400_000))
      .take(PURGE_BATCH_LIMIT);
    for (const row of orphanSpent) {
      await ctx.db.delete(row._id);
    }

    // 4. Unused oauthClients (lastUsedAt == null && createdAt < now - 30d)
    const oldClients = await ctx.db
      .query("oauthClients")
      .withIndex("by_created_at", (q) => q.lt("createdAt", time - 30 * 86_400_000))
      .take(PURGE_BATCH_LIMIT);
    let deletedClients = 0;
    for (const client of oldClients) {
      if (client.lastUsedAt == null) {
        await ctx.db.delete(client._id);
        deletedClients++;
      }
    }

    // 5. Expired canvasPresence (expiresAt < now - 10m)
    const expiredPresence = await ctx.db
      .query("canvasPresence")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", time - 600_000))
      .take(PURGE_BATCH_LIMIT);
    for (const row of expiredPresence) {
      await ctx.db.delete(row._id);
    }

    return {
      deletedCodes: expiredCodes.length,
      deletedGrants,
      deletedSpentTokens: deletedGrantSpentTokens + orphanSpent.length,
      deletedClients,
      deletedPresence: expiredPresence.length,
    };
  },
});

export const purgeExpiredRateLimitBuckets = internalMutation({
  args: {},
  handler: async (ctx) => {
    const time = now();
    const cutoff = time - 86_400_000;
    let deletedBuckets = 0;

    for (const namespace of ACTIVE_RATE_LIMIT_NAMESPACES) {
      const remaining = PURGE_BATCH_LIMIT - deletedBuckets;
      if (remaining <= 0) break;
      const expired = await ctx.db
        .query("rateLimitBuckets")
        .withIndex("by_namespace_window", (q) =>
          q.eq("namespace", namespace).lt("windowEnd", cutoff),
        )
        .take(remaining);
      for (const bucket of expired) {
        await ctx.db.delete(bucket._id);
        deletedBuckets++;
      }
    }

    return { deletedBuckets };
  },
});
