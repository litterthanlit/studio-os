import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { InProcessPreAuthContext } from "@/lib/agent/agent-api-auth";
import {
  mcpToolProfileFromRequest,
  originFromRequest,
  registerStudioOsMcpTools,
  STUDIO_OS_MCP_INSTRUCTIONS,
  studioOsMcpContextFromAuth,
} from "@/lib/agent/mcp-tool-registry";
import { createInProcessMcpDispatch } from "@/lib/agent/mcp-inprocess-dispatch";

/**
 * Hosted Streamable HTTP for Cursor / Claude Code / Codex / Gemini CLI / Antigravity.
 *
 * mcp-handler's createMcpHandler (1.0.x) builds a fake IncomingMessage without
 * rawHeaders and reuses one stateless transport. SDK 1.29 then 406s (empty Accept)
 * and 500s on the next request ("Stateless transport cannot be reused").
 *
 * Use the Web Standard transport with a fresh server per request instead.
 * Keep withMcpAuth from mcp-handler for Bearer verification.
 */
export function normalizeMcpAcceptHeader(req: Request): Request {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("application/json") && accept.includes("text/event-stream")) {
    return req;
  }
  const headers = new Headers(req.headers);
  headers.set("accept", "application/json, text/event-stream");
  return new Request(req, { headers });
}

export function createStudioOsMcpServer(
  req: Request,
  preAuthContext?: InProcessPreAuthContext,
): McpServer {
  const server = new McpServer(
    {
      name: "studio-os",
      version: "0.4.0",
    },
    {
      instructions: STUDIO_OS_MCP_INSTRUCTIONS,
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true },
      },
    },
  );
  const fallbackOrigin = originFromRequest(req);
  const profile = mcpToolProfileFromRequest(req);
  const dispatch = createInProcessMcpDispatch(fallbackOrigin, req, preAuthContext);
  registerStudioOsMcpTools(
    server,
    (extra) => studioOsMcpContextFromAuth(extra, fallbackOrigin, dispatch),
    { resourceOrigin: fallbackOrigin, profile },
  );
  return server;
}

export async function handleStudioOsMcpHttpRequest(
  req: Request,
  authInfo?: AuthInfo,
  preAuthContext?: InProcessPreAuthContext,
): Promise<Response> {
  const normalizedReq = req.method === "POST" ? normalizeMcpAcceptHeader(req) : req;
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createStudioOsMcpServer(normalizedReq, preAuthContext);
  await server.connect(transport);
  try {
    return await transport.handleRequest(normalizedReq, { authInfo });
  } finally {
    await server.close().catch(() => undefined);
  }
}
