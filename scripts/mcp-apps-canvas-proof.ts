/**
 * Proof gate — Task 1.4: MCP Apps (`ui://studio-os/canvas`), `open_canvas`,
 * and app-only annotation / brainstorm-pick tools wired into `/api/mcp`.
 *
 * Run: npm run proof:mcp-apps-canvas
 */
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { handleStudioOsMcpHttpRequest } from "../lib/agent/mcp-http-server";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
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
    _meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
  }>;
  assert.equal(tools.length, 37, "tools/list must expose 37 tools (35 model-facing + 2 app-only)");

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

  assert.equal(handlers.size, 37, "mock server without registerResource still registers all 37 tools");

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

  console.log("  ✓ Mock McpServer compatibility, open_canvas payload, and app-only tool dispatch verified");
}

async function main() {
  console.log("Running mcp-apps-canvas proof...");
  await testStreamableHttpResourcesAndToolMetadata();
  await testMockServerCompatAndToolDispatch();
  console.log("mcp-apps-canvas proof passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
