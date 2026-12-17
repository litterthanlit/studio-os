import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import {
  handleStudioOsMcpHttpRequest,
  normalizeMcpAcceptHeader,
} from "../lib/agent/mcp-http-server";
import { STUDIO_OS_MCP_INSTRUCTIONS } from "../lib/agent/mcp-tool-registry";
import { applyCanvasDocumentWrite } from "../lib/canvas/canvas-document";
import type { DesignNode } from "../lib/canvas/design-node";
import {
  sanitizeTreeStyles,
  validateAndNormalizeDesignSectionTree,
  validateAndNormalizeDesignTree,
} from "../lib/canvas/design-tree-validator";
import { createEmptyCanvas, type FrameItem } from "../lib/canvas/unified-canvas-state";
import type { TasteProfile } from "../types/taste-profile";
import { GET as mcpGetHandler } from "../app/api/mcp/route";

const SAMPLE_TASTE: TasteProfile = {
  summary: "Restrained Swiss editorial minimalism with crisp typography and generous negative space.",
  adjectives: ["minimal", "editorial", "crisp"],
  archetypeMatch: "editorial-magazine",
  archetypeConfidence: 0.85,
  layoutBias: {
    density: "spacious",
    rhythm: "asymmetric",
    heroStyle: "split",
    sectionFlow: "editorial-grid",
    gridBehavior: "fluid",
    whitespaceIntent: "breathing",
  },
  typographyTraits: {
    scale: "dramatic",
    headingTone: "editorial",
    bodyTone: "neutral",
    contrast: "high",
    casePreference: "mixed",
    recommendedPairings: ["Instrument Serif", "Inter"],
  },
  colorBehavior: {
    mode: "light",
    palette: "neutral-plus-accent",
    accentStrategy: "single-pop",
    saturation: "muted",
    temperature: "neutral",
    suggestedColors: {
      background: "#fafaf8",
      surface: "#f2f1ed",
      text: "#141413",
      accent: "#4b57db",
      secondary: "#6b6a65",
    },
  },
  imageTreatment: {
    style: "editorial",
    sizing: "contained",
    treatment: "raw",
    cornerRadius: "subtle",
    borders: true,
    shadow: "none",
    aspectPreference: "landscape",
  },
  ctaTone: {
    style: "understated",
    shape: "subtle-radius",
    hierarchy: "primary-dominant",
  },
  avoid: ["generic purple gradients", "stock icon grids"],
  confidence: 0.9,
  referenceCount: 3,
  dominantReferenceType: "ui-screenshot",
  warnings: [],
  spacingSystem: "8px base",
  typeScale: { display: 64, heading: 32, body: 16 },
  typeScaleSource: "measured",
};

function testB09FrameItemPreservation() {
  const outerFrameTree: DesignNode = {
    id: "outer-card",
    type: "frame",
    name: "Outer Card",
    style: {
      display: "flex",
      flexDirection: "column",
      background: "#fafaf8",
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      width: 480,
    },
    children: [
      {
        id: "inner-stack",
        type: "frame",
        name: "Inner Stack",
        style: { display: "flex", flexDirection: "column", gap: 12 },
        children: [
          {
            id: "inner-title",
            type: "text",
            name: "Title",
            style: { fontSize: 20, foreground: "#141413" },
            content: { text: "Original Title" },
          },
        ],
      },
    ],
  };

  // Default section-regen behavior MUST still unwrap a 1-child frame wrapper.
  const unwrapped = validateAndNormalizeDesignSectionTree(outerFrameTree);
  assert.equal(unwrapped.ok, true, "default validateAndNormalizeDesignSectionTree should succeed");
  if (unwrapped.ok) {
    assert.equal(
      unwrapped.tree.id,
      "inner-stack",
      "default validateAndNormalizeDesignSectionTree must preserve existing unwrap behavior",
    );
  }

  // With unwrapSingleChild: false, the outer frame MUST be preserved.
  const preserved = validateAndNormalizeDesignSectionTree(outerFrameTree, {
    unwrapSingleChild: false,
  });
  assert.equal(preserved.ok, true, "unwrapSingleChild:false validation should succeed");
  if (preserved.ok) {
    assert.equal(preserved.tree.id, "outer-card", "outer frame id must be preserved");
    assert.equal(preserved.tree.children?.length, 1, "single child frame must remain nested");
    assert.equal(preserved.tree.children?.[0]?.id, "inner-stack");
  }

  // patch_node on a canvas FrameItem with 1 child frame must preserve the outer frame.
  const canvas = createEmptyCanvas();
  const frameItem: FrameItem = {
    id: "outer-card",
    kind: "frame",
    name: outerFrameTree.name,
    x: 100,
    y: 100,
    width: 480,
    height: 240,
    zIndex: 1,
    locked: false,
    style: outerFrameTree.style,
    children: outerFrameTree.children ?? [],
  };
  canvas.items.push(frameItem);

  const patched = applyCanvasAgentOperations(canvas, [
    {
      type: "patch_node",
      itemId: "outer-card",
      nodeId: "inner-title",
      content: { text: "Updated Title" },
    },
  ]);

  assert.equal(patched.errors.length, 0, `patch_node should succeed: ${patched.errors.join("; ")}`);
  const updatedItem = patched.state.items.find((i) => i.id === "outer-card") as FrameItem | undefined;
  assert.ok(updatedItem && updatedItem.kind === "frame", "frame item must still exist");
  assert.equal(
    updatedItem.style.background,
    "#fafaf8",
    "B-09: patch_node must NOT unwrap the outer frame style of a 1-child FrameItem",
  );
  assert.equal(
    updatedItem.children[0]?.id,
    "inner-stack",
    "B-09: child frame must stay nested under outer-card",
  );
  assert.equal(
    updatedItem.children[0]?.children?.[0]?.content?.text,
    "Updated Title",
    "B-09: patched text content must persist",
  );

  console.log("ok - B-09: frame item 1-child preservation & default section unwrap");
}

