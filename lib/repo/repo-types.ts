// lib/repo/repo-types.ts
// Pure isomorphic repository metadata types and normalizers.
// ZERO React / DOM / Node dependencies — safe for Convex, server routes, and client components.

import type { DesignVariableStore } from "../canvas/design-variables";
import type { DesignSystemTokens } from "../canvas/generate-system";
import type { LegacyTasteProfile } from "../design-memory/types";
import type { RepoFound } from "./repo-found";

export type RepoSource = "github" | "folder-upload";

export type LinkedRepoInfo = {
  source: RepoSource;
  fullName: string;
  githubRepoId?: number;
  installationId?: number;
  defaultBranch?: string;
  rootPath?: string;
  repoKey?: string;
  lastSyncedRef?: string;
  lastAnalyzedAt?: number;
  analyzerVersion?: string;
};

export type RepoFileInput = {
  path: string;
  content: string;
};

export type RepoFramework =
  | "nextjs-app"
  | "nextjs-pages"
  | "vite-react"
  | "astro"
  | "react"
  | "unknown";

export type TailwindVersion = "v4" | "v3" | "none";

export type RepoFontSummary = {
  family: string;
  source: string;
  weights: string[];
};

export const REPO_ROUTE_SUMMARY_LIMIT = 100;

export type RepoRouteSummary = {
  path: string;
  filePath: string;
  kind: string;
};

export type RepoComponentSummary = {
  name: string;
  importPath: string;
  filePath: string;
  props?: string[];
  /** "inferred": the name is a guess from the file name, because the file was not read. Absent on older syncs. */
  source?: "read" | "inferred";
};

export function countComponentSources(components: ReadonlyArray<Pick<RepoComponentSummary, "source">>) {
  const read = components.filter(({ source }) => source === "read").length;
  const inferred = components.filter(({ source }) => source === "inferred").length;
  return { read, inferred, unknown: components.length - read - inferred };
}

/** "40 of 266 files read", or null for a sync that did not count the repo's files. */
export function filesReadText(summary: unknown): string | null {
  const { stats, treeTruncated } = (summary ?? {}) as {
    stats?: Partial<RepoAnalysisResult["stats"]>;
    treeTruncated?: boolean;
  };
  if (!stats?.repoFileCount || stats.scannedFileCount === undefined) return null;
  return `${stats.scannedFileCount} of ${stats.repoFileCount}${treeTruncated ? "+" : ""} files read`;
}

export type RepoAnalysisResult = {
  analyzerVersion: string;
  suggestedName: string;
  suggestedBrief: string;
  linkedRepo: LinkedRepoInfo;
  framework: RepoFramework;
  tailwindVersion: TailwindVersion;
  uiLibraries: string[];
  fonts: RepoFontSummary[];
  routes: RepoRouteSummary[];
  components: RepoComponentSummary[];
  extractedCssVars: {
    light: Record<string, string>;
    dark: Record<string, string>;
  };
  designTokens: DesignSystemTokens;
  variableStore: DesignVariableStore;
  dtcg: Record<string, unknown>;
  tasteProfile: LegacyTasteProfile & Record<string, unknown>;
  /** Which of the values above the repo sets. The rest are neutral fillers. */
  found: RepoFound;
  stats: {
    scannedFileCount: number;
    /** Files in the repo, read or not. Absent on older syncs. */
    repoFileCount?: number;
    cssVarCount: number;
    routeCount: number;
    componentCount: number;
    hasDarkMode: boolean;
  };
};

const VALID_HOST_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?$|^localhost(?::\d{1,5})?$/i;
const VALID_SEGMENT_REGEX = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$|^[a-z0-9]$/i;

function isValidSegment(seg: string): boolean {
  if (!seg || seg === "." || seg === "..") return false;
  return VALID_SEGMENT_REGEX.test(seg);
}

/**
 * Normalizes a repository identifier or git remote URL into `"<host>/<owner>/<repo>"`.
 * Accepts `"owner/repo"`, HTTPS/SSH URLs (stripping credentials, query, hash, and `.git`),
 * SCP-style `"git@host:owner/repo.git"`, and bare `"host/owner/repo"`.
 * Returns `null` for invalid inputs.
 */
