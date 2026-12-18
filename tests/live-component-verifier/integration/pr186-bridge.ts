import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  BehaviorAssertionSchema,
  computeVerificationSpecDigest,
  DECISION_SCHEMA_VERSION,
  KnownAffectedConsumerSchema,
  type LiveComponentDecision,
  ProtectedConsumerSchema,
  ScopeKindSchema,
  sha256Hex,
  stableSerialize,
  validateDecision,
  VisualExpectationSchema,
} from "../contract/decision";

/**
 * Smallest shared verification contract to embed inside PR #186's `ComponentApprovalManifest`
 * (and pin via `verificationContractDigest`) BEFORE computing `approvalHash`.
 * Edit-specific and repo-agnostic — no button-motion assumptions.
 */
export const EmbeddedVerificationContractSchema = z.object({
  contractVersion: z.literal("live-component-verification-contract/v1"),
  repositoryName: z.string().min(1),
  repositoryUrl: z.string().url().optional(),
  rationale: z.string().min(1),
  sourceIdentity: z.object({
    componentName: z.string().min(1),
    filePath: z.string().min(1),
    exportName: z.string().min(1).optional(),
    instanceId: z.string().min(1).optional(),
    tokenName: z.string().min(1).optional(),
  }),
  exampleState: z.object({
    fixtureId: z.string().min(1),
    fixtureDigest: z.string().regex(/^[0-9a-f]{64}$/),
    harnessDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    route: z.string().min(1),
    stateDescription: z.string().min(1),
    viewport: z.object({
      width: z.number().int().min(320).max(2560),
      height: z.number().int().min(240).max(2000),
      dpr: z.number().min(1).max(3),
    }),
    pauseUnrelatedAnimations: z.array(z.string().min(1)).default([]),
  }),
  scopeSpec: z.object({
    summary: z.string().min(1),
    targetControlId: z.string().min(1),
    inScopeControlIds: z.array(z.string().min(1)).min(1),
    protectedControlIds: z.array(z.string().min(1)),
    knownAffectedConsumers: z.array(KnownAffectedConsumerSchema).optional(),
    requireFullConsumerCoverage: z.boolean().optional(),
  }),
  visualExpectations: z.array(VisualExpectationSchema).min(1),
  behaviorAssertions: z.array(BehaviorAssertionSchema).min(1),
  protectedConsumers: z.array(ProtectedConsumerSchema),
});
export type EmbeddedVerificationContract = z.infer<typeof EmbeddedVerificationContractSchema>;

/**
 * Shape emitted by PR #186's `convex/componentDecisions.ts` (`approveDecision`).
 * Accepts `verificationContract` as `unknown` at the outer layer so owner `approvalHash`
 * and `verificationContractDigest` are ALWAYS verified first, and incompatible contract fields
 * are reported separately from hash failures.
 */
export const Pr186ApprovalManifestSchema = z
  .object({
    version: z.literal(1),
    decisionId: z.string().min(1),
    projectId: z.string().min(1),
    componentId: z.string().min(1),
    exampleId: z.string().min(1),
    baseSha: z.string().min(7),
    inventoryHash: z.string().min(1),
    revision: z.number().int().nonnegative(),
    alternativeId: z.string().min(1),
    scope: ScopeKindSchema,
    values: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
    targetFiles: z.array(z.string()),
    context: z.record(z.string(), z.string()).optional(),
    callSiteMatcher: z.string().optional(),
    verificationContractDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    verificationContract: z.unknown().optional(),
    motionContract: z
      .object({
        reducedMotionIntact: z.boolean(),
        disabledIntact: z.boolean(),
        loadingIntact: z.boolean(),
        protectedConsumers: z.array(z.string()),
      })
      .optional(),
    approvedBy: z.string().min(1),
    approvedAt: z.number().int().positive(),
  })
  .passthrough();
export type Pr186ApprovalManifest = z.infer<typeof Pr186ApprovalManifestSchema>;

export const Pr186ApprovalEmissionSchema = z
  .object({
    decisionId: z.string().min(1),
    approvalId: z.string().min(1),
    approvalHash: z.string().regex(/^[0-9a-f]{64}$/),
    verificationContractDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    manifest: Pr186ApprovalManifestSchema,
  })
  .passthrough();
