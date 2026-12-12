import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import {
  getCurrentUser,
  getSessionProjectScope,
  isAdminUser,
  now,
  requireUnscopedUser,
  requireUser,
  writeAuditLog,
} from "./authHelpers";

const MAX_PUBLISHED_HTML_BYTES = 768 * 1024;
const PUBLISH_RATE_LIMIT_PER_HOUR = 20;
const PUBLISH_RATE_WINDOW_MS = 3_600_000;
const PUBLIC_ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const PUBLIC_ID_LENGTH = 16;

function generatePublicId(): string {
  const alphabetLen = PUBLIC_ID_ALPHABET.length;
  const maxUnbiased = 256 - (256 % alphabetLen);
  let out = "";
  const buf = new Uint8Array(32);
  while (out.length < PUBLIC_ID_LENGTH) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < PUBLIC_ID_LENGTH; i++) {
      const byte = buf[i]!;
      if (byte < maxUnbiased) {
        out += PUBLIC_ID_ALPHABET[byte % alphabetLen]!;
      }
    }
  }
  return out;
}

const shareSnapshot = v.array(
  v.object({
    id: v.string(),
    imageUrl: v.string(),
    board: v.string(),
    notes: v.optional(v.string()),
    tags: v.object({
      style: v.array(v.string()),
      colors: v.array(v.string()),
      contentType: v.array(v.string()),
      mood: v.array(v.string()),
      ai: v.array(v.string()),
    }),
    curationStatus: v.optional(v.union(v.string(), v.null())),
  })
);

export const publishExport = mutation({
  args: {
    publicId: v.optional(v.string()),
    html: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    if (!args.html.trim()) throw new Error("HTML_REQUIRED");
    if (new TextEncoder().encode(args.html).length > MAX_PUBLISHED_HTML_BYTES) {
      throw new Error("HTML_TOO_LARGE");
    }

    const time = now();
    const recentPublishes = await ctx.db
      .query("publishedExportMeta")
      .withIndex("by_owner", (q) =>
        q.eq("ownerId", user._id).gte("createdAt", time - PUBLISH_RATE_WINDOW_MS)
      )
      .take(PUBLISH_RATE_LIMIT_PER_HOUR);
    if (recentPublishes.length >= PUBLISH_RATE_LIMIT_PER_HOUR) {
      throw new Error("RATE_LIMITED");
    }

    // Ignore any caller-supplied publicId; always generate a fresh 16-char CSPRNG ID.
    let publicId = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generatePublicId();
      const conflict = await ctx.db
        .query("publishedExportMeta")
        .withIndex("by_public_id", (q) => q.eq("publicId", candidate))
        .unique();
      if (!conflict) {
        const legacyConflict = await ctx.db
          .query("publishedExports")
          .withIndex("by_public_id", (q) => q.eq("publicId", candidate))
          .unique();
        if (!legacyConflict) {
          publicId = candidate;
          break;
        }
      }
    }
    if (!publicId) throw new Error("PUBLIC_ID_CONFLICT");

    const id = await ctx.db.insert("publishedExports", {
      ownerId: user._id,
      publicId,
      html: args.html,
      isActive: true,
      hasMeta: true,
      createdAt: time,
      updatedAt: time,
    });
    await ctx.db.insert("publishedExportMeta", {
      ownerId: user._id,
      publicId,
      isActive: true,
      createdAt: time,
      updatedAt: time,
    });
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "publishedExports.create",
      targetTable: "publishedExports",
      targetId: id,
      metadata: { publicId },
    });
    return { id, publicId };
  },
});

export const unpublishExport = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    if (!/^[a-zA-Z0-9_-]{8,32}$/.test(args.publicId)) {
      throw new Error("EXPORT_NOT_FOUND");
    }
    const row = await ctx.db
      .query("publishedExports")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.publicId))
      .unique();
    if (!row) throw new Error("EXPORT_NOT_FOUND");
    const allowed = row.ownerId === user._id || (await isAdminUser(ctx, user));
    if (!allowed) throw new Error("FORBIDDEN");

    const time = now();
    await ctx.db.patch(row._id, { isActive: false, updatedAt: time });
    const metaRow = await ctx.db
      .query("publishedExportMeta")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.publicId))
      .unique();
    if (metaRow) {
      await ctx.db.patch(metaRow._id, { isActive: false, updatedAt: time });
    }
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "publishedExports.unpublish",
      targetTable: "publishedExports",
      targetId: row._id,
      metadata: { publicId: args.publicId },
    });
    return { ok: true as const };
  },
});

