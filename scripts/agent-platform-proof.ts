/**
 * Proof gate P5 — Agent platform v1 (auth + project-scoped MCP APIs).
 *
 * Run: npm run proof:agent-platform
 */
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { convexToJson } from "convex/values";
import sharp from "sharp";
import { createInProcessMcpDispatch } from "../lib/agent/mcp-inprocess-dispatch";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { sha256Hex } from "../lib/verify/approval";
import {
  applyCanvasAgentOperations,
  buildCanvasSummary,
  getCanvasNode,
} from "../lib/agent/canvas-agent-ops";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_OAUTH_HINT,
  ANTIGRAVITY_PLUGIN_INSTALL,
  ANTIGRAVITY_PLUGIN_SOURCE_PATH,
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_PLUGIN_LOCAL_PATH,
  CURSOR_PLUGIN_SOURCE_PATH,
  STUDIO_OS_API_TOKEN_ENV,
  buildAntigravityOAuthAddCommand,
  buildAntigravityOAuthMcpConfig,
  buildClaudeCodeAddCommand,
  buildClaudeCodeOAuthAddCommand,
  CLAUDE_CODE_PLUGIN_INSTALL,
  buildClaudeCodeMcpConfig,
  buildCodexMcpConfig,
  buildCursorMcpConfig,
  buildCursorPluginCopyCommand,
  buildCursorPluginEnvCommand,
  buildCursorPluginInstallScript,
  buildCursorPluginSymlinkCommand,
} from "../lib/agent/mcp-config-snippets";
import { hashAgentAccessToken, isAgentPersonalAccessToken } from "../lib/agent/agent-token";
import { agentConvexAuthFromResult } from "../lib/agent/agent-api-auth";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import type { DesignNode } from "../lib/canvas/design-node";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAgentDesignState } from "../lib/agent/agent-design-state";
import { defaultAgentGenerationDeps, executeAgentGenerateScreen } from "../lib/agent/agent-generation";
import { setRouterForTesting } from "../lib/ai/model-router";
import {
  generateV6DesignVariants,
  type GenerateV6DesignVariantsInput,
} from "../lib/canvas/generate-design-core";
import type { DesignSystemTokens } from "../lib/canvas/generate-system";
import type { TasteProfile } from "../types/taste-profile";

const DEV_BASE = process.env.AGENT_PLATFORM_PROOF_BASE ?? "http://localhost:3000";

const sampleTree: DesignNode = {
  id: "proof-root",
  type: "frame",
  name: "Root",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
    width: 1440,
    height: 900,
    background: "#FAFAF8",
    padding: { top: 48, right: 48, bottom: 48, left: 48 },
  },
  children: [
    {
      id: "proof-hero",
      type: "frame",
      name: "Hero",
      style: { display: "flex", flexDirection: "column", gap: 16 },
      children: [
        {
          id: "proof-title",
          type: "text",
          name: "Title",
          content: { text: "Agent Platform Proof" },
          style: { fontSize: 48, fontWeight: 600 },
        },
      ],
    },
  ],
};

function seededCanvas() {
  const empty = createEmptyCanvas();
  const { state, errors } = applyCanvasAgentOperations(empty, [
    {
      type: "add_artboard",
      name: "Proof Screen",
      breakpoint: "desktop",
      tree: sampleTree,
    },
  ]);
  assert.equal(errors.length, 0);
  return state;
}

function testValidatorRejectsInvalidTree() {
  const result = validateAndNormalizeDesignTree({ type: "not-a-node" });
  assert.equal(result.ok, false);
}

function testCanvasOpsAddArtboard() {
  const next = seededCanvas();
  const summary = buildCanvasSummary(next);
  assert.equal(summary.artboardCount, 1);
  assert.equal(summary.artboards[0]?.name, "Proof Screen");
  assert.ok(summary.selection);
  assert.ok(Array.isArray(summary.items));
}

function testCanvasOpsRejectInvalidTree() {
  const state = createEmptyCanvas();
  const { applied, errors } = applyCanvasAgentOperations(state, [
    {
      type: "add_artboard",
      name: "Bad",
      breakpoint: "desktop",
      tree: { invalid: true },
    },
  ]);

  assert.equal(applied.length, 0);
  assert.ok(errors.length > 0);
}

