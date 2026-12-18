/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import {
  assertServiceSecret,
  getSessionProjectScope,
  now,
  requireProjectOwner,
  requireUnscopedUser,
} from "./authHelpers";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import { sha256Hex } from "../lib/verify/approval";
import type {
  BindingInventory,
  BindingScalarValue,
  ComponentAlternative,
  ComponentAnnotationPin,
  ComponentApprovalManifest,
  ComponentJobState,
  ComponentVerificationStatus,
  EditScopeKind,
  MotionEvidence,
} from "../lib/components/live-component-types";
import { validateBindingValues } from "../lib/components/live-component-controls";

const stackValidator = v.union(
  v.literal("react-storybook"),
  v.literal("react-vite"),
  v.literal("react-next"),
  v.literal("react-generic"),
  v.literal("unsupported")
);

const adapterStatusValidator = v.union(
  v.literal("indexed"),
  v.literal("live_preview"),
  v.literal("needs_setup"),
  v.literal("source_confirmed"),
  v.literal("unsupported")
);

const scopeValidator = v.union(
  v.literal("this-use"),
  v.literal("this-context"),
  v.literal("shared-token"),
  v.literal("all-uses")
);

const executorValidator = v.union(
  v.literal("studio-cloud"),
  v.literal("codex-cloud"),
  v.literal("claude-cloud"),
  v.literal("local-agent")
);

const LEASE_TTL_MS = 15 * 60 * 1000;

const TERMINAL_JOB_STATES = new Set<ComponentJobState>([
  "ready_for_review",
  "needs_attention",
  "cancelled",
  "failed",
]);

function fail(code: string, message?: string): never {
  throw new ConvexError(message ? { code, message } : { code });
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
}

function allowedTargetFilesForScope(
  inventory: BindingInventory,
  scope: EditScopeKind,
): Set<string> {
  const allowed = new Set<string>();
  if (inventory && Array.isArray(inventory.bindings)) {
    for (let i = 0; i < inventory.bindings.length; i += 1) {
      const b = inventory.bindings[i];
      if (!b || !Array.isArray(b.scopes)) continue;
      for (let j = 0; j < b.scopes.length; j += 1) {
        const s = b.scopes[j];
        if (s && s.scope === scope && typeof s.targetFile === "string" && s.targetFile.trim()) {
          allowed.add(normalizePath(s.targetFile));
        }
      }
    }
  }
  return allowed;
}

type AccessArgs = {
  projectId: Id<"projects">;
  serviceSecret?: string;
  actingUserId?: Id<"users">;
};

async function requireUnscopedProjectOwner(ctx: QueryCtx, projectId: Id<"projects">) {
  const user = await requireUnscopedUser(ctx);
  const project = await ctx.db.get(projectId);
  if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
  if (project.ownerId !== user._id) fail("PROJECT_FORBIDDEN");
  return { user, project };
}

async function authorizeDecisionAccess(ctx: QueryCtx, args: AccessArgs) {
  if (args.serviceSecret === undefined) {
    if (args.actingUserId !== undefined) fail("FORBIDDEN");
    const { user, project } = await requireProjectOwner(ctx, args.projectId);
    return { ownerId: user._id, project, isAgent: false };
  }
  assertServiceSecret(args.serviceSecret, { userlessAgent: args.actingUserId === undefined });
  if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");
  const project = await ctx.db.get(args.projectId);
  if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
  if (args.actingUserId !== undefined && project.ownerId !== args.actingUserId) {
    fail("PROJECT_FORBIDDEN");
  }
  return { ownerId: project.ownerId, project, isAgent: true };
}

function defaultValuesFromInventory(inventory: BindingInventory): Record<string, BindingScalarValue> {
  const out: Record<string, BindingScalarValue> = {};
  if (!inventory || !Array.isArray(inventory.bindings)) return out;
  for (let i = 0; i < inventory.bindings.length; i += 1) {
    const b = inventory.bindings[i];
    if (b && typeof b.id === "string") {
      out[b.id] = b.effectiveValue;
    }
  }
  return out;
}

