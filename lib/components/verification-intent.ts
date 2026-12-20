// The fixture supplies the browser, selectors and probes. Only the saved edit and
// observations of the unmodified Git tree may supply the requested effect and invariants.
import { execFileSync } from "node:child_process";
import {
  computeDecisionApprovalHash,
  sha256Hex,
  stableSerialize,
  type LiveComponentDecision,
} from "@/tests/live-component-verifier/contract/decision";
import { validateEvidenceBinding } from "@/tests/live-component-verifier/contract/report";
import type { VerifyCandidateOutput } from "@/tests/live-component-verifier/src/verifier";
import { findJsxOpeningTags } from "./live-component-adapter";
import { generateScopedPatch } from "./live-component-controls";
import type { BindingInventory, BindingScalarValue, EditScopeKind } from "./live-component-types";
import { parseCallSiteInstance, type BehaviorAssertion } from "./verification-contract";
import type { DiscoveredFixtureBundle } from "./verification-descriptor";

type Recipe = NonNullable<DiscoveredFixtureBundle["recipe"]>;
type Probe = Extract<BehaviorAssertion["measurement"], { kind: "attribute" | "css-scale" }>;

export type VerificationIntentInput = {
  repoKey: string;
  baseSha: string;
  baseRepoPath: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  targetFiles: string[];
  scope: EditScopeKind;
  inventory: BindingInventory;
  values: Record<string, BindingScalarValue>;
  callSiteMatcher?: string;
  intendedPreviewDiff: string;
};

export class VerificationIntentError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function requireIntent(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new VerificationIntentError(code, message);
}

