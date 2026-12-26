import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertServiceSecret, now, requireUnscopedUser, writeAuditLog } from "./authHelpers";
import { isValidS256Challenge, verifyPkceS256 } from "../lib/oauth/pkce";
import { getKnownOAuthClient } from "../lib/oauth/known-clients";
import { MAX_REDIRECT_URIS, isAllowedRedirectUri, matchesRegisteredRedirectUri } from "../lib/oauth/redirect-uri";
import {
  OAUTH_ACCESS_TTL_MS,
  OAUTH_CODE_TTL_MS,
  OAUTH_REFRESH_TTL_MS,
  generateOAuthAccessToken,
  generateOAuthClientId,
  generateOAuthCode,
  generateOAuthRefreshToken,
  hashOAuthSecret,
} from "../lib/oauth/tokens";

const MAX_CLIENT_NAME_LENGTH = 80;
const LAST_USED_STAMP_MS = 60 * 1000;

const issuedTokens = v.object({
  accessToken: v.string(),
  refreshToken: v.string(),
  expiresIn: v.number(),
});

type ResolvedOAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  dbId?: Id<"oauthClients">;
};

async function findClient(ctx: MutationCtx, clientId: string): Promise<Doc<"oauthClients"> | null> {
  if (!clientId) return null;
  return await ctx.db
    .query("oauthClients")
    .withIndex("by_client_id", (q) => q.eq("clientId", clientId))
    .unique();
}

async function resolveClient(ctx: MutationCtx, clientId: string): Promise<ResolvedOAuthClient | null> {
  const known = getKnownOAuthClient(clientId);
  if (known) return known;
  const dbClient = await findClient(ctx, clientId);
  if (!dbClient) return null;
  return {
    clientId: dbClient.clientId,
    clientName: dbClient.clientName,
    redirectUris: dbClient.redirectUris,
    dbId: dbClient._id,
  };
}

async function isActiveUser(ctx: QueryCtx | MutationCtx, userId: Id<"users">): Promise<boolean> {
  const user = await ctx.db.get(userId);
  return Boolean(user && user.status === "active");
}

/** Revokes a grant and drops its spent refresh-token rows, which matter only while the grant is live. */
async function revokeGrantRow(ctx: MutationCtx, grantId: Id<"oauthGrants">, time: number) {
  await ctx.db.patch(grantId, { revokedAt: time });
  const spent = await ctx.db
    .query("oauthSpentRefreshTokens")
    .withIndex("by_grant", (q) => q.eq("grantId", grantId))
    .take(500);
  for (const row of spent) await ctx.db.delete(row._id);
}

async function issueTokens(time: number) {
  const accessToken = generateOAuthAccessToken();
  const refreshToken = generateOAuthRefreshToken();
  return {
    accessToken,
    refreshToken,
    accessTokenHash: await hashOAuthSecret(accessToken),
    refreshTokenHash: await hashOAuthSecret(refreshToken),
    accessExpiresAt: time + OAUTH_ACCESS_TTL_MS,
    refreshExpiresAt: time + OAUTH_REFRESH_TTL_MS,
  };
}

export const registerClient = mutation({
  args: {
    clientName: v.optional(v.string()),
    redirectUris: v.array(v.string()),
    serviceSecret: v.string(),
  },
  returns: v.object({
    clientId: v.string(),
    clientName: v.string(),
    redirectUris: v.array(v.string()),
    createdAt: v.number(),
  }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const redirectUris = [...new Set(args.redirectUris)];
    if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
      throw new Error("INVALID_REDIRECT_URI");
    }
    if (!redirectUris.every(isAllowedRedirectUri)) throw new Error("INVALID_REDIRECT_URI");

    const clientName = (args.clientName ?? "").trim().slice(0, MAX_CLIENT_NAME_LENGTH) || "MCP client";
    const clientId = generateOAuthClientId();
    const createdAt = now();
    await ctx.db.insert("oauthClients", { clientId, clientName, redirectUris, createdAt });
    return { clientId, clientName, redirectUris, createdAt };
  },
});

export const getClient = query({
  args: { clientId: v.string() },
  returns: v.union(v.null(), v.object({ clientName: v.string(), redirectUris: v.array(v.string()) })),
  handler: async (ctx, args) => {
    const known = getKnownOAuthClient(args.clientId);
    if (known) return { clientName: known.clientName, redirectUris: known.redirectUris };
    const client = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client) return null;
    return { clientName: client.clientName, redirectUris: client.redirectUris };
  },
});

