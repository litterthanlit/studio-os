import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RepositoryFixture } from "../contract/fixture";
import { sha256Hex, stableSerialize } from "../contract/decision";

export type CandidateFileOverlay = {
  /** Path relative to the candidate workspace root. */
  relativePath: string;
  /** Exact UTF-8 file content to write. */
  content: string;
};

export type CandidateSourceSpec = {
  /** Human-readable candidate label (e.g. "Save instance", "Shared Matte token"). */
  label: string;
  /** Path to the base repository directory (git repo or clean source tree). */
  baseRepoPath: string;
  /** Expected git commit revision of `baseRepoPath` (exported cleanly via `git archive` — never dirty worktree). */
  expectedBaseRevision?: string;
  /** Optional git commit SHA/ref inside `baseRepoPath` to check out cleanly as the candidate revision. */
  candidateCommit?: string;
  /** Optional exact UTF-8 unified diff applied cleanly on top of the approved Git tree. */
  unifiedDiff?: string;
  /** Optional expected SHA-256 of exact UTF-8 `unifiedDiff` bytes (rejects mismatch before building). */
  expectedPatchDigest?: string;
  /** Optional deterministic file replacements applied on top of the base revision (hashed separately as overlayBundleDigest). */
  fileOverlays?: CandidateFileOverlay[];
  /** Optional harness files copied into the workspace (hashed separately as harnessDigest so changes invalidate prior evidence). */
  harnessFiles?: CandidateFileOverlay[];
  /** Optional allowlist of approved repository file paths; independently compared against observed changed files. */
  approvedTargetFiles?: string[];
  /**
   * Optional preinstalled node_modules directory to symlink into the build workingDir
   * so cloud workers and local proof suites avoid repeated network installs.
   */
  sharedNodeModulesPath?: string;
  /**
   * Optional intentional test hook: simulate leftover preview overrides (ONLY for negative proof tests).
   * In normal runs this is undefined and all preview overrides are strictly stripped.
   */
  unsafeKeepPreviewOverrideForNegativeTest?: boolean;
};

export type CleanBuildResult = {
  workspaceDir: string;
  distDir: string;
  entryFile: string;
  candidateLabel: string;
  baseRevision: string;
  candidateRevision: string;
  /** SHA-256 of the exact UTF-8 bytes of `unifiedDiff` (null when candidate has no unified diff). */
  patchDigest: string | null;
  /** Separate SHA-256 of structured `fileOverlays` (never conflated with `patchDigest`). */
  overlayBundleDigest: string | null;
  /** Deterministic SHA-256 of `harnessFiles` overlaid for verification (changing harness invalidates prior evidence). */
  harnessDigest: string | null;
  /** Independently derived list of repository files modified between `baseRevision` and the candidate patch/commit. */
  observedChangedFiles: string[];
  /** Subset of `observedChangedFiles` not allowed by `approvedTargetFiles`. */
  unapprovedChangedFiles: string[];
  /** Deterministic SHA-256 of the independently built production output directory. */
  bundleDigest: string;
  /** True when the candidate was exported cleanly from Git object store (`git archive`), excluding uncommitted working-tree files. */
  builtFromGitTree: boolean;
  previewOverridesStripped: boolean;
  buildDurationMs: number;
  cleanup: () => void;
};

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
}

function copyDirectoryClean(
  src: string,
  dest: string,
  skipNames = new Set([".git", "node_modules", "dist", ".next"]),
): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryClean(srcPath, destPath, skipNames);
    } else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(srcPath);
      fs.symlinkSync(target, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function walkFilesSorted(rootDir: string, currentDir = rootDir): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (
      entry.name === ".git" ||
      entry.name === "node_modules" ||
      entry.name === ".sandbox-tmp" ||
      entry.name === ".sandbox-home"
    ) {
      continue;
    }
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesSorted(rootDir, full));
    } else if (entry.isFile()) {
      results.push(path.relative(rootDir, full).split(path.sep).join("/"));
    }
  }
  return results.sort();
}

function snapshotTreeHashes(rootDir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const relPath of walkFilesSorted(rootDir)) {
    map.set(relPath, sha256Hex(fs.readFileSync(path.join(rootDir, relPath))));
  }
  return map;
}

