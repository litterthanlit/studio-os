/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertServiceSecret, canWriteProject, now } from "./authHelpers";
import { stepsWithTokenClaimed } from "../lib/engine/continuation-token";

/**
 * Generation runs (master plan 1.1, absorbing the 0.10 agentRuns). Callers authenticate like the canvas functions:
 * service secret (+ optional acting owner) for agent tokens, otherwise the
 * signed-in project owner.
 */

const MAX_PROGRESS_ROWS = 60;
const MAX_RESULT_BYTES = 512 * 1024;
/** Safe headroom below Convex's 1 MiB (1,048,576 byte) per-document cap. */
const MAX_DOCUMENT_BYTES = 900 * 1024;

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized ? utf8Encoder.encode(serialized).length : 0;
}

function stripStepCheckpoints(steps: Doc<"generationRuns">["steps"]): Doc<"generationRuns">["steps"] {
  return steps.map((step: any) => {
    if (step.checkpoint === undefined) return step;
    const meta = { ...step };
    delete meta.checkpoint;
    return meta;
  });
}

function stripSectionOutputs(outputs: Doc<"generationRuns">["outputs"]): Doc<"generationRuns">["outputs"] {
  return outputs.filter((output: any) => output?.kind !== "section");
}

function stripInlineInputReferences(input: unknown): { next: unknown; changed: boolean } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { next: input, changed: false };
  }
  const refs = (input as { references?: unknown }).references;
  if (!Array.isArray(refs)) return { next: input, changed: false };
  let changed = false;
  const nextRefs = refs.map((ref: any) => {
    if (ref && typeof ref === "object" && typeof ref.url === "string" && ref.url.startsWith("data:")) {
      changed = true;
      return { ...ref, url: "" };
    }
    return ref;
  });
  if (!changed) return { next: input, changed: false };
  return { next: { ...(input as Record<string, unknown>), references: nextRefs }, changed: true };
}

function stripResultDebug(result: unknown): { next: unknown; changed: boolean } {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { next: result, changed: false };
  }
  if (!("v6Debug" in (result as Record<string, unknown>))) {
    return { next: result, changed: false };
  }
  const rest = { ...(result as Record<string, unknown>) };
  delete rest.v6Debug;
  return { next: rest, changed: true };
}

const runStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("complete"),
  v.literal("partial"),
  v.literal("failed"),
);

const access = {
  serviceSecret: v.optional(v.string()),
  actingUserId: v.optional(v.id("users")),
};

async function authorizeProject(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  args: { serviceSecret?: string; actingUserId?: Id<"users"> },
): Promise<Doc<"projects">> {
  if (args.serviceSecret) {
    assertServiceSecret(args.serviceSecret, { userlessAgent: !args.actingUserId });
    const project = await ctx.db.get(projectId);
    if (!project || project.status === "deleted") throw new ConvexError({ code: "PROJECT_NOT_FOUND" });
    if (args.actingUserId && project.ownerId !== args.actingUserId) {
      throw new ConvexError({ code: "PROJECT_FORBIDDEN" });
    }
    return project;
  }
  const { project } = await canWriteProject(ctx, projectId);
  return project;
}

const runKind = v.union(
  v.literal("screen"),
  v.literal("screen-set"),
  v.literal("section"),
  v.literal("restyle"),
  v.literal("stress-test"),
  v.literal("benchmark"),
);

const stepStatus = v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("failed"));

function toRecord(run: Doc<"generationRuns">) {
  return {
    runId: run._id,
    projectId: run.projectId,
    kind: run.kind,
    status: run.status,
    briefId: run.briefId ?? null,
    inputHash: run.inputHash,
    input: run.input ?? null,
    steps: run.steps,
    progress: run.progress,
    outputs: run.outputs,
    result: run.result ?? null,
    error: run.error ?? null,
    missingScreenIds: run.missing ?? [],
    costMicros: run.costMicros ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    completedAt: run.completedAt ?? null,
  };
}

