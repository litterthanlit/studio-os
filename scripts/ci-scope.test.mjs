import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
function scope(...paths) {
  const output = execFileSync(process.execPath, ["scripts/ci-scope.mjs"], {
    input: paths.join("\0") + (paths.length ? "\0" : ""),
    encoding: "utf8",
  });
  const result = Object.fromEntries(output.trim().split("\n").map((line) => line.split("=")));
  const checks = result.checks ? result.checks.split(" ") : [];
  for (const check of checks) assert.ok(Object.hasOwn(scripts, check), check);
  return { ...result, checks };
}

test("main, manual, CI and dependency changes run all jobs", () => {
  for (const files of [[], [".github/workflows/ci.yml"], ["package-lock.json"], ["scripts/ci-scope.mjs"]]) {
    assert.deepEqual(scope(...files), { mode: "full", chromium: "true", convex: "true", checks: [] });
  }
});

test("only documentation gets the short path, including filenames with spaces", () => {
  assert.deepEqual(scope("README.md", "docs/new guide.md"), {
    mode: "docs", chromium: "false", convex: "false", checks: ["proof:session-continuity", "proof:repo-invariants"],
  });
  const mixed = scope("docs/a.md", "app/api/oauth/example/route.ts");
  assert.equal(mixed.mode, "targeted");
  assert.equal(mixed.chromium, "false");
  assert.ok(mixed.checks.includes("security:regression"));
  assert.ok(mixed.checks.includes("proof:api-oauth-security"));
});

test("Convex and browser jobs are independent and combine on mixed changes", () => {
  const backend = scope("convex/githubRepos.ts");
  assert.equal(backend.convex, "true");
  assert.equal(backend.chromium, "false");
  assert.ok(backend.checks.includes("proof:convex-security"));
  const ui = scope("app/canvas-v1/page.tsx");
  assert.equal(ui.chromium, "true");
  assert.equal(ui.convex, "false");
  const mixed = scope("convex.json", "lib/agent/agent-generation.ts");
  assert.equal(mixed.chromium, "true");
  assert.equal(mixed.convex, "true");
  assert.ok(mixed.checks.includes("proof:agent-references"));
  assert.ok(mixed.checks.includes("proof:engine-pipeline"));
});

test("run edited proofs once and keep arbitrary filenames out of workflow outputs", () => {
  const result = scope("scripts/taste-compile-proof.ts", "lib/engine/request.ts", "docs/x\nconvex=true.md");
  assert.equal(result.convex, "false");
  assert.equal(result.checks.filter((name) => name === "proof:taste-compile").length, 1);
  assert.ok(scope("scripts/editor-icons-proof.ts").checks.includes("proof:editor-icons"));
});

test("canvas, storage, keyboard and dialog changes select their regression proofs", () => {
  const canvas = scope("lib/canvas/canvas-context.tsx");
  assert.equal(canvas.mode, "targeted");
  assert.equal(canvas.chromium, "true");
  for (const check of ["proof:canvas-save-throttle", "proof:canvas-edit-safety", "proof:project-storage", "proof:canvas-provider"]) {
    assert.ok(canvas.checks.includes(check), check);
  }
  const store = scope("lib/project-store.ts");
  assert.equal(store.mode, "targeted");
  assert.ok(store.checks.includes("proof:project-storage"));
  const keyboard = scope("app/canvas-v1/hooks/useCanvasKeyboard.ts");
  assert.ok(keyboard.checks.includes("proof:canvas-edit-safety"));
  const dialog = scope("components/marketing-cursor/waitlist-dialog.tsx");
  assert.equal(dialog.chromium, "true");
  assert.ok(dialog.checks.includes("proof:editor-input"));
});

test("cloud gallery and agent project creation keep their integration coverage", () => {
  const ui = scope("packages/mcp-app-canvas/src/ProjectGallery.tsx");
  assert.equal(ui.chromium, "true");
  assert.ok(ui.checks.includes("proof:mcp-apps-canvas"));
  const projects = scope("app/api/agent/projects/create/route.ts");
  assert.ok(projects.checks.includes("proof:agent-project-create"));
  assert.ok(projects.checks.includes("proof:mcp-roundtrips"));
  assert.ok(scope("app/api/oauth/register/route.ts").checks.includes("proof:oauth"));
});
