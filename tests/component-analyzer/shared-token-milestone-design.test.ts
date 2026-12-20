import test from "node:test";
import assert from "node:assert/strict";
import { readVerificationIntent } from "../../lib/components/verification-intent";

/**
 * Shared-Token Milestone Test Design (Specification & Gate Verification)
 *
 * IMPORTANT: This pass does NOT remove the `this-use` restriction in
 * `lib/components/verification-intent.ts` or modify any approval logic.
 *
 * Instead, this file:
 * 1. Proves the existing `this-use` restriction in `verification-intent.ts` remains intact.
 * 2. Specifies and exercises a clean, machine-checkable evaluator for the later
 *    shared-token milestone covering:
 *    - 2 intended consumers (`BillingSaveButton`, `BillingCancelButton`),
 *    - 1 protected consumer (`DeviceConfirmButton` in an untouched world/scope),
 *    - 3 mandatory failure cases:
 *      (a) Incomplete coverage (missing measurement for an intended or protected consumer),
 *      (b) Wrong revision (candidate base SHA or approval hash mismatch),
 *      (c) Unexpected sibling change (collateral mutation on the protected consumer or unapproved file).
 */

type ConsumerRole = "intended" | "protected";

type ConsumerExpectation = {
  id: string;
  component: string;
  context: Record<string, string>;
  role: ConsumerRole;
  expectedMetric: string;
  expectedValue: number;
  tolerance: number;
};

type SharedTokenMilestoneContract = {
  contractVersion: "shared-token-design/0.1";
  scope: "shared-token";
  approvalId: string;
  approvalHash: string;
  pinnedBaseSha: string;
  tokenFile: string;
  tokenName: string;
  fromValue: number;
  toValue: number;
  allowedChangedFiles: string[];
  consumers: ConsumerExpectation[];
};

type ConsumerObservation = {
  id: string;
  measuredValue: number;
  runtimeErrors: string[];
};

type SharedTokenCandidateEvidence = {
  observedBaseSha: string;
  approvalHash: string;
  changedFiles: string[];
  observations: ConsumerObservation[];
};

type SharedTokenEvaluation = {
  verdict: "passed" | "failed" | "blocked";
  reasons: string[];
};

function evaluateSharedTokenDesign(
  contract: SharedTokenMilestoneContract,
  evidence: SharedTokenCandidateEvidence,
): SharedTokenEvaluation {
  const reasons: string[] = [];

  // Gate 1: Exact revision & approval identity binding
  if (evidence.observedBaseSha !== contract.pinnedBaseSha) {
    reasons.push(
      `WRONG_REVISION: observedBaseSha=${evidence.observedBaseSha} !== pinnedBaseSha=${contract.pinnedBaseSha}`,
    );
  }
  if (evidence.approvalHash !== contract.approvalHash) {
    reasons.push(
      `STALE_APPROVAL_HASH: observed=${evidence.approvalHash} !== expected=${contract.approvalHash}`,
    );
  }

  // Gate 2: Scope/file boundary check
  const allowedSet = new Set(contract.allowedChangedFiles);
  for (const file of evidence.changedFiles) {
    if (!allowedSet.has(file)) {
      reasons.push(`UNEXPECTED_CHANGED_FILE: "${file}" is outside approved shared-token target files`);
    }
  }
  if (reasons.length > 0) {
    return { verdict: "failed", reasons };
  }

  // Gate 3: Complete coverage over ALL intended AND protected consumers (missing -> blocked, never pass)
  const obsById = new Map(evidence.observations.map((o) => [o.id, o]));
  const missingConsumers = contract.consumers.filter((c) => !obsById.has(c.id));
  if (missingConsumers.length > 0) {
    return {
      verdict: "blocked",
      reasons: missingConsumers.map(
        (c) => `INCOMPLETE_COVERAGE: missing observation for ${c.role} consumer "${c.id}"`,
      ),
    };
  }

  // Gate 4: Verify intended consumers changed AND protected consumer stayed unchanged
  for (const exp of contract.consumers) {
    const obs = obsById.get(exp.id)!;
    if (obs.runtimeErrors.length > 0) {
      reasons.push(`RUNTIME_ERROR:${exp.id}:${obs.runtimeErrors.join("; ")}`);
    }
    const delta = Math.abs(obs.measuredValue - exp.expectedValue);
    if (delta > exp.tolerance) {
      const code =
        exp.role === "protected" ? "UNEXPECTED_SIBLING_CHANGE" : "INTENDED_CONSUMER_MISMATCH";
      reasons.push(
        `${code}: ${exp.id} measured=${obs.measuredValue} expected=${exp.expectedValue} (tol=${exp.tolerance})`,
      );
    }
  }

  return reasons.length === 0
    ? { verdict: "passed", reasons: [] }
    : { verdict: "failed", reasons };
}

