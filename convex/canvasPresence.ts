/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { canReadProject, canWriteProject, now } from "./authHelpers";

/**
 * Two-way live presence & selection channel (Plan 017).
 *
 * Lives beside the canvas document in its own `canvasPresence` table (at most
 * two rows per project: `designer` and `agent`). Selection updates here NEVER
 * write to the canvas document or bump its revision counter.
 */

export const DESIGNER_PRESENCE_TTL_MS = 5 * 60_000;
export const AGENT_PRESENCE_TTL_MS = 90_000;
export const MAX_PRESENCE_SELECTION_IDS = 50;
export const MAX_PRESENCE_ACTOR_LABEL_LENGTH = 80;

export type PresenceActor = "designer" | "agent";

export type PresenceSelectionInput = {
  actorLabel?: string | null;
  activeItemId?: string | null;
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
};

export type NormalizedPresenceSelection = {
  actorLabel?: string;
  activeItemId?: string;
  selectedNodeId?: string;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
};

export type PresenceRowView = {
  projectId: Id<"projects">;
  actor: PresenceActor;
  actorLabel?: string;
  activeItemId?: string;
  selectedNodeId?: string;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
  updatedAt: number;
  expiresAt: number;
};

export type ProjectPresenceView = {
  designer: PresenceRowView | null;
  agent: PresenceRowView | null;
};

const presenceRowValidator = v.object({
  projectId: v.id("projects"),
  actor: v.union(v.literal("designer"), v.literal("agent")),
  actorLabel: v.optional(v.string()),
  activeItemId: v.optional(v.string()),
  selectedNodeId: v.optional(v.string()),
  selectedNodeIds: v.optional(v.array(v.string())),
  selectedItemIds: v.optional(v.array(v.string())),
  updatedAt: v.number(),
  expiresAt: v.number(),
});

const projectPresenceValidator = v.object({
  designer: v.union(v.null(), presenceRowValidator),
  agent: v.union(v.null(), presenceRowValidator),
});

const optionalNullableString = v.optional(v.union(v.null(), v.string()));

function assertServiceSecret(value: string) {
  const expected = process.env.CONVEX_INTERNAL_API_SECRET;
  if (!expected || value !== expected) throw new Error("FORBIDDEN");
}

async function requireOwnedProjectForUserAgent(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  actingUserId: Id<"users">,
) {
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
  if (project.ownerId !== actingUserId) throw new Error("PROJECT_FORBIDDEN");
  return project;
}

async function requireActiveProjectForAgent(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
) {
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
  return project;
}

function cleanOptionalId(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 120) : undefined;
}

function cleanIdList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const id = cleanOptionalId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_PRESENCE_SELECTION_IDS) break;
  }
  return out;
}

function cleanActorLabel(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_PRESENCE_ACTOR_LABEL_LENGTH);
}

/**
 * Pure helper: normalize selection ids and actor label, enforcing caps and
 * keeping `selectedNodeId`/`selectedNodeIds` and `activeItemId`/`selectedItemIds`
 * internally consistent.
 */
export function normalizePresenceSelection(
  input: PresenceSelectionInput,
): NormalizedPresenceSelection {
  const actorLabel = cleanActorLabel(input.actorLabel);
  const rawActiveItemId = cleanOptionalId(input.activeItemId);
  const rawSelectedNodeId = cleanOptionalId(input.selectedNodeId);

  const selectedItemIds = cleanIdList(input.selectedItemIds);
  if (rawActiveItemId && !selectedItemIds.includes(rawActiveItemId)) {
    selectedItemIds.unshift(rawActiveItemId);
    if (selectedItemIds.length > MAX_PRESENCE_SELECTION_IDS) {
      selectedItemIds.length = MAX_PRESENCE_SELECTION_IDS;
    }
  }
  const activeItemId = rawActiveItemId ?? selectedItemIds[0];

  const selectedNodeIds = cleanIdList(input.selectedNodeIds);
  if (rawSelectedNodeId && !selectedNodeIds.includes(rawSelectedNodeId)) {
    selectedNodeIds.unshift(rawSelectedNodeId);
    if (selectedNodeIds.length > MAX_PRESENCE_SELECTION_IDS) {
      selectedNodeIds.length = MAX_PRESENCE_SELECTION_IDS;
    }
  }
  const selectedNodeId = rawSelectedNodeId ?? selectedNodeIds[0];

  return {
    ...(actorLabel !== undefined ? { actorLabel } : {}),
    ...(activeItemId !== undefined ? { activeItemId } : {}),
    ...(selectedNodeId !== undefined ? { selectedNodeId } : {}),
    ...(selectedNodeIds.length > 0 ? { selectedNodeIds } : {}),
    ...(selectedItemIds.length > 0 ? { selectedItemIds } : {}),
  };
}

/** Pure helper: returns true when a presence row is missing or past its TTL. */
export function isPresenceExpired(
  row: { expiresAt: number } | null | undefined,
  nowMs: number,
): boolean {
  if (!row) return true;
  return row.expiresAt <= nowMs;
}

function toPresenceView(row: Doc<"canvasPresence">): PresenceRowView {
  return {
    projectId: row.projectId,
    actor: row.actor,
    ...(row.actorLabel !== undefined ? { actorLabel: row.actorLabel } : {}),
    ...(row.activeItemId !== undefined ? { activeItemId: row.activeItemId } : {}),
    ...(row.selectedNodeId !== undefined ? { selectedNodeId: row.selectedNodeId } : {}),
    ...(row.selectedNodeIds !== undefined ? { selectedNodeIds: row.selectedNodeIds } : {}),
    ...(row.selectedItemIds !== undefined ? { selectedItemIds: row.selectedItemIds } : {}),
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  };
}