export function readVerificationIntent(input: VerificationIntentInput, recipe: Recipe) {
  const { inventory, values, targetFiles, scope, exportName, callSiteMatcher } = input;
  const [file] = targetFiles;
  const [key] = Object.keys(values);
  requireIntent(
    scope === "this-use" && targetFiles.length === 1 && file && Object.keys(values).length === 1 && key,
    "UNSUPPORTED_VERIFICATION_SCOPE",
    "Independent instance verification requires one edited binding in one tracked example.",
  );
  const matches = inventory.bindings.filter((b) => b.id === key);
  const binding = matches[0];
  const impact = binding?.scopes.find((s) => s.scope === scope);
  const pkgIdVariants =
    input.packageRoot === "." || input.packageRoot === ""
      ? [
          `${input.repoKey}::${input.modulePath}#${exportName}`,
          `${input.repoKey}:.:${input.modulePath}#${exportName}`,
        ]
      : [`${input.repoKey}:${input.packageRoot}:${input.modulePath}#${exportName}`];
  requireIntent(
    matches.length === 1 &&
      binding &&
      (binding.status === "editable" || binding.status === "inherited") &&
      impact?.targetFile === file &&
      impact.targetSymbol === exportName &&
      pkgIdVariants.includes(inventory.componentId) &&
      /^(?:gallery|storybook|example|usage):/.test(inventory.exampleId) &&
      inventory.exampleId.endsWith(`:${file}#${exportName}`) &&
      inventory.commitSha === input.baseSha &&
      /^[a-f0-9]{40}$/.test(input.baseSha),
    "VERIFICATION_SOURCE_MISMATCH",
    "The selected example, binding, component and pinned source must refer to the same usage.",
  );
  for (const [name, value] of Object.entries(inventory.context)) {
    const dim = inventory.contextDimensions?.find((d) => d.key === name);
    requireIntent(
      dim?.attributeName === `data-${name}` && dim.options.includes(value),
      "UNSUPPORTED_CONTEXT",
      `Cannot reproduce context ${name} in the selected example.`,
    );
  }
  const value = values[key];
  const effects = recipe.behaviorAssertions.filter((a) => a.category === "target-effect");
  const method = effects[0];
  requireIntent(
    effects.length === 1 &&
      method &&
      method.controlId === recipe.scopeSpec.targetControlId &&
      recipe.scopeSpec.inScopeControlIds.length === 1 &&
      recipe.scopeSpec.inScopeControlIds[0] === method.controlId,
    "UNSUPPORTED_MEASUREMENT",
    "This example has no unique single-instance measurement.",
  );
  const { measurement } = method;
  let requested: Probe;
  if (
    measurement.kind === "css-scale" &&
    method.trigger === "pointer-hold" &&
    binding.cssVar &&
    /scale/i.test(binding.cssVar) &&
    binding.nativeUnit === "ratio" &&
    key === `css:${binding.cssVar}` &&
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0
  ) {
    requested = {
      kind: "css-scale",
      expected: value,
      tolerance: Math.min(measurement.tolerance ?? 0.005, 0.005),
    };
  } else if (
    measurement.kind === "attribute" &&
    method.trigger === "idle" &&
    binding.propName &&
    key === `prop:${binding.propName}` &&
    measurement.name === `data-${binding.propName}` &&
    typeof value === "string" &&
    value.trim()
  ) {
    requested = { kind: "attribute", name: measurement.name, expected: value };
  } else {
    throw new VerificationIntentError(
      "UNSUPPORTED_MEASUREMENT",
      `No independent browser measurement for ${key}.`,
    );
  }

  // Read only the pinned Git object. Never trust a mutable working tree or preview diff to
  // tell us what the owner selected. Reconstruct the exact patch from the saved inputs.
  const source = execFileSync("git", ["cat-file", "blob", `${input.baseSha}:${file}`], {
    cwd: input.baseRepoPath,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const sites = findJsxOpeningTags(source, exportName, file);
  const selected = sites.filter((s) => !callSiteMatcher || s.elementSnippet?.includes(callSiteMatcher));
  const site = selected[0];
  requireIntent(
    selected.length === 1 && site && !site.insideMap,
    "AMBIGUOUS_VERIFICATION_TARGET",
    "The selected instance must resolve to one non-repeated call site in the tracked source.",
  );
  const { childrenText, props } = parseCallSiteInstance(site.elementSnippet);
  requireIntent(
    childrenText &&
      sites.filter((s) => parseCallSiteInstance(s.elementSnippet).childrenText === childrenText).length === 1,
    "AMBIGUOUS_VERIFICATION_TARGET",
    "The selected usage needs unique literal children to match a rendered control.",
  );
  const patch = generateScopedPatch({
    inventory,
    values,
    scope,
    callSiteMatcher,
    files: [{ path: file, content: source }],
  });
  requireIntent(
    patch.ok && patch.unifiedDiff === input.intendedPreviewDiff,
    "PREVIEW_INTENT_MISMATCH",
    "The preview patch differs from the selected usage and saved edit.",
  );
  const sourceInstanceId = sha256Hex(
    stableSerialize({
      componentId: inventory.componentId,
      exampleId: inventory.exampleId,
      context: inventory.context,
      start: site.start,
      snippet: site.elementSnippet,
    }),
  );
  return {
    childrenText,
    sourceInstanceId,
    file,
    requested,
    context: inventory.context,
    literal: binding.propName ? props[binding.propName] : undefined,
    summary: `Only ${exportName} “${childrenText}” in ${file} changes ${binding.label} to ${value}.`,
  };
}

type Intent = ReturnType<typeof readVerificationIntent>;

function measuredProbe(probe: BehaviorAssertion["measurement"], observed: string): Probe {
  if (probe.kind === "attribute") {
    return { ...probe, expected: observed === "(absent)" ? null : observed };
  }
  if (
    probe.kind === "css-scale" &&
    (observed === "none" || (Number.isFinite(Number(observed)) && Number(observed) > 0))
  ) {
    return {
      kind: "css-scale",
      expected: observed === "none" ? "none" : Number(observed),
      tolerance: Math.min(probe.tolerance ?? 0.005, 0.005),
    };
  }
  throw new VerificationIntentError("UNSUPPORTED_MEASUREMENT", "Cannot freeze the source observation.");
}

export function bindVerificationIntent(recipe: Recipe, intent: Intent, clean: VerifyCandidateOutput): Recipe {
  const { report, controlText = {} } = clean;
  const { requested, childrenText } = intent;
  const scope = recipe.scopeSpec;
  const controls = [scope.targetControlId, ...scope.protectedControlIds];
  const matching = controls.filter((id) => controlText[id] === childrenText);
  const target = matching[0];
  requireIntent(
    target && matching.length === 1 && new Set(controls).size === controls.length,
    "AMBIGUOUS_VERIFICATION_TARGET",
    "Expected one unique mounted control for the selected JSX usage.",
  );
  requireIntent(
    recipe.protectedConsumers.every((c) => scope.protectedControlIds.includes(c.controlId)) &&
      recipe.behaviorAssertions.every(
        (a) =>
          a.category !== "protected-invariant" ||
          (a.controlId && scope.protectedControlIds.includes(a.controlId)),
      ),
    "INCONSISTENT_VERIFICATION_SCOPE",
    "A protected measurement is outside the declared controls.",
  );
  requireIntent(
    report.provenance.builtFromGitTree &&
      !report.staleReasons.length &&
      report.binding.observedChangedFiles.length === 0 &&
      !report.behavior.checks.some(
        (c) =>
          c.status !== "passed" && c.category !== "target-effect" && c.category !== "protected-invariant",
      ),
    "SOURCE_OBSERVATION_FAILED",
    "The clean build did not satisfy the required safety checks.",
  );

  const protectedIds = controls.filter((id) => id !== target);
  const assertions = controls.map((id): BehaviorAssertion => {
    const probes = recipe.behaviorAssertions.filter(
      (a) => a.controlId === id && (a.category === "target-effect" || a.category === "protected-invariant"),
    );
    const probe = probes[0];
    const sample = report.behavior.checks.find((c) => c.controlId === id && c.id === probe?.id);
    requireIntent(
      probes.length === 1 &&
        probe &&
        controlText[id] !== undefined &&
        sample &&
        sample.status !== "unverified" &&
        probe.measurement.kind === requested.kind &&
        (requested.kind === "attribute"
          ? probe.measurement.kind === "attribute" &&
            probe.measurement.name === requested.name &&
            probe.trigger === "idle"
          : probe.trigger === "pointer-hold"),
      "SOURCE_OBSERVATION_FAILED",
      `Could not independently measure the original control “${id}”.`,
    );
    const original = measuredProbe(probe.measurement, sample.observed);
    if (id === target) {
      requireIntent(
        intent.literal === undefined || original.expected === intent.literal,
        "SOURCE_OBSERVATION_FAILED",
        "Mounted control differs from the selected literal prop.",
      );
      const unchanged =
        requested.kind === "css-scale" &&
        typeof original.expected === "number" &&
        typeof requested.expected === "number"
          ? Math.abs(original.expected - requested.expected) <= (requested.tolerance ?? 0.005)
          : original.expected === requested.expected;
      requireIntent(
        !unchanged,
        "NO_OBSERVABLE_CHANGE",
        "The source already satisfies the requested measurement.",
      );
    }
    const measurement = id === target ? requested : original;
    const metric = measurement.kind === "attribute" ? measurement.name : "held scale";
    return {
      ...probe,
      id: `${id}-${id === target ? "target" : "protected"}-${measurement.kind}`,
      label: `${controlText[id] || id} ${metric} ${id === target ? "becomes" : "remains"} ${measurement.expected}`,
      category: id === target ? "target-effect" : "protected-invariant",
      measurement,
    };
  });
  const guards = recipe.behaviorAssertions.filter(
    (a) => a.category !== "target-effect" && a.category !== "protected-invariant",
  );
  if (target !== scope.targetControlId) {
    // Keep every original guard. Exercise target-specific release, reduced motion
    // and activation checks on the newly selected control as well.
    for (const guard of guards.filter((a) => a.controlId === scope.targetControlId)) {
      guards.push({
        ...guard,
        id: `${target}-${guard.id}`,
        controlId: target,
        label: `${childrenText} preserves ${guard.category} behavior during ${guard.trigger}`,
      });
    }
  }
  const protectedConsumers = protectedIds.map((id) => ({
    controlId: id,
    label: controlText[id] || id,
    reason: "Outside the selected instance.",
    expectedSummary: assertions.find((a) => a.controlId === id)!.label,
  }));
  const known = scope.knownAffectedConsumers?.map((c) => {
    if (!c.controlId || !controls.includes(c.controlId)) return c;
    const selected = c.controlId === target;
    return {
      ...c,
      label: controlText[c.controlId] || c.controlId,
      role: selected ? ("in-scope" as const) : ("protected" as const),
      reason: selected ? intent.summary : "Outside the selected instance.",
    };
  });
  return {
    ...recipe,
    scopeSpec: {
      ...scope,
      summary: intent.summary,
      targetControlId: target,
      inScopeControlIds: [target],
      protectedControlIds: protectedIds,
      ...(known ? { knownAffectedConsumers: known } : {}),
    },
    sourceInstanceId: intent.sourceInstanceId,
    rationale: intent.summary,
    stateDescription: `${intent.file} with ${childrenText} selected in context ${stableSerialize(intent.context)}`,
    visualExpectations: recipe.visualExpectations.map((v) =>
      v.controlId === scope.targetControlId
        ? { ...v, id: `${target}-${v.mode}`, controlId: target, label: `${childrenText} ${v.mode}` }
        : v,
    ),
    behaviorAssertions: [...assertions, ...guards],
    protectedConsumers,
  };
}

/** Pictures have no baseline at this stage. Every other gate must already pass. */
export function requireReferenceEvidence(
  decision: LiveComponentDecision,
  intent: Intent,
  reference: VerifyCandidateOutput,
  intendedPreviewDiff: string,
) {
  const { report, controlText = {} } = reference;
  const failures = report.behavior.checks.filter((c) => c.status !== "passed");
  const validation = validateEvidenceBinding(report, {
    expectedApprovalId: decision.approval.approvalId,
    expectedApprovalHash: computeDecisionApprovalHash(decision),
    expectedDecision: decision,
    expectedFixtureDigest: decision.exampleState.fixtureDigest,
    expectedHarnessDigest: decision.exampleState.harnessDigest,
    expectedPatchDigest: sha256Hex(intendedPreviewDiff),
    expectedOverlayBundleDigest: null,
    requireCleanGitBuild: true,
  });
  requireIntent(
    validation.ok &&
      !report.staleReasons.length &&
      report.binding.observedChangedFiles.length === 1 &&
      report.binding.observedChangedFiles[0] === intent.file &&
      report.scope.status === "passed" &&
      report.behavior.status === "passed" &&
      !failures.length &&
      controlText[decision.scope.targetControlId] === intent.childrenText &&
      decision.scope.protectedControlIds.every((id) => controlText[id] !== undefined),
    "PREVIEW_INTENT_MISMATCH",
    !validation.ok
      ? validation.reasons.map((r) => r.message).join(" ")
      : failures.length
        ? failures.map((c) => `${c.label} — ${c.reason}`).join(" ")
        : "The preview did not demonstrate the selected change and preserved sibling behavior.",
  );
}
