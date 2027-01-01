/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { retireInstall } from "./editorInstalls";
import {
  assertServiceSecret,
  canReadProject,
  canWriteProject,
  getCurrentUser,
  getSessionProjectScope,
  now,
  requireUnscopedUser,
  requireUser,
  writeAuditLog,
} from "./authHelpers";
import { parseAgentProjectInput } from "../lib/agent/project-create";
import { hashStoredCanvasState } from "../lib/canvas/canvas-content-hash";
import { buildProjectPreviewSummary } from "../lib/canvas/canvas-preview-summary";
import { installationBlock } from "../lib/repo/installation-access";
import { normalizeRepoKey } from "../lib/repo/repo-types";
import {
  CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT,
  shouldWriteCanvasSnapshot,
  type CanvasPersistWriter,
} from "../lib/canvas/canvas-save-policy";
import {
  canvasDocumentAuthorshipPatch,
  parseCanvasWriter,
} from "../lib/canvas/agent-presence";

const canvasWriter = v.union(v.literal("user"), v.literal("agent"));

const linkedRepoValidator = v.object({
  source: v.union(v.literal("github"), v.literal("folder-upload")),
  fullName: v.string(),
  githubRepoId: v.optional(v.number()),
  installationId: v.optional(v.number()),
  defaultBranch: v.optional(v.string()),
  rootPath: v.optional(v.string()),
  repoKey: v.optional(v.string()),
  lastSyncedRef: v.optional(v.string()),
  lastAnalyzedAt: v.optional(v.number()),
  analyzerVersion: v.optional(v.string()),
});

function projectWithoutCreationId(project: Doc<"projects">) {
  if (!project.agentCreationId) return project;
  const fields = { ...project };
  delete fields.agentCreationId;
  return fields;
}

// Shared by dashboard cards and agent workspaces. This is only a hint. The
// session endpoint rechecks ownership, the installation and the pin on use.
async function ownerProjects(
  ctx: QueryCtx, ownerId: Id<"users">, projectId: Id<"projects"> | undefined, includeCloud: boolean,
) {
  let projects: Doc<"projects">[];
  if (projectId) {
    const project = await ctx.db.get(projectId);
    if (!project || project.ownerId !== ownerId || project.status === "deleted") return [];
    projects = [project];
  } else {
    projects = await ctx.db.query("projects")
      .withIndex("by_owner", q => q.eq("ownerId", ownerId))
      .filter(q => q.neq(q.field("status"), "deleted")).collect();
  }
  projects = projects.filter(project => !project.preparingImport);
  const personal = new Map<number, string | null>();
  if (includeCloud && projects.some(p => p.status === "active" && p.linkedRepo?.source === "github")) {
    const installationId = projectId && projects[0]?.linkedRepo?.installationId;
    const installations = installationId
      ? await ctx.db.query("githubInstallations").withIndex("by_user_installation",
          q => q.eq("userId", ownerId).eq("installationId", installationId)).take(2)
      : await ctx.db.query("githubInstallations").withIndex("by_user", q => q.eq("userId", ownerId)).take(100);
    for (const row of installations) {
      personal.set(row.installationId, personal.has(row.installationId) || installationBlock(row)
        ? null : row.accountLogin.toLowerCase());
    }
  }
  return projects.map(project => {
    const repo = project.linkedRepo;
    const eligible = project.status === "active" && repo?.source === "github" &&
      repo.installationId && repo.githubRepoId && repo.defaultBranch && /^[0-9a-f]{40}$/.test(repo.lastSyncedRef ?? "") &&
      personal.get(repo.installationId) === repo.fullName.split("/")[0].toLowerCase();
    return { ...projectWithoutCreationId(project), ...(eligible ? { cloudEligible: true as const } : {}) };
  });
}

export const listMine = query({
  args: { projectId: v.optional(v.id("projects")) },
  handler: async (ctx, { projectId }) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    const scope = await getSessionProjectScope(ctx);
    if (scope && projectId && scope !== projectId) return [];
    return ownerProjects(ctx, user._id, scope ?? projectId, !scope);
  },
});

// An import may outlive its sign-in. This is a precondition only: the session still
// determines ownership, including on retries and duplicate-project checks.
function checkImportOwner(actual: Id<"users"> | undefined, expected: Id<"users"> | undefined) {
  if (expected !== undefined && expected !== actual) {
    throw new ConvexError({ code: "PROJECT_OWNER_CHANGED" });
  }
}

