import { ConvexError, v, type Infer, type ObjectType } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertServiceSecret, now } from "./authHelpers";
import { preparationIdentity, preparationResult } from "./componentPreparationSchema";
import { consumeBucket } from "./providerSecurity";

const LEASE_MS = 240_000;
const CACHE_MS = 3_600_000;
const MAX_OWNER_JOBS = 2;
const MAX_PAYLOAD_BYTES = 850_000;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Identity = ObjectType<typeof preparationIdentity>;
type ReadIdentity = Omit<Identity, "lease">;
type Result = Infer<typeof preparationResult>;
const phases = ["fetching", "discovering", "downloading", "building"];
const { lease: _leaseValidator, ...readPreparationIdentity } = preparationIdentity;
void _leaseValidator;

async function currentLink(
  ctx: QueryCtx | MutationCtx,
  serviceSecret: string,
  job: ReadIdentity & { lease?: string },
  requireLease = true,
) {
  // The Next.js server resolves the authenticated owner's link before calling
  // Convex. Clients cannot read a bundle or drive the state machine directly.
  assertServiceSecret(serviceSecret);
  if (await ctx.auth.getUserIdentity()) throw new ConvexError({ code: "FORBIDDEN" });
  if (!digest.test(job.key) || (requireLease && (!job.lease || !uuid.test(job.lease)))) {
    throw new ConvexError({ code: "INVALID_PREPARATION_ID" });
  }
  const project = await ctx.db.get(job.projectId);
  if (!project || project.status === "deleted" || project.ownerId !== job.ownerId) return false;
  const owner = await ctx.db.get(job.ownerId);
  if (!owner || owner.status === "disabled") return false;
  const linked = project.linkedRepo;
  if (
    linked?.source !== "github" ||
    linked.fullName !== job.repoKey ||
    (linked.rootPath ?? "") !== job.rootPath ||
    !/^[a-f0-9]{40}$/.test(job.baseSha) ||
    linked.lastSyncedRef !== job.baseSha ||
    linked.installationId !== job.installationId
  )
    return false;
  const { installationId } = linked;
  if (installationId === undefined) return true;
  // Disconnecting GitHub deletes the installation but may leave a project
  // link intact. Re-check the grant before serving even a cached preview.
  const grant = await ctx.db
    .query("githubInstallations")
    .withIndex("by_user_and_installation", (q) =>
      q.eq("userId", job.ownerId).eq("installationId", installationId),
    )
    .unique();
  return !!grant && grant.suspendedAt === undefined;
}

function lookup(ctx: QueryCtx | MutationCtx, job: ReadIdentity) {
  return ctx.db
    .query("componentPreparations")
    .withIndex("by_project_and_key", (q) => q.eq("projectId", job.projectId).eq("key", job.key))
    .unique();
}

function sameLink(row: Doc<"componentPreparations">, job: ReadIdentity) {
  return (
    row.ownerId === job.ownerId &&
    row.installationId === job.installationId &&
    row.repoKey === job.repoKey &&
    row.rootPath === job.rootPath &&
    row.baseSha === job.baseSha
  );
}

// Read-only status query: verifies the current link and returns existing preparation
// state without claiming a lease, writing rows, or consuming rate-limit budget.
export const status = query({
  args: {
    ...readPreparationIdentity,
    serviceSecret: v.string(),
  },
  returns: v.union(v.object({ status: v.literal("idle") }), preparationResult),
  handler: async (
    ctx,
    { serviceSecret, ...job },
  ): Promise<Result | { status: "idle" }> => {
    if (!(await currentLink(ctx, serviceSecret, job, false))) {
      return {
        status: "blocked",
        code: "PREPARATION_LINK_CHANGED",
        retryable: false,
      };
    }
    const time = now();
    const row = await lookup(ctx, job);
    if (!row || !sameLink(row, job) || row.expiresAt <= time) {
      return { status: "idle" };
    }
    if (row.result.status === "pending" && row.leaseUntil <= time) {
      return {
        status: "blocked",
        code: "PREPARATION_EXPIRED",
        retryable: true,
      };
    }
    return row.result;
  },
});

