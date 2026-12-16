/**
 * Proof gate 1.2 — one engine pipeline for the editor, agents and benchmarks.
 *
 * 1. The editor entrypoint (POST /api/engine/runs → startPipelineRun) and the
 *    agent entrypoint (executeAgentGenerateScreen) produce identical brief and
 *    taste inputs for the same project (same references, same design memory).
 * 2. A run resumes after an injected failure: completed steps are not re-run.
 * 3. Progress comes only from real events: every progress row is a step event,
 *    and the editor has no timer-driven progress.
 * Checkpoints and editor results are JSON strings (Convex nesting-safe).
 *
 * Model calls are mocked (no key); design memory is an injected project state.
 *
 * Run: npm run proof:engine-pipeline
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { POST as refreshTaste } from "../app/api/taste/extract/route";
import { NextRequest } from "next/server";
import { POST as generateComponent } from "../app/api/canvas/generate-component/route";
import { readFileSync } from "node:fs";
import { createEngineDeps } from "../lib/engine/deps";
import { buildRunResult, encodeStepCheckpoint, executePipeline, startPipelineRun } from "../lib/engine/pipeline";
import { createMemoryRunStore } from "../lib/engine/run-store";
import { referenceTasteStatus } from "../lib/engine/reference-taste";
import { loadEffectiveAgentDesignState } from "../lib/agent/effective-design-state";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { engineReferencesFromCanvas, engineReferencesFromItems } from "../lib/engine/references";
import { parseEngineInput } from "../lib/engine/request";
import { resolveAssets } from "../lib/engine/steps/resolveAssets";
import { analyzeReferences } from "../lib/engine/steps/analyzeReferences";
import { ENGINE_STEPS, type EngineDeps, type EngineInput } from "../lib/engine/types";
import { progressLabels, editorPayloadFromRun } from "../lib/engine/client";
import {
  defaultAgentGenerationDeps,
  executeAgentGenerateScreen,
} from "../lib/agent/agent-generation";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { createEmptyCanvas, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import { generateV6DesignVariants, type GenerateV6DesignVariantsInput } from "../lib/canvas/generate-design-core";
import { setRouterForTesting } from "../lib/ai/model-router";
import { buildCaptureReferences } from "../lib/repo/setup-steps";
import type { DesignNode } from "../lib/canvas/design-node";
import type { CompositionAnalysis } from "../types/composition-analysis";

const PROJECT = "proj_engine_proof";
const PROMPT = "Editorial landing page for a small press";

const storedTaste: any = {
  summary: "Stored project taste",
  adjectives: ["editorial"],
  archetypeMatch: "editorial-brand",
  archetypeConfidence: 0.8,
  layoutBias: { density: "spacious", rhythm: "asymmetric", heroStyle: "full-bleed", sectionFlow: "editorial-grid", gridBehavior: "editorial", whitespaceIntent: "dramatic" },
  typographyTraits: { scale: "dramatic", headingTone: "editorial", bodyTone: "literary", contrast: "high", casePreference: "mixed", recommendedPairings: ["Bespoke Serif", "Geist"] },
  colorBehavior: { mode: "light", palette: "restrained", accentStrategy: "no-accent", saturation: "desaturated", temperature: "warm", suggestedColors: { background: "#FAF9F6", surface: "#F1EEE8", text: "#1A1A1A", accent: "#8A6F4D" } },
  imageTreatment: { style: "editorial", sizing: "full-bleed", treatment: "raw", cornerRadius: "subtle", borders: false, shadow: "none", aspectPreference: "mixed" },
  ctaTone: { style: "editorial", shape: "sharp", hierarchy: "text-link-preferred" },
  avoid: [],
  confidence: 0.8,
  referenceCount: 2,
  dominantReferenceType: "photography",
  warnings: [],
};
const storedTokens: any = { colors: { accent: "#8A6F4D", background: "#FAF9F6", surface: "#F1EEE8", text: "#1A1A1A", textMuted: "#6B6B6B", border: "#E5E5E0", primary: "#1A1A1A", secondary: "#F1EEE8" }, typography: { fontFamily: "Bespoke Serif", scale: {}, weights: {} }, spacing: {}, radii: {}, shadows: {} };

const tree: DesignNode = {
  id: "root",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", width: 1440 },
  children: [{ id: "hero", type: "frame", name: "Hero", style: { display: "flex", flexDirection: "column" }, children: [{ id: "t", type: "text", name: "Title", style: { fontSize: 64 }, content: { text: "Small press" } }] }],
};

function analysisFor(url: string): CompositionAnalysis {
  return { referenceType: url.includes("a.png") ? "editorial" : "photograph", referenceConfidence: "high", era: "contemporary", balance: "asymmetric", density: "sparse", tension: "moderate", headingToBodyRatio: "dramatic" } as CompositionAnalysis;
}

function canvasWithReferences() {
  const written = applyCanvasAgentOperations(createEmptyCanvas(), [
    { type: "add_reference", imageUrl: "https://img.example/b.png" },
    { type: "add_reference", imageUrl: "https://img.example/a.png" },
    { type: "add_reference", imageUrl: "https://img.example/muted.png" },
  ]);
  written.state.items = written.state.items.map((item) => {
    if (item.kind !== "reference") return item;
    if (item.imageUrl.endsWith("a.png")) return { ...item, weight: "primary" as const, annotation: "typography from here" };
    if (item.imageUrl.endsWith("muted.png")) return { ...item, weight: "muted" as const };
    return item;
  });
  return written.state;
}

function counters() {
  return { analyze: 0, classify: 0, project: 0, generate: 0 };
}

function mockedOverrides(count: ReturnType<typeof counters>, capture: GenerateV6DesignVariantsInput[], opts: { failGenerateOnce?: boolean } = {}): Partial<EngineDeps> {
  let failed = false;
  return {
    loadProjectState: async () => {
      count.project++;
      return { tasteProfile: storedTaste, designTokens: storedTokens };
    },
    perceiveReference: async (ref) => {
      count.analyze++;
      return { assetId: ref.id, composition: analysisFor(ref.url), qualities: [], measured: { grid: null, type: null }, mode: "unknown", confidence: 0.5 };
    },
    analyzeImages: async () => ({ ok: false, status: 500, error: "not needed" }),
    extractTaste: async () => ({ ok: false, status: 500, error: "not needed" }),
    generateScreen: async (input) => {
      count.generate++;
      capture.push(input);
      const remaining = (input.deadlineAtMs ?? 0) - Date.now();
      assert.ok(remaining > 200_000 && remaining <= 270_000, `generation gets the run deadline (${remaining} ms left)`);
      if (opts.failGenerateOnce && !failed) {
        failed = true;
        throw new Error("injected failure: model 529 overloaded");
      }
      return {
        ok: true,
        siteName: "Small Press",
        generationResult: "v6",
        v6Debug: { attempted: true } as any,
        variants: [{ id: "v-safe", name: "Base", description: "", strategy: "safe", pageTree: tree } as any],
      };
    },
  };
}

/** Drop fields that legitimately differ per entrypoint (site naming). */
function comparable(input: GenerateV6DesignVariantsInput) {
  const { siteName: _siteName, ...rest } = input;
  return JSON.parse(JSON.stringify(rest));
}

