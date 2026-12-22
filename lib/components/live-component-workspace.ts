// lib/components/live-component-workspace.ts
// Generic, repo-agnostic server-side resolver for an authorized pinned repository checkout,
// package root, tracked examples, style entry points, transitive imports, and real package
// dependencies. Never accepts client filesystem paths and never hardcodes repo or theme names.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RepoFileEntry } from "./live-component-types";
import {
  buildSanitizedDependencyManifest,
  collectImportedPackages,
  discoverWorkspaceProviders,
  findCachedProvisionedSource,
  listCachedProvisionedDeps,
  provisionAuthorizedRepoRevision,
  provisionIsolatedDependencies,
  resolveWorkspaceCacheRoot,
} from "./repo-workspace-provisioner";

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
  discoveredProviders?: string[];
  depsFingerprint?: string;
  provisionedFromCache?: boolean;
  files: RepoFileEntry[];
};

function normalizeRel(p: string): string {
  const clean = p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").trim();
  if (clean.split("/").some((seg) => seg === "..")) {
    throw new Error(`Unsafe repository path: ${p}`);
  }
  return clean;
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

function readPackageDependencies(pkgJsonText: string | null): string[] {
  if (!pkgJsonText) return [];
  try {
    const parsed = JSON.parse(pkgJsonText) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    return [
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.peerDependencies ?? {}),
    ];
  } catch {
    return [];
  }
}