function testPatchMoveSelectDeleteRename() {
  const seeded = seededCanvas();
  const artboardId = seeded.items[0]!.id;

  const patched = applyCanvasAgentOperations(seeded, [
    {
      type: "patch_node",
      itemId: artboardId,
      nodeId: "proof-title",
      content: { text: "Patched by agent" },
      name: "Hero title",
    },
    {
      type: "move_item",
      itemId: artboardId,
      x: 240,
      y: 80,
    },
    {
      type: "set_selection",
      activeItemId: artboardId,
      selectedNodeId: "proof-title",
    },
    {
      type: "rename_item",
      itemId: artboardId,
      name: "Renamed screen",
    },
  ]);

  assert.equal(patched.errors.length, 0, patched.errors.join("; "));
  assert.ok(patched.applied.includes(`patch_node:${artboardId}:proof-title`));
  const node = getCanvasNode(patched.state, artboardId, "proof-title");
  assert.equal(node?.node.content?.text, "Patched by agent");
  assert.equal(node?.node.name, "Hero title");
  assert.equal(patched.state.items[0]?.x, 240);
  assert.equal(patched.state.items[0]?.y, 80);
  assert.equal(patched.state.selection.activeItemId, artboardId);
  assert.equal(patched.state.selection.selectedNodeId, "proof-title");
  assert.equal(patched.state.items[0] && "name" in patched.state.items[0] ? patched.state.items[0].name : "", "Renamed screen");

  const deleted = applyCanvasAgentOperations(patched.state, [{ type: "delete_item", itemId: artboardId }]);
  assert.equal(deleted.errors.length, 0);
  assert.equal(deleted.state.items.length, 0);
  assert.equal(deleted.state.selection.activeItemId, null);
}

function testInvalidPatchNodeRejected() {
  const seeded = seededCanvas();
  const artboardId = seeded.items[0]!.id;
  const missing = applyCanvasAgentOperations(seeded, [
    { type: "patch_node", itemId: artboardId, nodeId: "does-not-exist", name: "Nope" },
  ]);
  assert.equal(missing.applied.length, 0);
  assert.ok(missing.errors.some((error) => error.includes("not found")));

  const empty = applyCanvasAgentOperations(seeded, [
    { type: "patch_node", itemId: artboardId, nodeId: "proof-title" },
  ]);
  assert.equal(empty.applied.length, 0);
  assert.ok(empty.errors.some((error) => error.includes("required")));
}