function testB16ValidationWarnings() {
  const dirtyTree = {
    id: "page-root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      {
        id: "hero-sec",
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", gap: 16 },
        children: [
          {
            id: "dup-id",
            type: "text",
            name: "Headline",
            style: { fontSize: 48 },
            content: { text: "Hello" },
          },
          {
            id: "dup-id",
            type: "text",
            name: "Subheadline",
            style: { fontSize: 18 },
            content: { text: "World" },
          },
          {
            id: "bad-widget",
            type: "marquee",
            name: "Unknown Node",
            style: {},
          },
          {
            id: "empty-svg",
            type: "svg",
            name: "Broken Vector",
            style: { width: 24, height: 24 },
            content: { svgViewBox: "0 0 24 24", svgElements: [] },
          },
          null,
        ],
      },
    ],
  };

  const validated = validateAndNormalizeDesignTree(dirtyTree);
  assert.equal(validated.ok, true, "tree with recoverable issues should still normalize");
  if (validated.ok) {
    assert.ok(validated.warnings.length >= 4, `expected >= 4 warnings, got ${validated.warnings.length}`);
    assert.ok(
      validated.warnings.some((w) => w.startsWith('Renamed duplicate node id "dup-id" to "')),
      `missing duplicate id warning: ${JSON.stringify(validated.warnings)}`,
    );
    assert.ok(
      validated.warnings.some((w) => w.includes("bad-widget") && w.includes("marquee")),
      `missing unknown type drop warning: ${JSON.stringify(validated.warnings)}`,
    );
    assert.ok(
      validated.warnings.some((w) => w.includes("empty-svg") && w.includes("svg")),
      `missing empty svg drop warning: ${JSON.stringify(validated.warnings)}`,
    );
    assert.ok(
      validated.warnings.some((w) => w.includes("not an object")),
      `missing null node drop warning: ${JSON.stringify(validated.warnings)}`,
    );
  }

  // Propagates through applyCanvasAgentOperations and applyCanvasDocumentWrite
  const opResult = applyCanvasAgentOperations(createEmptyCanvas(), [
    {
      type: "add_artboard",
      name: "Dirty Screen",
      breakpoint: "desktop",
      tree: dirtyTree,
    },
  ]);
  assert.equal(opResult.errors.length, 0);
  assert.ok(
    opResult.warnings.some((w) => w.includes('Renamed duplicate node id "dup-id"')),
    "applyCanvasAgentOperations must propagate duplicate ID warnings",
  );
  assert.ok(
    opResult.warnings.some((w) => w.includes("bad-widget")),
    "applyCanvasAgentOperations must propagate dropped node warnings",
  );

  const docWrite = applyCanvasDocumentWrite(createEmptyCanvas(), [
    {
      type: "add_artboard",
      name: "Dirty Screen 2",
      breakpoint: "desktop",
      tree: dirtyTree,
    },
  ]);
  assert.equal(docWrite.warnings.length, opResult.warnings.length);

  console.log("ok - B-16: validation warnings for dropped nodes and renamed duplicate IDs");
}