export const findByLinkedRepo = query({
  args: {
    repoKey: v.string(),
    expectedOwnerId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    checkImportOwner(user?._id, args.expectedOwnerId);
    if (!user) return [];
    const normalizedKey = normalizeRepoKey(args.repoKey);
    if (!normalizedKey) return [];
    const scopedProjectId = await getSessionProjectScope(ctx);
    if (scopedProjectId) {
      const project = await ctx.db.get(scopedProjectId);
      if (
        !project ||
        project.status === "deleted" ||
        project.preparingImport ||
        project.ownerId !== user._id ||
        project.linkedRepoKey !== normalizedKey
      ) {
        return [];
      }
      return [projectWithoutCreationId(project)];
    }
    const matches = await ctx.db
      .query("projects")
      .withIndex("by_owner_repo_key", (q) =>
        q.eq("ownerId", user._id).eq("linkedRepoKey", normalizedKey),
      )
      .filter((q) => q.neq(q.field("status"), "deleted"))
      .collect();
    return matches.filter(project => !project.preparingImport).map(projectWithoutCreationId);
  },
});

const PROJECT_PURGE_BATCH_LIMIT = 120;
const PROJECT_PURGE_HEAVY_READ_LIMIT = 6;
const FILE_PURGE_RETRY_MS = 60_000;
const OAUTH_SPENT_TOKEN_DELETE_BUDGET = 200;

const PROJECT_CHILD_TABLES = [
  { table: "editorInstalls", index: "by_project", heavy: false, maxBatch: 1 },
  // Heavy tables first (up to ~512 KiB – 1 MiB JSON/state per row)
  { table: "cloudSessions", index: "by_project_and_task", heavy: true, maxBatch: 3 },
  { table: "cloudSessionHeads", index: "by_project_and_session", heavy: false, maxBatch: 25 },
  { table: "cloudFrames", index: "by_project_and_session", heavy: true, maxBatch: 2 },
  { table: "cloudPreferences", index: "by_project", heavy: false, maxBatch: 1 },
  { table: "editorPages", index: "by_project_and_design", heavy: true, maxBatch: 4 },
  { table: "editorCode", index: "by_project_and_design", heavy: true, maxBatch: 4 },
  { table: "editorDesignStates", index: "by_project_and_design", heavy: true, maxBatch: 4 },
  { table: "editorDesigns", index: "by_project_and_design", heavy: false, maxBatch: 60 },
  { table: "canvasDocuments", index: "by_project", heavy: true, maxBatch: 1 },
  { table: "canvasSnapshots", index: "by_project", heavy: true, maxBatch: 4 },
  { table: "generationRuns", index: "by_project", heavy: true, maxBatch: 4 },
  { table: "generationRunCheckpoints", index: "by_project", heavy: true, maxBatch: 4 },
  { table: "projectDesignState", index: "by_project", heavy: true, maxBatch: 4 },
  { table: "designBriefs", index: "by_project_version", heavy: true, maxBatch: 8 },
  { table: "tasteLayers", index: "by_project_kind", heavy: true, maxBatch: 8 },
  { table: "tokenSets", index: "by_project", heavy: true, maxBatch: 8 },
  { table: "shareLinks", index: "by_project", heavy: true, maxBatch: 8 },
  { table: "approvals", index: "by_project_current", heavy: true, maxBatch: 6 },
  // Light tables
  { table: "approvalReviews", index: "by_project", heavy: false, maxBatch: 60 },
  { table: "captures", index: "by_project", heavy: false, maxBatch: 30 },
  { table: "preferences", index: "by_project_status", heavy: false, maxBatch: 60 },
  { table: "boards", index: "by_project", heavy: false, maxBatch: 60 },
  { table: "references", index: "by_project", heavy: false, maxBatch: 60 },
  { table: "canvasPresence", index: "by_project", heavy: false, maxBatch: 60 },
  { table: "assets", index: "by_project", heavy: false, maxBatch: 60 },
  { table: "repoSnapshots", index: "by_project", heavy: false, maxBatch: 16 },
] as const;

