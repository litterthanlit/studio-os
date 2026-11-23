import { NextRequest } from "next/server";
import { api } from "@/convex/_generated/api";
import { getConvexClient } from "@/lib/convex/server";
import { oauthJson, oauthOptions, readFormBody } from "@/lib/oauth/http";
import { hashOAuthSecret } from "@/lib/oauth/tokens";

export const runtime = "nodejs";

/** RFC 7009: answers 200 whether or not the token was known. */
export async function POST(req: NextRequest) {
  const token = (await readFormBody(req))?.get("token")?.trim();
  const client = getConvexClient();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (token && client && serviceSecret) {
    try {
      await client.mutation(api.oauth.revokeToken, { tokenHash: await hashOAuthSecret(token), serviceSecret });
    } catch {
      // Revocation is best effort from the client's point of view.
    }
  }
  return oauthJson({}, 200);
}

export const OPTIONS = oauthOptions;
