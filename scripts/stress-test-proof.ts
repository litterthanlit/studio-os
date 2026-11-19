/**
 * Proof gate M3.2 — Atlas 14-recipe stress-test matrix (offline + real Chromium).
 *
 * Part A (offline, runs in CI):
 * - All 14 recipes transform cleanly and immutably (input tree untouched).
 * - Offline runStressTestMatrix evaluates all 14 recipes, catches expected tree-level
 *   breakages (missing alt, low-contrast caption, dark-mode contrast failure), is
 *   deterministic across repeated runs, and respects deadlineMs cleanly.
 * - applyStressFixes resolves fixable tree breakages without mutating input.
 * - Verifies /api/agent/stress-test auth ordering, concurrency guard, read-only behavior,
 *   and stress_test_screen MCP tool wiring.
 *
 * Part B (real Chromium; prints one SKIP line when STUDIO_OS_DISABLE_SCREENSHOT=true):
 * - Runs all 14 stress recipes through real locked-down Chromium (tryRenderDesignTree).
 * - Verifies viewport-320 catches overflow on the rigid 520px card, viewport-375 catches
 *   touch target failure on the 24px button + overflow on the 520px card, dark catches
 *   contrast failure, and missing alt is flagged.
 * - Applies applyStressFixes, re-runs all 14 recipes in real Chromium, and proves the
 *   seeded overflow, touch, contrast, and alt breakages are resolved.
 *
 * Run: npm run proof:stress-test
 * CI:  STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:stress-test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { DesignNode } from "../lib/canvas/design-node";
import { findDesignNodeById, walkDesignTree } from "../lib/canvas/design-node";
import { tryRenderDesignTree } from "../lib/render/render";
import { applyStressRecipe, STRESS_RECIPES } from "../lib/stress-test/recipes";
import { applyStressFixes, collectStressFixes, runStressTestMatrix } from "../lib/stress-test/runner";
import { STRESS_RECIPE_IDS, type StressCellResult, type StressMatrixResult } from "../lib/stress-test/types";

const ROOT = path.resolve(__dirname, "..");

/** Stable JSON serialization with sorted object keys for immutability & determinism checks. */
function stableSerialize(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, normalize((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(normalize(value));
}

/**
 * Seeded Billing screen with 4 intentional breakages:
 * (a) `billing-emblem`: image missing `alt`
 * (b) `billing-caption`: low-contrast muted caption (#B0B0B0 on #FFFFFF)
 * (c) `plan-summary-card`: rigid 520px-wide card that overflows 320px / 375px viewports
 * (d) `mobile-pay-btn`: ~24px-tall action button below the 44px mobile touch target
 */
function buildSeededBillingScreen(): DesignNode {
  return {
    id: "billing-root",
    type: "frame",
    name: "Billing Screen",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 24,
      padding: { top: 32, right: 32, bottom: 32, left: 32 },
      background: "#FAFAF8",
      width: 1440,
    },
    responsiveOverrides: {
      mobile: {
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        gap: 16,
      },
    },
    children: [
      {
        id: "billing-header",
        type: "frame",
        name: "Header",
        style: {
          display: "flex",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 16,
          width: "fill",
        },
        children: [
          {
            id: "billing-title-group",
            type: "frame",
            name: "Title Group",
            style: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12 },
            children: [
              {
                id: "billing-emblem",
                type: "image",
                name: "Workspace billing emblem",
                style: { width: 32, height: 32, borderRadius: 8 },
                content: {
                  src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
                },
              },
              {
                id: "billing-title",
                type: "text",
                name: "Page Title",
                style: { fontSize: 28, fontWeight: 600, foreground: "#1A1A1A" },
                content: { text: "Billing & Invoices" },
              },
            ],
          },
          {
            id: "mobile-pay-btn",
            type: "button",
            name: "Pay Balance Button",
            style: {
              background: "#4B57DB",
              foreground: "#FFFFFF",
              fontSize: 12,
              fontWeight: 500,
              lineHeight: 1.2,
              borderRadius: 8,
              padding: { top: 4, right: 12, bottom: 4, left: 12 },
            },
            content: { text: "Pay now" },
          },
        ],
      },
      {
        id: "plan-summary-card",
        type: "frame",
        name: "Plan Summary Card",
        style: {
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
          background: "#FFFFFF",
          borderColor: "#E5E7EB",
          borderWidth: 1,
          borderRadius: 8,
          width: 520,
        },
        children: [
          {
            id: "plan-name",
            type: "text",
            name: "Plan Name",
            style: { fontSize: 18, fontWeight: 600, foreground: "#1A1A1A" },
            content: { text: "Studio Pro Annual" },
          },
          {
            id: "plan-price",
            type: "text",
            name: "Plan Price",
            style: { fontSize: 16, fontWeight: 600, foreground: "#1A1A1A" },
            content: { text: "$1,240.00" },
          },
          {
            id: "billing-caption",
            type: "text",
            name: "Billing Caption",
            style: { fontSize: 14, foreground: "#B0B0B0" },
            content: { text: "Next renewal scheduled for Nov 19, 2026." },
          },
          {
            id: "billing-email-input",
            type: "input",
            name: "Receipt Email Input",
            style: {
              background: "#FFFFFF",
              foreground: "#1A1A1A",
              borderColor: "#D1D5DB",
              borderWidth: 1,
              borderRadius: 8,
              fontSize: 14,
              minHeight: 44,
              padding: { top: 8, right: 12, bottom: 8, left: 12 },
              width: "fill",
            },
            content: {
              inputType: "email",
              value: "finance@northstar-ventures.io",
              placeholder: "Billing email address",
            },
          },
        ],
      },
      {
        id: "invoice-list",
        type: "frame",
        name: "Invoice List",
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 8,
          width: "fill",
        },
        children: [
          {
            id: "invoice-row-1",
            type: "frame",
            name: "Invoice Row 1",
            style: {
              display: "flex",
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              padding: { top: 12, right: 16, bottom: 12, left: 16 },
              background: "#FFFFFF",
              borderColor: "#E5E7EB",
              borderWidth: 1,
              borderRadius: 8,
              width: "fill",
            },
            children: [
              {
                id: "inv-1-id",
                type: "text",
                name: "Invoice Number",
                style: { fontSize: 14, fontWeight: 500, foreground: "#1A1A1A" },
                content: { text: "INV-2026-1001" },
              },
              {
                id: "inv-1-amount",
                type: "text",
                name: "Invoice Amount",
                style: { fontSize: 14, fontWeight: 600, foreground: "#1A1A1A" },
                content: { text: "$1,240.00" },
              },
            ],
          },
          {
            id: "invoice-row-2",
            type: "frame",
            name: "Invoice Row 2",
            style: {
              display: "flex",
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              padding: { top: 12, right: 16, bottom: 12, left: 16 },
              background: "#FFFFFF",
              borderColor: "#E5E7EB",
              borderWidth: 1,
              borderRadius: 8,
              width: "fill",
            },
            children: [
              {
                id: "inv-2-id",
                type: "text",
                name: "Invoice Number",
                style: { fontSize: 14, fontWeight: 500, foreground: "#1A1A1A" },
                content: { text: "INV-2026-1002" },
              },
              {
                id: "inv-2-amount",
                type: "text",
                name: "Invoice Amount",
                style: { fontSize: 14, fontWeight: 600, foreground: "#1A1A1A" },
                content: { text: "$980.00" },
              },
            ],
          },
        ],
      },
    ],
  };
}

