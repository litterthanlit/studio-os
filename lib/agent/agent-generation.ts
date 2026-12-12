// lib/agent/agent-generation.ts
// Agent screen / screen-set generation. Since master plan 1.2 this is a thin
// entrypoint into the shared engine pipeline (lib/engine): the canvas's
// references become the run's references, taste and tokens resolve request →
// project design memory → extraction, and the persist step writes the canvas
// (rebasing on revision conflicts).

import type { Id } from "@/convex/_generated/dataModel";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import {
  generateV6DesignVariants,
  type GenerateV6DesignVariantsInput,
  type GenerateV6DesignVariantsResult,
} from "@/lib/canvas/generate-design-core";
import {
  generateAppScreenSet,
  SCREEN_RESERVE_MS,
  type GenerateAppScreenSetInput,
  type GenerateAppScreenSetResult,
} from "@/lib/canvas/generate-screen-set-core";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { ReferenceItem, UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import { getEffectiveReferenceWeight } from "@/lib/canvas/unified-canvas-state";
import { getReferenceKind, sortReferencesByPriority } from "@/lib/canvas/reference-selection";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { createEngineDeps } from "@/lib/engine/deps";
import { executePipeline, engineInputHash, RUN_STEP_BUDGET_MS } from "@/lib/engine/pipeline";
import { createConvexRunStore, createMemoryRunStore, type RunPatch, type RunStatus, type RunStore } from "@/lib/engine/run-store";
import { ENGINE_STEPS, type EngineDeps, type EngineInput, type EngineReference } from "@/lib/engine/types";
import { engineReferencesFromItems } from "@/lib/engine/references";
import type { TasteProfile } from "@/types/taste-profile";
import type { IntentReferenceInput } from "@/types/intent-profile";
import { resolveAgentDesignState } from "./agent-design-state";
import {
  agentLoadCanvas,
  agentLoadDesignState,
  agentSaveCanvas,
  type AgentConvexAuth,
} from "./convex-agent-client";

type CanvasDoc = { state?: unknown; revision?: number } | null;

export type AgentGenerationDeps = {
  loadCanvas: (auth: AgentConvexAuth, projectId: Id<"projects">) => Promise<CanvasDoc>;
  saveCanvas: typeof agentSaveCanvas;
  loadDesignState: typeof agentLoadDesignState;
  generateScreen: (input: GenerateV6DesignVariantsInput) => Promise<GenerateV6DesignVariantsResult>;
  generateScreenSet: (input: GenerateAppScreenSetInput) => Promise<GenerateAppScreenSetResult>;
  /** Custom run store seam for unit proofs; defaults to Convex when configured. */
  runStore?: RunStore;
  /** Further engine dependency overrides (proofs, benchmarks). */
  engine?: Partial<EngineDeps>;
};

export const defaultAgentGenerationDeps: AgentGenerationDeps = {
  loadCanvas: agentLoadCanvas,
  saveCanvas: agentSaveCanvas,
  loadDesignState: agentLoadDesignState,
  generateScreen: generateV6DesignVariants,
  generateScreenSet: generateAppScreenSet,
};

export type AgentGenerationOutcome = {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
  /**
   * Set when `executePipeline` wrote all progress and terminal status/result directly
   * to a caller-supplied `existingRun.runId`, preventing `executeAgentRun` from
   * writing duplicate mutations to the same `generationRuns` row.
   */
  persistedRunId?: string;
  persistedStatus?: RunStatus;
};

export type AgentGenerateScreenInput = {
  auth: AgentConvexAuth;
  projectId: Id<"projects">;
  prompt: string;
  breakpoint?: "desktop" | "mobile";
  name?: string;
  fidelityMode?: FidelityMode;
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
  /** Progress rows for async runs (ignored when `existingRun` is provided to avoid double writes). */
  onProgress?: (step: string, detail?: string) => void | Promise<void>;
  /**
   * Reuse an already-created `generationRuns` row (e.g. from `startAgentRun`)
   * instead of creating a second run row and duplicating progress mutations.
   */
  existingRun?: {
    runId: string;
    store?: RunStore;
  };
  /** Optional cross-invocation continuation hand-off for multi-screen runs. */
  continueRun?: (runId: string) => (token: string) => Promise<void>;
  /** Explicit invocation deadline (epoch ms); defaults to start + 270s (`RUN_STEP_BUDGET_MS`). */
  deadlineAtMs?: number;
};

export type AgentGenerateScreenSetInput = Omit<AgentGenerateScreenInput, "name">;

function nonMutedReferences(state: UnifiedCanvasState): ReferenceItem[] {
  const active = state.items
    .filter((item): item is ReferenceItem => item.kind === "reference" && Boolean(item.imageUrl))
    .filter((item) => getEffectiveReferenceWeight(item) !== "muted" && !item.roles?.includes("ignore"));
  return sortReferencesByPriority(active, (ref) => ref, (ref) => getEffectiveReferenceWeight(ref));
}

/** Non-muted references, ordered by priority — the same ordering the engine sends. */
export function extractReferenceInputs(state: UnifiedCanvasState): {
  referenceUrls: string[];
  references: IntentReferenceInput[];
} {
  const refs = nonMutedReferences(state);
  return {
    referenceUrls: refs.map((ref) => ref.imageUrl),
    references: refs.map((ref) => ({
      id: ref.id,
      weight: getEffectiveReferenceWeight(ref),
      referenceKind: getReferenceKind(ref),
      ...(ref.isStyleRef ? { isStyleRef: true } : {}),
      annotation: ref.annotation?.trim() || undefined,
    })),
  };
}

/** Canvas references as engine references (the editor builds its list with the same helper). */
export function engineReferencesFromCanvas(state: UnifiedCanvasState): EngineReference[] {
  return engineReferencesFromItems(state.items.filter((item): item is ReferenceItem => item.kind === "reference"));
}

/** Progress events worth forwarding to an enclosing run (terminal / status rows are its own). */
const STATUS_ROWS = new Set(["queued", "running", "resumed", "continuing", "continuation-waiting", "complete", "partial", "failed"]);

function forwardingStore(inner: RunStore, onProgress?: AgentGenerateScreenInput["onProgress"]): RunStore {
  if (!onProgress) return inner;
  return {
    ...inner,
    update: async (runId: string, patch: RunPatch) => {
      await inner.update(runId, patch);
      if (patch.step && !STATUS_ROWS.has(patch.step)) await onProgress(patch.step, patch.detail);
    },
  };
}

function hasConvexRunStoreAuth(auth: AgentConvexAuth): boolean {
  return isConvexConfigured() && Boolean(auth.serviceSecret || auth.bearerToken);
}

async function runAgentPipeline(
  input: AgentGenerateScreenInput,
  mode: "screen" | "screen-set",
  deps: AgentGenerationDeps,
): Promise<AgentGenerationOutcome> {
  const invocationDeadlineAtMs = input.deadlineAtMs ?? Date.now() + RUN_STEP_BUDGET_MS;
  const doc = await deps.loadCanvas(input.auth, input.projectId);
  const state = normalizeRemoteCanvasState(doc?.state ?? null);

  const engineInput: EngineInput = {
    projectId: input.projectId,
    mode,
    target: "agent",
    prompt: input.prompt,
    ...(input.name ? { artboardName: input.name, siteName: input.name } : {}),
    fidelityMode: input.fidelityMode ?? "balanced",
    breakpoint: input.breakpoint ?? "desktop",
    references: engineReferencesFromCanvas(state),
    ...(input.tasteProfile ? { tasteProfile: input.tasteProfile } : {}),
    ...(input.designTokens ? { designTokens: input.designTokens } : {}),
  };

  const injectedStore = input.existingRun?.store ?? deps.runStore ?? deps.engine?.store;
  const baseStore =
    injectedStore ??
    (hasConvexRunStoreAuth(input.auth) ? createConvexRunStore(input.auth) : createMemoryRunStore(new Map()));
  // When targeting a caller-supplied existingRun, executePipeline writes directly to
  // that single generationRuns row; skip onProgress forwarding to avoid double mutations.
  const store = input.existingRun ? baseStore : forwardingStore(baseStore, input.onProgress);
  const engineDeps = createEngineDeps({
    auth: input.auth,
    projectId: input.projectId,
    store,
    overrides: {
      ...deps.engine,
      store,
      loadProjectState: async () => {
        const design = await resolveAgentDesignState({ auth: input.auth, projectId: input.projectId, load: deps.loadDesignState });
        return {
          tasteProfile: design.tasteProfile,
          designTokens: design.storedDesignTokens,
          tasteCacheKey: design.tasteCacheKey ?? null,
        };
      },
      generateScreen: deps.generateScreen,
      generateScreenSet: deps.generateScreenSet,
      canvas: {
        initialDoc: doc,
        load: () => deps.loadCanvas(input.auth, input.projectId),
        save: async (payload) => {
          const saved = await deps.saveCanvas(input.auth, { projectId: input.projectId, ...payload });
          return { revision: saved.revision, unchanged: saved.unchanged };
        },
      },
    },
  });

  const runId = input.existingRun
    ? input.existingRun.runId
    : await store.create({
        projectId: input.projectId,
        kind: mode,
        // Only persist full EngineInput when a remote continuation handler may resume
        // this run in a fresh invocation via POST /api/engine/runs/:id. In-process agent
        // runs pass engineInput directly to executePipeline and never read run.input back.
        input:
          mode === "screen-set" && input.continueRun
            ? (engineInput as unknown as Record<string, unknown>)
            : {},
        inputHash: engineInputHash(engineInput),
        stepKeys: [...ENGINE_STEPS],
      });

  let queuedToken: string | null = null;
  const inProcessContinue =
    !input.continueRun && mode === "screen-set"
      ? async (token: string) => {
          queuedToken = token;
        }
      : undefined;
  const initialContinueCallback = input.continueRun
    ? input.continueRun(runId)
    : inProcessContinue && invocationDeadlineAtMs - Date.now() >= SCREEN_RESERVE_MS
      ? inProcessContinue
      : undefined;

  let outcome = await executePipeline({
    runId,
    input: engineInput,
    deps: engineDeps,
    deadlineAtMs: invocationDeadlineAtMs,
    ...(initialContinueCallback ? { continueRun: initialContinueCallback } : {}),
  });

  while (!input.continueRun && queuedToken) {
    const token = queuedToken;
    queuedToken = null;
    const claimed = await store.claimContinuation(runId, token);
    if (!claimed) break;
    const canContinueInProcess =
      Boolean(inProcessContinue) && invocationDeadlineAtMs - Date.now() >= SCREEN_RESERVE_MS;
    outcome = await executePipeline({
      runId,
      input: engineInput,
      deps: engineDeps,
      deadlineAtMs: invocationDeadlineAtMs,
      ...(canContinueInProcess ? { continueRun: inProcessContinue } : {}),
    });
  }

  const outcomePersisted = Boolean(input.existingRun) && outcome.persisted !== false;

  if (outcome.status === "running" && input.continueRun) {
    return {
      ok: true,
      status: 202,
      body: { runId, status: "running" },
      ...(outcomePersisted ? { persistedRunId: runId, persistedStatus: "running" as const } : {}),
    };
  }

  if (outcome.status === "failed" || !outcome.result) {
    const failedPersisted = outcomePersisted && outcome.status === "failed";
    // For already-persisted existingRun failures, executeAgentRun discards outcome.body;
    // skip the extra store.get round-trip so transient read errors can never overwrite
    // the persisted failure payload.
    const run = failedPersisted ? null : await store.get(runId).catch(() => null);
    const failure = (run?.result ?? {}) as Record<string, unknown>;
    return {
      ok: false,
      status: outcome.errorKind === "credit-exhaustion" ? 402 : outcome.failedStep === "persist" ? 500 : 502,
      body: {
        error: outcome.error ?? "Generation failed",
        generationResult: outcome.errorKind ?? "v6-failed",
        failedStep: outcome.failedStep,
        ...(failure.v6Debug ? { v6Debug: failure.v6Debug } : {}),
      },
      ...(failedPersisted
        ? { persistedRunId: runId, persistedStatus: "failed" as const }
        : {}),
    };
  }
  return {
    ok: true,
    status: 200,
    body: outcome.result,
    ...(outcomePersisted ? { persistedRunId: runId, persistedStatus: outcome.status } : {}),
  };
}

export async function executeAgentGenerateScreen(
  input: AgentGenerateScreenInput,
  deps: AgentGenerationDeps = defaultAgentGenerationDeps,
): Promise<AgentGenerationOutcome> {
  return runAgentPipeline(input, "screen", deps);
}

export async function executeAgentGenerateScreenSet(
  input: AgentGenerateScreenSetInput,
  deps: AgentGenerationDeps = defaultAgentGenerationDeps,
): Promise<AgentGenerationOutcome> {
  return runAgentPipeline(input, "screen-set", deps);
}
