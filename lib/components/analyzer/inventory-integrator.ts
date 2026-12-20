import type {
  BindingInventory,
  ContextDimension,
  ScopeImpact,
} from "../live-component-types";
import { posixNormalize } from "./posix-path";
import type {
  AnnotatedComponentBinding,
  ContextApplyInstruction,
  ContextMechanism,
  SelectedUsageTarget,
} from "./types";
import type { InventoryAnalysis } from "./validated-analysis";

/**
 * Pure browser/Convex-safe deterministic 64-bit hex hash matching
 * `hashStableJson` in `lib/components/live-component-adapter.ts`
 * WITHOUT importing `live-component-adapter.ts`, `typescript`, or `node:*`.
 */
export function computeStableInventoryHash(value: unknown): string {
  const json = JSON.stringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < json.length; i += 1) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export function canonicalizeContextRecord(
  context: Record<string, string> | undefined,
): Record<string, string> {
  if (!context) return {};
  const out: Record<string, string> = {};
  for (const key of Object.keys(context).sort()) {
    out[key] = context[key];
  }
  return out;
}

function normalizeRel(p: string): string {
  const cleaned = p.replace(/\\/g, "/").replace(/^\/+/, "");
  const norm = posixNormalize(cleaned);
  return norm === "." ? "" : norm;
}

/**
 * Extended ContextDimension preserving exact application mechanism so downstream
 * browser/Convex/drawer code NEVER translates `.dark`, `.style-*`, `dir`, or
 * React Providers into `data-*` attributes.
 */
export type IntegratedContextDimension = ContextDimension & {
  mechanism?: ContextMechanism;
  apply?: ContextApplyInstruction;
  runtimeEffectVerified?: false;
  supportedByCurrentPreviewRenderer?: boolean;
  note?: string;
};

export type IntegratedBindingInventory = Omit<
  BindingInventory,
  "bindings" | "contextDimensions"
> & {
  bindings: AnnotatedComponentBinding[];
  contextDimensions: IntegratedContextDimension[];
  /** Hash of the tracked inventory before applying static compiler metadata. */
  baseInventoryHash: string;
  /** Static analyzer version that enriched this tracked inventory. */
  staticAnalyzerVersion: string;
};

export type IntegrationErrorCode =
  | "SYNTHETIC_INVENTORY_REJECTED"
  | "STALE_INVENTORY_HASH"
  | "ALREADY_INTEGRATED"
  | "IDENTITY_MISMATCH"
  | "USAGE_MISMATCH"
  | "DECLARATION_AS_USAGE_REJECTED";

export type MergeInventoryResult =
  | {
      ok: true;
      inventory: IntegratedBindingInventory;
      removedSpuriousPropIds: string[];
      enrichedPropIds: string[];
      addedPropIds: string[];
      preservedCssBindingIds: string[];
    }
  | {
      ok: false;
      code: IntegrationErrorCode;
      error: string;
    };

function parseComponentId(componentId: string): {
  repoKey: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
} | null {
  const hashIdx = componentId.lastIndexOf("#");
  if (hashIdx <= 0) return null;
  const exportName = componentId.slice(hashIdx + 1);
  const left = componentId.slice(0, hashIdx);
  const firstColon = left.indexOf(":");
  if (firstColon <= 0) return null;
  const secondColon = left.indexOf(":", firstColon + 1);
  if (secondColon < 0) return null;
  return {
    repoKey: left.slice(0, firstColon),
    packageRoot: normalizeRel(left.slice(firstColon + 1, secondColon)),
    modulePath: normalizeRel(left.slice(secondColon + 1)),
    exportName,
  };
}

