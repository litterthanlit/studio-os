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
} from "../lib/components/live-component-types";
import { validateBindingValues } from "../lib/components/live-component-controls";
import {
  buildVerificationContract,
  evaluateVerificationReport,
  extractIntendedEditableChanges,
  parseUnifiedDiffPaths,
  type ComponentVerificationContract,
  type ProducerApprovalMetadata,
  hasPreparedIntent,
} from "../lib/components/verification-contract";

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

const ACTIVE_JOB_STATES = new Set<ComponentJobState>([
  "queued",
  "claimed",
  "working",
  "verifying",
]);

function requirePreparedIntent(row: Doc<"componentDecisions">) {
  const manifest = row.currentApprovalManifest as ComponentApprovalManifest | undefined;
  if (!hasPreparedIntent(manifest?.producerMetadata)) {
    fail("VERIFICATION_PREPARATION_REQUIRED", "Prepare and approve this target before running a cloud job.");
  }
  if (manifest?.revision !== row.revision || manifest.inventoryHash !== row.inventoryHash) {
    fail("STALE_APPROVAL");
  }
}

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

function summarizeDecision(
  row: Doc<"componentDecisions">,
  jobs: Doc<"componentJobs">[],
  verifications: Doc<"componentJobVerifications">[] = [],
) {
  const verificationsByJob = new Map<string, Doc<"componentJobVerifications">[]>();
  for (let i = 0; i < verifications.length; i += 1) {
    const rec = verifications[i]!;
    const key = String(rec.jobId);
    const list = verificationsByJob.get(key) ?? [];
    list.push(rec);
    verificationsByJob.set(key, list);
  }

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
    workingCallSiteMatcher: row.workingCallSiteMatcher,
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
      verifications: (verificationsByJob.get(String(job._id)) ?? []).map((vRec) => ({
        verificationId: vRec._id,
        verifierId: vRec.verifierId,
        verdict: vRec.verdict,
        patchDigest: vRec.patchDigest,
        verificationContractDigest: vRec.verificationContractDigest,
        report: vRec.report,
        createdAt: vRec.createdAt,
      })),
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
      const patch: Record<string, unknown> = { updatedAt: time };
      if (args.host) patch.lastOpenedHost = args.host;
      if (args.intent) patch.lastIntent = args.intent;
      if (args.suggested !== undefined) patch.lastSuggested = args.suggested;
      if (args.adapterStatus) patch.adapterStatus = args.adapterStatus;
      if (args.inventory && args.inventoryHash && args.inventoryHash !== existing.inventoryHash) {
        const nextInv = args.inventory as BindingInventory;
        patch.inventory = nextInv;
        patch.inventoryHash = args.inventoryHash;
        patch.workingValues = defaultValuesFromInventory(nextInv);
        patch.revision = existing.revision + 1;
        // Changing context/inventory invalidates any prior approval until re-approved.
        patch.currentApprovalId = undefined;
        patch.currentApprovalHash = undefined;
        patch.currentApprovalManifest = undefined;
      }
      await ctx.db.patch(existing._id, patch as any);
      const updated = (await ctx.db.get(existing._id))!;
      const jobs = await ctx.db
        .query("componentJobs")
        .withIndex("by_decision", (q) => q.eq("decisionId", updated._id))
        .order("desc")
        .collect();
      const verifications = await ctx.db
        .query("componentJobVerifications")
        .withIndex("by_decision", (q) => q.eq("decisionId", updated._id))
        .order("desc")
        .collect();
      return summarizeDecision(updated, jobs, verifications);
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
    return summarizeDecision(created, [], []);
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
    const verifications = await ctx.db
      .query("componentJobVerifications")
      .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
      .order("desc")
      .collect();
    return summarizeDecision(row, jobs, verifications);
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
      const verifications = await ctx.db
        .query("componentJobVerifications")
        .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
        .order("desc")
        .take(5);
      out.push(summarizeDecision(row, jobs, verifications));
    }
    return out;
  },
});

/**
 * Service query for cloud workers to discover queued jobs ready to claim.
 * Does NOT expose decision contents — job-scoped inputs are granted only after claim.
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

export const saveExperiment = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    expectedRevision: v.number(),
    inventoryHash: v.string(),
    values: v.any(),
    scope: scopeValidator,
    callSiteMatcher: v.optional(v.string()),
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

    if (row.revision !== args.expectedRevision) fail("DECISION_REVISION_CONFLICT");
    if (row.inventoryHash !== args.inventoryHash) fail("INVENTORY_HASH_MISMATCH");

    const nextCallSiteMatcher =
      args.callSiteMatcher !== undefined
        ? args.callSiteMatcher.trim() || undefined
        : row.workingCallSiteMatcher;

    const rawValues =
      args.values && typeof args.values === "object" && !Array.isArray(args.values)
        ? (args.values as Record<string, BindingScalarValue>)
        : {};
    // Only validate changed / editable values so unchanged requires-code defaults in full UI state don't block saving!
    const inventory = row.inventory as BindingInventory;
    const editableDelta = extractIntendedEditableChanges(inventory, rawValues, nextCallSiteMatcher);
    if (!editableDelta.ok) {
      fail(editableDelta.code, editableDelta.error);
    }
    const validation = validateBindingValues(inventory, editableDelta.changes);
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
        ...(nextCallSiteMatcher ? { callSiteMatcher: nextCallSiteMatcher } : {}),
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
      workingCallSiteMatcher: nextCallSiteMatcher,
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
 * Server-side pre-approval preparation mutation (requires serviceSecret).
 * Persists an immutable `componentApprovalPreparations` record bound to exact
 * owner/project/decision/repo/SHA/inventoryHash/revision/scope/target/context
 * so both UI and agent approval flows reference one trusted server-prepared descriptor.
 */
