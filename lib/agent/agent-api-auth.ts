import { after, NextRequest } from "next/server";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isMissingConvexFunctionError } from "@/lib/convex/convex-error";
import { getConvexClient } from "@/lib/convex/server";
import { seedProjectSlugCache } from "@/lib/agent/canvas-url";
import {
  hashAgentAccessToken,
  isAgentOAuthAccessToken,
  isAgentPersonalAccessToken,
} from "@/lib/agent/agent-token";

export type AgentAuthOk = {
  ok: true;
  userId: string | null;
  actingUserId?: string;
  boundProjectId?: string;
  devBypass: boolean;
  bearerToken?: string;
  serviceSecret?: string;
  /** When the credential stops working (ms). Set for OAuth access tokens. */
  expiresAt?: number;
};

export type AgentAuthResult =
  | AgentAuthOk
  | { ok: false; status: number; error: string };

export type InProcessRateLimitEnvelope = {
  subjectKey: string;
  limit: number;
  windowMs: number;
  /**
   * Maximum number of covered inner dispatches this outer rate-limit token can cover.
   * Defaults to 1 so batched MCP JSON-RPC requests cannot amplify 1 outer token into N inner calls.
   */
  remaining?: number;
};

export type InProcessPreAuthContext = {
  auth: AgentAuthOk;
  /** Project IDs whose access has already been verified for this caller during this request. */
  verifiedProjectIds?: Set<string>;
  /** Outer rate-limit bucket already consumed for this single HTTP request (e.g. `/api/mcp` 1200/hr). */
  enforcedRateLimit?: InProcessRateLimitEnvelope;
};

/**
 * Module-private registry binding pre-verified auth contexts to in-memory `Request`
 * instances created by in-process dispatch (`/api/mcp`, `/api/claude-panel`).
 * External HTTP callers can never populate this WeakMap or spoof it via HTTP headers.
 */
const inProcessPreAuthRegistry = new WeakMap<Request, InProcessPreAuthContext>();

function extractJwtExpiryMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

function isPreAuthExpired(auth: AgentAuthOk): boolean {
  const now = Date.now();
  if (typeof auth.expiresAt === "number" && auth.expiresAt <= now) {
    return true;
  }
  if (
    auth.bearerToken &&
    !isAgentPersonalAccessToken(auth.bearerToken) &&
    !isAgentOAuthAccessToken(auth.bearerToken)
  ) {
    const jwtExpMs = extractJwtExpiryMs(auth.bearerToken);
    if (jwtExpMs !== null && jwtExpMs <= now) {
      return true;
    }
  }
  return false;
}

export function attachInProcessPreAuthContext(
  req: Request,
  context: InProcessPreAuthContext,
): void {
  inProcessPreAuthRegistry.set(req, context);
}

/**
 * Returns the bound in-process pre-auth context for `req` if and only if `req` was
 * registered in-memory via `attachInProcessPreAuthContext`, its credential headers
 * still match the verified auth context, and the credential has not expired.
 */
export function getInProcessPreAuthContext(req: Request): InProcessPreAuthContext | null {
  const ctx = inProcessPreAuthRegistry.get(req);
  if (!ctx) return null;

  if (isPreAuthExpired(ctx.auth)) {
    return null;
  }

  const providedSecret = req.headers.get("x-studio-os-service-secret")?.trim() || null;
  if (providedSecret && providedSecret !== ctx.auth.serviceSecret) {
    return null;
  }

  const token = extractBearerToken(req);
  if (token) {
    if (token !== ctx.auth.bearerToken) {
      return null;
    }
  } else if (!providedSecret && !ctx.auth.devBypass) {
    return null;
  }

  return ctx;
}

/**
 * Atomically consumes one outer rate-limit credit when this in-process request
 * already passed an outer rate-limit bucket on the same HTTP request that is at
 * least as strict as the route's bucket for the exact same `subjectKey`.
 *
 * Single-use by default (`remaining ?? 1`) so batched JSON-RPC POSTs to `/api/mcp`
 * cannot skip inner route rate limiting on 2nd+ dispatches. Never skips stricter
 * route-specific limits.
 */
export function consumeInProcessRateLimitCoverage(
  req: Request,
  rateLimit: { subjectKey?: string | null; limit: number; windowMs: number },
): boolean {
  const ctx = getInProcessPreAuthContext(req);
  const outer = ctx?.enforcedRateLimit;
  if (!outer || !rateLimit.subjectKey) return false;
  const remaining = outer.remaining ?? 1;
  if (remaining <= 0) return false;
  const covered =
    outer.subjectKey === rateLimit.subjectKey &&
    outer.limit <= rateLimit.limit &&
    outer.windowMs >= rateLimit.windowMs;
  if (!covered) return false;
  outer.remaining = remaining - 1;
  return true;
}

