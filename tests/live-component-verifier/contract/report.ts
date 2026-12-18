import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  AssertionCategorySchema,
  computeApprovedBaselinesDigest,
  computeVerificationSpecDigest,
  type LiveComponentDecision,
  ScopeKindSchema,
  stableSerialize,
} from "./decision";

export const REPORT_SCHEMA_VERSION = "live-component-verification-report/v1" as const;

export const DimensionStatusSchema = z.enum(["passed", "failed", "unverified"]);
export type DimensionStatus = z.infer<typeof DimensionStatusSchema>;

export const EvidenceEnvironmentSchema = z.enum(["local", "hosted", "simulated"]);
export type EvidenceEnvironment = z.infer<typeof EvidenceEnvironmentSchema>;

export const ExecutionTrustSchema = z.enum(["untrusted-local", "simulated", "attested-hosted"]);
export type ExecutionTrust = z.infer<typeof ExecutionTrustSchema>;

export const HostedAttestationSchema = z.object({
  workerId: z.string().min(1),
  /** Independent verifier identity distinct from the implementation worker (`verifierId !== workerId`). */
  verifierId: z.string().min(1).optional(),
  jobId: z.string().min(1),
  leaseGeneration: z.number().int().nonnegative(),
  issuer: z.string().min(1),
  issuedAt: z.string().min(1),
  signatureAlg: z.literal("hmac-sha256"),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export type HostedAttestation = z.infer<typeof HostedAttestationSchema>;

export const JobContextSchema = z.object({
  jobId: z.string().min(1),
  leaseGeneration: z.number().int().nonnegative(),
  workerId: z.string().min(1),
});
export type JobContext = z.infer<typeof JobContextSchema>;

export const VisualCheckResultSchema = z.object({
  id: z.string(),
  label: z.string(),
  mode: z.enum(["idle", "held-control"]),
  controlId: z.string().optional(),
  route: z.string().optional(),
  status: DimensionStatusSchema,
  observedRgbSha256: z.string().nullable(),
  expectedRgbSha256: z.string().nullable(),
  diffShare: z.number().nullable(),
  pausedAnimations: z.array(z.string()),
  screenshotPath: z.string().optional(),
  reason: z.string(),
});
export type VisualCheckResult = z.infer<typeof VisualCheckResultSchema>;

export const BehaviorCheckResultSchema = z.object({
  id: z.string(),
  label: z.string(),
  category: AssertionCategorySchema,
  controlId: z.string().optional(),
  route: z.string().optional(),
  trigger: z.string(),
  status: DimensionStatusSchema,
  expected: z.string(),
  observed: z.string(),
  reason: z.string(),
});
export type BehaviorCheckResult = z.infer<typeof BehaviorCheckResultSchema>;

export const ScopeControlOutcomeSchema = z.object({
  controlId: z.string(),
  label: z.string(),
  role: z.enum(["in-scope", "protected"]),
  status: DimensionStatusSchema,
  expected: z.string(),
  observed: z.string(),
  detail: z.string(),
});
export type ScopeControlOutcome = z.infer<typeof ScopeControlOutcomeSchema>;

export const UntestedConsumerSchema = z.object({
  id: z.string(),
  label: z.string(),
  filePath: z.string(),
  role: z.enum(["in-scope", "protected"]),
  reason: z.string(),
});
export type UntestedConsumer = z.infer<typeof UntestedConsumerSchema>;

export const ScopeCoverageSchema = z.object({
  sampledControlIds: z.array(z.string()),
  totalKnownAffectedConsumers: z.number().int().nonnegative(),
  sampledKnownAffectedConsumers: z.number().int().nonnegative(),
  untestedAffectedConsumers: z.array(UntestedConsumerSchema),
  coverageComplete: z.boolean(),
  note: z.string(),
});
export type ScopeCoverage = z.infer<typeof ScopeCoverageSchema>;

export const RuntimeErrorsSchema = z.object({
  consoleErrors: z.array(z.string()),
  pageErrors: z.array(z.string()),
  failedRequests: z.array(z.string()),
});
export type RuntimeErrors = z.infer<typeof RuntimeErrorsSchema>;

export const EvidenceBindingSchema = z.object({
  approvalId: z.string().min(1),
  approvalHash: z.string().regex(/^[0-9a-f]{64}$/),
  verificationSpecDigest: z.string().regex(/^[0-9a-f]{64}$/),
  repository: z.string().min(1),
  baseRevision: z.string().min(7),
  candidateLabel: z.string().min(1),
  candidateRevision: z.string().min(1),
  /** Exact SHA-256 of the UTF-8 bytes of the emitted worker unified diff (null if no unified diff). */
  patchDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /** Separate SHA-256 for structured fileOverlays bundles (never conflated with patchDigest). */
  overlayBundleDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /** SHA-256 of the verification harness files (changing harness invalidates prior evidence). */
  harnessDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /** SHA-256 of the frozen approved visual baseline specs. */
  approvedBaselinesDigest: z.string().regex(/^[0-9a-f]{64}$/),
  /** Combined SHA-256 over baseRevision, fixtureDigest, harnessDigest, approvedBaselinesDigest, patchDigest, overlayBundleDigest, and approvedTargetFiles. */
  verifiedInputsDigest: z.string().regex(/^[0-9a-f]{64}$/),
  /** Approved allowlist of target repository files (empty when not constrained). */
  approvedTargetFiles: z.array(z.string()),
  /** Independently derived repository files changed by the candidate patch/commit. */
  observedChangedFiles: z.array(z.string()),
  /** Changed files outside `approvedTargetFiles`. */
  unapprovedChangedFiles: z.array(z.string()),
  bundleDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  fixtureId: z.string().min(1),
  fixtureDigest: z.string().regex(/^[0-9a-f]{64}$/),
  acceptanceCriteriaDigest: z.string().regex(/^[0-9a-f]{64}$/),
  jobContext: JobContextSchema.optional(),
});
export type EvidenceBinding = z.infer<typeof EvidenceBindingSchema>;

export const EvidenceProvenanceSchema = z.object({
  /** Explicitly labels whether this run claims to be local, hosted, or simulated. */
  environment: EvidenceEnvironmentSchema,
  /**
   * Trust classification derived from verified worker attestation — never from a raw CLI flag.
   * A local run passing `--env hosted` without a valid worker attestation stays `untrusted-local`.
   */
  executionTrust: ExecutionTrustSchema,
  runner: z.string().min(1),
  browserVersion: z.string().nullable(),
  builtFromGitTree: z.boolean(),
  independentCleanBuild: z.boolean(),
  previewOverridesStripped: z.boolean(),
  previewOverridesDetectedAtRuntime: z.boolean(),
  executedAt: z.string().min(1),
  durationMs: z.number().nonnegative(),
  hostedAttestation: HostedAttestationSchema.optional(),
});
export type EvidenceProvenance = z.infer<typeof EvidenceProvenanceSchema>;

export const VerificationReportSchema = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  scopeKind: ScopeKindSchema,
  scopeSummary: z.string(),
  overall: DimensionStatusSchema,
  visual: z.object({
    status: DimensionStatusSchema,
    summary: z.string(),
    checks: z.array(VisualCheckResultSchema),
  }),
  behavior: z.object({
    status: DimensionStatusSchema,
    summary: z.string(),
    checks: z.array(BehaviorCheckResultSchema),
  }),
  scope: z.object({
    status: DimensionStatusSchema,
    summary: z.string(),
    intendedChanges: z.array(ScopeControlOutcomeSchema),
    unintendedChanges: z.array(ScopeControlOutcomeSchema),
    unverifiedControls: z.array(ScopeControlOutcomeSchema),
    coverage: ScopeCoverageSchema,
  }),
  runtimeErrors: RuntimeErrorsSchema,
  binding: EvidenceBindingSchema,
  provenance: EvidenceProvenanceSchema,
  acceptanceCriteriaMarkdown: z.string(),
  staleReasons: z.array(z.string()).default([]),
});
export type VerificationReport = z.infer<typeof VerificationReportSchema>;

