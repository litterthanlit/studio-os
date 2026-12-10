/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { isVerifiedAllowlistedAdmin } from "./authPolicy";

type AnyCtx = QueryCtx | MutationCtx;

export async function requireIdentity(ctx: AnyCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
  return identity;
}

export async function getUserByToken(
  db: any,
  tokenIdentifier: string
): Promise<Doc<"users"> | null> {
  return await db
    .query("users")
    .withIndex("by_token", (q: any) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
}

function isDisabledUser(user: Doc<"users"> | null): boolean {
  return Boolean(user && user.status === "disabled");
}

async function lookupSessionScope(ctx: AnyCtx, sessionId: Id<"authSessions">) {
  return await ctx.db
    .query("embedSessionScopes")
    .withIndex("by_session", (q: any) => q.eq("sessionId", sessionId))
    .unique();
}

/**
 * Returns the bound projectId if the current Convex Auth session is an embed
 * session, or `null` for unscoped sessions. Throws `"UNAUTHORIZED"` if an
 * embed session scope exists but has expired or belongs to another user.
 */
export async function getSessionProjectScope(ctx: AnyCtx): Promise<Id<"projects"> | null> {
  const sessionId = await getAuthSessionId(ctx);
  if (!sessionId) return null;

  const scope = await lookupSessionScope(ctx, sessionId);
  if (!scope) return null;

  const authUserId = await getAuthUserId(ctx);
  if (authUserId && scope.userId !== authUserId) {
    throw new ConvexError({ code: "UNAUTHORIZED" });
  }
  if (scope.expiresAt <= now()) {
    throw new ConvexError({ code: "UNAUTHORIZED" });
  }
  return scope.projectId;
}

export async function getCurrentUser(ctx: AnyCtx): Promise<Doc<"users"> | null> {
  const authUserId = await getAuthUserId(ctx);
  if (authUserId) {
    const sessionId = await getAuthSessionId(ctx);
    if (sessionId) {
      const scope = await lookupSessionScope(ctx, sessionId);
      if (scope && (scope.expiresAt <= now() || scope.userId !== authUserId)) {
        return null;
      }
    }
    const user = await ctx.db.get(authUserId);
    if (!user || isDisabledUser(user)) return null;
    return user;
  }

  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const user = await getUserByToken(ctx.db, identity.tokenIdentifier);
  if (!user || isDisabledUser(user)) return null;
  return user;
}

export async function requireUser(ctx: AnyCtx): Promise<Doc<"users">> {
  const user = await getCurrentUser(ctx);
  if (!user) {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
    throw new ConvexError({ code: "UNAUTHORIZED" });
  }
  return user;
}

/**
 * Requires an authenticated user whose current session is NOT project-scoped
 * (e.g. account-wide settings, agent tokens, OAuth grants, project deletion).
 */
export async function requireUnscopedUser(ctx: AnyCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (await getSessionProjectScope(ctx)) {
    throw new ConvexError({ code: "FORBIDDEN" });
  }
  return user;
}

export async function requireAdmin(ctx: AnyCtx): Promise<Doc<"users">> {
  const identity = await requireIdentity(ctx);
  if (await getSessionProjectScope(ctx)) {
    throw new ConvexError({ code: "ADMIN_REQUIRED" });
  }
  const user = await getCurrentUser(ctx);
  const identityEmail = identity.email?.toLowerCase();
  const identityAllowlisted = Boolean(identityEmail && adminEmails().has(identityEmail));
  const allowlisted = isVerifiedAllowlistedAdmin(user, adminEmails());

  if (!user) {
    if (identityAllowlisted) throw new ConvexError({ code: "ADMIN_USER_NOT_STORED" });
    throw new ConvexError({ code: "UNAUTHORIZED" });
  }

  const role = await ctx.db
    .query("roles")
    .withIndex("by_user_role", (q: any) => q.eq("userId", user._id).eq("role", "admin"))
    .unique();

  if (!allowlisted && !role) throw new ConvexError({ code: "ADMIN_REQUIRED" });
  return user;
}

export async function requireProjectOwner(
  ctx: AnyCtx,
  projectId: Id<"projects">
): Promise<{ user: Doc<"users">; project: Doc<"projects"> }> {
  const user = await requireUser(ctx);
  const scopedProjectId = await getSessionProjectScope(ctx);
  if (scopedProjectId && scopedProjectId !== projectId) {
    throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
  }
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
  if (project.ownerId !== user._id) throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
  return { user, project };
}

export async function canReadProject(
  ctx: AnyCtx,
  projectId: Id<"projects">
): Promise<{ user: Doc<"users">; project: Doc<"projects"> }> {
  const user = await requireUser(ctx);
  const scopedProjectId = await getSessionProjectScope(ctx);
  if (scopedProjectId && scopedProjectId !== projectId) {
    throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
  }
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
  if (project.ownerId === user._id) return { user, project };
  if (project.visibility === "shared" || project.visibility === "published") {
    return { user, project };
  }
  throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
}

export async function canWriteProject(
  ctx: AnyCtx,
  projectId: Id<"projects">
): Promise<{ user: Doc<"users">; project: Doc<"projects"> }> {
  return requireProjectOwner(ctx, projectId);
}

export async function isAdminUser(ctx: AnyCtx, user: Doc<"users"> | null): Promise<boolean> {
  if (!user || isDisabledUser(user)) return false;
  if (isVerifiedAllowlistedAdmin(user, adminEmails())) return true;
  const role = await ctx.db
    .query("roles")
    .withIndex("by_user_role", (q: any) => q.eq("userId", user._id).eq("role", "admin"))
    .unique();
  return Boolean(role);
}

const utf8Encoder = new TextEncoder();

export function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = utf8Encoder.encode(a);
  const bBytes = utf8Encoder.encode(b);
  if (aBytes.length === 0 || bBytes.length === 0) {
    return aBytes.length === bBytes.length;
  }
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < bBytes.length; i++) {
    diff |= aBytes[i % aBytes.length]! ^ bBytes[i]!;
  }
  return diff === 0;
}

