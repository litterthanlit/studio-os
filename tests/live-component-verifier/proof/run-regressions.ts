import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeVerificationSpecDigest, type LiveComponentDecision, sha256Hex } from "../contract/decision";
import { RepositoryFixtureSchema } from "../contract/fixture";
import {
  prepareTrustedHostedCheckRun,
  signHostedAttestation,
  validateEvidenceBinding,
  type VerificationReport,
} from "../contract/report";
import {
  computePr186ManifestHash,
  type EmbeddedVerificationContract,
  ingestPr186ApprovalAndPatch,
  type Pr186ApprovalEmission,
} from "../integration/pr186-bridge";
import { buildCandidateCleanly } from "../src/builder";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function readJson<T>(relPath: string): T {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), "utf8")) as T;
}

/**
 * Fast deterministic regression suite turning every diagnostic from Astra's recheck ZIP
 * into permanent red-to-green regression gates (runs locally in ~1s without external repos):
 *
 *  R1. Clean Git-tree builds exclude uncommitted files (Astra review-build.ts).
 *  R2. Changing harness files changes harnessDigest & invalidates prior evidence (Astra review-build.ts).
 *  R3. Exact UTF-8 patchDigest preserved (separate from overlayBundleDigest); absent or wrong 64-hex digest rejected.
 *  R4. Independent changed-file derivation rejects patches touching files outside approved targetFiles.
 *  R5. Malformed unified diffs (missing trailing newline, 0-context corrupt hunk) rejected verbatim.
 *  R6. Verbatim Badge negative case (approval.json + failed worker-result.json + reference control.diff):
 *      owner approvalHash preserved & verified, failed worker rejected, reference diff never substituted.
 *  R7. Complete-evidence attestation & observation validation: emptying visual.checks on a signed report
 *      fails BOTH signature verification AND observation completeness; stale jobs, leases, and revoked jobs
 *      fail validation and are refused by prepareTrustedHostedCheckRun.
 */
