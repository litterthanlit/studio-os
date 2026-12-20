// lib/components/live-component-worker.ts
// Real cloud implementation worker executor.
// Clones/stages an isolated clean git checkout at baseSha, enforces stop-on-drift directly
// against `git rev-parse HEAD`, generates the scoped patch, applies it with REAL `git apply --check`
// and `git apply`, verifies modified files against the frozen approval manifest, and computes
// the real SHA-256 patch digest.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateScopedPatch } from "./live-component-controls";
import { extractIntendedEditableChanges } from "./verification-contract";
import type {
  BindingInventory,
  ComponentApprovalManifest,
  RepoFileEntry,
} from "./live-component-types";

export type WorkerExecutionInput = {
  /** Local git repo path or remote git URL (read-only clone; never pushes). */
  sourceRepo: string;
  approvalManifest: ComponentApprovalManifest;
  inventory: BindingInventory;
  /** Optional synthetic call-site overlay files (e.g., workspace preview file not yet committed). */
  extraFiles?: readonly RepoFileEntry[];
  /** Keep the isolated patched checkout on disk so an independent verifier can inspect/rebuild it. */
  keepCheckout?: boolean;
};

export type WorkerExecutionResult =
  | {
      ok: true;
      state: "candidate_ready";
      observedSha: string;
      driftDetected: false;
      patchDiff: string;
      patchDigest: string;
      targetFiles: string[];
      checkoutDir?: string;
    }
  | {
      ok: false;
      state: "needs_attention" | "failed";
      observedSha: string;
      driftDetected: boolean;
      error: string;
    };

function runGit(cwd: string, args: string[], input?: string) {
  return spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").trim();
}

/**
 * Executes an approved component change inside an isolated git clone/checkout:
 *  1. Clones `sourceRepo` into a disposable temp directory (read-only; never touches source).
 *  2. Verifies `git rev-parse HEAD === approvalManifest.baseSha` (stops on drift!).
 *  3. Reads the real target files from the checkout and generates the scoped unified diff.
 *  4. Applies the diff via REAL `git apply --check -` and `git apply -`.
 *  5. Confirms `git diff --name-only` is a strict subset of `approvalManifest.targetFiles`.
 *  6. Computes the SHA-256 `patchDigest` of the resulting `git diff`.
 */