function diffTreeSnapshots(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed = new Set<string>();
  for (const [file, hash] of before.entries()) {
    if (after.get(file) !== hash) changed.add(file);
  }
  for (const [file, hash] of after.entries()) {
    if (before.get(file) !== hash) changed.add(file);
  }
  return [...changed].sort();
}

export function computeDirectoryDigest(dir: string): string {
  const files = walkFilesSorted(dir);
  const entries = files.map((relPath) => {
    const content = fs.readFileSync(path.join(dir, relPath));
    return { path: relPath, sha256: sha256Hex(content), bytes: content.byteLength };
  });
  return sha256Hex(stableSerialize(entries));
}

export function computeHarnessFilesDigest(harnessFiles?: readonly CandidateFileOverlay[]): string | null {
  if (!harnessFiles || harnessFiles.length === 0) return null;
  const sorted = [...harnessFiles]
    .map((f) => ({ relativePath: normalizeRelPath(f.relativePath), content: f.content }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return sha256Hex(stableSerialize(sorted));
}

export function computeOverlayBundleDigest(overlays?: readonly CandidateFileOverlay[]): string | null {
  if (!overlays || overlays.length === 0) return null;
  const sorted = [...overlays]
    .map((f) => ({ relativePath: normalizeRelPath(f.relativePath), content: f.content }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return sha256Hex(stableSerialize(sorted));
}

function exportGitTreeClean(repoPath: string, revSpec: string, workspaceDir: string): string {
  const commitSha = execFileSync("git", ["rev-parse", `${revSpec}^{commit}`], {
    cwd: repoPath,
    encoding: "utf8",
  }).trim();
  const tarBuffer = execFileSync("git", ["archive", "--format=tar", commitSha], {
    cwd: repoPath,
    maxBuffer: 256 * 1024 * 1024,
  });
  execFileSync("tar", ["-xf", "-"], { cwd: workspaceDir, input: tarBuffer });
  return commitSha;
}

const SAFE_INHERITED_ENV_KEYS = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "NO_COLOR", "CI"] as const;

const UNSAFE_FIXTURE_ENV_KEY_EXACT = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "BASH_ENV",
  "ENV",
  "PROMPT_COMMAND",
  "IFS",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NPM_CONFIG_REGISTRY",
  "NPM_CONFIG_CACHE",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "PATH",
]);

const SENSITIVE_ENV_KEY_PATTERN =
  /(SECRET|TOKEN|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|SIGN|CERT|AWS_|GCP_|GOOGLE_|GH_|GITHUB_|CONVEX_|OPENAI_|ANTHROPIC_|GEMINI_|STUDIO_TRUSTED_|STUDIO_SERVICE_)/i;

/**
 * Validates that a fixture-supplied buildEnv key is safe (no secrets, no loader/shell/git hijack vars).
 */
export function assertSafeBuildEnvKey(key: string): void {
  const upper = key.trim().toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(upper) || UNSAFE_FIXTURE_ENV_KEY_EXACT.has(upper) || SENSITIVE_ENV_KEY_PATTERN.test(upper)) {
    throw new Error(
      `UNSAFE_BUILD_ENV_OVERRIDE: fixture buildEnv attempted to set disallowed or sensitive variable "${key}".`,
    );
  }
}

/**
 * Constructs an explicit, minimal environment for untrusted repository build and browser subprocesses.
 * NEVER inherits arbitrary parent process.env variables (such as STUDIO_TRUSTED_WORKER_SECRET or host tokens).
 */
export function buildMinimalSubprocessEnv(sandboxRoot: string): NodeJS.ProcessEnv {
  const sandboxTmp = path.join(sandboxRoot, ".sandbox-tmp");
  const sandboxHome = path.join(sandboxRoot, ".sandbox-home");
  fs.mkdirSync(sandboxTmp, { recursive: true });
  fs.mkdirSync(sandboxHome, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    HOME: sandboxHome,
    TMPDIR: sandboxTmp,
    TEMP: sandboxTmp,
    TMP: sandboxTmp,
    NODE_ENV: "production",
  };
  for (const key of SAFE_INHERITED_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) {
      env[key] = val;
    }
  }
  if (!env.PATH) {
    env.PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  }
  return env;
}

