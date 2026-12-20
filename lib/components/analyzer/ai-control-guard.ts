import type {
  SuggestedControlRef,
} from "../live-component-types";
import type {
  AnnotatedComponentBinding,
  OperationKind,
  StaticComponentAnalysis,
} from "./types";

export type RejectedAiControl = {
  bindingId: string;
  reason: string;
};

export type AiControlGuardResult = {
  operation: OperationKind;
  accepted: SuggestedControlRef[];
  rejected: RejectedAiControl[];
  supportedBindingIds: string[];
};

export type GuardControlOptions = {
  /** Requested operation: defaults to "preview" (the live interactive control panel). */
  operation?: OperationKind;
  /** Optional static analysis summary to enforce component-level operation gates. */
  analysis?: Pick<StaticComponentAnalysis, "capabilities">;
};

function isBindingAllowedForOperation(
  binding: AnnotatedComponentBinding,
  operation: OperationKind,
  analysis?: Pick<StaticComponentAnalysis, "capabilities">,
): { ok: true } | { ok: false; reason: string } {
  if (binding.status !== "editable" && binding.status !== "inherited") {
    return {
      ok: false,
      reason: `Binding "${binding.id}" has status "${binding.status}" and is not directly editable for "${operation}".`,
    };
  }

  // Component-level capability gate (e.g. CSS Modules make preview unavailable)
  if (analysis) {
    if (operation === "preview" && !analysis.capabilities.previewable) {
      return {
        ok: false,
        reason:
          analysis.capabilities.reasons.preview ??
          `Component preview is unavailable for "${binding.id}".`,
      };
    }
    if (operation === "patch" && !analysis.capabilities.patchable) {
      return {
        ok: false,
        reason:
          analysis.capabilities.reasons.patch ??
          `Component patching is unavailable for "${binding.id}".`,
      };
    }
    if (operation === "verify" && !analysis.capabilities.independentlyVerifiable) {
      return {
        ok: false,
        reason:
          analysis.capabilities.reasons.verify ??
          `Independent verification is unavailable for "${binding.id}".`,
      };
    }
  }

  // Per-binding capability gate (present on analyzer-produced or integrated bindings)
  const caps = binding.capabilities;
  if (caps) {
    if (operation === "preview" && !caps.previewable) {
      return {
        ok: false,
        reason:
          caps.reasons.preview ??
          `Binding "${binding.id}" is not previewable in the current renderer.`,
      };
    }
    if (operation === "patch" && !caps.patchable) {
      return {
        ok: false,
        reason:
          caps.reasons.patch ??
          `Binding "${binding.id}" has no authorized tracked usage target for patching.`,
      };
    }
    if (operation === "verify" && !caps.independentlyVerifiable) {
      return {
        ok: false,
        reason:
          caps.reasons.verify ??
          `Binding "${binding.id}" is not independently verifiable without a mounted fixture and measurement.`,
      };
    }
  } else if (operation === "patch" && binding.scopes.length === 0) {
    return {
      ok: false,
      reason: `Binding "${binding.id}" has no authorized scope target for patching.`,
    };
  }

  return { ok: true };
}

/**
 * Returns the exact set of real supported binding IDs for the requested operation
 * (`preview` by default). Excludes `requires-code`, `unresolved`, `preview-only`,
 * and any binding whose capability for the requested operation is false (for example,
 * CSS Module components where preview is unavailable).
 */
export function getSupportedBindingIds(
  bindings: readonly AnnotatedComponentBinding[],
  opts?: GuardControlOptions,
): string[] {
  const operation = opts?.operation ?? "preview";
  return bindings
    .filter((b) => isBindingAllowedForOperation(b, operation, opts?.analysis).ok)
    .map((b) => b.id);
}

/**
 * Strictly validates AI-proposed or rules-selected controls so ONLY real supported
 * binding IDs that actually work for the requested operation (`preview` | `patch` | `verify`)
 * can be suggested. Browser & Convex safe (zero Node/TypeScript imports).
 */
export function guardAiSuggestedControls(
  bindings: readonly AnnotatedComponentBinding[],
  proposed: readonly SuggestedControlRef[],
  opts?: GuardControlOptions,
): AiControlGuardResult {
  const operation = opts?.operation ?? "preview";
  const byId = new Map(bindings.map((b) => [b.id, b]));
  const supportedIds = getSupportedBindingIds(bindings, opts);

  const accepted: SuggestedControlRef[] = [];
  const rejected: RejectedAiControl[] = [];
  const seenAccepted = new Set<string>();

  for (const ref of proposed) {
    if (seenAccepted.has(ref.bindingId)) continue;
    const binding = byId.get(ref.bindingId);
    if (!binding) {
      rejected.push({
        bindingId: ref.bindingId,
        reason: `Unknown binding ID "${ref.bindingId}" does not exist in analyzed component bindings.`,
      });
      continue;
    }
    const allowed = isBindingAllowedForOperation(binding, operation, opts?.analysis);
    if (!allowed.ok) {
      rejected.push({
        bindingId: ref.bindingId,
        reason: allowed.reason,
      });
      continue;
    }
    seenAccepted.add(ref.bindingId);
    accepted.push({
      bindingId: binding.id,
      label: ref.label || binding.label,
      rationale: ref.rationale,
    });
  }

  return {
    operation,
    accepted,
    rejected,
    supportedBindingIds: supportedIds,
  };
}