async function readProjectPresence(
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<ProjectPresenceView> {
  const time = now();
  const rows = await ctx.db
    .query("canvasPresence")
    .withIndex("by_project", (q: any) => q.eq("projectId", projectId))
    .collect();

  let designer: PresenceRowView | null = null;
  let agent: PresenceRowView | null = null;

  for (const row of rows) {
    if (isPresenceExpired(row, time)) continue;
    if (row.actor === "designer") {
      if (!designer || row.updatedAt > designer.updatedAt) {
        designer = toPresenceView(row);
      }
    } else if (row.actor === "agent") {
      if (!agent || row.updatedAt > agent.updatedAt) {
        agent = toPresenceView(row);
      }
    }
  }

  return { designer, agent };
}

async function upsertPresenceRow(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  actor: PresenceActor,
  input: PresenceSelectionInput,
  ttlMs: number,
): Promise<PresenceRowView> {
  const time = now();
  const expiresAt = time + ttlMs;
  const normalized = normalizePresenceSelection(input);

  const existing = await ctx.db
    .query("canvasPresence")
    .withIndex("by_project_actor", (q: any) =>
      q.eq("projectId", projectId).eq("actor", actor),
    )
    .unique();

  if (existing) {
    // Explicitly pass undefined for cleared optional fields so Convex removes stale selection keys.
    await ctx.db.patch(existing._id, {
      actorLabel: normalized.actorLabel,
      activeItemId: normalized.activeItemId,
      selectedNodeId: normalized.selectedNodeId,
      selectedNodeIds: normalized.selectedNodeIds,
      selectedItemIds: normalized.selectedItemIds,
      updatedAt: time,
      expiresAt,
    });
  } else {
    await ctx.db.insert("canvasPresence", {
      projectId,
      actor,
      ...normalized,
      updatedAt: time,
      expiresAt,
    });
  }

  return {
    projectId,
    actor,
    ...normalized,
    updatedAt: time,
    expiresAt,
  };
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export const getForProject = query({
  args: { projectId: v.id("projects") },
  returns: projectPresenceValidator,
  handler: async (ctx, args) => {
    await canReadProject(ctx, args.projectId);
    return await readProjectPresence(ctx, args.projectId);
  },
});

export const getForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: projectPresenceValidator,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await readProjectPresence(ctx, args.projectId);
  },
});

export const getForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  returns: projectPresenceValidator,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireActiveProjectForAgent(ctx, args.projectId);
    return await readProjectPresence(ctx, args.projectId);
  },
});

// ─── Mutations ───────────────────────────────────────────────────────────────

export const upsertDesignerSelection = mutation({
  args: {
    projectId: v.id("projects"),
    activeItemId: optionalNullableString,
    selectedNodeId: optionalNullableString,
    selectedNodeIds: v.optional(v.array(v.string())),
    selectedItemIds: v.optional(v.array(v.string())),
  },
  returns: presenceRowValidator,
  handler: async (ctx, args) => {
    await canWriteProject(ctx, args.projectId);
    return await upsertPresenceRow(
      ctx,
      args.projectId,
      "designer",
      {
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      },
      DESIGNER_PRESENCE_TTL_MS,
    );
  },
});

export const upsertAgentSelection = mutation({
  args: {
    projectId: v.id("projects"),
    actorLabel: optionalNullableString,
    activeItemId: optionalNullableString,
    selectedNodeId: optionalNullableString,
    selectedNodeIds: v.optional(v.array(v.string())),
    selectedItemIds: v.optional(v.array(v.string())),
  },
  returns: presenceRowValidator,
  handler: async (ctx, args) => {
    await canWriteProject(ctx, args.projectId);
    return await upsertPresenceRow(
      ctx,
      args.projectId,
      "agent",
      {
        actorLabel: args.actorLabel,
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      },
      AGENT_PRESENCE_TTL_MS,
    );
  },
});

export const upsertAgentSelectionForUserAgent = mutation({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
    actorLabel: optionalNullableString,
    activeItemId: optionalNullableString,
    selectedNodeId: optionalNullableString,
    selectedNodeIds: v.optional(v.array(v.string())),
    selectedItemIds: v.optional(v.array(v.string())),
  },
  returns: presenceRowValidator,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await upsertPresenceRow(
      ctx,
      args.projectId,
      "agent",
      {
        actorLabel: args.actorLabel,
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      },
      AGENT_PRESENCE_TTL_MS,
    );
  },
});

export const upsertAgentSelectionForAgent = mutation({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
    actorLabel: optionalNullableString,
    activeItemId: optionalNullableString,
    selectedNodeId: optionalNullableString,
    selectedNodeIds: v.optional(v.array(v.string())),
    selectedItemIds: v.optional(v.array(v.string())),
  },
  returns: presenceRowValidator,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireActiveProjectForAgent(ctx, args.projectId);
    return await upsertPresenceRow(
      ctx,
      args.projectId,
      "agent",
      {
        actorLabel: args.actorLabel,
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      },
      AGENT_PRESENCE_TTL_MS,
    );
  },
});
