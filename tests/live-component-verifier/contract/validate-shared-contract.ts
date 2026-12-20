#!/usr/bin/env node
/**
 * Small shared validation test for Neon 1 <-> Neon 2 handoff directories.
 * Validates unmodified PR #186 exports (approval, worker-result, worker.diff, patch.sha256, job)
 * strictly against `EmbeddedVerificationContractSchema`, exact owner `approvalHash`,
 * `verificationContractDigest`, exact UTF-8 `patchDigest`, and single-worker binding.
 *
 * Usage:
 *   npx tsx tests/live-component-verifier/contract/validate-shared-contract.ts \
 *     --handoff <dir> [--repo <pinned-repo-path>]
 *
 * Exit codes:
 *   0 = valid shared handoff ready for Chromium verification
 *   3 = blocked (missing/incompatible contract, missing worker proof, or digest/hash mismatch)
 */
import fs from "node:fs";
import path from "node:path";
import { ingestPr186ApprovalAndPatch } from "../integration/pr186-bridge";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function findFirst(dir: string, names: string[]): string | null {
  for (const n of names) {
    const p = path.join(dir, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function main(): void {
  const handoffDir = arg("handoff");
  const repoPath = arg("repo");
  if (!handoffDir) {
    process.stderr.write("Usage: validate-shared-contract.ts --handoff <dir> [--repo <path>]\n");
    process.exit(2);
  }
  const absDir = path.resolve(handoffDir);
  const approvalFile = findFirst(absDir, ["approval.json", "approval-single.json"]);
  const diffFile = findFirst(absDir, ["worker.diff", "worker-single.diff"]);
  const shaFile = findFirst(absDir, ["patch.sha256", "worker-single.sha256"]);
  const workerFile = findFirst(absDir, ["worker-result.json", "worker-result-single.json"]);
  const jobFile = findFirst(absDir, ["job.json", "job-single.json"]);

  if (!approvalFile || !diffFile) {
    process.stdout.write(
      `${JSON.stringify({ status: "blocked", reason: "Missing approval.json or worker.diff in handoff dir." }, null, 2)}\n`,
    );
    process.exit(3);
  }

  const emission = JSON.parse(fs.readFileSync(approvalFile, "utf8"));
  const rawUnifiedDiff = fs.readFileSync(diffFile, "utf8");
  const reportedPatchDigest = shaFile ? fs.readFileSync(shaFile, "utf8").trim() : undefined;
  const workerResult = workerFile ? JSON.parse(fs.readFileSync(workerFile, "utf8")) : undefined;
  const jobRecord = jobFile ? JSON.parse(fs.readFileSync(jobFile, "utf8")) : undefined;

  const result = ingestPr186ApprovalAndPatch({
    emission,
    rawUnifiedDiff,
    reportedPatchDigest,
    baseRepoPath: repoPath ? path.resolve(repoPath) : undefined,
    workerResult,
    jobRecord,
    mode: "worker",
  });

  if (result.ok) {
    process.stdout.write(
      `${JSON.stringify(
        {
          status: "ready",
          preservedApprovalId: result.preservedApprovalId,
          preservedApprovalHash: result.preservedApprovalHash,
          ownerHashVerified: result.ownerHashVerified,
          contractDigestVerified: result.contractDigestVerified,
          verificationSpecDigest: result.verificationSpecDigest,
          patchDigest: result.patchDigest,
          observedChangedFiles: result.observedChangedFiles,
          workerBinding: result.workerBinding,
        },
        null,
        2,
      )}\n`,
    );
    process.exit(0);
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        status: "blocked",
        preservedApprovalId: result.preservedApprovalId,
        preservedApprovalHash: result.preservedApprovalHash,
        ownerHashVerified: result.ownerHashVerified,
        contractDigestVerified: result.contractDigestVerified,
        computedPatchDigest: result.computedPatchDigest,
        observedChangedFiles: result.observedChangedFiles,
        incompatibleContractPaths: result.incompatibleContractPaths,
        issues: result.issues,
      },
      null,
      2,
    )}\n`,
  );
  process.exit(3);
}

main();
