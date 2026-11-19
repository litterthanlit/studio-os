/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { canReadProject, canWriteProject, now } from "./authHelpers";
import { assertServiceSecret, requireOwnedProjectForUserAgent } from "./projects";

const selection = v.object({
  activeItemId: v.union(v.null(), v.string()),
  itemIds: v.array(v.string()),
  nodeIds: v.array(v.string()),
});

const presenceRow = v.object({
  actorKey: v.string(),
  actorKind: v.union(v.literal("designer"), v.literal("agent")),
  selection: v.optional(selection),
  note: v.optional(v.string()),
  updatedAt: v.number(),
  expiresAt: v.number(),
});

/** How long each kind of row counts as live after its last write. */
export const DESIGNER_TTL_MS = 45_000;
export const AGENT_TTL_MS = 5 * 60_000;

const MAX_SELECTION_IDS = 50;
const MAX_NOTE_LENGTH = 200;

type SelectionValue = {
  activeItemId: string | null;
  itemIds: string[];
  nodeIds: string[];
};

function capSelection(value: SelectionValue): SelectionValue {
  return {
    activeItemId: value.activeItemId,
    itemIds: value.itemIds.slice(0, MAX_SELECTION_IDS),
    nodeIds: value.nodeIds.slice(0, MAX_SELECTION_IDS),
  };
}

function formatPresenceRow(row: Doc<"presence">) {
  return {
    actorKey: row.actorKey,
    actorKind: row.actorKind,
    ...(row.selection !== undefined ? { selection: row.selection } : {}),
    ...(row.note !== undefined ? { note: row.note } : {}),
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  };
}

export const publish = mutation({
  args: {
    projectId: v.id("projects"),
    selection,
  },
  returns: v.object({
    updatedAt: v.number(),
    expiresAt: v.number(),
  }),
  handler: async (ctx, args) => {
    const { user, project } = await canWriteProject(ctx, args.projectId);
    const actorKey = `designer:${user._id}`;
    const time = now();
    const expiresAt = time + DESIGNER_TTL_MS;
    const capped = capSelection(args.selection);
    const existing = await ctx.db
      .query("presence")
      .withIndex("by_project_actor", (q: any) =>
        q.eq("projectId", args.projectId).eq("actorKey", actorKey),
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        ownerId: project.ownerId,
        actorKind: "designer",
        selection: capped,
        updatedAt: time,
        expiresAt,
      });
      return { updatedAt: time, expiresAt };
    }

    await ctx.db.insert("presence", {
      projectId: args.projectId,
      ownerId: project.ownerId,
      actorKey,
      actorKind: "designer",
      selection: capped,
      updatedAt: time,
      expiresAt,
    });
    return { updatedAt: time, expiresAt };
  },
});

export const listForProject = query({
  args: {
    projectId: v.id("projects"),
  },
  returns: v.array(presenceRow),
  handler: async (ctx, args) => {
    await canReadProject(ctx, args.projectId);
    const rows = await ctx.db
      .query("presence")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .collect();
    return rows.map(formatPresenceRow);
  },
});

export const publishForUserAgent = mutation({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
    selection: v.optional(selection),
    note: v.optional(v.string()),
  },
  returns: v.object({
    updatedAt: v.number(),
    expiresAt: v.number(),
  }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    const actorKey = `agent:${args.actingUserId}`;
    const time = now();
    const expiresAt = time + AGENT_TTL_MS;
    const cappedSelection = args.selection !== undefined ? capSelection(args.selection) : undefined;
    const cappedNote = args.note !== undefined ? args.note.slice(0, MAX_NOTE_LENGTH) : undefined;

    const existing = await ctx.db
      .query("presence")
      .withIndex("by_project_actor", (q: any) =>
        q.eq("projectId", args.projectId).eq("actorKey", actorKey),
      )
      .unique();

    if (existing) {
      const patch: {
        ownerId: typeof project.ownerId;
        actorKind: "agent";
        selection?: SelectionValue;
        note?: string;
        updatedAt: number;
        expiresAt: number;
      } = {
        ownerId: project.ownerId,
        actorKind: "agent",
        updatedAt: time,
        expiresAt,
      };
      if (cappedSelection !== undefined) patch.selection = cappedSelection;
      if (cappedNote !== undefined) patch.note = cappedNote;
      await ctx.db.patch(existing._id, patch);
      return { updatedAt: time, expiresAt };
    }

    await ctx.db.insert("presence", {
      projectId: args.projectId,
      ownerId: project.ownerId,
      actorKey,
      actorKind: "agent",
      ...(cappedSelection !== undefined ? { selection: cappedSelection } : {}),
      ...(cappedNote !== undefined ? { note: cappedNote } : {}),
      updatedAt: time,
      expiresAt,
    });
    return { updatedAt: time, expiresAt };
  },
});

export const listForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: v.array(presenceRow),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    const rows = await ctx.db
      .query("presence")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .collect();
    return rows.map(formatPresenceRow);
  },
});
