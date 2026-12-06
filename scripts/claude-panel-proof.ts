import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { NextRequest } from "next/server";
import { STUDIO_OS_MCP_INSTRUCTIONS } from "@/lib/agent/mcp-tool-registry";
import { connectStudioTools, CLAUDE_PANEL_EXCLUDED_TOOLS, type StudioToolsConnection } from "@/lib/claude-panel/inprocess-tools";
import {
  buildClaudePanelSystem,
  CLAUDE_PANEL_BETAS,
  CLAUDE_PANEL_MODEL,
  CLAUDE_PANEL_TURN_CAP,
  runClaudePanelTurn,
  type ClaudePanelEvent,
} from "@/lib/claude-panel/run-turn";
import { POST as postClaudePanel } from "@/app/api/claude-panel/route";
import { buildWelcome } from "@/lib/claude-panel/welcome";

async function proveInProcessTools() {
  const calls: string[] = [];
  const ctx = {
    apiBase: "http://local",
    headers: {},
    defaultProjectId: "p1",
    dispatch: async (path: string) => {
      calls.push(path);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  };

  const studio = await connectStudioTools(ctx);
  try {
    const names = studio.tools.map((t) => t.name);
    for (const n of ["get_canvas", "patch_node", "present_visual_options", "get_render"]) {
      assert.ok(names.includes(n), `missing tool ${n}`);
    }
    assert.ok(
      !names.some((n) => n.startsWith("app_") || n === "list_projects"),
      "excluded app_* and list_projects tools must not be exposed",
    );
    assert.ok(CLAUDE_PANEL_EXCLUDED_TOOLS.includes("list_projects"));
    assert.ok(studio.tools.every((t) => t.input_schema.type === "object"));
    assert.ok(studio.tools.every((t) => t.eager_input_streaming === true));

    const res = await studio.call("get_canvas", { projectId: "p1" });
    assert.equal(res.isError, false);
    assert.ok(
      calls.some((p) => p.startsWith("/api/agent/")),
      "panel tools use the same agent routes as external agents",
    );

    const invalid = await studio.call("patch_node", { nope: 1 });
    assert.equal(invalid.isError, true, "invalid tool args return isError: true");

    const excluded = await studio.call("list_projects", {});
    assert.equal(excluded.isError, true, "excluded tools cannot be called");

    const excludedApp = await studio.call("app_pick_brainstorm_option", { projectId: "p1" });
    assert.equal(excludedApp.isError, true, "excluded app_* tools cannot be called");
  } finally {
    await studio.close();
  }
}

type ScriptedTurn = {
  textDeltas?: string[];
  thinkingDeltas?: string[];
  message: {
    id: string;
    role: "assistant";
    stop_reason: string;
    content: Array<Record<string, unknown>>;
  };
  throwError?: unknown;
};

function makeFakeAnthropicClient(turns: ScriptedTurn[]) {
  const requests: Array<Record<string, unknown>> = [];
  let index = 0;

  const client = {
    beta: {
      messages: {
        stream(params: Record<string, unknown>) {
          requests.push(structuredClone(params));
          const scripted = turns[index++];
          if (!scripted) {
            throw new Error(`Unexpected extra stream call #${index}`);
          }
          const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
          return {
            on(event: string, fn: (...args: unknown[]) => void) {
              (listeners[event] ??= []).push(fn);
              return this;
            },
            async finalMessage() {
              if (scripted.throwError) {
                throw scripted.throwError;
              }
              for (const delta of scripted.thinkingDeltas ?? []) {
                for (const fn of listeners.thinking ?? []) fn(delta, delta);
              }
              for (const delta of scripted.textDeltas ?? []) {
                for (const fn of listeners.text ?? []) fn(delta, delta);
              }
              return structuredClone(scripted.message);
            },
          };
        },
      },
    },
  } as unknown as Anthropic;

  return { client, requests };
}

function assertRequestConfig(req: Record<string, unknown>) {
  assert.equal(req.model, "claude-opus-5-5");
  assert.equal(req.max_tokens, 64000);
  assert.deepEqual(req.output_config, { effort: "medium" });
  assert.deepEqual(req.thinking, { type: "adaptive", display: "updates" });
  assert.equal(req.fallbacks, "default");
  assert.deepEqual(req.betas, [
    "server-side-fallback-2026-07-01",
    "thinking-display-updates-2026-08-18",
  ]);
  const tc = req.tool_choice as { type?: string } | undefined;
  assert.ok(tc === undefined || tc.type === "auto", "tool_choice must be absent or auto");
}

async function proveToolLoop() {
  assert.equal(CLAUDE_PANEL_MODEL, "claude-opus-5-5");
  assert.equal(CLAUDE_PANEL_TURN_CAP, 25);
  assert.deepEqual(CLAUDE_PANEL_BETAS, [
    "server-side-fallback-2026-07-01",
    "thinking-display-updates-2026-08-18",
  ]);

  // System prompt structure
  const sysWithSelection = buildClaudePanelSystem({
    projectId: "proj-123",
    repoSummary: "Next.js 16 · Tailwind v4 · 12 components",
    selection: { itemId: "artboard-1", nodeIds: ["node-a", "node-b"] },
  });
  assert.ok(sysWithSelection.includes(STUDIO_OS_MCP_INSTRUCTIONS));
  assert.ok(sysWithSelection.includes("project proj-123"));
  assert.ok(sysWithSelection.includes("Next.js 16"));
  const sysLines = sysWithSelection.trim().split("\n");
  assert.ok(
    sysLines[sysLines.length - 1]!.includes("artboard-1") &&
      sysLines[sysLines.length - 1]!.includes("node-a"),
    "selection must be the last line of system prompt",
  );

  // 1. Two tool_use blocks in one response, one succeeds, one returns isError: true; thinking blocks preserved verbatim
  const assistantContent1 = [
    { type: "thinking", thinking: "Inspecting canvas first", signature: "sig-1" },
    { type: "tool_use", id: "toolu_1", name: "get_canvas", input: { projectId: "p1" } },
    { type: "tool_use", id: "toolu_2", name: "patch_node", input: { itemId: "ab1", nodeId: "missing" } },
  ];
  const assistantContent2 = [
    { type: "thinking", thinking: "Summarizing result", signature: "sig-2" },
    { type: "text", text: "Done updating the canvas." },
  ];

  const { client: c1, requests: r1 } = makeFakeAnthropicClient([
    {
      thinkingDeltas: ["Inspecting canvas first"],
      message: { id: "msg_1", role: "assistant", stop_reason: "tool_use", content: assistantContent1 },
    },
    {
      thinkingDeltas: ["Summarizing result"],
      textDeltas: ["Done updating ", "the canvas."],
      message: { id: "msg_2", role: "assistant", stop_reason: "end_turn", content: assistantContent2 },
    },
  ]);

  const toolCalls: Array<{ name: string; input: unknown }> = [];
  const fakeStudio: StudioToolsConnection = {
    tools: [
      {
        name: "get_canvas",
        description: "Get canvas",
        input_schema: { type: "object", properties: {} },
        eager_input_streaming: true,
      },
      {
        name: "patch_node",
        description: "Patch node",
        input_schema: { type: "object", properties: {} },
        eager_input_streaming: true,
      },
    ],
    async call(name, input) {
      toolCalls.push({ name, input });
      if (name === "patch_node") {
        return { content: JSON.stringify({ error: "node not found" }), isError: true };
      }
      return { content: JSON.stringify({ ok: true }), isError: false };
    },
    async close() {},
  };

  const events1: ClaudePanelEvent[] = [];
  const history1 = await runClaudePanelTurn({
    client: c1,
    messages: [{ role: "user", content: "Inspect and update" }],
    system: sysWithSelection,
    studio: fakeStudio,
    onEvent: (e) => events1.push(e),
  });

  assert.equal(r1.length, 2);
  for (const req of r1) assertRequestConfig(req);
  assert.equal(toolCalls.length, 2);
  assert.equal(history1.length, 4);
  assert.deepEqual(history1[1], { role: "assistant", content: assistantContent1 });
  assert.equal(history1[2]!.role, "user");
  const toolResults = history1[2]!.content as unknown as Array<Record<string, unknown>>;
  assert.equal(toolResults.length, 2);
  assert.equal(toolResults[0]!.type, "tool_result");
  assert.equal(toolResults[0]!.tool_use_id, "toolu_1");
  assert.equal(toolResults[0]!.is_error, undefined);
  assert.equal(toolResults[1]!.type, "tool_result");
  assert.equal(toolResults[1]!.tool_use_id, "toolu_2");
  assert.equal(toolResults[1]!.is_error, true);
  assert.deepEqual(history1[3], { role: "assistant", content: assistantContent2 });
  assert.ok(events1.some((e) => e.type === "progress" && e.text.includes("Inspecting")));
  assert.ok(events1.some((e) => e.type === "tool" && e.name === "get_canvas" && e.status === "done"));
  assert.ok(events1.some((e) => e.type === "tool" && e.name === "patch_node" && e.status === "error"));
  assert.deepEqual(events1.at(-1), { type: "stopped", reason: "end_turn" });

  // 2. Invalid/incomplete tool input produces is_error tool_result without invoking studio.call
  const invalidCalls: string[] = [];
  const { client: cInvalid } = makeFakeAnthropicClient([
    {
      message: {
        id: "msg_inv_1",
        role: "assistant",
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "toolu_bad", name: "patch_node", input: "{truncated" },
        ],
      },
    },
    {
      message: {
        id: "msg_inv_2",
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Recovered." }],
      },
    },
  ]);
  const invalidHistory = await runClaudePanelTurn({
    client: cInvalid,
    messages: [{ role: "user", content: "Patch" }],
    system: sysWithSelection,
    studio: {
      ...fakeStudio,
      async call(name) {
        invalidCalls.push(name);
        return { content: "{}", isError: false };
      },
    },
    onEvent: () => {},
  });
  assert.equal(invalidCalls.length, 0, "invalid tool input must not call studio.call");
  const badResults = invalidHistory[2]!.content as unknown as Array<Record<string, unknown>>;
  assert.equal(badResults[0]!.is_error, true);
  assert.equal(badResults[0]!.tool_use_id, "toolu_bad");

  // 3. Refusal stops immediately and runs no tools
  let refusalToolCalls = 0;
  const { client: cRefusal } = makeFakeAnthropicClient([
    {
      message: {
        id: "msg_ref",
        role: "assistant",
        stop_reason: "refusal",
        content: [
          { type: "text", text: "Cannot do that." },
          { type: "tool_use", id: "toolu_never", name: "get_canvas", input: {} },
        ],
      },
    },
  ]);
  const refusalEvents: ClaudePanelEvent[] = [];
  await runClaudePanelTurn({
    client: cRefusal,
    messages: [{ role: "user", content: "Do something disallowed" }],
    system: sysWithSelection,
    studio: {
      ...fakeStudio,
      async call() {
        refusalToolCalls += 1;
        return { content: "{}", isError: false };
      },
    },
    onEvent: (e) => refusalEvents.push(e),
  });
  assert.equal(refusalToolCalls, 0, "refusal must run no tools");
  assert.deepEqual(refusalEvents.at(-1), { type: "stopped", reason: "refusal" });

  // 4. Infinite tool-calling model stops after 25 requests with reason: "turn_cap"
  const infiniteTurns: ScriptedTurn[] = Array.from({ length: 30 }, (_, i) => ({
    message: {
      id: `msg_loop_${i}`,
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        { type: "tool_use", id: `toolu_loop_${i}`, name: "get_canvas", input: {} },
      ],
    },
  }));
  const { client: cLoop, requests: rLoop } = makeFakeAnthropicClient(infiniteTurns);
  const loopEvents: ClaudePanelEvent[] = [];
  await runClaudePanelTurn({
    client: cLoop,
    messages: [{ role: "user", content: "Loop forever" }],
    system: sysWithSelection,
    studio: fakeStudio,
    onEvent: (e) => loopEvents.push(e),
  });
  assert.equal(rLoop.length, 25, "must stop after 25 requests");
  for (const req of rLoop) assertRequestConfig(req);
  assert.deepEqual(loopEvents.at(-1), { type: "stopped", reason: "turn_cap" });

  // 5. Typed Anthropic.APIError emits stopped error; non-API error rethrows
  const apiErr = new Anthropic.RateLimitError(
    429,
    { type: "error", error: { type: "rate_limit_error", message: "Too fast" } },
    "Rate limited",
    new Headers(),
  );
  const { client: cErr } = makeFakeAnthropicClient([
    {
      message: { id: "never", role: "assistant", stop_reason: "end_turn", content: [] },
      throwError: apiErr,
    },
  ]);
  const errEvents: ClaudePanelEvent[] = [];
  await runClaudePanelTurn({
    client: cErr,
    messages: [{ role: "user", content: "Hi" }],
    system: sysWithSelection,
    studio: fakeStudio,
    onEvent: (e) => errEvents.push(e),
  });
  const lastErrEvent = errEvents.at(-1);
  assert.equal(lastErrEvent?.type, "stopped");
  assert.equal(lastErrEvent?.type === "stopped" ? lastErrEvent.reason : null, "error");
}

