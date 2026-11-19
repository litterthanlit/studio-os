/**
 * Proof gate M3.1 — App Model screen-state graph, coverage matrix, and deterministic fixtures.
 *
 * Proves:
 * 1. Billing flow with 6 states (populated, empty, loading, error, forbidden, success) and valid transitions.
 * 2. Invalid model rejection (dangling from/to, duplicate IDs, missing surface/fixture/acceptance state).
 * 3. Exact coverage matrix counts across desktop and mobile viewports.
 * 4. migrateCanvasToAppModel from artboards carrying screenRole/screenPurpose metadata.
 * 5. Deterministic seeded fixture generators (name, longName, email, amount, date, billingRow),
 *    pseudoLocalize (>= 30% length expansion, placeholder preservation), and toRtlText (Arabic script).
 * 6. expandFixtureRepeats immutability, unique deterministic node IDs, and template substitution.
 *
 * Run: npm run proof:app-model
 */
import assert from "node:assert/strict";
import { computeCoverageMatrix, migrateCanvasToAppModel, validateAppModel } from "../lib/app-model/coverage";
import {
  createFixtureGenerator,
  expandFixtureRepeats,
  pseudoLocalize,
  toRtlText,
} from "../lib/app-model/fixtures";
import type { AppModel } from "../lib/app-model/types";
import type { DesignNode } from "../lib/canvas/design-node";
import { walkDesignTree } from "../lib/canvas/design-node";
import type { ArtboardItem, CanvasItem } from "../lib/canvas/unified-canvas-state";

function buildBillingAppModel(): AppModel {
  return {
    id: "app-billing",
    name: "Studio OS Billing",
    platform: "responsive",
    defaultViewports: ["desktop", "mobile"],
    surfaces: [
      {
        id: "surface-billing",
        name: "Billing & Invoices",
        route: "/settings/billing",
        purpose: "Manage active plan, payment method, and downloadable invoices.",
        platform: "responsive",
      },
    ],
    states: [
      {
        id: "billing:populated",
        surfaceId: "surface-billing",
        name: "Populated",
        kind: "populated",
        artboardsByViewport: {
          desktop: "ab-billing-desktop",
          mobile: "ab-billing-mobile",
        },
        fixtureId: "fx-billing-standard",
      },
      {
        id: "billing:empty",
        surfaceId: "surface-billing",
        name: "Empty",
        kind: "empty",
        viewport: "desktop",
        artboardId: "ab-billing-empty-desktop",
        fixtureId: "fx-billing-empty",
      },
      {
        id: "billing:loading",
        surfaceId: "surface-billing",
        name: "Loading",
        kind: "loading",
        viewport: "desktop",
        artboardId: "ab-billing-loading-desktop",
      },
      {
        id: "billing:error",
        surfaceId: "surface-billing",
        name: "Error",
        kind: "error",
      },
      {
        id: "billing:forbidden",
        surfaceId: "surface-billing",
        name: "Forbidden",
        kind: "forbidden",
      },
      {
        id: "billing:success",
        surfaceId: "surface-billing",
        name: "Success",
        kind: "success",
        artboardId: "ab-billing-success",
      },
    ],
    transitions: [
      { id: "tr-load-populated", from: "billing:loading", to: "billing:populated", trigger: "invoices_loaded" },
      { id: "tr-load-empty", from: "billing:loading", to: "billing:empty", trigger: "invoices_empty" },
      { id: "tr-load-error", from: "billing:loading", to: "billing:error", trigger: "request_failed" },
      { id: "tr-load-forbidden", from: "billing:loading", to: "billing:forbidden", trigger: "http_403" },
      { id: "tr-error-retry", from: "billing:error", to: "billing:loading", trigger: "click_retry" },
      { id: "tr-upgrade-success", from: "billing:populated", to: "billing:success", trigger: "upgrade_confirmed" },
    ],
    fixtures: [
      { id: "fx-billing-standard", name: "Standard Billing", seed: 42, data: { plan: "Studio Pro" } },
      { id: "fx-billing-empty", name: "Empty Account", seed: 42, data: { plan: "Starter", invoices: [] } },
    ],
    acceptance: [
      { id: "acc-1", stateId: "billing:populated", criterion: "Shows plan summary and invoice list", status: "pass" },
      { id: "acc-2", stateId: "billing:error", criterion: "Displays retry CTA with 44px mobile touch target", status: "pending" },
    ],
  };
}

