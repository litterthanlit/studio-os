import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import { safeRedirectPath } from "@/lib/utils";
import {
  filterAllowlistedPaths,
  isBlockedSecretPath,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_FILES,
  REPO_MAX_TOTAL_BYTES,
  sanitizeRelativeRepoPath,
} from "./repo-file-filter";
import type { InstallationAccessFields } from "./installation-access";
import { normalizeRootPath, type RepoFileInput } from "./repo-types";

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_RAW_BASE = "https://raw.githubusercontent.com";
const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";
const GITHUB_API_VERSION = "2022-11-28";
const GITHUB_USER_AGENT = "Studio-OS-App";
const DEFAULT_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
export const FULL_NAME_REGEX = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const UNSAFE_GIT_REF_CHARS_REGEX = /[\u0000-\u001f\u007f\s\\?#*:~^\[]/;
const HEX_OID_REGEX = /^[a-f0-9]{40,64}$/i;
const SHA1_HEX_REGEX = /^[a-f0-9]{40}$/i;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const MANIFEST_CODE_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
const FILE_FETCH_CONCURRENCY = 6;
const GRAPHQL_BLOB_BATCH_SIZE = 40;
const TREE_CACHE_TTL_MS = 60 * 1000;
const TREE_CACHE_MAX_ENTRIES = 50;
const MAX_REPO_PAGES = 5;
export const MAX_INSTALLATION_PAGES = 20;

export type GithubAuthMode = "github-app" | "none";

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
  installAttempted?: boolean;
};

export type GithubInstallationSummary = {
  installationId: number;
  accountId?: number;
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

export function getGithubAuthMode(): GithubAuthMode {
  return getGithubAppConfig() !== null ? "github-app" : "none";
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
      deployments: "read",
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
    installAttempted?: boolean;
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
    ...(input.installAttempted ? { installAttempted: true } : {}),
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
    ...(typeof record.installAttempted === "boolean" ? { installAttempted: record.installAttempted } : {}),
  };
}

/**
 * Ensures GitHub permissions are strictly read-only: no `write` or `admin` scope, and each
 * `required` scope (by default `contents` and `metadata`) granted as `read`.
 */
export function assertReadOnlyGithubPermissions<K extends string = "contents" | "metadata">(
  permissions: Record<string, unknown> | null | undefined,
  required: readonly K[] = ["contents", "metadata"] as unknown as readonly K[],
): Record<K, "read"> {
  if (!permissions || typeof permissions !== "object") {
    throw new Error("GITHUB_PERMISSIONS_MISSING");
  }

  for (const [scope, level] of Object.entries(permissions)) {
    const normalized = typeof level === "string" ? level.trim().toLowerCase() : "";
    if (normalized === "write" || normalized === "admin") {
      throw new Error(`GITHUB_WRITE_SCOPE_FORBIDDEN:${scope}`);
    }
  }

  if (required.length === 0 || required.some((scope) => permissions[scope] !== "read")) {
    throw new Error("GITHUB_READ_ONLY_PERMISSION_REQUIRED");
  }

  return Object.fromEntries(required.map((scope) => [scope, "read"])) as Record<K, "read">;
}

function githubHeaders(token?: string | null): Record<string, string> {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": GITHUB_USER_AGENT,
  };
}

/**
 * Mints an installation token limited to `permissions`, all read. GitHub narrows the token to
 * exactly these scopes, so a caller that needs `deployments` asks for it here; an installation
 * that was never granted a requested scope answers 422 and this throws.
 */
