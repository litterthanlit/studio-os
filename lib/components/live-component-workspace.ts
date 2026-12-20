// lib/components/live-component-workspace.ts
// Generic, repo-agnostic server-side resolver for an authorized pinned repository checkout,
// package root, tracked examples, style entry points, transitive imports, and real package
// dependencies. Never accepts client filesystem paths and never hardcodes repo or theme names.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RepoFileEntry } from "./live-component-types";

export type AuthorizedComponentWorkspace = {
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  /** Isolated, credential-free immutable tree extracted via `git archive <baseSha>` on the server. */
  immutableCheckoutDir?: string;
  /** Server-side git repository root containing `baseSha` (never exposed to clients). */
  sourceGitRepoDir?: string;
  nodeModulesDirs: string[];
  stylePaths: string[];
  files: RepoFileEntry[];
};

function normalizeRel(p: string): string {
  const clean = p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
  if (clean.split("/").some((seg) => seg === "..")) {
    throw new Error(`Unsafe repository path: ${p}`);
  }
  return clean;
}

/**
 * Trusted local checkouts and preinstalled local node_modules are strictly for
 * explicit local development/testing and are unconditionally unavailable in
 * hosted deployments (Vercel or when STUDIO_COMPONENT_SANDBOX is configured).
 */
export function isTrustedLocalWorkspaceAllowed(): boolean {
  if (process.env.VERCEL === "1" || Boolean(process.env.STUDIO_COMPONENT_SANDBOX)) {
    return false;
  }
  if (process.env.STUDIO_OS_TRUSTED_LOCAL_WORKSPACE === "false") {
    return false;
  }
  if (process.env.STUDIO_OS_TRUSTED_LOCAL_WORKSPACE === "true") {
    return true;
  }
  return getServerCheckoutCandidates().length > 0;
}