async function purgeProjectChildrenBatch(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  batchLimit = PROJECT_PURGE_BATCH_LIMIT,
  mode: "initial" | "scheduled" = "initial",
): Promise<{ deletedCount: number; hasMore: boolean; retryAfter?: number }> {
  let remaining = Math.max(1, batchLimit);
  let heavyReadRemaining = PROJECT_PURGE_HEAVY_READ_LIMIT;
  let deletedCount = 0;
  let hasMore = false;

  for (const { table, index, heavy, maxBatch } of PROJECT_CHILD_TABLES) {
    if (remaining <= 0) {
      if (hasMore) {
        break;
      }
      if (heavy && heavyReadRemaining <= 0) {
        hasMore = true;
        break;
      }
      const probe = await (ctx.db as any)
        .query(table)
        .withIndex(index, (q: any) => q.eq("projectId", projectId))
        .first();
      if (heavy && probe) {
        heavyReadRemaining -= 1;
      }
      if (probe) {
        hasMore = true;
        break;
      }
      continue;
    }

    if (heavy && heavyReadRemaining <= 0) {
      if (!hasMore) {
        hasMore = true;
      }
      continue;
    }

    const deleteLimit = heavy
      ? Math.min(remaining, maxBatch, heavyReadRemaining)
      : Math.min(remaining, maxBatch);
    const takeLimit = heavy
      ? Math.min(deleteLimit + 1, heavyReadRemaining)
      : deleteLimit + 1;

    const rows = await (ctx.db as any)
      .query(table)
      .withIndex(index, (q: any) => q.eq("projectId", projectId))
      .take(takeLimit);

    if (heavy) {
      heavyReadRemaining -= rows.length;
    }

    const toDelete = rows.length > deleteLimit ? rows.slice(0, deleteLimit) : rows;
    if (rows.length === takeLimit) {
      hasMore = true;
    }

    for (const row of toDelete) {
      if ((table === "captures" || table === "assets" || table === "editorCode") && row.storageId) {
        // Keep the storage ID until deletion succeeds. Captures are private.
        // An asset may still be needed by another row besides this one.
        const shared = table === "assets" && (await ctx.db.query("assets")
          .withIndex("by_storage_id", q => q.eq("storageId", row.storageId)).take(2)).length > 1;
        if (!shared) {
          try {
            if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
          } catch (error) {
            const missing = error instanceof Error && error.message === `Storage id ${row.storageId} not found`;
            if (!missing) {
              // The first request can roll back and let the owner try again.
              // Later batches have no caller waiting, so retry from this row.
              if (mode === "initial") throw error;
              return { deletedCount, hasMore: true, retryAfter: FILE_PURGE_RETRY_MS };
            }
          }
        }
      }
      if (table === "editorInstalls") await retireInstall(ctx, row);
      else await ctx.db.delete(row._id);
      deletedCount += 1;
      remaining -= 1;
    }

    if (hasMore && remaining <= 0) {
      break;
    }
  }

  return { deletedCount, hasMore };
}

async function findOwnedProjectBySlug(ctx: QueryCtx, userId: Id<"users">, rawSlug: string) {
  const exact = await ctx.db
    .query("projects")
    .withIndex("by_owner_slug", (q: any) => q.eq("ownerId", userId).eq("slug", rawSlug))
    .filter((q) => q.neq(q.field("status"), "deleted"))
    .first();
  if (exact) return exact;
  let normalized: string;
  try {
    normalized = normalizeSlug(rawSlug);
  } catch {
    return null;
  }
  if (normalized === rawSlug) return null;
  return await ctx.db
    .query("projects")
    .withIndex("by_owner_slug", (q: any) => q.eq("ownerId", userId).eq("slug", normalized))
    .filter((q) => q.neq(q.field("status"), "deleted"))
    .first();
}

export const getBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const scopedProjectId = await getSessionProjectScope(ctx);
    const project = await findOwnedProjectBySlug(ctx, user._id, args.slug);
    if (!project || project.preparingImport) return null;
    if (scopedProjectId && project._id !== scopedProjectId) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }
    return projectWithoutCreationId(project);
  },
});

