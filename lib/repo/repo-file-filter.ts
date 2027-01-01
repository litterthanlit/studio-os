// lib/repo/repo-file-filter.ts
// Pure isomorphic allowlist and secret/traversal path filtering for repo analysis.
// ZERO React / DOM / Node dependencies — safe for Convex, server routes, and client components.

import { normalizeRootPath } from "./repo-types";

export const REPO_ANALYZER_VERSION = "1.0.0";
export const REPO_MAX_FILES = 40;
export const REPO_MAX_FILE_BYTES = 256 * 1024;
export const REPO_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const MAX_COMPONENT_DEPTH = 4;

const BLOCKED_DIR_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  ".turbo",
  ".vercel",
  "coverage",
]);

const BLOCKED_EXACT_FILENAMES = new Set([
  ".npmrc",
  ".netrc",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
]);

/** Private keys and the stores that hold them, by the names tools give them. */
export const KEY_FILE = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(?:pem|key|p12|p8|pfx|jks|keystore|ppk))(?:\/|$)/i;

/** The original Cloud Play exclusions. Play doesn't have an omitted-files UI. */
export function privateCloudPath(path: string) {
  return KEY_FILE.test(path) || /(?:^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|\.ssh)(?:\/|$)/i.test(path);
}

/** Match credential stores and common download names, including environment
 * suffixes and provider-generated IDs. Keep ordinary components and styles. */
export function likelySecretPath(path: string) {
  const name = path.replace(/\\/g, "/").toLowerCase();
  if (privateCloudPath(name) ||
      /(?:^|\/)(?:\.pypirc|\.aws|\.azure|\.gnupg|\.kube|\.pgpass|\.htpasswd|\.git-credentials|\.config\/(?:gcloud|gh)|\.docker\/config\.json)(?:\/|$)/.test(name))
    return true;
  const file = name.slice(name.lastIndexOf("/") + 1).replace(/\.(?:bak|backup|old|orig)$/, "");
  // `env.d.ts` only says which settings exist, like any other declaration file.
  if (/\.(?:[jt]sx|d\.[cm]?ts|s?css|sass|less|styl(?:us)?|pcss|postcss)$/.test(file) ||
      /(?:^|\.)env\.[cm]?[jt]s$/.test(file)) return false;
  if (/(?:^|\.)env(?:\.|$)/.test(file) || /^\.?(?:secrets?|credentials?)(?:\.[\w-]+)*$/.test(file) ||
      /^(?:service[._ -]?account(?:[._ -]?key)?|client[._ -]?secret|private[._ -]?key)$/.test(file)) return true;
  if (!/\.(?:json\w*|ya?ml|toml|ini|properties|conf|config|xml|plist|txt|csv)$/.test(file)) return false;
  return /(?:^|\/)(?:secrets?|credentials?)\//.test(name) ||
    /(?:^|[._ -])(?:secrets?|credentials?|api[._ -]?keys?|private[._ -]?keys?)(?:[._ -]|$)/.test(file) ||
    /service[._ -]?account|firebase[._ -]?adminsdk|client[._ -]?secret|google[._ -]?credentials/.test(file);
}

/** `.env.example` and its kind name an app's settings without their values. They stay out of the copy
 * like any other environment file, but there is nothing in them to warn about. */
export function sampleEnv(path: string) {
  return /(?:^|[\\/])(?:\.?env(?:\.[\w-]+)*\.(?:example|sample|template|dist)(?:\.txt)?|\.?(?:example|sample|template)\.env)$/i.test(path);
}

const BLOCKED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".pdf",
  ".zip",
  ".mp4",
  ".mov",
]);

const ROOT_CONFIG_FILES = new Set([
  "package.json",
  "tsconfig.json",
  "components.json",
  "index.html",
]);

const ROOT_CSS_FILES = new Set([
  "globals.css",
  "app.css",
  "index.css",
  "tokens.css",
  "style.css",
]);

