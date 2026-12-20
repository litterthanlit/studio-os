import fs from "node:fs";
import path from "node:path";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "../../lib/components/live-component-adapter";
import type { RepoFileEntry } from "../../lib/components/live-component-types";
import {
  analyzeComponentInventory,
  guardAiSuggestedControls,
} from "../../lib/components/analyzer";

function collectRepoFiles(rootDir: string, subDir = "", maxFiles = 2000): RepoFileEntry[] {
  const results: RepoFileEntry[] = [];
  const startDir = subDir ? path.join(rootDir, subDir) : rootDir;
  const ignoreDirs = new Set([
    "node_modules",
    ".git",
    "dist",
    ".next",
    "build",
    "coverage",
    "__registry__",
    ".turbo",
    "public",
  ]);
  const exts = new Set([".ts", ".tsx", ".js", ".jsx", ".css", ".json"]);
  function walk(dir: string) {
    if (results.length >= maxFiles) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (results.length >= maxFiles) break;
      if (ent.isDirectory()) {
        if (!ignoreDirs.has(ent.name)) walk(path.join(dir, ent.name));
      } else if (ent.isFile() && exts.has(path.extname(ent.name))) {
        const abs = path.join(dir, ent.name);
        if (fs.statSync(abs).size > 350_000) continue;
        const rel = path.relative(rootDir, abs).replace(/\\/g, "/");
        results.push({ path: rel, content: fs.readFileSync(abs, "utf8") });
      }
    }
  }
  walk(startDir);
  return results;
}

function summarizeBefore(input: {
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  files: RepoFileEntry[];
  modulePath: string;
  exportName: string;
}) {
  const catalog = discoverComponentCatalog({
    repoKey: input.repoKey,
    commitSha: input.commitSha,
    packageRoot: input.packageRoot,
    files: input.files,
  });
  const comp = catalog.components.find(
    (c) => c.modulePath === input.modulePath && c.exportName === input.exportName,
  );
  if (!comp) {
    return { found: false, contextDimensions: catalog.contextDimensions, propBindings: [] };
  }
  const inv = buildBindingInventory({ catalog, componentId: comp.id, files: input.files });
  return {
    found: true,
    contextDimensions: catalog.contextDimensions.map((d) => ({
      key: d.key,
      attributeName: d.attributeName ?? null,
      options: d.options,
      sourceEvidence: d.sourceEvidence,
    })),
    propBindings: inv.bindings
      .filter((b) => b.id.startsWith("prop:") || b.id.startsWith("slot:"))
      .map((b) => ({
        id: b.id,
        status: b.status,
        widget: b.widget,
        options: b.options ?? [],
        defaultValue: b.defaultValue,
      })),
  };
}

function summarizeAfter(input: {
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  files: RepoFileEntry[];
  modulePath: string;
  exportName: string;
}) {
  const inv = analyzeComponentInventory(input);
  const aiGuardSample = guardAiSuggestedControls(inv.bindings, [
    ...inv.bindings.filter((b) => b.status === "editable").map((b) => ({ bindingId: b.id, label: b.label })),
    { bindingId: "prop:variants", label: "Hallucinated CVA variants" },
    { bindingId: "prop:defaultVariants", label: "Hallucinated CVA defaultVariants" },
    { bindingId: "state:interaction", label: "Unwired preview state" },
  ]);
  return {
    exportKind: inv.analysis.exportKind,
    capabilities: inv.analysis.capabilities,
    contextDimensions: inv.contextDimensions.map((d) => ({
      key: d.key,
      mechanism: d.mechanism,
      options: d.options,
      apply: d.apply,
      sourceEvidence: d.sourceEvidence,
      runtimeEffectVerified: d.runtimeEffectVerified,
      supportedByCurrentPreviewRenderer: d.supportedByCurrentPreviewRenderer,
    })),
    propBindings: inv.bindings.map((b) => ({
      id: b.id,
      status: b.status,
      widget: b.widget,
      options: b.options ?? [],
      defaultValue: b.defaultValue,
      sourceFile: b.sourceFile,
      sourceLine: b.sourceLine,
    })),
    cvaRecipes: inv.analysis.cvaRecipes,
    styleImports: inv.analysis.styleImports,
    missingFiles: inv.analysis.missingFiles,
    diagnostics: inv.analysis.diagnostics,
    aiControlGuard: {
      acceptedIds: aiGuardSample.accepted.map((a) => a.bindingId),
      rejected: aiGuardSample.rejected,
    },
  };
}

const SCRATCH_ROOT =
  process.env.STUDIO_AUDIT_SCRATCH_DIR ?? path.resolve(process.cwd(), "..");

