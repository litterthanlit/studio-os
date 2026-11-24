import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import { OAUTH_METADATA_HEADERS, buildAuthorizationServerMetadata } from "@/lib/oauth/metadata";

export function GET(req: Request) {
  return new Response(
    JSON.stringify(buildAuthorizationServerMetadata(canonicalOriginFromRequest(req))),
    { headers: OAUTH_METADATA_HEADERS },
  );
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
