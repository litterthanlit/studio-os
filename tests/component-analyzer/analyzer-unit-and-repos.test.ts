import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import type { RepoFileEntry } from "../../lib/components/live-component-types";
import {
  analyzeComponentInventory,
  analyzeComponentStatic,
  buildPortabilityInventoryWithNewAnalyzer,
  guardAiSuggestedControls,
} from "../../lib/components/analyzer";

const pkg: RepoFileEntry = {
  path: "package.json",
  content: JSON.stringify({
    dependencies: {
      react: "19.2.3",
      "react-dom": "19.2.3",
      "class-variance-authority": "0.7.1",
    },
  }),
};

function collectRepoFiles(
  rootDir: string,
  subDir = "",
  maxFiles = 2000,
): RepoFileEntry[] {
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

// =============================================================================
// REQUIRED NEGATIVE & ANTI-SPECIAL-CASE TESTS
// =============================================================================

test("Negative 1: Two exports in one module never leak sibling props", () => {
  const files: RepoFileEntry[] = [
    pkg,
    {
      path: "src/pair.tsx",
      content: `
        import * as React from "react";
        interface InternalShared { secretToken?: string; }
        export interface AlphaCardProps {
          elevation?: "flat" | "raised";
          padded?: boolean;
        }
        export interface BetaPillProps {
          pillTone?: "mint" | "amber" | "slate";
          dismissible?: boolean;
        }
        export function AlphaCard({ elevation = "flat", padded = true }: AlphaCardProps) {
          return <div data-elevation={elevation} data-padded={padded} />;
        }
        export function BetaPill({ pillTone = "mint", dismissible = false }: BetaPillProps) {
          return <span data-tone={pillTone} data-dismissible={dismissible} />;
        }
      `,
    },
  ];

  const alpha = analyzeComponentInventory({
    repoKey: "acme/ui",
    commitSha: "a".repeat(40),
    files,
    modulePath: "src/pair.tsx",
    exportName: "AlphaCard",
  });
  const alphaIds = alpha.bindings.map((b) => b.id).sort();
  assert.deepEqual(alphaIds, ["prop:elevation", "prop:padded"]);
  assert.deepEqual(
    alpha.bindings.find((b) => b.id === "prop:elevation")?.options,
    ["flat", "raised"],
  );
  assert.equal(alpha.bindings.find((b) => b.id === "prop:padded")?.widget, "toggle");
  assert.equal(alpha.bindings.find((b) => b.id === "prop:pillTone"), undefined);
  assert.equal(alpha.bindings.find((b) => b.id === "prop:dismissible"), undefined);
  assert.equal(alpha.bindings.find((b) => b.id === "prop:secretToken"), undefined);

  const beta = analyzeComponentInventory({
    repoKey: "acme/ui",
    commitSha: "a".repeat(40),
    files,
    modulePath: "src/pair.tsx",
    exportName: "BetaPill",
  });
  const betaIds = beta.bindings.map((b) => b.id).sort();
  assert.deepEqual(betaIds, ["prop:dismissible", "prop:pillTone"]);
  assert.deepEqual(
    beta.bindings.find((b) => b.id === "prop:pillTone")?.options,
    ["mint", "amber", "slate"],
  );
  assert.equal(beta.bindings.find((b) => b.id === "prop:elevation"), undefined);
});

test("Negative 2: Unresolved imported types fail explicitly and report missing files for the worker", () => {
  const files: RepoFileEntry[] = [
    pkg,
    {
      path: "src/banner.tsx",
      content: `
        import * as React from "react";
        import type { RemoteBannerProps } from "./missing-banner-types";
        export function Banner(props: RemoteBannerProps) {
          return <aside>{props.title}</aside>;
        }
      `,
    },
  ];

  const analysis = analyzeComponentStatic({
    repoKey: "acme/ui",
    commitSha: "b".repeat(40),
    files,
    modulePath: "src/banner.tsx",
    exportName: "Banner",
  });

  assert.ok(
    analysis.missingFiles.some(
      (m) =>
        m.specifier === "./missing-banner-types" &&
        m.fromFile === "src/banner.tsx" &&
        m.candidatePaths.includes("src/missing-banner-types.ts"),
    ),
    "Must report exact missing candidate files the worker needs to supply",
  );
  assert.ok(
    analysis.diagnostics.some((d) => d.code === "UNRESOLVED_IMPORTED_TYPE"),
    "Must emit explicit UNRESOLVED_IMPORTED_TYPE diagnostic",
  );
  assert.equal(analysis.props.filter((p) => p.status === "editable").length, 0);
  assert.equal(analysis.capabilities.previewable, false);
  assert.equal(analysis.capabilities.patchable, false);
  assert.equal(analysis.capabilities.independentlyVerifiable, false);

  // Also test partial unresolved prop type inside an otherwise defined interface
  const partialFiles: RepoFileEntry[] = [
    pkg,
    {
      path: "src/partial-banner.tsx",
      content: `
        import * as React from "react";
        import type { SeverityScale } from "./missing-severity";
        export interface PartialBannerProps {
          compact?: boolean;
          severity?: SeverityScale;
        }
        export function PartialBanner({ compact = false, severity }: PartialBannerProps) {
          return <div data-compact={compact} data-sev={severity} />;
        }
      `,
    },
  ];
  const partial = analyzeComponentStatic({
    repoKey: "acme/ui",
    commitSha: "b".repeat(40),
    files: partialFiles,
    modulePath: "src/partial-banner.tsx",
    exportName: "PartialBanner",
  });
  const compactProp = partial.props.find((p) => p.name === "compact");
  const severityProp = partial.props.find((p) => p.name === "severity");
  assert.equal(compactProp?.status, "editable");
  assert.equal(severityProp?.status, "unresolved");
  assert.match(severityProp?.reason ?? "", /UNRESOLVED_IMPORTED_TYPE/);
});

test("Negative 3: Unrelated component proves no fixture-name special-casing", () => {
  const files: RepoFileEntry[] = [
    pkg,
    {
      path: "src/workspace-context.tsx",
      content: `
        import * as React from "react";
        const WorkspaceCtx = React.createContext({ region: "eu" });
        export function WorkspaceProvider({ children }: { children?: React.ReactNode }) {
          return <>{children}</>;
        }
        export function useWorkspace() {
          return React.useContext(WorkspaceCtx);
        }
      `,
    },
    {
      path: "src/ledger.css",
      content: `
        :root { --surface: #ffffff; }
        .theme-ocean { --surface: #0b2545; }
        .theme-forest { --surface: #0b3b2e; }
        [dir="rtl"] .pill { text-align: right; }
        [data-contrast="high"] { --surface: #000000; }
      `,
    },
    {
      path: "src/payment-pill.tsx",
      content: `
        import * as React from "react";
        import { cva, type VariantProps } from "class-variance-authority";
        import { useWorkspace } from "./workspace-context";

        const statusRecipe = cva("inline-flex rounded", {
          variants: {
            settlement: {
              settled: "bg-emerald-600",
              pending: "bg-amber-500",
              reversed: "bg-rose-600",
            },
            elevated: {
              true: "shadow-md",
              false: "shadow-none",
            },
          },
          defaultVariants: {
            settlement: "pending",
            elevated: false,
          },
        });

        type DensityLevel = 1 | 2;
        export type PaymentStatusPillProps = VariantProps<typeof statusRecipe> & {
          density?: DensityLevel;
          referenceCode?: string;
        };

        export function PaymentStatusPill({
          settlement = "pending",
          elevated = false,
          density = 1,
          referenceCode,
        }: PaymentStatusPillProps) {
          useWorkspace();
          return <span className={statusRecipe({ settlement, elevated })} data-density={density}>{referenceCode}</span>;
        }
      `,
    },
  ];

  const inv = buildPortabilityInventoryWithNewAnalyzer(files, "PaymentStatusPill");
  const ids = inv.bindings.map((b) => b.id).sort();
  assert.deepEqual(ids, [
    "prop:density",
    "prop:elevated",
    "prop:referenceCode",
    "prop:settlement",
  ]);
  assert.deepEqual(
    inv.bindings.find((b) => b.id === "prop:settlement")?.options,
    ["settled", "pending", "reversed"],
  );
  assert.equal(inv.bindings.find((b) => b.id === "prop:settlement")?.defaultValue, "pending");
  assert.equal(inv.bindings.find((b) => b.id === "prop:elevated")?.widget, "toggle");
  assert.deepEqual(
    inv.bindings.find((b) => b.id === "prop:density")?.options,
    ["1", "2"],
  );

  // Verify all 4 context mechanisms are discovered accurately and NEVER collapsed into data-*
  const classCtx = inv.contextDimensions.find((c) => c.mechanism === "class");
  const dataCtx = inv.contextDimensions.find((c) => c.mechanism === "data-attribute");
  const dirCtx = inv.contextDimensions.find((c) => c.mechanism === "attribute");
  const provCtx = inv.contextDimensions.find((c) => c.mechanism === "provider");

  assert.ok(classCtx, "Expected .theme-ocean/.theme-forest class context");
  assert.deepEqual(classCtx.options, ["default", "forest", "ocean"]);
  assert.equal(classCtx.attributeName, undefined);
  assert.equal(classCtx.apply.mechanism, "class");

  assert.ok(dataCtx && dataCtx.apply.mechanism === "data-attribute");
  assert.equal(dataCtx.apply.attributeName, "data-contrast");
  assert.deepEqual(dataCtx.options, ["default", "high"]);

  assert.ok(dirCtx && dirCtx.apply.mechanism === "attribute");
  assert.equal(dirCtx.apply.attributeName, "dir");
  assert.deepEqual(dirCtx.options, ["ltr", "rtl"]);

  assert.ok(provCtx && provCtx.apply.mechanism === "provider");
  assert.equal(provCtx.apply.providerName, "WorkspaceProvider");
  assert.equal(provCtx.runtimeEffectVerified, false);
});

test("Security & Confinement: Virtual repo FS rejects path traversal outside repo", () => {
  const analysis = analyzeComponentStatic({
    repoKey: "acme/sec",
    commitSha: "d".repeat(40),
    files: [
      { path: "../../etc/passwd", content: "root:x:0:0" },
      { path: "src/ok.tsx", content: 'export function Ok({ label }: { label?: string }) { return <span>{label}</span>; }' },
    ],
    modulePath: "src/ok.tsx",
    exportName: "Ok",
  });
  assert.ok(analysis.diagnostics.some((d) => d.code === "PATH_OUTSIDE_REPO"));
  assert.equal(analysis.props.find((p) => p.name === "label")?.status, "editable");
});

test("AI Control Guard: rejects hallucinated CVA keys, unresolved props, and unwired controls", () => {
  const files: RepoFileEntry[] = [
    pkg,
    {
      path: "src/chip.tsx",
      content: `
        import * as React from "react";
        import { cva, type VariantProps } from "class-variance-authority";
        const chipStyles = cva("px-2", {
          variants: { tone: { calm: "bg-sky-200", loud: "bg-rose-300" } },
          defaultVariants: { tone: "calm" },
        });
        export function Chip({ tone = "calm", className }: React.ComponentProps<"span"> & VariantProps<typeof chipStyles>) {
          return <span className={chipStyles({ tone, className })} />;
        }
      `,
    },
  ];
  const inv = buildPortabilityInventoryWithNewAnalyzer(files, "Chip");
  const guarded = guardAiSuggestedControls(inv.bindings, [
    { bindingId: "prop:tone", label: "Tone" },
    { bindingId: "prop:variants", label: "Hallucinated CVA variants" },
    { bindingId: "prop:defaultVariants", label: "Hallucinated CVA defaultVariants" },
    { bindingId: "prop:className", label: "ClassName (requires-code)" },
    { bindingId: "state:interaction", label: "Unwired preview state" },
  ]);

  assert.deepEqual(
    guarded.accepted.map((a) => a.bindingId),
    ["prop:tone"],
  );
  assert.deepEqual(
    guarded.rejected.map((r) => r.bindingId).sort(),
    ["prop:className", "prop:defaultVariants", "prop:variants", "state:interaction"],
  );
});

// =============================================================================
// REAL LOCAL REPOSITORY CHECKS (shadcn/ui, emilkowalski/sonner, next-learn, litt.md)
// =============================================================================

const SCRATCH_ROOT =
  process.env.STUDIO_AUDIT_SCRATCH_DIR ?? path.resolve(process.cwd(), "..");

const SHADCN_DIR = path.join(SCRATCH_ROOT, "shadcn-ui");
const SONNER_DIR = path.join(SCRATCH_ROOT, "audit-185-188", "sonner");
const NEXT_LEARN_DIR = path.join(SCRATCH_ROOT, "audit-185-188", "next-learn");
const LITT_DIR = path.join(SCRATCH_ROOT, "litt-md");

test("Real repo [shadcn/ui @ b19754f]: Badge exposes real variant options, zero CVA metadata props, and .dark + .style-* class contexts", { skip: !fs.existsSync(SHADCN_DIR) }, () => {
  const files: RepoFileEntry[] = [
    ...collectRepoFiles(SHADCN_DIR, "apps/v4/registry/new-york-v4/ui", 60),
    ...collectRepoFiles(SHADCN_DIR, "apps/v4/lib", 10),
  ];
  for (const p of ["apps/v4/app/globals.css", "apps/v4/package.json", "apps/v4/tsconfig.json"]) {
    const abs = path.join(SHADCN_DIR, p);
    if (fs.existsSync(abs)) files.push({ path: p, content: fs.readFileSync(abs, "utf8") });
  }

  const inv = analyzeComponentInventory({
    repoKey: "shadcn-ui/ui",
    commitSha: "b19754fa65a9b47d361d1c4c3d4167505fdaf41c",
    packageRoot: "apps/v4",
    files,
    modulePath: "apps/v4/registry/new-york-v4/ui/badge.tsx",
    exportName: "Badge",
  });

  // Zero CVA metadata props
  const bogus = [
    "prop:variants",
    "prop:default",
    "prop:secondary",
    "prop:destructive",
    "prop:outline",
    "prop:ghost",
    "prop:link",
    "prop:defaultVariants",
  ];
  assert.deepEqual(
    inv.bindings.map((b) => b.id).filter((id) => bogus.includes(id)),
    [],
  );

  // Real Badge variant options & default
  const variant = inv.bindings.find((b) => b.id === "prop:variant");
  assert.ok(variant, "Missing Badge prop:variant");
  assert.equal(variant.widget, "select");
  assert.deepEqual([...(variant.options ?? [])].sort(), [
    "default",
    "destructive",
    "ghost",
    "link",
    "outline",
    "secondary",
  ]);
  assert.equal(variant.defaultValue, "default");

  // Real asChild boolean toggle (no longer untyped string)
  const asChild = inv.bindings.find((b) => b.id === "prop:asChild");
  assert.ok(asChild, "Missing Badge prop:asChild");
  assert.equal(asChild.widget, "toggle");
  assert.equal(asChild.defaultValue, false);

  // Class-based `.dark` AND `.style-*` contexts discovered with mechanism="class"
  const darkCtx = inv.contextDimensions.find(
    (c) => c.mechanism === "class" && c.options.includes("dark"),
  );
  assert.ok(darkCtx, "Missing shadcn .dark class context");
  assert.equal(darkCtx.attributeName, undefined);
  assert.equal(darkCtx.supportedByCurrentPreviewRenderer, true);
  assert.equal(darkCtx.runtimeEffectVerified, false);

  const styleCtx = inv.contextDimensions.find(
    (c) => c.mechanism === "class" && c.key === "style",
  );
  assert.ok(styleCtx, "Missing shadcn .style-* class context family");
  assert.ok(styleCtx.options.includes("vega") && styleCtx.options.includes("nova"));
});

test("Real repo [emilkowalski/sonner @ 5469621]: Toaster resolves forwardRef + imported ToasterProps unions, data/dir contexts, and stylesheet import", { skip: !fs.existsSync(SONNER_DIR) }, () => {
  const files = collectRepoFiles(SONNER_DIR, "", 200);
  const inv = analyzeComponentInventory({
    repoKey: "emilkowalski/sonner",
    commitSha: "54696217303eb4ba3b14ff6abd9aa7d69e3a38ec",
    packageRoot: "",
    files,
    modulePath: "src/index.tsx",
    exportName: "Toaster",
  });

  assert.equal(inv.analysis.exportKind, "forwardRef");
  const themeProp = inv.bindings.find((b) => b.id === "prop:theme");
  const posProp = inv.bindings.find((b) => b.id === "prop:position");
  const dirProp = inv.bindings.find((b) => b.id === "prop:dir");
  const richColorsProp = inv.bindings.find((b) => b.id === "prop:richColors");

  assert.ok(themeProp, "Missing Toaster prop:theme from imported ./types.ts");
  assert.deepEqual([...(themeProp.options ?? [])].sort(), ["dark", "light", "system"]);
  assert.ok(posProp, "Missing Toaster prop:position");
  assert.ok(posProp.options?.includes("bottom-right") && posProp.options?.includes("top-center"));
  assert.ok(dirProp, "Missing Toaster prop:dir");
  assert.deepEqual([...(dirProp.options ?? [])].sort(), ["auto", "ltr", "rtl"]);
  assert.equal(richColorsProp?.widget, "toggle");

  // Discovers data-sonner-theme AND dir attribute context AND stylesheet import
  assert.ok(inv.contextDimensions.some((c) => c.mechanism === "data-attribute" && c.key === "sonner-theme"));
  assert.ok(inv.contextDimensions.some((c) => c.mechanism === "attribute" && c.key === "direction"));
  assert.ok(inv.analysis.styleImports.some((s) => s.specifier === "./styles.css"));
});

test("Real repo [vercel/next-learn]: Tailwind Button has zero hallucinated props and CSS Module layout flags preview limitation", { skip: !fs.existsSync(NEXT_LEARN_DIR) }, () => {
  const dashFiles = collectRepoFiles(NEXT_LEARN_DIR, "dashboard/final-example", 150);
  const btnInv = analyzeComponentInventory({
    repoKey: "vercel/next-learn",
    commitSha: "HEAD",
    packageRoot: "dashboard/final-example",
    files: dashFiles,
    modulePath: "dashboard/final-example/app/ui/button.tsx",
    exportName: "Button",
  });
  assert.deepEqual(
    btnInv.bindings.map((b) => b.id).sort(),
    ["prop:className", "slot:children"],
  );
  assert.equal(btnInv.bindings.filter((b) => b.status === "editable").length, 0);

  const basicsFiles = collectRepoFiles(NEXT_LEARN_DIR, "basics/typescript-final", 100);
  const layoutAnalysis = analyzeComponentStatic({
    repoKey: "vercel/next-learn",
    commitSha: "HEAD",
    packageRoot: "basics/typescript-final",
    files: basicsFiles,
    modulePath: "basics/typescript-final/components/layout.tsx",
    exportName: "Layout",
  });
  assert.ok(
    layoutAnalysis.styleImports.some((s) => s.kind === "css-module" && s.specifier === "./layout.module.css"),
    "Must detect CSS Module import",
  );
  assert.ok(layoutAnalysis.styleImports.find((s) => s.kind === "css-module")?.supportedByCurrentPreviewRenderer);
  assert.equal(layoutAnalysis.diagnostics.some((d) => d.code === "CSS_MODULE_PREVIEW_UNSUPPORTED"), false);
  assert.equal(layoutAnalysis.capabilities.previewable, true);
  assert.equal(layoutAnalysis.capabilities.independentlyVerifiable, false);
});

test("Real repo [litterthanlit/litt.md @ f38ac18]: Button resolves variant/size unions without leaking ButtonBodyProps and detects data-* + MaterialProvider", { skip: !fs.existsSync(LITT_DIR) }, () => {
  const files = collectRepoFiles(LITT_DIR, "", 2000);
  const inv = analyzeComponentInventory({
    repoKey: "litterthanlit/litt.md",
    commitSha: "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b",
    packageRoot: "gallery",
    files,
    modulePath: "gallery/src/components/button.tsx",
    exportName: "Button",
  });

  // Real ButtonVariant and ButtonSize unions resolved!
  const variant = inv.bindings.find((b) => b.id === "prop:variant");
  const size = inv.bindings.find((b) => b.id === "prop:size");
  assert.ok(variant && size);
  assert.deepEqual([...(variant.options ?? [])].sort(), ["danger", "ghost", "primary", "secondary"]);
  assert.deepEqual([...(size.options ?? [])].sort(), ["lg", "md", "sm"]);

  // Internal ButtonBodyProps must NOT leak into public Button inspector!
  for (const leaked of ["prop:shapeClass", "prop:blockClass", "prop:sizeClass", "prop:rootProps", "prop:fun"]) {
    assert.equal(inv.bindings.find((b) => b.id === leaked), undefined, `Internal prop ${leaked} leaked!`);
  }

  // Discovers [data-material] & [data-theme] data-attribute contexts AND MaterialProvider React Context evidence
  assert.ok(inv.contextDimensions.some((c) => c.mechanism === "data-attribute" && c.key === "material"));
  assert.ok(inv.contextDimensions.some((c) => c.mechanism === "data-attribute" && c.key === "theme"));
  assert.ok(
    inv.contextDimensions.some(
      (c) =>
        c.mechanism === "provider" &&
        c.apply.mechanism === "provider" &&
        c.apply.providerName === "MaterialProvider",
    ),
    "Expected MaterialProvider React Context evidence from useMaterial()",
  );
});
