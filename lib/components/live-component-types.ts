// lib/components/live-component-types.ts
// Isomorphic, ES2021-safe types for "Edit live component":
// keeps Component, Example, Context, and SourceTarget distinct and repository-independent.

export type ComponentStack =
  | "react-storybook"
  | "react-vite"
  | "react-next"
  | "react-generic"
  | "unsupported";

export type ComponentAdapterStatus =
  | "indexed"
  | "live_preview"
  | "needs_setup"
  | "source_confirmed"
  | "unsupported";

export type BindingCategory =
  | "props"
  | "slots"
  | "layout"
  | "styling"
  | "tokens"
  | "breakpoints"
  | "states"
  | "motion"
  | "behavior";

export type BindingStatus =
  | "editable"
  | "inherited"
  | "preview-only"
  | "requires-code"
  | "unresolved";

export type BindingWidget = "range" | "number" | "toggle" | "select" | "color" | "text";

export type EditScopeKind = "this-use" | "this-context" | "shared-token" | "all-uses";

export type BindingScalarValue = number | string | boolean;

/** 1. Component: public symbol identified by repo, package/app root, module and export. */
export type ComponentRecord = {
  id: string;
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  stack: ComponentStack;
  adapterStatus: ComponentAdapterStatus;
  unsupportedReason?: string;
  sourceFiles: string[];
  propNames: string[];
  slotNames: string[];
};

/** 2. Example: a way to mount that component with props, wrappers, styles and interaction steps. */
export type ExampleRecord = {
  id: string;
  componentId: string;
  title: string;
  source: "storybook" | "gallery" | "generated";
  filePath: string;
  props: Record<string, BindingScalarValue>;
  context: Record<string, string>;
  styleImports: string[];
  interactionSteps?: string[];
};

/** 3. Context: open-ended key/value settings discovered dynamically from the repo (never hardcoded). */
export type ContextDimension = {
  supportedByCurrentPreviewRenderer?: boolean;
  key: string;
  label: string;
  attributeName?: string;
  options: string[];
  sourceEvidence: string;
};

export type AffectedConsumer = {
  component: string;
  filePath: string;
  context?: string;
  role: "target" | "affected" | "protected";
  reason?: string;
};

/** 4. Source target: files, symbols, and shared dependencies responsible for this use. */
export type SourceTargetRecord = {
  targetId: string;
  kind: "call-site" | "component-impl" | "context-impl" | "shared-token";
  filePath: string;
  symbol?: string;
  lineStart?: number;
  lineEnd?: number;
  tokenName?: string;
  affectedConsumers: AffectedConsumer[];
  uncertainCoverage?: string[];
};

export type ScopeImpact = {
  scope: EditScopeKind;
  label: string;
  targetFile: string;
  targetSymbol?: string;
  tokenName?: string;
  affectedConsumers: AffectedConsumer[];
  note?: string;
};

export type ComponentBinding = {
  id: string;
  label: string;
  category: BindingCategory;
  status: BindingStatus;
  widget: BindingWidget;
  nativeUnit: string;
  displayUnit?: string;
  /** Multiply native numeric value by this factor for display (e.g. 0.97 * 100 = 97%). */
  nativeToDisplayScale?: number;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  defaultValue: BindingScalarValue;
  effectiveValue: BindingScalarValue;
  inheritedFrom?: string;
  cssVar?: string;
  aliasOf?: string;
  propName?: string;
  stateGuards: string[];
  sourceFile: string;
  sourceLine?: number;
  scopes: ScopeImpact[];
};

export type BindingInventory = {
  inventoryHash: string;
  adapterVersion: string;
  componentId: string;
  exampleId: string;
  commitSha: string;
  context: Record<string, string>;
  contextDimensions?: ContextDimension[];
  state: string;
  bindings: ComponentBinding[];
  sourceTargets: SourceTargetRecord[];
  unsupportedLimits: string[];
};

export type JsxCallSite = {
  filePath: string;
  componentName: string;
  start: number;
  end: number;
  line: number;
  column: number;
  rawTag: string;
  elementSnippet?: string;
  insideMap: boolean;
};

export type SuggestedControlRef = {
  bindingId: string;
  label: string;
  rationale?: string;
};

export type SuggestedInspector = {
  inventoryHash: string;
  intent: string;
  controls: SuggestedControlRef[];
  mode: "ai" | "rules-fallback";
  model?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  needsCodeAction?: string;
};

export type ComponentAnnotationPin = {
  id: string;
  text: string;
  state?: string;
  region?: { x: number; y: number; w: number; h: number };
  createdAt: number;
};

export type ComponentAlternative = {
  id: string;
  label: string;
  parentId?: string;
  inventoryHash: string;
  values: Record<string, BindingScalarValue>;
  scope: EditScopeKind;
  callSiteMatcher?: string;
  annotations: ComponentAnnotationPin[];
  createdAt: number;
};

export type MotionMeasurement = {
  target: string;
  role: "target" | "affected" | "protected";
  scale: string;
  translate: string;
  tokenValue?: string;
  durationMs?: number;
  passed: boolean;
  note?: string;
};

export type MotionEvidence = {
  initialState: string;
  heldState: string;
  inputType: "pointer" | "keyboard";
  motionPreference: "no-preference" | "reduce";
  holdMs: number;
  measurements: MotionMeasurement[];
};

export type ComponentApprovalManifest = {
  version: 1;
  decisionId: string;
  projectId: string;
  componentId: string;
  exampleId: string;
  baseSha: string;
  inventoryHash: string;
  revision: number;
  alternativeId: string;
  scope: EditScopeKind;
  context?: Record<string, string>;
  callSiteMatcher?: string;
  /** Intended editable changes frozen for the cloud worker (excludes unchanged requires-code defaults). */
  values: Record<string, BindingScalarValue>;
  targetFiles: string[];
  /** SHA-256 digest of the versioned verification contract frozen before approvalHash. */
  verificationContractDigest?: string;
  verificationContract?: unknown;
  /** Producer-side metadata stored separately from verificationContract. */
  producerMetadata?: unknown;
  motionContract?: {
    reducedMotionIntact: boolean;
    disabledIntact: boolean;
    loadingIntact: boolean;
    protectedConsumers: string[];
  };
  approvedBy: string;
  approvedAt: number;
};

export type ComponentJobState =
  | "queued"
  | "claimed"
  | "working"
  | "verifying"
  | "ready_for_review"
  | "needs_attention"
  | "cancelled"
  | "failed";

export type ComponentVerificationStatus = "unverified" | "verified" | "failed";

export type HostCompatibilityEntry = {
  host: "chatgpt" | "claude" | "antigravity" | "headless";
  protocolConnectivity: "verified" | "unverified" | "unavailable";
  embeddedSupport: "verified" | "wired_unverified" | "tools_only" | "unavailable";
  secureLinkFallback: "verified" | "wired_unverified" | "unavailable";
  workerExecution: "verified" | "local_only" | "unverified" | "unavailable";
  verifiedLive: boolean;
  note: string;
};

export type RepoFileEntry = {
  path: string;
  content: string;
};

export type DiscoveredComponentCatalog = {
  repoKey: string;
  commitSha: string;
  packageRoot: string;
  stack: ComponentStack;
  unsupportedReason?: string;
  unsupportedLimits: string[];
  components: ComponentRecord[];
  examples: ExampleRecord[];
  contextDimensions: ContextDimension[];
};
