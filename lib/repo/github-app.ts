import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import { safeRedirectPath } from "@/lib/utils";
import {
  filterAllowlistedPaths,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_FILES,
  REPO_MAX_TOTAL_BYTES,
} from "./repo-file-filter";
import { normalizeRootPath, type RepoFileInput } from "./repo-types";

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_USER_AGENT = "Studio-OS-App";
const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const FULL_NAME_REGEX = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const SAFE_GIT_REF_REGEX = /^[a-zA-Z0-9._/-]{1,200}$/;
const MANIFEST_CODE_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
const FILE_FETCH_CONCURRENCY = 6;
const MAX_REPO_PAGES = 5;

export type GithubAuthMode = "github-app" | "github-oauth" | "none";

export type GithubOAuthConfig = {
  clientId: string;
  clientSecret: string;
};

export type GithubAppConfig = {
  appId: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  appSlug: string;
};

export type GithubOAuthStatePayload = {
  nonce: string;
  userId: string;
  returnTo: string;
  exp: number;
  popup?: boolean;
};

export type GithubInstallationSummary = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  permissions: Record<string, string>;
  suspendedAt?: number;
};

export type GithubRepoSummary = {
  id: number;
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string | null;
  htmlUrl: string;
  language: string | null;
  pushedAt: string | null;
};

function readEnv(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
}

function normalizePemKey(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

export function getGithubAppConfig(): GithubAppConfig | null {
  const appId = readEnv("GITHUB_APP_ID");
  const privateKeyRaw = readEnv("GITHUB_APP_PRIVATE_KEY");
  const clientId = readEnv("GITHUB_CLIENT_ID");
  const clientSecret = readEnv("GITHUB_CLIENT_SECRET");
  const appSlug = readEnv("GITHUB_APP_SLUG");

  if (!appId || !privateKeyRaw || !clientId || !clientSecret || !appSlug) {
    return null;
  }

  return {
    appId,
    privateKey: normalizePemKey(privateKeyRaw),
    clientId,
    clientSecret,
    appSlug,
  };
}

export function getGithubOAuthConfig(): GithubOAuthConfig | null {
  const clientId = readEnv("GITHUB_CLIENT_ID");
  const clientSecret = readEnv("GITHUB_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    return null;
  }
  return { clientId, clientSecret };
}

export function getGithubAuthMode(): GithubAuthMode {
  if (getGithubAppConfig() !== null) return "github-app";
  if (getGithubOAuthConfig() !== null) return "github-oauth";
  return "none";
}

export function isGithubAnyAuthConfigured(): boolean {
  return getGithubAuthMode() !== "none";
}

export function isGithubAppConfigured(): boolean {
  return getGithubAppConfig() !== null;
}

export function buildGithubAppManifest(origin: string) {
  let safeOrigin = "https://studio-os.io";
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      safeOrigin = parsed.origin;
    }
  } catch {
    // Use fallback origin
  }
  const oauthCallbackUrl = `${safeOrigin}/api/auth/github/callback`;
  const manifestRedirectUrl = `${safeOrigin}/api/auth/github/manifest-callback`;
  return {
    name: "Studio OS",
    url: safeOrigin,
    hook_attributes: {
      url: oauthCallbackUrl,
      active: false,
    },
    redirect_url: manifestRedirectUrl,
    callback_urls: [oauthCallbackUrl],
    request_oauth_on_install: true,
    public: true,
    default_permissions: {
      contents: "read",
      metadata: "read",
    },
    default_events: [],
  };
}

export type GithubManifestConversionResult = {
  appId: string;
  appSlug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
  htmlUrl: string;
  name: string;
};

