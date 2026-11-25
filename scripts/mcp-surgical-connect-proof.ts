/**
 * Proof gate — Sprint B Task B2:
 *   1. 100% Zero-checkout 5-client MCP connect mergers (executed from /tmp outside repo)
 *      + mergeJsonServer per-server key preservation + Editor Chrome Subtraction checks.
 *   2. Surgical MCP co-editing operations:
 *      - BREAKPOINT_WIDTHS.mobile === 390
 *      - patch_node desktop & mobile overrides, null style clearing, unsetStyleKeys, hidden
 *      - insert_node (index placement, ID collision deduplication, unknown iconName warning)
 *      - move_node (reorder, reparent, root & descendant cycle guards)
 *      - delete_node (subtree removal, selection cleanup, root guard)
 *      - Compact surgical write response + rememberRevision coverage
 *   3. Mobile critique_design patchNode round-trip, X-ray region crops in cross-family judge,
 *      and single-pass PageFacts reuse in checkTaste.
 *
 * Run: npm run proof:mcp-surgical-connect
 */
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildAntigravityOAuthAddCommand,
  buildAntigravityTokenAddCommand,
  buildCodexAddCommand,
  buildCursorMcpAddCommand,
  buildCursorMcpConfig,
  buildCursorOAuthAddCommand,
  buildGeminiCliAddCommand,
  CURSOR_MCP_CONFIG_PATH,
} from "../lib/agent/mcp-config-snippets";
import { mergeJsonServer } from "../packages/connect/src/files";
import {
  applyCanvasAgentOperations,
  getArtboardTree,
} from "../lib/agent/canvas-agent-ops";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { executeAgentCritiqueDesign } from "../lib/agent/agent-critique";
import { checkTaste } from "../lib/taste-check/check-taste";
import type { PageFacts } from "../lib/taste-check/types";
import { OVERRIDE_CLEARED_VALUE } from "../lib/canvas/breakpoint-override";
import { findDesignNodeById, type DesignNode } from "../lib/canvas/design-node";
import { resolveBreakpointTree } from "../lib/canvas/responsive-tree";
import { createEmptyCanvas, type ArtboardItem, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import type { RenderResult } from "../lib/render/types";
import type { TasteProfile } from "../types/taste-profile";

const ROOT = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

async function testZeroCheckoutConnectAndChrome() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "studio-os-b2-connect-"));
  const fakeHome = path.join(tmpRoot, "home");
  const outsideWorkdir = path.join(tmpRoot, "unrelated-project");
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(outsideWorkdir, { recursive: true });

  try {
    const mcpUrl = "https://studio-os.io/api/mcp";
    const token = "sos_live_proof_token_9876543210";

    // Seed existing Antigravity 2.0 config with custom per-server settings + sibling server
    const agConfigPath = path.join(fakeHome, ".gemini", "config", "mcp_config.json");
    mkdirSync(path.dirname(agConfigPath), { recursive: true });
    writeFileSync(
      agConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            github: { serverUrl: "https://example.com/mcp" },
            "studio-os": {
              serverUrl: "https://old.example.com/api/mcp",
              headers: { Authorization: "Bearer stale" },
              tools: { get_selection: { eager: true } },
              disabledTools: ["delete_item"],
              timeoutSeconds: 45,
            },
          },
        },
        null,
        2,
      ),
    );

    // Seed legacy Antigravity path to verify stale studio-os cleanup
    const legacyAgPath = path.join(fakeHome, ".gemini", "antigravity", "mcp_config.json");
    mkdirSync(path.dirname(legacyAgPath), { recursive: true });
    writeFileSync(
      legacyAgPath,
      JSON.stringify(
        {
          mcpServers: {
            "studio-os": { serverUrl: "https://legacy.example.com/api/mcp" },
            "keep-sibling": { serverUrl: "https://sibling.example.com/mcp" },
          },
        },
        null,
        2,
      ),
    );

    const execEnv = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };

    execSync(buildAntigravityOAuthAddCommand(mcpUrl), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });

    const agAfterOAuth = JSON.parse(readFileSync(agConfigPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(agAfterOAuth.mcpServers.github, { serverUrl: "https://example.com/mcp" });
    assert.deepEqual(agAfterOAuth.mcpServers["studio-os"], {
      serverUrl: mcpUrl,
      tools: { get_selection: { eager: true } },
      disabledTools: ["delete_item"],
      timeoutSeconds: 45,
    });

    const legacyAfter = JSON.parse(readFileSync(legacyAgPath, "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    assert.equal("studio-os" in legacyAfter.mcpServers, false, "legacy studio-os entry cleaned up");
    assert.ok("keep-sibling" in legacyAfter.mcpServers, "legacy sibling server preserved");

    // Token mode on Antigravity preserves per-server settings too
    execSync(buildAntigravityTokenAddCommand(mcpUrl, token), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });
    const agAfterToken = JSON.parse(readFileSync(agConfigPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(agAfterToken.mcpServers["studio-os"], {
      serverUrl: mcpUrl,
      headers: { Authorization: `Bearer ${token}` },
      tools: { get_selection: { eager: true } },
      disabledTools: ["delete_item"],
      timeoutSeconds: 45,
    });

    // Cursor OAuth + Token mergers preserve sibling servers & per-server keys
    const cursorConfigPath = path.join(fakeHome, ".cursor", "mcp.json");
    mkdirSync(path.dirname(cursorConfigPath), { recursive: true });
    writeFileSync(
      cursorConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            linear: { url: "https://mcp.linear.app/sse" },
            "studio-os": {
              url: "https://old.example.com/api/mcp",
              headers: { Authorization: "Bearer old" },
              disabledTools: ["request_design"],
            },
          },
        },
        null,
        2,
      ),
    );

    execSync(buildCursorOAuthAddCommand(mcpUrl), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });
    const cursorOAuth = JSON.parse(readFileSync(cursorConfigPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(cursorOAuth.mcpServers.linear, { url: "https://mcp.linear.app/sse" });
    assert.deepEqual(cursorOAuth.mcpServers["studio-os"], {
      url: mcpUrl,
      disabledTools: ["request_design"],
    });

    execSync(buildCursorMcpAddCommand(mcpUrl, token), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });
    const cursorToken = JSON.parse(readFileSync(cursorConfigPath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(cursorToken.mcpServers["studio-os"], {
      url: mcpUrl,
      headers: { Authorization: `Bearer ${token}` },
      disabledTools: ["request_design"],
    });
    assert.equal(
      buildCursorMcpConfig(mcpUrl, token).mcpServers["studio-os"].url,
      mcpUrl,
    );

    // Gemini CLI merger preserves theme, selectedAuthType, and sibling mcpServers
    const geminiSettingsPath = path.join(fakeHome, ".gemini", "settings.json");
    writeFileSync(
      geminiSettingsPath,
      JSON.stringify(
        {
          theme: "Default",
          selectedAuthType: "oauth-personal",
          mcpServers: {
            filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] },
          },
        },
        null,
        2,
      ),
    );
    execSync(buildGeminiCliAddCommand(mcpUrl, token), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });
    const geminiSettings = JSON.parse(readFileSync(geminiSettingsPath, "utf8")) as Record<string, unknown>;
    assert.equal(geminiSettings.theme, "Default");
    assert.equal(geminiSettings.selectedAuthType, "oauth-personal");
    const geminiServers = geminiSettings.mcpServers as Record<string, Record<string, unknown>>;
    assert.ok(geminiServers.filesystem, "sibling Gemini CLI MCP server preserved");
    assert.deepEqual(geminiServers["studio-os"], {
      httpUrl: mcpUrl,
      headers: { Authorization: `Bearer ${token}` },
    });

    // Codex TOML merger preserves top-level keys and other tables without duplicating studio-os
    const codexConfigPath = path.join(fakeHome, ".codex", "config.toml");
    mkdirSync(path.dirname(codexConfigPath), { recursive: true });
    writeFileSync(
      codexConfigPath,
      [
        'model = "o3"',
        'approval_policy = "on-request"',
        "",
        "[mcp_servers.studio-os]",
        'url = "https://stale.example.com/api/mcp"',
        'bearer_token_env_var = "OLD_ENV"',
        "",
        "[mcp_servers.other]",
        'url = "https://other.example.com/mcp"',
        "",
      ].join("\n"),
    );
    execSync(buildCodexAddCommand(mcpUrl, token), {
      cwd: outsideWorkdir,
      env: execEnv,
      stdio: "pipe",
    });
    const codexToml = readFileSync(codexConfigPath, "utf8");
    assert.match(codexToml, /model = "o3"/);
    assert.match(codexToml, /\[mcp_servers\.other\]/);
    assert.equal(
      [...codexToml.matchAll(/\[mcp_servers\.studio-os\]/g)].length,
      1,
      "exactly one [mcp_servers.studio-os] table after update",
    );
    assert.ok(!codexToml.includes("stale.example.com"), "stale Codex URL replaced");
    assert.ok(codexToml.includes(`Bearer ${token}`), "inline Authorization header written");

    // packages/connect/src/files.ts mergeJsonServer preserves tools/disabledTools/timeoutSeconds
    const cliMergeTarget = path.join(tmpRoot, "cli-merge.json");
    writeFileSync(
      cliMergeTarget,
      JSON.stringify(
        {
          mcpServers: {
            "studio-os": {
              serverUrl: "https://old.example.com/api/mcp",
              headers: { Authorization: "Bearer old" },
              tools: { patch_node: { eager: true } },
              disabledTools: ["delete_item"],
              timeoutSeconds: 60,
            },
          },
        },
        null,
        2,
      ),
    );
    const mergeRes = await mergeJsonServer(
      cliMergeTarget,
      "studio-os",
      { serverUrl: mcpUrl },
      { allowBackup: false, privateIfNew: true },
    );
    assert.notEqual(mergeRes, "invalid-json");
    const cliMerged = JSON.parse(readFileSync(cliMergeTarget, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(cliMerged.mcpServers["studio-os"], {
      serverUrl: mcpUrl,
      tools: { patch_node: { eager: true } },
      disabledTools: ["delete_item"],
      timeoutSeconds: 60,
    });
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  // UI & Chrome Subtraction static checks
  const connectPanel = readRepoFile("app/canvas-v1/components/AgentConnectPanel.tsx");
  assert.ok(!connectPanel.includes("$(pwd)/extensions/"), "AgentConnectPanel has zero repo-relative extension commands");
  assert.ok(!connectPanel.includes("packages/connect/src/cli.ts"), "AgentConnectPanel has zero repo-only CLI commands");
  assert.ok(connectPanel.includes("CURSOR_MCP_CONFIG_PATH") || connectPanel.includes(CURSOR_MCP_CONFIG_PATH), "AgentConnectPanel renders ~/.cursor/mcp.json");
  assert.ok(connectPanel.includes('"Antigravity"'), "AgentConnectPanel uses full Antigravity label");
  assert.ok(!connectPanel.includes('tabLabel: "AG"') && !connectPanel.includes('label: "AG"'), "AgentConnectPanel no longer abbreviates Antigravity as AG");
  assert.ok(connectPanel.includes("overflow-x-auto") && connectPanel.includes("whitespace-pre"), "CopyRow <pre> scrolls horizontally without mid-word breaks");
  assert.ok(!connectPanel.includes("whitespace-pre-wrap") && !connectPanel.includes("break-all"), "AgentConnectPanel has zero word-breaking <pre> classes");
  assert.ok(!connectPanel.includes("rounded-lg") && !connectPanel.includes("rounded-xl"), "AgentConnectPanel obeys Studio OS border radius rules");

  const settingsConnections = readRepoFile("app/(dashboard)/settings/AgentConnectionsSection.tsx");
  assert.ok(!settingsConnections.includes("$(pwd)/extensions/"), "Settings AgentConnectionsSection has zero repo-relative extension commands");
  assert.ok(!settingsConnections.includes("packages/connect/src/cli.ts"), "Settings AgentConnectionsSection has zero repo-only CLI commands");
  assert.ok(!settingsConnections.includes("whitespace-pre-wrap") && !settingsConnections.includes("break-all"), "Settings AgentConnectionsSection <pre> blocks do not break mid-token");

  const miniRail = readRepoFile("app/canvas-v1/components/MiniRail.tsx");
  assert.ok(
    miniRail.includes("(agentPresence || !inspectorVisible)"),
    "MiniRail hides idle center Connect agent pill when Inspector is already visible",
  );
  assert.ok(!miniRail.includes("IconShare"), "MiniRail removes duplicate Share button next to Export");

  const inspector = readRepoFile("app/canvas-v1/components/InspectorPanelV3.tsx");
  assert.ok(inspector.includes("<AgentConnectPanel projectId={projectId} />"), "Inspector Agent tab renders AgentConnectPanel directly");
  assert.ok(!inspector.includes("AgentDesignHarnessPanel"), "Inspector removes legacy AgentDesignHarnessPanel");
  assert.equal(
    existsSync(path.join(ROOT, "app/canvas-v1/components/AgentDesignHarnessPanel.tsx")),
    false,
    "Legacy AgentDesignHarnessPanel.tsx is deleted",
  );

  console.log("  ✓ zero-checkout 5-client mergers, per-server key preservation, and chrome subtraction verified");
}

function seedEditableTree(): DesignNode {
  return {
    id: "root",
    type: "frame",
    name: "Landing",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      background: "#ffffff",
    },
    children: [
      {
        id: "hero",
        type: "frame",
        name: "Hero",
        style: {
          display: "flex",
          flexDirection: "row",
          maxWidth: 1200,
          background: "#f5f5f3",
          padding: { top: 80, right: 64, bottom: 80, left: 64 },
          gap: 32,
        },
        children: [
          {
            id: "hero-title",
            type: "text",
            name: "Headline",
            content: { text: "Editorial Precision" },
            style: { fontSize: 56, fontWeight: 700, foreground: "#111111" },
          },
          {
            id: "hero-cta",
            type: "button",
            name: "Primary CTA",
            content: { text: "Start designing" },
            style: { background: "#111111", foreground: "#ffffff" },
          },
        ],
      },
      {
        id: "footer",
        type: "frame",
        name: "Footer",
        style: {
          display: "flex",
          flexDirection: "row",
          padding: { top: 40, right: 64, bottom: 40, left: 64 },
        },
        children: [
          {
            id: "footer-copy",
            type: "text",
            name: "Copyright",
            content: { text: "2026 Studio OS" },
            style: { fontSize: 13, foreground: "#666666" },
          },
        ],
      },
    ],
  };
}

function testSurgicalNodeOperations() {
  const initial = createEmptyCanvas();
  const seeded = applyCanvasAgentOperations(initial, [
    {
      type: "add_artboard",
      name: "Desktop Home",
      breakpoint: "desktop",
      tree: seedEditableTree(),
    },
    {
      type: "add_artboard",
      name: "Mobile Home",
      breakpoint: "mobile",
      tree: seedEditableTree(),
    },
  ]);
  assert.equal(seeded.errors.length, 0, `unexpected seed errors: ${seeded.errors.join("; ")}`);
  const desktopArtboard = seeded.state.items.find(
    (item): item is ArtboardItem => item.kind === "artboard" && item.breakpoint === "desktop",
  )!;
  const mobileArtboard = seeded.state.items.find(
    (item): item is ArtboardItem => item.kind === "artboard" && item.breakpoint === "mobile",
  )!;
  assert.equal(mobileArtboard.width, 390, "mobile artboard width matches BREAKPOINT_WIDTHS.mobile (390)");

  // 1. patch_node: desktop null style clear + partial padding null clear
  const desktopCleared = applyCanvasAgentOperations(seeded.state, [
    {
      type: "patch_node",
      itemId: desktopArtboard.id,
      nodeId: "hero",
      style: {
        maxWidth: null,
        padding: { right: null, left: 48 },
      },
    },
  ]);
  assert.equal(desktopCleared.errors.length, 0);
  const heroAfterDesktopClear = findDesignNodeById(
    getArtboardTree(desktopCleared.state, desktopArtboard.id)!,
    "hero",
  )!;
  assert.equal("maxWidth" in heroAfterDesktopClear.style, false, "null deletes maxWidth on desktop");
  assert.deepEqual(heroAfterDesktopClear.style.padding, {
    top: 80,
    bottom: 80,
    left: 48,
  });

  // 2. patch_node: mobile override + mobile null clear of inherited desktop background + unsetStyleKeys + hidden
  const mobilePatched = applyCanvasAgentOperations(desktopCleared.state, [
    {
      type: "patch_node",
      itemId: desktopArtboard.id,
      nodeId: "hero",
      breakpoint: "mobile",
      style: {
        flexDirection: "column",
        padding: { top: 24, left: 20, right: 20 },
        background: null,
      },
    },
    {
      type: "patch_node",
      itemId: desktopArtboard.id,
      nodeId: "footer",
      hidden: { mobile: true },
    },
  ]);
  assert.equal(mobilePatched.errors.length, 0);
  const treeWithMobile = getArtboardTree(mobilePatched.state, desktopArtboard.id)!;
  const heroSaved = findDesignNodeById(treeWithMobile, "hero")!;
  assert.equal(heroSaved.style.flexDirection, "row", "desktop flexDirection untouched by mobile patch");
  assert.equal(heroSaved.style.padding?.top, 80, "desktop padding.top untouched by mobile patch");
  assert.equal(heroSaved.style.background, "#f5f5f3", "desktop background untouched by mobile null clear");
  assert.deepEqual(findDesignNodeById(treeWithMobile, "footer")?.hidden, { mobile: true });

  const resolvedMobile = resolveBreakpointTree(treeWithMobile, "mobile");
  const heroMobile = findDesignNodeById(resolvedMobile, "hero")!;
  assert.equal(heroMobile.style.flexDirection, "column", "mobile override sets flexDirection");
  assert.equal(heroMobile.style.padding?.top, 24, "mobile override sets padding.top");
  assert.equal(heroMobile.style.padding?.bottom, 80, "mobile padding merges with inherited desktop sides");
  assert.equal(heroMobile.style.background, OVERRIDE_CLEARED_VALUE.background, "null on mobile clears inherited desktop background");
  assert.deepEqual(
    findDesignNodeById(resolvedMobile, "footer")?.hidden,
    { desktop: true, mobile: true },
    "hidden: { mobile: true } resolves to hidden on the active mobile breakpoint",
  );

  // unsetStyleKeys deletes mobile override key so it reverts to desktop "#f5f5f3", and hidden: null restores footer
  const mobileReverted = applyCanvasAgentOperations(mobilePatched.state, [
    {
      type: "patch_node",
      itemId: desktopArtboard.id,
      nodeId: "hero",
      breakpoint: "mobile",
      unsetStyleKeys: ["background"],
    },
    {
      type: "patch_node",
      itemId: desktopArtboard.id,
      nodeId: "footer",
      hidden: null,
    },
  ]);
  assert.equal(mobileReverted.errors.length, 0);
  const treeReverted = getArtboardTree(mobileReverted.state, desktopArtboard.id)!;
  assert.equal(findDesignNodeById(treeReverted, "footer")?.hidden, undefined, "hidden: null clears node.hidden");
  const resolvedMobileReverted = resolveBreakpointTree(treeReverted, "mobile");
  assert.equal(findDesignNodeById(resolvedMobileReverted, "footer")?.hidden, undefined, "footer visible on mobile again");
  const heroMobileReverted = findDesignNodeById(resolvedMobileReverted, "hero")!;
  assert.equal(
    heroMobileReverted.style.background,
    "#f5f5f3",
    "unsetStyleKeys reverts mobile background to desktop value",
  );

  // 3. insert_node: index placement, duplicate ID deduplication, and unknown iconName warning
  const inserted = applyCanvasAgentOperations(mobileReverted.state, [
    {
      type: "insert_node",
      itemId: desktopArtboard.id,
      parentId: "hero",
      index: 1,
      node: {
        id: "hero-title", // deliberately collides with existing hero-title!
        type: "frame",
        name: "Badge Row",
        style: { display: "flex", flexDirection: "row", gap: 8 },
        children: [
          {
            id: "badge-icon",
            type: "icon",
            name: "Custom Icon",
            content: { iconName: "nonexistent-custom-glyph" },
            style: { width: 16, height: 16, foreground: "#111111" },
          },
        ],
      },
    },
  ]);
  assert.equal(inserted.errors.length, 0, `insert_node errors: ${inserted.errors.join("; ")}`);
  assert.ok(inserted.insertedNodeId, "insert_node returns insertedNodeId");
  assert.notEqual(inserted.insertedNodeId, "hero-title", "colliding ID was deduplicated");
  assert.ok(
    inserted.warnings.some((w) => w.includes("nonexistent-custom-glyph") && w.includes('normalized to "circle"')),
    `expected unknown icon warning, got: ${inserted.warnings.join("; ")}`,
  );
  const heroAfterInsert = findDesignNodeById(
    getArtboardTree(inserted.state, desktopArtboard.id)!,
    "hero",
  )!;
  assert.equal(heroAfterInsert.children?.[0]?.id, "hero-title", "original hero-title preserved at index 0");
  assert.equal(heroAfterInsert.children?.[1]?.id, inserted.insertedNodeId, "inserted subtree placed at index 1");
  const insertedIcon = findDesignNodeById(heroAfterInsert, "badge-icon")!;
  assert.equal(insertedIcon.content?.iconName, "circle", "unknown icon normalized to circle");

  // 4. move_node: reorder, reparent, and cycle/root refusal
  const moved = applyCanvasAgentOperations(inserted.state, [
    {
      type: "move_node",
      itemId: desktopArtboard.id,
      nodeId: inserted.insertedNodeId!,
      newParentId: "footer",
      index: 0,
    },
  ]);
  assert.equal(moved.errors.length, 0);
  const treeAfterMove = getArtboardTree(moved.state, desktopArtboard.id)!;
  assert.equal(
    findDesignNodeById(treeAfterMove, "footer")?.children?.[0]?.id,
    inserted.insertedNodeId,
    "move_node reparented subtree to footer[0]",
  );

  const illegalMoves = applyCanvasAgentOperations(moved.state, [
    {
      type: "move_node",
      itemId: desktopArtboard.id,
      nodeId: "root",
      newParentId: "footer",
    },
    {
      type: "move_node",
      itemId: desktopArtboard.id,
      nodeId: "footer",
      newParentId: inserted.insertedNodeId!,
    },
  ]);
  assert.equal(illegalMoves.applied.length, 0);
  assert.equal(illegalMoves.errors.length, 2, "refuses root move and self/descendant cycle move");

  // 5. delete_node: select inserted node, delete it, verify selection cleanup + root refusal
  const withSelected = applyCanvasAgentOperations(moved.state, [
    {
      type: "set_selection",
      activeItemId: desktopArtboard.id,
      selectedNodeId: "badge-icon",
    },
  ]);
  const deleted = applyCanvasAgentOperations(withSelected.state, [
    {
      type: "delete_node",
      itemId: desktopArtboard.id,
      nodeId: inserted.insertedNodeId!,
    },
    {
      type: "delete_node",
      itemId: desktopArtboard.id,
      nodeId: "root",
    },
  ]);
  assert.deepEqual(deleted.applied, [`delete_node:${desktopArtboard.id}:${inserted.insertedNodeId}`]);
  assert.equal(deleted.errors.length, 1, "refuses deleting root node");
  assert.equal(
    findDesignNodeById(getArtboardTree(deleted.state, desktopArtboard.id)!, inserted.insertedNodeId!),
    null,
    "deleted subtree removed from tree",
  );
  assert.equal(deleted.state.selection.selectedNodeId, null, "selection cleared when ancestor node deleted");

  // 6. MCP tool registration + route wiring checks
  const registered = new Set<string>();
  const fakeServer = {
    registerTool: (name: string) => {
      registered.add(name);
    },
  } as unknown as McpServer;
  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.io",
    headers: { Authorization: "Bearer test" },
    boundProjectId: null,
    fetchImpl: fetch,
  }));
  for (const tool of ["patch_node", "insert_node", "delete_node", "move_node"]) {
    assert.ok(registered.has(tool), `MCP registry exposes ${tool}`);
  }
  assert.equal(registered.size, 31, "MCP registry registers all 31 tools");

  const canvasRoute = readRepoFile("app/api/agent/canvas/route.ts");
  assert.ok(
    canvasRoute.includes("isSurgicalOnly ? {} : { summary: buildCanvasSummary(write.state) }"),
    "surgical writes omit full canvas summary unless includeSummary is true",
  );
  for (const routeFile of [
    "app/api/agent/canvas/route.ts",
    "app/api/agent/render/route.ts",
    "app/api/agent/critique-design/route.ts",
    "app/api/agent/references/route.ts",
  ]) {
    assert.ok(
      readRepoFile(routeFile).includes("rememberRevision("),
      `${routeFile} records revision snapshots via rememberRevision`,
    );
  }

  console.log("  ✓ surgical patch_node (desktop + mobile + null clear), insert_node, move_node, delete_node, and icon warning verified");
}

