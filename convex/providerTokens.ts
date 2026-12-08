/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { assertServiceSecret, getSessionProjectScope, getUserByToken, now } from "./authHelpers";

async function resolveUserForToken(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
): Promise<Doc<"users"> | null> {
  const authUserId = await getAuthUserId(ctx);
  if (authUserId) {
    const sessionId = await getAuthSessionId(ctx);
    if (sessionId) {
      const scope = await ctx.db
        .query("embedSessionScopes")
        .withIndex("by_session", (q: any) => q.eq("sessionId", sessionId))
        .unique();
      if (scope && (scope.expiresAt <= now() || scope.userId !== authUserId)) {
        return null;
      }
    }
    try {
      const user = await ctx.db.get(authUserId);
      if (user) {
        return user.status === "disabled" ? null : user;
      }
    } catch {
      // Non-Convex-Auth subject format; fall through to by_token lookup.
    }
  }

  const byToken = await getUserByToken(ctx.db, tokenIdentifier);
  if (!byToken || byToken.status === "disabled") return null;
  return byToken;
}

const provider = v.union(
  v.literal("pinterest"),
  v.literal("arena"),
  v.literal("dribbble"),
  v.literal("savee"),
  v.literal("cosmosso"),
  v.literal("github")
);

export const storeTokens = action({
  args: {
    provider,
    accessToken: v.optional(v.string()),
    refreshToken: v.optional(v.string()),
    scopes: v.array(v.string()),
    expiresAt: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
    const access = args.accessToken ? await encrypt(args.accessToken) : undefined;
    const refresh = args.refreshToken ? await encrypt(args.refreshToken) : undefined;
    await ctx.runMutation(internal.providerTokens.upsertEncrypted, {
      tokenIdentifier: identity.tokenIdentifier,
      provider: args.provider,
      encryptedAccessToken: access,
      encryptedRefreshToken: refresh,
      scopes: args.scopes,
      expiresAt: args.expiresAt,
      metadata: args.metadata,
    });
    return { ok: true };
  },
});

export const getAccessToken = internalAction({
  args: { provider },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
    const row = await ctx.runQuery(internal.providerTokens.getEncryptedForIdentity, {
      tokenIdentifier: identity.tokenIdentifier,
      provider: args.provider,
    });
    if (!row?.encryptedAccessToken) return null;
    return await decrypt(row.encryptedAccessToken);
  },
});

export const upsertEncrypted = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    provider,
    encryptedAccessToken: v.optional(v.string()),
    encryptedRefreshToken: v.optional(v.string()),
    scopes: v.array(v.string()),
    expiresAt: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    if (await getSessionProjectScope(ctx)) {
      throw new ConvexError({ code: "FORBIDDEN" });
    }
    const user = await resolveUserForToken(ctx, args.tokenIdentifier);
    if (!user) throw new ConvexError({ code: "USER_NOT_FOUND" });
    const time = Date.now();
    const existing = await ctx.db
      .query("integrations")
      .withIndex("by_user_provider", (q: any) => q.eq("userId", user._id).eq("provider", args.provider))
      .unique();
    const patch = {
      encryptedAccessToken: args.encryptedAccessToken,
      encryptedRefreshToken: args.encryptedRefreshToken,
      tokenVersion: 1,
      scopes: args.scopes,
      expiresAt: args.expiresAt,
      metadata: args.metadata,
      updatedAt: time,
      rotatedAt: time,
    };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("integrations", {
      userId: user._id,
      provider: args.provider,
      ...patch,
      createdAt: time,
    });
  },
});

export const getEncryptedForIdentity = internalQuery({
  args: {
    tokenIdentifier: v.string(),
    provider,
  },
  handler: async (ctx, args) => {
    const user = await resolveUserForToken(ctx, args.tokenIdentifier);
    if (!user) return null;
    return await ctx.db
      .query("integrations")
      .withIndex("by_user_provider", (q: any) => q.eq("userId", user._id).eq("provider", args.provider))
      .unique();
  },
});

