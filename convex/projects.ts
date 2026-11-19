/* eslint-disable @typescript-eslint/no-explicit-any */
import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { canReadProject, canWriteProject, getCurrentUser, now, requireUser, writeAuditLog } from "./authHelpers";
import { hashStoredCanvasState } from "../lib/canvas/canvas-content-hash";
import {
  CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT,
  CANVAS_SNAPSHOT_PRUNE_BATCH,
  shouldWriteCanvasSnapshot,
  type CanvasPersistWriter,
} from "../lib/canvas/canvas-save-policy";
import {
  canvasDocumentAuthorshipPatch,
  parseCanvasWriter,
} from "../lib/canvas/agent-presence";

const canvasWriter = v.union(v.literal("user"), v.literal("agent"));

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("projects")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .filter((q) => q.neq(q.field("status"), "deleted"))
      .collect();
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    return await ctx.db
      .query("projects")
      .withIndex("by_owner_slug", (q: any) => q.eq("ownerId", user._id).eq("slug", args.slug))
      .unique();
  },
});

export const upsertBySlug = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    brief: v.optional(v.string()),
    color: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const slug = normalizeSlug(args.slug);
    const time = now();
    const existing = await ctx.db
      .query("projects")
      .withIndex("by_owner_slug", (q: any) => q.eq("ownerId", user._id).eq("slug", slug))
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        name: args.name.trim(),
        brief: args.brief?.trim() || undefined,
        color: args.color || existing.color,
        updatedAt: time,
      });
      return existing._id;
    }

    const projectId = await ctx.db.insert("projects", {
      ownerId: user._id,
      name: args.name.trim(),
      slug,
      brief: args.brief?.trim() || undefined,
      color: args.color || "#4B57DB",
      visibility: "private",
      status: "active",
      createdAt: time,
      updatedAt: time,
    });
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "projects.create",
      targetTable: "projects",
      targetId: projectId,
      metadata: { slug },
    });
    return projectId;
  },
});

export const loadCanvas = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    await canReadProject(ctx, args.projectId);
    return await ctx.db
      .query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .unique();
  },
});

async function snapshotAtOrBefore(ctx: QueryCtx, projectId: Id<"projects">, revision: number) {
  const doc = await ctx.db
    .query("canvasDocuments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .unique();
  if (!doc) return null;
  const snapshot = await ctx.db
    .query("canvasSnapshots")
    .withIndex("by_document_revision", (q: any) =>
      q.eq("canvasDocumentId", doc._id).lte("revision", revision),
    )
    .order("desc")
    .first();
  return snapshot ? { revision: snapshot.revision, state: snapshot.state, createdAt: snapshot.createdAt } : null;
}

export const loadCanvasSnapshot = query({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
  },
  handler: async (ctx, args) => {
    await canWriteProject(ctx, args.projectId);
    return await snapshotAtOrBefore(ctx, args.projectId, args.revision);
  },
});

const canvasSaveResult = v.object({
  id: v.id("canvasDocuments"),
  revision: v.number(),
  unchanged: v.boolean(),
});

const ensureCanvasSnapshotResult = v.object({
  revision: v.union(v.null(), v.number()),
  created: v.boolean(),
});

export const saveCanvas = mutation({
  args: {
    projectId: v.id("projects"),
    state: v.any(),
    expectedRevision: v.optional(v.number()),
    schemaVersion: v.optional(v.number()),
    writer: v.optional(canvasWriter),
  },
  returns: canvasSaveResult,
  handler: async (ctx, args) => {
    const { project } = await canWriteProject(ctx, args.projectId);
    const writer = parseCanvasWriter(args.writer) ?? "user";
    return await persistCanvasState(ctx, project, args, writer);
  },
});

export const ensureCanvasSnapshot = mutation({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
  },
  returns: ensureCanvasSnapshotResult,
  handler: async (ctx, args) => {
    const { project } = await canWriteProject(ctx, args.projectId);
    return await ensureCanvasSnapshotForProject(ctx, project, args.revision);
  },
});

function normalizeSlug(value: string) {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new Error("INVALID_SLUG");
  return slug.slice(0, 80);
}

export function assertServiceSecret(value: string) {
  const expected = process.env.CONVEX_INTERNAL_API_SECRET;
  if (!expected || value !== expected) throw new Error("FORBIDDEN");
}

