/**
 * Proof gate — Task 1.4: MCP Apps (`ui://studio-os/canvas`), `open_canvas`,
 * and app-only annotation / brainstorm-pick tools wired into `/api/mcp`.
 *
 * Run: npm run proof:mcp-apps-canvas
 */
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { buildPresentVisualOptionsMcpResult } from "../lib/agent/mcp-app-tools";
import { handleStudioOsMcpHttpRequest } from "../lib/agent/mcp-http-server";
import { MCP_TOOL_COUNTS, registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import {
  STUDIO_CANVAS_APP_MIME_TYPE,
  STUDIO_CANVAS_APP_URI,
} from "../lib/mcp-apps/studio-canvas-app-html";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";
import { normalizeToolPayload } from "../packages/mcp-app-canvas/src/types";

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

async function postMcpRpc(
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<JsonRpcResponse> {
  const req = new Request("https://studio-os.test/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });
  const res = await handleStudioOsMcpHttpRequest(req);
  assert.equal(res.status, 200, `${method} returned HTTP ${res.status}`);
  return (await res.json()) as JsonRpcResponse;
}

async function testStreamableHttpResourcesAndToolMetadata() {
  const initRes = await postMcpRpc(
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "mcp-apps-proof", version: "1.0.0" },
    },
    1,
  );
  assert.equal(initRes.error, undefined, initRes.error?.message);
  const capabilities = initRes.result?.capabilities as Record<string, unknown> | undefined;
  assert.ok(capabilities?.resources, "initialize must advertise resources capability");
  assert.ok(capabilities?.tools, "initialize must advertise tools capability");

  const listResourcesRes = await postMcpRpc("resources/list", {}, 2);
  assert.equal(listResourcesRes.error, undefined, listResourcesRes.error?.message);
  const resources = (listResourcesRes.result?.resources ?? []) as Array<{
    uri: string;
    mimeType?: string;
    _meta?: { ui?: { csp?: { connectDomains?: string[]; resourceDomains?: string[] }; prefersBorder?: boolean } };
  }>;
  const canvasResource = resources.find((r) => r.uri === STUDIO_CANVAS_APP_URI);
  assert.ok(canvasResource, `resources/list must include ${STUDIO_CANVAS_APP_URI}`);
  assert.equal(canvasResource.mimeType, STUDIO_CANVAS_APP_MIME_TYPE);
  assert.deepEqual(canvasResource._meta?.ui?.csp?.connectDomains, []);
  assert.deepEqual(canvasResource._meta?.ui?.csp?.resourceDomains, []);
  assert.equal(canvasResource._meta?.ui?.prefersBorder, true);

  const readResourceRes = await postMcpRpc(
    "resources/read",
    { uri: STUDIO_CANVAS_APP_URI },
    3,
  );
  assert.equal(readResourceRes.error, undefined, readResourceRes.error?.message);
  const contents = (readResourceRes.result?.contents ?? []) as Array<{
    uri: string;
    mimeType?: string;
    text?: string;
    _meta?: { ui?: { csp?: { connectDomains?: string[]; resourceDomains?: string[] }; prefersBorder?: boolean } };
  }>;
  assert.equal(contents.length, 1);
  assert.equal(contents[0]?.uri, STUDIO_CANVAS_APP_URI);
  assert.equal(contents[0]?.mimeType, STUDIO_CANVAS_APP_MIME_TYPE);
  assert.deepEqual(contents[0]?._meta?.ui?.csp?.connectDomains, []);
  assert.deepEqual(contents[0]?._meta?.ui?.csp?.resourceDomains, []);
  assert.equal(contents[0]?._meta?.ui?.prefersBorder, true);

  const html = contents[0]?.text ?? "";
  assert.ok(html.includes("<!doctype html>"), "resource HTML must be a full HTML document");
  assert.ok(html.includes("<script>"), "resource HTML must inline its app script");
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i, "resource HTML must have zero external <script src= tags");

  const listToolsRes = await postMcpRpc("tools/list", {}, 4);
  assert.equal(listToolsRes.error, undefined, listToolsRes.error?.message);
  const tools = (listToolsRes.result?.tools ?? []) as Array<{
    name: string;
    _meta?: {
      ui?: { resourceUri?: string; visibility?: string[] };
      "com.google.antigravity/ui"?: {
        entrypoints?: Array<{ type: string; title: string }>;
      };
    };
  }>;
  assert.equal(
    tools.length,
    MCP_TOOL_COUNTS.total,
    `tools/list must expose ${MCP_TOOL_COUNTS.total} tools (${MCP_TOOL_COUNTS.modelFacing} model-facing + ${MCP_TOOL_COUNTS.appOnly} app-only)`,
  );

  const expectedUiTools = [
    "open_canvas",
    "present_visual_options",
    "submit_design",
    "generate_screen",
    "generate_screen_set",
    "get_render",
  ].sort();

  const actualUiTools = tools
    .filter((t) => t._meta?.ui?.resourceUri === STUDIO_CANVAS_APP_URI)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(
    actualUiTools,
    expectedUiTools,
    "exactly the 6 expected model-facing tools must carry _meta.ui.resourceUri",
  );

  const openCanvasTool = tools.find((t) => t.name === "open_canvas");
  assert.ok(openCanvasTool, "open_canvas must be present in tools/list");
  assert.equal(
    openCanvasTool._meta?.ui?.visibility,
    undefined,
    "open_canvas must NOT restrict visibility so model, launch menu, and MCP App can invoke it",
  );
  assert.deepEqual(
    openCanvasTool._meta?.["com.google.antigravity/ui"]?.entrypoints,
    [
      { type: "aux_pane", title: "Studio OS Canvas" },
      { type: "global", title: "Studio OS Canvas" },
    ],
    "open_canvas must expose Antigravity aux_pane and global entrypoints",
  );

  for (const inlineOnlyName of [
    "present_visual_options",
    "submit_design",
    "generate_screen",
    "generate_screen_set",
    "get_render",
  ]) {
    const tool = tools.find((t) => t.name === inlineOnlyName);
    assert.ok(tool, `UI tool ${inlineOnlyName} must be present`);
    assert.equal(
      tool._meta?.["com.google.antigravity/ui"]?.entrypoints,
      undefined,
      `inline-only UI tool ${inlineOnlyName} must NOT expose com.google.antigravity/ui entrypoints`,
    );
  }

  for (const surgicalName of [
    "patch_node",
    "insert_node",
    "delete_node",
    "move_node",
    "patch_code",
    "move_item",
    "delete_item",
    "write_canvas",
    "select_on_canvas",
  ]) {
    const tool = tools.find((t) => t.name === surgicalName);
    assert.ok(tool, `surgical tool ${surgicalName} must be present`);
    assert.equal(
      tool._meta?.ui?.resourceUri,
      undefined,
      `surgical tool ${surgicalName} must NOT attach _meta.ui.resourceUri`,
    );
  }

  for (const appToolName of ["app_pick_brainstorm_option", "app_add_canvas_annotation"]) {
    const tool = tools.find((t) => t.name === appToolName);
    assert.ok(tool, `app-only tool ${appToolName} must be registered`);
    assert.deepEqual(tool._meta?.ui?.visibility, ["app"], `${appToolName} must have visibility: ["app"]`);
    assert.equal(tool._meta?.ui?.resourceUri, undefined, `${appToolName} must not set resourceUri`);
  }

  console.log("  ✓ Streamable HTTP resources/list, resources/read, and tools/list metadata verified");
}