export const approve = mutation({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    projectId: v.optional(v.id("projects")),
    resource: v.optional(v.string()),
  },
  returns: v.object({ code: v.string() }),
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    const client = await resolveClient(ctx, args.clientId);
    if (!client) throw new Error("INVALID_CLIENT");
    if (!matchesRegisteredRedirectUri(client.redirectUris, args.redirectUri)) {
      throw new Error("INVALID_REDIRECT_URI");
    }
    if (!isValidS256Challenge(args.codeChallenge)) throw new Error("INVALID_CODE_CHALLENGE");
    if (args.projectId) {
      const project = await ctx.db.get(args.projectId);
      if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
      if (project.ownerId !== user._id) throw new Error("PROJECT_FORBIDDEN");
    }

    const code = generateOAuthCode();
    const time = now();
    await ctx.db.insert("oauthCodes", {
      codeHash: await hashOAuthSecret(code),
      clientId: client.clientId,
      userId: user._id,
      projectId: args.projectId,
      redirectUri: args.redirectUri,
      codeChallenge: args.codeChallenge,
      resource: args.resource,
      expiresAt: time + OAUTH_CODE_TTL_MS,
    });
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "oauth.approve",
      targetTable: "oauthClients",
      targetId: client.dbId ?? client.clientId,
      metadata: { clientId: client.clientId, projectId: args.projectId ?? null },
    });
    return { code };
  },
});

// A cloud terminal has no local browser. Only the polling client gets the
// single-use authorization code, and only its CLI has the PKCE verifier.
const PAIR_TTL = 10 * 60_000;

export const startPair = mutation({
  args: {
    clientId: v.string(), redirectUri: v.string(), resource: v.string(),
    codeChallenge: v.string(), serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const client = await findClient(ctx, args.clientId);
    if (!client || !matchesRegisteredRedirectUri(client.redirectUris, args.redirectUri) ||
        !/^http:\/\/127\.0\.0\.1:\d+\/callback(?:\/[a-zA-Z0-9_-]+)?$/.test(args.redirectUri) ||
        !isValidS256Challenge(args.codeChallenge)) throw new Error("INVALID_PAIR");
    const device = generateOAuthCode().slice(-64);
    const confirmation = generateOAuthCode().slice(-8).toUpperCase();
    const expiresAt = now() + PAIR_TTL;
    const requestId = await ctx.db.insert("oauthPairings", {
      clientId: args.clientId, redirectUri: args.redirectUri, resource: args.resource,
      codeChallenge: args.codeChallenge, deviceHash: await hashOAuthSecret(device),
      confirmationHash: await hashOAuthSecret(confirmation), attempts: 0, expiresAt,
    });
    return { requestId, device, confirmation, expiresAt };
  },
});

export const pairInfo = query({
  args: { requestId: v.string() },
  handler: async (ctx, args) => {
    await requireUnscopedUser(ctx);
    const id = ctx.db.normalizeId("oauthPairings", args.requestId);
    const row = id && await ctx.db.get(id);
    if (!row || row.expiresAt <= now() || row.userId || row.denied) return null;
    const client = await ctx.db.query("oauthClients").withIndex("by_client_id",
      q => q.eq("clientId", row.clientId)).unique();
    return client && { name: client.clientName, resource: row.resource };
  },
});

export const decidePair = mutation({
  args: {
    requestId: v.id("oauthPairings"), resource: v.string(),
    decision: v.union(v.literal("deny"), v.object({ projectId: v.id("projects"), confirmation: v.string() })),
  },
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    const row = await ctx.db.get(args.requestId);
    if (!row || row.expiresAt <= now() || row.denied || row.userId || row.resource !== args.resource)
      return "expired";
    if (args.decision === "deny") {
      await ctx.db.patch(row._id, { denied: true });
      return "denied";
    }
    const { projectId, confirmation } = args.decision;
    if (!/^[0-9A-F]{8}$/.test(confirmation) || await hashOAuthSecret(confirmation) !== row.confirmationHash) {
      const attempts = row.attempts + 1;
      await ctx.db.patch(row._id, { attempts, denied: attempts >= 5 });
      return attempts >= 5 ? "denied" : "mismatch";
    }
    const project = await ctx.db.get(projectId);
    if (!project || project.status !== "active" || project.ownerId !== user._id) throw new Error("PROJECT_FORBIDDEN");
    await ctx.db.patch(row._id, { userId: user._id, projectId });
    await writeAuditLog(ctx, {
      actorId: user._id, action: "oauth.approve", targetTable: "oauthClients",
      targetId: row.clientId, metadata: { clientId: row.clientId, projectId, pairing: true },
    });
    return "approved";
  },
});