export const recordPreparedApproval = mutation({
  args: {
    alternativeId: v.optional(v.string()),
    serviceSecret: v.string(),
    actingUserId: v.optional(v.id("users")),
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    expectedRevision: v.number(),
    inventoryHash: v.string(),
    scope: scopeValidator,
    callSiteMatcher: v.optional(v.string()),
    targetFiles: v.array(v.string()),
    status: v.union(v.literal("ready"), v.literal("blocked")),
    blockers: v.optional(v.array(v.object({ code: v.string(), message: v.string() }))),
    descriptor: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    let resolvedActingUserId = args.actingUserId;
    if (resolvedActingUserId === undefined) {
      const identity = await ctx.auth.getUserIdentity();
      if (identity) {
        const user = await requireUnscopedUser(ctx);
        resolvedActingUserId = user._id;
      }
    }
    assertServiceSecret(args.serviceSecret, { userlessAgent: resolvedActingUserId === undefined });
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const project = await ctx.db.get(args.projectId);
    if (!project || project.status === "deleted") fail("PROJECT_NOT_FOUND");
    if (resolvedActingUserId !== undefined && project.ownerId !== resolvedActingUserId) {
      fail("PROJECT_FORBIDDEN");
    }

    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");
    if (row.revision !== args.expectedRevision) fail("DECISION_REVISION_CONFLICT");
    if (row.inventoryHash !== args.inventoryHash) fail("INVENTORY_HASH_MISMATCH");

    const inventory = row.inventory as BindingInventory;
    const normalizedTargets = args.targetFiles.map(normalizePath).filter((p) => p.length > 0);
    if (normalizedTargets.length === 0) {
      fail("INVALID_TARGET_FILES", "Preparation requires at least one verified target file.");
    }
    const allowedTargets = allowedTargetFilesForScope(inventory, args.scope as EditScopeKind);
    if (allowedTargets.size > 0) {
      for (let i = 0; i < normalizedTargets.length; i += 1) {
        const tf = normalizedTargets[i]!;
        if (!allowedTargets.has(tf)) {
          fail(
            "UNAPPROVED_TARGET_FILES",
            `Target file "${tf}" is not valid for scope "${args.scope}" on this component inventory.`,
          );
        }
      }
    }

    const isSha64 = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
    let descriptorDigest: string | undefined;
    if (args.status === "ready") {
      const d = args.descriptor as
        | import("../lib/components/verification-contract").PreApprovalDescriptorSpec
        | undefined;
      if (
        !d ||
        typeof d !== "object" ||
        !isSha64(d.fixtureDigest) ||
        !isSha64(d.harnessDigest) ||
        !!args.blockers?.length ||
        !Array.isArray(d.visualExpectations) ||
        d.visualExpectations.length === 0 ||
        d.visualExpectations.some((frame) => !isSha64(frame?.expectedRgbSha256)) ||
        !Array.isArray(d.behaviorAssertions) ||
        d.behaviorAssertions.length === 0
      ) {
        fail(
          "INVALID_VERIFICATION_DESCRIPTOR",
          "Ready preparation requires valid 64-hex fixtureDigest, harnessDigest, visualExpectations, and behaviorAssertions.",
        );
      }
      descriptorDigest = await sha256Hex(stableSerialize(d));
    }

    const time = now();
    const trimmedMatcher = args.callSiteMatcher?.trim() || undefined;
    // A revision can contain multiple named alternatives. Bind the exact saved values
    // using the server row, never a set of values supplied by the caller.
    const alternatives = (row.alternatives ?? []) as ComponentAlternative[];
    const selected = alternatives.find((alt) => alt.id === args.alternativeId);
    if (args.alternativeId !== undefined && !selected) fail("ALTERNATIVE_NOT_FOUND");
    const intentDigest = await sha256Hex(stableSerialize({
      alternativeId: selected?.id ?? row.activeAlternativeId ?? "working",
      values: selected?.values ?? row.workingValues ?? {},
    }));
    const preparationId = await ctx.db.insert("componentApprovalPreparations", {
      intentDigest,
      projectId: args.projectId,
      decisionId: args.decisionId,
      ownerId: project.ownerId,
      repoKey: row.repoKey,
      baseSha: row.baseSha,
      packageRoot: row.packageRoot,
      modulePath: row.modulePath,
      exportName: row.exportName,
      inventoryHash: row.inventoryHash,
      revision: row.revision,
      scope: args.scope,
      ...(trimmedMatcher ? { callSiteMatcher: trimmedMatcher } : {}),
      targetFiles: normalizedTargets.slice().sort(),
      context: inventory?.context ?? {},
      status: args.status,
      ...(args.blockers && args.blockers.length > 0 ? { blockers: args.blockers } : {}),
      ...(args.status === "ready" && args.descriptor ? { descriptor: args.descriptor } : {}),
      ...(descriptorDigest ? { descriptorDigest } : {}),
      createdAt: time,
    });

    return {
      preparationId,
      status: args.status,
      descriptorDigest: descriptorDigest ?? null,
      blockers: args.blockers ?? [],
    };
  },
});

