import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  buildCanvasSummary,
  getArtboardTree,
} from "@/lib/agent/canvas-agent-ops";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { designNodeToHTML } from "@/lib/canvas/design-node-to-html";
import { designNodeToTSX } from "@/lib/canvas/design-node-to-tsx";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

/**
 * POST /api/agent/screen-design
 * Returns a screen's DesignNode tree or rendered HTML.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    artboardId: string;
    format?: "designnode" | "html" | "tsx";
    nodeIds?: boolean;
    includeSummary?: boolean;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-screen-design",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    artboardId,
    format = "designnode",
    nodeIds,
    includeSummary,
  } = guarded.body;
  if (!projectId || !artboardId) {
    return NextResponse.json({ error: "projectId and artboardId are required" }, { status: 400 });
  }
  if (includeSummary !== undefined && typeof includeSummary !== "boolean") {
    return NextResponse.json({ error: "includeSummary must be a boolean" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const [doc, projectSlug] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      resolveProjectSlug(convexAuth, auth.projectId!),
    ]);
    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);
    const tree = getArtboardTree(canvasState, artboardId);
    if (!tree) {
      return NextResponse.json({ error: "Artboard not found or not a DesignNode tree" }, { status: 404 });
    }

    const revision = doc?.revision ?? null;
    await rememberRevision(convexAuth, auth.projectId!, revision, doc);
    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
      itemId: artboardId,
    });
    const artboard = canvasState.items.find(
      (item) => item.kind === "artboard" && item.id === artboardId,
    );
    const artboardSummary =
      artboard && artboard.kind === "artboard"
        ? {
            id: artboard.id,
            name: artboard.name,
            breakpoint: artboard.breakpoint,
            width: artboard.width,
            height: artboard.height,
            sectionNames: (tree.children ?? []).map((child) => child.name || child.id),
          }
        : undefined;
    const extraSummary = includeSummary === true ? { summary: buildCanvasSummary(canvasState) } : {};

    if (format === "html") {
      const resolvedTree = resolveTree(tree, canvasState.components ?? []);
      const html = designNodeToHTML(resolvedTree, {
        ...(nodeIds ? { nodeIdAttributes: true } : {}),
        variableStore: canvasState.variables ?? null,
      });
      return NextResponse.json({
        projectId,
        artboardId,
        revision,
        format,
        html,
        canvasUrl,
        ...(artboardSummary ? { artboard: artboardSummary } : {}),
        ...extraSummary,
      });
    }

    if (format === "tsx") {
      const resolvedTree = resolveTree(tree, canvasState.components ?? []);
      const componentName =
        artboard && artboard.kind === "artboard"
          ? artboard.name.replace(/[^a-zA-Z0-9]+/g, "") || "StudioExport"
          : "StudioExport";
      const safeName = /^[A-Z]/.test(componentName)
        ? componentName
        : `Studio${componentName}`;
      const tsx = designNodeToTSX(resolvedTree, {
        componentName: safeName,
        ...(nodeIds ? { nodeIdAttributes: true } : {}),
        variableStore: canvasState.variables ?? null,
      });
      return NextResponse.json({
        projectId,
        artboardId,
        revision,
        format,
        tsx,
        componentName: safeName,
        canvasUrl,
        ...(artboardSummary ? { artboard: artboardSummary } : {}),
        ...extraSummary,
      });
    }

    return NextResponse.json({
      projectId,
      artboardId,
      revision,
      format,
      pageTree: tree,
      canvasUrl,
      ...(artboardSummary ? { artboard: artboardSummary } : {}),
      ...extraSummary,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load screen design";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
