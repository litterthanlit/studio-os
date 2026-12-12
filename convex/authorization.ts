/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { adminEmails, getSessionProjectScope, getUserByToken, now, requireAdmin } from "./authHelpers";
import { isVerifiedAllowlistedAdmin } from "./authPolicy";

async function resolveAdminIdentityUser(
  ctx: QueryCtx,
  tokenIdentifier: string,
): Promise<{ user: Doc<"users"> | null; disabled: boolean }> {
  const authUserId = await getAuthUserId(ctx);
  if (authUserId) {
    const sessionId = await getAuthSessionId(ctx);
    if (sessionId) {
      const scope = await ctx.db
        .query("embedSessionScopes")
        .withIndex("by_session", (q: any) => q.eq("sessionId", sessionId))
        .unique();
      if (scope && (scope.expiresAt <= now() || scope.userId !== authUserId)) {
        return { user: null, disabled: false };
      }
    }
    try {
      const user = await ctx.db.get(authUserId);
      if (user) {
        return user.status === "disabled"
          ? { user: null, disabled: true }
          : { user, disabled: false };
      }
    } catch {
      // Non-Convex-Auth subject format; fall through to by_token lookup.
    }
  }

  const byToken = await getUserByToken(ctx.db, tokenIdentifier);
  if (!byToken) return { user: null, disabled: false };
  if (byToken.status === "disabled") return { user: null, disabled: true };
  return { user: byToken, disabled: false };
}

/**
 * For Next route handlers that must be admin-only (the benchmark routes): called with the
 * caller's own token, throws unless `requireAdmin` passes. Returns nothing about the user.
 */
export const assertAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return { ok: true as const };
  },
});

export const assertAdminIdentity = internalQuery({
  args: {
    tokenIdentifier: v.string(),
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (await getSessionProjectScope(ctx)) {
      throw new ConvexError({ code: "ADMIN_REQUIRED" });
    }
    const { user, disabled } = await resolveAdminIdentityUser(ctx, args.tokenIdentifier);
    if (disabled) {
      throw new ConvexError({ code: "UNAUTHORIZED" });
    }
    if (!user) {
      const identityAllowlisted = Boolean(args.email && adminEmails().has(args.email.toLowerCase()));
      if (identityAllowlisted) throw new ConvexError({ code: "ADMIN_USER_NOT_STORED" });
      throw new ConvexError({ code: "UNAUTHORIZED" });
    }
    const allowlisted = isVerifiedAllowlistedAdmin(user, adminEmails());
    const role = await ctx.db
      .query("roles")
      .withIndex("by_user_role", (q: any) => q.eq("userId", user._id).eq("role", "admin"))
      .unique();
    if (!allowlisted && !role) throw new ConvexError({ code: "ADMIN_REQUIRED" });
    return { userId: user._id };
  },
});

/**
 * Read-only audit: admin roles granted from the allowlist to users whose email
 * was never verified. Returns no email addresses and writes nothing.
 */
export const listUnverifiedAllowlistAdmins = internalQuery({
  args: {},
  handler: async (ctx) => {
    const roles = await ctx.db
      .query("roles")
      .withIndex("by_role", (q) => q.eq("role", "admin"))
      .collect();
    const rows: Array<{ roleId: string; userId: string; source: string; hasVerifiedEmail: boolean }> = [];
    for (const role of roles) {
      if (role.source !== "allowlist") continue;
      const user = await ctx.db.get(role.userId);
      if (user?.emailVerificationTime) continue;
      rows.push({ roleId: role._id, userId: role.userId, source: role.source, hasVerifiedEmail: false });
    }
    return rows;
  },
});