export const collectPair = mutation({
  args: { device: v.string(), resource: v.string(), serviceSecret: v.string() },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const digest = await hashOAuthSecret(args.device);
    const row = await ctx.db.query("oauthPairings").withIndex("by_device",
      q => q.eq("deviceHash", digest)).unique();
    if (!row || row.resource !== args.resource || row.expiresAt <= now() || row.denied) return null;
    if (!row.userId || !row.projectId) return { pending: true as const };
    const project = await ctx.db.get(row.projectId);
    if (!project || project.status !== "active" || project.ownerId !== row.userId || !(await isActiveUser(ctx, row.userId))) return null;
    await ctx.db.delete(row._id);
    const code = generateOAuthCode();
    await ctx.db.insert("oauthCodes", {
      codeHash: await hashOAuthSecret(code), clientId: row.clientId, userId: row.userId,
      projectId: row.projectId, redirectUri: row.redirectUri, codeChallenge: row.codeChallenge,
      resource: row.resource, expiresAt: now() + OAUTH_CODE_TTL_MS,
    });
    return { pending: false as const, code };
  },
});

export const exchangeCode = mutation({
  args: {
    code: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    codeVerifier: v.string(),
    resource: v.optional(v.string()),
    expectedResource: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.union(v.null(), issuedTokens),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (!args.code) return null;
    const codeHash = await hashOAuthSecret(args.code);
    const row = await ctx.db
      .query("oauthCodes")
      .withIndex("by_hash", (q) => q.eq("codeHash", codeHash))
      .unique();
    if (!row) return null;
    if (row.usedAt != null) {
      // A spent code presented again may have been stolen: end the grant it issued (OAuth 2.1 §4.1.3).
      const issuedGrant = await ctx.db
        .query("oauthGrants")
        .withIndex("by_code", (q) => q.eq("codeId", row._id))
        .first();
      if (issuedGrant && issuedGrant.revokedAt == null) {
        await revokeGrantRow(ctx, issuedGrant._id, now());
        await writeAuditLog(ctx, {
          actorId: issuedGrant.userId,
          action: "oauth.codeReuse",
          targetTable: "oauthGrants",
          targetId: issuedGrant._id,
          metadata: { clientId: issuedGrant.clientId },
        });
      }
      return null;
    }

    const time = now();
    // A code is spent on its first presentation, even a failed one.
    await ctx.db.patch(row._id, { usedAt: time });
    if (row.expiresAt <= time) return null;
    if (row.clientId !== args.clientId || row.redirectUri !== args.redirectUri) return null;
    if (!(await verifyPkceS256(args.codeVerifier, row.codeChallenge))) return null;
    if (row.resource != null && row.resource !== args.expectedResource) return null;
    if (args.resource != null && args.resource !== args.expectedResource) return null;

    const client = await resolveClient(ctx, row.clientId);
    if (!client || !(await isActiveUser(ctx, row.userId))) return null;

    const issued = await issueTokens(time);
    await ctx.db.insert("oauthGrants", {
      userId: row.userId,
      clientId: client.clientId,
      clientName: client.clientName,
      codeId: row._id,
      projectId: row.projectId,
      resource: row.resource ?? args.resource,
      accessTokenHash: issued.accessTokenHash,
      accessExpiresAt: issued.accessExpiresAt,
      refreshTokenHash: issued.refreshTokenHash,
      refreshExpiresAt: issued.refreshExpiresAt,
      createdAt: time,
    });
    if (client.dbId) {
      await ctx.db.patch(client.dbId, { lastUsedAt: time });
    }
    return {
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
    };
  },
});

export const refresh = mutation({
  args: {
    refreshToken: v.string(),
    clientId: v.string(),
    resource: v.optional(v.string()),
    expectedResource: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.union(v.null(), issuedTokens),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (!args.refreshToken) return null;
    const tokenHash = await hashOAuthSecret(args.refreshToken);
    const time = now();

    const grant = await ctx.db
      .query("oauthGrants")
      .withIndex("by_refresh_hash", (q) => q.eq("refreshTokenHash", tokenHash))
      .unique();
    if (!grant) {
      // Reuse of any rotated refresh token: someone else may hold the current one. End the grant.
      const spent = await ctx.db
        .query("oauthSpentRefreshTokens")
        .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
        .first();
      const rotated = spent ? await ctx.db.get(spent.grantId) : null;
      if (rotated && rotated.revokedAt == null) {
        await revokeGrantRow(ctx, rotated._id, time);
        await writeAuditLog(ctx, {
          actorId: rotated.userId,
          action: "oauth.refreshReuse",
          targetTable: "oauthGrants",
          targetId: rotated._id,
          metadata: { clientId: rotated.clientId },
        });
      }
      return null;
    }
    if (grant.revokedAt != null || grant.refreshExpiresAt <= time) return null;
    if (grant.clientId !== args.clientId) return null;
    if (grant.resource != null && grant.resource !== args.expectedResource) return null;
    if (args.resource != null && args.resource !== args.expectedResource) return null;
    if (!(await isActiveUser(ctx, grant.userId))) return null;

    const issued = await issueTokens(time);
    await ctx.db.patch(grant._id, {
      accessTokenHash: issued.accessTokenHash,
      accessExpiresAt: issued.accessExpiresAt,
      refreshTokenHash: issued.refreshTokenHash,
      refreshExpiresAt: issued.refreshExpiresAt,
      lastUsedAt: time,
    });
    await ctx.db.insert("oauthSpentRefreshTokens", { tokenHash: grant.refreshTokenHash, grantId: grant._id, spentAt: time });
    return {
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
    };
  },
});