export const upsertBySlug = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    brief: v.optional(v.string()),
    color: v.optional(v.string()),
    linkedRepo: v.optional(linkedRepoValidator),
    linkedRepoKey: v.optional(v.string()),
    failIfExists: v.optional(v.boolean()),
    prepareImport: v.optional(v.boolean()),
    failIfRepoExists: v.optional(v.boolean()),
    expectedOwnerId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    checkImportOwner(user._id, args.expectedOwnerId);
    const scopedProjectId = await getSessionProjectScope(ctx);
    const slug = normalizeSlug(args.slug);
    const time = now();
    if (args.prepareImport && (!args.linkedRepo || !args.failIfExists || scopedProjectId)) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }
    const rawRepoKey = args.linkedRepoKey ?? args.linkedRepo?.repoKey;
    const repoKey = rawRepoKey ? (normalizeRepoKey(rawRepoKey) ?? rawRepoKey) : undefined;

    // Atomic concurrent-import guard: Convex serializes mutations reading the same
    // by_owner_repo_key index range, so two simultaneous imports of the same repo + rootPath
    // cannot both insert a new project.
    if (args.failIfRepoExists && repoKey && !scopedProjectId) {
      const targetRoot = (args.linkedRepo?.rootPath ?? "").trim();
      const repoMatches = await ctx.db
        .query("projects")
        .withIndex("by_owner_repo_key", (q) =>
          q.eq("ownerId", user._id).eq("linkedRepoKey", repoKey),
        )
        .filter((q) => q.neq(q.field("status"), "deleted"))
        .collect();
      const sameTarget = repoMatches.find(
        (p) => (p.linkedRepo?.rootPath ?? "").trim() === targetRoot,
      );
      if (sameTarget) {
        throw new ConvexError({
          code: "PROJECT_REPO_EXISTS",
          ...(sameTarget.preparingImport ? { preparing: true } : { projectId: sameTarget._id }),
          slug: sameTarget.slug,
          name: sameTarget.name,
        });
      }
    }

    const existing = await ctx.db
      .query("projects")
      .withIndex("by_owner_slug", (q: any) => q.eq("ownerId", user._id).eq("slug", slug))
      .filter((q) => q.neq(q.field("status"), "deleted"))
      .first();

    if (scopedProjectId && (!existing || existing._id !== scopedProjectId)) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }

    if (existing) {
      if (args.failIfExists || existing.preparingImport) {
        throw new ConvexError({ code: "PROJECT_SLUG_EXISTS", slug });
      }
      await ctx.db.patch(existing._id, {
        name: args.name.trim(),
        brief: args.brief?.trim() || undefined,
        color: args.color || existing.color,
        ...(args.linkedRepo !== undefined ? { linkedRepo: args.linkedRepo } : {}),
        ...(repoKey !== undefined ? { linkedRepoKey: repoKey } : {}),
        status: "active",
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
      ...(args.prepareImport ? { preparingImport: true } : {}),
      ...(args.linkedRepo !== undefined ? { linkedRepo: args.linkedRepo } : {}),
      ...(repoKey !== undefined ? { linkedRepoKey: repoKey } : {}),
      createdAt: time,
      updatedAt: time,
    });
    if (args.prepareImport) {
      // A closed tab cannot clean up its own half-written project. Never
      // expire a project that has become visible, even after a lost reply.
      await ctx.scheduler.runAfter(5 * 60_000, internal.projects.expireUnfinishedImport, { projectId });
    }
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

/**
 * A create request never upserts. Convex serializes concurrent retries through
 * the owner/request index read and the insert in the same transaction.
 */
export const createForAgent = mutation({
  args: {
    name: v.string(),
    requestId: v.string(),
    actingUserId: v.optional(v.id("users")),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ projectId: v.id("projects"), name: v.string(), slug: v.string() }),
  handler: async (ctx, args) => {
    let ownerId: Id<"users">;
    if (args.actingUserId !== undefined || args.serviceSecret !== undefined) {
      if (!args.actingUserId || !args.serviceSecret) throw new ConvexError({ code: "FORBIDDEN" });
      assertServiceSecret(args.serviceSecret);
      const user = await ctx.db.get(args.actingUserId);
      if (user?.status !== "active") throw new ConvexError({ code: "UNAUTHORIZED" });
      ownerId = user._id;
    } else {
      ownerId = (await requireUnscopedUser(ctx))._id;
    }

    const input = parseAgentProjectInput(args.name, args.requestId);
    if (!input) throw new ConvexError({ code: "INVALID_AGENT_PROJECT" });
    const { name, requestId } = input;
    const existing = await ctx.db.query("projects")
      .withIndex("by_owner_creation", (q) => q.eq("ownerId", ownerId).eq("agentCreationId", requestId))
      .unique();
    if (existing) {
      if (existing.status !== "active" || existing.name !== name) {
        throw new ConvexError({ code: "PROJECT_REQUEST_CONFLICT" });
      }
      return { projectId: existing._id, name, slug: existing.slug };
    }

    // Non-Latin names are valid. Keep the opaque suffix even at maximum length.
    const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
    const suffix = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => n.toString(16).padStart(2, "0")).join("");
    const slug = `${stem || "canvas"}-${suffix}`;
    const collision = await ctx.db.query("projects")
      .withIndex("by_owner_slug", (q) => q.eq("ownerId", ownerId).eq("slug", slug))
      .first();
    if (collision) throw new ConvexError({ code: "PROJECT_SLUG_EXISTS" });

    const time = now();
    const projectId = await ctx.db.insert("projects", {
      ownerId, agentCreationId: requestId, name, slug, color: "#4B57DB",
      visibility: "private", status: "active", createdAt: time, updatedAt: time,
    });
    await writeAuditLog(ctx, {
      actorId: ownerId, action: "projects.create", targetTable: "projects",
      targetId: projectId, metadata: { slug, source: "agent" },
    });
    return { projectId, name, slug };
  },
});

