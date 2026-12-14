import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { hashAgentAccessToken, isAgentOAuthAccessToken, isAgentPersonalAccessToken } from "@/lib/agent/agent-token";
import { fetchAction } from "convex/nextjs";
import { getPublicConvexUrl } from "@/lib/convex/is-configured";
import { validateCapture } from "@/lib/verify/approval";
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
import { approvedTargetRequest, originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

/**
 * POST /api/agent/screen-design
 * Export a mutable artboard or retrieve one explicitly shared frozen target.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    artboardId?: string;
    approvalId?: string;
    approvalHash?: string;
    format?: "designnode" | "html" | "tsx";
    nodeIds?: boolean;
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

  const { projectId, artboardId, format = "designnode", nodeIds, approvalId, approvalHash } = guarded.body;
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  if (approvalId !== undefined || approvalHash !== undefined) {
    const headers = { "Cache-Control": "private, no-store" };
    const request = approvedTargetRequest.safeParse(guarded.body);
    if (!request.success) {
      return NextResponse.json({ error: "Provide only projectId, approvalId and approvalHash." }, { status: 400, headers });
    }
    const denied = () => NextResponse.json(
      { error: "Approved target unavailable. Check the current approval and access for this connection." },
      { status: 403, headers },
    );
    // Only the verified connection can use a grant. A JWT, project owner or generic
    // service secret cannot stand in for the token that received permission.
    const token = auth.bearerToken;
    if (!token || !auth.actingUserId || !auth.serviceSecret ||
        !(isAgentPersonalAccessToken(token) || isAgentOAuthAccessToken(token))) return denied();
    const url = getPublicConvexUrl();
    if (!url) return NextResponse.json({ error: "Target storage unavailable" }, { status: 503, headers });
    try {
      // Convex’s Next.js server client uses cache: "no-store" for every action.
      const target = await fetchAction(api.approvals.readTarget, {
        projectId: auth.projectId!,
        approvalId: request.data.approvalId as Id<"approvals">,
        approvalHash: request.data.approvalHash,
        serviceSecret: auth.serviceSecret,
        actingUserId: auth.actingUserId as Id<"users">,
        tokenHash: await hashAgentAccessToken(token),
      }, { url });
      if (!target) return denied();
      await validateCapture(target.png, target.metadata);
      return NextResponse.json({
        ...request.data, metadata: target.metadata, imageBase64: Buffer.from(target.png).toString("base64"),
      }, { headers });
    } catch {
      return denied();
    }
  }

  if (typeof artboardId !== "string" || !artboardId.trim()) {
    return NextResponse.json({ error: "artboardId is required for a canvas export" }, { status: 400 });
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
        summary: buildCanvasSummary(canvasState),
      });
    }

    if (format === "tsx") {
      const resolvedTree = resolveTree(tree, canvasState.components ?? []);
      const artboard = canvasState.items.find(
        (item) => item.kind === "artboard" && item.id === artboardId,
      );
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
        summary: buildCanvasSummary(canvasState),
      });
    }

    return NextResponse.json({
      projectId,
      artboardId,
      revision,
      format,
      pageTree: tree,
      canvasUrl,
      summary: buildCanvasSummary(canvasState),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load screen design";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
