/**
 * Proof gate — Unbiased server-side visual critique (`critique_design` + `POST /api/agent/critique-design`).
 *
 * Covers:
 *  1. `normalizeAuthorFamily` & `resolveIndependentCritiqueModel`:
 *     - Anthropic/Claude author → OpenAI judge
 *     - OpenAI/Codex author → Anthropic judge
 *     - Gemini/Antigravity author → OpenAI judge
 *     - No cross-family key configured → degrades cleanly (`available: false`, NEVER same-family)
 *  2. `mapRegionToDesignNodes`: maps normalized judge bboxes to concrete `sectionIds` + leaf `nodeIds`
 *  3. `computeCritiqueVerdict`: full `pass` / `revise` / `fail` matrix
 *  4. `executeAgentCritiqueDesign`: end-to-end orchestration with deterministic `runChecks`, `patchNode` output,
 *     data-URL reference forwarding, cross-family judge, degraded fallback, and budget denial
 *  5. Separate daily critique cap (`agentDailyCritiqueCaps`, `consumeAgentDailyCritiqueCaps`, env override)
 *  6. MCP `critique_design` tool: explicit `authorModel`, `clientInfo.name` fallback, `includeImage: true` native PNG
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
  resolveIndependentCritiqueModel,
} from "../lib/agent/agent-critique";
import {
  agentDailyCritiqueCaps,
  consumeAgentDailyCritiqueCaps,
} from "../lib/agent/agent-rate-limit";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import type { DesignNode } from "../lib/canvas/design-node";
import type { ReferenceItem } from "../lib/canvas/unified-canvas-state";
import type { consumeServerRouteLimit } from "../lib/convex/server";
import type { RenderResult } from "../lib/render/types";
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
  assert.equal(normalizeAuthorFamily("claude-code"), "anthropic");
  assert.equal(normalizeAuthorFamily("openai/gpt-5"), "openai");
  assert.equal(normalizeAuthorFamily("codex-cli"), "openai");
  assert.equal(normalizeAuthorFamily("google/gemini-2.5-pro"), "google");
  assert.equal(normalizeAuthorFamily("antigravity"), "google");
  assert.equal(normalizeAuthorFamily(null), "anthropic");

  const bothKeys = (m: string) => m.startsWith("openai/") || m.startsWith("anthropic/");
  const onlyOpenAi = (m: string) => m.startsWith("openai/");

  // Anthropic author → OpenAI judge
  const r1 = resolveIndependentCritiqueModel("claude-code", { hasKey: bothKeys });
  assert.equal(r1.available, true);
  if (!r1.available) throw new Error("unreachable");
  assert.equal(r1.authorFamily, "anthropic");
  assert.equal(r1.judgeFamily, "openai");

  // OpenAI / Codex author → Anthropic judge
  const r2 = resolveIndependentCritiqueModel("codex", { hasKey: bothKeys });
  assert.equal(r2.available, true);
  if (!r2.available) throw new Error("unreachable");
  assert.equal(r2.authorFamily, "openai");
  assert.equal(r2.judgeFamily, "anthropic");

  // Gemini / Antigravity author → OpenAI judge
  const r3 = resolveIndependentCritiqueModel("gemini-cli", { hasKey: bothKeys });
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

  const mockTaste: TasteCheckResult = {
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
      authorModel: "codex-cli",
      includeImage: true,
    },
    {
      render: async () => sampleRender(pngDataUrl),
      runTasteCheck: async () => mockTaste,
      hasKey: (m) => m.startsWith("anthropic/") || m.startsWith("openai/"),
      runJudge: async (_candidate, ctx, options) => {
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

  // Degraded mode when no cross-family key is available
  const degraded = await executeAgentCritiqueDesign(
    {
      itemId: "art-1",
      tree: sampleTree(),
      width: 1440,
      breakpoint: "desktop",
      prompt: "Landing hero",
      canvasItems: [],
      authorModel: "openai/gpt-5",
    },
    {
      render: async () => sampleRender(pngDataUrl),
      hasKey: (m) => m.startsWith("openai/"),
    },
  );
  assert.equal(degraded.visualJudge.available, false);
  assert.equal(degraded.visualJudge.independent, false);
  assert.ok(degraded.checks.issues.length > 0, "deterministic checks still run in degraded mode");

  console.log("  ✓ executeAgentCritiqueDesign end-to-end, patchNode fixes, and degraded fallback verified");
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

async function testCritiqueMcpToolAndClientInfoFallback() {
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

  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.test",
    headers: { Authorization: "Bearer test-token" },
    defaultProjectId: "proj-1",
  }));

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

    // 1. Omitted authorModel falls back to MCP clientInfo.name ("codex-cli")
    const r1 = await handler({ artboardId: "art-1" }, {});
    assert.equal(r1.isError, undefined);
    assert.equal(postedBodies[0]!.authorModel, "codex-cli");
    assert.equal(r1.content.length, 1);
    assert.equal(r1.content[0]!.type, "text");

    // 2. Explicit authorModel overrides clientInfo.name; includeImage returns native PNG block
    const r2 = await handler({ artboardId: "art-1", authorModel: "gemini", includeImage: true }, {});
    assert.equal(postedBodies[1]!.authorModel, "gemini");
    assert.equal(r2.content.length, 2);
    assert.equal(r2.content[0]!.type, "image");
    assert.equal(r2.content[0]!.mimeType, "image/png");
    assert.equal(r2.content[1]!.type, "text");
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("  ✓ critique_design MCP tool forwards authorModel / clientInfo.name and optional image");
}

function testRouteSecurityWiring() {
  const src = readFileSync(path.join(ROOT, "app/api/agent/critique-design/route.ts"), "utf8");
  const authAt = src.search(/authorizeAgentRequest\(req\)/);
  const guardAt = src.search(/readGuardedJson[<(]/);
  assert.ok(authAt >= 0 && guardAt > authAt, "authenticates before rate-limit guard");
  assert.match(src, /subjectKey:\s*agentRateLimitSubject\(/, "rate-limits by user subject");
  assert.match(src, /consumeAgentDailyCritiqueCaps\(/, "uses separate daily critique cap");
  assert.match(src, /STUDIO_OS_DISABLE_SCREENSHOT/, "honors STUDIO_OS_DISABLE_SCREENSHOT");
  console.log("  ✓ /api/agent/critique-design security & rate-limit wiring verified");
}

async function main() {
  console.log("Running agent-critique proof...");
  testCrossFamilyModelSelection();
  testRegionToNodeMapping();
  testVerdictMatrix();
  await testExecuteCritiqueEndToEnd();
  await testSeparateDailyCritiqueCaps();
  await testCritiqueMcpToolAndClientInfoFallback();
  testRouteSecurityWiring();
  console.log("agent-critique proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