const SAMPLE_CONTRACT: SharedTokenMilestoneContract = {
  contractVersion: "shared-token-design/0.1",
  scope: "shared-token",
  approvalId: "appr_shared_press_scale_01",
  approvalHash: "a".repeat(64),
  pinnedBaseSha: "f38ac18be0f7d7d67cce10e22e9951c7c2022c8b",
  tokenFile: "gallery/src/styles/tokens.css",
  tokenName: "--press-scale",
  fromValue: 0.97,
  toValue: 0.94,
  allowedChangedFiles: ["gallery/src/styles/tokens.css"],
  consumers: [
    {
      id: "matte:BillingSaveButton",
      component: "Button",
      context: { material: "matte", theme: "light" },
      role: "intended",
      expectedMetric: "pressed.scale",
      expectedValue: 0.94,
      tolerance: 0.005,
    },
    {
      id: "matte:BillingCancelButton",
      component: "Button",
      context: { material: "matte", theme: "light" },
      role: "intended",
      expectedMetric: "pressed.scale",
      expectedValue: 0.94,
      tolerance: 0.005,
    },
    {
      id: "device:DeviceConfirmButton",
      component: "Button",
      context: { material: "device", theme: "light" },
      role: "protected",
      expectedMetric: "pressed.scale",
      expectedValue: 1.0,
      tolerance: 0.005,
    },
  ],
};

test("Production gate check: existing this-use restriction in verification-intent.ts remains strictly enforced", () => {
  assert.throws(
    () =>
      readVerificationIntent(
        {
          scope: "shared-token",
          file: "gallery/src/styles/tokens.css",
          targetFiles: ["gallery/src/styles/tokens.css"],
          values: { "css:--press-scale": 0.94 },
        } as unknown as Parameters<typeof readVerificationIntent>[0],
        { example: "registry", component: "Button", targets: [], protected: [] } as unknown as Parameters<
          typeof readVerificationIntent
        >[1],
      ),
    /Independent instance verification requires one edited binding in one tracked example/,
  );
});

test("Shared-token design: passes only when both intended consumers change and protected consumer stays unchanged", () => {
  const res = evaluateSharedTokenDesign(SAMPLE_CONTRACT, {
    observedBaseSha: SAMPLE_CONTRACT.pinnedBaseSha,
    approvalHash: SAMPLE_CONTRACT.approvalHash,
    changedFiles: ["gallery/src/styles/tokens.css"],
    observations: [
      { id: "matte:BillingSaveButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "matte:BillingCancelButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "device:DeviceConfirmButton", measuredValue: 1.0, runtimeErrors: [] },
    ],
  });
  assert.equal(res.verdict, "passed");
  assert.deepEqual(res.reasons, []);
});

test("Shared-token design failure 1: incomplete coverage blocks promotion", () => {
  const res = evaluateSharedTokenDesign(SAMPLE_CONTRACT, {
    observedBaseSha: SAMPLE_CONTRACT.pinnedBaseSha,
    approvalHash: SAMPLE_CONTRACT.approvalHash,
    changedFiles: ["gallery/src/styles/tokens.css"],
    observations: [
      { id: "matte:BillingSaveButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "matte:BillingCancelButton", measuredValue: 0.94, runtimeErrors: [] },
      // Missing protected consumer `device:DeviceConfirmButton`
    ],
  });
  assert.equal(res.verdict, "blocked");
  assert.ok(res.reasons.some((r) => r.startsWith("INCOMPLETE_COVERAGE:")));
});

test("Shared-token design failure 2: wrong revision rejects candidate", () => {
  const res = evaluateSharedTokenDesign(SAMPLE_CONTRACT, {
    observedBaseSha: "0".repeat(40),
    approvalHash: SAMPLE_CONTRACT.approvalHash,
    changedFiles: ["gallery/src/styles/tokens.css"],
    observations: [
      { id: "matte:BillingSaveButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "matte:BillingCancelButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "device:DeviceConfirmButton", measuredValue: 1.0, runtimeErrors: [] },
    ],
  });
  assert.equal(res.verdict, "failed");
  assert.ok(res.reasons.some((r) => r.startsWith("WRONG_REVISION:")));
});

test("Shared-token design failure 3: unexpected sibling change on protected consumer fails verification", () => {
  const res = evaluateSharedTokenDesign(SAMPLE_CONTRACT, {
    observedBaseSha: SAMPLE_CONTRACT.pinnedBaseSha,
    approvalHash: SAMPLE_CONTRACT.approvalHash,
    changedFiles: ["gallery/src/styles/tokens.css"],
    observations: [
      { id: "matte:BillingSaveButton", measuredValue: 0.94, runtimeErrors: [] },
      { id: "matte:BillingCancelButton", measuredValue: 0.94, runtimeErrors: [] },
      // Protected consumer unexpectedly scaled to 0.94!
      { id: "device:DeviceConfirmButton", measuredValue: 0.94, runtimeErrors: [] },
    ],
  });
  assert.equal(res.verdict, "failed");
  assert.ok(res.reasons.some((r) => r.startsWith("UNEXPECTED_SIBLING_CHANGE:")));
});