/**
 * Verifies signed-in owner/reader access via the lightweight `projects:assertProjectAccess`
 * query (avoids downloading up to 1 MiB canvas JSON), falling back to `projects:loadCanvas`
 * ONLY when Convex reports a pre-deploy missing-function skew error.
 */
export async function assertOwnerProjectAccessWithFallback(
  client: ConvexHttpClient,
  projectId: Id<"projects">,
): Promise<void> {
  try {
    const access = await client.query(api.projects.assertProjectAccess, { projectId });
    seedProjectSlugCache(projectId, access?.slug);
  } catch (error) {
    if (!isMissingConvexFunctionError(error)) {
      throw error;
    }
    await client.query(api.projects.loadCanvas, { projectId });
  }
}

export function isDevAuthBypassEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.STUDIO_OS_DEV_AUTH_BYPASS !== "false"
  );
}

const utf8Encoder = new TextEncoder();

function constantTimeEqualSecret(a: string, b: string): boolean {
  const aBytes = utf8Encoder.encode(a);
  const bBytes = utf8Encoder.encode(b);
  if (aBytes.length === 0 || bBytes.length === 0) {
    return aBytes.length === bBytes.length;
  }
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < bBytes.length; i += 1) {
    diff |= aBytes[i % aBytes.length]! ^ bBytes[i]!;
  }
  return diff === 0;
}

function extractBearerToken(req: NextRequest | Request): string | null {
  const header = req.headers.get("authorization");
  const raw = header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  return raw ? raw : null;
}

const TRANSIENT_RESOLVE_RETRIES = 2;

export function isTransientAuthResolveError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Documents read from or written to|changed while this mutation|OptimisticConcurrencyControl|write conflict|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|502|503|504|temporarily unavailable/i.test(
    message,
  );
}

async function resolveWithOccRetry<T>(run: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await run();
    } catch (error) {
      if (!isTransientAuthResolveError(error) || attempt >= TRANSIENT_RESOLVE_RETRIES) {
        throw error;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt + Math.floor(Math.random() * 25)));
    }
  }
}

const LAST_USED_TOUCH_THROTTLE_MS = 60 * 1000;
const MAX_TOUCH_CACHE_ENTRIES = 1000;
const lastTokenTouchByHash = new Map<string, number>();

export function resetTokenTouchCacheForTesting(): void {
  lastTokenTouchByHash.clear();
}

function shouldScheduleTokenTouch(tokenHash: string): boolean {
  const nowMs = Date.now();
  const prev = lastTokenTouchByHash.get(tokenHash);
  if (prev !== undefined && nowMs - prev < LAST_USED_TOUCH_THROTTLE_MS) {
    return false;
  }
  if (lastTokenTouchByHash.size >= MAX_TOUCH_CACHE_ENTRIES) {
    lastTokenTouchByHash.clear();
  }
  lastTokenTouchByHash.set(tokenHash, nowMs);
  return true;
}

function scheduleNonBlockingAuthTouch(work: () => Promise<unknown>): void {
  try {
    after(() => {
      void work().catch(() => undefined);
    });
  } catch {
    void work().catch(() => undefined);
  }
}

async function authorizeAgentPersonalAccessToken(token: string): Promise<AgentAuthResult> {
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const client = getConvexClient();
  if (!client || !serviceSecret) {
    return { ok: false, status: 503, error: "Convex is not configured" };
  }

  try {
    const tokenHash = await hashAgentAccessToken(token);
    let resolved:
      | null
      | { userId: Id<"users">; projectId?: Id<"projects">; needsLastUsedTouch?: boolean }
      | { expired: true };
    try {
      resolved = await resolveWithOccRetry(() =>
        client.query(api.agentTokens.resolveReadOnly, {
          tokenHash,
          serviceSecret,
        }),
      );
    } catch (error) {
      if (!isMissingConvexFunctionError(error)) throw error;
      resolved = await resolveWithOccRetry(() =>
        client.mutation(api.agentTokens.resolve, {
          tokenHash,
          serviceSecret,
        }),
      );
    }
    if (!resolved) {
      return { ok: false, status: 401, error: "Invalid auth token" };
    }
    if ("expired" in resolved) {
      return { ok: false, status: 401, error: "Token expired. Create a new one in Studio OS, Settings, Agent connections." };
    }
    if (!resolved.userId) {
      return { ok: false, status: 401, error: "Invalid auth token" };
    }
    if (resolved.needsLastUsedTouch && shouldScheduleTokenTouch(`pat:${tokenHash}`)) {
      scheduleNonBlockingAuthTouch(() =>
        client.mutation(api.agentTokens.resolve, {
          tokenHash,
          serviceSecret,
        }),
      );
    }
    return {
      ok: true,
      userId: resolved.userId,
      actingUserId: resolved.userId,
      boundProjectId: resolved.projectId ?? undefined,
      devBypass: false,
      bearerToken: token,
      serviceSecret,
    };
  } catch (error) {
    if (isTransientAuthResolveError(error)) {
      return { ok: false, status: 503, error: "Auth service temporarily unavailable, please retry" };
    }
    return { ok: false, status: 401, error: "Invalid auth token" };
  }
}