export async function mintReadOnlyInstallationToken<K extends string = "contents" | "metadata">(
  installationId: number,
  permissions: Record<K, "read"> = { contents: "read", metadata: "read" } as Record<K, "read">,
): Promise<{
  token: string;
  expiresAt: string | null;
  permissions: Record<K, "read">;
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
    body: JSON.stringify({ permissions }),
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

  return {
    token: data.token,
    expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
    permissions: assertReadOnlyGithubPermissions(data.permissions, Object.keys(permissions) as K[]),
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

/** The numeric id of the GitHub account that authorized `userAccessToken`. Logins can be renamed. */
export async function fetchGithubUserId(userAccessToken: string): Promise<number> {
  const res = await fetch(`${GITHUB_API_BASE}/user`, { headers: githubHeaders(userAccessToken) });
  if (isGithubRateLimitedResponse(res)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  if (!res.ok) {
    throw new Error(`GITHUB_USER_FETCH_FAILED:${res.status}`);
  }
  const data = (await res.json()) as { id?: unknown } | null;
  if (typeof data?.id !== "number" || !Number.isSafeInteger(data.id) || data.id <= 0) {
    throw new Error("GITHUB_USER_ID_MISSING");
  }
  return data.id;
}

export async function listAllUserInstallations(
  userAccessToken: string,
  options?: { perPage?: number; maxPages?: number },
): Promise<{ installations: GithubInstallationSummary[]; complete: boolean }> {
  const perPage = Math.min(100, Math.max(1, Math.floor(options?.perPage ?? 100)));
  const maxPages = Math.min(
    MAX_INSTALLATION_PAGES,
    Math.max(1, Math.floor(options?.maxPages ?? MAX_INSTALLATION_PAGES)),
  );
  const results: GithubInstallationSummary[] = [];
  const seenIds = new Set<number>();
  const seenUrls = new Set<string>();
  let nextUrl: string | null = `${GITHUB_API_BASE}/user/installations?per_page=${perPage}`;
  let page = 0;
  let complete = true;

  while (nextUrl) {
    if (page >= maxPages || seenUrls.has(nextUrl)) {
      complete = false;
      break;
    }
    seenUrls.add(nextUrl);
    page += 1;

    const res = await fetch(nextUrl, {
      headers: githubHeaders(userAccessToken),
    });

    if (isGithubRateLimitedResponse(res)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!res.ok) {
      throw new Error(`GITHUB_INSTALLATIONS_FETCH_FAILED:${res.status}`);
    }

    const data = (await res.json()) as {
      installations?: Array<{
        id?: number;
        account?: { id?: number; login?: string; type?: string };
        repository_selection?: string;
        permissions?: Record<string, string>;
        suspended_at?: string | null;
      }>;
    };

    const items = Array.isArray(data.installations) ? data.installations : [];
    for (const item of items) {
      if (typeof item.id !== "number" || !item.account?.login || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      const suspendedAt = item.suspended_at ? Date.parse(item.suspended_at) : undefined;
      results.push({
        installationId: item.id,
        ...(typeof item.account.id === "number" ? { accountId: item.account.id } : {}),
        accountLogin: item.account.login,
        accountType: item.account.type === "Organization" ? "Organization" : "User",
        repositorySelection: item.repository_selection === "selected" ? "selected" : "all",
        permissions: item.permissions ?? {},
        ...(suspendedAt && Number.isFinite(suspendedAt) ? { suspendedAt } : {}),
      });
    }

    const linkHeader = res.headers.get("link");
    const parsedNext = parseNextGithubLinkUrl(linkHeader);
    if (parsedNext) {
      nextUrl = parsedNext;
    } else {
      if (linkHeader && /;\s*rel=["']?next["']?/i.test(linkHeader)) {
        complete = false;
      }
      nextUrl = null;
    }
  }

  return { installations: results, complete };
}

export async function listUserInstallations(
  userAccessToken: string,
): Promise<GithubInstallationSummary[]> {
  const { installations } = await listAllUserInstallations(userAccessToken);
  return installations;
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
}): Promise<{ repos: GithubRepoSummary[]; incomplete: boolean }> {
  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  const perPage = Math.min(100, Math.max(1, Math.floor(input.perPage ?? 100)));
  const collected: RawGithubRepoItem[] = [];
  const seenUrls = new Set<string>();
  let nextUrl: string | null = `${GITHUB_API_BASE}/installation/repositories?per_page=${perPage}`;
  let page = 0;
  let incomplete = false;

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
      total_count?: number;
    };
    if (!Array.isArray(data.repositories)) throw new Error("GITHUB_REPOS_INCOMPLETE");
    const items = data.repositories;
    collected.push(...items);

    const link = res.headers.get("link");
    const parsedNext = parseNextGithubLinkUrl(link);
    // A cap, short page, repeated URL or rejected next link must not mark a
    // missing private repository as a candidate for public import.
    incomplete = /;\s*rel=["']?next\b/i.test(link ?? "") ||
      (typeof data.total_count === "number" && data.total_count > collected.length);
    nextUrl = parsedNext && items.length >= perPage ? parsedNext : null;
  }

  return { repos: mapGithubRepos(collected, input.query), incomplete };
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

function sanitizeGitRef(ref: string): string | null {
  const trimmed = ref.trim();
  if (
    !trimmed ||
    trimmed.length > 255 ||
    trimmed !== ref ||
    trimmed === "@" ||
    UNSAFE_GIT_REF_CHARS_REGEX.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("@{") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/")
  ) {
    return null;
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    return null;
  }
  return trimmed;
}

function validateGitRef(ref: string): string {
  const safe = sanitizeGitRef(ref.trim());
  if (!safe) {
    throw new Error("INVALID_GIT_REF");
  }
  return safe;
}

/**
 * Builds a validated `raw.githubusercontent.com` URL for a public, non-secret file at `ref`.
 * Returns `null` (never throws) if the path or ref is invalid or blocked.
 */
export function buildRawGithubFileUrl(
  owner: string,
  repo: string,
  ref: string,
  filePath: string,
): string | null {
  const cleanPath = sanitizeRelativeRepoPath(filePath);
  if (!cleanPath || isBlockedSecretPath(cleanPath)) return null;
  const safeRef = sanitizeGitRef(ref);
  if (!safeRef) return null;
  const encodedRef = safeRef.split("/").map(encodeURIComponent).join("/");
  const encodedPath = cleanPath.split("/").map(encodeURIComponent).join("/");
  return `${GITHUB_RAW_BASE}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodedRef}/${encodedPath}`;
}

/** Computes the exact Git blob object hash (`"blob <bytes>\\0<content>"`) for raw content verification. */
export function computeGitBlobSha(buf: Buffer, algorithm: "sha1" | "sha256" = "sha1"): string {
  return crypto.createHash(algorithm).update(`blob ${buf.byteLength}\0`).update(buf).digest("hex");
}

type ParsedGitTree = {
  rootTreeSha: string | null;
  truncated: boolean;
  allPaths: string[];
  blobByPath: Map<string, { sha: string; size: number }>;
  treeShaByPath: Map<string, string>;
  symlinkPaths: Set<string>;
};

export type PrefetchedGithubTree = {
  /** Root tree object ID from GitHub. An unpinned or stale prefetch is ignored. */
  sha?: string;
  truncated?: boolean;
  allPaths: string[];
  blobs: Array<{ path: string; sha: string; size: number }>;
};

const githubTreeCache = new Map<string, { expiresAt: number; value: ParsedGitTree }>();

/** Clears the short-lived in-memory GitHub tree cache (intended for tests). */
export function clearGithubTreeCache(): void {
  githubTreeCache.clear();
}

function getCachedGithubTree(key: string): ParsedGitTree | null {
  const entry = githubTreeCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    githubTreeCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedGithubTree(key: string, value: ParsedGitTree): void {
  if (githubTreeCache.size >= TREE_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of githubTreeCache.entries()) {
      if (now > v.expiresAt) githubTreeCache.delete(k);
    }
    if (githubTreeCache.size >= TREE_CACHE_MAX_ENTRIES) {
      const oldestKey = githubTreeCache.keys().next().value;
      if (oldestKey !== undefined) githubTreeCache.delete(oldestKey);
    }
  }
  githubTreeCache.set(key, { expiresAt: Date.now() + TREE_CACHE_TTL_MS, value });
}

function isRegularBlobMode(mode: string | undefined): boolean {
  if (mode === undefined || mode === "") return true;
  return mode === "100644" || mode === "100755";
}

function isPathUnderSymlink(filePath: string, symlinkPaths: Set<string>): boolean {
  if (symlinkPaths.size === 0) return false;
  if (symlinkPaths.has(filePath)) return true;
  for (const sym of symlinkPaths) {
    if (filePath.startsWith(`${sym}/`)) return true;
  }
  return false;
}

function parseGitTreeEntries(
  entries: Array<{
    path?: string;
    mode?: string;
    type?: string;
    sha?: string;
    size?: number;
  }>,
): {
  allPaths: string[];
  blobByPath: Map<string, { sha: string; size: number }>;
  treeShaByPath: Map<string, string>;
  symlinkPaths: Set<string>;
} {
  const symlinkPaths = new Set<string>();
  for (const entry of entries) {
    if (entry.mode === "120000" && typeof entry.path === "string" && entry.path) {
      symlinkPaths.add(entry.path);
      const clean = sanitizeRelativeRepoPath(entry.path);
      if (clean) symlinkPaths.add(clean);
    }
  }

  const blobByPath = new Map<string, { sha: string; size: number }>();
  const treeShaByPath = new Map<string, string>();
  const allPaths: string[] = [];
  for (const entry of entries) {
    if (typeof entry.path !== "string" || typeof entry.sha !== "string") {
      continue;
    }
    const clean = sanitizeRelativeRepoPath(entry.path);
    if (isPathUnderSymlink(entry.path, symlinkPaths) || (clean && isPathUnderSymlink(clean, symlinkPaths))) {
      continue;
    }
    if (entry.type === "tree" && (entry.mode === "040000" || !entry.mode)) {
      if (clean) {
        treeShaByPath.set(clean, entry.sha);
      }
      continue;
    }
    if (
      entry.type !== "blob" ||
      entry.mode === "120000" ||
      !isRegularBlobMode(entry.mode)
    ) {
      continue;
    }
    allPaths.push(entry.path);
    blobByPath.set(entry.path, {
      sha: entry.sha,
      size: typeof entry.size === "number" ? entry.size : 0,
    });
  }
  return { allPaths, blobByPath, treeShaByPath, symlinkPaths };
}

async function fetchPublicRawGithubFile(input: {
  owner: string;
  repo: string;
  ref: string;
  path: string;
  expectedSha: string;
}): Promise<
  | { ok: true; content: string; byteLen: number }
  | { ok: false; fallback: boolean; disableRaw?: boolean }
> {
  const hashAlgorithm: "sha1" | "sha256" | null = SHA1_HEX_REGEX.test(input.expectedSha)
    ? "sha1"
    : SHA256_HEX_REGEX.test(input.expectedSha)
      ? "sha256"
      : null;
  if (!hashAlgorithm) {
    // Without a real git blob hash we cannot verify single-revision consistency on raw reads.
    return { ok: false, fallback: true, disableRaw: false };
  }

  const cleanPath = sanitizeRelativeRepoPath(input.path);
  if (!cleanPath || isBlockedSecretPath(cleanPath)) {
    return { ok: false, fallback: false };
  }

  const rawUrl = buildRawGithubFileUrl(input.owner, input.repo, input.ref, cleanPath);
  if (!rawUrl) {
    // Ref could not be safely encoded for raw.githubusercontent.com; fall back to immutable /git/blobs/{sha}.
    return { ok: false, fallback: true, disableRaw: true };
  }

  let res: Response;
  try {
    res = await fetch(rawUrl, {
      redirect: "manual",
      headers: {
        "User-Agent": GITHUB_USER_AGENT,
      },
    });
  } catch {
    return { ok: false, fallback: true, disableRaw: true };
  }

  if (isGithubRateLimitedResponse(res)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  // Never follow redirects (prevents foreign-host redirects) and fall back cleanly on non-200.
  if (res.status !== 200) {
    return { ok: false, fallback: true, disableRaw: true };
  }

  try {
    const contentLengthHeader = res.headers?.get("content-length");
    if (contentLengthHeader) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > REPO_MAX_FILE_BYTES) {
        // The raw host sent a larger file than the pinned blob; fall back to immutable /git/blobs/{sha}.
        return { ok: false, fallback: true, disableRaw: false };
      }
    }
  } catch {
    return { ok: false, fallback: true, disableRaw: false };
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    // Interrupted/aborted response stream after HTTP 200 headers: fall back to immutable
    // /git/blobs/{sha} for this file without disabling raw fetches for other files.
    return { ok: false, fallback: true, disableRaw: false };
  }
  const actualSha = computeGitBlobSha(buf, hashAlgorithm);
  if (actualSha !== input.expectedSha.toLowerCase()) {
    // The raw host sent other bytes than the pinned blob: fall back to immutable /git/blobs/{sha}
    // without disabling raw fetches for other unchanged files.
    return { ok: false, fallback: true, disableRaw: false };
  }

  const byteLen = buf.byteLength;
  if (byteLen > REPO_MAX_FILE_BYTES || buf.includes(0)) {
    return { ok: false, fallback: false };
  }
  return { ok: true, content: buf.toString("utf8"), byteLen };
}

async function fetchBlobsViaGraphQL(input: {
  token: string;
  owner: string;
  repo: string;
  candidates: Array<{ path: string; sha: string }>;
}): Promise<{
  items: Array<{ path: string; content: string; byteLen: number }>;
  remaining: Array<{ path: string; sha: string }>;
}> {
  if (
    input.candidates.length === 0 ||
    !input.candidates.every((c) => HEX_OID_REGEX.test(c.sha))
  ) {
    return { items: [], remaining: input.candidates };
  }

  const items: Array<{ path: string; content: string; byteLen: number }> = [];
  const remaining: Array<{ path: string; sha: string }> = [];

  for (let offset = 0; offset < input.candidates.length; offset += GRAPHQL_BLOB_BATCH_SIZE) {
    const batch = input.candidates.slice(offset, offset + GRAPHQL_BLOB_BATCH_SIZE);
    const selections = batch
      .map((c, idx) => `f${idx}: object(oid: "${c.sha}") { ... on Blob { byteSize isBinary text } }`)
      .join("\n    ");
    const query = `query($owner: String!, $repo: String!) {\n  repository(owner: $owner, name: $repo) {\n    ${selections}\n  }\n}`;

    let res: Response;
    try {
      res = await fetch(GITHUB_GRAPHQL_URL, {
        method: "POST",
        headers: {
          ...githubHeaders(input.token),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          variables: { owner: input.owner, repo: input.repo },
        }),
      });
    } catch {
      remaining.push(...batch);
      continue;
    }

    if (isGithubRateLimitedResponse(res)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!res.ok) {
      remaining.push(...batch);
      continue;
    }

    let payload: {
      data?: {
        repository?: Record<
          string,
          { byteSize?: number; isBinary?: boolean; text?: string | null } | null
        > | null;
      };
      errors?: Array<{ type?: string; message?: string }>;
    };
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      remaining.push(...batch);
      continue;
    }

    if (payload.errors?.some((err) => err.type === "RATE_LIMITED")) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }

    const repoNode = payload.data?.repository;
    if (!repoNode || typeof repoNode !== "object") {
      remaining.push(...batch);
      continue;
    }

    for (let idx = 0; idx < batch.length; idx += 1) {
      const candidate = batch[idx]!;
      const blob = repoNode[`f${idx}`];
      if (!blob) {
        if (payload.errors && payload.errors.length > 0) {
          remaining.push(candidate);
        }
        continue;
      }
      if (blob.isBinary) continue;
      if (typeof blob.byteSize === "number" && blob.byteSize > REPO_MAX_FILE_BYTES) continue;
      if (typeof blob.text === "string") {
        const byteLen = Buffer.byteLength(blob.text, "utf8");
        if (byteLen <= REPO_MAX_FILE_BYTES && !blob.text.includes("\0")) {
          items.push({ path: candidate.path, content: blob.text, byteLen });
        }
      } else {
        remaining.push(candidate);
      }
    }
  }

  return { items, remaining };
}