async function testEditorAndAgentMatch() {
  delete process.env.OPENROUTER_API_KEY; // intent classifier → deterministic heuristic
  delete process.env.ANTHROPIC_API_KEY;
  const state = canvasWithReferences();

  // Editor entrypoint: what POST /api/engine/runs does for a signed-in editor.
  const editorCapture: GenerateV6DesignVariantsInput[] = [];
  const editorStore = createMemoryRunStore(new Map());
  const editorInput: EngineInput = {
    projectId: PROJECT,
    mode: "auto",
    target: "editor",
    prompt: PROMPT,
    fidelityMode: "balanced",
    references: engineReferencesFromItems(state.items.filter((i): i is ReferenceItem => i.kind === "reference")),
  };
  let task: Promise<void> = Promise.resolve();
  const { runId: editorRunId } = await startPipelineRun({
    input: editorInput,
    deps: createEngineDeps({ auth: {}, projectId: PROJECT, store: editorStore, overrides: mockedOverrides(counters(), editorCapture) }),
    schedule: (fn) => {
      task = fn();
    },
  });
  await task;
  const editorRun = (await editorStore.get(editorRunId))!;
  assert.equal(editorRun.status, "complete", editorRun.error ?? "");

  // Agent entrypoint: the real executor with the same project state and canvas.
  const agentCapture: GenerateV6DesignVariantsInput[] = [];
  const agentCount = counters();
  const overrides = mockedOverrides(agentCount, agentCapture);
  const outcome = await executeAgentGenerateScreen(
    { auth: {}, projectId: PROJECT as any, prompt: PROMPT },
    {
      ...defaultAgentGenerationDeps,
      loadCanvas: async () => ({ state, revision: 3 }),
      saveCanvas: async () => ({ id: "doc" as any, revision: 4, unchanged: false }),
      loadDesignState: async () => ({ tasteProfile: storedTaste, designTokens: storedTokens, tasteUpdatedAt: 1, tokensUpdatedAt: 1, updatedAt: 1 }),
      generateScreen: overrides.generateScreen!,
      engine: { perceiveReference: overrides.perceiveReference!, analyzeImages: overrides.analyzeImages!, extractTaste: overrides.extractTaste! },
    },
  );
  assert.equal(outcome.status, 200, JSON.stringify(outcome.body).slice(0, 300));

  assert.equal(editorCapture.length, 1);
  assert.equal(agentCapture.length, 1);
  assert.equal(editorCapture[0]!.variantCount, 2, "editor previews Base and Pushed");
  assert.equal(agentCapture[0]!.variantCount, 1, "agent persists one tree");
  const editorGen = comparable(editorCapture[0]!);
  const agentGen = comparable(agentCapture[0]!);
  for (const key of ["prompt", "tokens", "tasteProfile", "referenceUrls", "references", "fidelityMode", "intentClassification", "compositionData", "compositionContext"]) {
    assert.deepEqual(agentGen[key], editorGen[key], `identical ${key}`);
  }
  assert.equal(editorGen.tasteProfile.summary, "Stored project taste", "taste from design memory");
  assert.deepEqual(editorGen.referenceUrls, ["https://img.example/a.png", "https://img.example/b.png"], "primary first, muted excluded");

  const editorPayload = editorPayloadFromRun(editorRun)!;
  assert.equal(editorPayload.kind, "screen");
  assert.equal(editorPayload.sources.tasteProfile, "project");
  assert.equal(editorPayload.analyses.length, 2, "editor receives analyses to cache on its references");
  const briefStep = editorRun.steps.find((s) => s.key === "buildBrief")!;
  assert.equal(typeof (briefStep.checkpoint as any).json, "string", "checkpoints are JSON strings");
  const brief = JSON.parse((briefStep.checkpoint as any).json).brief;
  assert.deepEqual(brief.references.map((r: any) => [r.weight, r.roles[0]]), [["primary", "typography"], ["default", "imagery"], ["muted", "ignore"]]);
  console.log("[proof] 1. editor and agent entrypoints feed generation identical brief + taste inputs (taste: project memory; primary first; muted ignored)");
  return editorRun;
}

