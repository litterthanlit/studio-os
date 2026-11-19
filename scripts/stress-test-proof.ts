/**
 * Proof gate M3.2 — Atlas 14-recipe stress-test matrix (offline + real Chromium).
 *
 * Part A (offline, runs in CI):
 * - All 14 recipes transform cleanly and immutably (input tree untouched).
 * - Offline runStressTestMatrix evaluates all 14 recipes, catches expected tree-level
 *   breakages, is deterministic, and marks unrendered cells `incomplete` (never `pass`).
 * - Regression proofs for all 7 PR #66 review findings:
 *   1. `text-200` doubled font sizes (and 3:1 large-text contrast) never leak into `fixes`.
 *   2. `rtl` mirrored padding never leaks into `fixes` (snaps original desktop padding).
 *   3. Mobile override padding never lands on desktop `style.padding` (goes to `advisories`).
 *   4. Overflow attribution blames only the innermost overflowing rigid-width culprit, scopes
 *      fixes to `responsiveOverrides.mobile` (preserving desktop `width: 520`), sends non-rigid
 *      flex-offset & tablet overflows to `advisories`, and `patch_node` accepts XSS-sanitized
 *      `responsiveOverrides`.
 *   5. `dark`-only contrast (and gradient/coverImage contrast) lands in `advisories`, never `fixes`.
 *   6. `incomplete` status when unrendered (`render-unavailable`) or deadline expires (`deadline`),
 *      plus prompt abort on a stalled 5s render with `deadlineMs: 120`.
 *   7. Route hardening (`limit: 15`, `deadlineMs: 35_000`, auth order, concurrency guard, read-only),
 *      `render-batch.ts` lockdown, and MCP `stress_test_screen` / `patch_node` wiring.
 *
 * Part B (real Chromium; prints one SKIP line when STUDIO_OS_DISABLE_SCREENSHOT=true):
 * - Runs all 14 stress recipes through the single-browser locked-down batch renderer
 *   (`createStressRenderSession` -> 1 browser launch, < 20_000ms).
 * - Verifies viewport-320/375 catch rigid 520px card overflow & 24px touch target, dark catches
 *   contrast failure (in `advisories`), and missing alt + caption contrast are flagged.
 * - Applies `applyStressFixes`, proves desktop `width: 520` and desktop button height are
 *   preserved while mobile overrides clear `viewport-320`/`viewport-375` overflow & touch
 *   failures without breaking light-mode contrast.
 *
 * Run: npm run proof:stress-test
 * CI:  STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:stress-test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { applyCanvasAgentOperations } from "../lib/agent/canvas-agent-ops";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import type { DesignNode } from "../lib/canvas/design-node";
import { findDesignNodeById, walkDesignTree } from "../lib/canvas/design-node";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import type { RenderMetrics } from "../lib/render/measure";
import { applyStressRecipe, STRESS_RECIPES } from "../lib/stress-test/recipes";
import { createStressRenderSession } from "../lib/stress-test/render-batch";
import { applyStressFixes, collectStressFixes, runStressTestMatrix } from "../lib/stress-test/runner";
import { STRESS_RECIPE_IDS, type StressCellResult, type StressMatrixResult } from "../lib/stress-test/types";
import { contrastRatio, parseColor } from "../lib/verify/color";
import { requiredContrast } from "../lib/verify/checks/contrast";
import { effectiveBackground, fontSizeOf, indexTree } from "../lib/verify/tree";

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

function assertAllForegroundFixesPassLightBase(tree: DesignNode, matrix: StressMatrixResult) {
  const index = indexTree(tree);
  for (const fix of matrix.fixes) {
    if (typeof fix.style?.foreground !== "string") continue;
    const entry = index.byId.get(fix.nodeId);
    assert.ok(entry, `fix targets unknown node ${fix.nodeId}`);
    const fg = parseColor(fix.style.foreground);
    const bg = effectiveBackground(entry);
    assert.ok(fg && bg, `foreground fix on ${fix.nodeId} must target solid base background`);
    const fontSize = fontSizeOf(entry.node);
    const fontWeight = entry.node.style.fontWeight ?? (entry.node.type === "button" ? 500 : 400);
    const required = requiredContrast(fontSize, fontWeight);
    const ratio = contrastRatio(fg, bg);
    assert.ok(
      ratio >= required,
      `foreground fix ${fix.style.foreground} on ${fix.nodeId} fails light base contrast (${ratio.toFixed(2)} < ${required})`,
    );
  }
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
  assert.equal(offlineA.summary.passCount, 0, "unrendered offline matrix must NEVER report passCount > 0");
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

  // Finding 5: dark-only contrast lands in advisories, NEVER in fixes.
  assertAllForegroundFixesPassLightBase(seeded, offlineA);
  assert.ok(
    !offlineA.fixes.some((f) => f.nodeId === "billing-title" || f.nodeId === "plan-name"),
    "dark-only contrast fixes must NEVER appear in matrix.fixes",
  );
  assert.ok(
    offlineA.advisories.some(
      (a) => (a.nodeId === "billing-title" || a.nodeId === "plan-name") && a.check === "contrast" && a.recipes.includes("dark"),
    ),
    "dark-only contrast findings must be surfaced in matrix.advisories",
  );
  assert.equal(offlineA.summary.fixableCount, offlineA.fixes.length);
  assert.equal(offlineA.summary.advisoryCount, offlineA.advisories.length);

  // 3. applyStressFixes resolves fixable tree breakages without mutating base tree.
  //    Finding 6: unrendered cells with 0 errors MUST report status "incomplete" (render-unavailable), NEVER "pass".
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
  assert.equal(
    repairedEmpty.status,
    "incomplete",
    "unrendered cell with 0 errors MUST be marked incomplete, never pass",
  );
  assert.equal(repairedEmpty.incompleteReason, "render-unavailable");
  assert.equal(afterOffline.summary.passCount, 0, "offline matrix without render must have passCount === 0");
  assert.ok(afterOffline.summary.incompleteCount > 0, "offline matrix without render must have incompleteCount > 0");

  // ---------------------------------------------------------------------------
  // Regression 1: `text-200` doubled font sizes NEVER leak into `fixes`
  // ---------------------------------------------------------------------------
  const text200ConsistencyTree: DesignNode = {
    id: "t200c-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", gap: 12, background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "t200c-b1",
        type: "button",
        name: "Button 1",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontSize: 14, fontWeight: 500, borderRadius: 8 },
        content: { text: "Save" },
      },
      {
        id: "t200c-b2",
        type: "button",
        name: "Button 2",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontSize: 14, fontWeight: 500, borderRadius: 8 },
        content: { text: "Export" },
      },
      {
        id: "t200c-b3",
        type: "button",
        name: "Button 3",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontSize: 16, fontWeight: 500, borderRadius: 8 },
        content: { text: "Share" },
      },
    ],
  };
  const text200ConsMatrix = await runStressTestMatrix({
    tree: text200ConsistencyTree,
    recipes: ["text-200"],
    render: async () => null,
  });
  const btn3Fix = text200ConsMatrix.fixes.find((f) => f.nodeId === "t200c-b3");
  assert.ok(btn3Fix, "expected base-derived consistency fix for t200c-b3");
  assert.equal(
    btn3Fix.style?.fontSize,
    14,
    `consistency fix under text-200 must carry desktop fontSize 14, never doubled (${btn3Fix.style?.fontSize})`,
  );
  assert.ok(
    !text200ConsMatrix.fixes.some((f) => typeof f.style?.fontSize === "number" && f.style.fontSize >= 28),
    "NO fix may emit a doubled text-200 fontSize",
  );

  // Also test text-200-only consistency trigger (2 buttons with unset fontSize -> 32 in text-200, 1 with 14 -> 28).
  const text200OnlyConsTree: DesignNode = {
    id: "t200oc-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", gap: 12, background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "t200oc-b1",
        type: "button",
        name: "Button 1",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontWeight: 500, borderRadius: 8 },
        content: { text: "One" },
      },
      {
        id: "t200oc-b2",
        type: "button",
        name: "Button 2",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontWeight: 500, borderRadius: 8 },
        content: { text: "Two" },
      },
      {
        id: "t200oc-b3",
        type: "button",
        name: "Button 3",
        style: { background: "#4B57DB", foreground: "#FFFFFF", fontSize: 14, fontWeight: 500, borderRadius: 8 },
        content: { text: "Three" },
      },
    ],
  };
  const text200OnlyConsMatrix = await runStressTestMatrix({
    tree: text200OnlyConsTree,
    recipes: ["text-200"],
    render: async () => null,
  });
  assert.equal(
    text200OnlyConsMatrix.fixes.filter((f) => f.style?.fontSize !== undefined).length,
    0,
    "text-200-only consistency issue must NOT emit a doubled fontSize fix",
  );
  assert.ok(
    text200OnlyConsMatrix.advisories.some((a) => a.nodeId === "t200oc-b3" && a.check === "consistency"),
    "text-200-only consistency issue must be recorded in advisories",
  );

  // And text-200 contrast fix must be derived on original 14px baseTree (4.5:1), NOT text-200's 3:1 large-text color.
  const text200ContrastTree: DesignNode = {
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
  const text200ContrastMatrix = await runStressTestMatrix({
    tree: text200ContrastTree,
    recipes: ["text-200"],
    render: async () => null,
  });
  const text200ContrastFix = text200ContrastMatrix.fixes.find(
    (f) => f.nodeId === "t200-body" && typeof f.style?.foreground === "string",
  );
  assert.ok(text200ContrastFix, "expected base-derived 4.5:1 contrast fix for 14px t200-body");
  assertAllForegroundFixesPassLightBase(text200ContrastTree, text200ContrastMatrix);

  // ---------------------------------------------------------------------------
  // Regression 2: `rtl` mirrored padding NEVER leaks into `fixes`
  // ---------------------------------------------------------------------------
  const rtlPaddingTree: DesignNode = {
    id: "rtl-root",
    type: "frame",
    name: "RTL Root",
    style: { display: "flex", flexDirection: "column", background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "rtl-card",
        type: "frame",
        name: "Asymmetric Card",
        style: {
          display: "flex",
          flexDirection: "column",
          padding: { top: 16, right: 24, bottom: 16, left: 13 },
          background: "#FFFFFF",
        },
        children: [
          {
            id: "rtl-text",
            type: "text",
            name: "Copy",
            style: { fontSize: 14, foreground: "#1A1A1A" },
            content: { text: "Hello" },
          },
        ],
      },
    ],
  };
  const rtlMatrix = await runStressTestMatrix({
    tree: rtlPaddingTree,
    recipes: ["rtl"],
    render: async () => null,
  });
  const rtlPaddingFix = rtlMatrix.fixes.find((f) => f.nodeId === "rtl-card" && f.style?.padding);
  assert.ok(rtlPaddingFix, "expected base-derived spacing fix for rtl-card");
  assert.deepEqual(
    rtlPaddingFix.style?.padding,
    { top: 16, right: 24, bottom: 16, left: 12 },
    `rtl spacing fix must snap ORIGINAL desktop padding (left: 12, right: 24), not mirrored: ${JSON.stringify(rtlPaddingFix.style?.padding)}`,
  );

  // ---------------------------------------------------------------------------
  // Regression 3: Mobile override padding NEVER lands on desktop `style.padding`
  // ---------------------------------------------------------------------------
  const mobilePadTree: DesignNode = {
    id: "mpad-root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "mpad-card",
        type: "frame",
        name: "Responsive Card",
        style: {
          display: "flex",
          flexDirection: "column",
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
          background: "#FFFFFF",
        },
        responsiveOverrides: {
          mobile: {
            padding: { top: 13, right: 13, bottom: 13, left: 13 },
          },
        },
        children: [
          {
            id: "mpad-text",
            type: "text",
            name: "Copy",
            style: { fontSize: 14, foreground: "#1A1A1A" },
            content: { text: "Hello mobile" },
          },
        ],
      },
    ],
  };
  const mobilePadMatrix = await runStressTestMatrix({
    tree: mobilePadTree,
    recipes: ["viewport-320", "viewport-375"],
    render: async () => null,
  });
  assert.ok(
    !mobilePadMatrix.fixes.some((f) => f.nodeId === "mpad-card" && f.style?.padding),
    "mobile-override-only spacing issue must NEVER write mobile padding onto desktop style.padding",
  );
  assert.ok(
    mobilePadMatrix.advisories.some((a) => a.nodeId === "mpad-card" && a.check === "spacing"),
    "mobile-override-only spacing issue must be recorded in advisories",
  );
  const mobilePadRepaired = applyStressFixes(mobilePadTree, mobilePadMatrix);
  assert.deepEqual(
    findDesignNodeById(mobilePadRepaired, "mpad-card")?.style.padding,
    { top: 16, right: 16, bottom: 16, left: 16 },
    "desktop style.padding must stay untouched (16px)",
  );

  // ---------------------------------------------------------------------------
  // Regression 4: Overflow attribution, mobile-only scoping, desktop preservation & patch_node
  // ---------------------------------------------------------------------------
  const overflowTree: DesignNode = {
    id: "ov-root",
    type: "frame",
    name: "Overflow Root",
    style: { display: "flex", flexDirection: "column", gap: 16, background: "#FFFFFF", width: 1440 },
    children: [
      {
        id: "outer-wrapper",
        type: "frame",
        name: "Outer 1200px Wrapper",
        style: { display: "flex", flexDirection: "column", gap: 16, width: 1200 },
        responsiveOverrides: { mobile: { width: "fill" } },
        children: [
          {
            id: "card-520",
            type: "frame",
            name: "Fixed 520px Card",
            style: { display: "flex", flexDirection: "column", width: 520, background: "#FFFFFF" },
            children: [
              {
                id: "card-520-title",
                type: "text",
                name: "Card Title",
                style: { fontSize: 18, foreground: "#1A1A1A" },
                content: { text: "Desktop 520px card" },
              },
            ],
          },
          {
            id: "flex-row",
            type: "frame",
            name: "Horizontal Row",
            style: { display: "flex", flexDirection: "row", gap: 12, width: "fill" },
            children: [
              {
                id: "flex-sibling",
                type: "frame",
                name: "Left Sibling",
                style: { width: 240, height: 40, background: "#F3F4F6" },
              },
              {
                id: "narrow-child",
                type: "frame",
                name: "Pushed Narrow Child",
                style: { width: 120, height: 40, background: "#E5E7EB" },
              },
            ],
          },
        ],
      },
    ],
  };

  const makeMockRender = (viewportWidth: number): RenderMetrics => ({
    viewport: { width: viewportWidth },
    document: { width: Math.max(viewportWidth, 520), height: 600 },
    nodes: {
      "ov-root": {
        id: "ov-root",
        type: "frame",
        box: { x: 0, y: 0, width: viewportWidth, height: 600 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(255, 255, 255)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      // Clean on mobile (width: viewportWidth via mobile override); desktop width is 1200 (overflows tablet 768).
      "outer-wrapper": {
        id: "outer-wrapper",
        type: "frame",
        box: { x: 0, y: 0, width: viewportWidth === 768 ? 1200 : viewportWidth, height: 500 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(255, 255, 255)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      "card-520": {
        id: "card-520",
        type: "frame",
        box: { x: 0, y: 0, width: 520, height: 120 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(255, 255, 255)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      "card-520-title": {
        id: "card-520-title",
        type: "text",
        box: { x: 0, y: 0, width: 520, height: 24 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(255, 255, 255)",
        overImage: false,
        fontSize: 18,
        fontWeight: 400,
        textLength: 18,
      },
      "flex-row": {
        id: "flex-row",
        type: "frame",
        box: { x: 0, y: 140, width: viewportWidth, height: 40 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(255, 255, 255)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      "flex-sibling": {
        id: "flex-sibling",
        type: "frame",
        box: { x: 0, y: 140, width: 240, height: 40 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(243, 244, 246)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
      // Narrow 120px child pushed past 320px edge by flex sibling (x=252, width=120 -> 372 > 320).
      "narrow-child": {
        id: "narrow-child",
        type: "frame",
        box: { x: 252, y: 140, width: 120, height: 40 },
        overflowX: 0,
        overflowY: 0,
        color: "rgb(26, 26, 26)",
        backgroundColor: "rgb(229, 231, 235)",
        overImage: false,
        fontSize: 16,
        fontWeight: 400,
        textLength: 0,
      },
    },
  });

  const overflowMatrix = await runStressTestMatrix({
    tree: overflowTree,
    recipes: ["viewport-320", "viewport-375", "viewport-tablet"],
    render: async (_t, vp) => makeMockRender(vp.width),
  });

  const cardFix = overflowMatrix.fixes.find((f) => f.nodeId === "card-520");
  assert.ok(cardFix, "expected mobile-scoped overflow fix blaming card-520");
  assert.equal(cardFix.style, undefined, "overflow fix must NOT write desktop style");
  assert.equal(cardFix.responsiveOverrides?.mobile?.width, "fill");
  assert.equal(cardFix.responsiveOverrides?.mobile?.minWidth, 0);
  assert.ok(
    !overflowMatrix.fixes.some((f) => f.nodeId === "outer-wrapper"),
    "clean 1200px outer-wrapper must NEVER be blamed for child overflow or tablet overflow",
  );
  assert.ok(
    !overflowMatrix.fixes.some((f) => f.nodeId === "flex-sibling" || f.nodeId === "narrow-child"),
    "innocent flex sibling / non-rigid narrow child must NOT receive rigid-width fixes",
  );
  assert.ok(
    overflowMatrix.advisories.some((a) => a.nodeId === "narrow-child" && a.check === "overflow"),
    "non-rigid flex-offset overflow on narrow-child must emit an advisory",
  );
  assert.ok(
    overflowMatrix.advisories.some((a) => a.check === "overflow" && a.recipes.includes("viewport-tablet")),
    "desktop/tablet overflow must emit an advisory instead of altering desktop width",
  );

  const overflowRepaired = applyStressFixes(overflowTree, overflowMatrix);
  const repairedCard520 = findDesignNodeById(overflowRepaired, "card-520")!;
  assert.equal(repairedCard520.style.width, 520, "desktop style.width === 520 must remain UNCHANGED");
  assert.equal(repairedCard520.responsiveOverrides?.mobile?.width, "fill", "mobile override must be width: fill");

  // Also verify patch_node supports responsiveOverrides and XSS-sanitizes url(...) inside responsiveOverrides.
  const baseCanvas = createEmptyCanvas();
  const addedCanvas = applyCanvasAgentOperations(baseCanvas, [
    { type: "add_artboard", name: "Overflow Test", breakpoint: "desktop", tree: overflowTree },
  ]);
  assert.equal(addedCanvas.errors.length, 0);
  const artboardId = addedCanvas.state.items[0]!.id;
  const patchedCanvas = applyCanvasAgentOperations(addedCanvas.state, [
    {
      type: "patch_node",
      itemId: artboardId,
      nodeId: "card-520",
      responsiveOverrides: {
        mobile: {
          width: "fill",
          minWidth: 0,
          background: "url(javascript:alert(1))",
        },
      },
    },
  ]);
  assert.equal(patchedCanvas.errors.length, 0, `patch_node responsiveOverrides failed: ${patchedCanvas.errors.join("; ")}`);
  const patchedArtboard = patchedCanvas.state.items[0]!;
  assert.equal(patchedArtboard.kind, "artboard");
  const patchedCard = findDesignNodeById(patchedArtboard.pageTree as DesignNode, "card-520")!;
  assert.equal(patchedCard.style.width, 520, "patch_node responsiveOverrides must preserve desktop width: 520");
  assert.equal(patchedCard.responsiveOverrides?.mobile?.width, "fill");
  assert.equal(patchedCard.responsiveOverrides?.mobile?.minWidth, 0);
  assert.equal(
    patchedCard.responsiveOverrides?.mobile?.background,
    undefined,
    "XSS url(...) inside responsiveOverrides.mobile.background must be stripped by sanitizeUserStyle",
  );

  // Ops-layer hardening: unknown breakpoint keys (tablet, __proto__) are ignored and non-object padding is guarded.
  const hostileOverrides = Object.create(null) as Record<string, unknown>;
  hostileOverrides.tablet = { width: "fill" };
  hostileOverrides["__proto__"] = { width: "fill" };
  hostileOverrides.mobile = { width: "fill", padding: "16px" };
  const unknownBpCanvas = applyCanvasAgentOperations(addedCanvas.state, [
    {
      type: "patch_node",
      itemId: artboardId,
      nodeId: "card-520",
      responsiveOverrides: hostileOverrides as never,
    },
  ]);
  assert.equal(unknownBpCanvas.errors.length, 0, "patch_node should ignore unknown breakpoints while applying valid mobile override");
  const unknownBpCard = findDesignNodeById(
    (unknownBpCanvas.state.items[0] as { pageTree: DesignNode }).pageTree,
    "card-520",
  )!;
  assert.deepEqual(
    Object.keys(unknownBpCard.responsiveOverrides ?? {}),
    ["mobile"],
    "only valid breakpoint keys (mobile) may be stored on responsiveOverrides",
  );

  // Only-unknown breakpoints (no valid desktop/mobile keys) must be rejected as empty patch.
  const onlyUnknownBp = applyCanvasAgentOperations(addedCanvas.state, [
    {
      type: "patch_node",
      itemId: artboardId,
      nodeId: "card-520",
      responsiveOverrides: { tablet: { width: "fill" } } as never,
    },
  ]);
  assert.equal(onlyUnknownBp.errors.length, 1, "patch_node with only unknown breakpoint keys must error");

  // Sub-pixel touch target (30 × 43.7px -> Math.round(43.7) === 44 in measured, both in fix.patches):
  // collectStressFixes must emit BOTH minWidth: 44 and minHeight: 44 under responsiveOverrides.mobile.
  const subPixelTouchCell: StressCellResult = {
    recipe: "viewport-375",
    label: "Viewport 375px",
    category: "viewport",
    viewport: { width: 375, height: 812 },
    breakpoint: "mobile",
    status: "fail",
    rendered: true,
    renderMs: 12,
    counts: { error: 1, warning: 0 },
    ranChecks: ["touch"],
    skippedChecks: [],
    issues: [
      {
        id: "touch:mobile-pay-btn",
        check: "touch",
        severity: "error",
        nodeId: "mobile-pay-btn",
        message: "Tap target is 30×44px; mobile needs at least 44×44px.",
        measured: { width: 30, height: 44 },
        fix: {
          label: "Grow to 44px",
          patches: [{ nodeId: "mobile-pay-btn", style: { minHeight: 44, minWidth: 44 } }],
        },
      },
    ],
  };
  const subPixelCollected = collectStressFixes(seeded, [subPixelTouchCell]);
  const subPixelFix = subPixelCollected.fixes.find((f) => f.nodeId === "mobile-pay-btn");
  assert.ok(subPixelFix, "expected mobile-scoped touch fix for sub-pixel 30x43.7px button");
  assert.equal(subPixelFix.style, undefined, "sub-pixel touch fix must not mutate desktop style");
  assert.deepEqual(
    subPixelFix.responsiveOverrides?.mobile,
    { minWidth: 44, minHeight: 44 },
    "sub-pixel touch fix must preserve BOTH minWidth: 44 and minHeight: 44",
  );

  // ---------------------------------------------------------------------------
  // Regression 5 (continued): Contrast patch over gradient or coverImage fails closed (advisories only)
  // ---------------------------------------------------------------------------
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
  const nonSolidCollected = collectStressFixes(nonSolidBgTree, [syntheticNonSolidCell]);
  assert.equal(nonSolidCollected.fixes.length, 0, "gradient/coverImage contrast patches must NEVER enter fixes");
  assert.ok(nonSolidCollected.advisories.some((a) => a.nodeId === "grad-text"), "gradient contrast goes to advisories");
  assert.ok(nonSolidCollected.advisories.some((a) => a.nodeId === "cover-text"), "coverImage contrast goes to advisories");

  // ---------------------------------------------------------------------------
  // Regression 6: Deadline expiry aborts stalled renders promptly & marks cells `incomplete`
  // ---------------------------------------------------------------------------
  const zeroDeadlineMatrix = await runStressTestMatrix({
    tree: repaired,
    recipes: ["empty", "loading"],
    deadlineMs: 0,
    render: async () => {
      throw new Error("render must not be called once deadline is reached");
    },
  });
  assert.equal(zeroDeadlineMatrix.cells.length, 2);
  assert.ok(
    zeroDeadlineMatrix.cells.every(
      (c) =>
        c.rendered === false &&
        c.skippedByDeadline === true &&
        c.status === "incomplete" &&
        c.incompleteReason === "deadline",
    ),
    "deadline-skipped cells with 0 errors must be marked incomplete (deadline), never pass",
  );
  assert.equal(zeroDeadlineMatrix.summary.passCount, 0);
  assert.equal(zeroDeadlineMatrix.summary.incompleteCount, 2);

  // Stalled render (hangs 5s) with deadlineMs: 120 must abort promptly (< 500ms).
  const stallTimers: Array<ReturnType<typeof setTimeout>> = [];
  const stallStart = Date.now();
  const stalledMatrix = await runStressTestMatrix({
    tree: repaired,
    recipes: ["empty", "loading", "success"],
    deadlineMs: 120,
    render: () =>
      new Promise<RenderMetrics | null>((resolve) => {
        const t = setTimeout(() => resolve(null), 5_000);
        stallTimers.push(t);
      }),
  });
  const stallElapsed = Date.now() - stallStart;
  for (const t of stallTimers) clearTimeout(t);
  assert.ok(stallElapsed < 500, `stalled render must abort promptly under deadlineMs: 120 (took ${stallElapsed}ms)`);
  assert.equal(stalledMatrix.summary.passCount, 0, "deadline-aborted cells must never be pass");
  assert.equal(stalledMatrix.summary.incompleteCount, 3, "all 3 stalled/skipped cells must be incomplete");
  assert.ok(
    stalledMatrix.cells.every(
      (c) => c.status === "incomplete" && c.incompleteReason === "deadline" && c.skippedByDeadline === true,
    ),
    "every deadline-aborted cell must record incompleteReason: deadline and skippedByDeadline: true",
  );

  // ---------------------------------------------------------------------------
  // Regression 7: Route limits, render-batch lockdown, and MCP wiring
  // ---------------------------------------------------------------------------
  const routeSrc = readFileSync(path.join(ROOT, "app/api/agent/stress-test/route.ts"), "utf8");
  const authIdx = routeSrc.indexOf("authorizeAgentRequest(req)");
  const guardIdx = routeSrc.indexOf("readGuardedJson<");
  const projectAuthIdx = routeSrc.indexOf("authorizeAgentProjectAccess(req, projectId, preAuth)");
  assert.ok(authIdx >= 0 && guardIdx > authIdx && projectAuthIdx > guardIdx, "Plan 005 auth-before-rate-limit order");
  assert.match(routeSrc, /export const maxDuration = 60;/);
  assert.match(routeSrc, /limit:\s*15,/);
  assert.match(routeSrc, /deadlineMs:\s*35_000/);
  assert.match(routeSrc, /new Set\(recipes\)\.size !== recipes\.length/);
  assert.doesNotMatch(routeSrc, /\$\{String\(invalid\)\}/, "route must not echo raw untrusted recipe input in 400 error");
  assert.match(routeSrc, /inFlight\.get\(slot\)/);
  assert.match(routeSrc, /status:\s*429/);
  assert.match(routeSrc, /finally\s*\{[\s\S]*inFlight\.delete\(slot\)/);
  assert.match(routeSrc, /"Stress test failed"/);
  assert.doesNotMatch(routeSrc, /saveCanvas|write_canvas|applyCanvasDocumentWrite/, "route must be strictly read-only");

  const batchSrc = readFileSync(path.join(ROOT, "lib/stress-test/render-batch.ts"), "utf8");
  assert.match(batchSrc, /launchRenderBrowser\(/);
  assert.match(batchSrc, /lockDownPage\(/);
  assert.match(batchSrc, /withRenderCsp\(/);

  const registrySrc = readFileSync(path.join(ROOT, "lib/agent/mcp-tool-registry.ts"), "utf8");
  assert.match(registrySrc, /server\.registerTool\(\s*"stress_test_screen"/);
  assert.match(registrySrc, /"\/api\/agent\/stress-test"/);
  assert.match(registrySrc, /advisories/);
  assert.match(registrySrc, /responsiveOverrides/);

  // Real Zod v4 MCP schema check: mobile-only responsiveOverrides must PASS, unknown breakpoint (tablet) must FAIL.
  const registeredSchemas = new Map<string, Record<string, z.ZodTypeAny>>();
  const fakeMcpServer = {
    registerTool(name: string, config: { inputSchema: Record<string, z.ZodTypeAny> }) {
      registeredSchemas.set(name, config.inputSchema);
    },
  } as unknown as McpServer;
  registerStudioOsMcpTools(fakeMcpServer, () => ({ apiBase: "http://localhost:3000", headers: {} }));
  const patchNodeRawSchema = registeredSchemas.get("patch_node");
  assert.ok(patchNodeRawSchema, "patch_node tool must be registered on MCP server");
  const patchNodeSchema = z.object(patchNodeRawSchema);

  const mobileOnlyParse = patchNodeSchema.safeParse({
    itemId: "ab",
    nodeId: "n",
    responsiveOverrides: { mobile: { width: "fill", minWidth: 0 } },
  });
  assert.equal(
    mobileOnlyParse.success,
    true,
    `patch_node MCP schema must accept mobile-only responsiveOverrides: ${!mobileOnlyParse.success ? mobileOnlyParse.error.message : ""}`,
  );

  const tabletParse = patchNodeSchema.safeParse({
    itemId: "ab",
    nodeId: "n",
    responsiveOverrides: { tablet: { width: "fill" } },
  });
  assert.equal(
    tabletParse.success,
    false,
    "patch_node MCP schema must reject unknown breakpoint key 'tablet' in responsiveOverrides",
  );

  console.log("Part A (offline matrix + all 7 PR #66 review regressions) passed");
}

async function runPartBChromium() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("SKIP: Part B real Chromium stress-test matrix (STUDIO_OS_DISABLE_SCREENSHOT=true)");
    return;
  }

  const seeded = buildSeededBillingScreen();

  // Prove single-browser batch session launches Chromium exactly ONCE across multiple recipes.
  const probeSession = createStressRenderSession(Date.now() + 20_000);
  try {
    const r1 = await probeSession.render(applyStressRecipe(seeded, "empty"), { width: 1440, height: 900 });
    const r2 = await probeSession.render(applyStressRecipe(seeded, "viewport-320"), { width: 320, height: 640 });
    assert.ok(r1.metrics && r2.metrics, "batch session must render both probe recipes");
    assert.equal(probeSession.getLaunchCount(), 1, "batch session must reuse ONE browser launch");
  } finally {
    await probeSession.close();
  }

  // Run all 14 recipes through the default single-browser locked-down batch renderer.
  const firstMatrix = await runStressTestMatrix({
    tree: seeded,
    deadlineMs: 35_000,
  });

  assert.equal(firstMatrix.summary.totalRecipes, 14);
  assert.equal(firstMatrix.summary.completedRecipes, 14, "all 14 recipes should complete within deadline");
  assert.equal(firstMatrix.summary.renderedRecipes, 14, "all 14 recipes must render in real Chromium");
  assert.equal(firstMatrix.summary.incompleteCount, 0, "no cell should be incomplete when Chromium renders all 14");
  assert.ok(
    firstMatrix.summary.durationMs < 20_000,
    `single-browser 14-recipe run must finish under 20s (took ${firstMatrix.summary.durationMs}ms)`,
  );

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

  // Confirm overflow & touch fixes are scoped strictly to responsiveOverrides.mobile (desktop untouched).
  const cardFix = firstMatrix.fixes.find((f) => f.nodeId === "plan-summary-card");
  assert.ok(cardFix, "expected mobile-scoped overflow fix for plan-summary-card");
  assert.equal(cardFix.style, undefined, "overflow fix must NOT mutate desktop style");
  assert.equal(cardFix.responsiveOverrides?.mobile?.width, "fill");
  assert.equal(cardFix.responsiveOverrides?.mobile?.minWidth, 0);

  const touchFix = firstMatrix.fixes.find((f) => f.nodeId === "mobile-pay-btn");
  assert.ok(touchFix, "expected mobile-scoped touch fix for mobile-pay-btn");
  assert.equal(touchFix.style, undefined, "touch fix must NOT mutate desktop style");
  assert.equal(touchFix.responsiveOverrides?.mobile?.minHeight, 44);

  // Confirm dark contrast stays in advisories, never in fixes.
  assertAllForegroundFixesPassLightBase(seeded, firstMatrix);
  assert.ok(
    firstMatrix.advisories.some((a) => a.check === "contrast" && a.recipes.includes("dark")),
    "dark-mode contrast must appear in advisories",
  );

  // Apply auto-fixes and verify desktop widths/heights are preserved.
  const repaired = applyStressFixes(seeded, firstMatrix);
  assert.equal(
    findDesignNodeById(repaired, "plan-summary-card")?.style.width,
    520,
    "desktop plan-summary-card width: 520 must be preserved after applyStressFixes",
  );
  assert.equal(
    findDesignNodeById(repaired, "plan-summary-card")?.responsiveOverrides?.mobile?.width,
    "fill",
    "mobile override must set plan-summary-card width: fill",
  );
  assert.equal(
    findDesignNodeById(repaired, "mobile-pay-btn")?.style.minHeight,
    undefined,
    "desktop mobile-pay-btn style.minHeight must remain untouched",
  );
  assert.equal(
    findDesignNodeById(repaired, "mobile-pay-btn")?.responsiveOverrides?.mobile?.minHeight,
    44,
    "mobile override must set mobile-pay-btn minHeight: 44",
  );

  // Re-run all 14 recipes in real Chromium via single-browser batch renderer.
  const secondMatrix = await runStressTestMatrix({
    tree: repaired,
    deadlineMs: 35_000,
  });

  assert.equal(secondMatrix.summary.renderedRecipes, 14, "all 14 repaired recipes must render in real Chromium");
  assert.equal(secondMatrix.summary.incompleteCount, 0);
  assert.ok(
    secondMatrix.summary.durationMs < 20_000,
    `repaired single-browser 14-recipe run must finish under 20s (took ${secondMatrix.summary.durationMs}ms)`,
  );

  const repairedEmpty = secondMatrix.cells.find((c) => c.recipe === "empty")!;
  const repairedV320 = secondMatrix.cells.find((c) => c.recipe === "viewport-320")!;
  const repairedV375 = secondMatrix.cells.find((c) => c.recipe === "viewport-375")!;

  assert.ok(!hasCardOverflow(repairedV320.issues), `repaired viewport-320 still has overflow: ${repairedV320.issues.map((i) => i.id).join(", ")}`);
  assert.ok(!hasCardOverflow(repairedV375.issues), `repaired viewport-375 still has overflow: ${repairedV375.issues.map((i) => i.id).join(", ")}`);
  assert.ok(!repairedV375.issues.some((i) => i.id === "touch:mobile-pay-btn"), "repaired viewport-375 still has touch failure");
  assert.ok(!repairedV320.issues.some((i) => i.id === "alt:billing-emblem"), "repaired tree still has missing alt");
  assert.ok(!repairedV320.issues.some((i) => i.id === "contrast:billing-caption"), "repaired tree still has caption contrast failure");
  assert.equal(
    repairedEmpty.issues.filter((i) => i.check === "contrast").length,
    0,
    "light-mode desktop contrast must remain clean (no dark-only overrides applied)",
  );
  assert.ok(
    secondMatrix.advisories.some((a) => a.check === "contrast" && a.recipes.includes("dark")),
    "dark-mode contrast must remain surfaced in advisories",
  );
  assert.ok(
    secondMatrix.summary.failCount < firstMatrix.summary.failCount,
    `expected failCount to drop after auto-fixes (${firstMatrix.summary.failCount} -> ${secondMatrix.summary.failCount})`,
  );

  console.log(
    `Part B (single-browser real Chromium, 14/14 recipes) passed: fails ${firstMatrix.summary.failCount} -> ${secondMatrix.summary.failCount} (run1=${firstMatrix.summary.durationMs}ms, run2=${secondMatrix.summary.durationMs}ms)`,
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