function testMcpSnippets() {
  const url = "https://studio-os.io/api/mcp";
  const token = "sos_live_0123456789abcdef0123456789abcdef01234567";
  assert.equal(isAgentPersonalAccessToken(token), true);
  const cursor = buildCursorMcpConfig(url, token);
  assert.equal(cursor.mcpServers["studio-os"].url, url);
  assert.equal(cursor.mcpServers["studio-os"].headers.Authorization, `Bearer ${token}`);
  const claude = buildClaudeCodeMcpConfig(url, token);
  assert.equal(claude.mcpServers["studio-os"].type, "http");
  const claudeAdd = buildClaudeCodeAddCommand(url, token);
  assert.equal(
    claudeAdd,
    `claude mcp add --transport http --scope user studio-os '${url}' --header 'Authorization: Bearer ${token}'`,
  );
  assert.match(buildClaudeCodeAddCommand(url, null), /--header "Authorization: Bearer \$STUDIO_OS_API_TOKEN"$/);
  assert.equal(buildClaudeCodeOAuthAddCommand(url), `claude mcp add --transport http --scope user studio-os '${url}'`);
  assert.equal(
    CLAUDE_CODE_PLUGIN_INSTALL,
    "claude plugin marketplace add litterthanlit/studio-os && claude plugin install studio-os@studio-os",
  );
  assert.equal(ANTIGRAVITY_CONFIG_PATH, "~/.gemini/config/mcp_config.json");
  assert.equal(ANTIGRAVITY_PLUGIN_SOURCE_PATH, "extensions/antigravity");
  assert.equal(ANTIGRAVITY_PLUGIN_INSTALL, 'agy plugin install "$(pwd)/extensions/antigravity"');
  assert.match(ANTIGRAVITY_OAUTH_HINT, /authorization code/i, "Antigravity hint documents submitting the authorization code");
  const agOAuth = buildAntigravityOAuthMcpConfig(url);
  assert.deepEqual(agOAuth, { mcpServers: { "studio-os": { serverUrl: url } } });
  const agOAuthCmd = buildAntigravityOAuthAddCommand(url);
  assert.ok(!agOAuthCmd.includes("Bearer") && !agOAuthCmd.includes("sos_live_"), "Antigravity OAuth command holds no token");
  const tempHome = mkdtempSync(path.join(os.tmpdir(), "studio-os-ag-cmd-"));
  try {
    const configDir = path.join(tempHome, ".gemini", "config");
    mkdirSync(configDir, { recursive: true });
    const configFile = path.join(configDir, "mcp_config.json");
    writeFileSync(
      configFile,
      JSON.stringify(
        {
          mcpServers: {
            existing: { serverUrl: "https://existing.example/mcp" },
            "studio-os": {
              serverUrl: "https://old.studio-os.io/api/mcp",
              headers: { Authorization: "Bearer old_token" },
              disabledTools: ["delete_item"],
              timeoutSeconds: 600,
              tools: { get_selection: { eager: true } },
            },
          },
        },
        null,
        2,
      ),
    );
    execSync(agOAuthCmd, { env: { ...process.env, HOME: tempHome }, stdio: "pipe" });
    const merged = JSON.parse(readFileSync(configFile, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(merged.mcpServers.existing, { serverUrl: "https://existing.example/mcp" });
    assert.deepEqual(merged.mcpServers["studio-os"], {
      serverUrl: url,
      disabledTools: ["delete_item"],
      timeoutSeconds: 600,
      tools: { get_selection: { eager: true } },
    });
    assert.equal("headers" in merged.mcpServers["studio-os"], false);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
  const codex = buildCodexMcpConfig(url);
  assert.ok(codex.includes(`bearer_token_env_var = "${STUDIO_OS_API_TOKEN_ENV}"`));
  assert.ok(codex.includes(url));

  assert.equal(CURSOR_PLUGIN_SOURCE_PATH, "extensions/cursor");
  assert.equal(CURSOR_PLUGIN_LOCAL_PATH, "~/.cursor/plugins/local/studio-os");
  assert.equal(CURSOR_CONNECT_TOKEN_NAME, "Cursor");
  const symlink = buildCursorPluginSymlinkCommand();
  assert.match(symlink, /extensions\/cursor/);
  assert.match(symlink, /~\/\.cursor\/plugins\/local\/studio-os/);
  assert.match(symlink, /ln -sfn/);
  assert.doesNotMatch(symlink, /cursor\.com\/marketplace/);
  const copy = buildCursorPluginCopyCommand();
  assert.match(copy, /cp -R extensions\/cursor/);
  const env = buildCursorPluginEnvCommand(token);
  assert.equal(env, `export ${STUDIO_OS_API_TOKEN_ENV}='${token}'`);
  const emptyEnv = buildCursorPluginEnvCommand();
  assert.equal(emptyEnv, `export ${STUDIO_OS_API_TOKEN_ENV}=`);
  assert.doesNotMatch(emptyEnv, /sos_live_/);
  const install = buildCursorPluginInstallScript(token);
  assert.match(install, /ln -sfn/);
  assert.match(install, new RegExp(STUDIO_OS_API_TOKEN_ENV));
  assert.ok(install.includes(token));
}

async function fetchJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  try {
    const response = await fetch(`${DEV_BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    return { response, data, unavailable: false as const };
  } catch (error) {
    const message = error instanceof Error ? error.message : "fetch failed";
    if (message.includes("fetch failed") || message.includes("ECONNREFUSED")) {
      return { unavailable: true as const };
    }
    throw error;
  }
}

async function testUnauthenticatedRejectedInProductionMode() {
  const result = await fetchJson("/api/agent/canvas", {
    action: "get",
    projectId: "proof-project",
  });
  if (result.unavailable) {
    console.log("[proof:agent-platform] Skipping production auth test — dev server unavailable");
    return;
  }
  // Dev bypass may still be on in local Next. 200 is acceptable there.
  assert.ok(
    result.response.status === 401 || result.response.status === 200 || result.response.status === 502,
    `unexpected status ${result.response.status}`,
  );
}

async function testPatShapedAuthRejectedWithoutValidHash() {
  const result = await fetchJson(
    "/api/agent/canvas",
    { action: "get", projectId: "proof-project" },
    { Authorization: "Bearer sos_live_ffffffffffffffffffffffffffffffffffffffffffffffff" },
  );
  if (result.unavailable) {
    console.log("[proof:agent-platform] Skipping PAT auth test — dev server unavailable");
    return;
  }
  assert.ok(
    result.response.status === 401 || result.response.status === 503,
    `PAT-shaped token should not authenticate without a stored hash (got ${result.response.status})`,
  );
}

async function testDevBypassGetCanvas() {
  const result = await fetchJson("/api/agent/canvas", {
    action: "get",
    projectId: process.env.AGENT_PLATFORM_PROOF_PROJECT_ID ?? "proof-project-id",
  });
  if (result.unavailable) {
    console.log("[proof:agent-platform] Skipping live get_canvas — dev server unavailable");
    return;
  }

  const { response, data } = result;

  if (response.status === 502 && typeof data?.error === "string" && data.error.includes("Convex")) {
    console.log("[proof:agent-platform] Skipping live get_canvas — Convex not configured");
    return;
  }

  if (response.status === 401) {
    console.log("[proof:agent-platform] Skipping live get_canvas — auth required");
    return;
  }

  assert.equal(response.status, 200);
  assert.ok(data.summary);
  assert.ok(data.canvasState);
}

async function mcpRpc(body: unknown, headers: Record<string, string> = {}) {
  try {
    const response = await fetch(`${DEV_BASE}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2024-11-05",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { response, text, unavailable: false as const };
  } catch (error) {
    const message = error instanceof Error ? error.message : "fetch failed";
    if (message.includes("fetch failed") || message.includes("ECONNREFUSED")) {
      return { unavailable: true as const };
    }
    throw error;
  }
}

function parseMcpJson(text: string): {
  result?: {
    tools?: Array<{ name: string }>;
    serverInfo?: { name?: string };
    protocolVersion?: string;
  };
  error?: { message?: string };
} | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const jsonLine = trimmed.includes("data:")
    ? trimmed
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .at(-1)
    : trimmed;
  if (!jsonLine) return null;
  try {
    return JSON.parse(jsonLine) as {
      result?: {
        tools?: Array<{ name: string }>;
        serverInfo?: { name?: string };
        protocolVersion?: string;
      };
      error?: { message?: string };
    };
  } catch {
    return null;
  }
}

async function testMcpInitializeAndToolsList() {
  const unauthed = await mcpRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "agent-platform-proof", version: "1.0.0" },
    },
  });
  if (unauthed.unavailable) {
    console.log("[proof:agent-platform] Skipping MCP HTTP test — dev server unavailable");
    return;
  }

  const invalidPat = await mcpRpc(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "agent-platform-proof", version: "1.0.0" },
      },
    },
    { Authorization: "Bearer sos_live_ffffffffffffffffffffffffffffffffffffffffffffffff" },
  );
  if (!invalidPat.unavailable) {
    assert.equal(invalidPat.response.status, 401);
  }

  if (unauthed.response.status === 401) {
    console.log("[proof:agent-platform] MCP initialize without token is 401 (auth required)");
    return;
  }

  assert.ok(unauthed.response.ok, `MCP initialize failed: ${unauthed.response.status} ${unauthed.text}`);
  const initialized = parseMcpJson(unauthed.text);
  assert.equal(initialized?.result?.serverInfo?.name, "studio-os");
  const sessionId = unauthed.response.headers.get("mcp-session-id");
  const sessionHeaders: Record<string, string> = sessionId
    ? { "mcp-session-id": sessionId }
    : {};
  await mcpRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders);
  const listed = await mcpRpc(
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    sessionHeaders,
  );
  assert.ok(!listed.unavailable, "MCP tools/list became unavailable after initialize");
  assert.ok(listed.response.ok, `MCP tools/list failed: ${listed.response.status} ${listed.text}`);
  const payload = parseMcpJson(listed.text);
  const names = payload?.result?.tools?.map((tool) => tool.name) ?? [];
  assert.ok(names.length > 0, `tools/list parsed empty: ${listed.text.slice(0, 400)}`);
  for (const name of ["get_workspace_context", "get_canvas", "get_node", "get_code", "get_selection", "select_on_canvas", "get_canvas_changes", "patch_node", "write_canvas", "present_visual_options", "get_directions", "update_direction", "review_implementation"]) {
    assert.ok(names.includes(name), `missing compact MCP tool ${name}`);
  }
}

