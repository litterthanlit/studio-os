import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { analyzeComponentStatic } from "../../lib/components/analyzer";
import { mergeStaticAnalysisIntoTrackedInventory } from "../../lib/components/analyzer/shared";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../../lib/components/live-component-adapter";
import { generateScopedPatch } from "../../lib/components/live-component-controls";
import type { RepoFileEntry } from "../../lib/components/live-component-types";

const SCRATCH_ROOT =
  process.env.STUDIO_AUDIT_SCRATCH_DIR ?? path.resolve(process.cwd(), "..");
const SHADCN_DIR = path.join(SCRATCH_ROOT, "shadcn-ui");
const LITT_DIR = path.join(SCRATCH_ROOT, "litt-md");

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

const outDir = process.argv[2];
if (!outDir) {
  console.error("Usage: tsx generate-example-diffs.ts <output-dir>");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

const summary: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  examples: {},
};

// 1. shadcn/ui Badge (Git-tracked only)
{
  const baseSha = execFileSync("git", ["-C", SHADCN_DIR, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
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
  const tracked = buildBindingInventory({ catalog, componentId: comp.id, files, context: {} });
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
  if (!merged.ok) throw new Error(merged.error);
  const patch = generateScopedPatch({
    inventory: merged.inventory,
    files,
    scope: "this-use",
    values: { "prop:variant": "destructive" },
    callSiteMatcher: '<Badge variant="outline">Outline</Badge>',
  });
  if (!patch.ok) throw new Error(patch.error);
  execFileSync("git", ["-C", SHADCN_DIR, "apply", "--check", "-"], {
    input: patch.unifiedDiff,
  });
  fs.writeFileSync(path.join(outDir, "shadcn-badge-outline-to-destructive.patch"), patch.unifiedDiff, "utf8");
  (summary.examples as Record<string, unknown>).shadcnBadge = {
    repoKey: "shadcn-ui/ui",
    baseSha,
    exampleId: merged.inventory.exampleId,
    baseInventoryHash: tracked.inventoryHash,
    mergedInventoryHash: merged.inventory.inventoryHash,
    variantOptions: merged.inventory.bindings.find((b) => b.id === "prop:variant")?.options,
    removedSpuriousPropIds: merged.removedSpuriousPropIds,
    changedFiles: patch.changedFiles.map((c) => c.path),
    gitApplyCheck: "passed",
  };
}

// 2. litt.md matte Button (Git-tracked only, generated matter.css reported separately)
{
  const baseSha = execFileSync("git", ["-C", LITT_DIR, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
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
  const tracked = buildBindingInventory({ catalog, componentId: comp.id, files, context });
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
  if (!merged.ok) throw new Error(merged.error);
  const patch = generateScopedPatch({
    inventory: merged.inventory,
    files,
    scope: "this-use",
    values: { "css:--press-scale": 0.94 },
    callSiteMatcher: '<Button variant="primary">Save</Button>',
  });
  if (!patch.ok) throw new Error(patch.error);
  execFileSync("git", ["-C", LITT_DIR, "apply", "--check", "-"], {
    input: patch.unifiedDiff,
  });
  fs.writeFileSync(path.join(outDir, "litt-button-save-press-scale-0.94.patch"), patch.unifiedDiff, "utf8");
  (summary.examples as Record<string, unknown>).littButton = {
    repoKey: "litterthanlit/litt.md",
    baseSha,
    context,
    exampleId: merged.inventory.exampleId,
    baseInventoryHash: tracked.inventoryHash,
    mergedInventoryHash: merged.inventory.inventoryHash,
    preservedCssBindingIds: merged.preservedCssBindingIds,
    removedSpuriousPropIds: merged.removedSpuriousPropIds,
    generatedStylesheetDiagnostics: analysis.diagnostics.filter(
      (d: { code: string }) => d.code === "GENERATED_STYLESHEET_ABSENT",
    ),
    changedFiles: patch.changedFiles.map((c) => c.path),
    gitApplyCheck: "passed",
  };
}

fs.writeFileSync(path.join(outDir, "example-diffs-summary.json"), JSON.stringify(summary, null, 2), "utf8");
console.log("Generated validated example diffs in", outDir);
