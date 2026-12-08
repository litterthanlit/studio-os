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
/** Safe inline result ceiling (leaves headroom below `MAX_DOCUMENT_BYTES` for run metadata/input). */
const MAX_INLINE_RESULT_BYTES = 750 * 1024;
/** Safe headroom below Convex's 1 MiB (1,048,576 byte) per-document cap. */
const MAX_DOCUMENT_BYTES = 900 * 1024;
/** Per-chunk ceiling for offloaded rows in `generationRunCheckpoints` (safely under 1 MiB). */
const MAX_CHECKPOINT_CHUNK_BYTES = 700 * 1024;
/** Total offloaded checkpoint/result budget per run (well under Convex's query return / transaction read caps). */
const MAX_RUN_OFFLOADED_CHECKPOINT_BYTES = 4 * 1024 * 1024;
/** Total result budget per run (inline up to `MAX_INLINE_RESULT_BYTES`, offloaded up to 4 MiB). */
const MAX_RESULT_BYTES = MAX_RUN_OFFLOADED_CHECKPOINT_BYTES;
/** Skip offloading tiny checkpoints that would not meaningfully shrink the run document. */
const MIN_OFFLOAD_CHECKPOINT_BYTES = 256;
/** Reserved `stepKey` in `generationRunCheckpoints` for offloaded terminal results. */
const RESULT_OFFLOAD_STEP_KEY = "__result__";

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized ? utf8Encoder.encode(serialized).length : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function splitStringByUtf8Bytes(str: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < str.length) {
    let end = Math.min(str.length, start + maxBytes);
    if (end < str.length) {
      const prev = str.charCodeAt(end - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) end -= 1;
    }
    let slice = str.slice(start, end);
    let bytes = utf8Encoder.encode(slice).length;
    while (bytes > maxBytes && end > start + 1) {
      const ratio = maxBytes / bytes;
      end = Math.max(start + 1, start + Math.floor((end - start) * ratio * 0.95));
      if (end < str.length) {
        const prev = str.charCodeAt(end - 1);
        if (prev >= 0xd800 && prev <= 0xdbff) end -= 1;
      }
      slice = str.slice(start, end);
      bytes = utf8Encoder.encode(slice).length;
    }
    chunks.push(slice);
    start = end;
  }
  return chunks;
}

type PreparedOffload = {
  stepKey: string;
  encoding: "raw" | "json-chunks";
  payloads: unknown[];
  byteSize: number;
  inlineMeta?: { continuations?: number; token?: string };
};

function prepareOffloadedCheckpoint(stepKey: string, checkpoint: unknown): PreparedOffload | null {
  let inlineMeta: { continuations?: number; token?: string } | undefined;
  let storedValue = checkpoint;
  if (isPlainObject(checkpoint)) {
    const continuations = typeof checkpoint.continuations === "number" ? checkpoint.continuations : undefined;
    const token = typeof checkpoint.token === "string" ? checkpoint.token : undefined;
    if (continuations !== undefined || token !== undefined) {
      inlineMeta = {
        ...(continuations !== undefined ? { continuations } : {}),
        ...(token !== undefined ? { token } : {}),
      };
    }
    if ("token" in checkpoint) {
      const clone = { ...checkpoint };
      delete clone.token;
      storedValue = clone;
    }
  }

  const rawBytes = utf8ByteLength(storedValue);
  if (rawBytes <= MAX_CHECKPOINT_CHUNK_BYTES) {
    return {
      stepKey,
      encoding: "raw",
      payloads: [storedValue],
      byteSize: rawBytes,
      inlineMeta,
    };
  }

  const serialized = JSON.stringify(storedValue);
  if (serialized === undefined) return null;
  const serializedBytes = utf8Encoder.encode(serialized).length;
  if (serializedBytes > MAX_RUN_OFFLOADED_CHECKPOINT_BYTES) return null;

  return {
    stepKey,
    encoding: "json-chunks",
    payloads: splitStringByUtf8Bytes(serialized, MAX_CHECKPOINT_CHUNK_BYTES),
    byteSize: serializedBytes,
    inlineMeta,
  };
}

function prepareOffloadedResult(result: unknown): PreparedOffload | null {
  const rawBytes = utf8ByteLength(result);
  if (rawBytes > MAX_RESULT_BYTES) return null;
  if (rawBytes <= MAX_CHECKPOINT_CHUNK_BYTES) {
    return {
      stepKey: RESULT_OFFLOAD_STEP_KEY,
      encoding: "raw",
      payloads: [result],
      byteSize: rawBytes,
    };
  }

  const serialized = JSON.stringify(result);
  if (serialized === undefined) return null;
  const serializedBytes = utf8Encoder.encode(serialized).length;
  if (serializedBytes > MAX_RESULT_BYTES) return null;

  return {
    stepKey: RESULT_OFFLOAD_STEP_KEY,
    encoding: "json-chunks",
    payloads: splitStringByUtf8Bytes(serialized, MAX_CHECKPOINT_CHUNK_BYTES),
    byteSize: serializedBytes,
  };
}