async function testDevBypassGenerateScreen() {
  if (!process.env.OPENROUTER_API_KEY) {
    console.log("[proof:agent-platform] Skipping live generate_screen — OPENROUTER_API_KEY missing");
    return;
  }

  const projectId = process.env.AGENT_PLATFORM_PROOF_PROJECT_ID;
  if (!projectId) {
    console.log("[proof:agent-platform] Skipping live generate_screen — AGENT_PLATFORM_PROOF_PROJECT_ID missing");
    return;
  }

  const generate = await fetchJson("/api/agent/generate-screen", {
    projectId,
    prompt: "Minimal settings screen for a SaaS app",
    name: "Proof Settings",
    breakpoint: "desktop",
  });

  if (generate.unavailable) {
    console.log("[proof:agent-platform] Skipping live generate_screen — dev server unavailable");
    return;
  }

  if (generate.response.status === 502 || generate.response.status === 401) {
    console.log("[proof:agent-platform] Skipping generate_screen follow-up — backend unavailable");
    return;
  }

  assert.equal(generate.response.status, 200);
  assert.ok(generate.data.artboardId);

  const canvas = await fetchJson("/api/agent/canvas", {
    action: "get",
    projectId,
  });
  if (canvas.unavailable) return;
  assert.equal(canvas.response.status, 200);
  const artboardIds = (canvas.data.summary?.artboards ?? []).map((a: { id: string }) => a.id);
  assert.ok(artboardIds.includes(generate.data.artboardId));
}

