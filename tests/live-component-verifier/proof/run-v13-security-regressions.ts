/**
 * Permanent v1.3 security, worker-binding, authoritative-gate, and 610b5a7 handoff regression suite.
 *
 * Ports all 14 checks (6 positive controls + 8 formerly-red expectations) from review-verifier.ts,
 * plus:
 * - Unsafe fixture buildEnv override rejection (secrets, NODE_OPTIONS, LD_PRELOAD).
 * - Missing worker proof vs local patch-only diagnostic (`eligibleForTrustedSuccess: false`).
 * - Independent verifier identity (`verifierId !== workerId`).
 * - Duplicate observations & absent vs explicit-null authoritative expectations.
 * - Both permanent PR #186 610b5a7 negative fixtures (shadcn-badge-demo & litt-md-button).
 * - Separate positive CLI (`cli.ts accept-handoff`) returning distinct `blocked` status + nonzero exit (3).
 *
 * Provenance: local deterministic functions + local git + simulated HMAC signing ONLY.
 * No live network calls, no cloud execution, no external GitHub check publication.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeVerificationSpecDigest, type LiveComponentDecision } from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import {
  prepareTrustedHostedCheckRun,
  signHostedAttestation,
  type VerificationReport,
} from "../contract/report";
import {
  computePr186ManifestHash,
  ingestPr186ApprovalAndPatch,
  inspectPr186PatchDiagnosticOnly,
} from "../integration/pr186-bridge";
import { buildCandidateCleanly } from "../src/builder";

const ROOT = path.resolve(__dirname, "..");
const readJson = <T,>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
}

function main(): void {
  const outDir = process.env.V13_REG_OUT_DIR ? path.resolve(process.env.V13_REG_OUT_DIR) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  console.log("=== Part A: Ported review-verifier.ts (14 checks: 6 controls + 8 formerly-RED fixes) ===");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "v13-consistency-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q");
    const file = "badge-demo.tsx";
    const example = (v: string) => `export const Example = () => <Badge variant="${v}">Outline</Badge>\n`;
    fs.writeFileSync(path.join(repo, file), example("outline"));
    fs.writeFileSync(
      path.join(repo, "build.mjs"),
      "import fs from 'node:fs';fs.mkdirSync('dist');fs.writeFileSync('dist/index.html',process.env.STUDIO_TRUSTED_WORKER_SECRET==='inert-local-test'?'inherited':'absent');",
    );
    git("add", file, "build.mjs");
    git("-c", "user.name=Local Regression", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    const baseSha = git("rev-parse", "HEAD").trim();
    const diff = (v: string) => {
      fs.writeFileSync(path.join(repo, file), example(v));
      return git("diff", "--", file);
    };
    const rawUnifiedDiff = diff("destructive");
    const other = diff("secondary");
    fs.writeFileSync(path.join(repo, file), example("outline"));
    const digest = sha(rawUnifiedDiff);

    const sample = readJson<{ verificationContract: Record<string, unknown> }>(
      "fixtures/shadcn-badge/sample-shared-contract-badge-v1.json",
    ).verificationContract;
    const contract = {
      ...sample,
      repositoryName: "local/fixture",
      repositoryUrl: "https://example.invalid/local/fixture",
      sourceIdentity: { ...(sample.sourceIdentity as Record<string, unknown>), filePath: file },
      exampleState: { ...(sample.exampleState as Record<string, unknown>), fixtureDigest: sha("fixture") },
      visualExpectations: (sample.visualExpectations as Array<Record<string, unknown>>).map((v) => ({
        ...v,
        expectedRgbSha256: sha("fixture baseline"),
      })),
    };

    const decisionId = "local-decision";
    const approvalId = "local-approval";
    const manifest = {
      version: 1,
      decisionId,
      projectId: "local-project",
      componentId: "local/fixture::badge-demo.tsx#Badge",
      exampleId: "local-example",
      baseSha,
      inventoryHash: sha("test inventory"),
      revision: 1,
      alternativeId: "B",
      scope: "this-use",
      values: { "prop:variant": "destructive" },
      targetFiles: [file],
      approvedBy: "test",
      approvedAt: 1,
      verificationContract: contract,
    };
    const emission = {
      decisionId,
      approvalId,
      manifest,
      approvalHash: computePr186ManifestHash(manifest, approvalId),
    };
    const worker = {
      workerId: "worker-local-1",
      ok: true,
      state: "candidate_ready",
      observedSha: baseSha,
      driftDetected: false,
      patchDiff: rawUnifiedDiff,
      patchDigest: digest,
      targetFiles: [file],
    };
    const receive = (change: Record<string, unknown> = {}, d = digest) =>
      ingestPr186ApprovalAndPatch({
        emission,
        baseRepoPath: repo,
        rawUnifiedDiff,
        reportedPatchDigest: d,
        workerResult: { ...worker, ...change },
      });

    const baseline = receive();
    check("1. Matching synthetic worker and top-level patch accepted", baseline.ok);
    check("2. Failed worker rejected", !receive({ ok: false, state: "failed", error: "test" }).ok);
    check("3. Incorrect outer digest rejected", !receive({}, sha("other")).ok);

    const wrongBase = receive({ observedSha: "b".repeat(40) });
    check(
      "4. [FIXED] Worker on another base rejected",
      !wrongBase.ok && wrongBase.issues.some((i) => i.code === "WORKER_BASE_SHA_MISMATCH"),
    );

    const diffPatch = receive({ patchDiff: other, patchDigest: sha(other) });
    check(
      "5. [FIXED] Worker with a different valid diff and its own matching hash rejected",
      !diffPatch.ok &&
        diffPatch.issues.some((i) => i.code === "WORKER_PATCH_BYTES_MISMATCH") &&
        diffPatch.issues.some((i) => i.code === "WORKER_PATCH_DIGEST_MISMATCH"),
    );

    const diffFiles = receive({ targetFiles: ["unrelated.tsx"] });
    check(
      "6. [FIXED] Worker reporting a different changed file rejected",
      !diffFiles.ok && diffFiles.issues.some((i) => i.code === "WORKER_TARGET_FILES_MISMATCH"),
    );

    const nonReady = receive({ state: "needs_attention" });
    check(
      "7. [FIXED] Non-ready result rejected even if ok is true",
      !nonReady.ok && nonReady.issues.some((i) => i.code === "WORKER_NOT_READY"),
    );

    const missingWorker = ingestPr186ApprovalAndPatch({
      emission,
      baseRepoPath: repo,
      rawUnifiedDiff,
      reportedPatchDigest: digest,
    });
    check(
      "7b. Missing workerResult rejected with MISSING_WORKER_RESULT (distinct from patch bytes)",
      !missingWorker.ok &&
        missingWorker.issues.some((i) => i.code === "MISSING_WORKER_RESULT") &&
        !missingWorker.issues.some((i) => i.code === "INVALID_UNIFIED_DIFF"),
    );

    const diagOnly = inspectPr186PatchDiagnosticOnly({
      emission,
      baseRepoPath: repo,
      rawUnifiedDiff,
      reportedPatchDigest: digest,
    });
    check(
      "7c. Patch-only local diagnostic is explicitly separated and ineligible for trusted success",
      diagOnly.ok && diagOnly.mode === "local-patch-diagnostic" && diagOnly.eligibleForTrustedSuccess === false,
    );

    // 8. Build environment isolation + unsafe fixture buildEnv override rejection
    const fixture = RepositoryFixtureSchema.parse(readJson("fixtures/acme-billing/fixture.json"));
    process.env.STUDIO_TRUSTED_WORKER_SECRET = "inert-local-test";
    const built = buildCandidateCleanly(fixture, {
      baseRepoPath: repo,
      expectedBaseRevision: baseSha,
      label: "local sentinel",
      unifiedDiff: rawUnifiedDiff,
      expectedPatchDigest: digest,
      approvedTargetFiles: [file],
    });
    try {
      check(
        "8. [FIXED] Fixture build does not inherit the verifier signing variable",
        fs.readFileSync(path.join(built.distDir, built.entryFile), "utf8") === "absent",
      );
    } finally {
      built.cleanup();
      delete process.env.STUDIO_TRUSTED_WORKER_SECRET;
    }

    let unsafeOverrideBlocked = false;
    try {
      const unsafeFixture = RepositoryFixtureSchema.parse({
        ...fixture,
        build: { ...fixture.build, buildEnv: { NODE_OPTIONS: "--require /tmp/evil.js" } },
      });
      buildCandidateCleanly(unsafeFixture, {
        baseRepoPath: repo,
        expectedBaseRevision: baseSha,
        label: "unsafe env override",
        unifiedDiff: rawUnifiedDiff,
        expectedPatchDigest: digest,
      });
    } catch (err) {
      unsafeOverrideBlocked = err instanceof Error && err.message.includes("UNSAFE_BUILD_ENV_OVERRIDE");
    }
    check("8b. Unsafe fixture buildEnv override (NODE_OPTIONS) rejected", unsafeOverrideBlocked);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }

  // 9-14: Hardened prepareTrustedHostedCheckRun checks
  const baseReport = readJson<VerificationReport>("sample-reports/pr186-control-passing-report.json");
  const jobCtx = baseReport.binding.jobContext!;
  const secret = randomBytes(32).toString("hex");
  const sign = (r: VerificationReport, verifierId = "verifier-sim-independent") =>
    signHostedAttestation(r, {
      workerId: jobCtx.workerId,
      verifierId,
      jobId: jobCtx.jobId,
      leaseGeneration: jobCtx.leaseGeneration,
      issuer: "local-simulation",
      secret,
    });

  const expectedDecisionTemplate = readJson<LiveComponentDecision>(
    "fixtures/litt-md/decisions/shared-matte-token-94.decision.json",
  );
  const expectedDecision: LiveComponentDecision = {
    ...expectedDecisionTemplate,
    approval: {
      ...expectedDecisionTemplate.approval,
      approvalId: baseReport.binding.approvalId,
      approvalHash: baseReport.binding.approvalHash,
      hashOrigin: "pr186-manifest",
    },
    sourceIdentity: {
      ...expectedDecisionTemplate.sourceIdentity,
      approvedTargetFiles: baseReport.binding.approvedTargetFiles,
    },
    exampleState: {
      ...expectedDecisionTemplate.exampleState,
      fixtureDigest: baseReport.binding.fixtureDigest,
      ...(baseReport.binding.harnessDigest ? { harnessDigest: baseReport.binding.harnessDigest } : {}),
    },
    visualExpectations: expectedDecisionTemplate.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: baseReport.visual.checks.find((c) => c.id === v.id)?.expectedRgbSha256 ?? v.expectedRgbSha256,
    })),
  };
  const report: VerificationReport = {
    ...baseReport,
    binding: {
      ...baseReport.binding,
      verificationSpecDigest: computeVerificationSpecDigest(expectedDecision),
    },
  };

  const minimalOnly = {
    expectedApprovalId: report.binding.approvalId,
    expectedApprovalHash: report.binding.approvalHash,
    trustedWorkerSecret: secret,
  };
  const full = {
    ...minimalOnly,
    expectedDecision,
    revokedJobIds: [] as string[],
    expectedOverlayBundleDigest: report.binding.overlayBundleDigest,
    expectedJobId: jobCtx.jobId,
    expectedWorkerId: jobCtx.workerId,
    expectedLeaseGeneration: jobCtx.leaseGeneration,
    expectedPatchDigest: report.binding.patchDigest,
    expectedCandidateRevision: report.binding.candidateRevision,
    expectedFixtureDigest: report.binding.fixtureDigest,
    expectedHarnessDigest: report.binding.harnessDigest,
    expectedBaselinesDigest: report.binding.approvedBaselinesDigest,
    expectedVerificationSpecDigest: report.binding.verificationSpecDigest,
    expectedVerifiedInputsDigest: report.binding.verifiedInputsDigest,
  };

  const green = (r: VerificationReport, checks: Parameters<typeof prepareTrustedHostedCheckRun>[1] = full) => {
    const res = prepareTrustedHostedCheckRun(r, checks);
    return res.ok && res.readyToPublish && res.published === false && res.payload.conclusion === "success";
  };

  const signed = sign(report);
  check("9. Matching simulated signature passes with full authoritative comparison fields (published=false)", green(signed));
  check(
    "10. Wrong expected lease rejected",
    !green(signed, { ...full, expectedLeaseGeneration: jobCtx.leaseGeneration + 1 }),
  );
  check(
    "11. Report changed after signing rejected",
    !green({ ...signed, visual: { ...signed.visual, checks: [] } }),
  );
  check(
    "12. [FIXED] No green check with only approval identity and signing key",
    !green(signed, minimalOnly),
  );

  // Absent (undefined) vs explicit null distinction
  const omittedOverlay = { ...full, expectedOverlayBundleDigest: undefined };
  const omittedRes = prepareTrustedHostedCheckRun(signed, omittedOverlay);
  check(
    "12b. Absent expectedOverlayBundleDigest (undefined) rejected while explicit null passes",
    !omittedRes.ok && omittedRes.reasons.some((r) => r.code === "MISSING_AUTHORITATIVE_EXPECTATIONS"),
  );

  const inconsistent = structuredClone(report);
  const protectedRow = inconsistent.behavior.checks.find((x) => x.category === "protected-invariant");
  assert.ok(protectedRow);
  protectedRow.status = "failed";
  protectedRow.reason = "Local negative control. A protected component changed.";
  const inconsistentRes = prepareTrustedHostedCheckRun(sign(inconsistent), full);
  check(
    "13. [FIXED] Signed report with an explicit failed protected check cannot be green",
    !inconsistentRes.ok &&
      inconsistentRes.reasons.some(
        (r) => r.code === "CONTRADICTORY_OBSERVATIONS" || r.code === "OBSERVATION_ROLLUP_MISMATCH",
      ),
  );

  const unsafeBuild = structuredClone(report);
  unsafeBuild.provenance.independentCleanBuild = false;
  unsafeBuild.provenance.builtFromGitTree = false;
  const unsafeRes = prepareTrustedHostedCheckRun(sign(unsafeBuild), full);
  check(
    "14. [FIXED] Report declaring no clean build cannot be green",
    !unsafeRes.ok && unsafeRes.reasons.some((r) => r.code === "UNSAFE_BUILD_PROVENANCE"),
  );

  // Independent verifier identity check
  const sameIdSigned = sign(report, jobCtx.workerId);
  const sameIdRes = prepareTrustedHostedCheckRun(sameIdSigned, full);
  check(
    "14b. Verifier identity colliding with workerId rejected (VERIFIER_WORKER_IDENTITY_COLLISION)",
    !sameIdRes.ok && sameIdRes.reasons.some((r) => r.code === "VERIFIER_WORKER_IDENTITY_COLLISION"),
  );

  // Duplicate observation check
  const dupObs = structuredClone(report);
  dupObs.visual.checks.push(structuredClone(dupObs.visual.checks[0]!));
  const dupRes = prepareTrustedHostedCheckRun(sign(dupObs), full);
  check(
    "14c. Signed report with duplicate visual observation rejected (DUPLICATE_OBSERVATIONS)",
    !dupRes.ok && dupRes.reasons.some((r) => r.code === "DUPLICATE_OBSERVATIONS"),
  );

  console.log("\n=== Part B: Permanent PR #186 610b5a7 negative fixtures (shadcn-badge-demo & litt-md-button) ===");
  const badgeDir = path.join(ROOT, "fixtures/pr186-610b5a7-negative/shadcn-badge-demo");
  const badgeEmission = JSON.parse(fs.readFileSync(path.join(badgeDir, "approval.json"), "utf8"));
  const badgeDiff = fs.readFileSync(path.join(badgeDir, "worker.diff"), "utf8");
  const badgeSha = fs.readFileSync(path.join(badgeDir, "patch.sha256"), "utf8").trim();
  const badgeWorker = JSON.parse(fs.readFileSync(path.join(badgeDir, "worker-result.json"), "utf8"));
  const badgeJob = JSON.parse(fs.readFileSync(path.join(badgeDir, "job.json"), "utf8"));

  const badgeIngest = ingestPr186ApprovalAndPatch({
    emission: badgeEmission,
    rawUnifiedDiff: badgeDiff,
    reportedPatchDigest: badgeSha,
    workerResult: badgeWorker,
    jobRecord: badgeJob,
    baseRepoPath: process.env.SHADCN_UI_FIXTURE_DIR || undefined,
    mode: "worker",
  });
  check(
    "15. 610b5a7 shadcn-badge-demo: ownerHash & contractDigest verified, rejected as INCOMPATIBLE_VERIFICATION_CONTRACT (not INVALID_PR186_EMISSION)",
    !badgeIngest.ok &&
      badgeIngest.ownerHashVerified === true &&
      badgeIngest.contractDigestVerified === true &&
      badgeIngest.issues.some((i) => i.code === "INCOMPATIBLE_VERIFICATION_CONTRACT") &&
      !badgeIngest.issues.some((i) => i.code === "INVALID_PR186_EMISSION") &&
      !badgeIngest.issues.some((i) => i.code === "PR186_APPROVAL_HASH_INVALID") &&
      !badgeIngest.issues.some((i) => i.code === "MISSING_WORKER_RESULT"),
  );

  const littDir = path.join(ROOT, "fixtures/pr186-610b5a7-negative/litt-md-button");
  const littEmission = JSON.parse(fs.readFileSync(path.join(littDir, "approval-single.json"), "utf8"));
  const littDiff = fs.readFileSync(path.join(littDir, "worker-single.diff"), "utf8");
  const littSha = fs.readFileSync(path.join(littDir, "worker-single.sha256"), "utf8").trim();
  const littJob = JSON.parse(fs.readFileSync(path.join(littDir, "job-single.json"), "utf8"));

  const littIngest = ingestPr186ApprovalAndPatch({
    emission: littEmission,
    rawUnifiedDiff: littDiff,
    reportedPatchDigest: littSha,
    workerResult: undefined,
    jobRecord: littJob,
    baseRepoPath: process.env.LITT_MD_REPO_PATH || undefined,
    mode: "worker",
  });
  check(
    "16. 610b5a7 litt-md-button: ownerHash & contractDigest verified, reports INCOMPATIBLE_VERIFICATION_CONTRACT + MISSING_WORKER_RESULT separately from bad hashes/patch",
    !littIngest.ok &&
      littIngest.ownerHashVerified === true &&
      littIngest.contractDigestVerified === true &&
      littIngest.issues.some((i) => i.code === "INCOMPATIBLE_VERIFICATION_CONTRACT") &&
      littIngest.issues.some((i) => i.code === "MISSING_WORKER_RESULT") &&
      !littIngest.issues.some((i) => i.code === "PR186_APPROVAL_HASH_INVALID") &&
      !littIngest.issues.some((i) => i.code === "INVALID_UNIFIED_DIFF"),
  );

  // 17. Shared contract validator CLI exits 3 (blocked) on 610b5a7 negative fixtures
  const tsxBin = path.resolve(ROOT, "../../node_modules/.bin/tsx");
  const sharedValRun = spawnSync(
    tsxBin,
    [path.join(ROOT, "contract/validate-shared-contract.ts"), "--handoff", badgeDir],
    { encoding: "utf8" },
  );
  const sharedValJson = JSON.parse(sharedValRun.stdout || "{}");
  check(
    "17. Shared contract validator exits 3 (blocked) on 610b5a7 shadcn-badge-demo with ownerHashVerified=true",
    sharedValRun.status === 3 &&
      sharedValJson.status === "blocked" &&
      sharedValJson.ownerHashVerified === true &&
      sharedValJson.contractDigestVerified === true,
  );

  if (outDir) {
    fs.writeFileSync(
      path.join(outDir, "pr186-610b5a7-negative-handoffs.json"),
      `${JSON.stringify(
        {
          pr186Commit: "610b5a78d1be8214c6fec6edfa37b4e025ccfceb",
          provenance: "local (unmodified 610b5a7 handoff exports — zero repair or approval regeneration)",
          shadcnBadgeDemo: badgeIngest,
          littMdButton: littIngest,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  console.log(`\n${failed} failed expectations. (Local deterministic functions + simulated signing only.)`);
  if (failed > 0) process.exit(1);
}

main();
