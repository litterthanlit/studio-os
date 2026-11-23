import { NextRequest } from "next/server";
import { consumeServerRouteLimit } from "@/lib/convex/server";

export const OAUTH_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...OAUTH_CORS_HEADERS, ...headers },
  });
}

/** RFC 6749 §5.2 error body. */
export function oauthError(status: number, error: string, description?: string, headers?: Record<string, string>): Response {
  return oauthJson(description ? { error, error_description: description } : { error }, status, headers);
}

export function oauthOptions(): Response {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

export async function readFormBody(req: Request): Promise<URLSearchParams | null> {
  try {
    return new URLSearchParams(await req.text());
  } catch {
    return null;
  }
}

export function clientIp(req: NextRequest | Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

export async function oauthRateLimit(route: string, subjectKey: string, limit: number): Promise<Response | null> {
  const limited = await consumeServerRouteLimit({
    namespace: "oauth",
    route,
    subjectKey,
    limit,
    windowMs: 60 * 60 * 1000,
    provider: "internal",
    costCategory: "free",
  });
  if (limited.allowed) return null;
  return oauthError(429, "slow_down", "Too many requests", {
    "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)),
  });
}