// Convex serializes conflicting index reads and writes. Only one caller can
// insert a row for a project and key. All others receive progress or a result.
export const claim = mutation({
  args: {
    ...preparationIdentity,
    serviceSecret: v.string(),
    retry: v.boolean(),
  },
  returns: v.union(v.object({ status: v.literal("claimed") }), preparationResult),
  handler: async (
    ctx,
    { serviceSecret, retry, ...job },
  ): Promise<Result | { status: "claimed" }> => {
    if (!(await currentLink(ctx, serviceSecret, job))) {
      return {
        status: "blocked",
        code: "PREPARATION_LINK_CHANGED",
        retryable: false,
      };
    }
    const time = now();
    const row = await lookup(ctx, job);
    if (row && sameLink(row, job) && row.expiresAt > time) {
      const result = row.result;
      if (result.status === "ready") return result;
      if (result.status === "pending") {
        if (row.leaseUntil > time) return result;
        if (!retry)
          return {
            status: "blocked",
            code: "PREPARATION_EXPIRED",
            retryable: true,
          };
      } else if (!result.retryable || !retry) {
        return result;
      }
    }
    if (row?.lease === job.lease) throw new ConvexError({ code: "LEASE_REUSE" });

    const active = await ctx.db
      .query("componentPreparations")
      .withIndex("by_owner_and_lease_until", (q) =>
        q.eq("ownerId", job.ownerId).gt("leaseUntil", time),
      )
      .take(MAX_OWNER_JOBS);
    if (active.length >= MAX_OWNER_JOBS) {
      return { status: "blocked", code: "PREPARATION_BUSY", retryable: true };
    }
    // Count only new sandbox starts, including retries, across browser and agent sessions.
    const budget = await consumeBucket(ctx, {
      namespace: "component-preparation",
      subjectKey: `component-preparation:${job.ownerId}`,
      limit: 20,
      windowMs: CACHE_MS,
      provider: "internal",
      route: "component-preparation",
      costCategory: "expensive",
    });
    if (!budget.allowed) {
      return { status: "blocked", code: "PREPARATION_LIMIT", retryable: true };
    }

    // Every attempt has its own row id. Its scheduled deletion cannot remove a
    // replacement attempt, even if a failed worker never runs its cleanup.
    if (row) await ctx.db.delete(row._id);
    const id = await ctx.db.insert("componentPreparations", {
      ...job,
      result: { status: "pending", phase: "fetching" },
      leaseUntil: time + LEASE_MS,
      expiresAt: time + CACHE_MS,
    });
    await ctx.scheduler.runAfter(CACHE_MS, internal.componentPreparations.expire, { id });
    return { status: "claimed" };
  },
});

export const update = mutation({
  args: {
    ...preparationIdentity,
    serviceSecret: v.string(),
    result: preparationResult,
  },
  returns: v.boolean(),
  handler: async (ctx, { serviceSecret, result, ...job }): Promise<boolean> => {
    if (!(await currentLink(ctx, serviceSecret, job))) return false;
    const row = await lookup(ctx, job);
    if (
      !row ||
      !sameLink(row, job) ||
      row.lease !== job.lease ||
      row.result.status !== "pending" ||
      row.leaseUntil <= now()
    )
      return false;
    if (result.status === "pending") {
      if (phases.indexOf(result.phase) < phases.indexOf(row.result.phase)) return false;
      await ctx.db.patch(row._id, { result });
      return true;
    }
    if (
      result.status === "ready" &&
      (!digest.test(result.lockSha256) ||
        result.payload.byteLength === 0 ||
        result.payload.byteLength > MAX_PAYLOAD_BYTES)
    ) {
      throw new ConvexError({ code: "INVALID_PREPARATION_PAYLOAD" });
    }
    if (result.status === "blocked" && !/^[A-Z][A-Z0-9_]{0,95}$/.test(result.code)) {
      throw new ConvexError({ code: "INVALID_PREPARATION_FAILURE" });
    }
    await ctx.db.patch(row._id, { result, leaseUntil: 0 });
    return true;
  },
});

export const expire = internalMutation({
  args: { id: v.id("componentPreparations") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row && row.expiresAt <= now()) await ctx.db.delete(id);
    return null;
  },
});