async function authorizeAgentOAuthAccessToken(token: string): Promise<AgentAuthResult> {
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const client = getConvexClient();
  if (!client || !serviceSecret) {
    return { ok: false, status: 503, error: "Convex is not configured" };
  }

  try {
    const tokenHash = await hashAgentAccessToken(token);
    let resolved:
      | null
      | { userId: Id<"users">; projectId?: Id<"projects">; expiresAt: number; needsLastUsedTouch?: boolean }
      | { expired: true };
    try {
      resolved = await resolveWithOccRetry(() =>
        client.query(api.oauth.resolveAccessTokenReadOnly, {
          tokenHash,
          serviceSecret,
        }),
      );
    } catch (error) {
      if (!isMissingConvexFunctionError(error)) throw error;
      resolved = await resolveWithOccRetry(() =>
        client.mutation(api.oauth.resolveAccessToken, {
          tokenHash,
          serviceSecret,
        }),
      );
    }
    if (!resolved) {
      return { ok: false, status: 401, error: "Invalid auth token" };
    }
    if ("expired" in resolved) {
      return { ok: false, status: 401, error: "Token expired" };
    }
    if (!resolved.userId) {
      return { ok: false, status: 401, error: "Invalid auth token" };
    }
    if (resolved.needsLastUsedTouch && shouldScheduleTokenTouch(`oauth:${tokenHash}`)) {
      scheduleNonBlockingAuthTouch(() =>
        client.mutation(api.oauth.resolveAccessToken, {
          tokenHash,
          serviceSecret,
        }),
      );
    }
    return {
      ok: true,
      userId: resolved.userId,
      actingUserId: resolved.userId,
      boundProjectId: resolved.projectId ?? undefined,
      devBypass: false,
      bearerToken: token,
      serviceSecret,
      expiresAt: resolved.expiresAt,
    };
  } catch (error) {
    if (isTransientAuthResolveError(error)) {
      return { ok: false, status: 503, error: "Auth service temporarily unavailable, please retry" };
    }
    return { ok: false, status: 401, error: "Invalid auth token" };
  }
}

async function authorizeConvexJwt(token: string): Promise<AgentAuthResult> {
  const client = getConvexClient();
  if (!client) {
    return { ok: false, status: 503, error: "Convex is not configured" };
  }

  client.setAuth(token);
  try {
    const [user, scope] = await Promise.all([
      client.query(api.users.current, {}),
      client.query(api.embedSessions.currentScope, {}),
    ]);
    if (!user || scope?.expired) {
      return { ok: false, status: 401, error: "Invalid auth token" };
    }
    return {
      ok: true,
      userId: user._id,
      actingUserId: user._id,
      boundProjectId: scope?.projectId ?? undefined,
      devBypass: false,
      bearerToken: token,
    };
  } catch {
    return { ok: false, status: 401, error: "Invalid auth token" };
  } finally {
    client.clearAuth();
  }
}

export async function authorizeAgentBearerToken(rawToken: string | null | undefined): Promise<AgentAuthResult> {
  const token = rawToken?.trim() || null;
  if (token && isAgentPersonalAccessToken(token)) {
    return authorizeAgentPersonalAccessToken(token);
  }

  if (token && isAgentOAuthAccessToken(token)) {
    return authorizeAgentOAuthAccessToken(token);
  }

  if (token) {
    return authorizeConvexJwt(token);
  }

  if (isDevAuthBypassEnabled()) {
    return { ok: true, userId: null, devBypass: true };
  }

  return { ok: false, status: 401, error: "Sign in required (Bearer token or service secret)" };
}

