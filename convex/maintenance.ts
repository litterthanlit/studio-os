import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { now } from "./authHelpers";
import { recordUsage } from "./providerSecurity";

export const PURGE_BATCH_LIMIT = 200;

export const purgeExpiredOAuthAndPresence = internalMutation({
  args: {},
  handler: async (ctx) => {
    const time = now();

    const pairings = await ctx.db.query("oauthPairings")
      .withIndex("by_expires_at", q => q.lt("expiresAt", time)).take(PURGE_BATCH_LIMIT);
    for (const row of pairings) await ctx.db.delete(row._id);

    // 1. Expired oauthCodes (expiresAt < now - 1h)
    const expiredCodes = await ctx.db
      .query("oauthCodes")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", time - 3_600_000))
      .take(PURGE_BATCH_LIMIT);
    for (const row of expiredCodes) {
      await ctx.db.delete(row._id);
    }

    // 2. Expired oauthGrants (refreshExpiresAt < now - 24h) + their spent refresh tokens.
    // Shared delete/read budget prevents nested loops from exceeding PURGE_BATCH_LIMIT deletes per tick.
    const expiredGrants = await ctx.db
      .query("oauthGrants")
      .withIndex("by_refresh_expires_at", (q) => q.lt("refreshExpiresAt", time - 86_400_000))
      .take(PURGE_BATCH_LIMIT);
    let remaining = PURGE_BATCH_LIMIT;
    let deletedGrants = 0;
    let deletedGrantSpentTokens = 0;
    for (const grant of expiredGrants) {
      if (remaining <= 0) break;
      const takeLimit = remaining;
      const spentRows = await ctx.db
        .query("oauthSpentRefreshTokens")
        .withIndex("by_grant", (q) => q.eq("grantId", grant._id))
        .take(takeLimit);
      for (const spent of spentRows) {
        await ctx.db.delete(spent._id);
        deletedGrantSpentTokens++;
        remaining--;
      }
      if (spentRows.length < takeLimit && remaining > 0) {
        await ctx.db.delete(grant._id);
        deletedGrants++;
        remaining--;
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

    // 4. Unused oauthClients (lastUsedAt === undefined && createdAt < now - 30d)
    const unusedClients = await ctx.db
      .query("oauthClients")
      .withIndex("by_last_used_created_at", (q) =>
        q.eq("lastUsedAt", undefined).lt("createdAt", time - 30 * 86_400_000),
      )
      .take(PURGE_BATCH_LIMIT);
    for (const client of unusedClients) {
      await ctx.db.delete(client._id);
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
      deletedClients: unusedClients.length,
      deletedPresence: expiredPresence.length,
    };
  },
});

export const purgeExpiredRateLimitBuckets = internalMutation({
  args: {},
  handler: async (ctx) => {
    const finished = await ctx.db
      .query("rateLimitBuckets")
      .withIndex("by_window_end", (q) => q.lt("windowEnd", now()))
      .take(PURGE_BATCH_LIMIT);
    for (const bucket of finished) {
      await recordUsage(ctx, bucket);
      await ctx.db.delete(bucket._id);
    }
    if (finished.length === PURGE_BATCH_LIMIT) {
      await ctx.scheduler.runAfter(0, internal.maintenance.purgeExpiredRateLimitBuckets, {});
    }

    return { deletedBuckets: finished.length };
  },
});
