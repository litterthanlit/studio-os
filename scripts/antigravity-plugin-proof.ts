/**
 * Proof gate: the Google Antigravity plugin conforms to the Antigravity plugin
 * manifest schema, bundles zero credentials, and configures eager core tools
 * that exist in Studio OS's MCP tool registry.
 *
 * Run: npm run proof:antigravity-plugin
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { COMPACT_MCP_MODEL_TOOLS } from "../lib/agent/mcp-tool-registry";

const ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR = path.join(ROOT, "extensions/antigravity");
const FORBIDDEN = ["sos_live_", "sos_oat_", "sos_ort_", "Bearer ", "STUDIO_OS_API_TOKEN"];

const ALLOWED_MANIFEST_KEYS = new Set([
  "$schema",
  "name",
  "displayName",
  "description",
  "version",
  "disabled",
  "logo",
  "suggestedPrompts",
  "skills",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);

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

function testManifest() {
  const manifest = readJson(path.join(PLUGIN_DIR, "plugin.json"));
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `unexpected plugin.json key: ${key}`);
  }
  assert.equal(manifest.$schema, "https://antigravity.google/schemas/v1/plugin.json");
  const name = String(manifest.name ?? "");
  assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/, "name must be lowercase kebab-case");
  assert.doesNotMatch(name, /^(antigravity|gemini|claude|cursor)(-|$)/i, "name must not lead with platform branding");
  const displayName = String(manifest.displayName ?? "");
  assert.equal(displayName, "Studio OS");
  assert.doesNotMatch(displayName, /^(antigravity|gemini|claude|cursor)\b/i, "displayName must not lead with platform branding");
  assert.doesNotMatch(displayName, /\b(plugin|mcp)$/i, "displayName must omit Plugin/MCP suffix");
  assert.match(String(manifest.version), /^\d+\.\d+\.\d+/, "version must be semver");
  const description = String(manifest.description ?? "");
  assert.ok(
    description.length >= 120 && description.length <= 160,
    `description should be 120-160 chars for Marketplace cards (got ${description.length})`,
  );
  assert.ok(
    Array.isArray(manifest.suggestedPrompts) &&
      manifest.suggestedPrompts.length >= 1 &&
      manifest.suggestedPrompts.length <= 3,
    "suggestedPrompts has 1-3 items",
  );
  const author = manifest.author as { name?: string; url?: string } | undefined;
  assert.ok(author && typeof author.name === "string" && author.name.length > 0, "author.name present");
  assert.match(String(author?.url ?? ""), /^https:\/\//, "author.url uses https://");
  assert.match(String(manifest.homepage ?? ""), /^https:\/\//, "homepage uses https://");
  assert.match(String(manifest.repository ?? ""), /^https:\/\//, "repository uses https://");
  const keywords = manifest.keywords as unknown[];
  assert.ok(
    Array.isArray(keywords) && keywords.every((k) => typeof k === "string" && k === k.toLowerCase()),
    "keywords are lowercase strings",
  );
  const logoRel = String(manifest.logo ?? "");
  assert.ok(logoRel.length > 0 && !path.isAbsolute(logoRel), "logo is a relative path");
  const logoPath = path.join(PLUGIN_DIR, logoRel);
  assert.ok(existsSync(logoPath), `logo exists: ${logoRel}`);
  const svg = readFileSync(logoPath, "utf8");
  assert.match(svg, /width="160"\s+height="160"/, "logo is 1:1 square >= 128px");
  console.log("[proof] manifest: plugin.json matches Antigravity Marketplace schema, branding, and logo rules");
}

function testMcpConfig() {
  const raw = readFileSync(path.join(PLUGIN_DIR, "mcp_config.json"), "utf8");
  assert.ok(!raw.includes("${"), "mcp_config.json has no ${} variable substitutions");
  const config = JSON.parse(raw) as { mcpServers?: Record<string, Json> };
  const servers = Object.entries(config.mcpServers ?? {});
  assert.equal(servers.length, 1, "exactly one MCP server");
  const [name, server] = servers[0];
  assert.equal(name, "canvas", "server key avoids redundant studio-os_studio-os namespace (becomes studio-os_canvas)");
  assert.match(String(server.serverUrl), /^https:\/\/.+\/api\/mcp$/, "serverUrl uses https and ends in /api/mcp");
  assert.ok(!("headers" in server), "no headers key (browser OAuth sign-in)");
  assert.ok(!("variables" in server), "no variables key (installs enabled immediately)");
  assert.ok(!("url" in server) && !("httpUrl" in server), "uses canonical serverUrl key");

  const registry = readFileSync(path.join(ROOT, "lib/agent/mcp-tool-registry.ts"), "utf8");
  const registeredTools = new Set(
    [...registry.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)].map((match) => match[1]!),
  );
  const tools = (server.tools ?? {}) as Record<string, { eager?: boolean }>;
  const eagerTools = Object.entries(tools)
    .filter(([, cfg]) => cfg?.eager === true)
    .map(([toolName]) => toolName);
  assert.ok(eagerTools.length >= 3, "configures core tools for eager loading");
  for (const toolName of eagerTools) {
    assert.ok(registeredTools.has(toolName), `eager tool "${toolName}" is not registered in mcp-tool-registry.ts`);
    assert.ok(COMPACT_MCP_MODEL_TOOLS.has(toolName), `eager tool "${toolName}" must be in the default compact MCP profile`);
  }
  console.log(`[proof] mcp: studio-os_${name} at /api/mcp with no credentials, ${eagerTools.length} valid compact eager tools`);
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
  console.log(`[proof] secrets: ${files.length} files free of credential strings`);
}

function testSkillsAndReadme() {
  const skillsDir = path.join(PLUGIN_DIR, "skills");
  const skillFolders = readdirSync(skillsDir).filter((name) =>
    statSync(path.join(skillsDir, name)).isDirectory(),
  );
  assert.deepEqual(
    [...skillFolders].sort(),
    ["check-taste", "pull-canvas-changes", "studio-canvas"],
    "expected bundled Antigravity skills",
  );
  for (const folder of skillFolders) {
    const text = readFileSync(path.join(skillsDir, folder, "SKILL.md"), "utf8");
    const match = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(match, `${folder}/SKILL.md has YAML frontmatter`);
    const nameMatch = match[1].match(/^name:\s*(\S+)/m);
    assert.equal(nameMatch?.[1], folder, `${folder}/SKILL.md frontmatter name matches folder name`);
    assert.match(match[1], /^description:\s*\S+/m, `${folder}/SKILL.md has description`);
  }

  const canvasSkill = readFileSync(path.join(skillsDir, "studio-canvas/SKILL.md"), "utf8");
  assert.ok(canvasSkill.includes("AGENTS.md"), "studio-canvas skill points repo contributors to AGENTS.md");
  assert.ok(canvasSkill.includes("get_run"), "studio-canvas skill documents get_run polling");

  const readme = readFileSync(path.join(PLUGIN_DIR, "README.md"), "utf8");
  assert.ok(readme.includes("Do not start here") && readme.includes("AGENTS.md"), "README points to AGENTS.md");
  assert.ok(readme.includes("~/.gemini/config/mcp_config.json"), "README uses Antigravity 2.0 config path");
  assert.ok(!readme.includes("](../../"), "README must not contain broken relative links outside the plugin bundle");
  console.log(`[proof] skills: ${skillFolders.length} valid skills + Marketplace README verified`);
}

testManifest();
testMcpConfig();
testNoSecrets();
testSkillsAndReadme();
console.log("antigravity-plugin proof passed");
