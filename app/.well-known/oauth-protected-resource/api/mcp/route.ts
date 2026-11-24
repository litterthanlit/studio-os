import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { OAUTH_METADATA_HEADERS, buildProtectedResourceMetadata } from "@/lib/oauth/metadata";

export function GET(req: Request) {
  return new Response(
    JSON.stringify(buildProtectedResourceMetadata(canonicalOriginFromRequest(req))),
    { headers: OAUTH_METADATA_HEADERS },
  );
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
