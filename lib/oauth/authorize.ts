import { isValidS256Challenge } from "./pkce";
import { matchesRegisteredRedirectUri } from "./redirect-uri";
import { OAUTH_AUTHORIZE_PATH, mcpResourceUrl } from "./paths";
import { OAUTH_SCOPE } from "./tokens";

export type AuthorizeRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  resource?: string;
};

export type AuthorizeCheck =
  | { kind: "show-error"; message: string }
  | { kind: "redirect-error"; redirectUri: string; error: string; description: string; state?: string }
  | { kind: "ok"; request: AuthorizeRequest };

/**
 * Checks an authorization request once the client is known. Problems with the client or the
 * redirect URI are shown on the page: redirecting to an unverified URI would be an open redirect.
 */
export function checkAuthorizeRequest(
  params: URLSearchParams,
  client: { redirectUris: string[] } | null,
  origin: string,
): AuthorizeCheck {
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!clientId || !client) {
    return { kind: "show-error", message: "This app is not registered with Studio OS. Start the connection again from your agent." };
  }
  if (!redirectUri || !matchesRegisteredRedirectUri(client.redirectUris, redirectUri)) {
    return { kind: "show-error", message: "This app asked to return to an address it did not register. Start the connection again from your agent." };
  }

  const state = params.get("state") ?? undefined;
  const fail = (error: string, description: string): AuthorizeCheck => ({
    kind: "redirect-error",
    redirectUri,
    error,
    description,
    state,
  });
  if (params.get("response_type") !== "code") return fail("unsupported_response_type", "response_type must be code");
  const codeChallenge = params.get("code_challenge") ?? "";
  if (params.get("code_challenge_method") !== "S256" || !isValidS256Challenge(codeChallenge)) {
    return fail("invalid_request", "PKCE with code_challenge_method S256 is required");
  }
  const rawScope = params.get("scope");
  if (rawScope !== null && rawScope.trim() !== "") {
    const tokens = rawScope.trim().split(/\s+/);
    if (tokens.some((token) => token !== OAUTH_SCOPE)) {
      return fail("invalid_scope", `Supported scope: ${OAUTH_SCOPE}`);
    }
  }
  const resource = params.get("resource") ?? undefined;
  if (resource !== undefined && resource !== mcpResourceUrl(origin)) {
    return fail("invalid_target", `resource must be ${mcpResourceUrl(origin)}`);
  }
  return { kind: "ok", request: { clientId, redirectUri, codeChallenge, state, resource } };
}

export function buildAuthorizeRedirect(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

/** The consent page's own path and query, encoded so that it survives `safeRedirectPath`. */
export function authorizePathForSignIn(params: URLSearchParams): string {
  return `${OAUTH_AUTHORIZE_PATH}?${new URLSearchParams(params).toString()}`;
}