async function proveStreamingEndpoint() {
  const prevKey = process.env.ANTHROPIC_API_KEY;
  const prevBypass = process.env.STUDIO_OS_DEV_AUTH_BYPASS;
  try {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;

    const req = new NextRequest("http://localhost:3000/api/claude-panel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        messages: [{ role: "user", content: "Redesign /pricing" }],
        selection: null,
      }),
    });

    const res = await postClaudePanel(req);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error?: string };
    assert.deepEqual(body, { error: "claude_unconfigured" });

    // Missing messages → 400
    const badReq = new NextRequest("http://localhost:3000/api/claude-panel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "p1", messages: [] }),
    });
    const badRes = await postClaudePanel(badReq);
    assert.equal(badRes.status, 400);

    // Auth required when dev bypass is disabled → 401
    process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
    const unauthReq = new NextRequest("http://localhost:3000/api/claude-panel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "p1",
        messages: [{ role: "user", content: "Hi" }],
        selection: null,
      }),
    });
    const unauthRes = await postClaudePanel(unauthReq);
    assert.equal(unauthRes.status, 401);
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
    if (prevBypass === undefined) delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
    else process.env.STUDIO_OS_DEV_AUTH_BYPASS = prevBypass;
  }
}

function proveWelcome() {
  const w = buildWelcome({
    repoName: "studio-os",
    components: 42,
    tokens: 38,
    pages: 6,
    routes: ["/", "/home", "/pricing"],
  });
  assert.match(w.text, /studio-os is ready\. I read 42 components, 38 tokens and 6 pages/);
  assert.equal(w.asks.length, 3);
  assert.ok(w.asks[0].includes("/pricing"), "first ask names a real non-root route");
  assert.ok(w.asks[1].includes("/home"), "second ask targets another route");
  assert.match(w.asks[2], /Explore 3 directions/);

  const wSingle = buildWelcome({
    repoName: "landing",
    components: 5,
    tokens: 12,
    pages: 1,
    routes: ["/"],
  });
  assert.equal(wSingle.asks.length, 3);
  assert.ok(wSingle.asks[1].includes("/"));

  const wNull = buildWelcome(null);
  assert.match(wNull.text, /What do you want to design\?/);
  assert.equal(wNull.asks.length, 3);
}