const TAILWIND_OR_POSTCSS_REGEX = /^(?:tailwind|postcss)\.config\.(?:js|ts|mjs|cjs)$/;
const SCOPED_CSS_REGEX = /^(?:src\/)?(?:styles|theme|tokens)\/(?:[^/]+\/)*[^/]+\.css$|^src\/[^/]+\.css$|^(?:src\/)?app\/[^/]+\.css$|^(?:src\/)?app\/(?:[^/]+\/)*globals\.css$/;
// `packages/ui/src/styles/globals.css` is where shadcn puts the theme of a monorepo.
const SHARED_TOKENS_CSS_REGEX = /(?:^|\/)(?:tokens|design-tokens|theme|variables|tailwind)\.css$|^packages\/[^/]+\/(?:src\/)?(?:styles\/)?globals\.css$/i;
const LAYOUT_REGEX = /^(?:src\/)?app\/(?:[^/]+\/)*layout\.(?:tsx|jsx)$|^(?:src\/)?layouts\/(?:[^/]+\/)*[^/]+\.astro$/i;
const PAGES_WRAPPER_REGEX = /^(?:src\/)?pages\/_(?:document|app)\.(?:tsx|jsx)$|^(?:src\/)?pages\/index\.astro$/i;
const COMPONENT_REGEX = /^(?:src\/)?(?:components|worlds|ui|primitives)\/(.+)\.(?:tsx|jsx|astro)$/i;
const TEST_OR_STORY_REGEX = /\.(?:test|spec|stories)\.(?:tsx|jsx|ts|js|astro)$/i;

/**
 * Normalizes and validates a repo-relative path.
 * Rejects empty paths, null bytes, control chars, leading slashes, Windows drive letters,
 * and any `.` or `..` traversal segments.
 */
export function sanitizeRelativeRepoPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (raw.includes("\0") || /[\x00-\x1f\x7f]/.test(raw)) return null;

  let normalized = raw.trim().replace(/\\/g, "/");
  if (!normalized) return null;

  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return null;
  }

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  if (!normalized || normalized.endsWith("/")) return null;

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return null;
    }
  }

  return segments.join("/");
}

/**
 * Returns `true` if the path points to a secret, credential, build artifact, lockfile,
 * binary asset, or invalid traversal path that must NEVER be read or uploaded.
 */
export function isBlockedSecretPath(path: string): boolean {
  if (typeof path !== "string") return true;
  if (path.includes("\0") || /[\x00-\x1f\x7f]/.test(path)) return true;

  let normalized = path.trim().replace(/\\/g, "/");
  if (!normalized) return true;
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return true;

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/\/+$/, "");
  if (!normalized || KEY_FILE.test(normalized)) return true;

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return true;
    const lower = seg.toLowerCase();
    if (BLOCKED_DIR_SEGMENTS.has(lower)) return true;
    if (lower === ".env" || lower.startsWith(".env.")) return true;
    if (BLOCKED_EXACT_FILENAMES.has(lower)) return true;
  }

  const filename = segments[segments.length - 1]!.toLowerCase();
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx !== -1) {
    const ext = filename.slice(dotIdx);
    if (BLOCKED_EXTENSIONS.has(ext)) return true;
  }

  return false;
}

function resolveScopedRelativePath(cleanPath: string, normRoot: string): string | null {
  if (!normRoot) return cleanPath;
  if (cleanPath === "package.json" || cleanPath === "tsconfig.json") {
    return cleanPath;
  }
  if (cleanPath.startsWith(`${normRoot}/`)) {
    return cleanPath.slice(normRoot.length + 1);
  }
  return null;
}

/**
 * Returns `true` only for safe, non-secret configuration, stylesheet, layout, and component
 * paths relevant to design-system static analysis.
 */
export function isAllowlistedRepoPath(path: string, rootPath?: string): boolean {
  const clean = sanitizeRelativeRepoPath(path);
  if (!clean) return false;
  if (isBlockedSecretPath(clean)) return false;

  const normRoot = normalizeRootPath(rootPath);
  const rel = resolveScopedRelativePath(clean, normRoot);
  if (!rel) {
    // Allow shared token stylesheets located outside a nested app root
    // (e.g. `skills/litt-md/assets/tokens.css` or `packages/tokens/tokens.css`).
    if (SHARED_TOKENS_CSS_REGEX.test(clean) && clean.split("/").length <= 5) {
      return true;
    }
    return false;
  }

  if (ROOT_CONFIG_FILES.has(rel)) return true;
  if (TAILWIND_OR_POSTCSS_REGEX.test(rel)) return true;
  if (ROOT_CSS_FILES.has(rel) || SCOPED_CSS_REGEX.test(rel) || SHARED_TOKENS_CSS_REGEX.test(rel)) return true;
  if (LAYOUT_REGEX.test(rel) || PAGES_WRAPPER_REGEX.test(rel)) return true;

  const componentMatch = rel.match(COMPONENT_REGEX);
  if (componentMatch) {
    if (TEST_OR_STORY_REGEX.test(rel)) return false;
    const innerDepth = componentMatch[1]!.split("/").length;
    return innerDepth <= MAX_COMPONENT_DEPTH;
  }

  return false;
}