export function executeApprovedComponentJob(
  input: WorkerExecutionInput,
): WorkerExecutionResult {
  const workDir = mkdtempSync(path.join(tmpdir(), "studio-cloud-worker-"));
  let cleaned = false;
  const cleanup = () => {
    if (!cleaned && !input.keepCheckout) {
      cleaned = true;
      rmSync(workDir, { recursive: true, force: true });
    }
  };

  try {
    const clone = spawnSync("git", ["clone", "--no-hardlinks", input.sourceRepo, workDir], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    if (clone.status !== 0) {
      cleanup();
      return {
        ok: false,
        state: "failed",
        observedSha: "",
        driftDetected: false,
        error: `git clone failed: ${clone.stderr.trim()}`,
      };
    }

    const headRes = runGit(workDir, ["rev-parse", "HEAD"]);
    const observedSha = headRes.stdout.trim();
    if (headRes.status !== 0 || !observedSha) {
      cleanup();
      return {
        ok: false,
        state: "failed",
        observedSha: "",
        driftDetected: false,
        error: `Could not determine checkout HEAD: ${headRes.stderr.trim()}`,
      };
    }

    // Stop on base commit drift BEFORE modifying any file.
    if (observedSha !== input.approvalManifest.baseSha) {
      cleanup();
      return {
        ok: false,
        state: "needs_attention",
        observedSha,
        driftDetected: true,
        error: `BASE_COMMIT_DRIFT: expected ${input.approvalManifest.baseSha}, observed ${observedSha}`,
      };
    }

    // Read all required target files from the real checkout (plus any extra workspace files).
    const fileSet = new Map<string, string>();
    const pathsToRead = new Set<string>([
      ...input.approvalManifest.targetFiles.map(normalizePath),
      ...input.inventory.bindings.map((b) => normalizePath(b.sourceFile)),
      ...input.inventory.bindings.flatMap((b) =>
        b.scopes.map((s) => normalizePath(s.targetFile)),
      ),
    ]);
    for (const rel of pathsToRead) {
      if (!rel) continue;
      const abs = path.join(workDir, rel);
      if (existsSync(abs)) {
        fileSet.set(rel, readFileSync(abs, "utf8"));
      }
    }
    for (const extra of input.extraFiles ?? []) {
      const rel = normalizePath(extra.path);
      fileSet.set(rel, extra.content);
      const abs = path.join(workDir, rel);
      const parent = path.dirname(abs);
      if (!existsSync(parent)) {
        spawnSync("mkdir", ["-p", parent]);
      }
      writeFileSync(abs, extra.content, "utf8");
      // Stage extra preview file in git index so `git apply` and `git diff` compute modification hunks cleanly.
      runGit(workDir, ["add", rel]);
    }

    const files: RepoFileEntry[] = [...fileSet.entries()].map(([p, content]) => ({
      path: p,
      content,
    }));

    // Filter out unchanged defaults / unchanged requires-code entries defensively so the
    // patcher receives ONLY intended editable changes (still rejecting changed requires-code!).
    const extracted = extractIntendedEditableChanges(
      input.inventory,
      input.approvalManifest.values,
    );
    if (!extracted.ok) {
      cleanup();
      return {
        ok: false,
        state: "needs_attention",
        observedSha,
        driftDetected: false,
        error: `${extracted.code}: ${extracted.error}`,
      };
    }

    const patchValues =
      Object.keys(extracted.changes).length > 0
        ? extracted.changes
        : input.approvalManifest.values;

    const patch = generateScopedPatch({
      inventory: input.inventory,
      values: patchValues,
      scope: input.approvalManifest.scope,
      files,
      ...(input.approvalManifest.callSiteMatcher
        ? { callSiteMatcher: input.approvalManifest.callSiteMatcher }
        : {}),
    });

    if (!patch.ok) {
      cleanup();
      return {
        ok: false,
        state: "needs_attention",
        observedSha,
        driftDetected: false,
        error: `Scoped patch generation failed: ${patch.error}`,
      };
    }

    // Verify clean apply via REAL `git apply --check -`, then apply via REAL `git apply -`.
    const checkApply = runGit(workDir, ["apply", "--check", "-"], patch.unifiedDiff);
    if (checkApply.status !== 0) {
      cleanup();
      return {
        ok: false,
        state: "needs_attention",
        observedSha,
        driftDetected: false,
        error: `git apply --check failed: ${checkApply.stderr.trim()}`,
      };
    }

    const applyRes = runGit(workDir, ["apply", "-"], patch.unifiedDiff);
    if (applyRes.status !== 0) {
      cleanup();
      return {
        ok: false,
        state: "failed",
        observedSha,
        driftDetected: false,
        error: `git apply failed: ${applyRes.stderr.trim()}`,
      };
    }

    // Confirm actual git-modified files match approved targetFiles strictly.
    const namesRes = runGit(workDir, ["diff", "--name-only"]);
    const modifiedFiles = namesRes.stdout
      .split("\n")
      .map(normalizePath)
      .filter(Boolean);
    const approvedSet = new Set(input.approvalManifest.targetFiles.map(normalizePath));
    for (const mf of modifiedFiles) {
      if (!approvedSet.has(mf)) {
        cleanup();
        return {
          ok: false,
          state: "failed",
          observedSha,
          driftDetected: false,
          error: `UNAPPROVED_TARGET_FILES: git diff modified "${mf}" outside approved targetFiles`,
        };
      }
    }

    const gitDiffRes = runGit(workDir, ["diff"]);
    const canonicalDiff = gitDiffRes.stdout;
    const patchDigest = sha256(canonicalDiff);

    if (!input.keepCheckout) {
      cleanup();
    }

    return {
      ok: true,
      state: "candidate_ready",
      observedSha,
      driftDetected: false,
      patchDiff: canonicalDiff,
      patchDigest,
      targetFiles: modifiedFiles,
      ...(input.keepCheckout ? { checkoutDir: workDir } : {}),
    };
  } catch (error) {
    cleanup();
    return {
      ok: false,
      state: "failed",
      observedSha: "",
      driftDetected: false,
      error: error instanceof Error ? error.message : "Worker execution failed",
    };
  }
}