/**
 * Owner-only action: freezes an immutable ComponentApprovalManifest and computes
 * its SHA-256 approvalHash.
 * - Freezes ONLY the intended editable changes into `manifest.values` (so unchanged
 *   `requires-code` properties like `prop:className` NEVER break worker execution).
 * - Extracts exact original call-site prop values (e.g. `outline`) when `callSiteMatcher` is set.
 * - Revalidates a trusted server-prepared `componentApprovalPreparations` record when supplied;
 *   never accepts arbitrary client-supplied descriptors or synthesizes metadata fallback hashes.
 */
export const approveDecision = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    expectedRevision: v.number(),
    inventoryHash: v.string(),
    alternativeId: v.optional(v.string()),
    callSiteMatcher: v.optional(v.string()),
    siblingCallSites: v.optional(v.array(v.string())),
    targetFiles: v.array(v.string()),
    preparationId: v.optional(v.id("componentApprovalPreparations")),
    rationale: v.optional(v.string()),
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

    let fullCandidateValues: Record<string, BindingScalarValue>;
    let frozenScope: EditScopeKind;
    let altId: string;
    let resolvedCallSiteMatcher: string | undefined;

    if (args.alternativeId !== undefined) {
      const explicitAlt = alts.find((a) => a.id === args.alternativeId);
      if (!explicitAlt) {
        fail("ALTERNATIVE_NOT_FOUND", `Alternative "${args.alternativeId}" does not exist on this decision`);
      }
      fullCandidateValues = explicitAlt.values;
      frozenScope = explicitAlt.scope;
      altId = explicitAlt.id;
      resolvedCallSiteMatcher = args.callSiteMatcher?.trim() || explicitAlt.callSiteMatcher || row.workingCallSiteMatcher;
    } else {
      fullCandidateValues = (row.workingValues ?? {}) as Record<string, BindingScalarValue>;
      frozenScope = row.workingScope as EditScopeKind;
      altId = row.activeAlternativeId ?? "working";
      const explicitMatcher = args.callSiteMatcher?.trim();
      if (row.workingCallSiteMatcher && explicitMatcher && explicitMatcher !== row.workingCallSiteMatcher) {
        fail(
          "TARGET_INSTANCE_UNSAVED",
          "Selected target instance differs from the saved revision. Save the target instance before approving.",
        );
      }
      resolvedCallSiteMatcher = explicitMatcher || row.workingCallSiteMatcher;
    }

    // Freeze ONLY intended editable changes (recording exact instance beforeValue from callSiteMatcher).
    const extracted = extractIntendedEditableChanges(
      inventory,
      fullCandidateValues,
      resolvedCallSiteMatcher,
    );
    if (!extracted.ok) {
      fail(extracted.code, extracted.error);
    }

    let frozenValues: Record<string, BindingScalarValue> = extracted.changes;
    if (Object.keys(frozenValues).length === 0 && args.alternativeId === "original") {
      const editableBaseline: Record<string, BindingScalarValue> = {};
      for (let i = 0; i < inventory.bindings.length; i += 1) {
        const b = inventory.bindings[i]!;
        if (b.status === "editable" || b.status === "inherited") {
          editableBaseline[b.id] = fullCandidateValues[b.id] ?? b.effectiveValue;
        }
      }
      frozenValues = editableBaseline;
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

    // Revalidate the server-prepared pre-approval descriptor (no arbitrary client descriptors,
    // no synthesized metadata fallback hashes).
    const isSha64 = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
    let preparedDescriptor:
      | import("../lib/components/verification-contract").PreApprovalDescriptorSpec
      | undefined;
    let preparationStatus: "ready" | "blocked" | "unprepared" = "unprepared";
    let verificationBlockers: Array<{ code: string; message: string }> = [];

    const intentDigest = await sha256Hex(stableSerialize({
      alternativeId: altId,
      values: fullCandidateValues,
    }));
    if (args.preparationId !== undefined) {
      const prep = await ctx.db.get(args.preparationId);
      if (!prep) {
        fail("PREPARATION_NOT_FOUND", "Referenced server approval preparation record does not exist.");
      }
      if (
        prep.projectId !== args.projectId ||
        prep.decisionId !== args.decisionId ||
        prep.ownerId !== user._id
      ) {
        fail("PREPARATION_OWNERSHIP_MISMATCH", "Approval preparation does not belong to this owner, project, and decision.");
      }
      if (
        prep.intentDigest !== intentDigest ||
        prep.repoKey !== row.repoKey ||
        prep.baseSha !== row.baseSha ||
        prep.packageRoot !== row.packageRoot ||
        prep.modulePath !== row.modulePath ||
        prep.exportName !== row.exportName ||
        prep.inventoryHash !== row.inventoryHash ||
        prep.revision !== row.revision ||
        prep.scope !== frozenScope ||
        (prep.callSiteMatcher ?? null) !== (resolvedCallSiteMatcher ?? null) ||
        stableSerialize(prep.targetFiles.slice().sort()) !==
          stableSerialize(normalizedTargets.slice().sort()) ||
        stableSerialize(prep.context ?? {}) !== stableSerialize(inventory?.context ?? {})
      ) {
        fail(
          "PREPARATION_BINDING_MISMATCH",
          "Approval preparation does not match the current revision, alternative, values, context, scope, target instance, or target files. Re-prepare before approving.",
        );
      }

      if (prep.status === "ready") {
        const d = prep.descriptor as
          | import("../lib/components/verification-contract").PreApprovalDescriptorSpec
          | undefined;
        if (
          !d ||
          typeof d !== "object" ||
          !isSha64(d.fixtureDigest) ||
          !isSha64(d.harnessDigest) ||
          !!prep.blockers?.length ||
          !Array.isArray(d.visualExpectations) ||
          d.visualExpectations.length === 0 ||
          d.visualExpectations.some((frame) => !isSha64(frame?.expectedRgbSha256)) ||
          !Array.isArray(d.behaviorAssertions) ||
          d.behaviorAssertions.length === 0
        ) {
          fail(
            "INVALID_VERIFICATION_DESCRIPTOR",
            "Prepared approval record is missing required fixtureDigest, harnessDigest, visualExpectations, or behaviorAssertions.",
          );
        }
        const computedDigest = await sha256Hex(stableSerialize(d));
        if (!prep.descriptorDigest || computedDigest !== prep.descriptorDigest) {
          fail(
            "PREPARATION_DIGEST_MISMATCH",
            "Prepared approval descriptor failed server-side digest integrity check.",
          );
        }
        preparedDescriptor = d;
        preparationStatus = "ready";
      } else {
        preparationStatus = "blocked";
        verificationBlockers = Array.isArray(prep.blockers) && prep.blockers.length > 0
          ? prep.blockers
          : [{ code: "VERIFICATION_PREPARATION_BLOCKED", message: "Server-side verification preparation is blocked for this component." }];
      }
    } else {
      preparationStatus = "unprepared";
      verificationBlockers = [
        {
          code: "VERIFICATION_PREPARATION_MISSING",
          message:
            "No server-prepared verification descriptor was attached before approval. Independent verification remains blocked until prepared.",
        },
      ];
    }

    const fixtureDigest = preparedDescriptor
      ? preparedDescriptor.fixtureDigest
      : "unprepared-verification-blocked";
    const harnessDigest = preparedDescriptor
      ? preparedDescriptor.harnessDigest
      : undefined;

    const verificationContract = buildVerificationContract({
      repoKey: row.repoKey,
      baseSha: row.baseSha,
      packageRoot: row.packageRoot,
      modulePath: row.modulePath,
      exportName: row.exportName,
      stack: row.stack,
      inventory,
      revision: row.revision,
      scope: frozenScope,
      callSiteMatcher: resolvedCallSiteMatcher,
      siblingCallSites: args.siblingCallSites,
      targetFiles: normalizedTargets,
      intendedChanges: frozenValues,
      expectations: extracted.expectations,
      fixtureDigest,
      harnessDigest,
      rationale: args.rationale,
      descriptor: preparedDescriptor,
    });
    const verificationContractDigest = await sha256Hex(stableSerialize(verificationContract));

    const producerMetadata: ProducerApprovalMetadata = {
      packageRoot: row.packageRoot,
      expectedBehavior: extracted.expectations,
      expectedAppearance: extracted.expectations.map(
        (e) => `${e.label}: ${String(e.beforeValue)} -> ${String(e.afterValue)}${e.unit ? ` (${e.unit})` : ""}`,
      ),
      ...(Object.keys(extracted.callSiteOriginalProps).length > 0
        ? { callSiteOriginalProps: extracted.callSiteOriginalProps }
        : {}),
      ...(args.preparationId ? { preparationId: String(args.preparationId), intentDigest } : {}),
      preparationStatus,
      ...(verificationBlockers.length > 0 ? { verificationBlockers } : {}),
    };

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
      ...(resolvedCallSiteMatcher ? { callSiteMatcher: resolvedCallSiteMatcher } : {}),
      values: frozenValues,
      targetFiles: normalizedTargets,
      verificationContractDigest,
      verificationContract,
      producerMetadata,
      ...(args.motionContract ? { motionContract: args.motionContract } : {}),
      approvedBy: String(user._id),
      approvedAt: time,
    };
    const approvalHash = await sha256Hex(stableSerialize({ ...manifest, approvalId }));

    history.push({
      approvalId,
      approvalHash,
      verificationContractDigest,
      approvedAt: time,
      approvedBy: String(user._id),
      revision: row.revision,
      scope: frozenScope,
      ...(resolvedCallSiteMatcher ? { callSiteMatcher: resolvedCallSiteMatcher } : {}),
    });

    await ctx.db.patch(row._id, {
      ...(resolvedCallSiteMatcher && !row.workingCallSiteMatcher
        ? { workingCallSiteMatcher: resolvedCallSiteMatcher }
        : {}),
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
      verificationContractDigest,
      manifest,
    };
  },
});

