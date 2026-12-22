// lib/components/repo-workspace-provisioner.ts
// Zero-setup, repo-agnostic, security-hardened workspace provisioning for live component
// preview and independent verification.
//
// Automatically provisions from completely empty caches:
//  1. Authorized pinned Git revision (`baseSha`) via shallow bare fetch + credential-free
//     immutable `git archive` extraction (never leaves tokens on disk or in `.git/config`).
//  2. Isolated package dependencies installed strictly with `--ignore-scripts` and sanitized
//     registry-only specifiers (rejecting `file:`, `link:`, `git:`, `ssh:`, `http:`, `workspace:`).
//  3. Generic component, style, context-dimension, and React provider discovery.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { stableSerialize } from "@/lib/canvas/canvas-content-hash";
import { validateGithubFullName } from "@/lib/repo/github-app";
import type { RepoFileEntry } from "./live-component-types";

const execFileAsync = promisify(execFile);

export type WorkspacePreparationStepId =
  | "fetching_source"
  | "installing_dependencies"
  | "discovering_components";

export type WorkspacePreparationState =
  | "queued"
  | "fetching_source"
  | "installing_dependencies"
  | "discovering_components"
  | "ready"
  | "failed";

export type WorkspacePreparationStep = {
  id: WorkspacePreparationStepId;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  detail?: string;
  startedAt?: number;
  completedAt?: number;
};

export type WorkspaceProvisionProgress = {
  state: WorkspacePreparationState;
  progressPct: number;
  stepMessage: string;
  steps: WorkspacePreparationStep[];
  depsFingerprint?: string;
  stack?: string;
  componentCount?: number;
  stylePaths?: string[];
  discoveredProviders?: string[];
  lastErrorCode?: string;
  lastErrorMessage?: string;
  retryable?: boolean;
};

export type WorkspaceProvisionErrorCode =
  | "INVALID_REPO_SPEC"
  | "REPO_AUTH_REQUIRED"
  | "REVISION_NOT_FOUND"
  | "SOURCE_FETCH_FAILED"
  | "UNSAFE_REPO_TREE"
  | "DEPENDENCY_INSTALL_FAILED"
  | "DEPENDENCY_TIMEOUT"
  | "UNSUPPORTED_STACK";

export class WorkspaceProvisionError extends Error {
  constructor(
    readonly code: WorkspaceProvisionErrorCode,
    message: string,
    readonly retryable: boolean = true,
  ) {
    super(message);
    this.name = "WorkspaceProvisionError";
  }
}

export type ProvisionedSourceResult = {
  sourceGitRepoDir: string;
  immutableCheckoutDir: string;
  fromCache: boolean;
};

export type ProvisionedDepsResult = {
  nodeModulesDir: string;
  depsFingerprint: string;
  installedPackages: string[];
  skippedSpecifiers: Array<{ name: string; spec: string; reason: string }>;
  fromCache: boolean;
};

const CORE_TOOLCHAIN_DEPS = new Set([
  "react",
  "react-dom",
  "tailwindcss",
  "@tailwindcss/postcss",
  "@tailwindcss/vite",
  "postcss",
  "vite",
  "@vitejs/plugin-react",
  "esbuild",
  "clsx",
  "tailwind-merge",
  "class-variance-authority",
]);

const UNSAFE_SPEC_PROTOCOLS = /^(?:file:|link:|git:|git\+|ssh:|http:|https:|github:|gitlab:|bitbucket:|workspace:|catalog:|patch:|portal:|exec:|npm:)/i;
const SAFE_REGISTRY_RANGE = /^[\^~>=<*0-9a-zA-Z._+\-\s|]+$/;
const VALID_PKG_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const inflightSourceFetches = new Map<string, Promise<ProvisionedSourceResult>>();
const inflightDepInstalls = new Map<string, Promise<ProvisionedDepsResult>>();

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hasTraversalSegment(p: string): boolean {
  return p.split("/").some((seg) => seg === ".." || seg === ".");
}

