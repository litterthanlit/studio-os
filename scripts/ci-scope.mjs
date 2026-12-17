// Consume git diff --name-only --no-renames -z. Empty input (main, manual
// dispatch, or an empty diff) deliberately selects the full suite.
import { readFileSync } from "node:fs";

const files = readFileSync(0, "utf8").split("\0").filter(Boolean);
const touches = (...prefixes) => files.some((path) => prefixes.some((prefix) => path.startsWith(prefix)));
const full = !files.length || touches(
  ".github/", "scripts/ci-scope", "scripts/run-all-proofs", "package.json", "package-lock.json",
  "next.config.", "tsconfig.json", "eslint.config.", "scripts/eslint-plugin-",
);
const docs = files.every((path) => path.endsWith(".md") && (!path.includes("/") || path.startsWith("docs/")));
const mode = full ? "full" : docs ? "docs" : "targeted";
const convex = full || touches("convex/", "convex.json");
const chromium = full || files.some((path) => /^(?:app\/(?!api\/))|\.(?:css|tsx)$/.test(path)) || touches(
  "packages/mcp-app-canvas/", "lib/mcp-apps/", "scripts/cloud-gallery-proof", "components/", "public/", "postcss.config.", "tailwind.config.", "scripts/render-",
  "lib/canvas/", "lib/render/", "lib/export/", "lib/verify/", "lib/import/", "lib/fonts/",
  "lib/design/", "lib/repo/", "lib/agent/", "lib/taste-check/", "lib/embed/",
  "app/api/agent/", "app/api/canvas/", "app/api/render/", "app/api/export/", "app/api/integrations/", "app/api/mcp/",
);

const checks = new Set();
const add = (...names) => names.forEach((name) => checks.add(name));
if (!full) add("proof:session-continuity", "proof:repo-invariants");
if (mode === "targeted") {
  add("security:regression");
  if (convex) add("proof:convex-security", "proof:convex-canvas-sync");
  if (touches(
    "lib/engine/", "lib/intent/", "lib/taste/", "lib/canvas/", "lib/ai/", "lib/agent/", "lib/repo/",
    "lib/design-memory/", "app/api/engine/", "app/api/taste/", "app/api/canvas/", "app/api/agent/", "types/",
  )) {
    add("proof:engine-pipeline", "proof:taste-compile", "proof:taste-degraded");
  }
  if (touches("lib/agent/", "app/api/agent/", "app/api/mcp/", "extensions/", "packages/connect/", "mcp-server/")) {
    add("proof:agent-references", "proof:agent-platform", "proof:studio-connect");
  }
  if (touches("lib/agent/", "app/api/agent/projects/", "app/api/mcp/", "convex/projects.ts", "convex/schema.ts")) {
    add("proof:agent-project-create", "proof:mcp-roundtrips");
  }
  if (touches("packages/mcp-app-canvas/", "lib/mcp-apps/", "lib/agent/mcp-", "scripts/build-mcp-app")) {
    add("proof:mcp-apps-canvas");
  }
  if (touches("lib/canvas/", "app/canvas-v1/hooks/useCanvasKeyboard.ts")) {
    add("proof:canvas-save-throttle", "proof:canvas-edit-safety", "proof:project-storage", "proof:canvas-provider");
  }
  if (touches("lib/project-store.ts")) {
    add("proof:project-storage");
  }
  if (touches("app/canvas-v1/components/inspector/CodeItemInspector.tsx", "components/marketing-cursor/waitlist-dialog.tsx")) {
    add("proof:editor-input");
  }
  if (touches("lib/security/", "lib/oauth/", "app/api/auth/", "app/api/oauth/", "proxy.ts")) {
    add("proof:auth-policy", "proof:api-oauth-security", "proof:oauth");
  }
  // Also exercise any proof edited directly. Only output registered script names.
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const [name, command] of Object.entries(scripts)) {
    if (/^proof:[a-z0-9-]+$/.test(name) && files.includes(command.replace(/^npx tsx /, ""))) add(name);
  }
}

console.log(`mode=${mode}`);
console.log(`convex=${convex}`);
console.log(`chromium=${chromium}`);
console.log(`checks=${[...checks].join(" ")}`);
