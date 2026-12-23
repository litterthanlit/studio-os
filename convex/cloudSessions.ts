import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { assertServiceSecret, requireUnscopedUser } from "./authHelpers";
import { installationBlock } from "../lib/repo/installation-access";
import { sameLink, type CloudRecord } from "../lib/cloud/store";

const access = {
  projectId: v.id("projects"),
  serviceSecret: v.string(),
  actingUserId: v.optional(v.id("users")),
};
const preference = v.union(v.literal("visual"), v.literal("always"), v.literal("manual"));
const link = v.object({
  repoKey: v.string(),
  baseSha: v.string(),
  installationId: v.number(),
  rootPath: v.string(),
  branch: v.string(),
  repoId: v.number(),
});
function fail(code: string): never {
  throw new ConvexError({ code });
}

// The web server is the sole writer. Browser requests also carry the signed-in,
// unscoped owner identity. OAuth/MCP can never act as that browser.
async function authorize(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; serviceSecret: string; actingUserId?: Id<"users"> },
) {
  assertServiceSecret(args.serviceSecret);
  const ownerId = args.actingUserId ?? (await requireUnscopedUser(ctx))._id;
  const project = await ctx.db.get(args.projectId);
  const user = await ctx.db.get(ownerId);
  if (
    !project ||
    project.status !== "active" ||
    project.ownerId !== ownerId ||
    !user ||
    user.status === "disabled"
  )
    fail("FORBIDDEN");
  const source = project.linkedRepo;
  if (
    source?.source !== "github" ||
    !source.installationId ||
    !source.githubRepoId ||
    !source.lastSyncedRef ||
    !/^[0-9a-f]{40}$/.test(source.lastSyncedRef) ||
    !source.defaultBranch
  )
    fail("SYNC_REQUIRED");
  const installation = await ctx.db
    .query("githubInstallations")
    .withIndex("by_installation", (q) => q.eq("installationId", source.installationId!))
    .unique();
  if (
    !installation ||
    installation.userId !== ownerId ||
    installationBlock(installation) ||
    source.fullName.split("/")[0].toLowerCase() !== installation.accountLogin.toLowerCase()
  )
    fail("RECONNECT_REQUIRED");
  const pinned = {
    repoKey: source.fullName.toLowerCase(),
    baseSha: source.lastSyncedRef,
    rootPath: source.rootPath || "",
    installationId: source.installationId,
    branch: source.defaultBranch,
    repoId: source.githubRepoId,
  };
  return { ownerId, pinned };
}

export const read = query({
  args: { ...access, key: v.string(), byTask: v.boolean(), includeFrame: v.boolean() },
  returns: v.object({ link, preference, state: v.optional(v.string()), frame: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const { projectId, key } = args;
    const prefs = await ctx.db
      .query("cloudPreferences")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .unique();
    const row = args.byTask
      ? await ctx.db
          .query("cloudSessions")
          .withIndex("by_project_and_task", (q) => q.eq("projectId", projectId).eq("taskId", key))
          .unique()
      : await ctx.db
          .query("cloudSessions")
          .withIndex("by_project_and_session", (q) => q.eq("projectId", projectId).eq("sessionId", key))
          .unique();
    if (row && row.ownerId !== ownerId) fail("FORBIDDEN");
    const artifact =
      row && args.includeFrame
        ? await ctx.db
            .query("cloudFrames")
            .withIndex("by_project_and_session", (q) =>
              q.eq("projectId", projectId).eq("sessionId", row.sessionId),
            )
            .unique()
        : null;
    return {
      link: pinned,
      preference: prefs?.ownerId === ownerId ? prefs.preference : ("visual" as const),
      ...(row ? { state: row.state } : {}),
      ...(artifact ? { frame: artifact.frame } : {}),
    };
  },
});

export const commit = mutation({
  args: {
    ...access,
    expected: v.number(),
    state: v.string(),
    frame: v.optional(v.union(v.null(), v.string())),
    preference: v.optional(preference),
    start: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const { projectId, expected, state } = args;
    const record = JSON.parse(state) as CloudRecord;
    const { sessionId, taskId, revision } = record.session;
    if (record.session.projectId !== projectId || !sameLink(record.link, pinned)) fail("LINK_CHANGED");
    if (
      new TextEncoder().encode(state).length > 750000 ||
      new TextEncoder().encode(args.frame ?? "").length > 950000
    )
      fail("SESSION_LIMIT");
    const prev = await ctx.db
      .query("cloudSessions")
      .withIndex("by_project_and_task", (q) => q.eq("projectId", projectId).eq("taskId", taskId))
      .unique();
    if (
      (prev?.revision ?? 0) !== expected ||
      revision !== expected + 1 ||
      (prev && (prev.ownerId !== ownerId || prev.sessionId !== sessionId))
    )
      fail("REVISION_CONFLICT");
    if (args.actingUserId) {
      // Only a user session can initiate execution or freeze a decision.
      const prior = prev ? (JSON.parse(prev.state) as CloudRecord) : null;
      if (
        args.start ||
        args.frame !== undefined ||
        args.preference ||
        JSON.stringify(record.session.approval) !== JSON.stringify(prior?.session.approval) ||
        JSON.stringify(record.memory) !== JSON.stringify(prior?.memory) ||
        JSON.stringify(record.session.draft) !== JSON.stringify(prior?.session.draft) ||
        record.session.consented !== (prior?.session.consented ?? false)
      )
        fail("FORBIDDEN");
    }
    if (args.start) {
      const hour = Math.floor(Date.now() / 3600000);
      const usage = await ctx.db
        .query("cloudUsage")
        .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
        .unique();
      const starts = (usage?.hour === hour ? usage.starts : 0) + 1;
      if (starts > 20) fail("START_LIMIT");
      if (usage) await ctx.db.patch(usage._id, { hour, starts });
      else await ctx.db.insert("cloudUsage", { ownerId, hour, starts });
    }
    if (args.preference) {
      const old = await ctx.db
        .query("cloudPreferences")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .unique();
      const values = { projectId, ownerId, preference: args.preference };
      if (old) await ctx.db.replace(old._id, values);
      else await ctx.db.insert("cloudPreferences", values);
    }
    if (args.frame !== undefined) {
      const old = await ctx.db
        .query("cloudFrames")
        .withIndex("by_project_and_session", (q) => q.eq("projectId", projectId).eq("sessionId", sessionId))
        .unique();
      if (old) await ctx.db.delete(old._id);
      if (args.frame) await ctx.db.insert("cloudFrames", { projectId, sessionId, frame: args.frame });
    }
    if (prev) await ctx.db.patch(prev._id, { revision, state, updatedAt: Date.now() });
    else
      await ctx.db.insert("cloudSessions", {
        projectId,
        ownerId,
        sessionId,
        taskId,
        revision,
        state,
        updatedAt: Date.now(),
      });
    return null;
  },
});

export const recent = query({
  args: access,
  returns: v.array(v.object({ sessionId: v.string(), revision: v.number(), intent: v.string() })),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const rows = await ctx.db
      .query("cloudSessions")
      .withIndex("by_project_and_updated", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .take(4);
    return rows.flatMap((row) => {
      const record = JSON.parse(row.state) as CloudRecord;
      return row.ownerId === ownerId && sameLink(record.link, pinned) && !record.session.dismissed
        ? [{ sessionId: row.sessionId, revision: row.revision, intent: record.session.intent }]
        : [];
    });
  },
});