export function toIntegratedContextDimension(
  ctx: InventoryAnalysis["contexts"][number],
): IntegratedContextDimension {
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
 * Browser & Convex-safe integration helper.
 *
 * Consumes:
 * 1. A real tracked Studio `BindingInventory` (never a synthetic `generated:` test adapter output),
 * 2. Plain serializable `StaticComponentAnalysis` JSON emitted by the trusted TypeScript toolchain,
 * 3. The selected tracked usage (`SelectedUsageTarget`),
 * 4. The saved base and merged hashes when resuming an existing enriched decision.
 *
 * Guarantees:
 * - Zero `typescript` or `node:*` imports (safe in browser, Edge, and Convex).
 * - Preserves `exampleId`, `sourceTargets`, canonicalized `context`, `state`,
 *   effective values, ALL `css:*` bindings, and authorized tracked `scopes`.
 * - Removes spurious regex-hallucinated prop/slot IDs absent from static analysis.
 * - Attaches real typed options, widgets, defaults, and operation capabilities.
 * - Rejects synthetic inventories, mismatched repo/rev/package/module/export,
 *   declaration-file usage targets, and stale saves.
 * - Recomputes `inventoryHash` once deterministically.
 */
export function mergeStaticAnalysisIntoTrackedInventory(input: {
  trackedInventory: BindingInventory;
  analysis: InventoryAnalysis;
  selectedUsage: SelectedUsageTarget;
  /** Before enrichment, compare to the saved inventory's baseInventoryHash. */
  expectedInventoryHash?: string;
  /** After enrichment, compare to the saved decision's inventoryHash. */
  expectedMergedInventoryHash?: string;
}): MergeInventoryResult {
  const { trackedInventory, analysis, selectedUsage, expectedInventoryHash } = input;

  // 1. Block synthetic test-adapter inventories from entering saved decisions
  if (trackedInventory.exampleId.startsWith("generated:")) {
    return {
      ok: false,
      code: "SYNTHETIC_INVENTORY_REJECTED",
      error: `Cannot integrate or save synthetic inventory "${trackedInventory.exampleId}". A real tracked example is required.`,
    };
  }

  // Rebuild from the adapter on resume. Reusing the enriched inventory would
  // append the analyzer version a second time and change the revision.
  if ("baseInventoryHash" in trackedInventory || "staticAnalyzerVersion" in trackedInventory) {
    return {
      ok: false,
      code: "ALREADY_INTEGRATED",
      error: "Rebuild the tracked inventory from the pinned source before enriching it.",
    };
  }

  // 2. Block stale saves when caller expects a specific prior inventoryHash
  if (
    expectedInventoryHash !== undefined &&
    expectedInventoryHash !== trackedInventory.inventoryHash
  ) {
    return {
      ok: false,
      code: "STALE_INVENTORY_HASH",
      error: `Stale inventory revision: expected "${expectedInventoryHash}", got "${trackedInventory.inventoryHash}".`,
    };
  }

  // 3. Verify exact repository, revision, packageRoot, modulePath, and exportName identity
  const parsed = parseComponentId(trackedInventory.componentId);
  if (!parsed) {
    return {
      ok: false,
      code: "IDENTITY_MISMATCH",
      error: `Tracked inventory has malformed componentId "${trackedInventory.componentId}".`,
    };
  }

  const analysisPkg = normalizeRel(analysis.packageRoot);
  const analysisMod = normalizeRel(analysis.modulePath);
  if (
    parsed.repoKey !== analysis.repoKey ||
    trackedInventory.commitSha !== analysis.commitSha ||
    parsed.packageRoot !== analysisPkg ||
    parsed.modulePath !== analysisMod ||
    parsed.exportName !== analysis.exportName
  ) {
    return {
      ok: false,
      code: "IDENTITY_MISMATCH",
      error:
        `Analyzer identity (${analysis.repoKey}@${analysis.commitSha}:${analysisPkg}:${analysisMod}#${analysis.exportName}) ` +
        `does not match tracked inventory (${parsed.repoKey}@${trackedInventory.commitSha}:${parsed.packageRoot}:${parsed.modulePath}#${parsed.exportName}).`,
    };
  }

  // 4. Verify selectedUsage matches tracked example and is NOT a declaration/type-only file
  if (
    selectedUsage.exampleId.startsWith("generated:") ||
    selectedUsage.exampleId !== trackedInventory.exampleId
  ) {
    return {
      ok: false,
      code: "USAGE_MISMATCH",
      error: `Selected usage exampleId "${selectedUsage.exampleId}" does not match tracked inventory exampleId "${trackedInventory.exampleId}".`,
    };
  }

  const usageFile = normalizeRel(selectedUsage.filePath);
  if (!usageFile || /\.d\.[cm]?ts$/i.test(usageFile)) {
    return {
      ok: false,
      code: "DECLARATION_AS_USAGE_REJECTED",
      error: `Selected usage file "${selectedUsage.filePath}" is missing or is a declaration file.`,
    };
  }
  if (selectedUsage.componentName !== analysis.exportName) {
    return {
      ok: false,
      code: "USAGE_MISMATCH",
      error: `Selected usage component "${selectedUsage.componentName}" does not match export "${analysis.exportName}".`,
    };
  }

  // The adapter also tracks implementation and token files. Only the
  // gallery or story file identified by this example may receive this-use.
  const exampleId = trackedInventory.exampleId;
  const storyPrefix = `story:${usageFile}#`;
  const isGallery = exampleId === `gallery:${usageFile}#${analysis.exportName}`;
  const isStory = exampleId.startsWith(storyPrefix) &&
    exampleId.lastIndexOf("#") === storyPrefix.length - 1 &&
    exampleId.length > storyPrefix.length;
  if (
    usageFile !== selectedUsage.filePath ||
    usageFile === ".." || usageFile.startsWith("../") ||
    (!isGallery && !isStory)
  ) {
    return {
      ok: false,
      code: "USAGE_MISMATCH",
      error: `Selected usage file "${selectedUsage.filePath}" does not match example "${exampleId}".`,
    };
  }

  // 5. Merge bindings selectively:
  //    - Preserve ALL non-prop/non-slot bindings (css:*, layout, tokens, breakpoints, states, behavior) verbatim.
  //    - Remove spurious prop:/slot: IDs absent from `analysis.props`.
  //    - Enrich matching prop:/slot: bindings with typed options/widget/min/max/step/status/capabilities
  //      while preserving tracked `effectiveValue` and tracked `scopes`!
  //    - Add real analyzed props missed by the regex adapter (attached to the tracked usage `this-use` scope).
  const analyzedById = new Map(analysis.props.map((p) => [p.id, p]));
  const removedSpuriousPropIds: string[] = [];
  const enrichedPropIds: string[] = [];
  const addedPropIds: string[] = [];
  const preservedCssBindingIds: string[] = [];
  const mergedBindings: AnnotatedComponentBinding[] = [];
  const seenIds = new Set<string>();

  // Borrow the tracked `this-use` scope template from any tracked prop binding pointing at `usageFile`
  const trackedThisUseScopeTemplate: ScopeImpact | undefined =
    trackedInventory.bindings
      .flatMap((b) => b.scopes)
      .find((s) => s.scope === "this-use" && normalizeRel(s.targetFile) === usageFile) ?? {
      scope: "this-use",
      label: "Only this instance",
      targetFile: usageFile,
      targetSymbol: analysis.exportName,
      affectedConsumers: [
        {
          component: `${analysis.exportName} (selected instance)`,
          filePath: usageFile,
          role: "target",
          reason: "Tracked example call site.",
        },
      ],
    };

  const hasMissingCssModule = analysis.styleImports.some((s) => s.kind === "css-module" && !s.supportedByCurrentPreviewRenderer);

  for (const existing of trackedInventory.bindings) {
    if (!existing.id.startsWith("prop:") && !existing.id.startsWith("slot:")) {
      seenIds.add(existing.id);
      if (existing.id.startsWith("css:")) preservedCssBindingIds.push(existing.id);
      mergedBindings.push({ ...existing });
      continue;
    }

    const analyzed = analyzedById.get(existing.id);
    if (!analyzed) {
      removedSpuriousPropIds.push(existing.id);
      continue;
    }

    seenIds.add(existing.id);
    enrichedPropIds.push(existing.id);

    const editable = analyzed.status === "editable";
    const previewable = editable && !hasMissingCssModule && !analysis.returnsNullOnly;
    const hasTrackedScope = existing.scopes.some(
      (s) => s.scope === "this-use" && normalizeRel(s.targetFile) === usageFile,
    );
    const mergedScopes = hasTrackedScope
      ? existing.scopes
      : editable
        ? [trackedThisUseScopeTemplate]
        : [];

    const effectiveValue =
      existing.effectiveValue !== "" && existing.effectiveValue !== undefined
        ? existing.effectiveValue
        : analyzed.defaultValue !== undefined
          ? analyzed.defaultValue
          : existing.effectiveValue;

    const defaultValue =
      analyzed.hasExplicitDefault && analyzed.defaultValue !== undefined
        ? analyzed.defaultValue
        : existing.defaultValue;

    mergedBindings.push({
      ...existing,
      label: analyzed.label,
      category: analyzed.category,
      status: analyzed.status,
      widget: analyzed.widget,
      nativeUnit: analyzed.nativeUnit,
      ...(analyzed.min !== undefined ? { min: analyzed.min } : {}),
      ...(analyzed.max !== undefined ? { max: analyzed.max } : {}),
      ...(analyzed.step !== undefined ? { step: analyzed.step } : {}),
      ...(analyzed.options ? { options: [...analyzed.options] } : { options: undefined }),
      defaultValue,
      effectiveValue,
      hasExplicitDefault: analyzed.hasExplicitDefault,
      scopes: mergedScopes,
      capabilities: {
        staticAnalyzed: true,
        previewable,
        patchable: editable && mergedScopes.length > 0,
        // Never promote static analysis to independently verified without runtime fixture proof
        independentlyVerifiable: false,
        previewableScopes: previewable ? ["this-use"] : [],
        patchableScopes: editable && mergedScopes.length > 0 ? ["this-use"] : [],
        verifiableScopes: [],
        reasons: {
          ...analyzed.capabilities.reasons,
          ...(editable && mergedScopes.length > 0 ? { patch: undefined } : {}),
        },
      },
    });
  }

  // Append newly discovered real public props missed by the legacy regex adapter
  for (const analyzed of analysis.props) {
    if (seenIds.has(analyzed.id)) continue;
    seenIds.add(analyzed.id);
    addedPropIds.push(analyzed.id);

    const editable = analyzed.status === "editable";
    const previewable = editable && !hasMissingCssModule && !analysis.returnsNullOnly;
    const scopes = editable ? [trackedThisUseScopeTemplate] : [];

    mergedBindings.push({
      id: analyzed.id,
      label: analyzed.label,
      category: analyzed.category,
      status: analyzed.status,
      widget: analyzed.widget,
      nativeUnit: analyzed.nativeUnit,
      ...(analyzed.min !== undefined ? { min: analyzed.min } : {}),
      ...(analyzed.max !== undefined ? { max: analyzed.max } : {}),
      ...(analyzed.step !== undefined ? { step: analyzed.step } : {}),
      ...(analyzed.options ? { options: [...analyzed.options] } : {}),
      defaultValue:
        analyzed.defaultValue !== undefined
          ? analyzed.defaultValue
          : analyzed.widget === "toggle"
            ? false
            : "",
      effectiveValue:
        analyzed.defaultValue !== undefined
          ? analyzed.defaultValue
          : analyzed.widget === "toggle"
            ? false
            : "",
      hasExplicitDefault: analyzed.hasExplicitDefault,
      propName: analyzed.name,
      stateGuards: [],
      sourceFile: analyzed.evidence.filePath,
      sourceLine: analyzed.evidence.line,
      scopes,
      capabilities: {
        staticAnalyzed: true,
        previewable,
        patchable: editable && scopes.length > 0,
        independentlyVerifiable: false,
        previewableScopes: previewable ? ["this-use"] : [],
        patchableScopes: editable && scopes.length > 0 ? ["this-use"] : [],
        verifiableScopes: [],
        reasons: {
          ...analyzed.capabilities.reasons,
          ...(editable && scopes.length > 0 ? { patch: undefined } : {}),
        },
      },
    });
  }

  // 6. Merge context dimensions cleanly: prefer analyzer's typed descriptors (with `apply`),
  //    keeping any tracked data-attribute dimensions not already present.
  const integratedContexts: IntegratedContextDimension[] = analysis.contexts.map(
    toIntegratedContextDimension,
  );
  const existingTrackedContexts = trackedInventory.contextDimensions ?? [];
  for (const tc of existingTrackedContexts) {
    const already = integratedContexts.some(
      (c) =>
        c.key === tc.key ||
        (c.attributeName && tc.attributeName && c.attributeName === tc.attributeName),
    );
    if (!already) {
      integratedContexts.push({
        ...tc,
        mechanism: tc.attributeName?.startsWith("data-") ? "data-attribute" : undefined,
        runtimeEffectVerified: false,
      });
    }
  }

  // 7. Merge unsupportedLimits without duplicates
  const limitSet = new Set(trackedInventory.unsupportedLimits);
  for (const diag of analysis.diagnostics) {
    if (diag.severity === "error" || diag.severity === "warning") {
      limitSet.add(`${diag.code}: ${diag.message}`);
    }
  }

  const canonicalContext = canonicalizeContextRecord(trackedInventory.context);

  // 8. Recompute inventoryHash ONCE over the canonicalized merged body
  const mergedBody = {
    adapterVersion: `${trackedInventory.adapterVersion}+static-${analysis.analyzerVersion}`,
    componentId: trackedInventory.componentId,
    exampleId: trackedInventory.exampleId,
    commitSha: trackedInventory.commitSha,
    context: canonicalContext,
    contextDimensions: integratedContexts,
    state: trackedInventory.state,
    bindings: mergedBindings,
    sourceTargets: trackedInventory.sourceTargets,
    unsupportedLimits: [...limitSet].sort(),
  };

  const inventoryHash = computeStableInventoryHash(mergedBody);
  if (input.expectedMergedInventoryHash !== undefined && input.expectedMergedInventoryHash !== inventoryHash) {
    return {
      ok: false,
      code: "STALE_INVENTORY_HASH",
      error: "The rebuilt inventory differs from the saved edit. Review the changes before resuming.",
    };
  }

  return {
    ok: true,
    inventory: {
      inventoryHash,
      ...mergedBody,
      baseInventoryHash: trackedInventory.inventoryHash,
      staticAnalyzerVersion: analysis.analyzerVersion,
    },
    removedSpuriousPropIds,
    enrichedPropIds,
    addedPropIds,
    preservedCssBindingIds,
  };
}
