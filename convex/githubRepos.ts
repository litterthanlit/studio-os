/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  assertServiceSecret,
  canReadProject,
  canWriteProject,
  now,
  requireUnscopedUser,
  requireUser,
  writeAuditLog,
} from "./authHelpers";
import { listTasteLayers, upsertTasteLayer, upsertTokenSet } from "./designMemory";
import { isRepoSeedLayer } from "../lib/design-memory/types";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import { hashStoredCanvasState } from "../lib/canvas/canvas-content-hash";
import {
  buildProjectPreviewSummary,
  sanitizePreviewPalette,
} from "../lib/canvas/canvas-preview-summary";

const MAX_SNAPSHOT_PAYLOAD_BYTES = 256 * 1024;

const SAFE_CSS_VAR_REGEX = /^--[a-z0-9][a-z0-9-]{0,62}$/;
const SAFE_VAR_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_REPO_VARIABLE_IDS = 200;
const UNSAFE_COLOR_VALUE_REGEX =
  /(?:[\x00-\x1f\x7f"';{}<>\\]|\/\*|url\(|expression\(|javascript:|data:|<\/style)/i;

function sanitizeVariableStoreForStorage(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.modes) || !Array.isArray(record.variables)) return undefined;

  const modes = record.modes
    .filter(
      (m): m is { id: string; name: string } =>
        Boolean(m) &&
        typeof m === "object" &&
        typeof (m as { id?: unknown }).id === "string" &&
        typeof (m as { name?: unknown }).name === "string",
    )
    .slice(0, 8);
  if (modes.length === 0) return undefined;

  const activeModeId =
    typeof record.activeModeId === "string" && modes.some((m) => m.id === record.activeModeId)
      ? record.activeModeId
      : modes[0]!.id;

  const variables = record.variables
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .filter(
      (vItem) =>
        typeof vItem.id === "string" &&
        typeof vItem.name === "string" &&
        typeof vItem.cssVar === "string" &&
        SAFE_CSS_VAR_REGEX.test(vItem.cssVar) &&
        (vItem.type === "color" || vItem.type === "number") &&
        vItem.values &&
        typeof vItem.values === "object",
    )
    .slice(0, 100)
    .map((vItem) => {
      const cleanValues: Record<string, string | number> = {};
      for (const [modeId, val] of Object.entries(vItem.values as Record<string, unknown>)) {
        if (typeof val === "number" && Number.isFinite(val)) {
          cleanValues[modeId] = val;
        } else if (typeof val === "string" && !UNSAFE_COLOR_VALUE_REGEX.test(val) && val.length <= 120) {
          cleanValues[modeId] = val.trim();
        }
      }
      return { ...vItem, values: cleanValues };
    });

  const repoVariableIds = Array.isArray(record.repoVariableIds)
    ? Array.from(
        new Set(
          record.repoVariableIds.filter(
            (id): id is string => typeof id === "string" && SAFE_VAR_ID_REGEX.test(id),
          ),
        ),
      ).slice(0, MAX_REPO_VARIABLE_IDS)
    : undefined;

  return {
    modes,
    activeModeId,
    variables,
    ...(repoVariableIds ? { repoVariableIds } : {}),
  };
}
function assertSnapshotSize(value: unknown, field: string) {
  if (value !== undefined && JSON.stringify(value).length > MAX_SNAPSHOT_PAYLOAD_BYTES) {
    throw new ConvexError({ code: `${field.toUpperCase()}_TOO_LARGE` });
  }
}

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

const fontSummaryValidator = v.object({
  family: v.string(),
  source: v.string(),
  weights: v.array(v.string()),
});

const routeSummaryValidator = v.object({
  path: v.string(),
  filePath: v.string(),
  kind: v.string(),
});

const componentSummaryValidator = v.object({
  name: v.string(),
  importPath: v.string(),
  filePath: v.string(),
  props: v.optional(v.array(v.string())),
  source: v.optional(v.union(v.literal("read"), v.literal("inferred"))),
});

async function clearGithubForUser(ctx: MutationCtx, userId: Id<"users">) {
  const installations = await ctx.db
    .query("githubInstallations")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const row of installations) {
    await ctx.db.delete(row._id);
  }

  const integration = await ctx.db
    .query("integrations")
    .withIndex("by_user_provider", (q: any) => q.eq("userId", userId).eq("provider", "github"))
    .unique();
  if (integration) {
    await ctx.db.delete(integration._id);
  }

  return { removedInstallations: installations.length, removedIntegration: Boolean(integration) };
}

