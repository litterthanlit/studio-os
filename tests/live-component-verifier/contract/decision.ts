import { createHash } from "node:crypto";
import { z } from "zod";

export const DECISION_SCHEMA_VERSION = "live-component-decision/v1" as const;

export const ScopeKindSchema = z.enum([
  "instance",
  "component",
  "shared-token",
  // Aliases used in PR #186 EditScopeKind for cross-contract interoperability
  "this-use",
  "this-context",
  "all-uses",
]);
export type ScopeKind = z.infer<typeof ScopeKindSchema>;

export const AssertionCategorySchema = z.enum([
  "target-effect",
  "protected-invariant",
  "release",
  "activation",
  "keyboard",
  "reduced-motion",
  "disabled",
  "loading",
  "runtime",
]);
export type AssertionCategory = z.infer<typeof AssertionCategorySchema>;

export const InteractionTriggerSchema = z.enum([
  "idle",
  "pointer-hold",
  "pointer-press-release",
  "pointer-click",
  "keyboard-enter",
  "keyboard-space",
  "reduced-motion-pointer-hold",
  "reduced-motion-keyboard-space",
]);
export type InteractionTrigger = z.infer<typeof InteractionTriggerSchema>;

export const MeasurementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("css-scale"),
    expected: z.union([z.number().positive(), z.literal("none")]),
    tolerance: z.number().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("css-translate-y"),
    expectedPx: z.number(),
    tolerancePx: z.number().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("css-property"),
    property: z.string().min(1),
    expected: z.string(),
  }),
  z.object({
    kind: z.literal("activation-count-delta"),
    expected: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("attribute"),
    name: z.string().min(1),
    expected: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("focusable"),
    expected: z.boolean(),
  }),
  z.object({
    kind: z.literal("no-runtime-errors"),
  }),
]);
export type AssertionMeasurement = z.infer<typeof MeasurementSchema>;

export const BehaviorAssertionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  category: AssertionCategorySchema,
  /** Control key resolved through the repository fixture (never hardcoded in verifier code). */
  controlId: z.string().min(1).optional(),
  trigger: InteractionTriggerSchema,
  holdMs: z.number().int().min(0).max(5000).optional(),
  measurement: MeasurementSchema,
});
export type BehaviorAssertion = z.infer<typeof BehaviorAssertionSchema>;

export const ProtectedConsumerSchema = z.object({
  controlId: z.string().min(1),
  label: z.string().min(1),
  reason: z.string().min(1),
  expectedSummary: z.string().min(1),
});
export type ProtectedConsumer = z.infer<typeof ProtectedConsumerSchema>;

/**
 * Known consumer in the repository that shares the component, selector, or token.
 * Distinguishes the full discovered impact set from the subset sampled in browser fixtures.
 */
export const KnownAffectedConsumerSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  filePath: z.string().min(1),
  role: z.enum(["in-scope", "protected"]),
  /** If mapped to a runnable control in the fixture, the verifier links measured results here. */
  controlId: z.string().min(1).optional(),
  reason: z.string().min(1),
});
export type KnownAffectedConsumer = z.infer<typeof KnownAffectedConsumerSchema>;

export const VisualExpectationSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  mode: z.enum(["idle", "held-control"]),
  controlId: z.string().min(1).optional(),
  route: z.string().min(1).optional(),
  holdMs: z.number().int().min(0).max(5000).optional(),
  /**
   * Optional pinned baseline RGB SHA-256 or relative path to an approved baseline PNG.
   * When omitted and no baseline candidate is provided, visual verification MUST report "unverified".
   */
  expectedRgbSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  baselinePngPath: z.string().min(1).optional(),
  /** Maximum fraction of pixels allowed to differ when comparing against a PNG baseline (0 = exact). */
  maxDiffShare: z.number().min(0).max(1).optional(),
});
export type VisualExpectation = z.infer<typeof VisualExpectationSchema>;