function computeVerificationStatus(
  motionEvidence: unknown,
  verifiedBy?: string,
): ComponentVerificationStatus {
  if (!Array.isArray(motionEvidence) || motionEvidence.length === 0) {
    return "unverified";
  }
  let sawMeasurement = false;
  for (let i = 0; i < motionEvidence.length; i += 1) {
    const entry = motionEvidence[i] as MotionEvidence | undefined;
    if (!entry || !Array.isArray(entry.measurements)) continue;
    for (let j = 0; j < entry.measurements.length; j += 1) {
      sawMeasurement = true;
      if (entry.measurements[j]?.passed !== true) {
        return "failed";
      }
    }
  }
  if (!sawMeasurement) return "unverified";
  return verifiedBy && verifiedBy.trim().length > 0 ? "verified" : "unverified";
}

function summarizeDecision(row: Doc<"componentDecisions">, jobs: Doc<"componentJobs">[]) {
  return {
    decisionId: row._id,
    projectId: row.projectId,
    componentId: row.componentId,
    exampleId: row.exampleId,
    repoKey: row.repoKey,
    baseSha: row.baseSha,
    packageRoot: row.packageRoot,
    modulePath: row.modulePath,
    exportName: row.exportName,
    stack: row.stack,
    adapterStatus: row.adapterStatus,
    inventoryHash: row.inventoryHash,
    inventory: row.inventory as BindingInventory,
    revision: row.revision,
    workingScope: row.workingScope as EditScopeKind,
    workingValues: (row.workingValues ?? {}) as Record<string, BindingScalarValue>,
    activeAlternativeId: row.activeAlternativeId,
    alternatives: (Array.isArray(row.alternatives) ? row.alternatives : []) as ComponentAlternative[],
    annotations: (Array.isArray(row.annotations) ? row.annotations : []) as ComponentAnnotationPin[],
    lastIntent: row.lastIntent,
    lastSuggested: row.lastSuggested,
    currentApprovalId: row.currentApprovalId,
    currentApprovalHash: row.currentApprovalHash,
    currentApprovalManifest: row.currentApprovalManifest as ComponentApprovalManifest | undefined,
    approvalHistory: Array.isArray(row.approvalHistory) ? row.approvalHistory : [],
    lastOpenedHost: row.lastOpenedHost,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    jobs: jobs.map((job) => ({
      jobId: job._id,
      decisionId: job.decisionId,
      approvalId: job.approvalId,
      approvalHash: job.approvalHash,
      baseSha: job.baseSha,
      observedSha: job.observedSha,
      executor: job.executor,
      idempotencyKey: job.idempotencyKey,
      state: job.state,
      verificationStatus: (job.verificationStatus ?? "unverified") as ComponentVerificationStatus,
      verifiedBy: job.verifiedBy,
      leaseGeneration: job.leaseGeneration,
      workerId: job.workerId,
      revokedAt: job.revokedAt,
      revokeReason: job.revokeReason,
      driftDetected: job.driftDetected,
      patchDiff: job.patchDiff,
      patchDigest: job.patchDigest,
      targetFiles: job.targetFiles,
      prUrl: job.prUrl,
      previewUrl: job.previewUrl,
      motionEvidence: job.motionEvidence,
      checkSummary: job.checkSummary,
      checkpoints: Array.isArray(job.checkpoints) ? job.checkpoints : [],
      authorizedAt: job.authorizedAt,
      completedAt: job.completedAt,
      updatedAt: job.updatedAt,
    })),
  };
}

/**
 * Opens an existing durable decision by ID or `(projectId, componentId, exampleId)`,
 * or creates one initialized with the verified BindingInventory.
 * Defaults adapterStatus honestly to `"source_confirmed"` (never claims `"live_preview"`
 * unless a real isolated preview mount succeeded).
 */