/** Strips JSONC comments and trailing commas for tsconfig.json parsing. */
function parseJsoncObject(raw: string): Record<string, unknown> | null {
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 1;
      while (i + 1 < raw.length && raw[i + 1] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 1;
      while (i + 2 < raw.length && !(raw[i + 1] === "*" && raw[i + 2] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
  }
  try {
    const parsed = JSON.parse(out.replace(/,\s*([}\]])/g, "$1"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Discovers server-configured git checkout roots from environment (never from client input). */
function getServerCheckoutCandidates(): string[] {
  const dirs = new Set<string>();
  const listEnv = process.env.STUDIO_OS_CHECKOUT_DIRS ?? "";
  for (const part of listEnv.split(path.delimiter)) {
    const trimmed = part.trim();
    if (trimmed) dirs.add(trimmed);
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (!val || !val.trim()) continue;
    if (key.endsWith("_FIXTURE_DIR") || key.endsWith("_REPO_DIR")) {
      dirs.add(val.trim());
    }
  }
  return [...dirs].filter((d) => existsSync(/*turbopackIgnore: true*/ d));
}

/** Discovers server-configured preinstalled node_modules roots (never from client input). */
function getServerNodeModulesCandidates(sourceRepoDir?: string, packageRoot?: string): string[] {
  const dirs = new Set<string>();
  if (sourceRepoDir) {
    if (packageRoot) {
      const pkgNm = path.join(sourceRepoDir, packageRoot, "node_modules");
      if (existsSync(/*turbopackIgnore: true*/ pkgNm)) dirs.add(pkgNm);
    }
    const rootNm = path.join(sourceRepoDir, "node_modules");
    if (existsSync(/*turbopackIgnore: true*/ rootNm)) dirs.add(rootNm);
  }
  const listEnv = process.env.STUDIO_OS_NODE_MODULES_DIRS ?? "";
  for (const part of listEnv.split(path.delimiter)) {
    const trimmed = part.trim();
    if (trimmed && existsSync(/*turbopackIgnore: true*/ trimmed)) dirs.add(trimmed);
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (!val || !val.trim()) continue;
    if (key.endsWith("_NODE_MODULES") && existsSync(/*turbopackIgnore: true*/ val.trim())) {
      dirs.add(val.trim());
    }
  }
  return [...dirs];
}

function findGitRepoContainingCommit(commitSha: string): string | null {
  if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) return null;
  for (const dir of getServerCheckoutCandidates()) {
    try {
      execFileSync("git", ["cat-file", "-e", `${commitSha}^{commit}`], {
        cwd: dir,
        stdio: "ignore",
      });
      return dir;
    } catch {
      // Not in this git repo
    }
  }
  return null;
}

/**
 * Materializes an immutable, credential-free snapshot of `commitSha` via `git archive`
 * (ignoring any uncommitted working-tree changes). Cached per exact SHA under os.tmpdir().
 */
function ensureImmutableArchiveCheckout(sourceGitDir: string, commitSha: string): string {
  const cacheRoot = path.join(tmpdir(), "studio-os-immutable-checkouts");
  const targetDir = path.join(cacheRoot, commitSha);
  const readyMarker = path.join(targetDir, ".studio-archive-ready");
  if (existsSync(/*turbopackIgnore: true*/ readyMarker)) {
    return targetDir;
  }
  mkdirSync(cacheRoot, { recursive: true });
  const stagingDir = path.join(
    cacheRoot,
    `.staging-${commitSha}-${process.pid}-${Date.now()}`,
  );
  mkdirSync(stagingDir, { recursive: true });
  try {
    const tarBuf = execFileSync("git", ["archive", "--format=tar", commitSha], {
      cwd: sourceGitDir,
      maxBuffer: 256 * 1024 * 1024,
    });
    execFileSync("tar", ["-xf", "-"], {
      cwd: stagingDir,
      input: tarBuf,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Mark complete atomically
    execFileSync("touch", [path.join(stagingDir, ".studio-archive-ready")]);
    if (existsSync(/*turbopackIgnore: true*/ targetDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    } else {
      renameSync(stagingDir, targetDir);
    }
    return targetDir;
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

type SemverTuple = [number, number, number];

function parseSemver(version: string): SemverTuple | null {
  const clean = version.trim().replace(/^v/i, "").split(/[+-]/)[0] ?? "";
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(clean);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function cmpSemver(a: SemverTuple, b: SemverTuple): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function satisfiesComparator(installed: SemverTuple, token: string): boolean {
  const t = token.trim();
  if (!t || t === "*" || t === "x" || t === "X" || t === "latest") return true;
  if (/^(?:workspace:|catalog:|file:|link:|git|ssh:|http:|https:|npm:)/i.test(t)) return false;

  const caret = /^\^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(t);
  if (caret) {
    const maj = Number(caret[1]);
    const min = Number(caret[2] ?? 0);
    const pat = Number(caret[3] ?? 0);
    const lower: SemverTuple = [maj, min, pat];
    const upper: SemverTuple =
      maj > 0 ? [maj + 1, 0, 0] : min > 0 ? [0, min + 1, 0] : [0, 0, pat + 1];
    return cmpSemver(installed, lower) >= 0 && cmpSemver(installed, upper) < 0;
  }

  const tilde = /^~(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(t);
  if (tilde) {
    const maj = Number(tilde[1]);
    const hasMin = tilde[2] !== undefined;
    const min = Number(tilde[2] ?? 0);
    const pat = Number(tilde[3] ?? 0);
    const lower: SemverTuple = [maj, min, pat];
    const upper: SemverTuple = hasMin ? [maj, min + 1, 0] : [maj + 1, 0, 0];
    return cmpSemver(installed, lower) >= 0 && cmpSemver(installed, upper) < 0;
  }

  const opMatch = /^(>=|<=|>|<|=)\s*(\d+(?:\.\d+){0,2})/.exec(t);
  if (opMatch) {
    const target = parseSemver(opMatch[2]!);
    if (!target) return false;
    const diff = cmpSemver(installed, target);
    switch (opMatch[1]) {
      case ">=":
        return diff >= 0;
      case "<=":
        return diff <= 0;
      case ">":
        return diff > 0;
      case "<":
        return diff < 0;
      case "=":
        return diff === 0;
    }
  }

  const xRange = /^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/.exec(t);
  if (xRange) {
    const maj = Number(xRange[1]);
    if (installed[0] !== maj) return false;
    if (xRange[2] !== undefined && !/^[xX*]$/.test(xRange[2])) {
      if (installed[1] !== Number(xRange[2])) return false;
      if (xRange[3] !== undefined && !/^[xX*]$/.test(xRange[3])) {
        return installed[2] === Number(xRange[3]);
      }
    }
    return true;
  }

  const exact = parseSemver(t);
  return exact ? cmpSemver(installed, exact) === 0 : false;
}

export function installedVersionSatisfiesSpec(installedVersion: string, spec: string): boolean {
  const installed = parseSemver(installedVersion);
  if (!installed) return false;
  const trimmed = spec.trim();
  if (!trimmed) return false;
  return trimmed
    .split("||")
    .some((branch) => {
      const parts = branch.trim().split(/\s+/).filter(Boolean);
      return parts.length > 0 && parts.every((part) => satisfiesComparator(installed, part));
    });
}

function readPackageDependencySpecs(pkgJsonText: string | null): Record<string, string> {
  if (!pkgJsonText) return {};
  try {
    const parsed = JSON.parse(pkgJsonText) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const out: Record<string, string> = {};
    for (const [name, spec] of Object.entries(parsed.peerDependencies ?? {})) {
      if (typeof spec === "string" && spec.trim()) out[name] = spec.trim();
    }
    for (const [name, spec] of Object.entries(parsed.dependencies ?? {})) {
      if (typeof spec === "string" && spec.trim()) out[name] = spec.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function readInstalledPackageVersion(nodeModulesDir: string, depName: string): string | null {
  try {
    const pkgPath = path.join(/*turbopackIgnore: true*/ nodeModulesDir, depName, "package.json");
    if (!existsSync(/*turbopackIgnore: true*/ pkgPath)) return null;
    const parsed = JSON.parse(readFileSync(/*turbopackIgnore: true*/ pkgPath, "utf8")) as {
      version?: unknown;
    };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

function rankNodeModulesDirs(
  candidates: readonly string[],
  requiredDeps: Record<string, string>,
): string[] {
  if (candidates.length === 0) return [];
  const entries = Object.entries(requiredDeps);
  if (entries.length === 0) return [];
  const scored: Array<{ dir: string; hits: number; index: number }> = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const dir = candidates[index]!;
    let hits = 0;
    let versionConflict = false;
    for (const [dep, spec] of entries) {
      if (!existsSync(/*turbopackIgnore: true*/ path.join(dir, dep))) continue;
      const installedVersion = readInstalledPackageVersion(dir, dep);
      if (!installedVersion || !installedVersionSatisfiesSpec(installedVersion, spec)) {
        versionConflict = true;
        break;
      }
      hits += 1;
    }
    if (!versionConflict && hits > 0) {
      scored.push({ dir, hits, index });
    }
  }
  scored.sort((a, b) => b.hits - a.hits || a.index - b.index);
  return scored.map((s) => s.dir);
}

function inferPackageRoot(
  explicitRoot: string | null | undefined,
  modulePath: string,
  trackedSet: ReadonlySet<string>,
): string {
  if (explicitRoot && explicitRoot.trim() && explicitRoot.trim() !== ".") {
    return normalizeRel(explicitRoot);
  }
  const parts = normalizeRel(modulePath).split("/");
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const candidateRoot = parts.slice(0, i).join("/");
    if (trackedSet.has(`${candidateRoot}/package.json`)) {
      return candidateRoot;
    }
  }
  return "";
}

type AliasRule = { prefix: string; suffix: string; targets: string[]; baseDirRel: string };

function parseTsconfigAliasesFromText(raw: string, configRelPath: string): AliasRule[] {
  const parsed = parseJsoncObject(raw);
  const co =
    parsed && typeof parsed.compilerOptions === "object" && parsed.compilerOptions !== null
      ? (parsed.compilerOptions as Record<string, unknown>)
      : null;
  if (!co) return [];
  const configDir = path.posix.dirname(configRelPath) === "." ? "" : path.posix.dirname(configRelPath);
  const baseUrl = typeof co.baseUrl === "string" ? co.baseUrl : ".";
  const baseDirRel = path.posix.normalize(path.posix.join(configDir || ".", baseUrl)).replace(/^\.\/?/, "");
  const pathsObj = co.paths && typeof co.paths === "object" ? (co.paths as Record<string, unknown>) : {};
  const rules: AliasRule[] = [];
  for (const [pattern, rawTargets] of Object.entries(pathsObj)) {
    if (!Array.isArray(rawTargets)) continue;
    const targets = rawTargets
      .filter((t): t is string => typeof t === "string")
      .filter((t) => !t.includes("node_modules/@types"));
    if (targets.length === 0) continue;
    const star = pattern.indexOf("*");
    rules.push({
      prefix: star >= 0 ? pattern.slice(0, star) : pattern,
      suffix: star >= 0 ? pattern.slice(star + 1) : "",
      targets,
      baseDirRel,
    });
  }
  rules.sort((a, b) => b.prefix.length - a.prefix.length);
  return rules;
}

const IMPORT_EXTS = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

function resolveSpecInTrackedTree(
  spec: string,
  fromRelPath: string,
  aliases: readonly AliasRule[],
  trackedSet: ReadonlySet<string>,
): string | null {
  const tryBase = (baseRel: string): string | null => {
    const clean = baseRel.replace(/^\.\/?/, "");
    for (const ext of IMPORT_EXTS) {
      const cand = `${clean}${ext}`;
      if (trackedSet.has(cand)) return cand;
    }
    return null;
  };

  if (spec.startsWith(".")) {
    const fromDir = path.posix.dirname(fromRelPath);
    const joined = path.posix.normalize(path.posix.join(fromDir === "." ? "" : fromDir, spec));
    if (!joined.startsWith("..")) {
      return tryBase(joined);
    }
    return null;
  }

  for (const rule of aliases) {
    const hasStar = rule.targets.some((t) => t.includes("*"));
    if (hasStar) {
      if (!spec.startsWith(rule.prefix) || !spec.endsWith(rule.suffix)) continue;
      const mid = spec.slice(
        rule.prefix.length,
        rule.suffix.length > 0 ? spec.length - rule.suffix.length : undefined,
      );
      for (const target of rule.targets) {
        const replaced = target.replace("*", mid);
        const joined = path.posix.normalize(path.posix.join(rule.baseDirRel || ".", replaced));
        if (!joined.startsWith("..")) {
          const hit = tryBase(joined);
          if (hit) return hit;
        }
      }
    } else if (spec === rule.prefix) {
      for (const target of rule.targets) {
        const joined = path.posix.normalize(path.posix.join(rule.baseDirRel || ".", target));
        if (!joined.startsWith("..")) {
          const hit = tryBase(joined);
          if (hit) return hit;
        }
      }
    }
  }
  return null;
}

function discoverStyleEntryPoints(
  trackedPaths: readonly string[],
  packageRoot: string,
): string[] {
  const prefix = packageRoot ? `${packageRoot}/` : "";
  const cssFiles = trackedPaths.filter((p) => p.endsWith(".css") && !/\.module\.css$/i.test(p));
  const chosen: string[] = [];
  const addIfExists = (p: string) => {
    if (!chosen.includes(p)) chosen.push(p);
  };

  // 1. Always include repo-level or package-level token stylesheets first (e.g. **/tokens.css)
  for (const p of cssFiles) {
    if (/(?:^|\/)tokens\.css$/i.test(p) && !/fixtures?|test|spec/i.test(p)) {
      addIfExists(p);
    }
  }

  // 2. Include standard package entry stylesheets (app.css, globals.css, index.css, styles.css)
  const entryPatterns = [
    new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:src/|app/|styles/)?(?:app|globals|index|styles)\\.css$`, "i"),
  ];
  for (const p of cssFiles) {
    if (entryPatterns.some((re) => re.test(p))) {
      addIfExists(p);
    }
  }

  // 3. Fallback: include up to 2 package-local CSS files if none matched above
  if (chosen.length === 0) {
    for (const p of cssFiles) {
      if (prefix && !p.startsWith(prefix)) continue;
      if (/fixtures?|test|spec/i.test(p)) continue;
      addIfExists(p);
      if (chosen.length >= 2) break;
    }
  }
  return chosen;
}

/**
 * Resolves the authorized, immutable component workspace on the server for a given project's
 * linked repository, pinned commit SHA, package root, and target module/export.
 */
export async function resolveAuthorizedComponentWorkspace(
  input: {
    repoKey: string;
    baseSha: string;
    packageRoot?: string | null;
    modulePath: string;
    exportName: string;
    fallbackFiles?: readonly RepoFileEntry[];
  },
  // Only the isolated worker supplies this argument, after validating and extracting
  // a single pinned archive. It must never come from the API request body.
  archive?: { directory: string; trackedPaths: readonly string[] },
): Promise<AuthorizedComponentWorkspace> {
  const normModule = normalizeRel(input.modulePath);
  const sourceGitDir =
    archive || !isTrustedLocalWorkspaceAllowed() ? null : findGitRepoContainingCommit(input.baseSha);

  if (sourceGitDir || archive) {
    const immutableDir = archive?.directory ?? ensureImmutableArchiveCheckout(sourceGitDir!, input.baseSha);
    const trackedPaths = archive?.trackedPaths ?? execFileSync("git", ["ls-tree", "-r", "--name-only", input.baseSha], {
      cwd: sourceGitDir!,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    })
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const trackedSet = new Set(trackedPaths);
    const packageRoot = inferPackageRoot(input.packageRoot, normModule, trackedSet);
    const pkgPrefix = packageRoot ? `${packageRoot}/` : "";

    const readTracked = (relPath: string): string | null => {
      if (!trackedSet.has(relPath)) return null;
      const abs = path.join(/*turbopackIgnore: true*/ immutableDir, relPath);
      try {
        if (!existsSync(/*turbopackIgnore: true*/ abs) || !statSync(/*turbopackIgnore: true*/ abs).isFile()) {
          return null;
        }
        return readFileSync(/*turbopackIgnore: true*/ abs, "utf8");
      } catch {
        return null;
      }
    };

    const collected = new Map<string, string>();
    const addFile = (relPath: string) => {
      if (collected.has(relPath)) return;
      const content = readTracked(relPath);
      if (content !== null) collected.set(relPath, content);
    };

    // 1. Core package/build config files
    const configCandidates = [
      ...(pkgPrefix ? [`${pkgPrefix}package.json`, `${pkgPrefix}tsconfig.json`, `${pkgPrefix}vite.config.ts`, `${pkgPrefix}vite.config.js`] : []),
      "package.json",
      "tsconfig.json",
    ];
    for (const cfg of configCandidates) addFile(cfg);

    const pkgJsonText =
      (pkgPrefix ? collected.get(`${pkgPrefix}package.json`) : undefined) ??
      collected.get("package.json") ??
      null;
    const tsconfigRel = pkgPrefix && collected.has(`${pkgPrefix}tsconfig.json`)
      ? `${pkgPrefix}tsconfig.json`
      : collected.has("tsconfig.json")
        ? "tsconfig.json"
        : null;
    const aliases = tsconfigRel
      ? parseTsconfigAliasesFromText(collected.get(tsconfigRel)!, tsconfigRel)
      : [];

    // 2. Target module + transitive local/alias imports (BFS capped at 48 files)
    const queue: string[] = [normModule];
    const visited = new Set<string>();
    while (queue.length > 0 && visited.size < 48) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      addFile(current);
      const src = collected.get(current);
      if (!src) continue;
      const importRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;
      let im: RegExpExecArray | null;
      while ((im = importRe.exec(src)) !== null) {
        const spec = im[1]!;
        const resolved = resolveSpecInTrackedTree(spec, current, aliases, trackedSet);
        if (spec.endsWith(".css")) {
          // Keep the module in the tracked input without mounting its rules globally.
          if (resolved) addFile(resolved);
          continue;
        }
        if (resolved && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }

    // 3. Style entry points & tokens CSS
    const stylePaths = discoverStyleEntryPoints(trackedPaths, packageRoot);
    for (const cssPath of stylePaths) addFile(cssPath);

    // 4. Context-specific component implementation variants (same basename in packageRoot)
    const compBaseName = path.posix.basename(normModule).toLowerCase();
    for (const p of trackedPaths) {
      if (pkgPrefix && !p.startsWith(pkgPrefix)) continue;
      if (p !== normModule && path.posix.basename(p).toLowerCase() === compBaseName) {
        addFile(p);
      }
    }

    // 5. Find the same tracked usages in a pinned GitHub archive or a Git tree.
    let grepPaths: string[] = [];
    if (!sourceGitDir) {
      grepPaths = trackedPaths.filter((p) =>
        p.startsWith(pkgPrefix) && /\.[jt]sx$/.test(p) && readTracked(p)?.includes(`<${input.exportName}`),
      );
    } else {
      const escapedExport = input.exportName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      try {
        const grepArgs = ["grep", "-l", `<${escapedExport}`, input.baseSha];
        if (packageRoot) grepArgs.push("--", `${packageRoot}/*.tsx`, `${packageRoot}/*.jsx`, `${packageRoot}/**/*.tsx`, `${packageRoot}/**/*.jsx`);
        else grepArgs.push("--", "*.tsx", "*.jsx");
        const rawGrep = execFileSync("git", grepArgs, {
          cwd: sourceGitDir,
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
        });
        grepPaths = rawGrep
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const colon = line.indexOf(":");
            return colon >= 0 ? line.slice(colon + 1) : line;
          });
      } catch {
        // git grep exits 1 when no matches found
      }
    }
    grepPaths = grepPaths.filter(
      (p) =>
        p !== normModule &&
        !/\.test\.|\.spec\.|(?:^|\/)(?:scripts|lint-fixtures|fixtures|__fixtures__|__tests__)\//i.test(p),
    );

    // Prioritize dedicated demo/registry/stories/example files first, then rank by closest
    // directory proximity to modulePath (so same-registry examples win over unrelated ones).
    const modParts = normModule.split("/").slice(0, -1);
    const sharedDirDepth = (p: string): number => {
      const parts = p.split("/").slice(0, -1);
      let depth = 0;
      while (depth < modParts.length && depth < parts.length && modParts[depth] === parts[depth]) {
        depth += 1;
      }
      return depth;
    };
    const exampleTier = (p: string): number => {
      if (/(?:demo|registry|stories)\.(?:tsx|jsx)$/i.test(p)) return 0;
      if (/(?:^|\/)(?:examples?|demos?|stories|showcase|preview)\//i.test(p)) return 1;
      return 2;
    };
    grepPaths.sort((a, b) => {
      const tierDiff = exampleTier(a) - exampleTier(b);
      if (tierDiff !== 0) return tierDiff;
      const depthDiff = sharedDirDepth(b) - sharedDirDepth(a);
      if (depthDiff !== 0) return depthDiff;
      return a.localeCompare(b);
    });
    for (const usagePath of grepPaths.slice(0, 10)) {
      addFile(usagePath);
    }

    // Also include any fallback files provided by caller that aren't already collected
    for (const f of input.fallbackFiles ?? []) {
      const rel = normalizeRel(f.path);
      if (!collected.has(rel)) collected.set(rel, f.content);
    }

    const requiredDeps = readPackageDependencySpecs(pkgJsonText);
    const nodeModulesDirs = sourceGitDir ? rankNodeModulesDirs(
      getServerNodeModulesCandidates(sourceGitDir, packageRoot),
      requiredDeps,
    ) : [];

    return {
      repoKey: input.repoKey,
      baseSha: input.baseSha,
      packageRoot,
      immutableCheckoutDir: immutableDir,
      ...(sourceGitDir ? { sourceGitRepoDir: sourceGitDir } : {}),
      nodeModulesDirs,
      stylePaths,
      files: [...collected.entries()].map(([p, content]) => ({ path: p, content })),
    };
  }

  // Fallback when no local git checkout matches baseSha: use caller-provided files cleanly.
  const files = (input.fallbackFiles ?? []).map((f) => ({
    path: normalizeRel(f.path),
    content: f.content,
  }));
  const stylePaths = files.map((f) => f.path).filter((p) => p.endsWith(".css") && !/\.module\.css$/i.test(p));
  return {
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot ? normalizeRel(input.packageRoot) : "",
    nodeModulesDirs: [],
    stylePaths,
    files,
  };
}