function stripTiming(result: StressMatrixResult) {
  return {
    ...result,
    summary: { ...result.summary, durationMs: 0 },
    cells: result.cells.map((c) => ({ ...c, renderMs: null })),
  };
}

async function runPartAOffline() {
  const seeded = buildSeededBillingScreen();
  const before = stableSerialize(seeded);

  // 1. All 14 recipes transform cleanly without mutating the base tree.
  assert.equal(STRESS_RECIPE_IDS.length, 14);
  for (const recipeId of STRESS_RECIPE_IDS) {
    assert.ok(STRESS_RECIPES[recipeId], `missing spec for ${recipeId}`);
    const transformed = applyStressRecipe(seeded, recipeId);
    assert.equal(stableSerialize(seeded), before, `recipe ${recipeId} mutated input tree`);
    const ids = new Set<string>();
    walkDesignTree(transformed, (node) => {
      assert.ok(!ids.has(node.id), `duplicate node id "${node.id}" in recipe ${recipeId}`);
      ids.add(node.id);
    });

    if (recipeId === "many") {
      const list = transformed.children?.find((c) => c.id === "invoice-list");
      assert.equal(list?.children?.length, 12, "many recipe must expand list to 12 items");
    }
    if (recipeId === "text-200") {
      const title = findDesignNodeById(transformed, "billing-title");
      assert.equal(title?.style.fontSize, 56, "text-200 must double fontSize (28 -> 56)");
    }
    if (recipeId === "dark") {
      assert.equal(transformed.style.background, "#0F1115", "dark recipe must remap light root surface");
    }
    if (recipeId === "viewport-320" || recipeId === "viewport-375") {
      assert.equal(transformed.style.padding?.left, 16, `${recipeId} must resolve mobile responsiveOverrides`);
    }
    if (recipeId === "rtl") {
      const title = findDesignNodeById(transformed, "billing-title");
      const titleText = title?.content?.text ?? "";
      assert.match(titleText, /[\u0600-\u06FF]/, "rtl recipe must transform text to Arabic");
      assert.equal(title?.style.textAlign, "right", "rtl recipe must right-align text");
      const header = findDesignNodeById(transformed, "billing-header");
      assert.equal(header?.children?.[0]?.id, "mobile-pay-btn", "rtl recipe must reverse horizontal flex rows");
    }
  }

  // 2. Offline matrix evaluation (no browser) catches exact tree-level breakages & is deterministic.
  const offlineA = await runStressTestMatrix({
    tree: seeded,
    render: async () => null,
  });
  const offlineB = await runStressTestMatrix({
    tree: seeded,
    render: async () => null,
  });

  assert.equal(offlineA.cells.length, 14);
  assert.equal(offlineA.summary.totalRecipes, 14);
  assert.equal(offlineA.summary.renderedRecipes, 0);
  assert.equal(
    stableSerialize(stripTiming(offlineA)),
    stableSerialize(stripTiming(offlineB)),
    "offline matrix must be strictly deterministic across repeated runs",
  );

  const emptyCell = offlineA.cells.find((c) => c.recipe === "empty")!;
  const darkCell = offlineA.cells.find((c) => c.recipe === "dark")!;
  assert.ok(emptyCell.issues.some((i) => i.id === "alt:billing-emblem"), "expected missing alt issue");
  assert.ok(emptyCell.issues.some((i) => i.id === "contrast:billing-caption"), "expected low-contrast caption issue");
  assert.ok(
    darkCell.issues.some((i) => i.id === "contrast:billing-title" || i.id === "contrast:plan-name"),
    "expected dark-mode contrast failure on unadapted dark text",
  );

  // 3. applyStressFixes resolves fixable tree breakages without mutating base tree.
  const repaired = applyStressFixes(seeded, offlineA);
  assert.equal(stableSerialize(seeded), before, "applyStressFixes must not mutate input tree");
  const afterOffline = await runStressTestMatrix({
    tree: repaired,
    render: async () => null,
  });
  const repairedEmpty = afterOffline.cells.find((c) => c.recipe === "empty")!;
  assert.ok(!repairedEmpty.issues.some((i) => i.id === "alt:billing-emblem"), "alt issue must be resolved");
  assert.ok(!repairedEmpty.issues.some((i) => i.id === "contrast:billing-caption"), "caption contrast must be resolved");
  assert.equal(repairedEmpty.counts.error, 0, "repaired light state should have 0 tree errors");

  // 4. Deadline enforcement does not hang and marks cells cleanly.
  const deadlineMatrix = await runStressTestMatrix({
    tree: seeded,
    recipes: ["empty", "dark"],
    deadlineMs: 0,
    render: async () => {
      throw new Error("render must not be called once deadline is reached");
    },
  });
  assert.equal(deadlineMatrix.cells.length, 2);
  assert.ok(deadlineMatrix.cells.every((c) => c.rendered === false && c.skippedByDeadline === true));

  // 5. Contrast safety regressions:
  //    (a) text-200-only 3:1 large-text fix that fails 4.5:1 on 14px base tree must be baseSafe: false.
  const text200Tree: DesignNode = {
    id: "t200-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "t200-body",
        type: "text",
        name: "Body Copy",
        style: { fontSize: 14, foreground: "#C8C8C8" },
        content: { text: "Subtle secondary notice" },
      },
    ],
  };
  const text200Only = await runStressTestMatrix({
    tree: text200Tree,
    recipes: ["text-200"],
    render: async () => null,
  });
  const text200Fix = text200Only.fixes.find((f) => f.nodeId === "t200-body" && f.style?.foreground);
  assert.ok(text200Fix, "expected contrast fix candidate from text-200");
  assert.equal(
    text200Fix.baseSafe,
    false,
    `text-200 3:1 fix (${text200Fix.style?.foreground}) must be marked baseSafe: false on 14px base tree`,
  );
  const text200Repaired = applyStressFixes(text200Tree, text200Only);
  assert.equal(
    findDesignNodeById(text200Repaired, "t200-body")?.style.foreground,
    "#C8C8C8",
    "applyStressFixes must not apply an under-4.5:1 text-200 contrast patch to the base tree",
  );

  //    (b) Contrast patch over a gradient or coverImage background must fail closed (baseSafe: false).
  const nonSolidBgTree: DesignNode = {
    id: "grad-root",
    type: "frame",
    name: "Gradient Root",
    style: { display: "flex", flexDirection: "column", background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "grad-card",
        type: "frame",
        name: "Gradient Card",
        style: {
          gradient: {
            type: "linear",
            angle: 135,
            stops: [
              { color: "#111827", position: 0 },
              { color: "#4B57DB", position: 100 },
            ],
          },
        },
        children: [
          {
            id: "grad-text",
            type: "text",
            name: "Gradient Label",
            style: { fontSize: 14, foreground: "#CCCCCC" },
            content: { text: "Overlay label" },
          },
        ],
      },
      {
        id: "cover-card",
        type: "frame",
        name: "Cover Card",
        style: { coverImage: "https://example.com/hero.jpg" },
        children: [
          {
            id: "cover-text",
            type: "text",
            name: "Cover Label",
            style: { fontSize: 14, foreground: "#CCCCCC" },
            content: { text: "Hero caption" },
          },
        ],
      },
    ],
  };
  const syntheticNonSolidCell: StressCellResult = {
    recipe: "dark",
    label: "Dark surface",
    category: "theme",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    status: "fail",
    rendered: false,
    renderMs: null,
    counts: { error: 2, warning: 0 },
    ranChecks: ["contrast"],
    skippedChecks: [],
    issues: [
      {
        id: "contrast:grad-text",
        check: "contrast",
        severity: "error",
        nodeId: "grad-text",
        message: "Low contrast over gradient.",
        fix: { label: "Set text to #FFFFFF", patches: [{ nodeId: "grad-text", style: { foreground: "#FFFFFF" } }] },
      },
      {
        id: "contrast:cover-text",
        check: "contrast",
        severity: "error",
        nodeId: "cover-text",
        message: "Low contrast over cover image.",
        fix: { label: "Set text to #FFFFFF", patches: [{ nodeId: "cover-text", style: { foreground: "#FFFFFF" } }] },
      },
    ],
  };
  const nonSolidFixes = collectStressFixes(nonSolidBgTree, [syntheticNonSolidCell]);
  assert.equal(nonSolidFixes.find((f) => f.nodeId === "grad-text")?.baseSafe, false, "gradient contrast patch must fail closed");
  assert.equal(nonSolidFixes.find((f) => f.nodeId === "cover-text")?.baseSafe, false, "coverImage contrast patch must fail closed");

  // 6. Route auth ordering, validation hygiene, concurrency guard, read-only guarantee, and MCP wiring.
  const routeSrc = readFileSync(path.join(ROOT, "app/api/agent/stress-test/route.ts"), "utf8");
  const authIdx = routeSrc.indexOf("authorizeAgentRequest(req)");
  const guardIdx = routeSrc.indexOf("readGuardedJson<");
  const projectAuthIdx = routeSrc.indexOf("authorizeAgentProjectAccess(req, projectId, preAuth)");
  assert.ok(authIdx >= 0 && guardIdx > authIdx && projectAuthIdx > guardIdx, "Plan 005 auth-before-rate-limit order");
  assert.match(routeSrc, /export const maxDuration = 60;/);
  assert.match(routeSrc, /deadlineMs:\s*38_000/);
  assert.match(routeSrc, /new Set\(recipes\)\.size !== recipes\.length/);
  assert.doesNotMatch(routeSrc, /\$\{String\(invalid\)\}/, "route must not echo raw untrusted recipe input in 400 error");
  assert.match(routeSrc, /inFlight\.get\(slot\)/);
  assert.match(routeSrc, /status:\s*429/);
  assert.match(routeSrc, /finally\s*\{[\s\S]*inFlight\.delete\(slot\)/);
  assert.match(routeSrc, /"Stress test failed"/);
  assert.doesNotMatch(routeSrc, /saveCanvas|write_canvas|applyCanvasDocumentWrite/, "route must be strictly read-only");

  const registrySrc = readFileSync(path.join(ROOT, "lib/agent/mcp-tool-registry.ts"), "utf8");
  assert.match(registrySrc, /server\.registerTool\(\s*"stress_test_screen"/);
  assert.match(registrySrc, /"\/api\/agent\/stress-test"/);

  console.log("Part A (offline matrix, immutability, determinism, contrast safety, route/MCP wiring) passed");
}

async function runPartBChromium() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("SKIP: Part B real Chromium stress-test matrix (STUDIO_OS_DISABLE_SCREENSHOT=true)");
    return;
  }

  const seeded = buildSeededBillingScreen();
  const firstMatrix = await runStressTestMatrix({
    tree: seeded,
    render: tryRenderDesignTree,
    deadlineMs: 120_000,
  });

  assert.equal(firstMatrix.summary.totalRecipes, 14);
  assert.equal(firstMatrix.summary.completedRecipes, 14, "all 14 recipes should complete within deadline");
  assert.equal(firstMatrix.summary.renderedRecipes, 14, "all 14 recipes must render in real Chromium");

  const v320 = firstMatrix.cells.find((c) => c.recipe === "viewport-320")!;
  const v375 = firstMatrix.cells.find((c) => c.recipe === "viewport-375")!;
  const dark = firstMatrix.cells.find((c) => c.recipe === "dark")!;

  const hasCardOverflow = (issues: { id: string; check: string }[]) =>
    issues.some((i) => i.check === "overflow" && i.id.endsWith(":edge"));

  assert.ok(hasCardOverflow(v320.issues), `viewport-320 must catch rigid 520px card overflow, got: ${v320.issues.map((i) => i.id).join(", ")}`);
  assert.ok(hasCardOverflow(v375.issues), `viewport-375 must catch rigid 520px card overflow, got: ${v375.issues.map((i) => i.id).join(", ")}`);
  assert.ok(v375.issues.some((i) => i.id === "touch:mobile-pay-btn"), "viewport-375 must catch 24px mobile button touch target");
  assert.ok(v320.issues.some((i) => i.id === "alt:billing-emblem"), "missing alt must be flagged");
  assert.ok(v320.issues.some((i) => i.id === "contrast:billing-caption"), "low-contrast caption must be flagged");
  assert.ok(
    dark.issues.some((i) => i.check === "contrast"),
    "dark recipe must catch contrast failure in real Chromium",
  );

  // Confirm safe responsive overflow fix targets plan-summary-card.
  assert.ok(
    firstMatrix.fixes.some((f) => f.nodeId === "plan-summary-card" && f.style?.width === "fill"),
    "expected stress auto-fix converting rigid 520px plan-summary-card to width: fill",
  );

  // Apply auto-fixes and re-run all 14 recipes in real Chromium.
  const repaired = applyStressFixes(seeded, firstMatrix);
  const secondMatrix = await runStressTestMatrix({
    tree: repaired,
    render: tryRenderDesignTree,
    deadlineMs: 120_000,
  });

  assert.equal(secondMatrix.summary.renderedRecipes, 14, "all 14 repaired recipes must render in real Chromium");

  const repairedV320 = secondMatrix.cells.find((c) => c.recipe === "viewport-320")!;
  const repairedV375 = secondMatrix.cells.find((c) => c.recipe === "viewport-375")!;

  assert.ok(!hasCardOverflow(repairedV320.issues), `repaired viewport-320 still has overflow: ${repairedV320.issues.map((i) => i.id).join(", ")}`);
  assert.ok(!hasCardOverflow(repairedV375.issues), `repaired viewport-375 still has overflow: ${repairedV375.issues.map((i) => i.id).join(", ")}`);
  assert.ok(!repairedV375.issues.some((i) => i.id === "touch:mobile-pay-btn"), "repaired viewport-375 still has touch failure");
  assert.ok(!repairedV320.issues.some((i) => i.id === "alt:billing-emblem"), "repaired tree still has missing alt");
  assert.ok(!repairedV320.issues.some((i) => i.id === "contrast:billing-caption"), "repaired tree still has caption contrast failure");

  assert.ok(
    secondMatrix.summary.failCount < firstMatrix.summary.failCount,
    `expected failCount to drop after auto-fixes (${firstMatrix.summary.failCount} -> ${secondMatrix.summary.failCount})`,
  );

  console.log(
    `Part B (real Chromium, 14/14 recipes) passed: fails ${firstMatrix.summary.failCount} -> ${secondMatrix.summary.failCount} (${secondMatrix.summary.durationMs}ms)`,
  );
}

async function main() {
  await runPartAOffline();
  await runPartBChromium();
  console.log("proof:stress-test passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
