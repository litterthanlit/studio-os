import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import {
  MAX_MCP_REFERENCES,
  MAX_REF_MAX_WIDTH,
  MIN_REF_MAX_WIDTH,
  prepareAgentReferences,
} from "@/lib/agent/agent-references";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/agent/references
 * Body: { projectId, referenceIds?, includeMuted?, maxWidth?, includeRegions? }
 *
 * Returns up to 4 project reference images (SSRF-safe fetched + resized to compact JPEG)
 * with labels, weights, roles, annotations, and optional X-ray lasso region crops so MCP
 * agents can visually inspect project references before authoring designs.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    referenceIds?: unknown;
    includeMuted?: unknown;
    maxWidth?: unknown;
    includeRegions?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-references",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, referenceIds, includeMuted, maxWidth, includeRegions } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  let validatedReferenceIds: string[] | undefined;
  if (referenceIds !== undefined) {
    if (
      !Array.isArray(referenceIds) ||
      referenceIds.length > MAX_MCP_REFERENCES ||
      !referenceIds.every((id) => typeof id === "string" && id.trim().length > 0)
    ) {
      return NextResponse.json(
        { error: `referenceIds must be an array of 1 to ${MAX_MCP_REFERENCES} non-empty strings` },
        { status: 400 },
      );
    }
    validatedReferenceIds = referenceIds;
  }

  if (includeMuted !== undefined && typeof includeMuted !== "boolean") {
    return NextResponse.json({ error: "includeMuted must be a boolean" }, { status: 400 });
  }

  if (includeRegions !== undefined && typeof includeRegions !== "boolean") {
    return NextResponse.json({ error: "includeRegions must be a boolean" }, { status: 400 });
  }

  if (
    maxWidth !== undefined &&
    (typeof maxWidth !== "number" ||
      !Number.isFinite(maxWidth) ||
      maxWidth < MIN_REF_MAX_WIDTH ||
      maxWidth > MAX_REF_MAX_WIDTH)
  ) {
    return NextResponse.json(
      { error: `maxWidth must be a number between ${MIN_REF_MAX_WIDTH} and ${MAX_REF_MAX_WIDTH}` },
      { status: 400 },
    );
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

    const prepared = await prepareAgentReferences({
      items: canvasState.items,
      referenceIds: validatedReferenceIds,
      includeMuted: includeMuted === true,
      maxWidth: typeof maxWidth === "number" ? maxWidth : undefined,
      includeRegions: includeRegions === true,
    });

    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
    });

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);

    return NextResponse.json({
      projectId,
      revision: doc?.revision ?? null,
      ...prepared,
      canvasUrl,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load references";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
