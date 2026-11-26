import { withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  authorizeAgentBearerToken,
  isDevAuthBypassEnabled,
} from "@/lib/agent/agent-api-auth";
import {
  handleStudioOsMcpHttpRequest,
  normalizeMcpAcceptHeader,
} from "@/lib/agent/mcp-http-server";
import { consumeServerRouteLimit } from "@/lib/convex/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

export const runtime = "nodejs";
export const maxDuration = 300;

type AuthedRequest = Request & { auth?: AuthInfo };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, mcp-session-id, mcp-protocol-version, Last-Event-ID",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function verifyMcpToken(req: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  const apiBase = canonicalOriginFromRequest(req);

  if (bearerToken) {
    const auth = await authorizeAgentBearerToken(bearerToken);
    if (!auth.ok) return undefined;
    return {
      token: bearerToken,
      clientId: auth.actingUserId ?? auth.userId ?? "studio-os",
      scopes: ["studio-os"],
      expiresAt: auth.expiresAt ? Math.floor(auth.expiresAt / 1000) : undefined,
      extra: {
        apiBase,
        actingUserId: auth.actingUserId ?? auth.userId,
        boundProjectId: auth.boundProjectId,
        devBypass: auth.devBypass,
      },
    };
  }

  if (isDevAuthBypassEnabled()) {
    return {
      token: "",
      clientId: "dev-bypass",
      scopes: ["studio-os"],
      extra: { apiBase, devBypass: true },
    };
  }

  return undefined;
}

const authedHandler = withMcpAuth(
  async (req) => {
    const auth = (req as AuthedRequest).auth;
    const actingUserId = (auth?.extra as { actingUserId?: string } | undefined)?.actingUserId;
    if (actingUserId) {
      const limited = await consumeServerRouteLimit({
        namespace: "mcp",
        route: "mcp",
        subjectKey: `user:${actingUserId}`,
        limit: 1200,
        windowMs: 60 * 60 * 1000,
        provider: "internal",
        costCategory: "standard",
      });
      if (!limited.allowed) {
        return new Response(JSON.stringify({ error: "Too many requests" }), {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)),
          },
        });
      }
    }
    const requestToHandle = req.method === "POST" ? normalizeMcpAcceptHeader(req) : req;
    return handleStudioOsMcpHttpRequest(requestToHandle, auth);
  },
  verifyMcpToken,
  { required: true },
);

function withCanonicalRequestOrigin(req: Request): Request {
  const canonicalOrigin = canonicalOriginFromRequest(req);
  const currentUrl = new URL(req.url);
  if (currentUrl.origin === canonicalOrigin) return req;
  const normalizedUrl = new URL(`${currentUrl.pathname}${currentUrl.search}`, canonicalOrigin);
  return new Request(normalizedUrl, req);
}

async function handle(req: Request): Promise<Response> {
  return withCors(await authedHandler(withCanonicalRequestOrigin(req)));
}

export async function GET() {
  return withCors(
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed: Studio OS MCP runs in stateless mode. Send POST requests.",
        },
        id: null,
      }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/json",
          Allow: "POST, OPTIONS",
        },
      },
    ),
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export { handle as POST, handle as DELETE };