export type Pr186ApprovalEmission = z.infer<typeof Pr186ApprovalEmissionSchema>;

/**
 * Exact worker execution result schema.
 * Note: parsed loosely on `state` and `driftDetected` so specific contradiction codes
 * (`WORKER_NOT_READY`, `WORKER_DRIFT_DETECTED`, `WORKER_EXECUTION_FAILED`) can be reported cleanly.
 */
export const Pr186WorkerResultSchema = z
  .object({
    workerId: z.string().min(1).optional(),
    ok: z.boolean(),
    state: z.string().min(1),
    observedSha: z.string(),
    driftDetected: z.boolean(),
    patchDiff: z.string().optional(),
    patchDigest: z.string().optional(),
    targetFiles: z.array(z.string()).optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type Pr186WorkerResult = z.infer<typeof Pr186WorkerResultSchema>;

/**
 * Optional job binding record exported alongside an approval & worker result.
 */
export const Pr186JobRecordSchema = z
  .object({
    jobId: z.string().min(1),
    leaseGeneration: z.number().int().nonnegative(),
    workerId: z.string().min(1),
    repoKey: z.string().min(1).optional(),
    baseSha: z.string().min(7),
    approvalId: z.string().min(1).optional(),
    approvalHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    verificationContractDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    patchDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  })
  .passthrough();
export type Pr186JobRecord = z.infer<typeof Pr186JobRecordSchema>;

export type Pr186IntegrationIssueCode =
  | "INVALID_PR186_EMISSION"
  | "PR186_APPROVAL_HASH_INVALID"
  | "VERIFICATION_CONTRACT_DIGEST_MISMATCH"
  | "MISSING_VERIFICATION_CONTRACT"
  | "INCOMPATIBLE_VERIFICATION_CONTRACT"
  | "MISSING_REPOSITORY_IDENTITY"
  | "MISSING_EXAMPLE_STATE"
  | "MISSING_VISUAL_EXPECTATIONS"
  | "MISSING_BEHAVIOR_ASSERTIONS"
  | "MISSING_STRUCTURED_SCOPE"
  | "MISSING_RATIONALE"
  | "MISSING_WORKER_RESULT"
  | "WORKER_EXECUTION_FAILED"
  | "WORKER_NOT_READY"
  | "WORKER_DRIFT_DETECTED"
  | "WORKER_BASE_SHA_MISMATCH"
  | "WORKER_PATCH_BYTES_MISMATCH"
  | "WORKER_PATCH_DIGEST_MISMATCH"
  | "WORKER_TARGET_FILES_MISMATCH"
  | "JOB_BINDING_MISMATCH"
  | "MISSING_PATCH_DIGEST"
  | "NON_SHA256_PATCH_DIGEST"
  | "PATCH_DIGEST_MISMATCH"
  | "UNAPPROVED_CHANGED_FILES"
  | "INVALID_UNIFIED_DIFF"
  | "DIFF_MISSING_TRAILING_NEWLINE"
  | "BASE_SHA_MISMATCH";

export type Pr186IntegrationIssue = {
  code: Pr186IntegrationIssueCode;
  field: string;
  message: string;
};

export type Pr186IngestionResult =
  | {
      ok: true;
      mode: "worker" | "local-patch-diagnostic";
      eligibleForTrustedSuccess: boolean;
      preservedApprovalId: string;
      preservedApprovalHash: string;
      ownerHashVerified: true;
      contractDigestVerified: boolean | null;
      verificationSpecDigest: string;
      /** Exact SHA-256 of the UTF-8 bytes of the received worker patch (verified equal to worker & caller digests). */
      patchDigest: string;
      observedChangedFiles: string[];
      workerBinding: {
        workerId: string | null;
        observedSha: string;
        state: "candidate_ready";
        targetFiles: string[];
      } | null;
      decision: LiveComponentDecision;
      warnings: Pr186IntegrationIssue[];
    }
  | {
      ok: false;
      mode: "worker" | "local-patch-diagnostic";
      eligibleForTrustedSuccess: false;
      preservedApprovalId: string | null;
      preservedApprovalHash: string | null;
      ownerHashVerified: boolean;
      contractDigestVerified: boolean | null;
      computedPatchDigest: string | null;
      observedChangedFiles: string[];
      incompatibleContractPaths: string[];
      issues: Pr186IntegrationIssue[];
    };

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
}

function normalizePathSet(paths: readonly string[]): string[] {
  return [...new Set(paths.map(normalizePath).filter(Boolean))].sort();
}

/**
 * Computes the EXACT approvalHash formula used in PR #186 (`convex/componentDecisions.ts`).
 */
export function computePr186ManifestHash(manifest: Record<string, unknown>, approvalId: string): string {
  return sha256Hex(stableSerialize({ ...manifest, approvalId }));
}

/**
 * Independently extracts changed file paths directly from unified diff headers (`diff --git` / `+++ b/` / `--- a/`).
 */
export function extractChangedFilesFromUnifiedDiff(rawUnifiedDiff: string): string[] {
  const files = new Set<string>();
  for (const line of rawUnifiedDiff.split("\n")) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitHeader) {
      files.add(normalizePath(gitHeader[2]!));
      continue;
    }
    const plusHeader = /^\+\+\+ b\/(.+)$/.exec(line);
    if (plusHeader && plusHeader[1] !== "/dev/null") {
      files.add(normalizePath(plusHeader[1]!));
      continue;
    }
    const minusHeader = /^--- a\/(.+)$/.exec(line);
    if (minusHeader && minusHeader[1] !== "/dev/null") {
      files.add(normalizePath(minusHeader[1]!));
    }
  }
  return [...files].sort();
}