function testBuildAgentDesignBrief() {
  const tokens = defaultDesignTokens();
  const brief = buildAgentDesignBrief({
    tasteProfile: SAMPLE_TASTE,
    designTokens: tokens,
    references: [{ id: "ref-1", title: "Swiss Poster", weight: "primary" }],
    existingScreens: [
      {
        id: "ab-1",
        name: "Home",
        breakpoint: "desktop",
        siteId: "site-1",
        sectionNames: ["Hero", "Work"],
      },
    ],
    fidelityMode: "balanced",
  });

  assert.equal(brief.tasteSummary.hasTasteProfile, true);
  assert.ok(brief.directives.hard.length > 0, "expected HARD directives");
  assert.ok(brief.directives.soft.length > 0, "expected SOFT directives");
  assert.ok(brief.directives.avoid.length > 0, "expected AVOID directives");
  assert.ok(brief.targets.palette.includes("#fafaf8"), "expected palette target");
  assert.equal(brief.targets.headingFont, "Instrument Serif");
  assert.equal(brief.targets.bodyFont, "Inter");
  assert.equal(brief.tokens.colors.background, tokens.colors.background);
  assert.equal(brief.existingScreens.length, 1);
  assert.deepEqual(brief.existingScreens[0]?.sectionNames, ["Hero", "Work"]);

  // IR v7 schemaGuide covers all 8 node types including icon, input, svg
  assert.equal(brief.schemaGuide.version, "ir-v7");
  for (const nodeType of ["frame", "text", "image", "button", "divider", "icon", "input", "svg"] as const) {
    assert.ok(
      typeof brief.schemaGuide.nodeTypes[nodeType] === "string" &&
        brief.schemaGuide.nodeTypes[nodeType].length > 10,
      `schemaGuide missing documentation for node type "${nodeType}"`,
    );
  }
  assert.ok(brief.schemaGuide.iconRegistryCount > 50, "expected curated Lucide icons in registry");
  assert.ok(brief.schemaGuide.responsiveMobile.includes("mobile"));

  console.log("ok - buildAgentDesignBrief: HARD/SOFT/AVOID directives, targets, tokens, IR v7 schema guide");
}

async function testMcpAcceptAndInstructions() {
  // 1. Accept normalization helper
  const rawReq = new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "gemini-cli-test", version: "1.0.0" },
      },
    }),
  });
  const normalized = normalizeMcpAcceptHeader(rawReq);
  const acceptHeader = normalized.headers.get("accept") ?? "";
  assert.ok(acceptHeader.includes("application/json"), "normalized Accept must include application/json");
  assert.ok(acceptHeader.includes("text/event-stream"), "normalized Accept must include text/event-stream");

  // 2. End-to-end initialize through handleStudioOsMcpHttpRequest with Accept: application/json ONLY
  const initReq = new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "gemini-cli-test", version: "1.0.0" },
      },
    }),
  });
  const initRes = await handleStudioOsMcpHttpRequest(initReq);
  assert.equal(initRes.status, 200, `expected 200 from initialize (not 406), got ${initRes.status}`);
  const initJson = (await initRes.json()) as {
    result?: {
      instructions?: string;
      serverInfo?: { name?: string; version?: string };
    };
  };
  assert.equal(initJson.result?.serverInfo?.name, "studio-os");
  assert.equal(initJson.result?.serverInfo?.version, "0.4.0");
  assert.equal(
    initJson.result?.instructions,
    STUDIO_OS_MCP_INSTRUCTIONS,
    "initialize result must include STUDIO_OS_MCP_INSTRUCTIONS",
  );

  // 3. tools/list defaults to compact (get_workspace_context + submit_design) and exposes get_design_brief in ?tools=full
  const listReq = new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    }),
  });
  const listRes = await handleStudioOsMcpHttpRequest(listReq);
  assert.equal(listRes.status, 200, `expected 200 from tools/list, got ${listRes.status}`);
  const listJson = (await listRes.json()) as {
    result?: { tools?: Array<{ name: string }> };
  };
  const toolNames = new Set((listJson.result?.tools ?? []).map((t) => t.name));
  assert.ok(toolNames.has("get_workspace_context"), "compact MCP tools/list must include get_workspace_context");
  assert.ok(toolNames.has("submit_design"), "compact MCP tools/list must include submit_design");
  assert.ok(!toolNames.has("get_design_brief"), "compact MCP tools/list should omit full-only get_design_brief");

  const fullListReq = new Request("http://localhost:3000/api/mcp?tools=full", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: {},
    }),
  });
  const fullListRes = await handleStudioOsMcpHttpRequest(fullListReq);
  assert.equal(fullListRes.status, 200, `expected 200 from full tools/list, got ${fullListRes.status}`);
  const fullListJson = (await fullListRes.json()) as {
    result?: { tools?: Array<{ name: string }> };
  };
  const fullToolNames = new Set((fullListJson.result?.tools ?? []).map((t) => t.name));
  assert.ok(fullToolNames.has("get_design_brief"), "full MCP tools/list must include get_design_brief");
  assert.ok(fullToolNames.has("submit_design"), "full MCP tools/list must include submit_design");

  // 4. GET /api/mcp returns clean 405 JSON with Allow: POST, OPTIONS and CORS headers
  const getRes = await mcpGetHandler();
  assert.equal(getRes.status, 405, `expected 405 for GET /api/mcp, got ${getRes.status}`);
  assert.equal(getRes.headers.get("allow"), "POST, OPTIONS");
  assert.equal(getRes.headers.get("access-control-allow-origin"), "*");
  const getBody = (await getRes.json()) as { error?: { message?: string } };
  assert.ok(getBody.error?.message?.includes("POST"), "405 JSON should explain to use POST");

  console.log("ok - MCP Accept normalization, STUDIO_OS_MCP_INSTRUCTIONS, new tools, and GET 405");
}