/**
 * Single persist path for the project's canvas document.
 *
 * Editor `saveCanvas`, agent `saveCanvasForAgent`, and user-agent
 * `saveCanvasForUserAgent` all call this. It is the only writer that
 * increments `canvasDocuments.revision`, so UI saves and agent writes
 * share one document and the same `expectedRevision` counter.
 *
 * Snapshot policy (see `lib/canvas/canvas-save-policy.ts`):
 * - Skip the write entirely when the persist fingerprint matches `contentHash`.
 * - Insert a snapshot on agent writes, every 20th user revision, or 10 minutes
 *   since the last snapshot — never on every user save.
 * - Keep the newest 20 snapshots per document and prune older rows.
 *
 * `writer` also stamps `lastWriter` / `lastAgentAt` / `lastAgentRevision`.
 * Content-hash no-ops do not bump revision or rewrite authorship.
 */
async function persistCanvasState(
  ctx: MutationCtx,
  project: Doc<"projects">,
  args: {
    state: unknown;
    expectedRevision?: number;
    schemaVersion?: number;
  },
  writer: CanvasPersistWriter,
) {
  const existing = await ctx.db
    .query("canvasDocuments")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .unique();
  const time = now();
  const contentHash = hashStoredCanvasState(args.state);

  if (existing) {
    const existingHash = existing.contentHash ?? hashStoredCanvasState(existing.state);
    if (existingHash === contentHash) {
      return { id: existing._id, revision: existing.revision, unchanged: true };
    }

    if (
      typeof args.expectedRevision === "number" &&
      args.expectedRevision !== existing.revision
    ) {
      throw new Error("CANVAS_REVISION_CONFLICT");
    }
    const nextRevision = existing.revision + 1;
    const writeSnapshot = shouldWriteCanvasSnapshot({
      writer,
      isInsert: false,
      nextRevision,
      lastSnapshotAt: existing.lastSnapshotAt,
      lastSnapshotRevision: existing.lastSnapshotRevision,
      now: time,
    });
    const authorship = canvasDocumentAuthorshipPatch({
      writer,
      nextRevision,
      time,
    });

    await ctx.db.patch(existing._id, {
      state: args.state,
      schemaVersion: args.schemaVersion ?? existing.schemaVersion,
      documentVersion: existing.documentVersion + 1,
      revision: nextRevision,
      lastSavedAt: time,
      updatedAt: time,
      contentHash,
      lastWriter: authorship.lastWriter,
      ...(authorship.lastAgentAt != null ? { lastAgentAt: authorship.lastAgentAt } : {}),
      ...(authorship.lastAgentRevision != null
        ? { lastAgentRevision: authorship.lastAgentRevision }
        : {}),
      ...(writeSnapshot
        ? { lastSnapshotAt: time, lastSnapshotRevision: nextRevision }
        : {}),
    });

    if (writeSnapshot) {
      await ctx.db.insert("canvasSnapshots", {
        ownerId: project.ownerId,
        projectId: project._id,
        canvasDocumentId: existing._id,
        revision: nextRevision,
        state: args.state,
        createdAt: time,
      });
      const needsMorePrune = await pruneCanvasSnapshotsForDocument(ctx, existing._id);
      if (needsMorePrune) {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: existing._id,
        });
      }
    }

    return { id: existing._id, revision: nextRevision, unchanged: false };
  }

  const authorship = canvasDocumentAuthorshipPatch({
    writer,
    nextRevision: 1,
    time,
  });
  const canvasDocumentId = await ctx.db.insert("canvasDocuments", {
    ownerId: project.ownerId,
    projectId: project._id,
    schemaVersion: args.schemaVersion ?? 4,
    documentVersion: 1,
    revision: 1,
    state: args.state,
    status: "active",
    lastSavedAt: time,
    createdAt: time,
    updatedAt: time,
    contentHash,
    lastSnapshotAt: time,
    lastSnapshotRevision: 1,
    lastWriter: authorship.lastWriter,
    ...(authorship.lastAgentAt != null ? { lastAgentAt: authorship.lastAgentAt } : {}),
    ...(authorship.lastAgentRevision != null
      ? { lastAgentRevision: authorship.lastAgentRevision }
      : {}),
  });
  await ctx.db.insert("canvasSnapshots", {
    ownerId: project.ownerId,
    projectId: project._id,
    canvasDocumentId,
    revision: 1,
    state: args.state,
    createdAt: time,
  });
  return { id: canvasDocumentId, revision: 1, unchanged: false };
}

async function pruneCanvasSnapshotsForDocument(
  ctx: MutationCtx,
  canvasDocumentId: Id<"canvasDocuments">,
): Promise<boolean> {
  const keep = CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT;
  const batch = CANVAS_SNAPSHOT_PRUNE_BATCH;
  const page = await ctx.db
    .query("canvasSnapshots")
    .withIndex("by_document_revision", (q) => q.eq("canvasDocumentId", canvasDocumentId))
    .order("desc")
    .take(keep + batch);
  const extra = page.slice(keep);
  for (const snapshot of extra) {
    await ctx.db.delete(snapshot._id);
  }
  return extra.length >= batch;
}

