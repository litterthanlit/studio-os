import { NextRequest } from "next/server";
import { BUSY_MESSAGE, consumeServerRouteLimit } from "@/lib/convex/server";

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

export const OAUTH_MAX_BODY_BYTES = 16 * 1024;

/** Reads a request body, or returns null when it is larger than OAUTH_MAX_BODY_BYTES or unreadable. */
export async function readCappedBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > OAUTH_MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > OAUTH_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function readFormBody(req: Request): Promise<URLSearchParams | null> {
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) return null;
  const raw = await readCappedBody(req);
  return raw === null ? null : new URLSearchParams(raw);
}

export function clientIp(req: NextRequest | Request): string {
  return (
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "local"
  );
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
  const [status, error, description] = limited.unavailable
    ? [503, "temporarily_unavailable", BUSY_MESSAGE] as const
    : [429, "slow_down", "Too many requests"] as const;
  return oauthError(status, error, description, {
    "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)),
  });
}
