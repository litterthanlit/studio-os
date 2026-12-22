// lib/engine/pipeline.ts
// Runs the design pipeline for one generation run. Steps checkpoint into the
// run (as JSON strings, so deep DesignNode trees never hit Convex's value
// nesting limit); a resumed run skips every step already done. Progress rows
// come only from real step events.

import { summarizePerception } from "@/lib/intent/reference-actions";
import { createHash, randomUUID } from "node:crypto";
import { currentModelTelemetryContext, flushModelTelemetry, withModelTelemetryContext } from "@/lib/ai/model-telemetry";
import { screenSetRunStatus } from "@/lib/agent/agent-runs";
import type { RunRecord, RunStatus, RunStore } from "./run-store";
import { analyzeReferences } from "./steps/analyzeReferences";
import { buildBrief } from "./steps/buildBrief";
import { compileTaste } from "./steps/compileTaste";
import { generate, GenerationFailedError } from "./steps/generate";
import { persist } from "./steps/persist";
import { resolveAssets } from "./steps/resolveAssets";
import { verify } from "./steps/verify";
import {
  ContinueRunError,
  ENGINE_STEPS,
  type EngineCheckpoints,
  type EngineDeps,
  type EngineInput,
  type EngineStep,
  type EngineStepKey,
} from "./types";

const STEPS = [resolveAssets, analyzeReferences, buildBrief, compileTaste, generate, verify, persist] as EngineStep<EngineStepKey>[];

type StoredCheckpoint = {
  json: string;
  /** In-progress checkpoints only: how many times the run has handed this step to a new invocation. */
  continuations?: number;
  /** In-progress checkpoints only: one-time token the next invocation must present. */
  token?: string;
};

/** Hand-offs per step before the run fails instead (a 6-screen plan with retries needs at most 12). */
export const MAX_CONTINUATIONS = 14;
/** Target budget for serialized editor results before shedding non-essential debug/compiledCode/analyses metadata (inline up to 750 KiB, offloaded up to 4 MiB in generationRuns). */
const MAX_EDITOR_RESULT_BYTES = 500 * 1024;
/** Target budget before stripping non-essential debug/compiledCode fields from persisted `generate` checkpoints. */
const MAX_COMPACT_GENERATE_CHECKPOINT_BYTES = 400 * 1024;
/** Cap on failure debug metadata so failure updates never trip generationRuns result size caps. */
const MAX_FAILURE_DEBUG_BYTES = 64 * 1024;

function encodeCheckpoint(value: unknown): StoredCheckpoint {
  return { json: JSON.stringify(value) };
}

export function encodeStepCheckpoint(key: EngineStepKey, value: unknown): StoredCheckpoint {
  if (key === "resolveAssets" && value && typeof value === "object") {
    const assets = (value as { assets?: Array<{ url?: string; [k: string]: unknown }> }).assets;
    if (Array.isArray(assets)) {
      // Strip inline data: URIs from the persisted checkpoint; they are re-hydrated
      // from input.references on resume so a single run doc never stores base64 payloads twice.
      return encodeCheckpoint({
        ...(value as Record<string, unknown>),
        assets: assets.map((asset) =>
          typeof asset.url === "string" && asset.url.startsWith("data:")
            ? { ...asset, url: "" }
            : asset,
        ),
      });
    }
  }
  const encoded = encodeCheckpoint(value);
  if (
    key === "generate" &&
    value &&
    typeof value === "object" &&
    Buffer.byteLength(encoded.json, "utf8") > MAX_COMPACT_GENERATE_CHECKPOINT_BYTES
  ) {
    const gen = value as { kind?: unknown; result?: Record<string, unknown> };
    if (gen.kind === "screen" && gen.result && typeof gen.result === "object") {
      let result: Record<string, unknown> = gen.result;
      let compacted = encoded;
      if ("v6Debug" in result) {
        const rest = { ...result };
        delete rest.v6Debug;
        result = rest;
        compacted = encodeCheckpoint({ ...gen, result });
      }
      if (
        Buffer.byteLength(compacted.json, "utf8") > MAX_COMPACT_GENERATE_CHECKPOINT_BYTES &&
        Array.isArray(result.variants)
      ) {
        result = {
          ...result,
          variants: (result.variants as Array<Record<string, unknown>>).map((variant) => {
            if (!variant || typeof variant !== "object" || !("compiledCode" in variant)) return variant;
            const rest = { ...variant };
            delete rest.compiledCode;
            return rest;
          }),
        };
        compacted = encodeCheckpoint({ ...gen, result });
      }
      return compacted;
    }
  }
  return encoded;
}