const PROJECT_CREDENTIAL_REVOKE_BATCH = 100;

async function revokeProjectCredentialsBatch(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  time: number,
): Promise<{ revokedCount: number; hasMore: boolean }> {
  let revokedCount = 0;
  let hasMore = false;

  const activeTokens = await ctx.db
    .query("agentTokens")
    .withIndex("by_project_revoked", (q) => q.eq("projectId", projectId).eq("revokedAt", undefined))
    .take(PROJECT_CREDENTIAL_REVOKE_BATCH + 1);
  if (activeTokens.length > PROJECT_CREDENTIAL_REVOKE_BATCH) {
    hasMore = true;
  }
  for (const token of activeTokens.slice(0, PROJECT_CREDENTIAL_REVOKE_BATCH)) {
    await ctx.db.patch(token._id, { revokedAt: time });
    revokedCount += 1;
  }

  const activeGrants = await ctx.db
    .query("oauthGrants")
    .withIndex("by_project_revoked", (q) => q.eq("projectId", projectId).eq("revokedAt", undefined))
    .take(PROJECT_CREDENTIAL_REVOKE_BATCH + 1);
  if (activeGrants.length > PROJECT_CREDENTIAL_REVOKE_BATCH) {
    hasMore = true;
  }
  let spentDeleteBudget = OAUTH_SPENT_TOKEN_DELETE_BUDGET;
  for (const grant of activeGrants.slice(0, PROJECT_CREDENTIAL_REVOKE_BATCH)) {
    await ctx.db.patch(grant._id, { revokedAt: time });
    revokedCount += 1;
    if (spentDeleteBudget > 0) {
      const spent = await ctx.db
        .query("oauthSpentRefreshTokens")
        .withIndex("by_grant", (q) => q.eq("grantId", grant._id))
        .take(spentDeleteBudget);
      for (const row of spent) {
        await ctx.db.delete(row._id);
      }
      spentDeleteBudget -= spent.length;
    }
  }

  return { revokedCount, hasMore };
}

async function removeProject(ctx: MutationCtx, project: Doc<"projects">) {
  const time = now();
  await ctx.db.patch(project._id, {
    status: "deleted",
    updatedAt: time,
  });
  await writeAuditLog(ctx, {
    actorId: project.ownerId,
    action: "projects.delete",
    targetTable: "projects",
    targetId: project._id,
    metadata: { slug: project.slug },
  });

  const creds = await revokeProjectCredentialsBatch(ctx, project._id, time);
  const children = await purgeProjectChildrenBatch(
    ctx,
    project._id,
    PROJECT_PURGE_BATCH_LIMIT,
    // Unpublished imports have no card from which the owner can retry.
    // Release the name now and retain failed storage IDs for the next batch.
    project.preparingImport ? "scheduled" : "initial",
  );
  if (creds.hasMore || children.hasMore) {
    await ctx.scheduler.runAfter(children.retryAfter ?? 0, internal.projects.purgeDeletedProjectBatch, {
      projectId: project._id,
    });
  } else {
    await ctx.db.delete(project._id);
  }
}

export const deleteProject = mutation({
  args: { projectId: v.id("projects"), onlyIfPreparing: v.optional(v.boolean()) },
  returns: v.object({ deleted: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") {
      return { deleted: false };
    }
    if (project.ownerId !== user._id) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }

    // A successful save and publication are one transaction. A late Cancel
    // can never delete a canvas that another tab was able to open.
    if (args.onlyIfPreparing && !project.preparingImport) return { deleted: false };
    await removeProject(ctx, project);
    return { deleted: true };
  },
});

export const expireUnfinishedImport = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, { projectId }) => {
    const project = await ctx.db.get(projectId);
    if (project?.preparingImport && project.status === "active") await removeProject(ctx, project);
    return null;
  },
});

export const purgeDeletedProjectBatch = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await ctx.db.get(args.projectId);
    if (!current || current.status !== "deleted") {
      return null;
    }
    const creds = await revokeProjectCredentialsBatch(ctx, args.projectId, now());
    const children = await purgeProjectChildrenBatch(
      ctx,
      args.projectId,
      PROJECT_PURGE_BATCH_LIMIT,
      "scheduled",
    );
    if (creds.hasMore || children.hasMore) {
      await ctx.scheduler.runAfter(children.retryAfter ?? 0, internal.projects.purgeDeletedProjectBatch, {
        projectId: args.projectId,
      });
    } else {
      await ctx.db.delete(args.projectId);
    }
    return null;
  },
});