/**
 * Separate owner-only action after approval: authorizes a revocable cloud
 * implementation job pinned to the exact current approvalId, approvalHash, and baseSha.
 * Deduplicates BOTH exact idempotencyKey retries AND concurrent active jobs for the
 * same (decisionId, approvalHash) so repeated button clicks / timestamp keys never
 * create duplicate active jobs.
 */
export const authorizeImplementationJob = mutation({
  args: {
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    approvalId: v.string(),
    approvalHash: v.string(),
    executor: executorValidator,
    idempotencyKey: v.string(),
    forceNewAttempt: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUnscopedProjectOwner(ctx, args.projectId);
    const row = await ctx.db.get(args.decisionId);
    if (!row || row.projectId !== args.projectId) fail("DECISION_NOT_FOUND");
    if (!row.currentApprovalId || !row.currentApprovalHash) fail("APPROVAL_REQUIRED");
    if (
      row.currentApprovalId !== args.approvalId ||
      row.currentApprovalHash !== args.approvalHash
    ) {
      fail("STALE_APPROVAL");
    }

    requirePreparedIntent(row);

    // 1. Exact idempotencyKey deduplication
    const existingByKey = await ctx.db
      .query("componentJobs")
      .withIndex("by_project_idempotency", (q) =>
        q.eq("projectId", args.projectId).eq("idempotencyKey", args.idempotencyKey)
      )
      .first();

    if (existingByKey) {
      if (
        existingByKey.decisionId !== row._id ||
        existingByKey.approvalHash !== args.approvalHash
      ) {
        fail("IDEMPOTENCY_KEY_CONFLICT");
      }
      return {
        jobId: existingByKey._id,
        state: existingByKey.state,
        leaseGeneration: existingByKey.leaseGeneration,
        deduplicated: true,
      };
    }

    // 2. Active-job deduplication per (decisionId, approvalHash)
    if (!args.forceNewAttempt) {
      const decisionJobs = await ctx.db
        .query("componentJobs")
        .withIndex("by_decision", (q) => q.eq("decisionId", row._id))
        .order("desc")
        .take(25);
      const activeForApproval = decisionJobs.find(
        (j) =>
          j.approvalHash === args.approvalHash &&
          j.revokedAt == null &&
          ACTIVE_JOB_STATES.has(j.state as ComponentJobState),
      );
      if (activeForApproval) {
        return {
          jobId: activeForApproval._id,
          state: activeForApproval.state,
          leaseGeneration: activeForApproval.leaseGeneration,
          deduplicated: true,
        };
      }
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
 * leaseGeneration. Grants job-scoped read-only `decisionInputs` directly in the claim
 * payload so the worker operates strictly under the default service policy without
 * requiring broad userless decision reads.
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
    requirePreparedIntent(decision);

    const time = now();
    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];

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
    if (!claimable) fail("JOB_NOT_CLAIMABLE");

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
      approvalId: job.approvalId,
      approvalHash: job.approvalHash,
      approvalManifest: decision.currentApprovalManifest as ComponentApprovalManifest,
      decisionInputs: {
        decisionId: decision._id,
        projectId: decision.projectId,
        repoKey: decision.repoKey,
        packageRoot: decision.packageRoot,
        modulePath: decision.modulePath,
        exportName: decision.exportName,
        baseSha: decision.baseSha,
        stack: decision.stack,
        inventoryHash: decision.inventoryHash,
        inventory: decision.inventory as BindingInventory,
      },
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
    if ((job.leaseExpiresAt ?? 0) < time) fail("LEASE_EXPIRED");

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
 * Cloud worker publishes an immutable patch candidate.
 * Enforces:
 *  - exact SHA-256 verification of `args.patchDiff` UTF-8 bytes against `args.patchDigest`
 *  - server-side parsing of ACTUAL diffed paths in `args.patchDiff` against approved `targetFiles`
 *  - candidate immutability (terminal states cannot be overwritten)
 *  - worker can NEVER self-certify `verificationStatus: "verified"` — always stays `"unverified"`
 *    until an independent verifier records a bound report via `recordIndependentVerification`!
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
    if ((job.leaseExpiresAt ?? 0) < time) fail("LEASE_EXPIRED");

    const decision = await ctx.db.get(job.decisionId);
    if (!decision || decision.currentApprovalHash !== job.approvalHash) {
      fail("STALE_APPROVAL");
    }

    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];

    // Transactional drift persistence without throwing/rolling back.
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
    const approvedFiles = new Set((approvedManifest?.targetFiles ?? []).map(normalizePath));
    const normalizedDeclaredTargets = (args.targetFiles ?? []).map(normalizePath).filter(Boolean);

    if (args.state === "ready_for_review") {
      const rawDiff = typeof args.patchDiff === "string" ? args.patchDiff : "";
      const trimmedDiff = rawDiff.trim();
      const digest = typeof args.patchDigest === "string" ? args.patchDigest.trim().toLowerCase() : "";

      if (!trimmedDiff || !trimmedDiff.includes("--- ") || !trimmedDiff.includes("+++ ") || !digest) {
        fail(
          "INVALID_PATCH_CANDIDATE",
          "ready_for_review requires a valid unified patchDiff and SHA-256 patchDigest.",
        );
      }

      // 1. Server-side SHA-256 check on the EXACT UTF-8 bytes of patchDiff!
      const computedSha256 = await sha256Hex(rawDiff);
      if (digest !== computedSha256) {
        fail(
          "PATCH_DIGEST_MISMATCH",
          `Provided patchDigest ${digest} does not match SHA-256 of patchDiff bytes (${computedSha256}).`,
        );
      }

      // 2. Server-side diff header parsing — NEVER trust targetFiles blindly!
      const actualDiffFiles = parseUnifiedDiffPaths(rawDiff);
      if (actualDiffFiles.length === 0) {
        fail("INVALID_PATCH_CANDIDATE", "patchDiff contains no recognizable file headers.");
      }
      for (let i = 0; i < actualDiffFiles.length; i += 1) {
        const df = actualDiffFiles[i]!;
        if (!approvedFiles.has(df)) {
          fail(
            "UNAPPROVED_TARGET_FILES",
            `patchDiff modifies "${df}" which is not in approved targetFiles (${[...approvedFiles].join(", ")}).`,
          );
        }
      }
      if (normalizedDeclaredTargets.length === 0) {
        fail("INVALID_PATCH_CANDIDATE", "ready_for_review requires non-empty targetFiles.");
      }
      const declaredSet = new Set(normalizedDeclaredTargets);
      for (let i = 0; i < actualDiffFiles.length; i += 1) {
        if (!declaredSet.has(actualDiffFiles[i]!)) {
          fail(
            "PATCH_TARGET_MISMATCH",
            `patchDiff touches "${actualDiffFiles[i]!}" which was omitted from declared targetFiles.`,
          );
        }
      }
      for (let i = 0; i < normalizedDeclaredTargets.length; i += 1) {
        const tf = normalizedDeclaredTargets[i]!;
        if (!approvedFiles.has(tf)) {
          fail(
            "UNAPPROVED_TARGET_FILES",
            `Declared target file "${tf}" is outside approved targetFiles.`,
          );
        }
      }
    }

    // Worker can NEVER self-verify its own candidate; independent verification is recorded separately!
    const verificationStatus: ComponentVerificationStatus = "unverified";

    checkpoints.push({
      at: time,
      state: args.state,
      note:
        args.checkSummary ??
        `Candidate published (${args.state}); awaiting independent verification.`,
    });

    await ctx.db.patch(job._id, {
      state: args.state,
      observedSha: args.observedSha,
      driftDetected: false,
      patchDiff: args.patchDiff,
      patchDigest: args.patchDigest?.trim().toLowerCase(),
      targetFiles: normalizedDeclaredTargets.length > 0 ? normalizedDeclaredTargets : undefined,
      prUrl: args.prUrl,
      previewUrl: args.previewUrl,
      motionEvidence: args.motionEvidence,
      verificationStatus,
      checkSummary: args.checkSummary,
      checkpoints,
      completedAt: time,
      updatedAt: time,
    });

    return {
      jobId: job._id,
      state: args.state,
      driftDetected: false,
      patchDigest: args.patchDigest?.trim().toLowerCase(),
      verificationStatus,
      completedAt: time,
    };
  },
});