function normalizeRel(p: string): string {
  const clean = p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
  if (hasTraversalSegment(clean)) {
    throw new WorkspaceProvisionError("UNSAFE_REPO_TREE", `Unsafe repository path: ${p}`, false);
  }
  return clean;
}

/** Root directory for zero-setup source mirrors, immutable checkouts, and isolated deps. */
export function resolveWorkspaceCacheRoot(): string {
  const configured = process.env.STUDIO_OS_WORKSPACE_CACHE_DIR?.trim();
  const root = configured ? path.resolve(configured) : path.join(os.tmpdir(), "studio-os-workspace-cache");
  mkdirSync(/*turbopackIgnore: true*/ root, { recursive: true });
  return root;
}

export function buildInitialPreparationSteps(): WorkspacePreparationStep[] {
  return [
    { id: "fetching_source", label: "Fetch pinned repository revision", status: "pending" },
    { id: "installing_dependencies", label: "Install isolated dependencies (--ignore-scripts)", status: "pending" },
    { id: "discovering_components", label: "Discover components, styles & providers", status: "pending" },
  ];
}

/**
 * Resolves the authorized Git clone/fetch URL for `repoKey` (owner/repo).
 * Never accepts arbitrary URLs from clients. Supports an optional server-only
 * `STUDIO_OS_GIT_ORIGIN_BASE` directory/URL for offline/self-hosted mirrors.
 */
function resolveAuthorizedGitRemote(repoKey: string): { remoteUrl: string; isLocalOrigin: boolean } {
  const { owner, repo } = validateGithubFullName(repoKey);
  const customBase = process.env.STUDIO_OS_GIT_ORIGIN_BASE?.trim();
  if (customBase) {
    if (/^https:\/\//i.test(customBase)) {
      const base = customBase.replace(/\/+$/, "");
      return { remoteUrl: `${base}/${owner}/${repo}.git`, isLocalOrigin: false };
    }
    const localBase = path.resolve(customBase);
    const bareCandidate = path.join(localBase, owner, `${repo}.git`);
    const dirCandidate = path.join(localBase, owner, repo);
    const flatBare = path.join(localBase, `${repo}.git`);
    const flatDir = path.join(localBase, repo);
    for (const cand of [bareCandidate, dirCandidate, flatBare, flatDir]) {
      if (existsSync(/*turbopackIgnore: true*/ cand)) {
        return { remoteUrl: cand, isLocalOrigin: true };
      }
    }
  }
  return {
    remoteUrl: `https://github.com/${owner}/${repo}.git`,
    isLocalOrigin: false,
  };
}

/** Strict sanitized environment for untrusted child processes (NO tokens or secrets). */
function buildSanitizedChildEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? os.tmpdir(),
    TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
    LANG: process.env.LANG ?? "C.UTF-8",
    NODE_ENV: "development",
    ...extra,
  };
  return env;
}