async function testResume() {
  const count = counters();
  const capture: GenerateV6DesignVariantsInput[] = [];
  const store = createMemoryRunStore(new Map());
  const deps = createEngineDeps({ auth: {}, projectId: PROJECT, store, overrides: mockedOverrides(count, capture, { failGenerateOnce: true }) });
  const input: EngineInput = {
    projectId: PROJECT,
    mode: "auto",
    target: "editor",
    prompt: PROMPT,
    references: [
      { id: "r1", url: "https://img.example/a.png", weight: "primary" },
      { id: "r2", url: "https://img.example/b.png", weight: "default" },
    ],
  };
  const runId = await store.create({ projectId: PROJECT, kind: "screen", input: input as any, stepKeys: [...ENGINE_STEPS] });

  const first = await executePipeline({ runId, input, deps });
  assert.equal(first.status, "failed");
  assert.equal(first.failedStep, "generate");
  assert.match(first.error ?? "", /injected failure/);
  const afterFirst = { ...count };
  const failedRun = (await store.get(runId))!;
  assert.deepEqual(
    failedRun.steps.map((s) => [s.key, s.status]),
    [["resolveAssets", "done"], ["analyzeReferences", "done"], ["buildBrief", "done"], ["compileTaste", "done"], ["generate", "failed"], ["verify", "pending"], ["persist", "pending"]],
  );

  const second = await executePipeline({ runId, input, deps });
  assert.equal(second.status, "complete", second.error ?? "");
  assert.deepEqual(second.executed, ["generate", "verify", "persist"], "resumed from the failed step");
  assert.equal(count.analyze, afterFirst.analyze, "reference analysis not repeated");
  assert.equal(count.project, afterFirst.project, "taste compile not repeated");
  assert.equal(count.generate, 2);
  assert.deepEqual(capture[1]!.tasteProfile, capture[0]!.tasteProfile, "resumed generate uses the checkpointed taste");
  const resumedRun = (await store.get(runId))!;
  assert.ok(resumedRun.progress.some((p) => p.step === "resumed"));
  console.log(`[proof] 2. injected failure at generate → resume ran ${second.executed.join(" → ")}; earlier steps reused from checkpoints`);
}

