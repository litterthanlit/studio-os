import type {
  BindingCategory,
  BindingScalarValue,
  BindingStatus,
  BindingWidget,
  ComponentBinding,
  EditScopeKind,
} from "../live-component-types";

export const STATIC_ANALYZER_VERSION = "2.1.0-alpha.1";

export type OperationKind = "preview" | "patch" | "verify";

export type SourceEvidence = {
  filePath: string;
  line: number;
  column: number;
  symbolName?: string;
  snippet?: string;
  provenance:
    | "ts-prop"
    | "imported-type"
    | "type-alias"
    | "cva-variant"
    | "forward-ref"
    | "destructured-default"
    | "css-class"
    | "css-data-attr"
    | "css-dir"
    | "provider-hook"
    | "provider-jsx"
    | "style-import";
};

export type MissingSourceFile = {
  specifier: string;
  fromFile: string;
  candidatePaths: string[];
  reason: string;
};

export type AnalyzerDiagnosticCode =
  | "EXPORT_NOT_FOUND"
  | "MODULE_NOT_FOUND"
  | "UNRESOLVED_IMPORTED_TYPE"
  | "UNRESOLVED_TYPE_REFERENCE"
  | "AMBIGUOUS_PROPS_TYPE"
  | "NON_STATIC_CVA_RECIPE"
  | "PATH_OUTSIDE_REPO"
  | "MISSING_SOURCE_FILE"
  | "CSS_MODULE_PREVIEW_UNSUPPORTED"
  | "IMPERATIVE_OR_PROVIDER_FIXTURE_NEEDED"
  | "UNCERTAIN_PROVIDER_CANDIDATE"
  | "NULL_OR_UNMOUNTED_RENDER"
  | "GENERATED_STYLESHEET_ABSENT";

export type AnalyzerDiagnostic = {
  code: AnalyzerDiagnosticCode;
  severity: "error" | "warning" | "info";
  message: string;
  filePath?: string;
  line?: number;
  column?: number;
  relatedFiles?: string[];
};

/**
 * Separates what static analysis discovered from what can actually be
 * previewed, patched, or independently verified under current gates.
 *
 * Key invariants:
 * - Static discovery alone NEVER claims `independentlyVerifiable: true`.
 * - A generated/synthetic example NEVER authorizes a `this-use` patch.
 * - `this-use` verification restriction remains intact.
 */
export type OperationCapabilities = {
  staticAnalyzed: boolean;
  previewable: boolean;
  patchable: boolean;
  independentlyVerifiable: boolean;
  previewableScopes: EditScopeKind[];
  patchableScopes: EditScopeKind[];
  verifiableScopes: EditScopeKind[];
  reasons: {
    preview?: string;
    patch?: string;
    verify?: string;
  };
};

export type CvaAxisInfo = {
  axisName: string;
  options: string[];
  defaultOption?: string;
  evidence: SourceEvidence;
};

export type CvaRecipeInfo = {
  variableName: string;
  filePath: string;
  line: number;
  axes: CvaAxisInfo[];
};

export type AnalyzedProp = {
  id: string;
  name: string;
  label: string;
  category: BindingCategory;
  status: BindingStatus;
  widget: BindingWidget;
  nativeUnit: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  /** Preserved as `undefined` when no default was statically declared. */
  defaultValue?: BindingScalarValue;
  hasExplicitDefault: boolean;
  typeText: string;
  optional: boolean;
  reason?: string;
  evidence: SourceEvidence;
  capabilities: OperationCapabilities;
};

export type ContextMechanism = "class" | "data-attribute" | "attribute" | "provider";

export type ContextApplyInstruction =
  | {
      mechanism: "class";
      target: "html" | "body" | "container";
      valueToClass: Record<string, string | null>;
    }
  | {
      mechanism: "data-attribute";
      target: "html" | "container";
      attributeName: string;
      valueToAttribute: Record<string, string | null>;
    }
  | {
      mechanism: "attribute";
      target: "html" | "container";
      attributeName: string;
      valueToAttribute: Record<string, string | null>;
    }
  | {
      mechanism: "provider";
      providerName: string;
      hookName?: string;
      importPath?: string;
      propName?: string;
      confidence: "certain" | "uncertain";
    };

export type DiscoveredContextDescriptor = {
  key: string;
  label: string;
  mechanism: ContextMechanism;
  options: string[];
  defaultOption?: string;
  apply: ContextApplyInstruction;
  evidence: SourceEvidence[];
  /**
   * Static CSS/AST discovery alone CANNOT prove a context changes rendered pixels.
   * Always false until an actual Chromium preview/verification confirms visual effect.
   */
  runtimeEffectVerified: false;
  /** True only if the current unmodified PR #188 preview renderer can apply this mechanism. */
  supportedByCurrentPreviewRenderer: boolean;
  note?: string;
};

export type StyleImportEvidence = {
  kind: "css-module" | "stylesheet";
  specifier: string;
  resolvedPath?: string;
  fromFile: string;
  line: number;
  supportedByCurrentPreviewRenderer: boolean;
};

export type StaticComponentAnalysis = {
  analyzerVersion: string;
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  exportKind:
    | "function"
    | "arrow"
    | "forwardRef"
    | "memo"
    | "class"
    | "re-export"
    | "unknown";
  resolvedModulePath?: string;
  /** True when the selected export statically returns null/undefined (never mounts UI). */
  returnsNullOnly?: boolean;
  props: AnalyzedProp[];
  cvaRecipes: CvaRecipeInfo[];
  contexts: DiscoveredContextDescriptor[];
  styleImports: StyleImportEvidence[];
  missingFiles: MissingSourceFile[];
  diagnostics: AnalyzerDiagnostic[];
  capabilities: OperationCapabilities;
};

/**
 * Explicit tracked usage passed to the browser/Convex-safe integration helper.
 * Separates component declaration/type files from an actual matched usage site.
 */
export type SelectedUsageTarget = {
  exampleId: string;
  filePath: string;
  componentName: string;
  callSiteMatcher?: string;
};

/**
 * ComponentBinding optionally annotated with static operation capabilities so
 * AI and rules control guards can reject controls unsupported for the requested operation.
 */
export type AnnotatedComponentBinding = ComponentBinding & {
  capabilities?: OperationCapabilities;
  hasExplicitDefault?: boolean;
};
