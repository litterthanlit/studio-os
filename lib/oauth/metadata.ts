import {
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  type OAuthMetadata,
  type OAuthProtectedResourceMetadata,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { generateProtectedResourceMetadata } from "mcp-handler";
import { OAUTH_SCOPE } from "./tokens";

export const OAUTH_AUTHORIZE_PATH = "/oauth/authorize";
export const OAUTH_TOKEN_PATH = "/api/oauth/token";
export const OAUTH_REGISTER_PATH = "/api/oauth/register";
export const OAUTH_REVOKE_PATH = "/api/oauth/revoke";
export const MCP_RESOURCE_PATH = "/api/mcp";

export const OAUTH_METADATA_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export function mcpResourceUrl(origin: string): string {
  return `${origin}${MCP_RESOURCE_PATH}`;
}

export function buildProtectedResourceMetadata(origin: string): OAuthProtectedResourceMetadata {
  return OAuthProtectedResourceMetadataSchema.parse(
    generateProtectedResourceMetadata({
      authServerUrls: [origin],
      resourceUrl: mcpResourceUrl(origin),
      additionalMetadata: { scopes_supported: [OAUTH_SCOPE] },
    }),
  );
}

export function buildAuthorizationServerMetadata(origin: string): OAuthMetadata {
  return OAuthMetadataSchema.parse({
    issuer: origin,
    authorization_endpoint: `${origin}${OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${origin}${OAUTH_TOKEN_PATH}`,
    registration_endpoint: `${origin}${OAUTH_REGISTER_PATH}`,
    revocation_endpoint: `${origin}${OAUTH_REVOKE_PATH}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [OAUTH_SCOPE],
  });
}
