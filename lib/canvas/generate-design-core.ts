import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { runVisualLoopV3, type LoopV3Round, type LoopV3Stop } from "./visual-loop-v3";
import { compileTasteToDirectives, type FidelityMode } from "@/lib/canvas/directive-compiler";
import { BREAKPOINT_WIDTHS, inferSiteName, type VariantMode } from "@/lib/canvas/compose";
import type { SiteType } from "@/lib/canvas/templates";
import type { TasteProfile } from "@/types/taste-profile";
import type { IntentProfile, IntentReferenceInput } from "@/types/intent-profile";
import { buildIntentReferences, resolveIntentProfile } from "@/lib/canvas/intent-classifier";
import {
  callModel,
  describeModelFailure,
  getRouter,
  getV6TokenBudgets,
  type ModelFailureInfo,
  tracedCompletion,
  tracedStreamCompletion,
  hasModelKeyFor,
  MISSING_MODEL_KEY,
  modelFor,
  cacheablePromptParts,
} from "@/lib/ai/model-router";
import { labeledReferenceBlocks } from "@/lib/intent/labels";
import { createSectionStreamParser, type StreamedSection } from "@/lib/engine/stream-parse";
import { compileLayeredDirectives, layeredKnobOptions, type LayeredTaste } from "@/lib/taste/compile";
import type { DesignNode } from "@/lib/canvas/design-node";
import {
  buildDesignTreePromptParts,
  buildDesignTreeSectionPrompt,
  buildDesignPushedVariantPrompt,
  buildDesignRestructuredVariantPrompt,
} from "@/lib/canvas/design-tree-prompt";
import {
  validateAndNormalizeDesignSectionTree,
  validateAndNormalizeDesignTree,
} from "@/lib/canvas/design-tree-validator";
import { resolveDesignMediaUrls } from "@/lib/canvas/design-media-resolver";
import { emptyBodyReason } from "@/lib/verify/empty-body";
import type { CompositionAnalysis } from "@/types/composition-analysis";
import { buildCompositionBlueprint } from "@/lib/canvas/composition-blueprint";
import { deriveDesignKnobs, type DesignKnobVector } from "@/lib/canvas/design-knobs";
import {
  buildTasteRetryPrompt,
  repairDesignNodeTaste,
  resolveEffectivePalette,
  validateDesignNodeTaste,
  type DesignTasteValidationResult,
} from "@/lib/canvas/design-node-taste-validator";
import {
  passesDesignTasteScore,
  scoreDesignNodeTaste,
  type DesignNodeTasteScore,
} from "@/lib/canvas/design-node-taste-scorer";
import { API_LIMITS, logSafe } from "@/lib/security/api-guard";
import { prioritizePromptReferenceInputs } from "@/lib/canvas/reference-selection";
import {
  guardDerivedVariantVisualScore,
  runVisualRefineLoop,
  type VisualRefineIteration,
} from "@/lib/canvas/visual-refine-loop";

// ─── Truncated JSON Recovery ────────────────────────────────────────────────

/**
 * Attempt to recover a truncated JSON string by closing unclosed braces/brackets.
 * Returns the patched JSON string if JSON.parse succeeds, null otherwise.
 */
/**
 * Repairs a JSON object cut off mid-answer: keeps everything up to the last complete value
 * (before a comma, or a closed object/array) and closes the open containers innermost first.
 * The old repair assumed the cut fell inside a string and corrupted answers cut between values.
 */
export function tryRecoverTruncatedJSON(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start < 0) return null;
  const text = raw.slice(start);
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  let safeEnd = -1;
  let safeClosers: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") closers.push("}");
    else if (ch === "[") closers.push("]");
    else if (ch === "}" || ch === "]") {
      closers.pop();
      if (closers.length === 0) {
        safeEnd = i;
        safeClosers = [];
        break;
      }
      safeEnd = i;
      safeClosers = [...closers];
    } else if (ch === ",") {
      safeEnd = i - 1;
      safeClosers = [...closers];
    }
  }
  if (safeEnd < 0) return null;
  const candidate = `${text.slice(0, safeEnd + 1).replace(/,\s*$/, "")}${[...safeClosers].reverse().join("")}`;
  try {
    JSON.parse(candidate);
    return candidate;
  } catch {
    return null;
  }
}

export type V6TasteGate = {
  validation: DesignTasteValidationResult;
  score: DesignNodeTasteScore;
  passed: boolean;
  repaired: boolean;
  attempts: number;
  warnings: string[];
};

export type V6GenerationDebug = {
  attempted: boolean;
  model: string;
  strict: boolean;
  maxTokens: {
    base: number;
    variant: number;
    retry: number;
  };
  baseFinishReason?: string | null;
  validationScore?: number;
  tasteScore?: number;
  visualRefineAttempted?: boolean;
  visualRefineApplied?: boolean;
  visualScore?: number;
  visualRefineIterations?: VisualRefineIteration[];
  /** Visual loop v3: rounds of auto-fix + judged region repair, and why it stopped. */
  visualLoop?: { version: 3; stopped: LoopV3Stop; rounds: LoopV3Round[] };
  variantVisualScores?: Array<{
    variant: "pushed" | "restructured";
    score: number | null;
    rederived?: boolean;
  }>;
  retryAttempted: boolean;
  /** The first base answer was malformed and a second base generation ran. */
  baseRetried?: boolean;
  retryFinishReason?: string | null;
  fallbackUsed: boolean;
  fallbackReason?: string;
  failureKind?: ModelFailureInfo["kind"];
  failureStatus?: number;
};