export const openOrResumeDecision = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.optional(v.id("componentDecisions")),
    componentId: v.optional(v.string()),
    exampleId: v.optional(v.string()),
    repoKey: v.optional(v.string()),
    baseSha: v.optional(v.string()),
    packageRoot: v.optional(v.string()),
    modulePath: v.optional(v.string()),
    exportName: v.optional(v.string()),
    stack: v.optional(stackValidator),
    adapterStatus: v.optional(adapterStatusValidator),
    inventoryHash: v.optional(v.string()),
    inventory: v.optional(v.any()),
    intent: v.optional(v.string()),
    suggested: v.optional(v.any()),
    host: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const { ownerId } = await authorizeDecisionAccess(ctx, {
      projectId: args.projectId,
      serviceSecret: args.serviceSecret,
      actingUserId: args.actingUserId,
    });
    const time = now();

    let existing: Doc<"componentDecisions"> | null = null;
    if (args.decisionId) {
      const byId = await ctx.db.get(args.decisionId);
      if (!byId || byId.projectId !== args.projectId) {
        fail("DECISION_NOT_FOUND");
      }
      existing = byId;
    } else if (args.componentId && args.exampleId) {
      const matches = await ctx.db
        .query("componentDecisions")
        .withIndex("by_project_component_example", (q) =>
          q
            .eq("projectId", args.projectId)
            .eq("componentId", args.componentId!)
            .eq("exampleId", args.exampleId!)
        )
        .collect();
      if (matches.length > 0) {
        existing = matches[0]!;
      }
    }

    if (existing) {
      const patch: Record<string, unknown> = {
        updatedAt: time,
      };
      if (args.host) patch.lastOpenedHost = args.host;
      if (args.intent) patch.lastIntent = args.intent;
      if (args.suggested !== undefined) patch.lastSuggested = args.suggested;
      if (args.adapterStatus) patch.adapterStatus = args.adapterStatus;
      await ctx.db.patch(existing._id, patch as any);
      const updated = (await ctx.db.get(existing._id))!;
      const jobs = await ctx.db
        .query("componentJobs")
        .withIndex("by_decision", (q) => q.eq("decisionId", updated._id))
        .order("desc")
        .collect();
      return summarizeDecision(updated, jobs);
    }

    if (
      !args.componentId ||
      !args.exampleId ||
      !args.repoKey ||
      !args.baseSha ||
      !args.modulePath ||
      !args.exportName ||
      !args.inventoryHash ||
      !args.inventory
    ) {
      fail("INVALID_DECISION_INPUT", "Missing required component metadata to create decision");
    }

    const inventory = args.inventory as BindingInventory;
    const defaults = defaultValuesFromInventory(inventory);
    const initialAlt: ComponentAlternative = {
      id: "original",
      label: "Original",
      inventoryHash: args.inventoryHash,
      values: defaults,
      scope: "this-use",
      annotations: [],
      createdAt: time,
    };

    const id = await ctx.db.insert("componentDecisions", {
      projectId: args.projectId,
      ownerId,
      componentId: args.componentId,
      exampleId: args.exampleId,
      repoKey: args.repoKey,
      baseSha: args.baseSha,
      packageRoot: args.packageRoot ?? ".",
      modulePath: args.modulePath,
      exportName: args.exportName,
      stack: args.stack ?? "react-vite",
      adapterStatus: args.adapterStatus ?? "source_confirmed",
      inventoryHash: args.inventoryHash,
      inventory,
      revision: 0,
      workingScope: "this-use",
      workingValues: defaults,
      activeAlternativeId: "original",
      alternatives: [initialAlt],
      annotations: [],
      lastIntent: args.intent,
      lastSuggested: args.suggested,
      lastOpenedHost: args.host,
      createdAt: time,
      updatedAt: time,
    });

    const created = (await ctx.db.get(id))!;
    return summarizeDecision(created, []);
  },
});

export const getDecision = query({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    await authorizeDecisionAccess(ctx, {
      projectId: args.projectId,
      serviceSecret: args.serviceSecret,
      actingUserId: args.actingUserId,
    });
    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");
    const jobs = await ctx.db
      .query("componentJobs")
      .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
      .order("desc")
      .collect();
    return summarizeDecision(row, jobs);
  },
});

export const listDecisions = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    await authorizeDecisionAccess(ctx, {
      projectId: args.projectId,
      serviceSecret: args.serviceSecret,
      actingUserId: args.actingUserId,
    });
    const rows = await ctx.db
      .query("componentDecisions")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .take(50);
    const out = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      const jobs = await ctx.db
        .query("componentJobs")
        .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
        .order("desc")
        .take(5);
      out.push(summarizeDecision(row, jobs));
    }
    return out;
  },
});

/**
 * Service query for cloud workers to discover queued jobs ready to claim.
 */
export const listQueuedJobs = query({
  args: {
    projectId: v.id("projects"),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");
    const rows = await ctx.db
      .query("componentJobs")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .take(50);
    const time = now();
    return rows
      .filter(
        (j) =>
          j.revokedAt == null &&
          (j.state === "queued" || (j.state === "claimed" && (j.leaseExpiresAt ?? 0) < time)),
      )
      .map((j) => ({
        jobId: j._id,
        decisionId: j.decisionId,
        approvalId: j.approvalId,
        approvalHash: j.approvalHash,
        baseSha: j.baseSha,
        executor: j.executor,
        state: j.state,
        leaseGeneration: j.leaseGeneration,
      }));
  },
});