/**
 * Strict rollup rule:
 * - Any failure fails the dimension/overall verdict.
 * - Missing or unverified checks CANNOT pass; they force "unverified".
 * - Only when every required check passes does the dimension pass.
 */
export function rollupStatus(statuses: DimensionStatus[]): DimensionStatus {
  if (statuses.length === 0) return "unverified";
  if (statuses.some((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "unverified")) return "unverified";
  return "passed";
}

/**
 * Canonical payload signed by a hosted cloud worker.
 * Covers the COMPLETE verification evidence: every individual visual check, behavior check,
 * scope outcome, consumer coverage, runtime errors, bindings, stale reasons, and provenance flags.
 * Emptying or modifying ANY observation invalidates the signature immediately.
 */
function completeAttestationPayload(
  report: VerificationReport,
  meta: Omit<HostedAttestation, "signature">,
): string {
  return stableSerialize({
    schemaVersion: report.schemaVersion,
    scopeKind: report.scopeKind,
    scopeSummary: report.scopeSummary,
    overall: report.overall,
    visual: report.visual,
    behavior: report.behavior,
    scope: report.scope,
    runtimeErrors: report.runtimeErrors,
    binding: report.binding,
    staleReasons: report.staleReasons,
    provenanceCore: {
      runner: report.provenance.runner,
      browserVersion: report.provenance.browserVersion,
      builtFromGitTree: report.provenance.builtFromGitTree,
      independentCleanBuild: report.provenance.independentCleanBuild,
      previewOverridesStripped: report.provenance.previewOverridesStripped,
      previewOverridesDetectedAtRuntime: report.provenance.previewOverridesDetectedAtRuntime,
    },
    attestationMeta: meta,
  });
}

/**
 * Signs the complete verification report inside a trusted hosted cloud worker so receivers can
 * distinguish genuine hosted execution from a local CLI run and detect any post-signing edits.
 */
export function signHostedAttestation(
  report: VerificationReport,
  params: {
    workerId: string;
    verifierId?: string;
    jobId: string;
    leaseGeneration: number;
    issuer: string;
    secret: string;
  },
): VerificationReport {
  const effectiveVerifierId = params.verifierId ?? params.issuer;
  const boundReport: VerificationReport = {
    ...report,
    binding: {
      ...report.binding,
      jobContext: {
        jobId: params.jobId,
        leaseGeneration: params.leaseGeneration,
        workerId: params.workerId,
      },
    },
  };
  const meta: Omit<HostedAttestation, "signature"> = {
    workerId: params.workerId,
    verifierId: effectiveVerifierId,
    jobId: params.jobId,
    leaseGeneration: params.leaseGeneration,
    issuer: params.issuer,
    issuedAt: new Date().toISOString(),
    signatureAlg: "hmac-sha256",
  };
  const signature = createHmac("sha256", params.secret)
    .update(completeAttestationPayload(boundReport, meta))
    .digest("hex");
  return {
    ...boundReport,
    provenance: {
      ...boundReport.provenance,
      environment: "hosted",
      executionTrust: "attested-hosted",
      hostedAttestation: { ...meta, signature },
    },
  };
}

export function verifyHostedAttestationSignature(report: VerificationReport, secret: string): boolean {
  const att = report.provenance.hostedAttestation;
  if (!att) return false;
  if (
    report.binding.jobContext &&
    (report.binding.jobContext.jobId !== att.jobId ||
      report.binding.jobContext.leaseGeneration !== att.leaseGeneration ||
      report.binding.jobContext.workerId !== att.workerId)
  ) {
    return false;
  }
  const { signature, ...meta } = att;
  const expected = createHmac("sha256", secret)
    .update(completeAttestationPayload(report, meta))
    .digest("hex");
  const a = Buffer.from(signature, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type BindingValidationExpectation = {
  expectedApprovalId: string;
  expectedApprovalHash: string;
  expectedVerificationSpecDigest?: string;
  expectedFixtureDigest?: string;
  expectedHarnessDigest?: string | null;
  expectedBaselinesDigest?: string;
  expectedVerifiedInputsDigest?: string;
  expectedCandidateRevision?: string;
  expectedPatchDigest?: string | null;
  expectedOverlayBundleDigest?: string | null;
  /** Optional approved decision to verify every required visual, behavior, and scope observation is present. */
  expectedDecision?: LiveComponentDecision;
  /** Optional worker job/lease freshness expectations. */
  expectedJobId?: string;
  expectedWorkerId?: string;
  expectedLeaseGeneration?: number;
  revokedJobIds?: string[];
  allowSimulated?: boolean;
  /** When true, requires clean build provenance (`independentCleanBuild && builtFromGitTree`). */
  requireCleanGitBuild?: boolean;
  /**
   * When true, requires a cryptographically verified hosted attestation signed by
   * `trustedWorkerSecret` with an independent verifier identity (`verifierId !== workerId`).
   * A local CLI run labeled `--env hosted` is strictly rejected.
   */
  requireTrustedHosted?: boolean;
  trustedWorkerSecret?: string;
};

export type BindingValidationReasonCode =
  | "INVALID_REPORT"
  | "MISSING_AUTHORITATIVE_EXPECTATIONS"
  | "APPROVAL_ID_MISMATCH"
  | "STALE_APPROVAL_HASH"
  | "STALE_SPEC_DIGEST"
  | "FIXTURE_DIGEST_MISMATCH"
  | "HARNESS_DIGEST_MISMATCH"
  | "BASELINES_DIGEST_MISMATCH"
  | "VERIFIED_INPUTS_MISMATCH"
  | "STALE_CANDIDATE_REVISION"
  | "STALE_PATCH_DIGEST"
  | "STALE_OVERLAY_DIGEST"
  | "UNAPPROVED_CHANGED_FILES"
  | "STALE_JOB_ID"
  | "STALE_WORKER_ID"
  | "STALE_LEASE_GENERATION"
  | "JOB_REVOKED"
  | "VERIFIER_WORKER_IDENTITY_COLLISION"
  | "SIMULATED_EVIDENCE_REJECTED"
  | "UNTRUSTED_HOSTED_CLAIM"
  | "UNSAFE_BUILD_PROVENANCE"
  | "PREVIEW_OVERRIDES_PRESENT"
  | "MISSING_REQUIRED_OBSERVATIONS"
  | "DUPLICATE_OBSERVATIONS"
  | "CONTRADICTORY_OBSERVATIONS"
  | "OBSERVATION_ROLLUP_MISMATCH"
  | "INCOMPLETE_EVIDENCE_CANNOT_PASS";

export type BindingValidationResult =
  | { ok: true }
  | {
      ok: false;
      reasons: Array<{
        code: BindingValidationReasonCode;
        message: string;
      }>;
    };

/**
 * Validates that verification evidence is:
 * 1. Bound to the exact current approval, spec, fixture, harness, baselines, verified inputs, candidate revision, patchDigest, overlayBundleDigest, job, worker, and lease.
 * 2. Free of unapproved changed files, preview overrides, unsafe build provenance, or stale/revoked worker jobs & leases.
 * 3. Internally consistent: zero duplicate or contradictory observations; visual, behavior, target-effect, and protected-invariant observations roll up honestly to visual/behavior/scope/overall.
 * 4. Cryptographically attested over COMPLETE evidence with independent verifier identity when `requireTrustedHosted` is set.
 */
export function validateEvidenceBinding(
  rawReport: unknown,
  expected: BindingValidationExpectation,
): BindingValidationResult {
  const parsed = VerificationReportSchema.safeParse(rawReport);
  if (!parsed.success) {
    return {
      ok: false,
      reasons: [
        {
          code: "INVALID_REPORT",
          message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      ],
    };
  }
  const report = parsed.data;
  const reasons: Extract<BindingValidationResult, { ok: false }>["reasons"] = [];

  if (report.binding.approvalId !== expected.expectedApprovalId) {
    reasons.push({
      code: "APPROVAL_ID_MISMATCH",
      message: `Evidence is bound to approval "${report.binding.approvalId}", expected "${expected.expectedApprovalId}".`,
    });
  }
  if (report.binding.approvalHash !== expected.expectedApprovalHash) {
    reasons.push({
      code: "STALE_APPROVAL_HASH",
      message: `Stale approval hash: evidence has "${report.binding.approvalHash}", current approval is "${expected.expectedApprovalHash}".`,
    });
  }
  if (
    expected.expectedVerificationSpecDigest !== undefined &&
    report.binding.verificationSpecDigest !== expected.expectedVerificationSpecDigest
  ) {
    reasons.push({
      code: "STALE_SPEC_DIGEST",
      message: `Verification spec digest mismatch: evidence has "${report.binding.verificationSpecDigest}", expected "${expected.expectedVerificationSpecDigest}".`,
    });
  }
  if (
    expected.expectedFixtureDigest !== undefined &&
    report.binding.fixtureDigest !== expected.expectedFixtureDigest
  ) {
    reasons.push({
      code: "FIXTURE_DIGEST_MISMATCH",
      message: `Fixture changed: evidence tested fixture digest "${report.binding.fixtureDigest}", expected "${expected.expectedFixtureDigest}".`,
    });
  }
  if (
    expected.expectedHarnessDigest !== undefined &&
    report.binding.harnessDigest !== expected.expectedHarnessDigest
  ) {
    reasons.push({
      code: "HARNESS_DIGEST_MISMATCH",
      message: `Harness changed: evidence tested harness digest "${report.binding.harnessDigest ?? "null"}", expected "${expected.expectedHarnessDigest ?? "null"}".`,
    });
  }
  if (
    expected.expectedBaselinesDigest !== undefined &&
    report.binding.approvedBaselinesDigest !== expected.expectedBaselinesDigest
  ) {
    reasons.push({
      code: "BASELINES_DIGEST_MISMATCH",
      message: `Approved baselines changed: evidence has "${report.binding.approvedBaselinesDigest}", expected "${expected.expectedBaselinesDigest}".`,
    });
  }
  if (
    expected.expectedVerifiedInputsDigest !== undefined &&
    report.binding.verifiedInputsDigest !== expected.expectedVerifiedInputsDigest
  ) {
    reasons.push({
      code: "VERIFIED_INPUTS_MISMATCH",
      message: `Verified inputs digest changed: evidence has "${report.binding.verifiedInputsDigest}", expected "${expected.expectedVerifiedInputsDigest}".`,
    });
  }
  if (
    expected.expectedCandidateRevision !== undefined &&
    report.binding.candidateRevision !== expected.expectedCandidateRevision
  ) {
    reasons.push({
      code: "STALE_CANDIDATE_REVISION",
      message: `Stale candidate revision: evidence tested "${report.binding.candidateRevision}", current candidate is "${expected.expectedCandidateRevision}".`,
    });
  }
  if (
    expected.expectedPatchDigest !== undefined &&
    report.binding.patchDigest !== expected.expectedPatchDigest
  ) {
    reasons.push({
      code: "STALE_PATCH_DIGEST",
      message: `Stale candidate patch digest: evidence has "${report.binding.patchDigest ?? "null"}", expected "${expected.expectedPatchDigest ?? "null"}".`,
    });
  }
  if (
    expected.expectedOverlayBundleDigest !== undefined &&
    report.binding.overlayBundleDigest !== expected.expectedOverlayBundleDigest
  ) {
    reasons.push({
      code: "STALE_OVERLAY_DIGEST",
      message: `Stale overlay bundle digest: evidence has "${report.binding.overlayBundleDigest ?? "null"}", expected "${expected.expectedOverlayBundleDigest ?? "null"}".`,
    });
  }
  const normalizeFilePath = (p: string) =>
    p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
  const trustedTargetFiles = (
    expected.expectedDecision?.sourceIdentity.approvedTargetFiles &&
    expected.expectedDecision.sourceIdentity.approvedTargetFiles.length > 0
      ? expected.expectedDecision.sourceIdentity.approvedTargetFiles
      : report.binding.approvedTargetFiles
  )
    .map(normalizeFilePath)
    .filter(Boolean);
  const trustedTargetSet = new Set(trustedTargetFiles);
  const derivedUnapprovedFiles =
    trustedTargetFiles.length > 0
      ? report.binding.observedChangedFiles
          .map(normalizeFilePath)
          .filter((f) => f.length > 0 && !trustedTargetSet.has(f))
      : [];
  const allUnapprovedFiles = [
    ...new Set([...report.binding.unapprovedChangedFiles, ...derivedUnapprovedFiles]),
  ];
  if (allUnapprovedFiles.length > 0) {
    reasons.push({
      code: "UNAPPROVED_CHANGED_FILES",
      message: `Candidate modified files outside approved targets: ${allUnapprovedFiles.join(", ")}.`,
    });
  }

  // Job, worker, & lease freshness / revocation checks
  const effectiveJobId = report.binding.jobContext?.jobId ?? report.provenance.hostedAttestation?.jobId;
  const effectiveWorkerId = report.binding.jobContext?.workerId ?? report.provenance.hostedAttestation?.workerId;
  const effectiveLease =
    report.binding.jobContext?.leaseGeneration ?? report.provenance.hostedAttestation?.leaseGeneration;
  if (expected.revokedJobIds && effectiveJobId && expected.revokedJobIds.includes(effectiveJobId)) {
    reasons.push({
      code: "JOB_REVOKED",
      message: `Evidence was produced by revoked job "${effectiveJobId}".`,
    });
  }
  if (expected.expectedJobId !== undefined && effectiveJobId !== expected.expectedJobId) {
    reasons.push({
      code: "STALE_JOB_ID",
      message: `Stale job ID: evidence has "${effectiveJobId ?? "none"}", expected "${expected.expectedJobId}".`,
    });
  }
  if (expected.expectedWorkerId !== undefined && effectiveWorkerId !== expected.expectedWorkerId) {
    reasons.push({
      code: "STALE_WORKER_ID",
      message: `Worker ID mismatch: evidence has "${effectiveWorkerId ?? "none"}", expected "${expected.expectedWorkerId}".`,
    });
  }
  if (
    expected.expectedLeaseGeneration !== undefined &&
    effectiveLease !== expected.expectedLeaseGeneration
  ) {
    reasons.push({
      code: "STALE_LEASE_GENERATION",
      message: `Stale worker lease generation: evidence has ${effectiveLease ?? "none"}, expected ${expected.expectedLeaseGeneration}.`,
    });
  }

  if (!expected.allowSimulated && report.provenance.environment === "simulated") {
    reasons.push({
      code: "SIMULATED_EVIDENCE_REJECTED",
      message: "Simulated evidence cannot satisfy production or PR verification.",
    });
  }
  if (expected.requireTrustedHosted) {
    const att = report.provenance.hostedAttestation;
    const validAttestation =
      report.provenance.environment === "hosted" &&
      report.provenance.executionTrust === "attested-hosted" &&
      Boolean(expected.trustedWorkerSecret) &&
      verifyHostedAttestationSignature(report, expected.trustedWorkerSecret!);
    if (!validAttestation) {
      reasons.push({
        code: "UNTRUSTED_HOSTED_CLAIM",
        message: `Report cannot be accepted as a trusted hosted cloud result (environment="${report.provenance.environment}", executionTrust="${report.provenance.executionTrust}", attestation=${att ? "invalid-or-unverified" : "absent"}).`,
      });
    } else if (att) {
      const verifierIdentity = att.verifierId ?? att.issuer;
      if (verifierIdentity === att.workerId) {
        reasons.push({
          code: "VERIFIER_WORKER_IDENTITY_COLLISION",
          message: `Verifier identity "${verifierIdentity}" must be independent of workerId "${att.workerId}".`,
        });
      }
    }
  }
  if (
    (expected.requireTrustedHosted || expected.requireCleanGitBuild) &&
    (!report.provenance.independentCleanBuild || !report.provenance.builtFromGitTree)
  ) {
    reasons.push({
      code: "UNSAFE_BUILD_PROVENANCE",
      message: `Clean Git-tree build provenance is required (independentCleanBuild=${String(report.provenance.independentCleanBuild)}, builtFromGitTree=${String(report.provenance.builtFromGitTree)}).`,
    });
  }
  if (!report.provenance.previewOverridesStripped || report.provenance.previewOverridesDetectedAtRuntime) {
    reasons.push({
      code: "PREVIEW_OVERRIDES_PRESENT",
      message: "Candidate was not verified in a clean build with preview overrides stripped.",
    });
  }

  // Validate internal observation integrity: no empty checks, no duplicate IDs, no contradictions, honest rollups.
  const expectedVisualSpecById = new Map(
    (expected.expectedDecision?.visualExpectations ?? []).map((v) => [v.id, v]),
  );
  const seenVisualIds = new Set<string>();
  for (const check of report.visual.checks) {
    if (seenVisualIds.has(check.id)) {
      reasons.push({
        code: "DUPLICATE_OBSERVATIONS",
        message: `Duplicate visual check ID "${check.id}".`,
      });
    }
    seenVisualIds.add(check.id);
    if (check.status === "passed" && (!check.expectedRgbSha256 || !check.observedRgbSha256)) {
      reasons.push({
        code: "CONTRADICTORY_OBSERVATIONS",
        message: `Visual check "${check.id}" claims "passed" without both expectedRgbSha256 and observedRgbSha256.`,
      });
    } else if (check.status === "passed" && check.expectedRgbSha256 && check.observedRgbSha256) {
      const maxDiff = expectedVisualSpecById.get(check.id)?.maxDiffShare ?? 0;
      const digestDiffers = check.observedRgbSha256 !== check.expectedRgbSha256;
      const diffExceeds = check.diffShare !== null && check.diffShare > maxDiff;
      if (diffExceeds || (digestDiffers && (check.diffShare === null || check.diffShare > maxDiff))) {
        reasons.push({
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Visual check "${check.id}" claims "passed" despite digest/diff mismatch (diffShare=${String(check.diffShare)}, maxDiffShare=${maxDiff}).`,
        });
      }
    }
  }
  if (report.visual.checks.length === 0) {
    reasons.push({
      code: "MISSING_REQUIRED_OBSERVATIONS",
      message: "Visual checks array is empty; missing observations cannot be accepted.",
    });
  } else {
    const recomputedVisual = rollupStatus(report.visual.checks.map((c) => c.status));
    if (recomputedVisual !== report.visual.status) {
      reasons.push({
        code: "OBSERVATION_ROLLUP_MISMATCH",
        message: `Visual status "${report.visual.status}" contradicts check observations (recomputed "${recomputedVisual}").`,
      });
    }
  }

  const expectedBehaviorSpecById = new Map(
    (expected.expectedDecision?.behaviorAssertions ?? []).map((b) => [b.id, b]),
  );
  const extractFirstNumeric = (raw: string): number | null => {
    const m = /-?\d+(?:\.\d+)?/.exec(raw);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : null;
  };
  const seenBehaviorIds = new Set<string>();
  for (const check of report.behavior.checks) {
    if (seenBehaviorIds.has(check.id)) {
      reasons.push({
        code: "DUPLICATE_OBSERVATIONS",
        message: `Duplicate behavior check ID "${check.id}".`,
      });
    }
    seenBehaviorIds.add(check.id);
    if (check.status === "passed") {
      const spec = expectedBehaviorSpecById.get(check.id);
      const obs = check.observed.trim();
      const expStr = check.expected.trim();
      if (spec) {
        const m = spec.measurement;
        if (m.kind === "css-scale") {
          if (m.expected === "none") {
            const n = extractFirstNumeric(obs);
            if (obs.toLowerCase() !== "none" && (n === null || Math.abs(n - 1) > 0.005)) {
              reasons.push({
                code: "CONTRADICTORY_OBSERVATIONS",
                message: `Behavior check "${check.id}" claims "passed" but observed "${obs}" contradicts expected "none".`,
              });
            }
          } else {
            const n = extractFirstNumeric(obs);
            const tol = m.tolerance ?? 0.015;
            if (n === null || Math.abs(n - m.expected) > tol) {
              reasons.push({
                code: "CONTRADICTORY_OBSERVATIONS",
                message: `Behavior check "${check.id}" claims "passed" but observed "${obs}" is outside ${m.expected} ± ${tol}.`,
              });
            }
          }
        } else if (m.kind === "attribute" || m.kind === "css-property") {
          const exp = (m.expected ?? "").trim();
          if (obs !== exp) {
            reasons.push({
              code: "CONTRADICTORY_OBSERVATIONS",
              message: `Behavior check "${check.id}" claims "passed" but observed "${obs}" !== expected "${exp}".`,
            });
          }
        } else if (m.kind === "focusable") {
          if (obs !== String(m.expected)) {
            reasons.push({
              code: "CONTRADICTORY_OBSERVATIONS",
              message: `Behavior check "${check.id}" claims "passed" but observed "${obs}" !== expected "${String(m.expected)}".`,
            });
          }
        } else if (m.kind === "activation-count-delta") {
          const n = extractFirstNumeric(obs);
          if (n === null || n !== m.expected) {
            reasons.push({
              code: "CONTRADICTORY_OBSERVATIONS",
              message: `Behavior check "${check.id}" claims "passed" but observed "${obs}" !== expected ${m.expected}.`,
            });
          }
        }
      } else if (expStr && obs) {
        const expNum = /^-?\d+(?:\.\d+)?$/.test(expStr) ? Number(expStr) : null;
        const obsNum = /^-?\d+(?:\.\d+)?$/.test(obs) ? Number(obs) : null;
        if (expNum !== null && obsNum !== null && Math.abs(obsNum - expNum) > 0.015) {
          reasons.push({
            code: "CONTRADICTORY_OBSERVATIONS",
            message: `Behavior check "${check.id}" claims "passed" but observed ${obsNum} contradicts expected ${expNum}.`,
          });
        }
      }
    }
  }
  if (report.behavior.checks.length === 0) {
    reasons.push({
      code: "MISSING_REQUIRED_OBSERVATIONS",
      message: "Behavior checks array is empty; missing observations cannot be accepted.",
    });
  } else {
    const coreChecks = report.behavior.checks.filter(
      (c) => c.category !== "protected-invariant" && c.category !== "target-effect",
    );
    const dimChecks = coreChecks.length > 0 ? coreChecks : report.behavior.checks;
    const recomputedBehavior = rollupStatus(dimChecks.map((c) => c.status));
    const totalRuntimeErrors =
      report.runtimeErrors.pageErrors.length +
      report.runtimeErrors.consoleErrors.length +
      report.runtimeErrors.failedRequests.length;
    if (recomputedBehavior !== report.behavior.status) {
      reasons.push({
        code: "OBSERVATION_ROLLUP_MISMATCH",
        message: `Behavior status "${report.behavior.status}" contradicts check observations (recomputed "${recomputedBehavior}").`,
      });
    }
    if (report.behavior.status === "passed" && totalRuntimeErrors > 0) {
      reasons.push({
        code: "OBSERVATION_ROLLUP_MISMATCH",
        message: `Behavior status is "passed" despite ${totalRuntimeErrors} recorded runtime error(s).`,
      });
    }
  }

  // Recompute target-effect and protected-invariant outcomes directly from actual observations.
  const targetEffectChecks = report.behavior.checks.filter((c) => c.category === "target-effect");
  const protectedInvariantChecks = report.behavior.checks.filter((c) => c.category === "protected-invariant");

  const unintendedControlIds = new Set(report.scope.unintendedChanges.map((u) => u.controlId));
  for (const pCheck of protectedInvariantChecks) {
    if (pCheck.status === "failed" && pCheck.controlId && !unintendedControlIds.has(pCheck.controlId)) {
      reasons.push({
        code: "CONTRADICTORY_OBSERVATIONS",
        message: `Protected check "${pCheck.id}" (control "${pCheck.controlId}") failed, but scope.unintendedChanges does not record it.`,
      });
    }
  }
  for (const tCheck of targetEffectChecks) {
    if (tCheck.status === "failed" && tCheck.controlId) {
      const matchingIntended = report.scope.intendedChanges.find((c) => c.controlId === tCheck.controlId);
      if (matchingIntended && matchingIntended.status === "passed") {
        reasons.push({
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Target-effect check "${tCheck.id}" (control "${tCheck.controlId}") failed, contradicting scope.intendedChanges status "passed".`,
        });
      }
    }
  }

  const scopeStatuses: DimensionStatus[] = [
    ...report.scope.intendedChanges.map((c) => c.status),
    ...report.scope.unintendedChanges.map(() => "failed" as const),
    ...report.scope.unverifiedControls.map(() => "unverified" as const),
    ...targetEffectChecks.map((c) => c.status),
    ...protectedInvariantChecks.map((c) => c.status),
  ];
  if (report.binding.unapprovedChangedFiles.length > 0) {
    scopeStatuses.push("failed");
  }
  if (scopeStatuses.length === 0) {
    reasons.push({
      code: "MISSING_REQUIRED_OBSERVATIONS",
      message: "Scope outcomes are empty; missing scope observations cannot be accepted.",
    });
  } else {
    const recomputedScope = rollupStatus(scopeStatuses);
    if (report.scope.status !== recomputedScope) {
      reasons.push({
        code: "OBSERVATION_ROLLUP_MISMATCH",
        message: `Scope status "${report.scope.status}" contradicts target/protected observations (recomputed "${recomputedScope}").`,
      });
    }
  }

  // Validate every required observation declared by the approved decision is present and consistent.
  if (expected.expectedDecision) {
    const dec = expected.expectedDecision;
    const expectedSpecDigest = computeVerificationSpecDigest(dec);
    if (report.binding.verificationSpecDigest !== expectedSpecDigest) {
      reasons.push({
        code: "STALE_SPEC_DIGEST",
        message: `Report verificationSpecDigest (${report.binding.verificationSpecDigest}) does not match expectedDecision spec digest (${expectedSpecDigest}).`,
      });
    }
    const expectedBaseDigest = computeApprovedBaselinesDigest(dec);
    if (report.binding.approvedBaselinesDigest !== expectedBaseDigest) {
      reasons.push({
        code: "BASELINES_DIGEST_MISMATCH",
        message: `Report approvedBaselinesDigest (${report.binding.approvedBaselinesDigest}) does not match decision baselines (${expectedBaseDigest}).`,
      });
    }
    const visualById = new Map(report.visual.checks.map((c) => [c.id, c]));
    for (const v of dec.visualExpectations) {
      const obs = visualById.get(v.id);
      if (!obs) {
        reasons.push({
          code: "MISSING_REQUIRED_OBSERVATIONS",
          message: `Missing required visual observation "${v.id}" declared in approved decision.`,
        });
      } else if (v.expectedRgbSha256 && obs.expectedRgbSha256 !== v.expectedRgbSha256) {
        reasons.push({
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Visual check "${v.id}" used expectedRgbSha256 "${obs.expectedRgbSha256 ?? "null"}", expected "${v.expectedRgbSha256}".`,
        });
      }
    }
    const behaviorById = new Map(report.behavior.checks.map((c) => [c.id, c]));
    for (const b of dec.behaviorAssertions) {
      const obs = behaviorById.get(b.id);
      if (!obs) {
        reasons.push({
          code: "MISSING_REQUIRED_OBSERVATIONS",
          message: `Missing required behavior observation "${b.id}" declared in approved decision.`,
        });
      } else if (obs.category !== b.category || obs.controlId !== b.controlId) {
        reasons.push({
          code: "CONTRADICTORY_OBSERVATIONS",
          message: `Behavior check "${b.id}" metadata (category="${obs.category}", controlId="${obs.controlId ?? ""}") contradicts approved assertion (category="${b.category}", controlId="${b.controlId ?? ""}").`,
        });
      }
    }
    const observedScopeIds = new Set([
      ...report.scope.intendedChanges.map((c) => c.controlId),
      ...report.scope.unintendedChanges.map((c) => c.controlId),
      ...report.scope.unverifiedControls.map((c) => c.controlId),
      ...report.scope.coverage.sampledControlIds,
    ]);
    for (const controlId of [...dec.scope.inScopeControlIds, ...dec.scope.protectedControlIds]) {
      if (!observedScopeIds.has(controlId)) {
        reasons.push({
          code: "MISSING_REQUIRED_OBSERVATIONS",
          message: `Missing required scope observation for control "${controlId}".`,
        });
      }
    }
  }

  const recomputedOverall = rollupStatus([report.visual.status, report.behavior.status, report.scope.status]);
  if (report.overall === "passed" && (recomputedOverall !== "passed" || report.staleReasons.length > 0)) {
    reasons.push({
      code: "INCOMPLETE_EVIDENCE_CANNOT_PASS",
      message: `Report claims overall "passed", but dimension statuses are visual=${report.visual.status}, behavior=${report.behavior.status}, scope=${report.scope.status}, staleReasons=${report.staleReasons.length}.`,
    });
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

export type GitHubCheckPayload = {
  name: string;
  conclusion: "success" | "failure" | "neutral";
  title: string;
  summary: string;
  provenanceLabel: EvidenceEnvironment;
  executionTrust: ExecutionTrust;
  binding: {
    approvalId: string;
    approvalHash: string;
    verificationSpecDigest: string;
    candidateRevision: string;
    patchDigest: string | null;
    overlayBundleDigest: string | null;
    fixtureDigest: string;
    harnessDigest: string | null;
    approvedBaselinesDigest: string;
    verifiedInputsDigest: string;
    observedChangedFiles: string[];
    unapprovedChangedFiles: string[];
  };
  dimensions: {
    visual: DimensionStatus;
    behavior: DimensionStatus;
    scope: DimensionStatus;
  };
  coverage: ScopeCoverage;
  annotations: Array<{
    level: "failure" | "warning" | "notice";
    dimension: "visual" | "behavior" | "scope" | "runtime";
    message: string;
  }>;
};

/**
 * Formats a compact GitHub Check Run / PR summary payload suitable for cloud workers and CI.
 */
export function formatGitHubCheckRun(report: VerificationReport): GitHubCheckPayload {
  const conclusion =
    report.overall === "passed" ? "success" : report.overall === "failed" ? "failure" : "neutral";

  const annotations: GitHubCheckPayload["annotations"] = [];
  for (const check of report.visual.checks) {
    if (check.status !== "passed") {
      annotations.push({
        level: check.status === "failed" ? "failure" : "warning",
        dimension: "visual",
        message: `${check.label}: ${check.reason}`,
      });
    }
  }
  for (const check of report.behavior.checks) {
    if (check.status !== "passed") {
      annotations.push({
        level: check.status === "failed" ? "failure" : "warning",
        dimension: "behavior",
        message: `${check.label}: ${check.reason}`,
      });
    }
  }
  for (const leak of report.scope.unintendedChanges) {
    annotations.push({
      level: "failure",
      dimension: "scope",
      message: `Unintended change on ${leak.label} (${leak.controlId}): expected ${leak.expected}, observed ${leak.observed}`,
    });
  }
  for (const file of report.binding.unapprovedChangedFiles) {
    annotations.push({
      level: "failure",
      dimension: "scope",
      message: `Unapproved changed file outside targetFiles: ${file}`,
    });
  }
  for (const missing of report.scope.unverifiedControls) {
    annotations.push({
      level: "warning",
      dimension: "scope",
      message: `Unverified scope control ${missing.label} (${missing.controlId}): ${missing.detail}`,
    });
  }
  for (const untested of report.scope.coverage.untestedAffectedConsumers) {
    annotations.push({
      level: "notice",
      dimension: "scope",
      message: `Untested affected use outside fixture: ${untested.label} (${untested.filePath}) — ${untested.reason}`,
    });
  }
  for (const err of [...report.runtimeErrors.pageErrors, ...report.runtimeErrors.consoleErrors]) {
    annotations.push({
      level: "failure",
      dimension: "runtime",
      message: err,
    });
  }

  const summaryLines = [
    `### Studio OS · Independent Live Component Verification`,
    "",
    `| Dimension | Verdict | Detail |`,
    `| --- | --- | --- |`,
    `| **Visual fidelity** | \`${report.visual.status}\` | ${report.visual.summary} |`,
    `| **Behavior** | \`${report.behavior.status}\` | ${report.behavior.summary} |`,
    `| **Scope** | \`${report.scope.status}\` | ${report.scope.summary} |`,
    "",
    `- **Decision:** ${report.scopeSummary} (\`${report.binding.approvalId}\` · \`${report.binding.approvalHash.slice(0, 12)}\`)`,
    `- **Candidate:** \`${report.binding.candidateLabel}\` (\`${report.binding.candidateRevision}\`${
      report.binding.patchDigest ? ` · patchDigest \`${report.binding.patchDigest.slice(0, 12)}\`` : ""
    }${
      report.binding.overlayBundleDigest ? ` · overlayBundleDigest \`${report.binding.overlayBundleDigest.slice(0, 12)}\`` : ""
    })`,
    `- **Changed files (derived):** ${report.binding.observedChangedFiles.length > 0 ? report.binding.observedChangedFiles.map((f) => `\`${f}\``).join(", ") : "(none)"}`,
    `- **Scope coverage:** ${report.scope.coverage.note}`,
    `- **Evidence provenance:** \`${report.provenance.environment}\` (\`${report.provenance.executionTrust}\`) · git tree build: \`${report.provenance.builtFromGitTree}\` · preview overrides stripped: \`${report.provenance.previewOverridesStripped}\``,
  ];

  if (report.scope.unintendedChanges.length > 0) {
    summaryLines.push(
      "",
      "#### Unintended changes detected outside approved scope",
      ...report.scope.unintendedChanges.map(
        (u) => `- **${u.label}** (\`${u.controlId}\`): expected \`${u.expected}\`, observed \`${u.observed}\` — ${u.detail}`,
      ),
    );
  }

  if (report.scope.coverage.untestedAffectedConsumers.length > 0) {
    summaryLines.push(
      "",
      "#### Other affected uses not tested in this fixture",
      ...report.scope.coverage.untestedAffectedConsumers.map(
        (u) => `- **${u.label}** (\`${u.filePath}\`, role \`${u.role}\`): ${u.reason}`,
      ),
    );
  }

  return {
    name: "Studio OS / Live Component Verification",
    conclusion,
    title: `${report.overall.toUpperCase()} — visual: ${report.visual.status}, behavior: ${report.behavior.status}, scope: ${report.scope.status}`,
    summary: summaryLines.join("\n"),
    provenanceLabel: report.provenance.environment,
    executionTrust: report.provenance.executionTrust,
    binding: {
      approvalId: report.binding.approvalId,
      approvalHash: report.binding.approvalHash,
      verificationSpecDigest: report.binding.verificationSpecDigest,
      candidateRevision: report.binding.candidateRevision,
      patchDigest: report.binding.patchDigest,
      overlayBundleDigest: report.binding.overlayBundleDigest,
      fixtureDigest: report.binding.fixtureDigest,
      harnessDigest: report.binding.harnessDigest,
      approvedBaselinesDigest: report.binding.approvedBaselinesDigest,
      verifiedInputsDigest: report.binding.verifiedInputsDigest,
      observedChangedFiles: report.binding.observedChangedFiles,
      unapprovedChangedFiles: report.binding.unapprovedChangedFiles,
    },
    dimensions: {
      visual: report.visual.status,
      behavior: report.behavior.status,
      scope: report.scope.status,
    },
    coverage: report.scope.coverage,
    annotations,
  };
}

export type TrustedHostedCheckExpectation = {
  expectedApprovalId: string;
  expectedApprovalHash: string;
  expectedDecision: LiveComponentDecision;
  expectedVerificationSpecDigest: string;
  expectedFixtureDigest: string;
  /** Explicit 64-hex digest or explicit `null` when no harness was used. `undefined` is rejected. */
  expectedHarnessDigest: string | null;
  expectedBaselinesDigest: string;
  expectedVerifiedInputsDigest: string;
  expectedCandidateRevision: string;
  /** Explicit 64-hex digest or explicit `null`. `undefined` is rejected. */
  expectedPatchDigest: string | null;
  /** Explicit 64-hex digest or explicit `null`. `undefined` is rejected. */
  expectedOverlayBundleDigest: string | null;
  expectedJobId: string;
  expectedWorkerId: string;
  expectedLeaseGeneration: number;
  revokedJobIds: string[];
  trustedWorkerSecret: string;
};

export type TrustedHostedCheckPublishResult =
  | { ok: true; readyToPublish: true; published: false; payload: GitHubCheckPayload }
  | {
      ok: false;
      readyToPublish: false;
      published: false;
      reasons: Array<{ code: BindingValidationReasonCode; message: string }>;
      rejectedPayload: Pick<GitHubCheckPayload, "name" | "conclusion" | "title" | "summary" | "annotations">;
    };

/**
 * Payload preparation gate for hosted PR checks:
 * - Requires EVERY authoritative expectation explicitly (absent `undefined` vs explicit `null` are distinct).
 * - NEVER fills expected values from the report being evaluated.
 * - Requires complete trusted hosted validation, clean Git-tree build provenance, and independent verifier identity.
 * - Keeps payload preparation (`readyToPublish: true, published: false`) strictly separate from external publication.
 */
export function prepareTrustedHostedCheckRun(
  rawReport: unknown,
  expected: Partial<TrustedHostedCheckExpectation> & {
    expectedApprovalId: string;
    expectedApprovalHash: string;
    trustedWorkerSecret: string;
  },
): TrustedHostedCheckPublishResult {
  const missingFields: string[] = [];
  if (!expected.expectedApprovalId) missingFields.push("expectedApprovalId");
  if (!expected.expectedApprovalHash) missingFields.push("expectedApprovalHash");
  if (expected.expectedDecision === undefined) missingFields.push("expectedDecision");
  if (expected.expectedVerificationSpecDigest === undefined) missingFields.push("expectedVerificationSpecDigest");
  if (expected.expectedFixtureDigest === undefined) missingFields.push("expectedFixtureDigest");
  if (expected.expectedHarnessDigest === undefined) missingFields.push("expectedHarnessDigest (pass explicit null if unused)");
  if (expected.expectedBaselinesDigest === undefined) missingFields.push("expectedBaselinesDigest");
  if (expected.expectedVerifiedInputsDigest === undefined) missingFields.push("expectedVerifiedInputsDigest");
  if (expected.expectedCandidateRevision === undefined) missingFields.push("expectedCandidateRevision");
  if (expected.expectedPatchDigest === undefined) missingFields.push("expectedPatchDigest (pass explicit null if unused)");
  if (expected.expectedOverlayBundleDigest === undefined) {
    missingFields.push("expectedOverlayBundleDigest (pass explicit null if unused)");
  }
  if (expected.expectedJobId === undefined) missingFields.push("expectedJobId");
  if (expected.expectedWorkerId === undefined) missingFields.push("expectedWorkerId");
  if (expected.expectedLeaseGeneration === undefined) missingFields.push("expectedLeaseGeneration");
  if (!Array.isArray(expected.revokedJobIds)) missingFields.push("revokedJobIds");
  if (!expected.trustedWorkerSecret) missingFields.push("trustedWorkerSecret");

  const validation = validateEvidenceBinding(rawReport, {
    ...expected,
    requireTrustedHosted: true,
    requireCleanGitBuild: true,
    allowSimulated: false,
  });

  const combinedReasons: Array<{ code: BindingValidationReasonCode; message: string }> = [];
  if (missingFields.length > 0) {
    combinedReasons.push({
      code: "MISSING_AUTHORITATIVE_EXPECTATIONS",
      message: `Authoritative expectations required for trusted hosted check preparation were omitted: ${missingFields.join(", ")}.`,
    });
  }
  if (!validation.ok) {
    combinedReasons.push(...validation.reasons);
  }

  if (combinedReasons.length > 0) {
    return {
      ok: false,
      readyToPublish: false,
      published: false,
      reasons: combinedReasons,
      rejectedPayload: {
        name: "Studio OS / Live Component Verification",
        conclusion: "failure",
        title: `REJECTED — untrusted or invalid hosted verification evidence (${combinedReasons.map((r) => r.code).join(", ")})`,
        summary: [
          "### Studio OS · Hosted Verification Preparation Gate Rejected Evidence",
          "",
          ...combinedReasons.map((r) => `- **[${r.code}]** ${r.message}`),
        ].join("\n"),
        annotations: combinedReasons.map((r) => ({
          level: "failure" as const,
          dimension: "runtime" as const,
          message: `[${r.code}] ${r.message}`,
        })),
      },
    };
  }
  const report = VerificationReportSchema.parse(rawReport);
  return {
    ok: true,
    readyToPublish: true,
    published: false,
    payload: formatGitHubCheckRun(report),
  };
}