export function parseDesignNodeResponse(raw: string, finishReason?: string | null): unknown {
  let jsonStr = raw;
  if (finishReason === "length") {
    const recovered = tryRecoverTruncatedJSON(raw);
    if (!recovered) throw new Error("Truncated and recovery failed");
    jsonStr = recovered;
  }
  const jsonMatch = jsonStr.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("No JSON found");
  try {
    return JSON.parse(jsonMatch[0]);
  } catch {
    const recovered = tryRecoverTruncatedJSON(jsonStr);
    if (!recovered) throw new Error("JSON parse failed");
    return JSON.parse(recovered);
  }
}

export function evaluateV6TasteGate(args: {
  tree: DesignNode;
  tasteProfile: TasteProfile | null;
  intentProfile: IntentProfile | null;
  knobVector: DesignKnobVector;
  fidelityMode: FidelityMode;
  layeredTaste?: LayeredTaste | null;
}): Omit<V6TasteGate, "repaired" | "attempts" | "warnings"> {
  const directives = args.layeredTaste
    ? compileLayeredDirectives(args.layeredTaste, args.fidelityMode)
    : compileTasteToDirectives(args.tasteProfile, args.fidelityMode);
  const validation = validateDesignNodeTaste({
    tree: args.tree,
    tasteProfile: args.tasteProfile,
    intentProfile: args.intentProfile,
    knobVector: args.knobVector,
    directives,
    fidelityMode: args.fidelityMode,
  });
  const score = scoreDesignNodeTaste({
    validation,
    tasteProfile: args.tasteProfile,
    intentProfile: args.intentProfile,
    knobVector: args.knobVector,
  });
  return {
    validation,
    score,
    passed: validation.violations.every((v) => v.severity !== "hard") && passesDesignTasteScore(score, args.fidelityMode),
  };
}