export async function exchangeGithubAppManifestCode(
  code: string,
): Promise<GithubManifestConversionResult> {
  const trimmed = code.trim();
  if (!MANIFEST_CODE_REGEX.test(trimmed)) {
    throw new Error("INVALID_MANIFEST_CODE");
  }

  const res = await fetch(
    `${GITHUB_API_BASE}/app-manifests/${encodeURIComponent(trimmed)}/conversions`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": GITHUB_USER_AGENT,
      },
    },
  );

  if (!res.ok) {
    throw new Error(`GITHUB_MANIFEST_CONVERSION_FAILED:${res.status}`);
  }

  const data = (await res.json()) as {
    id?: number;
    slug?: string;
    name?: string;
    html_url?: string;
    client_id?: string;
    client_secret?: string;
    pem?: string;
  };

  if (
    typeof data.id !== "number" ||
    typeof data.slug !== "string" ||
    !data.slug ||
    typeof data.client_id !== "string" ||
    !data.client_id ||
    typeof data.client_secret !== "string" ||
    !data.client_secret ||
    typeof data.pem !== "string" ||
    !data.pem
  ) {
    throw new Error("GITHUB_MANIFEST_PAYLOAD_INCOMPLETE");
  }

  return {
    appId: String(data.id),
    appSlug: data.slug,
    clientId: data.client_id,
    clientSecret: data.client_secret,
    privateKey: data.pem,
    htmlUrl: typeof data.html_url === "string" && data.html_url ? data.html_url : `https://github.com/apps/${data.slug}`,
    name: typeof data.name === "string" && data.name ? data.name : "Studio OS",
  };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

export function createGithubAppJwt(
  appId: string,
  privateKey: string,
  nowMs: number = Date.now(),
): string {
  if (!appId.trim() || !privateKey.trim()) {
    throw new Error("GitHub App credentials are missing");
  }
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540,
      iss: String(appId).trim(),
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), normalizePemKey(privateKey));
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

function resolveStateSecret(explicitSecret?: string): string {
  const raw =
    explicitSecret?.trim() ||
    readEnv("GITHUB_CLIENT_SECRET") ||
    readEnv("CONVEX_INTERNAL_API_SECRET");
  if (!raw) {
    throw new Error("OAuth state signing secret is not configured");
  }
  return crypto.createHash("sha256").update(`studio-os:github-oauth:${raw}`).digest("hex");
}