async function ensureCanvasSnapshotForProject(
  ctx: MutationCtx,
  project: Doc<"projects">,
  revision: number,
): Promise<{ revision: number | null; created: boolean }> {
  const doc = await ctx.db
    .query("canvasDocuments")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .unique();
  if (!doc) return { revision: null, created: false };
  if (doc.revision !== revision) return { revision: doc.revision, created: false };

  const existing = await ctx.db
    .query("canvasSnapshots")
    .withIndex("by_document_revision", (q: any) =>
      q.eq("canvasDocumentId", doc._id).eq("revision", revision),
    )
    .first();
  if (existing) return { revision: doc.revision, created: false };

  await ctx.db.insert("canvasSnapshots", {
    ownerId: project.ownerId,
    projectId: project._id,
    canvasDocumentId: doc._id,
    revision,
    state: doc.state,
    createdAt: now(),
  });
  const needsMorePrune = await pruneCanvasSnapshotsForDocument(ctx, doc._id);
  if (needsMorePrune) {
    await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
      canvasDocumentId: doc._id,
    });
  }
  return { revision: doc.revision, created: true };
}

export const pruneCanvasSnapshots = internalMutation({
  args: {
    canvasDocumentId: v.id("canvasDocuments"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const needsMore = await pruneCanvasSnapshotsForDocument(ctx, args.canvasDocumentId);
    if (needsMore) {
      await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
        canvasDocumentId: args.canvasDocumentId,
      });
    }
    return null;
  },
});

export async function requireOwnedProjectForUserAgent(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  actingUserId: Id<"users">,
) {
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
  if (project.ownerId !== actingUserId) throw new Error("PROJECT_FORBIDDEN");
  return project;
}

export const assertProjectAccessForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    return { ok: true as const };
  },
});

export const loadCanvasForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    return await ctx.db
      .query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .unique();
  },
});

export const loadCanvasSnapshotForAgent = query({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    return await snapshotAtOrBefore(ctx, args.projectId, args.revision);
  },
});

export const saveCanvasForAgent = mutation({
  args: {
    projectId: v.id("projects"),
    state: v.any(),
    expectedRevision: v.optional(v.number()),
    schemaVersion: v.optional(v.number()),
    serviceSecret: v.string(),
  },
  returns: canvasSaveResult,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    return await persistCanvasState(ctx, project, args, "agent");
  },
});

export const ensureCanvasSnapshotForAgent = mutation({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
    serviceSecret: v.string(),
  },
  returns: ensureCanvasSnapshotResult,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    return await ensureCanvasSnapshotForProject(ctx, project, args.revision);
  },
});

const projectListItem = v.object({
  _id: v.id("projects"),
  name: v.string(),
  slug: v.string(),
  brief: v.optional(v.string()),
  updatedAt: v.number(),
});

export const listMineForUserAgent = query({
  args: {
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: v.array(projectListItem),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const user = await ctx.db.get(args.actingUserId);
    if (!user || user.status !== "active") throw new Error("UNAUTHORIZED");
    const rows = await ctx.db
      .query("projects")
      .withIndex("by_owner", (q) => q.eq("ownerId", args.actingUserId))
      .collect();
    return rows
      .filter((project) => project.status !== "deleted")
      .map((project) => ({
        _id: project._id,
        name: project.name,
        slug: project.slug,
        brief: project.brief,
        updatedAt: project.updatedAt,
      }));
  },
});

export const assertProjectAccessForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return { ok: true as const };
  },
});

export const loadCanvasForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: v.union(v.null(), v.any()),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await ctx.db
      .query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .unique();
  },
});

export const loadCanvasSnapshotForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: v.union(v.null(), v.any()),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await snapshotAtOrBefore(ctx, args.projectId, args.revision);
  },
});

export const saveCanvasForUserAgent = mutation({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    state: v.any(),
    expectedRevision: v.optional(v.number()),
    schemaVersion: v.optional(v.number()),
    serviceSecret: v.string(),
  },
  returns: canvasSaveResult,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await persistCanvasState(ctx, project, args, "agent");
  },
});

export const ensureCanvasSnapshotForUserAgent = mutation({
  args: {
    projectId: v.id("projects"),
    revision: v.number(),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  returns: ensureCanvasSnapshotResult,
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return await ensureCanvasSnapshotForProject(ctx, project, args.revision);
  },
});