export const assertProjectAccess = query({
  args: { projectId: v.id("projects") },
  returns: v.object({ ok: v.literal(true), slug: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const { project } = await canReadProject(ctx, args.projectId);
    return {
      ok: true as const,
      ...(typeof project.slug === "string" && project.slug.trim() ? { slug: project.slug.trim() } : {}),
    };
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
    // Both changes commit together. A rejected save rolls back publication.
    if (project.preparingImport) await ctx.db.patch(project._id, { preparingImport: undefined });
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
  if (!slug) throw new ConvexError({ code: "INVALID_SLUG" });
  return slug.slice(0, 80);
}

const LEGACY_PRUNE_BATCH = 5;

function computeNextSnapshotRevisions(
  current: number[] | undefined,
  nextRevision: number,
): { keptRevisions: number[]; evictedRevisions: number[] } {
  const deduped = [...(current ?? []).filter((rev) => rev !== nextRevision), nextRevision].sort(
    (a, b) => a - b,
  );
  if (deduped.length <= CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT) {
    return { keptRevisions: deduped, evictedRevisions: [] };
  }
  const cutoff = deduped.length - CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT;
  return {
    keptRevisions: deduped.slice(cutoff),
    evictedRevisions: deduped.slice(0, cutoff),
  };
}

/**
 * Single persist path for the project's canvas document.
 *
 * Editor `saveCanvas`, agent `saveCanvasForAgent`, and user-agent
 * `saveCanvasForUserAgent` all call this. It is the only writer that
 * increments `canvasDocuments.revision`, so UI saves and agent writes
 * share one document and the same `expectedRevision` counter. A caller that
 * found no document sends 0, and is refused if one exists by then.
 *
 * Snapshot policy (see `lib/canvas/canvas-save-policy.ts`):
 * - Skip the write entirely when the persist fingerprint matches `contentHash`.
 * - Insert a snapshot on agent writes, every 20th user revision, or 10 minutes
 *   since the last snapshot — never on every user save.
 * - Keep the newest 20 snapshots per document and prune older rows asynchronously.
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
      if (!project.preview) {
        const preview = buildProjectPreviewSummary(args.state, { now: time });
        await ctx.db.patch(project._id, { preview });
      }
      return { id: existing._id, revision: existing.revision, unchanged: true };
    }

    // Older clients send no revision when they found no document. Both mean the same.
    const expectedRevision = args.expectedRevision ?? 0;
    if (expectedRevision !== existing.revision) {
      throw new ConvexError({
        code: "CANVAS_REVISION_CONFLICT",
        expectedRevision,
        currentRevision: existing.revision,
      });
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
    const hasTrackedRevisions = Array.isArray(existing.snapshotRevisions);
    const revisionUpdate =
      writeSnapshot && hasTrackedRevisions
        ? computeNextSnapshotRevisions(existing.snapshotRevisions, nextRevision)
        : null;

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
        ? {
            lastSnapshotAt: time,
            lastSnapshotRevision: nextRevision,
            ...(revisionUpdate ? { snapshotRevisions: revisionUpdate.keptRevisions } : {}),
          }
        : {}),
    });

    const preview = buildProjectPreviewSummary(args.state, {
      palette: project.preview?.palette,
      now: time,
    });
    await ctx.db.patch(project._id, { preview });

    if (writeSnapshot) {
      await ctx.db.insert("canvasSnapshots", {
        ownerId: project.ownerId,
        projectId: project._id,
        canvasDocumentId: existing._id,
        revision: nextRevision,
        state: args.state,
        createdAt: time,
      });
      if (!hasTrackedRevisions) {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: existing._id,
        });
      } else if (revisionUpdate && revisionUpdate.evictedRevisions.length > 0) {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: existing._id,
          evictedRevisions: revisionUpdate.evictedRevisions,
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
    snapshotRevisions: [1],
    lastWriter: authorship.lastWriter,
    ...(authorship.lastAgentAt != null ? { lastAgentAt: authorship.lastAgentAt } : {}),
    ...(authorship.lastAgentRevision != null
      ? { lastAgentRevision: authorship.lastAgentRevision }
      : {}),
  });
  const preview = buildProjectPreviewSummary(args.state, {
    palette: project.preview?.palette,
    now: time,
  });
  await ctx.db.patch(project._id, { preview });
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

  // Never patch `canvasDocuments` here (open editors subscribe to it).
  // Schedule async pruning only when total snapshots could exceed the keep cap.
  if (!Array.isArray(doc.snapshotRevisions)) {
    await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
      canvasDocumentId: doc._id,
    });
  } else {
    const gapSinceLastTracked = Math.max(1, revision - (doc.lastSnapshotRevision ?? revision));
    if (doc.snapshotRevisions.length + gapSinceLastTracked > CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT) {
      if (
        gapSinceLastTracked === 1 &&
        doc.snapshotRevisions.length >= CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT
      ) {
        const { evictedRevisions } = computeNextSnapshotRevisions(doc.snapshotRevisions, revision);
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: doc._id,
          evictedRevisions,
        });
      } else {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: doc._id,
        });
      }
    }
  }
  return { revision: doc.revision, created: true };
}

const SNAPSHOT_SCAN_BATCH = 8;

export const pruneCanvasSnapshots = internalMutation({
  args: {
    canvasDocumentId: v.id("canvasDocuments"),
    evictedRevisions: v.optional(v.array(v.number())),
    beforeRevision: v.optional(v.number()),
    seenCount: v.optional(v.number()),
    minKeepRevision: v.optional(v.number()),
    collectedRevisions: v.optional(v.array(v.number())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.evictedRevisions && args.evictedRevisions.length > 0) {
      const maxEvicted = Math.max(...args.evictedRevisions);
      const matches = await ctx.db
        .query("canvasSnapshots")
        .withIndex("by_document_revision", (q: any) =>
          q.eq("canvasDocumentId", args.canvasDocumentId).lte("revision", maxEvicted),
        )
        .order("asc")
        .take(LEGACY_PRUNE_BATCH);
      for (const snap of matches) {
        await ctx.db.delete(snap._id);
      }
      if (matches.length >= LEGACY_PRUNE_BATCH) {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: args.canvasDocumentId,
          evictedRevisions: [maxEvicted],
        });
      }
      return null;
    }

    if (args.minKeepRevision !== undefined) {
      const oldest = await ctx.db
        .query("canvasSnapshots")
        .withIndex("by_document_revision", (q: any) =>
          q.eq("canvasDocumentId", args.canvasDocumentId).lt("revision", args.minKeepRevision!),
        )
        .order("asc")
        .take(LEGACY_PRUNE_BATCH);
      for (const snap of oldest) {
        await ctx.db.delete(snap._id);
      }
      if (oldest.length >= LEGACY_PRUNE_BATCH) {
        await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
          canvasDocumentId: args.canvasDocumentId,
          minKeepRevision: args.minKeepRevision,
        });
      }
      return null;
    }

    const seenSoFar = Math.max(0, args.seenCount ?? 0);
    const needed = Math.max(1, CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT - seenSoFar);
    const takeLimit = Math.min(SNAPSHOT_SCAN_BATCH, needed);
    const batch = await ctx.db
      .query("canvasSnapshots")
      .withIndex("by_document_revision", (q: any) =>
        args.beforeRevision !== undefined
          ? q.eq("canvasDocumentId", args.canvasDocumentId).lt("revision", args.beforeRevision)
          : q.eq("canvasDocumentId", args.canvasDocumentId),
      )
      .order("desc")
      .take(takeLimit);

    const collected = [
      ...(args.collectedRevisions ?? []),
      ...batch.map((snap) => snap.revision),
    ];
    const totalSeen = seenSoFar + batch.length;

    if (batch.length === 0 || (totalSeen < CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT && batch.length < takeLimit)) {
      const doc = await ctx.db.get(args.canvasDocumentId);
      if (doc && doc.snapshotRevisions === undefined && collected.length > 0) {
        const sorted = [...new Set(collected)].sort((a, b) => a - b);
        await ctx.db.patch(doc._id, { snapshotRevisions: sorted });
      }
      return null;
    }

    if (totalSeen < CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT) {
      const oldestInBatch = batch[batch.length - 1]!.revision;
      await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
        canvasDocumentId: args.canvasDocumentId,
        beforeRevision: oldestInBatch,
        seenCount: totalSeen,
        collectedRevisions: collected,
      });
      return null;
    }

    const keptRevisions = [...new Set(collected)]
      .sort((a, b) => b - a)
      .slice(0, CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT)
      .sort((a, b) => a - b);
    const minKeepRevision = keptRevisions[0]!;
    const doc = await ctx.db.get(args.canvasDocumentId);
    if (doc && doc.snapshotRevisions === undefined) {
      await ctx.db.patch(doc._id, { snapshotRevisions: keptRevisions });
    }
    await ctx.scheduler.runAfter(0, internal.projects.pruneCanvasSnapshots, {
      canvasDocumentId: args.canvasDocumentId,
      minKeepRevision,
    });
    return null;
  },
});

async function requireOwnedProjectForUserAgent(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  actingUserId: Id<"users">,
) {
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
  if (project.ownerId !== actingUserId) throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
  return project;
}

export const assertProjectAccessForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  returns: v.object({ ok: v.literal(true), slug: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    return {
      ok: true as const,
      ...(typeof project.slug === "string" && project.slug.trim() ? { slug: project.slug.trim() } : {}),
    };
  },
});

export const loadCanvasForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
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
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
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
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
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
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    return await ensureCanvasSnapshotForProject(ctx, project, args.revision);
  },
});

const projectListItem = v.object({
  _id: v.id("projects"),
  name: v.string(),
  slug: v.string(),
  brief: v.optional(v.string()),
  linkedRepo: v.optional(linkedRepoValidator),
  linkedRepoKey: v.optional(v.string()),
  cloudEligible: v.optional(v.literal(true)),
  updatedAt: v.number(),
});

export const listMineForUserAgent = query({
  args: {
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
    projectId: v.optional(v.id("projects")),
    includeCloud: v.optional(v.boolean()),
  },
  returns: v.array(projectListItem),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const user = await ctx.db.get(args.actingUserId);
    if (!user || user.status !== "active") throw new ConvexError({ code: "UNAUTHORIZED" });
    const rows = await ownerProjects(ctx, user._id, args.projectId, args.includeCloud === true);
    return rows.map((project) => ({
      _id: project._id,
      name: project.name,
      slug: project.slug,
      brief: project.brief,
      ...(project.linkedRepo !== undefined ? { linkedRepo: project.linkedRepo } : {}),
      ...(project.linkedRepoKey !== undefined ? { linkedRepoKey: project.linkedRepoKey } : {}),
      ...(project.cloudEligible ? { cloudEligible: project.cloudEligible } : {}),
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
  returns: v.object({ ok: v.literal(true), slug: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
    return {
      ok: true as const,
      ...(typeof project.slug === "string" && project.slug.trim() ? { slug: project.slug.trim() } : {}),
    };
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

const PREVIEW_BACKFILL_MAX_BATCH = 4;

/**
 * One-time lazy server-side backfill for legacy projects created before `projects.preview` existed.
 * Computes the compact preview summary inside Convex so the client never downloads megabytes of
 * `canvasDocuments` over the wire, persists it on the `projects` row, and no-ops once populated.
 */
export const ensureProjectPreview = mutation({
  args: {
    projectId: v.id("projects"),
  },
  handler: async (ctx, args) => {
    const { project } = await canWriteProject(ctx, args.projectId);
    if (project.preview) return project.preview;
    const time = now();
    const canvasDoc = await ctx.db
      .query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .unique();
    const preview = canvasDoc
      ? buildProjectPreviewSummary(canvasDoc.state, { now: time })
      : { screenCount: 0, frameCount: 0, refCount: 0, updatedAt: time };
    await ctx.db.patch(project._id, { preview });
    return preview;
  },
});

/**
 * Operator batch backfill for `projects.preview`. Reads at most 4 heavy `canvasDocuments`
 * per invocation to stay safely under Convex transaction read limits.
 */
export const backfillProjectPreviews = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    batchSize: v.optional(v.number()),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const numItems = Math.min(
      PREVIEW_BACKFILL_MAX_BATCH,
      Math.max(1, Math.floor(args.batchSize ?? PREVIEW_BACKFILL_MAX_BATCH)),
    );
    const page = await ctx.db
      .query("projects")
      .paginate({ cursor: args.cursor ?? null, numItems });
    const time = now();
    let updated = 0;
    for (const project of page.page) {
      if (project.status === "deleted") continue;
      if (project.preview && !args.force) continue;
      const canvasDoc = await ctx.db
        .query("canvasDocuments")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .unique();
      const preview = canvasDoc
        ? buildProjectPreviewSummary(canvasDoc.state, {
            palette: project.preview?.palette,
            now: time,
          })
        : {
            screenCount: 0,
            frameCount: 0,
            refCount: 0,
            ...(project.preview?.palette ? { palette: project.preview.palette } : {}),
            updatedAt: time,
          };
      await ctx.db.patch(project._id, { preview });
      updated += 1;
    }
    return {
      processed: page.page.length,
      updated,
      nextCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    };
  },
});
