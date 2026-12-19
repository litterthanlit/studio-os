import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { assertServiceSecret, now, writeAuditLog } from "./authHelpers";

const DEFAULT_TICKET_TTL_MS = 60_000;
const MIN_TICKET_TTL_MS = 1_000;
const MAX_TICKET_TTL_MS = 60_000;
const PURGE_BATCH_LIMIT = 200;
// A JWT issued just before expiry can outlive the session. Keep its scope
// marker for the full Convex Auth JWT lifetime so it never looks unscoped.
const JWT_LIFETIME_MS = 60 * 60 * 1000;
export const EMBED_SESSION_DURATION_MS = 24 * 60 * 60 * 1000;

const embedHostKind = v.union(
  v.literal("vscode"),
  v.literal("cursor"),
  v.literal("antigravity"),
  v.literal("mcp-app"),
);

async function ownsDecision(
  ctx: Pick<QueryCtx, "db">,
  projectId: Id<"projects">,
  userId: Id<"users">,
  decisionId: string,
) {
  const id = ctx.db.normalizeId("componentDecisions", decisionId);
  const decision = id && await ctx.db.get(id);
  return decision?.projectId === projectId && decision.ownerId === userId;
}

export const mintTicket = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    projectId: v.id("projects"),
    decisionId: v.optional(v.string()),
    ticketHash: v.string(),
    hostKind: embedHostKind,
    ttlMs: v.optional(v.number()),
  },
  returns: v.object({
    expiresAt: v.number(),
    projectSlug: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);

    if (!args.ticketHash.trim()) {
      throw new ConvexError({ code: "INVALID_TICKET_HASH" });
    }

    const user = await ctx.db.get(args.userId);
    if (!user || user.status === "disabled") {
      throw new ConvexError({ code: "USER_NOT_ACTIVE" });
    }

    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") {
      throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    }
    if (project.ownerId !== args.userId) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }

    if (args.decisionId !== undefined &&
        !(await ownsDecision(ctx, args.projectId, args.userId, args.decisionId))) {
      throw new ConvexError({ code: "DECISION_NOT_FOUND" });
    }

    const requestedTtl =
      typeof args.ttlMs === "number" && Number.isFinite(args.ttlMs)
        ? args.ttlMs
        : DEFAULT_TICKET_TTL_MS;
    const clampedTtl = Math.min(MAX_TICKET_TTL_MS, Math.max(MIN_TICKET_TTL_MS, Math.round(requestedTtl)));
    const createdAt = now();
    const expiresAt = createdAt + clampedTtl;

    const ticketId = await ctx.db.insert("embedTickets", {
      ticketHash: args.ticketHash,
      userId: args.userId,
      projectId: args.projectId,
      hostKind: args.hostKind,
      createdAt,
      expiresAt,
    });

    await writeAuditLog(ctx, {
      actorId: args.userId,
      action: "embed.ticket.mint",
      targetTable: "embedTickets",
      targetId: ticketId,
      metadata: {
        projectId: args.projectId,
        hostKind: args.hostKind,
        expiresAt,
      },
    });

    const projectSlug =
      typeof project.slug === "string" && project.slug.trim().length > 0
        ? project.slug.trim()
        : undefined;

    return {
      expiresAt,
      ...(projectSlug ? { projectSlug } : {}),
    };
  },
});

export const consumeTicket = internalMutation({
  args: {
    ticketHash: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.id("users"),
      projectId: v.id("projects"),
      sessionId: v.id("authSessions"),
    }),
  ),
  handler: async (ctx, args) => {
    if (!args.ticketHash.trim()) return null;

    const row = await ctx.db
      .query("embedTickets")
      .withIndex("by_ticket_hash", (q) => q.eq("ticketHash", args.ticketHash))
      .unique();
    const time = now();
    if (!row || row.consumedAt !== undefined || row.expiresAt <= time) {
      return null;
    }

    const user = await ctx.db.get(row.userId);
    if (!user || user.status === "disabled") {
      return null;
    }

    const project = await ctx.db.get(row.projectId);
    if (!project || project.status === "deleted" || project.ownerId !== row.userId) {
      return null;
    }

    const expirationTime = time + EMBED_SESSION_DURATION_MS;
    const sessionId = await ctx.db.insert("authSessions", {
      userId: row.userId,
      expirationTime,
    });
    await ctx.db.insert("embedSessionScopes", {
      sessionId,
      userId: row.userId,
      projectId: row.projectId,
      hostKind: row.hostKind,
      createdAt: time,
      expiresAt: expirationTime,
    });

    await ctx.db.patch(row._id, { consumedAt: time, sessionId });
    return {
      userId: row.userId,
      projectId: row.projectId,
      sessionId,
    };
  },
});

async function sessionScope(ctx: QueryCtx) {
  const sessionId = await getAuthSessionId(ctx);
  if (!sessionId) return null;
  const scope = await ctx.db
    .query("embedSessionScopes")
    .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
    .unique();
  if (!scope) return null;
  const session = await ctx.db.get(sessionId);
  const userId = await getAuthUserId(ctx);
  const time = now();
  const expired = scope.expiresAt <= time || scope.userId !== userId ||
    !session || session.expirationTime <= time || session.userId !== userId;
  return { scope, expired };
}

export const currentScope = query({
  args: {},
  returns: v.union(v.null(), v.object({
    projectId: v.id("projects"),
    expired: v.optional(v.boolean()),
  })),
  handler: async (ctx) => {
    const current = await sessionScope(ctx);
    if (!current) return null;
    return {
      projectId: current.scope.projectId,
      ...(current.expired ? { expired: true } : {}),
    };
  },
});

// An iframe URL is untrusted even after the host exchanges its ticket.
// Resolve the URL against the authenticated session before mounting the editor.
export const resolveCanvas = query({
  args: { project: v.string(), decisionId: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({ projectSlug: v.string() })),
  handler: async (ctx, args) => {
    const current = await sessionScope(ctx);
    if (!current || current.expired) return null;
    const { userId, projectId } = current.scope;
    const [user, project] = await Promise.all([ctx.db.get(userId), ctx.db.get(projectId)]);
    if (!user || user.status === "disabled" || !project ||
        project.status === "deleted" || project.ownerId !== userId) return null;
    const projectSlug = project.slug?.trim() || projectId;
    if (args.project !== projectId && args.project !== projectSlug) return null;
    if (args.decisionId !== undefined &&
        !(await ownsDecision(ctx, projectId, userId, args.decisionId))) return null;
    return { projectSlug };
  },
});

export const purgeExpiredTickets = internalMutation({
  args: {},
  returns: v.object({ deletedTickets: v.number(), deletedScopes: v.number() }),
  handler: async (ctx) => {
    const cutoff = now() - 60_000;
    const expired = await ctx.db
      .query("embedTickets")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", cutoff))
      .take(PURGE_BATCH_LIMIT);
    for (const row of expired) {
      await ctx.db.delete(row._id);
    }

    const expiredScopes = await ctx.db
      .query("embedSessionScopes")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", cutoff - JWT_LIFETIME_MS))
      .take(PURGE_BATCH_LIMIT);
    for (const scope of expiredScopes) {
      await ctx.db.delete(scope._id);
    }

    return { deletedTickets: expired.length, deletedScopes: expiredScopes.length };
  },
});