export function signGithubOAuthState(
  input: {
    userId: string;
    returnTo?: string | null;
    popup?: boolean;
    nonce?: string;
    ttlMs?: number;
    nowMs?: number;
  },
  secret?: string,
): string {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_OAUTH_STATE_TTL_MS;
  const payload: GithubOAuthStatePayload = {
    nonce: input.nonce ?? crypto.randomBytes(16).toString("hex"),
    userId: input.userId,
    returnTo: safeRedirectPath(input.returnTo, "/home"),
    exp: nowMs + ttlMs,
    ...(input.popup ? { popup: true } : {}),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const key = resolveStateSecret(secret);
  const sig = crypto
    .createHmac("sha256", key)
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${sig}`;
}

export function verifyGithubOAuthState(
  state: string,
  options?: {
    expectedUserId?: string;
    nowMs?: number;
    secret?: string;
  },
): GithubOAuthStatePayload | null {
  if (typeof state !== "string" || !state.includes(".")) return null;
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  let key: string;
  try {
    key = resolveStateSecret(options?.secret);
  } catch {
    return null;
  }

  const expectedSig = crypto
    .createHmac("sha256", key)
    .update(encodedPayload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8"));
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.nonce !== "string" ||
    record.nonce.length < 8 ||
    typeof record.userId !== "string" ||
    !record.userId ||
    typeof record.returnTo !== "string" ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp)
  ) {
    return null;
  }

  const nowMs = options?.nowMs ?? Date.now();
  if (nowMs > record.exp) {
    return null;
  }

  if (options?.expectedUserId && record.userId !== options.expectedUserId) {
    return null;
  }

  return {
    nonce: record.nonce,
    userId: record.userId,
    returnTo: safeRedirectPath(record.returnTo, "/home"),
    exp: record.exp,
    ...(typeof record.popup === "boolean" ? { popup: record.popup } : {}),
  };
}

/**
 * Ensures GitHub permissions are strictly read-only (`contents: read`, `metadata: read`)
 * and contain no `write` or `admin` scopes.
 */
export function assertReadOnlyGithubPermissions(
  permissions: Record<string, unknown> | null | undefined,
): { contents: "read"; metadata: "read" } {
  if (!permissions || typeof permissions !== "object") {
    throw new Error("GITHUB_PERMISSIONS_MISSING");
  }

  for (const [scope, level] of Object.entries(permissions)) {
    const normalized = typeof level === "string" ? level.trim().toLowerCase() : "";
    if (normalized === "write" || normalized === "admin") {
      throw new Error(`GITHUB_WRITE_SCOPE_FORBIDDEN:${scope}`);
    }
  }

  if (permissions.contents !== "read" || permissions.metadata !== "read") {
    throw new Error("GITHUB_READ_ONLY_PERMISSION_REQUIRED");
  }

  return { contents: "read", metadata: "read" };
}

function githubHeaders(token?: string | null): Record<string, string> {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": GITHUB_USER_AGENT,
  };
}

export async function mintReadOnlyInstallationToken(installationId: number): Promise<{
  token: string;
  expiresAt: string | null;
  permissions: { contents: "read"; metadata: "read" };
}> {
  if (!Number.isInteger(installationId) || installationId <= 0) {
    throw new Error("INVALID_INSTALLATION_ID");
  }
  const config = getGithubAppConfig();
  if (!config) {
    throw new Error("GITHUB_APP_NOT_CONFIGURED");
  }

  const appJwt = createGithubAppJwt(config.appId, config.privateKey);
  const res = await fetch(`${GITHUB_API_BASE}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      ...githubHeaders(appJwt),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      permissions: {
        contents: "read",
        metadata: "read",
      },
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`GITHUB_TOKEN_MINT_FAILED:${res.status}:${detail.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    token?: string;
    expires_at?: string;
    permissions?: Record<string, unknown>;
  };

  if (!data.token || typeof data.token !== "string") {
    throw new Error("GITHUB_TOKEN_MISSING");
  }

  const permissions = assertReadOnlyGithubPermissions(data.permissions);
  return {
    token: data.token,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
    permissions,
  };
}

export async function exchangeGithubUserCodeWithOAuth(
  code: string,
  redirectUri: string,
  oauthConfig?: GithubOAuthConfig,
): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes: string[];
}> {
  const config = oauthConfig ?? getGithubOAuthConfig();
  if (!config) {
    throw new Error("GITHUB_OAUTH_NOT_CONFIGURED");
  }

  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": GITHUB_USER_AGENT,
    },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!res.ok) {
    throw new Error(`GITHUB_OAUTH_EXCHANGE_FAILED:${res.status}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (data.error || !data.access_token) {
    throw new Error(data.error_description || data.error || "GITHUB_OAUTH_TOKEN_MISSING");
  }

  const expiresAt =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? Date.now() + data.expires_in * 1000
      : undefined;

  const scopes =
    typeof data.scope === "string" && data.scope.trim()
      ? data.scope.split(/[,\s]+/).filter(Boolean)
      : ["read:user"];

  return {
    accessToken: data.access_token,
    ...(typeof data.refresh_token === "string" && data.refresh_token
      ? { refreshToken: data.refresh_token }
      : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    scopes,
  };
}

export async function exchangeGithubUserCode(
  code: string,
  redirectUri: string,
): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes: string[];
}> {
  const config = getGithubAppConfig();
  if (!config) {
    throw new Error("GITHUB_APP_NOT_CONFIGURED");
  }
  return exchangeGithubUserCodeWithOAuth(code, redirectUri, {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
  });
}

export async function fetchGithubUserProfile(
  userAccessToken: string,
): Promise<{ login: string; avatarUrl: string | null }> {
  const res = await fetch(`${GITHUB_API_BASE}/user`, {
    headers: githubHeaders(userAccessToken),
  });
  if (!res.ok) {
    throw new Error(`GITHUB_USER_PROFILE_FAILED:${res.status}`);
  }
  const data = (await res.json()) as {
    login?: string;
    avatar_url?: string | null;
  };
  if (!data.login || typeof data.login !== "string") {
    throw new Error("GITHUB_USER_PROFILE_INVALID");
  }
  return {
    login: data.login,
    avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : null,
  };
}

export async function listUserInstallations(
  userAccessToken: string,
): Promise<GithubInstallationSummary[]> {
  const res = await fetch(`${GITHUB_API_BASE}/user/installations?per_page=100`, {
    headers: githubHeaders(userAccessToken),
  });

  if (!res.ok) {
    throw new Error(`GITHUB_INSTALLATIONS_FETCH_FAILED:${res.status}`);
  }

  const data = (await res.json()) as {
    installations?: Array<{
      id?: number;
      account?: { login?: string; type?: string };
      repository_selection?: string;
      permissions?: Record<string, string>;
      suspended_at?: string | null;
    }>;
  };

  const results: GithubInstallationSummary[] = [];
  for (const item of data.installations ?? []) {
    if (typeof item.id !== "number" || !item.account?.login) continue;
    const suspendedAt = item.suspended_at ? Date.parse(item.suspended_at) : undefined;
    results.push({
      installationId: item.id,
      accountLogin: item.account.login,
      accountType: item.account.type === "Organization" ? "Organization" : "User",
      repositorySelection: item.repository_selection === "selected" ? "selected" : "all",
      permissions: item.permissions ?? {},
      ...(suspendedAt && Number.isFinite(suspendedAt) ? { suspendedAt } : {}),
    });
  }
  return results;
}

type RawGithubRepoItem = {
  id?: number;
  full_name?: string;
  name?: string;
  owner?: { login?: string };
  private?: boolean;
  default_branch?: string;
  description?: string | null;
  updated_at?: string | null;
  html_url?: string;
  language?: string | null;
  pushed_at?: string | null;
};

function mapGithubRepos(rawRepos: RawGithubRepoItem[], query?: string): GithubRepoSummary[] {
  const needle = query?.trim().toLowerCase() ?? "";
  const repos: GithubRepoSummary[] = [];
  for (const repo of rawRepos) {
    if (typeof repo.id !== "number" || typeof repo.full_name !== "string" || typeof repo.name !== "string") {
      continue;
    }
    if (needle) {
      const hay = `${repo.full_name} ${repo.description ?? ""}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    repos.push({
      id: repo.id,
      fullName: repo.full_name,
      name: repo.name,
      owner: repo.owner?.login ?? repo.full_name.split("/")[0] ?? "",
      private: Boolean(repo.private),
      defaultBranch: repo.default_branch || "main",
      description: repo.description ?? null,
      updatedAt: repo.updated_at ?? null,
      htmlUrl: repo.html_url || `https://github.com/${repo.full_name}`,
      language: repo.language ?? null,
      pushedAt: repo.pushed_at ?? null,
    });
  }
  return repos;
}

