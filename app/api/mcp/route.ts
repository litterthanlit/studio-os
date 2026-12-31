import { withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  authorizeAgentBearerToken,
  isDevAuthBypassEnabled,
  type AgentAuthOk,
  type InProcessPreAuthContext,
} from "@/lib/agent/agent-api-auth";
import {
  handleStudioOsMcpHttpRequest,
  normalizeMcpAcceptHeader,
} from "@/lib/agent/mcp-http-server";
import { BUSY_MESSAGE, consumeServerRouteLimit } from "@/lib/convex/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

export const runtime = "nodejs";
export const maxDuration = 300;

type AuthedRequest = Request & { auth?: AuthInfo };

/**
 * Module-private binding from MCP `AuthInfo` to the full verified `AgentAuthOk`
 * (including server-internal `serviceSecret` for PAT/OAuth callers) without ever
 * exposing `serviceSecret` on `authInfo.extra` or in HTTP headers.
 */
const verifiedMcpAuthByInfo = new WeakMap<AuthInfo, AgentAuthOk>();

const MCP_RATE_LIMIT = {
  namespace: "mcp",
  limit: 1200,
  windowMs: 60 * 60 * 1000,
} as const;

/**
 * An open editor looks for changes every few seconds, and some hosts greet the
 * server before each call. Counted with everything else, that would lock the
 * agent out of its own tools, so it has its own allowance.
 */
const EDITOR_RATE_LIMIT = { namespace: "mcp-editor", limit: 12_000, windowMs: 60 * 60 * 1000 } as const;
const GREETINGS = new Set(["initialize", "notifications/initialized", "ping"]);

async function isEditorTraffic(req: Request): Promise<boolean> {
  if (process.env.STUDIO_EDITOR_ENABLED !== "1" || req.method !== "POST") return false;
  try {
    const body = (await req.clone().json()) as { method?: string; params?: { name?: string } } | null;
    return GREETINGS.has(body?.method ?? "") || (body?.method === "tools/call" && body.params?.name === "app_sync_design");
  } catch {
    return false;
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, mcp-session-id, mcp-protocol-version, Last-Event-ID, X-Studio-OS-Tools",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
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
    const authInfo: AuthInfo = {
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
    verifiedMcpAuthByInfo.set(authInfo, auth);
    return authInfo;
  }

  if (isDevAuthBypassEnabled()) {
    const authInfo: AuthInfo = {
      token: "",
      clientId: "dev-bypass",
      scopes: ["studio-os"],
      extra: { apiBase, devBypass: true },
    };
    verifiedMcpAuthByInfo.set(authInfo, { ok: true, userId: null, devBypass: true });
    return authInfo;
  }

  return undefined;
}

const createAuthedHandler = (origin: string) => withMcpAuth(
  async (req) => {
    const auth = (req as AuthedRequest).auth;
    const actingUserId = (auth?.extra as { actingUserId?: string } | undefined)?.actingUserId;
    let enforcedRateLimit: InProcessPreAuthContext["enforcedRateLimit"];
    if (actingUserId) {
      const allowance = (await isEditorTraffic(req)) ? EDITOR_RATE_LIMIT : MCP_RATE_LIMIT;
      const limited = await consumeServerRouteLimit({
        namespace: allowance.namespace,
        route: "mcp",
        subjectKey: `user:${actingUserId}`,
        limit: allowance.limit,
        windowMs: allowance.windowMs,
        provider: "internal",
        costCategory: "standard",
      });
      if (!limited.allowed) {
        const error = limited.unavailable ? BUSY_MESSAGE : "Too many requests";
        return new Response(JSON.stringify({ error }), {
          status: limited.unavailable ? 503 : 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(Math.ceil(limited.retryAfterMs / 1000)),
          },
        });
      }
      enforcedRateLimit = {
        subjectKey: `user:${actingUserId}`,
        limit: allowance.limit,
        windowMs: allowance.windowMs,
        remaining: 1,
      };
    }
    const verifiedAuth = auth ? verifiedMcpAuthByInfo.get(auth) : undefined;
    const preAuthContext: InProcessPreAuthContext | undefined = verifiedAuth
      ? {
          auth: verifiedAuth,
          verifiedProjectIds: new Set<string>(),
          ...(enforcedRateLimit ? { enforcedRateLimit } : {}),
        }
      : undefined;
    const requestToHandle = req.method === "POST" ? normalizeMcpAcceptHeader(req) : req;
    return handleStudioOsMcpHttpRequest(requestToHandle, auth, preAuthContext);
  },
  verifyMcpToken,
  // mcp-handler v2 otherwise builds the OAuth challenge from forwarded headers.
  { required: true, resourceUrl: origin },
);

function withCanonicalRequestOrigin(req: Request, canonicalOrigin: string): Request {
  const currentUrl = new URL(req.url);
  if (currentUrl.origin === canonicalOrigin) return req;
  const normalizedUrl = new URL(`${currentUrl.pathname}${currentUrl.search}`, canonicalOrigin);
  return new Request(normalizedUrl, req);
}

async function handle(req: Request): Promise<Response> {
  const origin = canonicalOriginFromRequest(req);
  const authedHandler = createAuthedHandler(origin);
  return withCors(await authedHandler(withCanonicalRequestOrigin(req, origin)));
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
