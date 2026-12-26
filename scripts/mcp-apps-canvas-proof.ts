/**
 * Proof gate — Task 1.4: MCP Apps (`ui://studio-os/canvas`), `open_canvas`,
 * and app-only annotation / brainstorm-pick tools wired into `/api/mcp`.
 *
 * Run: npm run proof:mcp-apps-canvas
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Window } from "happy-dom";
import { applyCanvasAgentOperations, getSavedBrainstormPick } from "../lib/agent/canvas-agent-ops";
import {
  buildOpenCanvasResult,
  buildPresentVisualOptionsMcpResult,
  studioCanvasResourceMeta,
} from "../lib/agent/mcp-app-tools";
import { dispatchStudioAgentRoute } from "../lib/agent/mcp-inprocess-dispatch";
import { handleStudioOsMcpHttpRequest } from "../lib/agent/mcp-http-server";
import { cloudTools } from "../lib/agent/mcp-cloud-tools";
import {
  FULL_ONLY_MCP_MODEL_TOOLS,
  MCP_TOOL_COUNTS,
  MCP_TOOL_COUNTS_BY_PROFILE,
  registerStudioOsMcpTools,
} from "../lib/agent/mcp-tool-registry";
import {
  STUDIO_CANVAS_APP_HTML,
  STUDIO_CANVAS_APP_MIME_TYPE,
  STUDIO_CANVAS_APP_URI,
} from "../lib/mcp-apps/studio-canvas-app-html";
import { createEmptyCanvas, type ArtboardItem } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";
import { OptionPicker } from "../packages/mcp-app-canvas/src/option-picks";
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
  options?: { url?: string; headers?: Record<string, string> },
): Promise<JsonRpcResponse> {
  const req = new Request(options?.url ?? "https://studio-os.test/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(options?.headers ?? {}),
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
  // Verify studioCanvasResourceMeta(origin) emits frameDomains alongside empty connect/resourceDomains
  const meta = studioCanvasResourceMeta("https://studio-os.io");
  assert.deepEqual(meta["openai/widgetCSP"].frame_domains, meta.ui.csp.frameDomains);
  assert.deepEqual(meta.ui.csp.frameDomains, ["https://studio-os.io"]);
  assert.deepEqual(meta.ui.csp.connectDomains, []);
  assert.deepEqual(meta.ui.csp.resourceDomains, []);
  assert.equal(meta.ui.prefersBorder, true);
  assert.deepEqual(
    studioCanvasResourceMeta("https://studio-os.io/some/path").ui.csp.frameDomains,
    ["https://studio-os.io"],
    "studioCanvasResourceMeta normalizes URLs to exact origin",
  );
  assert.deepEqual(
    studioCanvasResourceMeta("javascript:alert(1)").ui.csp.frameDomains,
    [],
    "studioCanvasResourceMeta rejects non-HTTP origins",
  );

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
    _meta?: {
      ui?: {
        csp?: {
          connectDomains?: string[];
          resourceDomains?: string[];
          frameDomains?: string[];
        };
        prefersBorder?: boolean;
      };
    };
  }>;
  const canvasResource = resources.find((r) => r.uri === STUDIO_CANVAS_APP_URI);
  assert.ok(canvasResource, `resources/list must include ${STUDIO_CANVAS_APP_URI}`);
  assert.equal(canvasResource.mimeType, STUDIO_CANVAS_APP_MIME_TYPE);
  assert.deepEqual(canvasResource._meta?.ui?.csp?.connectDomains, []);
  assert.deepEqual(canvasResource._meta?.ui?.csp?.resourceDomains, []);
  assert.ok(
    Array.isArray(canvasResource._meta?.ui?.csp?.frameDomains) &&
      canvasResource._meta.ui.csp.frameDomains.length === 1 &&
      /^https?:\/\//.test(canvasResource._meta.ui.csp.frameDomains[0] ?? ""),
    "resources/list must include canonical origin in _meta.ui.csp.frameDomains",
  );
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
    _meta?: {
      ui?: {
        csp?: {
          connectDomains?: string[];
          resourceDomains?: string[];
          frameDomains?: string[];
        };
        prefersBorder?: boolean;
      };
    };
  }>;
  assert.equal(contents.length, 1);
  assert.equal(contents[0]?.uri, STUDIO_CANVAS_APP_URI);
  assert.equal(contents[0]?.mimeType, STUDIO_CANVAS_APP_MIME_TYPE);
  assert.deepEqual(contents[0]?._meta?.ui?.csp?.connectDomains, []);
  assert.deepEqual(contents[0]?._meta?.ui?.csp?.resourceDomains, []);
  assert.deepEqual(
    contents[0]?._meta?.ui?.csp?.frameDomains,
    canvasResource._meta?.ui?.csp?.frameDomains,
    "resources/read must match resources/list frameDomains",
  );
  assert.equal(contents[0]?._meta?.ui?.prefersBorder, true);

  const html = contents[0]?.text ?? "";
  assert.ok(html.includes("<!doctype html>"), "resource HTML must be a full HTML document");
  assert.ok(html.includes("<script>"), "resource HTML must inline its app script");
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i, "resource HTML must have zero external <script src= tags");
  assert.ok(
    html.includes("sos-live-frame") && STUDIO_CANVAS_APP_HTML.includes("sos-live-frame"),
    "built MCP App bundle must contain sos-live-frame",
  );
  assert.ok(
    html.includes("app_create_embed_ticket"),
    "built MCP App bundle must invoke app_create_embed_ticket",
  );
  assert.match(
    html,
    /Open full editor (?:↗|\\u2197)/,
    "built MCP App bundle must include Open full editor ↗",
  );
  assert.ok(
    html.includes("studio-os:canvas-ready") && html.includes("studio-os:embed-error"),
    "built MCP App bundle must wait for canvas-ready and handle embed-error",
  );
  assert.ok(
    html.includes("Selection cleared on Studio OS canvas"),
    "built MCP App bundle must emit explicit model context reset on deselection",
  );
  assert.ok(
    !html.includes("?ticket=") && !STUDIO_CANVAS_APP_HTML.includes("?ticket="),
    "built MCP App bundle must NEVER put ?ticket= in an iframe src",
  );

  const listToolsRes = await postMcpRpc("tools/list", {}, 4);
  assert.equal(listToolsRes.error, undefined, listToolsRes.error?.message);
  const tools = (listToolsRes.result?.tools ?? []) as Array<{
    name: string;
    _meta?: {
      ui?: { resourceUri?: string; visibility?: string[] };
      "openai/outputTemplate"?: string;
      "openai/widgetAccessible"?: boolean;
      "com.google.antigravity/ui"?: {
        entrypoints?: Array<{ type: string; title: string }>;
      };
    };
  }>;
  assert.equal(
    tools.length,
    MCP_TOOL_COUNTS.total,
    `compact tools/list must expose ${MCP_TOOL_COUNTS.total} tools (${MCP_TOOL_COUNTS.modelFacing} model-facing + ${MCP_TOOL_COUNTS.appOnly} app-only)`,
  );

  for (const fullOnlyName of FULL_ONLY_MCP_MODEL_TOOLS) {
    assert.equal(
      tools.find((t) => t.name === fullOnlyName),
      undefined,
      `compact default tools/list must omit full-only tool ${fullOnlyName}`,
    );
  }

  const expectedCompactUiTools = [
    "open_canvas",
    "create_project",
    "present_visual_options",
    "submit_design",
    "generate_screen",
    "get_render",
  ].sort();

  const actualUiTools = tools
    .filter((t) => t._meta?.ui?.resourceUri === STUDIO_CANVAS_APP_URI)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(
    actualUiTools,
    expectedCompactUiTools,
    "exactly the 6 compact model-facing UI tools must carry _meta.ui.resourceUri",
  );

  for (const name of ["open_canvas", "create_project"]) {
    const meta = tools.find((tool) => tool.name === name)?._meta;
    assert.equal(meta?.["openai/outputTemplate"], STUDIO_CANVAS_APP_URI);
    assert.equal(meta?.["openai/widgetAccessible"], true);
  }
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

  for (const surgicalName of ["patch_node", "write_canvas", "select_on_canvas"]) {
    const tool = tools.find((t) => t.name === surgicalName);
    assert.ok(tool, `compact surgical tool ${surgicalName} must be present`);
    assert.equal(
      tool._meta?.ui?.resourceUri,
      undefined,
      `surgical tool ${surgicalName} must NOT attach _meta.ui.resourceUri`,
    );
  }

  for (const appToolName of [
    "app_create_embed_ticket",
    "app_pick_brainstorm_option",
    "app_add_canvas_annotation",
  ]) {
    const tool = tools.find((t) => t.name === appToolName);
    assert.ok(tool, `app-only tool ${appToolName} must be registered`);
    assert.deepEqual(tool._meta?.ui?.visibility, ["app"], `${appToolName} must have visibility: ["app"]`);
    assert.equal(tool._meta?.ui?.resourceUri, undefined, `${appToolName} must not set resourceUri`);
  }

  const pickToolMeta = tools.find((t) => t.name === "app_pick_brainstorm_option")?._meta;
  const ticketToolMeta = tools.find((t) => t.name === "app_create_embed_ticket")?._meta;
  assert.deepEqual(
    ticketToolMeta,
    pickToolMeta,
    "app_create_embed_ticket must have the exact same app-only visibility metadata as app_pick_brainstorm_option",
  );

  // Full compatibility mode via ?tools=full and X-Studio-OS-Tools: full header
  const fullToolsRes = await postMcpRpc(
    "tools/list",
    {},
    4,
    { url: "https://studio-os.test/api/mcp?tools=full" },
  );
  assert.equal(fullToolsRes.error, undefined, fullToolsRes.error?.message);
  const fullTools = (fullToolsRes.result?.tools ?? []) as typeof tools;
  for (const profile of [tools, fullTools]) {
    for (const name of cloudTools) {
      assert.equal(profile.some((tool) => tool.name === name), process.env.STUDIO_CLOUD_ENABLED === "1",
        `${name} must only be available when cloud is enabled`);
    }
  }
  assert.equal(
    fullTools.length,
    MCP_TOOL_COUNTS_BY_PROFILE.full.total,
    `full tools/list must expose all ${MCP_TOOL_COUNTS_BY_PROFILE.full.total} tools`,
  );
  const actualFullUiTools = fullTools
    .filter((t) => t._meta?.ui?.resourceUri === STUDIO_CANVAS_APP_URI)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(
    actualFullUiTools,
    [...expectedCompactUiTools, "generate_screen_set"].sort(),
    "full profile exposes all 6 UI tools with _meta.ui.resourceUri",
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
    const tool = fullTools.find((t) => t.name === surgicalName);
    assert.ok(tool, `full-mode surgical tool ${surgicalName} must be present`);
    assert.equal(tool._meta?.ui?.resourceUri, undefined);
  }

  const headerFullRes = await postMcpRpc(
    "tools/list",
    {},
    5,
    { headers: { "X-Studio-OS-Tools": "full" } },
  );
  assert.equal(headerFullRes.error, undefined, headerFullRes.error?.message);
  const headerFullTools = (headerFullRes.result?.tools ?? []) as typeof tools;
  assert.equal(
    headerFullTools.length,
    MCP_TOOL_COUNTS_BY_PROFILE.full.total,
    "X-Studio-OS-Tools: full header exposes full compatibility toolset",
  );

  console.log("  ✓ Streamable HTTP resources/list, resources/read, and compact/full tools/list metadata verified");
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
            optionMessageId: pvoRes.optionMessageId,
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
            savedPick: getSavedBrainstormPick(state, ops),
            appliedCount: applied.applied.length,
            applied: applied.applied,
            persisted: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (path === "/api/embed/session") {
        assert.equal(body.hostKind, "mcp-app", "app_create_embed_ticket must pass hostKind: mcp-app");
        const proj = String(body.projectId ?? "");
        const slug = proj === "proj-canvas-1" ? "studio-flagship" : proj;
        const embedUrl = new URL("/embed/canvas", "https://studio-os.io");
        embedUrl.searchParams.set("project", slug);
        embedUrl.searchParams.set("host", "mcp-app");
        if (typeof body.itemId === "string") embedUrl.searchParams.set("item", body.itemId);
        return new Response(
          JSON.stringify({
            ticket: "sos_et_proof_ticket_123",
            expiresAt: Date.now() + 60_000,
            projectId: proj,
            projectSlug: slug,
            embedUrl: embedUrl.toString(),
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
  const round = pvo.presentVisualOptionsResult!.optionMessageId;
  assert.ok(round);
  assert.equal(normalized.options[0]?.optionMessageId, round);
  assert.equal((openRes.structuredContent.activeBrainstorm as { optionMessageId: string }).optionMessageId, round);
  assert.ok(normalized.items.some((i) => i.id === "ab-hero" && i.pageTree?.id === "root-hero"));

  // 2. Test `app_create_embed_ticket`
  const ticketRes = (await handlers.get("app_create_embed_ticket")!(
    {
      projectId: "proj-canvas-1",
      itemId: "ab-hero",
    },
    {},
  )) as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  assert.notEqual(ticketRes.isError, true, ticketRes.content[0]?.text);
  const parsedTicket = JSON.parse(ticketRes.content[0]?.text ?? "{}") as {
    ticket?: string;
    expiresAt?: number;
    embedUrl?: string;
    projectSlug?: string;
  };
  assert.equal(parsedTicket.ticket, "sos_et_proof_ticket_123");
  assert.equal(typeof parsedTicket.expiresAt, "number");
  assert.equal(parsedTicket.projectSlug, "studio-flagship");
  assert.equal(
    parsedTicket.embedUrl,
    "https://studio-os.io/embed/canvas?project=studio-flagship&host=mcp-app&item=ab-hero",
  );
  assert.ok(!parsedTicket.embedUrl?.includes("?ticket="));
  assert.ok(!parsedTicket.embedUrl?.includes("sos_et_"));

  // Verify in-process dispatch allows /api/embed/session while rejecting non-allowlisted routes
  const inProcessEmbedRes = await dispatchStudioAgentRoute(
    "https://studio-os.io",
    "/api/embed/session",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-canvas-1", hostKind: "mcp-app" }),
    },
  );
  assert.notEqual(
    inProcessEmbedRes.status,
    403,
    "/api/embed/session must be routed by dispatchStudioAgentRoute (not rejected as forbidden dispatch target)",
  );
  const forbiddenDispatchRes = await dispatchStudioAgentRoute(
    "https://studio-os.io",
    "/api/health",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
  );
  assert.equal(forbiddenDispatchRes.status, 403, "non-allowlisted route must stay forbidden");

  // 3. Exercise the fallback picker through the actual app tool and JSON-text response.
  const picker = new OptionPicker();
  picker.open(normalized.projectId, normalized.revision);
  const notices: string[] = [];
  const confirmed = await picker.save({
    getHostCapabilities: () => ({ serverTools: {}, message: {} }),
    callServerTool: async ({ name, arguments: args }) =>
      await handlers.get(name)!(args ?? {}, {}) as { content: Array<{ type: "text"; text: string }> },
    sendMessage: async (message) => {
      notices.push(JSON.stringify(message.content));
      return {};
    },
  }, normalized.options[0]!);
  assert.equal(confirmed?.revision, 13);
  assert.equal(confirmed?.pickedOptionMessageId, round);
  assert.equal(notices.length, 1);
  const pickedDir = state.agentDirections?.find((d) => d.id === directionId);
  assert.equal(pickedDir?.status, "picked");
  assert.equal(pickedDir?.pickedOptionId, "opt-split");
  assert.equal(pickedDir?.pickedOptionMessageId, round);
  const pickWrite = calls.find(({ body }) => body.action === "write");
  assert.equal(pickWrite?.body.expectedRevision, normalized.revision);
  assert.equal((pickWrite?.body.operations as Array<{ pickedOptionMessageId: string }>)[0]?.pickedOptionMessageId, round);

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
      optionMessageId: string;
      optionItems: Array<{ optionId: string; itemId: string; kind: string }>;
      activeBrainstorm: {
        id: string;
        optionMessageId: string;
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
    optionMessageId?: string;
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
  assert.ok(parsedText.optionMessageId);
  assert.equal(sc.optionMessageId, parsedText.optionMessageId);
  assert.equal(sc.activeBrainstorm.optionMessageId, parsedText.optionMessageId);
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
  assert.equal(normArtboard.option?.optionMessageId, sc.optionMessageId);
  assert.equal(normArtboard.option?.summary, "Crisp typographic hero built with DesignNode IR.");
  assert.equal(normArtboard.option?.tradeoffs, "Lower visual density above the fold.");

  const normCode = normalizedPvo.items.find((it) => it.id === codeOpt.artifactItemId);
  assert.ok(normCode);
  assert.equal(normCode.kind, "code");
  assert.ok(normCode.previewHtml?.includes("Interactive Split Preview"));
  assert.ok(normCode.codeContent?.includes("Interactive Split Preview"));
  assert.equal(normCode.option?.id, "opt-interactive-html");
  assert.equal(normCode.option?.optionMessageId, sc.optionMessageId);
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
      { id: "proj-older", name: "Legacy Marketing", slug: "legacy-marketing", updatedAt: 1000 },
      { id: "proj-newest", name: "Atelier Design System", slug: "atelier-design-system", updatedAt: 5000 },
      { id: "proj-middle", name: "Checkout Flow", slug: "checkout-flow", updatedAt: 2500 },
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
          return new Response(JSON.stringify({ projects: [], canCreateProject: true }), {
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
    assert.match(emptyRes.content[0]!.text, /create_project/);
    assert.match(emptyRes.content[0]!.text, /https:\/\/studio-os.io\/home/);
    assert.equal(emptyRes.structuredContent.canCreateProject, true);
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

async function testSavedOptionPicks() {
  const projectId = "studio-flagship";
  const directionId = "billing";
  const messages = ["old", "new"].map((id) => ({
    id, options: [{ id: "B", label: "B", title: id, artifactItemId: id }],
  }));
  function open(pickedOptionMessageId?: string) {
    return normalizeToolPayload(buildOpenCanvasResult({
      resolvedProjectId: projectId,
      apiBase: "https://studio-os.io",
      canvasResponse: {
        revision: 0,
        canvasState: {
          agentDirections: [{
            id: directionId, status: "picked", kind: "brainstorm", messages,
            pickedOptionId: "B", pickedOptionMessageId,
          }],
        },
      },
    }));
  }
  const payload = open("old");
  assert.equal(payload.revision, 0);
  assert.deepEqual(payload.options.map((o) => [o.optionMessageId, o.isPicked, o.isDimmed]), [
    ["old", true, false], ["new", false, false],
  ]);
  assert.equal(new Set(payload.items.map((it) => it.id)).size, 2);
  for (const round of [undefined, "invalid"]) {
    assert.equal(open(round).options.some((o) => o.isPicked), false);
  }

  const option = payload.options[1]!;
  const savedPick = { directionId, optionId: "B", pickedOptionMessageId: "new" };
  const ack = { ok: true, persisted: true, projectId, revision: 8, savedPick };
  const toolResult = (overrides = {}) => ({
    content: [{ type: "text" as const, text: JSON.stringify({ ...ack, ...overrides }) }],
  });
  const notifications: string[] = [];
  const picker = new OptionPicker();
  picker.open(projectId, 7);
  type Host = NonNullable<Parameters<OptionPicker["save"]>[0]>;
  const host: Host = {
    getHostCapabilities: () => ({ serverTools: {}, message: {} }),
    callServerTool: async (req) => {
      assert.equal(req.name, "app_pick_brainstorm_option");
      assert.deepEqual(req.arguments, { projectId, ...savedPick, expectedRevision: 7 });
      return toolResult();
    },
    sendMessage: async (msg) => {
      notifications.push(JSON.stringify(msg.content));
      return {};
    },
  };
  assert.equal(await picker.save(null, option), null);
  assert.equal(await picker.save({ ...host, getHostCapabilities: () => ({ message: {} }) }, option), null);
  assert.equal(await picker.save({ ...host, callServerTool: async () => { throw Error("offline"); } }, option), null);
  for (const result of [
    { ...toolResult(), isError: true },
    { content: [{ type: "text" as const, text: "not JSON" }] },
    toolResult({ ok: false }), toolResult({ errors: ["conflict"] }), toolResult({ persisted: false }),
    toolResult({ projectId: "another" }), toolResult({ revision: undefined }), toolResult({ revision: 6 }),
    toolResult({ savedPick: null }), toolResult({ savedPick: { ...savedPick, pickedOptionMessageId: "old" } }),
    toolResult({ savedPick: { ...savedPick, optionId: "A" } }),
    toolResult({ savedPick: { ...savedPick, directionId: "another" } }),
  ]) {
    assert.equal(await picker.save({ ...host, callServerTool: async () => result }, option), null);
  }
  const late = picker.save(host, option);
  picker.open("another", 0);
  assert.equal(await late, undefined);
  picker.open(projectId, 7);
  const superseded = picker.save(host, option);
  const current = picker.save(host, option);
  assert.equal(notifications.length, 0, "no optimistic host notification");
  assert.equal(await superseded, undefined);
  assert.equal((await current)?.revision, 8);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0]!, /option B, round new, project studio-flagship, revision 8/);
  const retry = { ...host, callServerTool: async () => toolResult({ persisted: false, unchanged: true }) };
  assert.equal((await picker.save(retry, option))?.revision, 8);
  picker.confirm(host, { ...savedPick, revision: 8 });
  picker.confirm(host, { ...savedPick, revision: 7 });
  assert.equal(notifications.length, 1, "idempotent retry, duplicate bridge and stale saves stay quiet");
  const annotated = new OptionPicker();
  annotated.open(projectId, 6);
  annotated.noteAnnotation(toolResult({ revision: 7 }));
  annotated.noteAnnotation(toolResult({ revision: 10 })); // Gap cannot silently skip another write.
  assert.equal((await annotated.save({ ...host, sendMessage: async () => ({}) }, option))?.revision, 8);
  const fresh = new OptionPicker();
  fresh.open(projectId, 0);
  assert.equal((await fresh.save(retry, option))?.revision, 8);
  assert.equal(notifications.length, 2, "a confirmed retry after a lost response still notifies");
  console.log("  ✓ Round-specific picks, stale replies, failure handling and confirmed retry notifications verified");
}

async function testCanvasStageLiveFrameHandshakeAndFallback() {
  const requireCjs = createRequire(import.meta.url);
  const happyWindow = new Window({ url: "https://sandbox.claudemcpcontent.com/" });

  const prevGlobals = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, value: unknown) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  for (const key of [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "HTMLIFrameElement",
    "HTMLDivElement",
    "HTMLButtonElement",
    "SVGElement",
    "Event",
    "MessageEvent",
    "MouseEvent",
    "PointerEvent",
    "WheelEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const) {
    const val = key === "window" ? happyWindow : (happyWindow as unknown as Record<string, unknown>)[key];
    if (val !== undefined) setGlobal(key, val);
  }
  setGlobal("self", happyWindow);
  setGlobal("navigator", happyWindow.navigator);
  setGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const scheduledTimers: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  const origSetTimeout = happyWindow.setTimeout;
  const origClearTimeout = happyWindow.clearTimeout;
  happyWindow.setTimeout = ((fn: () => void, delay = 0) => {
    const entry = { id: nextTimerId++, delay: Number(delay), fn, cleared: false };
    scheduledTimers.push(entry);
    return entry.id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof happyWindow.setTimeout;
  happyWindow.clearTimeout = ((id: unknown) => {
    const entry = scheduledTimers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  }) as typeof happyWindow.clearTimeout;

  const React = requireCjs("react") as typeof import("react");
  setGlobal("React", React);
  const { act } = React;
  const { createRoot } = requireCjs("react-dom/client") as typeof import("react-dom/client");
  const { CanvasStage } = await import("../packages/mcp-app-canvas/src/CanvasStage");

  const container = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);

  const stageRef = { current: null as HTMLDivElement | null };
  const sampleItems = [
    {
      id: "ab-1",
      kind: "artboard" as const,
      name: "Pricing",
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
      sectionNames: ["Hero", "Plans"],
    },
  ];

  const baseProps = {
    items: sampleItems,
    comments: [],
    sketches: [],
    selection: { itemId: null, nodeId: null },
    mode: "select" as const,
    pan: { x: 0, y: 0 },
    zoom: 1,
    stageRef,
    isSubmittingAnnotation: false,
    pickingOptionId: null,
    onPanZoomChange: () => {},
    onFitView: () => {},
    onSelect: () => {},
    onPickOption: () => {},
    onCommitSketch: async () => {},
    onCommitComment: async () => {},
    onExitOverlayMode: () => {},
  };

  try {
    // 1. Happy path: load -> postMessage to exact origin; embed-ready alone does NOT
    // cancel fallback timer until canvas-ready confirms sign-in succeeded; duplicate
    // embed-ready does NOT resend the single-use ticket.
    let readyCount = 0;
    let fallbackCount = 0;
    const pickedEvents: Array<{ directionId: string; optionId: string; label?: string; title?: string }> = [];
    const selectionEvents: Array<{ activeItemId: string | null; selectedNodeId: string | null }> = [];

    await act(async () => {
      root.render(
        React.createElement(CanvasStage, {
          ...baseProps,
          liveFrame: {
            embedUrl: "https://studio-os.io/embed/canvas?project=studio-flagship&host=mcp-app",
            ticket: "sos_et_live_test_1",
          },
          liveFrameTheme: "dark",
          onLiveFrameReady: () => {
            readyCount += 1;
          },
          onLiveFrameFallback: () => {
            fallbackCount += 1;
          },
          onLiveFrameSelectionChange: (sel) => {
            selectionEvents.push(sel);
          },
          onLiveFrameOptionPicked: (pick) => {
            pickedEvents.push(pick);
          },
        }),
      );
    });

    const iframe = container.querySelector("iframe.sos-live-frame") as unknown as HTMLIFrameElement | null;
    assert.ok(iframe, "CanvasStage must render <iframe class='sos-live-frame'> when liveFrame is set");
    assert.equal(
      iframe.getAttribute("src"),
      "https://studio-os.io/embed/canvas?project=studio-flagship&host=mcp-app",
    );
    assert.ok(!iframe.getAttribute("src")?.includes("ticket="), "iframe src must never include ticket");
    assert.equal(iframe.getAttribute("data-ready"), "false");

    const postedMessages: Array<{ data: Record<string, unknown>; targetOrigin: string }> = [];
    const mockFrameWindow = {
      postMessage(data: Record<string, unknown>, targetOrigin: string) {
        postedMessages.push({ data, targetOrigin });
      },
    };
    Object.defineProperty(iframe, "contentWindow", {
      value: mockFrameWindow,
      configurable: true,
    });

    // Fire iframe load event -> hands over ticket via postMessage to exact embed origin
    await act(async () => {
      iframe.dispatchEvent(new happyWindow.Event("load") as unknown as Event);
    });
    assert.equal(postedMessages.length, 1, "load must post studio-os:embed-init once");
    assert.equal(postedMessages[0]?.targetOrigin, "https://studio-os.io", "must target exact embed origin");
    assert.deepEqual(postedMessages[0]?.data, {
      type: "studio-os:embed-init",
      ticket: "sos_et_live_test_1",
      theme: "dark",
      hostKind: "mcp-app",
    });

    // Rogue origin messages must be ignored
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://evil.example",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:canvas-ready", projectId: "studio-flagship" },
        }),
      );
    });
    assert.equal(readyCount, 0, "rogue origin canvas-ready must be ignored");

    // embed-ready sends ticket once after mount, but keeps fallback active & data-ready="false"
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:embed-ready", projectId: "studio-flagship" },
        }),
      );
    });
    assert.equal(readyCount, 0, "embed-ready alone must NOT mark canvas ready before sign-in completes");
    assert.equal(iframe.getAttribute("data-ready"), "false");
    assert.equal(postedMessages.length, 2, "embed-ready posts ticket once after mount");
    const activeTimerAfterEmbedReady = scheduledTimers.find((t) => t.delay === 5000 && !t.cleared);
    assert.ok(activeTimerAfterEmbedReady, "5000ms fallback timer must remain active after embed-ready");

    // A second embed-ready (e.g. Retry handshake) must NOT resend the spent single-use ticket
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:embed-ready", projectId: "studio-flagship" },
        }),
      );
    });
    assert.equal(postedMessages.length, 2, "duplicate embed-ready must NOT resend spent ticket");

    // Legitimate canvas-ready marks iframe ready and clears 5s fallback timer
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:canvas-ready", projectId: "studio-flagship" },
        }),
      );
    });
    assert.equal(readyCount, 1, "valid canvas-ready marks frame ready");
    assert.equal(iframe.getAttribute("data-ready"), "true");
    assert.equal(fallbackCount, 0);
    assert.equal(activeTimerAfterEmbedReady.cleared, true, "canvas-ready clears 5s fallback timer");

    // Selection change + explicit empty selection (deselect) both forward to host callback
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:selection-changed", activeItemId: "ab-1", selectedNodeId: "node-1" },
        }),
      );
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: { type: "studio-os:selection-changed", activeItemId: null, selectedNodeId: null },
        }),
      );
    });
    assert.deepEqual(selectionEvents, [
      { activeItemId: "ab-1", selectedNodeId: "node-1" },
      { activeItemId: null, selectedNodeId: null },
    ]);

    // Only confirmed picks posted by the trusted frame reach the host.
    await act(async () => {
      for (const fields of [{}, { revision: 1 }, { pickedOptionMessageId: "m" }, { pickedOptionMessageId: "m", revision: -1 }]) {
        happyWindow.dispatchEvent(
          new happyWindow.MessageEvent("message", {
            origin: "https://studio-os.io",
            source: mockFrameWindow as unknown as typeof happyWindow,
            data: { type: "studio-os:option-picked", directionId: "dir-1", optionId: "opt-a", ...fields },
          }),
        );
      }
      assert.equal(pickedEvents.length, 0);
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: mockFrameWindow as unknown as typeof happyWindow,
          data: {
            type: "studio-os:option-picked",
            directionId: "dir-1",
            pickedOptionMessageId: "m",
            revision: 0,
            optionId: "opt-a",
            label: "Option A",
            title: "Editorial",
          },
        }),
      );
    });
    assert.deepEqual(pickedEvents, [
      { directionId: "dir-1", pickedOptionMessageId: "m", revision: 0, optionId: "opt-a", label: "Option A", title: "Editorial" },
    ]);

    // 2. Auth-error fallback path: rejected ticket emits embed-error and immediately falls back
    scheduledTimers.length = 0;
    const authFallbackReasons: string[] = [];
    await act(async () => {
      root.render(
        React.createElement(CanvasStage, {
          ...baseProps,
          liveFrame: {
            embedUrl: "https://studio-os.io/embed/canvas?project=rejected-proj&host=mcp-app",
            ticket: "sos_et_rejected_1",
          },
          onLiveFrameFallback: (reason) => {
            authFallbackReasons.push(reason);
          },
        }),
      );
    });
    const rejectedIframe = container.querySelector("iframe.sos-live-frame") as unknown as HTMLIFrameElement | null;
    assert.ok(rejectedIframe);
    const rejectedMockWin = { postMessage: () => {} };
    Object.defineProperty(rejectedIframe, "contentWindow", {
      value: rejectedMockWin,
      configurable: true,
    });
    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: rejectedMockWin as unknown as typeof happyWindow,
          data: { type: "studio-os:embed-ready", projectId: "rejected-proj" },
        }),
      );
      happyWindow.dispatchEvent(
        new happyWindow.MessageEvent("message", {
          origin: "https://studio-os.io",
          source: rejectedMockWin as unknown as typeof happyWindow,
          data: { type: "studio-os:embed-error", error: "Embed session ticket was rejected or expired." },
        }),
      );
    });
    assert.equal(rejectedIframe.getAttribute("data-ready"), "false");
    assert.deepEqual(authFallbackReasons, ["auth-error"]);

    // 3. Timeout fallback path: when canvas-ready never arrives within 5000ms, fallback fires and wireframe stays rendered
    scheduledTimers.length = 0;
    const fallbackReasons: string[] = [];
    await act(async () => {
      root.render(
        React.createElement(CanvasStage, {
          ...baseProps,
          liveFrame: {
            embedUrl: "https://studio-os.io/embed/canvas?project=proj-blocked&host=mcp-app",
            ticket: "sos_et_blocked_1",
          },
          onLiveFrameFallback: (reason) => {
            fallbackReasons.push(reason);
          },
        }),
      );
    });
    const fallbackTimer = scheduledTimers.find((t) => t.delay === 5000 && !t.cleared);
    assert.ok(fallbackTimer, "must arm a 5000ms fallback timer for live iframe ready handshake");

    await act(async () => {
      fallbackTimer.fn();
    });
    assert.deepEqual(fallbackReasons, ["timeout"]);

    // After parent clears liveFrame to null, iframe unmounts and wireframe stage remains intact
    await act(async () => {
      root.render(
        React.createElement(CanvasStage, {
          ...baseProps,
          liveFrame: null,
        }),
      );
    });
    assert.equal(container.querySelector("iframe.sos-live-frame"), null);
    assert.ok(
      container.querySelector('[data-item-id="ab-1"]') !== null,
      "wireframe stage must render unchanged on fallback",
    );
  } finally {
    await act(async () => {
      root.unmount();
    });
    happyWindow.setTimeout = origSetTimeout;
    happyWindow.clearTimeout = origClearTimeout;
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  }

  console.log("  ✓ CanvasStage live iframe handshake, exact-origin ticket postMessage, option-picked bridge, and 5s wireframe fallback verified");
}

async function main() {
  console.log("Running mcp-apps-canvas proof...");
  await testStreamableHttpResourcesAndToolMetadata();
  await testMockServerCompatAndToolDispatch();
  await testOpenCanvasZeroArgDiscoveryAndEmptyProjects();
  await testSavedOptionPicks();
  await testCanvasStageLiveFrameHandshakeAndFallback();
  console.log("mcp-apps-canvas proof passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