const DEFAULT_EXPORT_LIST_LIMIT = 20;
const MAX_EXPORT_LIST_LIMIT = 50;
// Bounded read cap for pre-migration legacy rows in publishedExports (no publishedExportMeta entry).
// 8 rows * 768 KiB max HTML = 6 MiB worst case, safely under Convex's 16 MiB read limit.
// Post-migration publishes set hasMeta: true so this index probe reads 0 rows.
const LEGACY_EXPORT_READ_CAP = 8;

type OwnerExportItem = {
  publicId: string;
  createdAt: number;
  updatedAt: number;
};

type OwnerExportCursor = {
  createdAt: number;
  publicId: string;
};

function compareExportDesc(a: Pick<OwnerExportItem, "createdAt" | "publicId">, b: Pick<OwnerExportItem, "createdAt" | "publicId">): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.publicId === b.publicId) return 0;
  return a.publicId < b.publicId ? 1 : -1;
}

export const listOwnerExports = query({
  args: {
    limit: v.optional(v.number()),
    beforeCreatedAt: v.optional(v.number()),
    beforePublicId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) {
      return { items: [] as OwnerExportItem[], hasMore: false, nextCursor: null as OwnerExportCursor | null };
    }
    if (await getSessionProjectScope(ctx)) {
      throw new Error("FORBIDDEN");
    }
    const limit = Math.max(
      1,
      Math.min(MAX_EXPORT_LIST_LIMIT, Math.floor(args.limit ?? DEFAULT_EXPORT_LIST_LIMIT))
    );
    const metaTake = limit + 1;
    const legacyPageCap = Math.min(limit, LEGACY_EXPORT_READ_CAP - 1);
    const legacyTake = legacyPageCap + 1;

    // 1. Primary metadata index (lightweight rows, zero HTML bodies).
    let metaRows: OwnerExportItem[];
    if (args.beforeCreatedAt !== undefined && args.beforePublicId !== undefined) {
      const sameTs = await ctx.db
        .query("publishedExportMeta")
        .withIndex("by_owner_active_created_id", (q) =>
          q
            .eq("ownerId", user._id)
            .eq("isActive", true)
            .eq("createdAt", args.beforeCreatedAt!)
            .lt("publicId", args.beforePublicId!)
        )
        .order("desc")
        .take(metaTake);
      const remaining = metaTake - sameTs.length;
      const older =
        remaining > 0
          ? await ctx.db
              .query("publishedExportMeta")
              .withIndex("by_owner_active_created_id", (q) =>
                q
                  .eq("ownerId", user._id)
                  .eq("isActive", true)
                  .lt("createdAt", args.beforeCreatedAt!)
              )
              .order("desc")
              .take(remaining)
          : [];
      metaRows = [...sameTs, ...older].map((row) => ({
        publicId: row.publicId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    } else {
      const rows = await ctx.db
        .query("publishedExportMeta")
        .withIndex("by_owner_active_created_id", (q) => {
          const active = q.eq("ownerId", user._id).eq("isActive", true);
          return args.beforeCreatedAt !== undefined
            ? active.lt("createdAt", args.beforeCreatedAt)
            : active;
        })
        .order("desc")
        .take(metaTake);
      metaRows = rows.map((row) => ({
        publicId: row.publicId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    }

    // 2. Bounded legacy fallback for pre-migration active exports (hasMeta === undefined).
    let legacyRows: OwnerExportItem[];
    if (args.beforeCreatedAt !== undefined && args.beforePublicId !== undefined) {
      const sameTs = await ctx.db
        .query("publishedExports")
        .withIndex("by_owner_active_meta_created_id", (q) =>
          q
            .eq("ownerId", user._id)
            .eq("isActive", true)
            .eq("hasMeta", undefined)
            .eq("createdAt", args.beforeCreatedAt!)
            .lt("publicId", args.beforePublicId!)
        )
        .order("desc")
        .take(legacyTake);
      const remaining = legacyTake - sameTs.length;
      const older =
        remaining > 0
          ? await ctx.db
              .query("publishedExports")
              .withIndex("by_owner_active_meta_created_id", (q) =>
                q
                  .eq("ownerId", user._id)
                  .eq("isActive", true)
                  .eq("hasMeta", undefined)
                  .lt("createdAt", args.beforeCreatedAt!)
              )
              .order("desc")
              .take(remaining)
          : [];
      legacyRows = [...sameTs, ...older].map((row) => ({
        publicId: row.publicId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    } else {
      const rows = await ctx.db
        .query("publishedExports")
        .withIndex("by_owner_active_meta_created_id", (q) => {
          const active = q.eq("ownerId", user._id).eq("isActive", true).eq("hasMeta", undefined);
          return args.beforeCreatedAt !== undefined
            ? active.lt("createdAt", args.beforeCreatedAt)
            : active;
        })
        .order("desc")
        .take(legacyTake);
      legacyRows = rows.map((row) => ({
        publicId: row.publicId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    }

    legacyRows.sort(compareExportDesc);
    const legacyHasMore = legacyRows.length > legacyPageCap;
    const legacyBoundary = legacyHasMore ? legacyRows[legacyPageCap]! : null;

    // Merge and deduplicate by publicId in deterministic (createdAt desc, publicId desc) order.
    const byPublicId = new Map<string, OwnerExportItem>();
    for (const row of metaRows) byPublicId.set(row.publicId, row);
    for (const row of legacyRows) {
      if (!byPublicId.has(row.publicId)) byPublicId.set(row.publicId, row);
    }
    let merged = [...byPublicId.values()].sort(compareExportDesc);
    if (legacyBoundary) {
      // Never advance past the unread legacy lookahead boundary so older legacy rows are never skipped.
      merged = merged.filter((row) => compareExportDesc(row, legacyBoundary) < 0);
    }

    const hasMore = merged.length > limit || legacyHasMore;
    const page = merged.length > limit ? merged.slice(0, limit) : merged;
    const last = page[page.length - 1];
    return {
      items: page,
      hasMore,
      nextCursor: hasMore && last ? { createdAt: last.createdAt, publicId: last.publicId } : null,
    };
  },
});

export const getPublishedExport = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    if (!/^[a-zA-Z0-9_-]{8,32}$/.test(args.publicId)) return null;
    const row = await ctx.db
      .query("publishedExports")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.publicId))
      .unique();
    if (!row?.isActive) return null;
    return { html: row.html, createdAt: row.createdAt };
  },
});

export const createShareLink = mutation({
  args: {
    shareId: v.string(),
    projectName: v.optional(v.string()),
    snapshot: shareSnapshot,
    projectId: v.optional(v.id("projects")),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const scopedProjectId = await getSessionProjectScope(ctx);
    if (scopedProjectId && args.projectId !== scopedProjectId) {
      throw new Error("PROJECT_FORBIDDEN");
    }
    if (!/^[a-zA-Z0-9_-]{8,32}$/.test(args.shareId)) throw new Error("INVALID_SHARE_ID");
    if (args.snapshot.length > 250) throw new Error("TOO_MANY_REFERENCES");

    if (args.projectId) {
      const project = await ctx.db.get(args.projectId);
      if (!project || project.ownerId !== user._id) throw new Error("PROJECT_FORBIDDEN");
    }

    const time = now();
    const existing = await ctx.db
      .query("shareLinks")
      .withIndex("by_share_id", (q) => q.eq("shareId", args.shareId))
      .unique();
    if (existing) throw new Error("SHARE_ID_CONFLICT");

    const id = await ctx.db.insert("shareLinks", {
      ownerId: user._id,
      projectId: args.projectId,
      shareId: args.shareId,
      projectName: args.projectName?.trim() || "Studio Moodboard",
      snapshot: args.snapshot,
      isActive: true,
      createdAt: time,
      updatedAt: time,
    });
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "shareLinks.create",
      targetTable: "shareLinks",
      targetId: id,
      metadata: { shareId: args.shareId },
    });
    return { id, shareId: args.shareId };
  },
});

export const getShareLink = query({
  args: { shareId: v.string() },
  handler: async (ctx, args) => {
    if (!/^[a-zA-Z0-9_-]{8,32}$/.test(args.shareId)) return null;
    const row = await ctx.db
      .query("shareLinks")
      .withIndex("by_share_id", (q) => q.eq("shareId", args.shareId))
      .unique();
    if (!row?.isActive) return null;
    if (row.expiresAt && row.expiresAt <= now()) return null;
    return {
      share_id: row.shareId,
      project_name: row.projectName,
      snapshot: row.snapshot,
      created_at: new Date(row.createdAt).toISOString(),
    };
  },
});

export const revokeShareLink = mutation({
  args: { shareId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUnscopedUser(ctx);
    const row = await ctx.db
      .query("shareLinks")
      .withIndex("by_share_id", (q) => q.eq("shareId", args.shareId))
      .unique();
    if (!row || row.ownerId !== user._id) throw new Error("SHARE_NOT_FOUND");
    await ctx.db.patch(row._id, { isActive: false, updatedAt: now() });
    await writeAuditLog(ctx, {
      actorId: user._id,
      action: "shareLinks.revoke",
      targetTable: "shareLinks",
      targetId: row._id,
      metadata: { shareId: args.shareId },
    });
    return { ok: true };
  },
});