function main(): void {
  const outDir = process.env.REGRESSION_OUT_DIR
    ? path.resolve(process.env.REGRESSION_OUT_DIR)
    : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  console.log("=== R1 & R2 & R3 & R4: Git-tree isolation, harnessDigest, exact patchDigest, and changed files ===");
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "neon2-reg-build-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const put = (file: string, body: string) => fs.writeFileSync(path.join(repoDir, file), body, "utf8");
  const acmeFixture = RepositoryFixtureSchema.parse(readJson("fixtures/acme-billing/fixture.json"));

  try {
    git("init", "-q");
    put(
      "build.mjs",
      "import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', ['title','text','example'].map(p=>fs.readFileSync(p,'utf8').trim()).join(' '));",
    );
    put("title", "Original\n");
    put("text", "Committed\n");
    git("add", "title", "text", "build.mjs");
    git("-c", "user.email=local@example.invalid", "-c", "user.name=Review", "commit", "-qm", "Local fixture");
    const expectedBaseRevision = git("rev-parse", "HEAD");
    const unifiedDiff = "diff --git a/title b/title\n--- a/title\n+++ b/title\n@@ -1 +1 @@\n-Original\n+Patched\n";
    const expectedRawSha = sha256Hex(Buffer.from(unifiedDiff, "utf8"));

    const runBuild = (example: string, approvedTargetFiles?: string[]) => {
      const res = buildCandidateCleanly(acmeFixture, {
        baseRepoPath: repoDir,
        label: "regression",
        expectedBaseRevision,
        unifiedDiff,
        expectedPatchDigest: expectedRawSha,
        approvedTargetFiles,
        harnessFiles: [{ relativePath: "example", content: example }],
      });
      try {
        return {
          rendered: fs.readFileSync(path.join(res.distDir, res.entryFile), "utf8"),
          candidateRevision: res.candidateRevision,
          patchDigest: res.patchDigest,
          overlayBundleDigest: res.overlayBundleDigest,
          harnessDigest: res.harnessDigest,
          bundleDigest: res.bundleDigest,
          builtFromGitTree: res.builtFromGitTree,
          observedChangedFiles: res.observedChangedFiles,
          unapprovedChangedFiles: res.unapprovedChangedFiles,
        };
      } finally {
        res.cleanup();
      }
    };

    const clean = runBuild("Sample-A", ["title"]);
    // Mutate tracked working-tree file WITHOUT committing (Astra review-build.ts reproduction).
    put("text", "Uncommitted\n");
    const dirty = runBuild("Sample-A", ["title"]);
    put("text", "Committed\n");
    const changedHarness = runBuild("Sample-B", ["title"]);
    const unapprovedFileRun = runBuild("Sample-A", ["other-file.txt"]);

    // R1: Uncommitted file MUST NOT leak into clean Git-tree build!
    assert.equal(clean.builtFromGitTree, true);
    assert.equal(dirty.builtFromGitTree, true);
    assert.equal(clean.rendered, "Patched Committed Sample-A");
    assert.equal(dirty.rendered, "Patched Committed Sample-A", "Uncommitted working-tree edits must never leak into build");
    assert.equal(clean.bundleDigest, dirty.bundleDigest, "Clean and dirty working trees must produce bit-identical bundles");
    console.log("  [GREEN · R1] Uncommitted working-tree edits excluded via git archive (clean === dirty bundle).");

    // R2: Changing harness MUST change harnessDigest (invalidating prior evidence)!
    assert.ok(clean.harnessDigest && changedHarness.harnessDigest);
    assert.notEqual(clean.harnessDigest, changedHarness.harnessDigest, "Harness change must change harnessDigest");
    assert.notEqual(clean.bundleDigest, changedHarness.bundleDigest);
    console.log(`  [GREEN · R2] Harness change alters harnessDigest (${clean.harnessDigest.slice(0, 10)} -> ${changedHarness.harnessDigest.slice(0, 10)}).`);

    // R3: patchDigest === exact UTF-8 SHA-256 of unifiedDiff, separate from overlayBundleDigest!
    assert.equal(clean.patchDigest, expectedRawSha);
    assert.equal(clean.overlayBundleDigest, null);
    assert.throws(
      () =>
        buildCandidateCleanly(acmeFixture, {
          baseRepoPath: repoDir,
          label: "wrong-digest",
          expectedBaseRevision,
          unifiedDiff,
          expectedPatchDigest: sha256Hex("wrong bytes"),
          harnessFiles: [{ relativePath: "example", content: "Sample-A" }],
        }),
      /PATCH_DIGEST_MISMATCH/,
    );
    console.log("  [GREEN · R3] patchDigest matches exact UTF-8 diff SHA-256 and rejects mismatched expectedPatchDigest.");

    // R4: Independently derived changed files compared against approved targetFiles!
    assert.deepEqual(clean.observedChangedFiles, ["title"]);
    assert.deepEqual(clean.unapprovedChangedFiles, []);
    assert.deepEqual(unapprovedFileRun.observedChangedFiles, ["title"]);
    assert.deepEqual(unapprovedFileRun.unapprovedChangedFiles, ["title"]);
    console.log("  [GREEN · R4] Independently derived observedChangedFiles flags unapproved target file modifications.");

    // R5: Malformed diffs + missing/wrong 64-hex patchDigest rejected at bridge!
    const badgeContract = readJson<{ verificationContract: EmbeddedVerificationContract }>(
      "fixtures/shadcn-badge/sample-shared-contract-badge-v1.json",
    ).verificationContract;
    const dummyManifest = {
      version: 1 as const,
      decisionId: "dec-malformed",
      projectId: "proj-1",
      componentId: "comp-1",
      exampleId: "ex-1",
      baseSha: expectedBaseRevision,
      inventoryHash: "abc123",
      revision: 1,
      alternativeId: "A",
      scope: "this-use" as const,
      values: { "prop:title": "Patched" },
      targetFiles: ["title"],
      approvedBy: "owner-1",
      approvedAt: 1797555222210,
      verificationContract: badgeContract,
    };
    const dummyApprovalId = "comp-appr-malformed-1";
    const dummyEmission: Pr186ApprovalEmission = {
      decisionId: dummyManifest.decisionId,
      approvalId: dummyApprovalId,
      approvalHash: computePr186ManifestHash(dummyManifest, dummyApprovalId),
      manifest: dummyManifest,
    };

    // 5a. Missing trailing newline diff
    const noNewlineDiff = unifiedDiff.trimEnd();
    const noNewlineRes = ingestPr186ApprovalAndPatch({
      emission: dummyEmission,
      rawUnifiedDiff: noNewlineDiff,
      reportedPatchDigest: sha256Hex(Buffer.from(noNewlineDiff, "utf8")),
      baseRepoPath: repoDir,
    });
    assert.equal(noNewlineRes.ok, false);
    assert.ok(noNewlineRes.issues.some((i) => i.code === "DIFF_MISSING_TRAILING_NEWLINE"));
    assert.ok(noNewlineRes.issues.some((i) => i.code === "INVALID_UNIFIED_DIFF"));

    // 5b. Corrupt hunk diff
    const corruptDiff = "diff --git a/title b/title\n--- a/title\n+++ b/title\n@@ -1,1 +1,1 @@\n-DoesNotExist\n+Patched\n";
    const corruptRes = ingestPr186ApprovalAndPatch({
      emission: dummyEmission,
      rawUnifiedDiff: corruptDiff,
      reportedPatchDigest: sha256Hex(Buffer.from(corruptDiff, "utf8")),
      baseRepoPath: repoDir,
    });
    assert.equal(corruptRes.ok, false);
    assert.ok(corruptRes.issues.some((i) => i.code === "INVALID_UNIFIED_DIFF"));

    // 5c. Wrong 64-hex digest & absent digest
    const wrongDigestRes = ingestPr186ApprovalAndPatch({
      emission: dummyEmission,
      rawUnifiedDiff: unifiedDiff,
      reportedPatchDigest: sha256Hex("other bytes"),
      baseRepoPath: repoDir,
    });
    assert.equal(wrongDigestRes.ok, false);
    assert.ok(wrongDigestRes.issues.some((i) => i.code === "PATCH_DIGEST_MISMATCH"));

    const absentDigestRes = ingestPr186ApprovalAndPatch({
      emission: dummyEmission,
      rawUnifiedDiff: unifiedDiff,
      baseRepoPath: repoDir,
    });
    assert.equal(absentDigestRes.ok, false);
    assert.ok(absentDigestRes.issues.some((i) => i.code === "MISSING_PATCH_DIGEST"));

    // 5d. Diff touching file outside manifest.targetFiles
    const wrongTargetManifest = { ...dummyManifest, targetFiles: ["other-file.txt"] };
    const wrongTargetEmission: Pr186ApprovalEmission = {
      decisionId: wrongTargetManifest.decisionId,
      approvalId: "comp-appr-wrong-target",
      approvalHash: computePr186ManifestHash(wrongTargetManifest, "comp-appr-wrong-target"),
      manifest: wrongTargetManifest,
    };
    const unapprovedBridgeRes = ingestPr186ApprovalAndPatch({
      emission: wrongTargetEmission,
      rawUnifiedDiff: unifiedDiff,
      reportedPatchDigest: expectedRawSha,
      baseRepoPath: repoDir,
    });
    assert.equal(unapprovedBridgeRes.ok, false);
    assert.ok(unapprovedBridgeRes.issues.some((i) => i.code === "UNAPPROVED_CHANGED_FILES"));
    console.log("  [GREEN · R5] Malformed diffs, absent/wrong 64-hex patchDigest, and unapproved files rejected at bridge.");

    if (outDir) {
      fs.writeFileSync(
        path.join(outDir, "regression-build-isolation.json"),
        `${JSON.stringify({ clean, dirty, changedHarness, unapprovedFileRun }, null, 2)}\n`,
        "utf8",
      );
    }
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }

  console.log("\n=== R6: Verbatim Badge negative case (failed worker, untouched owner approval, reference control.diff) ===");
  const badgeApproval = readJson<Pr186ApprovalEmission>("fixtures/shadcn-badge/negative-case/approval.json");
  const badgeWorker = readJson<{ ok: boolean; state: string; error: string }>(
    "fixtures/shadcn-badge/negative-case/worker-result.json",
  );
  const badgeControlMeta = readJson<{ patchDigest: string }>("fixtures/shadcn-badge/negative-case/control.json");
  const badgeControlDiff = fs.readFileSync(
    path.join(ROOT, "fixtures/shadcn-badge/negative-case/control.diff"),
    "utf8",
  );
  assert.equal(badgeWorker.ok, false, "Real Badge worker failed; must stay negative case");
  assert.equal(
    sha256Hex(Buffer.from(badgeControlDiff, "utf8")),
    badgeControlMeta.patchDigest,
    "control.diff exact UTF-8 SHA-256 must match control.json patchDigest",
  );

  const badgeResult = ingestPr186ApprovalAndPatch({
    emission: badgeApproval,
    rawUnifiedDiff: badgeControlDiff,
    reportedPatchDigest: badgeControlMeta.patchDigest,
    workerResult: badgeWorker,
    baseRepoPath: process.env.SHADCN_UI_FIXTURE_DIR?.trim() || undefined,
  });
  assert.equal(badgeResult.ok, false, "Badge negative case must fail ingestion");
  assert.equal(badgeResult.ownerHashVerified, true, "Must verify owner's original approvalHash without regenerating it");
  assert.equal(badgeResult.preservedApprovalId, badgeApproval.approvalId);
  assert.equal(badgeResult.preservedApprovalHash, badgeApproval.approvalHash);
  assert.deepEqual(badgeResult.observedChangedFiles, [
    "apps/v4/registry/new-york-v4/examples/badge-demo.tsx",
  ]);
  assert.ok(badgeResult.issues.some((i) => i.code === "WORKER_EXECUTION_FAILED"));
  assert.ok(badgeResult.issues.some((i) => i.code === "MISSING_VERIFICATION_CONTRACT"));
  assert.ok(!badgeResult.issues.some((i) => i.code === "PATCH_DIGEST_MISMATCH"));
  console.log(
    `  [GREEN · R6] Badge negative case preserved owner approvalHash (${badgeApproval.approvalHash.slice(0, 12)}…), rejected failed worker (WORKER_EXECUTION_FAILED), rejected missing contract, and refused to substitute control.diff.`,
  );

  if (outDir) {
    fs.writeFileSync(
      path.join(outDir, "badge-negative-case-report.json"),
      `${JSON.stringify(
        {
          note: "Negative control using verbatim PR #186 approval.json, failed worker-result.json, and separate diagnostic control.diff (never substituted as worker evidence).",
          gitApplyCheck: process.env.SHADCN_UI_FIXTURE_DIR ? "executed" : "skipped (SHADCN_UI_FIXTURE_DIR not mounted)",
          workerResult: badgeWorker,
          ingestionResult: badgeResult,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  console.log("\n=== R7: Complete-evidence signing, empty visual.checks tamper, stale job/lease, and hosted publish gate ===");
  const basePassReport = readJson<VerificationReport>("sample-reports/billing-profile-passing.report.json");
  // Backfill v1.2 binding fields in memory if sample report was from v1.1 before re-capture,
  // ensuring R7 runs cleanly even standalone before Chromium re-capture.
  const v12Report: VerificationReport = {
    ...basePassReport,
    binding: {
      ...basePassReport.binding,
      overlayBundleDigest: basePassReport.binding.overlayBundleDigest ?? null,
      harnessDigest: basePassReport.binding.harnessDigest ?? sha256Hex("harness-v1"),
      approvedBaselinesDigest: basePassReport.binding.approvedBaselinesDigest ?? sha256Hex("baselines-v1"),
      verifiedInputsDigest: basePassReport.binding.verifiedInputsDigest ?? sha256Hex("inputs-v1"),
      approvedTargetFiles: basePassReport.binding.approvedTargetFiles ?? ["gallery/src/forms.css"],
      observedChangedFiles: basePassReport.binding.observedChangedFiles ?? ["gallery/src/forms.css"],
      unapprovedChangedFiles: basePassReport.binding.unapprovedChangedFiles ?? [],
    },
    provenance: {
      ...basePassReport.provenance,
      builtFromGitTree: true,
    },
  };

  const secret = "reg-test-worker-secret";
  const signed = signHostedAttestation(v12Report, {
    workerId: "worker-sim-1",
    jobId: "job-42",
    leaseGeneration: 3,
    issuer: "studio-cloud-worker-sim",
    secret,
  });

  // 7a. Emptying visual.checks on a signed report MUST fail BOTH signature AND observation completeness!
  const emptiedVisuals: VerificationReport = JSON.parse(JSON.stringify(signed)) as VerificationReport;
  emptiedVisuals.visual.checks = [];
  const emptiedVal = validateEvidenceBinding(emptiedVisuals, {
    expectedApprovalId: signed.binding.approvalId,
    expectedApprovalHash: signed.binding.approvalHash,
    expectedJobId: "job-42",
    expectedLeaseGeneration: 3,
    requireTrustedHosted: true,
    trustedWorkerSecret: secret,
  });
  assert.equal(emptiedVal.ok, false, "Signed report with emptied visual.checks MUST be rejected");
  if (!emptiedVal.ok) {
    assert.ok(emptiedVal.reasons.some((r) => r.code === "UNTRUSTED_HOSTED_CLAIM"), "Signature must cover visual.checks");
    assert.ok(emptiedVal.reasons.some((r) => r.code === "MISSING_REQUIRED_OBSERVATIONS"), "Empty visual.checks must fail observation validation");
  }

  // 7b. Even mutating a single runtime error or coverage note breaks the complete-evidence signature!
  const hiddenError: VerificationReport = JSON.parse(JSON.stringify(signed)) as VerificationReport;
  hiddenError.runtimeErrors.pageErrors.push("Injected post-sign error");
  const hiddenErrorVal = validateEvidenceBinding(hiddenError, {
    expectedApprovalId: signed.binding.approvalId,
    expectedApprovalHash: signed.binding.approvalHash,
    requireTrustedHosted: true,
    trustedWorkerSecret: secret,
  });
  assert.equal(hiddenErrorVal.ok, false);
  if (!hiddenErrorVal.ok) {
    assert.ok(hiddenErrorVal.reasons.some((r) => r.code === "UNTRUSTED_HOSTED_CLAIM"));
    assert.ok(hiddenErrorVal.reasons.some((r) => r.code === "OBSERVATION_ROLLUP_MISMATCH"));
  }

  // 7c. Stale job ID, stale lease generation, and revoked job ID all rejected!
  const staleJobVal = validateEvidenceBinding(signed, {
    expectedApprovalId: signed.binding.approvalId,
    expectedApprovalHash: signed.binding.approvalHash,
    expectedJobId: "job-99",
    expectedLeaseGeneration: 4,
    revokedJobIds: ["job-42"],
    requireTrustedHosted: true,
    trustedWorkerSecret: secret,
  });
  assert.equal(staleJobVal.ok, false);
  if (!staleJobVal.ok) {
    const codes = staleJobVal.reasons.map((r) => r.code);
    assert.ok(codes.includes("STALE_JOB_ID"));
    assert.ok(codes.includes("STALE_LEASE_GENERATION"));
    assert.ok(codes.includes("JOB_REVOKED"));
  }

  // 7d. Hosted publish gate refuses spoofed local `--env hosted` AND tampered signed reports!
  const spoofedLocal = {
    ...v12Report,
    provenance: { ...v12Report.provenance, environment: "hosted" as const, executionTrust: "untrusted-local" as const },
  };
  const blockedPublish = prepareTrustedHostedCheckRun(spoofedLocal, {
    expectedApprovalId: signed.binding.approvalId,
    expectedApprovalHash: signed.binding.approvalHash,
    trustedWorkerSecret: secret,
  });
  assert.equal(blockedPublish.ok, false);
  assert.equal(blockedPublish.published, false);
  assert.equal(blockedPublish.rejectedPayload.conclusion, "failure");

  const blockedTampered = prepareTrustedHostedCheckRun(emptiedVisuals, {
    expectedApprovalId: signed.binding.approvalId,
    expectedApprovalHash: signed.binding.approvalHash,
    expectedJobId: "job-42",
    expectedLeaseGeneration: 3,
    trustedWorkerSecret: secret,
  });
  assert.equal(blockedTampered.ok, false);
  assert.equal(blockedTampered.published, false);

  const bpDecisionTemplate = readJson<LiveComponentDecision>(
    "fixtures/litt-md-billing-profile/decisions/only-billing-save-94.decision.json",
  );
  const bpExpectedDecision = {
    ...bpDecisionTemplate,
    approval: {
      ...bpDecisionTemplate.approval,
      approvalId: signed.binding.approvalId,
      approvalHash: signed.binding.approvalHash,
    },
    sourceIdentity: {
      ...bpDecisionTemplate.sourceIdentity,
      approvedTargetFiles: signed.binding.approvedTargetFiles,
    },
    exampleState: {
      ...bpDecisionTemplate.exampleState,
      fixtureDigest: signed.binding.fixtureDigest,
      ...(signed.binding.harnessDigest ? { harnessDigest: signed.binding.harnessDigest } : {}),
    },
    visualExpectations: bpDecisionTemplate.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: signed.visual.checks.find((c) => c.id === v.id)?.expectedRgbSha256 ?? v.expectedRgbSha256,
    })),
  };
  const bpSignedMatched = signHostedAttestation(
    {
      ...v12Report,
      binding: {
        ...v12Report.binding,
        verificationSpecDigest: computeVerificationSpecDigest(bpExpectedDecision),
      },
    },
    {
      workerId: "worker-sim-1",
      verifierId: "verifier-sim-1",
      jobId: "job-42",
      leaseGeneration: 3,
      issuer: "studio-cloud-verifier-sim",
      secret,
    },
  );

  const allowedSimulated = prepareTrustedHostedCheckRun(bpSignedMatched, {
    expectedApprovalId: bpSignedMatched.binding.approvalId,
    expectedApprovalHash: bpSignedMatched.binding.approvalHash,
    expectedDecision: bpExpectedDecision,
    expectedVerificationSpecDigest: bpSignedMatched.binding.verificationSpecDigest,
    expectedFixtureDigest: bpSignedMatched.binding.fixtureDigest,
    expectedHarnessDigest: bpSignedMatched.binding.harnessDigest,
    expectedBaselinesDigest: bpSignedMatched.binding.approvedBaselinesDigest,
    expectedVerifiedInputsDigest: bpSignedMatched.binding.verifiedInputsDigest,
    expectedCandidateRevision: bpSignedMatched.binding.candidateRevision,
    expectedPatchDigest: bpSignedMatched.binding.patchDigest,
    expectedOverlayBundleDigest: bpSignedMatched.binding.overlayBundleDigest,
    expectedJobId: "job-42",
    expectedWorkerId: "worker-sim-1",
    expectedLeaseGeneration: 3,
    revokedJobIds: [],
    trustedWorkerSecret: secret,
  });
  assert.equal(allowedSimulated.ok, true);
  assert.equal(allowedSimulated.readyToPublish, true);
  assert.equal(allowedSimulated.published, false, "Preparation must stay distinct from external publication");
  assert.equal(allowedSimulated.payload.conclusion, "success");
  console.log(
    "  [GREEN · R7] Complete-evidence signing, empty visual.checks rejection, stale job/lease/revocation rejection, and trusted hosted preparation gate all passed (simulated signing only).",
  );

  console.log("\nALL REGRESSION GATES (R1-R7) GREEN.");
}

main();
