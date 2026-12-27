import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { assertServiceSecret } from "./authHelpers";

const access = { projectId: v.id("projects"), serviceSecret: v.string(), actingUserId: v.id("users") };
const selection = v.union(v.null(), v.object({ id: v.string(), label: v.string() }));
const MAX_STATE = 700_000;
const MAX_DESIGNS = 100;

function fail(code: string): never {
  throw new ConvexError({ code });
}

// The web server is the only caller. It has already checked the connection's token.
async function authorize(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; serviceSecret: string; actingUserId: Id<"users"> },
) {
  assertServiceSecret(args.serviceSecret);
  const [project, user] = await Promise.all([ctx.db.get(args.projectId), ctx.db.get(args.actingUserId)]);
  if (!project || project.status !== "active" || project.ownerId !== args.actingUserId || !user || user.status === "disabled")
    fail("FORBIDDEN");
}

const headOf = (ctx: QueryCtx, projectId: Id<"projects">, designId: string) =>
  ctx.db.query("editorDesigns").withIndex("by_project_and_design", (q) => q.eq("projectId", projectId).eq("designId", designId)).unique();
const stateOf = (ctx: QueryCtx, projectId: Id<"projects">, designId: string) =>
  ctx.db.query("editorDesignStates").withIndex("by_project_and_design", (q) => q.eq("projectId", projectId).eq("designId", designId)).unique();

/** The panel polls this, so it never touches the large row. */
export const head = query({
  args: { ...access, designId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const row = args.designId
      ? await headOf(ctx, args.projectId, args.designId)
      : await ctx.db.query("editorDesigns").withIndex("by_project_and_updated", (q) => q.eq("projectId", args.projectId)).order("desc").first();
    return row && { designId: row.designId, kind: row.kind, revision: row.revision, selection: row.selection };
  },
});

export const read = query({
  args: { ...access, designId: v.string() },
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const [row, body] = await Promise.all([headOf(ctx, args.projectId, args.designId), stateOf(ctx, args.projectId, args.designId)]);
    return row && body && { designId: row.designId, kind: row.kind, revision: row.revision, selection: row.selection, state: body.state };
  },
});

/** Saves only on top of the revision the caller read. Returns false when another save got there first. */
export const write = mutation({
  args: { ...access, designId: v.string(), kind: v.string(), expected: v.number(), revision: v.number(), state: v.string() },
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    if (args.state.length > MAX_STATE) fail("DESIGN_LIMIT");
    const { projectId, designId, kind, revision, state } = args;
    const row = await headOf(ctx, projectId, designId);
    if ((row?.revision ?? 0) !== args.expected) return false;
    if (!row) {
      const existing = await ctx.db.query("editorDesigns").withIndex("by_project_and_design", (q) => q.eq("projectId", projectId)).take(MAX_DESIGNS);
      if (existing.length >= MAX_DESIGNS) fail("DESIGN_LIMIT");
      await ctx.db.insert("editorDesigns", { projectId, designId, kind, revision, selection: null, updatedAt: Date.now() });
      await ctx.db.insert("editorDesignStates", { projectId, designId, state });
      return true;
    }
    const body = await stateOf(ctx, projectId, designId);
    if (!body) fail("DESIGN_MISSING");
    await ctx.db.patch(row._id, { revision, updatedAt: Date.now() });
    await ctx.db.patch(body._id, { state });
    return true;
  },
});

export const select = mutation({
  args: { ...access, designId: v.string(), selection },
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const row = await headOf(ctx, args.projectId, args.designId);
    if (row) await ctx.db.patch(row._id, { selection: args.selection });
  },
});
