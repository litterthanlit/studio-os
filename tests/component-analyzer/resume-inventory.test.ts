import assert from "node:assert/strict";
import test from "node:test";
import { analyzeComponentStatic } from "../../lib/components/analyzer";
import { mergeStaticAnalysisIntoTrackedInventory as merge } from "../../lib/components/analyzer/shared";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../../lib/components/live-component-adapter";

function prepare() {
  const modulePath = "src/AlertChip.tsx";
  const filePath = "src/examples/AlertShowcase.tsx";
  const input = {
    repoKey: "acme/alerts",
    commitSha: "e".repeat(40),
    packageRoot: "",
    exportName: "AlertChip",
    modulePath,
    files: [
      { path: "package.json", content: '{"dependencies":{"react":"19.2.3"}}' },
      {
        path: modulePath,
        content: `
        export function AlertChip({ status = "info" }: { status?: "info" | "warn" }) {
          return <span data-status={status}>{status}</span>;
        }`,
      },
      {
        path: filePath,
        content: `
        import { AlertChip } from "../AlertChip";
        export function AlertShowcase() { return <AlertChip status="warn" />; }`,
      },
    ],
  };
  const catalog = discoverComponentCatalog(input);
  const component = catalog.components.find(
    (c) => c.exportName === input.exportName,
  );
  assert.ok(component);
  const trackedInventory = buildBindingInventory({
    catalog,
    componentId: component.id,
    files: input.files,
  });
  assert.equal(
    trackedInventory.exampleId,
    "gallery:" + filePath + "#AlertChip",
  );
  return {
    trackedInventory,
    analysis: structuredClone(analyzeComponentStatic(input)),
    selectedUsage: {
      exampleId: trackedInventory.exampleId,
      componentName: input.exportName,
      filePath,
    },
  };
}

test("A saved edit can resume after rebuilding. Either revision changing blocks resume", () => {
  const initial = merge(prepare());
  assert.ok(initial.ok);
  const saved = JSON.parse(JSON.stringify(initial.inventory));
  const fresh = prepare();
  const guarded = {
    ...fresh,
    expectedInventoryHash: saved.baseInventoryHash,
    expectedMergedInventoryHash: saved.inventoryHash,
  };
  const resumed = merge(guarded);
  assert.ok(resumed.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(resumed.inventory)), saved);
  const changed = [
    { ...guarded, expectedInventoryHash: "stale-base" },
    { ...guarded, expectedMergedInventoryHash: "stale-merged" },
    { ...guarded, analysis: { ...fresh.analysis, analyzerVersion: "changed" } },
  ];
  for (const input of changed) {
    const result = merge(input);
    assert.ok(!result.ok);
    assert.equal(result.code, "STALE_INVENTORY_HASH");
  }
});

test("An already enriched inventory cannot be used as a new base", () => {
  const initial = merge(prepare());
  assert.ok(initial.ok);
  const result = merge({ ...prepare(), trackedInventory: initial.inventory });
  assert.ok(!result.ok);
  assert.equal(result.code, "ALREADY_INTEGRATED");
});

test("A tracked implementation file cannot acquire the selected example's scope", () => {
  const input = prepare();
  const { trackedInventory, selectedUsage, analysis } = input;
  const source = trackedInventory.sourceTargets[0];
  assert.ok(source);
  const mixed = {
    ...trackedInventory,
    sourceTargets: [
      ...trackedInventory.sourceTargets,
      { ...source, filePath: analysis.modulePath },
    ],
  };
  for (const filePath of [
    analysis.modulePath,
    "/" + selectedUsage.filePath,
    "x/../" + selectedUsage.filePath,
  ]) {
    const result = merge({
      ...input,
      trackedInventory: mixed,
      selectedUsage: { ...selectedUsage, filePath },
    });
    assert.ok(!result.ok);
    assert.equal(result.code, "USAGE_MISMATCH");
  }
});

test("A story name may differ from its component name", () => {
  const input = prepare();
  const exampleId = "story:" + input.selectedUsage.filePath + "#Warning";
  const result = merge({
    ...input,
    trackedInventory: { ...input.trackedInventory, exampleId },
    selectedUsage: { ...input.selectedUsage, exampleId },
  });
  assert.ok(result.ok);
});
