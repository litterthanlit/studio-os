import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { OAUTH_METADATA_HEADERS, buildAuthorizationServerMetadata } from "@/lib/oauth/metadata";

export function GET(req: Request) {
  return new Response(JSON.stringify(buildAuthorizationServerMetadata(originFromRequest(req))), {
    headers: OAUTH_METADATA_HEADERS,
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
