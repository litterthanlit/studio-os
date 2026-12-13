/**
 * Proof gate — Task A2: AI Harness Un-Sabotage, Unified Effective Design State & 300s Run Recovery.
 *
 * Covers:
 * 1. Token poisoning prevention (`PromptComposerV2.tsx`), explicit `userOverrides` survival across
 *    stale `briefCacheKey` re-extraction (`compileTaste`), multi-role + annotation forwarding, and
 *    `tasteCacheKey` propagation through `resolveAgentDesignState`.
 * 2. Prompt shorthand fixes (`RESPONSIVE EXAMPLE`), Studio OS `#4B57DB`/`#EDF1FE`/`#FAFAF8` leak
 *    prevention on default tokens, IR v7 `icon`/`input`/`svg` section prompt + `layeredTaste`,
 *    `isValidGrid` balanced-parenthesis `minmax()` support + CSS injection rejection, `normalizeStyle`
 *    string/numeric `padding`, `"px"` `gap`, `gridTemplateColumns` alias, and `effect.color` sanitization.
 * 3. Non-destructive `repairDesignNodeTaste` (no color rewrite on spacing-only violations; preserves
 *    `#FFFFFF` text on dark buttons) and SaaS-safe `scoreDesignNodeTaste` (no pricing/testimonial penalty
 *    on `premium-saas`, preserved on `editorial-brand`).
 * 4. Unified `loadEffectiveAgentDesignState` + `tasteTargets` parity across `buildAgentDesignBrief`,
 *    `checkTaste`, and `executeAgentCritiqueDesign` with learned preferences, `Status:` subtree and
 *    minor neutral gray exemptions in `judgeTaste`, and `ComponentMaster` `resolveTree` resolution.
 * 5. `R-03` type-scale measurement & cache bypass, `R-08`/`R-09` conflict provenance & directives,
 *    responsive `screenIdForArtboard` & single-proposal retraction, `verify` + `persist` valid-variant
 *    promotion, `generateV6DesignVariants` duplicate-variant omission & `taste-retry` resilience,
 *    `runVisualLoopV3` `JudgeOutputError` catch, Haiku price table, and `>310s` run timeout recovery.
 *
 * Run: npm run proof:harness-integrity
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { GET as getAgentRun } from "../app/api/agent/runs/[id]/route";
import { GET as getEngineRun, POST as postEngineRun } from "../app/api/engine/runs/[id]/route";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { executeAgentCritiqueDesign } from "../lib/agent/agent-critique";
import { resolveAgentDesignState } from "../lib/agent/agent-design-state";
import { executeAgentGenerateScreenSet } from "../lib/agent/agent-generation";
import { executeAgentRun, statusForOutcome } from "../lib/agent/agent-runs";
import { loadEffectiveAgentDesignState } from "../lib/agent/effective-design-state";
import { estimateModelCostUsd, getModelPrice } from "../lib/ai/model-prices";
import { setRouterForTesting } from "../lib/ai/model-router";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { resolveTree } from "../lib/canvas/component-resolver";
import type { ComponentMaster, DesignNode } from "../lib/canvas/design-node";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designStyleToCSS } from "../lib/canvas/design-style-to-css";
import { deriveDesignKnobs } from "../lib/canvas/design-knobs";
import { scoreDesignNodeTaste } from "../lib/canvas/design-node-taste-scorer";
import {
  computeDesignNodeTasteMetrics,
  repairDesignNodeTaste,
  resolveEffectivePalette,
  validateDesignNodeTaste,
  type DesignTasteValidationResult,
} from "../lib/canvas/design-node-taste-validator";
import {
  buildDesignTreePromptParts,
  buildDesignTreeSectionPrompt,
  looseArchetypeGrammar,
} from "../lib/canvas/design-tree-prompt";
import {
  isValidGrid,
  sanitizeTreeStyles,
  splitGridTracks,
  validateAndNormalizeDesignTree,
} from "../lib/canvas/design-tree-validator";
import { compileTasteToDirectives } from "../lib/canvas/directive-compiler";
import { generateV6DesignVariants } from "../lib/canvas/generate-design-core";
import type { ScreenSetProgress } from "../lib/canvas/generate-screen-set-core";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import {
  buildTasteImageContent,
  buildTasteSignature,
  normalizeTasteReferences,
} from "../lib/canvas/taste-extract-inputs";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import { runVisualLoopV3 } from "../lib/canvas/visual-loop-v3";
import { checkpointsFromRun } from "../lib/engine/pipeline";
import { createMemoryRunStore, runStoreFor, type RunRecord } from "../lib/engine/run-store";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";
import { buildBrief } from "../lib/engine/steps/buildBrief";
import { compileTaste } from "../lib/engine/steps/compileTaste";
import { persist } from "../lib/engine/steps/persist";
import { verify } from "../lib/engine/steps/verify";
import { ANALYZER_VERSION } from "../lib/engine/types";
import { buildDesignBrief, briefCacheKey, briefToDirectives } from "../lib/intent/brief";
import { hexToRgb, rgbToOklab } from "../lib/intent/measure/color";
import type { ReferencePerception } from "../lib/intent/perceive";
import { checkTaste } from "../lib/taste-check/check-taste";
import { judgeTaste } from "../lib/taste-check/rules";
import { tasteTargets } from "../lib/taste-check/targets";
import type { PageFacts } from "../lib/taste-check/types";
import { compileLayeredTaste, layeredTokens } from "../lib/taste/compile";
import { extractTasteProfile } from "../lib/taste/extract-core";
import {
  createPreferenceRecorder,
  proposalsFromSignal,
  regenerationTarget,
  screenIdForArtboard,
  type KnownPreference,
} from "../lib/taste/preferences";
import { JudgeOutputError } from "../lib/verify/judge";
import type { TasteProfile } from "../types/taste-profile";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

function makeTasteProfile(overrides: Partial<TasteProfile> = {}): TasteProfile {
  return {
    summary: "Editorial warm minimalism with high-contrast serif headlines.",
    adjectives: ["editorial", "warm", "minimal"],
    archetypeMatch: "editorial-brand",
    archetypeConfidence: 0.82,
    layoutBias: {
      density: "spacious",
      rhythm: "asymmetric",
      heroStyle: "full-bleed",
      sectionFlow: "editorial-grid",
      gridBehavior: "editorial",
      whitespaceIntent: "breathing",
    },
    typographyTraits: {
      scale: "dramatic",
      headingTone: "editorial",
      bodyTone: "literary",
      contrast: "high",
      casePreference: "mixed",
      recommendedPairings: ["Instrument Serif", "Inter"],
    },
    colorBehavior: {
      mode: "light",
      palette: "neutral-plus-accent",
      accentStrategy: "single-pop",
      saturation: "muted",
      temperature: "warm",
      suggestedColors: {
        background: "#FAF7F2",
        surface: "#FFFFFF",
        text: "#18181B",
        accent: "#C2410C",
        secondary: "#52525B",
      },
    },
    imageTreatment: {
      style: "editorial",
      sizing: "full-bleed",
      treatment: "raw",
      cornerRadius: "none",
      borders: false,
      shadow: "none",
      aspectPreference: "landscape",
    },
    ctaTone: {
      style: "editorial",
      shape: "sharp",
      hierarchy: "primary-dominant",
    },
    avoid: [],
    confidence: 0.85,
    referenceCount: 2,
    dominantReferenceType: "ui-screenshot",
    warnings: [],
    ...overrides,
  };
}

function makeValidPageTree(label: string, accent = "#C2410C"): DesignNode {
  return {
    id: `root-${label}`,
    type: "frame",
    name: `${label} Page`,
    style: {
      width: 1440,
      display: "flex",
      flexDirection: "column",
      background: "#FAF7F2",
      foreground: "#18181B",
    },
    children: [
      {
        id: `hero-${label}`,
        type: "frame",
        name: "Hero",
        style: {
          width: "fill",
          height: 640,
          display: "flex",
          flexDirection: "column",
          gap: 20,
          padding: { top: 96, right: 80, bottom: 96, left: 80 },
          background: "#FAF7F2",
        },
        children: [
          {
            id: `h1-${label}`,
            type: "text",
            name: "Headline",
            style: { fontFamily: "Instrument Serif", fontSize: 56, fontWeight: 400, foreground: "#18181B" },
            content: { text: `${label} Craftsmanship` },
          },
          {
            id: `sub-${label}`,
            type: "text",
            name: "Subtext",
            style: { fontFamily: "Inter", fontSize: 16, foreground: "#52525B" },
            content: { text: "Quiet objects shaped for everyday rituals." },
          },
          {
            id: `cta-${label}`,
            type: "button",
            name: "Primary CTA",
            style: {
              background: accent,
              foreground: "#FFFFFF",
              borderRadius: 4,
              padding: { top: 12, right: 24, bottom: 12, left: 24 },
              fontFamily: "Inter",
              fontSize: 14,
              fontWeight: 600,
            },
            content: { text: "Explore Collection" },
          },
        ],
      },
      {
        id: `story-${label}`,
        type: "frame",
        name: "Story",
        style: {
          width: "fill",
          display: "grid",
          gridTemplate: "240px minmax(0, 1fr)",
          gap: 48,
          padding: { top: 80, right: 80, bottom: 80, left: 80 },
          background: "#FFFFFF",
        },
        children: [
          {
            id: `kicker-${label}`,
            type: "text",
            name: "Kicker",
            style: { fontFamily: "Inter", fontSize: 12, foreground: "#52525B" },
            content: { text: "ATELIER NOTES" },
          },
          {
            id: `body-${label}`,
            type: "text",
            name: "Body",
            style: { fontFamily: "Inter", fontSize: 16, lineHeight: 1.6, foreground: "#18181B" },
            content: { text: "Every batch is thrown, glazed, and fired in small numbered editions." },
          },
        ],
      },
    ],
  };
}

async function testTokenPoisoningAndCompileTaste() {
  // 1a. PromptComposerV2 never overwrites project tokens when sources.designTokens === "default".
  const composerSource = readFileSync("app/canvas-v1/components/PromptComposerV2.tsx", "utf8");
  assert.ok(
    composerSource.includes('if (payload.sources.designTokens === "derived")'),
    "PromptComposerV2 gates token persistence strictly on derived tokens",
  );
  assert.ok(
    !composerSource.includes('payload.sources.designTokens === "derived" || !projectTokens'),
    "PromptComposerV2 no longer poisons empty projectTokens with Studio OS default tokens",
  );

  // 1b. compileTaste preserves explicit userOverrides across stale briefCacheKey re-extractions,
  // saves clean derived profile, and forwards multi-role + annotation metadata.
  const explicitOverrides: NonNullable<TasteProfile["userOverrides"]> = {
    palette: ["#111111", "#FF5500", "#FAF7F2"],
    headingFont: "Playfair Display",
  };
  const storedWithOverrides = makeTasteProfile({ userOverrides: explicitOverrides });
  const freshExtracted = makeTasteProfile({ summary: "Freshly extracted profile" });

  let capturedExtractRefs: any[] = [];
  let savedDerivedProfile: TasteProfile | null = null;
  let savedCacheKey: string | null = null;

  const checkpoint = await compileTaste.run({
    runId: "run_compile_proof",
    input: {
      projectId: "proj_1",
      mode: "screen",
      target: "editor",
      prompt: "Editorial ceramics studio",
      references: [],
      screenId: "site-1:Home",
    },
    deps: {
      loadProjectState: async () => ({
        tasteProfile: storedWithOverrides,
        designTokens: null,
        tasteCacheKey: "stale_cache_key_v1",
      }),
      saveDerivedTaste: async (profile: TasteProfile, key: string) => {
        savedDerivedProfile = profile;
        savedCacheKey = key;
      },
      loadLearned: async () => [],
      analyzeImages: async () => ({ ok: false, error: "skip" }),
      extractTaste: async (body: any) => {
        capturedExtractRefs = body.references ?? [];
        return {
          ok: true,
          profile: freshExtracted,
          tokens: { ...defaultDesignTokens(), colors: { ...defaultDesignTokens().colors, accent: "#C2410C" } },
          cached: false,
        } as any;
      },
    } as any,
    checkpoints: {
      resolveAssets: {
        assets: [
          {
            id: "ref-1",
            url: "https://example.com/ref1.png",
            hash: "hash-1",
            weight: "primary",
            annotation: "Use generous editorial margins",
            roles: ["layout", "color"],
          },
        ],
      },
      analyzeReferences: { analyses: [] },
      buildBrief: {
        brief: {
          goal: "Editorial ceramics studio",
          outputType: "marketing-site",
          outputTypeConfidence: 0.9,
          references: [
            { assetId: "ref-1", weight: "primary", roles: ["layout", "color"], roleSource: "explicit" },
          ],
          constraints: [],
          conflicts: [],
          questions: [],
        },
        cacheKey: "new_cache_key_v2",
        directives: [],
        intentProfile: {} as any,
        intentClassification: { outputType: "marketing-site", businessGoal: "brand", confidence: 0.9, alternatives: [] },
        kind: "screen",
        breakpoint: "desktop",
      },
    },
    progress: async () => undefined,
    deadlineAtMs: Date.now() + 60_000,
    saveProgress: async () => undefined,
    continuable: false,
  });

  assert.equal(savedCacheKey, "new_cache_key_v2");
  assert.ok(savedDerivedProfile, "saveDerivedTaste called on stale cache key");
  assert.equal(
    (savedDerivedProfile as TasteProfile).userOverrides,
    undefined,
    "saveDerivedTaste saves clean derived profile without explicit userOverrides",
  );
  assert.deepEqual(
    checkpoint.tasteProfile?.userOverrides,
    explicitOverrides,
    "explicit userOverrides survive stale briefCacheKey re-extraction",
  );
  assert.deepEqual(
    checkpoint.layered.tasteProfile?.userOverrides,
    explicitOverrides,
    "layered.tasteProfile retains explicit userOverrides after re-extraction",
  );
  assert.equal(capturedExtractRefs[0]?.role, "layout, palette", "multi-role references join all mapped roles");
  assert.equal(
    capturedExtractRefs[0]?.annotation,
    "Use generous editorial margins",
    "reference annotation is preserved alongside explicit roles",
  );

  // 1c. resolveAgentDesignState exposes tasteCacheKey from stored state.
  const agentDesign = await resolveAgentDesignState({
    auth: {},
    projectId: "proj_1" as any,
    load: async () => ({
      tasteProfile: storedWithOverrides,
      designTokens: null,
      tasteUpdatedAt: 1,
      tokensUpdatedAt: null,
      updatedAt: 1,
      tasteCacheKey: "stored_key_abc",
    }),
  });
  assert.equal(agentDesign.tasteCacheKey, "stored_key_abc");
  console.log("[proof] 1. token poisoning blocked, explicit userOverrides preserved on stale re-extract, multi-role+annotation & tasteCacheKey wired");
}

function testPromptValidatorAndStyleNormalization() {
  const defaultTokens = defaultDesignTokens();

  // 2a. Cached responsive example uses object padding, numeric gap, and gridTemplate.
  const marketingParts = buildDesignTreePromptParts(defaultTokens, "Bakery landing page", "Crumb", {});
  assert.doesNotMatch(marketingParts.prefix, /"padding":\s*"80px 120px"/);
  assert.doesNotMatch(marketingParts.prefix, /"gap":\s*"60px"/);
  assert.doesNotMatch(marketingParts.prefix, /gridTemplateColumns/);
  assert.match(marketingParts.prefix, /"padding":\s*\{\s*"top":\s*80,\s*"right":\s*120,\s*"bottom":\s*80,\s*"left":\s*120\s*\}/);
  assert.match(marketingParts.prefix, /"gap":\s*60/);

  // 2b. Default tokens do not leak Studio OS #4B57DB / #EDF1FE / #FAFAF8 into archetype suffixes.
  for (const archetype of ["premium-saas", "app-dashboard", "app-mobile"] as const) {
    const loose = looseArchetypeGrammar(archetype);
    assert.doesNotMatch(loose, /#4B57DB|#EDF1FE|#FAFAF8/i, `looseArchetypeGrammar(${archetype}) free of chrome hexes`);
    const withTaste = buildDesignTreePromptParts(defaultTokens, "Product workspace", "Workspace", {
      tasteProfile: makeTasteProfile({ archetypeMatch: archetype }),
      intentProfile:
        archetype === "app-dashboard"
          ? ({
              summary: "Dashboard",
              outputType: "web-app-ui",
              businessGoal: "saas",
              confidence: 0.9,
              contentPriority: ["metrics"],
              mustInclude: [],
              mustAvoid: [],
              copyTone: "concise",
              literalness: "balanced",
              referenceRoles: [],
              alternatives: [],
            } as any)
          : undefined,
    });
    assert.doesNotMatch(
      withTaste.suffix.split("## Design Tokens")[0]!,
      /#4B57DB|#EDF1FE|#FAFAF8/i,
      `archetype grammar (${archetype}) with default tokens does not force Studio OS chrome hexes`,
    );
  }

  // 2c. Section prompt lists all 8 IR v7 child types and compiles layeredTaste.
  const layered = compileLayeredTaste({
    derived: makeTasteProfile(),
    learned: [
      {
        id: "pref-hfont",
        dimension: "headingFont",
        rule: "Use Fraunces for headings",
        value: "Fraunces",
        scope: { level: "project", targetId: "proj_1" },
        confidence: 0.9,
      },
    ],
    scope: { projectId: "proj_1" },
  });
  const sectionPrompt = buildDesignTreeSectionPrompt(
    defaultTokens,
    "Hero",
    { above: "Nav", below: "Features" },
    { layeredTaste: layered },
  );
  assert.match(sectionPrompt, /Valid child types: frame, text, image, button, divider, icon, input, svg/);
  assert.match(sectionPrompt, /Fraunces/);

  // 2d. splitGridTracks & isValidGrid support minmax() and reject CSS injection.
  assert.deepEqual(splitGridTracks("240px minmax(0, 1fr)"), ["240px", "minmax(0, 1fr)"]);
  assert.equal(isValidGrid("240px minmax(0, 1fr)"), true);
  assert.equal(isValidGrid("minmax(200px, 1fr) 2fr"), true);
  assert.equal(isValidGrid("auto minmax(0, 1fr) auto"), true);
  assert.equal(isValidGrid("repeat(3, minmax(0, 1fr))"), true);
  assert.equal(isValidGrid("repeat(2, 1fr); position: fixed"), false);
  assert.equal(isValidGrid("1fr url(https://evil.example/x.png)"), false);

  // 2e. validateAndNormalizeDesignTree normalizes shorthand padding/gap/gridTemplateColumns & sanitizes effect.color.
  const rawTree = {
    id: "root",
    type: "frame",
    name: "Root",
    style: {
      width: 1440,
      padding: 24,
      gap: "32px",
    },
    children: [
      {
        id: "sec-1",
        type: "frame",
        name: "Hero",
        style: {
          display: "grid",
          gridTemplateColumns: "240px minmax(0, 1fr)",
          padding: "80px 120px",
          gap: "24px",
          effects: [
            {
              id: "fx-1",
              type: "dropShadow",
              enabled: true,
              x: 0,
              y: 4,
              blur: 12,
              spread: 0,
              color: "red; background:url(https://evil.example)",
            },
          ],
        },
        children: [
          { id: "t-1", type: "text", name: "Title", style: { fontSize: 32 }, content: { text: "Hello" } },
        ],
      },
    ],
  };
  const normalized = validateAndNormalizeDesignTree(rawTree);
  if (!normalized.ok) {
    assert.fail(normalized.reason);
  }
  assert.deepEqual(normalized.tree.style.padding, { top: 24, right: 24, bottom: 24, left: 24 });
  assert.equal(normalized.tree.style.gap, 32);
  const hero = normalized.tree.children![0]!;
  assert.equal(hero.style.display, "grid");
  assert.equal(hero.style.gridTemplate, "240px minmax(0, 1fr)");
  assert.equal((hero.style as any).gridTemplateColumns, undefined);
  assert.deepEqual(hero.style.padding, { top: 80, right: 120, bottom: 80, left: 120 });
  assert.equal(hero.style.gap, 24);
  const shadow = hero.style.effects![0] as { color: string };
  assert.doesNotMatch(shadow.color, /url\(|;/i);
  console.log("[proof] 2. prompt shorthands, chrome hex leaks, minmax() grid validator, shorthand normalization & effect sanitization verified");
}

function testTasteRepairAndSaasScoring() {
  const taste = makeTasteProfile();
  const knobs = deriveDesignKnobs({ tasteProfile: taste, intentProfile: null, fidelityMode: "balanced" });
  const directives = compileTasteToDirectives(taste, "balanced");
  const palette = resolveEffectivePalette(directives, knobs, taste);

  // 3a. Spacing-only violation does NOT rewrite node colors.
  const crampedTree = makeValidPageTree("Cramped", "#3B82F6");
  crampedTree.children![0]!.style.padding = { top: 12, right: 12, bottom: 12, left: 12 };
  crampedTree.children![1]!.style.padding = { top: 12, right: 12, bottom: 12, left: 12 };
  const spacingOnlyValidation = {
    passed: false,
    score: 80,
    repairable: true,
    violations: [
      {
        severity: "hard" as const,
        dimension: "structure" as const,
        message: "Average section padding 12px below target 56px",
        repair: "adjust-spacing" as const,
      },
    ],
    metrics: validateDesignNodeTaste({
      tree: crampedTree,
      tasteProfile: taste,
      intentProfile: null,
      knobVector: knobs,
      directives,
      fidelityMode: "balanced",
    }).metrics,
  };
  const repairedSpacingOnly = repairDesignNodeTaste(crampedTree, spacingOnlyValidation, palette);
  const ctaAfterSpacing = repairedSpacingOnly.children![0]!.children![2]!;
  assert.equal(ctaAfterSpacing.style.background, "#3B82F6", "spacing-only repair never rewrites node colors");
  assert.equal(ctaAfterSpacing.style.foreground, "#FFFFFF", "spacing-only repair preserves button text color");

  // 3b. Palette replacement rewrites off-palette fill while preserving #FFFFFF text on dark buttons.
  const fullValidation = validateDesignNodeTaste({
    tree: crampedTree,
    tasteProfile: taste,
    intentProfile: null,
    knobVector: knobs,
    directives,
    fidelityMode: "balanced",
  });
  assert.ok(fullValidation.violations.some((v) => v.repair === "replace-with-nearest-palette"));
  const repairedPalette = repairDesignNodeTaste(crampedTree, fullValidation, palette);
  const ctaAfterPalette = repairedPalette.children![0]!.children![2]!;
  assert.notEqual(ctaAfterPalette.style.background, "#3B82F6", "off-palette button fill is replaced");
  assert.equal(ctaAfterPalette.style.foreground, "#FFFFFF", "#FFFFFF foreground on button is preserved");

  // 3c. SaaS pages are not penalized for pricing/testimonials, while editorial pages still are.
  const saasTree = makeValidPageTree("SaaS", "#2563EB");
  saasTree.children!.push(
    {
      id: "sec-pricing",
      type: "frame",
      name: "Pricing Tiers",
      style: { width: "fill", padding: { top: 64, right: 64, bottom: 64, left: 64 }, background: "#FFFFFF" },
      children: [{ id: "p-t", type: "text", name: "Tier", style: { fontSize: 24 }, content: { text: "$29/mo Pro Plan" } }],
    },
    {
      id: "sec-testimonials",
      type: "frame",
      name: "Customer Testimonials",
      style: { width: "fill", padding: { top: 64, right: 64, bottom: 64, left: 64 }, background: "#FAF7F2" },
      children: [{ id: "q-t", type: "text", name: "Quote", style: { fontSize: 18 }, content: { text: "Saved our team hours." } }],
    },
  );
  const saasTaste = makeTasteProfile({
    archetypeMatch: "premium-saas",
    layoutBias: { density: "balanced", asymmetry: "none", rhythm: "even", gridPreference: "modular" } as any,
  });
  const saasKnobs = deriveDesignKnobs({ tasteProfile: saasTaste, intentProfile: null, fidelityMode: "balanced" });
  const saasDirectives = compileTasteToDirectives(saasTaste, "balanced");
  const saasValidation = validateDesignNodeTaste({
    tree: saasTree,
    tasteProfile: saasTaste,
    intentProfile: null,
    knobVector: saasKnobs,
    directives: saasDirectives,
    fidelityMode: "balanced",
  });
  const saasTreeNoPricing = makeValidPageTree("SaaSBase", "#2563EB");
  const saasValidationNoPricing = validateDesignNodeTaste({
    tree: saasTreeNoPricing,
    tasteProfile: saasTaste,
    intentProfile: null,
    knobVector: saasKnobs,
    directives: saasDirectives,
    fidelityMode: "balanced",
  });
  const saasScoreWithPricing = scoreDesignNodeTaste({
    tasteProfile: saasTaste,
    intentProfile: null,
    knobVector: saasKnobs,
    validation: { ...saasValidation, violations: [] },
  });
  const saasScoreWithoutPricing = scoreDesignNodeTaste({
    tasteProfile: saasTaste,
    intentProfile: null,
    knobVector: saasKnobs,
    validation: { ...saasValidationNoPricing, violations: [] },
  });
  assert.equal(
    saasScoreWithPricing.composition,
    saasScoreWithoutPricing.composition,
    "SaaS pricing/testimonials do not penalize composition score",
  );
  assert.equal(
    saasScoreWithPricing.intent,
    saasScoreWithoutPricing.intent,
    "SaaS pricing/testimonials do not penalize intent score",
  );

  // Confirm editorial profile IS still structure-sensitive to pricing/testimonials.
  const editorialScoreLeak = scoreDesignNodeTaste({
    tasteProfile: taste,
    intentProfile: null,
    knobVector: knobs,
    validation: { ...saasValidation, violations: [] },
  });
  assert.ok(editorialScoreLeak.intent < 10, "Editorial profile still penalizes SaaS pricing/testimonial leakage");
  console.log("[proof] 3. repairDesignNodeTaste preserves #FFFFFF & spacing-only colors; scoreDesignNodeTaste spares SaaS pricing/testimonials");
}

async function testUnifiedEffectiveDesignStateAndComponentResolution() {
  const baseTaste = makeTasteProfile();
  const learnedPalette = ["#0F172A", "#F8FAFC", "#EA580C"];
  const effective = await loadEffectiveAgentDesignState({
    auth: {},
    projectId: "proj_unified",
    screenId: "site-1:Home",
    loadDesignState: async () => ({
      tasteProfile: baseTaste,
      designTokens: null,
      tasteUpdatedAt: 1,
      tokensUpdatedAt: null,
      updatedAt: 1,
      tasteCacheKey: "key_1",
    }),
    loadPreferences: async () => [
      {
        id: "pref-pal",
        ownerId: "user_1",
        projectId: "proj_unified",
        dimension: "palette",
        rule: "Use slate + burnt-orange palette",
        value: learnedPalette,
        scope: { level: "project", targetId: "proj_unified" },
        evidence: { eventIds: ["e1"], count: 2 },
        confidence: 0.92,
        status: "accepted",
        origin: "human-edit",
      },
      {
        id: "pref-font",
        ownerId: "user_1",
        dimension: "headingFont",
        rule: "Use Fraunces across all projects",
        value: "Fraunces",
        scope: { level: "user" },
        evidence: { eventIds: ["e2"], count: 3 },
        confidence: 0.95,
        status: "accepted",
        origin: "human-edit",
      },
    ],
    loadSnapshot: async () => null,
  });

  assert.ok(effective.effectiveTaste);
  assert.ok(effective.layeredTaste);

  // 4a. Identical targets across buildAgentDesignBrief, tasteTargets, checkTaste, and executeAgentCritiqueDesign.
  const directTargets = tasteTargets(effective.effectiveTaste!, { layered: effective.layeredTaste }).targets;
  const brief = buildAgentDesignBrief({
    tasteProfile: effective.effectiveTaste,
    designTokens: effective.effectiveTokens,
    layeredTaste: effective.layeredTaste,
  });
  assert.deepEqual(brief.targets, directTargets, "design-brief targets match tasteTargets(layered)");
  assert.deepEqual(directTargets.palette, learnedPalette.map((h) => h.toLowerCase()));
  assert.equal(directTargets.headingFont, "Fraunces");

  const tree = makeValidPageTree("Unified", "#EA580C");
  tree.style.background = "#F8FAFC";
  tree.children![0]!.style.background = "#F8FAFC";
  tree.children![0]!.children![0]!.style.fontFamily = "Fraunces";
  tree.children![0]!.children![0]!.style.foreground = "#0F172A";
  tree.children![1]!.style.background = "#F8FAFC";
  tree.children![1]!.children![1]!.style.foreground = "#0F172A";

  const fakeFacts: PageFacts = {
    viewport: { width: 1440 },
    document: { width: 1440, height: 900 },
    root: { x: 0, y: 0, width: 1440, height: 900 },
    backdrop: "rgba(248, 250, 252, 1)",
    truncated: false,
    elements: [
      {
        key: "body>div>h1",
        nodeId: tree.children![0]!.children![0]!.id,
        tag: "h1",
        box: { x: 80, y: 96, width: 600, height: 64 },
        inHeading: true,
        fillUndecided: false,
        color: "rgba(15, 23, 42, 1)",
        textLength: 20,
        fontFamily: "Fraunces",
        fontFailed: false,
        fontSize: 56,
        radius: 0,
        hasBorder: false,
        hasShadow: false,
        isImage: false,
      },
    ],
    sections: [],
  };
  const fakeMeasure = async () => ({
    facts: fakeFacts,
    overflow: [],
  });

  const checkRes = await checkTaste({
    taste: effective.effectiveTaste!,
    layered: effective.layeredTaste,
    source: { kind: "artboard", tree, width: 1440 },
    measure: fakeMeasure as any,
  });
  assert.deepEqual(checkRes.targets, directTargets, "checkTaste targets match tasteTargets(layered)");

  const critiqueRes = await executeAgentCritiqueDesign(
    {
      itemId: "art-1",
      tree,
      width: 1440,
      breakpoint: "desktop",
      prompt: "Landing page",
      tasteProfile: effective.effectiveTaste,
      layeredTaste: effective.layeredTaste,
      designTokens: effective.effectiveTokens,
      canvasItems: [],
      authorModel: null,
    },
    {
      render: async () => ({
        png: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        nodes: {},
        viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
        document: { width: 1440, height: 900 },
        fonts: [],
        ms: 5,
        cacheKey: "ck_1",
        treeHash: "th_1",
      }),
      runTasteCheck: (args) => checkTaste({ ...args, measure: fakeMeasure as any }),
    },
  );
  assert.deepEqual(critiqueRes.tasteCheck?.targets, directTargets, "critiqueDesign targets match tasteTargets(layered)");

  // 4b. rules.ts exempts Status: subtrees and minor neutral grays (#f5f5f5 / #eeeeee on minor elements),
  // while still flagging a major 200×200 #eeeeee div (Case A5 parity).
  const statusTree: DesignNode = {
    id: "root-status",
    type: "frame",
    name: "Root",
    style: { width: 1440, height: 900, background: "#F8FAFC" },
    children: [
      {
        id: "badge-ok",
        type: "frame",
        name: "Status: success",
        style: { background: "#DCFCE7" },
        children: [{ id: "badge-txt", type: "text", name: "Label", style: { foreground: "#166534" }, content: { text: "Healthy" } }],
      },
      {
        id: "div-line",
        type: "divider",
        name: "Rule",
        style: { height: 1, background: "#EEEEEE" },
      },
    ],
  };
  const statusJudged = judgeTaste(
    {
      viewport: { width: 1440 },
      document: { width: 1440, height: 900 },
      root: { x: 0, y: 0, width: 1440, height: 900 },
      backdrop: "rgba(248, 250, 252, 1)",
      truncated: false,
      elements: [
        {
          key: "body>div>div.status",
          nodeId: "badge-ok",
          tag: "div",
          box: { x: 20, y: 20, width: 160, height: 32 },
          inHeading: false,
          fill: "rgba(220, 252, 231, 1)",
          fillUndecided: false,
          color: "rgba(22, 101, 52, 1)",
          textLength: 7,
          fontFamily: "Inter",
          fontFailed: false,
          fontSize: 13,
          radius: 4,
          hasBorder: false,
          hasShadow: false,
          isImage: false,
        },
        {
          key: "body>div>hr",
          nodeId: "div-line",
          tag: "hr",
          box: { x: 0, y: 100, width: 1440, height: 1 },
          inHeading: false,
          fill: "rgba(238, 238, 238, 1)",
          fillUndecided: false,
          textLength: 0,
          fontFamily: "Inter",
          fontFailed: false,
          fontSize: 14,
          radius: 0,
          hasBorder: false,
          hasShadow: false,
          isImage: false,
        },
      ],
      sections: [],
    },
    directTargets,
    "artboard",
    { tree: statusTree },
  );
  assert.equal(statusJudged.issues.length, 0, "Status: subtree and minor divider #eeeeee exempted");

  const majorGrayJudged = judgeTaste(
    {
      viewport: { width: 1440 },
      document: { width: 1440, height: 1200 },
      root: { x: 0, y: 0, width: 1440, height: 1200 },
      backdrop: "rgba(248, 250, 252, 1)",
      truncated: false,
      elements: [
        {
          key: "body>div>div",
          tag: "div",
          box: { x: 0, y: 0, width: 200, height: 200 },
          inHeading: false,
          fill: "rgba(238, 238, 238, 1)",
          fillUndecided: false,
          textLength: 0,
          fontFamily: "Inter",
          fontFailed: false,
          fontSize: 16,
          radius: 0,
          hasBorder: false,
          hasShadow: false,
          isImage: false,
        },
      ],
      sections: [],
    },
    directTargets,
    "html",
  );
  assert.ok(
    majorGrayJudged.allIssueIds.some((id) => id.includes("#eeeeee")),
    "Major 200x200 #eeeeee div in HTML mode is still flagged",
  );

  // 4c. ComponentMaster resolution in HTML & TSX export and route wiring check.
  const master: ComponentMaster = {
    id: "master-card",
    name: "Metric Card",
    category: "data",
    source: "user",
    version: 1,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    tree: {
      id: "mc-root",
      type: "frame",
      name: "Card",
      style: { padding: { top: 20, right: 20, bottom: 20, left: 20 }, background: "#FFFFFF" },
      children: [
        { id: "mc-title", type: "text", name: "Title", style: { fontSize: 14 }, content: { text: "MRR" } },
        { id: "mc-val", type: "text", name: "Value", style: { fontSize: 32, fontWeight: 700 }, content: { text: "$48,200" } },
      ],
    },
  };
  const treeWithInstance: DesignNode = {
    id: "screen-1",
    type: "frame",
    name: "Dashboard",
    style: { width: 1440, display: "flex", flexDirection: "column" },
    children: [
      {
        id: "inst-mrr",
        type: "frame",
        name: "MRR Instance",
        style: {},
        componentRef: {
          masterId: "master-card",
          masterVersion: 1,
          overrides: {
            "mc-val": { content: { text: "$92,400" } },
          },
        },
      },
    ],
  };
  const resolved = resolveTree(treeWithInstance, [master]);
  const html = designNodeToHTML(resolved);
  const tsx = designNodeToTSX(resolved, { componentName: "DashboardScreen" });
  assert.ok(html.includes("$92,400") && html.includes("MRR"), "HTML export renders resolved ComponentMaster children + override");
  assert.ok(tsx.includes("$92,400") && tsx.includes("MRR"), "TSX export renders resolved ComponentMaster children + override");

  for (const routeFile of [
    "app/api/agent/check-taste/route.ts",
    "app/api/agent/submit-design/route.ts",
    "app/api/agent/render/route.ts",
    "app/api/agent/screen-design/route.ts",
  ]) {
    assert.match(readFileSync(routeFile, "utf8"), /resolveTree\(/, `${routeFile} calls resolveTree`);
  }
  console.log("[proof] 4. unified effective design state, Status:/gray exemptions, and ComponentMaster resolution verified");
}

async function testReferencesConflictsPreferencesPipelineAndTimeoutRecovery() {
  // 5a. R-03: analyzeReferences measures type scale on first 4 non-muted refs, skips ignore, and bypasses null-type cache.
  const prevAnthropicKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "proof-key";
  try {
    const perceivedCalls: Array<{ id: string; measureType?: boolean }> = [];
    const fakePerception = (id: string, withType: boolean): ReferencePerception => ({
      assetId: id,
      mode: "light",
      confidence: 0.9,
      qualities: [],
      composition: {
        referenceType: "website",
        density: "balanced",
        layoutPattern: "editorial",
      } as any,
      measured: {
        palette: { swatches: [{ hex: "#FAF7F2", role: "background", area: 0.7 }], confidence: 0.9 } as any,
        grid: { columns: 12, gutter: 24, marginLeft: 64, marginRight: 64, width: 1440, confidence: 0.85 } as any,
        type: withType ? ({ ratio: 1.333, named: "perfect fourth", sizes: [16, 21, 28, 38], confidence: 0.8, accepted: true } as any) : null,
      },
    });

    const analyzed = await analyzeReferences.run({
      runId: "run_r03",
      input: { projectId: "p1", mode: "screen", target: "editor", prompt: "Site", references: [] },
      deps: {
        analysisCache: {
          get: async (hash: string) => (hash === "h2" ? fakePerception("ref-2", false) : null),
          save: async () => undefined,
        },
        perceiveReference: async (ref: any, opts: { measureType?: boolean }) => {
          perceivedCalls.push({ id: ref.id, measureType: opts.measureType });
          return fakePerception(ref.id, Boolean(opts.measureType));
        },
      } as any,
      checkpoints: {
        resolveAssets: {
          assets: [
            { id: "ref-1", url: "https://e.test/1.png", hash: "h1", weight: "primary" },
            { id: "ref-2", url: "https://e.test/2.png", hash: "h2", weight: "default" }, // cached with type: null!
            { id: "ref-ignore", url: "https://e.test/ig.png", hash: "hig", weight: "default", roles: ["ignore"] },
            { id: "ref-3", url: "https://e.test/3.png", hash: "h3", weight: "default" },
            { id: "ref-4", url: "https://e.test/4.png", hash: "h4", weight: "default" },
            { id: "ref-5", url: "https://e.test/5.png", hash: "h5", weight: "default" },
          ],
        },
      },
      progress: async () => undefined,
      deadlineAtMs: Date.now() + 60_000,
      saveProgress: async () => undefined,
      continuable: false,
    });

    assert.equal(analyzed.analyses.length, 5, "ignored reference skipped, 5 active references analyzed");
    assert.ok(perceivedCalls.some((c) => c.id === "ref-2" && c.measureType === true), "cached ref-2 with type:null bypassed cache to measure type");
    assert.equal(perceivedCalls.find((c) => c.id === "ref-4")?.measureType, true, "4th reference measures type scale");
    assert.equal(perceivedCalls.find((c) => c.id === "ref-5")?.measureType, false, "5th default reference skips type scale");
  } finally {
    if (prevAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnthropicKey;
  }

  // 5b. R-08 & R-09: inferred owner resolution vs explicit user answer provenance & conflict directives.
  const perceptions: Record<string, ReferencePerception> = {
    rA: {
      assetId: "rA",
      mode: "light",
      confidence: 0.9,
      qualities: [],
      composition: { referenceType: "website", density: "sparse" } as any,
      measured: {
        grid: { columns: 4, gutter: 32, marginLeft: 80, marginRight: 80, width: 1440, confidence: 0.85 } as any,
        type: { ratio: 1.5, named: "perfect fifth", sizes: [16, 24, 36, 54], confidence: 0.85, accepted: true } as any,
      } as any,
    },
    rB: {
      assetId: "rB",
      mode: "dark",
      confidence: 0.9,
      qualities: [],
      composition: { referenceType: "website", density: "rich" } as any,
      measured: {
        grid: { columns: 12, gutter: 16, marginLeft: 32, marginRight: 32, width: 1440, confidence: 0.85 } as any,
        type: { ratio: 1.15, named: "minor second", sizes: [14, 16, 18], confidence: 0.85, accepted: true } as any,
      } as any,
    },
  };
  const intentStub: any = {
    summary: "Site",
    outputType: "marketing-site",
    businessGoal: "brand",
    confidence: 0.9,
    contentPriority: [],
    mustInclude: [],
    mustAvoid: [],
    copyTone: "editorial",
    literalness: "balanced",
    referenceRoles: [],
    alternatives: [],
  };
  const ownedBrief = buildDesignBrief({
    prompt: "Studio portfolio",
    intentProfile: intentStub,
    references: [
      { id: "rA", weight: "primary", roles: ["color"] },
      { id: "rB", weight: "primary", roles: ["mood"] },
    ],
    perceptions,
  });
  const ownedDirs = briefToDirectives(ownedBrief, perceptions);
  const ownedMode = ownedDirs.find((d) => d.dimension === "mode");
  assert.equal(ownedMode?.value, "light");
  assert.equal(ownedMode?.hardness, "soft", "inferred role-owner conflict resolution is SOFT");
  assert.equal(ownedMode?.provenance.source, "perceived", "inferred role-owner provenance is perceived");
  assert.equal(ownedMode?.provenance.confidence, 0.75);

  const answeredBrief = buildDesignBrief({
    prompt: "Studio portfolio",
    intentProfile: intentStub,
    references: [
      { id: "rA", weight: "primary", roles: ["color"] },
      { id: "rB", weight: "primary", roles: ["mood"] },
    ],
    perceptions,
    answers: {
      "conflict-mode": "dark",
      "conflict-density": "compact",
      "conflict-typeScale": "dramatic",
      "conflict-grid": "dense grid",
    },
  });
  assert.notEqual(briefCacheKey(ownedBrief), briefCacheKey(answeredBrief));
  const answeredDirs = briefToDirectives(answeredBrief, perceptions);
  for (const [dim, expectedVal] of [
    ["mode", "dark"],
    ["density", "compact"],
  ] as const) {
    const dir = answeredDirs.find((d) => d.dimension === dim);
    assert.equal(dir?.value, expectedVal);
    assert.equal(dir?.hardness, "hard", `explicit conflict answer for ${dim} is HARD`);
    assert.equal(dir?.provenance.source, "explicit");
    assert.equal(dir?.provenance.confidence, 1);
  }
  const explicitTypeDir = answeredDirs.find((d) => d.dimension === "typography" && d.provenance.source === "explicit");
  const explicitGridDir = answeredDirs.find((d) => d.dimension === "layout" && d.provenance.source === "explicit");
  assert.ok(explicitTypeDir && explicitTypeDir.hardness === "hard", "answered conflict-typeScale emits explicit HARD directive");
  assert.ok(explicitGridDir && explicitGridDir.hardness === "hard", "answered conflict-grid emits explicit HARD directive");

  // 5c. Preferences: responsive screenId, no taste inference from labels, single-proposal retraction.
  const desktopArtboard: ArtboardItem = {
    id: "art-desk",
    kind: "artboard",
    name: "Desktop 1440",
    siteId: "site-resp",
    breakpoint: "desktop",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    tree: makeValidPageTree("Desk"),
  } as any;
  const mobileArtboard: ArtboardItem = {
    id: "art-mob",
    kind: "artboard",
    name: "Mobile 375",
    siteId: "site-resp",
    breakpoint: "mobile",
    x: 1520,
    y: 0,
    width: 375,
    height: 812,
    tree: makeValidPageTree("Mob"),
  } as any;
  const pairItems = [mobileArtboard, desktopArtboard];
  assert.equal(
    screenIdForArtboard(mobileArtboard, pairItems),
    screenIdForArtboard(desktopArtboard, pairItems),
    "Desktop and Mobile artboards in a responsive pair share the same screenId",
  );
  assert.equal(
    regenerationTarget(pairItems)?.screenId,
    screenIdForArtboard(mobileArtboard, pairItems),
  );

  for (const picked of ["B", "Pushed", "Creative", "Restructured", "Alternative", "Base", "Faithful", "Safe"]) {
    const proposals = proposalsFromSignal({
      id: `pick-${picked}`,
      at: 1,
      kind: "variant-pick",
      screenId: "site-resp:Desktop 1440",
      picked,
      rejected: ["A"],
    });
    assert.deepEqual(proposals, [], `label ${picked} alone gives no evidence of taste`);
  }

  // Two distinct structural "knobs" edits on the same screen; reverting 1 retracts ONLY that 1 proposal!
  const knownPrefs: KnownPreference[] = [];
  const retractedIds: string[] = [];
  let seq = 0;
  const recorder = createPreferenceRecorder({
    projectId: "proj_1",
    known: () => knownPrefs,
    propose: async (p) => {
      const id = `pref_${++seq}`;
      knownPrefs.push({
        id,
        dimension: p.dimension,
        value: p.value,
        scope: p.scope,
        status: "proposed",
      });
      return { preferenceId: id };
    },
    retract: async (id) => {
      retractedIds.push(id);
      const found = knownPrefs.find((k) => k.id === id);
      if (found) found.status = "rejected";
    },
  });

  const editPadding: any = {
    dimension: "sectionPadding",
    before: 80,
    after: 160,
    description: "Increased section padding",
    suggestedOverride: { layout: { density: 0.85 } },
  };
  const editRadius: any = {
    dimension: "cornerRadius",
    before: 4,
    after: 24,
    description: "Increased button radius",
    suggestedOverride: { components: { radius: 0.8 } },
  };
  await recorder.record({
    id: "sig-e1",
    at: 1,
    kind: "edits",
    screenId: "site-resp:Desktop 1440",
    boundary: "approve",
    edits: [editPadding, editRadius],
  });
  assert.equal(knownPrefs.length, 2, "two distinct knobs proposals recorded");
  for (const preference of knownPrefs) {
    assert.deepEqual(preference.scope, { level: "screen", targetId: "site-resp:Desktop 1440" });
  }

  // Revert radius only while keeping padding!
  await recorder.record({
    id: "sig-e2",
    at: 2,
    kind: "edits",
    screenId: "site-resp:Desktop 1440",
    boundary: "approve",
    edits: [editPadding],
  });
  assert.equal(retractedIds.length, 1, "reverting 1 of 2 structural edits retracts only the reverted proposal");
  assert.equal(knownPrefs[0]!.status, "proposed", "remaining edit proposal stays open");
  assert.equal(knownPrefs[1]!.status, "rejected", "reverted edit proposal retracted");

  // 5d. verify + persist promote valid variants[1] when variants[0] has an empty body.
  const emptyVariantTree: DesignNode = {
    id: "empty-root",
    type: "frame",
    name: "Empty",
    style: { width: 1440, display: "flex", flexDirection: "column" },
    children: [
      { id: "only-nav", type: "frame", name: "Nav", style: { width: "fill", height: 64 }, children: [] },
    ],
  };
  const validSecondTree = makeValidPageTree("PromotedVariantB");
  const generateCheckpoint: any = {
    kind: "screen",
    result: {
      ok: true,
      siteName: "Atelier",
      generationResult: "v6",
      variants: [
        { id: "v0", name: "Variant A", strategy: "safe", pageTree: emptyVariantTree, tasteGate: { warnings: [] } },
        { id: "v1", name: "Variant B", strategy: "creative", pageTree: validSecondTree, tasteGate: { warnings: [] } },
      ],
    },
  };
  const verifyOut = await verify.run({
    runId: "",
    input: { projectId: "p1", mode: "screen", target: "agent", prompt: "Atelier", references: [] },
    deps: {} as any,
    checkpoints: {
      buildBrief: { breakpoint: "desktop" } as any,
      generate: generateCheckpoint,
    },
    progress: async () => undefined,
    deadlineAtMs: Date.now() + 60_000,
    saveProgress: async () => undefined,
    continuable: false,
  });
  assert.equal(verifyOut.ok, true);
  assert.equal(verifyOut.treeCount, 1);
  assert.equal(generateCheckpoint.result.variants.length, 1, "invalid variants[0] pruned");
  assert.equal(generateCheckpoint.result.variants[0].id, "v1", "valid variants[1] promoted to variants[0]");

  let savedCanvasState: any = null;
  await persist.run({
    runId: "",
    input: { projectId: "p1", mode: "screen", target: "agent", prompt: "Atelier", references: [] },
    deps: {
      canvas: {
        initialDoc: { state: createEmptyCanvas(), revision: 1 },
        load: async () => ({ state: createEmptyCanvas(), revision: 1 }),
        save: async (payload: any) => {
          savedCanvasState = payload.state;
          return { revision: 2, unchanged: false };
        },
      },
    } as any,
    checkpoints: {
      buildBrief: { breakpoint: "desktop" } as any,
      generate: generateCheckpoint,
    },
    progress: async () => undefined,
    deadlineAtMs: Date.now() + 60_000,
    saveProgress: async () => undefined,
    continuable: false,
  });
  const persistedTree = savedCanvasState.items[0]?.pageTree ?? savedCanvasState.items[0]?.designTree;
  assert.equal(persistedTree?.id, validSecondTree.id, "persist writes promoted valid variant");

  // 5e. runVisualLoopV3 catches JudgeOutputError and returns the best tree so far.
  const loopTree: DesignNode = {
    id: "loop-root",
    type: "frame",
    name: "Page",
    style: { width: 1440, display: "flex", flexDirection: "column" },
    children: [
      {
        id: "sec-bad",
        type: "frame",
        name: "Hero",
        style: { width: "fill", height: 400 },
        children: [{ id: "bad-txt", type: "text", name: "Text", style: { fontSize: 32 }, content: { text: "Hi" } }],
      },
    ],
  };
  const loopRes = await runVisualLoopV3({
    tree: loopTree,
    prompt: "Test",
    references: [],
    generatorModel: "anthropic/claude-sonnet-4-6",
    viewportWidth: 1440,
    render: async () => ({
      png: "data:image/png;base64,AA==",
      nodes: {
        "sec-bad": { box: { x: 0, y: 0, width: 1440, height: 400 }, visible: true },
        "bad-txt": { box: { x: 1600, y: 0, width: 300, height: 40 }, visible: true },
      } as any,
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      document: { width: 1440, height: 400 },
    }),
    regenerateSection: async (sec) => ({ ...sec, name: "Hero Repaired" }),
    judge: async () => {
      throw new JudgeOutputError("openai/gpt-5", "unparseable judge JSON");
    },
  });
  assert.equal(loopRes.stopped, "regression");
  assert.equal(loopRes.tree.children![0]!.name, "Hero", "JudgeOutputError preserves best tree so far without throwing");

  // 5f. generateV6DesignVariants survives taste-retry failure & omits duplicate variant clones.
  const savedOpenRouter = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "proof-router-key";
  try {
    const validBase = makeValidPageTree("GenCore", "#3B82F6");
    let retryThrew = false;
    setRouterForTesting({
      chat: {
        completions: {
          create: async (params: any) => {
            const msgText = JSON.stringify(params.messages);
            if (params.temperature === 0.45) {
              retryThrew = true;
              throw new Error("simulated upstream 529 on taste-retry");
            }
            if (
              msgText.includes("transforming a DesignNode") ||
              msgText.includes("restructuring a DesignNode")
            ) {
              throw new Error("simulated variant transform fallback to baseTree");
            }
            return {
              model: params.model,
              choices: [{ message: { content: JSON.stringify(validBase) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 100, completion_tokens: 100 },
            };
          },
        },
      },
    } as never);

    const genOut = await generateV6DesignVariants({
      prompt: "Ceramics showcase",
      tokens: defaultDesignTokens(),
      siteName: "Kiln",
      tasteProfile: makeTasteProfile(),
      fidelityMode: "close",
      referenceUrls: [],
    });
    assert.equal(retryThrew, true, "taste-retry threw upstream error");
    assert.equal(genOut.ok, true, "generation succeeds even when taste-retry throws");
    if (genOut.ok) {
      assert.equal(genOut.variants.length, 1, "identical derived variants are omitted instead of cloned");
    }
  } finally {
    setRouterForTesting(null);
    if (savedOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedOpenRouter;
  }

  // 5g. Haiku price table reflects $0.80 / $4.00 / $0.08 per 1M tokens.
  const haikuPrice = getModelPrice("anthropic/claude-haiku-5-5");
  assert.deepEqual(haikuPrice, { input: 0.8, output: 4, cachedInput: 0.08 });
  const haikuCost = estimateModelCostUsd("anthropic/claude-haiku-5-5", {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cachedInputTokens: 0,
  });
  assert.equal(haikuCost, 4.8);

  // 5h. >310s running run timeout recovery on /api/engine/runs/[id] and /api/agent/runs/[id].
  const prevBypass = process.env.DEV_AUTH_BYPASS;
  const prevSecret = process.env.CONVEX_AGENT_SERVICE_SECRET;
  process.env.DEV_AUTH_BYPASS = "true";
  process.env.CONVEX_AGENT_SERVICE_SECRET = "proof_agent_secret_123456";
  try {
    const store = runStoreFor({});
    const engineRunId = await store.create({
      projectId: "proj_timeout",
      kind: "screen",
      input: { projectId: "proj_timeout", mode: "screen", target: "editor", prompt: "Timeout test", references: [] },
      stepKeys: ["resolveAssets", "generate"],
    });
    await store.update(engineRunId, { status: "running", stepKey: "generate", stepStatus: "running", step: "generating" });

    // Fresh running run (<310s) returns 409 on POST resume.
    const freshPostRes = await postEngineRun(
      new NextRequest(`http://localhost/api/engine/runs/${engineRunId}?projectId=proj_timeout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume" }),
      }),
      { params: Promise.resolve({ id: engineRunId }) },
    );
    assert.equal(freshPostRes.status, 409, "active running run (<310s) cannot be resumed prematurely");

    // Age run past 310s -> GET marks it failed with "Run timed out after 300s".
    const memRun = await store.get(engineRunId);
    assert.ok(memRun);
    memRun.updatedAt = Date.now() - 320_000;

    const staleGetRes = await getEngineRun(
      new NextRequest(`http://localhost/api/engine/runs/${engineRunId}?projectId=proj_timeout`),
      { params: Promise.resolve({ id: engineRunId }) },
    );
    assert.ok(staleGetRes);
    assert.equal(staleGetRes.status, 200);
    const staleGetBody = await staleGetRes.json();
    assert.equal(staleGetBody.status, "failed");
    assert.equal(staleGetBody.error, "Run timed out after 300s");
    assert.equal(
      staleGetBody.steps.find((s: any) => s.key === "generate")?.status,
      "failed",
      "running step transitioned to failed on 300s timeout",
    );

    // Direct POST { action: "resume" } on a newly aged running run transitions it to failed before resuming.
    const engineRunId2 = await store.create({
      projectId: "proj_timeout",
      kind: "screen",
      input: { projectId: "proj_timeout", mode: "screen", target: "editor", prompt: "Resume direct", references: [] },
      stepKeys: ["resolveAssets", "generate"],
    });
    await store.update(engineRunId2, { status: "running", stepKey: "generate", stepStatus: "running", step: "generating" });
    (await store.get(engineRunId2))!.updatedAt = Date.now() - 320_000;
    try {
      const resumeRes = await postEngineRun(
        new NextRequest(`http://localhost/api/engine/runs/${engineRunId2}?projectId=proj_timeout`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "resume" }),
        }),
        { params: Promise.resolve({ id: engineRunId2 }) },
      );
      assert.equal(resumeRes.status, 202);
    } catch (err) {
      assert.match(String(err), /after.*request scope/i);
    }
    const transitioned2 = await store.get(engineRunId2);
    assert.equal(transitioned2?.status, "running", "POST resume atomically claims failed run as running");
    assert.equal(
      transitioned2?.steps.find((step) => step.key === "generate")?.error,
      "Run timed out after 300s",
      "POST resume recovered timed-out step before claiming resume",
    );
    const secondResumeRes = await postEngineRun(
      new NextRequest(`http://localhost/api/engine/runs/${engineRunId2}?projectId=proj_timeout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume" }),
      }),
      { params: Promise.resolve({ id: engineRunId2 }) },
    );
    assert.equal(secondResumeRes.status, 409, "concurrent second POST resume is rejected with 409");

    // Agent run >310s transitions to failed on GET /api/agent/runs/[id].
    const agentRunId = await store.create({
      projectId: "proj_timeout",
      kind: "screen-set",
      input: { projectId: "proj_timeout" },
      stepKeys: ["generate"],
    });
    await store.update(agentRunId, { status: "running", stepKey: "generate", stepStatus: "running", step: "generating" });
    (await store.get(agentRunId))!.updatedAt = Date.now() - 320_000;

    const agentRes = await getAgentRun(
      new NextRequest(`http://localhost/api/agent/runs/${agentRunId}`, {
        headers: { "x-studio-service-secret": "proof_agent_secret_123456" },
      }),
      { params: Promise.resolve({ id: agentRunId }) },
    );
    assert.equal(agentRes.status, 200);
    const agentBody = await agentRes.json();
    assert.equal(agentBody.status, "failed");
    assert.equal(agentBody.error, "Run timed out after 300s");
  } finally {
    if (prevBypass === undefined) delete process.env.DEV_AUTH_BYPASS;
    else process.env.DEV_AUTH_BYPASS = prevBypass;
    if (prevSecret === undefined) delete process.env.CONVEX_AGENT_SERVICE_SECRET;
    else process.env.CONVEX_AGENT_SERVICE_SECRET = prevSecret;
  }
  console.log("[proof] 5. R-03 type scale, R-08/R-09 conflicts, preferences, variant gate, Loop v3 catch, Haiku price & 300s timeout recovery verified");
}

async function testA2FixupEndToEndReviewFindings() {
  // ── 6a. [CRITICAL] End-to-end buildBrief → saveBrief → getSnapshot → loadEffectiveAgentDesignState
  //        (plus legacy brief reconstruction from referenceAnalyses without `.directives`) ──
  installConvexAuthStub();
  const prevInternalSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  process.env.CONVEX_INTERNAL_API_SECRET = "proof-a2-fixup-secret";
  try {
    const dm = await import("../convex/designMemory");
    const db = new FakeConvex();
    const owner = seedOwner(db, "a2fixup");
    db.as(owner.userId);

    const refUrl = "https://images.example.com/measured-ref.png";
    const refHash = createHash("sha256").update(refUrl).digest("hex");
    const measuredPerception: ReferencePerception = {
      assetId: "ref-measured-1",
      composition: {
        referenceType: "website",
        density: "sparse",
        headingToBodyRatio: "dramatic",
        spacingSystem: "8px-grid",
      } as any,
      qualities: [{ dimension: "layout", label: "asymmetric editorial columns", evidence: [{ bbox: [0, 0, 1, 1] }], confidence: 0.9 }],
      measured: {
        palette: {
          swatches: [
            { hex: "#F4EFE6", oklab: rgbToOklab(...hexToRgb("#F4EFE6")), role: "background", area: 0.65 },
            { hex: "#1C1917", oklab: rgbToOklab(...hexToRgb("#1C1917")), role: "text", area: 0.14 },
            { hex: "#B45309", oklab: rgbToOklab(...hexToRgb("#B45309")), role: "accent", area: 0.12 },
          ],
          sampleCount: 4096,
          confidence: 0.92,
        },
        grid: { columns: 12, gutter: 24, marginLeft: 80, width: 1440, confidence: 0.88 } as any,
        type: {
          accepted: true,
          ratio: 1.333,
          named: "perfect fourth",
          residual: 0.002,
          sizes: [12, 16, 24, 42],
          boxes: [{ text: "Body copy", heightPx: 16, role: "body" }],
          confidence: 0.88,
        } as any,
      },
      mode: "light",
      confidence: 0.9,
    };

    // Save reference analysis in Convex Design Memory (as analyzeReferences does).
    await db.run(dm.saveReferenceAnalysis, {
      projectId: owner.projectId,
      assetHash: refHash,
      analyzerVersion: ANALYZER_VERSION,
      measured: measuredPerception.measured,
      perceived: measuredPerception,
      confidence: measuredPerception.confidence,
    });

    // Run real `buildBrief` step writing through `dm.saveBrief`.
    const briefStepOut = await buildBrief.run({
      runId: "run_e2e_brief",
      input: {
        projectId: owner.projectId,
        mode: "screen",
        target: "editor",
        prompt: "Editorial ceramics showcase",
        references: [{ id: "ref-measured-1", url: refUrl, weight: "primary", roles: ["color", "typography", "layout"] }],
      },
      deps: {
        classifyIntent: async () => ({
          outputType: "marketing-site",
          businessGoal: "brand",
          confidence: 0.92,
          mustInclude: [],
          mustAvoid: [],
          copyTone: "editorial",
          alternatives: [],
        }),
        saveBrief: async (briefPayload: any) =>
          db.run(dm.saveBrief, { projectId: owner.projectId, brief: briefPayload }),
      } as any,
      checkpoints: {
        resolveAssets: {
          assets: [
            {
              id: "ref-measured-1",
              url: refUrl,
              hash: refHash,
              weight: "primary",
              roles: ["color", "typography", "layout"],
            },
          ],
        },
        analyzeReferences: {
          analyses: [
            {
              referenceId: "ref-measured-1",
              hash: refHash,
              referenceIndex: 0,
              weight: "primary",
              analysis: measuredPerception.composition,
              perception: measuredPerception,
              cached: false,
            },
          ],
        },
      },
      progress: async () => undefined,
      deadlineAtMs: Date.now() + 60_000,
      saveProgress: async () => undefined,
      continuable: false,
    });
    assert.ok(briefStepOut.briefId, "buildBrief saved brief to Convex");

    const storedSnap = await db.run(dm.getSnapshot, { projectId: owner.projectId });
    assert.ok(Array.isArray(storedSnap.brief?.directives) && storedSnap.brief.directives.length >= 3, "persisted snapshot.brief carries measured directives");

    const baseTaste = makeTasteProfile();
    const effectiveFromSavedBrief = await loadEffectiveAgentDesignState({
      auth: {},
      projectId: owner.projectId,
      loadDesignState: async () => ({
        tasteProfile: baseTaste,
        designTokens: null,
        tasteUpdatedAt: 1,
        tokensUpdatedAt: null,
        updatedAt: 1,
        tasteCacheKey: briefStepOut.cacheKey,
      }),
      loadPreferences: async () => [],
      loadSnapshot: (pid) => db.run(dm.getSnapshot, { projectId: pid }),
    });

    assert.ok(effectiveFromSavedBrief.layeredTaste);
    const expectedMeasuredPalette = ["#f4efe6", "#1c1917", "#b45309"];
    assert.equal(effectiveFromSavedBrief.effectiveTaste?.typeScaleSource, "measured", "CSS type scale preserved as measured");
    assert.deepEqual(
      effectiveFromSavedBrief.effectiveTaste?.typeScale,
      { body: 16, heading: 24, display: 42 },
      "measured CSS type scale preserved through getSnapshot → loadEffectiveAgentDesignState",
    );

    // Parity across design-brief, check-taste, submit-design, and critique-design!
    const e2eBrief = buildAgentDesignBrief({
      tasteProfile: effectiveFromSavedBrief.effectiveTaste,
      designTokens: effectiveFromSavedBrief.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: effectiveFromSavedBrief.layeredTaste,
    });
    assert.deepEqual(e2eBrief.targets.palette, expectedMeasuredPalette, "design-brief preserves measured OKLab palette");
    assert.ok(
      e2eBrief.directives.hard.some((d) => d.dimension === "typeScale" && String(d.rule).includes("1.333")),
      "design-brief preserves HARD measured CSS type-scale directive",
    );

    const candidateRawTree = makeValidPageTree("E2EMeasured", "#B45309");
    candidateRawTree.style.background = "#F4EFE6";
    candidateRawTree.children![0]!.style.background = "#F4EFE6";
    candidateRawTree.children![0]!.children![0]!.style.foreground = "#1C1917";
    candidateRawTree.children![0]!.children![1]!.style.foreground = "#1C1917";
    candidateRawTree.children![1]!.style.background = "#F4EFE6";
    candidateRawTree.children![1]!.children![0]!.style.foreground = "#1C1917";
    candidateRawTree.children![1]!.children![1]!.style.foreground = "#1C1917";

    const validatedSubmitted = validateAndNormalizeDesignTree(structuredClone(candidateRawTree));
    assert.equal(validatedSubmitted.ok, true);
    const sanitizedSubmitted = sanitizeTreeStyles(validatedSubmitted.tree);

    const e2eMeasure = async () => ({
      facts: {
        viewport: { width: 1440 },
        document: { width: 1440, height: 900 },
        root: { x: 0, y: 0, width: 1440, height: 900 },
        backdrop: "rgba(244, 239, 230, 1)",
        truncated: false,
        elements: [
          {
            key: "body>div>h1",
            nodeId: sanitizedSubmitted.children![0]!.children![0]!.id,
            tag: "h1",
            box: { x: 80, y: 96, width: 600, height: 60 },
            inHeading: true,
            fillUndecided: false,
            color: "rgba(28, 25, 23, 1)",
            textLength: 22,
            fontFamily: "Instrument Serif",
            fontFailed: false,
            fontSize: 42,
            radius: 0,
            hasBorder: false,
            hasShadow: false,
            isImage: false,
          },
        ],
        sections: [],
      } satisfies PageFacts,
      overflow: [],
    });

    const e2eCheckTaste = await checkTaste({
      taste: effectiveFromSavedBrief.effectiveTaste!,
      layered: effectiveFromSavedBrief.layeredTaste,
      source: { kind: "artboard", tree: candidateRawTree, width: 1440 },
      measure: e2eMeasure as any,
    });
    assert.deepEqual(e2eCheckTaste.targets.palette, expectedMeasuredPalette, "check-taste uses measured OKLab palette");

    const e2eSubmitCheck = await checkTaste({
      taste: effectiveFromSavedBrief.effectiveTaste!,
      layered: effectiveFromSavedBrief.layeredTaste,
      source: { kind: "artboard", tree: sanitizedSubmitted, width: 1440 },
      measure: e2eMeasure as any,
    });
    assert.deepEqual(e2eSubmitCheck.targets.palette, expectedMeasuredPalette, "submit-design checkTaste uses measured OKLab palette");
    assert.equal(e2eSubmitCheck.issues.length, 0, "submitted tree matching measured OKLab palette passes cleanly");

    const e2eCritique = await executeAgentCritiqueDesign(
      {
        itemId: "art-e2e",
        tree: sanitizedSubmitted,
        width: 1440,
        breakpoint: "desktop",
        prompt: "Editorial ceramics showcase",
        tasteProfile: effectiveFromSavedBrief.effectiveTaste,
        layeredTaste: effectiveFromSavedBrief.layeredTaste,
        designTokens: e2eBrief.tokens,
        canvasItems: [],
        authorModel: null,
      },
      {
        render: async () => ({
          png: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          nodes: {},
          viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
          document: { width: 1440, height: 900 },
          fonts: [],
          ms: 5,
          cacheKey: "ck_e2e",
          treeHash: "th_e2e",
        }),
        runTasteCheck: (args) => checkTaste({ ...args, measure: e2eMeasure as any }),
      },
    );
    assert.deepEqual(e2eCritique.tasteCheck?.targets.palette, expectedMeasuredPalette, "critique-design uses measured OKLab palette");

    // Legacy brief WITHOUT `.directives` reconstructs perceptions from snapshot.referenceAnalyses!
    const { directives: _strippedDirectives, ...legacyBriefWithoutDirectives } = briefStepOut.brief;
    void _strippedDirectives;
    await db.run(dm.saveBrief, { projectId: owner.projectId, brief: legacyBriefWithoutDirectives });
    const legacySnap = await db.run(dm.getSnapshot, { projectId: owner.projectId });
    assert.equal(legacySnap.brief.directives, undefined, "legacy brief has no persisted .directives");
    assert.ok((legacySnap.referenceAnalyses?.length ?? 0) > 0, "getSnapshot supplies referenceAnalyses for legacy brief");

    const effectiveFromLegacyBrief = await loadEffectiveAgentDesignState({
      auth: {},
      projectId: owner.projectId,
      references: [{ id: "ref-measured-1", url: refUrl }],
      loadDesignState: async () => ({
        tasteProfile: baseTaste,
        designTokens: null,
        tasteUpdatedAt: 1,
        tokensUpdatedAt: null,
        updatedAt: 1,
        tasteCacheKey: briefStepOut.cacheKey,
      }),
      loadPreferences: async () => [],
      loadSnapshot: (pid) => db.run(dm.getSnapshot, { projectId: pid }),
    });
    assert.deepEqual(
      tasteTargets(effectiveFromLegacyBrief.effectiveTaste!, { layered: effectiveFromLegacyBrief.layeredTaste }).targets.palette,
      expectedMeasuredPalette,
      "legacy brief without .directives reconstructs measured OKLab palette from referenceAnalyses",
    );
    assert.deepEqual(
      effectiveFromLegacyBrief.effectiveTaste?.typeScale,
      { body: 16, heading: 24, display: 42 },
      "legacy brief without .directives reconstructs measured CSS type scale from referenceAnalyses",
    );
  } finally {
    if (prevInternalSecret === undefined) delete process.env.CONVEX_INTERNAL_API_SECRET;
    else process.env.CONVEX_INTERNAL_API_SECRET = prevInternalSecret;
  }

  // ── 6b. [CRITICAL] verify.ts JSON-encodes reordered generate checkpoint + PromptComposerV2 guard ──
  const verifyStore = createMemoryRunStore(new Map());
  const verifyRunId = await verifyStore.create({
    projectId: "proj_verify_json",
    kind: "screen",
    input: { projectId: "proj_verify_json" },
    stepKeys: ["generate", "verify"],
  });
  const emptySafe: DesignNode = {
    id: "empty-safe",
    type: "frame",
    name: "Empty",
    style: { width: 1440, display: "flex", flexDirection: "column" },
    children: [{ id: "nav-only", type: "frame", name: "Nav", style: { width: "fill", height: 60 }, children: [] }],
  };
  const validCreative = makeValidPageTree("CreativeSurvived");
  const initialGenCkpt: any = {
    kind: "screen",
    result: {
      ok: true,
      siteName: "Kiln",
      generationResult: "v6",
      variants: [
        { id: "v-safe", name: "Safe", strategy: "safe", pageTree: emptySafe, tasteGate: { warnings: [] } },
        { id: "v-creative", name: "Creative", strategy: "creative", pageTree: validCreative, tasteGate: { warnings: [] } },
      ],
    },
  };
  await verifyStore.update(verifyRunId, {
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify(initialGenCkpt) },
  });
  await verify.run({
    runId: verifyRunId,
    input: { projectId: "proj_verify_json", mode: "screen", target: "editor", prompt: "Kiln", references: [] },
    deps: { store: verifyStore } as any,
    checkpoints: {
      buildBrief: { breakpoint: "desktop" } as any,
      generate: initialGenCkpt,
    },
    progress: async () => undefined,
    deadlineAtMs: Date.now() + 60_000,
    saveProgress: async () => undefined,
    continuable: false,
  });
  const storedVerifyRun = (await verifyStore.get(verifyRunId))!;
  const rawStoredGenCkpt = storedVerifyRun.steps.find((s) => s.key === "generate")?.checkpoint as { json?: unknown };
  assert.equal(typeof rawStoredGenCkpt?.json, "string", "verify.ts writes JSON-encoded { json } checkpoint, never raw nested object");
  const decodedCheckpoints = checkpointsFromRun(storedVerifyRun);
  assert.equal(decodedCheckpoints.generate?.kind, "screen");
  if (decodedCheckpoints.generate?.kind === "screen") {
    assert.equal(decodedCheckpoints.generate.result.variants.length, 1);
    assert.equal(decodedCheckpoints.generate.result.variants[0]?.id, "v-creative", "checkpointsFromRun decodes promoted creative variant on resume");
  }
  const composerSrc = readFileSync("app/canvas-v1/components/PromptComposerV2.tsx", "utf8");
  assert.match(composerSrc, /pushedVariant\s*!==\s*chosenVariant/, "PromptComposerV2 guards against duplicate Base/Pushed carousel tab");

  // ── 6c. [CRITICAL] Single invocation deadline across screen-set loop + 202 running in agent-runs.ts ──
  let simulatedNow = 1_700_000_000_000;
  const realDateNow = Date.now;
  Date.now = () => simulatedNow;
  try {
    const fixedDeadline = simulatedNow + 270_000;
    const seenDeadlines: number[] = [];
    let screenAttempts = 0;
    const planItems = [
      { id: "overview", name: "Overview", screenRole: "overview", purpose: "Summary metrics", keyElements: ["kpi"] },
      { id: "billing", name: "Billing", screenRole: "billing", purpose: "Invoices", keyElements: ["table"] },
      { id: "settings", name: "Settings", screenRole: "settings", purpose: "Preferences", keyElements: ["form"] },
    ];

    const screenSetOutcome = await executeAgentGenerateScreenSet(
      {
        auth: {},
        projectId: "proj_deadline" as any,
        prompt: "SaaS billing & settings app",
        deadlineAtMs: fixedDeadline,
      },
      {
        loadCanvas: async () => ({ state: createEmptyCanvas(), revision: 1 }),
        saveCanvas: (async (_auth: any, payload: any) => ({ revision: (payload.expectedRevision ?? 1) + 1, unchanged: false })) as any,
        loadDesignState: async () => null,
        generateScreen: (async () => {
          throw new Error("unexpected screen call");
        }) as any,
        generateScreenSet: async (setInput) => {
          seenDeadlines.push(setInput.deadlineAtMs!);
          const progress: ScreenSetProgress = setInput.resume
            ? structuredClone(setInput.resume)
            : {
                siteName: "BillingApp",
                plan: planItems,
                intentProfile: { outputType: "web-app-ui", businessGoal: "product", confidence: 0.9, mustInclude: [], mustAvoid: [], copyTone: "clear" } as any,
                designKnobs: deriveDesignKnobs({ tasteProfile: null }),
                effectiveArchetype: "app-dashboard",
                screens: [],
                attempts: {},
                failures: {},
              };
          // If budget left >= 100s, produce 1 screen and consume 185s so <100s remains for Screen 2!
          if (setInput.deadlineAtMs! - Date.now() >= 100_000) {
            screenAttempts++;
            const nextPlan = planItems[progress.screens.length]!;
            progress.attempts[nextPlan.id] = 1;
            progress.screens.push({
              id: nextPlan.id,
              name: nextPlan.name,
              screenRole: nextPlan.screenRole,
              screenPurpose: nextPlan.purpose,
              pageTree: makeValidPageTree(nextPlan.id, "#2563EB"),
              tasteGate: null,
            });
            simulatedNow += 185_000; // Now 85s (< SCREEN_RESERVE_MS = 100s) remains!
            await setInput.onCheckpoint?.(progress);
          }
          const produced = new Set(progress.screens.map((s) => s.id));
          const pendingScreenIds = setInput.continuable
            ? planItems.map((p) => p.id).filter((id) => !produced.has(id))
            : [];
          return {
            ok: true,
            siteName: progress.siteName,
            plan: progress.plan,
            screens: progress.screens,
            intentProfile: progress.intentProfile,
            designKnobs: progress.designKnobs,
            effectiveArchetype: progress.effectiveArchetype,
            pendingScreenIds,
            failures: {},
          };
        },
        engine: {
          classifyIntent: (async () => ({
            outputType: "web-app-ui",
            businessGoal: "product",
            confidence: 0.9,
            mustInclude: [],
            mustAvoid: [],
            copyTone: "clear",
            alternatives: [],
          })) as any,
        },
      },
    );

    assert.equal(screenSetOutcome.ok, true);
    assert.equal(screenAttempts, 1, "stopped cleanly after 1st screen once <100s remained on fixed 270s deadline");
    assert.equal(seenDeadlines.length, 2, "1st screen pass + 1 clean non-continuable finalize pass (no 14-continuation churn)");
    assert.ok(seenDeadlines.every((d) => d === fixedDeadline), "every executePipeline iteration shares the single outer deadlineAtMs");
    assert.equal((screenSetOutcome.body.screens as any[]).length, 1);
  } finally {
    Date.now = realDateNow;
  }

  // statusForOutcome + executeAgentRun keep 202 continuation outcomes as "running" (never "failed")
  assert.deepEqual(
    statusForOutcome("screen-set", { ok: true, status: 202, body: { runId: "inner_1", status: "running" } }),
    { status: "running", missingScreenIds: [] },
  );
  const asyncRunStore = createMemoryRunStore(new Map());
  const outerAgentRunId = await asyncRunStore.create({
    projectId: "proj_async_202",
    kind: "screen-set",
    input: { prompt: "Multi-screen" },
  });
  const outerStatus = await executeAgentRun({
    store: asyncRunStore,
    runId: outerAgentRunId,
    projectId: "proj_async_202",
    kind: "screen-set",
    execute: async () => ({ ok: true, status: 202, body: { runId: "inner_engine_run", status: "running" } }),
  });
  assert.equal(outerStatus, "running", "executeAgentRun returns running on 202 continuation hand-off");
  const outerRecord = await asyncRunStore.get(outerAgentRunId);
  assert.equal(outerRecord?.status, "running", "outer agent run stays running instead of failing on empty screens");
  assert.equal(outerRecord?.completedAt, null);
  assert.equal(outerRecord?.error, null);

  // ── 6d. [HIGH] Multi-role references & annotations in normalizeTasteReferences + buildTasteSignature + extractTasteProfile ──
  const normalizedMulti = normalizeTasteReferences({
    references: [
      {
        id: "ref-multi",
        url: "https://images.example.com/multi.png",
        weight: "default",
        role: "layout, palette",
        annotation: "Use generous 12-col Swiss margins",
      },
    ],
    limit: 6,
  });
  assert.equal(normalizedMulti.length, 1);
  assert.equal(normalizedMulti[0]!.role, "layout");
  assert.deepEqual(normalizedMulti[0]!.roles, ["layout", "palette"], "comma-separated multi-role string keeps all valid roles");
  assert.equal(normalizedMulti[0]!.annotation, "Use generous 12-col Swiss margins");

  const multiImageBlocks = buildTasteImageContent(normalizedMulti);
  assert.equal(
    (multiImageBlocks[0] as { text: string }).text,
    "Image 1 · ref-multi · default · role: layout, palette",
    "image label lists all assigned roles",
  );
  assert.equal(
    (multiImageBlocks[1] as { image_url: { detail: string } }).image_url.detail,
    "high",
    "non-primary multi-role reference stays at detail: high",
  );

  const sigTwoRoles = buildTasteSignature({ contextVersion: 5, prompt: "Editorial", references: normalizedMulti });
  const sigOneRole = buildTasteSignature({
    contextVersion: 5,
    prompt: "Editorial",
    references: [{ ...normalizedMulti[0]!, roles: ["layout"] }],
  });
  const sigEditedNote = buildTasteSignature({
    contextVersion: 5,
    prompt: "Editorial",
    references: [{ ...normalizedMulti[0]!, annotation: "Tight brutalist borders instead" }],
  });
  assert.notEqual(sigTwoRoles, sigOneRole, "changing secondary role invalidates taste signature");
  assert.notEqual(sigTwoRoles, sigEditedNote, "changing designer annotation invalidates taste signature");

  const prevOpenRouterKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "proof-taste-extract-key";
  try {
    let capturedPromptText = "";
    setRouterForTesting({
      chat: {
        completions: {
          create: async (params: any) => {
            const content = params.messages?.[1]?.content;
            if (Array.isArray(content)) {
              capturedPromptText = content.map((c: any) => c.text ?? "").join("\n");
            }
            return {
              model: params.model,
              choices: [{ message: { content: JSON.stringify(makeTasteProfile()) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 50, completion_tokens: 50 },
            };
          },
        },
      },
    } as never);
    const extractedRes = await extractTasteProfile({
      projectId: "proj_multi_extract",
      prompt: "Swiss publication",
      references: [
        {
          id: "ref-multi",
          url: "https://images.example.com/multi.png",
          weight: "default",
          role: "layout, palette",
          annotation: "Use generous 12-col Swiss margins",
        },
      ],
    });
    assert.equal(extractedRes.ok, true);
    assert.match(capturedPromptText, /ref-multi → layout, palette/, "extract-core emits all roles for multi-role reference");
    assert.match(
      capturedPromptText,
      /Designer reference notes:.*ref-multi: "Use generous 12-col Swiss margins"/,
      "extract-core emits designer reference annotation",
    );
  } finally {
    setRouterForTesting(null);
    if (prevOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prevOpenRouterKey;
  }

  // ── 6e. [HIGH] PR #87 Mobile Cleared Sentinels (`effects: []`, `transform: {}`, `{ rotate: 0 }`, `{ scale: 1 }`) ──
  const sentinelTreeRaw = {
    id: "sentinel-root",
    type: "frame",
    name: "Page",
    style: { width: 1440, display: "flex", flexDirection: "column", effects: [], transform: {} },
    children: [
      {
        id: "sentinel-card",
        type: "frame",
        name: "Floating Card",
        style: {
          width: 400,
          height: 240,
          effects: [{ id: "fx-drop", type: "dropShadow", enabled: true, x: 0, y: 12, blur: 32, spread: 0, color: "rgba(0,0,0,0.2)" }],
          transform: { rotate: 6, scale: { x: 1.05, y: 1.05 } },
        },
        responsiveOverrides: {
          mobile: {
            effects: [],
            transform: {},
          },
        },
        children: [
          {
            id: "sentinel-badge",
            type: "text",
            name: "Tilted Badge",
            style: { fontSize: 16, transform: { rotate: -8 } },
            responsiveOverrides: {
              mobile: {
                transform: { rotate: 0, scale: 1 },
              },
            },
            content: { text: "New" },
          },
        ],
      },
    ],
  };
  const sentinelValidated = validateAndNormalizeDesignTree(sentinelTreeRaw);
  assert.equal(sentinelValidated.ok, true);
  if (sentinelValidated.ok) {
    assert.equal(sentinelValidated.tree.style.effects, undefined, "base-style empty effects: [] is still stripped");
    assert.equal(sentinelValidated.tree.style.transform, undefined, "base-style empty transform: {} is still stripped");

    const card = sentinelValidated.tree.children![0]!;
    assert.deepEqual(card.responsiveOverrides?.mobile?.effects, [], "mobile override effects: [] sentinel preserved");
    assert.deepEqual(card.responsiveOverrides?.mobile?.transform, {}, "mobile override transform: {} sentinel preserved");

    const badge = card.children![0]!;
    assert.deepEqual(
      badge.responsiveOverrides?.mobile?.transform,
      { rotate: 0, scale: { x: 1, y: 1 } },
      "mobile override explicit { rotate: 0, scale: 1 } preserved",
    );

    const desktopCardCss = designStyleToCSS(resolveBreakpointTree(sentinelValidated.tree, "desktop").children![0]!.style);
    assert.ok(desktopCardCss.boxShadow, "desktop card renders shadow");
    assert.ok(desktopCardCss.transform, "desktop card renders transform");

    const mobileResolved = resolveBreakpointTree(sentinelValidated.tree, "mobile");
    const mobileCardCss = designStyleToCSS(mobileResolved.children![0]!.style);
    const mobileBadgeCss = designStyleToCSS(mobileResolved.children![0]!.children![0]!.style);
    assert.equal(mobileCardCss.boxShadow, undefined, "mobile cleared effects: [] suppresses desktop shadow");
    assert.equal(mobileCardCss.transform, undefined, "mobile cleared transform: {} suppresses desktop transform");
    assert.equal(mobileBadgeCss.transform, undefined, "mobile { rotate: 0, scale: 1 } suppresses desktop rotation");
  }

  // ── 6f. [HIGH] Atomic `ifRunningStaleBefore` prevents TOCTOU clobbering of newly completed/resumed runs ──
  const raceMemStore = createMemoryRunStore(new Map());
  const raceRunId = await raceMemStore.create({
    projectId: "proj_toctou",
    kind: "screen",
    input: { prompt: "Race check" },
    stepKeys: ["generate"],
  });
  await raceMemStore.update(raceRunId, { status: "running", stepKey: "generate", stepStatus: "running" });
  // Simulate concurrent completion BEFORE a stale timeout update lands:
  await raceMemStore.update(raceRunId, {
    status: "complete",
    stepKey: "generate",
    stepStatus: "done",
    result: { ok: true },
  });
  await raceMemStore.update(raceRunId, {
    status: "failed",
    stepKey: "generate",
    stepStatus: "failed",
    error: "Run timed out after 300s",
    ifRunningStaleBefore: Date.now() + 60_000,
  });
  const survivedComplete = await raceMemStore.get(raceRunId);
  assert.equal(survivedComplete?.status, "complete", "ifRunningStaleBefore never clobbers a completed run");
  assert.equal(survivedComplete?.error, null);

  // ── 6g. [MEDIUM] Complete `screenIdForArtboard(..., items)` call sites across reducer, hook & LayersPanelV3 ──
  const desktopAb: ArtboardItem = {
    id: "ab-d",
    kind: "artboard",
    name: "Desktop 1440",
    siteId: "site-pair",
    breakpoint: "desktop",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 0,
    locked: false,
    pageTree: makeValidPageTree("D"),
  } as any;
  const mobileAb: ArtboardItem = {
    id: "ab-m",
    kind: "artboard",
    name: "Mobile 375",
    siteId: "site-pair",
    breakpoint: "mobile",
    x: 1520,
    y: 0,
    width: 375,
    height: 812,
    zIndex: 1,
    locked: false,
    pageTree: makeValidPageTree("M"),
  } as any;
  let reducerState = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [mobileAb, desktopAb],
  });
  reducerState = canvasReducer(reducerState, {
    type: "SET_VARIANT_PREVIEW",
    itemId: "ab-m",
    variants: [
      { tree: makeValidPageTree("BaseM"), label: "Base", changesSummary: "Base" },
      { tree: makeValidPageTree("PushedM"), label: "Pushed", changesSummary: "Pushed" },
    ],
  });
  reducerState = canvasReducer(reducerState, { type: "PICK_VARIANT", variantIndex: 1 });
  assert.equal(
    reducerState.designSignals?.[0]?.screenId,
    screenIdForArtboard(desktopAb, [mobileAb, desktopAb]),
    "PICK_VARIANT on mobile artboard emits canonical pair screenId",
  );
  assert.match(
    readFileSync("lib/taste/use-preference-learning.tsx", "utf8"),
    /screenIdForArtboard\(item as ArtboardItem,\s*items\)/,
    "use-preference-learning passes items to screenIdForArtboard",
  );
  assert.match(
    readFileSync("app/canvas-v1/components/LayersPanelV3.tsx", "utf8"),
    /screenIdForArtboard\(item,\s*state\.items\)/,
    "LayersPanelV3 passes state.items to screenIdForArtboard",
  );

  // ── 6h. [MEDIUM] No double layeredTokens in buildAgentDesignBrief, density sync, & tightened STATUS_NAME_RE ──
  const colorfulLayered = compileLayeredTaste({
    derived: makeTasteProfile(),
    briefDirectives: [
      {
        dimension: "tone",
        rule: "The brief sets the tone: colorful.",
        value: { saturation: "colorful", words: ["colorful"] },
        hardness: "hard",
        provenance: { source: "explicit", confidence: 1 },
      },
      {
        dimension: "color",
        rule: "Palette measured: accent #E11D48",
        value: [{ hex: "#E11D48", role: "accent", area: 0.15 }],
        hardness: "hard",
        provenance: { source: "measured", refIds: ["r1"], confidence: 0.9 },
      },
    ],
  });
  const onceLayeredDefaultTokens = layeredTokens(defaultDesignTokens(), colorfulLayered);
  const briefFromEffectiveDefault = buildAgentDesignBrief({
    tasteProfile: colorfulLayered.tasteProfile,
    designTokens: onceLayeredDefaultTokens,
    tokensAlreadyLayered: true,
    layeredTaste: colorfulLayered,
  });
  assert.deepEqual(
    briefFromEffectiveDefault.tokens,
    onceLayeredDefaultTokens,
    "buildAgentDesignBrief does not re-run layeredTokens when tokensAlreadyLayered is true",
  );

  const customProjectTokens = {
    ...defaultDesignTokens(),
    colors: { ...defaultDesignTokens().colors, accent: "#0D9488", secondary: "#334155" },
  };
  const briefWithProjectTokens = buildAgentDesignBrief({
    tasteProfile: colorfulLayered.tasteProfile,
    designTokens: customProjectTokens,
    tokensAlreadyLayered: true,
    layeredTaste: colorfulLayered,
  });
  assert.equal(briefWithProjectTokens.tokens.colors.accent, "#0D9488", "project tokens are not clobbered by measured colors");
  assert.equal(briefWithProjectTokens.tokens.colors.secondary, "#334155", "project secondary token is not overwritten by vividCompanion");

  // Learned / explicit-brief density syncs onto compiledProfile.layoutBias.density & tasteTargets.sectionPadding!
  const compactLearned = compileLayeredTaste({
    derived: makeTasteProfile({ layoutBias: { ...makeTasteProfile().layoutBias, density: "spacious" } }),
    learned: [
      {
        id: "pref-dense",
        dimension: "density",
        rule: "Keep sections compact",
        value: "compact",
        scope: { level: "project", targetId: "p1" },
        confidence: 0.9,
      },
    ],
    scope: { projectId: "p1" },
  });
  assert.equal(compactLearned.tasteProfile?.layoutBias.density, "dense", "learned compact density maps onto layoutBias.density = dense");
  assert.deepEqual(
    tasteTargets(compactLearned.tasteProfile!, { layered: compactLearned }).targets.sectionPadding,
    { min: 16, max: 72 },
    "tasteTargets computes dense {16, 72} sectionPadding when learned preference sets compact density",
  );

  const balancedBriefResolved = compileLayeredTaste({
    derived: makeTasteProfile({ layoutBias: { ...makeTasteProfile().layoutBias, density: "spacious" } }),
    briefDirectives: [
      {
        dimension: "density",
        rule: "Layout density: balanced",
        value: "balanced",
        hardness: "hard",
        provenance: { source: "explicit", confidence: 1 },
      },
    ],
  });
  assert.equal(balancedBriefResolved.tasteProfile?.layoutBias.density, "balanced");
  assert.deepEqual(
    tasteTargets(balancedBriefResolved.tasteProfile!, { layered: balancedBriefResolved }).targets.sectionPadding,
    { min: 32, max: 120 },
    "explicit brief density resolution updates sectionPadding target to balanced {32, 120}",
  );

  // Tightened STATUS_NAME_RE: arbitrary body copy starting with "Status: ..." or non-severity node name is NOT exempted!
  const fakeTargets = tasteTargets(makeTasteProfile()).targets;
  const nonStatusTree: DesignNode = {
    id: "root-non-status",
    type: "frame",
    name: "Root",
    style: { width: 1440, height: 900, background: "#FAF7F2" },
    children: [
      {
        id: "fake-status-node",
        type: "frame",
        name: "Status: our studio is open",
        style: { background: "#00FF00" },
        children: [],
      },
    ],
  };
  const nonStatusJudged = judgeTaste(
    {
      viewport: { width: 1440 },
      document: { width: 1440, height: 900 },
      root: { x: 0, y: 0, width: 1440, height: 900 },
      backdrop: "rgba(250, 247, 242, 1)",
      truncated: false,
      elements: [
        {
          key: "body>div>div.banner",
          nodeId: "fake-status-node",
          tag: "div",
          box: { x: 0, y: 0, width: 600, height: 80 },
          inHeading: false,
          fill: "rgba(0, 255, 0, 1)",
          fillUndecided: false,
          color: "rgba(0, 200, 0, 1)",
          text: "Status: error rates dropped 50% this quarter",
          textLength: 44,
          fontFamily: "Inter",
          fontFailed: false,
          fontSize: 16,
          radius: 4,
          hasBorder: false,
          hasShadow: false,
          isImage: false,
        },
      ],
      sections: [],
    },
    fakeTargets,
    "artboard",
    { tree: nonStatusTree },
  );
  assert.ok(
    nonStatusJudged.issues.some((i) => i.id === "palette-fill:#00ff00"),
    "tightened STATUS_NAME_RE flags non-severity node names and el.text body copy starting with 'Status:'",
  );
  assert.ok(
    nonStatusJudged.issues.some((i) => i.id === "palette-text:#00c800"),
    "el.text starting with 'Status: error ...' does not exempt off-palette body copy",
  );

  // Review fix-up: (a) stored defaultDesignTokens() in agent/project state heals to "default" so references/layered tokens apply;
  // (b) repairDesignNodeTaste preserves already-on-palette dark heroes and dark-mode polarity.
  const healedAgentState = await resolveAgentDesignState({
    auth: { serviceSecret: "test" },
    projectId: "projects:poisoned" as any,
    load: async () => ({
      tasteProfile: null,
      designTokens: defaultDesignTokens(),
      tasteCacheKey: null,
      tasteUpdatedAt: null,
      tokensUpdatedAt: 1,
      updatedAt: 1,
    }),
  });
  assert.equal(healedAgentState.source.designTokens, "default", "stored defaultDesignTokens() heals to source=default");
  assert.equal(healedAgentState.storedDesignTokens, null, "stored defaultDesignTokens() does not block layered token derivation");

  const customTokensKeepingAccentBg = {
    ...defaultDesignTokens(),
    colors: { ...defaultDesignTokens().colors, primary: "#773355" },
    typography: { ...defaultDesignTokens().typography, fontFamily: "Georgia" },
  };
  const keptCustomAgentState = await resolveAgentDesignState({
    auth: { serviceSecret: "test" },
    projectId: "projects:custom" as any,
    load: async () => ({
      tasteProfile: null,
      designTokens: customTokensKeepingAccentBg,
      tasteCacheKey: null,
      tasteUpdatedAt: null,
      tokensUpdatedAt: 1,
      updatedAt: 1,
    }),
  });
  assert.equal(
    keptCustomAgentState.source.designTokens,
    "project",
    "custom primary/fontFamily tokens keeping #4B57DB/#FAFAF8 are preserved as project tokens",
  );
  assert.equal(keptCustomAgentState.designTokens.colors.primary, "#773355");
  assert.equal(keptCustomAgentState.designTokens.typography.fontFamily, "Georgia");

  const darkPalette = ["#0B0B0D", "#16161A", "#F4F4F5", "#E85D04"];
  const darkTree: DesignNode = {
    id: "dark-root",
    type: "frame",
    name: "Root",
    style: { background: "#0B0B0D", foreground: "#F4F4F5", display: "flex", flexDirection: "column" },
    children: [
      {
        id: "dark-hero",
        type: "frame",
        name: "Hero",
        style: { background: "#0B0B0D", foreground: "#FFFFFF", padding: { top: 80, right: 48, bottom: 80, left: 48 } },
        children: [
          { id: "dark-h1", type: "text", name: "Heading", style: { foreground: "#FFFFFF", fontSize: 56 }, content: { text: "Night shift" } },
          { id: "off-palette-card", type: "frame", name: "Card", style: { background: "#1C1E26", foreground: "#E9ECF2" }, children: [] },
        ],
      },
    ],
  };
  const darkResult: DesignTasteValidationResult = {
    passed: false,
    score: 0.5,
    repairable: true,
    violations: [{ severity: "hard", dimension: "palette", message: "off-palette card", repair: "replace-with-nearest-palette" }],
    metrics: computeDesignNodeTasteMetrics(darkTree, darkPalette),
  };
  const repairedDark = repairDesignNodeTaste(darkTree, darkResult, darkPalette);
  assert.equal(repairedDark.style.background, "#0B0B0D", "on-palette dark root background is untouched");
  assert.equal(repairedDark.style.foreground, "#F4F4F5", "on-palette light foreground on dark root is untouched");
  const repairedHero = repairedDark.children![0]!;
  assert.equal(repairedHero.style.background, "#0B0B0D", "on-palette dark hero stays dark (no white-on-white inversion)");
  assert.equal(repairedHero.children![0]!.style.foreground, "#FFFFFF", "white hero heading preserved");
  const repairedCard = repairedHero.children![1]!;
  assert.ok(
    repairedCard.style.background === "#0b0b0d" || repairedCard.style.background === "#16161a",
    `off-palette dark card maps to dark palette entry, got ${repairedCard.style.background}`,
  );
  assert.equal(
    repairedCard.style.foreground?.toLowerCase(),
    "#f4f4f5",
    `off-palette light text maps to light palette entry, got ${repairedCard.style.foreground}`,
  );

  // ── 6g. [P1] Inline data: references never duplicate across generationRuns.input & resolveAssets checkpoint ──
  {
    const inlinePayload = `data:image/png;base64,${"A".repeat(642 * 1024)}`;
    const canvasWithBigRef = createEmptyCanvas();
    canvasWithBigRef.items.push({
      id: "ref-big-inline",
      kind: "reference",
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      zIndex: 1,
      locked: false,
      imageUrl: inlinePayload,
      weight: "primary",
    } as any);

    const runMap = new Map<string, RunRecord>();
    const memStore = createMemoryRunStore(runMap);
    const seenUrlsInGenerate: string[][] = [];
    const inlineOutcome = await executeAgentGenerateScreenSet(
      {
        auth: {},
        projectId: "proj_inline_ref" as any,
        prompt: "Minimal billing dashboard",
      },
      {
        runStore: memStore,
        loadCanvas: async () => ({ state: canvasWithBigRef, revision: 1 }),
        saveCanvas: (async (_auth: any, payload: any) => ({
          revision: (payload.expectedRevision ?? 1) + 1,
          unchanged: false,
        })) as any,
        loadDesignState: async () => null,
        generateScreen: (async () => {
          throw new Error("unexpected screen call");
        }) as any,
        generateScreenSet: async (setInput) => {
          seenUrlsInGenerate.push(setInput.referenceUrls ?? []);
          const plan = [
            { id: "dash", name: "Dashboard", screenRole: "dashboard", purpose: "KPIs", keyElements: ["cards"] },
          ];
          return {
            ok: true,
            siteName: "InlineRefApp",
            effectiveArchetype: "app-dashboard",
            plan,
            screens: [
              {
                id: "dash",
                name: "Dashboard",
                screenRole: "dashboard",
                screenPurpose: "KPIs",
                pageTree: makeValidPageTree("dash", "#2563EB"),
                tasteGate: null,
              },
            ],
            pendingScreenIds: [],
          } as any;
        },
        engine: {
          perceiveReference: async (ref) => ({
            assetId: ref.id,
            composition: null,
            qualities: [],
            measured: { grid: null, type: null },
            mode: "light",
            confidence: 0.7,
          }),
          analyzeImages: async () => ({ ok: false, status: 500, error: "skip" }),
          extractTaste: async () => ({ ok: false, status: 500, error: "skip" }),
        },
      },
    );
    assert.equal(
      inlineOutcome.status,
      200,
      `screen-set with 642 KB inline reference succeeds: ${JSON.stringify(inlineOutcome.body)}`,
    );
    assert.equal(seenUrlsInGenerate[0]?.[0], inlinePayload, "in-memory pipeline passes full inline data: URL to generator");
    assert.equal(runMap.size, 1);
    const storedRun = [...runMap.values()][0]!;
    const serializedBytes = Buffer.byteLength(JSON.stringify(storedRun), "utf8");
    assert.ok(
      serializedBytes < 256 * 1024,
      `in-process agent screen-set run record with 642 KB inline reference must stay tiny (<256 KiB), got ${serializedBytes} bytes`,
    );

    // Also verify remote-continued run (which stores input once) strips data: URLs from resolveAssets checkpoint
    // and stays well under Convex's 1 MiB document limit, while checkpointsFromRun re-hydrates the full data: URL.
    const remoteRuns = new Map<string, RunRecord>();
    const remoteStore = createMemoryRunStore(remoteRuns);
    let remoteToken: string | null = null;
    const remoteOutcome = await executeAgentGenerateScreenSet(
      {
        auth: {},
        projectId: "proj_inline_remote" as any,
        prompt: "Minimal billing dashboard",
        continueRun: () => async (tok) => {
          remoteToken = tok;
        },
      },
      {
        runStore: remoteStore,
        loadCanvas: async () => ({ state: canvasWithBigRef, revision: 1 }),
        saveCanvas: (async (_auth: any, payload: any) => ({
          revision: (payload.expectedRevision ?? 1) + 1,
          unchanged: false,
        })) as any,
        loadDesignState: async () => null,
        generateScreen: (async () => {
          throw new Error("unexpected screen call");
        }) as any,
        generateScreenSet: async () => ({
          ok: true,
          siteName: "InlineRemoteApp",
          effectiveArchetype: "app-dashboard",
          plan: [{ id: "dash", name: "Dashboard", screenRole: "dashboard", purpose: "KPIs", keyElements: ["cards"] }],
          screens: [
            {
              id: "dash",
              name: "Dashboard",
              screenRole: "dashboard",
              screenPurpose: "KPIs",
              pageTree: makeValidPageTree("dash", "#2563EB"),
              tasteGate: null,
            },
          ],
          pendingScreenIds: [],
        }) as any,
        engine: {
          perceiveReference: async (ref) => ({
            assetId: ref.id,
            composition: null,
            qualities: [],
            measured: { grid: null, type: null },
            mode: "light",
            confidence: 0.7,
          }),
          analyzeImages: async () => ({ ok: false, status: 500, error: "skip" }),
          extractTaste: async () => ({ ok: false, status: 500, error: "skip" }),
        },
      },
    );
    void remoteToken;
    assert.equal(remoteOutcome.status, 200);
    const remoteStored = [...remoteRuns.values()][0]!;
    const remoteBytes = Buffer.byteLength(JSON.stringify(remoteStored), "utf8");
    assert.ok(
      remoteBytes < 900 * 1024,
      `remote-continued run with 642 KB inline reference must stay under 1 MiB (stored once, not doubled), got ${remoteBytes} bytes`,
    );
    const rehydrated = checkpointsFromRun(remoteStored, remoteStored.input as any);
    assert.equal(
      rehydrated.resolveAssets?.assets[0]?.url,
      inlinePayload,
      "checkpointsFromRun re-hydrates stripped inline data: URL from run.input.references on resume",
    );
  }

  console.log("[proof] 6. A2-Fixup: e2e brief directives + legacy perceptions, JSON verify checkpoint, 270s deadline + 202 running, multi-role taste, mobile sentinels, atomic timeouts, screenIds, default-token healing, dark-mode repair, inline ref size cap & density/status rules verified");
}

async function main() {
  await testTokenPoisoningAndCompileTaste();
  testPromptValidatorAndStyleNormalization();
  testTasteRepairAndSaasScoring();
  await testUnifiedEffectiveDesignStateAndComponentResolution();
  await testReferencesConflictsPreferencesPipelineAndTimeoutRecovery();
  await testA2FixupEndToEndReviewFindings();
  console.log("[proof:harness-integrity] ALL CHECKS PASSED");
}

main().catch((error) => {
  console.error("[proof:harness-integrity] FAILED:", error);
  process.exit(1);
});