export async function authorizeAgentRequest(req: NextRequest | Request): Promise<AgentAuthResult> {
  const inProcess = getInProcessPreAuthContext(req);
  if (inProcess) {
    return inProcess.auth;
  }

  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const rawServiceSecret = req.headers.get("x-studio-os-service-secret");
  if (rawServiceSecret !== null) {
    const providedSecret = rawServiceSecret.trim();
    if (providedSecret && serviceSecret && constantTimeEqualSecret(providedSecret, serviceSecret)) {
      return { ok: true, userId: null, devBypass: false, serviceSecret: providedSecret };
    }
    return { ok: false, status: 401, error: "Invalid service secret" };
  }

  const rawAuthHeader = req.headers.get("authorization");
  const token = extractBearerToken(req);
  if (token && isAgentPersonalAccessToken(token)) {
    return authorizeAgentPersonalAccessToken(token);
  }

  if (token && isAgentOAuthAccessToken(token)) {
    return authorizeAgentOAuthAccessToken(token);
  }

  if (token) {
    return authorizeConvexJwt(token);
  }

  if (rawAuthHeader !== null) {
    return { ok: false, status: 401, error: "Invalid auth token" };
  }

  if (isDevAuthBypassEnabled()) {
    return { ok: true, userId: null, devBypass: true };
  }

  return { ok: false, status: 401, error: "Sign in required (Bearer token or service secret)" };
}

export async function authorizeAgentProjectAccess(
  req: NextRequest | Request,
  projectId: string,
  preAuthorized?: AgentAuthResult,
): Promise<AgentAuthResult & { projectId?: Id<"projects"> }> {
  const inProcess = getInProcessPreAuthContext(req);
  const auth = preAuthorized ?? inProcess?.auth ?? (await authorizeAgentRequest(req));
  if (!auth.ok) return auth;

  if (!projectId?.trim()) {
    return { ok: false, status: 400, error: "projectId is required" };
  }

  if (auth.boundProjectId && auth.boundProjectId !== projectId) {
    return { ok: false, status: 403, error: "Token is scoped to a different project" };
  }

  if (auth.devBypass) {
    return { ...auth, projectId: projectId as Id<"projects"> };
  }

  if (inProcess?.verifiedProjectIds?.has(projectId)) {
    return { ...auth, projectId: projectId as Id<"projects"> };
  }

  const client = getConvexClient();
  if (!client) {
    return { ok: false, status: 503, error: "Convex is not configured" };
  }

  if (auth.actingUserId && auth.serviceSecret) {
    try {
      const access = await client.query(api.projects.assertProjectAccessForUserAgent, {
        projectId: projectId as Id<"projects">,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret,
      });
      seedProjectSlugCache(projectId, access?.slug);
      inProcess?.verifiedProjectIds?.add(projectId);
      return { ...auth, projectId: projectId as Id<"projects"> };
    } catch {
      return { ok: false, status: 403, error: "Project not found or access denied" };
    }
  }

  if (auth.serviceSecret) {
    try {
      const access = await client.query(api.projects.assertProjectAccessForAgent, {
        projectId: projectId as Id<"projects">,
        serviceSecret: auth.serviceSecret,
      });
      seedProjectSlugCache(projectId, access?.slug);
      inProcess?.verifiedProjectIds?.add(projectId);
      return { ...auth, projectId: projectId as Id<"projects"> };
    } catch {
      return { ok: false, status: 403, error: "Project not found or access denied" };
    }
  }

  if (!auth.bearerToken) {
    return { ok: false, status: 401, error: "Sign in required" };
  }

  client.setAuth(auth.bearerToken);
  try {
    await assertOwnerProjectAccessWithFallback(client, projectId as Id<"projects">);
    inProcess?.verifiedProjectIds?.add(projectId);
    return { ...auth, projectId: projectId as Id<"projects"> };
  } catch {
    return { ok: false, status: 403, error: "Project not found or access denied" };
  } finally {
    client.clearAuth();
  }
}

export function agentConvexAuthFromResult(auth: Extract<AgentAuthResult, { ok: true }>) {
  return {
    // A signed-in user's own token carries the request unless a service secret acts for them (PATs).
    bearerToken: auth.actingUserId && auth.serviceSecret ? null : (auth.bearerToken ?? null),
    serviceSecret: auth.serviceSecret ?? null,
    actingUserId: auth.actingUserId ?? null,
  };
}
