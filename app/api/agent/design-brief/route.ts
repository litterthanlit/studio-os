import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { referenceTasteStatus } from "@/lib/engine/reference-taste";
import { engineReferencesFromCanvas } from "@/lib/engine/references";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasSummary } from "@/lib/agent/canvas-agent-ops";
import {
  agentListApprovals,
  agentLoadCanvas,
  agentLoadLinkedRepoFallback,
  agentLoadRepoSnapshot,
  rememberRevision,
} from "@/lib/agent/convex-agent-client";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "@/lib/agent/effective-design-state";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { pastChoices } from "@/lib/verify/choice";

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
    const canvasDocPromise = agentLoadCanvas(convexAuth, auth.projectId!);
    const canvasStatePromise = canvasDocPromise.then((canvasDoc) =>
      canvasDoc?.state
        ? normalizeRemoteCanvasState(canvasDoc.state)
        : normalizeRemoteCanvasState(null),
    );
    const [doc, canvasState, effectiveState, approvals, repoSnapshot] = await Promise.all([
      canvasDocPromise,
      canvasStatePromise,
      loadEffectiveAgentDesignState({
        auth: convexAuth,
        projectId: auth.projectId!,
        fidelityMode: resolvedFidelityMode,
        references: canvasStatePromise
          .then((state) => extractEffectiveReferenceHints(state.items))
          .catch(() => []),
      }),
      agentListApprovals(convexAuth, auth.projectId!),
      agentLoadRepoSnapshot(convexAuth, auth.projectId!),
    ]);

    let linkedRepoFallback: { fullName?: string | null; rootPath?: string | null; lastSyncedRef?: string | null } | null = null;
    if (!repoSnapshot?.linkedRepo) {
      const fallbackRepo = await agentLoadLinkedRepoFallback(convexAuth, auth.projectId!, projectId);
      if (fallbackRepo) {
        linkedRepoFallback = {
          fullName: fallbackRepo.fullName,
          rootPath: fallbackRepo.rootPath ?? null,
          lastSyncedRef: fallbackRepo.lastSyncedRef ?? null,
        };
      }
    }

    const summary = buildCanvasSummary(canvasState);

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc);

    const brief = buildAgentDesignBrief({
      tasteProfile: effectiveState.effectiveTaste,
      referenceAnalysis: referenceTasteStatus(engineReferencesFromCanvas(canvasState), effectiveState.design),
      designTokens: effectiveState.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: effectiveState.layeredTaste,
      references: summary.references,
      existingScreens: summary.artboards,
      sketches: summary.sketches,
      pendingDirections: summary.pendingDirections,
      pastChoices: approvals ? pastChoices(approvals, canvasState.agentDirections) : undefined,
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