/**
 * Separate immutable independent verification recorder (Neon 2 integration seam).
 * Never mutates the candidate patchDiff, patchDigest, or targetFiles.
 * Requires exact binding to approvalId, approvalHash, patchDigest, verificationContractDigest,
 * and an independent verifierId distinct from job.workerId.
 */
export const recordIndependentVerification = mutation({
  args: {
    jobId: v.id("componentJobs"),
    verifierId: v.string(),
    approvalId: v.string(),
    approvalHash: v.string(),
    verificationContractDigest: v.string(),
    patchDigest: v.string(),
    leaseGeneration: v.optional(v.number()),
    report: v.any(),
    verifierSecret: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const configuredVerifierSecret = process.env.CONVEX_VERIFIER_API_SECRET?.trim() ?? "";
    const configuredServiceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim() ?? "";
    const hasDistinctVerifierPrincipal =
      configuredVerifierSecret.length > 0 &&
      configuredVerifierSecret !== configuredServiceSecret &&
      typeof args.verifierSecret === "string" &&
      args.verifierSecret.trim() === configuredVerifierSecret;

    if (!hasDistinctVerifierPrincipal) {
      // Allow validation error paths for callers passing serviceSecret only,
      // while strictly prohibiting promotion to "verified" without a distinct verifier principal.
      assertServiceSecret(args.serviceSecret ?? "");
    }
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const job = await ctx.db.get(args.jobId);
    if (!job) fail("JOB_NOT_FOUND");
    if (job.state !== "ready_for_review") {
      fail("JOB_NOT_READY_FOR_VERIFICATION");
    }
    if (typeof args.leaseGeneration !== "number" || !Number.isInteger(args.leaseGeneration)) {
      fail("MISSING_LEASE_GENERATION", "Verification must bind to the active job leaseGeneration.");
    }
    if (job.leaseGeneration !== args.leaseGeneration) {
      fail("STALE_LEASE_GENERATION");
    }
    if (!args.verifierId.trim() || args.verifierId.trim() === job.workerId) {
      fail("VERIFIER_NOT_INDEPENDENT", "Independent verifierId must be distinct from workerId.");
    }
    if (job.approvalId !== args.approvalId || job.approvalHash !== args.approvalHash) {
      fail("STALE_APPROVAL");
    }
    if (!job.patchDigest || job.patchDigest !== args.patchDigest.trim().toLowerCase()) {
      fail("PATCH_DIGEST_MISMATCH");
    }

    const decision = await ctx.db.get(job.decisionId);
    if (!decision || decision.currentApprovalHash !== job.approvalHash) {
      fail("STALE_APPROVAL");
    }
    const manifest = decision.currentApprovalManifest as ComponentApprovalManifest | undefined;
    if (
      manifest?.verificationContractDigest &&
      manifest.verificationContractDigest !== args.verificationContractDigest
    ) {
      fail("VERIFICATION_CONTRACT_MISMATCH");
    }

    const evaluation = evaluateVerificationReport({
      report: args.report,
      expectedApprovalId: args.approvalId,
      expectedApprovalHash: args.approvalHash,
      expectedContractDigest: args.verificationContractDigest,
      expectedPatchDigest: job.patchDigest,
      expectedBaseSha: manifest?.baseSha ?? job.baseSha,
      expectedVerifierId: args.verifierId.trim(),
      expectedRepoKey: decision.repoKey,
      expectedJobId: String(job._id),
      expectedWorkerId: job.workerId,
      expectedLeaseGeneration: job.leaseGeneration,
      expectedTargetFiles: manifest?.targetFiles,
      contract:
        (manifest?.verificationContract as Partial<ComponentVerificationContract> | undefined) ?? null,
    });
    if (!evaluation.ok) {
      fail(evaluation.code, evaluation.message);
    }

    const verdict: ComponentVerificationStatus = evaluation.verdict;
    if (verdict === "verified" && !hasDistinctVerifierPrincipal) {
      fail(
        "VERIFIER_PRINCIPAL_REQUIRED",
        "Promoting a candidate to verified requires an authenticated verifier principal distinct from the worker service secret.",
      );
    }

    const time = now();
    const verificationId = await ctx.db.insert("componentJobVerifications", {
      projectId: job.projectId,
      decisionId: job.decisionId,
      jobId: job._id,
      approvalId: args.approvalId,
      approvalHash: args.approvalHash,
      verificationContractDigest: args.verificationContractDigest,
      patchDigest: job.patchDigest,
      verifierId: args.verifierId.trim(),
      verdict,
      report: args.report,
      createdAt: time,
    });

    const checkpoints = Array.isArray(job.checkpoints) ? job.checkpoints.slice() : [];
    checkpoints.push({
      at: time,
      state: job.state,
      note: `Independent verification by ${args.verifierId.trim()}: ${verdict}`,
    });

    await ctx.db.patch(job._id, {
      verificationStatus: verdict,
      verifiedBy: args.verifierId.trim(),
      checkpoints,
      updatedAt: time,
    });

    return {
      verificationId,
      jobId: job._id,
      verdict,
      patchDigest: job.patchDigest,
      verifiedAt: time,
    };
  },
});

