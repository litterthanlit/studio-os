import type { ConnectEnv } from "./types";

const DEFAULT_API_URL = "https://studio-os.io";
const REQUEST_TIMEOUT_MS = 15000;
const MCP_PROTOCOL_VERSION = "2024-11-05";

export function normalizeApiUrl(value: string | undefined): string {
  const raw = value === undefined ? DEFAULT_API_URL : value.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("The Studio OS address must be an https address");
  }

  const isHttps = parsed.protocol === "https:";
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");

  if (!isHttps && !isLocalHttp) {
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

export type CheckTokenResult =
  | { ok: true; projects: number }
  | { ok: false; reason: "rejected" | "expired" | "unreachable"; detail: string };

export async function checkToken(
  env: ConnectEnv,
  apiUrl: string,
  token: string,
): Promise<CheckTokenResult> {
  let response: Response;
  try {
    response = await env.fetch(`${apiUrl}/api/agent/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Network error";
    return {
      ok: false,
      reason: "unreachable",
      detail: message.replace(token, "[redacted]"),
    };
  }

  if (response.status === 200) {
    try {
      const data = (await response.json()) as { projects?: unknown };
      const count = Array.isArray(data?.projects) ? data.projects.length : 0;
      return { ok: true, projects: count };
    } catch {
      return { ok: true, projects: 0 };
    }
  }

  if (response.status === 401) {
    let errorText = "";
    try {
      const data = (await response.json()) as { error?: unknown };
      if (typeof data?.error === "string") {
        errorText = data.error;
      }
    } catch {
      errorText = "";
    }
    if (errorText.startsWith("Token expired")) {
      return { ok: false, reason: "expired", detail: "Token expired" };
    }
    return { ok: false, reason: "rejected", detail: "Unauthorized" };
  }

  return {
    ok: false,
    reason: "unreachable",
    detail: `HTTP ${response.status}`,
  };
}

type McpRpcPayload = {
  result?: {
    tools?: Array<{ name?: unknown }>;
    serverInfo?: { name?: unknown };
  };
  error?: { message?: unknown };
};

function parseMcpJson(text: string): McpRpcPayload | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  let jsonLine: string | undefined;
  if (trimmed.includes("data:")) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);
    jsonLine = dataLines.length > 0 ? dataLines[dataLines.length - 1] : undefined;
  } else {
    jsonLine = trimmed;
  }
  if (!jsonLine) {
    return null;
  }
  try {
    return JSON.parse(jsonLine) as McpRpcPayload;
  } catch {
    return null;
  }
}

export async function listTools(
  env: ConnectEnv,
  mcpUrl: string,
  token: string,
): Promise<string[] | null> {
  try {
    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      Authorization: `Bearer ${token}`,
    };

    const initResponse = await env.fetch(mcpUrl, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "studio-os-connect", version: "0.1.0" },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!initResponse.ok) {
      return null;
    }

    const initText = await initResponse.text();
    const initPayload = parseMcpJson(initText);
    if (!initPayload?.result) {
      return null;
    }

    const sessionId = initResponse.headers.get("mcp-session-id");
    const sessionHeaders: Record<string, string> = sessionId
      ? { ...baseHeaders, "mcp-session-id": sessionId }
      : baseHeaders;

    const notifResponse = await env.fetch(mcpUrl, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!notifResponse.ok) {
      return null;
    }

    const listResponse = await env.fetch(mcpUrl, {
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

    if (!listResponse.ok) {
      return null;
    }

    const listText = await listResponse.text();
    const listPayload = parseMcpJson(listText);
    const tools = listPayload?.result?.tools;
    if (!Array.isArray(tools)) {
      return null;
    }

    const names: string[] = [];
    for (const tool of tools) {
      if (tool && typeof tool.name === "string") {
        names.push(tool.name);
      }
    }
    return names;
  } catch {
    return null;
  }
}