async function loadSnapshotForProject(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") return null;
  const snapshot = await ctx.db
    .query("repoSnapshots")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .order("desc")
    .first();
  if (!snapshot) {
    if (!project.linkedRepo) return null;
    // Preserve project ownerId and linkedRepo metadata even before a repoSnapshots
    // row exists so serviceSecret / non-owner callers can still resolve private repo
    // installation tokens and surface unindexed-repo guidance.
    return {
      ownerId: project.ownerId,
      projectId: project._id,
      fullName: project.linkedRepo.fullName,
      linkedRepo: project.linkedRepo,
      fonts: [] as Array<{ family: string; source: string; weights: string[] }>,
      routes: [] as Array<{ path: string; filePath: string; kind: string }>,
      components: [] as Array<{
        name: string;
        importPath: string;
        filePath: string;
        props?: string[];
      }>,
      extractedCssVars: null as unknown,
      summary: null as unknown,
    };
  }
  return {
    ...snapshot,
    ownerId: snapshot.ownerId ?? project.ownerId,
    fullName: project.linkedRepo?.fullName ?? null,
    linkedRepo: project.linkedRepo ?? null,
  };
}

export const listInstallations = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    return await ctx.db
      .query("githubInstallations")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
  },
});

export const listInstallationsForServer = query({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    return await ctx.db
      .query("githubInstallations")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
  },
});

const installationSnapshotValidator = v.object({
  installationId: v.number(),
  accountLogin: v.string(),
  accountType: v.union(v.literal("User"), v.literal("Organization")),
  repositorySelection: v.union(v.literal("all"), v.literal("selected")),
  permissionsSnapshot: v.object({
    contents: v.literal("read"),
    metadata: v.literal("read"),
  }),
  ownAccount: v.optional(v.boolean()),
  suspendedAt: v.optional(v.number()),
});

export const upsertInstallationForServer = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    installationId: v.number(),
    accountLogin: v.string(),
    accountType: v.union(v.literal("User"), v.literal("Organization")),
    repositorySelection: v.union(v.literal("all"), v.literal("selected")),
    permissionsSnapshot: v.object({
      contents: v.literal("read"),
      metadata: v.literal("read"),
    }),
    ownAccount: v.optional(v.boolean()),
    suspendedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (
      args.permissionsSnapshot.contents !== "read" ||
      args.permissionsSnapshot.metadata !== "read"
    ) {
      throw new ConvexError({ code: "GITHUB_READ_ONLY_PERMISSION_REQUIRED" });
    }

    const user = await ctx.db.get(args.userId);
    if (!user) throw new ConvexError({ code: "USER_NOT_FOUND" });

    const time = now();
    const existingRows = await ctx.db
      .query("githubInstallations")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    const existing = existingRows.find((row) => row.installationId === args.installationId);

    if (existing) {
      await ctx.db.patch(existing._id, {
        accountLogin: args.accountLogin,
        accountType: args.accountType,
        repositorySelection: args.repositorySelection,
        permissionsSnapshot: args.permissionsSnapshot,
        ownAccount: args.ownAccount,
        suspendedAt: args.suspendedAt,
        updatedAt: time,
      });
      return existing._id;
    }

    return await ctx.db.insert("githubInstallations", {
      userId: args.userId,
      installationId: args.installationId,
      accountLogin: args.accountLogin,
      accountType: args.accountType,
      repositorySelection: args.repositorySelection,
      permissionsSnapshot: args.permissionsSnapshot,
      ...(args.ownAccount !== undefined ? { ownAccount: args.ownAccount } : {}),
      ...(args.suspendedAt !== undefined ? { suspendedAt: args.suspendedAt } : {}),
      createdAt: time,
      updatedAt: time,
    });
  },
});