export function parseNextGithubLinkUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel=["']?next["']?/i);
    if (!match?.[1]) continue;
    try {
      const parsed = new URL(match[1].trim());
      if (parsed.protocol === "https:" && parsed.hostname === "api.github.com") {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed Link entry
    }
  }
  return null;
}

export function isGithubRateLimitedResponse(res: Response): boolean {
  if (res.status === 429) return true;
  if (res.status === 403) {
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (remaining === "0" || res.headers.has("retry-after")) {
      return true;
    }
  }
  return false;
}

export async function listInstallationRepos(input: {
  installationId: number;
  query?: string;
  perPage?: number;
}): Promise<GithubRepoSummary[]> {
  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  const perPage = Math.min(100, Math.max(1, Math.floor(input.perPage ?? 100)));
  const collected: RawGithubRepoItem[] = [];
  const seenUrls = new Set<string>();
  let nextUrl: string | null = `${GITHUB_API_BASE}/installation/repositories?per_page=${perPage}`;
  let page = 0;

  while (nextUrl && page < MAX_REPO_PAGES && !seenUrls.has(nextUrl)) {
    seenUrls.add(nextUrl);
    page += 1;
    const res = await fetch(nextUrl, {
      headers: githubHeaders(token),
    });

    if (isGithubRateLimitedResponse(res)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!res.ok) {
      throw new Error(`GITHUB_REPOS_FETCH_FAILED:${res.status}`);
    }

    const data = (await res.json()) as {
      repositories?: RawGithubRepoItem[];
    };
    const items = Array.isArray(data.repositories) ? data.repositories : [];
    collected.push(...items);

    const parsedNext = parseNextGithubLinkUrl(res.headers.get("link"));
    nextUrl = parsedNext && items.length >= perPage ? parsedNext : null;
  }

  return mapGithubRepos(collected, input.query);
}

