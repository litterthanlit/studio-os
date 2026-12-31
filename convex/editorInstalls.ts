import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { authorizeCloud, cloudLink } from "./cloudSessions";
import { sameLink, type CloudLink } from "../lib/cloud/store";
import { deletionHeader, driveName, installLifetime, maxArchiveBytes } from "../lib/editor/cloud/install";

const access = { projectId: v.id("projects"), serviceSecret: v.string(), pin: cloudLink, drive: v.string() };
const ready = v.object({ runtime: v.string(), sha256: v.string(), bytes: v.number() });
const id = v.id("editorInstalls");
const hash = /^[a-f0-9]{64}$/;
const writerLimit = 5 * 60_000;

async function authorized(ctx: MutationCtx, args: {
  projectId: Id<"projects">; serviceSecret: string; pin: CloudLink; drive: string;
}) {
  const { ownerId, pinned } = await authorizeCloud(ctx, args);
  if (!sameLink(pinned, args.pin) || !driveName.test(args.drive)) throw new ConvexError({ code: "LINK_CHANGED" });
  const row = await ctx.db.query("editorInstalls").withIndex("by_project", q => q.eq("projectId", args.projectId)).unique();
  return { row, ownerId };
}

function cleanupUrl() {
  try {
    const url = new URL("/api/cloud/editor/expire", process.env.SITE_URL);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch { /* No configured callback. Don't allocate persistent storage. */ }
}

// The web server calls this after charging the owner for a build. Convex
// serializes concurrent reservations, including across server restarts.
export const reserve = mutation({
  args: { ...access, key: v.string() },
  returns: v.union(v.null(), v.object({ drive: v.string(), ready: v.optional(ready) })),
  handler: async (ctx, args) => {
    const { row, ownerId } = await authorized(ctx, args);
    const { projectId, key, drive } = args;
    if (!hash.test(key) || !cleanupUrl()) return null;
    if (row && row.ownerId === ownerId && row.key === key && row.expiresAt > Date.now()) {
      // Another writer may be installing. A second open can always install privately.
      return row.ready ? { drive: row.drive, ready: row.ready } : null;
    }
    if (row) await retireInstall(ctx, row);
    const expiresAt = Date.now() + writerLimit;
    const id = await ctx.db.insert("editorInstalls", { projectId, ownerId, drive, key, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.editorInstalls.expire, { id });
    return { drive };
  },
});

export const finish = mutation({
  args: { ...access, receipt: v.optional(ready) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { row, ownerId } = await authorized(ctx, args);
    const { drive, receipt } = args;
    // Neither a late writer nor a reader reporting damage can evict a replacement.
    if (!row || row.drive !== drive || row.ownerId !== ownerId) return null;
    if (!receipt || row.expiresAt <= Date.now() || !hash.test(receipt.sha256) || !hash.test(receipt.runtime) ||
        !Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0 || receipt.bytes > maxArchiveBytes) {
      await retireInstall(ctx, row);
    } else if (!row.ready) {
      const expiresAt = Date.now() + installLifetime;
      await ctx.db.patch(row._id, { ready: receipt, expiresAt });
      await ctx.scheduler.runAt(expiresAt, internal.editorInstalls.expire, { id: row._id });
    }
    return null;
  },
});

// Forget the project binding in the deleting transaction. Keep retrying the
// physical delete even if the site is down, a writer is mounted or an action
// crashes. A pending writer may still be creating its drive.
export async function retireInstall(ctx: MutationCtx, row: Doc<"editorInstalls">) {
  const delay = row.projectId && !row.ready ? Math.max(0, row.expiresAt - Date.now()) : 0;
  const expiresAt = Date.now() + delay + 15 * 60_000;
  await ctx.db.replace(row._id, { drive: row.drive, expiresAt });
  await ctx.scheduler.runAt(expiresAt, internal.editorInstalls.expire, { id: row._id });
  await ctx.scheduler.runAfter(delay, internal.editorInstalls.remove, { id: row._id, drive: row.drive });
}

export const expire = internalMutation({
  args: { id }, returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row && row.expiresAt <= Date.now()) await retireInstall(ctx, row);
    return null;
  },
});

export const removed = internalMutation({
  args: { id }, returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row && !row.projectId) await ctx.db.delete(id);
    return null;
  },
});

export const remove = internalAction({
  args: { id, drive: v.string() }, returns: v.null(),
  handler: async (ctx, { id, drive }): Promise<null> => {
    const url = cleanupUrl(), secret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
    if (!url || !secret || !driveName.test(drive)) return null;
    const authorization = await deletionHeader(drive, Date.now(), secret);
    const response = await fetch(url, { method: "POST", redirect: "error", headers: { authorization } });
    if (response.status === 204) await ctx.runMutation(internal.editorInstalls.removed, { id });
    return null;
  },
});