function provePanelWiring() {
  const root = process.cwd();
  const panelSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/ClaudePanel.tsx"),
    "utf8",
  );
  assert.ok(panelSrc.includes("w-[364px]"), "ClaudePanel is 364px wide");
  assert.ok(panelSrc.includes("Claude · in this canvas"), "header kicker matches mockup");
  assert.ok(panelSrc.includes("Sees selection"), "header shows Sees selection");
  assert.ok(panelSrc.includes("Ask Claude to design…"), "input placeholder matches mockup");
  assert.ok(panelSrc.includes("@ a frame · / a command"), "hint matches mockup");
  assert.ok(
    panelSrc.includes("Claude isn't set up on this server.") ||
      panelSrc.includes("Claude isn&apos;t set up on this server."),
    "503 copy matches spec",
  );
  assert.ok(panelSrc.includes("STUDIO_INSPECTOR_ROOT_PROPS"), "isolates keyboard shortcuts");

  const railSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/MiniRail.tsx"),
    "utf8",
  );
  assert.ok(railSrc.includes("onToggleClaude"), "MiniRail exposes Claude toggle");

  const canvasSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/UnifiedCanvasView.tsx"),
    "utf8",
  );
  assert.ok(canvasSrc.includes("<ClaudePanel"), "UnifiedCanvasView mounts ClaudePanel");
  assert.ok(
    canvasSrc.includes("initialOpenClaude"),
    "UnifiedCanvasView opens Claude on first welcome",
  );

  const modalSrc = readFileSync(
    path.join(root, "components/new-project-modal.tsx"),
    "utf8",
  );
  assert.ok(
    modalSrc.includes("&welcome=1"),
    "new-project-modal adds welcome=1 on first open from repo setup",
  );
}

async function main() {
  await proveInProcessTools();
  await proveToolLoop();
  await proveStreamingEndpoint();
  proveWelcome();
  provePanelWiring();
  console.log("claude-panel proof: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
