import { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { clientIp, oauthError, oauthJson, oauthOptions, oauthRateLimit, readFormBody } from "@/lib/oauth/http";
import { mcpResourceUrl } from "@/lib/oauth/paths";
import { OAUTH_SCOPE } from "@/lib/oauth/tokens";

export const runtime = "nodejs";

type Issued = { accessToken: string; refreshToken: string; expiresIn: number } | null;

export async function POST(req: NextRequest) {
  const form = await readFormBody(req);
  if (!form) return oauthError(400, "invalid_request", "Body must be application/x-www-form-urlencoded, at most 16 KB");

  const grantType = form.get("grant_type");
  const clientId = form.get("client_id")?.trim();
  if (!clientId) return oauthError(400, "invalid_request", "client_id is required");
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return oauthError(400, "unsupported_grant_type");
  }

  const rawScope = form.get("scope");
  if (rawScope !== null && rawScope.trim() !== "") {
    const scopes = rawScope.trim().split(/\s+/);
    if (scopes.some((s) => s !== OAUTH_SCOPE)) {
      return oauthError(400, "invalid_scope", `Supported scope: ${OAUTH_SCOPE}`);
    }
  }

  // client_id is public, so the per-client budget is also keyed by IP: a stranger cannot spend a real client's refreshes.
  const ip = clientIp(req);
  const limited =
    (await oauthRateLimit("oauth-token-ip", `ip:${ip}`, 600)) ??
    (await oauthRateLimit("oauth-token", `ip:${ip}|client:${clientId}`, 120));
  if (limited) return limited;

  const expectedResource = mcpResourceUrl(canonicalOriginFromRequest(req));
  const resource = form.get("resource") ?? undefined;
  if (resource !== undefined && resource !== expectedResource) {
    return oauthError(400, "invalid_target", `resource must be ${expectedResource}`);
  }

  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!client || !serviceSecret) return oauthError(503, "temporarily_unavailable", "Convex is not configured");

  let issued: Issued;
  try {
    if (grantType === "authorization_code") {
      const code = form.get("code");
      const redirectUri = form.get("redirect_uri");
      const codeVerifier = form.get("code_verifier");
      if (!code || !redirectUri || !codeVerifier) {
        return oauthError(400, "invalid_request", "code, redirect_uri and code_verifier are required");
      }
      issued = await client.mutation(api.oauth.exchangeCode, {
        code,
        clientId,
        redirectUri,
        codeVerifier,
        resource,
        expectedResource,
        serviceSecret,
      });
    } else {
      const refreshToken = form.get("refresh_token");
      if (!refreshToken) return oauthError(400, "invalid_request", "refresh_token is required");
      issued = await client.mutation(api.oauth.refresh, {
        refreshToken,
        clientId,
        resource,
        expectedResource,
        serviceSecret,
      });
    }
  } catch {
    return oauthError(500, "server_error");
  }

  if (!issued) return oauthError(400, "invalid_grant");
  return oauthJson(
    {
      access_token: issued.accessToken,
      token_type: "Bearer",
      expires_in: issued.expiresIn,
      refresh_token: issued.refreshToken,
      scope: OAUTH_SCOPE,
    },
    200,
    { Pragma: "no-cache" },
  );
}

export const OPTIONS = oauthOptions;
