// lib/components/verification-contract.ts
// Shared, versioned, ES2021-safe verification contract aligned with Neon 2 v1.2
// (`live-component-verification-contract/v1` / `EmbeddedVerificationContractSchema`).
//
// Digest naming discipline (never conflate these hashes):
//  - `patchDigest`: ALWAYS the lowercase 64-hex SHA-256 of the exact UTF-8 bytes of the final
//    worker `git diff` patch. Preserved byte-for-byte from worker -> Convex -> Neon 2 verifier.
//  - `verificationContractDigest`: lowercase 64-hex SHA-256 of canonical stableSerialize(contract),
//    frozen inside ComponentApprovalManifest BEFORE computing `approvalHash`.
//  - `fixtureDigest` / `harnessDigest`: lowercase 64-hex SHA-256 digests pinned before approvalHash.
//  - `changePreviewHash`: short non-cryptographic fingerprint of local previewed file states
//    from generateScopedPatch (diagnostic only, never used as `patchDigest`).

import type {
  BindingInventory,
  BindingScalarValue,
  EditScopeKind,
} from "./live-component-types";

export const COMPONENT_VERIFICATION_CONTRACT_VERSION = "live-component-verification-contract/v1" as const;

export type VerificationExpectation = {
  bindingId: string;
  label: string;
  beforeValue: BindingScalarValue;
  afterValue: BindingScalarValue;
  cssVar?: string;
  propName?: string;
  unit?: string;
};

export type AssertionCategory =
  | "target-effect"
  | "protected-invariant"
  | "release"
  | "activation"
  | "keyboard"
  | "reduced-motion"
  | "disabled"
  | "loading"
  | "runtime";

export type InteractionTrigger =
  | "idle"
  | "pointer-hold"
  | "pointer-press-release"
  | "pointer-click"
  | "keyboard-enter"
  | "keyboard-space"
  | "reduced-motion-pointer-hold"
  | "reduced-motion-keyboard-space";

export type AssertionMeasurement =
  | { kind: "css-scale"; expected: number | "none"; tolerance?: number }
  | { kind: "css-translate-y"; expectedPx: number; tolerancePx?: number }
  | { kind: "css-property"; property: string; expected: string }
  | { kind: "activation-count-delta"; expected: number }
  | { kind: "attribute"; name: string; expected: string | null }
  | { kind: "focusable"; expected: boolean }
  | { kind: "no-runtime-errors" };

export type BehaviorAssertion = {
  id: string;
  label: string;
  category: AssertionCategory;
  controlId?: string;
  trigger: InteractionTrigger;
  holdMs?: number;
  measurement: AssertionMeasurement;
};

export type ProtectedConsumerSpec = {
  controlId: string;
  label: string;
  reason: string;
  expectedSummary: string;
};

export type KnownAffectedConsumerSpec = {
  id: string;
  label: string;
  filePath: string;
  role: "in-scope" | "protected";
  controlId?: string;
  reason: string;
};

export type VisualExpectationSpec = {
  id: string;
  label: string;
  mode: "idle" | "held-control";
  controlId?: string;
  route?: string;
  holdMs?: number;
  expectedRgbSha256?: string;
  baselinePngPath?: string;
  maxDiffShare?: number;
};

/** Exact Neon 2 v1.2 `EmbeddedVerificationContractSchema` wire format. */
export type ComponentVerificationContract = {
  contractVersion: typeof COMPONENT_VERIFICATION_CONTRACT_VERSION;
  repositoryName: string;
  repositoryUrl?: string;
  rationale: string;
  sourceIdentity: {
    componentName: string;
    filePath: string;
    exportName?: string;
    instanceId?: string;
    tokenName?: string;
  };
  exampleState: {
    fixtureId: string;
    fixtureDigest: string;
    harnessDigest?: string;
    route: string;
    stateDescription: string;
    viewport: {
      width: number;
      height: number;
      dpr: number;
    };
    pauseUnrelatedAnimations: string[];
  };
  scopeSpec: {
    summary: string;
    targetControlId: string;
    inScopeControlIds: string[];
    protectedControlIds: string[];
    knownAffectedConsumers?: KnownAffectedConsumerSpec[];
    requireFullConsumerCoverage?: boolean;
  };
  visualExpectations: VisualExpectationSpec[];
  behaviorAssertions: BehaviorAssertion[];
  protectedConsumers: ProtectedConsumerSpec[];
};

/** Producer-side metadata stored separately from `verificationContract` on the manifest. */
export type ProducerApprovalMetadata = {
  packageRoot: string;
  expectedBehavior: VerificationExpectation[];
  expectedAppearance: string[];
  callSiteOriginalProps?: Record<string, BindingScalarValue>;
  preparationId?: string;
  intentDigest?: string;
  preparationStatus?: "ready" | "blocked" | "unprepared";
  verificationBlockers?: Array<{ code: string; message: string }>;
};

/** Existing approvals without an intent-bound preparation must be prepared again. */
export function hasPreparedIntent(metadata: unknown): boolean {
  const producer = metadata as ProducerApprovalMetadata | undefined;
  return Boolean(
    producer?.preparationStatus === "ready" &&
    producer.preparationId &&
    producer.intentDigest &&
    !producer.verificationBlockers?.length,
  );
}

export type VerificationMeasurementEntry = {
  assertionId?: string;
  controlId?: string;
  target: string;
  role: "target" | "affected" | "protected";
  metric?: string;
  observed?: string;
  expected?: string;
  scale?: string;
  translate?: string;
  passed: boolean;
};

export type IndependentVerificationReport = {
  version: 1;
  verifierId: string;
  approvalId: string;
  approvalHash: string;
  verificationContractDigest: string;
  patchDigest: string;
  observedSha: string;
  gitApplyClean: boolean;
  digestMatched: boolean;
  targetFilesMatched: boolean;
  buildPassed: boolean;
  checksCompleted: string[];
  missingChecks: string[];
  measurements: VerificationMeasurementEntry[];
  verdict: "verified" | "unverified" | "failed";
  summary: string;
  verifiedAt?: number;
};

/**
 * Extracts literal JSX prop values directly from a selected `callSiteMatcher` tag snippet
 * (e.g. `<Badge variant="outline">Outline</Badge>` -> `{ variant: "outline" }`).
 */
