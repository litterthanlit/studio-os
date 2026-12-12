import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { TasteProfile } from "@/types/taste-profile";
import type { IntentProfile, IntentReferenceInput } from "@/types/intent-profile";
import { buildIntentReferences, resolveIntentProfile } from "@/lib/canvas/intent-classifier";
import type { SiteType } from "@/lib/canvas/templates";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { CompositionAnalysis } from "@/types/composition-analysis";
import type { DesignNode } from "@/lib/canvas/design-node";
import {
  callModel,
  describeModelFailure,
  getV6TokenBudgets,
  type ModelFailureInfo,
  tracedCompletion,
  hasModelKeyFor,
  MISSING_MODEL_KEY,
  modelFor,
  cacheablePromptParts,
} from "@/lib/ai/model-router";
import { labeledReferenceBlocks } from "@/lib/intent/labels";
import { layeredKnobOptions, type LayeredTaste } from "@/lib/taste/compile";
import { buildCompositionBlueprint } from "@/lib/canvas/composition-blueprint";
import { deriveDesignKnobs, type DesignKnobVector } from "@/lib/canvas/design-knobs";
import { validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { resolveDesignMediaUrls } from "@/lib/canvas/design-media-resolver";
import { emptyBodyReason } from "@/lib/verify/empty-body";
import {
  buildDesignTreePromptParts,
  resolveEffectiveArchetype,
} from "@/lib/canvas/design-tree-prompt";
import {
  evaluateV6TasteGate,
  parseDesignNodeResponse,
  type V6TasteGate,
} from "@/lib/canvas/generate-design-core";
import {
  buildScreenSetContext,
  summarizeScreenTree,
  type AppScreenPlanItem,
} from "@/lib/canvas/screen-context-builder";
import { API_LIMITS, logSafe, warnSafe } from "@/lib/security/api-guard";
import { prioritizePromptReferenceInputs } from "@/lib/canvas/reference-selection";
import type { Breakpoint } from "@/lib/canvas/unified-canvas-state";

export type { AppScreenPlanItem } from "@/lib/canvas/screen-context-builder";

export type GeneratedAppScreen = {
  id: string;
  name: string;
  screenRole: string;
  screenPurpose: string;
  pageTree: DesignNode;
  tasteGate: V6TasteGate | null;
};

export type GenerateAppScreenSetInput = {
  prompt: string;
  tokens: DesignSystemTokens;
  siteName?: string;
  siteType?: SiteType;
  tasteProfile?: TasteProfile | null;
  referenceUrls?: string[];
  fidelityMode?: FidelityMode;
  breakpoint?: Breakpoint;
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
  /** Step events for async runs: "planned", "screen-complete", "screen-failed". */
  onProgress?: (step: string, detail?: string) => void | Promise<void>;
  /** Progress saved by an earlier invocation of the same run: the plan is reused and done screens are kept. */
  resume?: ScreenSetProgress | null;
  /** Called after the plan and after every screen attempt, so the next invocation can resume from it. */
  onCheckpoint?: (progress: ScreenSetProgress) => Promise<void>;
  /**
   * Set when a later invocation can pick up the remaining screens (engine runs). This call then
   * attempts at most one screen and returns the rest as pending. Without it, screens run until
   * the deadline and the rest are reported missing.
   */
  continuable?: boolean;
  /** Epoch ms by which this call must return; defaults to start + 270 s. */
  deadlineAtMs?: number;
};

/** Everything a later invocation needs to carry on with the same screen set. */
export type ScreenSetProgress = {
  siteName: string;
  plan: AppScreenPlanItem[];
  intentProfile: IntentProfile;
  designKnobs: DesignKnobVector;
  effectiveArchetype: string;
  screens: GeneratedAppScreen[];
  /** Attempts per plan id (a screen gets MAX_SCREEN_ATTEMPTS). */
  attempts: Record<string, number>;
  /** Why the last attempt of each failed screen failed. */
  failures: Record<string, string>;
};

export type GenerateAppScreenSetResult =
  | {
      ok: true;
      siteName: string;
      plan: AppScreenPlanItem[];
      screens: GeneratedAppScreen[];
      intentProfile: IntentProfile;
      designKnobs: DesignKnobVector;
      effectiveArchetype: string;
      /** Planned screens not produced yet that still have attempts left (continuable calls only). */
      pendingScreenIds: string[];
      /** Why each missing screen failed. */
      failures: Record<string, string>;
    }
  | {
      ok: false;
      failure: ModelFailureInfo | { kind: "v6-failed"; message: string } | null;
      error: string;
    };

function parseScreenPlan(raw: string): AppScreenPlanItem[] {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("No JSON in screen plan response");
  const parsed = JSON.parse(jsonMatch[0]) as { screens?: unknown[] };
  if (!Array.isArray(parsed.screens) || parsed.screens.length === 0) {
    throw new Error("Screen plan missing screens array");
  }

  return parsed.screens.slice(0, 6).map((item, index) => {
    const screen = item as Record<string, unknown>;
    const name = typeof screen.name === "string" ? screen.name : `Screen ${index + 1}`;
    const purpose = typeof screen.purpose === "string" ? screen.purpose : name;
    const screenRole =
      typeof screen.screenRole === "string"
        ? screen.screenRole
        : typeof screen.id === "string"
          ? screen.id
          : name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const keyElements = Array.isArray(screen.keyElements)
      ? screen.keyElements.filter((el): el is string => typeof el === "string").slice(0, 8)
      : [purpose];

    return {
      id: typeof screen.id === "string" ? screen.id : `screen-${index + 1}`,
      name,
      purpose,
      screenRole,
      keyElements,
    };
  });
}

async function planAppScreens(args: {
  prompt: string;
  siteName: string;
  intentProfile: IntentProfile;
  effectiveArchetype: string;
}): Promise<AppScreenPlanItem[]> {
  const planPrompt = `You are planning a multi-screen app UI flow for a design tool.

Brief: "${args.prompt}"
Product name: ${args.siteName}
Output type: ${args.intentProfile.outputType}
Archetype: ${args.effectiveArchetype}

Return JSON only:
{
  "screens": [
    {
      "id": "settings",
      "name": "Settings",
      "screenRole": "settings",
      "purpose": "Account and app preferences",
      "keyElements": ["profile row", "notification toggles", "sign out"]
    }
  ]
}

Rules:
- 2-5 screens that match the brief (e.g. settings + billing + members)
- screenRole = short kebab-case route slug
- keyElements = 3-6 UI elements per screen
- Shared app shell implied — each screen is one artboard in the same product
- No marketing landing sections`;

  const raw = await callModel({
    step: "screens.plan",
    model: modelFor("generate"),
    messages: [{ role: "user", content: planPrompt }],
    maxTokens: 1200,
    temperature: 0.3,
    jsonMode: true,
  });

  return parseScreenPlan(raw);
}

/** A screen gets this many tries (validation failures, empty bodies, model errors) before it is reported missing. */
export const MAX_SCREEN_ATTEMPTS = 2;
/** A screen call takes about a minute, sometimes two; none starts with less time than this left. */
export const SCREEN_RESERVE_MS = 100_000;
const DEFAULT_CALL_BUDGET_MS = 270_000;

/**
 * What the retry of a failed screen is told. A tree cut off at the output limit (benchmark and
 * QA: data-heavy screens such as a members table) needs a smaller tree, not the same request.
 */
export function retryNoteFor(failure: string | undefined): string {
  if (!failure) return "";
  if (/truncat/i.test(failure)) {
    return "\n\nA previous attempt at this screen ran past the output limit and was cut off. Make this tree compact: at most 5 rows in any table or list, at most about 120 nodes, short ids, and omit styles that match the defaults.";
  }
  return `\n\nA previous attempt at this screen was rejected: ${failure}. Fill the screen body with the required elements.`;
}

/** Planned screens not produced yet that still have attempts left, in plan order. */
export function pendingScreenIds(progress: Pick<ScreenSetProgress, "plan" | "screens" | "attempts">): string[] {
  const produced = new Set(progress.screens.map((screen) => screen.id));
  return progress.plan
    .map((item) => item.id)
    .filter((id) => !produced.has(id) && (progress.attempts[id] ?? 0) < MAX_SCREEN_ATTEMPTS);
}

/**
 * Screens are generated one at a time (each sees the earlier ones). Engine runs are
 * `continuable`: each call attempts one screen and checkpoints, and the run's next serverless
 * invocation carries on, so a set never races the 300 s cap. Other callers generate until the
 * deadline and report the rest missing.
 */
export async function generateAppScreenSet(
  input: GenerateAppScreenSetInput,
): Promise<GenerateAppScreenSetResult> {
  const startedAt = Date.now();
  const deadlineAtMs = input.deadlineAtMs ?? startedAt + DEFAULT_CALL_BUDGET_MS;
  const {
    prompt,
    tokens,
    siteName,
    siteType,
    tasteProfile: requestTaste,
    layeredTaste,
    referenceUrls,
    fidelityMode,
    breakpoint = "desktop",
    compositionData,
    compositionContext,
    references,
    intentClassification,
    onProgress,
    onCheckpoint,
    continuable = false,
  } = input;
  const tasteProfile = layeredTaste?.tasteProfile ?? requestTaste;

  if (!hasModelKeyFor("generate")) {
    return {
      ok: false,
      failure: {
        kind: "missing-key",
        message: MISSING_MODEL_KEY,
      },
      error: MISSING_MODEL_KEY,
    };
  }

  const prioritizedRefs = prioritizePromptReferenceInputs({
    referenceUrls,
    references,
    compositionData,
    compositionContext,
    maxUrls: API_LIMITS.maxReferenceUrls,
  });
  const cappedReferenceUrls = prioritizedRefs.referenceUrls;
  const effectiveReferences = prioritizedRefs.references;
  const effectiveCompositionData = prioritizedRefs.compositionData;
  const resolvedFidelityMode = fidelityMode ?? "balanced";

  let compositionBlueprint = "";
  if (effectiveCompositionData && effectiveCompositionData.length > 0) {
    compositionBlueprint = buildCompositionBlueprint({
      compositions: effectiveCompositionData,
      fidelityMode: resolvedFidelityMode,
    });
  }

  let progress: ScreenSetProgress;
  if (input.resume) {
    progress = structuredClone(input.resume);
  } else {
    const resolvedSiteName = siteName ?? (prompt.trim().slice(0, 40) || "App");
    const intentProfile = await resolveIntentProfile({
      prompt,
      siteType,
      classification: intentClassification,
      references: buildIntentReferences({
        references: effectiveReferences,
        referenceUrls: cappedReferenceUrls,
        compositionData: effectiveCompositionData,
      }),
    });

    const effectiveArchetype = resolveEffectiveArchetype({
      tasteArchetype: tasteProfile?.archetypeMatch,
      intentProfile,
      prompt,
      breakpoint,
    });

    const knobVector = deriveDesignKnobs({
      tasteProfile: tasteProfile ?? null,
      ...layeredKnobOptions(layeredTaste),
      intentProfile,
      compositionData: effectiveCompositionData,
      compositionBlueprint,
      fidelityMode: resolvedFidelityMode,
    });

    let plan: AppScreenPlanItem[];
    try {
      plan = await planAppScreens({
        prompt,
        siteName: resolvedSiteName,
        intentProfile,
        effectiveArchetype,
      });
    } catch (err) {
      const failure = describeModelFailure(err);
      return { ok: false, failure, error: failure.message };
    }
    progress = {
      siteName: resolvedSiteName,
      plan,
      intentProfile,
      designKnobs: knobVector,
      effectiveArchetype,
      screens: [],
      attempts: {},
      failures: {},
    };
    await onProgress?.("planned", plan.map((item) => item.id).join(", "));
    await onCheckpoint?.(progress);
  }

  const { plan, intentProfile, designKnobs: knobVector, effectiveArchetype } = progress;
  const resolvedSiteName = progress.siteName;
  const v6Budgets = getV6TokenBudgets();
  const referenceImageBlocks = labeledReferenceBlocks(cappedReferenceUrls.slice(0, 4), effectiveReferences);

  let attemptedThisCall = 0;
  for (;;) {
    const nextId = pendingScreenIds(progress)[0];
    if (!nextId) break;
    if (continuable && attemptedThisCall >= 1) break;
    const timeLeft = deadlineAtMs - Date.now();
    // A continuable call hands a short slot to the next invocation; otherwise the first screen always starts.
    if (timeLeft < SCREEN_RESERVE_MS && (continuable || attemptedThisCall > 0 || progress.screens.length > 0)) {
      logSafe("[SCREEN-SET] Time budget reached", { generated: progress.screens.length, pending: pendingScreenIds(progress).length });
      break;
    }
    attemptedThisCall++;
    const index = plan.findIndex((item) => item.id === nextId);
    const screenPlan = plan[index]!;
    progress.attempts[nextId] = (progress.attempts[nextId] ?? 0) + 1;

    const generatedSummaries = plan.flatMap((item) => {
      const screen = progress.screens.find((entry) => entry.id === item.id);
      return screen ? [{ name: screen.name, summary: summarizeScreenTree(screen.pageTree) }] : [];
    });
    const screenContext = buildScreenSetContext({
      plan,
      currentIndex: index,
      generatedSummaries,
    });

    const screenPromptParts = buildDesignTreePromptParts(tokens, prompt, resolvedSiteName, {
      tasteProfile: tasteProfile ?? null,
      layeredTaste,
      intentProfile,
      knobVector,
      fidelityMode: resolvedFidelityMode,
      compositionBlueprint,
      compositionContext: prioritizedRefs.compositionContext,
      breakpoint,
    });
    const retryNote = retryNoteFor(progress.failures[nextId]);
    const screenSuffix = `${screenPromptParts.suffix}

${screenContext}

## Current Screen Focus
Generate ONLY the complete DesignNode tree for: "${screenPlan.name}"
Screen role: ${screenPlan.screenRole}
Purpose: ${screenPlan.purpose}
Required elements: ${screenPlan.keyElements.join(", ")}

Return one root frame representing this single app screen (with full shell if desktop/mobile grammar requires it).
Keep the tree within the output budget: tables and lists show 5-8 representative rows, not every record.${retryNote}`;

    const fail = async (reason: string) => {
      progress.failures[nextId] = reason;
      // Production logs keep why a screen failed (a reason, never the tree or the prompt).
      warnSafe("[SCREEN-SET] Screen attempt failed", { screen: screenPlan.id, attempt: progress.attempts[nextId], reason: reason.slice(0, 200) });
      await onProgress?.("screen-failed", `${screenPlan.id} (attempt ${progress.attempts[nextId]}): ${reason}`.slice(0, 200));
    };

    try {
      const response = await tracedCompletion("screens.screen", {
        model: modelFor("generate"),
        messages: [{
          role: "user",
          content: [
            ...cacheablePromptParts(screenPromptParts.prefix, screenSuffix),
            ...referenceImageBlocks,
          ],
        }],
        max_tokens: v6Budgets.baseMaxTokens,
        temperature: 0.45,
        response_format: { type: "json_object" },
      });

      const raw = response.choices[0]?.message?.content ?? "";
      const finishReason = response.choices[0]?.finish_reason;
      const parsed = parseDesignNodeResponse(raw, finishReason);
      const validated = validateAndNormalizeDesignTree(parsed);
      if (!validated.ok) {
        await fail(`invalid tree (${validated.reason})`);
      } else if (finishReason === "length" && progress.attempts[nextId]! < MAX_SCREEN_ATTEMPTS) {
        // A cut-off screen lost an unknown share of its body: retry it compact. The last attempt keeps what it finished.
        await fail(`Truncated: the answer was cut off after ${validated.tree.children?.length ?? 0} sections`);
      } else {
        const tree = await resolveDesignMediaUrls(validated.tree);
        const empty = emptyBodyReason(tree, "screen");
        if (empty) {
          await fail(empty);
        } else {
          const gate = evaluateV6TasteGate({
            tree,
            tasteProfile: tasteProfile ?? null,
            layeredTaste,
            intentProfile,
            knobVector,
            fidelityMode: resolvedFidelityMode,
          });
          progress.screens.push({
            id: screenPlan.id,
            name: screenPlan.name,
            screenRole: screenPlan.screenRole,
            screenPurpose: screenPlan.purpose,
            pageTree: tree,
            tasteGate: {
              ...gate,
              repaired: false,
              attempts: progress.attempts[nextId]!,
              warnings: gate.passed ? [] : gate.validation.violations.map((v) => v.message),
            },
          });
          delete progress.failures[nextId];
          await onProgress?.("screen-complete", screenPlan.id);
        }
      }
    } catch (err) {
      await fail(err instanceof Error ? err.message.slice(0, 160) : "model call failed");
    }
    await onCheckpoint?.(progress);
  }

  const pending = continuable ? pendingScreenIds(progress) : [];
  const order = new Map(plan.map((item, index) => [item.id, index]));
  const screens = [...progress.screens].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  if (screens.length === 0 && pending.length === 0) {
    const reasons = Object.entries(progress.failures).map(([id, reason]) => `${id}: ${reason}`).join("; ");
    const message = `No screens generated successfully${reasons ? ` (${reasons})` : ""}`.slice(0, 400);
    return {
      ok: false,
      failure: { kind: "v6-failed", message },
      error: message,
    };
  }

  return {
    ok: true,
    siteName: resolvedSiteName,
    plan,
    screens,
    intentProfile,
    designKnobs: knobVector,
    effectiveArchetype,
    pendingScreenIds: pending,
    failures: progress.failures,
  };
}
