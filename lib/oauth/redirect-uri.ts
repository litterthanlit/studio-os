/**
 * Redirect URI rules for public OAuth clients: loopback http (RFC 8252), https, or
 * Cursor's one app address. Other custom schemes, http to other hosts, fragments and
 * userinfo are refused.
 */

export const MAX_REDIRECT_URIS = 10;
export const CURSOR_APP_REDIRECT_URI = "cursor://anysphere.cursor-mcp/oauth/callback";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(uri: string): URL | null {
  if (typeof uri !== "string" || uri.length > 2048 || uri.includes("#")) return null;
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

export function isAllowedRedirectUri(uri: string): boolean {
  if (uri === CURSOR_APP_REDIRECT_URI) return true;
  const url = parse(uri);
  if (!url || url.username || url.password) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  return isLoopback(url);
}

/** Exact match, except that a loopback URI may use any port (RFC 8252 §7.3). */
export function matchesRegisteredRedirectUri(registered: readonly string[], requested: string): boolean {
  if (!isAllowedRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  const want = parse(requested)!;
  if (!isLoopback(want)) return false;
  return registered.some((candidate) => {
    const have = parse(candidate);
    return (
      have !== null &&
      isLoopback(have) &&
      have.hostname === want.hostname &&
      have.pathname === want.pathname &&
      have.search === want.search
    );
  });
}

export function redirectUriHost(uri: string): string {
  return parse(uri)?.host ?? "";
}

/** An address that opens an app: the browser hands it over and stays on the current page. */
export function isAppRedirectUri(uri: string): boolean {
  const protocol = parse(uri)?.protocol;
  return Boolean(protocol) && protocol !== "http:" && protocol !== "https:";
}
