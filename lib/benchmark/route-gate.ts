import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";

/**
 * The benchmark routes (`/api/benchmark/raw`, `/api/benchmark/judge`) spend the deployment's model
 * keys and file pairs into the labeling queue. They answer only when this flag is exactly "true"
 * and the caller is an admin; otherwise they behave as if they did not exist.
 */
export const BENCHMARK_ROUTES_FLAG = "STUDIO_OS_BENCHMARK_ROUTES";

export function benchmarkRoutesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[BENCHMARK_ROUTES_FLAG] === "true";
}

/** What the server-side admin check said about the caller. */
export type BenchmarkCaller = "admin" | "signed-out" | "not-admin";

/** The refusal for a benchmark request, or null when it may go on to the rate limiter. */
export function benchmarkGateDecision(enabled: boolean, caller: BenchmarkCaller | null): 404 | 401 | 403 | null {
  if (!enabled) return 404;
  if (caller === "admin") return null;
  return caller === "signed-out" ? 401 : 403;
}

/** The part of ConvexHttpClient the admin check uses; injectable so the proof can drive it. */
export type BenchmarkAdminClient = {
  setAuth(token: string): void;
  clearAuth(): void;
  query(ref: unknown, args: Record<string, never>): Promise<unknown>;
};

/**
 * Admin check through Convex (`authorization.assertAdmin`, which runs `requireAdmin`) with the
 * caller's own Convex Auth token. Dev auth bypass does not apply: an admin always needs a token.
 * Fails closed: anything but `{ ok: true }` is "not-admin" (or "signed-out" for UNAUTHENTICATED).
 */
export async function checkBenchmarkCaller(
  req: { headers: Headers },
  client: BenchmarkAdminClient | null = getConvexClient(),
): Promise<BenchmarkCaller> {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return "signed-out";
  if (!client) return "not-admin";
  client.setAuth(token);
  try {
    const result = (await client.query(api.authorization.assertAdmin, {})) as { ok?: unknown } | null;
    return result?.ok === true ? "admin" : "not-admin";
  } catch (error) {
    return /UNAUTHENTICATED/.test(error instanceof Error ? error.message : String(error)) ? "signed-out" : "not-admin";
  } finally {
    client.clearAuth();
  }
}

/**
 * Runs first in each benchmark route: the flag (404 when off, before the body is read or any
 * Convex call), then the admin check (401 / 403). The rate limiter and the model come after.
 */
export async function guardBenchmarkRoute(
  req: NextRequest,
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  if (!benchmarkRoutesEnabled()) {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  const status = benchmarkGateDecision(true, await checkBenchmarkCaller(req));
  if (status === null) return { ok: true };
  const error = status === 401 ? "Sign in required" : "Admin only";
  return { ok: false, response: NextResponse.json({ error }, { status }) };
}

/** Letters, digits, dash and underscore, 1 to 64 characters: `set`, `caseId` and `runId`. */
export function isBenchmarkSlug(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/**
 * The labeling-queue id for one judged pair. `evals.importPairs` replaces a pair with the same id,
 * so the id carries a per-call nonce from the server: a new judgement never replaces an earlier
 * pair (or its labels' pair) even when the runner reuses a run id or reruns a case.
 */
export function benchmarkPairId(set: string, caseId: string, runId: string | undefined, nonce: string): string {
  return `${set}:${caseId}:${runId ? `${runId}.` : ""}${nonce}`;
}

/** Time plus randomness, e.g. "mhx3k2a1-9f3c2b7d41e08a65". */
export function pairNonce(): string {
  return `${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