function testSubmitDesignSanitization() {
  const root = process.cwd();
  const submitRouteSource = readFileSync(
    path.join(root, "app/api/agent/submit-design/route.ts"),
    "utf8",
  );
  assert.match(submitRouteSource, /sanitizeTreeStyles\(/, "submit-design route must call sanitizeTreeStyles");
  assert.match(submitRouteSource, /subjectKey:\s*agentRateLimitSubject\(/);
  assert.match(submitRouteSource, /authorizeAgentProjectAccess\(req, projectId, preAuth\)/);
  assert.match(submitRouteSource, /rememberRevision\(/);

  const briefRouteSource = readFileSync(
    path.join(root, "app/api/agent/design-brief/route.ts"),
    "utf8",
  );
  assert.match(briefRouteSource, /subjectKey:\s*agentRateLimitSubject\(/);
  assert.match(briefRouteSource, /authorizeAgentProjectAccess\(req, projectId, preAuth\)/);

  // Verify dangerous styles are stripped from base styles and responsiveOverrides.mobile
  const hostileTree: DesignNode = {
    id: "root-xss",
    type: "frame",
    name: "Root",
    style: {
      display: "flex",
      flexDirection: "column",
      background: "url(javascript:alert(1))",
    },
    children: [
      {
        id: "sec-1",
        type: "frame",
        name: "Section",
        style: {
          display: "flex",
          flexDirection: "column",
          background: "#fafaf8",
          shadow: "expression(alert(1))",
        },
        responsiveOverrides: {
          mobile: {
            background: "javascript:alert(2)",
            fontSize: 16,
          },
        },
        children: [
          {
            id: "txt-1",
            type: "text",
            name: "Copy",
            style: {
              foreground: "#141413",
              fontFamily: "url(https://evil.example/x.css)",
            },
            content: { text: "Safe copy" },
          },
        ],
      },
    ],
  };

  const validated = validateAndNormalizeDesignTree(structuredClone(hostileTree));
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const sanitized = sanitizeTreeStyles(validated.tree);
  assert.equal(sanitized.style.background, undefined, "url(javascript:...) must be stripped");
  assert.equal(sanitized.children?.[0]?.style.shadow, undefined, "expression(...) must be stripped");
  assert.equal(
    sanitized.children?.[0]?.style.background,
    "#fafaf8",
    "safe hex background must be preserved",
  );
  assert.equal(
    sanitized.children?.[0]?.responsiveOverrides?.mobile?.background,
    undefined,
    "javascript: in mobile override must be stripped",
  );
  assert.equal(
    sanitized.children?.[0]?.responsiveOverrides?.mobile?.fontSize,
    16,
    "safe mobile override fontSize must be preserved",
  );
  assert.equal(
    sanitized.children?.[0]?.children?.[0]?.style.fontFamily,
    undefined,
    "url(...) in fontFamily must be stripped",
  );

  // Also verify via applyCanvasAgentOperations (add_artboard)
  const written = applyCanvasAgentOperations(createEmptyCanvas(), [
    { type: "add_artboard", name: "Sanitized", breakpoint: "desktop", tree: hostileTree },
  ]);
  assert.equal(written.errors.length, 0);
  const artboard = written.state.items[0];
  assert.ok(artboard && artboard.kind === "artboard");
  const savedTree = artboard.pageTree as DesignNode;
  assert.equal(savedTree.style.background, undefined);
  assert.equal(savedTree.children?.[0]?.responsiveOverrides?.mobile?.background, undefined);

  console.log("ok - submit_design style sanitization strips javascript: / url( / expression(");
}

async function main() {
  testB09FrameItemPreservation();
  testB16ValidationWarnings();
  testBuildAgentDesignBrief();
  await testMcpAcceptAndInstructions();
  testSubmitDesignSanitization();
  console.log("ALL AGENT-AUTHORED DESIGN PROOFS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