/** Checks whether a bare mirror at `bareDir` already has commit `baseSha`. */
function bareRepoHasCommit(bareDir: string, baseSha: string): boolean {
  if (!existsSync(/*turbopackIgnore: true*/ path.join(bareDir, "HEAD"))) return false;
  try {
    const out = execFileSync("git", ["cat-file", "-t", baseSha], {
      cwd: bareDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "commit";
  } catch {
    return false;
  }
}

/** Rejects git symlinks/submodules inside `packageRoot` or escaping paths in `git ls-tree`. */
function assertSafeGitTree(bareDir: string, baseSha: string, packageRoot?: string): void {
  const args = ["ls-tree", "-r", baseSha];
  if (packageRoot && packageRoot !== ".") {
    args.push("--", normalizeRel(packageRoot));
  }
  const tree = execFileSync("git", args, {
    cwd: bareDir,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const line of tree.split("\n")) {
    if (!line) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx < 0) continue;
    const meta = line.slice(0, tabIdx);
    const filePath = line.slice(tabIdx + 1);
    if (hasTraversalSegment(filePath) || filePath.startsWith("/") || filePath.includes("\0")) {
      throw new WorkspaceProvisionError(
        "UNSAFE_REPO_TREE",
        `Repository revision contains unsafe path "${filePath}".`,
        false,
      );
    }
    // Disallow submodules inside target package root; symlinks are stripped during archive validation.
    if (meta.startsWith("160000 ")) {
      throw new WorkspaceProvisionError(
        "UNSAFE_REPO_TREE",
        `Repository revision contains an unsupported Git submodule at "${filePath}".`,
        false,
      );
    }
  }
}

/** Removes any symlinks that could escape `rootDir` after archive extraction. */
function stripEscapingSymlinks(rootDir: string): void {
  const realRoot = statSync(/*turbopackIgnore: true*/ rootDir).isDirectory() ? rootDir : "";
  if (!realRoot) return;
  const walk = (dir: string) => {
    for (const entry of readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true })) {
      const full = path.join(/*turbopackIgnore: true*/ dir, entry.name);
      const lst = lstatSync(/*turbopackIgnore: true*/ full);
      if (lst.isSymbolicLink()) {
        rmSync(/*turbopackIgnore: true*/ full, { force: true });
      } else if (lst.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(rootDir);
}

/**
 * Extracts a credential-free immutable tree for `baseSha` from `bareDir` into
 * `<cacheRoot>/checkouts/<baseSha>` using `git archive` + atomic rename.
 */
function extractImmutableArchive(bareDir: string, baseSha: string, cacheRoot: string): string {
  const checkoutsRoot = path.join(cacheRoot, "checkouts");
  mkdirSync(/*turbopackIgnore: true*/ checkoutsRoot, { recursive: true });
  const targetDir = path.join(checkoutsRoot, baseSha);
  const marker = path.join(targetDir, ".studio-os-extracted");
  if (existsSync(/*turbopackIgnore: true*/ marker)) {
    return targetDir;
  }

  const tmpDir = path.join(checkoutsRoot, `.tmp-${baseSha}-${process.pid}-${Date.now()}`);
  mkdirSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true });
  try {
    const tarBuf = execFileSync("git", ["archive", "--format=tar", baseSha], {
      cwd: bareDir,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    execFileSync("tar", ["-xf", "-", "-C", tmpDir], {
      input: tarBuf,
      stdio: ["pipe", "ignore", "pipe"],
    });
    stripEscapingSymlinks(tmpDir);
    writeFileSync(/*turbopackIgnore: true*/ path.join(tmpDir, ".studio-os-extracted"), `${baseSha}\n`, "utf8");
    try {
      renameSync(/*turbopackIgnore: true*/ tmpDir, targetDir);
    } catch {
      if (!existsSync(/*turbopackIgnore: true*/ marker)) {
        rmSync(/*turbopackIgnore: true*/ targetDir, { recursive: true, force: true });
        renameSync(/*turbopackIgnore: true*/ tmpDir, targetDir);
      } else {
        rmSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true, force: true });
      }
    }
    return targetDir;
  } catch (error) {
    rmSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Automatically fetches and extracts an authorized pinned Git commit into the
 * server workspace cache from completely empty caches.
 * Never persists credentials to `.git/config` or working trees.
 */
export async function provisionAuthorizedRepoRevision(input: {
  repoKey: string;
  baseSha: string;
  packageRoot?: string;
  githubToken?: string | null;
  cacheRoot?: string;
}): Promise<ProvisionedSourceResult> {
  if (!/^[0-9a-f]{40}$/i.test(input.baseSha)) {
    throw new WorkspaceProvisionError(
      "INVALID_REPO_SPEC",
      `Pinned 40-character Git commit SHA is required (received "${input.baseSha}").`,
      false,
    );
  }
  const baseSha = input.baseSha.toLowerCase();
  let remote: { remoteUrl: string; isLocalOrigin: boolean };
  try {
    remote = resolveAuthorizedGitRemote(input.repoKey);
  } catch (err) {
    throw new WorkspaceProvisionError(
      "INVALID_REPO_SPEC",
      err instanceof Error ? err.message : "Invalid GitHub repository key.",
      false,
    );
  }

  const cacheRoot = input.cacheRoot ? path.resolve(input.cacheRoot) : resolveWorkspaceCacheRoot();
  const key = `${cacheRoot}::${input.repoKey}::${baseSha}`;
  const existing = inflightSourceFetches.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ProvisionedSourceResult> => {
    const reposRoot = path.join(cacheRoot, "repos");
    mkdirSync(/*turbopackIgnore: true*/ reposRoot, { recursive: true });
    const bareDir = path.join(reposRoot, `${sha256Hex(`${input.repoKey}@${baseSha}`)}.git`);

    let fromCache = true;
    if (!bareRepoHasCommit(bareDir, baseSha)) {
      fromCache = false;
      if (!existsSync(/*turbopackIgnore: true*/ path.join(bareDir, "HEAD"))) {
        mkdirSync(/*turbopackIgnore: true*/ bareDir, { recursive: true });
        execFileSync("git", ["init", "--bare", "--quiet"], {
          cwd: bareDir,
          stdio: ["ignore", "pipe", "pipe"],
          env: buildSanitizedChildEnv(),
        });
      }

      const gitArgs = [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        `protocol.file.allow=${remote.isLocalOrigin ? "always" : "never"}`,
        "-c",
        "credential.helper=",
      ];
      const gitEnv = buildSanitizedChildEnv({
        GIT_TERMINAL_PROMPT: "0",
      });

      if (input.githubToken && !remote.isLocalOrigin) {
        const basic = Buffer.from(`x-access-token:${input.githubToken}`, "utf8").toString("base64");
        // Pass auth strictly via env GIT_CONFIG_PARAMETERS so it never appears in argv or .git/config.
        gitEnv.GIT_CONFIG_COUNT = "1";
        gitEnv.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraHeader";
        gitEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
      }

      gitArgs.push("fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", remote.remoteUrl, baseSha);

      try {
        await execFileAsync("git", gitArgs, {
          cwd: bareDir,
          env: gitEnv,
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch (err) {
        const stderr =
          err && typeof err === "object" && "stderr" in err
            ? String((err as { stderr?: unknown }).stderr ?? "")
            : err instanceof Error
              ? err.message
              : "Git fetch failed";
        const redacted = stderr.replace(/x-access-token:[^\s@]+/gi, "x-access-token:[redacted]");
        if (/Authentication failed|could not read Username|403|401|Repository not found/i.test(redacted)) {
          throw new WorkspaceProvisionError(
            "REPO_AUTH_REQUIRED",
            `Cannot access ${input.repoKey} at ${baseSha.slice(0, 7)}. Reconnect read-only GitHub access for this repository and retry.`,
            true,
          );
        }
        if (/not our ref|couldn't find remote ref|no such ref/i.test(redacted)) {
          throw new WorkspaceProvisionError(
            "REVISION_NOT_FOUND",
            `Commit ${baseSha.slice(0, 12)} was not found on ${input.repoKey}. Re-sync the repository to refresh the pinned commit.`,
            true,
          );
        }
        throw new WorkspaceProvisionError(
          "SOURCE_FETCH_FAILED",
          `Failed to fetch ${input.repoKey}@${baseSha.slice(0, 7)}: ${redacted.slice(0, 300)}`,
          true,
        );
      }

      if (!bareRepoHasCommit(bareDir, baseSha)) {
        throw new WorkspaceProvisionError(
          "REVISION_NOT_FOUND",
          `Fetched ${input.repoKey} but commit ${baseSha.slice(0, 12)} is unavailable.`,
          true,
        );
      }
      execFileSync("git", ["update-ref", "refs/heads/pinned", baseSha], {
        cwd: bareDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: buildSanitizedChildEnv(),
      });
      execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/pinned"], {
        cwd: bareDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: buildSanitizedChildEnv(),
      });
    }

    assertSafeGitTree(bareDir, baseSha, input.packageRoot);
    const immutableCheckoutDir = extractImmutableArchive(bareDir, baseSha, cacheRoot);

    return {
      sourceGitRepoDir: bareDir,
      immutableCheckoutDir,
      fromCache,
    };
  })();

  inflightSourceFetches.set(key, task);
  try {
    return await task;
  } finally {
    inflightSourceFetches.delete(key);
  }
}

/** Extracts bare npm package root name from an import specifier (e.g. `@radix-ui/react-slot/foo` -> `@radix-ui/react-slot`). */
export function extractBarePackageName(specifier: string): string | null {
  const s = specifier.trim();
  if (!s || s.startsWith(".") || s.startsWith("/") || s.startsWith("@/") || s.startsWith("~/") || s.startsWith("#")) {
    return null;
  }
  if (s.startsWith("node:") || s.startsWith("http:") || s.startsWith("https:") || s.startsWith("data:")) {
    return null;
  }
  if (s.startsWith("@")) {
    const parts = s.split("/");
    if (parts.length < 2) return null;
    const pkg = `${parts[0]}/${parts[1]}`;
    return VALID_PKG_NAME.test(pkg) ? pkg : null;
  }
  const first = s.split("/")[0]!;
  return VALID_PKG_NAME.test(first) ? first : null;
}

/**
 * Scans collected TypeScript/JavaScript/CSS source files to discover every external npm package
 * actually imported by the component, its transitive dependencies, tracked examples, and styles.
 */
export function collectImportedPackages(files: readonly RepoFileEntry[]): Set<string> {
  const pkgs = new Set<string>();
  const jsRe = /(?:from|import)\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
  const cssRe = /@(?:import|plugin)\s+(?:url\(\s*)?["']([^"']+)["']/g;
  for (const file of files) {
    if (file.path.endsWith(".css")) {
      let m: RegExpExecArray | null;
      cssRe.lastIndex = 0;
      while ((m = cssRe.exec(file.content)) !== null) {
        const pkg = extractBarePackageName(m[1] ?? "");
        if (pkg) pkgs.add(pkg);
      }
    } else if (/\.(?:[jt]sx?|mjs|cjs)$/.test(file.path)) {
      let m: RegExpExecArray | null;
      jsRe.lastIndex = 0;
      while ((m = jsRe.exec(file.content)) !== null) {
        const pkg = extractBarePackageName(m[1] ?? m[2] ?? "");
        if (pkg) pkgs.add(pkg);
      }
    }
  }
  return pkgs;
}

/**
 * Generically detects React context providers declared or mounted across collected repository files
 * (e.g. `MaterialProvider`, `ThemeProvider`, `TooltipProvider`, `Language.Provider`).
 */
export function discoverWorkspaceProviders(files: readonly RepoFileEntry[]): string[] {
  const providers = new Set<string>();
  const jsxProviderRe = /<([A-Z][A-Za-z0-9_]*(?:\.Provider|Provider))\b/g;
  const exportProviderRe = /export\s+(?:function|const)\s+([A-Z][A-Za-z0-9_]*Provider)\b/g;
  for (const file of files) {
    if (!/\.(?:[jt]sx?)$/.test(file.path)) continue;
    let m: RegExpExecArray | null;
    jsxProviderRe.lastIndex = 0;
    while ((m = jsxProviderRe.exec(file.content)) !== null) {
      if (m[1]) providers.add(m[1]);
    }
    exportProviderRe.lastIndex = 0;
    while ((m = exportProviderRe.exec(file.content)) !== null) {
      if (m[1]) providers.add(m[1]);
    }
  }
  return [...providers].sort();
}

function readPackageJsonSafe(absPath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(/*turbopackIgnore: true*/ absPath)) return null;
    const parsed = JSON.parse(readFileSync(/*turbopackIgnore: true*/ absPath, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function mergeDeclaredDeps(pkg: Record<string, unknown> | null): Record<string, string> {
  const merged: Record<string, string> = {};
  if (!pkg) return merged;
  for (const field of ["peerDependencies", "devDependencies", "dependencies"] as const) {
    const group = pkg[field];
    if (!group || typeof group !== "object") continue;
    for (const [k, v] of Object.entries(group as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        merged[k] = v.trim();
      }
    }
  }
  return merged;
}

/** Reads lockfile digests (if present) so dependency caches invalidate on lockfile updates. */
function computeLockfileDigest(checkoutDir: string, packageRoot: string): string {
  const candidates = [
    ...(packageRoot ? [packageRoot] : []),
    "",
  ];
  const parts: string[] = [];
  for (const dir of candidates) {
    for (const lockName of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]) {
      const full = dir
        ? path.join(/*turbopackIgnore: true*/ checkoutDir, dir, lockName)
        : path.join(/*turbopackIgnore: true*/ checkoutDir, lockName);
      if (existsSync(/*turbopackIgnore: true*/ full) && statSync(/*turbopackIgnore: true*/ full).isFile()) {
        const content = readFileSync(/*turbopackIgnore: true*/ full);
        parts.push(`${dir}/${lockName}:${createHash("sha256").update(content).digest("hex")}`);
      }
    }
  }
  return sha256Hex(parts.join("|") || "no-lockfile");
}

/**
 * Sanitizes and selects the isolated dependency manifest for a component/package.
 * - Rejects unsafe protocols (`file:`, `link:`, `git:`, `ssh:`, `http:`, `workspace:`, etc.).
 * - Never includes lifecycle scripts.
 * - Selects all imported packages + core React/CSS/bundler toolchain packages declared in the repo.
 */
export function buildSanitizedDependencyManifest(input: {
  immutableCheckoutDir: string;
  packageRoot: string;
  files: readonly RepoFileEntry[];
  extraPackages?: readonly string[];
}): {
  dependencies: Record<string, string>;
  skippedSpecifiers: Array<{ name: string; spec: string; reason: string }>;
  depsFingerprint: string;
} {
  const pkgRoot = input.packageRoot && input.packageRoot !== "." ? normalizeRel(input.packageRoot) : "";
  const rootPkg = readPackageJsonSafe(path.join(input.immutableCheckoutDir, "package.json"));
  const subPkg = pkgRoot
    ? readPackageJsonSafe(path.join(input.immutableCheckoutDir, pkgRoot, "package.json"))
    : null;

  const declared: Record<string, string> = {
    ...mergeDeclaredDeps(rootPkg),
    ...mergeDeclaredDeps(subPkg),
  };

  const imported = collectImportedPackages(input.files);
  for (const extra of input.extraPackages ?? []) {
    imported.add(extra);
  }

  // Always include core React/CSS/bundler packages when declared by the repository.
  const wanted = new Set<string>(imported);
  for (const core of CORE_TOOLCHAIN_DEPS) {
    if (declared[core]) wanted.add(core);
  }
  // If package.json is compact (<= 24 declared deps), install all safe declared deps so
  // tracked sibling examples and indirect component imports work seamlessly.
  const declaredKeys = Object.keys(declared);
  if (declaredKeys.length <= 24) {
    for (const k of declaredKeys) wanted.add(k);
  }

  const dependencies: Record<string, string> = {};
  const skippedSpecifiers: Array<{ name: string; spec: string; reason: string }> = [];

  for (const name of [...wanted].sort()) {
    if (!VALID_PKG_NAME.test(name)) continue;
    const rawSpec = declared[name];
    if (!rawSpec) continue;
    if (UNSAFE_SPEC_PROTOCOLS.test(rawSpec)) {
      skippedSpecifiers.push({
        name,
        spec: rawSpec,
        reason: "Blocked non-registry dependency protocol in untrusted package manifest.",
      });
      continue;
    }
    if (!SAFE_REGISTRY_RANGE.test(rawSpec)) {
      skippedSpecifiers.push({
        name,
        spec: rawSpec,
        reason: "Blocked non-standard dependency specifier.",
      });
      continue;
    }
    dependencies[name] = rawSpec;
  }

  // Ensure esbuild is available inside the provisioned node_modules for isolated React verification.
  if (!dependencies.esbuild) {
    dependencies.esbuild = "^0.25.0";
  }

  const lockfileDigest = computeLockfileDigest(input.immutableCheckoutDir, pkgRoot);
  const depsFingerprint = sha256Hex(
    stableSerialize({
      version: 1,
      dependencies,
      lockfileDigest,
      nodeMajor: process.versions.node.split(".")[0],
      platform: `${process.platform}-${process.arch}`,
    }),
  );

  return { dependencies, skippedSpecifiers, depsFingerprint };
}

/**
 * Installs sanitized dependencies into an isolated, content-addressed cache directory
 * strictly with `--ignore-scripts` and zero host credentials.
 */
export async function provisionIsolatedDependencies(input: {
  immutableCheckoutDir: string;
  packageRoot: string;
  files: readonly RepoFileEntry[];
  extraPackages?: readonly string[];
  cacheRoot?: string;
  timeoutMs?: number;
}): Promise<ProvisionedDepsResult> {
  const cacheRoot = input.cacheRoot ? path.resolve(input.cacheRoot) : resolveWorkspaceCacheRoot();
  const { dependencies, skippedSpecifiers, depsFingerprint } = buildSanitizedDependencyManifest({
    immutableCheckoutDir: input.immutableCheckoutDir,
    packageRoot: input.packageRoot,
    files: input.files,
    extraPackages: input.extraPackages,
  });

  const depsRoot = path.join(cacheRoot, "deps");
  const npmCacheDir = path.join(cacheRoot, "npm-cache");
  mkdirSync(/*turbopackIgnore: true*/ depsRoot, { recursive: true });
  mkdirSync(/*turbopackIgnore: true*/ npmCacheDir, { recursive: true });

  const targetDir = path.join(depsRoot, depsFingerprint);
  const readyMarker = path.join(targetDir, ".studio-os-deps-ready");
  const targetNodeModules = path.join(targetDir, "node_modules");

  if (existsSync(/*turbopackIgnore: true*/ readyMarker) && existsSync(/*turbopackIgnore: true*/ targetNodeModules)) {
    return {
      nodeModulesDir: targetNodeModules,
      depsFingerprint,
      installedPackages: Object.keys(dependencies).sort(),
      skippedSpecifiers,
      fromCache: true,
    };
  }

  const inflightKey = `${cacheRoot}::${depsFingerprint}`;
  const existing = inflightDepInstalls.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<ProvisionedDepsResult> => {
    const tmpDir = path.join(depsRoot, `.tmp-${depsFingerprint}-${process.pid}-${Date.now()}`);
    mkdirSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true });
    try {
      const sanitizedPkg = {
        name: "studio-os-isolated-deps",
        version: "0.0.0",
        private: true,
        dependencies,
      };
      writeFileSync(
        /*turbopackIgnore: true*/ path.join(tmpDir, "package.json"),
        JSON.stringify(sanitizedPkg, null, 2),
        "utf8",
      );

      const npmEnv = buildSanitizedChildEnv({
        HOME: tmpDir,
        npm_config_cache: npmCacheDir,
        npm_config_ignore_scripts: "true",
        npm_config_audit: "false",
        npm_config_fund: "false",
        npm_config_update_notifier: "false",
        npm_config_progress: "false",
      });

      const timeoutMs = input.timeoutMs ?? 180_000;
      try {
        await execFileAsync(
          "npm",
          [
            "install",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--legacy-peer-deps",
            "--prefer-offline",
          ],
          {
            cwd: tmpDir,
            env: npmEnv,
            timeout: timeoutMs,
            maxBuffer: 16 * 1024 * 1024,
          },
        );
      } catch (err) {
        const isTimeout =
          err && typeof err === "object" && "killed" in err && Boolean((err as { killed?: boolean }).killed);
        const stderr =
          err && typeof err === "object" && "stderr" in err
            ? String((err as { stderr?: unknown }).stderr ?? "")
            : err instanceof Error
              ? err.message
              : "npm install failed";
        if (isTimeout) {
          throw new WorkspaceProvisionError(
            "DEPENDENCY_TIMEOUT",
            `Isolated dependency installation timed out after ${Math.round(timeoutMs / 1000)}s. Retry to resume from cache.`,
            true,
          );
        }
        throw new WorkspaceProvisionError(
          "DEPENDENCY_INSTALL_FAILED",
          `Isolated dependency installation failed: ${stderr.trim().slice(0, 400)}`,
          true,
        );
      }

      writeFileSync(
        /*turbopackIgnore: true*/ path.join(tmpDir, ".studio-os-deps-ready"),
        JSON.stringify({ depsFingerprint, installedAt: Date.now(), packages: Object.keys(dependencies) }),
        "utf8",
      );

      try {
        renameSync(/*turbopackIgnore: true*/ tmpDir, targetDir);
      } catch {
        if (!existsSync(/*turbopackIgnore: true*/ readyMarker)) {
          rmSync(/*turbopackIgnore: true*/ targetDir, { recursive: true, force: true });
          renameSync(/*turbopackIgnore: true*/ tmpDir, targetDir);
        } else {
          rmSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true, force: true });
        }
      }

      return {
        nodeModulesDir: targetNodeModules,
        depsFingerprint,
        installedPackages: Object.keys(dependencies).sort(),
        skippedSpecifiers,
        fromCache: false,
      };
    } catch (err) {
      rmSync(/*turbopackIgnore: true*/ tmpDir, { recursive: true, force: true });
      throw err;
    }
  })();

  inflightDepInstalls.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inflightDepInstalls.delete(inflightKey);
  }
}