function testBillingModelValidation() {
  const valid = validateAppModel(buildBillingAppModel());
  assert.equal(valid.ok, true, `expected valid Billing model, got: ${JSON.stringify(valid.errors)}`);
  assert.equal(valid.errors.length, 0);

  const broken = buildBillingAppModel();
  // Duplicate surface ID, duplicate state ID, missing surface, missing fixture, dangling from & to, missing acceptance state.
  broken.surfaces.push({ id: "surface-billing", name: "Duplicate Surface" });
  broken.states.push({ id: "billing:empty", surfaceId: "surface-ghost", name: "Dup & Ghost", fixtureId: "fx-missing" });
  broken.transitions.push({ id: "tr-bad", from: "state-nonexistent-a", to: "state-nonexistent-b", trigger: "click" });
  broken.acceptance.push({ id: "acc-bad", stateId: "state-missing", criterion: "Should fail" });

  const result = validateAppModel(broken);
  assert.equal(result.ok, false);
  const codes = new Set(result.errors.map((e) => e.code));
  assert.ok(codes.has("duplicate-surface-id"), "expected duplicate-surface-id");
  assert.ok(codes.has("duplicate-state-id"), "expected duplicate-state-id");
  assert.ok(codes.has("missing-surface"), "expected missing-surface");
  assert.ok(codes.has("missing-fixture"), "expected missing-fixture");
  assert.ok(codes.has("missing-transition-from"), "expected missing-transition-from");
  assert.ok(codes.has("missing-transition-to"), "expected missing-transition-to");
  assert.ok(codes.has("missing-acceptance-state"), "expected missing-acceptance-state");
}

function testCoverageMatrix() {
  const model = buildBillingAppModel();
  const matrix = computeCoverageMatrix(model, {
    verifiedStateIds: new Set(["billing:populated"]),
    implementedStateIds: new Set(["billing:empty"]),
    expectedViewports: ["desktop", "mobile"],
  });

  assert.deepEqual(matrix.viewports, ["desktop", "mobile"]);
  assert.equal(matrix.cells.length, 12, "6 states × 2 viewports = 12 cells");
  assert.equal(matrix.summary.total, 12);
  // populated (desktop+mobile) = 2 verified
  assert.equal(matrix.summary.verified, 2);
  // empty (desktop only) = 1 implemented; mobile is missing
  assert.equal(matrix.summary.implemented, 1);
  // loading (desktop) = 1 designed + success (desktop+mobile) = 2 designed => 3 designed
  assert.equal(matrix.summary.designed, 3);
  // empty(mobile) + loading(mobile) + error(d,m) + forbidden(d,m) = 6 missing
  assert.equal(matrix.summary.missing, 6);
  assert.equal(matrix.summary.coveragePct, 50);

  const cellStatus = (stateId: string, viewport: string) =>
    matrix.cells.find((c) => c.stateId === stateId && c.viewport === viewport)?.status;
  assert.equal(cellStatus("billing:populated", "desktop"), "verified");
  assert.equal(cellStatus("billing:populated", "mobile"), "verified");
  assert.equal(cellStatus("billing:empty", "desktop"), "implemented");
  assert.equal(cellStatus("billing:empty", "mobile"), "missing");
  assert.equal(cellStatus("billing:loading", "desktop"), "designed");
  assert.equal(cellStatus("billing:loading", "mobile"), "missing");
  assert.equal(cellStatus("billing:error", "desktop"), "missing");
  assert.equal(cellStatus("billing:forbidden", "mobile"), "missing");
  assert.equal(cellStatus("billing:success", "desktop"), "designed");
  assert.equal(cellStatus("billing:success", "mobile"), "designed");
}

