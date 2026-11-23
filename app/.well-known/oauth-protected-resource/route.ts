import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { OAUTH_METADATA_HEADERS, buildProtectedResourceMetadata } from "@/lib/oauth/metadata";

export function GET(req: Request) {
  return new Response(JSON.stringify(buildProtectedResourceMetadata(originFromRequest(req))), {
    headers: OAUTH_METADATA_HEADERS,
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