const workspacePrepStateValidator = v.union(
  v.literal("queued"),
  v.literal("fetching_source"),
  v.literal("installing_dependencies"),
  v.literal("discovering_components"),
  v.literal("ready"),
  v.literal("failed"),
);

const workspacePrepStepValidator = v.object({
  id: v.string(),
  label: v.string(),
  status: v.union(
    v.literal("pending"),
    v.literal("running"),
    v.literal("done"),
    v.literal("failed"),
  ),
  detail: v.optional(v.string()),
  startedAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
});

/**
 * Returns the durable zero-setup repository workspace preparation record for a project
 * (optionally filtered to a specific repoKey + baseSha + packageRoot).
 */
export const getWorkspacePreparation = query({
  args: {
    projectId: v.id("projects"),
    repoKey: v.optional(v.string()),
    baseSha: v.optional(v.string()),
    packageRoot: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    await authorizeDecisionAccess(ctx, args);
    const normPkg = args.packageRoot !== undefined ? normalizePath(args.packageRoot) : undefined;
    if (args.repoKey && args.baseSha && normPkg !== undefined) {
      const exact = await ctx.db
        .query("repoWorkspacePreparations")
        .withIndex("by_project_revision", (q) =>
          q
            .eq("projectId", args.projectId)
            .eq("repoKey", args.repoKey!)
            .eq("baseSha", args.baseSha!)
            .eq("packageRoot", normPkg),
        )
        .first();
      if (exact) return exact;
    }
    const all = await ctx.db
      .query("repoWorkspacePreparations")
      .withIndex("by_project", (q) => q.eq("projectId", args.projectId))
      .collect();
    const filtered = all.filter((row) => {
      if (args.repoKey && row.repoKey !== args.repoKey) return false;
      if (args.baseSha && row.baseSha !== args.baseSha) return false;
      if (normPkg !== undefined && row.packageRoot !== normPkg) return false;
      return true;
    });
    filtered.sort((a, b) => b.updatedAt - a.updatedAt);
    return filtered[0] ?? null;
  },
});

