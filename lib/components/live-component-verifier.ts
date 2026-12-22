// lib/components/live-component-verifier.ts
// Independent patch & build verifier (designed as a clean boundary for Neon 2).
// Takes a clean base repository checkout + candidate unified diff + approvalManifest:
//  1. Independently clones a fresh clean checkout and verifies HEAD === approvalManifest.baseSha.
//  2. Independently runs `git apply --check -` and `git apply -` on the candidate diff.
//  3. Independently verifies `git diff --name-only` is a strict subset of approvalManifest.targetFiles
//     and that the SHA-256 digest of the applied `git diff` matches `expectedPatchDigest`.
//  4. Optionally invokes a caller-supplied clean rebuild + Chromium measurement callback against
//     the ACTUAL patched checkout directory on disk (never bypassing diff application).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ComponentApprovalManifest,
  MotionEvidence,
  RepoFileEntry,
} from "./live-component-types";

export type IndependentVerifyInput = {
  sourceRepo: string;
  approvalManifest: ComponentApprovalManifest;
  patchDiff: string;
  expectedPatchDigest: string;
  extraFiles?: readonly RepoFileEntry[];
  /** Optional fresh build + browser verification callback running against the real patched checkoutDir. */
  runBuildAndMeasure?: (patchedCheckoutDir: string) => Promise<MotionEvidence[]>;
};

export type IndependentVerifyResult = {
  verified: boolean;
  verifiedBy: string;
  observedSha: string;
  patchAppliedCleanly: boolean;
  digestMatched: boolean;
  targetFilesMatched: boolean;
  modifiedFiles: string[];
  computedPatchDigest: string;
  motionEvidence: MotionEvidence[];
  error?: string;
};

function runGit(cwd: string, args: string[], input?: string) {
  return spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").trim();
}

export async function verifyPatchedCheckoutIndependently(
  input: IndependentVerifyInput,
): Promise<IndependentVerifyResult> {
  const verifyDir = mkdtempSync(path.join(tmpdir(), "studio-independent-verifier-"));
  try {
    const clone = spawnSync("git", ["clone", "--no-hardlinks", input.sourceRepo, verifyDir], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    if (clone.status !== 0) {
      return {
        verified: false,
        verifiedBy: "independent-git-verifier",
        observedSha: "",
        patchAppliedCleanly: false,
        digestMatched: false,
        targetFilesMatched: false,
        modifiedFiles: [],
        computedPatchDigest: "",
        motionEvidence: [],
        error: `Independent clone failed: ${clone.stderr.trim()}`,
      };
    }

    const observedSha = runGit(verifyDir, ["rev-parse", "HEAD"]).stdout.trim();
    if (observedSha !== input.approvalManifest.baseSha) {
      return {
        verified: false,
        verifiedBy: "independent-git-verifier",
        observedSha,
        patchAppliedCleanly: false,
        digestMatched: false,
        targetFilesMatched: false,
        modifiedFiles: [],
        computedPatchDigest: "",
        motionEvidence: [],
        error: `Independent verifier observed commit drift: expected ${input.approvalManifest.baseSha}, got ${observedSha}`,
      };
    }

    for (const extra of input.extraFiles ?? []) {
      const rel = normalizePath(extra.path);
      const abs = path.join(verifyDir, rel);
      const parent = path.dirname(abs);
      if (!existsSync(parent)) spawnSync("mkdir", ["-p", parent]);
      writeFileSync(abs, extra.content, "utf8");
      runGit(verifyDir, ["add", rel]);
    }

    const check = runGit(verifyDir, ["apply", "--check", "-"], input.patchDiff);
    if (check.status !== 0) {
      return {
        verified: false,
        verifiedBy: "independent-git-verifier",
        observedSha,
        patchAppliedCleanly: false,
        digestMatched: false,
        targetFilesMatched: false,
        modifiedFiles: [],
        computedPatchDigest: "",
        motionEvidence: [],
        error: `Independent git apply --check failed: ${check.stderr.trim()}`,
      };
    }

    const applied = runGit(verifyDir, ["apply", "-"], input.patchDiff);
    if (applied.status !== 0) {
      return {
        verified: false,
        verifiedBy: "independent-git-verifier",
        observedSha,
        patchAppliedCleanly: false,
        digestMatched: false,
        targetFilesMatched: false,
        modifiedFiles: [],
        computedPatchDigest: "",
        motionEvidence: [],
        error: `Independent git apply failed: ${applied.stderr.trim()}`,
      };
    }

    const modifiedFiles = runGit(verifyDir, ["diff", "--name-only"])
      .stdout.split("\n")
      .map(normalizePath)
      .filter(Boolean);
    const approvedSet = new Set(input.approvalManifest.targetFiles.map(normalizePath));
    const targetFilesMatched =
      modifiedFiles.length > 0 && modifiedFiles.every((f) => approvedSet.has(f));

    const canonicalDiff = runGit(verifyDir, ["diff"]).stdout;
    const computedPatchDigest = createHash("sha256")
      .update(canonicalDiff, "utf8")
      .digest("hex");
    const digestMatched = computedPatchDigest === input.expectedPatchDigest;

    if (!targetFilesMatched || !digestMatched) {
      return {
        verified: false,
        verifiedBy: "independent-git-verifier",
        observedSha,
        patchAppliedCleanly: true,
        digestMatched,
        targetFilesMatched,
        modifiedFiles,
        computedPatchDigest,
        motionEvidence: [],
        error: !targetFilesMatched
          ? `Modified files (${modifiedFiles.join(", ")}) do not match approved targetFiles`
          : `Patch digest mismatch: expected ${input.expectedPatchDigest}, computed ${computedPatchDigest}`,
      };
    }

    let motionEvidence: MotionEvidence[] = [];
    if (input.runBuildAndMeasure) {
      motionEvidence = await input.runBuildAndMeasure(verifyDir);
    }

    const allMeasurementsPassed =
      motionEvidence.length === 0 ||
      motionEvidence.every((ev) => ev.measurements.every((m) => m.passed));

    return {
      verified: allMeasurementsPassed && motionEvidence.length > 0,
      verifiedBy: "independent-git-verifier",
      observedSha,
      patchAppliedCleanly: true,
      digestMatched,
      targetFilesMatched,
      modifiedFiles,
      computedPatchDigest,
      motionEvidence,
    };
  } finally {
    rmSync(verifyDir, { recursive: true, force: true });
  }
}
