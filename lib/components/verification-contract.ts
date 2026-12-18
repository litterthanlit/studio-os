// lib/components/verification-contract.ts
// Shared, versioned, ES2021-safe verification contract between Neon 1 (editor / approval / cloud worker)
// and Neon 2 (independent verifier).
//
// Digest naming discipline (never conflate these hashes):
//  - `patchDigest`: ALWAYS the lowercase hex SHA-256 of the exact UTF-8 bytes of the final
//    worker `git diff` patch. Preserved byte-for-byte from worker -> Convex -> Neon 2 verifier.
//  - `verificationContractDigest`: lowercase hex SHA-256 of canonical stableSerialize(contract),
//    frozen inside ComponentApprovalManifest BEFORE computing `approvalHash`.
//  - `changePreviewHash`: short non-cryptographic fingerprint of local previewed file states
//    from generateScopedPatch (diagnostic only, never used as `patchDigest`).

import type {
  AffectedConsumer,
  BindingInventory,
  BindingScalarValue,
  EditScopeKind,
} from "./live-component-types";

export const COMPONENT_VERIFICATION_CONTRACT_VERSION = 1 as const;

export type VerificationExpectation = {
  bindingId: string;
  label: string;
  beforeValue: BindingScalarValue;
  afterValue: BindingScalarValue;
  cssVar?: string;
  propName?: string;
  unit?: string;
};

export type ComponentVerificationContract = {
  version: typeof COMPONENT_VERIFICATION_CONTRACT_VERSION;
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  componentId: string;
  exampleId: string;
  context: Record<string, string>;
  scope: EditScopeKind;
  callSiteMatcher?: string;
  fixtureIdentity: {
    trackedFiles: string[];
    inventoryHash: string;
    revision: number;
  };
  harnessIdentity: {
    stack: string;
    mountTarget: string;
  };
  intendedChanges: Record<string, BindingScalarValue>;
  expectedBehavior: VerificationExpectation[];
  expectedAppearance: string[];
  affectedConsumers: AffectedConsumer[];
  protectedConsumers: AffectedConsumer[];
  requiredChecks: {
    gitApplyClean: true;
    patchDigestExactSha256: true;
    targetFilesWithinApproval: true;
    reducedMotionIntact: boolean;
    disabledAndLoadingIntact: boolean;
  };
  rationale: string;
};

export type IndependentVerificationReport = {
  version: typeof COMPONENT_VERIFICATION_CONTRACT_VERSION;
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
  measurements: Array<{
    target: string;
    role: "target" | "affected" | "protected";
    metric: string;
    observed: string;
    expected: string;
    passed: boolean;
  }>;
  verdict: "verified" | "unverified" | "failed";
  summary: string;
  verifiedAt: number;
};

/**
 * Extracts ONLY the intended editable/inherited changes from a full working value map.
 * Unchanged defaults and unchanged `requires-code` / `preview-only` properties are excluded
 * so approving a single variant or press-scale edit never drags in `prop:className`.
 * Throws `UNSUPPORTED_EDIT` if the caller explicitly modified a `requires-code` or `unresolved` binding.
 */
export function extractIntendedEditableChanges(
  inventory: BindingInventory,
  workingValues: Record<string, BindingScalarValue>,
): { ok: true; changes: Record<string, BindingScalarValue>; expectations: VerificationExpectation[] } | { ok: false; code: string; error: string } {
  const byId = new Map<string, (typeof inventory.bindings)[number]>();
  for (let i = 0; i < inventory.bindings.length; i += 1) {
    const b = inventory.bindings[i];
    if (b) byId.set(b.id, b);
  }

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

    const baseline = binding.effectiveValue;
    const isChanged = val !== baseline;
    if (!isChanged) continue;

    if (binding.status === "preview-only") {
      // Preview-only inspection toggles (viewport, hover state, reduced-motion preview)
      // are never source edits and do not block approval.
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
      beforeValue: baseline,
      afterValue: val,
      ...(binding.cssVar ? { cssVar: binding.cssVar } : {}),
      ...(binding.propName ? { propName: binding.propName } : {}),
      ...(binding.displayUnit ?? binding.nativeUnit ? { unit: binding.displayUnit ?? binding.nativeUnit } : {}),
    });
  }

  return { ok: true, changes, expectations };
}

/**
 * Builds the versioned verification contract frozen into ComponentApprovalManifest before approvalHash.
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
  rationale?: string;
}): ComponentVerificationContract {
  const affected: AffectedConsumer[] = [];
  const protectedList: AffectedConsumer[] = [];
  const seenAffected = new Set<string>();
  const seenProtected = new Set<string>();
  let hasReducedMotionGuard = false;
  let hasDisabledOrLoadingGuard = false;

  const changedIds = new Set(Object.keys(input.intendedChanges));
  for (let i = 0; i < input.inventory.bindings.length; i += 1) {
    const b = input.inventory.bindings[i]!;
    if (changedIds.size > 0 && !changedIds.has(b.id)) continue;
    if (b.stateGuards.includes("prefers-reduced-motion")) hasReducedMotionGuard = true;
    if (b.stateGuards.includes("disabled") || b.stateGuards.includes("loading")) {
      hasDisabledOrLoadingGuard = true;
    }
    const scopeInfo = b.scopes.find((s) => s.scope === input.scope);
    if (!scopeInfo) continue;
    for (let j = 0; j < scopeInfo.affectedConsumers.length; j += 1) {
      const c = scopeInfo.affectedConsumers[j]!;
      const key = `${c.filePath}:${c.component}:${c.role}`;
      if (c.role === "protected") {
        if (!seenProtected.has(key)) {
          seenProtected.add(key);
          protectedList.push(c);
        }
      } else {
        if (!seenAffected.has(key)) {
          seenAffected.add(key);
          affected.push(c);
        }
      }
    }
  }

  const expectedAppearance = input.expectations.map(
    (e) => `${e.label}: ${String(e.beforeValue)} -> ${String(e.afterValue)}${e.unit ? ` (${e.unit})` : ""}`,
  );

  return {
    version: COMPONENT_VERIFICATION_CONTRACT_VERSION,
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    exportName: input.exportName,
    componentId: input.inventory.componentId,
    exampleId: input.inventory.exampleId,
    context: input.inventory.context ?? {},
    scope: input.scope,
    ...(input.callSiteMatcher ? { callSiteMatcher: input.callSiteMatcher } : {}),
    fixtureIdentity: {
      trackedFiles: input.targetFiles.slice().sort(),
      inventoryHash: input.inventory.inventoryHash,
      revision: input.revision,
    },
    harnessIdentity: {
      stack: input.stack,
      mountTarget: `${input.modulePath}#${input.exportName}`,
    },
    intendedChanges: input.intendedChanges,
    expectedBehavior: input.expectations,
    expectedAppearance,
    affectedConsumers: affected,
    protectedConsumers: protectedList,
    requiredChecks: {
      gitApplyClean: true,
      patchDigestExactSha256: true,
      targetFilesWithinApproval: true,
      reducedMotionIntact: hasReducedMotionGuard,
      disabledAndLoadingIntact: hasDisabledOrLoadingGuard,
    },
    rationale:
      input.rationale?.trim() ||
      `Apply ${input.scope} update to ${input.exportName} (${expectedAppearance.join("; ") || "approved baseline"}).`,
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
