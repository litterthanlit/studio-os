import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  analyzeComponentInventory,
  analyzeComponentStatic,
} from "../../lib/components/analyzer";
import {
  guardAiSuggestedControls,
  mergeStaticAnalysisIntoTrackedInventory,
} from "../../lib/components/analyzer/shared";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../../lib/components/live-component-adapter";
import {
  computePreviewOverrides,
  generateScopedPatch,
  validateBindingValues,
} from "../../lib/components/live-component-controls";
import type { RepoFileEntry } from "../../lib/components/live-component-types";

const SCRATCH_ROOT =
  process.env.STUDIO_AUDIT_SCRATCH_DIR ?? path.resolve(process.cwd(), "..");
const SHADCN_DIR = path.join(SCRATCH_ROOT, "shadcn-ui");
const LITT_DIR = path.join(SCRATCH_ROOT, "litt-md");

/**
 * Loads ONLY Git-tracked files from a pinned repository (`git ls-files`),
 * ensuring untracked/generated stylesheets (e.g. `gallery/src/styles/matter.css`)
 * are never silently pulled in from disk.
 */
function loadGitTrackedFiles(
  repoDir: string,
  pathFilter: (rel: string) => boolean,
): RepoFileEntry[] {
  const raw = execFileSync("git", ["-C", repoDir, "ls-files"], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  const rels = raw
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && pathFilter(s))
    .sort();

  const out: RepoFileEntry[] = [];
  for (const rel of rels) {
    const abs = path.join(repoDir, rel);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 350_000) continue;
    out.push({ path: rel, content: fs.readFileSync(abs, "utf8") });
  }
  return out;
}

// =============================================================================
// 1. INTEGRATION HELPER SAFETY GUARDS & DETERMINISM (BROWSER/CONVEX-SAFE LAYER)
// =============================================================================