export function createVariantPreviewImage(
  name: string,
  tokens: DesignSystemTokens
): string {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="720" height="520" viewBox="0 0 720 520" fill="none">
      <rect width="720" height="520" rx="32" fill="${tokens.colors.background}" />
      <rect x="36" y="36" width="648" height="108" rx="24" fill="${tokens.colors.surface}" stroke="${tokens.colors.border}" />
      <rect x="36" y="172" width="648" height="148" rx="28" fill="${tokens.colors.surface}" stroke="${tokens.colors.border}" />
      <rect x="36" y="348" width="202" height="136" rx="24" fill="${tokens.colors.surface}" stroke="${tokens.colors.border}" />
      <rect x="258" y="348" width="202" height="136" rx="24" fill="${tokens.colors.surface}" stroke="${tokens.colors.border}" />
      <rect x="480" y="348" width="204" height="136" rx="24" fill="${tokens.colors.surface}" stroke="${tokens.colors.border}" />
      <rect x="60" y="60" width="140" height="14" rx="7" fill="${tokens.colors.textMuted}" opacity="0.55" />
      <rect x="60" y="90" width="320" height="22" rx="11" fill="${tokens.colors.text}" />
      <rect x="60" y="204" width="220" height="12" rx="6" fill="${tokens.colors.textMuted}" opacity="0.55" />
      <rect x="60" y="232" width="512" height="22" rx="11" fill="${tokens.colors.text}" />
      <rect x="60" y="268" width="428" height="14" rx="7" fill="${tokens.colors.textMuted}" opacity="0.65" />
      <rect x="60" y="388" width="88" height="88" rx="22" fill="${tokens.colors.primary}" opacity="0.92" />
      <rect x="282" y="388" width="88" height="88" rx="22" fill="${tokens.colors.secondary}" opacity="0.92" />
      <rect x="504" y="388" width="88" height="88" rx="22" fill="${tokens.colors.accent}" opacity="0.92" />
      <text x="648" y="70" text-anchor="end" fill="${tokens.colors.textMuted}" font-size="18" font-family="Arial, sans-serif">${name}</text>
    </svg>
  `;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

export type V6DesignVariant = {
  id: string;
  name: string;
  pageTree: DesignNode;
  pageTreeSource: "ai";
  description: string;
  previewImage: string;
  sourcePrompt: string;
  createdAt: string;
  strategy: VariantMode;
  strategyLabel: string;
  tasteGate: V6TasteGate | null;
  intentProfile: IntentProfile;
  designKnobs: DesignKnobVector;
};

export type GenerateV6DesignVariantsInput = {
  prompt: string;
  tokens: DesignSystemTokens;
  siteName?: string;
  siteType?: SiteType;
  tasteProfile?: TasteProfile | null;
  referenceUrls?: string[];
  fidelityMode?: FidelityMode;
  strictV6?: boolean;
  compositionData?: Array<{
    analysis: CompositionAnalysis;
    weight: "primary" | "default" | "muted";
    referenceIndex: number;
  }>;
  compositionContext?: string;
  /** Real reference ids / weights / annotations, index-aligned with referenceUrls. */
  references?: IntentReferenceInput[];
  /** Classification the caller already routed on (validated; reused so routing and generation agree). */
  intentClassification?: unknown;
  /** Layered taste from the engine (1.5): measured + learned directives with provenance. */
  layeredTaste?: LayeredTaste | null;
  /** Target breakpoint for this screen; used by visual verification & refinement viewports. */
  breakpoint?: "desktop" | "mobile";
  /** Live Build (1.9): stream the base generation and report each top-level section as it completes. */
  onSection?: (section: StreamedSection) => void;
  /**
   * Epoch ms by which generation must return (the engine passes run start + its step budget).
   * Defaults to 280 s after generation starts.
   */
  deadlineAtMs?: number;
};

export type GenerateV6DesignVariantsResult =
  | {
      ok: true;
      siteName: string;
      variants: V6DesignVariant[];
      v6Debug: V6GenerationDebug;
      generationResult: "v6";
    }
  | {
      ok: false;
      v6Debug: V6GenerationDebug;
      v6Failure: ModelFailureInfo | null;
      strictError?: string;
      strictStatus?: number;
      generationResult?: ModelFailureInfo["kind"] | "v6-failed";
    };

/** A base retry is a second full generation: start it only with this much of the run left. */
const BASE_RETRY_MIN_REMAINING_MS = 120_000;

/** A taste retry is a second full generation: start it only with this much time left. */
const TASTE_RETRY_MIN_REMAINING_MS = 180_000;
/** Deriving variants is two parallel model calls: start them only with this much time left. */
const VARIANT_MIN_REMAINING_MS = 90_000;
const DEFAULT_GENERATION_BUDGET_MS = 280_000;

export async function generateV6DesignVariants(
  input: GenerateV6DesignVariantsInput
): Promise<GenerateV6DesignVariantsResult> {
  const {
    prompt,
    tokens,
    siteName,
    siteType,
    tasteProfile: requestTaste,
    layeredTaste,
    referenceUrls,
    fidelityMode,
    strictV6,
    compositionData,
    compositionContext,
    references,
    intentClassification,
  } = input;
  const tasteProfile = layeredTaste?.tasteProfile ?? requestTaste;
  // The editor's engine run is one serverless call capped at 300 s. Optional
  // passes are skipped once the run is slow, so it returns a design instead of
  // being killed with nothing saved.
  const startedAt = Date.now();
  const elapsedMs = () => Date.now() - startedAt;
  const deadlineAtMs = input.deadlineAtMs ?? startedAt + DEFAULT_GENERATION_BUDGET_MS;
  const remainingMs = () => deadlineAtMs - Date.now();

  const resolvedSiteName = siteName || inferSiteName(prompt);
  const prioritizedRefs = prioritizePromptReferenceInputs({
    referenceUrls,
    references,
    compositionData,
    compositionContext,
    maxUrls: API_LIMITS.maxReferenceUrls,
  });
  const cappedReferenceUrls = prioritizedRefs.referenceUrls;
  const effectiveReferences = prioritizedRefs.references;
  const cappedCompositionContext =
    typeof prioritizedRefs.compositionContext === "string" && prioritizedRefs.compositionContext.trim().length > 0
      ? prioritizedRefs.compositionContext.trim().slice(0, 8000)
      : undefined;
  const cappedCompositionData = prioritizedRefs.compositionData;
  const v6Budgets = getV6TokenBudgets();
  const strictV6Mode = Boolean(strictV6) || process.env.STUDIO_OS_STRICT_V6_QA === "true";

  const v6Debug: V6GenerationDebug = {
    attempted: true,
    model: modelFor("generate"),
    strict: strictV6Mode,
    maxTokens: {
      base: v6Budgets.baseMaxTokens,
      variant: v6Budgets.variantMaxTokens,
      retry: v6Budgets.retryMaxTokens,
    },
    retryAttempted: false,
    fallbackUsed: false,
  };

  let v6Failure: ModelFailureInfo | null = null;

  if (!hasModelKeyFor("generate")) {
    v6Failure = {
      kind: "missing-key",
      message: `${MISSING_MODEL_KEY}; V6 generation was not attempted.`,
    };
    v6Debug.failureKind = v6Failure.kind;
    v6Debug.fallbackReason = v6Failure.message;
    if (strictV6Mode) {
      return {
        ok: false,
        v6Debug,
        v6Failure,
        strictError: "Strict V6 QA failed: OpenRouter key is missing.",
        strictStatus: 500,
        generationResult: "missing-key",
      };
    }
    v6Debug.fallbackUsed = true;
    return { ok: false, v6Debug, v6Failure };
  }

  logSafe("[V6-GEN] Starting DesignNode generation", { siteName: resolvedSiteName });
  const resolvedFidelityMode = fidelityMode ?? "balanced";
  const intentProfile = await resolveIntentProfile({
    prompt,
    siteType,
    classification: intentClassification,
    references: buildIntentReferences({
      references: effectiveReferences,
      referenceUrls: cappedReferenceUrls,
      compositionData: cappedCompositionData,
    }),
  });

  let compositionBlueprint = "";
  if (cappedCompositionData && cappedCompositionData.length > 0) {
    compositionBlueprint = buildCompositionBlueprint({
      compositions: cappedCompositionData,
      fidelityMode: resolvedFidelityMode,
    });
    if (compositionBlueprint) {
      logSafe("[COMPOSITION] Blueprint generated", { length: compositionBlueprint.length });
    }
  }

  const knobVector = deriveDesignKnobs({
    tasteProfile: tasteProfile ?? null,
    ...layeredKnobOptions(layeredTaste),
    intentProfile,
    compositionData: cappedCompositionData,
    compositionBlueprint,
    fidelityMode: resolvedFidelityMode,
  });

  const designPromptParts = buildDesignTreePromptParts(tokens, prompt, resolvedSiteName, {
    variantMode: "safe",
    tasteProfile: tasteProfile ?? null,
    layeredTaste,
    intentProfile,
    knobVector,
    fidelityMode: resolvedFidelityMode,
    compositionBlueprint,
    compositionContext: cappedCompositionContext,
  });
  const designPrompt = `${designPromptParts.prefix}\n\n${designPromptParts.suffix}`;

  if (cappedCompositionContext) {
    logSafe("[COMPOSITION] Context wired into generation prompt", {
      length: cappedCompositionContext.length,
    });
  }

  logSafe("[V6-GEN] Prompt built", { promptLength: designPrompt.length });

  const referenceImageBlocks = labeledReferenceBlocks(cappedReferenceUrls.slice(0, 4), effectiveReferences);

  let baseTree: DesignNode | null = null;
  let baseTasteGate: V6TasteGate | null = null;

  try {
    const router = getRouter();
    const baseParams: Parameters<typeof tracedCompletion>[1] = {
      model: modelFor("generate"),
      messages: [{
        role: "user",
        content: [
          // Stable prefix first (cache breakpoint), then the per-request suffix.
          ...cacheablePromptParts(designPromptParts.prefix, designPromptParts.suffix),
          ...referenceImageBlocks,
        ],
      }],
      max_tokens: v6Budgets.baseMaxTokens,
      temperature: 0.5,
      response_format: { type: "json_object" },
    };
    // One unparseable answer used to fail the whole run (benchmark v2 rerun: ED-1, "JSON parse
    // failed"). A malformed, empty or invalid base is retried once when a full generation fits.
    // A cut-off first answer lost an unknown share of the page (benchmark v2 CC-1 shipped the 2
    // sections it finished: a header and a progress bar). Its recovered tree is only the fallback.
    let truncatedFallback = null as DesignNode | null;
    const generateBase = async (attempt: number, retryNote?: string) => {
      const liveParser = input.onSection && attempt === 1 ? createSectionStreamParser({ onSection: input.onSection }) : null;
      const retryParams = retryNote
        ? {
            ...baseParams,
            temperature: 0.4,
            messages: [{ role: "user" as const, content: [...cacheablePromptParts(designPromptParts.prefix, `${designPromptParts.suffix}\n\n${retryNote}`), ...referenceImageBlocks] }],
          }
        : { ...baseParams, temperature: 0.4 };
      const response = liveParser
        ? await tracedStreamCompletion("design.base", baseParams, (delta) => void liveParser.push(delta))
        : await tracedCompletion(attempt === 1 ? "design.base" : "design.base-retry", attempt === 1 ? baseParams : retryParams);

      const raw = response.choices[0]?.message?.content ?? "";
      const finishReason = response.choices[0]?.finish_reason;
      v6Debug.baseFinishReason = finishReason;
      logSafe(`[V6-GEN] Response: ${raw.length} chars, finish_reason: ${finishReason}`);

      if (raw.length === 0) throw new Error("Empty response");

      if (finishReason === "length") console.warn(`[V6-GEN] Truncated — attempting recovery`);
      // A truncated stream recovers from its last complete section (exact), else the generic repair.
      const streamRecovered = finishReason === "length" ? liveParser?.recover() : null;
      const parsed = streamRecovered ? JSON.parse(streamRecovered) : parseDesignNodeResponse(raw, finishReason);

      const validated = validateAndNormalizeDesignTree(parsed);
      if (!validated.ok) throw new Error(`Validation failed: ${validated.reason}`);
      // A tree recovered from a cut-off answer can be just its header (benchmark v2 CC-1): it is
      // held to the screen rule. A complete answer is a page, and a sparse page (a 404) is valid.
      const empty = emptyBodyReason(validated.tree, finishReason === "length" ? "screen" : "page");
      if (empty) throw new Error(`Empty body${finishReason === "length" ? " (truncated)" : ""}: ${empty}`);
      if (finishReason === "length" && attempt === 1) {
        truncatedFallback = validated.tree;
        throw new Error(`Truncated: the answer was cut off after ${validated.tree.children?.length ?? 0} sections`);
      }
      return validated.tree;
    };
    let validatedTree: DesignNode;
    try {
      validatedTree = await generateBase(1);
    } catch (firstError) {
      const kind = describeModelFailure(firstError).kind;
      const firstMessage = firstError instanceof Error ? firstError.message : String(firstError);
      const malformed = /JSON|Truncated|Empty response|Empty body|Validation failed|No JSON/i.test(firstMessage);
      const retryable = malformed && kind !== "credit-exhaustion" && kind !== "missing-key" && remainingMs() >= BASE_RETRY_MIN_REMAINING_MS;
      if (!retryable && !truncatedFallback) throw firstError;
      if (retryable) {
        console.warn(`[V6-GEN] Base answer unusable (${firstMessage}); retrying once`);
        v6Debug.baseRetried = true;
      }
      // A cut-off answer needs a smaller page, not the same request.
      const compact = /truncat/i.test(firstMessage)
        ? "Your previous answer ran past the output limit and was cut off after the first sections. Keep this page compact: fewer, denser sections, at most 5 items in any list, short ids, and omit styles that match the defaults."
        : /Empty body/.test(firstMessage)
          ? `Your previous answer was rejected: ${firstMessage}. Put the brief's content in the page body.`
          : undefined;
      try {
        if (!retryable) throw firstError;
        validatedTree = await generateBase(2, compact);
      } catch (retryError) {
        // No time for a retry, or the retry failed: the sections the first answer finished still ship.
        if (!truncatedFallback) throw retryError;
        console.warn(`[V6-GEN] Keeping the ${truncatedFallback.children?.length ?? 0} sections the cut-off answer finished`);
        validatedTree = truncatedFallback;
      }
    }

    baseTree = await resolveDesignMediaUrls(validatedTree);
    logSafe(`[V6-GEN] Base tree validated: ${baseTree.children?.length ?? 0} sections`);

    let gate = evaluateV6TasteGate({
      tree: baseTree,
      tasteProfile: tasteProfile ?? null,
      layeredTaste,
      intentProfile,
      knobVector,
      fidelityMode: resolvedFidelityMode,
    });
    let repaired = false;
    let attempts = 1;

    if (!gate.passed && gate.validation.repairable) {
      const repairDirectives = layeredTaste
        ? compileLayeredDirectives(layeredTaste, resolvedFidelityMode)
        : compileTasteToDirectives(tasteProfile ?? null, resolvedFidelityMode);
      const repairPalette = resolveEffectivePalette(repairDirectives, knobVector, tasteProfile ?? null);
      const repairedTree = repairDesignNodeTaste(baseTree, gate.validation, repairPalette);
      const repairedGate = evaluateV6TasteGate({
        tree: repairedTree,
        tasteProfile: tasteProfile ?? null,
        layeredTaste,
        intentProfile,
        knobVector,
        fidelityMode: resolvedFidelityMode,
      });
      if (repairedGate.score.overall >= gate.score.overall) {
        baseTree = repairedTree;
        gate = repairedGate;
        repaired = true;
        logSafe(`[V6-GEN] Taste repair applied, score=${gate.score.overall}`);
      }
    }

    if (!gate.passed && remainingMs() < TASTE_RETRY_MIN_REMAINING_MS) {
      console.warn(`[V6-GEN] Taste retry skipped: ${Math.round(elapsedMs() / 1000)}s elapsed`);
    } else if (!gate.passed) {
      attempts = 2;
      v6Debug.retryAttempted = true;
      try {
        const retryResponse = await tracedCompletion("design.taste-retry", {
          model: modelFor("generate"),
          messages: [{
            role: "user",
            content: [
              ...cacheablePromptParts(designPromptParts.prefix, `${designPromptParts.suffix}\n\n${buildTasteRetryPrompt(gate.validation)}`),
              ...referenceImageBlocks,
            ],
          }],
          max_tokens: v6Budgets.retryMaxTokens,
          temperature: 0.45,
          response_format: { type: "json_object" },
        });
        const retryRaw = retryResponse.choices[0]?.message?.content ?? "";
        v6Debug.retryFinishReason = retryResponse.choices[0]?.finish_reason;
        const retryParsed = parseDesignNodeResponse(retryRaw, retryResponse.choices[0]?.finish_reason);
        const retryValidated = validateAndNormalizeDesignTree(retryParsed);
        if (retryValidated.ok) {
          const retryTree = await resolveDesignMediaUrls(retryValidated.tree);
          const retryGate = evaluateV6TasteGate({
            tree: retryTree,
            tasteProfile: tasteProfile ?? null,
            layeredTaste,
            intentProfile,
            knobVector,
            fidelityMode: resolvedFidelityMode,
          });
          if (retryGate.score.overall >= gate.score.overall) {
            baseTree = retryTree;
            gate = retryGate;
            repaired = false;
            logSafe(`[V6-GEN] Taste retry selected, score=${gate.score.overall}`);
          }
        }
      } catch (retryErr) {
        console.warn("[V6-GEN] Taste retry failed; continuing with base tree:", retryErr);
      }
    }

    baseTasteGate = {
      ...gate,
      repaired,
      attempts,
      warnings: gate.passed ? [] : gate.validation.violations.map((violation) => violation.message),
    };
    v6Debug.validationScore = gate.validation.score;
    v6Debug.tasteScore = gate.score.overall;

    const baseWidth = typeof baseTree?.style?.width === "number" ? baseTree.style.width : null;
    const isMobileScreen = input.breakpoint === "mobile" || (baseWidth !== null && baseWidth <= 480);
    const refineViewportWidth = isMobileScreen
      ? baseWidth !== null && baseWidth >= 320 && baseWidth <= 480
        ? baseWidth
        : BREAKPOINT_WIDTHS.mobile
      : baseWidth !== null && baseWidth >= 960
        ? baseWidth
        : BREAKPOINT_WIDTHS.desktop;
    const canRunLoopV3 = Boolean(baseTree && hasModelKeyFor("pairwiseJudge"));
    const canRunLegacyVisualRefine = Boolean(
      baseTree && !canRunLoopV3 && tasteProfile && cappedReferenceUrls.length > 0,
    );

    if (baseTree && (canRunLoopV3 || canRunLegacyVisualRefine)) {
      v6Debug.visualRefineAttempted = true;
      // v3 (deterministic checks + judged region repair) runs whenever the independent judge is configured,
      // including reference-free prompts; legacy v2 fallback only runs when tasteProfile + references exist.
      const visualRefine = canRunLoopV3
        ? await (async () => {
            const loop = await runVisualLoopV3({
              tree: baseTree!,
              prompt,
              references: cappedReferenceUrls.map((url, index) => ({ url, label: `Reference ${index + 1}` })),
              generatorModel: modelFor("generate"),
              viewportWidth: refineViewportWidth,
              deadlineAtMs,
              regenerateSection: async (section, critique, siblings) => {
                const summary = (node: DesignNode | null) => (node ? `${node.name ?? node.id}` : "none");
                const sectionPrompt = buildDesignTreeSectionPrompt(tokens, section.name ?? "Section", { above: summary(siblings.above), below: summary(siblings.below) }, {
                  intent: "more-like-this",
                  direction: critique,
                  tasteProfile,
                  layeredTaste,
                  fidelityMode: resolvedFidelityMode,
                });
                const promptText = `${sectionPrompt}\n\nCurrent section JSON:\n${JSON.stringify(section)}`;
                const raw = await callModel({
                  step: "design.section-repair",
                  model: modelFor("generate"),
                  messages: [
                    {
                      role: "user",
                      content:
                        referenceImageBlocks.length > 0
                          ? [{ type: "text", text: promptText }, ...referenceImageBlocks]
                          : promptText,
                    },
                  ],
                  maxTokens: v6Budgets.variantMaxTokens,
                  temperature: 0.4,
                  jsonMode: true,
                });
                try {
                  const validated = validateAndNormalizeDesignSectionTree(parseDesignNodeResponse(raw));
                  return validated.ok ? await resolveDesignMediaUrls(validated.tree) : null;
                } catch {
                  return null;
                }
              },
            });
            v6Debug.visualLoop = { version: 3, stopped: loop.stopped, rounds: loop.rounds };
            v6Debug.visualRefineIterations = loop.rounds.map((round) => ({ iteration: round.round, score: round.judge?.confidence ?? 0, applied: round.accepted }));
            return { tree: loop.tree, refined: loop.tree !== baseTree, visualScore: null, iterations: [] as VisualRefineIteration[] };
          })()
        : await runVisualRefineLoop({
            tree: baseTree,
            tasteProfile: tasteProfile!,
            referenceUrls: cappedReferenceUrls,
            designPrompt,
            referenceImageBlocks,
            router,
            retryMaxTokens: v6Budgets.retryMaxTokens,
            fidelityMode: resolvedFidelityMode,
            parseDesignNodeResponse,
            viewportWidth: refineViewportWidth,
            deadlineAtMs,
          });
      if (visualRefine.iterations.length > 0) {
        v6Debug.visualRefineIterations = visualRefine.iterations;
      }
      if (visualRefine.refined) {
        baseTree = visualRefine.tree;
        gate = evaluateV6TasteGate({
          tree: baseTree,
          tasteProfile: tasteProfile ?? null,
          layeredTaste,
          intentProfile,
          knobVector,
          fidelityMode: resolvedFidelityMode,
        });
        baseTasteGate = {
          ...gate,
          repaired,
          attempts,
          warnings: gate.passed ? [] : gate.validation.violations.map((v) => v.message),
        };
        v6Debug.visualRefineApplied = true;
        v6Debug.tasteScore = gate.score.overall;
        v6Debug.visualScore = visualRefine.visualScore?.overall;
        logSafe("[V6-GEN] Visual refine applied", {
          visualScore: visualRefine.visualScore?.overall,
          iterations: visualRefine.iterations.length,
        });
      } else if (visualRefine.visualScore) {
        v6Debug.visualScore = visualRefine.visualScore.overall;
        logSafe("[V6-GEN] Visual score passed threshold", {
          visualScore: visualRefine.visualScore.overall,
        });
      }
    }
  } catch (err) {
    v6Failure = describeModelFailure(err);
    v6Debug.failureKind = v6Failure.kind;
    v6Debug.failureStatus = v6Failure.status;
    v6Debug.fallbackReason = v6Failure.message;
    console.error(`[V6-GEN] Base generation failed:`, v6Failure.message);
  }

  if (!baseTree) {
    const fallbackReason = v6Failure?.message ?? "V6 returned no valid DesignNode tree.";
    v6Debug.fallbackUsed = true;
    v6Debug.fallbackReason = fallbackReason;
    console.warn(`[V6-GEN] DesignNode generation failed — falling through to PageNode path: ${fallbackReason}`);
    if (strictV6Mode) {
      const status = v6Failure?.kind === "credit-exhaustion" ? 402 : 502;
      return {
        ok: false,
        v6Debug,
        v6Failure,
        strictError: "Strict V6 QA failed: no valid V6 output was produced.",
        strictStatus: status,
        generationResult: v6Failure?.kind ?? "v6-failed",
      };
    }
    return { ok: false, v6Debug, v6Failure };
  }

  if (!baseTasteGate) {
    const fallbackGate = evaluateV6TasteGate({
      tree: baseTree,
      tasteProfile: tasteProfile ?? null,
      layeredTaste,
      intentProfile,
      knobVector,
      fidelityMode: resolvedFidelityMode,
    });
    baseTasteGate = {
      ...fallbackGate,
      repaired: false,
      attempts: 1,
      warnings: fallbackGate.passed ? [] : fallbackGate.validation.violations.map((violation) => violation.message),
    };
  }
  logSafe(`[V6-GEN] Media resolved and taste-gated`);

  let pushedTree: DesignNode = JSON.parse(JSON.stringify(baseTree));
  let restructuredTree: DesignNode = JSON.parse(JSON.stringify(baseTree));

  if (tasteProfile && remainingMs() < VARIANT_MIN_REMAINING_MS) {
    console.warn(`[V6-GEN] Variant derivation skipped: ${Math.round(elapsedMs() / 1000)}s elapsed`);
  } else if (tasteProfile) {
    const [pushedResult, restructuredResult] = await Promise.allSettled([
      callModel({
        step: "design.variant-pushed",
        model: modelFor("variant"),
        messages: [{ role: "user", content: buildDesignPushedVariantPrompt(baseTree, tasteProfile) }],
        maxTokens: v6Budgets.variantMaxTokens,
        temperature: 0.4,
        jsonMode: true,
      }),
      callModel({
        step: "design.variant-restructured",
        model: modelFor("variant"),
        messages: [{ role: "user", content: buildDesignRestructuredVariantPrompt(baseTree, tasteProfile) }],
        maxTokens: v6Budgets.variantMaxTokens,
        temperature: 0.5,
        jsonMode: true,
      }),
    ]);

    if (pushedResult.status === "fulfilled") {
      try {
        const jsonMatch = pushedResult.value.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          let parsed: unknown;
          try { parsed = JSON.parse(jsonMatch[0]); } catch {
            const rec = tryRecoverTruncatedJSON(pushedResult.value);
            if (rec) parsed = JSON.parse(rec); else throw new Error("parse failed");
          }
          const v = validateAndNormalizeDesignTree(parsed);
          if (v.ok) {
            pushedTree = await resolveDesignMediaUrls(v.tree);
            logSafe(`[V6-GEN] Pushed variant OK`);
          }
        }
      } catch (e) { console.warn(`[V6-GEN] Pushed variant failed:`, e); }
    }

    if (restructuredResult.status === "fulfilled") {
      try {
        const jsonMatch = restructuredResult.value.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          let parsed: unknown;
          try { parsed = JSON.parse(jsonMatch[0]); } catch {
            const rec = tryRecoverTruncatedJSON(restructuredResult.value);
            if (rec) parsed = JSON.parse(rec); else throw new Error("parse failed");
          }
          const v = validateAndNormalizeDesignTree(parsed);
          if (v.ok) {
            restructuredTree = await resolveDesignMediaUrls(v.tree);
            logSafe(`[V6-GEN] Restructured variant OK`);
          }
        }
      } catch (e) { console.warn(`[V6-GEN] Restructured variant failed:`, e); }
    }

    const baseVisualScore = v6Debug.visualScore ?? null;
    if (baseVisualScore !== null && cappedReferenceUrls.length > 0) {
      const parseVariantResponse = async (raw: string): Promise<DesignNode | null> => {
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) return null;
        let parsed: unknown;
        try {
          parsed = JSON.parse(jsonMatch[0]);
        } catch {
          const rec = tryRecoverTruncatedJSON(raw);
          if (!rec) return null;
          parsed = JSON.parse(rec);
        }
        const validated = validateAndNormalizeDesignTree(parsed);
        if (!validated.ok) return null;
        return resolveDesignMediaUrls(validated.tree);
      };

      const [pushedGuard, restructuredGuard] = await Promise.all([
        guardDerivedVariantVisualScore({
          variant: "pushed",
          tree: pushedTree,
          baseVisualScore,
          referenceUrls: cappedReferenceUrls,
          tasteProfile,
          deadlineAtMs,
          rederive: async () => {
            const raw = await callModel({
              step: "design.variant-pushed.rederive",
              model: modelFor("variant"),
              messages: [{ role: "user", content: buildDesignPushedVariantPrompt(baseTree!, tasteProfile) }],
              maxTokens: v6Budgets.variantMaxTokens,
              temperature: 0.4,
              jsonMode: true,
            });
            return parseVariantResponse(raw);
          },
        }),
        guardDerivedVariantVisualScore({
          variant: "restructured",
          tree: restructuredTree,
          baseVisualScore,
          referenceUrls: cappedReferenceUrls,
          tasteProfile,
          deadlineAtMs,
          rederive: async () => {
            const raw = await callModel({
              step: "design.variant-restructured.rederive",
              model: modelFor("variant"),
              messages: [{ role: "user", content: buildDesignRestructuredVariantPrompt(baseTree!, tasteProfile) }],
              maxTokens: v6Budgets.variantMaxTokens,
              temperature: 0.5,
              jsonMode: true,
            });
            return parseVariantResponse(raw);
          },
        }),
      ]);

      pushedTree = pushedGuard.tree;
      restructuredTree = restructuredGuard.tree;
      v6Debug.variantVisualScores = [
        {
          variant: "pushed",
          score: pushedGuard.visualScore,
          rederived: pushedGuard.rederived || undefined,
        },
        {
          variant: "restructured",
          score: restructuredGuard.visualScore,
          rederived: restructuredGuard.rederived || undefined,
        },
      ];
    }
  }

  const baseSerialized = JSON.stringify(baseTree);
  const pushedSerialized = JSON.stringify(pushedTree);
  const restructuredSerialized = JSON.stringify(restructuredTree);
  const includePushed = pushedSerialized !== baseSerialized;
  const includeRestructured =
    restructuredSerialized !== baseSerialized && restructuredSerialized !== pushedSerialized;

  const variants: V6DesignVariant[] = [
    {
      id: `v6-base-${Date.now()}`,
      name: "Variant A — Faithful",
      pageTree: baseTree,
      pageTreeSource: "ai",
      description: "V6 DesignNode — editorial quality generation.",
      previewImage: createVariantPreviewImage("Faithful", tokens),
      sourcePrompt: prompt,
      createdAt: new Date().toISOString(),
      strategy: "safe",
      strategyLabel: "Faithful",
      tasteGate: baseTasteGate,
      intentProfile,
      designKnobs: knobVector,
    },
  ];

  if (includePushed) {
    const pushedTasteGate = evaluateV6TasteGate({
      tree: pushedTree,
      tasteProfile: tasteProfile ?? null,
      layeredTaste,
      intentProfile,
      knobVector,
      fidelityMode: resolvedFidelityMode,
    });
    variants.push({
      id: `v6-pushed-${Date.now()}`,
      name: "Variant B — Pushed",
      pageTree: pushedTree,
      pageTreeSource: "ai",
      description: "V6 DesignNode — bolder interpretation.",
      previewImage: createVariantPreviewImage("Pushed", tokens),
      sourcePrompt: prompt,
      createdAt: new Date().toISOString(),
      strategy: "creative",
      strategyLabel: "Pushed",
      tasteGate: {
        ...pushedTasteGate,
        repaired: false,
        attempts: 1,
        warnings: pushedTasteGate.passed ? [] : pushedTasteGate.validation.violations.map((v) => v.message),
      },
      intentProfile,
      designKnobs: knobVector,
    });
  }

  if (includeRestructured) {
    const restructuredTasteGate = evaluateV6TasteGate({
      tree: restructuredTree,
      tasteProfile: tasteProfile ?? null,
      layeredTaste,
      intentProfile,
      knobVector,
      fidelityMode: resolvedFidelityMode,
    });
    variants.push({
      id: `v6-restructured-${Date.now()}`,
      name: "Variant C — Restructured",
      pageTree: restructuredTree,
      pageTreeSource: "ai",
      description: "V6 DesignNode — different layout, same taste.",
      previewImage: createVariantPreviewImage("Restructured", tokens),
      sourcePrompt: prompt,
      createdAt: new Date().toISOString(),
      strategy: "alternative",
      strategyLabel: "Restructured",
      tasteGate: {
        ...restructuredTasteGate,
        repaired: false,
        attempts: 1,
        warnings: restructuredTasteGate.passed ? [] : restructuredTasteGate.validation.violations.map((v) => v.message),
      },
      intentProfile,
      designKnobs: knobVector,
    });
  }

  logSafe(`[V6-GEN] Complete — returning ${variants.length} DesignNode variant(s)`);
  return {
    ok: true,
    siteName: resolvedSiteName,
    generationResult: "v6",
    v6Debug,
    variants,
  };
}
