import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasSummary } from "@/lib/agent/canvas-agent-ops";
import {
  agentListProjects,
  agentLoadCanvas,
  agentLoadRepoSnapshot,
  rememberRevision,
} from "@/lib/agent/convex-agent-client";
import { loadEffectiveAgentDesignState } from "@/lib/agent/effective-design-state";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

/**
 * POST /api/agent/design-brief
 * Body: { projectId, fidelityMode?, appScreen? }
 *
 * Returns a compiled, token-efficient agent design brief with HARD/SOFT/AVOID directives,
 * measurable taste targets, design tokens, reference & artboard summaries, and the IR v7
 * DesignNode authoring guide.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    fidelityMode?: unknown;
    appScreen?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-design-brief",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, fidelityMode, appScreen } = guarded.body ?? {};
  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  let resolvedFidelityMode: FidelityMode = "balanced";
  if (fidelityMode !== undefined) {
    if (fidelityMode !== "close" && fidelityMode !== "balanced" && fidelityMode !== "push") {
      return NextResponse.json(
        { error: 'fidelityMode must be "close", "balanced", or "push"' },
        { status: 400 },
      );
    }
    resolvedFidelityMode = fidelityMode;
  }

  if (appScreen !== undefined && typeof appScreen !== "boolean") {
    return NextResponse.json({ error: "appScreen must be a boolean" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const [doc, effectiveState, repoSnapshot] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      loadEffectiveAgentDesignState({
        auth: convexAuth,
        projectId: auth.projectId!,
        fidelityMode: resolvedFidelityMode,
      }),
      agentLoadRepoSnapshot(convexAuth, auth.projectId!),
    ]);

    let linkedRepoFallback: { fullName?: string | null; rootPath?: string | null; lastSyncedRef?: string | null } | null = null;
    if (!repoSnapshot) {
      const projects = await agentListProjects(convexAuth);
      const match = projects.find((p) => p._id === auth.projectId || p.slug === projectId);
      if (match?.linkedRepo) {
        linkedRepoFallback = {
          fullName: match.linkedRepo.fullName,
          rootPath: match.linkedRepo.rootPath ?? null,
          lastSyncedRef: match.linkedRepo.lastSyncedRef ?? null,
        };
      }
    }

    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);
    const summary = buildCanvasSummary(canvasState);

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision);

    const brief = buildAgentDesignBrief({
      tasteProfile: effectiveState.effectiveTaste,
      designTokens: effectiveState.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: effectiveState.layeredTaste,
      references: summary.references,
      existingScreens: summary.artboards,
      sketches: summary.sketches,
      pendingDirections: summary.pendingDirections,
      repoSnapshot,
      linkedRepoFallback,
      fidelityMode: resolvedFidelityMode,
      appScreen: appScreen === true,
    });

    return NextResponse.json({
      projectId,
      revision: doc?.revision ?? null,
      brief,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to build design brief";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