/**
 * Pins `ref` to one commit and its root tree. Uses the commit list because `/commits/{ref}` also
 * builds the commit's diff, which can fail on a huge commit, and answers 422 for a missing branch.
 */
async function resolveImportCommit(
  repoApi: string,
  ref: string,
  headers: Record<string, string>,
): Promise<{ commitSha: string; treeSha: string }> {
  const res = await fetch(`${repoApi}/commits?sha=${encodeURIComponent(ref)}&per_page=1`, { headers });
  if (isGithubRateLimitedResponse(res)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  if (!res.ok) {
    throw new Error(`GITHUB_COMMIT_FETCH_FAILED:${res.status}`);
  }
  const commits = (await res.json()) as Array<{ sha?: string; commit?: { tree?: { sha?: string } } }>;
  const commitSha = commits[0]?.sha ?? "";
  const treeSha = commits[0]?.commit?.tree?.sha ?? "";
  if (!HEX_OID_REGEX.test(commitSha) || !HEX_OID_REGEX.test(treeSha)) {
    throw new Error("GITHUB_COMMIT_INVALID:502");
  }
  return { commitSha: commitSha.toLowerCase(), treeSha: treeSha.toLowerCase() };
}

/**
 * Reads a repo's tree and its allowlisted files. `stopAfterTree` sees every path in the tree
 * and, when it returns true, the read stops there (no file fetches): `stoppedAfterTree` is set
 * and `files` is empty. `homepage` comes from the repo record, read anyway, so callers need not
 * fetch it again.
 */
export async function fetchGitHubRepoFilesWithToken(input: {
  token: string | null;
  fullName: string;
  branch?: string;
  rootPath?: string;
  cacheScope?: string;
  prefetchedTree?: PrefetchedGithubTree;
  stopAfterTree?: (
    allPaths: string[],
    readBlob: (path: string) => Promise<string | null>,
  ) => Promise<boolean> | boolean;
  resolveRootPath?: (
    allPaths: string[],
    readBlob: (path: string) => Promise<string | null>,
  ) => Promise<string | undefined> | string | undefined;
}): Promise<{
  files: RepoFileInput[];
  allPaths: string[];
  resolvedRef: string;
  defaultBranch: string;
  homepage: string | null;
  stoppedAfterTree: boolean;
  resolvedRootPath: string;
  truncated: boolean;
}> {
  const { owner, repo } = validateGithubFullName(input.fullName);
  const normRoot = normalizeRootPath(input.rootPath);
  const headers = githubHeaders(input.token);

  const repoApi = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const repoRes = await fetch(repoApi, { headers });
  if (isGithubRateLimitedResponse(repoRes)) {
    throw new Error("GITHUB_RATE_LIMITED:429");
  }
  if (!repoRes.ok) {
    throw new Error(`GITHUB_REPO_ACCESS_FAILED:${repoRes.status}`);
  }
  const repoMeta = (await repoRes.json()) as {
    default_branch?: string;
    id?: number;
    homepage?: unknown;
    pushed_at?: unknown;
  };
  const defaultBranch = repoMeta.default_branch || "main";
  const homepage = typeof repoMeta.homepage === "string" ? repoMeta.homepage.trim() || null : null;
  const pushedAt = typeof repoMeta.pushed_at === "string" ? repoMeta.pushed_at : "";
  const targetRef = input.branch?.trim() ? validateGitRef(input.branch) : defaultBranch;
  const { commitSha: resolvedRef, treeSha } = await resolveImportCommit(repoApi, targetRef, headers);

  const authScope =
    input.cacheScope ??
    (input.token
      ? `tok:${crypto.createHash("sha256").update(input.token).digest("hex").slice(0, 16)}`
      : "public");
  const treeCacheKey = `${authScope}:${owner.toLowerCase()}/${repo.toLowerCase()}:${treeSha}:${pushedAt}`;

  let parsedTree: ParsedGitTree | null = null;
  if (input.prefetchedTree?.sha === treeSha) {
    const blobByPath = new Map<string, { sha: string; size: number }>();
    for (const item of input.prefetchedTree.blobs) {
      blobByPath.set(item.path, { sha: item.sha, size: item.size });
    }
    parsedTree = {
      rootTreeSha: treeSha,
      truncated: Boolean(input.prefetchedTree.truncated),
      allPaths: [...input.prefetchedTree.allPaths],
      blobByPath,
      treeShaByPath: new Map(),
      symlinkPaths: new Set(),
    };
  } else {
    parsedTree = getCachedGithubTree(treeCacheKey);
  }

  if (!parsedTree) {
    const treeRes = await fetch(`${repoApi}/git/trees/${treeSha}?recursive=1`, { headers });
    if (isGithubRateLimitedResponse(treeRes)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!treeRes.ok) {
      throw new Error(`GITHUB_TREE_FETCH_FAILED:${treeRes.status}`);
    }

    const treeData = (await treeRes.json()) as {
      sha?: string;
      truncated?: boolean;
      tree?: Array<{
        path?: string;
        mode?: string;
        type?: string;
        sha?: string;
        size?: number;
      }>;
    };

    const { allPaths, blobByPath, treeShaByPath, symlinkPaths } = parseGitTreeEntries(treeData.tree ?? []);
    const rootTreeSha =
      typeof treeData.sha === "string" && treeData.sha.trim() ? treeData.sha.trim() : null;
    parsedTree = {
      rootTreeSha,
      truncated: Boolean(treeData.truncated),
      allPaths,
      blobByPath,
      treeShaByPath,
      symlinkPaths,
    };
    setCachedGithubTree(treeCacheKey, parsedTree);
  }

  let allPaths = parsedTree.allPaths;
  let blobByPath = parsedTree.blobByPath;
  let effectiveTruncated = parsedTree.truncated;

  let rawFetchDisabled = Boolean(input.token) || !sanitizeGitRef(targetRef);
  const blobContentCache = new Map<string, string | null>();

  type SingleFileReadResult =
    | { status: "ok"; item: { path: string; content: string; byteLen: number } }
    | { status: "skipped" }
    | { status: "failed" };

  const fetchBlobViaRest = async (
    path: string,
    sha: string,
  ): Promise<SingleFileReadResult> => {
    const blobRes = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
      { headers },
    );
    if (isGithubRateLimitedResponse(blobRes)) {
      throw new Error("GITHUB_RATE_LIMITED:429");
    }
    if (!blobRes.ok) return { status: "failed" };
    const blob = (await blobRes.json()) as {
      content?: string;
      encoding?: string;
      size?: number;
    };
    if (typeof blob.content !== "string") return { status: "failed" };
    const content =
      blob.encoding === "base64"
        ? Buffer.from(blob.content.replace(/\n/g, ""), "base64").toString("utf8")
        : blob.content;
    const byteLen = Buffer.byteLength(content, "utf8");
    if (byteLen > REPO_MAX_FILE_BYTES) return { status: "skipped" };
    return { status: "ok", item: { path, content, byteLen } };
  };

  const readSingleFile = async (
    path: string,
    sha: string,
  ): Promise<SingleFileReadResult> => {
    if (!input.token && !rawFetchDisabled) {
      const rawRes = await fetchPublicRawGithubFile({
        owner,
        repo,
        ref: resolvedRef,
        path,
        expectedSha: sha,
      });
      if (rawRes.ok) {
        return { status: "ok", item: { path, content: rawRes.content, byteLen: rawRes.byteLen } };
      }
      if (!rawRes.fallback) {
        return { status: "skipped" };
      }
      if (rawRes.disableRaw !== false) {
        rawFetchDisabled = true;
      }
    }
    return fetchBlobViaRest(path, sha);
  };

  const readBlobByPath = async (path: string): Promise<string | null> => {
    const clean = sanitizeRelativeRepoPath(path);
    if (!clean || isBlockedSecretPath(clean)) return null;
    if (blobContentCache.has(clean)) {
      return blobContentCache.get(clean) ?? null;
    }
    const meta = blobByPath.get(clean);
    if (!meta || meta.size > REPO_MAX_FILE_BYTES) return null;
    const result = await readSingleFile(clean, meta.sha);
    if (result.status === "failed") {
      return null;
    }
    const content = result.status === "ok" ? result.item.content : null;
    blobContentCache.set(clean, content);
    return content;
  };

  if (await input.stopAfterTree?.(allPaths, readBlobByPath)) {
    return {
      files: [],
      allPaths,
      resolvedRef,
      defaultBranch,
      homepage,
      stoppedAfterTree: true,
      resolvedRootPath: normRoot,
      truncated: effectiveTruncated,
    };
  }

  const effectiveRoot =
    input.rootPath === undefined && input.resolveRootPath
      ? normalizeRootPath(await input.resolveRootPath(allPaths, readBlobByPath))
      : normRoot;

  const resolveImmutableSubtreeSha = async (folderPath: string): Promise<string | null> => {
    const knownDirect = parsedTree.treeShaByPath.get(folderPath);
    if (knownDirect) return knownDirect;
    if (!parsedTree.rootTreeSha) return null;

    const segments = folderPath.split("/");
    let startIndex = 0;
    let currentTreeSha: string = parsedTree.rootTreeSha;
    for (let len = segments.length - 1; len >= 1; len -= 1) {
      const prefix = segments.slice(0, len).join("/");
      const knownPrefixSha = parsedTree.treeShaByPath.get(prefix);
      if (knownPrefixSha) {
        currentTreeSha = knownPrefixSha;
        startIndex = len;
        break;
      }
    }

    for (let idx = startIndex; idx < segments.length; idx += 1) {
      const segment = segments[idx]!;
      let stepRes: Response;
      try {
        stepRes = await fetch(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(currentTreeSha)}`,
          { headers },
        );
      } catch {
        return null;
      }
      if (isGithubRateLimitedResponse(stepRes)) {
        throw new Error("GITHUB_RATE_LIMITED:429");
      }
      if (!stepRes.ok) {
        return null;
      }
      let stepData: { tree?: GitTreeEntry[] };
      try {
        stepData = (await stepRes.json()) as { tree?: GitTreeEntry[] };
      } catch {
        return null;
      }
      const match = (stepData.tree ?? []).find((entry) => entry.path === segment);
      if (!match || match.mode === "120000") {
        return null;
      }
      if (
        match.type !== "tree" ||
        (match.mode !== "040000" && Boolean(match.mode)) ||
        typeof match.sha !== "string" ||
        !match.sha.trim()
      ) {
        return null;
      }
      const nextSha = match.sha.trim();
      parsedTree.treeShaByPath.set(segments.slice(0, idx + 1).join("/"), nextSha);
      currentTreeSha = nextSha;
    }

    return currentTreeSha;
  };

  if (
    effectiveTruncated &&
    effectiveRoot &&
    parsedTree.rootTreeSha &&
    !isPathUnderSymlink(effectiveRoot, parsedTree.symlinkPaths)
  ) {
    const subtreeCacheKey = `${treeCacheKey}:${parsedTree.rootTreeSha}:sub:${effectiveRoot}`;
    let parsedSubtree = getCachedGithubTree(subtreeCacheKey);
    if (!parsedSubtree) {
      const folderTreeSha = await resolveImmutableSubtreeSha(effectiveRoot);
      if (folderTreeSha) {
        let subtreeRes: Response | null = null;
        try {
          subtreeRes = await fetch(
            `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(folderTreeSha)}?recursive=1`,
            { headers },
          );
        } catch {
          subtreeRes = null;
        }
        if (subtreeRes) {
          if (isGithubRateLimitedResponse(subtreeRes)) {
            throw new Error("GITHUB_RATE_LIMITED:429");
          }
          if (subtreeRes.ok) {
            const subtreeData = (await subtreeRes.json()) as {
              sha?: string;
              truncated?: boolean;
              tree?: Array<{
                path?: string;
                mode?: string;
                type?: string;
                sha?: string;
                size?: number;
              }>;
            };
            const prefixedEntries = (subtreeData.tree ?? []).flatMap((entry) => {
              if (typeof entry.path !== "string") return [];
              const relClean = sanitizeRelativeRepoPath(entry.path);
              if (!relClean) return [];
              return [{ ...entry, path: `${effectiveRoot}/${relClean}` }];
            });
            const parsed = parseGitTreeEntries(prefixedEntries);
            const resolvedSubSha =
              typeof subtreeData.sha === "string" && subtreeData.sha.trim()
                ? subtreeData.sha.trim()
                : folderTreeSha;
            parsedSubtree = {
              rootTreeSha: resolvedSubSha,
              truncated: Boolean(subtreeData.truncated),
              allPaths: parsed.allPaths,
              blobByPath: parsed.blobByPath,
              treeShaByPath: parsed.treeShaByPath,
              symlinkPaths: parsed.symlinkPaths,
            };
            setCachedGithubTree(subtreeCacheKey, parsedSubtree);
          }
        }
      }
    }

    if (parsedSubtree) {
      const prefix = `${effectiveRoot}/`;
      const mergedBlobByPath = new Map(blobByPath);
      for (const key of mergedBlobByPath.keys()) {
        if (key.startsWith(prefix)) {
          mergedBlobByPath.delete(key);
        }
      }
      for (const [p, meta] of parsedSubtree.blobByPath.entries()) {
        mergedBlobByPath.set(p, meta);
      }
      allPaths = [
        ...allPaths.filter((p) => !p.startsWith(prefix)),
        ...parsedSubtree.allPaths,
      ];
      blobByPath = mergedBlobByPath;
      effectiveTruncated = parsedSubtree.truncated;
    }
  }

  const { selected } = filterAllowlistedPaths(allPaths, effectiveRoot, REPO_MAX_FILES);
  const files: RepoFileInput[] = [];
  let totalBytes = 0;
  let failedBlobCount = 0;

  const candidates: Array<{ path: string; sha: string; size: number }> = [];
  let estimatedBytes = 0;
  for (const path of selected) {
    const meta = blobByPath.get(path);
    if (!meta || meta.size > REPO_MAX_FILE_BYTES) continue;
    if (meta.size > 0 && estimatedBytes + meta.size > REPO_MAX_TOTAL_BYTES) break;
    estimatedBytes += meta.size;
    candidates.push({ path, sha: meta.sha, size: meta.size });
  }

  const fetchedByPath = new Map<string, { path: string; content: string; byteLen: number }>();
  const toFetch: Array<{ path: string; sha: string }> = [];

  for (const candidate of candidates) {
    if (blobContentCache.has(candidate.path)) {
      const cached = blobContentCache.get(candidate.path);
      if (typeof cached === "string") {
        const byteLen = Buffer.byteLength(cached, "utf8");
        if (byteLen <= REPO_MAX_FILE_BYTES) {
          fetchedByPath.set(candidate.path, { path: candidate.path, content: cached, byteLen });
        }
      }
      continue;
    }
    toFetch.push({ path: candidate.path, sha: candidate.sha });
  }

  let restCandidates = toFetch;

  if (input.token && restCandidates.length > 0) {
    const gql = await fetchBlobsViaGraphQL({
      token: input.token,
      owner,
      repo,
      candidates: restCandidates,
    });
    for (const item of gql.items) {
      fetchedByPath.set(item.path, item);
      blobContentCache.set(item.path, item.content);
    }
    restCandidates = gql.remaining;
  }

  for (let i = 0; i < restCandidates.length; i += FILE_FETCH_CONCURRENCY) {
    const batch = restCandidates.slice(i, i + FILE_FETCH_CONCURRENCY);
    const fetched = await Promise.all(
      batch.map(async (candidate) => {
        const result = await readSingleFile(candidate.path, candidate.sha);
        if (result.status === "failed") {
          failedBlobCount += 1;
          return null;
        }
        if (result.status === "skipped") {
          return null;
        }
        blobContentCache.set(candidate.path, result.item.content);
        return result.item;
      }),
    );

    for (const item of fetched) {
      if (!item) continue;
      fetchedByPath.set(item.path, item);
    }
  }

  for (const candidate of candidates) {
    const item = fetchedByPath.get(candidate.path);
    if (!item) continue;
    if (totalBytes + item.byteLen > REPO_MAX_TOTAL_BYTES) break;
    totalBytes += item.byteLen;
    files.push({ path: item.path, content: item.content });
  }

  if (candidates.length > 0 && files.length === 0 && failedBlobCount > 0) {
    throw new Error("GITHUB_FILES_FETCH_INCOMPLETE:502");
  }

  return {
    files,
    allPaths,
    resolvedRef,
    defaultBranch,
    homepage,
    stoppedAfterTree: false,
    resolvedRootPath: effectiveRoot,
    truncated: effectiveTruncated,
  };
}

export async function fetchGitHubRepoTreeWithToken(input: {
  token: string | null;
  fullName: string;
  ref?: string;
}): Promise<{
  paths: string[];
  resolvedRef: string;
  defaultBranch: string;
  truncated: boolean;
}> {
  const { owner, repo } = validateGithubFullName(input.fullName);
  const headers = githubHeaders(input.token);

  let targetRef = input.ref?.trim() ? validateGitRef(input.ref) : "";
  let defaultBranch = "main";
  if (!targetRef) {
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
    const repoMeta = (await repoRes.json()) as { default_branch?: string };
    defaultBranch = repoMeta.default_branch || "main";
    targetRef = defaultBranch;
  }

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
    truncated?: boolean;
    tree?: Array<{ path?: string; mode?: string; type?: string; sha?: string; size?: number }>;
  };

  const symlinkPaths = new Set<string>();
  for (const entry of treeData.tree ?? []) {
    if (entry.mode === "120000" && typeof entry.path === "string" && entry.path) {
      symlinkPaths.add(entry.path);
      const clean = sanitizeRelativeRepoPath(entry.path);
      if (clean) symlinkPaths.add(clean);
    }
  }

  const paths: string[] = [];
  for (const entry of treeData.tree ?? []) {
    if (
      entry.type !== "blob" ||
      entry.mode === "120000" ||
      !isRegularBlobMode(entry.mode) ||
      typeof entry.path !== "string"
    ) {
      continue;
    }
    const clean = sanitizeRelativeRepoPath(entry.path);
    if (!clean || isBlockedSecretPath(clean)) continue;
    if (
      symlinkPaths.has(entry.path) ||
      symlinkPaths.has(clean) ||
      [...symlinkPaths].some((sym) => clean.startsWith(`${sym}/`))
    ) {
      continue;
    }
    paths.push(clean);
  }

  return {
    paths,
    // An exact ID stays as asked: the response names the tree, not the synced commit.
    resolvedRef: HEX_OID_REGEX.test(targetRef) ? targetRef : treeData.sha || targetRef,
    defaultBranch,
    truncated: Boolean(treeData.truncated),
  };
}

export type FetchedRepoFileResult = {
  path: string;
  content?: string;
  size?: number;
  error?: string;
};

const MAX_AGENT_REPO_FILES_PER_CALL = 8;

type GitTreeEntry = {
  path?: string;
  mode?: string;
  type?: string;
  sha?: string;
  size?: number;
};

type CachedGitTreeResult =
  | { ok: true; entriesByName: Map<string, GitTreeEntry> }
  | { ok: false; status: number };

/**
 * Reads up to 8 non-secret text files from a GitHub repo at `ref` using the Git Trees + Git Blobs
 * API rather than the Contents API. Unlike `/contents/{path}`, Git trees never follow in-repo
 * symlinks, so both leaf symlinks and symlinked ancestor directories (`mode === "120000"`) are
 * rejected before any blob content is read.
 */
export async function fetchGitHubRepoFileContentsWithToken(input: {
  token: string | null;
  fullName: string;
  ref?: string;
  paths: string[];
}): Promise<{
  ref: string;
  files: FetchedRepoFileResult[];
}> {
  const { owner, repo } = validateGithubFullName(input.fullName);
  const targetRef = input.ref?.trim() ? validateGitRef(input.ref) : "HEAD";
  const headers = githubHeaders(input.token);

  const uniquePaths: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.paths) {
    if (uniquePaths.length >= MAX_AGENT_REPO_FILES_PER_CALL) break;
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    uniquePaths.push(trimmed);
  }

  const treeCache = new Map<string, Promise<CachedGitTreeResult>>();
  const loadTree = (treeRefOrSha: string): Promise<CachedGitTreeResult> => {
    const cached = treeCache.get(treeRefOrSha);
    if (cached) return cached;

    const pending = (async (): Promise<CachedGitTreeResult> => {
      const res = await fetch(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeRefOrSha)}`,
        { headers },
      );
      if (isGithubRateLimitedResponse(res)) {
        throw new Error("GITHUB_RATE_LIMITED:429");
      }
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const data = (await res.json()) as { tree?: GitTreeEntry[] };
      const entriesByName = new Map<string, GitTreeEntry>();
      for (const entry of data.tree ?? []) {
        if (typeof entry.path === "string" && entry.path) {
          entriesByName.set(entry.path, entry);
        }
      }
      return { ok: true, entriesByName };
    })();

    treeCache.set(treeRefOrSha, pending);
    return pending;
  };

  const files = await Promise.all(
    uniquePaths.map(async (rawPath): Promise<FetchedRepoFileResult> => {
      const clean = sanitizeRelativeRepoPath(rawPath);
      if (!clean || isBlockedSecretPath(clean)) {
        return { path: rawPath, error: "Path is blocked or invalid" };
      }

      const segments = clean.split("/");
      let currentTreeRef = targetRef;
      let fileEntry: GitTreeEntry | null = null;

      for (let idx = 0; idx < segments.length; idx += 1) {
        const segment = segments[idx]!;
        const tree = await loadTree(currentTreeRef);
        if (!tree.ok) {
          if (tree.status === 404) {
            return { path: clean, error: "File not found at synced ref" };
          }
          return { path: clean, error: `GitHub returned HTTP ${tree.status}` };
        }

        const entry = tree.entriesByName.get(segment);
        if (!entry) {
          return { path: clean, error: "File not found at synced ref" };
        }
        if (entry.mode === "120000") {
          return { path: clean, error: "Symlinks cannot be read" };
        }

        if (idx < segments.length - 1) {
          if (
            entry.type !== "tree" ||
            entry.mode !== "040000" ||
            typeof entry.sha !== "string" ||
            !entry.sha
          ) {
            return { path: clean, error: "Requested path is not a file" };
          }
          currentTreeRef = entry.sha;
        } else {
          if (
            entry.type !== "blob" ||
            (entry.mode !== "100644" && entry.mode !== "100755") ||
            typeof entry.sha !== "string" ||
            !entry.sha
          ) {
            return { path: clean, error: "Requested path is not a file" };
          }
          fileEntry = entry;
        }
      }

      if (!fileEntry?.sha) {
        return { path: clean, error: "File not found at synced ref" };
      }
      if (typeof fileEntry.size === "number" && fileEntry.size > REPO_MAX_FILE_BYTES) {
        return {
          path: clean,
          size: fileEntry.size,
          error: `File exceeds ${REPO_MAX_FILE_BYTES} byte limit`,
        };
      }

      const blobRes = await fetch(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(fileEntry.sha)}`,
        { headers },
      );
      if (isGithubRateLimitedResponse(blobRes)) {
        throw new Error("GITHUB_RATE_LIMITED:429");
      }
      if (blobRes.status === 404) {
        return { path: clean, error: "File not found at synced ref" };
      }
      if (!blobRes.ok) {
        return { path: clean, error: `GitHub returned HTTP ${blobRes.status}` };
      }

      const payload = (await blobRes.json()) as {
        size?: number;
        encoding?: string;
        content?: string;
      };
      if (typeof payload.size === "number" && payload.size > REPO_MAX_FILE_BYTES) {
        return {
          path: clean,
          size: payload.size,
          error: `File exceeds ${REPO_MAX_FILE_BYTES} byte limit`,
        };
      }
      if (typeof payload.content !== "string") {
        return { path: clean, error: "File content unavailable" };
      }

      const content =
        payload.encoding === "base64"
          ? Buffer.from(payload.content.replace(/\n/g, ""), "base64").toString("utf8")
          : payload.content;
      const byteLen = Buffer.byteLength(content, "utf8");
      if (byteLen > REPO_MAX_FILE_BYTES) {
        return { path: clean, size: byteLen, error: `File exceeds ${REPO_MAX_FILE_BYTES} byte limit` };
      }
      if (content.includes("\0")) {
        return { path: clean, size: byteLen, error: "Binary file cannot be read as text" };
      }

      return { path: clean, content, size: byteLen };
    }),
  );

  return { ref: targetRef, files };
}

export type StoredGithubInstallation = InstallationAccessFields & {
  installationId: number;
  accountLogin: string;
  repositorySelection: "all" | "selected";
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

  const serviceSecret = readEnv("CONVEX_INTERNAL_API_SECRET");
  if (userId && serviceSecret) {
    const rows = await client.query(api.githubRepos.listInstallationsForServer, {
      serviceSecret,
      userId: userId as Id<"users">,
    });
    return rows as StoredGithubInstallation[];
  }

  return [];
}
