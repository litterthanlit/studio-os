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
const FILE_FETCH_CONCURRENCY = 6;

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

export function isGithubAppConfigured(): boolean {
  return getGithubAppConfig() !== null;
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

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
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

export async function listInstallationRepos(input: {
  installationId: number;
  query?: string;
  perPage?: number;
}): Promise<GithubRepoSummary[]> {
  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  const perPage = Math.min(100, Math.max(1, Math.floor(input.perPage ?? 100)));
  const res = await fetch(
    `${GITHUB_API_BASE}/installation/repositories?per_page=${perPage}`,
    {
      headers: githubHeaders(token),
    },
  );

  if (!res.ok) {
    throw new Error(`GITHUB_REPOS_FETCH_FAILED:${res.status}`);
  }

  const data = (await res.json()) as {
    repositories?: Array<{
      id?: number;
      full_name?: string;
      name?: string;
      owner?: { login?: string };
      private?: boolean;
      default_branch?: string;
      description?: string | null;
      updated_at?: string | null;
      html_url?: string;
    }>;
  };

  const needle = input.query?.trim().toLowerCase() ?? "";
  const repos: GithubRepoSummary[] = [];
  for (const repo of data.repositories ?? []) {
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
    });
  }

  return repos;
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
  const { owner, repo } = validateGithubFullName(input.fullName);
  const normRoot = normalizeRootPath(input.rootPath);
  const { token } = await mintReadOnlyInstallationToken(input.installationId);
  const headers = githubHeaders(token);

  const repoRes = await fetch(
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers },
  );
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
        if (!blobRes.ok) return null;
        const blob = (await blobRes.json()) as {
          content?: string;
          encoding?: string;
          size?: number;
        };
        if (typeof blob.content !== "string") return null;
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

  return {
    files,
    allPaths,
    resolvedRef: treeData.sha || targetRef,
    defaultBranch,
  };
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