export async function listOAuthUserRepos(input: {
  userAccessToken: string;
  query?: string;
  perPage?: number;
}): Promise<GithubRepoSummary[]> {
  const perPage = Math.min(100, Math.max(1, Math.floor(input.perPage ?? 100)));
  const collected: RawGithubRepoItem[] = [];
  const seenIds = new Set<number>();
  const seenUrls = new Set<string>();
  let nextUrl: string | null = `${GITHUB_API_BASE}/user/repos?sort=updated&per_page=${perPage}&affiliation=owner,collaborator,organization_member`;
  let page = 0;

  while (nextUrl && page < MAX_REPO_PAGES && !seenUrls.has(nextUrl)) {
    seenUrls.add(nextUrl);
    page += 1;
    const res = await fetch(nextUrl, {
      headers: githubHeaders(input.userAccessToken),
    });

    if (isGithubRateLimitedResponse(res)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!res.ok) {
      throw new Error(`GITHUB_REPOS_FETCH_FAILED:${res.status}`);
    }

    const data = (await res.json()) as RawGithubRepoItem[];
    const items = Array.isArray(data) ? data : [];
    for (const item of items) {
      if (typeof item.id === "number" && !seenIds.has(item.id)) {
        seenIds.add(item.id);
        collected.push(item);
      }
    }

    const parsedNext = parseNextGithubLinkUrl(res.headers.get("link"));
    nextUrl = parsedNext && items.length >= perPage ? parsedNext : null;
  }

  // Exact owner/repo lookup so repositories beyond page 5 remain reachable directly by name
  const exactFullName = input.query ? parsePublicGithubRepo(input.query) : null;
  if (
    exactFullName &&
    !collected.some((item) => item.full_name?.toLowerCase() === exactFullName.toLowerCase())
  ) {
    const [owner, repo] = exactFullName.split("/");
    const directRes = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { headers: githubHeaders(input.userAccessToken) },
    );
    if (isGithubRateLimitedResponse(directRes)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (directRes.ok) {
      const directRepo = (await directRes.json()) as RawGithubRepoItem;
      if (typeof directRepo.id === "number" && !seenIds.has(directRepo.id)) {
        seenIds.add(directRepo.id);
        collected.unshift(directRepo);
      }
    }
  }

  return mapGithubRepos(collected, input.query);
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

function validateGitRef(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || !SAFE_GIT_REF_REGEX.test(trimmed) || trimmed.includes("..")) {
    throw new Error("INVALID_GIT_REF");
  }
  return trimmed;
}