/**
 * Checks if the workspace cache already contains a bare Git repo with `baseSha` and/or
 * an extracted immutable checkout. Used by `resolveAuthorizedComponentWorkspace`.
 */
export function findCachedProvisionedSource(
  repoKey: string,
  baseSha: string,
  cacheRoot?: string,
): { sourceGitRepoDir: string; immutableCheckoutDir?: string } | null {
  if (!/^[0-9a-f]{40}$/i.test(baseSha)) return null;
  const sha = baseSha.toLowerCase();
  const root = cacheRoot ? path.resolve(cacheRoot) : resolveWorkspaceCacheRoot();
  const bareDir = path.join(root, "repos", `${sha256Hex(`${repoKey}@${sha}`)}.git`);
  if (!bareRepoHasCommit(bareDir, sha)) return null;
  const checkoutDir = path.join(root, "checkouts", sha);
  const marker = path.join(checkoutDir, ".studio-os-extracted");
  return {
    sourceGitRepoDir: bareDir,
    ...(existsSync(/*turbopackIgnore: true*/ marker) ? { immutableCheckoutDir: checkoutDir } : {}),
  };
}

/** Finds any previously provisioned isolated `node_modules` directories inside the cache. */
export function listCachedProvisionedDeps(cacheRoot?: string): string[] {
  const root = cacheRoot ? path.resolve(cacheRoot) : resolveWorkspaceCacheRoot();
  const depsRoot = path.join(root, "deps");
  if (!existsSync(/*turbopackIgnore: true*/ depsRoot)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(/*turbopackIgnore: true*/ depsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".tmp-")) continue;
    const nm = path.join(depsRoot, entry.name, "node_modules");
    const marker = path.join(depsRoot, entry.name, ".studio-os-deps-ready");
    if (existsSync(/*turbopackIgnore: true*/ marker) && existsSync(/*turbopackIgnore: true*/ nm)) {
      out.push(nm);
    }
  }
  return out;
}