function decodeOffloadedRows(
  rows: Doc<"generationRunCheckpoints">[] | undefined,
): { ok: true; value: unknown } | { ok: false } {
  if (!rows || rows.length === 0) return { ok: false };
  rows.sort((a, b) => a.chunkIndex - b.chunkIndex);
  const first = rows[0]!;
  if (rows.length !== first.chunkCount) return { ok: false };
  try {
    const value =
      first.encoding === "raw"
        ? first.payload
        : JSON.parse(rows.map((entry) => String(entry.payload ?? "")).join(""));
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function stripStepCheckpoints(steps: Doc<"generationRuns">["steps"]): Doc<"generationRuns">["steps"] {
  return steps.map((step: any) => {
    if (step.checkpoint === undefined && step.checkpointOffloaded === undefined) return step;
    const meta = { ...step };
    delete meta.checkpoint;
    delete meta.checkpointOffloaded;
    return meta;
  });
}

async function hydrateOffloadedRun(
  ctx: QueryCtx,
  run: Doc<"generationRuns">,
): Promise<{ steps: Doc<"generationRuns">["steps"]; result: any }> {
  const hasOffloadedSteps = run.steps.some((step: any) => step.checkpointOffloaded === true);
  const hasOffloadedResult = run.resultOffloaded === true;
  if (!hasOffloadedSteps && !hasOffloadedResult) {
    return { steps: run.steps, result: run.result ?? null };
  }
  const rows = await ctx.db
    .query("generationRunCheckpoints")
    .withIndex("by_run", (q) => q.eq("runId", run._id))
    .collect();
  const byStep = new Map<string, Doc<"generationRunCheckpoints">[]>();
  for (const row of rows) {
    const list = byStep.get(row.stepKey);
    if (list) list.push(row);
    else byStep.set(row.stepKey, [row]);
  }

  const steps = hasOffloadedSteps
    ? run.steps.map((step: any) => {
        if (step.checkpointOffloaded !== true) return step;
        const rest = { ...step };
        delete rest.checkpointOffloaded;
        const decoded = decodeOffloadedRows(byStep.get(step.key));
        if (!decoded.ok) return rest;
        const raw = decoded.value;
        if (isPlainObject(raw)) {
          const hydrated: Record<string, unknown> = { ...raw };
          delete hydrated.token;
          if (isPlainObject(step.checkpoint)) {
            if (typeof step.checkpoint.continuations === "number") {
              hydrated.continuations = step.checkpoint.continuations;
            }
            if (typeof step.checkpoint.token === "string") {
              hydrated.token = step.checkpoint.token;
            }
          }
          return { ...rest, checkpoint: hydrated };
        }
        return { ...rest, checkpoint: raw };
      })
    : run.steps;

  let result: any = run.result ?? null;
  if (hasOffloadedResult) {
    const decoded = decodeOffloadedRows(byStep.get(RESULT_OFFLOAD_STEP_KEY));
    result = decoded.ok ? decoded.value : null;
  }

  return { steps, result };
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

function toRecord(
  run: Doc<"generationRuns">,
  steps: Doc<"generationRuns">["steps"] = run.steps,
  result: any = run.result ?? null,
) {
  return {
    runId: run._id,
    projectId: run.projectId,
    kind: run.kind,
    status: run.status,
    briefId: run.briefId ?? null,
    inputHash: run.inputHash,
    input: run.input ?? null,
    steps,
    progress: run.progress,
    outputs: run.outputs,
    result: result ?? null,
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
    if (args.stepKey === RESULT_OFFLOAD_STEP_KEY) {
      throw new ConvexError({ code: "INVALID_STEP_KEY" });
    }
    const resultBytes = args.result !== undefined ? utf8ByteLength(args.result) : 0;
    if (args.result !== undefined && resultBytes > MAX_RESULT_BYTES) {
      throw new ConvexError({ code: "RUN_RESULT_TOO_LARGE" });
    }

    const time = now();
    const nextStatus = args.status ?? run.status;
    const isCompleted = nextStatus === "complete" || nextStatus === "partial";
    const isFailed = nextStatus === "failed";
    const hadOffloadedCheckpoints = run.steps.some((step: any) => step.checkpointOffloaded === true);
    const hadOffloadedResult = run.resultOffloaded === true;
    const replacedOffloadedStepKeys = new Set<string>();
    const pendingStepOffloads: PreparedOffload[] = [];
    let pendingResultOffload: PreparedOffload | null = null;
    let clearAllOffloaded = false;
    let clearStepOffloads = false;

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
    if (args.result !== undefined) {
      patch.result = args.result;
      if (hadOffloadedResult) {
        patch.resultOffloaded = undefined;
        replacedOffloadedStepKeys.add(RESULT_OFFLOAD_STEP_KEY);
      }
    }
    if (args.error !== undefined) patch.error = args.error.slice(0, 2000);
    if (args.missingScreenIds) patch.missing = args.missingScreenIds.slice(0, 20);
    if (args.costMicros !== undefined) patch.costMicros = args.costMicros;

    let nextSteps = run.steps;
    let stepsChanged = false;
    if (args.stepKey && args.stepStatus) {
      const steps = run.steps.some((step: any) => step.key === args.stepKey)
        ? run.steps
        : [...run.steps, { key: args.stepKey, status: "pending" as const }];
      nextSteps = steps.map((step: any) => {
        if (step.key !== args.stepKey) return step;
        const updated: Record<string, unknown> = {
          ...step,
          status: args.stepStatus!,
          ...(args.stepStatus === "running" ? { startedAt: time } : {}),
          ...(args.stepStatus === "done" || args.stepStatus === "failed" ? { endedAt: time } : {}),
          ...(args.stepStatus === "failed" && args.error ? { error: args.error.slice(0, 500) } : {}),
        };
        if (args.checkpoint !== undefined) {
          if (step.checkpointOffloaded === true) {
            replacedOffloadedStepKeys.add(args.stepKey!);
          }
          updated.checkpoint = args.checkpoint;
          delete updated.checkpointOffloaded;
        }
        return updated as Doc<"generationRuns">["steps"][number];
      });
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
    // Convex's 1 MiB document cap. Failed runs keep step checkpoints (offloading large ones
    // to `generationRunCheckpoints` if needed) so resume can still skip completed steps.
    if (args.result !== undefined && isCompleted) {
      if (nextSteps.some((step: any) => step.checkpoint !== undefined || step.checkpointOffloaded === true)) {
        nextSteps = stripStepCheckpoints(nextSteps);
        stepsChanged = true;
      }
      if (hadOffloadedCheckpoints || hadOffloadedResult) {
        clearAllOffloaded = true;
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

    // Results above the safe inline ceiling (e.g. >750 KiB multi-screen editor results)
    // offload into `generationRunCheckpoints` under `__result__`, keeping the run row small.
    if (args.result !== undefined && resultBytes > MAX_INLINE_RESULT_BYTES) {
      const preparedResult = prepareOffloadedResult(args.result);
      if (!preparedResult) {
        throw new ConvexError({ code: "RUN_RESULT_TOO_LARGE" });
      }
      pendingResultOffload = preparedResult;
      patch.result = undefined;
      patch.resultOffloaded = true;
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

      if (projectedSize() > MAX_DOCUMENT_BYTES && isFailed && !pendingResultOffload) {
        const currentInlineResult =
          "result" in patch ? patch.result : run.resultOffloaded ? undefined : run.result;
        const strippedDebug = stripResultDebug(currentInlineResult);
        if (strippedDebug.changed) {
          patch.result = strippedDebug.next;
        }
      }

      // Offload large in-progress (or resumable failed) step checkpoints into
      // `generationRunCheckpoints` before rejecting, so large checkpoints (e.g. ~940 KiB
      // or multi-screen sets) never fail generation before final terminal cleanup runs.
      if (projectedSize() > MAX_DOCUMENT_BYTES && !isCompleted) {
        const candidates = nextSteps
          .map((step: any, index: number) => ({
            index,
            key: step.key as string,
            checkpoint: step.checkpoint,
            bytes:
              step.checkpoint !== undefined && step.checkpointOffloaded !== true
                ? utf8ByteLength(step.checkpoint)
                : 0,
          }))
          .filter((entry) => entry.bytes >= MIN_OFFLOAD_CHECKPOINT_BYTES)
          .sort((a, b) => b.bytes - a.bytes);

        if (candidates.length > 0) {
          const updatedSteps = [...nextSteps];
          for (const candidate of candidates) {
            if (projectedSize() <= MAX_DOCUMENT_BYTES) break;
            const prepared = prepareOffloadedCheckpoint(candidate.key, candidate.checkpoint);
            if (!prepared) break;
            pendingStepOffloads.push(prepared);
            const currentStep = { ...(updatedSteps[candidate.index] as Record<string, unknown>) };
            if (prepared.inlineMeta) {
              currentStep.checkpoint = prepared.inlineMeta;
            } else {
              delete currentStep.checkpoint;
            }
            currentStep.checkpointOffloaded = true;
            updatedSteps[candidate.index] = currentStep as Doc<"generationRuns">["steps"][number];
            nextSteps = updatedSteps;
            patch.steps = nextSteps;
          }
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES && (isCompleted || isFailed)) {
        pendingStepOffloads.length = 0;
        if (nextSteps.some((step: any) => step.checkpoint !== undefined || step.checkpointOffloaded === true)) {
          nextSteps = stripStepCheckpoints(nextSteps);
          patch.steps = nextSteps;
        }
        if (hadOffloadedCheckpoints) {
          if (isCompleted) clearAllOffloaded = true;
          else clearStepOffloads = true;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES && isCompleted) {
        const strippedInput = stripInlineInputReferences(patch.input ?? run.input);
        if (strippedInput.changed) {
          patch.input = strippedInput.next;
        }
      }

      // If an inline result (<= 750 KiB) still pushes the post-pruned document over 900 KiB,
      // offload the result into `generationRunCheckpoints` so completion never fails unnecessarily.
      if (projectedSize() > MAX_DOCUMENT_BYTES && !pendingResultOffload) {
        const inlineResult =
          "result" in patch ? patch.result : run.resultOffloaded ? undefined : run.result;
        if (inlineResult !== undefined) {
          const preparedResult = prepareOffloadedResult(inlineResult);
          if (!preparedResult) {
            throw new ConvexError({ code: "RUN_RESULT_TOO_LARGE" });
          }
          pendingResultOffload = preparedResult;
          patch.result = undefined;
          patch.resultOffloaded = true;
        }
      }

      if (projectedSize() > MAX_DOCUMENT_BYTES) {
        throw new ConvexError({ code: "RUN_DOCUMENT_TOO_LARGE" });
      }
    }

    // Apply `generationRunCheckpoints` updates only after all budget checks succeed
    // so neither Convex nor offline fakes can ever observe partial overflow rows on failure.
    const allPendingOffloads = pendingResultOffload
      ? [...pendingStepOffloads, pendingResultOffload]
      : pendingStepOffloads;
    if (
      clearAllOffloaded ||
      clearStepOffloads ||
      replacedOffloadedStepKeys.size > 0 ||
      allPendingOffloads.length > 0
    ) {
      const existingOffloaded =
        hadOffloadedCheckpoints || hadOffloadedResult || allPendingOffloads.length > 0
          ? await ctx.db
              .query("generationRunCheckpoints")
              .withIndex("by_run", (q) => q.eq("runId", args.runId))
              .collect()
          : [];
      const pendingKeys = new Set(allPendingOffloads.map((entry) => entry.stepKey));
      const rowsToDelete = clearAllOffloaded
        ? existingOffloaded
        : existingOffloaded.filter(
            (row) =>
              (clearStepOffloads && row.stepKey !== RESULT_OFFLOAD_STEP_KEY) ||
              replacedOffloadedStepKeys.has(row.stepKey) ||
              pendingKeys.has(row.stepKey),
          );
      if (allPendingOffloads.length > 0) {
        const deleteIds = new Set(rowsToDelete.map((row) => row._id));
        const keptBytes = existingOffloaded
          .filter((row) => !deleteIds.has(row._id))
          .reduce((sum, row) => sum + utf8ByteLength(row.payload), 0);
        const addedBytes = allPendingOffloads.reduce((sum, entry) => sum + entry.byteSize, 0);
        if (keptBytes + addedBytes > MAX_RUN_OFFLOADED_CHECKPOINT_BYTES) {
          throw new ConvexError({
            code: pendingResultOffload ? "RUN_RESULT_TOO_LARGE" : "RUN_DOCUMENT_TOO_LARGE",
          });
        }
      }
      for (const row of rowsToDelete) {
        await ctx.db.delete(row._id);
      }
      for (const entry of allPendingOffloads) {
        for (let chunkIndex = 0; chunkIndex < entry.payloads.length; chunkIndex++) {
          await ctx.db.insert("generationRunCheckpoints", {
            ownerId: run.ownerId,
            projectId: run.projectId,
            runId: args.runId,
            stepKey: entry.stepKey,
            chunkIndex,
            chunkCount: entry.payloads.length,
            encoding: entry.encoding,
            payload: entry.payloads[chunkIndex],
            updatedAt: time,
          });
        }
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
    const { steps, result } = await hydrateOffloadedRun(ctx, run);
    return toRecord(run, steps, result);
  },
});
