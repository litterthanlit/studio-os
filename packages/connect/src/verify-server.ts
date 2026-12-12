import type { ConnectEnv } from "./types";

const DEFAULT_API_URL = "https://studio-os.io";
const REQUEST_TIMEOUT_MS = 15_000;

export function normalizeApiUrl(value: string | undefined): string {
  const raw = value && value.trim() ? value.trim() : DEFAULT_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("The Studio OS address must be an https address");
  }

  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error("The Studio OS address must be an https address");
  }

  return parsed.origin;
}

export function mcpUrlFor(apiUrl: string): string {
  return `${apiUrl}/api/mcp`;
}

export function looksLikeToken(value: string): boolean {
  return /^sos_live_[A-Za-z0-9_-]{16,}$/.test(value);
}

export type TokenCheckResult =
  | { ok: true; projects: number }
  | { ok: false; reason: "rejected" | "expired" | "unreachable"; detail: string };

export async function checkToken(
  env: ConnectEnv,
  apiUrl: string,
  token: string,
): Promise<TokenCheckResult> {
  try {
    const response = await env.fetch(`${apiUrl}/api/agent/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: "{}",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 200) {
      const data = (await response.json().catch(() => null)) as {
        projects?: unknown;
      } | null;
      const projects = Array.isArray(data?.projects) ? data.projects.length : 0;
      return { ok: true, projects };
    }

    if (response.status === 401) {
      const data = (await response.json().catch(() => null)) as {
        error?: unknown;
      } | null;
      const errorText = typeof data?.error === "string" ? data.error : "";
      if (errorText.toLowerCase().includes("token expired")) {
        return { ok: false, reason: "expired", detail: "Token expired" };
      }
      return { ok: false, reason: "rejected", detail: "HTTP 401" };
    }

    return {
      ok: false,
      reason: "unreachable",
      detail: `HTTP ${response.status}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error";
    return {
      ok: false,
      reason: "unreachable",
      detail: message,
    };
  }
}

type McpResponsePayload = {
  result?: {
    tools?: Array<{ name?: unknown }>;
    serverInfo?: { name?: unknown };
  };
  error?: { message?: unknown };
};

function tryParseMcpJsonObject(raw: string): McpResponsePayload | null {
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as McpResponsePayload;
  } catch {
    return null;
  }
}

function isJsonRpcResponsePayload(payload: McpResponsePayload): boolean {
  return "result" in payload || "error" in payload;
}

function parseSseMcpPayload(raw: string): McpResponsePayload | null {
  const blocks = raw.split(/\r?\n\r?\n/);
  let fallback: McpResponsePayload | null = null;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (!block) continue;
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => (line.startsWith("data: ") ? line.slice(6) : line.slice(5)));
    if (dataLines.length === 0) continue;

    const joined = dataLines.join("\n").trim();
    if (!joined || joined === "[DONE]") continue;

    const parsedBlock = tryParseMcpJsonObject(joined);
    if (parsedBlock) {
      if (isJsonRpcResponsePayload(parsedBlock)) return parsedBlock;
      if (!fallback) fallback = parsedBlock;
      continue;
    }

    // Fallback for non-standard streams that emit separate JSON messages on consecutive data: lines.
    for (let j = dataLines.length - 1; j >= 0; j -= 1) {
      const candidate = dataLines[j]?.trim() ?? "";
      if (!candidate || candidate === "[DONE]") continue;
      const parsedLine = tryParseMcpJsonObject(candidate);
      if (parsedLine) {
        if (isJsonRpcResponsePayload(parsedLine)) return parsedLine;
        if (!fallback) fallback = parsedLine;
      }
    }
  }
  return fallback;
}

export function parseMcpResponseText(
  text: string,
  contentType?: string | null,
): McpResponsePayload | null {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return null;

  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType === "text/event-stream") {
    return parseSseMcpPayload(trimmed) ?? tryParseMcpJsonObject(trimmed);
  }

  const directJson = tryParseMcpJsonObject(trimmed);
  if (directJson) return directJson;

  if (mediaType === "application/json") {
    return null;
  }

  return parseSseMcpPayload(trimmed);
}