test("Integration helper rejects synthetic generated: inventories, identity mismatches, declaration usage, and stale saves", () => {
  const files: RepoFileEntry[] = [
    {
      path: "package.json",
      content: JSON.stringify({ dependencies: { react: "19.2.3" } }),
    },
    {
      path: "src/alert-types.ts",
      content: 'export interface AlertChipProps { status?: "info" | "warn" | "critical"; }',
    },
    {
      path: "src/AlertChip.tsx",
      content: `
        import * as React from "react";
        import type { AlertChipProps } from "./alert-types";
        export function AlertChip({ status = "info", children }: AlertChipProps & { children?: React.ReactNode }) {
          return <span data-status={status}>{children}</span>;
        }
      `,
    },
    {
      path: "src/examples/AlertShowcase.tsx",
      content: `
        import * as React from "react";
        import { AlertChip } from "../AlertChip";
        export function AlertShowcase() {
          return (
            <div>
              <AlertChip status="info">First</AlertChip>
              <AlertChip status="info">Second</AlertChip>
            </div>
          );
        }
      `,
    },
  ];

  const sha = "e".repeat(40);
  const analysis = JSON.parse(
    JSON.stringify(
      analyzeComponentStatic({
        repoKey: "acme/alerts",
        commitSha: sha,
        packageRoot: "",
        files,
        modulePath: "src/AlertChip.tsx",
        exportName: "AlertChip",
      }),
    ),
  );

  // 1a. Synthetic test-adapter inventory MUST be rejected
  const syntheticInv = analyzeComponentInventory({
    repoKey: "acme/alerts",
    commitSha: sha,
    packageRoot: "",
    files,
    modulePath: "src/AlertChip.tsx",
    exportName: "AlertChip",
  });
  const synRes = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: syntheticInv,
    analysis,
    selectedUsage: {
      exampleId: syntheticInv.exampleId,
      filePath: "src/examples/AlertShowcase.tsx",
      componentName: "AlertChip",
    },
  });
  assert.equal(synRes.ok, false);
  if (!synRes.ok) assert.equal(synRes.code, "SYNTHETIC_INVENTORY_REJECTED");

  // Build real tracked inventory via discoverComponentCatalog + buildBindingInventory
  const catalog = discoverComponentCatalog({
    repoKey: "acme/alerts",
    commitSha: sha,
    packageRoot: "",
    files,
  });
  const comp = catalog.components.find((c) => c.exportName === "AlertChip")!;
  const tracked = buildBindingInventory({
    catalog,
    componentId: comp.id,
    files,
  });
  assert.ok(!tracked.exampleId.startsWith("generated:"), `Expected tracked example, got ${tracked.exampleId}`);

  // 1b. Reject stale save when expectedInventoryHash mismatches
  const staleRes = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: tracked,
    analysis,
    selectedUsage: {
      exampleId: tracked.exampleId,
      filePath: "src/examples/AlertShowcase.tsx",
      componentName: "AlertChip",
    },
    expectedInventoryHash: "0000000000000000",
  });
  assert.equal(staleRes.ok, false);
  if (!staleRes.ok) assert.equal(staleRes.code, "STALE_INVENTORY_HASH");

  // 1c. Reject mismatched repository / revision / package / module / export
  for (const [label, mutated] of [
    ["repoKey", { ...analysis, repoKey: "other/repo" }],
    ["commitSha", { ...analysis, commitSha: "f".repeat(40) }],
    ["packageRoot", { ...analysis, packageRoot: "apps/web" }],
    ["modulePath", { ...analysis, modulePath: "src/Other.tsx" }],
    ["exportName", { ...analysis, exportName: "OtherChip" }],
  ] as const) {
    const res = mergeStaticAnalysisIntoTrackedInventory({
      trackedInventory: tracked,
      analysis: mutated,
      selectedUsage: {
        exampleId: tracked.exampleId,
        filePath: "src/examples/AlertShowcase.tsx",
        componentName: "AlertChip",
      },
    });
    assert.equal(res.ok, false, `Expected IDENTITY_MISMATCH for ${label}`);
    if (!res.ok) assert.equal(res.code, "IDENTITY_MISMATCH");
  }

  // 1d. Reject declaration file (.d.ts) or untracked file as usage target
  const declRes = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: tracked,
    analysis,
    selectedUsage: {
      exampleId: tracked.exampleId,
      filePath: "src/alert-types.d.ts",
      componentName: "AlertChip",
    },
  });
  assert.equal(declRes.ok, false);
  if (!declRes.ok) assert.equal(declRes.code, "DECLARATION_AS_USAGE_REJECTED");

  // 1e. Successful merge + single-use patch on unrelated synthetic example with imported props!
  const merged = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: tracked,
    analysis,
    selectedUsage: {
      exampleId: tracked.exampleId,
      filePath: "src/examples/AlertShowcase.tsx",
      componentName: "AlertChip",
      callSiteMatcher: '<AlertChip status="info">First</AlertChip>',
    },
    expectedInventoryHash: tracked.inventoryHash,
  });
  assert.equal(merged.ok, true, merged.ok ? "" : merged.error);
  if (!merged.ok) return;

  assert.equal(merged.inventory.exampleId, tracked.exampleId);
  assert.equal(merged.inventory.baseInventoryHash, tracked.inventoryHash);
  const statusBinding = merged.inventory.bindings.find((b) => b.id === "prop:status");
  assert.ok(statusBinding, "Imported AlertChipProps.status must be added to tracked inventory");
  assert.deepEqual(statusBinding.options, ["info", "warn", "critical"]);
  assert.equal(statusBinding.defaultValue, "info");

  const patch = generateScopedPatch({
    inventory: merged.inventory,
    files,
    scope: "this-use",
    values: { "prop:status": "critical" },
    callSiteMatcher: '<AlertChip status="info">First</AlertChip>',
  });
  assert.equal(patch.ok, true, patch.ok ? "" : patch.error);
  if (!patch.ok) return;

  assert.deepEqual(
    patch.changedFiles.map((c) => c.path),
    ["src/examples/AlertShowcase.tsx"],
  );
  const additions = patch.unifiedDiff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.ok(additions.some((l) => l.includes('<AlertChip status="critical">First</AlertChip>')));
  assert.ok(!additions.some((l) => l.includes("Second")), "Sibling AlertChip must remain untouched");
});