export function assertServiceSecret(
  value: string,
  options?: { userlessAgent?: boolean }
): void {
  const expected = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!expected || typeof value !== "string" || !constantTimeEqual(value, expected)) {
    throw new ConvexError({ code: "FORBIDDEN" });
  }
  if (options?.userlessAgent === true && process.env.ALLOW_SERVICE_AGENT_ACCESS !== "true") {
    throw new ConvexError({ code: "FORBIDDEN" });
  }
}

export function adminEmails(): Set<string> {
  return new Set(
    (process.env.CONVEX_ADMIN_EMAILS ?? process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function now() {
  return Date.now();
}

export async function writeAuditLog(
  ctx: MutationCtx,
  input: {
    actorId?: Id<"users">;
    actorTokenIdentifier?: string;
    action: string;
    targetTable?: string;
    targetId?: string;
    metadata?: unknown;
    ipHash?: string;
    userAgent?: string;
  }
) {
  await ctx.db.insert("auditLogs", {
    ...input,
    createdAt: now(),
  });
}

export async function syncStudioUserRecord(
  ctx: MutationCtx,
  userId: Id<"users">,
  identity?: {
    tokenIdentifier?: string;
    subject?: string;
    email?: string | null;
    name?: string | null;
    pictureUrl?: string | null;
  } | null
) {
  const existing = await ctx.db.get(userId);
  if (!existing) return userId;
  const time = now();
  const email = (identity?.email ?? existing.email)?.toLowerCase();
  await ctx.db.patch(userId, {
    tokenIdentifier: identity?.tokenIdentifier ?? existing.tokenIdentifier ?? `convex|${userId}`,
    subject: identity?.subject ?? existing.subject ?? String(userId),
    email,
    name: identity?.name ?? existing.name,
    avatarUrl: identity?.pictureUrl ?? existing.avatarUrl ?? existing.image,
    onboardingComplete: existing.onboardingComplete ?? false,
    status: existing.status ?? "active",
    createdAt: existing.createdAt ?? time,
    updatedAt: time,
  });
  const fresh = await ctx.db.get(userId);
  if (isVerifiedAllowlistedAdmin(fresh, adminEmails())) {
    await ensureAllowlistedAdminRole(ctx, userId, email, time);
  }
  return userId;
}

export async function ensureAllowlistedAdminRole(
  ctx: MutationCtx,
  userId: Id<"users">,
  email: string | undefined,
  time: number
) {
  if (!email || !adminEmails().has(email)) return;
  const existingRole = await ctx.db
    .query("roles")
    .withIndex("by_user_role", (q: any) => q.eq("userId", userId).eq("role", "admin"))
    .unique();
  if (existingRole) {
    await ctx.db.patch(existingRole._id, { updatedAt: time });
    return;
  }
  await ctx.db.insert("roles", {
    userId,
    role: "admin",
    source: "allowlist",
    createdAt: time,
    updatedAt: time,
  });
}