export const syncInstallationsForServer = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
    installations: v.array(installationSnapshotValidator),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);

    for (const inst of args.installations) {
      if (
        inst.permissionsSnapshot.contents !== "read" ||
        inst.permissionsSnapshot.metadata !== "read"
      ) {
        throw new ConvexError({ code: "GITHUB_READ_ONLY_PERMISSION_REQUIRED" });
      }
    }

    const user = await ctx.db.get(args.userId);
    if (!user) throw new ConvexError({ code: "USER_NOT_FOUND" });

    const dedupedByInstallationId = new Map<number, (typeof args.installations)[number]>();
    for (const inst of args.installations) {
      dedupedByInstallationId.set(inst.installationId, inst);
    }

    const existingRows = await ctx.db
      .query("githubInstallations")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();

    const retainedByInstallationId = new Map<number, (typeof existingRows)[number]>();
    let pruned = 0;

    for (const row of existingRows) {
      if (
        !dedupedByInstallationId.has(row.installationId) ||
        retainedByInstallationId.has(row.installationId)
      ) {
        await ctx.db.delete(row._id);
        pruned += 1;
      } else {
        retainedByInstallationId.set(row.installationId, row);
      }
    }

    const time = now();
    let upserted = 0;

    for (const inst of dedupedByInstallationId.values()) {
      const existing = retainedByInstallationId.get(inst.installationId);
      if (existing) {
        await ctx.db.patch(existing._id, {
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          repositorySelection: inst.repositorySelection,
          permissionsSnapshot: inst.permissionsSnapshot,
          ownAccount: inst.ownAccount,
          suspendedAt: inst.suspendedAt,
          updatedAt: time,
        });
      } else {
        await ctx.db.insert("githubInstallations", {
          userId: args.userId,
          installationId: inst.installationId,
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          repositorySelection: inst.repositorySelection,
          permissionsSnapshot: inst.permissionsSnapshot,
          ...(inst.ownAccount !== undefined ? { ownAccount: inst.ownAccount } : {}),
          ...(inst.suspendedAt !== undefined ? { suspendedAt: inst.suspendedAt } : {}),
          createdAt: time,
          updatedAt: time,
        });
      }
      upserted += 1;
    }

    return { upserted, pruned };
  },
});

export const disconnectGithub = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUnscopedUser(ctx);
    const result = await clearGithubForUser(ctx, user._id);
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "github.disconnect",
      targetTable: "githubInstallations",
      metadata: result,
    });
    return { ok: true, ...result };
  },
});

export const disconnectGithubForServer = mutation({
  args: {
    serviceSecret: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const result = await clearGithubForUser(ctx, args.userId);
    await writeAuditLog(ctx, {
      actorId: args.userId,
      action: "github.disconnect",
      targetTable: "githubInstallations",
      metadata: result,
    });
    return { ok: true, ...result };
  },
});

export const getProjectRepoSnapshot = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    await canReadProject(ctx, args.projectId);
    return await loadSnapshotForProject(ctx, args.projectId);
  },
});

export const getProjectRepoSnapshotForUserAgent = query({
  args: {
    projectId: v.id("projects"),
    actingUserId: v.id("users"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") {
      throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    }
    if (project.ownerId !== args.actingUserId) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }
    return await loadSnapshotForProject(ctx, args.projectId);
  },
});

export const getProjectRepoSnapshotForAgent = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret, { userlessAgent: true });
    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") {
      throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    }
    return await loadSnapshotForProject(ctx, args.projectId);
  },
});