test("Determinism, partial types, non-contiguous numeric unions, and uncertain providers", () => {
  const files: RepoFileEntry[] = [
    { path: "package.json", content: JSON.stringify({ dependencies: { react: "19.2.3" } }) },
    {
      path: "src/a.css",
      content: '[data-surface="paper"]{--bg:#fff} [data-surface="slate"]{--bg:#111}',
    },
    {
      path: "src/b.css",
      content: '[data-density="cozy"]{--gap:8px} [data-density="compact"]{--gap:4px}',
    },
    {
      path: "src/Widget.tsx",
      content: `
        import * as React from "react";
        import { useTheme } from "external-theme-lib";
        import type { ExternalAccent } from "./missing-accent";
        export interface WidgetProps {
          steps?: 1 | 4 | 16;
          level?: 1 | 2 | 3;
          accent?: ExternalAccent;
          label?: string;
        }
        export function Widget({ steps = 4, level = 2, accent, label }: WidgetProps) {
          useTheme();
          return <div data-steps={steps} data-level={level} data-accent={accent}>{label}</div>;
        }
      `,
    },
  ];

  // Context key order & file enumeration order must produce identical inventoryHash
  const inv1 = analyzeComponentInventory({
    repoKey: "acme/det",
    commitSha: "d".repeat(40),
    files,
    modulePath: "src/Widget.tsx",
    exportName: "Widget",
    context: { surface: "paper", density: "cozy" },
  });
  const inv2 = analyzeComponentInventory({
    repoKey: "acme/det",
    commitSha: "d".repeat(40),
    files: [...files].reverse(),
    modulePath: "src/Widget.tsx",
    exportName: "Widget",
    context: { density: "cozy", surface: "paper" },
  });
  assert.equal(inv1.inventoryHash, inv2.inventoryHash);

  // Contiguous numeric union `1 | 2 | 3` stays numeric through validateBindingValues + computePreviewOverrides
  const levelValid = validateBindingValues(inv1, { "prop:level": 3 });
  assert.equal(levelValid.ok, true);
  if (levelValid.ok) {
    assert.equal(computePreviewOverrides(inv1, levelValid.sanitized).props.level, 3);
  }

  // Non-contiguous numeric union `1 | 4 | 16` is explicitly non-editable (`requires-code`)
  const steps = inv1.bindings.find((b) => b.id === "prop:steps");
  assert.equal(steps?.status, "requires-code");

  // Partial missing imported type marks only `accent` unresolved + reports missing file
  const accent = inv1.bindings.find((b) => b.id === "prop:accent");
  assert.equal(accent?.status, "unresolved");
  assert.ok(inv1.analysis.missingFiles.some((m) => m.specifier === "./missing-accent"));

  // Uncertain external provider hook is flagged with `confidence: "uncertain"`
  const themeProvider = inv1.contextDimensions.find((c) => c.key === "provider:theme");
  assert.ok(themeProvider && themeProvider.apply.mechanism === "provider");
  assert.equal(themeProvider.apply.confidence, "uncertain");
  assert.ok(inv1.analysis.diagnostics.some((d) => d.code === "UNCERTAIN_PROVIDER_CANDIDATE"));

  // Operation-aware guard accepts `prop:level` & `prop:label` for preview, rejects `prop:steps` & `prop:accent`,
  // and rejects ALL for `patch` because synthetic inventory has no tracked usage!
  const previewGuard = guardAiSuggestedControls(
    inv1.bindings,
    [
      { bindingId: "prop:level", label: "Level" },
      { bindingId: "prop:steps", label: "Steps" },
      { bindingId: "prop:accent", label: "Accent" },
    ],
    { operation: "preview", analysis: inv1.analysis },
  );
  assert.deepEqual(previewGuard.accepted.map((a) => a.bindingId), ["prop:level"]);

  const patchGuard = guardAiSuggestedControls(
    inv1.bindings,
    [{ bindingId: "prop:level", label: "Level" }],
    { operation: "patch", analysis: inv1.analysis },
  );
  assert.deepEqual(patchGuard.accepted, []);
});

// =============================================================================
// 2. REAL GIT-TRACKED SHADCN/UI BADGE INTEGRATION & DIFF PROOF
// =============================================================================