export const storeTokensForServer = action({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    provider,
    accessToken: v.optional(v.string()),
    refreshToken: v.optional(v.string()),
    scopes: v.array(v.string()),
    expiresAt: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  returns: v.object({
    ok: v.boolean(),
    skippedReason: v.optional(v.literal("encryption_key_missing")),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{ ok: boolean; skippedReason?: "encryption_key_missing" }> => {
    assertServiceSecret(args.serviceSecret);
    if ((args.accessToken || args.refreshToken) && !hasEncryptionKey()) {
      return { ok: false, skippedReason: "encryption_key_missing" };
    }
    const encryptedAccessToken = args.accessToken ? await encrypt(args.accessToken) : undefined;
    const encryptedRefreshToken = args.refreshToken ? await encrypt(args.refreshToken) : undefined;
    await ctx.runMutation(internal.providerTokens.upsertEncryptedByUserId, {
      userId: args.userId,
      provider: args.provider,
      encryptedAccessToken,
      encryptedRefreshToken,
      scopes: args.scopes,
      expiresAt: args.expiresAt,
      metadata: args.metadata,
    });
    return { ok: true };
  },
});

export const upsertEncryptedByUserId = internalMutation({
  args: {
    userId: v.id("users"),
    provider,
    encryptedAccessToken: v.optional(v.string()),
    encryptedRefreshToken: v.optional(v.string()),
    scopes: v.array(v.string()),
    expiresAt: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) throw new ConvexError({ code: "USER_NOT_FOUND" });
    const time = Date.now();
    const existing = await ctx.db
      .query("integrations")
      .withIndex("by_user_provider", (q: any) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
    const patch = {
      encryptedAccessToken: args.encryptedAccessToken,
      encryptedRefreshToken: args.encryptedRefreshToken,
      tokenVersion: 1,
      scopes: args.scopes,
      expiresAt: args.expiresAt,
      metadata: args.metadata,
      updatedAt: time,
      rotatedAt: time,
    };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("integrations", {
      userId: args.userId,
      provider: args.provider,
      ...patch,
      createdAt: time,
    });
  },
});

export const getEncryptedByUserId = internalQuery({
  args: {
    userId: v.id("users"),
    provider,
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("integrations")
      .withIndex("by_user_provider", (q: any) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
  },
});

export const getAccessTokenForServer = action({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    provider,
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    assertServiceSecret(args.serviceSecret);
    if (!hasEncryptionKey()) return null;
    const row = await ctx.runQuery(internal.providerTokens.getEncryptedByUserId, {
      userId: args.userId,
      provider: args.provider,
    });
    if (!row?.encryptedAccessToken) return null;
    return await decrypt(row.encryptedAccessToken);
  },
});

export const deleteTokensForServer = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    provider,
  },
  returns: v.object({ deleted: v.boolean() }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const existing = await ctx.db
      .query("integrations")
      .withIndex("by_user_provider", (q: any) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
    if (!existing) return { deleted: false };
    await ctx.db.delete(existing._id);
    return { deleted: true };
  },
});

/**
 * One-shot cleanup for the deleted OAuth-app mode. Its rows (provider "github", metadata.mode "oauth")
 * hold encrypted `repo`-scope (write) tokens that nothing reads any more. GitHub App rows (mode "app")
 * are kept. Idempotent: a second run deletes nothing. Run once per deployment, see docs/deploy/github.md.
 */
export const purgeLegacyGithubOAuthTokens = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("integrations")
      .withIndex("by_provider", (q: any) => q.eq("provider", "github"))
      .collect();
    let deleted = 0;
    for (const row of rows) {
      if (row.provider === "github" && row.metadata?.mode === "oauth") {
        await ctx.db.delete(row._id);
        deleted += 1;
      }
    }
    return { deleted };
  },
});

async function encrypt(value: string) {
  const key = await encryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(value)
  );
  return `v1:${base64(iv)}:${base64(new Uint8Array(encrypted))}`;
}

async function decrypt(value: string) {
  const [version, ivRaw, encryptedRaw] = value.split(":");
  if (version !== "v1" || !ivRaw || !encryptedRaw) throw new Error("INVALID_TOKEN_PAYLOAD");
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(ivRaw) },
    await encryptionKey(),
    fromBase64(encryptedRaw)
  );
  return new TextDecoder().decode(decrypted);
}

function hasEncryptionKey(): boolean {
  return Boolean(process.env.PROVIDER_TOKEN_ENCRYPTION_KEY?.trim());
}

async function encryptionKey() {
  const raw = process.env.PROVIDER_TOKEN_ENCRYPTION_KEY?.trim();
  if (!raw) throw new Error("PROVIDER_TOKEN_ENCRYPTION_KEY is not configured");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function base64(value: Uint8Array) {
  return btoa(String.fromCharCode(...value));
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