function pathPriority(cleanPath: string, normRoot: string): [number, number, string] {
  const rel = resolveScopedRelativePath(cleanPath, normRoot) ?? cleanPath;
  if (ROOT_CONFIG_FILES.has(rel) || TAILWIND_OR_POSTCSS_REGEX.test(rel)) {
    // Prefer scoped rootPath package.json/tsconfig.json before repo-root fallback
    const depthOffset = normRoot && cleanPath.startsWith(`${normRoot}/`) ? 0 : 1;
    return [0, depthOffset, cleanPath];
  }
  if (ROOT_CSS_FILES.has(rel) || SCOPED_CSS_REGEX.test(rel) || SHARED_TOKENS_CSS_REGEX.test(cleanPath)) {
    const scopeOffset = normRoot && !cleanPath.startsWith(`${normRoot}/`) ? 10 : 0;
    return [1, scopeOffset + rel.split("/").length, cleanPath];
  }
  if (LAYOUT_REGEX.test(rel) || PAGES_WRAPPER_REGEX.test(rel)) {
    return [2, rel.split("/").length, cleanPath];
  }
  return [3, rel.split("/").length, cleanPath];
}

const SIBLING_APP_MARKER_REGEX = /^(?:next\.config\.[^/]+|vite\.config\.[^/]+|astro\.config\.[^/]+|index\.html)$/;

function findSiblingAppRoots(cleanPaths: string[], normRoot: string): string[] {
  const dirs = new Map<string, { pkg: boolean; marker: boolean }>();
  for (const p of cleanPaths) {
    if (isBlockedSecretPath(p)) continue;
    const slash = p.lastIndexOf("/");
    if (slash === -1) continue;
    const dir = p.slice(0, slash);
    if (normRoot && (dir === normRoot || dir.startsWith(`${normRoot}/`))) continue;
    const file = p.slice(slash + 1);
    const entry = dirs.get(dir) ?? { pkg: false, marker: false };
    if (file === "package.json") entry.pkg = true;
    if (SIBLING_APP_MARKER_REGEX.test(file)) entry.marker = true;
    dirs.set(dir, entry);
  }
  const siblings: string[] = [];
  for (const [dir, flags] of dirs.entries()) {
    if (flags.pkg && flags.marker) siblings.push(dir);
  }
  return siblings;
}

/**
 * Filters and prioritizes candidate repository paths against the allowlist and `maxFiles` cap.
 */
export function filterAllowlistedPaths(
  paths: string[],
  rootPath?: string,
  maxFiles: number = REPO_MAX_FILES,
): { selected: string[]; skippedCount: number } {
  const normRoot = normalizeRootPath(rootPath);
  const limit = Number.isFinite(maxFiles) ? Math.max(0, Math.floor(maxFiles)) : REPO_MAX_FILES;

  const seen = new Set<string>();
  const cleanPaths: string[] = [];
  for (const raw of paths) {
    const clean = sanitizeRelativeRepoPath(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    cleanPaths.push(clean);
  }

  const siblingAppRoots = findSiblingAppRoots(cleanPaths, normRoot);
  const matched: string[] = [];

  for (const clean of cleanPaths) {
    if (
      (!normRoot || !clean.startsWith(`${normRoot}/`)) &&
      siblingAppRoots.some((sib) => clean.startsWith(`${sib}/`))
    ) {
      continue;
    }
    if (isAllowlistedRepoPath(clean, normRoot)) {
      matched.push(clean);
    }
  }

  matched.sort((a, b) => {
    const pa = pathPriority(a, normRoot);
    const pb = pathPriority(b, normRoot);
    if (pa[0] !== pb[0]) return pa[0] - pb[0];
    if (pa[1] !== pb[1]) return pa[1] - pb[1];
    return pa[2].localeCompare(pb[2]);
  });

  const selected = matched.slice(0, limit);
  const skippedCount = Math.max(0, paths.length - selected.length);
  return { selected, skippedCount };
}