export const create = mutation({
  args: {
    projectId: v.id("projects"),
    kind: runKind,
    input: v.any(),
    inputHash: v.optional(v.string()),
    briefId: v.optional(v.id("designBriefs")),
    stepKeys: v.optional(v.array(v.string())),
    ...access,
  },
  returns: v.id("generationRuns"),
  handler: async (ctx, args) => {
    const project = await authorizeProject(ctx, args.projectId, args);
    const time = now();
    const doc = {
      ownerId: project.ownerId,
      projectId: args.projectId,
      kind: args.kind,
      ...(args.briefId ? { briefId: args.briefId } : {}),
      inputHash: args.inputHash ?? "",
      status: "queued" as const,
      input: args.input,
      steps: (args.stepKeys ?? []).map((key) => ({ key, status: "pending" as const })),
      progress: [{ step: "queued", at: time }],
      outputs: [],
      createdAt: time,
      updatedAt: time,
    };
    if (utf8ByteLength(doc) > MAX_DOCUMENT_BYTES) {
      throw new ConvexError({ code: "RUN_DOCUMENT_TOO_LARGE" });
    }
    return await ctx.db.insert("generationRuns", doc);
  },
});

export const update = mutation({
  args: {
    runId: v.id("generationRuns"),
    status: v.optional(runStatus),
    stepKey: v.optional(v.string()),
    stepStatus: v.optional(stepStatus),
    checkpoint: v.optional(v.any()),
    output: v.optional(v.object({ kind: v.string(), ref: v.string(), data: v.optional(v.any()) })),
    costMicros: v.optional(v.number()),
    step: v.optional(v.string()),
    detail: v.optional(v.string()),
    result: v.optional(v.any()),
    error: v.optional(v.string()),
    missingScreenIds: v.optional(v.array(v.string())),
    ifRunningStaleBefore: v.optional(v.number()),
    ...access,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) throw new ConvexError({ code: "RUN_NOT_FOUND" });
    await authorizeProject(ctx, run.projectId, args);
    if (args.ifRunningStaleBefore !== undefined) {
      if (
        (run.status !== "running" && run.status !== "queued") ||
        run.updatedAt > args.ifRunningStaleBefore
      ) {
        return null;
      }
    }
    if (args.result !== undefined && utf8ByteLength(args.result) > MAX_RESULT_BYTES) {
      throw new ConvexError({ code: "RUN_RESULT_TOO_LARGE" });
    }

    const time = now();
    const nextStatus = args.status ?? run.status;
    const isCompleted = nextStatus === "complete" || nextStatus === "partial";
    const isFailed = nextStatus === "failed";
    const patch: Partial<Doc<"generationRuns">> = { updatedAt: time };
    if (args.status) {
      patch.status = args.status;
      if (isCompleted || isFailed) {
        patch.completedAt = time;
      }
    }
    if (args.step) {
      patch.progress = [
        ...run.progress,
        { step: args.step.slice(0, 80), at: time, ...(args.detail ? { detail: args.detail.slice(0, 500) } : {}) },
      ].slice(-MAX_PROGRESS_ROWS);
    }
    if (args.result !== undefined) patch.result = args.result;
    if (args.error !== undefined) patch.error = args.error.slice(0, 2000);
    if (args.missingScreenIds) patch.missing = args.missingScreenIds.slice(0, 20);
    if (args.costMicros !== undefined) patch.costMicros = args.costMicros;

    let nextSteps = run.steps;
    let stepsChanged = false;
    if (args.stepKey && args.stepStatus) {
      const steps = run.steps.some((step: any) => step.key === args.stepKey)
        ? run.steps
        : [...run.steps, { key: args.stepKey, status: "pending" as const }];
      nextSteps = steps.map((step: any) =>
        step.key !== args.stepKey
          ? step
          : {
              ...step,
              status: args.stepStatus!,
              ...(args.stepStatus === "running" ? { startedAt: time } : {}),
              ...(args.stepStatus === "done" || args.stepStatus === "failed" ? { endedAt: time } : {}),
              ...(args.checkpoint !== undefined ? { checkpoint: args.checkpoint } : {}),
              ...(args.stepStatus === "failed" && args.error ? { error: args.error.slice(0, 500) } : {}),
            },
      );
      stepsChanged = true;
    }

    let nextOutputs = run.outputs;
    let outputsChanged = false;
    if (args.output) {
      const outputs = run.outputs.filter((output: any) => output.ref !== args.output!.ref);
      nextOutputs = [...outputs, args.output].slice(-60);
      outputsChanged = true;
    }

    // When writing terminal result, strip heavy checkpoint blobs and redundant streamed
    // section outputs so checkpoints + streamed previews + final result never collide with
    // Convex's 1 MiB document cap. Failed runs keep step checkpoints when under budget so
    // resume can still skip completed steps.
    if (args.result !== undefined && isCompleted) {
      if (nextSteps.some((step: any) => step.checkpoint !== undefined)) {
        nextSteps = stripStepCheckpoints(nextSteps);
        stepsChanged = true;
      }
      const prunedOutputs = stripSectionOutputs(nextOutputs);
      if (prunedOutputs.length !== nextOutputs.length) {
        nextOutputs = prunedOutputs;
        outputsChanged = true;
      }
    } else if (args.result !== undefined && isFailed) {
      const prunedOutputs = stripSectionOutputs(nextOutputs);
      if (prunedOutputs.length !== nextOutputs.length) {
        nextOutputs = prunedOutputs;
        outputsChanged = true;
      }
    }

    if (stepsChanged) patch.steps = nextSteps;
    if (outputsChanged) patch.outputs = nextOutputs;

    const projectedSize = () => utf8ByteLength({ ...run, ...patch });
    if (projectedSize() > MAX_DOCUMENT_BYTES) {
      if (
        !isCompleted &&
        !isFailed &&
        args.output?.kind === "section" &&
        args.stepKey === undefined &&
        args.result === undefined
      ) {
        // Live-build section preview would push the run over budget; drop the preview write.
        delete patch.outputs;
      } else {
        const prunedOutputs = stripSectionOutputs(nextOutputs);
        if (prunedOutputs.length !== nextOutputs.length) {
          nextOutputs = prunedOutputs;
          patch.outputs = nextOutputs;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES && isFailed) {
        const strippedDebug = stripResultDebug(patch.result ?? run.result);
        if (strippedDebug.changed) {
          patch.result = strippedDebug.next;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES && (isCompleted || isFailed)) {
        if (nextSteps.some((step: any) => step.checkpoint !== undefined)) {
          nextSteps = stripStepCheckpoints(nextSteps);
          patch.steps = nextSteps;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES && isCompleted) {
        const strippedInput = stripInlineInputReferences(patch.input ?? run.input);
        if (strippedInput.changed) {
          patch.input = strippedInput.next;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES) {
        throw new ConvexError({ code: "RUN_DOCUMENT_TOO_LARGE" });
      }
    }

    await ctx.db.patch(args.runId, patch);
    return null;
  },
});

/**
 * Atomically claim a failed run for resume (failed → running) in one transaction so concurrent
 * resume requests cannot launch duplicate pipelines.
 */
export const claimResume = mutation({
  args: {
    runId: v.id("generationRuns"),
    ...access,
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) throw new ConvexError({ code: "RUN_NOT_FOUND" });
    await authorizeProject(ctx, run.projectId, args);
    if (run.status !== "failed") return false;
    const time = now();
    await ctx.db.patch(args.runId, {
      status: "running",
      error: undefined,
      completedAt: undefined,
      updatedAt: time,
      progress: [...run.progress, { step: "resuming", at: time }].slice(-MAX_PROGRESS_ROWS),
    });
    return true;
  },
});

/**
 * Consume a run's continuation token. One mutation is one transaction, so when the server's own
 * hand-off and the editor's pickup present the same token at once, exactly one gets true.
 */
export const claimContinuation = mutation({
  args: {
    runId: v.id("generationRuns"),
    token: v.string(),
    ...access,
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) throw new ConvexError({ code: "RUN_NOT_FOUND" });
    await authorizeProject(ctx, run.projectId, args);
    const time = now();
    const steps = stepsWithTokenClaimed(run, args.token, time);
    if (!steps) return false;
    await ctx.db.patch(args.runId, { steps, updatedAt: time });
    return true;
  },
});

export const get = query({
  args: {
    runId: v.id("generationRuns"),
    ...access,
  },
  returns: v.union(v.null(), v.any()),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    await authorizeProject(ctx, run.projectId, args);
    return toRecord(run);
  },
});