export async function listTools(
  env: ConnectEnv,
  mcpUrl: string,
  token: string,
): Promise<string[] | null> {
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2024-11-05",
    Authorization: `Bearer ${token}`,
  };

  try {
    const initRes = await env.fetch(mcpUrl, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "studio-os-connect", version: "0.1.0" },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!initRes.ok) return null;
    const initText = await initRes.text();
    const initPayload = parseMcpResponseText(initText, initRes.headers.get("content-type"));
    if (!initPayload || initPayload.error) return null;

    const sessionId = initRes.headers.get("mcp-session-id");
    const sessionHeaders: Record<string, string> = sessionId
      ? { ...baseHeaders, "mcp-session-id": sessionId }
      : baseHeaders;

    await env
      .fetch(mcpUrl, {
        method: "POST",
        headers: sessionHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      .catch(() => undefined);

    const listRes = await env.fetch(mcpUrl, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!listRes.ok) return null;
    const listText = await listRes.text();
    const listPayload = parseMcpResponseText(listText, listRes.headers.get("content-type"));
    const rawTools = listPayload?.result?.tools;
    if (!Array.isArray(rawTools)) return null;

    return rawTools
      .map((tool) => (typeof tool?.name === "string" ? tool.name : ""))
      .filter((name) => name.length > 0);
  } catch {
    return null;
  }
}

export type ServerVerifyResult =
  | { ok: true; projects: number; tools: string[] }
  | {
      ok: false;
      reason: "rejected" | "expired" | "unreachable" | "mcp-unavailable";
      detail: string;
    };

export async function verifyServer(
  env: ConnectEnv,
  apiUrl: string,
  token: string,
): Promise<ServerVerifyResult> {
  const tokenCheck = await checkToken(env, apiUrl, token);
  if (!tokenCheck.ok) {
    return tokenCheck;
  }
  const tools = await listTools(env, mcpUrlFor(apiUrl), token);
  if (!tools || tools.length === 0) {
    return {
      ok: false,
      reason: "mcp-unavailable",
      detail: "MCP tools/list returned no tools",
    };
  }
  return { ok: true, projects: tokenCheck.projects, tools };
}

export type OAuthDiscoveryResult =
  | { ok: true; cimdSupported: boolean }
  | { ok: false; detail: string };

export async function checkOAuthDiscovery(
  env: ConnectEnv,
  apiUrl: string,
): Promise<OAuthDiscoveryResult> {
  try {
    const resourceRes = await env.fetch(`${apiUrl}/.well-known/oauth-protected-resource`, {
      method: "GET",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!resourceRes.ok) {
      return { ok: false, detail: `OAuth protected resource metadata returned HTTP ${resourceRes.status}` };
    }
    const resourceData = (await resourceRes.json().catch(() => null)) as { resource?: unknown } | null;
    if (resourceData?.resource !== mcpUrlFor(apiUrl)) {
      return { ok: false, detail: "OAuth protected resource metadata does not match /api/mcp" };
    }

    const authRes = await env.fetch(`${apiUrl}/.well-known/oauth-authorization-server`, {
      method: "GET",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!authRes.ok) {
      return { ok: false, detail: `OAuth authorization server metadata returned HTTP ${authRes.status}` };
    }
    const authData = (await authRes.json().catch(() => null)) as {
      authorization_endpoint?: unknown;
      token_endpoint?: unknown;
      client_id_metadata_document_supported?: unknown;
    } | null;
    if (typeof authData?.authorization_endpoint !== "string" || typeof authData?.token_endpoint !== "string") {
      return { ok: false, detail: "OAuth authorization server metadata is incomplete" };
    }
    return { ok: true, cimdSupported: authData.client_id_metadata_document_supported === true };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : "Could not reach OAuth discovery endpoints",
    };
  }
}
