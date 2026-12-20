import type { GithubRepoSummary } from "./github-app";
import { parsePublicGithubRepo } from "./github-app";
import { isBlockedSecretPath, sanitizeRelativeRepoPath } from "./repo-file-filter";
import { normalizeRepoKey, normalizeRootPath } from "./repo-types";
import { isConvexConfigured } from "../convex/is-configured";

/** GitHub routes require a Studio session in production, even for public repos. */
export function canImportFromGitHub(): boolean {
  return isConvexConfigured() || process.env.NODE_ENV !== "production";
}

export type RepoQuery = { kind: "url"; fullName: string } | { kind: "search"; term: string };

export function parseRepoQuery(input: string): RepoQuery {
  const fullName = parsePublicGithubRepo(input);
  if (fullName) return { kind: "url", fullName };
  return { kind: "search", term: input.trim().toLowerCase() };
}

export type PickerRepo<T extends GithubRepoSummary = GithubRepoSummary> = T & { meta: string; looksLikeYourApp: boolean };

const DAY_MS = 86_400_000;
const APP_LANGUAGES = new Set(["TypeScript", "JavaScript"]);

function pushedMs(repo: GithubRepoSummary): number {
  const ms = repo.pushedAt ? Date.parse(repo.pushedAt) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
}

function describeRepo(repo: GithubRepoSummary, now: number): string {
  const label = repo.language ?? "Repo";
  const ms = pushedMs(repo);
  if (ms === -Infinity) return label;
  const days = Math.max(0, Math.floor((now - ms) / DAY_MS));
  const when = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return `${label} · pushed ${when}`;
}

export function rankReposForPicker<T extends GithubRepoSummary>(
  repos: T[],
  opts: { term?: string; hintRepoKey?: string | null; now: number },
): PickerRepo<T>[] {
  const term = opts.term?.trim().toLowerCase() ?? "";
  const filtered = term
    ? repos.filter((r) => `${r.fullName} ${r.description ?? ""}`.toLowerCase().includes(term))
    : repos;
  const sorted = [...filtered].sort((a, b) => pushedMs(b) - pushedMs(a));

  const hint = opts.hintRepoKey ? normalizeRepoKey(opts.hintRepoKey) : null;
  let flagged: T | undefined;
  if (hint) {
    flagged = sorted.find((r) => normalizeRepoKey(r.fullName) === hint);
  } else {
    flagged = sorted.find(
      (r) => APP_LANGUAGES.has(r.language ?? "") && opts.now - pushedMs(r) <= 7 * DAY_MS,
    );
  }

  const picked: PickerRepo<T>[] = sorted.map((r) => ({
    ...r,
    meta: describeRepo(r, opts.now),
    looksLikeYourApp: r === flagged,
  }));
  if (flagged) {
    const i = picked.findIndex((r) => r.looksLikeYourApp);
    picked.unshift(...picked.splice(i, 1));
  }
  return picked;
}

const ROOT_MARKER =
  /^(next\.config\.[^/]+|vite\.config\.[^/]+|astro\.config\.[^/]+|nuxt\.config\.[^/]+|svelte\.config\.[^/]+|remix\.config\.[^/]+|index\.html)$/;
const WORKSPACE_MANIFEST_FILES = new Set([
  "pnpm-workspace.yaml",
  "pnpm-workspace.yml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  "rush.json",
]);
const ROOT_APP_ENTRY_REGEX =
  /^(?:public\/index\.html|(?:src\/)?app\/(?:[^/]+\/)*(?:layout|page)\.(?:tsx|jsx|ts|js)|(?:src\/)?pages\/(?!api\/)(?:[^/]+\/)*[^/]+\.(?:tsx|jsx|ts|js))$/;
const UNAMBIGUOUS_WEB_FRAMEWORK_DEPS = [
  "next",
  "nuxt",
  "astro",
  "@sveltejs/kit",
  "@remix-run/react",
  "@remix-run/node",
  "@react-router/dev",
  "gatsby",
  "react-scripts",
  "solid-start",
  "@angular/core",
] as const;
const AMBIGUOUS_WEB_LIBRARY_DEPS = ["vite", "svelte", "vue", "react-dom"] as const;
const WEB_FRAMEWORK_DEPS = [
  ...UNAMBIGUOUS_WEB_FRAMEWORK_DEPS,
  ...AMBIGUOUS_WEB_LIBRARY_DEPS,
] as const;
const ROOT_APP_LIFECYCLE_SCRIPTS = ["dev", "start", "build", "preview"] as const;
const WORKSPACE_ORCHESTRATOR_SCRIPT_REGEX =
  /(?:^|[\s;&|(])(?:turbo|nx|lerna|rush)(?=$|[\s;&|)])|(?:^|\s)(?:--filter|-F|--workspace(?:s)?|-r|--recursive)(?=$|[\s=])/i;
const WEB_APP_SCRIPT_CMD_REGEX =
  /(?:^|[\s;&|(/])(?:vite|next|astro|nuxt|svelte-kit|remix|react-scripts|gatsby|react-router)(?=$|[\s;&|)])/i;