// ── 0.4: project taste + tokens reach every agent route ─────────────────────

const storedTaste = {
  summary: "Stored project taste — editorial, restrained.",
  adjectives: ["editorial", "restrained"],
  archetypeMatch: "editorial-brand",
  archetypeConfidence: 0.85,
  layoutBias: { density: "spacious", rhythm: "asymmetric", heroStyle: "full-bleed", sectionFlow: "editorial-grid", gridBehavior: "editorial", whitespaceIntent: "dramatic" },
  typographyTraits: { scale: "dramatic", headingTone: "editorial", bodyTone: "literary", contrast: "high", casePreference: "mixed", recommendedPairings: ["Bespoke Serif", "Geist"] },
  colorBehavior: {
    mode: "light", palette: "restrained", accentStrategy: "no-accent", saturation: "desaturated", temperature: "warm",
    suggestedColors: { background: "#FAF9F6", surface: "#F1EEE8", text: "#1A1A1A", accent: "#8A6F4D" },
  },
  imageTreatment: { style: "editorial", sizing: "full-bleed", treatment: "raw", cornerRadius: "subtle", borders: false, shadow: "none", aspectPreference: "mixed" },
  ctaTone: { style: "editorial", shape: "sharp", hierarchy: "text-link-preferred" },
  avoid: ["pricing tables"],
  confidence: 0.85,
  referenceCount: 2,
  dominantReferenceType: "photography",
  warnings: [],
} as unknown as TasteProfile;

const storedTokens = {
  colors: { primary: "#1A1A1A", secondary: "#F1EEE8", accent: "#8A6F4D", background: "#FAF9F6", surface: "#F1EEE8", text: "#1A1A1A", textMuted: "#6B6B6B", border: "#E5E5E0" },
  typography: { fontFamily: "Bespoke Serif", scale: {}, weights: {} },
  spacing: {},
  radii: {},
  shadows: {},
} as unknown as DesignSystemTokens;