export function extractCallSiteLiteralProps(
  callSiteMatcher?: string,
): Record<string, BindingScalarValue> {
  if (!callSiteMatcher) return {};
  const openEnd = callSiteMatcher.indexOf(">");
  const openTag = openEnd >= 0 ? callSiteMatcher.slice(0, openEnd + 1) : callSiteMatcher;
  const props: Record<string, BindingScalarValue> = {};
  const propRe =
    /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{(true|false|-?\d+(?:\.\d+)?)\})/g;
  let m: RegExpExecArray | null;
  while ((m = propRe.exec(openTag)) !== null) {
    const key = m[1]!;
    if (key === "className" || key === "style" || key === "key") continue;
    if (m[2] !== undefined) props[key] = m[2];
    else if (m[3] !== undefined) props[key] = m[3];
    else if (m[4] === "true" || m[4] === "false") props[key] = m[4] === "true";
    else if (m[4] !== undefined) props[key] = Number(m[4]);
  }
  return props;
}

/**
 * Extracts both literal props and literal children text from a JSX call-site snippet
 * (e.g. `<Badge variant="outline">Outline</Badge>` -> `{ props: { variant: "outline" }, childrenText: "Outline" }`).
 */
export function parseCallSiteInstance(callSiteMatcher?: string): {
  props: Record<string, BindingScalarValue>;
  childrenText: string | null;
} {
  if (!callSiteMatcher) return { props: {}, childrenText: null };
  const props = extractCallSiteLiteralProps(callSiteMatcher);
  const openEnd = callSiteMatcher.indexOf(">");
  let childrenText: string | null = null;
  if (openEnd >= 0 && callSiteMatcher[openEnd - 1] !== "/") {
    const closeStart = callSiteMatcher.lastIndexOf("</");
    if (closeStart > openEnd) {
      const rawInner = callSiteMatcher.slice(openEnd + 1, closeStart).replace(/<[^>]+>/g, " ").trim();
      if (rawInner && !rawInner.includes("{")) {
        childrenText = rawInner.replace(/\s+/g, " ");
      }
    }
  }
  return { props, childrenText };
}

/**
 * Extracts ONLY the intended editable/inherited changes from a full working value map.
 * Uses `callSiteMatcher` literal props (when present) to record accurate `beforeValue`
 * (e.g., `"outline"` instead of `""` for `<Badge variant="outline">Outline</Badge>`).
 */
export function extractIntendedEditableChanges(
  inventory: BindingInventory,
  workingValues: Record<string, BindingScalarValue>,
  callSiteMatcher?: string,
):
  | {
      ok: true;
      changes: Record<string, BindingScalarValue>;
      expectations: VerificationExpectation[];
      callSiteOriginalProps: Record<string, BindingScalarValue>;
    }
  | { ok: false; code: string; error: string } {
  const byId = new Map<string, (typeof inventory.bindings)[number]>();
  for (let i = 0; i < inventory.bindings.length; i += 1) {
    const b = inventory.bindings[i];
    if (b) byId.set(b.id, b);
  }
  const callSiteOriginalProps = extractCallSiteLiteralProps(callSiteMatcher);

  const changes: Record<string, BindingScalarValue> = {};
  const expectations: VerificationExpectation[] = [];
  const keys = Object.keys(workingValues).sort();

  for (let i = 0; i < keys.length; i += 1) {
    const id = keys[i]!;
    const val = workingValues[id];
    if (val === undefined) continue;
    const binding = byId.get(id);
    if (!binding) {
      return {
        ok: false,
        code: "INVALID_BINDING_VALUES",
        error: `Unknown binding "${id}" is not present in verified inventory.`,
      };
    }

    const instanceBaseline =
      binding.propName && callSiteOriginalProps[binding.propName] !== undefined
        ? callSiteOriginalProps[binding.propName]!
        : binding.effectiveValue;
    const isChanged = val !== binding.effectiveValue || val !== instanceBaseline;
    if (!isChanged) continue;

    if (binding.status === "preview-only") {
      continue;
    }

    if (binding.status === "requires-code" || binding.status === "unresolved") {
      return {
        ok: false,
        code: "UNSUPPORTED_EDIT",
        error: `Binding "${id}" (${binding.label}) has status "${binding.status}" and requires a manual source change.`,
      };
    }

    changes[id] = val;
    expectations.push({
      bindingId: id,
      label: binding.label,
      beforeValue: instanceBaseline,
      afterValue: val,
      ...(binding.cssVar ? { cssVar: binding.cssVar } : {}),
      ...(binding.propName ? { propName: binding.propName } : {}),
      ...(binding.displayUnit ?? binding.nativeUnit
        ? { unit: binding.displayUnit ?? binding.nativeUnit }
        : {}),
    });
  }

  return { ok: true, changes, expectations, callSiteOriginalProps };
}

function slugControlId(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return cleaned || "control";
}

function extractTagLabel(snippet: string, fallback: string): string {
  const textMatch = />([^<]{1,40})<\//.exec(snippet);
  if (textMatch && textMatch[1]!.trim()) return textMatch[1]!.trim();
  const propMatch = /\bvariant=["']([^"']+)["']/.exec(snippet);
  if (propMatch && propMatch[1]) return propMatch[1];
  return fallback;
}

export type PreApprovalDescriptorSpec = {
  fixtureId: string;
  fixtureDigest: string;
  harnessDigest: string;
  route: string;
  stateDescription: string;
  viewport: { width: number; height: number; dpr: number };
  pauseUnrelatedAnimations: string[];
  sourceInstanceId?: string;
  rationale?: string;
  scopeSpec: ComponentVerificationContract["scopeSpec"];
  visualExpectations: VisualExpectationSpec[];
  behaviorAssertions: BehaviorAssertion[];
  protectedConsumers: ProtectedConsumerSpec[];
};

/**
 * Builds the Neon 2 v1.2/v1.3 `live-component-verification-contract/v1` embedded contract
 * frozen into `ComponentApprovalManifest` BEFORE computing `approvalHash`.
 */