export const LiveComponentDecisionSchema = z.object({
  schemaVersion: z.literal(DECISION_SCHEMA_VERSION),
  approval: z.object({
    approvalId: z.string().min(1),
    projectId: z.string().min(1),
    directionId: z.string().min(1),
    previousApprovalId: z.string().min(1).optional(),
    approvedBy: z.string().min(1),
    approvedAt: z.union([z.string().min(1), z.number().int().positive()]),
    /**
     * Canonical SHA-256 digest of this decision record (or preserved owner approvalHash from
     * an upstream Studio manifest when `hashOrigin === "pr186-manifest"`).
     */
    approvalHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /**
     * Optional upstream approval hash source. When `"pr186-manifest"`, `approvalHash` is the exact
     * owner hash computed by `convex/componentDecisions.ts` and MUST be preserved untouched while
     * `verificationSpecDigest` separately identifies the compiled verification contract.
     */
    hashOrigin: z.enum(["decision-v1", "pr186-manifest"]).optional(),
  }),
  repository: z.object({
    name: z.string().min(1),
    url: z.string().url().optional(),
    baseRevision: z.string().min(7),
  }),
  sourceIdentity: z.object({
    componentName: z.string().min(1),
    filePath: z.string().min(1),
    exportName: z.string().min(1).optional(),
    instanceId: z.string().min(1).optional(),
    tokenName: z.string().min(1).optional(),
    /** Approved allowlist of repository files the candidate patch is allowed to modify. */
    approvedTargetFiles: z.array(z.string().min(1)).optional(),
  }),
  exampleState: z.object({
    fixtureId: z.string().min(1),
    /** Optional pinned SHA-256 of the approved fixture definition (rejects changed fixtures). */
    fixtureDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /** Optional pinned SHA-256 of the verification harness files (changing harness invalidates prior evidence). */
    harnessDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    route: z.string().min(1),
    stateDescription: z.string().min(1),
    viewport: z.object({
      width: z.number().int().min(320).max(2560),
      height: z.number().int().min(240).max(2000),
      dpr: z.number().min(1).max(3),
    }),
    /** Unrelated infinite animation names frozen at t=0 for deterministic visual hashing. */
    pauseUnrelatedAnimations: z.array(z.string().min(1)).default([]),
  }),
  scope: z.object({
    kind: ScopeKindSchema,
    summary: z.string().min(1),
    targetControlId: z.string().min(1),
    inScopeControlIds: z.array(z.string().min(1)).min(1),
    protectedControlIds: z.array(z.string().min(1)),
    /**
     * Full set of discovered consumers across the repo so the verifier can explicitly distinguish
     * sampled controls from other affected uses that have not been tested.
     */
    knownAffectedConsumers: z.array(KnownAffectedConsumerSchema).optional(),
    /**
     * When true, any untested known affected consumer also forces scope="unverified".
     * Defaults to false so sampled protected checks decide pass/fail while coverage gaps stay flagged.
     */
    requireFullConsumerCoverage: z.boolean().optional(),
  }),
  rationale: z.string().min(1),
  visualExpectations: z.array(VisualExpectationSchema).min(1),
  behaviorAssertions: z.array(BehaviorAssertionSchema).min(1),
  protectedConsumers: z.array(ProtectedConsumerSchema),
});

export type LiveComponentDecision = z.infer<typeof LiveComponentDecisionSchema>;

/**
 * Canonical deterministic JSON serialization matching Studio OS's `stableSerialize`.
 * Kept self-contained so this contract can run in isolated cloud workers and GitHub Actions.
 */