function parsePackageJsonRecord(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

function hasDependencyFromList(record: Record<string, unknown>, list: readonly string[]): boolean {
  for (const field of ["dependencies", "devDependencies"] as const) {
    const map = record[field];
    if (map && typeof map === "object" && !Array.isArray(map)) {
      const deps = map as Record<string, unknown>;
      if (list.some((dep) => dep in deps)) {
        return true;
      }
    }
  }
  return false;
}

function hasRootWebAppScript(record: Record<string, unknown>): boolean {
  const scripts = record.scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return false;
  const scriptMap = scripts as Record<string, unknown>;
  for (const key of ROOT_APP_LIFECYCLE_SCRIPTS) {
    const cmd = scriptMap[key];
    if (typeof cmd !== "string") continue;
    if (WORKSPACE_ORCHESTRATOR_SCRIPT_REGEX.test(cmd)) continue;
    if (WEB_APP_SCRIPT_CMD_REGEX.test(cmd)) return true;
  }
  return false;
}

function hasRootWebAppPackageSignal(raw: string): boolean {
  const record = parsePackageJsonRecord(raw);
  if (!record) return false;
  if (hasDependencyFromList(record, UNAMBIGUOUS_WEB_FRAMEWORK_DEPS)) {
    return true;
  }
  if (hasDependencyFromList(record, AMBIGUOUS_WEB_LIBRARY_DEPS) && hasRootWebAppScript(record)) {
    return true;
  }
  return false;
}

/**
 * Returns true when a `package.json` declares a web application framework in `dependencies` or
 * `devDependencies`.
 */
export function hasWebFrameworkDependency(raw: string): boolean {
  const record = parsePackageJsonRecord(raw);
  if (!record) return false;
  return hasDependencyFromList(record, WEB_FRAMEWORK_DEPS);
}

/**
 * Returns true when a root `package.json` is purely a workspace container (declares
 * `"workspaces"` and does not directly represent a root web app via an unambiguous framework
 * dependency or an ambiguous web library backed by a root web-app lifecycle script).
 */
export function isWorkspaceContainerPackageJson(raw: string): boolean {
  const record = parsePackageJsonRecord(raw);
  if (!record) return false;
  const hasWorkspaces =
    Array.isArray(record.workspaces) ||
    (typeof record.workspaces === "object" && record.workspaces !== null);
  if (!hasWorkspaces) return false;
  if (hasRootWebAppPackageSignal(raw)) {
    return false;
  }
  return true;
}

/**
 * Returns true when the repository root itself contains a web app config, HTML entry, or root
 * App/Pages router entrypoint (including Next.js route-group layouts/pages).
 */
export function hasRootWebAppMarker(treePaths: string[]): boolean {
  for (const raw of treePaths) {
    const p = sanitizeRelativeRepoPath(raw);
    if (!p || isBlockedSecretPath(p)) continue;
    if (!p.includes("/") && ROOT_MARKER.test(p)) return true;
    if (ROOT_APP_ENTRY_REGEX.test(p)) return true;
  }
  return false;
}

export type ListAppRootsOptions = {
  rootPackageJson?: string | null;
};

export function listAppRoots(treePaths: string[], options?: ListAppRootsOptions): string[] {
  const dirs = new Map<string, { pkg: boolean; marker: boolean }>();
  let hasWorkspaceManifest = false;
  let hasRootEntry = false;

  for (const raw of treePaths) {
    const p = sanitizeRelativeRepoPath(raw);
    if (!p || isBlockedSecretPath(p)) continue;
    if (ROOT_APP_ENTRY_REGEX.test(p)) hasRootEntry = true;
    const slash = p.lastIndexOf("/");
    const dir = slash === -1 ? "" : p.slice(0, slash);
    const file = slash === -1 ? p : p.slice(slash + 1);
    if (dir === "" && WORKSPACE_MANIFEST_FILES.has(file.toLowerCase())) {
      hasWorkspaceManifest = true;
    }
    const entry = dirs.get(dir) ?? { pkg: false, marker: false };
    if (file === "package.json") entry.pkg = true;
    if (ROOT_MARKER.test(file)) entry.marker = true;
    dirs.set(dir, entry);
  }

  const nestedRoots = [...dirs.entries()]
    .filter(([dir, e]) => dir !== "" && e.pkg && e.marker)
    .map(([dir]) => dir)
    .sort();

  const root = dirs.get("");
  const rootPkgHasWebAppSignal =
    typeof options?.rootPackageJson === "string" &&
    hasRootWebAppPackageSignal(options.rootPackageJson);
  const rootHasWebSignal = Boolean(root?.marker || hasRootEntry || rootPkgHasWebAppSignal);
  const rootIsWorkspaceContainer =
    !rootHasWebSignal &&
    nestedRoots.length > 0 &&
    (hasWorkspaceManifest ||
      (typeof options?.rootPackageJson === "string" &&
        isWorkspaceContainerPackageJson(options.rootPackageJson)));

  const includeRoot = root
    ? rootHasWebSignal || (root.pkg && !rootIsWorkspaceContainer)
    : false;

  return includeRoot ? ["", ...nestedRoots] : nestedRoots;
}

const BUILD_OUTPUT_SUFFIX = /\/(?:dist|build|out|\.next|\.output|\.svelte-kit|\.vercel\/output)$/i;

/**
 * Infers a nested web app root from a repo-root `vercel.json` when no standard
 * app root marker was found (e.g. `"outputDirectory": "gallery/dist"`,
 * `"installCommand": "npm ci --prefix gallery"`, or `"rootDirectory": "apps/web"`).
 */
export function inferVercelAppRoot(vercelJsonRaw: string, treePaths: string[]): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(vercelJsonRaw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;

  const candidates: string[] = [];
  if (typeof record.rootDirectory === "string" && record.rootDirectory.trim()) {
    candidates.push(record.rootDirectory.trim());
  }
  if (typeof record.outputDirectory === "string" && record.outputDirectory.trim()) {
    const trimmedOut = record.outputDirectory.trim().replace(/^\/+|\/+$/g, "");
    const stripped = trimmedOut.replace(BUILD_OUTPUT_SUFFIX, "");
    if (stripped && stripped !== trimmedOut) {
      candidates.push(stripped);
    }
  }
  for (const cmdKey of ["installCommand", "buildCommand"] as const) {
    const cmd = record[cmdKey];
    if (typeof cmd !== "string") continue;
    const flagMatches = cmd.matchAll(/(?:--prefix|--cwd|\bcd)\s+["']?([^\s"'&;|]+)["']?/g);
    for (const m of flagMatches) {
      if (m[1]) candidates.push(m[1]);
    }
  }

  const safePaths = treePaths
    .map((p) => sanitizeRelativeRepoPath(p))
    .filter((p): p is string => Boolean(p) && !isBlockedSecretPath(p!));

  for (const rawCandidate of candidates) {
    const norm = normalizeRootPath(rawCandidate);
    if (!norm) continue;
    if (isBlockedSecretPath(`${norm}/package.json`)) continue;
    if (safePaths.some((p) => p.startsWith(`${norm}/`))) {
      return norm;
    }
  }
  return null;
}

export type RepoInputErrorCode =
  | "sign_in_required"
  | "not_found_signed_out"
  | "not_found"
  | "no_access"
  | "rate_limited"
  | "too_large"
  | "unknown";

/** Shown when a Studio OS session is missing; the UI pairs it with a Sign in link, never with Try again. */
export const SIGN_IN_MESSAGE = "Sign in to create a project that agents can connect to.";
/** Re-sync's sign-in copy: the project already exists. */
export const RESYNC_SIGN_IN_MESSAGE = "Sign in to re-sync this project.";

export function repoInputError(code: RepoInputErrorCode): {
  message: string;
  action: "connect_github" | "adjust_access" | "retry" | null;
} {
  switch (code) {
    case "sign_in_required":
      return { message: SIGN_IN_MESSAGE, action: null };
    case "not_found_signed_out":
      return { message: "We couldn't find that repo. Connect GitHub to open private repos.", action: "connect_github" };
    case "not_found":
      return { message: "We couldn't find that repo. If it's private, make sure Studio OS has access to it on GitHub.", action: "adjust_access" };
    case "no_access":
      return {
        message: "Studio OS can't read that repo through your GitHub connection. Check that the GitHub App still has access to it.",
        action: "adjust_access",
      };
    case "rate_limited":
      // GitHub's limit resets hourly; for public repos it is shared by everyone on the server.
      return { message: "GitHub's rate limit is used up. It resets within an hour, so try again later.", action: "retry" };
    case "too_large":
      return { message: "That repo is too large to read. Pick a smaller repo or a subfolder.", action: null };
    default:
      return { message: "Something went wrong reading that repo. Try again.", action: "retry" };
  }
}

/**
 * Maps a failed analyze-repo response to picker copy. A 401 means the Studio OS session is
 * missing: sign-in copy, no retry. A 404 on a pasted public URL only suggests connecting GitHub
 * when the deployment has the GitHub App and the user has not connected it; otherwise it is a
 * plain not-found. A 403 means the installation is not the user's or is suspended. Returns null for statuses without dedicated copy, so the caller shows the server message.
 */
export function analyzeRepoError(
  status: number,
  opts: { publicRepo: boolean; githubConnected: boolean; githubConfigured: boolean },
): ReturnType<typeof repoInputError> | null {
  if (status === 401) return repoInputError("sign_in_required");
  if (status === 404) {
    const suggestConnect = opts.publicRepo && opts.githubConfigured && !opts.githubConnected;
    return repoInputError(suggestConnect ? "not_found_signed_out" : "not_found");
  }
  if (status === 403) return repoInputError("no_access");
  if (status === 429) return repoInputError("rate_limited");
  return null;
}

/** The installed repo a pasted URL points at, if any. Matching is on the normalized repo key, so case and URL form do not matter. */
export function findInstalledRepo<T extends GithubRepoSummary>(repos: T[], urlOrFullName: string): T | undefined {
  const key = normalizeRepoKey(urlOrFullName);
  return key ? repos.find((r) => normalizeRepoKey(r.fullName) === key) : undefined;
}