/**
 * Saves a working experiment, forks a named alternative (e.g. "B"), or adds an annotation pin.
 * When saving an unnamed working edit (no alternativeId/alternativeLabel), clears
 * `activeAlternativeId` so approval always freezes the exact latest working state instead of
 * an older named alternative. NEVER approves a target and NEVER enqueues an implementation job.
 */
export const saveExperiment = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    expectedRevision: v.number(),
    inventoryHash: v.string(),
    values: v.any(),
    scope: scopeValidator,
    alternativeId: v.optional(v.string()),
    alternativeLabel: v.optional(v.string()),
    annotation: v.optional(
      v.object({
        text: v.string(),
        state: v.optional(v.string()),
      })
    ),
    requestId: v.optional(v.string()),
    host: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    await authorizeDecisionAccess(ctx, {
      projectId: args.projectId,
      serviceSecret: args.serviceSecret,
      actingUserId: args.actingUserId,
    });
    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");

    if (args.requestId && row.lastRequestId === args.requestId) {
      const jobs = await ctx.db
        .query("componentJobs")
        .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
        .order("desc")
        .collect();
      return summarizeDecision(row, jobs);
    }

    if (row.revision !== args.expectedRevision) {
      fail("DECISION_REVISION_CONFLICT");
    }
    if (row.inventoryHash !== args.inventoryHash) {
      fail("INVENTORY_HASH_MISMATCH");
    }

    const rawValues =
      args.values && typeof args.values === "object" && !Array.isArray(args.values)
        ? (args.values as Record<string, BindingScalarValue>)
        : {};
    const validation = validateBindingValues(row.inventory as BindingInventory, rawValues);
    if (!validation.ok) {
      fail("INVALID_BINDING_VALUES", validation.errors.join("; "));
    }

    const time = now();
    const mergedValues: Record<string, BindingScalarValue> = {
      ...((row.workingValues ?? {}) as Record<string, BindingScalarValue>),
      ...validation.sanitized,
    };

    const existingAnnotations = Array.isArray(row.annotations)
      ? (row.annotations as ComponentAnnotationPin[])
      : [];
    const nextAnnotations = args.annotation
      ? [
          ...existingAnnotations,
          {
            id: `pin-${existingAnnotations.length + 1}-${time}`,
            text: args.annotation.text.slice(0, 1000),
            state: args.annotation.state,
            createdAt: time,
          },
        ]
      : existingAnnotations;

    const existingAlts = Array.isArray(row.alternatives)
      ? (row.alternatives as ComponentAlternative[])
      : [];
    const nextAlts = existingAlts.slice();
    let activeAltId: string | undefined = undefined;

    if (args.alternativeId || args.alternativeLabel) {
      const altId = args.alternativeId || `alt-${existingAlts.length + 1}`;
      const altLabel = args.alternativeLabel || altId;
      const idx = nextAlts.findIndex((a) => a.id === altId);
      const updatedAlt: ComponentAlternative = {
        id: altId,
        label: altLabel,
        parentId: row.activeAlternativeId ?? "working",
        inventoryHash: row.inventoryHash,
        values: mergedValues,
        scope: args.scope,
        annotations: nextAnnotations,
        createdAt: idx >= 0 ? nextAlts[idx]!.createdAt : time,
      };
      if (idx >= 0) {
        nextAlts[idx] = updatedAlt;
      } else {
        nextAlts.push(updatedAlt);
      }
      activeAltId = altId;
    }

    await ctx.db.patch(row._id, {
      revision: row.revision + 1,
      workingScope: args.scope,
      workingValues: mergedValues,
      activeAlternativeId: activeAltId,
      alternatives: nextAlts,
      annotations: nextAnnotations,
      lastRequestId: args.requestId,
      ...(args.host ? { lastOpenedHost: args.host } : {}),
      updatedAt: time,
    });

    const updated = (await ctx.db.get(row._id))!;
    const jobs = await ctx.db
      .query("componentJobs")
      .withIndex("by_decision", (q) => q.eq("decisionId", updated._id))
      .order("desc")
      .collect();
    return summarizeDecision(updated, jobs);
  },
});

