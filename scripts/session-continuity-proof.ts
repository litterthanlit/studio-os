/**
 * Keep AGENTS.md as the shared entry point for repository work.
 * Shipped plugin instructions cover the live MCP surface.
 *
 * Run: npm run proof:session-continuity
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  const abs = path.join(ROOT, relPath);
  assert.ok(existsSync(abs), `missing file: ${relPath}`);
  return readFileSync(abs, "utf8");
}

function testEntryDocsPointWithoutStaleLinks() {
  const guide = readRepoFile("AGENTS.md");
  assert.equal(readRepoFile("CLAUDE.md").trim(), "@AGENTS.md", "Claude Code should import the shared guide");
  assert.ok(!guide.includes("HANDOFF-CHECKPOINT.md"), "AGENTS.md requires a deleted checkpoint");
  const scripts = JSON.parse(readRepoFile("package.json")).scripts;
  for (const command of ["verify", "proof:all", "proof:session-continuity", "proof:repo-invariants"]) {
    assert.ok(guide.includes(`npm run ${command}`), `AGENTS.md is missing npm run ${command}`);
    assert.ok(Object.hasOwn(scripts, command), `missing npm script: ${command}`);
  }
  const readme = readRepoFile("README.md");
  const agentsSection = readme.split("## For AI Agents")[1]?.split("\n## ")[0] ?? "";
  assert.ok(agentsSection.includes("](AGENTS.md)"), "README must link to the shared guide");
  assert.ok(agentsSection.includes("extensions/cursor"), "README must distinguish the shipped plugin");
}

function testPluginIsNotArchitectureSource() {
  for (const client of ["cursor", "claude", "antigravity", "gemini"]) {
    const readme = readRepoFile(`extensions/${client}/README.md`);
    const skill = readRepoFile(`extensions/${client}/skills/studio-canvas/SKILL.md`);
    for (const doc of [readme, skill]) {
      assert.ok(doc.includes("AGENTS.md"), `${client} must direct contributors to AGENTS.md`);
    }
    if (client === "claude" || client === "antigravity") {
      assert.ok(readme.includes("Do not start here"), `${client} README must redirect contributors`);
    }
    if (client === "cursor") {
      assert.match(readme, /live|MCP/);
      assert.ok(skill.includes("studio-os.io/api/mcp"), "Cursor skill must describe live canvas editing");
    }
  }
}

function testProductInvariantsStillHold() {
  const designNode = readRepoFile("lib/canvas/design-node.ts");
  assert.ok(designNode.includes('"frame"'), "DesignNode types missing frame");
  assert.ok(designNode.includes('"text"'), "DesignNode types missing text");
  assert.ok(designNode.includes('"image"'), "DesignNode types missing image");
  assert.ok(designNode.includes('"button"'), "DesignNode types missing button");
  assert.ok(designNode.includes('"divider"'), "DesignNode types missing divider");

  const schema = readRepoFile("convex/schema.ts");
  assert.ok(schema.includes("canvasDocuments"), "Convex schema missing canvasDocuments");

  const projects = readRepoFile("convex/projects.ts");
  assert.ok(projects.includes("loadCanvas"), "convex/projects.ts missing loadCanvas");
  assert.ok(projects.includes("saveCanvas"), "convex/projects.ts missing saveCanvas");
}

function testEntryDocsMatchCode() {
  const guide = readRepoFile("AGENTS.md");
  for (const stale of ["Delta +4", "No automated test suite", "ignoreBuildErrors: true", "TS errors ignored"]) {
    assert.ok(!guide.includes(stale), `AGENTS.md states something the code contradicts: "${stale}"`);
  }
  const nextConfig = readRepoFile("next.config.ts");
  assert.ok(!nextConfig.includes("ignoreBuildErrors"), "next.config.ts ignores build errors; update caveat if intended");

  const registry = readRepoFile("lib/agent/mcp-tool-registry.ts");
  const tools = [...registry.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)].map((match) => match[1]!);
  assert.ok(tools.length >= 31, `expected at least 31 registered MCP tools, found ${tools.length}`);

  const toolDocFiles = [
    "extensions/cursor/skills/studio-canvas/SKILL.md",
    "extensions/claude/skills/studio-canvas/SKILL.md",
    "extensions/antigravity/skills/studio-canvas/SKILL.md",
    "extensions/gemini/skills/studio-canvas/SKILL.md",
    "extensions/gemini/GEMINI.md",
  ] as const;
  for (const docPath of toolDocFiles) {
    const docText = readRepoFile(docPath);
    assert.ok(docText.includes("If `inspect_cloud_session` is unavailable, skip this section."), docPath);
    assert.match(docText, /Ideas in the running app.*tryIdeasCommand/, docPath);
    assert.ok(docText.includes("`compose_cloud_option`"), docPath);
    assert.ok(docText.includes("`resolvePins`"), docPath);
    for (const tool of tools) {
      assert.ok(docText.includes(`\`${tool}\``), `${docPath} does not list the registered tool ${tool}`);
    }
  }
}

function main() {
  testEntryDocsPointWithoutStaleLinks();
  testPluginIsNotArchitectureSource();
  testProductInvariantsStillHold();
  testEntryDocsMatchCode();
  console.log("proof:session-continuity passed (4/4)");
}

main();
