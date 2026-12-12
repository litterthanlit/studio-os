/**
 * Pre-allowlisted public OAuth clients identified by Client ID Metadata Document (CIMD) URL.
 *
 * Pre-allowlisting avoids outbound server-side fetches (zero SSRF surface) while letting
 * supported clients authenticate without Dynamic Client Registration or manual credentials.
 */

export type KnownOAuthClient = {
  clientId: string;
  clientName: string;
  redirectUris: string[];
};

export const ANTIGRAVITY_CIMD_CLIENT_ID = "https://antigravity.google/oauth/client-metadata.json";
export const ANTIGRAVITY_OAUTH_REDIRECT_URI = "https://antigravity.google/oauth-callback";

const KNOWN_OAUTH_CLIENTS: ReadonlyMap<string, KnownOAuthClient> = new Map([
  [
    ANTIGRAVITY_CIMD_CLIENT_ID,
    {
      clientId: ANTIGRAVITY_CIMD_CLIENT_ID,
      clientName: "Google Antigravity",
      redirectUris: [ANTIGRAVITY_OAUTH_REDIRECT_URI],
    },
  ],
]);

export function getKnownOAuthClient(clientId: string): KnownOAuthClient | null {
  if (!clientId) return null;
  return KNOWN_OAUTH_CLIENTS.get(clientId) ?? null;
}