export function stableSerialize(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(",")}}`;
}

export function sha256Hex(input: string | Buffer | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Deterministic SHA-256 over the frozen approved visual baseline specifications in a decision.
 */
export function computeApprovedBaselinesDigest(decision: LiveComponentDecision): string {
  const canonical = decision.visualExpectations.map((v) => ({
    id: v.id,
    mode: v.mode,
    route: v.route ?? decision.exampleState.route,
    controlId: v.controlId ?? null,
    holdMs: v.holdMs ?? null,
    expectedRgbSha256: v.expectedRgbSha256 ?? null,
    baselinePngPath: v.baselinePngPath ?? null,
    maxDiffShare: v.maxDiffShare ?? 0,
  }));
  return sha256Hex(stableSerialize(canonical));
}

/**
 * Computes the canonical SHA-256 digest of the decision verification specification
 * (everything except the mutable/external `approval.approvalHash` field).
 */
export function computeVerificationSpecDigest(decision: LiveComponentDecision): string {
  const { approval, ...rest } = decision;
  const canonicalApproval = {
    approvalId: approval.approvalId,
    projectId: approval.projectId,
    directionId: approval.directionId,
    previousApprovalId: approval.previousApprovalId,
    approvedBy: approval.approvedBy,
    approvedAt: approval.approvedAt,
  };
  return sha256Hex(stableSerialize({ ...rest, approval: canonicalApproval }));
}

/**
 * Computes the canonical SHA-256 approvalHash for a standalone decision-v1 record.
 */
export function computeDecisionApprovalHash(decision: LiveComponentDecision): string {
  return computeVerificationSpecDigest(decision);
}

export function sealDecision(decision: LiveComponentDecision): LiveComponentDecision & {
  approval: LiveComponentDecision["approval"] & { approvalHash: string };
} {
  const parsed = LiveComponentDecisionSchema.parse(decision);
  const approvalHash =
    parsed.approval.hashOrigin === "pr186-manifest" && parsed.approval.approvalHash
      ? parsed.approval.approvalHash
      : computeDecisionApprovalHash(parsed);
  return {
    ...parsed,
    approval: {
      ...parsed.approval,
      approvalHash,
    },
  };
}

export type DecisionValidationResult =
  | {
      ok: true;
      decision: LiveComponentDecision;
      /** Owner's preserved approval hash (matches canonical decision hash unless `hashOrigin === "pr186-manifest"`). */
      approvalHash: string;
      /** Deterministic SHA-256 digest of the verifier input spec itself. */
      verificationSpecDigest: string;
    }
  | {
      ok: false;
      code: "INVALID_SCHEMA" | "APPROVAL_HASH_MISMATCH" | "SCOPE_OVERLAP" | "MISSING_EXTERNAL_APPROVAL_HASH";
      message: string;
    };

/**
 * Parses and validates a versioned decision contract.
 * Rejects tampered approval hashes and contradictory in-scope/protected control sets.
 */
export function validateDecision(raw: unknown): DecisionValidationResult {
  const parsed = LiveComponentDecisionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_SCHEMA",
      message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    };
  }
  const decision = parsed.data;
  const inScopeSet = new Set(decision.scope.inScopeControlIds);
  const overlap = decision.scope.protectedControlIds.filter((id) => inScopeSet.has(id));
  if (overlap.length > 0) {
    return {
      ok: false,
      code: "SCOPE_OVERLAP",
      message: `Controls cannot be both in-scope and protected: ${overlap.join(", ")}`,
    };
  }
  const verificationSpecDigest = computeVerificationSpecDigest(decision);

  if (decision.approval.hashOrigin === "pr186-manifest") {
    if (!decision.approval.approvalHash) {
      return {
        ok: false,
        code: "MISSING_EXTERNAL_APPROVAL_HASH",
        message: "Decisions bound to an upstream PR #186 manifest must carry the owner's original approvalHash.",
      };
    }
    return {
      ok: true,
      decision,
      approvalHash: decision.approval.approvalHash,
      verificationSpecDigest,
    };
  }

  if (decision.approval.approvalHash && decision.approval.approvalHash !== verificationSpecDigest) {
    return {
      ok: false,
      code: "APPROVAL_HASH_MISMATCH",
      message: `Decision approvalHash (${decision.approval.approvalHash}) does not match canonical digest (${verificationSpecDigest}).`,
    };
  }
  return {
    ok: true,
    decision,
    approvalHash: verificationSpecDigest,
    verificationSpecDigest,
  };
}

function formatMeasurement(measurement: AssertionMeasurement): string {
  switch (measurement.kind) {
    case "css-scale":
      if (measurement.expected === "none") return "CSS transform scale = none (no scaling)";
      return `CSS transform scale = ${measurement.expected} (±${measurement.tolerance ?? 0.005})`;
    case "css-translate-y":
      return `CSS translateY = ${measurement.expectedPx}px (±${measurement.tolerancePx ?? 0.5}px)`;
    case "css-property":
      return `computed ${measurement.property} = ${measurement.expected}`;
    case "activation-count-delta":
      return `activation count changes by +${measurement.expected}`;
    case "attribute":
      return measurement.expected === null
        ? `attribute "${measurement.name}" is absent`
        : `attribute "${measurement.name}" = "${measurement.expected}"`;
    case "focusable":
      return measurement.expected ? "control receives keyboard focus" : "control does not receive keyboard focus";
    case "no-runtime-errors":
      return "zero uncaught page errors, console errors, or failed local requests";
  }
}

/**
 * Generates human-readable acceptance criteria deterministically from the versioned decision record.
 */
export function renderAcceptanceCriteria(decision: LiveComponentDecision): string {
  const hash = decision.approval.approvalHash ?? computeDecisionApprovalHash(decision);
  const specDigest = computeVerificationSpecDigest(decision);
  const known = decision.scope.knownAffectedConsumers ?? [];
  const untestedKnown = known.filter((c) => !c.controlId);

  const lines: string[] = [
    `# Acceptance Criteria · ${decision.scope.summary}`,
    "",
    `- **Schema:** \`${decision.schemaVersion}\``,
    `- **Approval:** \`${decision.approval.approvalId}\` (approvalHash \`${hash.slice(0, 12)}…\`${
      decision.approval.hashOrigin === "pr186-manifest" ? ", preserved from Studio manifest" : ""
    })`,
    `- **Verification spec digest:** \`${specDigest.slice(0, 12)}…\``,
    `- **Repository:** \`${decision.repository.name}\` @ \`${decision.repository.baseRevision.slice(0, 12)}\``,
    `- **Source target:** \`${decision.sourceIdentity.componentName}\` in \`${decision.sourceIdentity.filePath}\`${
      decision.sourceIdentity.instanceId ? ` (instance \`${decision.sourceIdentity.instanceId}\`)` : ""
    }${decision.sourceIdentity.tokenName ? ` (token \`${decision.sourceIdentity.tokenName}\`)` : ""}`,
    ...(decision.sourceIdentity.approvedTargetFiles && decision.sourceIdentity.approvedTargetFiles.length > 0
      ? [`- **Approved target files:** ${decision.sourceIdentity.approvedTargetFiles.map((f) => `\`${f}\``).join(", ")}`]
      : []),
    `- **Scope:** \`${decision.scope.kind}\` — in-scope: ${decision.scope.inScopeControlIds.map((id) => `\`${id}\``).join(", ")}`,
    `- **Example state:** fixture \`${decision.exampleState.fixtureId}\`, route \`${decision.exampleState.route}\`, viewport \`${decision.exampleState.viewport.width}x${decision.exampleState.viewport.height}@${decision.exampleState.viewport.dpr}x\` — ${decision.exampleState.stateDescription}`,
    `- **Rationale:** ${decision.rationale}`,
    "",
    "## Visual fidelity checks",
    ...decision.visualExpectations.map(
      (check) =>
        `- [ ] **${check.label}** (\`${check.mode}\`${check.controlId ? ` on \`${check.controlId}\`` : ""}${
          check.route ? ` at \`${check.route}\`` : ""
        }${check.holdMs !== undefined ? ` @ ${check.holdMs}ms` : ""})`,
    ),
    "",
    "## Behavioral & interaction checks",
    ...decision.behaviorAssertions.map(
      (assertion) =>
        `- [ ] **[${assertion.category}] ${assertion.label}**${
          assertion.controlId ? ` (\`${assertion.controlId}\`)` : ""
        }: on \`${assertion.trigger}\`${assertion.holdMs !== undefined ? ` (${assertion.holdMs}ms)` : ""}, expect ${formatMeasurement(assertion.measurement)}`,
    ),
    "",
    "## Protected consumers (must remain unchanged)",
    ...(decision.protectedConsumers.length > 0
      ? decision.protectedConsumers.map(
          (consumer) =>
            `- [ ] **${consumer.label}** (\`${consumer.controlId}\`): ${consumer.expectedSummary} — _${consumer.reason}_`,
        )
      : ["- None declared (every consumer in fixture is explicitly in scope)."]),
  ];

  if (untestedKnown.length > 0) {
    lines.push(
      "",
      "## Untested affected uses (outside current browser fixture coverage)",
      ...untestedKnown.map(
        (consumer) =>
          `- [ ] **${consumer.label}** (\`${consumer.filePath}\`, role \`${consumer.role}\`): _${consumer.reason}_`,
      ),
    );
  }
  lines.push("");
  return lines.join("\n");
}
