// lib/engine/types.ts
// One server-side design pipeline for the editor, agents and benchmarks
// (master plan 1.2): resolveAssets → analyzeReferences → buildBrief →
// compileTaste → generate → verify → persist. Every step is idempotent and
// checkpoints into the run, so a failed run resumes from its last good step.

import type { CompositionAnalysis } from "@/types/composition-analysis";
import type { IntentProfile, IntentReferenceInput } from "@/types/intent-profile";
import type { TasteProfile } from "@/types/taste-profile";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type {
  GenerateV6DesignVariantsInput,
  GenerateV6DesignVariantsResult,
} from "@/lib/canvas/generate-design-core";
import type {
  GenerateAppScreenSetInput,
  GenerateAppScreenSetResult,
} from "@/lib/canvas/generate-screen-set-core";
import type { TasteExtractBody, TasteExtractResult } from "@/lib/taste/extract-core";
import type { ReferenceImageAnalysisResult } from "@/lib/canvas/analyze-images-core";
import type { BriefReference, DesignBrief, ReferenceRole } from "@/lib/design-memory/types";
import type { BriefDirective } from "@/lib/intent/brief";
import type { LabeledImageRef } from "@/lib/intent/labels";
import type { ReferencePerception } from "@/lib/intent/perceive";
import type { ClassifyIntentArgs } from "@/lib/canvas/intent-classifier";
import type { LayeredTaste, LearnedRule } from "@/lib/taste/compile";
import { getReferenceKind, type ReferenceKind } from "@/lib/canvas/reference-selection";
import type { RunStore } from "./run-store";

export const ENGINE_STEPS = [
  "resolveAssets",
  "analyzeReferences",
  "buildBrief",
  "compileTaste",
  "generate",
  "verify",
  "persist",
] as const;
export type EngineStepKey = (typeof ENGINE_STEPS)[number];

/** Bump when composition analysis output changes, so cached analyses are recomputed. */
export const ANALYZER_VERSION = "perceive-v1";

export type EngineReference = {
  id: string;
  url: string;
  weight: "primary" | "default" | "muted";
  annotation?: string;
  /** SHA-256 of the uploaded bytes when known (file-storage assets). */
  contentHash?: string;
  /** Roles the designer assigned (role chips); win over annotation and inference. */
  roles?: ReferenceRole[];
  regions?: BriefReference["regions"];
  /** Semantic origin: inspiration image vs captured current screen context. */
  referenceKind?: ReferenceKind;
  /** Explicit style-reference flag set by the designer. */
  isStyleRef?: boolean;
};

export type EngineInput = {
  /** Convex project id (signed in) or the local project slug. */
  projectId: string;
  /** "auto" routes on the brief's output type (app outputs → screen set). */
  mode: "auto" | "screen" | "screen-set";
  /** Who applies the outputs: the editor (client REPLACE_SITE), agents / benchmarks (server). */
  target: "editor" | "agent" | "benchmark";
  prompt: string;
  siteType?: string;
  siteName?: string;
  artboardName?: string;
  fidelityMode?: FidelityMode;
  breakpoint?: "desktop" | "mobile";
  references: EngineReference[];
  /** Request overrides; otherwise the project's design memory, else extraction. */
  tasteProfile?: TasteProfile | null;
  designTokens?: DesignSystemTokens | null;
  /** Answers to brief questions (question id → option). */
  answers?: Record<string, string>;
  /** The screen being (re)generated ("<siteId>:<name>"): screen-scoped preferences apply to it. */
  screenId?: string;
};

export type ResolvedAsset = EngineReference & { hash: string };

export type ReferenceAnalysisEntry = {
  referenceId: string;
  hash: string;
  referenceIndex: number;
  weight: "primary" | "default" | "muted";
  /** Legacy composition view (derived from the perception call); null when unavailable. */
  analysis: CompositionAnalysis | null;
  perception: ReferencePerception;
  cached: boolean;
};

export type BriefCheckpoint = {
  brief: Omit<DesignBrief, "id" | "projectId" | "version" | "createdAt">;
  briefId?: string;
  /** Changes whenever roles, weights, regions or answers change (invalidates derived taste). */
  cacheKey: string;
  directives: BriefDirective[];
  intentProfile: IntentProfile;
  intentClassification: { outputType: string; businessGoal: string; confidence: number; alternatives: unknown[] };
  kind: "screen" | "screen-set";
  breakpoint: "desktop" | "mobile";
};

export type TasteCheckpoint = {
  tasteProfile: TasteProfile | null;
  designTokens: DesignSystemTokens;
  compositionData: Array<{ analysis: CompositionAnalysis; weight: "primary" | "default" | "muted"; referenceIndex: number }>;
  /** Layered compile input (1.5): merged profile + measured brief directives + learned rules in scope. */
  layered: LayeredTaste;
  sources: { tasteProfile: "request" | "project" | "extracted" | "none"; designTokens: "request" | "project" | "derived" | "default" };
  /** What failed without stopping the run: sources left out, or extracted taste the server did not store. */
  degraded?: Array<"token-analysis-unavailable" | "taste-extraction-unavailable" | "taste-not-saved">;
};

