import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import { resolveAgentDesignState } from "@/lib/agent/agent-design-state";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasSummary } from "@/lib/agent/canvas-agent-ops";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import { createDesignMemoryClient } from "@/lib/design-memory/client";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { compileLayeredTaste, type LayeredTaste, type LearnedRule } from "@/lib/taste/compile";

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
    const [doc, design, learned] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      resolveAgentDesignState({
        auth: convexAuth,
        projectId: auth.projectId!,
      }),
      createDesignMemoryClient(convexAuth)
        .listPreferences(projectId, "accepted", { includeUserScope: true })
        .then((prefs): LearnedRule[] =>
          prefs.map((p) => ({
            id: p.id,
            dimension: p.dimension,
            rule: p.rule,
            value: p.value,
            scope: p.scope,
            confidence: p.confidence,
          })),
        )
        .catch(() => [] as LearnedRule[]),
    ]);

    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);
    const summary = buildCanvasSummary(canvasState);

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision);

    const layeredTaste: LayeredTaste | null =
      learned.length > 0
        ? compileLayeredTaste({
            derived: design.tasteProfile,
            learned,
            scope: { projectId },
          })
        : null;

    const brief = buildAgentDesignBrief({
      tasteProfile: design.tasteProfile,
      designTokens: design.designTokens,
      layeredTaste,
      references: summary.references,
      existingScreens: summary.artboards,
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
