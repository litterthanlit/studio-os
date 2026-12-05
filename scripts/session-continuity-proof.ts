/**
 * Proof gate — coding-agent session continuity lives in-repo.
 *
 * The next agent must be able to start from SESSION.md without rediscovering
 * architecture from extensions/cursor/. This gate fails when that contract drifts.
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

function sectionBodyIfPresent(md: string, heading: string): string | null {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+\S/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

function canonicalPaths(md: string): string[] {
  const body = sectionBodyIfPresent(md, "Canonical paths");
  if (!body) return [];
  const paths = [...body.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1])
    .filter((value): value is string => Boolean(value))
    .filter((value) => value.endsWith(".md") || value.endsWith(".ts") || value.endsWith(".tsx") || value.endsWith(".json"));
  return [...new Set(paths)];
}

function testEntryDocsPointWithoutStaleLinks() {
  if (existsSync(path.join(ROOT, "SESSION.md"))) {
    const session = readRepoFile("SESSION.md");
    for (const relPath of canonicalPaths(session)) {
      assert.ok(existsSync(path.join(ROOT, relPath)), `canonical path listed in SESSION.md does not exist: ${relPath}`);
    }
  }

  if (existsSync(path.join(ROOT, "AGENTS.md"))) {
    const agents = readRepoFile("AGENTS.md");
    assert.ok(
      !agents.includes("HANDOFF-CHECKPOINT.md"),
      "AGENTS.md still requires HANDOFF-CHECKPOINT.md — that file does not exist",
    );
    assert.ok(
      !agents.includes("studio-os/CLAUDE.md"),
      "AGENTS.md still uses nested studio-os/CLAUDE.md path; CLAUDE.md is at repo root",
    );
  }

  const readme = readRepoFile("README.md");
  const agentsSection = readme.split("## For AI Agents")[1] ?? "";
  assert.ok(agentsSection.includes("extensions/cursor"), "README For AI Agents must warn not to start from extensions/cursor");
}

function testPluginIsNotArchitectureSource() {
  const pointsAtRootDoc = (text: string) => text.includes("SESSION.md") || text.includes("AGENTS.md");

  const pluginReadme = readRepoFile("extensions/cursor/README.md");
  assert.ok(
    pointsAtRootDoc(pluginReadme),
    "plugin README must send coding agents to SESSION.md or AGENTS.md",
  );
  assert.ok(
    pluginReadme.includes("live") || pluginReadme.includes("MCP"),
    "plugin README should still describe the live MCP",
  );
  const claudeReadme = readRepoFile("extensions/claude/README.md");
  assert.ok(
    claudeReadme.includes("Do not start here") && pointsAtRootDoc(claudeReadme),
    "Claude plugin README must say not to start here and point to SESSION.md or AGENTS.md",
  );
  const antigravityReadme = readRepoFile("extensions/antigravity/README.md");
  assert.ok(
    antigravityReadme.includes("Do not start here") && pointsAtRootDoc(antigravityReadme),
    "Antigravity plugin README must say not to start here and point to SESSION.md or AGENTS.md",
  );

  const skill = readRepoFile("extensions/cursor/skills/studio-canvas/SKILL.md");
  assert.ok(
    skill.includes("studio-os.io/api/mcp"),
    "plugin skill is MCP canvas editing — keep that, do not turn it into the repo architecture guide",
  );
  assert.ok(
    pointsAtRootDoc(skill),
    "plugin skill must send coding agents to SESSION.md or AGENTS.md instead of becoming the architecture guide",
  );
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
  if (existsSync(path.join(ROOT, "CLAUDE.md"))) {
    const claude = readRepoFile("CLAUDE.md");
    for (const stale of [
      "Delta +4",
      "No automated test suite",
      "ignoreBuildErrors: true",
      "TS errors ignored",
    ]) {
      assert.ok(!claude.includes(stale), `CLAUDE.md states something the code contradicts: "${stale}"`);
    }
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