export async function fetchGitHubRepoFilesWithToken(input: {
  token: string | null;
  fullName: string;
  branch?: string;
  rootPath?: string;
}): Promise<{
  files: RepoFileInput[];
  allPaths: string[];
  resolvedRef: string;
  defaultBranch: string;
}> {
  const { owner, repo } = validateGithubFullName(input.fullName);
  const normRoot = normalizeRootPath(input.rootPath);
  const headers = githubHeaders(input.token);

  const repoRes = await fetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers },
  );
  if (isGithubRateLimitedResponse(repoRes)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  if (!repoRes.ok) {
    throw new Error(`GITHUB_REPO_ACCESS_FAILED:${repoRes.status}`);
  }
  const repoMeta = (await repoRes.json()) as {
    default_branch?: string;
    id?: number;
  };
  const defaultBranch = repoMeta.default_branch || "main";
  const targetRef = input.branch?.trim() ? validateGitRef(input.branch) : defaultBranch;

  const treeRes = await fetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(targetRef)}?recursive=1`,
    { headers },
  );
  if (isGithubRateLimitedResponse(treeRes)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  if (!treeRes.ok) {
    throw new Error(`GITHUB_TREE_FETCH_FAILED:${treeRes.status}`);
  }

  const treeData = (await treeRes.json()) as {
    sha?: string;
    tree?: Array<{
      path?: string;
      type?: string;
      sha?: string;
      size?: number;
    }>;
  };

  const blobByPath = new Map<string, { sha: string; size: number }>();
  const allPaths: string[] = [];
  for (const entry of treeData.tree ?? []) {
    if (entry.type !== "blob" || typeof entry.path !== "string" || typeof entry.sha !== "string") {
      continue;
    }
    allPaths.push(entry.path);
    blobByPath.set(entry.path, {
      sha: entry.sha,
      size: typeof entry.size === "number" ? entry.size : 0,
    });
  }

  const { selected } = filterAllowlistedPaths(allPaths, normRoot, REPO_MAX_FILES);
  const files: RepoFileInput[] = [];
  let totalBytes = 0;
  let failedBlobCount = 0;

  const candidates = selected.filter((path) => {
    const meta = blobByPath.get(path);
    return meta && meta.size <= REPO_MAX_FILE_BYTES;
  });

  for (let i = 0; i < candidates.length; i += FILE_FETCH_CONCURRENCY) {
    const batch = candidates.slice(i, i + FILE_FETCH_CONCURRENCY);
    const fetched = await Promise.all(
      batch.map(async (path) => {
        const meta = blobByPath.get(path);
        if (!meta) return null;
        const blobRes = await fetch(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(meta.sha)}`,
          { headers },
        );
        if (isGithubRateLimitedResponse(blobRes)) {
          throw new Error("GITHUB_RATE_LIMITED:429");
        }
        if (!blobRes.ok) {
          failedBlobCount += 1;
          return null;
        }
        const blob = (await blobRes.json()) as {
          content?: string;
          encoding?: string;
          size?: number;
        };
        if (typeof blob.content !== "string") {
          failedBlobCount += 1;
          return null;
        }
        const content =
          blob.encoding === "base64"
            ? Buffer.from(blob.content.replace(/\n/g, ""), "base64").toString("utf8")
            : blob.content;
        const byteLen = Buffer.byteLength(content, "utf8");
        if (byteLen > REPO_MAX_FILE_BYTES) return null;
        return { path, content, byteLen };
      }),
    );

    for (const item of fetched) {
      if (!item) continue;
      if (totalBytes + item.byteLen > REPO_MAX_TOTAL_BYTES) break;
      totalBytes += item.byteLen;
      files.push({ path: item.path, content: item.content });
    }
    if (totalBytes >= REPO_MAX_TOTAL_BYTES) break;
  }

  if (candidates.length > 0 && files.length === 0 && failedBlobCount > 0) {
    throw new Error("GITHUB_FILES_FETCH_INCOMPLETE:502");
  }

  return {
    files,
    allPaths,
    resolvedRef: treeData.sha || targetRef,
    defaultBranch,
  };
}