/**
 * Owner-only action: freezes an immutable ComponentApprovalManifest and computes
 * its SHA-256 approvalHash.
 * - If `alternativeId` is explicitly passed, requires that exact saved alternative (throws
 *   `ALTERNATIVE_NOT_FOUND` if absent — never silently falls back).
 * - If `alternativeId` is omitted, ALWAYS freezes the latest `workingValues` and `workingScope`
 *   at `expectedRevision` (never silently reverting to an older alternative like "original").
 * - Validates `targetFiles` against the verified BindingInventory's allowed target files for
 *   the frozen scope.
 */
export const approveDecision = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    expectedRevision: v.number(),
    inventoryHash: v.string(),
    alternativeId: v.optional(v.string()),
    callSiteMatcher: v.optional(v.string()),
    targetFiles: v.array(v.string()),
    motionContract: v.optional(
      v.object({
        reducedMotionIntact: v.boolean(),
        disabledIntact: v.boolean(),
        loadingIntact: v.boolean(),
        protectedConsumers: v.array(v.string()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUnscopedProjectOwner(ctx, args.projectId);
    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");
    if (row.revision !== args.expectedRevision) fail("DECISION_REVISION_CONFLICT");
    if (row.inventoryHash !== args.inventoryHash) fail("INVENTORY_HASH_MISMATCH");

    const inventory = row.inventory as BindingInventory;
    const alts = Array.isArray(row.alternatives) ? (row.alternatives as ComponentAlternative[]) : [];

    let frozenValues: Record<string, BindingScalarValue>;
    let frozenScope: EditScopeKind;
    let altId: string;

    if (args.alternativeId !== undefined) {
      const explicitAlt = alts.find((a) => a.id === args.alternativeId);
      if (!explicitAlt) {
        fail("ALTERNATIVE_NOT_FOUND", `Alternative "${args.alternativeId}" does not exist on this decision`);
      }
      frozenValues = explicitAlt.values;
      frozenScope = explicitAlt.scope;
      altId = explicitAlt.id;
    } else {
      // Freeze the exact visible working revision (latest workingValues + workingScope).
      frozenValues = (row.workingValues ?? {}) as Record<string, BindingScalarValue>;
      frozenScope = row.workingScope as EditScopeKind;
      altId = row.activeAlternativeId ?? "working";
    }

    const normalizedTargets = args.targetFiles.map(normalizePath).filter((p) => p.length > 0);
    if (normalizedTargets.length === 0) {
      fail("INVALID_TARGET_FILES", "Approval requires at least one verified target file.");
    }
    const allowedTargets = allowedTargetFilesForScope(inventory, frozenScope);
    if (allowedTargets.size > 0) {
      for (let i = 0; i < normalizedTargets.length; i += 1) {
        const tf = normalizedTargets[i]!;
        if (!allowedTargets.has(tf)) {
          fail(
            "UNAPPROVED_TARGET_FILES",
            `Target file "${tf}" is not valid for scope "${frozenScope}" on this component inventory.`,
          );
        }
      }
    }

    const time = now();
    const history = Array.isArray(row.approvalHistory)
      ? (row.approvalHistory as Array<Record<string, unknown>>).map((entry) =>
          entry.supersededAt == null ? { ...entry, supersededAt: time } : entry
        )
      : [];

    const approvalId = `comp-appr-${history.length + 1}-${time}`;
    const manifest: ComponentApprovalManifest = {
      version: 1,
      decisionId: String(row._id),
      projectId: String(row.projectId),
      componentId: row.componentId,
      exampleId: row.exampleId,
      baseSha: row.baseSha,
      inventoryHash: row.inventoryHash,
      revision: row.revision,
      alternativeId: altId,
      scope: frozenScope,
      ...(inventory?.context ? { context: inventory.context } : {}),
      ...(args.callSiteMatcher ? { callSiteMatcher: args.callSiteMatcher } : {}),
      values: frozenValues,
      targetFiles: normalizedTargets,
      ...(args.motionContract ? { motionContract: args.motionContract } : {}),
      approvedBy: String(user._id),
      approvedAt: time,
    };
    const approvalHash = await sha256Hex(stableSerialize({ ...manifest, approvalId }));

    history.push({
      approvalId,
      approvalHash,
      approvedAt: time,
      approvedBy: String(user._id),
      revision: row.revision,
      scope: frozenScope,
    });

    await ctx.db.patch(row._id, {
      currentApprovalId: approvalId,
      currentApprovalHash: approvalHash,
      currentApprovalManifest: manifest,
      approvalHistory: history,
      updatedAt: time,
    });

    return {
      decisionId: row._id,
      approvalId,
      approvalHash,
      manifest,
    };
  },
});

/**
 * Separate owner-only action after approval: authorizes a revocable cloud
 * implementation job pinned to the exact current approvalId, approvalHash, and baseSha.
 * Deduplicates retries on (projectId, idempotencyKey).
 */
export const authorizeImplementationJob = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    approvalId: v.string(),
    approvalHash: v.string(),
    executor: executorValidator,
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUnscopedProjectOwner(ctx, args.projectId);
    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");
    if (!row.currentApprovalId || !row.currentApprovalHash) {
      fail("APPROVAL_REQUIRED");
    }
    if (
      row.currentApprovalId !== args.approvalId ||
      row.currentApprovalHash !== args.approvalHash
    ) {
      fail("STALE_APPROVAL");
    }

    const existing = await ctx.db
      .query("componentJobs")
      .withIndex("by_project_idempotency", (q) =>
        q.eq("projectId", args.projectId).eq("idempotencyKey", args.idempotencyKey)
      )
      .first();

    if (existing) {
      if (
        existing.decisionId !== row._id ||
        existing.approvalHash !== args.approvalHash
      ) {
        fail("IDEMPOTENCY_KEY_CONFLICT");
      }
      return {
        jobId: existing._id,
        state: existing.state,
        leaseGeneration: existing.leaseGeneration,
        deduplicated: true,
      };
    }

    const time = now();
    const jobId = await ctx.db.insert("componentJobs", {
      projectId: args.projectId,
      ownerId: user._id,
      decisionId: row._id,
      approvalId: args.approvalId,
      approvalHash: args.approvalHash,
      baseSha: row.baseSha,
      executor: args.executor,
      idempotencyKey: args.idempotencyKey,
      state: "queued",
      verificationStatus: "unverified",
      leaseGeneration: 0,
      checkpoints: [{ at: time, state: "queued", note: `Authorized by owner for ${args.executor}` }],
      authorizedBy: user._id,
      authorizedAt: time,
      updatedAt: time,
    });

    return {
      jobId,
      state: "queued" as ComponentJobState,
      leaseGeneration: 0,
      deduplicated: false,
    };
  },
});

