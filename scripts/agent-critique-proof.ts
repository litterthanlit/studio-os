/**
 * Proof gate — Unbiased server-side visual critique (`critique_design` + `POST /api/agent/critique-design`).
 *
 * Covers:
 *  1. `normalizeAuthorFamily` & `resolveIndependentCritiqueModel`:
 *     - Recognized author models use a different configured provider family
 *     - Unknown models and MCP host names produce deterministic checks only
 *  2. `mapRegionToDesignNodes`: maps normalized judge bboxes to concrete `sectionIds` + leaf `nodeIds`
 *  3. `computeCritiqueVerdict`: full `pass` / `revise` / `fail` matrix
 *  4. `executeAgentCritiqueDesign`: one resolved component/breakpoint tree, deterministic checks,
 *     applicable patchNode fixes, cross-family judge, degraded fallback, and budget ordering
 *  5. Separate daily critique cap (`agentDailyCritiqueCaps`, `consumeAgentDailyCritiqueCaps`, env override)
 *  6. MCP `critique_design` tool: explicit `authorModel` and `includeImage: true` native PNG
 *  7. Security & rate-limit wiring check on `app/api/agent/critique-design/route.ts`
 *
 * Run: npm run proof:agent-critique
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  computeCritiqueVerdict,
  executeAgentCritiqueDesign,
  mapRegionToDesignNodes,
  normalizeAuthorFamily,
  resolveCritiqueViewport,
  resolveIndependentCritiqueModel,
} from "../lib/agent/agent-critique";
import {
  agentDailyCritiqueCaps,
  consumeAgentDailyCritiqueCaps,
} from "../lib/agent/agent-rate-limit";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { findDesignNodeById, type ComponentMaster, type DesignNode } from "../lib/canvas/design-node";
import type { ArtboardItem, ReferenceItem } from "../lib/canvas/unified-canvas-state";
import type { consumeServerRouteLimit } from "../lib/convex/server";
import type { RenderResult } from "../lib/render/types";
import { buildRenderDocument } from "../lib/render/render";
import type { TasteCheckResult } from "../lib/taste-check/types";
import type { TasteProfile } from "../types/taste-profile";

const ROOT = process.cwd();

function sampleTree(): DesignNode {
  return {
    id: "root",
    type: "frame",
    name: "Page",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      background: "#ffffff",
    },
    children: [
      {
        id: "sec-hero",
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", padding: { top: 80, right: 64, bottom: 80, left: 64 }, gap: 24 },
        children: [
          {
            id: "hero-title",
            type: "text",
            name: "Headline",
            content: { text: "Design at full speed" },
            style: { fontSize: 56, fontWeight: 700, foreground: "#111111" },
          },
          {
            id: "hero-sub",
            type: "text",
            name: "Subhead",
            content: { text: "Low contrast subtitle" },
            style: { fontSize: 16, foreground: "#dddddd" },
          },
        ],
      },
      {
        id: "sec-features",
        type: "frame",
        name: "Features",
        style: { display: "flex", flexDirection: "row", padding: { top: 64, right: 64, bottom: 64, left: 64 }, gap: 24 },
        children: [
          {
            id: "feat-card-1",
            type: "text",
            name: "Feature 1",
            content: { text: "Fast canvas" },
            style: { fontSize: 18, foreground: "#111111" },
          },
        ],
      },
    ],
  };
}

function sampleRender(pngDataUrl: string): RenderResult {
  const mkNode = (
    id: string,
    type: DesignNode["type"],
    box: { x: number; y: number; width: number; height: number },
    color: string,
    backgroundColor: string,
    fontSize: number,
    fontWeight: number,
    textLength: number,
  ) => ({
    id,
    type,
    box,
    overflowX: 0,
    overflowY: 0,
    color,
    backgroundColor,
    overImage: false,
    fontSize,
    fontWeight,
    textLength,
  });

  return {
    cacheKey: "proof:1440x900@1",
    treeHash: "proof-hash",
    png: pngDataUrl,
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    document: { width: 1440, height: 1000 },
    nodes: {
      root: mkNode("root", "frame", { x: 0, y: 0, width: 1440, height: 1000 }, "rgba(17, 17, 17, 1)", "rgba(255, 255, 255, 1)", 16, 400, 0),
      "sec-hero": mkNode("sec-hero", "frame", { x: 0, y: 0, width: 1440, height: 500 }, "rgba(17, 17, 17, 1)", "rgba(255, 255, 255, 1)", 16, 400, 0),
      "hero-title": mkNode("hero-title", "text", { x: 64, y: 80, width: 800, height: 80 }, "rgba(17, 17, 17, 1)", "rgba(255, 255, 255, 1)", 56, 700, 20),
      "hero-sub": mkNode("hero-sub", "text", { x: 64, y: 184, width: 600, height: 40 }, "rgba(221, 221, 221, 1)", "rgba(255, 255, 255, 1)", 16, 400, 21),
      "sec-features": mkNode("sec-features", "frame", { x: 0, y: 500, width: 1440, height: 500 }, "rgba(17, 17, 17, 1)", "rgba(255, 255, 255, 1)", 16, 400, 0),
      "feat-card-1": mkNode("feat-card-1", "text", { x: 64, y: 564, width: 400, height: 40 }, "rgba(17, 17, 17, 1)", "rgba(255, 255, 255, 1)", 18, 400, 11),
    },
    fonts: [{ family: "Inter", loaded: true }],
    ms: 120,
  };
}

function testCrossFamilyModelSelection() {
  assert.equal(normalizeAuthorFamily("anthropic/claude-sonnet-4-6"), "anthropic");
  assert.equal(normalizeAuthorFamily("claude-sonnet-4-6"), "anthropic");
  assert.equal(normalizeAuthorFamily("openai/gpt-5"), "openai");
  assert.equal(normalizeAuthorFamily("gpt-5-codex"), "openai");
  assert.equal(normalizeAuthorFamily("google/gemini-2.5-pro"), "google");
  assert.equal(normalizeAuthorFamily("gemini-2.5-pro"), "google");
  for (const input of [null, "", "cursor", "claude-code", "codex-cli", "antigravity", "cursor/auto", "custom/provider", "openai/"]) {
    assert.equal(normalizeAuthorFamily(input), null, `${input} does not identify an author family`);
    assert.deepEqual(resolveIndependentCritiqueModel(input, { hasKey: () => true }), {
      available: false,
      reason: "author-model-unknown",
      authorFamily: "unknown",
    });
  }

  const bothKeys = (m: string) => m.startsWith("openai/") || m.startsWith("anthropic/");
  const onlyOpenAi = (m: string) => m.startsWith("openai/");

  // Anthropic author → OpenAI judge
  const r1 = resolveIndependentCritiqueModel("claude-sonnet-4-6", { hasKey: bothKeys });
  assert.equal(r1.available, true);
  if (!r1.available) throw new Error("unreachable");
  assert.equal(r1.authorFamily, "anthropic");
  assert.equal(r1.judgeFamily, "openai");

  // OpenAI author → Anthropic judge
  const r2 = resolveIndependentCritiqueModel("openai", { hasKey: bothKeys });
  assert.equal(r2.available, true);
  if (!r2.available) throw new Error("unreachable");
  assert.equal(r2.authorFamily, "openai");
  assert.equal(r2.judgeFamily, "anthropic");

  // Gemini author → OpenAI judge
  const r3 = resolveIndependentCritiqueModel("gemini-2.5-pro", { hasKey: bothKeys });
  assert.equal(r3.available, true);
  if (!r3.available) throw new Error("unreachable");
  assert.equal(r3.authorFamily, "google");
  assert.equal(r3.judgeFamily, "openai");

  // OpenAI author when ONLY OpenAI key exists → MUST NOT self-judge!
  const r4 = resolveIndependentCritiqueModel("openai/gpt-5", { hasKey: onlyOpenAi });
  assert.equal(r4.available, false);
  if (r4.available) throw new Error("unreachable");
  assert.equal(r4.reason, "no-cross-family-model-configured");
  assert.equal(r4.authorFamily, "openai");

  const configuredRoutes = (route: string) => route === "pairwiseJudge" ? "gpt-5" : "unknown/vision";
  const r5 = resolveIndependentCritiqueModel("openai", { hasKey: () => true, routeModel: configuredRoutes });
  assert.ok(r5.available);
  assert.equal(r5.judgeFamily, "google", "bare same-family models and unknown families are skipped");

  console.log("  ✓ cross-family judge selection enforces strict model-family independence");
}

function testRegionToNodeMapping() {
  const tree = sampleTree();
  const render = sampleRender("data:image/png;base64,AAAA");

  // Bbox over hero headline + subhead (y: 60..240 of 1000)
  const heroMapped = mapRegionToDesignNodes(tree, render, [0.03, 0.06, 0.6, 0.18]);
  assert.deepEqual(heroMapped.sectionIds, ["sec-hero"]);
  assert.ok(heroMapped.nodeIds.includes("hero-title"));
  assert.ok(heroMapped.nodeIds.includes("hero-sub"));
  assert.ok(!heroMapped.nodeIds.includes("feat-card-1"));

  // Bbox over features section (y: 540..640 of 1000)
  const featMapped = mapRegionToDesignNodes(tree, render, [0.02, 0.54, 0.4, 0.1]);
  assert.deepEqual(featMapped.sectionIds, ["sec-features"]);
  assert.deepEqual(featMapped.nodeIds, ["feat-card-1"]);

  console.log("  ✓ mapRegionToDesignNodes maps judge bboxes to exact sectionIds and leaf nodeIds");
}

function testVerdictMatrix() {
  assert.equal(
    computeCritiqueVerdict({
      checkErrorCount: 0,
      checkWarningCount: 0,
      tasteVerdict: "on-taste",
      visualScores: { intent: 8, craft: 8, hierarchy: 7, originality: 7 },
      visualRegionIssueCount: 0,
    }),
    "pass",
  );

  assert.equal(
    computeCritiqueVerdict({
      checkErrorCount: 0,
      checkWarningCount: 0,
      tasteVerdict: "on-taste",
      visualScores: { intent: 8, craft: 6, hierarchy: 8, originality: 7 },
      visualRegionIssueCount: 1,
    }),
    "revise",
  );

  assert.equal(
    computeCritiqueVerdict({
      checkErrorCount: 0,
      checkWarningCount: 0,
      tasteVerdict: "off-taste",
      visualScores: { intent: 8, craft: 8, hierarchy: 8, originality: 8 },
    }),
    "fail",
  );

  assert.equal(
    computeCritiqueVerdict({
      checkErrorCount: 0,
      checkWarningCount: 0,
      tasteVerdict: "on-taste",
      visualScores: { intent: 4, craft: 8, hierarchy: 8, originality: 8 },
    }),
    "fail",
  );

  assert.equal(
    computeCritiqueVerdict({
      checkErrorCount: 1,
      checkWarningCount: 0,
      tasteVerdict: "on-taste",
      visualScores: { intent: 9, craft: 9, hierarchy: 9, originality: 9 },
    }),
    "fail",
  );

  console.log("  ✓ computeCritiqueVerdict pass/revise/fail matrix verified");
}

function sampleTasteCheck(): TasteCheckResult {
  return {
    resultVersion: 1,
    verdict: "on-taste",
    readings: [
      { id: "palette", state: "match", reading: "Matches palette" },
      { id: "typography", state: "match", reading: "Inter" },
      { id: "spacing", state: "match", reading: "64-80px" },
      { id: "shape", state: "match", reading: "0-8px" },
    ],
    issues: [],
    moreIssues: 0,
    structure: [],
    responsive: [],
    notChecked: [],
    targets: {
      palette: ["#ffffff", "#111111"],
      headingFont: "Inter",
      bodyFont: "Inter",
      sectionPadding: { min: 48, max: 96 },
      radius: { min: 0, max: 12 },
      noShadow: false,
    },
    widths: [1440],
  };
}

async function testExecuteCritiqueEndToEnd() {
  const pngBuf = await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 245, g: 245, b: 245 } },
  })
    .png()
    .toBuffer();
  const pngDataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

  const refItem: ReferenceItem = {
    id: "ref-1",
    kind: "reference",
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    zIndex: 0,
    locked: false,
    weight: "primary",
    title: "Reference Alpha",
    imageUrl: pngDataUrl,
    roles: ["layout"],
    annotation: "Crisp contrast",
  };

  let receivedGeneratorModel = "";
  let receivedJudgeModel = "";
  let receivedRefUrls: string[] = [];
  const order: string[] = [];
  const mockTaste = sampleTasteCheck();

  const result = await executeAgentCritiqueDesign(
    {
      itemId: "art-1",
      tree: sampleTree(),
      width: 1440,
      breakpoint: "desktop",
      prompt: "Landing hero",
      briefText: "HARD: crisp hierarchy",
      tasteProfile: { summary: "Minimal" } as TasteProfile,
      canvasItems: [refItem],
      authorModel: "openai/gpt-5",
      includeImage: true,
    },
    {
      render: async () => {
        order.push("render");
        return sampleRender(pngDataUrl);
      },
      runTasteCheck: async () => {
        order.push("taste");
        return mockTaste;
      },
      hasKey: (m) => m.startsWith("anthropic/") || m.startsWith("openai/"),
      fetchImage: async (url) => {
        order.push("fetch");
        const base64 = url.slice(url.indexOf(",") + 1);
        return { body: Buffer.from(base64, "base64"), contentType: "image/png" };
      },
      consumeJudgeBudget: async () => {
        order.push("budget");
        return { allowed: true };
      },
      runJudge: async (_candidate, ctx, options) => {
        order.push("judge");
        receivedGeneratorModel = ctx.generatorModel;
        receivedJudgeModel = options?.model ?? "";
        receivedRefUrls = (ctx.references ?? []).map((r) => r.url);
        return {
          scores: { intent: 8, craft: 6, hierarchy: 7, originality: 8 },
          rationale: "Subhead contrast is weak against the light hero.",
          regionIssues: [
            {
              candidateId: "art-1",
              bbox: [0.03, 0.16, 0.5, 0.08],
              issue: "Subhead is too faint and needs higher contrast.",
            },
          ],
          judgeModel: options?.model ?? "anthropic/claude-sonnet-4-6",
        };
      },
    },
  );

  // OpenAI/Codex author got an Anthropic judge
  assert.equal(receivedGeneratorModel, "openai/author");
  assert.equal(receivedJudgeModel, "anthropic/claude-sonnet-4-6");
  assert.equal(receivedRefUrls.length, 1);
  assert.ok(receivedRefUrls[0]!.startsWith("data:image/jpeg;base64,"), "judge receives data-URL references");
  assert.deepEqual(order, ["render", "taste", "budget", "fetch", "judge"], "quota is checked before fetching/encoding references or calling the judge");

  assert.equal(result.visualJudge.available, true);
  if (!result.visualJudge.available) throw new Error("unreachable");
  assert.equal(result.visualJudge.independent, true);
  assert.equal(result.visualJudge.judgeFamily, "anthropic");
  assert.equal(result.visualJudge.authorFamily, "openai");
  assert.deepEqual(result.visualJudge.regionIssues[0]!.sectionIds, ["sec-hero"]);
  assert.ok(result.visualJudge.regionIssues[0]!.nodeIds.includes("hero-sub"));
  assert.ok(result.renderedPngDataUrl?.startsWith("data:image/png;base64,"));

  // Deterministic contrast check flagged hero-sub with a patchNode fix
  const contrastIssue = result.checks.issues.find((i) => i.check === "contrast" && i.nodeId === "hero-sub");
  assert.ok(contrastIssue, "deterministic contrast check caught faint hero-sub");
  assert.equal(contrastIssue.patchNode?.itemId, "art-1");
  assert.equal(contrastIssue.patchNode?.nodeId, "hero-sub");
  assert.ok(contrastIssue.patchNode?.style?.foreground, "contrast fix carries patchNode.style.foreground");

  // Degraded mode when no cross-family key is available (must not fetch/encode references)
  const degraded = await executeAgentCritiqueDesign(
    {
      itemId: "art-1",
      tree: sampleTree(),
      width: 1440,
      breakpoint: "desktop",
      prompt: "Landing hero",
      canvasItems: [refItem],
      authorModel: "openai/gpt-5",
    },
    {
      render: async () => sampleRender(pngDataUrl),
      hasKey: (m) => m.startsWith("openai/"),
      fetchImage: () => {
        throw new Error("Should not fetch references when no cross-family key is configured");
      },
    },
  );
  assert.equal(degraded.visualJudge.available, false);
  assert.equal(degraded.visualJudge.independent, false);
  assert.equal(degraded.referenceCountUsed, 0);
  assert.ok(degraded.checks.issues.length > 0, "deterministic checks still run in degraded mode");

  const args = { itemId: "art-1", tree: sampleTree(), width: 1440, breakpoint: "desktop", prompt: "Landing hero" } as const;
  const neverCalled = () => { throw new Error("Unexpected judge or quota call"); };
  for (const authorModel of [undefined, "cursor"]) {
    const unknown = await executeAgentCritiqueDesign({ ...args, canvasItems: [refItem], authorModel }, {
      render: async () => sampleRender(pngDataUrl),
      hasKey: () => true,
      consumeJudgeBudget: neverCalled,
      runJudge: neverCalled,
      fetchImage: neverCalled,
    });
    assert.deepEqual(unknown.visualJudge, { available: false, independent: false, reason: "author-model-unknown", authorFamily: "unknown" });
    assert.ok(unknown.checks.issues.length > 0, "unknown authors still get deterministic issues");
    assert.ok(unknown.warnings.some((warning) => warning.includes("authorModel")), "unknown authors get guidance");
    assert.equal(unknown.referenceCountUsed, 0);
  }

  await assert.rejects(executeAgentCritiqueDesign({ ...args, canvasItems: [], authorModel: "openai" }, {
    render: async () => { throw new Error("Render unavailable"); },
    hasKey: () => true,
    consumeJudgeBudget: neverCalled,
    runJudge: neverCalled,
  }), /Render unavailable/, "failed rendering does not spend quota");

  const denied = await executeAgentCritiqueDesign({ ...args, canvasItems: [refItem], authorModel: "openai" }, {
    render: async () => sampleRender(pngDataUrl),
    hasKey: () => true,
    consumeJudgeBudget: async () => ({ allowed: false, reason: "daily quota exhausted" }),
    fetchImage: neverCalled,
    runJudge: neverCalled,
  });
  assert.deepEqual(denied.visualJudge, { available: false, independent: false, reason: "daily quota exhausted", authorFamily: "openai" });
  assert.equal(denied.referenceCountUsed, 0, "over-budget critique skips reference prep completely");

  await assert.rejects(
    executeAgentCritiqueDesign({ ...args, canvasItems: [refItem], authorModel: "openai" }, {
      render: async () => sampleRender(pngDataUrl),
      hasKey: () => true,
      consumeJudgeBudget: async () => {
        throw new Error("daily limit 429");
      },
      fetchImage: neverCalled,
      runJudge: neverCalled,
    }),
    /daily limit 429/,
    "throwing budget denial propagates without fetching/encoding references",
  );

  console.log("  ✓ critique checks eligibility & judge budget before fetching references and skips judging unknown/over-budget authors");
}

async function testCritiqueTreeAndViewport() {
  const tree = sampleTree();
  const hero = tree.children![0]!;
  hero.responsiveOverrides = { mobile: { padding: { top: 13 } } };
  const master: ComponentMaster = {
    id: "master",
    name: "Content card",
    category: "card",
    source: "user",
    version: 1,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    tree: {
      id: "card",
      name: "Card",
      type: "frame",
      style: {},
      children: [{
        id: "label",
        name: "Label",
        type: "text",
        content: { text: "Master copy" },
        style: { padding: { top: 7 }, fontSize: 24 },
        responsiveOverrides: { mobile: { fontSize: 16 } },
      }],
    },
  };
  const instance: DesignNode = {
    id: "instance",
    name: "Card instance",
    type: "frame",
    style: {},
    componentRef: { masterId: master.id, masterVersion: 1, overrides: { label: { content: { text: "Instance copy" } } } },
  };
  hero.children!.push(instance);

  const item: ArtboardItem = {
    id: "art-1", kind: "artboard", siteId: "site-1", name: "Page", breakpoint: "desktop", x: 0, y: 0,
    width: 1440, height: 900, zIndex: 0, locked: false, pageTree: tree,
  };
  assert.deepEqual(resolveCritiqueViewport(item, undefined, "mobile"), { width: 390, breakpoint: "mobile" });
  assert.deepEqual(resolveCritiqueViewport({ ...item, breakpoint: "mobile", width: 375 }, undefined, "mobile"), { width: 375, breakpoint: "mobile" });
  assert.deepEqual(resolveCritiqueViewport(item, 430, "desktop"), { width: 430, breakpoint: "mobile" });
  assert.deepEqual(resolveCritiqueViewport(item, 767, "desktop"), { width: 767, breakpoint: "mobile" });
  assert.deepEqual(resolveCritiqueViewport(item, 768, "desktop"), { width: 768, breakpoint: "desktop" });
  assert.deepEqual(resolveCritiqueViewport(item, 900, "mobile"), { width: 900, breakpoint: "desktop" });
  assert.deepEqual(resolveCritiqueViewport({ ...item, breakpoint: "mobile" }, 900, "desktop"), { width: 900, breakpoint: "mobile" });
  const viewport = resolveCritiqueViewport(item, 390, "desktop");
  assert.deepEqual(viewport, { width: 390, breakpoint: "mobile" });

  const componentLabel = "instance::label";
  let renderedTree: DesignNode | undefined;
  const result = await executeAgentCritiqueDesign({
    itemId: item.id, tree, ...viewport,
    prompt: "Review component at mobile width", canvasItems: [item], components: [master],
    authorModel: "google", tasteProfile: { summary: "Minimal" } as TasteProfile,
  }, {
    render: async (materialized, { width }) => {
      renderedTree = materialized;
      assert.equal(width, 390, "render keeps the explicit 390px viewport");
      assert.equal(findDesignNodeById(materialized, "sec-hero")?.style.padding?.top, 13);
      assert.equal(findDesignNodeById(materialized, componentLabel)?.style.fontSize, 16, "instance uses mobile styles from its master");
      const html = buildRenderDocument(materialized);
      assert.match(html, /Instance copy/, "render includes live component content overrides");
      assert.match(html, /padding-top: 13px/, "the mobile padding reaches the markup at 390px");
      assert.doesNotMatch(html, /@media \(max-width:/, "responsive CSS cannot reapply another breakpoint");
      const render = sampleRender("data:image/png;base64,AAAA");
      render.nodes[componentLabel] = { ...render.nodes["hero-sub"]!, id: componentLabel };
      return render;
    },
    runTasteCheck: async ({ source }) => {
      assert.equal(source.kind, "artboard");
      assert.strictEqual(source.tree, renderedTree, "taste evaluates the same materialized tree");
      assert.equal(source.width, 390);
      return { ...sampleTasteCheck(), widths: [390] };
    },
    hasKey: (model) => model.startsWith("openai/"),
    runJudge: async () => ({
      judgeModel: "openai/gpt-5", scores: { intent: 8, craft: 8, hierarchy: 8, originality: 8 }, rationale: "Good",
      regionIssues: [{ candidateId: item.id, bbox: [0.03, 0.16, 0.5, 0.08], issue: "Label" }],
    }),
  });

  const mobileSpacing = result.checks.issues.find((issue) => issue.id === "spacing:sec-hero");
  assert.match(mobileSpacing?.message ?? "", /13px/, "spacing scan inspects mobile padding");
  assert.equal(mobileSpacing?.patchNode?.breakpoint, "mobile", "mobile critique patchNode targets breakpoint: mobile");
  const componentSpacing = result.checks.issues.find((issue) => issue.id === `spacing:${componentLabel}`);
  assert.ok(componentSpacing, "deterministic scan includes component descendants");
  assert.equal(componentSpacing.patchNode, undefined, "patch_node cannot update a materialized component child");
  assert.ok(result.visualJudge.available && result.visualJudge.regionIssues[0]?.nodeIds.includes(componentLabel), "judge regions include component descendants");
  assert.deepEqual(result.tasteCheck?.widths, [390], "taste check completed on the mobile viewport");
  assert.equal(hero.style.padding?.top, 80, "materializing critique does not mutate the saved tree");

  await executeAgentCritiqueDesign({
    itemId: item.id, tree, width: 375, breakpoint: "desktop", prompt: "Desktop style", canvasItems: [item],
  }, {
    render: async (materialized) => {
      const html = buildRenderDocument(materialized);
      assert.match(html, /padding-top: 80px/, "the desktop style stays active even at a narrow width");
      assert.doesNotMatch(html, /padding-top: 13px/);
      return sampleRender("data:image/png;base64,AAAA");
    },
  });
  console.log("  ✓ component content, viewport styles, checks, taste, and visual issue mapping agree");
}

async function testSeparateDailyCritiqueCaps() {
  type Limiter = typeof consumeServerRouteLimit;
  const calls: Array<Parameters<Limiter>[0]> = [];
  const fakeLimiter: Limiter = async (input) => {
    calls.push(input);
    return { configured: true, allowed: true, retryAfterMs: 0, remaining: 99 };
  };

  const allowed = await consumeAgentDailyCritiqueCaps("user:u1", fakeLimiter);
  assert.deepEqual(allowed, { allowed: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.namespace, "agent-critique-day");
  assert.equal(calls[1]!.namespace, "agent-critique-day-global");

  const prev = process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES;
  try {
    process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES = "42";
    assert.equal(agentDailyCritiqueCaps().perUser, 42);
    process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES = "bad";
    assert.equal(agentDailyCritiqueCaps().perUser, 100);
  } finally {
    if (prev === undefined) delete process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES;
    else process.env.STUDIO_OS_AGENT_DAILY_CRITIQUES = prev;
  }

  console.log("  ✓ separate daily critique caps (STUDIO_OS_AGENT_DAILY_CRITIQUES) verified");
}

async function testCritiqueMcpToolAuthorModel() {
  type ToolHandler = (
    args: Record<string, unknown>,
    extra: Record<string, unknown>,
  ) => Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }>;

  const handlers = new Map<string, ToolHandler>();
  const fakeServer = {
    server: {
      getClientVersion: () => ({ name: "codex-cli", version: "1.0.0" }),
    },
    registerTool(name: string, _config: unknown, handler: ToolHandler) {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;

  registerStudioOsMcpTools(
    fakeServer,
    () => ({
      apiBase: "https://studio-os.test",
      headers: { Authorization: "Bearer test-token" },
      defaultProjectId: "proj-1",
    }),
    { profile: "full" },
  );

  const handler = handlers.get("critique_design");
  assert.ok(handler, "critique_design MCP tool registered");

  const postedBodies: Array<Record<string, unknown>> = [];
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      postedBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(
        JSON.stringify({
          projectId: "proj-1",
          artboardId: "art-1",
          verdict: "pass",
          imageBase64: "iVBORw0KGgo=",
          mimeType: "image/png",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    // An MCP host is not the author model.
    const r1 = await handler({ artboardId: "art-1" }, {});
    assert.equal(r1.isError, undefined);
    assert.ok(!Object.hasOwn(postedBodies[0]!, "authorModel"));
    assert.equal(r1.content.length, 1);
    assert.equal(r1.content[0]!.type, "text");

    // Explicit authorModel is forwarded, and includeImage returns a native PNG block.
    const r2 = await handler({ artboardId: "art-1", authorModel: "gemini", includeImage: true }, {});
    assert.equal(postedBodies[1]!.authorModel, "gemini");
    assert.equal(r2.content.length, 2);
    assert.equal(r2.content[0]!.type, "image");
    assert.equal(r2.content[0]!.mimeType, "image/png");
    assert.equal(r2.content[1]!.type, "text");
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("  ✓ critique_design MCP tool forwards explicit authorModel and optional image");
}

function testRouteSecurityWiring() {
  const src = readFileSync(path.join(ROOT, "app/api/agent/critique-design/route.ts"), "utf8");
  const authAt = src.search(/authorizeAgentRequest\(req\)/);
  const guardAt = src.search(/readGuardedJson[<(]/);
  assert.ok(authAt >= 0 && guardAt > authAt, "authenticates before rate-limit guard");
  assert.match(src, /subjectKey:\s*agentRateLimitSubject\(/, "rate-limits by user subject");
  assert.match(src, /consumeJudgeBudget:\s*async\s*\(\)\s*=>\s*{\s*if \(dailySubject\) {\s*const daily = await consumeAgentDailyCritiqueCaps\(/, "uses the engine's deferred judge-budget seam");
  assert.match(src, /if \(error instanceof DailyCritiqueLimitError\)[\s\S]*?status: 429, headers: { "Retry-After": String\(error.retryAfterSeconds\)/, "cap denials retain the 429 response and retry header");
  assert.match(src, /STUDIO_OS_DISABLE_SCREENSHOT/, "honors STUDIO_OS_DISABLE_SCREENSHOT");
  assert.match(src, /finally\s*\{\s*inFlight\.delete\(slot\);/, "in-flight lock is always released in finally");
  console.log("  ✓ /api/agent/critique-design security & rate-limit wiring verified");
}

async function main() {
  console.log("Running agent-critique proof...");
  testCrossFamilyModelSelection();
  testRegionToNodeMapping();
  testVerdictMatrix();
  await testExecuteCritiqueEndToEnd();
  await testCritiqueTreeAndViewport();
  await testSeparateDailyCritiqueCaps();
  await testCritiqueMcpToolAuthorModel();
  testRouteSecurityWiring();
  console.log("agent-critique proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