async function testMockServerCompatAndToolDispatch() {
  type Handler = (args: Record<string, unknown>, extra: Record<string, unknown>) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const configs = new Map<string, Record<string, unknown>>();

  // Mock McpServer intentionally omitting `registerResource`
  const mockServer = {
    registerTool: (name: string, config: Record<string, unknown>, handler: Handler) => {
      handlers.set(name, handler);
      configs.set(name, config);
    },
  } as unknown as McpServer;

  // Prepare realistic canvas state for `open_canvas` and app-only mutation round-trips
  let state = createEmptyCanvas();
  const pageTree: DesignNode = {
    id: "root-hero",
    type: "frame",
    name: "Root",
    style: {
      display: "flex",
      flexDirection: "column",
      padding: { top: 32, right: 32, bottom: 32, left: 32 },
      background: "#FFFFFF",
    },
    children: [
      {
        id: "hero-title",
        type: "text",
        name: "Headline",
        style: { fontSize: 40, foreground: "#111111" },
        content: { text: "Design at the speed of thought" },
      },
    ],
  };
  const artboard: ArtboardItem = {
    id: "ab-hero",
    kind: "artboard",
    x: 100,
    y: 120,
    width: 1280,
    height: 800,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Landing Hero",
    pageTree,
  };
  state.items.push(artboard);

  const pvo = applyCanvasAgentOperations(state, [
    {
      type: "present_visual_options",
      prompt: "Explore hero layout directions",
      options: [
        {
          id: "opt-split",
          label: "Option A",
          title: "Split Editorial",
          summary: "Left headline with right interactive preview.",
          code: { language: "html", content: "<main>Split Hero</main>" },
        },
        {
          id: "opt-center",
          label: "Option B",
          title: "Centered Focal",
          summary: "Centered typographic stack with crisp callout.",
          code: { language: "html", content: "<main>Centered Hero</main>" },
        },
      ],
    },
  ]);
  assert.equal(pvo.errors.length, 0);
  state = pvo.state;
  const directionId = pvo.presentVisualOptionsResult!.directionId;

  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  registerStudioOsMcpTools(mockServer, () => ({
    apiBase: "https://studio-os.io",
    headers: { Authorization: "Bearer sos_live_proof" },
    defaultProjectId: "proj-canvas-1",
    dispatch: async (path, init) => {
      const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      calls.push({ path, body });

      if (path === "/api/agent/canvas" && body.action === "get") {
        return new Response(
          JSON.stringify({
            projectId: "proj-canvas-1",
            projectName: "Studio Flagship",
            revision: 12,
            canvasState: state,
            summary: {
              itemCount: state.items.length,
              activeBreakpoint: state.activeBreakpoint,
              selection: state.selection,
            },
            canvasUrl: "https://studio-os.io/canvas?project=studio-flagship",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (path === "/api/agent/canvas" && body.action === "present_visual_options") {
        const op = {
          ...body,
          type: "present_visual_options",
        } as Parameters<typeof applyCanvasAgentOperations>[1][number];
        const applied = applyCanvasAgentOperations(state, [op]);
        assert.equal(applied.errors.length, 0, applied.errors.join("; "));
        assert.ok(applied.presentVisualOptionsResult, "presentVisualOptionsResult returned");
        state = applied.state;
        const pvoRes = applied.presentVisualOptionsResult;
        return new Response(
          JSON.stringify({
            ok: true,
            projectId: "proj-canvas-1",
            revision: 14,
            unchanged: false,
            rebased: false,
            warnings: applied.warnings,
            directionId: pvoRes.directionId,
            status: pvoRes.status,
            optionItems: pvoRes.optionItems,
            canvasUrl: `https://studio-os.io/canvas?project=studio-flagship&direction=${pvoRes.directionId}`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (path === "/api/agent/canvas" && body.action === "write") {
        const ops = (body.operations ?? []) as Parameters<typeof applyCanvasAgentOperations>[1];
        const applied = applyCanvasAgentOperations(state, ops);
        assert.equal(applied.errors.length, 0, applied.errors.join("; "));
        state = applied.state;
        return new Response(
          JSON.stringify({
            ok: true,
            projectId: "proj-canvas-1",
            revision: 13,
            appliedCount: applied.applied.length,
            applied: applied.applied,
            persisted: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  }));

  assert.equal(
    handlers.size,
    MCP_TOOL_COUNTS.total,
    `mock server without registerResource still registers all ${MCP_TOOL_COUNTS.total} tools`,
  );

  // 1. Test `open_canvas` fallback text + structuredContent + mcp-app-canvas normalization
  const openRes = (await handlers.get("open_canvas")!(
    {
      itemId: "ab-hero",
      nodeId: "hero-title",
      directionId,
      mode: "brainstorm",
    },
    {},
  )) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent: Record<string, unknown>;
  };
  assert.notEqual(openRes.isError, true);
  assert.equal(calls[0]?.path, "/api/agent/canvas");
  assert.equal(calls[0]?.body.action, "get");
  const expectedUrl = `https://studio-os.io/canvas?project=studio-flagship&item=ab-hero&node=hero-title&direction=${directionId}`;
  assert.ok(openRes.content[0]?.text.includes(expectedUrl), "fallback text includes deep-linked canvasUrl");
  assert.equal(openRes.structuredContent.projectName, "Studio Flagship");
  assert.equal(openRes.structuredContent.revision, 12);
  assert.equal(openRes.structuredContent.mode, "brainstorm");
  assert.equal(openRes.structuredContent.canvasUrl, expectedUrl);

  const normalized = normalizeToolPayload(openRes);
  assert.equal(normalized.projectId, "proj-canvas-1");
  assert.equal(normalized.projectName, "Studio Flagship");
  assert.equal(normalized.canvasUrl, expectedUrl);
  assert.equal(normalized.selection.itemId, "ab-hero");
  assert.equal(normalized.selection.nodeId, "hero-title");
  assert.equal(normalized.activeDirectionId, directionId);
  assert.equal(normalized.options.length, 2);
  assert.ok(normalized.items.some((i) => i.id === "ab-hero" && i.pageTree?.id === "root-hero"));

  // 2. Test `app_pick_brainstorm_option`
  const pickRes = (await handlers.get("app_pick_brainstorm_option")!(
    {
      directionId,
      optionId: "opt-split",
    },
    {},
  )) as { isError?: boolean };
  assert.notEqual(pickRes.isError, true);
  const pickedDir = state.agentDirections?.find((d) => d.id === directionId);
  assert.equal(pickedDir?.status, "picked");
  assert.equal(pickedDir?.pickedOptionId, "opt-split");
  assert.ok(pickedDir?.pickedOptionMessageId, "pickedOptionMessageId resolved automatically");

  // 3. Test `app_add_canvas_annotation` (comment + quantized sketch + raw-points sketch)
  const commentRes = (await handlers.get("app_add_canvas_annotation")!(
    {
      kind: "comment",
      x: 180,
      y: 200,
      text: "Tighten hero spacing here",
      targetItemId: "ab-hero",
      targetNodeId: "hero-title",
    },
    {},
  )) as { isError?: boolean };
  assert.notEqual(commentRes.isError, true);
  const addedComment = state.items.find(
    (it) => it.kind === "note" && it.variant === "comment" && it.text === "Tighten hero spacing here",
  );
  assert.ok(addedComment, "comment NoteItem persisted to canvas state");

  const sketchRes = (await handlers.get("app_add_canvas_annotation")!(
    {
      kind: "sketch",
      targetItemId: "ab-hero",
      x: 20,
      y: 40,
      width: 140,
      height: 80,
      stroke: {
        id: "stroke-redline-1",
        points: [10, 10, 80, 30, 120, 60],
        color: "#DC2626",
        strokeWidth: 2.5,
        style: "pen",
      },
    },
    {},
  )) as { isError?: boolean };
  assert.notEqual(sketchRes.isError, true);

  const rawPointsSketchRes = (await handlers.get("app_add_canvas_annotation")!(
    {
      kind: "sketch",
      points: [
        { x: 500, y: 500 },
        { x: 540, y: 530 },
        { x: 580, y: 510 },
      ],
      color: "#4B57DB",
      strokeWidth: 3,
      style: "marker",
      name: "Callout Arrow",
    },
    {},
  )) as { isError?: boolean };
  assert.notEqual(rawPointsSketchRes.isError, true);

  const sketches = state.items.filter((it) => it.kind === "sketch");
  assert.equal(sketches.length, 2, "both quantized and raw-points sketches persisted cleanly");

  // 4. Test `select_on_canvas` accepts itemId/nodeId aliases used by mcp-app-canvas
  const selectRes = (await handlers.get("select_on_canvas")!(
    { itemId: "ab-hero", nodeId: "hero-title" },
    {},
  )) as { isError?: boolean };
  assert.notEqual(selectRes.isError, true);
  const selectCall = calls.find((c) => c.path === "/api/agent/presence");
  assert.equal(selectCall?.body.activeItemId, "ab-hero");
  assert.equal(selectCall?.body.selectedNodeId, "hero-title");

  // 5. Test `present_visual_options` includes renderable previews (DesignNode tree + HTML code)
  const optionTree: DesignNode = {
    id: "opt-root-editorial",
    type: "frame",
    name: "Editorial Hero",
    style: {
      display: "flex",
      flexDirection: "column",
      padding: { top: 48, right: 48, bottom: 48, left: 48 },
      background: "#F9FAFB",
      gap: 16,
    },
    children: [
      {
        id: "opt-editorial-hero-sec",
        type: "frame",
        name: "Hero Section",
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 16,
          padding: { top: 48, right: 48, bottom: 48, left: 48 },
        },
        children: [
          {
            id: "opt-editorial-h1",
            type: "text",
            name: "Headline",
            style: { fontSize: 44, fontWeight: 700, foreground: "#111827" },
            content: { text: "Craft interfaces at canvas speed" },
          },
          {
            id: "opt-editorial-cta",
            type: "button",
            name: "Primary CTA",
            style: { background: "#111827", foreground: "#FFFFFF", borderRadius: 8 },
            content: { label: "Start designing" },
          },
        ],
      },
    ],
  };

  const pvoToolRes = (await handlers.get("present_visual_options")!(
    {
      prompt: "Compare hero directions with renderable previews",
      options: [
        {
          id: "opt-editorial",
          label: "Option A",
          title: "Minimal Editorial",
          summary: "Crisp typographic hero built with DesignNode IR.",
          tradeoffs: "Lower visual density above the fold.",
          tree: optionTree,
        },
        {
          id: "opt-interactive-html",
          label: "Option B",
          title: "Interactive Split",
          summary: "Live HTML/CSS preview with interactive split surface.",
          tradeoffs: "Requires code export before node-level edits.",
          code: {
            language: "html",
            content:
              "<!doctype html><html><body><main><h1>Interactive Split Preview</h1></main></body></html>",
            width: 720,
            height: 480,
          },
        },
      ],
    },
    {},
  )) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent: {
      directionId: string;
      status: string;
      optionItems: Array<{ optionId: string; itemId: string; kind: string }>;
      activeBrainstorm: {
        id: string;
        prompt: string | null;
        status: string;
        options: Array<{
          id: string;
          label: string;
          title: string;
          summary: string;
          tradeoffs?: string;
          artifactItemId: string;
        }>;
      };
      items: Array<Record<string, unknown>>;
    };
  };
  assert.notEqual(pvoToolRes.isError, true, pvoToolRes.content[0]?.text);

  // Text contract preserved 100%
  const parsedText = JSON.parse(pvoToolRes.content[0]?.text ?? "{}") as {
    ok?: boolean;
    directionId?: string;
    status?: string;
    optionItems?: Array<{ itemId: string; optionId: string }>;
    canvasUrl?: string;
  };
  assert.equal(parsedText.ok, true);
  assert.equal(parsedText.status, "options_ready");
  assert.equal(parsedText.optionItems?.length, 2);
  assert.ok(parsedText.canvasUrl?.includes(parsedText.directionId ?? ""));

  // structuredContent carries activeBrainstorm + renderable items matched to artifactItemId
  const sc = pvoToolRes.structuredContent;
  assert.equal(sc.activeBrainstorm.id, parsedText.directionId);
  assert.equal(sc.activeBrainstorm.prompt, "Compare hero directions with renderable previews");
  assert.equal(sc.activeBrainstorm.options.length, 2);
  assert.equal(sc.items.length, 2);

  const artboardOpt = sc.activeBrainstorm.options[0]!;
  const codeOpt = sc.activeBrainstorm.options[1]!;
  const rawArtboardItem = sc.items.find((it) => it.id === artboardOpt.artifactItemId);
  const rawCodeItem = sc.items.find((it) => it.id === codeOpt.artifactItemId);
  assert.ok(rawArtboardItem, "artboard structuredContent item matched to artifactItemId");
  assert.equal(rawArtboardItem.kind, "artboard");
  assert.equal(typeof rawArtboardItem.previewHtml, "string");
  assert.ok(
    (rawArtboardItem.previewHtml as string).includes("Craft interfaces at canvas speed"),
    "artboard previewHtml contains rendered DesignNode text",
  );
  assert.doesNotMatch(
    rawArtboardItem.previewHtml as string,
    /<script\b[^>]*\bsrc\s*=/i,
    "artboard previewHtml must have zero external script tags",
  );
  assert.equal(
    (rawArtboardItem.pageTree as Record<string, unknown> | undefined)?.id,
    "opt-root-editorial",
    "artboard item includes compact pageTree snippet",
  );

  assert.ok(rawCodeItem, "code structuredContent item matched to artifactItemId");
  assert.equal(rawCodeItem.kind, "code");
  assert.equal(rawCodeItem.language, "html");
  assert.ok(
    (rawCodeItem.content as string).includes("Interactive Split Preview"),
    "code item preserves HTML content",
  );

  // normalizeToolPayload produces real artboard & code items with option metadata (no kind: "option" fallback)
  const normalizedPvo = normalizeToolPayload(pvoToolRes);
  assert.equal(normalizedPvo.activeDirectionId, parsedText.directionId);
  assert.equal(normalizedPvo.items.length, 2);
  assert.equal(
    normalizedPvo.items.filter((it) => it.kind === "option").length,
    0,
    "present_visual_options must not fall back to placeholder kind: option cards",
  );

  const normArtboard = normalizedPvo.items.find((it) => it.id === artboardOpt.artifactItemId);
  assert.ok(normArtboard);
  assert.equal(normArtboard.kind, "artboard");
  assert.ok(normArtboard.previewHtml?.includes("Craft interfaces at canvas speed"));
  assert.equal(normArtboard.pageTree?.id, "opt-root-editorial");
  assert.equal(normArtboard.option?.id, "opt-editorial");
  assert.equal(normArtboard.option?.summary, "Crisp typographic hero built with DesignNode IR.");
  assert.equal(normArtboard.option?.tradeoffs, "Lower visual density above the fold.");

  const normCode = normalizedPvo.items.find((it) => it.id === codeOpt.artifactItemId);
  assert.ok(normCode);
  assert.equal(normCode.kind, "code");
  assert.ok(normCode.previewHtml?.includes("Interactive Split Preview"));
  assert.ok(normCode.codeContent?.includes("Interactive Split Preview"));
  assert.equal(normCode.option?.id, "opt-interactive-html");
  assert.equal(
    normCode.option?.summary,
    "Live HTML/CSS preview with interactive split surface.",
  );

  // Partial / incomplete DesignNode falls back safely without throwing
  const partialFallbackRes = buildPresentVisualOptionsMcpResult({
    apiResult: {
      ok: true,
      directionId: "dir-partial-1",
      status: "options_ready",
      optionItems: [
        {
          optionId: "opt-partial",
          label: "Option A",
          title: "Partial Node Option",
          itemId: "ab-partial-1",
          kind: "artboard",
          x: 120,
          y: 120,
          width: 1440,
          height: 900,
        },
      ],
      canvasUrl: "https://studio-os.io/canvas?project=proj-canvas-1&direction=dir-partial-1",
    },
    options: [
      {
        id: "opt-partial",
        label: "Option A",
        title: "Partial Node Option",
        summary: "Fallback preview when tree is partial.",
        tree: { type: "frame", children: [{ content: { text: "Partial Headline" } }] },
      },
    ],
    prompt: "Partial tree test",
    resolvedProjectId: "proj-canvas-1",
  });
  const partialItem = (partialFallbackRes.structuredContent.items as Array<Record<string, unknown>>)[0]!;
  assert.equal(partialItem.kind, "artboard");
  assert.ok(
    typeof partialItem.previewHtml === "string" &&
      partialItem.previewHtml.includes("Partial Node Option") &&
      partialItem.previewHtml.includes("Partial Headline"),
    "partial node safely renders static HTML fallback preview",
  );

  console.log("  ✓ Mock McpServer compatibility, open_canvas payload, present_visual_options previews, and app-only tool dispatch verified");
}

async function testOpenCanvasZeroArgDiscoveryAndEmptyProjects() {
  type Handler = (args: Record<string, unknown>, extra: Record<string, unknown>) => Promise<unknown>;

  // 1. Zero-arg discovery with multiple projects picks highest updatedAt + real name + populates projects
  {
    const handlers = new Map<string, Handler>();
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const mockServer = {
      registerTool: (name: string, _config: Record<string, unknown>, handler: Handler) => {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;

    const state = createEmptyCanvas();
    registerStudioOsMcpTools(mockServer, () => ({
      apiBase: "https://studio-os.io",
      headers: { Authorization: "Bearer sos_user_token" },
      // Deliberately omit defaultProjectId to test zero-arg discovery
      dispatch: async (path, init) => {
        const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
        calls.push({ path, body });

        if (path === "/api/agent/projects") {
          return new Response(
            JSON.stringify({
              projects: [
                {
                  id: "proj-older",
                  name: "Legacy Marketing",
                  slug: "legacy-marketing",
                  updatedAt: 1000,
                },
                {
                  id: "proj-newest",
                  name: "Atelier Design System",
                  slug: "atelier-design-system",
                  updatedAt: 5000,
                },
                {
                  id: "proj-middle",
                  name: "Checkout Flow",
                  slug: "checkout-flow",
                  updatedAt: 2500,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        if (path === "/api/agent/canvas" && body.action === "get") {
          assert.equal(
            body.projectId,
            "proj-newest",
            "zero-arg open_canvas must pick the project with highest updatedAt",
          );
          // Notice /api/agent/canvas does NOT return projectName in production
          return new Response(
            JSON.stringify({
              projectId: "proj-newest",
              revision: 4,
              canvasState: state,
              summary: { itemCount: 0, activeBreakpoint: "desktop", selection: state.selection },
              canvasUrl: "https://studio-os.io/canvas?project=atelier-design-system",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    }));

    const res = (await handlers.get("open_canvas")!({}, {})) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
      structuredContent: {
        projectId: string | null;
        projectName: string;
        projects?: Array<{ id: string; name: string; slug?: string; updatedAt?: number }>;
      };
    };

    assert.notEqual(res.isError, true);
    assert.equal(calls[0]?.path, "/api/agent/projects");
    assert.equal(calls[1]?.path, "/api/agent/canvas");
    assert.equal(res.structuredContent.projectId, "proj-newest");
    assert.equal(res.structuredContent.projectName, "Atelier Design System");
    assert.doesNotMatch(
      res.structuredContent.projectName,
      /^Project /,
      "projectName must use real project name rather than Project <id> fallback",
    );
    assert.ok(
      res.content[0]?.text.includes("Atelier Design System"),
      "fallback text includes real project name",
    );
    assert.equal(res.structuredContent.projects?.length, 3);

    const normalized = normalizeToolPayload(res);
    assert.equal(normalized.projectId, "proj-newest");
    assert.equal(normalized.projectName, "Atelier Design System");
    assert.deepEqual(normalized.projects, [
      { id: "proj-older", name: "Legacy Marketing", slug: "legacy-marketing" },
      { id: "proj-newest", name: "Atelier Design System", slug: "atelier-design-system" },
      { id: "proj-middle", name: "Checkout Flow", slug: "checkout-flow" },
    ]);
  }

  // 2. Zero-arg discovery with 0 projects returns graceful non-error empty result
  {
    const handlers = new Map<string, Handler>();
    const mockServer = {
      registerTool: (name: string, _config: Record<string, unknown>, handler: Handler) => {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;

    registerStudioOsMcpTools(mockServer, () => ({
      apiBase: "https://studio-os.io",
      headers: { Authorization: "Bearer sos_empty_user" },
      dispatch: async (path) => {
        if (path === "/api/agent/projects") {
          return new Response(JSON.stringify({ projects: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new Error(`Unexpected call to ${path} when user has 0 projects`);
      },
    }));

    const emptyRes = (await handlers.get("open_canvas")!({}, {})) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
      structuredContent: Record<string, unknown>;
    };

    assert.notEqual(emptyRes.isError, true, "0 projects open_canvas must be non-error");
    assert.equal(
      emptyRes.content[0]?.text,
      "No Studio OS projects found. Create a project at https://studio-os.io/home first.",
    );
    assert.equal(emptyRes.structuredContent.projectId, null);
    assert.equal(emptyRes.structuredContent.projectName, "Studio OS Canvas");
    assert.equal(emptyRes.structuredContent.canvasUrl, "https://studio-os.io/home");
    assert.deepEqual(emptyRes.structuredContent.items, []);
    assert.deepEqual(emptyRes.structuredContent.projects, []);

    const normalizedEmpty = normalizeToolPayload(emptyRes);
    assert.equal(normalizedEmpty.projectId, null);
    assert.equal(normalizedEmpty.projectName, "Studio OS Canvas");
    assert.deepEqual(normalizedEmpty.projects, []);
    assert.deepEqual(normalizedEmpty.items, []);
  }

  console.log("  ✓ Zero-arg open_canvas discovery, real project names, empty-projects fallback, and payload normalization verified");
}

async function main() {
  console.log("Running mcp-apps-canvas proof...");
  await testStreamableHttpResourcesAndToolMetadata();
  await testMockServerCompatAndToolDispatch();
  await testOpenCanvasZeroArgDiscoveryAndEmptyProjects();
  console.log("mcp-apps-canvas proof passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
