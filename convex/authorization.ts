/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import { internalQuery, query } from "./_generated/server";
import { adminEmails } from "./auth";
import { requireAdmin } from "./authHelpers";
import { isVerifiedAllowlistedAdmin } from "./authPolicy";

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
    const user = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", args.tokenIdentifier))
      .unique();
    if (!user) {
      const identityAllowlisted = Boolean(args.email && adminEmails().has(args.email.toLowerCase()));
      if (identityAllowlisted) throw new Error("ADMIN_USER_NOT_STORED");
      throw new Error("UNAUTHORIZED");
    }
    const allowlisted = isVerifiedAllowlistedAdmin(user, adminEmails());
    const role = await ctx.db
      .query("roles")
      .withIndex("by_user_role", (q: any) => q.eq("userId", user._id).eq("role", "admin"))
      .unique();
    if (!allowlisted && !role) throw new Error("ADMIN_REQUIRED");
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
