import ts from "typescript";
import type {
  BindingInventory,
  ContextDimension,
  RepoFileEntry,
} from "../live-component-types";
import {
  canonicalizeContextRecord,
  computeStableInventoryHash,
} from "./inventory-integrator";
import { analyzeComponentStatic } from "./ts-component-analyzer";
import type {
  AnnotatedComponentBinding,
  ContextApplyInstruction,
  ContextMechanism,
  DiscoveredContextDescriptor,
  SelectedUsageTarget,
  StaticComponentAnalysis,
} from "./types";
import { sanitizeRepoRelPath } from "./virtual-repo-fs";

/**
 * Extended ContextDimension preserving exact application mechanism so callers
 * NEVER blindly translate `.dark`, `.style-*`, `dir`, or React Providers into `data-*` attributes.
 */
export type RichContextDimension = ContextDimension & {
  mechanism: ContextMechanism;
  apply: ContextApplyInstruction;
  runtimeEffectVerified: false;
  supportedByCurrentPreviewRenderer: boolean;
  note?: string;
};

export type AnalyzedBindingInventory = Omit<
  BindingInventory,
  "bindings" | "contextDimensions"
> & {
  bindings: AnnotatedComponentBinding[];
  contextDimensions: RichContextDimension[];
  analysis: StaticComponentAnalysis;
};

function toRichContextDimension(ctx: DiscoveredContextDescriptor): RichContextDimension {
  const firstEv = ctx.evidence[0];
  const sourceEvidence = firstEv
    ? `${firstEv.filePath}:${firstEv.line}${firstEv.snippet ? ` (${firstEv.snippet})` : ""}`
    : "unknown";
  return {
    key: ctx.key,
    label: ctx.label,
    ...(ctx.apply.mechanism === "data-attribute" || ctx.apply.mechanism === "attribute"
      ? { attributeName: ctx.apply.attributeName }
      : {}),
    options: ctx.options,
    sourceEvidence,
    mechanism: ctx.mechanism,
    apply: ctx.apply,
    runtimeEffectVerified: ctx.runtimeEffectVerified,
    supportedByCurrentPreviewRenderer: ctx.supportedByCurrentPreviewRenderer,
    ...(ctx.note ? { note: ctx.note } : {}),
  };
}

/**
 * Statically finds the module path exporting `exportName` inside the virtual file set
 * using TypeScript's parser (canonicalized path order, zero code execution).
 */
