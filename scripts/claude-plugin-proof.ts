/**
 * Proof gate: the Claude Code plugin is well formed and carries no credentials.
 *
 * Run: npm run proof:claude-plugin
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR = path.join(ROOT, "extensions/claude");
const FORBIDDEN = ["sos_live_", "sos_oat_", "Bearer ", "STUDIO_OS_API_TOKEN"];

type Json = Record<string, unknown>;

function readJson(file: string): Json {
  return JSON.parse(readFileSync(file, "utf8")) as Json;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

function testManifests() {
  const marketplace = readJson(path.join(ROOT, ".claude-plugin/marketplace.json")) as {
    name?: unknown;
    plugins?: { name: string; source: string }[];
  };
  assert.equal(typeof marketplace.name, "string", "marketplace has a name");
  assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.length > 0, "marketplace lists a plugin");
  for (const entry of marketplace.plugins ?? []) {
    const dir = path.join(ROOT, entry.source);
    assert.ok(existsSync(dir) && statSync(dir).isDirectory(), `marketplace source exists: ${entry.source}`);
  }
  const plugin = readJson(path.join(PLUGIN_DIR, ".claude-plugin/plugin.json")) as { name?: unknown; version?: unknown };
  assert.equal(typeof plugin.name, "string", "plugin.json has a name");
  assert.equal(typeof plugin.version, "string", "plugin.json has a version");
  assert.ok(
    (marketplace.plugins ?? []).some((entry) => entry.name === plugin.name),
    "marketplace entry name matches plugin.json name",
  );
  console.log("[proof] manifests: marketplace.json and plugin.json parse, source exists, names match");
}

function testMcpConfig() {
  const config = readJson(path.join(PLUGIN_DIR, ".mcp.json")) as { mcpServers?: Record<string, Json> };
  const servers = Object.entries(config.mcpServers ?? {});
  assert.equal(servers.length, 1, "exactly one MCP server");
  const [, server] = servers[0];
  assert.equal(server.type, "http", "server type is http");
  assert.match(String(server.url), /\/api\/mcp$/, "server url ends in /api/mcp");
  assert.ok(!("headers" in server), "server has no headers key");
  assert.deepEqual(Object.keys(server).sort(), ["type", "url"], "server has only type and url (no headersHelper, oauth or env)");
  assert.ok(!readFileSync(path.join(PLUGIN_DIR, ".mcp.json"), "utf8").includes("${"), ".mcp.json has no ${} substitutions");
  const manifest = readJson(path.join(PLUGIN_DIR, ".claude-plugin/plugin.json"));
  assert.ok(!("mcpServers" in manifest), "plugin.json declares no mcpServers");
  assert.ok(!("hooks" in manifest), "plugin.json declares no hooks");
  console.log("[proof] mcp: one http server at /api/mcp with no headers");
}

function testNoSecrets() {
  const files = walk(PLUGIN_DIR);
  assert.ok(files.length > 0, "plugin has files");
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const needle of FORBIDDEN) {
      assert.ok(!text.includes(needle), `${path.relative(ROOT, file)} must not contain "${needle}"`);
    }
  }
  console.log(`[proof] secrets: ${files.length} files free of token strings`);
}

function testSkill() {
  const text = readFileSync(path.join(PLUGIN_DIR, "skills/studio-canvas/SKILL.md"), "utf8");
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, "SKILL.md has frontmatter");
  assert.match(match[1], /^name:\s*\S+/m, "frontmatter has name");
  assert.match(match[1], /^description:\s*\S+/m, "frontmatter has description");
  console.log("[proof] skill: frontmatter has name and description");
}

testManifests();
testMcpConfig();
testNoSecrets();
testSkill();
console.log("claude-plugin proof passed");