function testMigrateCanvasToAppModel() {
  const minimalTree = (id: string): DesignNode => ({
    id,
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: 1440, background: "#FFFFFF" },
    children: [
      { id: `${id}-h1`, type: "text", name: "Title", style: { fontSize: 28, foreground: "#1A1A1A" }, content: { text: "Screen" } },
    ],
  });

  const items: CanvasItem[] = [
    {
      id: "ab-billing-d",
      kind: "artboard",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 0,
      locked: false,
      siteId: "site-1",
      breakpoint: "desktop",
      name: "Billing Desktop",
      screenRole: "billing",
      screenPurpose: "Review active subscription and invoice history.",
      pageTree: minimalTree("root-billing-d"),
    } as ArtboardItem,
    {
      id: "ab-billing-m",
      kind: "artboard",
      x: 1520,
      y: 0,
      width: 375,
      height: 812,
      zIndex: 1,
      locked: false,
      siteId: "site-1",
      breakpoint: "mobile",
      name: "Billing Mobile",
      screenRole: "billing",
      screenPurpose: "Review active subscription and invoice history.",
      pageTree: minimalTree("root-billing-m"),
    } as ArtboardItem,
    {
      id: "ab-settings-d",
      kind: "artboard",
      x: 0,
      y: 1000,
      width: 1440,
      height: 900,
      zIndex: 2,
      locked: false,
      siteId: "site-1",
      breakpoint: "desktop",
      name: "Workspace Settings",
      screenRole: "workspace-settings",
      screenPurpose: "Configure members and security policies.",
      pageTree: minimalTree("root-settings-d"),
    } as ArtboardItem,
    {
      id: "note-1",
      kind: "note",
      x: 100,
      y: 100,
      width: 200,
      height: 120,
      zIndex: 3,
      locked: false,
      text: "Not an artboard",
      color: "#FEF3C7",
    },
  ];

  const migrated = migrateCanvasToAppModel(items);
  assert.equal(migrated.platform, "responsive");
  assert.equal(migrated.surfaces.length, 2);
  assert.equal(migrated.states.length, 2);
  assert.equal(validateAppModel(migrated).ok, true);

  const billingSurface = migrated.surfaces.find((s) => s.id === "surface-billing");
  assert.ok(billingSurface, "expected surface-billing");
  assert.equal(billingSurface.purpose, "Review active subscription and invoice history.");

  const billingState = migrated.states.find((s) => s.surfaceId === "surface-billing");
  assert.ok(billingState, "expected billing populated state");
  assert.equal(billingState.artboardsByViewport?.desktop, "ab-billing-d");
  assert.equal(billingState.artboardsByViewport?.mobile, "ab-billing-m");

  const cov = computeCoverageMatrix(migrated, { expectedViewports: ["desktop", "mobile"] });
  assert.equal(cov.summary.total, 4);
  assert.equal(cov.summary.designed, 3);
  assert.equal(cov.summary.missing, 1);

  // Regression: merged desktop+mobile state with artboardsByViewport must report "missing" for unmapped "tablet".
  const covWithTablet = computeCoverageMatrix(migrated, {
    expectedViewports: ["desktop", "mobile", "tablet"],
  });
  const billingTablet = covWithTablet.cells.find(
    (c) => c.stateId === billingState.id && c.viewport === "tablet",
  );
  const billingDesktop = covWithTablet.cells.find(
    (c) => c.stateId === billingState.id && c.viewport === "desktop",
  );
  const billingMobile = covWithTablet.cells.find(
    (c) => c.stateId === billingState.id && c.viewport === "mobile",
  );
  assert.equal(billingDesktop?.status, "designed");
  assert.equal(billingMobile?.status, "designed");
  assert.equal(billingTablet?.status, "missing");
  assert.equal(billingTablet?.artboardId, undefined);
}