function checkRawUnifiedDiffAppliesCleanly(
  baseRepoPath: string,
  expectedBaseSha: string,
  rawUnifiedDiff: string,
):
  | { ok: true; appliedFiles: string[] }
  | { ok: false; code: "BASE_SHA_MISMATCH" | "INVALID_UNIFIED_DIFF"; message: string } {
  const actualHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: baseRepoPath,
    encoding: "utf8",
  }).trim();
  if (actualHead !== expectedBaseSha) {
    return {
      ok: false,
      code: "BASE_SHA_MISMATCH",
      message: `Pinned baseSha is ${expectedBaseSha}, but base checkout HEAD is ${actualHead}.`,
    };
  }
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pr186-diff-check-"));
  try {
    const tarBuf = execFileSync("git", ["archive", "--format=tar", expectedBaseSha], {
      cwd: baseRepoPath,
      maxBuffer: 256 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-"], { cwd: probeDir, input: tarBuf });
    // Strictly apply rawUnifiedDiff verbatim — NEVER repair hunks or append missing newlines.
    execFileSync("git", ["apply", "--check", "-"], {
      cwd: probeDir,
      input: rawUnifiedDiff,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const numstat = execFileSync("git", ["apply", "--numstat", "-"], {
      cwd: probeDir,
      input: rawUnifiedDiff,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const appliedFiles = numstat
      .split("\n")
      .map((row) => row.split("\t")[2])
      .filter((p): p is string => Boolean(p))
      .map(normalizePath)
      .sort();
    return { ok: true, appliedFiles };
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error && Buffer.isBuffer((error as { stderr: unknown }).stderr)
        ? (error as { stderr: Buffer }).stderr.toString("utf8").trim()
        : error instanceof Error
          ? error.message
          : String(error);
    return {
      ok: false,
      code: "INVALID_UNIFIED_DIFF",
      message: `Exact generated diff failed \`git apply --check\` without repair: ${stderr}`,
    };
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

export type IngestPr186Input = {
  emission: unknown;
  rawUnifiedDiff: string;
  reportedPatchDigest?: string;
  /** Optional base repository checkout; when supplied, runs strict `git apply --check` against `manifest.baseSha`. */
  baseRepoPath?: string;
  /**
   * Required for real verification (`mode: "worker"`, the default).
   * Must be `ok: true`, `state: "candidate_ready"`, `driftDetected: false`, `observedSha === manifest.baseSha`,
   * with exact UTF-8 `patchDiff`, matching 64-hex `patchDigest`, and `targetFiles` reconciled with Git.
   */
  workerResult?: unknown;
  /** Optional job record to reconcile `jobId`, `workerId`, `baseSha`, `approvalId`, `approvalHash`, and `patchDigest`. */
  jobRecord?: unknown;
  /**
   * Default `"worker"` binds every real verification to one successful worker result.
   * `"local-patch-diagnostic"` is explicitly separated and returns `eligibleForTrustedSuccess: false`.
   */
  mode?: "worker" | "local-patch-diagnostic";
};

/**
 * Strictly ingests an approval emitted by PR #186's `approveDecision` handler and the exact
 * worker result + unified diff + patchDigest against the pinned base commit.
 *
 * Guarantees:
 * - Verifies owner `approvalHash` and `verificationContractDigest` BEFORE validating `EmbeddedVerificationContractSchema`,
 *   reporting missing/incompatible contract fields separately from bad hashes.
 * - Requires a single successful `candidate_ready` worker result with no drift, matching `observedSha`,
 *   exact UTF-8 `patchDiff` bytes, matching 64-hex SHA-256 `patchDigest`, and `targetFiles` reconciled
 *   against independently derived Git changed files and approved `manifest.targetFiles`.
 * - Reports missing worker proof (`MISSING_WORKER_RESULT`) separately from invalid patch bytes.
 * - Never silently fills missing acceptance criteria, repairs malformed diffs, or regenerates approvals.
 */
export function ingestPr186ApprovalAndPatch(input: IngestPr186Input): Pr186IngestionResult {
  const mode = input.mode ?? "worker";
  const issues: Pr186IntegrationIssue[] = [];
  const incompatibleContractPaths: string[] = [];
  const computedPatchDigest = sha256Hex(Buffer.from(input.rawUnifiedDiff, "utf8"));
  let observedChangedFiles = extractChangedFilesFromUnifiedDiff(input.rawUnifiedDiff);

  const parsed = Pr186ApprovalEmissionSchema.safeParse(input.emission);
  if (!parsed.success) {
    return {
      ok: false,
      mode,
      eligibleForTrustedSuccess: false,
      preservedApprovalId: null,
      preservedApprovalHash: null,
      ownerHashVerified: false,
      contractDigestVerified: null,
      computedPatchDigest,
      observedChangedFiles,
      incompatibleContractPaths,
      issues: [
        {
          code: "INVALID_PR186_EMISSION",
          field: "emission",
          message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      ],
    };
  }

  const emission = parsed.data;
  const rawManifest = (input.emission as { manifest: Record<string, unknown> }).manifest;
  const expectedOwnerHash = computePr186ManifestHash(rawManifest, emission.approvalId);
  const ownerHashVerified = expectedOwnerHash === emission.approvalHash;
  if (!ownerHashVerified) {
    issues.push({
      code: "PR186_APPROVAL_HASH_INVALID",
      field: "approvalHash",
      message: `Owner approvalHash (${emission.approvalHash}) does not match canonical PR #186 manifest hash (${expectedOwnerHash}).`,
    });
  }

  // Verify frozen verificationContractDigest independently when present on manifest or emission.
  let contractDigestVerified: boolean | null = null;
  const manifestContractDigest = emission.manifest.verificationContractDigest;
  const emissionContractDigest = emission.verificationContractDigest;
  if (manifestContractDigest || emissionContractDigest) {
    const rawVc = rawManifest.verificationContract;
    if (rawVc === undefined || rawVc === null) {
      contractDigestVerified = false;
      issues.push({
        code: "VERIFICATION_CONTRACT_DIGEST_MISMATCH",
        field: "manifest.verificationContractDigest",
        message: "verificationContractDigest is present, but manifest.verificationContract is missing.",
      });
    } else {
      const computedVcDigest = sha256Hex(stableSerialize(rawVc));
      const manifestMatches = !manifestContractDigest || manifestContractDigest === computedVcDigest;
      const emissionMatches = !emissionContractDigest || emissionContractDigest === computedVcDigest;
      const pairMatches =
        !manifestContractDigest || !emissionContractDigest || manifestContractDigest === emissionContractDigest;
      contractDigestVerified = manifestMatches && emissionMatches && pairMatches;
      if (!contractDigestVerified) {
        issues.push({
          code: "VERIFICATION_CONTRACT_DIGEST_MISMATCH",
          field: "manifest.verificationContractDigest",
          message: `verificationContractDigest mismatch (computed ${computedVcDigest}, manifest=${manifestContractDigest ?? "absent"}, emission=${emissionContractDigest ?? "absent"}).`,
        });
      }
    }
  }

  // Strictly require 64-hex SHA-256 patchDigest matching exact UTF-8 bytes of rawUnifiedDiff.
  if (!input.reportedPatchDigest || !input.reportedPatchDigest.trim()) {
    issues.push({
      code: "MISSING_PATCH_DIGEST",
      field: "patchDigest",
      message: `Worker/caller omitted patchDigest. Must provide 64-hex SHA-256 of exact UTF-8 diff bytes (${computedPatchDigest}).`,
    });
  } else if (!/^[0-9a-f]{64}$/.test(input.reportedPatchDigest)) {
    issues.push({
      code: "NON_SHA256_PATCH_DIGEST",
      field: "patchDigest",
      message: `Reported patchDigest "${input.reportedPatchDigest}" (${input.reportedPatchDigest.length} chars) is not a 64-hex SHA-256 of the exact UTF-8 diff bytes (${computedPatchDigest}).`,
    });
  } else if (input.reportedPatchDigest !== computedPatchDigest) {
    issues.push({
      code: "PATCH_DIGEST_MISMATCH",
      field: "patchDigest",
      message: `Reported patchDigest (${input.reportedPatchDigest}) does not match SHA-256 of received UTF-8 patch bytes (${computedPatchDigest}).`,
    });
  }

  // Check raw unified diff without repairing it, and derive changed files from Git when baseRepoPath is given.
  if (!input.rawUnifiedDiff.endsWith("\n")) {
    issues.push({
      code: "DIFF_MISSING_TRAILING_NEWLINE",
      field: "unifiedDiff",
      message: "Generated unifiedDiff lacks a trailing newline.",
    });
  }
  if (input.baseRepoPath) {
    const diffCheck = checkRawUnifiedDiffAppliesCleanly(
      input.baseRepoPath,
      emission.manifest.baseSha,
      input.rawUnifiedDiff,
    );
    if (!diffCheck.ok) {
      issues.push({
        code: diffCheck.code,
        field: "unifiedDiff",
        message: diffCheck.message,
      });
    } else if (diffCheck.appliedFiles.length > 0) {
      observedChangedFiles = diffCheck.appliedFiles;
    }
  }

  // Independently compare derived changed files against approved manifest.targetFiles.
  const approvedTargets = normalizePathSet(emission.manifest.targetFiles);
  const approvedTargetSet = new Set(approvedTargets);
  if (approvedTargets.length > 0 && observedChangedFiles.length > 0) {
    const unapproved = observedChangedFiles.filter((file) => !approvedTargetSet.has(file));
    if (unapproved.length > 0) {
      issues.push({
        code: "UNAPPROVED_CHANGED_FILES",
        field: "manifest.targetFiles",
        message: `Patch modifies file(s) outside approved targetFiles: ${unapproved.join(", ")} (approved: ${approvedTargets.join(", ")}).`,
      });
    }
  }

  // Bind every real verification (`mode === "worker"`) to ONE successful, non-drifted, ready worker result.
  let verifiedWorkerBinding: {
    workerId: string | null;
    observedSha: string;
    state: "candidate_ready";
    targetFiles: string[];
  } | null = null;

  if (mode === "worker" && input.workerResult === undefined) {
    issues.push({
      code: "MISSING_WORKER_RESULT",
      field: "workerResult",
      message:
        "Real verification requires a complete worker result record (state='candidate_ready', driftDetected=false, observedSha, patchDiff, patchDigest, targetFiles). Use mode='local-patch-diagnostic' only for untrusted local diagnostics.",
    });
  } else if (input.workerResult !== undefined) {
    const parsedWorker = Pr186WorkerResultSchema.safeParse(input.workerResult);
    if (!parsedWorker.success) {
      issues.push({
        code: "WORKER_EXECUTION_FAILED",
        field: "workerResult",
        message: `Worker result record is invalid: ${parsedWorker.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      });
    } else {
      const w = parsedWorker.data;
      if (!w.ok) {
        issues.push({
          code: "WORKER_EXECUTION_FAILED",
          field: "workerResult",
          message: `Worker did not produce a valid candidate (state="${w.state}"): ${w.error ?? "ok=false"}`,
        });
      }
      if (w.state !== "candidate_ready") {
        issues.push({
          code: "WORKER_NOT_READY",
          field: "workerResult.state",
          message: `Worker state must be "candidate_ready", got "${w.state}".`,
        });
      }
      if (w.driftDetected) {
        issues.push({
          code: "WORKER_DRIFT_DETECTED",
          field: "workerResult.driftDetected",
          message: "Worker reported base commit drift (driftDetected=true).",
        });
      }
      if (w.observedSha !== emission.manifest.baseSha) {
        issues.push({
          code: "WORKER_BASE_SHA_MISMATCH",
          field: "workerResult.observedSha",
          message: `Worker observedSha (${w.observedSha}) does not match pinned approved baseSha (${emission.manifest.baseSha}).`,
        });
      }
      if (typeof w.patchDiff !== "string" || w.patchDiff !== input.rawUnifiedDiff) {
        issues.push({
          code: "WORKER_PATCH_BYTES_MISMATCH",
          field: "workerResult.patchDiff",
          message: "Worker patchDiff bytes are missing or do not match the exact UTF-8 rawUnifiedDiff bytes received.",
        });
      }
      const workerOwnDigest =
        typeof w.patchDiff === "string" ? sha256Hex(Buffer.from(w.patchDiff, "utf8")) : null;
      if (
        !w.patchDigest ||
        !/^[0-9a-f]{64}$/.test(w.patchDigest) ||
        w.patchDigest !== computedPatchDigest ||
        (workerOwnDigest !== null && w.patchDigest !== workerOwnDigest) ||
        (input.reportedPatchDigest && w.patchDigest !== input.reportedPatchDigest)
      ) {
        issues.push({
          code: "WORKER_PATCH_DIGEST_MISMATCH",
          field: "workerResult.patchDigest",
          message: `Worker patchDigest (${w.patchDigest ?? "absent"}) does not match exact UTF-8 SHA-256 of the verified patch (${computedPatchDigest}).`,
        });
      }

      const workerTargets = normalizePathSet(w.targetFiles ?? []);
      if (workerTargets.length === 0) {
        issues.push({
          code: "WORKER_TARGET_FILES_MISMATCH",
          field: "workerResult.targetFiles",
          message: "Worker result omitted targetFiles.",
        });
      } else {
        const unapprovedWorkerTargets = workerTargets.filter((f) => !approvedTargetSet.has(f));
        if (approvedTargets.length > 0 && unapprovedWorkerTargets.length > 0) {
          issues.push({
            code: "UNAPPROVED_CHANGED_FILES",
            field: "workerResult.targetFiles",
            message: `Worker targetFiles includes file(s) outside approved manifest.targetFiles: ${unapprovedWorkerTargets.join(", ")}.`,
          });
        }
        if (
          observedChangedFiles.length > 0 &&
          JSON.stringify(workerTargets) !== JSON.stringify(observedChangedFiles)
        ) {
          issues.push({
            code: "WORKER_TARGET_FILES_MISMATCH",
            field: "workerResult.targetFiles",
            message: `Worker claimed targetFiles [${workerTargets.join(", ")}], but Git/diff observed [${observedChangedFiles.join(", ")}].`,
          });
        }
      }

      if (w.ok && w.state === "candidate_ready" && !w.driftDetected) {
        verifiedWorkerBinding = {
          workerId: w.workerId ?? null,
          observedSha: w.observedSha,
          state: "candidate_ready",
          targetFiles: workerTargets,
        };
      }
    }
  }

  // Optional job record reconciliation (when exported alongside approval/worker output).
  if (input.jobRecord !== undefined) {
    const parsedJob = Pr186JobRecordSchema.safeParse(input.jobRecord);
    if (!parsedJob.success) {
      issues.push({
        code: "JOB_BINDING_MISMATCH",
        field: "jobRecord",
        message: `Invalid job record: ${parsedJob.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      });
    } else {
      const job = parsedJob.data;
      if (job.baseSha !== emission.manifest.baseSha) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.baseSha",
          message: `Job baseSha (${job.baseSha}) does not match approved baseSha (${emission.manifest.baseSha}).`,
        });
      }
      if (job.approvalId && job.approvalId !== emission.approvalId) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.approvalId",
          message: `Job approvalId (${job.approvalId}) does not match emission approvalId (${emission.approvalId}).`,
        });
      }
      if (job.approvalHash && job.approvalHash !== emission.approvalHash) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.approvalHash",
          message: `Job approvalHash (${job.approvalHash}) does not match emission approvalHash (${emission.approvalHash}).`,
        });
      }
      const expectedContractDigest = manifestContractDigest ?? emissionContractDigest;
      if (
        job.verificationContractDigest &&
        expectedContractDigest &&
        job.verificationContractDigest !== expectedContractDigest
      ) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.verificationContractDigest",
          message: `Job verificationContractDigest (${job.verificationContractDigest}) does not match emission contract digest (${expectedContractDigest}).`,
        });
      }
      const rawVcObj =
        rawManifest.verificationContract && typeof rawManifest.verificationContract === "object"
          ? (rawManifest.verificationContract as Record<string, unknown>)
          : null;
      const expectedRepoKey =
        (typeof rawVcObj?.repositoryName === "string" && rawVcObj.repositoryName.trim()) ||
        (typeof rawManifest.repoKey === "string" && rawManifest.repoKey.trim()) ||
        undefined;
      if (job.repoKey && expectedRepoKey && job.repoKey !== expectedRepoKey) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.repoKey",
          message: `Job repoKey (${job.repoKey}) does not match approved repository (${expectedRepoKey}).`,
        });
      }
      if (job.patchDigest && job.patchDigest !== computedPatchDigest) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.patchDigest",
          message: `Job patchDigest (${job.patchDigest}) does not match exact UTF-8 patch SHA-256 (${computedPatchDigest}).`,
        });
      }
      if (verifiedWorkerBinding?.workerId && verifiedWorkerBinding.workerId !== job.workerId) {
        issues.push({
          code: "JOB_BINDING_MISMATCH",
          field: "jobRecord.workerId",
          message: `Worker workerId (${verifiedWorkerBinding.workerId}) does not match job workerId (${job.workerId}).`,
        });
      }
    }
  }

  // Validate embedded verificationContract AFTER owner hash & digest checks so failures are cleanly separated.
  const rawVc = rawManifest.verificationContract;
  let parsedVc: EmbeddedVerificationContract | null = null;
  if (rawVc === undefined || rawVc === null) {
    issues.push(
      {
        code: "MISSING_VERIFICATION_CONTRACT",
        field: "manifest.verificationContract",
        message:
          "PR #186 ComponentApprovalManifest does not include a versioned verificationContract inside the owner-hashed manifest. Refusing to fabricate verification criteria after approval.",
      },
      {
        code: "MISSING_REPOSITORY_IDENTITY",
        field: "manifest.verificationContract.repositoryName",
        message:
          "Repository identifier (repositoryName) is absent from ComponentApprovalManifest.",
      },
      {
        code: "MISSING_EXAMPLE_STATE",
        field: "manifest.verificationContract.exampleState",
        message:
          "Manifest lacks fixtureId, pinned fixtureDigest, harnessDigest, route, viewport, DPR, and pauseUnrelatedAnimations.",
      },
      {
        code: "MISSING_VISUAL_EXPECTATIONS",
        field: "manifest.verificationContract.visualExpectations",
        message:
          "Manifest carries no frozen visual expectations or approved baseline digests/PNG references.",
      },
      {
        code: "MISSING_BEHAVIOR_ASSERTIONS",
        field: "manifest.verificationContract.behaviorAssertions",
        message:
          "Manifest carries no edit-specific measurable behaviorAssertions.",
      },
      {
        code: "MISSING_STRUCTURED_SCOPE",
        field: "manifest.verificationContract.scopeSpec",
        message:
          "Manifest lacks targetControlId, inScopeControlIds, protectedControlIds, and knownAffectedConsumers.",
      },
      {
        code: "MISSING_RATIONALE",
        field: "manifest.verificationContract.rationale",
        message: "Manifest does not carry owner rationale.",
      },
    );
  } else {
    const vcResult = EmbeddedVerificationContractSchema.safeParse(rawVc);
    if (!vcResult.success) {
      const paths = [...new Set(vcResult.error.issues.map((i) => i.path.join(".") || "(root)"))];
      incompatibleContractPaths.push(...paths);
      issues.push({
        code: "INCOMPATIBLE_VERIFICATION_CONTRACT",
        field: "manifest.verificationContract",
        message: `Embedded verificationContract does not match shared wire schema live-component-verification-contract/v1. Incompatible/missing paths: ${paths.join(", ")}.`,
      });
    } else {
      parsedVc = vcResult.data;
    }
  }

  if (issues.length > 0 || !parsedVc) {
    return {
      ok: false,
      mode,
      eligibleForTrustedSuccess: false,
      preservedApprovalId: emission.approvalId,
      preservedApprovalHash: emission.approvalHash,
      ownerHashVerified,
      contractDigestVerified,
      computedPatchDigest,
      observedChangedFiles,
      incompatibleContractPaths,
      issues,
    };
  }

  const decision: LiveComponentDecision = {
    schemaVersion: DECISION_SCHEMA_VERSION,
    approval: {
      approvalId: emission.approvalId,
      projectId: emission.manifest.projectId,
      directionId: emission.manifest.decisionId,
      approvedBy: emission.manifest.approvedBy,
      approvedAt: emission.manifest.approvedAt,
      approvalHash: emission.approvalHash,
      hashOrigin: "pr186-manifest",
    },
    repository: {
      name: parsedVc.repositoryName,
      url: parsedVc.repositoryUrl,
      baseRevision: emission.manifest.baseSha,
    },
    sourceIdentity: {
      ...parsedVc.sourceIdentity,
      approvedTargetFiles: approvedTargets,
    },
    exampleState: parsedVc.exampleState,
    scope: {
      kind: emission.manifest.scope,
      summary: parsedVc.scopeSpec.summary,
      targetControlId: parsedVc.scopeSpec.targetControlId,
      inScopeControlIds: parsedVc.scopeSpec.inScopeControlIds,
      protectedControlIds: parsedVc.scopeSpec.protectedControlIds,
      knownAffectedConsumers: parsedVc.scopeSpec.knownAffectedConsumers,
      requireFullConsumerCoverage: parsedVc.scopeSpec.requireFullConsumerCoverage,
    },
    rationale: parsedVc.rationale,
    visualExpectations: parsedVc.visualExpectations,
    behaviorAssertions: parsedVc.behaviorAssertions,
    protectedConsumers: parsedVc.protectedConsumers,
  };

  const validated = validateDecision(decision);
  if (!validated.ok) {
    return {
      ok: false,
      mode,
      eligibleForTrustedSuccess: false,
      preservedApprovalId: emission.approvalId,
      preservedApprovalHash: emission.approvalHash,
      ownerHashVerified,
      contractDigestVerified,
      computedPatchDigest,
      observedChangedFiles,
      incompatibleContractPaths,
      issues: [
        {
          code: "INVALID_PR186_EMISSION",
          field: "decision",
          message: `Converted decision failed schema validation [${validated.code}]: ${validated.message}`,
        },
      ],
    };
  }

  return {
    ok: true,
    mode,
    eligibleForTrustedSuccess: mode === "worker" && verifiedWorkerBinding !== null,
    preservedApprovalId: emission.approvalId,
    preservedApprovalHash: emission.approvalHash,
    ownerHashVerified: true,
    contractDigestVerified,
    verificationSpecDigest: computeVerificationSpecDigest(validated.decision),
    patchDigest: computedPatchDigest,
    observedChangedFiles,
    workerBinding: verifiedWorkerBinding,
    decision: validated.decision,
    warnings: [],
  };
}

/**
 * Explicitly separated local patch-only diagnostic helper.
 * NEVER eligible for trusted verification success (`eligibleForTrustedSuccess: false`).
 */
export function inspectPr186PatchDiagnosticOnly(input: {
  emission: unknown;
  rawUnifiedDiff: string;
  reportedPatchDigest?: string;
  baseRepoPath?: string;
}): Pr186IngestionResult {
  return ingestPr186ApprovalAndPatch({
    ...input,
    mode: "local-patch-diagnostic",
  });
}