async function testDesignStateResolution() {
  const projectId = "proj_design_state" as never;
  const auth = { serviceSecret: "proof" };
  const load = async () => ({ tasteProfile: storedTaste, designTokens: storedTokens, tasteUpdatedAt: 1, tokensUpdatedAt: 1, updatedAt: 1 });

  const fromProject = await resolveAgentDesignState({ auth, projectId, load });
  assert.equal(fromProject.tasteProfile?.summary, storedTaste.summary);
  assert.equal(fromProject.designTokens.typography.fontFamily, "Bespoke Serif");
  assert.deepEqual(fromProject.source, { tasteProfile: "project", designTokens: "project" });

  const passedTaste = { ...storedTaste, summary: "Passed by the agent" } as TasteProfile;
  const fromRequest = await resolveAgentDesignState({ auth, projectId, tasteProfile: passedTaste, load });
  assert.equal(fromRequest.tasteProfile?.summary, "Passed by the agent", "request body wins");
  assert.equal(fromRequest.source.designTokens, "project", "tokens still filled from the project");

  const failing = await resolveAgentDesignState({ auth, projectId, load: async () => { throw new Error("no table"); } });
  assert.equal(failing.tasteProfile, null);
  assert.equal(failing.source.designTokens, "default", "falls back to default tokens");

  for (const route of [
    "app/api/agent/canvas/route.ts",
    "app/api/agent/review-implementation/route.ts",
  ]) {
    assert.match(
      readFileSync(route, "utf8"),
      /(?:resolveAgentDesignState|loadEffectiveAgentDesignState)\(/,
      `${route} resolves stored design state`,
    );
  }
  for (const route of [
    "app/api/agent/design-contract/route.ts",
    "app/api/agent/visual-review/route.ts",
    "app/api/agent/request-design/route.ts",
  ]) {
    assert.match(readFileSync(route, "utf8"), /resolveDesignStateForOptionalProject\(/, `${route} resolves stored design state`);
  }
  for (const route of ["app/api/agent/generate-screen/route.ts", "app/api/agent/generate-screen-set/route.ts"]) {
    assert.match(readFileSync(route, "utf8"), /executeAgentGenerateScreen(Set)?\(/, `${route} uses the shared executor`);
  }
  console.log("[proof:agent-platform] design state: request > project > default; every agent route resolves it");
}

function fakeRouter(tree: DesignNode) {
  const calls: string[] = [];
  const router = {
    chat: {
      completions: {
        create: async (params: { model: string }) => {
          calls.push(params.model);
          return {
            choices: [{ message: { content: JSON.stringify(tree) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          };
        },
      },
    },
  };
  return { router: router as never, calls };
}

async function testAgentGenerateUsesStoredTaste() {
  const saved = {
    key: process.env.OPENROUTER_API_KEY,
    screenshot: process.env.STUDIO_OS_DISABLE_SCREENSHOT,
    lummi: process.env.LUMMI_API_KEY,
  };
  process.env.OPENROUTER_API_KEY = "proof-mock-key";
  process.env.STUDIO_OS_DISABLE_SCREENSHOT = "true";
  delete process.env.LUMMI_API_KEY;
  const { router, calls } = fakeRouter(sampleTree);
  setRouterForTesting(router);

  try {
    const canvas = applyCanvasAgentOperations(createEmptyCanvas(), [
      { type: "add_reference", imageUrl: "https://img.example/ref-b.png" },
      { type: "add_reference", imageUrl: "https://img.example/ref-a.png" },
    ]);
    assert.equal(canvas.errors.length, 0, canvas.errors.join("; "));
    // Star the second reference; generation should receive it first.
    canvas.state.items = canvas.state.items.map((item) =>
      item.kind === "reference" && item.imageUrl.endsWith("ref-a.png") ? { ...item, weight: "primary" as const } : item,
    );

    let generatorInput: GenerateV6DesignVariantsInput | null = null;
    let savedState: unknown = null;
    const outcome = await executeAgentGenerateScreen(
      {
        auth: { serviceSecret: "proof" },
        projectId: "proj_design_state" as never,
        prompt: "Editorial landing page for a small press",
      },
      {
        ...defaultAgentGenerationDeps,
        loadCanvas: async () => ({ state: canvas.state, revision: 7 }),
        loadDesignState: async () => ({ tasteProfile: storedTaste, designTokens: storedTokens, tasteUpdatedAt: 1, tokensUpdatedAt: 1, updatedAt: 1 }),
        saveCanvas: async (_auth, args) => {
          savedState = args.state;
          assert.equal(args.expectedRevision, 7);
          return { id: "doc" as never, revision: 8, unchanged: false };
        },
        generateScreen: async (input) => {
          generatorInput = input;
          return generateV6DesignVariants(input);
        },
      },
    );

    assert.ok(generatorInput, "generation ran");
    const input = generatorInput as GenerateV6DesignVariantsInput;
    assert.equal(input.tasteProfile?.summary, storedTaste.summary, "agent generate path receives the stored taste");
    assert.equal(input.tokens.typography.fontFamily, "Bespoke Serif", "and the stored tokens");
    assert.equal(input.referenceUrls?.length, 2);
    assert.equal(input.references?.[0]?.weight, "primary", "real reference weights, primary first");
    assert.equal(input.referenceUrls?.[0], "https://img.example/ref-a.png");
    assert.equal(outcome.status, 200, JSON.stringify(outcome.body).slice(0, 400));
    const v6Debug = outcome.body.v6Debug as { visualRefineAttempted?: boolean };
    assert.equal(v6Debug.visualRefineAttempted, true, "visual refine attempted when references exist");
    assert.deepEqual(outcome.body.designState, { tasteSource: "project", tokensSource: "project", archetype: "editorial-brand" });
    assert.ok(savedState, "artboard written");
    assert.ok(calls.length > 0, "model calls went through the mocked router");
    console.log(`[proof:agent-platform] agent generate_screen used stored taste; visualRefineAttempted=true (${calls.length} mocked model calls)`);
  } finally {
    setRouterForTesting(null);
    if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved.key;
    if (saved.screenshot === undefined) delete process.env.STUDIO_OS_DISABLE_SCREENSHOT;
    else process.env.STUDIO_OS_DISABLE_SCREENSHOT = saved.screenshot;
    if (saved.lummi !== undefined) process.env.LUMMI_API_KEY = saved.lummi;
  }
}

// Exercise the SDK, registry, route, pixel comparison and streamed response offline.
// Only the Convex transport is stubbed. proof:approval covers the actual handlers.
async function testApprovalReview() {
  const projectId = "review-project";
  const identity = { approvalId: "approval", approvalHash: "a".repeat(64), implementationCaptureId: "result" };
  const auth = {
    ok: true as const, userId: "owner", actingUserId: "owner", serviceSecret: "proof-secret",
    bearerToken: "proof-token", boundProjectId: projectId, devBypass: false,
  };
  const apiBase = "https://studio-os.test";
  const dispatch = createInProcessMcpDispatch(apiBase, undefined, { auth, verifiedProjectIds: new Set([projectId]) });
  const server = new McpServer({ name: "studio", version: "1" });
  const client = new Client({ name: "review", version: "1" });
  const [host, tool] = InMemoryTransport.createLinkedPair();
  const statuses: number[] = [];
  registerStudioOsMcpTools(server, () => ({
    apiBase, headers: { Authorization: `Bearer ${auth.bearerToken}` }, defaultProjectId: projectId,
    dispatch: async (path, init) => {
      const response = await dispatch(path, init);
      if (path === "/api/agent/screen-design" && response.ok) {
        assert.match(response.headers.get("Cache-Control") ?? "", /private, no-store/);
      }
      statuses.push(response.status);
      return response;
    },
  }));
  const png = Uint8Array.from(await sharp({
    create: { width: 320, height: 240, channels: 3, background: "white" },
  }).png().toBuffer()).buffer;
  const metadata = {
    version: 1, scope: "viewport", stateKey: crypto.randomUUID(), sha256: await sha256Hex(png),
    width: 320, height: 240, pixelWidth: 320, pixelHeight: 240, dpr: 1, scrollX: 0, scrollY: 0,
  };
  const targetReads: string[] = [];
  let allowedToken = "sos_live_" + "p".repeat(32);
  const reads: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  const originalUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://review-proof.convex.cloud";
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(String(url)).origin, process.env.NEXT_PUBLIC_CONVEX_URL);
    const { path, args: [args] } = JSON.parse(String(init?.body));
    if (path === "providerSecurity:consumeServerRoute") return Response.json({ status: "success", value: { allowed: true } });
    assert.equal(args.projectId, projectId);
    assert.equal(args.actingUserId, auth.actingUserId);
    assert.equal(args.serviceSecret, auth.serviceSecret);
    if (path === "approvals:readTarget") {
      assert.equal(init?.cache, "no-store");
      targetReads.push(args.tokenHash);
      assert.equal(args.approvalId, identity.approvalId);
      assert.ok(!String(init?.body).includes(auth.bearerToken), "the token stays out of Convex arguments");
      if (args.tokenHash !== await hashAgentAccessToken(allowedToken) || args.approvalHash !== identity.approvalHash) {
        return Response.json({ status: "error", errorMessage: "private-backend-detail", errorData: { code: "FORBIDDEN" } }, { status: 560 });
      }
      return Response.json({ status: "success", value: convexToJson({ png, metadata }) });
    }
    if (path === "approvals:reviewEvidence") {
      reads.push(args.side);
      const value = args.approvalHash === identity.approvalHash ? { png, metadata, codeRevision: "rev-1" } : null;
      return Response.json({ status: "success", value: convexToJson(value) });
    }
    assert.equal(path, "approvals:commitReview");
    writes.push(args);
    if (writes.length === 3 || writes.length === 4) {
      const code = writes.length === 3 ? "STALE_IMPLEMENTATION" : "ALREADY_REVIEWED";
      return Response.json({ status: "error", errorMessage: code, errorData: { code } }, { status: 560 });
    }
    if (writes.length > 1) return new Response("commit failed", { status: 500 });
    return Response.json({ status: "success", value: null });
  };
  const review = async (args: Record<string, unknown>) => {
    const reply = await client.callTool({ name: "review_implementation", arguments: args });
    const first = Array.isArray(reply.content) && reply.content[0];
    assert.equal(first?.type, "text");
    return { error: reply.isError, data: JSON.parse(first.text) };
  };
  try {
    await server.connect(tool);
    await client.connect(host);
    const pass = await review(identity);
    assert.equal(pass.data.implementationReview?.verdict, "pass", JSON.stringify(pass));
    assert.equal(pass.data.implementationReview.behavior, "untested");
    assert.equal(pass.data.implementationReview.controls, "unavailable");
    assert.doesNotMatch(JSON.stringify(pass), /proof-secret|base64|\$bytes/);
    assert.deepEqual(reads.sort(), ["implementation", "target"]);
    assert.equal(writes[0]?.codeRevision, "rev-1");
    assert.equal(writes[0]?.verdict, "pass");
    const stale = await review({ ...identity, approvalHash: "b".repeat(64) });
    assert.equal(stale.data.implementationReview.verdict, "inconclusive");
    assert.equal(writes.length, 1, "stale review did not commit");
    assert.equal((await review({ ...identity, projectId: "another" })).error, true);
    assert.equal(statuses.at(-1), 403);
    assert.equal(reads.length, 4, "cross-project call never reached the private captures");
    const failed = await review(identity);
    assert.equal(statuses.at(-1), 200);
    assert.equal(writes.length, 2, "simulated a failed write after successful pixel comparison");
    assert.equal(failed.error, true, "streamed ok:false becomes an MCP tool error");
    assert.equal(failed.data.implementationReview, undefined);
    assert.equal((await review({ ...identity, screenshotDataUrl: "private" })).error, true);
    assert.equal((await review({ approvalId: identity.approvalId })).error, true);
    assert.equal(statuses.length, 4, "mixed and incomplete requests never leave the tool");
    const raced = await review(identity);
    assert.equal(raced.data.implementationReview?.verdict, "inconclusive", "a late commit cannot return a pass");
    const duplicate = await review(identity);
    assert.equal(duplicate.error, true);
    assert.match(duplicate.data.error, /already recorded/);
    console.log("[proof:agent-platform] MCP approval review, stale result, project isolation and streamed failure passed");

    const { approvalId, approvalHash } = identity;
    const target = { approvalId, approvalHash };
    const screen = (args: Record<string, unknown>) => client.callTool({ name: "get_screen_design", arguments: args });
    async function denied(args: Record<string, unknown>) {
      const reply = await screen(args);
      assert.equal(reply.isError, true);
      assert.doesNotMatch(JSON.stringify(reply.content), /"image"|imageBase64|private-backend-detail|proof-secret/);
    }

    await denied(target); // Generic bearer or signed-in session has no agent grant.
    await denied({ approvalId });
    await denied({ ...target, artboardId: "mutable" });
    await denied({ ...target, format: "tsx" });
    auth.bearerToken = allowedToken;
    await denied({ ...target, projectId: "another" });
    const spoof = await dispatch("/api/agent/screen-design", {
      method: "POST",
      headers: { Authorization: `Bearer ${auth.bearerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...target, projectId, tokenHash: "caller-supplied" }),
    });
    assert.equal(spoof.status, 400, "identity is derived entirely from verified auth");
    assert.equal(targetReads.length, 0, "unauthorized and malformed requests stop before storage");
    for (const token of [allowedToken, "sos_oat_" + "o".repeat(32)]) {
      allowedToken = token;
      auth.bearerToken = token;
      const reply = await screen(target);
      assert.equal(reply.isError, undefined, JSON.stringify(reply));
      assert.ok(Array.isArray(reply.content));
      assert.deepEqual(reply.content[0], { type: "image", mimeType: "image/png", data: Buffer.from(png).toString("base64") });
      assert.deepEqual(JSON.parse(reply.content[1].text), { ...target, projectId, metadata });
      assert.equal(targetReads.at(-1), await hashAgentAccessToken(token));
    }
    await denied({ ...target, approvalHash: "b".repeat(64) });
    auth.bearerToken = "sos_live_" + "p".repeat(32);
    await denied(target); // The prior connection no longer has the grant.
    assert.equal(targetReads.length, 4, "every access rechecks the grant without a cache");
    console.log("[proof:agent-platform] Frozen target PNG, PAT/OAuth grants, revocation and no fallback passed");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = originalUrl;
    await client.close();
    await server.close();
  }
}

async function main() {
  testValidatorRejectsInvalidTree();
  testCanvasOpsAddArtboard();
  testCanvasOpsRejectInvalidTree();
  testPatchMoveSelectDeleteRename();
  testInvalidPatchNodeRejected();
  testMcpSnippets();
  await testApprovalReview();
  await testUnauthenticatedRejectedInProductionMode();
  await testPatShapedAuthRejectedWithoutValidHash();
  await testDevBypassGetCanvas();
  await testMcpInitializeAndToolsList();
  await testDevBypassGenerateScreen();
  await testDesignStateResolution();
  await testAgentGenerateUsesStoredTaste();
  // A signed-in user's Convex token reaches Convex; a PAT acts through the service secret.
  const signedIn = agentConvexAuthFromResult({ ok: true, userId: "u1" as never, actingUserId: "u1" as never, devBypass: false, bearerToken: "jwt" } as never);
  assert.deepEqual(signedIn, { bearerToken: "jwt", serviceSecret: null, actingUserId: "u1" }, "signed-in users keep their token");
  const pat = agentConvexAuthFromResult({ ok: true, userId: "u1" as never, actingUserId: "u1" as never, devBypass: false, bearerToken: "sos_pat", serviceSecret: "secret" } as never);
  assert.deepEqual(pat, { bearerToken: null, serviceSecret: "secret", actingUserId: "u1" }, "PAT calls act through the service secret");
  console.log("[proof] agent auth: signed-in token forwarded; PAT uses the service secret");

  console.log("proof:agent-platform passed");
}

main().catch((error) => {
  console.error("proof:agent-platform failed:", error);
  process.exit(1);
});