/**
 * Creates or resumes a durable zero-setup workspace preparation job for `(projectId, repoKey, baseSha, packageRoot)`.
 * Idempotent when already `ready` unless `forceRetry: true`; increments `attemptCount` on retries.
 */
export const upsertWorkspacePreparation = mutation({
  args: {
    projectId: v.id("projects"),
    repoKey: v.string(),
    baseSha: v.string(),
    packageRoot: v.string(),
    forceRetry: v.optional(v.boolean()),
    serviceSecret: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const { ownerId } = await authorizeDecisionAccess(ctx, args);
    const repoKey = args.repoKey.trim();
    const baseSha = args.baseSha.trim().toLowerCase();
    const packageRoot = normalizePath(args.packageRoot);
    if (!repoKey || !/^[0-9a-f]{40}$/.test(baseSha)) {
      fail("INVALID_REPO_SPEC", "Valid repoKey and 40-character baseSha are required.");
    }

    const existing = await ctx.db
      .query("repoWorkspacePreparations")
      .withIndex("by_project_revision", (q) =>
        q
          .eq("projectId", args.projectId)
          .eq("repoKey", repoKey)
          .eq("baseSha", baseSha)
          .eq("packageRoot", packageRoot),
      )
      .first();

    const time = now();
    const initialSteps = [
      { id: "fetching_source", label: "Fetch pinned repository revision", status: "pending" as const },
      { id: "installing_dependencies", label: "Install isolated dependencies (--ignore-scripts)", status: "pending" as const },
      { id: "discovering_components", label: "Discover components, styles & providers", status: "pending" as const },
    ];

    if (existing) {
      if (existing.state === "ready" && !args.forceRetry) {
        return existing;
      }
      if (
        (existing.state === "queued" ||
          existing.state === "fetching_source" ||
          existing.state === "installing_dependencies" ||
          existing.state === "discovering_components") &&
        !args.forceRetry &&
        time - existing.updatedAt < 5 * 60 * 1000
      ) {
        return existing;
      }
      await ctx.db.patch(existing._id, {
        state: "queued",
        progressPct: 0,
        stepMessage: "Queued workspace preparation…",
        steps: initialSteps,
        attemptCount: existing.attemptCount + 1,
        lastErrorCode: undefined,
        lastErrorMessage: undefined,
        retryable: undefined,
        completedAt: undefined,
        updatedAt: time,
      });
      return (await ctx.db.get(existing._id))!;
    }

    const id = await ctx.db.insert("repoWorkspacePreparations", {
      projectId: args.projectId,
      ownerId,
      repoKey,
      baseSha,
      packageRoot,
      state: "queued",
      progressPct: 0,
      stepMessage: "Queued workspace preparation…",
      steps: initialSteps,
      attemptCount: 1,
      startedAt: time,
      updatedAt: time,
    });
    return (await ctx.db.get(id))!;
  },
});

