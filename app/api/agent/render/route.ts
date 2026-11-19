import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { prepareAgentImage } from "@/lib/agent/agent-image";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { getArtboardTree } from "@/lib/agent/canvas-agent-ops";
import { buildCanvasUrl } from "@/lib/agent/canvas-url";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { resolveProjectSlug } from "@/lib/agent/project-slug";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import { tryRenderDesignTree } from "@/lib/render/render";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export const maxDuration = 60;

/**
 * POST /api/agent/render
 * Renders an artboard (or one node inside it) to a JPEG image and returns a canvas deep link.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    artboardId: string;
    nodeId?: string;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-render",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, artboardId, nodeId } = guarded.body;
  if (!projectId || !artboardId) {
    return NextResponse.json({ error: "projectId and artboardId are required" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);
    const tree = getArtboardTree(canvasState, artboardId);
    if (!tree) {
      return NextResponse.json(
        { error: "Artboard not found or not a DesignNode tree" },
        { status: 404 },
      );
    }

    const artboard = canvasState.items.find(
      (item): item is ArtboardItem => item.kind === "artboard" && item.id === artboardId,
    );
    const width = artboard?.breakpoint === "mobile" ? 375 : 1440;

    const rendered = await tryRenderDesignTree(tree, { width });
    if (!rendered) {
      return NextResponse.json(
        { error: "Rendering is unavailable on this deployment" },
        { status: 503 },
      );
    }

    const node = nodeId ? rendered.nodes[nodeId] : null;
    if (nodeId && !node) {
      return NextResponse.json(
        { error: "Node not found in the rendered artboard" },
        { status: 404 },
      );
    }

    const [image, slug] = await Promise.all([
      prepareAgentImage(rendered.png, node ? node.box : null),
      resolveProjectSlug(convexAuth, auth.projectId!),
    ]);

    const canvasUrl = slug
      ? buildCanvasUrl({
          origin: originFromRequest(req),
          projectSlug: slug,
          itemId: artboardId,
          nodeId,
        })
      : null;

    return NextResponse.json({
      projectId,
      artboardId,
      nodeId: nodeId ?? null,
      revision: doc?.revision ?? null,
      image,
      document: rendered.document,
      fonts: rendered.fonts,
      canvasUrl,
    });
  } catch {
    return NextResponse.json({ error: "Render failed" }, { status: 502 });
  }
}