export function normalizeRepoKey(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;

  // Strip query string and fragment before parsing path
  trimmed = trimmed.split(/[?#]/, 1)[0] ?? "";
  trimmed = trimmed.replace(/\/+$/, "");
  if (!trimmed) return null;

  let host = "";
  let pathPart = "";

  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "ssh" && scheme !== "git") {
      return null;
    }
    const rest = schemeMatch[2]!;
    // Strip userinfo credentials (e.g. user:pass@host/...) before first '/'
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) return null;
    let authority = rest.slice(0, slashIdx);
    pathPart = rest.slice(slashIdx + 1);
    const atIdx = authority.lastIndexOf("@");
    if (atIdx !== -1) {
      authority = authority.slice(atIdx + 1);
    }
    // Strip optional port from host (e.g. github.com:443 or host:22)
    host = authority.replace(/:\d+$/, "").toLowerCase();
    if (!host || !VALID_HOST_REGEX.test(host)) return null;
  } else {
    // SCP-style remote: git@github.com:owner/repo.git (must not match scheme like javascript:...)
    const scpMatch = trimmed.match(/^[^@/:]+@([^/:]+):(.+)$/);
    if (scpMatch) {
      host = scpMatch[1]!.toLowerCase();
      pathPart = scpMatch[2]!;
      if (!VALID_HOST_REGEX.test(host)) return null;
    } else {
      // Reject unknown URI schemes such as javascript: or file:
      if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;

      const cleaned = trimmed.replace(/^\/+/, "");
      const parts = cleaned.split("/");
      if (parts.length === 2) {
        host = "github.com";
        pathPart = cleaned;
      } else if (parts.length >= 3 && VALID_HOST_REGEX.test(parts[0]!)) {
        host = parts[0]!.replace(/:\d+$/, "").toLowerCase();
        pathPart = parts.slice(1).join("/");
      } else {
        return null;
      }
    }
  }

  pathPart = pathPart.replace(/^\/+|\/+$/g, "");
  if (pathPart.toLowerCase().endsWith(".git")) {
    pathPart = pathPart.slice(0, -4).replace(/\/+$/, "");
  }

  const segments = pathPart.split("/").filter((s) => s.length > 0);
  if (segments.length < 2) return null;

  // Reject multi-segment URLs that look like GitHub web subpages or malformed paths
  if (host === "github.com" && segments.length !== 2) {
    return null;
  }

  if (!segments.every(isValidSegment)) return null;

  return `${host}/${segments.map((s) => s.toLowerCase()).join("/")}`;
}

/**
 * Normalizes an optional monorepo root path (e.g. `"./apps/web/"` -> `"apps/web"`).
 * Converts backslashes, strips outer slashes and `./`, and returns `""` safely if invalid
 * or containing any traversal (`..`) segment.
 */
export function normalizeRootPath(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  if (raw.includes("\0") || /[\x00-\x1f\x7f]/.test(raw)) return "";

  let normalized = raw.trim().replace(/\\/g, "/");
  if (!normalized) return "";

  // Reject Windows drive letters or leading absolute slashes?Wait: strip leading '/' per spec:
  // "trims whitespace, converts \\ to /, strips leading ./ and leading/trailing /, rejects any .. segment"
  if (/^[a-zA-Z]:/.test(normalized)) return "";

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/^\/+|\/+$/g, "");
  if (!normalized) return "";

  const segments = normalized.split("/").filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      return "";
    }
  }

  return segments.join("/");
}

export const FULL_NAME_REGEX = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;

export function validateGithubFullName(fullName: string): { owner: string; repo: string } {
  const trimmed = fullName.trim();
  if (!FULL_NAME_REGEX.test(trimmed)) {
    throw new Error("INVALID_GITHUB_FULL_NAME");
  }
  const [owner, repo] = trimmed.split("/");
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === "..") {
    throw new Error("INVALID_GITHUB_FULL_NAME");
  }
  return { owner, repo };
}

/**
 * Parses a public GitHub repository reference (`owner/repo`, `github.com/owner/repo`,
 * or `https://github.com/owner/repo(.git)`), rejecting non-GitHub hosts, non-HTTPS
 * schemes, credentials, query/hash strings, traversal, and extra path segments.
 */
export function parsePublicGithubRepo(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[?#\\@\s]/.test(trimmed) || trimmed.includes("..")) {
    return null;
  }

  let pathCandidate = "";

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    if (!/^https:\/\//i.test(trimmed)) {
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== "github.com" ||
      parsed.port !== "" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    pathCandidate = parsed.pathname.replace(/^\/+/, "");
  } else if (/^github\.com\//i.test(trimmed)) {
    pathCandidate = trimmed.replace(/^github\.com\//i, "");
  } else {
    if (trimmed.includes(":")) {
      return null;
    }
    pathCandidate = trimmed;
  }

  pathCandidate = pathCandidate.replace(/\/+$/, "");
  if (pathCandidate.toLowerCase().endsWith(".git")) {
    pathCandidate = pathCandidate.slice(0, -4).replace(/\/+$/, "");
  }

  const segments = pathCandidate.split("/");
  if (segments.length !== 2) {
    return null;
  }

  try {
    const { owner, repo } = validateGithubFullName(pathCandidate);
    return `${owner}/${repo}`;
  } catch {
    return null;
  }
}