export async function fetchGitHubRepoFiles(input: {
  installationId: number;
  fullName: string;
  branch?: string;
  rootPath?: string;
}): Promise<{
  files: RepoFileInput[];
  allPaths: string[];
  resolvedRef: string;
  defaultBranch: string;
}> {
  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  return fetchGitHubRepoFilesWithToken({
    token,
    fullName: input.fullName,
    branch: input.branch,
    rootPath: input.rootPath,
  });
}

export type StoredGithubInstallation = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  suspendedAt?: number;
};

export function extractBearerToken(req: NextRequest): string | null {
  const header = req.headers.get("authorization");
  return header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
}

export async function resolveConvexUserId(
  req: NextRequest,
  userId: string | null,
): Promise<string | null> {
  if (userId) return userId;
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) return null;
  const client = getConvexClient();
  if (!client) return null;
  client.setAuth(bearerToken);
  try {
    const user = await client.query(api.users.current, {});
    return user?._id ?? null;
  } catch {
    return null;
  } finally {
    client.clearAuth();
  }
}

export async function getUserGithubIntegrationMetadataFromConvex(
  req: NextRequest,
  userId: string | null,
): Promise<{ hasToken: boolean; scopes: string[]; metadata: Record<string, unknown> | null } | null> {
  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  const resolvedUserId = await resolveConvexUserId(req, userId);
  if (!client || !serviceSecret || !resolvedUserId) {
    return null;
  }
  const meta = await client.query(api.providerTokens.getIntegrationMetadataForServer, {
    serviceSecret,
    userId: resolvedUserId as Id<"users">,
    provider: "github",
  });
  if (!meta) return null;
  const metadata =
    meta.metadata && typeof meta.metadata === "object" && !Array.isArray(meta.metadata)
      ? (meta.metadata as Record<string, unknown>)
      : null;
  return {
    hasToken: Boolean(meta.hasToken),
    scopes: Array.isArray(meta.scopes) ? meta.scopes : [],
    metadata,
  };
}

export async function getUserGithubOAuthTokenFromConvex(
  req: NextRequest,
  userId: string | null,
): Promise<{ token: string | null; metadata: Record<string, unknown> | null }> {
  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  const resolvedUserId = await resolveConvexUserId(req, userId);
  if (!client || !serviceSecret || !resolvedUserId) {
    return { token: null, metadata: null };
  }

  const [token, meta] = await Promise.all([
    client.action(api.providerTokens.getAccessTokenForServer, {
      serviceSecret,
      userId: resolvedUserId as Id<"users">,
      provider: "github",
    }),
    client.query(api.providerTokens.getIntegrationMetadataForServer, {
      serviceSecret,
      userId: resolvedUserId as Id<"users">,
      provider: "github",
    }),
  ]);

  const metadata =
    meta?.metadata && typeof meta.metadata === "object" && !Array.isArray(meta.metadata)
      ? (meta.metadata as Record<string, unknown>)
      : null;

  return {
    token: token ?? null,
    metadata,
  };
}

export async function listUserGithubInstallationsFromConvex(
  req: NextRequest,
  userId: string | null,
): Promise<StoredGithubInstallation[]> {
  const client = getConvexClient();
  if (!client) return [];

  const bearerToken = extractBearerToken(req);
  if (bearerToken) {
    client.setAuth(bearerToken);
    try {
      const rows = await client.query(api.githubRepos.listInstallations, {});
      return rows as StoredGithubInstallation[];
    } finally {
      client.clearAuth();
    }
  }

  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
  if (userId && serviceSecret) {
    const rows = await client.query(api.githubRepos.listInstallationsForServer, {
      serviceSecret,
      userId: userId as Id<"users">,
    });
    return rows as StoredGithubInstallation[];
  }

  return [];
}