function rankNodeModulesDirs(
  candidates: readonly string[],
  requiredDeps: readonly string[],
  extraDeps: readonly string[] = [],
): string[] {
  if (candidates.length === 0) return [];
  const requiredSet = new Set(requiredDeps);
  const extraOnly = extraDeps.filter((d) => !requiredSet.has(d));
  const scored = candidates.map((dir, index) => {
    let requiredHits = 0;
    for (const dep of requiredSet) {
      if (existsSync(/*turbopackIgnore: true*/ path.join(dir, dep))) {
        requiredHits += 1;
      }
    }
    let extraHits = 0;
    for (const dep of extraOnly) {
      if (existsSync(/*turbopackIgnore: true*/ path.join(dir, dep))) {
        extraHits += 1;
      }
    }
    const score = requiredHits * 1000 + extraHits;
    return { dir, score, requiredHits, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const matched = scored.filter((s) => s.score > 0).map((s) => s.dir);
  return matched.length > 0 ? matched : candidates.slice(0, 2);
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
  const cssFiles = trackedPaths.filter((p) => p.endsWith(".css"));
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

function nodeModulesSatisfiesPackages(nmDir: string, requiredPkgs: Iterable<string>): boolean {
  for (const pkg of requiredPkgs) {
    if (!existsSync(/*turbopackIgnore: true*/ path.join(nmDir, pkg, "package.json"))) {
      return false;
    }
  }
  return true;
}

/**
 * Resolves the authorized, immutable component workspace on the server for a given project's
 * linked repository, pinned commit SHA, package root, and target module/export.
 * Automatically provisions the pinned Git revision and isolated `--ignore-scripts` dependencies
 * from empty caches when no local checkout or compatible dependency cache exists.
 */
export async function resolveAuthorizedComponentWorkspace(input: {
  repoKey: string;
  baseSha: string;
  packageRoot?: string | null;
  modulePath: string;
  exportName: string;
  fallbackFiles?: readonly RepoFileEntry[];
  githubToken?: string | null;
  autoProvision?: boolean;
  cacheRoot?: string;
}): Promise<AuthorizedComponentWorkspace> {
  const normModule = normalizeRel(input.modulePath);
  const allowAutoProvision =
    input.autoProvision !== false && process.env.STUDIO_OS_DISABLE_AUTO_PROVISION !== "true";

  let sourceGitDir = findGitRepoContainingCommit(input.baseSha);
  let immutableDir: string | undefined;
  let provisionedFromCache = true;

  if (!sourceGitDir) {
    const cached = findCachedProvisionedSource(input.repoKey, input.baseSha, input.cacheRoot);
    if (cached) {
      sourceGitDir = cached.sourceGitRepoDir;
      immutableDir = cached.immutableCheckoutDir;
    } else if (
      allowAutoProvision &&
      /^[0-9a-f]{40}$/i.test(input.baseSha) &&
      /^[^/\s]+\/[^/\s]+$/.test(input.repoKey)
    ) {
      try {
        const provisioned = await provisionAuthorizedRepoRevision({
          repoKey: input.repoKey,
          baseSha: input.baseSha,
          packageRoot: input.packageRoot ?? undefined,
          githubToken: input.githubToken,
          cacheRoot: input.cacheRoot,
        });
        sourceGitDir = provisioned.sourceGitRepoDir;
        immutableDir = provisioned.immutableCheckoutDir;
        provisionedFromCache = provisioned.fromCache;
      } catch {
        // Fall through to caller fallback files when auto-provisioning fails (surface explicitly via prepare_workspace).
      }
    }
  }

  if (sourceGitDir) {
    immutableDir = immutableDir ?? ensureImmutableArchiveCheckout(sourceGitDir, input.baseSha);
    const trackedPaths = execFileSync("git", ["ls-tree", "-r", "--name-only", input.baseSha], {
      cwd: sourceGitDir,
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
      const abs = path.join(/*turbopackIgnore: true*/ immutableDir!, relPath);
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
    const traceLocalImports = (seeds: string[], limit: number) => {
      const queue: string[] = [...seeds];
      const visited = new Set<string>();
      while (queue.length > 0 && visited.size < limit) {
        const current = queue.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);
        addFile(current);
        const src = collected.get(current);
        if (!src) continue;
        const importRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/g;
        let im: RegExpExecArray | null;
        while ((im = importRe.exec(src)) !== null) {
          const spec = im[1] ?? im[2] ?? "";
          if (!spec) continue;
          if (spec.endsWith(".css")) {
            const cssRel = resolveSpecInTrackedTree(spec, current, aliases, trackedSet);
            if (cssRel) addFile(cssRel);
            continue;
          }
          const resolved = resolveSpecInTrackedTree(spec, current, aliases, trackedSet);
          if (resolved && !visited.has(resolved)) {
            queue.push(resolved);
          }
        }
      }
    };

    traceLocalImports([normModule], 48);

    // 3. Style entry points & tokens CSS
    const stylePaths = discoverStyleEntryPoints(trackedPaths, packageRoot);
    for (const cssPath of stylePaths) addFile(cssPath);

    // Snapshot core component + transitive local imports + CSS entry points BEFORE adding
    // sibling usage examples so dependency satisfaction checks only what the component itself needs.
    const coreComponentFiles: RepoFileEntry[] = [...collected.entries()].map(([p, content]) => ({
      path: p,
      content,
    }));

    // 4. Context-specific component implementation variants (same basename in packageRoot)
    const compBaseName = path.posix.basename(normModule).toLowerCase();
    for (const p of trackedPaths) {
      if (pkgPrefix && !p.startsWith(pkgPrefix)) continue;
      if (p !== normModule && path.posix.basename(p).toLowerCase() === compBaseName) {
        addFile(p);
      }
    }

    // 5. Generic tracked usage/example discovery via `git grep` on exact commit SHA
    const escapedExport = input.exportName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let grepPaths: string[] = [];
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
        })
        .filter(
          (p) =>
            p !== normModule &&
            !/\.test\.|\.spec\.|(?:^|\/)(?:scripts|lint-fixtures|fixtures|__fixtures__|__tests__)\//i.test(p),
        );
    } catch {
      // git grep exits 1 when no matches found
    }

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
    const topUsagePaths = grepPaths.slice(0, 10);
    for (const usagePath of topUsagePaths) {
      addFile(usagePath);
    }
    // Trace transitive imports of the top 3 tracked example files (captures providers & example styles)
    traceLocalImports(topUsagePaths.slice(0, 3), 24);

    // Also include any fallback files provided by caller that aren't already collected
    for (const f of input.fallbackFiles ?? []) {
      const rel = normalizeRel(f.path);
      if (!collected.has(rel)) collected.set(rel, f.content);
    }

    const filesList = [...collected.entries()].map(([p, content]) => ({ path: p, content }));
    const discoveredProviders = discoverWorkspaceProviders(filesList);

    // Include core component files + primary tracked example (e.g. badge-demo.tsx / registry.tsx)
    // so packages imported by the tracked example (icons, animation helpers, etc.) are always resolved.
    const primaryExampleFiles: RepoFileEntry[] = [...coreComponentFiles];
    const primarySeen = new Set(primaryExampleFiles.map((f) => f.path));
    for (const usagePath of topUsagePaths.slice(0, 1)) {
      const content = collected.get(usagePath);
      if (content !== undefined && !primarySeen.has(usagePath)) {
        primaryExampleFiles.push({ path: usagePath, content });
        primarySeen.add(usagePath);
      }
    }

    const declaredDeps = readPackageDependencies(pkgJsonText);
    const jsTsExampleFiles = primaryExampleFiles.filter((f) => !f.path.endsWith(".css"));
    const importedJsPackages = collectImportedPackages(jsTsExampleFiles);
    const requiredForComponent = new Set<string>(
      [...importedJsPackages].filter((pkg) => declaredDeps.includes(pkg)),
    );
    for (const essential of ["react", "react-dom"]) {
      if (declaredDeps.includes(essential)) requiredForComponent.add(essential);
    }

    const exactManifest = buildSanitizedDependencyManifest({
      immutableCheckoutDir: immutableDir,
      packageRoot,
      files: primaryExampleFiles,
    });
    const cacheRoot = input.cacheRoot ? path.resolve(input.cacheRoot) : resolveWorkspaceCacheRoot();
    const exactCachedDir = path.join(cacheRoot, "deps", exactManifest.depsFingerprint, "node_modules");
    const exactCachedReady = path.join(cacheRoot, "deps", exactManifest.depsFingerprint, ".studio-os-deps-ready");
    const exactCachedCandidates =
      existsSync(/*turbopackIgnore: true*/ exactCachedReady) &&
      existsSync(/*turbopackIgnore: true*/ exactCachedDir)
        ? [exactCachedDir]
        : [];

    const serverCandidates = getServerNodeModulesCandidates(sourceGitDir, packageRoot);
    const candidateNmDirs = [
      ...new Set([
        ...serverCandidates,
        ...exactCachedCandidates,
        ...listCachedProvisionedDeps(input.cacheRoot),
      ]),
    ];
    // Rank strictly by required JS/TS component/example packages first, preserving source priority
    // (explicit server-configured node_modules -> exact-fingerprint cache -> other caches) on ties.
    let nodeModulesDirs = rankNodeModulesDirs(candidateNmDirs, [...requiredForComponent]);
    let depsFingerprint: string | undefined =
      exactCachedCandidates.length > 0 && nodeModulesDirs[0] === exactCachedDir
        ? exactManifest.depsFingerprint
        : undefined;

    const topSatisfies =
      nodeModulesDirs.length > 0 &&
      requiredForComponent.size > 0 &&
      nodeModulesSatisfiesPackages(nodeModulesDirs[0]!, requiredForComponent);

    if (!topSatisfies && allowAutoProvision && declaredDeps.length > 0) {
      try {
        const provisionedDeps = await provisionIsolatedDependencies({
          immutableCheckoutDir: immutableDir,
          packageRoot,
          files: primaryExampleFiles,
          cacheRoot: input.cacheRoot,
        });
        depsFingerprint = provisionedDeps.depsFingerprint;
        provisionedFromCache = provisionedFromCache && provisionedDeps.fromCache;
        nodeModulesDirs = [
          provisionedDeps.nodeModulesDir,
          ...nodeModulesDirs.filter((d) => d !== provisionedDeps.nodeModulesDir),
        ];
      } catch {
        // Leave existing candidates intact; explicit prepare_workspace reports actionable errors.
      }
    }

    return {
      repoKey: input.repoKey,
      baseSha: input.baseSha,
      packageRoot,
      immutableCheckoutDir: immutableDir,
      sourceGitRepoDir: sourceGitDir,
      nodeModulesDirs,
      stylePaths,
      discoveredProviders,
      ...(depsFingerprint ? { depsFingerprint } : {}),
      provisionedFromCache,
      files: filesList,
    };
  }

  // Fallback when no local git checkout matches baseSha: use caller-provided files cleanly.
  const files = (input.fallbackFiles ?? []).map((f) => ({
    path: normalizeRel(f.path),
    content: f.content,
  }));
  const stylePaths = files.map((f) => f.path).filter((p) => p.endsWith(".css"));
  return {
    repoKey: input.repoKey,
    baseSha: input.baseSha,
    packageRoot: input.packageRoot ? normalizeRel(input.packageRoot) : "",
    nodeModulesDirs: [],
    stylePaths,
    discoveredProviders: discoverWorkspaceProviders(files),
    files,
  };
}

export type ProvisionedWorkspaceSummary = {
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  sourceGitRepoDir: string;
  immutableCheckoutDir: string;
  nodeModulesDir: string;
  depsFingerprint: string;
  stack: string;
  componentCount: number;
  stylePaths: string[];
  discoveredProviders: string[];
  installedPackages: string[];
  skippedSpecifiers: Array<{ name: string; spec: string; reason: string }>;
  fromCache: boolean;
};

/**
 * Full zero-setup workspace provisioning orchestrator:
 *  1. `fetching_source` — fetches exact authorized `baseSha` and extracts credential-free immutable tree.
 *  2. `installing_dependencies` — traces component/example/style imports and installs sanitized
 *     registry packages strictly with `--ignore-scripts`.
 *  3. `discovering_components` — discovers components, styles, and React providers.
 *
 * Emits structured `WorkspaceProvisionProgress` updates at each transition so callers can persist
 * resumable preparation jobs in Convex for both web UI and cloud MCP agents.
 */
export async function provisionZeroSetupWorkspace(input: {
  repoKey: string;
  baseSha: string;
  packageRoot?: string | null;
  modulePath?: string;
  exportName?: string;
  githubToken?: string | null;
  cacheRoot?: string;
  onProgress?: (
    progress: import("./repo-workspace-provisioner").WorkspaceProvisionProgress,
  ) => void | Promise<void>;
}): Promise<ProvisionedWorkspaceSummary> {
  const {
    buildInitialPreparationSteps,
    WorkspaceProvisionError,
  } = await import("./repo-workspace-provisioner");
  const { discoverComponentCatalog } = await import("./live-component-adapter");

  const steps = buildInitialPreparationSteps();
  const markStep = (
    id: (typeof steps)[number]["id"],
    status: "pending" | "running" | "done" | "failed",
    detail?: string,
  ) => {
    const now = Date.now();
    for (const step of steps) {
      if (step.id === id) {
        step.status = status;
        if (detail !== undefined) step.detail = detail;
        if (status === "running" && !step.startedAt) step.startedAt = now;
        if (status === "done" || status === "failed") step.completedAt = now;
      }
    }
  };

  try {
    // Stage 1: Fetch authorized pinned Git revision + extract credential-free immutable tree
    markStep("fetching_source", "running", `Fetching ${input.repoKey}@${input.baseSha.slice(0, 7)}…`);
    await input.onProgress?.({
      state: "fetching_source",
      progressPct: 15,
      stepMessage: `Fetching pinned revision ${input.baseSha.slice(0, 7)} from ${input.repoKey}…`,
      steps: steps.map((s) => ({ ...s })),
    });

    const source = await provisionAuthorizedRepoRevision({
      repoKey: input.repoKey,
      baseSha: input.baseSha,
      packageRoot: input.packageRoot ?? undefined,
      githubToken: input.githubToken,
      cacheRoot: input.cacheRoot,
    });

    markStep(
      "fetching_source",
      "done",
      source.fromCache ? "Loaded pinned revision from immutable cache" : "Fetched and verified pinned revision",
    );

    const trackedPaths = execFileSync("git", ["ls-tree", "-r", "--name-only", input.baseSha], {
      cwd: source.sourceGitRepoDir,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    })
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const trackedSet = new Set(trackedPaths);

    const effectiveModule = input.modulePath ? normalizeRel(input.modulePath) : "";
    let packageRoot = input.packageRoot ? normalizeRel(input.packageRoot) : "";
    if (!packageRoot && effectiveModule) {
      packageRoot = inferPackageRoot(null, effectiveModule, trackedSet);
    } else if (!packageRoot) {
      // Auto-detect package root containing react if root package.json doesn't declare react
      const pkgPaths = trackedPaths
        .filter((p) => p === "package.json" || p.endsWith("/package.json"))
        .filter((p) => !/(?:^|\/)(?:node_modules|fixtures|__fixtures__|test|tests)\//i.test(p))
        .sort((a, b) => a.split("/").length - b.split("/").length);
      for (const pkgPath of pkgPaths) {
        const abs = path.join(/*turbopackIgnore: true*/ source.immutableCheckoutDir, pkgPath);
        try {
          const text = readFileSync(/*turbopackIgnore: true*/ abs, "utf8");
          if (/"react"\s*:/.test(text)) {
            packageRoot = pkgPath === "package.json" ? "" : pkgPath.slice(0, -"/package.json".length);
            break;
          }
        } catch {
          // ignore unreadable
        }
      }
    }

    const pkgPrefix = packageRoot ? `${packageRoot}/` : "";
    const stylePaths = discoverStyleEntryPoints(trackedPaths, packageRoot);

    // Collect relevant files (component + transitive imports if specified, or top React source files + styles)
    let filesForDiscovery: RepoFileEntry[];
    if (effectiveModule && input.exportName) {
      const ws = await resolveAuthorizedComponentWorkspace({
        repoKey: input.repoKey,
        baseSha: input.baseSha,
        packageRoot,
        modulePath: effectiveModule,
        exportName: input.exportName,
        autoProvision: false,
        cacheRoot: input.cacheRoot,
      });
      filesForDiscovery = ws.files;
    } else {
      const collected: RepoFileEntry[] = [];
      const addPath = (rel: string) => {
        const abs = path.join(/*turbopackIgnore: true*/ source.immutableCheckoutDir, rel);
        try {
          if (existsSync(/*turbopackIgnore: true*/ abs) && statSync(/*turbopackIgnore: true*/ abs).isFile()) {
            const st = statSync(/*turbopackIgnore: true*/ abs);
            if (st.size <= 512 * 1024) {
              collected.push({ path: rel, content: readFileSync(/*turbopackIgnore: true*/ abs, "utf8") });
            }
          }
        } catch {
          // skip unreadable
        }
      };
      for (const cfg of [
        ...(pkgPrefix ? [`${pkgPrefix}package.json`, `${pkgPrefix}tsconfig.json`] : []),
        "package.json",
        "tsconfig.json",
        ...stylePaths,
      ]) {
        if (trackedSet.has(cfg)) addPath(cfg);
      }
      const sourceFiles = trackedPaths
        .filter((p) => (!pkgPrefix || p.startsWith(pkgPrefix)) && /\.(?:tsx|jsx)$/.test(p))
        .filter((p) => !/\.test\.|\.spec\.|(?:^|\/)(?:node_modules|dist|build|\.next|__tests__|scripts)\//i.test(p))
        .slice(0, 60);
      for (const sf of sourceFiles) addPath(sf);
      filesForDiscovery = collected;
    }

    // Stage 2: Isolated dependency installation (--ignore-scripts, sanitized registry specs)
    markStep("installing_dependencies", "running", "Installing isolated dependencies with --ignore-scripts…");
    await input.onProgress?.({
      state: "installing_dependencies",
      progressPct: 45,
      stepMessage: "Installing isolated component dependencies (--ignore-scripts)…",
      steps: steps.map((s) => ({ ...s })),
      stylePaths,
    });

    const deps = await provisionIsolatedDependencies({
      immutableCheckoutDir: source.immutableCheckoutDir,
      packageRoot,
      files: filesForDiscovery,
      cacheRoot: input.cacheRoot,
    });

    markStep(
      "installing_dependencies",
      "done",
      deps.fromCache
        ? `Reused cached isolated dependencies (${deps.installedPackages.length} packages)`
        : `Installed ${deps.installedPackages.length} isolated packages (--ignore-scripts)`,
    );

    // Stage 3: Component, style, and provider discovery
    markStep("discovering_components", "running", "Discovering components, styles, and React providers…");
    await input.onProgress?.({
      state: "discovering_components",
      progressPct: 80,
      stepMessage: "Discovering components, styles, and providers…",
      steps: steps.map((s) => ({ ...s })),
      depsFingerprint: deps.depsFingerprint,
      stylePaths,
    });

    const catalog = discoverComponentCatalog({
      repoKey: input.repoKey,
      commitSha: input.baseSha,
      packageRoot,
      files: filesForDiscovery,
    });
    const discoveredProviders = discoverWorkspaceProviders(filesForDiscovery);

    markStep(
      "discovering_components",
      "done",
      `Discovered ${catalog.components.length} components, ${stylePaths.length} styles, ${discoveredProviders.length} providers (${catalog.stack})`,
    );

    await input.onProgress?.({
      state: "ready",
      progressPct: 100,
      stepMessage: `Workspace ready (${catalog.stack}, ${catalog.components.length} components)`,
      steps: steps.map((s) => ({ ...s })),
      depsFingerprint: deps.depsFingerprint,
      stack: catalog.stack,
      componentCount: catalog.components.length,
      stylePaths,
      discoveredProviders,
    });

    return {
      repoKey: input.repoKey,
      baseSha: input.baseSha,
      packageRoot,
      sourceGitRepoDir: source.sourceGitRepoDir,
      immutableCheckoutDir: source.immutableCheckoutDir,
      nodeModulesDir: deps.nodeModulesDir,
      depsFingerprint: deps.depsFingerprint,
      stack: catalog.stack,
      componentCount: catalog.components.length,
      stylePaths,
      discoveredProviders,
      installedPackages: deps.installedPackages,
      skippedSpecifiers: deps.skippedSpecifiers,
      fromCache: source.fromCache && deps.fromCache,
    };
  } catch (err) {
    const provErr =
      err instanceof WorkspaceProvisionError
        ? err
        : new WorkspaceProvisionError(
            "SOURCE_FETCH_FAILED",
            err instanceof Error ? err.message : "Workspace preparation failed.",
            true,
          );
    const activeStep = steps.find((s) => s.status === "running")?.id ?? "fetching_source";
    markStep(activeStep, "failed", provErr.message);
    await input.onProgress?.({
      state: "failed",
      progressPct: activeStep === "fetching_source" ? 15 : activeStep === "installing_dependencies" ? 45 : 80,
      stepMessage: provErr.message,
      steps: steps.map((s) => ({ ...s })),
      lastErrorCode: provErr.code,
      lastErrorMessage: provErr.message,
      retryable: provErr.retryable,
    });
    throw provErr;
  }
}