export function buildVerificationContract(input: {
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  stack: string;
  inventory: BindingInventory;
  revision: number;
  scope: EditScopeKind;
  callSiteMatcher?: string;
  targetFiles: string[];
  intendedChanges: Record<string, BindingScalarValue>;
  expectations: VerificationExpectation[];
  fixtureDigest: string;
  harnessDigest?: string;
  siblingCallSites?: string[];
  visualExpectations?: VisualExpectationSpec[];
  rationale?: string;
  descriptor?: PreApprovalDescriptorSpec;
}): ComponentVerificationContract {
  const repoUrlTop = /^[^/\s]+\/[^/\s]+$/.test(input.repoKey)
    ? `https://github.com/${input.repoKey}`
    : undefined;

  if (input.descriptor) {
    const d = input.descriptor;
    const tokenName = input.inventory.bindings.find(
      (b) => b.cssVar && Object.prototype.hasOwnProperty.call(input.intendedChanges, b.id),
    )?.cssVar;
    return {
      contractVersion: COMPONENT_VERIFICATION_CONTRACT_VERSION,
      repositoryName: input.repoKey,
      ...(repoUrlTop ? { repositoryUrl: repoUrlTop } : {}),
      rationale:
        input.rationale?.trim() ||
        d.rationale?.trim() ||
        `Apply ${input.scope} update to ${input.exportName} in ${input.targetFiles.join(", ")}.`,
      sourceIdentity: {
        componentName: input.exportName,
        filePath: input.modulePath,
        exportName: input.exportName,
        instanceId: d.sourceInstanceId ?? d.scopeSpec.targetControlId,
        ...(tokenName ? { tokenName } : {}),
      },
      exampleState: {
        fixtureId: d.fixtureId,
        fixtureDigest: d.fixtureDigest,
        harnessDigest: d.harnessDigest,
        route: d.route,
        stateDescription: d.stateDescription,
        viewport: d.viewport,
        pauseUnrelatedAnimations: d.pauseUnrelatedAnimations,
      },
      scopeSpec: d.scopeSpec,
      visualExpectations: d.visualExpectations,
      behaviorAssertions: d.behaviorAssertions,
      protectedConsumers: d.protectedConsumers,
    };
  }

  const targetLabel = input.callSiteMatcher
    ? extractTagLabel(input.callSiteMatcher, input.exportName)
    : input.exportName;
  const targetControlId = slugControlId(`target-${input.exportName}-${targetLabel}`);
  const inScopeControlIds: string[] = [targetControlId];
  const protectedControlIds: string[] = [];
  const protectedConsumers: ProtectedConsumerSpec[] = [];
  const knownAffectedConsumers: KnownAffectedConsumerSpec[] = [
    {
      id: `in-scope-${targetControlId}`,
      label: `Target ${input.exportName} (${targetLabel})`,
      filePath: input.targetFiles[0] ?? input.modulePath,
      role: "in-scope",
      controlId: targetControlId,
      reason: input.callSiteMatcher
        ? `Selected call site (${input.callSiteMatcher}) approved for ${input.scope} update.`
        : `Approved target for ${input.scope} update.`,
    },
  ];

  const seenProtected = new Set<string>([targetControlId]);
  const addProtected = (spec: {
    controlId: string;
    label: string;
    filePath: string;
    reason: string;
    expectedSummary: string;
  }) => {
    const cid = slugControlId(spec.controlId);
    if (seenProtected.has(cid)) return;
    seenProtected.add(cid);
    protectedControlIds.push(cid);
    protectedConsumers.push({
      controlId: cid,
      label: spec.label,
      reason: spec.reason,
      expectedSummary: spec.expectedSummary,
    });
    knownAffectedConsumers.push({
      id: `protected-${cid}`,
      label: spec.label,
      filePath: spec.filePath,
      role: "protected",
      controlId: cid,
      reason: spec.reason,
    });
  };

  // 1. Add sibling call sites from the same tracked usage file as protected controls in `this-use` scope.
  if (input.scope === "this-use" && Array.isArray(input.siblingCallSites)) {
    for (let i = 0; i < input.siblingCallSites.length; i += 1) {
      const sibling = input.siblingCallSites[i]!;
      if (!sibling || sibling === input.callSiteMatcher) continue;
      const sibLabel = extractTagLabel(sibling, `sibling-${i + 1}`);
      const sibProps = extractCallSiteLiteralProps(sibling);
      const propSummary = Object.entries(sibProps)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(", ");
      addProtected({
        controlId: `protected-${input.exportName}-${sibLabel}-${i + 1}`,
        label: `${input.exportName} (${sibLabel})`,
        filePath: input.targetFiles[0] ?? input.modulePath,
        reason: `Sibling ${input.exportName} call site outside this-use scope.`,
        expectedSummary: propSummary
          ? `Retains unmodified ${propSummary}`
          : `Retains unmodified baseline appearance and behavior`,
      });
    }
  }

  // 2. Add protected & affected consumers discovered from inventory bindings.
  let hasReducedMotionGuard = false;
  let tokenName: string | undefined;
  const changedIds = new Set(Object.keys(input.intendedChanges));
  for (let i = 0; i < input.inventory.bindings.length; i += 1) {
    const b = input.inventory.bindings[i]!;
    if (changedIds.size > 0 && !changedIds.has(b.id)) continue;
    if (b.cssVar && !tokenName) tokenName = b.cssVar;
    if (b.stateGuards.includes("prefers-reduced-motion")) hasReducedMotionGuard = true;
    const scopeInfo = b.scopes.find((s) => s.scope === input.scope);
    if (!scopeInfo) continue;
    for (let j = 0; j < scopeInfo.affectedConsumers.length; j += 1) {
      const c = scopeInfo.affectedConsumers[j]!;
      const cid = slugControlId(`${c.role}-${c.component}-${c.context ?? j}`);
      if (c.role === "protected") {
        addProtected({
          controlId: cid,
          label: c.context ? `${c.component} (${c.context})` : c.component,
          filePath: c.filePath,
          reason: c.reason ?? `Protected consumer outside ${input.scope} scope.`,
          expectedSummary: `Retains unmodified baseline behavior`,
        });
      } else if (c.role === "affected" && !seenProtected.has(cid)) {
        knownAffectedConsumers.push({
          id: `affected-${cid}`,
          label: c.context ? `${c.component} (${c.context})` : c.component,
          filePath: c.filePath,
          role: "in-scope",
          reason: c.reason ?? `Affected consumer within ${input.scope} scope.`,
        });
      }
    }
  }

  // Ensure every contract explicitly identifies at least one protected sibling/context invariant
  // so scope isolation is always verifiable.
  if (protectedConsumers.length === 0) {
    addProtected({
      controlId: `protected-${input.exportName}-sibling`,
      label: `Sibling ${input.exportName} outside ${input.scope} scope`,
      filePath: input.targetFiles[0] ?? input.modulePath,
      reason: `Unselected ${input.exportName} instances must remain untouched.`,
      expectedSummary: `Retains unmodified baseline props and styles`,
    });
  }

  // 3. Build edit-specific measurable behaviorAssertions (never hardcoding button motion for non-motion edits!).
  const behaviorAssertions: BehaviorAssertion[] = [];
  let hasPressScaleEdit = false;

  for (let i = 0; i < input.expectations.length; i += 1) {
    const exp = input.expectations[i]!;
    if (exp.cssVar && /scale/i.test(exp.cssVar) && typeof exp.afterValue === "number") {
      hasPressScaleEdit = true;
      behaviorAssertions.push({
        id: `target-${slugControlId(exp.bindingId)}`,
        label: `Target ${input.exportName} (${targetLabel}) applies ${exp.cssVar}=${exp.afterValue} on press`,
        category: "target-effect",
        controlId: targetControlId,
        trigger: "pointer-hold",
        holdMs: 275,
        measurement: { kind: "css-scale", expected: exp.afterValue, tolerance: 0.005 },
      });
      if (typeof exp.beforeValue === "number" && protectedControlIds[0]) {
        behaviorAssertions.push({
          id: `protected-${slugControlId(protectedControlIds[0])}-scale`,
          label: `Protected ${protectedConsumers[0]!.label} keeps ${exp.cssVar}=${exp.beforeValue}`,
          category: "protected-invariant",
          controlId: protectedControlIds[0],
          trigger: "pointer-hold",
          holdMs: 275,
          measurement: { kind: "css-scale", expected: exp.beforeValue, tolerance: 0.005 },
        });
      }
      if (hasReducedMotionGuard) {
        behaviorAssertions.push({
          id: `reduced-motion-${slugControlId(exp.bindingId)}`,
          label: `Reduced motion preserves 100% scale on ${input.exportName}`,
          category: "reduced-motion",
          controlId: targetControlId,
          trigger: "reduced-motion-pointer-hold",
          holdMs: 275,
          measurement: { kind: "css-scale", expected: 1, tolerance: 0.005 },
        });
      }
    } else if (exp.propName) {
      const attrName = exp.propName === "variant" ? "data-variant" : `data-${slugControlId(exp.propName)}`;
      behaviorAssertions.push({
        id: `target-${slugControlId(exp.propName)}-${slugControlId(String(exp.afterValue))}`,
        label: `Target ${input.exportName} (${targetLabel}) switches ${exp.propName} from "${String(exp.beforeValue)}" to "${String(exp.afterValue)}"`,
        category: "target-effect",
        controlId: targetControlId,
        trigger: "idle",
        measurement: { kind: "attribute", name: attrName, expected: String(exp.afterValue) },
      });
      // Add protected sibling invariant assertions bound by stable source identity, including implicit defaults.
      if (input.scope === "this-use" && Array.isArray(input.siblingCallSites)) {
        const propBinding = input.inventory.bindings.find((b) => b.propName === exp.propName);
        const implicitDefault =
          propBinding && propBinding.defaultValue !== "" && propBinding.defaultValue !== undefined
            ? String(propBinding.defaultValue)
            : propBinding?.options?.includes("default")
              ? "default"
              : propBinding?.options?.[0];
        let sibIdx = 0;
        for (let sIdx = 0; sIdx < input.siblingCallSites.length; sIdx += 1) {
          const sibling = input.siblingCallSites[sIdx]!;
          if (!sibling || sibling === input.callSiteMatcher) continue;
          const sibControlId = protectedControlIds[sibIdx];
          const sibConsumer = protectedConsumers[sibIdx];
          sibIdx += 1;
          if (!sibControlId) continue;
          const sibProps = extractCallSiteLiteralProps(sibling);
          const sibVal = sibProps[exp.propName] !== undefined ? String(sibProps[exp.propName]) : implicitDefault;
          if (sibVal !== undefined && sibVal !== "") {
            behaviorAssertions.push({
              id: `protected-${sibControlId}-${slugControlId(exp.propName)}`,
              label: `Protected ${sibConsumer?.label ?? sibControlId} keeps ${exp.propName}="${sibVal}"`,
              category: "protected-invariant",
              controlId: sibControlId,
              trigger: "idle",
              measurement: { kind: "attribute", name: attrName, expected: sibVal },
            });
          }
        }
      }
    } else if (exp.cssVar) {
      behaviorAssertions.push({
        id: `target-${slugControlId(exp.bindingId)}`,
        label: `Target ${input.exportName} updates ${exp.cssVar} to ${String(exp.afterValue)}`,
        category: "target-effect",
        controlId: targetControlId,
        trigger: "idle",
        measurement: { kind: "css-property", property: exp.cssVar, expected: String(exp.afterValue) },
      });
    }
  }

  // Always include runtime cleanliness assertion
  behaviorAssertions.push({
    id: "no-runtime-errors",
    label: "Zero unexpected console, page, or local request errors",
    category: "runtime",
    trigger: "idle",
    measurement: { kind: "no-runtime-errors" },
  });

  // 4. Pre-approved visual expectations (never derived from worker output!)
  const visualExpectations: VisualExpectationSpec[] =
    input.visualExpectations && input.visualExpectations.length > 0
      ? input.visualExpectations
      : [
          {
            id: `${slugControlId(input.exportName)}-${hasPressScaleEdit ? "held" : "idle"}`,
            label: hasPressScaleEdit
              ? `${input.exportName} held-control frame matches pre-approved target`
              : `${input.exportName} resting viewport matches pre-approved target`,
            mode: hasPressScaleEdit ? "held-control" : "idle",
            ...(hasPressScaleEdit ? { controlId: targetControlId, holdMs: 275 } : {}),
          },
        ];

  const contextSummary = Object.entries(input.inventory.context ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  const changesSummary = input.expectations
    .map((e) => `${e.label}: ${String(e.beforeValue)} -> ${String(e.afterValue)}`)
    .join("; ");

  const repoUrl = /^[^/\s]+\/[^/\s]+$/.test(input.repoKey)
    ? `https://github.com/${input.repoKey}`
    : undefined;

  return {
    contractVersion: COMPONENT_VERIFICATION_CONTRACT_VERSION,
    repositoryName: input.repoKey,
    ...(repoUrl ? { repositoryUrl: repoUrl } : {}),
    rationale:
      input.rationale?.trim() ||
      `Apply ${input.scope} update to ${input.exportName} (${targetLabel}): ${changesSummary || "approved baseline"}.`,
    sourceIdentity: {
      componentName: input.exportName,
      filePath: input.modulePath,
      exportName: input.exportName,
      instanceId: targetControlId,
      ...(tokenName ? { tokenName } : {}),
    },
    exampleState: {
      fixtureId: `${slugControlId(input.repoKey)}-${slugControlId(input.exportName)}-v1`,
      fixtureDigest: input.fixtureDigest,
      ...(input.harnessDigest ? { harnessDigest: input.harnessDigest } : {}),
      route: `/${slugControlId(input.exportName)}-preview.html`,
      stateDescription: contextSummary
        ? `${input.exportName} tracked example (${input.inventory.exampleId}) under context ${contextSummary}.`
        : `${input.exportName} tracked example (${input.inventory.exampleId}) in default state.`,
      viewport: { width: 960, height: 320, dpr: 1 },
      pauseUnrelatedAnimations: [],
    },
    scopeSpec: {
      summary: `Scope "${input.scope}" targeting ${input.exportName} (${targetLabel}) in ${input.targetFiles.join(", ")}.`,
      targetControlId,
      inScopeControlIds,
      protectedControlIds,
      knownAffectedConsumers,
    },
    visualExpectations,
    behaviorAssertions,
    protectedConsumers,
  };
}

function extractFirstNumber(raw: string): number | null {
  const m = /-?\d+(?:\.\d+)?/.exec(raw);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function evaluateRawObservationAgainstAssertion(
  assertion: BehaviorAssertion,
  observedRaw: string,
): { ok: boolean; reason?: string } {
  const obs = observedRaw.trim();
  const m = assertion.measurement;
  if (m.kind === "css-scale") {
    if (m.expected === "none") {
      const n = extractFirstNumber(obs);
      if (obs.toLowerCase() === "none" || (n !== null && Math.abs(n - 1) <= 0.005)) {
        return { ok: true };
      }
      return { ok: false, reason: `Expected scale "none" (1.0), observed "${obs}".` };
    }
    const n = extractFirstNumber(obs);
    const tol = m.tolerance ?? 0.015;
    if (n !== null && Math.abs(n - m.expected) <= tol) {
      return { ok: true };
    }
    return { ok: false, reason: `Observed "${obs}" is outside ${m.expected} ± ${tol}.` };
  }
  if (m.kind === "attribute" || m.kind === "css-property") {
    const exp = (m.expected ?? "").trim();
    if (obs === exp) return { ok: true };
    return { ok: false, reason: `Observed "${obs}" !== expected "${exp}".` };
  }
  if (m.kind === "focusable") {
    if (obs === String(m.expected)) return { ok: true };
    return { ok: false, reason: `Observed "${obs}" !== expected "${String(m.expected)}".` };
  }
  if (m.kind === "activation-count-delta") {
    const n = extractFirstNumber(obs);
    if (n !== null && n === m.expected) return { ok: true };
    return { ok: false, reason: `Observed "${obs}" !== expected ${m.expected}.` };
  }
  if (m.kind === "no-runtime-errors") {
    const n = extractFirstNumber(obs);
    if (obs === "0" || obs.toLowerCase().includes("0 runtime") || (n !== null && n === 0)) {
      return { ok: true };
    }
    return { ok: false, reason: `Runtime errors observed: "${obs}".` };
  }
  return { ok: true };
}

const REQUIRED_FLAT_CHECKS = [
  "git-apply",
  "patch-digest",
  "target-files",
  "chromium-mount",
  "no-runtime-errors",
] as const;

/**
 * Shared report acceptance logic used by `convex/componentDecisions.ts` (`recordIndependentVerification`)
 * to validate BOTH the unified v1.3 `live-component-verification-report/v1` report and legacy flat reports
 * against authoritative repository, revision, approval, contract, job, worker, lease, patch, files,
 * clean build, pinned fixture/harness/baselines, and recomputed raw measurements.
 */
export function evaluateVerificationReport(input: {
  report: unknown;
  expectedApprovalId: string;
  expectedApprovalHash: string;
  expectedContractDigest: string;
  expectedPatchDigest: string;
  expectedBaseSha: string;
  expectedVerifierId: string;
  expectedRepoKey?: string;
  expectedJobId?: string;
  expectedWorkerId?: string;
  expectedLeaseGeneration?: number;
  expectedTargetFiles?: string[];
  contract?: Partial<ComponentVerificationContract> | null;
}):
  | { ok: true; verdict: "verified" | "unverified" | "failed"; reason?: string }
  | { ok: false; code: string; message: string } {
  if (!input.report || typeof input.report !== "object" || Array.isArray(input.report)) {
    return { ok: false, code: "INVALID_VERIFICATION_REPORT", message: "Verification report must be an object." };
  }

  const raw = input.report as Record<string, unknown>;

  // Path A: Unified v1.3 VerificationReport (`schemaVersion === "live-component-verification-report/v1"`)
  if (raw.schemaVersion === "live-component-verification-report/v1") {
    const binding = (raw.binding ?? {}) as Record<string, unknown>;
    const provenance = (raw.provenance ?? {}) as Record<string, unknown>;
    const visual = (raw.visual ?? {}) as { status?: string; checks?: Array<Record<string, unknown>> };
    const behavior = (raw.behavior ?? {}) as { status?: string; checks?: Array<Record<string, unknown>> };
    const scopeRaw = raw.scope;
    const runtimeErrors = (raw.runtimeErrors ?? {}) as {
      consoleErrors?: unknown[];
      pageErrors?: unknown[];
      failedRequests?: unknown[];
    };

    if (binding.approvalId !== input.expectedApprovalId) {
      return { ok: false, code: "REPORT_APPROVAL_MISMATCH", message: `Report approvalId mismatch.` };
    }
    if (binding.approvalHash !== input.expectedApprovalHash) {
      return { ok: false, code: "REPORT_APPROVAL_MISMATCH", message: `Report approvalHash mismatch.` };
    }
    if (input.expectedRepoKey && binding.repository !== input.expectedRepoKey) {
      return { ok: false, code: "REPORT_REPO_MISMATCH", message: `Report repository (${String(binding.repository)}) !== expected (${input.expectedRepoKey}).` };
    }
    if (binding.baseRevision !== input.expectedBaseSha) {
      return { ok: false, code: "OBSERVED_SHA_MISMATCH", message: `Report baseRevision (${String(binding.baseRevision)}) !== expected (${input.expectedBaseSha}).` };
    }
    if (binding.patchDigest !== input.expectedPatchDigest) {
      return { ok: false, code: "REPORT_PATCH_DIGEST_MISMATCH", message: `Report patchDigest mismatch.` };
    }

    // Require complete report jobContext bound to authoritative jobId, workerId, and leaseGeneration.
    const jobCtx = binding.jobContext as { jobId?: string; workerId?: string; leaseGeneration?: number } | undefined;
    if (
      (input.expectedJobId || input.expectedWorkerId || input.expectedLeaseGeneration !== undefined) &&
      (!jobCtx || typeof jobCtx !== "object")
    ) {
      return { ok: false, code: "MISSING_JOB_CONTEXT", message: "Report binding.jobContext is required." };
    }
    if (input.expectedJobId && jobCtx?.jobId !== input.expectedJobId) {
      return { ok: false, code: "STALE_JOB_ID", message: `Report jobId (${String(jobCtx?.jobId)}) !== expected (${input.expectedJobId}).` };
    }
    if (input.expectedWorkerId && jobCtx?.workerId !== input.expectedWorkerId) {
      return { ok: false, code: "STALE_WORKER_ID", message: `Report workerId (${String(jobCtx?.workerId)}) !== expected (${input.expectedWorkerId}).` };
    }
    if (
      input.expectedLeaseGeneration !== undefined &&
      jobCtx?.leaseGeneration !== input.expectedLeaseGeneration
    ) {
      return { ok: false, code: "STALE_LEASE_GENERATION", message: `Report leaseGeneration mismatch.` };
    }

    const expectedFixtureDigest = input.contract?.exampleState?.fixtureDigest;
    const expectedHarnessDigest = input.contract?.exampleState?.harnessDigest;
    if (expectedFixtureDigest && binding.fixtureDigest !== expectedFixtureDigest) {
      return { ok: false, code: "FIXTURE_DIGEST_MISMATCH", message: `Report fixtureDigest mismatch.` };
    }
    if (expectedHarnessDigest && binding.harnessDigest !== expectedHarnessDigest) {
      return { ok: false, code: "HARNESS_DIGEST_MISMATCH", message: `Report harnessDigest mismatch.` };
    }

    if (provenance.independentCleanBuild !== true || provenance.builtFromGitTree !== true) {
      return { ok: false, code: "UNSAFE_BUILD_PROVENANCE", message: "Report did not perform an independent clean Git-tree build." };
    }
    if (provenance.previewOverridesStripped !== true || provenance.previewOverridesDetectedAtRuntime === true) {
      return { ok: false, code: "PREVIEW_OVERRIDES_PRESENT", message: "Preview overrides were not stripped." };
    }

    // Require explicit non-empty Git-derived observedChangedFiles list.
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
    if (!Array.isArray(binding.observedChangedFiles) || binding.observedChangedFiles.length === 0) {
      return { ok: false, code: "MISSING_OBSERVED_FILES", message: "Report must include non-empty binding.observedChangedFiles." };
    }
    const observedFiles = (binding.observedChangedFiles as unknown[])
      .filter((f): f is string => typeof f === "string")
      .map(norm)
      .filter(Boolean);
    if (observedFiles.length === 0) {
      return { ok: false, code: "MISSING_OBSERVED_FILES", message: "Report binding.observedChangedFiles contains no valid file paths." };
    }
    const trustedTargets = (
      input.expectedTargetFiles && input.expectedTargetFiles.length > 0
        ? input.expectedTargetFiles
        : Array.isArray(binding.approvedTargetFiles)
          ? (binding.approvedTargetFiles as string[])
          : []
    )
      .map(norm)
      .filter(Boolean);
    const targetSet = new Set(trustedTargets);
    const derivedUnapproved =
      trustedTargets.length > 0 ? observedFiles.filter((f) => !targetSet.has(f)) : [];
    const reportedUnapproved = Array.isArray(binding.unapprovedChangedFiles)
      ? (binding.unapprovedChangedFiles as string[])
      : [];
    if (derivedUnapproved.length > 0 || reportedUnapproved.length > 0) {
      return { ok: true, verdict: "failed", reason: `Unapproved changed files: ${[...new Set([...derivedUnapproved, ...reportedUnapproved])].join(", ")}` };
    }

    // Require explicit scope evidence object.
    if (!scopeRaw || typeof scopeRaw !== "object" || Array.isArray(scopeRaw)) {
      return { ok: false, code: "MISSING_SCOPE_EVIDENCE", message: "Report must include recorded scope evidence." };
    }
    const scope = scopeRaw as {
      status?: string;
      intendedChanges?: Array<Record<string, unknown>>;
      unintendedChanges?: Array<Record<string, unknown>>;
      unverifiedControls?: Array<Record<string, unknown>>;
    };
    if (scope.status !== "passed" && scope.status !== "failed" && scope.status !== "unverified") {
      return { ok: false, code: "MISSING_SCOPE_EVIDENCE", message: "Report scope.status must be passed, failed, or unverified." };
    }
    if (!Array.isArray(scope.intendedChanges) || !Array.isArray(scope.unintendedChanges)) {
      return { ok: false, code: "MISSING_SCOPE_EVIDENCE", message: "Report scope must record intendedChanges and unintendedChanges." };
    }

    const errCount =
      (runtimeErrors.consoleErrors?.length ?? 0) +
      (runtimeErrors.pageErrors?.length ?? 0) +
      (runtimeErrors.failedRequests?.length ?? 0);
    if (errCount > 0) {
      return { ok: true, verdict: "failed", reason: `Recorded ${errCount} runtime error(s).` };
    }

    const visualChecks = Array.isArray(visual.checks) ? visual.checks : [];
    const expectedVisuals = Array.isArray(input.contract?.visualExpectations)
      ? input.contract!.visualExpectations!
      : [];
    const seenVisual = new Set<string>();
    const visualById = new Map<string, Record<string, unknown>>();
    for (const vc of visualChecks) {
      const id = String(vc.id ?? "");
      if (seenVisual.has(id)) {
        return { ok: false, code: "DUPLICATE_OBSERVATIONS", message: `Duplicate visual check "${id}".` };
      }
      seenVisual.add(id);
      visualById.set(id, vc);
    }

    let anyVisualFailed = visual.status === "failed";
    let anyVisualUnverified = visual.status !== "passed" && visual.status !== "failed";
    for (const ve of expectedVisuals) {
      const vc = visualById.get(ve.id);
      if (!vc) {
        anyVisualUnverified = true;
        continue;
      }
      if (vc.status === "failed") {
        anyVisualFailed = true;
        continue;
      }
      if (vc.status !== "passed") {
        anyVisualUnverified = true;
        continue;
      }
      const expSha = ve.expectedRgbSha256 ?? (typeof vc.expectedRgbSha256 === "string" ? vc.expectedRgbSha256 : null);
      const obsSha = typeof vc.observedRgbSha256 === "string" ? vc.observedRgbSha256 : null;
      const diffShare = typeof vc.diffShare === "number" ? vc.diffShare : null;
      const maxDiff = ve.maxDiffShare ?? 0;
      if (!expSha || !obsSha) {
        anyVisualUnverified = true;
        continue;
      }
      if (ve.expectedRgbSha256 && vc.expectedRgbSha256 !== ve.expectedRgbSha256) {
        return { ok: false, code: "CONTRADICTORY_OBSERVATIONS", message: `Visual check "${ve.id}" expectedRgbSha256 does not match frozen baseline.` };
      }
      if ((diffShare !== null && diffShare > maxDiff) || (obsSha !== expSha && (diffShare === null || diffShare > maxDiff))) {
        anyVisualFailed = true;
      }
    }
    if (expectedVisuals.length === 0 && visualChecks.length === 0) {
      anyVisualUnverified = true;
    }

    const behaviorChecks = Array.isArray(behavior.checks) ? behavior.checks : [];
    const seenBeh = new Set<string>();
    const behById = new Map<string, Record<string, unknown>>();
    for (const bc of behaviorChecks) {
      const id = String(bc.id ?? "");
      if (seenBeh.has(id)) {
        return { ok: false, code: "DUPLICATE_OBSERVATIONS", message: `Duplicate behavior check "${id}".` };
      }
      seenBeh.add(id);
      behById.set(id, bc);
    }
    let anyBehaviorFailed = behavior.status === "failed";
    let anyBehaviorUnverified = behavior.status !== "passed" && behavior.status !== "failed";
    const expectedAssertions = Array.isArray(input.contract?.behaviorAssertions)
      ? input.contract!.behaviorAssertions!
      : [];
    for (const ba of expectedAssertions) {
      const bc = behById.get(ba.id);
      if (!bc) {
        anyBehaviorUnverified = true;
        continue;
      }
      if (ba.controlId && bc.controlId !== ba.controlId) {
        return {
          ok: false,
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Behavior check "${ba.id}" controlId (${String(bc.controlId)}) does not match approved controlId (${ba.controlId}).`,
        };
      }
      if (bc.category !== ba.category) {
        return {
          ok: false,
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Behavior check "${ba.id}" category (${String(bc.category)}) does not match approved category (${ba.category}).`,
        };
      }
      if (bc.status === "failed") {
        anyBehaviorFailed = true;
        continue;
      }
      if (bc.status === "unverified") {
        anyBehaviorUnverified = true;
        continue;
      }
      const evalObs = evaluateRawObservationAgainstAssertion(ba, String(bc.observed ?? ""));
      if (!evalObs.ok) {
        return {
          ok: false,
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Behavior check "${ba.id}" contradicts raw measurement: ${evalObs.reason}`,
        };
      }
    }

    const unintendedCount = scope.unintendedChanges.length;
    const unverifiedCtrlCount = Array.isArray(scope.unverifiedControls) ? scope.unverifiedControls.length : 0;
    const anyScopeFailed = scope.status === "failed" || unintendedCount > 0;
    const anyScopeUnverified = scope.status !== "passed" && scope.status !== "failed" || unverifiedCtrlCount > 0;
    if (anyVisualFailed || anyBehaviorFailed || anyScopeFailed || raw.overall === "failed") {
      return { ok: true, verdict: "failed", reason: "Recomputed visual, behavior, or scope checks failed." };
    }
    if (anyVisualUnverified || anyBehaviorUnverified || anyScopeUnverified || raw.overall !== "passed") {
      return { ok: true, verdict: "unverified", reason: "Missing required visual, behavior, or scope evidence." };
    }
    const staleReasons = Array.isArray(raw.staleReasons) ? raw.staleReasons : [];
    if (staleReasons.length > 0) {
      return { ok: true, verdict: "unverified", reason: `Stale evidence: ${staleReasons.join("; ")}` };
    }
    return { ok: true, verdict: "verified" };
  }

  // Path B: Flat report format (strictly recomputed against contract assertions, visual expectations, and required checks)
  const rep = input.report as Partial<IndependentVerificationReport> & {
    visualChecks?: Array<{
      id?: string;
      status?: string;
      expectedRgbSha256?: string | null;
      observedRgbSha256?: string | null;
      diffShare?: number | null;
    }>;
  };

  if (typeof rep.observedSha !== "string" || rep.observedSha.trim() !== input.expectedBaseSha) {
    return {
      ok: false,
      code: "OBSERVED_SHA_MISMATCH",
      message: `Report observedSha (${String(rep.observedSha)}) does not match pinned baseSha (${input.expectedBaseSha}).`,
    };
  }
  if (typeof rep.patchDigest === "string" && rep.patchDigest.trim().toLowerCase() !== input.expectedPatchDigest) {
    return {
      ok: false,
      code: "REPORT_PATCH_DIGEST_MISMATCH",
      message: `Report patchDigest (${rep.patchDigest}) does not match candidate patchDigest (${input.expectedPatchDigest}).`,
    };
  }
  if (typeof rep.approvalId === "string" && rep.approvalId.trim() !== input.expectedApprovalId) {
    return {
      ok: false,
      code: "REPORT_APPROVAL_MISMATCH",
      message: `Report approvalId (${rep.approvalId}) does not match expected approvalId (${input.expectedApprovalId}).`,
    };
  }
  if (typeof rep.approvalHash === "string" && rep.approvalHash.trim() !== input.expectedApprovalHash) {
    return {
      ok: false,
      code: "REPORT_APPROVAL_MISMATCH",
      message: `Report approvalHash does not match expected approvalHash.`,
    };
  }
  if (
    typeof rep.verificationContractDigest === "string" &&
    rep.verificationContractDigest.trim() !== input.expectedContractDigest
  ) {
    return {
      ok: false,
      code: "REPORT_CONTRACT_MISMATCH",
      message: `Report verificationContractDigest does not match frozen contract digest.`,
    };
  }
  if (typeof rep.verifierId === "string" && rep.verifierId.trim() !== input.expectedVerifierId) {
    return {
      ok: false,
      code: "REPORT_VERIFIER_MISMATCH",
      message: `Report verifierId (${rep.verifierId}) does not match caller verifierId (${input.expectedVerifierId}).`,
    };
  }

  const measurements = Array.isArray(rep.measurements) ? rep.measurements : [];
  const hasExplicitFailure =
    rep.verdict === "failed" ||
    rep.gitApplyClean === false ||
    rep.digestMatched === false ||
    rep.targetFilesMatched === false ||
    rep.buildPassed === false ||
    measurements.some((m) => m && m.passed === false);
  if (hasExplicitFailure) {
    return { ok: true, verdict: "failed", reason: "One or more verification checks or measurements failed." };
  }

  if (measurements.length === 0) {
    return { ok: true, verdict: "unverified", reason: "No measurements recorded." };
  }
  const validMeasurements = measurements.filter((m) => {
    if (!m || typeof m !== "object") return false;
    const hasIdentity =
      (typeof m.target === "string" && m.target.trim().length > 0) ||
      (typeof m.assertionId === "string" && m.assertionId.trim().length > 0);
    const hasRole = m.role === "target" || m.role === "affected" || m.role === "protected";
    const hasObservation =
      (typeof m.observed === "string" && m.observed.trim().length > 0) ||
      (typeof m.scale === "string" && m.scale.trim().length > 0) ||
      (typeof m.translate === "string" && m.translate.trim().length > 0);
    return hasIdentity && hasRole && hasObservation && m.passed === true;
  });
  if (validMeasurements.length !== measurements.length) {
    return {
      ok: false,
      code: "INCOMPLETE_MEASUREMENT",
      message: "Every verification measurement must include target/assertionId, role, real observed value, and passed boolean.",
    };
  }

  const checksCompleted = Array.isArray(rep.checksCompleted)
    ? rep.checksCompleted.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : [];
  const missingChecks = Array.isArray(rep.missingChecks)
    ? rep.missingChecks.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : [];
  const completedSet = new Set(checksCompleted);
  const missingRequiredCheck = REQUIRED_FLAT_CHECKS.filter((c) => !completedSet.has(c));
  if (checksCompleted.length === 0 || missingChecks.length > 0 || missingRequiredCheck.length > 0) {
    return {
      ok: true,
      verdict: "unverified",
      reason: `Verification report is missing required completed checks: ${[...missingChecks, ...missingRequiredCheck].join(", ")}.`,
    };
  }

  const assertions = Array.isArray(input.contract?.behaviorAssertions)
    ? input.contract!.behaviorAssertions!
    : [];
  const requiredAssertions = assertions.filter(
    (a) => a.category === "target-effect" || a.category === "protected-invariant" || a.category === "reduced-motion",
  );
  if (requiredAssertions.length > 0) {
    for (let i = 0; i < requiredAssertions.length; i += 1) {
      const reqA = requiredAssertions[i]!;
      const matched =
        validMeasurements.find((m) => m.assertionId && m.assertionId === reqA.id) ??
        validMeasurements.find((m) => {
          if (m.assertionId) return false;
          if (m.controlId && reqA.controlId && m.controlId === reqA.controlId) return true;
          const targetLower = (m.target ?? "").toLowerCase();
          if (reqA.category === "target-effect" && m.role === "target") return true;
          if (reqA.category === "protected-invariant" && m.role === "protected" && reqA.controlId && m.controlId === reqA.controlId) return true;
          if (reqA.category === "reduced-motion" && targetLower.includes("reduced")) return true;
          return false;
        });
      if (!matched) {
        return {
          ok: false,
          code: "UNMATCHED_EXPECTED_ASSERTION",
          message: `Verification measurements did not cover approved assertion "${reqA.id}" (${reqA.label}).`,
        };
      }
      const rawObs = matched.observed ?? matched.scale ?? matched.translate ?? "";
      const evalObs = evaluateRawObservationAgainstAssertion(reqA, rawObs);
      if (!evalObs.ok) {
        return {
          ok: false,
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Measurement for "${reqA.id}" contradicts expected value despite passed=true: ${evalObs.reason}`,
        };
      }
    }
  }

  const requiredVisuals = Array.isArray(input.contract?.visualExpectations)
    ? input.contract!.visualExpectations!
    : [];
  if (requiredVisuals.length > 0) {
    const visualChecks = Array.isArray(rep.visualChecks) ? rep.visualChecks : [];
    if (visualChecks.length === 0) {
      return {
        ok: true,
        verdict: "unverified",
        reason: `Missing required visual evidence for frame(s): ${requiredVisuals.map((v) => v.id).join(", ")}.`,
      };
    }
    for (const ve of requiredVisuals) {
      const vc = visualChecks.find((c) => c.id === ve.id);
      if (!vc || !vc.expectedRgbSha256 || !vc.observedRgbSha256) {
        return {
          ok: true,
          verdict: "unverified",
          reason: `Visual frame "${ve.id}" lacks expected/observed RGB digest.`,
        };
      }
      if (ve.expectedRgbSha256 && vc.expectedRgbSha256 !== ve.expectedRgbSha256) {
        return {
          ok: false,
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Visual frame "${ve.id}" expectedRgbSha256 does not match frozen baseline.`,
        };
      }
      const maxDiff = ve.maxDiffShare ?? 0;
      if (
        vc.status === "failed" ||
        (typeof vc.diffShare === "number" && vc.diffShare > maxDiff) ||
        (vc.observedRgbSha256 !== vc.expectedRgbSha256 && (typeof vc.diffShare !== "number" || vc.diffShare > maxDiff))
      ) {
        return {
          ok: true,
          verdict: "failed",
          reason: `Visual frame "${ve.id}" did not match pre-approved baseline.`,
        };
      }
    }
  }

  // Legacy flat reports can never promote a candidate to "verified" — only a complete,
  // typed `live-component-verification-report/v1` browser report may verify.
  return {
    ok: true,
    verdict: "unverified",
    reason: "Legacy flat report cannot promote to verified; submit a typed live-component-verification-report/v1 browser report.",
  };
}

/**
 * Parses a unified diff (`--- a/...` / `+++ b/...` / `diff --git a/... b/...`) to extract
 * the exact list of repository-relative files actually touched by the patch bytes.
 * Never trusts caller-supplied targetFiles alone.
 */
export function parseUnifiedDiffPaths(patchDiff: string): string[] {
  const files = new Set<string>();
  const lines = patchDiff.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const gitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitMatch) {
      if (gitMatch[1] && gitMatch[1] !== "/dev/null") files.add(gitMatch[1].trim());
      if (gitMatch[2] && gitMatch[2] !== "/dev/null") files.add(gitMatch[2].trim());
      continue;
    }
    const oldMatch = /^--- (?:a\/)?(.+)$/.exec(line);
    if (oldMatch && oldMatch[1] && oldMatch[1].trim() !== "/dev/null") {
      files.add(oldMatch[1].split("\t")[0]!.trim());
      continue;
    }
    const newMatch = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (newMatch && newMatch[1] && newMatch[1].trim() !== "/dev/null") {
      files.add(newMatch[1].split("\t")[0]!.trim());
    }
  }
  return [...files].map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "")).sort();
}
