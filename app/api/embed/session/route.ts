import { NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  authorizeAgentBearerToken,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
  getInProcessPreAuthContext,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { getConvexErrorCode, isConvexErrorCode } from "@/lib/convex/convex-error";
import { getConvexClient } from "@/lib/convex/server";
import {
  buildEmbedCanvasUrl,
  generateEmbedTicket,
  hashEmbedTicket,
  isValidEmbedHostKind,
  isValidCanvasId,
} from "@/lib/embed/embed-ticket";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";

/**
 * POST /api/embed/session
 *
 * Issues a short-lived, single-use embed auth ticket (`sos_et_...`) and a clean
 * `/embed/canvas` URL (with zero ticket material in the URL) for IDE / MCP App hosts.
 */
export async function POST(req: NextRequest) {
  const inProcessPreAuth = getInProcessPreAuthContext(req);
  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
  const preAuth =
    inProcessPreAuth?.auth ??
    (bearerToken
      ? await authorizeAgentBearerToken(bearerToken)
      : await authorizeAgentRequest(req));
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const actingUserId = preAuth.actingUserId ?? preAuth.userId;
  if (!preAuth.devBypass && !actingUserId) {
    return NextResponse.json(
      { error: "Sign in required (user Bearer token)" },
      { status: 401 },
    );
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    hostKind?: string;
    itemId?: string;
    nodeId?: string;
    directionId?: string;
    decisionId?: string;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "embed-session",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, hostKind, itemId, nodeId, directionId, decisionId } = guarded.body;
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  if (decisionId !== undefined && !isValidCanvasId(decisionId)) {
    return NextResponse.json({ error: "Invalid decisionId" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  if (!isValidEmbedHostKind(hostKind)) {
    return NextResponse.json(
      { error: "hostKind must be one of: vscode, cursor, antigravity, mcp-app" },
      { status: 400 },
    );
  }

  const origin = canonicalOriginFromRequest(req);
  const userId = auth.actingUserId ?? auth.userId;
  if (auth.devBypass && !userId) {
    const embedUrl = buildEmbedCanvasUrl(origin, {
      projectId,
      hostKind,
      itemId,
      nodeId,
      directionId,
      decisionId,
    });
    return NextResponse.json(
      {
        ticket: null,
        expiresAt: null,
        projectId,
        ...(decisionId ? { decisionId } : {}),
        embedUrl,
        devBypass: true,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const serviceSecret = auth.serviceSecret ?? process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  const client = getConvexClient();
  if (!client || !serviceSecret || !userId) {
    return NextResponse.json({ error: "Convex is not configured" }, { status: 503 });
  }

  try {
    const ticket = generateEmbedTicket();
    const ticketHash = await hashEmbedTicket(ticket);
    const { expiresAt, projectSlug } = await client.mutation(api.embedSessions.mintTicket, {
      serviceSecret,
      userId: userId as Id<"users">,
      projectId: auth.projectId!,
      ...(decisionId ? { decisionId } : {}),
      ticketHash,
      hostKind,
    });

    // The canvas editor resolves `?project=` via `api.projects.getBySlug`.
    // Keep the Convex projectId for ticket authorization, and put the canonical slug in
    // the embed URL for all host kinds (IDE + MCP App) so `/embed/canvas` loads the
    // authorized project instead of an empty slug lookup.
    const embedUrlProject = projectSlug ?? auth.projectId!;
    const embedUrl = buildEmbedCanvasUrl(origin, {
      projectId: embedUrlProject,
      hostKind,
      itemId,
      nodeId,
      directionId,
      decisionId,
    });

    return NextResponse.json(
      {
        ticket,
        expiresAt,
        projectId: auth.projectId!,
        ...(projectSlug ? { projectSlug } : {}),
        ...(decisionId ? { decisionId } : {}),
        embedUrl,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (isConvexErrorCode(error, "PROJECT_NOT_FOUND", "PROJECT_FORBIDDEN", "USER_NOT_ACTIVE", "DECISION_NOT_FOUND")) {
      return NextResponse.json({ error: "Project not found or access denied" }, { status: 403 });
    }
    const message =
      getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to mint embed session");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