export const resolveAccessTokenReadOnly = query({
  args: {
    tokenHash: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.id("users"),
      projectId: v.optional(v.id("projects")),
      expiresAt: v.number(),
      needsLastUsedTouch: v.boolean(),
    }),
    v.object({ expired: v.literal(true) }),
  ),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (!args.tokenHash.trim()) return null;

    const grant = await ctx.db
      .query("oauthGrants")
      .withIndex("by_access_hash", (q) => q.eq("accessTokenHash", args.tokenHash))
      .unique();
    if (!grant || grant.revokedAt != null) return null;
    const time = now();
    if (grant.accessExpiresAt <= time) return { expired: true as const };
    if (!(await isActiveUser(ctx, grant.userId))) return null;

    return {
      userId: grant.userId,
      projectId: grant.projectId,
      expiresAt: grant.accessExpiresAt,
      needsLastUsedTouch: grant.lastUsedAt == null || time - grant.lastUsedAt >= LAST_USED_STAMP_MS,
    };
  },
});

export const resolveAccessToken = mutation({
  args: {
    tokenHash: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.id("users"),
      projectId: v.optional(v.id("projects")),
      expiresAt: v.number(),
    }),
    v.object({ expired: v.literal(true) }),
  ),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (!args.tokenHash.trim()) return null;

    const grant = await ctx.db
      .query("oauthGrants")
      .withIndex("by_access_hash", (q) => q.eq("accessTokenHash", args.tokenHash))
      .unique();
    if (!grant || grant.revokedAt != null) return null;
    const time = now();
    if (grant.accessExpiresAt <= time) return { expired: true as const };
    if (!(await isActiveUser(ctx, grant.userId))) return null;

    if (grant.lastUsedAt == null || time - grant.lastUsedAt >= LAST_USED_STAMP_MS) {
      await ctx.db.patch(grant._id, { lastUsedAt: time });
    }
    return {
      userId: grant.userId,
      projectId: grant.projectId,
      expiresAt: grant.accessExpiresAt,
    };
  },
});

export const revokeToken = mutation({
  args: {
    tokenHash: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (!args.tokenHash.trim()) return { ok: true as const };
    const grant =
      (await ctx.db
        .query("oauthGrants")
        .withIndex("by_access_hash", (q) => q.eq("accessTokenHash", args.tokenHash))
        .unique()) ??
      (await ctx.db
        .query("oauthGrants")
        .withIndex("by_refresh_hash", (q) => q.eq("refreshTokenHash", args.tokenHash))
        .unique());
    if (grant && grant.revokedAt == null) {
      await revokeGrantRow(ctx, grant._id, now());
    }
    return { ok: true as const };
  },
});

export const listMyGrants = query({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("oauthGrants"),
      clientName: v.string(),
      projectId: v.optional(v.id("projects")),
      createdAt: v.number(),
      lastUsedAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const user = await requireUnscopedUser(ctx);
    const time = now();
    const rows = await ctx.db
      .query("oauthGrants")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(200);
    return rows
      .filter((row) => row.revokedAt == null && row.refreshExpiresAt > time)
      .sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt))
      .map((row) => ({
        _id: row._id,
        clientName: row.clientName,
        projectId: row.projectId,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
      }));
  },
});

export const revokeGrant = mutation({
  args: { grantId: v.id("oauthGrants") },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    const grant = await ctx.db.get(args.grantId);
    if (!grant || grant.userId !== user._id) throw new Error("GRANT_NOT_FOUND");
    if (grant.revokedAt != null) return { ok: true as const };
    await revokeGrantRow(ctx, args.grantId, now());
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "oauth.revokeGrant",
      targetTable: "oauthGrants",
      targetId: args.grantId,
      metadata: { clientId: grant.clientId },
    });
    return { ok: true as const };
  },
});