export function findModuleExportingComponent(
  files: readonly RepoFileEntry[],
  exportName: string,
): string | null {
  const sorted = files
    .map((f) => ({ rel: sanitizeRepoRelPath(f.path), content: f.content }))
    .filter((f): f is { rel: string; content: string } => Boolean(f.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  for (const { rel, content } of sorted) {
    if (!/\.(?:ts|tsx|js|jsx)$/.test(rel)) continue;
    const sf = ts.createSourceFile(
      rel,
      content,
      ts.ScriptTarget.Latest,
      false,
      rel.endsWith(".tsx") || rel.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    for (const stmt of sf.statements) {
      if (
        (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
        stmt.name?.text === exportName &&
        stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        return rel;
      }
      if (
        ts.isVariableStatement(stmt) &&
        stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === exportName) {
            return rel;
          }
        }
      }
      if (
        ts.isExportDeclaration(stmt) &&
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause)
      ) {
        for (const el of stmt.exportClause.elements) {
          if (el.name.text === exportName) return rel;
        }
      }
    }
  }
  return null;
}

/**
 * Explicit test adapter for isolated discovery tests.
 *
 * IMPORTANT:
 * - Produces a `generated:` synthetic example unless a real `selectedUsage` is supplied.
 * - A synthetic `generated:` example NEVER emits a `this-use` scope pointing at a
 *   declaration or type file (`scopes: []`).
 * - Do NOT copy synthetic test-adapter inventories into saved decisions; use
 *   `mergeStaticAnalysisIntoTrackedInventory` in `inventory-integrator.ts` instead.
 */
export function analyzeComponentInventory(input: {
  repoKey: string;
  commitSha: string;
  packageRoot?: string;
  files: readonly RepoFileEntry[];
  modulePath: string;
  exportName: string;
  context?: Record<string, string>;
  selectedUsage?: SelectedUsageTarget;
}): AnalyzedBindingInventory {
  const analysis = analyzeComponentStatic({
    repoKey: input.repoKey,
    commitSha: input.commitSha,
    packageRoot: input.packageRoot ?? "",
    files: input.files,
    modulePath: input.modulePath,
    exportName: input.exportName,
    selectedUsage: input.selectedUsage,
  });

  const hasTrackedUsage = Boolean(
    input.selectedUsage &&
      !input.selectedUsage.exampleId.startsWith("generated:") &&
      sanitizeRepoRelPath(input.selectedUsage.filePath),
  );
  const trackedUsagePath = hasTrackedUsage
    ? sanitizeRepoRelPath(input.selectedUsage!.filePath)!
    : undefined;

  const bindings: AnnotatedComponentBinding[] = analysis.props.map((p) => {
    const fallbackVal =
      p.defaultValue !== undefined
        ? p.defaultValue
        : p.widget === "toggle"
          ? false
          : p.widget === "number"
            ? p.min ?? 0
            : "";

    return {
      id: p.id,
      label: p.label,
      category: p.category,
      status: p.status,
      widget: p.widget,
      nativeUnit: p.nativeUnit,
      ...(p.min !== undefined ? { min: p.min } : {}),
      ...(p.max !== undefined ? { max: p.max } : {}),
      ...(p.step !== undefined ? { step: p.step } : {}),
      ...(p.options ? { options: p.options } : {}),
      defaultValue: fallbackVal,
      effectiveValue: fallbackVal,
      hasExplicitDefault: p.hasExplicitDefault,
      propName: p.name,
      stateGuards: [],
      sourceFile: p.evidence.filePath,
      sourceLine: p.evidence.line,
      // A generated example NEVER authorizes a `this-use` patch or targets a declaration file!
      scopes:
        hasTrackedUsage && trackedUsagePath && p.capabilities.patchable
          ? [
              {
                scope: "this-use",
                label: "Only this instance",
                targetFile: trackedUsagePath,
                targetSymbol: input.exportName,
                affectedConsumers: [
                  {
                    component: `${input.exportName} (selected instance)`,
                    filePath: trackedUsagePath,
                    role: "target",
                    reason: "Matched tracked usage call site (`this-use`).",
                  },
                ],
                note: p.capabilities.reasons.verify,
              },
            ]
          : [],
      capabilities: p.capabilities,
    };
  });

  const contextDimensions = analysis.contexts.map(toRichContextDimension);
  const componentId = `${input.repoKey}:${analysis.packageRoot}:${analysis.modulePath}#${input.exportName}`;
  const exampleId = hasTrackedUsage
    ? input.selectedUsage!.exampleId
    : `generated:${componentId}`;
  const context = canonicalizeContextRecord(input.context);

  const unsupportedLimits: string[] = [];
  for (const diag of analysis.diagnostics) {
    if (diag.severity === "error" || diag.severity === "warning") {
      unsupportedLimits.push(`${diag.code}: ${diag.message}`);
    }
  }
  unsupportedLimits.sort();

  const inventoryBody = {
    adapterVersion: analysis.analyzerVersion,
    componentId,
    exampleId,
    commitSha: input.commitSha,
    context,
    contextDimensions,
    state: "default",
    bindings,
    sourceTargets: [
      {
        targetId: `${analysis.modulePath}#${input.exportName}`,
        kind: "component-impl" as const,
        filePath: analysis.resolvedModulePath ?? analysis.modulePath,
        symbol: input.exportName,
        affectedConsumers: [],
      },
    ],
    unsupportedLimits,
  };

  return {
    inventoryHash: computeStableInventoryHash(inventoryBody),
    ...inventoryBody,
    analysis,
  };
}

/**
 * Drop-in test helper matching the `inventory(files, name)` signature in
 * `checks/component-portability.test.ts` so the four discovery checks can run
 * explicitly against the new analyzer path while keeping the untouched baseline separate.
 */
export function buildPortabilityInventoryWithNewAnalyzer(
  files: readonly RepoFileEntry[],
  exportName: string,
  opts?: { repoKey?: string; commitSha?: string; packageRoot?: string; modulePath?: string },
): AnalyzedBindingInventory {
  const modulePath = opts?.modulePath ?? findModuleExportingComponent(files, exportName);
  if (!modulePath) {
    throw new Error(`EXPORT_NOT_FOUND: No module exporting "${exportName}" found in virtual files.`);
  }
  return analyzeComponentInventory({
    repoKey: opts?.repoKey ?? "sample/inbox",
    commitSha: opts?.commitSha ?? "c".repeat(40),
    packageRoot: opts?.packageRoot ?? "",
    files,
    modulePath,
    exportName,
  });
}