async function testMobileCritiqueAndSinglePassFacts() {
  // Create a synthetic 200x200 PNG data URL for a reference with an X-ray lasso region
  const pngBuf = await sharp({
    create: { width: 200, height: 200, channels: 3, background: { r: 28, g: 32, b: 38 } },
  })
    .png()
    .toBuffer();
  const refDataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

  const tree: DesignNode = {
    id: "root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 1440, background: "#ffffff" },
    children: [
      {
        id: "hero",
        type: "frame",
        name: "Hero",
        style: {
          display: "flex",
          flexDirection: "column",
          padding: { top: 80, right: 64, bottom: 80, left: 64 },
        },
        responsiveOverrides: {
          mobile: {
            padding: { top: 13, right: 16, bottom: 24, left: 16 }, // 13px is off-grid!
          },
        },
        children: [
          {
            id: "hero-h1",
            type: "text",
            name: "Headline",
            content: { text: "Mobile Precision" },
            style: { fontSize: 32, fontWeight: 700, foreground: "#111111" },
          },
        ],
      },
    ],
  };

  const artboard: ArtboardItem = {
    id: "art-mobile-test",
    kind: "artboard",
    siteId: "site-1",
    name: "Landing",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    breakpoint: "desktop",
    pageTree: tree,
  };

  const refItem: ReferenceItem = {
    id: "ref-lasso-1",
    kind: "reference",
    title: "Swiss Poster",
    imageUrl: refDataUrl,
    source: "upload",
    x: -500,
    y: 0,
    width: 200,
    height: 200,
    zIndex: 0,
    locked: false,
    weight: "primary",
    regions: [
      {
        role: "typography",
        bbox: [0.1, 0.1, 0.5, 0.4],
      },
    ],
  };

  const mockRender: RenderResult = {
    cacheKey: "proof:390x600@1",
    treeHash: "proof-mobile-hash",
    png: refDataUrl,
    viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
    document: { width: 390, height: 600 },
    fonts: [{ family: "Inter", loaded: true }],
    ms: 12,
    nodes: {
      root: {
        id: "root",
        type: "frame",
        box: { x: 0, y: 0, width: 390, height: 600 },
        overflowX: 0,
        overflowY: 0,
        color: "rgba(17, 17, 17, 1)",
        backgroundColor: "rgba(255, 255, 255, 1)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      hero: {
        id: "hero",
        type: "frame",
        box: { x: 0, y: 0, width: 390, height: 240 },
        overflowX: 0,
        overflowY: 0,
        color: "rgba(17, 17, 17, 1)",
        backgroundColor: "rgba(255, 255, 255, 1)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      "hero-h1": {
        id: "hero-h1",
        type: "text",
        box: { x: 16, y: 13, width: 358, height: 40 },
        overflowX: 0,
        overflowY: 0,
        color: "rgba(17, 17, 17, 1)",
        backgroundColor: "rgba(255, 255, 255, 1)",
        overImage: false,
        fontSize: 32,
        fontWeight: 700,
        textLength: 16,
      },
    },
  };

  let judgeRefsReceived: Array<{ label?: string; url: string }> = [];
  const critique = await executeAgentCritiqueDesign(
    {
      itemId: artboard.id,
      tree,
      width: 390,
      breakpoint: "mobile",
      prompt: "Critique mobile hero spacing and typography",
      tasteProfile: { summary: "Minimal Swiss precision" } as TasteProfile,
      canvasItems: [artboard, refItem],
      authorModel: "anthropic",
    },
    {
      render: async () => mockRender,
      runTasteCheck: async () => ({
        resultVersion: 1,
        verdict: "on-taste",
        readings: [
          { id: "palette", state: "match", reading: "Matches palette" },
          { id: "typography", state: "match", reading: "Inter" },
          { id: "spacing", state: "match", reading: "24px" },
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
          sectionPadding: { min: 20, max: 64 },
          radius: { min: 0, max: 8 },
          noShadow: false,
        },
        widths: [390],
      }),
      hasKey: (model) => model.startsWith("openai/"),
      runJudge: async (_candidate, ctx) => {
        judgeRefsReceived = ctx.references ?? [];
        return {
          judgeModel: "openai/gpt-5",
          scores: { intent: 8, craft: 8, hierarchy: 8, originality: 8 },
          rationale: "Clean mobile hierarchy.",
          regionIssues: [],
        };
      },
    },
  );

  // Verify X-ray region crops were included alongside full reference for the visual critic
  assert.equal(judgeRefsReceived.length, 2, "judge receives full reference + X-ray lasso region crop");
  assert.match(judgeRefsReceived[1]!.label ?? "", /region 1 · role: typography/, "region crop carries role label");

  // Verify mobile critique emits patchNode with breakpoint: "mobile" and round-trips cleanly!
  const spacingIssue = critique.checks.issues.find((i) => i.id === "spacing:hero");
  assert.ok(spacingIssue?.patchNode, "mobile spacing issue includes ready-to-apply patchNode");
  assert.equal(spacingIssue!.patchNode!.breakpoint, "mobile");

  const canvas = createEmptyCanvas();
  canvas.items.push(artboard);
  const patchedMobile = applyCanvasAgentOperations(canvas, [
    {
      type: "patch_node",
      itemId: spacingIssue!.patchNode!.itemId,
      nodeId: spacingIssue!.patchNode!.nodeId,
      breakpoint: spacingIssue!.patchNode!.breakpoint,
      style: spacingIssue!.patchNode!.style,
    },
  ]);
  assert.equal(patchedMobile.errors.length, 0);
  const updatedHero = findDesignNodeById(getArtboardTree(patchedMobile.state, artboard.id)!, "hero")!;
  assert.equal(updatedHero.style.padding?.top, 80, "desktop padding.top remains 80 after mobile critique fix");
  assert.equal(
    (updatedHero.responsiveOverrides?.mobile?.padding as { top?: number })?.top,
    12,
    "mobile override padding.top snapped to 12px",
  );

  // Verify checkTaste reuses pre-collected PageFacts without launching a second browser pass
  const preCollectedFacts: PageFacts = {
    viewport: { width: 1440 },
    document: { width: 1440, height: 600 },
    root: { x: 0, y: 0, width: 1440, height: 600 },
    truncated: false,
    sections: [
      {
        key: "body>div>section:nth-of-type(1)",
        nodeId: "hero",
        box: { x: 0, y: 0, width: 1440, height: 240 },
        spaceAbove: 80,
        spaceBelow: 80,
      },
    ],
    elements: [
      {
        key: "body>div>section:nth-of-type(1)>h1",
        nodeId: "hero-h1",
        tag: "h1",
        box: { x: 64, y: 80, width: 600, height: 64 },
        textLength: 16,
        text: "Mobile Precision",
        inHeading: true,
        color: "rgba(17, 17, 17, 1)",
        fill: "rgba(255, 255, 255, 1)",
        fillUndecided: false,
        fontFamily: "Inter",
        fontFailed: false,
        fontSize: 56,
        radius: 0,
        hasBorder: false,
        hasShadow: false,
        isImage: false,
      },
    ],
  };

  const fullTaste: TasteProfile = {
    summary: "Minimal technical design with clean hierarchy.",
    adjectives: ["minimal", "precise"],
    archetypeMatch: "minimal-tech",
    archetypeConfidence: 0.9,
    layoutBias: {
      density: "spacious",
      rhythm: "uniform",
      heroStyle: "contained",
      sectionFlow: "stacked",
      gridBehavior: "strict",
      whitespaceIntent: "breathing",
    },
    typographyTraits: {
      scale: "moderate",
      headingTone: "editorial",
      bodyTone: "technical",
      contrast: "high",
      casePreference: "mixed",
      recommendedPairings: ["Inter", "Inter"],
    },
    colorBehavior: {
      mode: "light",
      palette: "restrained",
      accentStrategy: "single-pop",
      saturation: "muted",
      temperature: "neutral",
      suggestedColors: {
        background: "#FFFFFF",
        surface: "#F5F5F3",
        text: "#111111",
        accent: "#4B57DB",
      },
    },
    imageTreatment: {
      style: "product",
      sizing: "contained",
      treatment: "raw",
      cornerRadius: "subtle",
      borders: false,
      shadow: "none",
      aspectPreference: "landscape",
    },
    ctaTone: {
      style: "technical",
      shape: "subtle-radius",
      hierarchy: "primary-dominant",
    },
    avoid: [],
    confidence: 0.9,
    referenceCount: 1,
    dominantReferenceType: "ui-screenshot",
    warnings: [],
  };

  let measureCalls = 0;
  const tasteRes = await checkTaste({
    taste: fullTaste,
    source: {
      kind: "artboard",
      tree,
      width: 1440,
      facts: preCollectedFacts,
    },
    measure: async () => {
      measureCalls += 1;
      throw new Error("measure should not be called when pre-collected facts are provided");
    },
  });
  assert.equal(measureCalls, 0, "pre-collected PageFacts avoids launching a second Chromium pass");
  assert.deepEqual(tasteRes.widths, [1440]);

  console.log("  ✓ mobile critique patchNode round-trip, X-ray region crops, and single-pass PageFacts verified");
}

async function main() {
  await testZeroCheckoutConnectAndChrome();
  testSurgicalNodeOperations();
  await testMobileCritiqueAndSinglePassFacts();
  console.log("proof:mcp-surgical-connect passed (3/3)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