/**
 * Owner-only revocation: cancels the job and bumps leaseGeneration so any
 * in-flight worker attempting to checkpoint or publish a result is immediately fenced.
 */
export const revokeImplementationJob = mutation({
  args: {
    projectId: v.id("projects"),
    jobId: v.id("componentJobs"),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUnscopedProjectOwner(ctx, args.projectId);
    const job = await ctx.db.get(args.jobId);
    if (!job || job.projectId !== args.projectId) fail("JOB_NOT_FOUND");
    if (job.state === "ready_for_review") {
      fail("JOB_TERMINAL", "Completed jobs cannot be revoked after reaching ready_for_review.");
    }
    const time = now();
    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];
    checkpoints.push({
      at: time,
      state: "cancelled",
      note: args.reason ? `Revoked by owner: ${args.reason}` : "Revoked by owner",
    });

    await ctx.db.patch(job._id, {
      state: "cancelled",
      revokedAt: time,
      revokedBy: user._id,
      revokeReason: args.reason ?? "Revoked by owner",
      leaseGeneration: job.leaseGeneration + 1,
      updatedAt: time,
      checkpoints,
    });
    return { jobId: job._id, state: "cancelled" as ComponentJobState, revokedAt: time };
  },
});

/**
 * Cloud worker claims a queued (or lease-expired) job with a monotonically increasing
 * leaseGeneration. Continues executing independently even after all user clients close.
 */
