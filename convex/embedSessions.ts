import { v } from "convex/values";
import { internalMutation, mutation } from "./_generated/server";
import { assertServiceSecret, now, writeAuditLog } from "./authHelpers";

const DEFAULT_TICKET_TTL_MS = 60_000;
const MIN_TICKET_TTL_MS = 1_000;
const MAX_TICKET_TTL_MS = 60_000;
const PURGE_BATCH_LIMIT = 200;

const embedHostKind = v.union(
  v.literal("vscode"),
  v.literal("cursor"),
  v.literal("antigravity"),
  v.literal("mcp-app"),
);

export const mintTicket = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    projectId: v.id("projects"),
    ticketHash: v.string(),
    hostKind: embedHostKind,
    ttlMs: v.optional(v.number()),
  },
  returns: v.object({ expiresAt: v.number() }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);

    if (!args.ticketHash.trim()) {
      throw new Error("INVALID_TICKET_HASH");
    }

    const user = await ctx.db.get(args.userId);
    if (!user || user.status === "disabled") {
      throw new Error("USER_NOT_ACTIVE");
    }

    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") {
      throw new Error("PROJECT_NOT_FOUND");
    }
    if (project.ownerId !== args.userId) {
      throw new Error("PROJECT_FORBIDDEN");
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

    return { expiresAt };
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

    await ctx.db.patch(row._id, { consumedAt: time });
    return {
      userId: row.userId,
      projectId: row.projectId,
    };
  },
});

export const purgeExpiredTickets = internalMutation({
  args: {},
  returns: v.object({ deletedTickets: v.number() }),
  handler: async (ctx) => {
    const cutoff = now() - 60_000;
    const expired = await ctx.db
      .query("embedTickets")
      .withIndex("by_expires_at", (q) => q.lt("expiresAt", cutoff))
      .take(PURGE_BATCH_LIMIT);
    for (const row of expired) {
      await ctx.db.delete(row._id);
    }
    return { deletedTickets: expired.length };
  },
});