function buildSanitizedEnv(
  fixture: RepositoryFixture,
  sandboxRoot: string,
  keepOverrides = false,
): NodeJS.ProcessEnv {
  const env = buildMinimalSubprocessEnv(sandboxRoot);
  for (const [key, value] of Object.entries(fixture.build.buildEnv)) {
    assertSafeBuildEnvKey(key);
    env[key] = value;
  }
  if (!keepOverrides) {
    for (const key of fixture.build.stripEnvVars) {
      delete env[key];
    }
    env.STUDIO_PREVIEW_OVERRIDES_STRIPPED = "1";
  }
  return env;
}

/**
 * Materializes a fresh, isolated workspace strictly from the approved Git tree (`git archive`),
 * never leaking uncommitted working-tree files. Computes exact UTF-8 `patchDigest`, separate
 * `overlayBundleDigest` and `harnessDigest`, independently derives `observedChangedFiles`,
 * strips preview overrides, runs the real production build, and hashes `distDir`.
 */
export function buildCandidateCleanly(
  fixture: RepositoryFixture,
  candidate: CandidateSourceSpec,
): CleanBuildResult {
  const startedAt = Date.now();
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-live-verify-"));
  const cleanup = () => {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  };

  try {
    const isGitRepo =
      fs.existsSync(path.join(candidate.baseRepoPath, ".git")) ||
      (fs.existsSync(path.join(candidate.baseRepoPath, "HEAD")) &&
        fs.existsSync(path.join(candidate.baseRepoPath, "objects")));
    let baseRevision = candidate.expectedBaseRevision ?? "workspace-snapshot";
    let resolvedRevision = baseRevision;
    let builtFromGitTree = false;
    let observedChangedFiles: string[] = [];

    if (isGitRepo) {
      builtFromGitTree = true;
      if (candidate.candidateCommit) {
        const commitSha = exportGitTreeClean(candidate.baseRepoPath, candidate.candidateCommit, workspaceDir);
        resolvedRevision = commitSha;
        if (candidate.expectedBaseRevision) {
          const baseSha = execFileSync("git", ["rev-parse", `${candidate.expectedBaseRevision}^{commit}`], {
            cwd: candidate.baseRepoPath,
            encoding: "utf8",
          }).trim();
          baseRevision = baseSha;
          const gitDiffNames = execFileSync("git", ["diff", "--name-only", baseSha, commitSha], {
            cwd: candidate.baseRepoPath,
            encoding: "utf8",
          });
          observedChangedFiles = gitDiffNames
            .split("\n")
            .map(normalizeRelPath)
            .filter(Boolean)
            .sort();
        }
      } else {
        // Export strictly from the approved Git commit tree (never copy dirty working-tree files).
        const targetRef = candidate.expectedBaseRevision ?? "HEAD";
        const commitSha = exportGitTreeClean(candidate.baseRepoPath, targetRef, workspaceDir);
        baseRevision = commitSha;
        resolvedRevision = commitSha;
      }
    } else {
      copyDirectoryClean(candidate.baseRepoPath, workspaceDir);
    }

    // Snapshot pre-patch repository tree BEFORE writing candidate diff/overlays or harness files
    // so we derive `observedChangedFiles` independently of candidate self-reports.
    const prePatchSnapshot = snapshotTreeHashes(workspaceDir);

    // 1. Apply exact unifiedDiff (without repair) and compute patchDigest = SHA-256 of exact UTF-8 bytes.
    let patchDigest: string | null = null;
    if (candidate.unifiedDiff !== undefined) {
      patchDigest = sha256Hex(Buffer.from(candidate.unifiedDiff, "utf8"));
      if (candidate.expectedPatchDigest !== undefined && candidate.expectedPatchDigest !== patchDigest) {
        throw new Error(
          `PATCH_DIGEST_MISMATCH: expected patchDigest ${candidate.expectedPatchDigest}, computed SHA-256 of exact UTF-8 diff bytes is ${patchDigest}.`,
        );
      }
      execFileSync("git", ["apply", "--check", "-"], {
        cwd: workspaceDir,
        input: candidate.unifiedDiff,
        stdio: ["pipe", "pipe", "pipe"],
      });
      execFileSync("git", ["apply", "-"], {
        cwd: workspaceDir,
        input: candidate.unifiedDiff,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    // 2. Write harness files AFTER applying repo diff (or before fileOverlays that edit harness files),
    // hashing harnessFiles separately so any harness edit changes harnessDigest & invalidates prior evidence.
    const harnessDigest = computeHarnessFilesDigest(candidate.harnessFiles);
    const harnessPaths = new Set<string>();
    if (candidate.harnessFiles) {
      for (const file of candidate.harnessFiles) {
        const norm = normalizeRelPath(file.relativePath);
        harnessPaths.add(norm);
        const dest = path.join(workspaceDir, norm);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.content, "utf8");
      }
    }

    // Snapshot tree with harness in place before applying optional fileOverlays.
    const postDiffBeforeOverlay = snapshotTreeHashes(workspaceDir);

    // 3. Apply optional structured fileOverlays (hashed separately as overlayBundleDigest, NEVER patchDigest).
    const overlayBundleDigest = computeOverlayBundleDigest(candidate.fileOverlays);
    if (candidate.fileOverlays && candidate.fileOverlays.length > 0) {
      const sortedOverlays = [...candidate.fileOverlays].sort((a, b) =>
        a.relativePath.localeCompare(b.relativePath),
      );
      for (const overlay of sortedOverlays) {
        const norm = normalizeRelPath(overlay.relativePath);
        const dest = path.join(workspaceDir, norm);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, overlay.content, "utf8");
      }
    }

    // Derive changed files independently from actual workspace mutations.
    const postAllSnapshot = snapshotTreeHashes(workspaceDir);
    const diffChanged = diffTreeSnapshots(prePatchSnapshot, postDiffBeforeOverlay).filter(
      (p) => !harnessPaths.has(p),
    );
    const overlayChanged = diffTreeSnapshots(postDiffBeforeOverlay, postAllSnapshot);
    const mergedChanged = new Set<string>([...observedChangedFiles, ...diffChanged, ...overlayChanged]);
    observedChangedFiles = [...mergedChanged].sort();

    // Update candidateRevision cleanly using exact patchDigest or overlayBundleDigest.
    if (!candidate.candidateCommit) {
      if (patchDigest) {
        resolvedRevision = `${baseRevision.slice(0, 12)}+patch:${patchDigest.slice(0, 12)}`;
      } else if (overlayBundleDigest) {
        resolvedRevision = `${baseRevision.slice(0, 12)}+overlay:${overlayBundleDigest.slice(0, 12)}`;
      }
    }

    // Compare independently derived changed files against approved target allowlist.
    const unapprovedChangedFiles: string[] = [];
    if (candidate.approvedTargetFiles && candidate.approvedTargetFiles.length > 0) {
      const allowed = new Set(candidate.approvedTargetFiles.map(normalizeRelPath));
      for (const file of observedChangedFiles) {
        if (!allowed.has(file)) {
          unapprovedChangedFiles.push(file);
        }
      }
    }

    // 4. Strip forbidden preview override files unless running the explicit negative test.
    const previewOverridesStripped = !candidate.unsafeKeepPreviewOverrideForNegativeTest;
    if (previewOverridesStripped) {
      for (const relPath of fixture.build.forbiddenPreviewFiles) {
        const target = path.join(workspaceDir, normalizeRelPath(relPath));
        if (fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true });
        }
      }
    }

    const buildCwd = path.resolve(workspaceDir, fixture.build.workingDir);
    if (candidate.sharedNodeModulesPath) {
      const linkTarget = path.join(buildCwd, "node_modules");
      if (!fs.existsSync(linkTarget)) {
        fs.symlinkSync(path.resolve(candidate.sharedNodeModulesPath), linkTarget, "dir");
      }
    }

    const env = buildSanitizedEnv(fixture, workspaceDir, !previewOverridesStripped);
    execSync(fixture.build.buildCommand, {
      cwd: buildCwd,
      env,
      stdio: "pipe",
      maxBuffer: 32 * 1024 * 1024,
    });

    const distDir = path.resolve(buildCwd, fixture.build.distDir);
    const entryFull = path.join(distDir, fixture.build.entryFile);
    if (!fs.existsSync(entryFull)) {
      throw new Error(`Clean build completed but entry file was not found at ${entryFull}`);
    }

    const bundleDigest = computeDirectoryDigest(distDir);
    return {
      workspaceDir,
      distDir,
      entryFile: fixture.build.entryFile,
      candidateLabel: candidate.label,
      baseRevision,
      candidateRevision: resolvedRevision,
      patchDigest,
      overlayBundleDigest,
      harnessDigest,
      observedChangedFiles,
      unapprovedChangedFiles,
      bundleDigest,
      builtFromGitTree,
      previewOverridesStripped,
      buildDurationMs: Date.now() - startedAt,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