export const claimImplementationJob = mutation({
  args: {
    jobId: v.id("componentJobs"),
    workerId: v.string(),
    observedSha: v.string(),
    leaseTtlMs: v.optional(v.number()),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const job = await ctx.db.get(args.jobId);
    if (!job) fail("JOB_NOT_FOUND");
    if (job.revokedAt != null || job.state === "cancelled") fail("JOB_REVOKED");
    if (TERMINAL_JOB_STATES.has(job.state as ComponentJobState)) fail("JOB_TERMINAL");

    const decision = await ctx.db.get(job.decisionId);
    if (!decision || decision.currentApprovalHash !== job.approvalHash) {
      fail("STALE_APPROVAL");
    }

    const time = now();
    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];

    // Stop on drift cleanly and commit the persisted `needs_attention` state.
    if (args.observedSha !== job.baseSha) {
      checkpoints.push({
        at: time,
        state: "needs_attention",
        note: `Stopped on base commit drift: expected ${job.baseSha.slice(0, 8)}, observed ${args.observedSha.slice(0, 8)}`,
      });
      await ctx.db.patch(job._id, {
        state: "needs_attention",
        observedSha: args.observedSha,
        driftDetected: true,
        checkpoints,
        updatedAt: time,
      });
      return {
        claimed: false,
        driftDetected: true,
        state: "needs_attention" as ComponentJobState,
        leaseGeneration: job.leaseGeneration,
      };
    }

    const leaseExpired = (job.leaseExpiresAt ?? 0) < time;
    const claimable =
      job.state === "queued" ||
      ((job.state === "claimed" || job.state === "working" || job.state === "verifying") &&
        leaseExpired);
    if (!claimable) {
      fail("JOB_NOT_CLAIMABLE");
    }

    const ttl =
      typeof args.leaseTtlMs === "number" && args.leaseTtlMs > 0
        ? Math.min(args.leaseTtlMs, LEASE_TTL_MS)
        : LEASE_TTL_MS;
    const nextGen = job.leaseGeneration + 1;
    checkpoints.push({
      at: time,
      state: "claimed",
      note: `Claimed by ${args.workerId} (lease #${nextGen}) at commit ${args.observedSha.slice(0, 8)}`,
    });

    await ctx.db.patch(job._id, {
      state: "claimed",
      workerId: args.workerId,
      observedSha: args.observedSha,
      driftDetected: false,
      leaseGeneration: nextGen,
      leaseExpiresAt: time + ttl,
      checkpoints,
      updatedAt: time,
    });

    return {
      claimed: true,
      driftDetected: false,
      state: "claimed" as ComponentJobState,
      leaseGeneration: nextGen,
      approvalManifest: decision.currentApprovalManifest as ComponentApprovalManifest,
    };
  },
});

export const checkpointImplementationJob = mutation({
  args: {
    jobId: v.id("componentJobs"),
    workerId: v.string(),
    leaseGeneration: v.number(),
    state: v.union(v.literal("working"), v.literal("verifying")),
    note: v.string(),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const job = await ctx.db.get(args.jobId);
    if (!job) fail("JOB_NOT_FOUND");
    if (job.revokedAt != null || job.state === "cancelled") fail("JOB_REVOKED");
    if (TERMINAL_JOB_STATES.has(job.state as ComponentJobState)) fail("JOB_TERMINAL");
    if (job.leaseGeneration !== args.leaseGeneration || job.workerId !== args.workerId) {
      fail("LEASE_FENCED");
    }
    const time = now();
    if ((job.leaseExpiresAt ?? 0) < time) {
      fail("LEASE_EXPIRED");
    }
    const decision = await ctx.db.get(job.decisionId);
    if (!decision || decision.currentApprovalHash !== job.approvalHash) {
      fail("STALE_APPROVAL");
    }

    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];
    checkpoints.push({ at: time, state: args.state, note: args.note.slice(0, 500) });

    await ctx.db.patch(job._id, {
      state: args.state,
      leaseExpiresAt: time + LEASE_TTL_MS,
      checkpoints,
      updatedAt: time,
    });
    return { ok: true, state: args.state };
  },
});

/**
 * Cloud worker publishes the scoped patch candidate and any independent verifier evidence.
 * Enforces:
 *  - revocation fencing & leaseGeneration match & lease expiration
 *  - terminal state immutability (late completions can NEVER overwrite a finished job)
 *  - transactional drift persistence (returns typed `needs_attention` without throwing/rolling back)
 *  - strict `ready_for_review` candidate validation (must provide non-empty diff, digest, and
 *    targetFiles that are a strict subset of the frozen approval manifest's approved targetFiles)
 *  - explicit `verificationStatus` separated from `ready_for_review` (missing evidence stays `unverified`)
 */