function testDeterministicFixtures() {
  const genA = createFixtureGenerator(42);
  const genB = createFixtureGenerator(42);

  for (let i = 0; i < 5; i++) {
    assert.equal(genA.name(), genB.name());
    assert.equal(genA.longName(), genB.longName());
    assert.equal(genA.email(), genB.email());
    assert.equal(genA.amount(), genB.amount());
    assert.equal(genA.date(), genB.date());
    assert.deepEqual(genA.billingRow(i), genB.billingRow(i));
  }

  const sample = createFixtureGenerator(99);
  assert.ok(sample.name().includes(" "), "name should have first and last name");
  assert.ok(sample.longName().length >= 40, "longName should be at least 40 chars");
  assert.match(sample.email(), /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
  assert.match(sample.amount(), /^\$[\d,]+\.\d{2}$/);
  assert.match(sample.date(), /^[A-Z][a-z]{2} \d{2}, 202\d$/);

  const label = "Upgrade workspace plan";
  const pseudo = pseudoLocalize(label);
  assert.equal(pseudo, pseudoLocalize(label), "pseudoLocalize must be deterministic");
  assert.ok(pseudo.startsWith("[") && pseudo.endsWith(" ]"), "pseudoLocalize must bracket output");
  assert.ok(pseudo.length >= Math.ceil(label.length * 1.3), `expected >= 30% expansion, got ${pseudo.length} vs ${label.length}`);
  assert.ok(pseudoLocalize("Invoice {{invoiceId}} due").includes("{{invoiceId}}"), "pseudoLocalize must preserve {{placeholders}}");

  const rtlBilling = toRtlText("Billing & Invoices");
  const rtlArbitrary = toRtlText("Download quarterly compliance statement");
  assert.equal(rtlBilling, toRtlText("Billing & Invoices"), "toRtlText must be deterministic");
  assert.match(rtlBilling, /[\u0600-\u06FF]/, "toRtlText must contain Arabic characters");
  assert.match(rtlArbitrary, /[\u0600-\u06FF]/, "toRtlText fallback must contain Arabic characters");
}

function testExpandFixtureRepeats() {
  const templateTree: DesignNode = {
    id: "billing-root",
    type: "frame",
    name: "Billing Root",
    style: { display: "flex", flexDirection: "column", gap: 16, width: 1440 },
    children: [
      {
        id: "invoice-list",
        type: "frame",
        name: "Invoice List",
        style: { display: "flex", flexDirection: "column", gap: 8 },
        children: [
          {
            id: "invoice-row",
            type: "frame",
            name: "Invoice Row",
            style: { display: "flex", flexDirection: "row", gap: 12 },
            children: [
              { id: "inv-id", type: "text", name: "Invoice ID", style: { fontSize: 14 }, content: { text: "{{invoiceId}}" } },
              { id: "inv-customer", type: "text", name: "Customer", style: { fontSize: 14 }, content: { text: "{{customer}}" } },
              { id: "inv-amount", type: "text", name: "Amount", style: { fontSize: 14 }, content: { text: "{{amount}}" } },
            ],
          },
        ],
      },
    ],
  };

  const beforeSnapshot = JSON.stringify(templateTree);
  const gen = createFixtureGenerator(7);
  const rows = Array.from({ length: 4 }, (_, i) => gen.billingRow(i));

  const expanded = expandFixtureRepeats(templateTree, rows);
  assert.equal(JSON.stringify(templateTree), beforeSnapshot, "expandFixtureRepeats must not mutate input tree");

  const list = expanded.children?.[0];
  assert.equal(list?.children?.length, 4, "expected 4 expanded rows");
  assert.equal(list?.children?.[0]?.id, "invoice-row__row_0");
  assert.equal(list?.children?.[3]?.id, "invoice-row__row_3");
  assert.equal(list?.children?.[0]?.children?.[0]?.content?.text, rows[0]!.invoiceId);
  assert.equal(list?.children?.[2]?.children?.[1]?.content?.text, rows[2]!.customer);
  assert.equal(list?.children?.[3]?.children?.[2]?.content?.text, rows[3]!.amount);

  // Verify every node ID in the expanded tree is unique.
  const seenIds = new Set<string>();
  walkDesignTree(expanded, (node) => {
    assert.ok(!seenIds.has(node.id), `duplicate node id after repeat expansion: ${node.id}`);
    seenIds.add(node.id);
  });

  // Static sibling (e.g. table header row) before template child is preserved while template row expands.
  const tableTree: DesignNode = {
    id: "table-root",
    type: "frame",
    name: "Table Root",
    style: { display: "flex", flexDirection: "column", gap: 8, width: 1440 },
    children: [
      {
        id: "invoice-table",
        type: "frame",
        name: "Invoice Table",
        style: { display: "flex", flexDirection: "column", gap: 8 },
        children: [
          {
            id: "table-header",
            type: "frame",
            name: "Table Header",
            style: { display: "flex", flexDirection: "row", gap: 12 },
            children: [
              { id: "th-id", type: "text", name: "Header ID", style: { fontSize: 12 }, content: { text: "Invoice" } },
              { id: "th-amt", type: "text", name: "Header Amount", style: { fontSize: 12 }, content: { text: "Amount" } },
            ],
          },
          {
            id: "table-row-tpl",
            type: "frame",
            name: "Invoice Row Template",
            style: { display: "flex", flexDirection: "row", gap: 12 },
            children: [
              { id: "td-id", type: "text", name: "Row ID", style: { fontSize: 14 }, content: { text: "{{invoiceId}}" } },
              { id: "td-amt", type: "text", name: "Row Amount", style: { fontSize: 14 }, content: { text: "{{amount}}" } },
            ],
          },
        ],
      },
    ],
  };

  const expandedTable = expandFixtureRepeats(tableTree, rows.slice(0, 3));
  const table = expandedTable.children?.[0];
  assert.equal(table?.children?.length, 4, "expected 1 preserved header + 3 expanded rows");
  assert.equal(table?.children?.[0]?.id, "table-header", "static table header must be preserved");
  assert.equal(table?.children?.[1]?.id, "table-row-tpl__row_0");
  assert.equal(table?.children?.[3]?.id, "table-row-tpl__row_2");
  assert.equal(table?.children?.[2]?.children?.[0]?.content?.text, rows[1]!.invoiceId);
}

function main() {
  testBillingModelValidation();
  testCoverageMatrix();
  testMigrateCanvasToAppModel();
  testDeterministicFixtures();
  testExpandFixtureRepeats();
  console.log("proof:app-model passed (5/5)");
}

main();