export type GenerateCheckpoint =
  | { kind: "screen"; result: Extract<GenerateV6DesignVariantsResult, { ok: true }> }
  | { kind: "screen-set"; result: Extract<GenerateAppScreenSetResult, { ok: true }> };

export type VerifyCheckpoint = { ok: boolean; treeCount: number; warnings: string[] };

export type PersistCheckpoint = {
  revision?: number;
  artboardIds?: string[];
  applied?: string[];
  summary?: unknown;
};

export type EngineCheckpoints = {
  resolveAssets?: { assets: ResolvedAsset[] };
  analyzeReferences?: { analyses: ReferenceAnalysisEntry[] };
  buildBrief?: BriefCheckpoint;
  compileTaste?: TasteCheckpoint;
  generate?: GenerateCheckpoint;
  verify?: VerifyCheckpoint;
  persist?: PersistCheckpoint;
};

export type EngineProjectState = {
  tasteProfile: TasteProfile | null;
  designTokens: DesignSystemTokens | null;
  /** Brief cache key the stored derived taste was extracted under (null: designer profile or repo seed). */
  tasteCacheKey?: string | null;
};

export type EngineDeps = {
  store: RunStore;
  /** The project's stored taste + tokens (design memory); null when none / signed out. */
  loadProjectState: () => Promise<EngineProjectState | null>;
  /** Reference-analysis cache (design memory); omitted when signed out. */
  analysisCache?: {
    get: (hash: string, analyzerVersion: string) => Promise<ReferencePerception | null>;
    save: (hash: string, analyzerVersion: string, perception: ReferencePerception) => Promise<void>;
  };
  saveBrief?: (brief: BriefCheckpoint["brief"]) => Promise<{ briefId: string }>;
  saveDerivedTaste?: (profile: TasteProfile, cacheKey: string) => Promise<void>;
  /** Accepted preferences (learned layer); scope is applied by the compile. */
  loadLearned?: () => Promise<LearnedRule[]>;
  /** Perception + measurement of one reference (1.3/1.4). */
  perceiveReference: (ref: LabeledImageRef, options: { measureType?: boolean }) => Promise<ReferencePerception>;
  /** Palette / grid inside each lasso region (local, no model call). */
  measureRegions?: (url: string, regions: NonNullable<EngineReference["regions"]>) => Promise<import("@/lib/intent/regions").MeasuredRegion[]>;
  analyzeImages: (urls: string[]) => Promise<ReferenceImageAnalysisResult>;
  extractTaste: (body: TasteExtractBody) => Promise<TasteExtractResult>;
  classifyIntent: (args: ClassifyIntentArgs) => Promise<IntentProfile>;
  generateScreen: (input: GenerateV6DesignVariantsInput) => Promise<GenerateV6DesignVariantsResult>;
  generateScreenSet: (input: GenerateAppScreenSetInput) => Promise<GenerateAppScreenSetResult>;
  /** Server-side canvas write (agents); the editor applies outputs itself. */
  canvas?: {
    /** Already-loaded document for the first write attempt (a newer save then rebases). */
    initialDoc?: { state?: unknown; revision?: number } | null;
    load: () => Promise<{ state?: unknown; revision?: number } | null>;
    save: (payload: { state: unknown; expectedRevision?: number; schemaVersion: number }) => Promise<{ revision: number; unchanged: boolean }>;
  };
};

export type StepContext = {
  runId: string;
  input: EngineInput;
  deps: EngineDeps;
  checkpoints: EngineCheckpoints;
  progress: (step: string, detail?: string) => Promise<void>;
  /**
   * Epoch ms by which this invocation must have finished its steps. A run executes inside one
   * serverless call capped at 300 s; optional passes start only when they fit before this.
   */
  deadlineAtMs: number;
  /** What this step saved with `saveProgress` in an earlier invocation of the run (undefined when none). */
  partial?: unknown;
  /** Save in-progress state for this step; a later invocation receives it as `partial`. */
  saveProgress: (value: unknown) => Promise<void>;
  /**
   * True when the run can carry on in a fresh serverless invocation: a step may then do part of
   * its work, save progress and throw `ContinueRunError`.
   */
  continuable: boolean;
};

/** Thrown by a step that saved progress and needs another invocation to finish. */
export class ContinueRunError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "ContinueRunError";
  }
}

export type EngineStep<K extends EngineStepKey> = {
  key: K;
  run: (ctx: StepContext) => Promise<NonNullable<EngineCheckpoints[K]>>;
};

export function intentReferencesFor(assets: ResolvedAsset[], rolesById?: Map<string, string[]>): IntentReferenceInput[] {
  return assets
    .filter((asset) => asset.weight !== "muted")
    .map((asset) => ({
      id: asset.id,
      weight: asset.weight,
      annotation: asset.annotation,
      referenceKind: getReferenceKind(asset),
      ...(asset.isStyleRef ? { isStyleRef: true } : {}),
      ...(rolesById?.get(asset.id) ? { roles: rolesById.get(asset.id) } : {}),
    }));
}