test("Real Git-tracked [shadcn-ui/ui @ b19754f]: 6 Badge variants + single Outline -> destructive diff in badge-demo.tsx passes git apply --check", { skip: !fs.existsSync(SHADCN_DIR) }, () => {
  const baseSha = execFileSync("git", ["-C", SHADCN_DIR, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  assert.equal(baseSha, "b19754fa65a9b47d361d1c4c3d4167505fdaf41c");

  const files = loadGitTrackedFiles(
    SHADCN_DIR,
    (rel) =>
      rel === "apps/v4/package.json" ||
      rel === "apps/v4/tsconfig.json" ||
      rel === "apps/v4/app/globals.css" ||
      rel === "apps/v4/lib/utils.ts" ||
      rel === "apps/v4/registry/new-york-v4/ui/badge.tsx" ||
      rel === "apps/v4/registry/new-york-v4/examples/badge-demo.tsx",
  );

  const catalog = discoverComponentCatalog({
    repoKey: "shadcn-ui/ui",
    commitSha: baseSha,
    packageRoot: "apps/v4",
    files,
  });
  const comp = catalog.components.find(
    (c) =>
      c.modulePath === "apps/v4/registry/new-york-v4/ui/badge.tsx" &&
      c.exportName === "Badge",
  )!;
  assert.ok(comp);

  const tracked = buildBindingInventory({
    catalog,
    componentId: comp.id,
    files,
    context: {},
  });
  assert.equal(
    tracked.exampleId,
    "gallery:apps/v4/registry/new-york-v4/examples/badge-demo.tsx#Badge",
  );

  // Run isolated compiler analysis and pass through JSON serialization boundary
  const analysis = JSON.parse(
    JSON.stringify(
      analyzeComponentStatic({
        repoKey: "shadcn-ui/ui",
        commitSha: baseSha,
        packageRoot: "apps/v4",
        files,
        modulePath: "apps/v4/registry/new-york-v4/ui/badge.tsx",
        exportName: "Badge",
      }),
    ),
  );

  const merged = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: tracked,
    analysis,
    selectedUsage: {
      exampleId: tracked.exampleId,
      filePath: "apps/v4/registry/new-york-v4/examples/badge-demo.tsx",
      componentName: "Badge",
      callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
    },
    expectedInventoryHash: tracked.inventoryHash,
  });
  assert.equal(merged.ok, true, merged.ok ? "" : merged.error);
  if (!merged.ok) return;

  // All 8 CVA metadata props removed; real 6 variant choices present
  assert.ok(merged.removedSpuriousPropIds.includes("prop:variants"));
  assert.ok(merged.removedSpuriousPropIds.includes("prop:defaultVariants"));
  const variant = merged.inventory.bindings.find((b) => b.id === "prop:variant");
  assert.deepEqual(variant?.options, [
    "default",
    "secondary",
    "destructive",
    "outline",
    "ghost",
    "link",
  ]);

  const legacyPatch = generateScopedPatch({
    inventory: tracked,
    files,
    scope: "this-use",
    values: { "prop:variant": "destructive" },
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
  });
  const mergedPatch = generateScopedPatch({
    inventory: merged.inventory,
    files,
    scope: "this-use",
    values: { "prop:variant": "destructive" },
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
  });
  assert.equal(legacyPatch.ok, true);
  assert.equal(mergedPatch.ok, true);
  if (!legacyPatch.ok || !mergedPatch.ok) return;

  assert.equal(mergedPatch.unifiedDiff, legacyPatch.unifiedDiff);
  assert.deepEqual(
    mergedPatch.changedFiles.map((c) => c.path),
    ["apps/v4/registry/new-york-v4/examples/badge-demo.tsx"],
  );
  const additions = mergedPatch.unifiedDiff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.deepEqual(additions, ['+        <Badge variant="destructive">Outline</Badge>']);

  // Verify clean patch application against pinned Git repo
  execFileSync("git", ["-C", SHADCN_DIR, "apply", "--check", "-"], {
    input: mergedPatch.unifiedDiff,
  });
});

// =============================================================================
// 3. REAL GIT-TRACKED LITT.MD MATTE BUTTON INTEGRATION & DIFF PROOF
// =============================================================================

