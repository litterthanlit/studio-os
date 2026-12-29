import { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { checkAuthorizeRequest } from "@/lib/oauth/authorize";
import { clientIp, oauthError, oauthJson, oauthRateLimit, readFormBody } from "@/lib/oauth/http";
import { mcpResourceUrl } from "@/lib/oauth/paths";
import { OAUTH_SCOPE } from "@/lib/oauth/tokens";

export async function POST(req: NextRequest) {
  if (process.env.STUDIO_CLOUD_ENABLED !== "1") return oauthError(404, "unsupported_grant_type");
  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!client || !serviceSecret) return oauthError(503, "temporarily_unavailable");
  const form = await readFormBody(req);
  if (!form) return oauthError(400, "invalid_request");
  const origin = canonicalOriginFromRequest(req);
  const resource = mcpResourceUrl(origin);
  const device = form.get("device");
  const limit = await oauthRateLimit(device ? "oauth-poll" : "oauth-pair", "ip:" + clientIp(req), device ? 1200 : 30);
  if (limit) return limit;
  try {
    if (device) {
      if (!/^[a-f0-9]{64}$/.test(device)) return oauthError(400, "invalid_request");
      const result = await client.mutation(api.oauth.collectPair, { device, resource, serviceSecret });
      if (!result) return oauthError(400, "expired_token");
      return result.pending ? oauthJson({ pending: true }, 202) : oauthJson({ code: result.code });
    }
    const clientId = form.get("client_id") ?? "";
    if (!/^soc_[a-f0-9]{32}$/.test(clientId) || form.get("scope") !== OAUTH_SCOPE ||
        form.get("resource") !== resource) return oauthError(400, "invalid_request");
    const registration = await client.query(api.oauth.getClient, { clientId });
    const check = checkAuthorizeRequest(form, registration, origin);
    if (check.kind !== "ok") return oauthError(400, "invalid_request");
    const { redirectUri, codeChallenge } = check.request;
    const result = await client.mutation(api.oauth.startPair, {
      clientId, redirectUri, codeChallenge, resource, serviceSecret,
    });
    return oauthJson(result, 201);
  } catch {
    return oauthError(400, "invalid_request");
  }
}