function testRealProgress(run: Awaited<ReturnType<typeof testEditorAndAgentMatch>>) {
  const known = new Set(["queued", "running", "resumed", "loading-context", "analyzing-reference", "brief", "brief-questions", "taste", "taste-invalidated", "generating", "planned", "screen-complete", "screen-failed", "verifying", "writing-canvas", "rebased", "complete", "partial", "failed"]);
  for (const row of run.progress) assert.ok(known.has(row.step), `progress row "${row.step}" is a real step event`);
  const labels = progressLabels(run);
  assert.deepEqual(labels, ["Preparing references...", "Analyzing references...", "Understanding the brief...", "Compiling taste...", "Generating design...", "Checking the output..."]);

  const composer = readFileSync("app/canvas-v1/components/PromptComposerV2.tsx", "utf8");
  assert.doesNotMatch(composer, /creatingTimer/, "timer-driven agentSteps split is gone");
  assert.doesNotMatch(composer, /\/api\/canvas\/generate-component",\s*\{\s*method: "POST",[\s\S]{0,200}mode: generationMode/, "full-page generation no longer calls generate-component");
  assert.match(composer, /progressLabels\(current\)/, "editor progress comes from run events");
  assert.match(composer, /waitForEngineRun\(/);
  console.log(`[proof] 3. progress is only real step events: ${labels.join(" · ")}`);
}

function testBuildRunResultBudget() {
  const input: EngineInput = {
    projectId: PROJECT,
    mode: "screen",
    target: "editor",
    prompt: PROMPT,
    references: [],
  };
  const oversized = buildRunResult(input, {
    buildBrief: {
      kind: "screen",
      breakpoint: "desktop",
      brief: { goal: PROMPT, outputType: "marketing-site", outputTypeConfidence: 0.9, references: [], constraints: [], conflicts: [], questions: [] },
      intentClassification: { outputType: "marketing-site", businessGoal: PROMPT, confidence: 0.9, alternatives: [] } as any,
      intentProfile: {} as any,
      cacheKey: "proof-cache-key",
      directives: [],
    },
    compileTaste: {
      tasteProfile: storedTaste,
      designTokens: storedTokens,
      sources: { tasteProfile: "project", designTokens: "project" },
      compositionData: [],
      layered: null as any,
    },
    generate: {
      kind: "screen",
      result: {
        ok: true,
        siteName: "Small Press",
        generationResult: "v6",
        v6Debug: { attempted: true, rawLog: "d".repeat(320 * 1024) } as any,
        variants: [
          {
            id: "v-1",
            name: "Base",
            description: "",
            strategy: "safe",
            pageTree: tree,
            compiledCode: "c".repeat(520 * 1024),
          } as any,
        ],
      },
    },
  });
  const totalBytes = Buffer.byteLength(JSON.stringify(oversized), "utf8");
  assert.ok(totalBytes <= 512 * 1024, `buildRunResult trims oversized editor payload under 512 KiB, got ${totalBytes}`);
  const parsed = JSON.parse(oversized.json as string);
  assert.equal(parsed.v6Debug, undefined, "oversized v6Debug shed first");
  assert.equal(parsed.variants[0].compiledCode, undefined, "oversized compiledCode shed when needed");
  assert.equal(parsed.variants[0].pageTree.id, "root", "generated pageTree preserved intact");

  const compactedCheckpoint = encodeStepCheckpoint("generate", {
    kind: "screen",
    result: {
      ok: true,
      siteName: "Small Press",
      generationResult: "v6",
      v6Debug: { attempted: true, rawLog: "d".repeat(320 * 1024) } as any,
      variants: [
        {
          id: "v-1",
          name: "Base",
          description: "",
          strategy: "safe",
          pageTree: tree,
          compiledCode: "c".repeat(420 * 1024),
        } as any,
      ],
    },
  });
  const ckptBytes = Buffer.byteLength(compactedCheckpoint.json, "utf8");
  assert.ok(ckptBytes <= 400 * 1024, `encodeStepCheckpoint compacts bulky generate checkpoint under 400 KiB, got ${ckptBytes}`);
  const parsedCkpt = JSON.parse(compactedCheckpoint.json);
  assert.equal(parsedCkpt.result.v6Debug, undefined, "bulky generate checkpoint sheds v6Debug");
  assert.equal(parsedCkpt.result.variants[0].compiledCode, undefined, "bulky generate checkpoint sheds compiledCode");
  assert.equal(parsedCkpt.result.variants[0].pageTree.id, "root", "bulky generate checkpoint preserves pageTree");
  console.log("[proof] 4. buildRunResult & encodeStepCheckpoint trim non-essential debug/compiledCode bloat");
}

async function testCaptureVsInspirationEngineAndSingleScreenPrompt() {
  const capturedPaths = ["/", "/pricing", "/about", "/docs", "/blog", "/settings"];
  const captures = buildCaptureReferences(
    capturedPaths.map((p, i) => ({
      path: p,
      imageUrl: `https://cdn.example/capture-${i + 1}.jpg`,
      contentHash: `cap${i + 1}hash000000`,
      width: 1440,
      height: 900,
    })),
    "https://acme.vercel.app",
  );
  const inspirations: ReferenceItem[] = [1, 2, 3].map((n) => ({
    id: `insp-${n}`,
    kind: "reference" as const,
    x: 100 * n,
    y: 500,
    width: 240,
    height: 180,
    zIndex: 10 + n,
    locked: false,
    imageUrl: `https://cdn.example/inspiration-${n}.jpg`,
    title: `Inspiration ${n}`,
    weight: "default" as const,
  }));

  const combinedItems: ReferenceItem[] = [...captures, ...inspirations];
  const engineRefs = engineReferencesFromItems(combinedItems);

  // 1. Engine perception (resolveAssets → analyzeReferences): all 3 inspiration images must be perceived first
  //    (and get type-scale measurement), with 3 captured pages kept as context.
  const resolved = await resolveAssets.run({
    input: { projectId: PROJECT, mode: "screen", target: "editor", prompt: PROMPT, references: engineRefs },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);

  const perceived: Array<{ id: string; measureType: boolean }> = [];
  await analyzeReferences.run({
    input: { projectId: PROJECT, mode: "screen", target: "editor", prompt: PROMPT, references: engineRefs },
    checkpoints: { resolveAssets: resolved },
    deps: {
      perceiveReference: async (ref: { id: string; url: string }, options: { measureType?: boolean }) => {
        perceived.push({ id: ref.id, measureType: Boolean(options.measureType) });
        return {
          assetId: ref.id,
          composition: analysisFor(ref.url),
          qualities: [],
          measured: { grid: null, type: null },
          mode: "unknown",
          confidence: 0.5,
        };
      },
    },
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof analyzeReferences.run>[0]);

  assert.deepEqual(
    perceived.map((p) => p.id),
    ["insp-1", "insp-2", "insp-3", captures[0]!.id, captures[1]!.id, captures[2]!.id],
    "engine perception sees all 3 default-weight inspirations before unpromoted captures",
  );
  assert.deepEqual(
    perceived.slice(0, 3).map((p) => p.measureType),
    [true, true, true],
    "all 3 inspiration images receive type-scale measurement",
  );

  // 2. Existing/legacy canvas captures (ref-capture-* id, default weight, no referenceKind field) work identically.
  const legacyEngineRefs = engineRefs.map((ref) => {
    const copy = { ...ref } as Record<string, unknown>;
    delete copy.referenceKind;
    return copy as typeof ref;
  });
  const legacyResolved = await resolveAssets.run({
    input: { projectId: PROJECT, mode: "screen", target: "editor", prompt: PROMPT, references: legacyEngineRefs },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);
  assert.deepEqual(
    legacyResolved.assets.slice(0, 4).map((a) => a.id),
    ["insp-1", "insp-2", "insp-3", captures[0]!.id],
    "legacy ref-capture-* items without referenceKind still yield to default inspirations in resolveAssets",
  );

  // 3. Explicit choices in engine perception:
  // 3a. Explicitly promoted capture (weight: "primary") comes first, followed by all 3 inspirations.
  const promotedRefs = engineReferencesFromItems([
    ...captures.slice(0, 2),
    { ...captures[2]!, weight: "primary" },
    ...captures.slice(3),
    ...inspirations,
  ]);
  const promotedResolved = await resolveAssets.run({
    input: { projectId: PROJECT, mode: "screen", target: "editor", prompt: PROMPT, references: promotedRefs },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);
  assert.deepEqual(
    promotedResolved.assets.slice(0, 4).map((a) => a.id),
    [captures[2]!.id, "insp-1", "insp-2", "insp-3"],
    "explicit primary capture ranks first while keeping all 3 inspirations in top 4",
  );

  // 3b. Captures-only canvas (no inspiration): all 6 captured pages remain available as context.
  const capturesOnlyResolved = await resolveAssets.run({
    input: { projectId: PROJECT, mode: "screen", target: "editor", prompt: PROMPT, references: engineReferencesFromItems(captures) },
    checkpoints: {},
    deps: {},
    progress: async () => {},
    deadlineAtMs: Date.now() + 60_000,
  } as unknown as Parameters<typeof resolveAssets.run>[0]);
  assert.deepEqual(
    capturesOnlyResolved.assets.map((a) => a.id),
    captures.map((c) => c.id),
    "captured pages remain available in engine when no inspiration images are present",
  );

  // 4. parseEngineInput (>12 refs: 10 captures + 3 inspirations) never drops an inspiration image at the 12-ref cap.
  const tenCaptures = buildCaptureReferences(
    Array.from({ length: 10 }, (_, i) => ({
      path: `/p${i + 1}`,
      imageUrl: `https://cdn.example/c${i + 1}.jpg`,
      width: 1440,
      height: 900,
    })),
    "https://acme.vercel.app",
  );
  const parsed = parseEngineInput({
    projectId: PROJECT,
    prompt: PROMPT,
    references: engineReferencesFromItems([...tenCaptures, ...inspirations]),
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.input.references.length, 12);
    assert.deepEqual(
      parsed.input.references.slice(0, 3).map((r) => r.id),
      ["insp-1", "insp-2", "insp-3"],
      "parseEngineInput preserves all 3 inspiration images even with 10+ captured pages",
    );
  }

  // 5. Full editor + agent pipeline run sees all 3 inspirations first in generateScreen.
  const state = createEmptyCanvas();
  state.items = [...combinedItems];
  const agentCapture: GenerateV6DesignVariantsInput[] = [];
  const overrides = mockedOverrides(counters(), agentCapture);
  const agentOutcome = await executeAgentGenerateScreen(
    { auth: {}, projectId: PROJECT as any, prompt: PROMPT },
    {
      ...defaultAgentGenerationDeps,
      loadCanvas: async () => ({ state, revision: 1 }),
      saveCanvas: async () => ({ id: "doc" as any, revision: 2, unchanged: false }),
      loadDesignState: async () => ({ tasteProfile: storedTaste, designTokens: storedTokens, tasteUpdatedAt: 1, tokensUpdatedAt: 1, updatedAt: 1 }),
      generateScreen: overrides.generateScreen!,
      engine: { perceiveReference: overrides.perceiveReference!, analyzeImages: overrides.analyzeImages!, extractTaste: overrides.extractTaste! },
    },
  );
  assert.equal(agentOutcome.status, 200);
  assert.deepEqual(
    agentCapture[0]!.referenceUrls!.slice(0, 4),
    [
      "https://cdn.example/inspiration-1.jpg",
      "https://cdn.example/inspiration-2.jpg",
      "https://cdn.example/inspiration-3.jpg",
      "https://cdn.example/capture-1.jpg",
    ],
    "agent pipeline feeds all 3 inspiration URLs first plus 1 current screen to generateScreen",
  );

  // 6. Single-screen prompt (generateV6DesignVariants): even when called directly with 6 captures followed by
  //    3 default-weight inspirations (9 total > maxReferenceUrls=8), all 3 inspiration images reach the LLM prompt.
  const savedOpenRouter = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "proof-router-key";
  const seenPromptImageUrls: string[] = [];
  const seenPromptImageLabels: string[] = [];
  let promptText = "";
  // Equal confidence and sparse analyses exercise blueprint ties and image numbering.
  const inputs = {
    prompt: PROMPT,
    tokens: storedTokens,
    siteName: "Small Press",
    tasteProfile: storedTaste,
    fidelityMode: "balanced" as const,
    referenceUrls: combinedItems.map((r) => r.imageUrl),
    references: combinedItems.map((r) => ({ id: r.id, weight: r.weight })),
    compositionData: [
      { referenceIndex: 0, weight: "default" as const, analysis: analysisFor("a.png") },
      { referenceIndex: 6, weight: "default" as const, analysis: analysisFor("b.png") },
    ],
    compositionContext: "Reference 1 (default): editorial",
  };
  function checkComposition() {
    assert.match(promptText, /Source: photograph/, "inspiration wins a blueprint confidence tie");
    assert.match(promptText, /Reference 1 \(default\): photograph/);
    assert.match(promptText, /Reference 4 \(default\): editorial/);
    assert.doesNotMatch(promptText, /Reference 1 \(default\): editorial/);
  }
  try {
    setRouterForTesting({
      chat: {
        completions: {
          create: async (params: any) => {
            const content = params.messages?.[0]?.content;
            if (Array.isArray(content) && seenPromptImageUrls.length === 0) {
              promptText = content.map((part: any) => part.text ?? "").join("\n");
              for (const part of content) {
                if (part?.type === "text" && typeof part.text === "string" && part.text.startsWith("Image ")) {
                  seenPromptImageLabels.push(part.text);
                }
                if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
                  seenPromptImageUrls.push(part.image_url.url);
                }
              }
            }
            const result = typeof content === "string" && content.includes("planning a multi-screen")
              ? { screens: ["settings", "billing"].map((id) => ({
                  id, name: id, screenRole: id, purpose: id, keyElements: ["title", "form", "save"],
                })) }
              : tree;
            return {
              model: params.model,
              choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: 10 },
            };
          },
        },
      },
    } as never);

    const directOut = await generateV6DesignVariants(inputs);
    assert.equal(directOut.ok, true, "direct generateV6DesignVariants succeeds");
    assert.deepEqual(
      seenPromptImageUrls,
      [
        "https://cdn.example/inspiration-1.jpg",
        "https://cdn.example/inspiration-2.jpg",
        "https://cdn.example/inspiration-3.jpg",
        "https://cdn.example/capture-1.jpg",
      ],
      "single-screen prompt sends all 3 inspiration images plus 1 current screen context to the model",
    );
    assert.ok(
      seenPromptImageLabels[3]?.includes("current screen"),
      `single-screen prompt labels captured page as current screen (got: ${seenPromptImageLabels[3]})`,
    );
    checkComposition();

    const expectedUrls = seenPromptImageUrls.splice(0);
    promptText = "";
    const response = await generateComponent(new NextRequest("http://localhost/api/canvas/generate-component", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...inputs, mode: "screens", useDesignNode: true }),
    }));
    assert.equal(response.status, 200, await response.text());
    assert.deepEqual(seenPromptImageUrls, expectedUrls, "screen-set route ranks before the URL cap");
    checkComposition();
  } finally {
    setRouterForTesting(null);
    if (savedOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedOpenRouter;
  }

  console.log("[proof] 5. 6 captured pages + 3 inspirations: engine perception, parseEngineInput, and single-screen prompt all receive all 3 inspirations first");
}

async function testRequestedVariants() {
  const savedKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "proof-router-key";
  const calls: string[] = [];
  let failPushed = false;
  let mobile = false;
  try {
    setRouterForTesting({ chat: { completions: {
      create: async (params: any) => {
        const content = params.messages[0].content;
        const id = typeof content !== "string" ? "base"
          : content.includes("transforming a DesignNode") ? "pushed"
          : content.includes("restructuring a DesignNode") ? "restructured" : "base";
        if (id !== "base") calls.push(id);
        const result = failPushed && id === "pushed" ? {}
          : mobile && id === "base" ? { ...tree, id, hidden: { mobile: true } } : { ...tree, id };
        return {
          model: params.model,
          choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        };
      },
    } } } as never);
    const generate = async (variantCount?: 1 | 2 | 3) => {
      calls.length = 0;
      const result = await generateV6DesignVariants({
        prompt: PROMPT, tokens: storedTokens, tasteProfile: storedTaste, variantCount,
        breakpoint: mobile ? "mobile" : "desktop",
      });
      assert.equal(result.ok, true);
      return result.variants.map((variant) => variant.pageTree.id);
    };
    for (const count of [1, 2, 3, undefined] as const) {
      const expected = ["base", "pushed", "restructured"].slice(0, count ?? 3);
      assert.deepEqual(await generate(count), expected);
      assert.deepEqual(calls, expected.slice(1), "only requested derivatives reach the model");
    }
    failPushed = true;
    assert.deepEqual(await generate(), ["base", "restructured"], "invalid variant leaves siblings intact");
    mobile = true;
    assert.deepEqual(await generate(1), ["base", "restructured"], "an empty mobile base keeps a fallback for verification");
  } finally {
    setRouterForTesting(null);
    if (savedKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedKey;
  }
}

async function testFirstUseTaste() {
  const { FakeConvex, installConvexAuthStub, seedOwner } = await import("./lib/fake-convex");
  installConvexAuthStub();
  const { saveProjectRepoBootstrap } = await import("../convex/githubRepos");
  const memory = await import("../convex/designMemory");
  const designState = await import("../convex/designState");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "first-use");
  db.as(userId);
  const bootstrap = () => db.run(saveProjectRepoBootstrap, {
    projectId,
    linkedRepo: { source: "github", fullName: "studio/proof" },
    analysis: {
      analyzerVersion: "1", ref: "main", framework: "next", tailwindVersion: "none",
      fonts: [], routes: [], components: [], extractedCssVars: {}, summary: {},
      designTokens: storedTokens, variableStore: {}, dtcg: "{}",
      tasteProfile: { ...storedTaste, summary: "Repo defaults" },
    },
  });
  await bootstrap();
  const state = createEmptyCanvas();
  const ref = { ...canvasWithReferences().items.find((i): i is ReferenceItem => i.kind === "reference")!,
    id: "inspiration", imageUrl: "https://cdn.example/a.png", weight: "default" as const };
  state.items = [ref];
  const load = () => db.run(designState.get, { projectId });
  const capture: GenerateV6DesignVariantsInput[] = [];
  const overrides = mockedOverrides(counters(), capture);
  let extractions = 0;
  let unavailable = true;
  const readBrief = async () => {
    const effective = await loadEffectiveAgentDesignState({
      projectId, auth: {}, loadSnapshot: () => db.run(memory.getSnapshot, { projectId }),
    });
    return buildAgentDesignBrief({
      tasteProfile: effective.effectiveTaste, designTokens: effective.effectiveTokens,
      referenceAnalysis: referenceTasteStatus(engineReferencesFromCanvas(state), effective.design),
    }).referenceAnalysis!;
  };
  const generate = async () => {
    const result = await executeAgentGenerateScreen(
      { auth: {}, projectId: projectId as any, prompt: PROMPT },
      {
        ...defaultAgentGenerationDeps,
        loadCanvas: async () => ({ state, revision: 1 }),
        saveCanvas: async () => ({ id: "doc" as any, revision: 2, unchanged: false }),
        loadDesignState: load,
        generateScreen: overrides.generateScreen!,
        engine: {
          perceiveReference: overrides.perceiveReference,
          analyzeImages: overrides.analyzeImages,
          extractTaste: async () => {
            extractions++;
            if (unavailable) return { ok: true, cached: false, fallback: true, profile: storedTaste };
            return { ok: true, cached: false, profile: { ...storedTaste, summary: "From inspiration" } };
          },
          saveDerivedTaste: async (data, cacheKey) => {
            await db.run(memory.saveTasteLayer, { projectId, kind: "derived", data, cacheKey, provenance: [] });
          },
        },
      },
    );
    assert.equal(result.status, 200);
    return capture.at(-1)!.tasteProfile;
  };
  assert.deepEqual(await readBrief(), {
    source: "repo-seed", status: "not-analyzed", activeCount: 1, analyzedCount: 0,
  });
  assert.equal(extractions, 0, "reading the MCP brief never starts extraction");
  assert.equal((await generate())?.summary, "Repo defaults", "unavailable extraction keeps the repo fallback");
  assert.equal(extractions, 1, "first agent generation extracts despite a freshly linked repo seed");
  assert.equal((await readBrief()).status, "not-analyzed", "a fallback is not a successful analysis");
  assert.equal((await load()).tasteCacheKey, null);
  // A project linked before the origin marker uses the original bootstrap provenance.
  await db.run(memory.saveTasteLayer, {
    projectId, kind: "derived", data: { ...storedTaste, summary: "Repo defaults" },
    provenance: [{ source: "measured", confidence: 0.85 }],
  });
  assert.equal((await readBrief()).source, "repo-seed");
  unavailable = false;
  await generate();
  assert.equal(extractions, 2, "retry after fallback");
  assert.deepEqual(await readBrief(), {
    source: "references", status: "current", activeCount: 1, analyzedCount: 1,
  });
  assert.equal((await load()).tasteProfile.summary, "From inspiration");
  await generate();
  assert.equal(extractions, 2, "unchanged inputs reuse the stored extraction");
  const userOverrides = { density: "dense" };
  await db.run(designState.save, { projectId, tasteProfile: { ...(await load()).tasteProfile, userOverrides } });
  assert.equal((await readBrief()).status, "current", "editing overrides keeps the cache identity");
  await bootstrap();
  assert.equal((await load()).tasteProfile.summary, "From inspiration", "re-sync keeps extracted taste");
  ref.imageUrl = "https://cdn.example/new-a.png";
  assert.equal((await readBrief()).status, "stale");
  assert.deepEqual((await generate())?.userOverrides, userOverrides);
  assert.equal(extractions, 3, "replacing pixels at the same id invalidates taste");
  ref.contentHash = "a".repeat(64);
  await generate();
  ref.imageUrl += "?renewed";
  assert.equal((await readBrief()).status, "current", "URL rotation preserves an unchanged content hash");
  ref.contentHash = "b".repeat(64);
  assert.equal((await readBrief()).status, "stale", "a new hash invalidates the same URL");
  await generate();
  assert.equal(extractions, 5);
  assert.deepEqual((await load()).tasteProfile.userOverrides, userOverrides);
  state.items = [{ ...ref, weight: "muted" }];
  assert.equal((await readBrief()).status, "no-references");
  await generate();
  assert.equal(extractions, 5, "no model call for muted images");
  state.items = Array.from({ length: 7 }, (_, i) => ({ ...ref, id: "image-" + i }));
  await generate();
  assert.deepEqual(await readBrief(), {
    source: "references", status: "partial", activeCount: 7, analyzedCount: 6,
  });
  await db.run(designState.save, { projectId, tasteProfile: { ...storedTaste, summary: "Designer choice" } });
  await bootstrap();
  assert.equal((await generate())?.summary, "Designer choice", "re-sync preserves designer-set taste");
  assert.equal(extractions, 6);
  assert.equal((await readBrief()).status, "unverified");
  console.log("[proof] first-use taste, fallback, content changes, preferences, coverage and re-sync passed");
}

async function testTasteRefresh() {
  const priorKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "proof-router-key";
  let succeed = false;
  let calls = 0;
  const seen: string[] = [];
  const ref = { id: "inspiration", url: "https://cdn.example/a.png", weight: "default" as const, contentHash: "a".repeat(64) };
  const refresh = () => refreshTaste(new NextRequest("http://localhost/api/taste/extract", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: "manual-refresh",
      canvasReferences: [
        { id: "ref-capture-1", url: "https://cdn.example/capture.png", weight: "default" },
        { id: "ignored", url: "https://cdn.example/ignored.png", roles: ["ignore"] },
        ref,
      ],
    }),
  }));
  try {
    setRouterForTesting({ chat: { completions: {
      create: async (params: any) => {
        if (params.messages[0]?.role === "system") {
          calls++;
          const parts = params.messages[1].content;
          for (const part of parts) if (part.type === "image_url") seen.push(part.image_url.url);
        }
        return {
          model: params.model,
          choices: [{ message: { content: JSON.stringify(succeed ? storedTaste : {}) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        };
      },
    } } } as never);
    assert.equal((await refresh()).status, 503, "failed refresh cannot overwrite the saved profile");
    succeed = true;
    seen.length = 0;
    const response = await refresh();
    assert.equal(response.status, 200);
    const profile = await response.json();
    assert.deepEqual(seen, [ref.url, "https://cdn.example/capture.png"]);
    const inputs = [ref, { id: "ref-capture-1", url: seen[1]!, weight: "default" as const }];
    assert.equal(referenceTasteStatus(inputs, { tasteProfile: profile }).status, "current");
    const previousCalls = calls;
    await refresh();
    assert.equal(calls, previousCalls, "identical manual refresh hits the extraction cache");
    ref.contentHash = "b".repeat(64);
    assert.equal(referenceTasteStatus(inputs, { tasteProfile: profile }).status, "stale");
    await refresh();
    assert.equal(calls, previousCalls + 1, "same URL with changed bytes misses the extraction cache");
  } finally {
    setRouterForTesting(null);
    if (priorKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = priorKey;
  }
}

async function main() {
  const editorRun = await testEditorAndAgentMatch();
  await testFirstUseTaste();
  await testTasteRefresh();
  await testResume();
  testRealProgress(editorRun);
  testBuildRunResultBudget();
  await testCaptureVsInspirationEngineAndSingleScreenPrompt();
  await testRequestedVariants();
  for (const file of ["app/api/engine/runs/route.ts", "app/api/engine/runs/[id]/route.ts", "scripts/benchmark-harness.ts"]) {
    assert.match(readFileSync(file, "utf8"), /engine/, `${file} is on the engine`);
  }
  console.log("engine-pipeline proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
