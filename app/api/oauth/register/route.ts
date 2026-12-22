import { NextRequest } from "next/server";
import {
  OAuthClientInformationFullSchema,
  OAuthClientMetadataSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";
import { clientIp, oauthError, oauthJson, oauthOptions, oauthRateLimit, readCappedBody } from "@/lib/oauth/http";
import { ANTIGRAVITY_OAUTH_REDIRECT_URI } from "@/lib/oauth/known-clients";
import { CURSOR_APP_REDIRECT_URI, MAX_REDIRECT_URIS, isAllowedRedirectUri } from "@/lib/oauth/redirect-uri";
import { OAUTH_SCOPE } from "@/lib/oauth/tokens";

export const runtime = "nodejs";

const SUPPORTED_GRANT_TYPES = new Set(["authorization_code", "refresh_token"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_CLIENT_NAME_LENGTH = 80;

function normalizeClientName(raw: string | undefined): {
  preSlice: string;
  sanitized: string | undefined;
} {
  const preSlice = (raw ?? "")
    .replace(/[\p{Cf}\u00AD]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const sliced = preSlice.slice(0, MAX_CLIENT_NAME_LENGTH).trim();
  return {
    preSlice,
    sanitized: sliced || undefined,
  };
}

function isLoopbackUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

// Only called after isAllowedRedirectUri has rejected fragments and credentials.
// Treat operator entries as complete URIs, never host suffixes or regexes.
function isConfiguredCallback(uri: string, callbacks: string | undefined): boolean {
  return uri.startsWith("https://") && !uri.includes("*") && !!callbacks?.split(/\s+/).includes(uri);
}

// The callbacks each host sends. Whole addresses only, so a lookalike host or path never matches.
// DCR identifies public clients: accepting a callback verifies no app and never skips consent.
const CLAUDE_CALLBACKS = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
]);
const CHATGPT_CALLBACKS = new Set([
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://platform.openai.com/apps-manage/oauth",
]);
const CHATGPT_CONNECTOR_CALLBACK = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/;
const CURSOR_CALLBACKS = new Set([CURSOR_APP_REDIRECT_URI, "https://www.cursor.com/agents/mcp/oauth/callback"]);

/** A name that claims a brand may return only to this computer or to that brand's own callbacks. */
const BRANDS: Array<{ claims: (name: string) => boolean; accepts: (uri: string) => boolean }> = [
  {
    claims: (name) => /\bantigravity\b/i.test(name),
    accepts: (uri) => uri === ANTIGRAVITY_OAUTH_REDIRECT_URI,
  },
  {
    claims: (name) => /\bclaude(\s+code)?\b/i.test(name),
    accepts: (uri) => CLAUDE_CALLBACKS.has(uri),
  },
  {
    claims: (name) => /\bcursor\b/i.test(name),
    accepts: (uri) => CURSOR_CALLBACKS.has(uri) || isConfiguredCallback(uri, process.env.STUDIO_OS_OAUTH_CURSOR_REDIRECT_URIS),
  },
  {
    claims: (name) => /\bgemini\s+cli\b/i.test(name),
    accepts: (uri) => isConfiguredCallback(uri, process.env.STUDIO_OS_OAUTH_GEMINI_CLI_REDIRECT_URIS),
  },
  {
    claims: (name) => /\bcodex\b/i.test(name),
    accepts: (uri) => isConfiguredCallback(uri, process.env.STUDIO_OS_OAUTH_CODEX_REDIRECT_URIS),
  },
  {
    claims: (name) => /\bchat\s*gpt\b/i.test(name) || (/\bopen\s*ai\b/i.test(name) && !/\bcodex\b/i.test(name)),
    accepts: (uri) =>
      CHATGPT_CALLBACKS.has(uri) ||
      CHATGPT_CONNECTOR_CALLBACK.test(uri) ||
      isConfiguredCallback(uri, process.env.STUDIO_OS_OAUTH_CHATGPT_REDIRECT_URIS),
  },
];

function isSpoofedClientBrand(clientName: string | undefined, redirectUris: readonly string[]): boolean {
  const normalized = (clientName ?? "")
    .normalize("NFKC")
    .replace(/[\p{Cf}\u00AD]+/gu, "")
    .trim()
    .replace(/\s+/g, " ");
  if (!normalized) return false;

  return BRANDS.some(
    (brand) => brand.claims(normalized) && !redirectUris.every((uri) => isLoopbackUri(uri) || brand.accepts(uri)),
  );
}

export async function POST(req: NextRequest) {
  const limited = await oauthRateLimit("oauth-register", `ip:${clientIp(req)}`, 30);
  if (limited) return limited;

  const raw = await readCappedBody(req);
  if (raw === null) return oauthError(400, "invalid_client_metadata", "Body too large");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return oauthError(400, "invalid_client_metadata", "Body must be JSON");
  }
  const parsed = OAuthClientMetadataSchema.safeParse(json);
  if (!parsed.success) return oauthError(400, "invalid_client_metadata", "Client metadata is not valid");
  const metadata = parsed.data;

  if (metadata.token_endpoint_auth_method && metadata.token_endpoint_auth_method !== "none") {
    return oauthError(400, "invalid_client_metadata", "Only public clients are supported (token_endpoint_auth_method none)");
  }
  if (metadata.grant_types?.some((grant) => !SUPPORTED_GRANT_TYPES.has(grant))) {
    return oauthError(400, "invalid_client_metadata", "Supported grant types: authorization_code, refresh_token");
  }
  if (metadata.response_types?.some((type) => type !== "code")) {
    return oauthError(400, "invalid_client_metadata", "Supported response type: code");
  }
  if (new Set(metadata.redirect_uris).size > MAX_REDIRECT_URIS) {
    return oauthError(400, "invalid_redirect_uri", `At most ${MAX_REDIRECT_URIS} redirect URIs`);
  }
  if (metadata.redirect_uris.length === 0 || !metadata.redirect_uris.every(isAllowedRedirectUri)) {
    return oauthError(400, "invalid_redirect_uri", "Redirect URIs must be https, http on localhost, 127.0.0.1 or [::1], or Cursor's app address");
  }
  const { preSlice: preSliceClientName, sanitized: sanitizedClientName } = normalizeClientName(
    metadata.client_name,
  );
  if (
    isSpoofedClientBrand(preSliceClientName, metadata.redirect_uris) ||
    isSpoofedClientBrand(sanitizedClientName, metadata.redirect_uris)
  ) {
    return oauthError(
      400,
      "invalid_client_metadata",
      "client_name cannot claim a verified agent brand for an unverified redirect domain",
    );
  }

  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!client || !serviceSecret) return oauthError(503, "temporarily_unavailable", "Convex is not configured");

  let registered: { clientId: string; clientName: string; redirectUris: string[]; createdAt: number };
  try {
    registered = await client.mutation(api.oauth.registerClient, {
      clientName: sanitizedClientName,
      redirectUris: metadata.redirect_uris,
      serviceSecret,
    });
  } catch {
    return oauthError(500, "server_error", "Could not register the client");
  }

  return oauthJson(
    OAuthClientInformationFullSchema.parse({
      client_id: registered.clientId,
      client_id_issued_at: Math.floor(registered.createdAt / 1000),
      client_name: registered.clientName,
      redirect_uris: registered.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: OAUTH_SCOPE,
    }),
    201,
  );
}

export const OPTIONS = oauthOptions;
