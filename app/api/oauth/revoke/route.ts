import { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";
import { clientIp, oauthError, oauthJson, oauthOptions, oauthRateLimit, readFormBody } from "@/lib/oauth/http";
import { hashOAuthSecret } from "@/lib/oauth/tokens";

export const runtime = "nodejs";

/**
 * RFC 7009: 200 once the token is revoked, or when it was unknown or already revoked. 400 for a missing
 * token or unreadable body; 503 when the revocation could not be recorded, so the client retries.
 */
export async function POST(req: NextRequest) {
  const limited = await oauthRateLimit("oauth-revoke", `ip:${clientIp(req)}`, 120);
  if (limited) return limited;
  const form = await readFormBody(req);
  if (!form) return oauthError(400, "invalid_request", "Body must be application/x-www-form-urlencoded, at most 16 KB");
  const rawClientId = form.get("client_id");
  if (rawClientId !== null) {
    const clientId = rawClientId.trim();
    if (!clientId || clientId.length > 512 || /[\u0000-\u001F\u007F\s]/.test(clientId)) {
      return oauthError(400, "invalid_request", "client_id must be a valid non-empty string");
    }
  }
  const token = form.get("token")?.trim();
  if (!token) return oauthError(400, "invalid_request", "token is required");
  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!client || !serviceSecret) return oauthError(503, "temporarily_unavailable", "Revocation is unavailable. Try again.");
  try {
    await client.mutation(api.oauth.revokeToken, { tokenHash: await hashOAuthSecret(token), serviceSecret });
  } catch {
    return oauthError(503, "temporarily_unavailable", "Revocation is unavailable. Try again.");
  }
  return oauthJson({}, 200);
}

export const OPTIONS = oauthOptions;