function decodeCheckpoint(value: unknown): unknown {
  if (value && typeof value === "object" && typeof (value as StoredCheckpoint).json === "string") {
    return JSON.parse((value as StoredCheckpoint).json);
  }
  return undefined;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function engineInputHash(input: EngineInput): string {
  return createHash("sha256").update(stableStringify(input)).digest("hex");
}

export { pendingContinuation } from "./continuation-token";

/** Checkpoints of completed steps, decoded (re-hydrating stripped inline reference URLs from input). */
export function checkpointsFromRun(
  run: Pick<RunRecord, "steps">,
  input?: Pick<EngineInput, "references">,
): EngineCheckpoints {
  const checkpoints: EngineCheckpoints = {};
  for (const step of run.steps ?? []) {
    if (step.status !== "done") continue;
    const decoded = decodeCheckpoint(step.checkpoint);
    if (decoded !== undefined) (checkpoints as Record<string, unknown>)[step.key] = decoded;
  }
  if (checkpoints.resolveAssets?.assets && input?.references?.length) {
    const byId = new Map(input.references.map((ref) => [ref.id, ref.url]));
    const byHash = new Map<string, string>();
    for (const ref of input.references) {
      if (ref.contentHash) byHash.set(ref.contentHash, ref.url);
      if (typeof ref.url === "string" && ref.url.length > 0) {
        byHash.set(createHash("sha256").update(ref.url).digest("hex"), ref.url);
      }
    }
    checkpoints.resolveAssets = {
      assets: checkpoints.resolveAssets.assets.map((asset) =>
        asset.url
          ? asset
          : { ...asset, url: byId.get(asset.id) ?? byHash.get(asset.hash) ?? "" },
      ),
    };
  }
  return checkpoints;
}

function designStateSummary(checkpoints: EngineCheckpoints) {
  const taste = checkpoints.compileTaste;
  return {
    tasteSource: taste?.sources.tasteProfile ?? "none",
    tokensSource: taste?.sources.designTokens ?? "default",
    archetype: taste?.tasteProfile?.archetypeMatch ?? null,
  };
}

/** Result body: agents get the canvas summary (as before 1.2); the editor gets the trees to apply. */
export function buildRunResult(input: EngineInput, checkpoints: EngineCheckpoints): Record<string, unknown> {
  const generated = checkpoints.generate!;
  const brief = checkpoints.buildBrief!;
  const taste = checkpoints.compileTaste!;
  const saved = checkpoints.persist ?? {};

  // The editor and benchmarks apply / score the trees themselves.
  if (input.target !== "agent") {
    const payload: Record<string, unknown> = {
      kind: generated.kind,
      siteName: generated.result.siteName,
      variants:
        generated.kind === "screen"
          ? generated.result.variants
          : generated.result.screens.map((screen) => ({
              id: screen.id,
              name: screen.name,
              pageTree: screen.pageTree,
              screenRole: screen.screenRole,
              screenPurpose: screen.screenPurpose,
            })),
      generationResult: generated.kind === "screen" ? generated.result.generationResult : "v6-screens",
      v6Debug: generated.kind === "screen" ? generated.result.v6Debug : undefined,
      tasteProfile: taste.sources.tasteProfile === "extracted" && taste.tasteProfile
        ? { ...taste.tasteProfile, referenceCacheKey: brief.cacheKey }
        : taste.tasteProfile,
      designTokens: taste.designTokens,
      sources: taste.sources,
      ...(taste.degraded ? { degraded: taste.degraded } : {}),
      analyses: (checkpoints.analyzeReferences?.analyses ?? []).flatMap((entry) =>
        entry.analysis ? [{ referenceId: entry.referenceId, analysis: entry.analysis }] : [],
      ),
      perceptions: (checkpoints.analyzeReferences?.analyses ?? []).map((entry) => ({
        referenceId: entry.referenceId,
        summary: summarizePerception(entry.perception),
      })),
      brief: {
        references: brief.brief.references,
        conflicts: brief.brief.conflicts,
        questions: brief.brief.questions,
        directives: (brief.directives ?? []).map((d) => ({ dimension: d.dimension, rule: d.rule, provenance: d.provenance })),
      },
      intent: brief.intentClassification,
      breakpoint: brief.breakpoint,
      briefId: brief.briefId ?? null,
      warnings: checkpoints.verify?.warnings ?? [],
    };
    const wrap = () => ({ target: input.target, kind: generated.kind, json: JSON.stringify(payload) });
    let wrapped = wrap();
    if (Buffer.byteLength(JSON.stringify(wrapped), "utf8") > MAX_EDITOR_RESULT_BYTES) {
      delete payload.v6Debug;
      wrapped = wrap();
    }
    if (
      Buffer.byteLength(JSON.stringify(wrapped), "utf8") > MAX_EDITOR_RESULT_BYTES &&
      Array.isArray(payload.variants)
    ) {
      payload.variants = (payload.variants as Array<Record<string, unknown>>).map((variant) => {
        if (!("compiledCode" in variant)) return variant;
        const rest = { ...variant };
        delete rest.compiledCode;
        return rest;
      });
      wrapped = wrap();
    }
    if (Buffer.byteLength(JSON.stringify(wrapped), "utf8") > MAX_EDITOR_RESULT_BYTES) {
      payload.analyses = [];
      payload.perceptions = [];
      wrapped = wrap();
    }
    return wrapped;
  }

  if (generated.kind === "screen") {
    const variant = generated.result.variants[0]!;
    return {
      projectId: input.projectId,
      artboardId: saved.artboardIds?.[0] ?? null,
      revision: saved.revision ?? null,
      siteName: generated.result.siteName,
      generationResult: generated.result.generationResult,
      v6Debug: generated.result.v6Debug,
      designState: designStateSummary(checkpoints),
      briefId: brief.briefId ?? null,
      summary: saved.summary ?? null,
      variant: { id: variant.id, name: variant.name, description: variant.description },
    };
  }
  return {
    projectId: input.projectId,
    revision: saved.revision ?? null,
    siteName: generated.result.siteName,
    generationResult: "v6-screens",
    effectiveArchetype: generated.result.effectiveArchetype,
    designState: designStateSummary(checkpoints),
    briefId: brief.briefId ?? null,
    plan: generated.result.plan,
    screens: generated.result.screens.map((screen, index) => ({
      id: saved.artboardIds?.[index] ?? screen.id,
      planId: screen.id,
      name: screen.name,
      screenRole: screen.screenRole,
      screenPurpose: screen.screenPurpose,
    })),
    summary: saved.summary ?? null,
    applied: saved.applied ?? [],
  };
}

/**
 * Time the steps of one invocation may use. The route's maxDuration is 300 s; the rest is
 * left for the final run update and the response flush.
 */
export const RUN_STEP_BUDGET_MS = 270_000;

export type PipelineOutcome = {
  status: RunStatus;
  result: Record<string, unknown> | null;
  error: string | null;
  failedStep: EngineStepKey | null;
  errorKind: string | null;
  /** Steps executed in this invocation (resumed runs skip completed ones). */
  executed: EngineStepKey[];
  /** False only when persisting the terminal/continuation status update failed. */
  persisted?: boolean;
};

/**
 * Execute (or resume) a run to a terminal status. Never throws. Checkpoints are
 * read from the store, so calling this again after a failure resumes from the
 * failed step.
 */
export async function executePipeline(args: {
  runId: string;
  input: EngineInput;
  deps: EngineDeps;
  /**
   * Starts a fresh serverless invocation that continues this run (POST /api/engine/runs/:id
   * { action: "continue", token }). Without it, steps finish within this invocation.
   */
  continueRun?: (token: string) => Promise<void>;
  /** Explicit invocation deadline (epoch ms); defaults to `Date.now() + RUN_STEP_BUDGET_MS`. */
  deadlineAtMs?: number;
}): Promise<PipelineOutcome> {
  const { runId, input, deps, continueRun } = args;
  const store: RunStore = deps.store;
  const deadlineAtMs = args.deadlineAtMs ?? Date.now() + RUN_STEP_BUDGET_MS;
  const executed: EngineStepKey[] = [];
  const progress = async (step: string, detail?: string) => {
    await store.update(runId, { step, ...(detail ? { detail } : {}) }).catch(() => undefined);
  };

  const existing = await store.get(runId);
  const checkpoints = existing ? checkpointsFromRun(existing, input) : {};
  const savedProgress = (key: string): StoredCheckpoint | undefined => {
    const step = existing?.steps?.find((entry) => entry.key === key && entry.status !== "done");
    const stored = step?.checkpoint as StoredCheckpoint | undefined;
    return typeof stored?.json === "string" ? stored : undefined;
  };
  let lastProgress: { stepKey: string; stored: StoredCheckpoint } | null = null;

  // An enclosing run (e.g. an async agent run wrapping this pipeline) keeps its runId on model calls.
  const telemetryRunId = currentModelTelemetryContext().runId ?? runId;
  return withModelTelemetryContext({ runId: telemetryRunId, projectId: input.projectId }, async () => {
    try {
      const isResuming = Boolean(existing?.steps?.some((s) => s.status === "done"));
      if (isResuming || existing?.status !== "running") {
        await store.update(runId, { status: "running", step: isResuming ? "resumed" : "running" });
      }
      for (const step of STEPS) {
        if ((checkpoints as Record<string, unknown>)[step.key] !== undefined) continue;
        await store.update(runId, { stepKey: step.key, stepStatus: "running" });
        executed.push(step.key);
        const prior = savedProgress(step.key);
        const continuations = prior ? (prior.continuations ?? 0) : 0;
        if (prior) lastProgress = { stepKey: step.key, stored: prior };
        const saveProgress = async (value: unknown) => {
          const stored: StoredCheckpoint = { json: JSON.stringify(value), continuations };
          lastProgress = { stepKey: step.key, stored };
          await store.update(runId, { stepKey: step.key, stepStatus: "running", checkpoint: stored });
        };
        try {
          const output = await step.run({
            runId,
            input,
            deps,
            checkpoints,
            progress,
            deadlineAtMs,
            partial: prior ? JSON.parse(prior.json) : undefined,
            saveProgress,
            continuable: Boolean(continueRun) && continuations < MAX_CONTINUATIONS,
          });
          (checkpoints as Record<string, unknown>)[step.key] = output;
          await store.update(runId, {
            stepKey: step.key,
            stepStatus: "done",
            checkpoint: encodeStepCheckpoint(step.key, output),
          });
        } catch (error) {
          if (error instanceof ContinueRunError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          await store.update(runId, { stepKey: step.key, stepStatus: "failed", error: message });
          throw Object.assign(error instanceof Error ? error : new Error(message), { failedStep: step.key });
        }
      }

      const result = buildRunResult(input, checkpoints);
      const generated = checkpoints.generate!;
      const { status, missingScreenIds } =
        generated.kind === "screen-set"
          ? screenSetRunStatus(generated.result.plan, generated.result.screens)
          : { status: "complete" as const, missingScreenIds: [] as string[] };
      const error =
        status === "partial"
          ? `Missing screens: ${missingScreenIds.join(", ")}`
          : status === "failed"
            ? missingScreenIds.length > 0
              ? `No screens generated (missing: ${missingScreenIds.join(", ")})`
              : "Generation failed"
            : undefined;
      for (const [index, ref] of (generated.kind === "screen"
        ? generated.result.variants.map((variant) => variant.id)
        : generated.result.screens.map((screen) => screen.id)
      ).entries()) {
        await store.update(runId, { output: { kind: generated.kind === "screen" ? "tree" : "screen", ref, data: { index } } }).catch(() => undefined);
      }
      await store.update(runId, { status, step: status, result, missingScreenIds, ...(error ? { error } : {}) });
      return { status, result, error: error ?? null, failedStep: null, errorKind: null, executed, persisted: true };
    } catch (thrown) {
      let error: unknown = thrown;
      if (thrown instanceof ContinueRunError && continueRun && lastProgress) {
        // Hand the rest to a fresh invocation; the token makes a duplicate hand-off a no-op.
        const { stepKey, stored } = lastProgress;
        const token = randomUUID();
        let saved = false;
        try {
          await store.update(runId, {
            stepKey,
            stepStatus: "running",
            checkpoint: { ...stored, continuations: (stored.continuations ?? 0) + 1, token },
            step: "continuing",
            detail: thrown.detail,
          });
          saved = true;
          await continueRun(token);
          return { status: "running", result: null, error: null, failedStep: null, errorKind: null, executed, persisted: true };
        } catch (handoff) {
          const reason = handoff instanceof Error ? handoff.message : String(handoff);
          if (saved) {
            // The token is saved: the editor following the run continues it (e.g. Vercel's
            // 508 on deep self-invocation chains). It is not a failure yet.
            await store.update(runId, { step: "continuation-waiting", detail: reason.split("\n")[0]!.slice(0, 200) }).catch(() => undefined);
            return { status: "running", result: null, error: null, failedStep: null, errorKind: null, executed, persisted: true };
          }
          error = Object.assign(new Error(`Could not save progress for the next invocation (${reason}); resume the run to continue`), { failedStep: stepKey });
          await store.update(runId, { stepKey, stepStatus: "failed", error: (error as Error).message }).catch(() => undefined);
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      const failedStep = (error as { failedStep?: EngineStepKey }).failedStep ?? null;
      const errorKind = error instanceof GenerationFailedError ? error.kind : null;
      const failureResult: Record<string, unknown> = {
        error: message,
        failedStep,
        generationResult: errorKind ?? "v6-failed",
      };
      if (
        error instanceof GenerationFailedError &&
        error.debug &&
        Buffer.byteLength(JSON.stringify(error.debug), "utf8") <= MAX_FAILURE_DEBUG_BYTES
      ) {
        failureResult.v6Debug = error.debug;
      }
      let persisted = true;
      try {
        await store.update(runId, {
          status: "failed",
          step: "failed",
          error: message,
          result: failureResult,
        });
      } catch {
        // Retry without `result` so oversized debug payloads or transient write errors
        // never strand a unified run in `status: "running"`.
        try {
          await store.update(runId, {
            status: "failed",
            step: "failed",
            error: message,
          });
        } catch {
          persisted = false;
        }
      }
      return { status: "failed", result: null, error: message, failedStep, errorKind, executed, persisted };
    } finally {
      await flushModelTelemetry();
    }
  });
}

/** Insert a queued run (step list + input hash) and hand execution to `schedule` (Next `after()`). */
export async function startPipelineRun(args: {
  input: EngineInput;
  deps: EngineDeps;
  schedule: (task: () => Promise<void>) => void;
  /** Builds the hand-off to a fresh invocation for this run (see executePipeline). */
  continuation?: (runId: string) => (token: string) => Promise<void>;
}): Promise<{ runId: string; status: "queued" }> {
  const { input, deps } = args;
  const runId = await deps.store.create({
    projectId: input.projectId,
    kind: input.mode === "screen-set" ? "screen-set" : "screen",
    input: input as unknown as Record<string, unknown>,
    inputHash: engineInputHash(input),
    stepKeys: [...ENGINE_STEPS],
  });
  args.schedule(async () => {
    await executePipeline({ runId, input, deps, continueRun: args.continuation?.(runId) });
  });
  return { runId, status: "queued" };
}