const cases: Array<{
  name: string;
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  loadFiles: () => RepoFileEntry[] | null;
}> = [
  {
    name: "shadcn-ui/Badge",
    repoKey: "shadcn-ui/ui",
    commitSha: "b19754fa65a9b47d361d1c4c3d4167505fdaf41c",
    packageRoot: "apps/v4",
    modulePath: "apps/v4/registry/new-york-v4/ui/badge.tsx",
    exportName: "Badge",
    loadFiles: () => {
      const dir = path.join(SCRATCH_ROOT, "shadcn-ui");
      if (!fs.existsSync(dir)) return null;
      const files = [
        ...collectRepoFiles(dir, "apps/v4/registry/new-york-v4/ui", 60),
        ...collectRepoFiles(dir, "apps/v4/lib", 10),
      ];
      for (const p of ["apps/v4/app/globals.css", "apps/v4/package.json", "apps/v4/tsconfig.json"]) {
        const abs = path.join(dir, p);
        if (fs.existsSync(abs)) files.push({ path: p, content: fs.readFileSync(abs, "utf8") });
      }
      return files;
    },
  },
  {
    name: "emilkowalski/sonner/Toaster",
    repoKey: "emilkowalski/sonner",
    commitSha: "54696217303eb4ba3b14ff6abd9aa7d69e3a38ec",
    packageRoot: "",
    modulePath: "src/index.tsx",
    exportName: "Toaster",
    loadFiles: () => {
      const dir = path.join(SCRATCH_ROOT, "audit-185-188", "sonner");
      return fs.existsSync(dir) ? collectRepoFiles(dir, "", 200) : null;
    },
  },
  {
    name: "vercel/next-learn/Button",
    repoKey: "vercel/next-learn",
    commitSha: "local-head",
    packageRoot: "dashboard/final-example",
    modulePath: "dashboard/final-example/app/ui/button.tsx",
    exportName: "Button",
    loadFiles: () => {
      const dir = path.join(SCRATCH_ROOT, "audit-185-188", "next-learn");
      return fs.existsSync(dir) ? collectRepoFiles(dir, "dashboard/final-example", 150) : null;
    },
  },
  {
    name: "vercel/next-learn/Layout (CSS Modules)",
    repoKey: "vercel/next-learn",
    commitSha: "local-head",
    packageRoot: "basics/typescript-final",
    modulePath: "basics/typescript-final/components/layout.tsx",
    exportName: "Layout",
    loadFiles: () => {
      const dir = path.join(SCRATCH_ROOT, "audit-185-188", "next-learn");
      return fs.existsSync(dir) ? collectRepoFiles(dir, "basics/typescript-final", 100) : null;
    },
  },
  {
    name: "litterthanlit/litt.md/Button",
    repoKey: "litterthanlit/litt.md",
    commitSha: "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b",
    packageRoot: "gallery",
    modulePath: "gallery/src/components/button.tsx",
    exportName: "Button",
    loadFiles: () => {
      const dir = path.join(SCRATCH_ROOT, "litt-md");
      return fs.existsSync(dir) ? collectRepoFiles(dir, "", 2000) : null;
    },
  },
];

const results: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  basePr188Commit: "8f699890820d44b0f5736c9c68dd559dad027bf2",
  evidenceClassification: {
    staticAnalysis: "Verified by new TypeScript Compiler API + CSS/Provider analyzer in lib/components/analyzer/*",
    workingRenderedPreview: "Unchanged PR #188 preview renderer (data-* works; class .dark and CSS Modules remain failing for M3)",
    scopedPatch: "Untouched in this pass (lib/components/live-component-controls.ts unchanged)",
    independentlyVerifiedOutput: "Untouched in this pass (this-use restriction in lib/components/verification-intent.ts preserved)",
  },
  repositories: {} as Record<string, unknown>,
};

for (const c of cases) {
  const files = c.loadFiles();
  if (!files) {
    (results.repositories as Record<string, unknown>)[c.name] = { skipped: true, reason: "Local checkout not present" };
    continue;
  }
  const common = {
    repoKey: c.repoKey,
    commitSha: c.commitSha,
    packageRoot: c.packageRoot,
    files,
    modulePath: c.modulePath,
    exportName: c.exportName,
  };
  (results.repositories as Record<string, unknown>)[c.name] = {
    repoKey: c.repoKey,
    commitSha: c.commitSha,
    modulePath: c.modulePath,
    exportName: c.exportName,
    beforeUntouchedPr188: summarizeBefore(common),
    afterNewStaticAnalyzer: summarizeAfter(common),
  };
}

const outPath = process.argv[2];
const json = JSON.stringify(results, null, 2);
if (outPath) {
  fs.writeFileSync(outPath, json, "utf8");
  console.log("Wrote before/after discovery JSON to", outPath);
} else {
  console.log(json);
}