export const completeImplementationJob = mutation({
  args: {
    jobId: v.id("componentJobs"),
    workerId: v.string(),
    leaseGeneration: v.number(),
    observedSha: v.string(),
    state: v.union(
      v.literal("ready_for_review"),
      v.literal("needs_attention"),
      v.literal("failed")
    ),
    patchDiff: v.optional(v.string()),
    patchDigest: v.optional(v.string()),
    targetFiles: v.optional(v.array(v.string())),
    prUrl: v.optional(v.string()),
    previewUrl: v.optional(v.string()),
    motionEvidence: v.optional(v.any()),
    verifiedBy: v.optional(v.string()),
    checkSummary: v.optional(v.string()),
    serviceSecret: v.string(),
  },
  handler: async (ctx, args) => {
    assertServiceSecret(args.serviceSecret);
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const job = await ctx.db.get(args.jobId);
    if (!job) fail("JOB_NOT_FOUND");
    if (job.revokedAt != null || job.state === "cancelled") fail("JOB_REVOKED");
    if (TERMINAL_JOB_STATES.has(job.state as ComponentJobState)) fail("JOB_TERMINAL");
    if (job.leaseGeneration !== args.leaseGeneration || job.workerId !== args.workerId) {
      fail("LEASE_FENCED");
    }

    const time = now();
    if ((job.leaseExpiresAt ?? 0) < time) {
      fail("LEASE_EXPIRED");
    }

    const decision = await ctx.db.get(job.decisionId);
    if (!decision || decision.currentApprovalHash !== job.approvalHash) {
      fail("STALE_APPROVAL");
    }

    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];

    // Transactional drift persistence: commit `needs_attention` and return typed outcome without throwing.
    if (args.observedSha !== job.baseSha) {
      checkpoints.push({
        at: time,
        state: "needs_attention",
        note: `Commit drifted before publish: expected ${job.baseSha.slice(0, 8)}, observed ${args.observedSha.slice(0, 8)}`,
      });
      await ctx.db.patch(job._id, {
        state: "needs_attention",
        observedSha: args.observedSha,
        driftDetected: true,
        verificationStatus: "unverified",
        checkpoints,
        completedAt: time,
        updatedAt: time,
      });
      return {
        jobId: job._id,
        state: "needs_attention" as ComponentJobState,
        driftDetected: true,
        reason: "BASE_COMMIT_DRIFT",
        verificationStatus: "unverified" as ComponentVerificationStatus,
        completedAt: time,
      };
    }

    const approvedManifest = decision.currentApprovalManifest as
      | ComponentApprovalManifest
      | undefined;
    const approvedFiles = new Set(
      (approvedManifest?.targetFiles ?? []).map(normalizePath),
    );
    const normalizedTargets = (args.targetFiles ?? []).map(normalizePath).filter(Boolean);

    if (args.state === "ready_for_review") {
      const diff = typeof args.patchDiff === "string" ? args.patchDiff.trim() : "";
      const digest = typeof args.patchDigest === "string" ? args.patchDigest.trim() : "";
      if (!diff || !diff.includes("--- ") || !diff.includes("+++ ") || !digest) {
        fail(
          "INVALID_PATCH_CANDIDATE",
          "ready_for_review requires a valid unified patchDiff and patchDigest.",
        );
      }
      if (normalizedTargets.length === 0) {
        fail("INVALID_PATCH_CANDIDATE", "ready_for_review requires non-empty targetFiles.");
      }
      for (let i = 0; i < normalizedTargets.length; i += 1) {
        const tf = normalizedTargets[i]!;
        if (!approvedFiles.has(tf)) {
          fail(
            "UNAPPROVED_TARGET_FILES",
            `Candidate modified unapproved file "${tf}". Approved files: ${[...approvedFiles].join(", ")}`,
          );
        }
      }
    }

    const verificationStatus = computeVerificationStatus(args.motionEvidence, args.verifiedBy);

    checkpoints.push({
      at: time,
      state: args.state,
      note:
        args.checkSummary ??
        `Job completed with state ${args.state} (verification: ${verificationStatus})`,
    });

    await ctx.db.patch(job._id, {
      state: args.state,
      observedSha: args.observedSha,
      driftDetected: false,
      patchDiff: args.patchDiff,
      patchDigest: args.patchDigest,
      targetFiles: normalizedTargets.length > 0 ? normalizedTargets : undefined,
      prUrl: args.prUrl,
      previewUrl: args.previewUrl,
      motionEvidence: args.motionEvidence,
      verificationStatus,
      verifiedBy: args.verifiedBy,
      checkSummary: args.checkSummary,
      checkpoints,
      completedAt: time,
      updatedAt: time,
    });

    return {
      jobId: job._id,
      state: args.state,
      driftDetected: false,
      patchDigest: args.patchDigest,
      verificationStatus,
      completedAt: time,
    };
  },
});