/**
 * Server-side mutation (`serviceSecret` required) updating step-by-step progress, discovered
 * metadata, or actionable error state for a durable workspace preparation job.
 */
export const updateWorkspacePreparationProgress = mutation({
  args: {
    serviceSecret: v.string(),
    actingUserId: v.optional(v.id("users")),
    projectId: v.id("projects"),
    preparationId: v.id("repoWorkspacePreparations"),
    state: workspacePrepStateValidator,
    progressPct: v.number(),
    stepMessage: v.string(),
    steps: v.array(workspacePrepStepValidator),
    depsFingerprint: v.optional(v.string()),
    stack: v.optional(v.string()),
    componentCount: v.optional(v.number()),
    stylePaths: v.optional(v.array(v.string())),
    discoveredProviders: v.optional(v.array(v.string())),
    lastErrorCode: v.optional(v.string()),
    lastErrorMessage: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    let resolvedActingUserId = args.actingUserId;
    if (resolvedActingUserId === undefined) {
      const identity = await ctx.auth.getUserIdentity();
      if (identity) {
        const user = await requireUnscopedUser(ctx);
        resolvedActingUserId = user._id;
      }
    }
    assertServiceSecret(args.serviceSecret, { userlessAgent: resolvedActingUserId === undefined });
    if (await getSessionProjectScope(ctx)) fail("FORBIDDEN");

    const row = await ctx.db.get(args.preparationId);
    if (!row || row.projectId !== args.projectId) fail("PREPARATION_NOT_FOUND");
    if (resolvedActingUserId !== undefined && row.ownerId !== resolvedActingUserId) {
      fail("PROJECT_FORBIDDEN");
    }

    const time = now();
    await ctx.db.patch(row._id, {
      state: args.state,
      progressPct: Math.max(0, Math.min(100, Math.round(args.progressPct))),
      stepMessage: args.stepMessage,
      steps: args.steps,
      ...(args.depsFingerprint !== undefined ? { depsFingerprint: args.depsFingerprint } : {}),
      ...(args.stack !== undefined ? { stack: args.stack } : {}),
      ...(args.componentCount !== undefined ? { componentCount: args.componentCount } : {}),
      ...(args.stylePaths !== undefined ? { stylePaths: args.stylePaths } : {}),
      ...(args.discoveredProviders !== undefined ? { discoveredProviders: args.discoveredProviders } : {}),
      ...(args.lastErrorCode !== undefined ? { lastErrorCode: args.lastErrorCode } : {}),
      ...(args.lastErrorMessage !== undefined ? { lastErrorMessage: args.lastErrorMessage } : {}),
      ...(args.retryable !== undefined ? { retryable: args.retryable } : {}),
      ...(args.state === "ready" || args.state === "failed" ? { completedAt: time } : {}),
      updatedAt: time,
    });
    return (await ctx.db.get(row._id))!;
  },
});