test("Real Git-tracked [litterthanlit/litt.md @ f38ac18]: preserves css:--press-scale, reports missing generated matter.css, and changes only Save to 0.94 in registry.tsx", { skip: !fs.existsSync(LITT_DIR) }, () => {
  const baseSha = execFileSync("git", ["-C", LITT_DIR, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  assert.equal(baseSha, "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b");

  // Strictly Git-tracked files only (excludes untracked generated gallery/src/styles/matter.css & tokens.css!)
  const files = loadGitTrackedFiles(
    LITT_DIR,
    (rel) =>
      rel === "gallery/package.json" ||
      rel === "gallery/tsconfig.json" ||
      rel === "gallery/src/app.css" ||
      rel === "gallery/src/components/button.tsx" ||
      rel === "gallery/src/canvas/registry.tsx" ||
      rel.startsWith("gallery/src/worlds/") ||
      rel.startsWith("gallery/src/motion/") ||
      rel === "skills/matter-ui/assets/tokens.css" ||
      rel === "skills/matter-ui/assets/tailwind.css",
  );

  // Confirm generated gallery/src/styles/matter.css is NOT in Git-tracked files
  assert.equal(
    files.some((f) => f.path === "gallery/src/styles/matter.css"),
    false,
  );

  const context = { material: "matte", theme: "dark", accent: "blue" };
  const catalog = discoverComponentCatalog({
    repoKey: "litterthanlit/litt.md",
    commitSha: baseSha,
    packageRoot: "gallery",
    files,
  });
  const comp = catalog.components.find(
    (c) =>
      c.modulePath === "gallery/src/components/button.tsx" &&
      c.exportName === "Button",
  )!;
  assert.ok(comp);

  const tracked = buildBindingInventory({
    catalog,
    componentId: comp.id,
    files,
    context,
  });
  assert.equal(tracked.exampleId, "gallery:gallery/src/canvas/registry.tsx#Button");

  const analysis = JSON.parse(
    JSON.stringify(
      analyzeComponentStatic({
        repoKey: "litterthanlit/litt.md",
        commitSha: baseSha,
        packageRoot: "gallery",
        files,
        modulePath: "gallery/src/components/button.tsx",
        exportName: "Button",
      }),
    ),
  );

  // Missing generated stylesheet is explicitly reported separately
  assert.ok(
    analysis.diagnostics.some(
      (d: { code: string; relatedFiles?: string[] }) =>
        d.code === "GENERATED_STYLESHEET_ABSENT" &&
        d.relatedFiles?.includes("gallery/src/styles/matter.css"),
    ),
    "Must report absent generated gallery/src/styles/matter.css separately",
  );

  const merged = mergeStaticAnalysisIntoTrackedInventory({
    trackedInventory: tracked,
    analysis,
    selectedUsage: {
      exampleId: tracked.exampleId,
      filePath: "gallery/src/canvas/registry.tsx",
      componentName: "Button",
      callSiteMatcher: '<Button variant="primary">Save</Button>',
    },
    expectedInventoryHash: tracked.inventoryHash,
  });
  assert.equal(merged.ok, true, merged.ok ? "" : merged.error);
  if (!merged.ok) return;

  // Must preserve css:--press-scale, remove leaked ButtonBodyProps, and enrich variant/size options
  assert.ok(merged.preservedCssBindingIds.includes("css:--press-scale"));
  assert.ok(merged.removedSpuriousPropIds.includes("prop:shapeClass"));
  assert.ok(merged.removedSpuriousPropIds.includes("prop:blockClass"));
  assert.deepEqual(
    merged.inventory.bindings.find((b) => b.id === "prop:variant")?.options,
    ["primary", "secondary", "ghost", "danger"],
  );
  assert.deepEqual(
    merged.inventory.bindings.find((b) => b.id === "prop:size")?.options,
    ["sm", "md", "lg"],
  );

  const legacyPatch = generateScopedPatch({
    inventory: tracked,
    files,
    scope: "this-use",
    values: { "css:--press-scale": 0.94 },
    callSiteMatcher: '<Button variant="primary">Save</Button>',
  });
  const mergedPatch = generateScopedPatch({
    inventory: merged.inventory,
    files,
    scope: "this-use",
    values: { "css:--press-scale": 0.94 },
    callSiteMatcher: '<Button variant="primary">Save</Button>',
  });
  assert.equal(legacyPatch.ok, true);
  assert.equal(mergedPatch.ok, true);
  if (!legacyPatch.ok || !mergedPatch.ok) return;

  assert.equal(mergedPatch.unifiedDiff, legacyPatch.unifiedDiff);
  assert.deepEqual(
    mergedPatch.changedFiles.map((c) => c.path),
    ["gallery/src/canvas/registry.tsx"],
  );
  const additions = mergedPatch.unifiedDiff
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.ok(
    additions.some(
      (l) =>
        l.includes("0.94") &&
        l.includes("Save") &&
        l.includes('variant="primary"'),
    ),
  );
  assert.ok(!additions.some((l) => l.includes("Cancel")), "Cancel button must stay untouched");

  // Verify clean patch application against pinned Git repo
  execFileSync("git", ["-C", LITT_DIR, "apply", "--check", "-"], {
    input: mergedPatch.unifiedDiff,
  });
});