export const saveProjectRepoBootstrap = mutation({
  args: {
    projectId: v.id("projects"),
    linkedRepo: linkedRepoValidator,
    analysis: v.object({
      analyzerVersion: v.string(),
      ref: v.string(),
      framework: v.string(),
      tailwindVersion: v.union(v.literal("v4"), v.literal("v3"), v.literal("none")),
      fonts: v.array(fontSummaryValidator),
      routes: v.array(routeSummaryValidator),
      components: v.array(componentSummaryValidator),
      extractedCssVars: v.any(),
      designTokens: v.any(),
      variableStore: v.any(),
      dtcg: v.any(),
      tasteProfile: v.any(),
      summary: v.any(),
    }),
  },
  handler: async (ctx, args) => {
    const { user, project } = await canWriteProject(ctx, args.projectId);
    assertSnapshotSize(args.analysis.extractedCssVars, "extractedCssVars");
    assertSnapshotSize(args.analysis.summary, "summary");

    const time = now();
    const repoKey = args.linkedRepo.repoKey;
    const linkedRepo = {
      ...args.linkedRepo,
      lastAnalyzedAt: args.linkedRepo.lastAnalyzedAt ?? time,
      analyzerVersion: args.linkedRepo.analyzerVersion ?? args.analysis.analyzerVersion,
    };

    const existingCanvas = await ctx.db
      .query("canvasDocuments")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .unique();

    const repoColors = args.analysis.designTokens?.colors;
    const palette = sanitizePreviewPalette(
      repoColors
        ? [repoColors.accent, repoColors.primary, repoColors.background, repoColors.surface]
        : undefined,
    );
    const nextPreview = project.preview
      ? {
          ...project.preview,
          ...(palette ? { palette } : {}),
          updatedAt: time,
        }
      : existingCanvas
        ? buildProjectPreviewSummary(existingCanvas.state, { palette, now: time })
        : {
            screenCount: 0,
            frameCount: 0,
            refCount: 0,
            ...(palette ? { palette } : {}),
            updatedAt: time,
          };

    await ctx.db.patch(project._id, {
      linkedRepo,
      ...(repoKey !== undefined ? { linkedRepoKey: repoKey } : {}),
      preview: nextPreview,
      updatedAt: time,
    });

    const existingSnapshots = await ctx.db
      .query("repoSnapshots")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    for (const stale of existingSnapshots) {
      await ctx.db.delete(stale._id);
    }

    const snapshotId = await ctx.db.insert("repoSnapshots", {
      ownerId: project.ownerId,
      projectId: project._id,
      analyzerVersion: args.analysis.analyzerVersion,
      ref: args.analysis.ref,
      framework: args.analysis.framework,
      tailwindVersion: args.analysis.tailwindVersion,
      fonts: args.analysis.fonts,
      routes: args.analysis.routes,
      components: args.analysis.components,
      extractedCssVars: args.analysis.extractedCssVars,
      summary: args.analysis.summary,
      createdAt: time,
    });

    const access = { project, ownerId: project.ownerId, callerIsProjectOwner: true };
    const sanitizedVariableStore = sanitizeVariableStoreForStorage(args.analysis.variableStore);

    await upsertTokenSet(ctx, access, {
      name: "default",
      tokens: args.analysis.designTokens,
      dtcg: args.analysis.dtcg,
      modes: sanitizedVariableStore ?? args.analysis.variableStore,
      updatedAt: time,
    });

    // Re-sync can refresh a seed, but must not overwrite extracted or designer-set taste.
    const previous = (await listTasteLayers(ctx, project._id)).find((layer) => layer.kind === "derived");
    if (!previous || isRepoSeedLayer(previous)) {
      await upsertTasteLayer(ctx, access, {
        kind: "derived",
        data: { ...args.analysis.tasteProfile, origin: "repo-seed", referenceCount: 0 },
        provenance: [{ source: "measured", confidence: 0.85 }],
        updatedAt: time,
      });
    }

    if (!existingCanvas) {
      const starterState = {
        schemaVersion: 4,
        viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
        items: [],
        components: [],
        activeBreakpoint: "desktop",
        selection: {
          selectedItemIds: [],
          activeItemId: null,
          selectedNodeId: null,
          selectedNodeIds: [],
        },
        prompt: {
          value: "",
          siteType: "auto",
          history: [],
          isOpen: true,
          isGenerating: false,
          agentSteps: [],
          generationResult: null,
        },
        ...(sanitizedVariableStore ? { variables: sanitizedVariableStore } : {}),
        aiPreview: null,
        masterEditSession: null,
        exportArtifact: null,
        variantPreview: null,
        updatedAt: new Date(time).toISOString(),
      };
      const encodedState = encodeStoredCanvasState(starterState);
      const contentHash = hashStoredCanvasState(encodedState);
      const canvasDocumentId = await ctx.db.insert("canvasDocuments", {
        ownerId: project.ownerId,
        projectId: project._id,
        schemaVersion: 4,
        documentVersion: 1,
        revision: 1,
        state: encodedState,
        status: "active",
        lastSavedAt: time,
        createdAt: time,
        updatedAt: time,
        contentHash,
        lastSnapshotAt: time,
        lastSnapshotRevision: 1,
        snapshotRevisions: [1],
        lastWriter: "user",
      });
      await ctx.db.insert("canvasSnapshots", {
        ownerId: project.ownerId,
        projectId: project._id,
        canvasDocumentId,
        revision: 1,
        state: encodedState,
        createdAt: time,
      });
    }

    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "projects.link_repo",
      targetTable: "projects",
      targetId: project._id,
      metadata: {
        source: linkedRepo.source,
        fullName: linkedRepo.fullName,
        repoKey: linkedRepo.repoKey ?? null,
        framework: args.analysis.framework,
      },
    });

    return { ok: true, snapshotId };
  },
});
