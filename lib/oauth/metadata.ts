import {
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  type OAuthMetadata,
  type OAuthProtectedResourceMetadata,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { generateProtectedResourceMetadata } from "mcp-handler";
import { OAUTH_SCOPE } from "./tokens";
import {
  OAUTH_AUTHORIZE_PATH,
  OAUTH_REGISTER_PATH,
  OAUTH_REVOKE_PATH,
  OAUTH_TOKEN_PATH,
  mcpResourceUrl,
} from "./paths";

export const OAUTH_METADATA_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=300",
  Vary: "Host, X-Forwarded-Host, X-Forwarded-Proto",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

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
    client_id_metadata_document_supported: false,
  });
}
