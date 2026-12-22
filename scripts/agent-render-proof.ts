/**
 * Proof gate — Wave 2A / Plan 018: agent render (`get_render`) + canvas deep links (`canvasUrl`).
 *
 * Covers:
 *  1. Pure `buildCanvasUrl` / `parseCanvasDeepLink` cases + round-trip + invalid-id dropping
 *  2. `get_render` MCP tool native `{ content: [{ type: "image", mimeType: "image/png", data }, { type: "text", text }] }`
 *  3. Security contract & wiring checks across render, canvas, screen-design, submit-design, and canvas editor focus
 *  4. Real Chromium render of a sample IR v7 DesignNode tree (full artboard + sharp single-node crop)
 *  5. Graceful `STUDIO_OS_DISABLE_SCREENSHOT=true` handling
 *
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome npx tsx scripts/agent-render-proof.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildCanvasUrl, parseCanvasDeepLink } from "../lib/agent/canvas-url";
import { computeArtboardCritiqueHash, executeAgentCritiqueDesign } from "../lib/agent/agent-critique";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import type { DesignNode } from "../lib/canvas/design-node";
import { sanitizeTreeStyles } from "../lib/canvas/design-tree-validator";
import {
  createDefaultVariableStore,
  type DesignVariableStore,
} from "../lib/canvas/design-variables";
import {
  buildRenderDocument,
  designVariablesHash,
  renderDesignTree,
  tryRenderDesignTree,
} from "../lib/render/render";
import type { RenderResult } from "../lib/render/types";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ROOT = process.cwd();

function readSource(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

function assertPngMagic(buf: Buffer, label: string) {
  assert.ok(buf.length >= 8, `${label}: buffer too short`);
  assert.equal(buf.subarray(0, 8).equals(PNG_MAGIC), true, `${label}: missing PNG magic bytes`);
}

function testCanvasUrlHelpers() {
  // 1. Full deep link with project, item, and node
  const fullUrl = buildCanvasUrl("https://studio-os.io", {
    projectId: "acme-studio",
    itemId: "artboard-1",
    nodeId: "hero-heading",
  });
  assert.equal(
    fullUrl,
    "https://studio-os.io/canvas?project=acme-studio&item=artboard-1&node=hero-heading",
    "buildCanvasUrl full deep link",
  );

  // 2. Trailing slash on origin is normalized; node without item is dropped
  assert.equal(
    buildCanvasUrl("https://studio-os.io/", { projectId: "acme" }),
    "https://studio-os.io/canvas?project=acme",
    "buildCanvasUrl project-only normalizes origin",
  );
  assert.equal(
    buildCanvasUrl("https://studio-os.io", { projectId: "acme", nodeId: "orphan-node" }),
    "https://studio-os.io/canvas?project=acme",
    "buildCanvasUrl drops nodeId when itemId is missing",
  );

  // 3. Unsafe characters or oversized ids are dropped
  assert.equal(
    buildCanvasUrl("https://studio-os.io", { projectId: "acme", itemId: "bad <script>" }),
    "https://studio-os.io/canvas?project=acme",
    "buildCanvasUrl drops unsafe itemId",
  );
  assert.equal(
    buildCanvasUrl("https://studio-os.io", {
      projectId: "acme",
      itemId: "artboard-1",
      nodeId: "x".repeat(121),
    }),
    "https://studio-os.io/canvas?project=acme&item=artboard-1",
    "buildCanvasUrl drops overlong nodeId",
  );

  // 4. parseCanvasDeepLink handles query string, full URL, and URLSearchParams
  assert.deepEqual(
    parseCanvasDeepLink("?project=acme-studio&item=artboard-1&node=hero-heading"),
    { itemId: "artboard-1", nodeId: "hero-heading", directionId: null },
    "parseCanvasDeepLink query string",
  );
  assert.deepEqual(
    parseCanvasDeepLink(fullUrl),
    { itemId: "artboard-1", nodeId: "hero-heading", directionId: null },
    "parseCanvasDeepLink full URL round-trip",
  );
  assert.deepEqual(
    parseCanvasDeepLink(new URLSearchParams({ item: "artboard-2" })),
    { itemId: "artboard-2", nodeId: null, directionId: null },
    "parseCanvasDeepLink URLSearchParams item only",
  );
  assert.deepEqual(
    parseCanvasDeepLink("?node=hero-heading"),
    { itemId: null, nodeId: null, directionId: null },
    "parseCanvasDeepLink drops node when item missing",
  );
  assert.deepEqual(
    parseCanvasDeepLink("?item=bad+id&node=hero"),
    { itemId: null, nodeId: null, directionId: null },
    "parseCanvasDeepLink drops invalid item",
  );
  assert.deepEqual(
    parseCanvasDeepLink(`?item=art-1&node=${"a".repeat(121)}`),
    { itemId: "art-1", nodeId: null, directionId: null },
    "parseCanvasDeepLink drops overlong node",
  );

  console.log("  ✓ buildCanvasUrl & parseCanvasDeepLink");
}

async function testGetRenderMcpToolShape() {
  type ToolHandler = (
    args: Record<string, unknown>,
    extra: Record<string, unknown>,
  ) => Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }>;

  const handlers = new Map<string, ToolHandler>();
  const fakeServer = {
    registerTool(name: string, _config: unknown, handler: ToolHandler) {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;

  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.test",
    headers: { Authorization: "Bearer test-token" },
    defaultProjectId: "proj_123",
  }));

  const handler = handlers.get("get_render");
  assert.ok(handler, "get_render tool must be registered");

  const samplePngBase64 = PNG_MAGIC.toString("base64");
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        projectId: "proj_123",
        itemId: "artboard-1",
        artboardId: "artboard-1",
        nodeId: "hero-heading",
        revision: 7,
        width: 420,
        height: 120,
        mimeType: "image/png",
        imageBase64: samplePngBase64,
        canvasUrl: "https://studio-os.test/canvas?project=acme&item=artboard-1&node=hero-heading",
        fonts: [{ family: "Geist", loaded: true }],
        ms: 312,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const result = await handler(
      { artboardId: "artboard-1", nodeId: "hero-heading", width: 1280 },
      {},
    );

    assert.equal(capturedUrl, "https://studio-os.test/api/agent/render");
    assert.equal(capturedBody.projectId, "proj_123");
    assert.equal(capturedBody.artboardId, "artboard-1");
    assert.equal(capturedBody.nodeId, "hero-heading");
    assert.equal(capturedBody.width, 1280);

    assert.equal(result.isError, undefined, "get_render should succeed");
    assert.equal(result.content.length, 2, "get_render should return image + text content blocks");

    const imageBlock = result.content[0];
    assert.equal(imageBlock.type, "image", "first content block must be native MCP image");
    assert.equal(imageBlock.mimeType, "image/png", "image block mimeType must be image/png");
    assert.equal(imageBlock.data, samplePngBase64, "image block data must match imageBase64");

    const textBlock = result.content[1];
    assert.equal(textBlock.type, "text", "second content block must be text metadata");
    const parsedMeta = JSON.parse(String(textBlock.text)) as Record<string, unknown>;
    assert.equal(parsedMeta.imageBase64, undefined, "imageBase64 must not be duplicated in text metadata");
    assert.equal(
      parsedMeta.canvasUrl,
      "https://studio-os.test/canvas?project=acme&item=artboard-1&node=hero-heading",
    );
    assert.equal(parsedMeta.width, 420);
    assert.equal(parsedMeta.height, 120);
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("  ✓ get_render MCP tool native image + metadata content");
}

function testWiringAndSecurityContract() {
  const renderRoute = readSource("app/api/agent/render/route.ts");
  assert.match(renderRoute, /export const runtime = "nodejs"/);
  assert.match(renderRoute, /export const maxDuration = 60/);
  assert.match(renderRoute, /authorizeAgentRequest\(req\)/);
  assert.match(renderRoute, /readGuardedJson/);
  assert.match(renderRoute, /namespace:\s*"agent-render"/);
  assert.match(renderRoute, /agentRateLimitSubject\(preAuth\)/);
  assert.match(renderRoute, /authorizeAgentProjectAccess\(req,\s*projectId,\s*preAuth\)/);
  assert.match(renderRoute, /sanitizeTreeStyles\(/);
  assert.match(renderRoute, /renderDesignTree\(/);
  assert.match(renderRoute, /variableStore:\s*canvasState\.variables/);
  assert.match(renderRoute, /buildCanvasUrl\(/);

  const critiqueRoute = readSource("app/api/agent/critique-design/route.ts");
  assert.match(
    critiqueRoute,
    /variableStore:\s*canvasState\.variables/,
    "critique-design route must pass canvasState.variables into executeAgentCritiqueDesign",
  );

  const canvasRoute = readSource("app/api/agent/canvas/route.ts");
  const canvasUrlMatches = canvasRoute.match(/canvasUrl/g) ?? [];
  assert.ok(canvasUrlMatches.length >= 3, "canvas route should attach canvasUrl on get, get_node, and write");
  assert.match(canvasRoute, /warnings:\s*write\.warnings/, "canvas write route must return warnings");

  const screenDesignRoute = readSource("app/api/agent/screen-design/route.ts");
  assert.match(screenDesignRoute, /canvasUrl/);

  const submitDesignRoute = readSource("app/api/agent/submit-design/route.ts");
  assert.match(submitDesignRoute, /canvasUrl/);

  const canvasPage = readSource("app/(canvas-view)/canvas/page.tsx");
  assert.match(canvasPage, /parseCanvasDeepLink/);
  assert.match(canvasPage, /initialFocusItemId/);
  assert.match(canvasPage, /initialFocusNodeId/);

  const canvasClient = readSource("app/canvas-v1/canvas-client.tsx");
  assert.match(canvasClient, /initialFocusItemId/);
  assert.match(canvasClient, /initialFocusNodeId/);

  const canvasView = readSource("app/canvas-v1/components/UnifiedCanvasView.tsx");
  assert.match(canvasView, /initialFocusItemId/);
  assert.match(canvasView, /initialFocusNodeId/);
  assert.match(canvasView, /zoomToSelectionRef\.current\?\.\(\)/);
  const assignIdx = canvasView.indexOf("zoomToSelectionRef.current = zoomToSelection;");
  const callIdx = canvasView.indexOf("zoomToSelectionRef.current?.();");
  assert.ok(assignIdx > 0 && callIdx > assignIdx, "deep-link zoom effect must come after zoomToSelectionRef assignment");

  console.log("  ✓ Security contract & deep-link wiring");
}

async function testRenderDocumentDesignVariablesAndDarkMode() {
  const lightStore = createDefaultVariableStore();
  const darkStore: DesignVariableStore = {
    ...lightStore,
    activeModeId: "dark",
  };

  const boundTree: DesignNode = {
    id: "vars-page-root",
    type: "frame",
    name: "Tokenized Page",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      background: "#FAFAF8",
      foreground: "#111111",
      borderColor: "#E5E5E0",
      borderWidth: 1,
      borderRadius: 10,
      gap: 16,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      tokenBindings: {
        background: "color-background",
        foreground: "color-text",
        borderColor: "color-border",
        borderRadius: "radius-md",
        gap: "space-md",
        padding: "space-lg",
      },
    },
    children: [
      {
        id: "vars-cta",
        type: "button",
        name: "Primary CTA",
        style: {
          background: "#4B57DB",
          foreground: "#FFFFFF",
          borderRadius: 10,
          tokenBindings: {
            background: "color-accent",
            borderRadius: "radius-md",
          },
        },
        content: { label: "Start Designing" },
      },
    ],
  };

  // 1. Omitting variableStore keeps output free of :root variables and var(--)
  const plainDoc = buildRenderDocument(boundTree);
  assert.ok(!plainDoc.includes(":root {"), "buildRenderDocument without variableStore omits :root block");
  assert.ok(!plainDoc.includes("var(--"), "buildRenderDocument without variableStore omits var(--) refs");

  // 2. Light mode active
  const lightDoc = buildRenderDocument(boundTree, { variableStore: lightStore });
  const lightRootBlock = lightDoc.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.ok(lightRootBlock.includes("--color-background: #FAFAF8;"), "light buildRenderDocument :root emits light background");
  assert.ok(lightRootBlock.includes("--color-text: #111111;"), "light buildRenderDocument :root emits light text");
  assert.ok(lightRootBlock.includes("--space-md: 16px;"), "light buildRenderDocument :root emits spacing var");
  assert.ok(lightRootBlock.includes("--radius-md: 10px;"), "light buildRenderDocument :root emits radius var");
  assert.ok(lightDoc.includes("var(--color-background, #FAFAF8)"), "light buildRenderDocument emits bound background var()");
  assert.ok(lightDoc.includes("var(--color-text, #111111)"), "light buildRenderDocument emits bound foreground var()");
  assert.ok(lightDoc.includes("var(--color-border, #E5E5E0)"), "light buildRenderDocument emits bound borderColor var()");
  assert.ok(lightDoc.includes("var(--radius-md, 10px)"), "light buildRenderDocument emits bound borderRadius var()");
  assert.ok(lightDoc.includes("var(--space-md, 16px)"), "light buildRenderDocument emits bound gap var()");
  assert.ok(lightDoc.includes("var(--space-lg, 24px)"), "light buildRenderDocument emits bound padding var()");

  // 3. Switched active Dark mode
  const darkDoc = buildRenderDocument(boundTree, { variableStore: darkStore });
  const darkRootBlock = darkDoc.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.ok(darkRootBlock.includes("--color-background: #111114;"), "dark buildRenderDocument :root emits active dark background");
  assert.ok(darkRootBlock.includes("--color-text: #F4F4F6;"), "dark buildRenderDocument :root emits active dark text");
  assert.ok(darkRootBlock.includes("--color-border: #2E2E38;"), "dark buildRenderDocument :root emits active dark border");
  assert.ok(!darkRootBlock.includes("--color-background: #FAFAF8;"), "dark buildRenderDocument :root must not emit light background");
  assert.ok(darkDoc.includes('[data-theme="light"] {'), "dark buildRenderDocument emits secondary light mode block");
  assert.ok(darkDoc.includes("var(--color-background, #111114)"), "dark buildRenderDocument emits dark fallback in var()");
  assert.ok(darkDoc.includes("var(--color-text, #F4F4F6)"), "dark buildRenderDocument emits dark text fallback in var()");

  // 4. Cache-key differentiation for Light vs Dark vs undefined
  assert.equal(designVariablesHash(undefined), null, "designVariablesHash returns null when store is omitted");
  const lightVarsHash = designVariablesHash(lightStore);
  const darkVarsHash = designVariablesHash(darkStore);
  assert.ok(lightVarsHash && darkVarsHash, "designVariablesHash returns hashes for valid stores");
  assert.notEqual(
    lightVarsHash,
    darkVarsHash,
    "switching activeModeId Light -> Dark must change render cache key hash",
  );

  // 4b. Codex P2 regression: replacing a variable with the same cssVar + value + mode under a new ID
  //     changes node binding resolution and MUST produce a different render cache hash.
  const storeVar1: DesignVariableStore = {
    modes: [
      { id: "light", name: "Light" },
      { id: "dark", name: "Dark" },
    ],
    activeModeId: "light",
    variables: [
      {
        id: "var_1",
        name: "Background",
        cssVar: "--bg",
        type: "color",
        scope: "color",
        values: { light: "#FFFFFF", dark: "#111114" },
      },
    ],
  };
  const storeVar2: DesignVariableStore = {
    ...storeVar1,
    variables: [
      {
        ...storeVar1.variables[0]!,
        id: "var_2",
      },
    ],
  };
  const hashVar1 = designVariablesHash(storeVar1);
  const hashVar2 = designVariablesHash(storeVar2);
  assert.ok(hashVar1 && hashVar2, "both stores produce non-null hashes");
  assert.notEqual(
    hashVar1,
    hashVar2,
    "stores with identical cssVar/value/mode but different variable IDs must produce different render cache hashes",
  );
  const idBoundNode: DesignNode = {
    id: "id-bound-root",
    type: "frame",
    name: "Root",
    style: { width: 800, background: "#000000", tokenBindings: { background: "var_1" } },
    children: [],
  };
  assert.ok(
    buildRenderDocument(idBoundNode, { variableStore: storeVar1 }).includes("var(--bg, #FFFFFF)"),
    "binding to var_1 resolves when store defines var_1",
  );
  assert.ok(
    !buildRenderDocument(idBoundNode, { variableStore: storeVar2 }).includes("var(--bg"),
    "binding to var_1 does not resolve when store only defines var_2",
  );
  assert.notEqual(
    computeArtboardCritiqueHash(idBoundNode, 800, storeVar1),
    computeArtboardCritiqueHash(idBoundNode, 800, storeVar2),
    "critique artboardHash must also change when variable IDs change",
  );

  // 5. executeAgentCritiqueDesign forwards variableStore to render and differentiates artboardHash
  const stubRender: RenderResult = {
    cacheKey: "stub",
    treeHash: "stub",
    png: `data:image/png;base64,${PNG_MAGIC.toString("base64")}`,
    viewport: { width: 1440, height: 720, deviceScaleFactor: 1 },
    document: { width: 1440, height: 720 },
    nodes: {},
    fonts: [],
    ms: 1,
  };
  let capturedRenderStore: DesignVariableStore | null | undefined;
  const lightCritique = await executeAgentCritiqueDesign(
    {
      itemId: "art-vars",
      tree: boundTree,
      width: 1440,
      breakpoint: "desktop",
      prompt: "Check light mode",
      canvasItems: [],
      variableStore: lightStore,
    },
    {
      render: async (_tree, _vp, opts) => {
        capturedRenderStore = opts?.variableStore;
        return stubRender;
      },
    },
  );
  assert.equal(capturedRenderStore?.activeModeId, "light", "critique forwards light variableStore to render");

  const darkCritique = await executeAgentCritiqueDesign(
    {
      itemId: "art-vars",
      tree: boundTree,
      width: 1440,
      breakpoint: "desktop",
      prompt: "Check dark mode",
      canvasItems: [],
      variableStore: darkStore,
    },
    {
      render: async (_tree, _vp, opts) => {
        capturedRenderStore = opts?.variableStore;
        return stubRender;
      },
    },
  );
  assert.equal(capturedRenderStore?.activeModeId, "dark", "critique forwards dark variableStore to render");
  assert.notEqual(
    lightCritique.artboardHash,
    darkCritique.artboardHash,
    "critique artboardHash must change when active theme mode switches",
  );

  console.log("  ✓ buildRenderDocument, render cache hash & critique Design Variables + Dark Mode");
}

const SAMPLE_IR_V7_TREE: DesignNode = {
  id: "page-root",
  type: "frame",
  name: "Editorial Landing",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 48,
    padding: { top: 64, right: 64, bottom: 64, left: 64 },
    background: "#FAFAF8",
    width: 1440,
  },
  children: [
    {
      id: "hero-section",
      type: "frame",
      name: "Hero Section",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 20,
        padding: { top: 48, right: 48, bottom: 48, left: 48 },
        background: "#FFFFFF",
        borderRadius: 16,
      },
      children: [
        {
          id: "hero-heading",
          type: "text",
          name: "Hero Heading",
          style: {
            fontFamily: "Geist",
            fontSize: 56,
            fontWeight: 600,
            foreground: "#141413",
            width: 520,
          },
          content: { text: "Design systems that stay in sync." },
        },
        {
          id: "hero-subcopy",
          type: "text",
          name: "Hero Subcopy",
          style: {
            fontFamily: "Geist",
            fontSize: 18,
            foreground: "#5A5955",
            width: 640,
          },
          content: {
            text: "Inspect real rendered pixels directly from MCP and jump straight to the exact node on canvas.",
          },
        },
      ],
    },
    {
      id: "feature-row",
      type: "frame",
      name: "Feature Row",
      style: {
        display: "grid",
        gridTemplate: "1fr 1fr",
        gap: 24,
        height: 420,
      },
      children: [
        {
          id: "card-left",
          type: "frame",
          name: "Card Left",
          style: {
            display: "flex",
            flexDirection: "column",
            padding: { top: 32, right: 32, bottom: 32, left: 32 },
            background: "#F2F1ED",
            borderRadius: 12,
          },
          children: [
            {
              id: "card-left-title",
              type: "text",
              name: "Card Left Title",
              style: { fontFamily: "Geist", fontSize: 24, foreground: "#141413" },
              content: { text: "Deterministic Chromium Renders" },
            },
          ],
        },
        {
          id: "card-right",
          type: "frame",
          name: "Card Right",
          style: {
            display: "flex",
            flexDirection: "column",
            padding: { top: 32, right: 32, bottom: 32, left: 32 },
            background: "#141413",
            borderRadius: 12,
          },
          children: [
            {
              id: "card-right-title",
              type: "text",
              name: "Card Right Title",
              style: { fontFamily: "Geist", fontSize: 24, foreground: "#FAFAF8" },
              content: { text: "Deep Links to Any Node" },
            },
          ],
        },
      ],
    },
  ],
};

async function testChromiumRenderAndCrop() {
  // Always verify graceful disable behavior via STUDIO_OS_DISABLE_SCREENSHOT=true
  const previousDisable = process.env.STUDIO_OS_DISABLE_SCREENSHOT;
  try {
    process.env.STUDIO_OS_DISABLE_SCREENSHOT = "true";
    const disabledResult = await tryRenderDesignTree(SAMPLE_IR_V7_TREE, { width: 1440 });
    assert.equal(disabledResult, null, "tryRenderDesignTree must return null when STUDIO_OS_DISABLE_SCREENSHOT=true");
    console.log("  ✓ STUDIO_OS_DISABLE_SCREENSHOT=true turns rendering off cleanly");
  } finally {
    if (previousDisable === undefined) delete process.env.STUDIO_OS_DISABLE_SCREENSHOT;
    else process.env.STUDIO_OS_DISABLE_SCREENSHOT = previousDisable;
  }

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("  - SKIP live Chromium render (STUDIO_OS_DISABLE_SCREENSHOT=true)");
    return;
  }

  const sanitized = sanitizeTreeStyles(SAMPLE_IR_V7_TREE);
  const rendered = await renderDesignTree(sanitized, { width: 1440 });

  assert.ok(rendered.png.startsWith("data:image/png;base64,"), "renderDesignTree must return PNG data URL");
  const fullRawBuffer = Buffer.from(rendered.png.slice("data:image/png;base64,".length), "base64");
  assertPngMagic(fullRawBuffer, "raw full artboard PNG");

  const rawMeta = await sharp(fullRawBuffer).metadata();
  assert.equal(rawMeta.format, "png");
  assert.ok((rawMeta.width ?? 0) >= 1200, `expected raw render width >= 1200, got ${rawMeta.width}`);
  assert.ok((rawMeta.height ?? 0) >= 500, `expected raw render height >= 500, got ${rawMeta.height}`);

  // Full artboard agent-friendly resize (max 1280x2400)
  const fullResized = await sharp(fullRawBuffer)
    .resize({ width: 1280, height: 2400, fit: "inside", withoutEnlargement: true })
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });

  assertPngMagic(fullResized.data, "resized full artboard PNG");
  assert.ok(fullResized.info.width > 0 && fullResized.info.width <= 1280, "full width capped <= 1280");
  assert.ok(fullResized.info.height > 0 && fullResized.info.height <= 2400, "full height capped <= 2400");

  // Single-node crop with 16px context pad clamped to image bounds
  const headingNode = rendered.nodes["hero-heading"];
  assert.ok(headingNode, "rendered.nodes must contain hero-heading");
  const srcW = rawMeta.width!;
  const srcH = rawMeta.height!;
  const pad = 16;
  const left = Math.max(0, Math.min(srcW - 1, Math.floor(headingNode.box.x) - pad));
  const top = Math.max(0, Math.min(srcH - 1, Math.floor(headingNode.box.y) - pad));
  const right = Math.max(left + 1, Math.min(srcW, Math.ceil(headingNode.box.x + headingNode.box.width) + pad));
  const bottom = Math.max(top + 1, Math.min(srcH, Math.ceil(headingNode.box.y + headingNode.box.height) + pad));

  const cropped = await sharp(fullRawBuffer)
    .extract({ left, top, width: right - left, height: bottom - top })
    .resize({ width: 1280, height: 2400, fit: "inside", withoutEnlargement: true })
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });

  assertPngMagic(cropped.data, "cropped node PNG");
  assert.ok(cropped.info.width > 0 && cropped.info.height > 0, "cropped dimensions must be non-empty");
  assert.ok(
    cropped.info.width < fullResized.info.width && cropped.info.height < fullResized.info.height,
    `cropped dimensions (${cropped.info.width}x${cropped.info.height}) must be smaller than full artboard (${fullResized.info.width}x${fullResized.info.height})`,
  );

  console.log(
    `  ✓ Chromium render + sharp crop (full=${fullResized.info.width}x${fullResized.info.height}, node=${cropped.info.width}x${cropped.info.height}, ms=${rendered.ms})`,
  );
}

async function main() {
  console.log("[proof:agent-render] running...");
  testCanvasUrlHelpers();
  await testGetRenderMcpToolShape();
  testWiringAndSecurityContract();
  await testRenderDocumentDesignVariablesAndDarkMode();
  await testChromiumRenderAndCrop();
  console.log("[proof:agent-render] ok");
}

main().catch((error) => {
  console.error("[proof:agent-render] FAILED:", error);
  process.exit(1);
});
